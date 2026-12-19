// WP-1B B4（準備・繰り上げ・サイドの位置・ベンチ上限の超過・にげるコストの支払い）のテスト。
// 仕様書 docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md 第2.4節・第2.7節・第2.8節・第5節（シナリオ1, 2, 10, 11, 12）
// 段階計画 docs/cpu-ml-wp1b-stage-plan-2026-12-19.md 第3節の B4
// シードは動作確認用の範囲（11〜9,999）だけを使う。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { WRAPPERS, playMatch } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed } from "../../tools/selfplay/setup.mjs";
import { EntityIds } from "../../tools/decision-env/action-candidates.mjs";
import { buildEffectDecision, isPortedEffect, minimalPayments, SETUP_KO_KINDS } from "../../tools/decision-env/effect-candidates.mjs";
import { createDecisionEnv, checkSubmit, selectionDone, extendsCombo } from "../../tools/decision-env/env.mjs";
import { jobFactory } from "../../tools/decision-env/jobs.mjs";
import { sampleSetupPairs } from "../../tools/decision-env/setup-pairs.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const deck = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const A = deck("dragapult-fire-v2"), B = deck("basicbox-v3");
const card = (name, kind = "pokemon") => ({ name, kind });

let sharedEnv = null;
const env = () => sharedEnv || (sharedEnv = createDecisionEnv({ root: ROOT }));
after(() => { if (sharedEnv) sharedEnv.close(); });
const mkMain = jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", false);

/** 準備の前（newGame の直後）の盤面 */
function fresh(seed) {
  const { win, ctrl } = createEngine(loaded);
  installSetupHelpers(win);
  runIn(win, WRAPPERS);
  win.__spDecks = {
    __you: { id: "__you", name: B.name, versions: [{ ver: 1, cards: B.cards }] },
    __cpu: { id: "__cpu", name: A.name, versions: [{ ver: 1, cards: A.cards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  setNewGameSeed(ctrl, seed);
  win.newGame();
  return { win, ctrl, ents: new EntityIds() };
}
/** 準備を済ませ、相手（cpu）の番の盤面 */
function board(seed = 3700) {
  const b = fresh(seed);
  runSetup(b.win, b.ctrl, "you");
  const S = b.win.S;
  S.phase = "相手の番"; S.turn = 5; S.you.ownTurns = 2; S.cpu.ownTurns = 3; S.attackBanFor = null;
  for (const k of ["you", "cpu"]) { S[k].supporterUsed = false; S[k].attachedTurn = false; }
  S.stadium = null; S.stadiumOwner = null;
  return { ...b, S };
}
/** B4 の判断の点で picker(d, rec) の候補ID の列を流し込む（null なら教師のまま）。判断の列を返す */
function drive(b, picker, kinds = SETUP_KO_KINDS.concat(["promote"])) {
  const seen = [];
  b.win.__decisionTap = (rec) => {
    if (b.win.S && b.win.S.matchId === "lookahead") return;
    if (!kinds.includes(rec.kind) || !isPortedEffect(rec)) return;
    const d = buildEffectDecision(b.win, rec, b.ents);
    seen.push({ d, rec });
    if (d.autoResolvedReason) return;
    const ids = picker ? picker(d, rec) : null;
    return ids ? d.toEngine(ids) : undefined;
  };
  return seen;
}
const pump = (b) => { for (let i = 0; i < 200 && b.ctrl.queue.length; i++) { const q = b.ctrl.queue; b.ctrl.queue = []; q.forEach((f) => f()); } };

// ---------- 準備 ----------

test("firstPlayer: コインに勝った側が先攻・後攻を選ぶ判断。教師と違う『後攻』を選ぶと、相手が先攻になる", () => {
  const b = fresh(3701);
  const seen = drive(b, (d) => (d.kind === "firstPlayer" ? ["opt:second"] : null), ["firstPlayer"]);
  const r = runSetup(b.win, b.ctrl, null);
  const d = seen[0].d;
  assert.equal(d.kind, "firstPlayer");
  assert.equal(d.actor, r.coinWinner);
  assert.deepEqual(d.candidates.map((c) => c.candidateId), ["opt:first", "opt:second"]);
  assert.deepEqual(d.teacherChoice, ["opt:first"], "教師（方針 chooseFirst の既定）は先攻");
  assert.equal(r.firstPlayer, r.coinWinner === "you" ? "cpu" : "you");
  assert.match(r.firstChosenBy, /^external:/);
});

test("シナリオ1: マリガンの追加ドローは 0〜上限の判断（CPU 側も）。少なく選ぶとその枚数だけ引き、残りは次のマリガンで引ける", () => {
  // 追加ドローの判断が2回以上出る試合を、判断環境で探す（どちらの側のマリガンでも）
  const e = env();
  let found = null;
  for (let seed = 9400; seed < 9520 && !found; seed++) {
    for (const [side, first] of [["you", "you"], ["cpu", "cpu"]]) {
      e.start(mkMain(seed, side, first));
      let d = e.advanceUntilDecision();
      while (!d.terminal && d.kind !== "action") {
        if (d.kind === "extraDraw") { found = { d, seed, side, first }; break; }
        d = e.submit(d.decisionId, d.teacherPick).next;
      }
      if (found) break;
      if (!d.terminal) e.abort();
    }
  }
  assert.ok(found, "追加ドローの判断が出る試合がある");
  const d = found.d;
  const max = d.candidates.length - 1;
  assert.ok(max >= 1);
  assert.deepEqual(d.candidates.map((c) => c.candidateId), Array.from({ length: max + 1 }, (_, i) => "n" + i));
  assert.deepEqual(d.teacherChoice, ["n" + max], "教師は上限まで引く");
  const fp0 = e.stateFingerprint();
  assert.equal(e.submit(d.decisionId, "n" + (max + 1)).code, "unknownCandidate", "上限を超える枚数は候補にない");
  assert.deepEqual(e.stateFingerprint(), fp0, "拒否で何も変わらない（C4）");
  // 0枚を選ぶ。試合は最後まで進み、照合の substitution は0（引いた枚数は子スレッドが手札の枚数で確かめる）
  let r = e.submit(d.decisionId, "n0"); assert.ok(r.ok);
  let x = r.next;
  while (!x.terminal) { x = e.submit(x.decisionId, x.teacherPick).next; }
  assert.equal(x.result.out.status, "ok");
  assert.equal(e.substitutions, 0);
  assert.ok(x.result.eff.checked > 0);
});

test("シナリオ1: 追加ドローの上限は「相手のマリガン回数 − 自分の回数 − 既に引いた分」。少なく引いた分は次の上限に残る", () => {
  const b = fresh(3702);
  const S = b.win.S;
  b.win.doCoinFlip(); b.win.chooseFirst("you");
  const st = S.setup;
  // 相手（cpu）のマリガンが2回、自分は0回、自分は1枚だけ引いた → 次の上限は (2+1) − 0 − 1 = 2
  st.mulliganCpu = 2; st.mulliganYou = 0; st.extraYou = 1;
  assert.equal(b.win.cpuExtraAllowance(), 2);
  // 自分（you）のマリガン1回 → CPU 側の追加ドロー: 上限 1 − 0 − 0 = 1。外の方策が0枚を選ぶと、CPU は引かない
  st.mulliganCpu = 0; st.mulliganYou = 0; st.extraCpu = 0;
  S.cpu.hand = S.cpu.hand.slice(0, 7);
  const n0 = S.cpu.hand.length;
  let rec = null;
  b.win.__decisionTap = (r) => { if (r.kind === "extraDraw") { rec = r; return { override: true, value: 0 }; } };
  S.you.hand = S.you.hand.filter((c) => c.kind !== "pokemon"); // たねを持たせず、マリガンさせる
  b.win.doOwnMulligan();
  assert.ok(rec);
  assert.equal(rec.actor, "cpu"); assert.equal(rec.max, 1);
  assert.equal(S.cpu.hand.length, n0, "0枚を選んだので CPU は引かない");
  assert.equal(st.extraCpu, 0, "引かなかった分は、次のマリガンの上限に残る");
});

test("シナリオ2: 最初のバトル場（たねの候補）→ ベンチ（1匹ずつ、STOP 可、0匹も選べる）。選んだとおりに置く", () => {
  const b = fresh(3703);
  b.win.doCoinFlip(); b.win.chooseFirst("you");
  const S = b.win.S;
  // 手札を、たね3種（同じ定義2枚を含む）とトレーナーズにする
  S.you.hand = [card("ドラメシヤ"), card("ネストボール", "trainer"), card("ピッピ"), card("ドラメシヤ"), card("ホーホー")];
  S.setup.step = "placeYou";
  const seen = drive(b, (d) => {
    if (d.kind === "setupActive") return ["hand.me:" + d.candidates.find((c) => c.payload.name === "ホーホー").payload.definitionId];
    if (d.kind === "setupBench") return []; // 0匹
    return null;
  }, ["setupActive", "setupBench"]);
  assert.ok(b.win.__spPlaceLikeCpu("you"));
  const a = seen.find((x) => x.d.kind === "setupActive").d, bn = seen.find((x) => x.d.kind === "setupBench").d;
  assert.deepEqual(a.candidates.map((c) => [c.payload.name, c.count]).sort(), [["ドラメシヤ", 2], ["ピッピ", 1], ["ホーホー", 1]].sort());
  assert.equal(a.selectionConstraints.max, 1);
  assert.equal(S.you.active.name, "ホーホー", "教師と違うたねをバトル場に出した");
  assert.equal(bn.selectionConstraints.min, 0); assert.equal(bn.selectionConstraints.max, 3, "ベンチの上限5と、残りのたねの枚数（3）の小さいほう");
  assert.equal(bn.selectionConstraints.allowStop, true);
  assert.equal(bn.selectionConstraints.ordered, true, "選んだ順がベンチの並び");
  assert.ok(!bn.candidates.some((c) => c.payload.name === "ホーホー"), "バトル場に出したカードはベンチの候補から外れる");
  assert.equal(S.you.bench.length, 0, "0匹を選べる");
  assert.equal(S.you.hand.filter((c) => c.kind === "pokemon").length, 3);
});

test("シナリオ2: 判断環境の段階: ベンチは1匹ずつ選び、同じ定義は重複数まで、STOP で終える", () => {
  const e = env();
  let d = null;
  for (let seed = 9420; seed < 9480 && !d; seed++) {
    e.start(mkMain(seed, "you", "you"));
    let x = e.advanceUntilDecision();
    while (!x.terminal && x.kind !== "action") {
      if (x.kind === "setupBench" && x.candidates.some((c) => c.count >= 2)) { d = x; break; }
      x = e.submit(x.decisionId, x.teacherPick).next;
    }
    if (!d && !x.terminal) e.abort();
  }
  assert.ok(d, "同じ定義のたねが2枚以上あるベンチの判断");
  assert.ok(d.candidates.some((c) => c.candidateId === "STOP"), "0匹でも止められる");
  const multi = d.candidates.find((c) => c.count >= 2);
  let r = e.submit(d.decisionId, multi.candidateId); assert.ok(r.ok);
  const s2 = r.next;
  assert.deepEqual(s2.selectedSoFar, [multi.candidateId]);
  assert.equal(s2.remaining.max, d.remaining.max - 1);
  r = e.submit(s2.decisionId, multi.candidateId); assert.ok(r.ok, "同じ定義の2枚目も選べる");
  const s3 = r.next;
  if (s3.kind === "setupBench") { r = e.submit(s3.decisionId, "STOP"); assert.ok(r.ok); }
  let x = r.next;
  while (!x.terminal) x = e.submit(x.decisionId, x.teacherPick).next;
  assert.equal(e.substitutions, 0, "選んだ2匹がその順でベンチに出た（子スレッドの照合）");
});

// ---------- 繰り上げ・サイドの位置 ----------

test("シナリオ10: 複数同時のきぜつ。処理順は強制で、ベンチのきぜつのサイドを取ってから繰り上げる。繰り上げの候補は HP が0でないポケモンだけ", () => {
  const b = board(3704);
  const S = b.S;
  S.you.active = b.win.mkPoke("ピッピ", 1); S.you.active.dmg = S.you.active.hp;
  S.you.bench = [b.win.mkPoke("ホーホー", 1), b.win.mkPoke("ドラメシヤ", 1), b.win.mkPoke("ピッピ", 1)];
  S.you.bench[0].dmg = S.you.bench[0].hp; // ベンチのホーホーも同時にきぜつ
  const alive = [S.you.bench[1], S.you.bench[2]];
  const order = [];
  const seen = drive(b, (d) => {
    if (d.kind === "promote") return [d.candidates.find((c) => c.payload.name === "ピッピ").candidateId]; // 教師（先頭）と違う
    return null;
  });
  const t0 = b.win.__decisionTap;
  b.win.__decisionTap = (rec) => { order.push(rec.kind + ":" + (rec.path || "")); return t0(rec); };
  b.win.resolveKOCheckpoint("catalogEffect");
  pump(b);
  assert.deepEqual(order.filter((k) => /prize|promote/.test(k)), ["prizePosition:activeKO", "prizePosition:benchKO", "promote:attackKO"]);
  const p = seen.find((x) => x.d.kind === "promote").d;
  assert.equal(p.subtype, "attackKO");
  assert.deepEqual(p.candidates.map((c) => c.payload.name).sort(), ["ドラメシヤ", "ピッピ"]);
  assert.equal(S.you.active, alive[1], "教師と違うポケモンを出した");
  assert.ok(seen.filter((x) => x.d.kind === "prizePosition").every((x) => x.d.autoResolvedReason === "single"), "サイドの位置は中身が分からないので判断にしない");
});

test("シナリオ11: サイドを取る位置 → 繰り上げ。位置が分からないときは候補を区別せず自動、分かるときは判断として出し、選んだ位置を取る", () => {
  // 分からない場合: 候補は「分からない位置」の1つにまとまり、教師（位置の先頭から）と同じ所を取る
  const b = board(3705);
  const rec = { kind: "prizePosition", actor: "cpu", path: "activeKO", nPrizes: 6, chosen: [0, 1] };
  const d0 = buildEffectDecision(b.win, rec, b.ents);
  assert.deepEqual(d0.candidates.map((c) => [c.candidateId, c.count]), [["prize:unknown", 6]]);
  assert.equal(d0.autoResolvedReason, "single");
  assert.deepEqual(Array.from(d0.toEngine(d0.teacherChoice).values), [0, 1]);
  // 分かる場合（今のカタログには位置が分かる効果が無いので、記録を合成する）: 分かる位置は1つずつ、分からない位置はまとめる
  const prizes = b.S.cpu.prizes;
  const known = [{ pos: 3, name: prizes[3].name }, { pos: 5, name: prizes[5].name }];
  const d1 = buildEffectDecision(b.win, { ...rec, chosen: [0], known }, b.ents);
  assert.equal(d1.autoResolvedReason, null);
  assert.deepEqual(d1.candidates.map((c) => c.candidateId), ["prize:3", "prize:5", "prize:unknown"]);
  assert.equal(d1.candidates.find((c) => c.candidateId === "prize:unknown").count, 4);
  assert.deepEqual(d1.teacherChoice, ["prize:unknown"]);
  // 外の方策が位置5を選ぶと、エンジンはその位置のカードを取る
  const want = prizes[5];
  b.win.__decisionTap = (r) => {
    if (r.kind !== "prizePosition") return;
    const d = buildEffectDecision(b.win, { ...r, known: r.nPrizes === 6 ? known : [] }, b.ents);
    return d.autoResolvedReason ? undefined : d.toEngine(["prize:5"]);
  };
  b.S.you.active.dmg = b.S.you.active.hp;
  b.win.resolveKOCheckpoint("catalogEffect");
  pump(b);
  assert.ok(b.S.cpu.prizes.indexOf(want) < 0, "選んだ位置のサイドを取った");
  assert.ok(b.S.cpu.hand.indexOf(want) >= 0);
});

test("シナリオ11: 判断環境でも、サイドの位置が分かるとき（試験用の差し込み）だけ判断になり、選んだ位置のサイドを取る", () => {
  const e = env();
  e.start({ ...mkMain(9430, "you", "you"), prizeKnowledgeAll: true });
  let d = e.advanceUntilDecision(), n = 0, other = 0;
  while (!d.terminal) {
    let pick = d.teacherPick;
    if (d.kind === "prizePosition") {
      n++;
      assert.ok(d.candidates.every((c) => /^prize:\d+$/.test(c.candidateId)), "すべて分かるので位置ごとの候補");
      const o = d.candidates.find((c) => c.candidateId !== d.teacherPick && c.candidateId !== "STOP" && !d.selectedSoFar.includes(c.candidateId));
      if (o) { pick = o.candidateId; other++; }
    }
    d = e.submit(d.decisionId, pick).next;
  }
  assert.ok(n > 0 && other > 0);
  assert.equal(e.substitutions, 0);
  // 普通の実行（位置が分からない）では、サイドの位置は判断にならない
  e.start(mkMain(9430, "you", "you"));
  d = e.advanceUntilDecision(); n = 0;
  while (!d.terminal) { if (d.kind === "prizePosition") n++; d = e.submit(d.decisionId, d.teacherPick).next; }
  assert.equal(n, 0);
  assert.ok(d.result.eff.auto["prizePosition:single"] > 0);
});

test("E-16 との整合: ワザのきぜつの後（attackKO）と効果のきぜつの後（catalogKO）の繰り上げは、同じ種別・同じ候補の形・同じ教師の関数", () => {
  const b = board(3706);
  b.S.you.bench = [b.win.mkPoke("ホーホー", 1), b.win.mkPoke("ドラメシヤ", 1)];
  const bench = b.S.you.bench;
  const mk = (path) => buildEffectDecision(b.win, { kind: "promote", actor: "you", path, cands: bench, chosenIdx: 1 }, b.ents);
  const k = mk("attackKO"), c = mk("catalogKO");
  assert.equal(k.kind, c.kind);
  assert.deepEqual(k.candidates, c.candidates);
  assert.deepEqual(k.teacherChoice, c.teacherChoice);
  assert.deepEqual(k.selectionConstraints, c.selectionConstraints);
  assert.equal(k.subtype, "attackKO"); assert.equal(c.subtype, "catalogKO");
  // 教師はどちらも cpuPromoteIndex（方針の promote.attackKO・promote.catalogKO）
  const src = fs.readFileSync(path.join(ROOT, "index.html"), "utf8") + fs.readFileSync(path.join(ROOT, "js/catalog-engine.js"), "utf8");
  assert.match(src, /cpuPromoteIndex\(item\.sideKey,koSide\.bench,'attackKO'/);
  assert.match(src, /cpuPromoteIndex\(playerKey, sd\.bench, 'catalogKO'/);
});

// ---------- ベンチ上限の超過 ----------

test("シナリオ12: ベンチの上限が下がったときのトラッシュは、超えた数ちょうどの判断。選んだポケモンをトラッシュする", () => {
  const b = board(3707);
  const S = b.S;
  S.cpu.bench = ["ドラメシヤ", "ドロンチ", "ピッピ", "ホーホー", "ドラメシヤ", "ピッピ", "ホーホー"].map((n) => b.win.mkPoke(n, 1));
  S.cpu.bench[1].dmg = 30; // 教師は残りHPの小さい順
  const keep = S.cpu.bench.slice();
  const pickNames = ["ピッピ", "ホーホー"];
  let dd = null;
  drive(b, (d) => { dd = d; return pickNames.map((n) => d.candidates.find((c) => c.payload.name === n).candidateId); }, ["benchOverflow"]);
  b.win.resolveKOCheckpoint("catalogEffect"); // ゼロの大空洞が無いので上限は5。7匹なので2匹超えている
  pump(b);
  assert.ok(dd);
  assert.equal(dd.selectionConstraints.exact, true);
  assert.equal(dd.selectionConstraints.max, 2);
  assert.equal(dd.candidates.length, 7, "ベンチのポケモンは個体ごと（同じ名前でも別の候補）");
  assert.equal(S.cpu.bench.length, 5);
  const trashed = keep.filter((p) => S.cpu.bench.indexOf(p) < 0).map((p) => p.name).sort();
  assert.deepEqual(trashed, pickNames.slice().sort());
  assert.ok(dd.teacherChoice.includes(dd.candidates.find((c) => c.payload.entity === "p" + b.ents.of(keep[1])).candidateId), "教師は残りHPの小さいドロンチを含む（違う選択を流した）");
});

// ---------- にげるコストの支払い ----------

test("にげるコスト: 最小の払い方が2通り以上のときだけ判断にする。2個ぶんのエネルギーで払い過ぎる選び方はできない", () => {
  const u = (id, units, count) => ({ candidateId: id, count, payload: { units } });
  // 1個ぶん（草）×2 と 2個ぶん（X）×1、コスト2 → {X} と {草,草} の2通り。{草, X} は最小でない
  const cs = [u("g", 1, 2), u("x", 2, 1)];
  const combos = minimalPayments(cs, 2);
  assert.deepEqual(combos.map((c) => c.join(",")).sort(), ["g,g", "x"]);
  const sc = { combos };
  assert.equal(extendsCombo(sc, [], "g"), true);
  assert.equal(extendsCombo(sc, ["g"], "x"), false, "草を1枚選んだ後に X は選べない（払い過ぎ）");
  assert.equal(selectionDone({ selectionConstraints: sc, candidates: cs }, ["g"]), false);
  assert.equal(selectionDone({ selectionConstraints: sc, candidates: cs }, ["g", "g"]), true);
  const cur = { terminal: false, decisionId: "x", candidates: cs, selectionConstraints: { ...sc, min: 1, max: 2, distinct: true }, selectedSoFar: ["g"], legalMask: [true, false] };
  assert.equal(checkSubmit(cur, "x", "x", { shadow: false }).code, "masked");
  // 同じ定義だけなら1通り（判断にしない）
  assert.equal(minimalPayments([u("g", 1, 3)], 2).length, 1);
});

test("にげるコスト: 教師（最後に付けたエネルギーから払う）と違う払い方を選ぶと、そのエネルギーをトラッシュする", () => {
  const b = board(3708);
  const S = b.S;
  const E = (n) => b.win.makeAttachedEnergy(card(n, "energy"));
  S.cpu.active = b.win.mkPoke("ドロンチ", 1); // にげるコスト1
  S.cpu.active.energies = [E("基本炎エネルギー"), E("基本超エネルギー")];
  S.cpu.bench = [b.win.mkPoke("ドラメシヤ", 1)];
  const old = S.cpu.active, fire = old.energies[0];
  let dd = null;
  drive(b, (d) => { dd = d; return [d.candidates.find((c) => c.payload.name === "基本炎エネルギー").candidateId]; }, ["retreatPayment"]);
  const mv = b.win.legalMoves(S, "cpu").find((m) => m.legal && m.type === "retreat");
  assert.ok(mv);
  assert.equal(b.win.applyMove(S, { ...mv, benchIndex: 0 }).ok, true);
  assert.ok(dd, "払い方が2通り（炎か超）なので判断になる");
  assert.deepEqual(dd.teacherChoice.map((id) => dd.candidates.find((c) => c.candidateId === id).payload.name), ["基本超エネルギー"]);
  assert.deepEqual(old.energies.map((r) => b.win.attachedEnergyName(r)), ["基本超エネルギー"], "選んだ炎エネルギーをトラッシュした");
  assert.ok(old.energies.indexOf(fire) < 0);
});

test("にげるコスト: コストはにげる前の場で決まる。にげる先がラティアスex（スカイライン）なら、たねのバトルポケモンはコスト0でエネルギーを払わない", () => {
  for (const viaHuman of [false, true]) {
    const b = board(3709);
    const S = b.S;
    const E = (n) => b.win.makeAttachedEnergy(card(n, "energy"));
    const side = viaHuman ? "you" : "cpu";
    if (viaHuman) { S.phase = "自分の番"; S.turn = 6; }
    S[side].active = b.win.mkPoke("テツノイサハex", 1); // にげるコスト1、たね
    S[side].active.energies = [E("基本草エネルギー")];
    S[side].bench = [b.win.mkPoke("ラティアスex", 1)];
    const old = S[side].active;
    assert.equal(b.win.catalogRetreatCost(S, side, old), 0, "ラティアスex が場にいる間はコスト0");
    const mv = b.win.legalMoves(S, side).find((m) => m.type === "retreat");
    assert.ok(mv && mv.legal);
    let asked = 0;
    b.win.__decisionTap = (rec) => { if (rec.kind === "retreatPayment") asked++; };
    if (viaHuman) {
      // 人の経路（startRetreat）: にげる先を選ぶ画面で、ラティアスex を選ぶ
      const pick = runIn(b.win, "(function(){ var cb=null; var op=openPicker; openPicker=function(t,m,o,f){ cb=f; }; startRetreat(); openPicker=op; return cb; })()");
      pick(0);
    } else {
      assert.equal(b.win.applyMove(S, { ...mv, benchIndex: 0 }).ok, true);
    }
    assert.equal(S[side].active.name, "ラティアスex");
    assert.equal(old.energies.length, 1, (viaHuman ? "人" : "CPU") + ": エネルギーをトラッシュしない");
    assert.equal(asked, 0, "払う物が無いので支払いの点に来ない");
    assert.ok(!runIn(b.win, "logLines").some((l) => /にげるコストとして/.test(l.text)), "コストのログを出さない");
  }
});

// ---------- 教師と同じ選択・違う選択 ----------

test("C1: 教師と同じ選択を流すと、コインで先攻を決める試合も含めて、従来の自己対戦と同じ試合になる", () => {
  const e = env();
  for (const [a, bb, look] of [["dragapult-fire-v2", "basicbox-v3", false], ["mega-sharpedo-v1", "basicbox-v3", true]]) {
    const mk = jobFactory(ROOT, loaded, a, bb, look);
    for (const first of ["you", null]) {
      const job = { ...mk(9440, "cpu", first || "you"), first };
      e.start(job);
      let d = e.advanceUntilDecision(), b4 = 0;
      while (!d.terminal) { if (["firstPlayer", "setupActive", "setupBench", "promote", "extraDraw", "benchOverflow", "retreatPayment"].includes(d.kind)) b4++; d = e.submit(d.decisionId, d.teacherPick).next; }
      const plain = playMatch({ ...job, loaded });
      assert.equal(d.result.out.logHash, plain.logHash, `${a} first=${first}`);
      assert.ok(b4 > 0);
      assert.equal(e.substitutions, 0);
      assert.equal(d.result.eff.restoreDiffers, 0);
      assert.deepEqual(d.result.eff.presented, d.result.eff.asked, "C3: 外に出した回数と外に聞いた回数が同じ");
    }
  }
});

test("C5: 外の方策が準備・繰り上げ・ベンチ超過・にげるコストで教師と違う選択をしても、その選択どおり実行され、置き換えは0", () => {
  const e = env();
  let differs = 0;
  const seenKinds = new Set();
  for (const seed of [9441, 9442, 9443]) {
    e.start({ ...mkMain(seed, "you", "you"), first: null });
    let d = e.advanceUntilDecision(), k = 0;
    while (!d.terminal) {
      let pick = d.teacherPick;
      if (d.ported && d.kind !== "action") {
        const ok = d.candidates.filter((c, i) => d.legalMask[i]);
        pick = ok[(k++ * 7) % ok.length].candidateId;
        if (pick !== d.teacherPick && ["firstPlayer", "setupActive", "setupBench", "promote", "benchOverflow", "retreatPayment", "extraDraw"].includes(d.kind)) { differs++; seenKinds.add(d.kind); }
      }
      const r = e.submit(d.decisionId, pick); assert.ok(r.ok, JSON.stringify(r)); d = r.next;
    }
    assert.equal(e.substitutions, 0);
    assert.equal(d.result.out.status, "ok");
  }
  assert.ok(differs >= 5, "教師と違う選択: " + differs + " " + [...seenKinds].join(","));
});

test("C4: 準備の判断の拒否（古い判断・候補にない候補・重複数を超えた選択）で、状態の指紋が変わらない", () => {
  const e = env();
  e.start(mkMain(9444, "you", "you"));
  let d = e.advanceUntilDecision();
  while (!d.terminal && !(d.kind === "setupBench" && d.candidates.some((c) => c.count === 1))) d = e.submit(d.decisionId, d.teacherPick).next;
  assert.ok(!d.terminal);
  const fp0 = e.stateFingerprint();
  for (const [id, pick, code] of [["stale:1:x", d.candidates[0].candidateId, "staleDecision"], [d.decisionId, "hand.me:no-such", "unknownCandidate"]]) {
    const r = e.submit(id, pick); assert.equal(r.code, code); assert.deepEqual(e.stateFingerprint(), fp0);
  }
  const one = d.candidates.find((c) => c.count === 1);
  const r1 = e.submit(d.decisionId, one.candidateId); assert.ok(r1.ok);
  if (r1.next.kind === "setupBench") {
    const fp1 = e.stateFingerprint();
    const r2 = e.submit(r1.next.decisionId, one.candidateId);
    assert.equal(r2.code, "duplicate");
    assert.deepEqual(e.stateFingerprint(), fp1);
  }
  e.abort();
});

// ---------- C7: 状態の組の試験（一部） ----------

test("C7: 準備・繰り上げ・サイドの位置・ベンチ超過で、軸3・4・6・12 の差0、軸5・13 の候補ID の差0。準備の配置の教師の差も0（同点は定義ID の順）", () => {
  const r = sampleSetupPairs({ root: ROOT, loaded, seeds: [9450, 9451], perGame: 40 });
  assert.equal(r.restoredSame, true);
  assert.ok(r.byKind.setupActive > 0 && r.byKind.promote > 0 && r.byKind.prizePosition > 0);
  for (const a of ["axis3", "axis4", "axis6", "axis12"]) assert.equal(r[a].idsDiffer + r[a].teacherDiffers, 0, a);
  assert.equal(r.axis5.idsDiffer, 0);
  assert.equal(r.axis13.idsDiffer, 0, "候補ID と並びは手札の並びに依らない");
  for (const a of ["axis5", "axis13"]) assert.deepEqual(r[a].teacherDiffersByKind, {}, a + ": 手札の並びで教師が変わらない");
});
