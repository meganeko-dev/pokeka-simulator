// WP-1B B3（カタログ効果の選択を外に出す）のテスト。
// 仕様書 docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md 第2.4節・第2.5節・第2.7節・第2.8節・第2.9節・第5節（シナリオ6, 7, 8, 9, 15, 22）
// 段階計画 docs/cpu-ml-wp1b-stage-plan-2026-12-19.md 第3節の B3（開始前の必須確認、シャッフルを通らない経路の確認）
// シードは動作確認用の範囲（11〜9,999）だけを使う。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { WRAPPERS, playMatch } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed } from "../../tools/selfplay/setup.mjs";
import { EntityIds } from "../../tools/decision-env/action-candidates.mjs";
import { buildEffectDecision, isPortedEffect } from "../../tools/decision-env/effect-candidates.mjs";
import { createDecisionEnv, checkSubmit, selectionDone } from "../../tools/decision-env/env.mjs";
import { jobFactory } from "../../tools/decision-env/jobs.mjs";
import { stateFingerprint, effectPosition } from "../../tools/decision-env/fingerprint.mjs";
import { analyzeProgram, analyzeCatalog } from "../../tools/decision-env/shuffle-paths.mjs";
import { sweepShuffle } from "../../tools/decision-env/shuffle-sweep.mjs";
import { sampleEffectPairs } from "../../tools/decision-env/effect-pairs.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const deck = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const A = deck("dragapult-fire-v2"), B = deck("basicbox-v3");
const card = (name, kind = "trainer") => ({ name, kind });

let sharedEnv = null;
const env = () => sharedEnv || (sharedEnv = createDecisionEnv({ root: ROOT }));
after(() => { if (sharedEnv) sharedEnv.close(); });

// 準備を済ませ、相手（cpu）が効果を使う側の盤面。場・手札・山札は呼ぶ側が置く
function board(seed = 3600) {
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
  runSetup(win, ctrl, "you");
  const S = win.S;
  S.phase = "相手の番"; S.turn = 5; S.you.ownTurns = 2; S.cpu.ownTurns = 3; S.attackBanFor = null;
  for (const k of ["you", "cpu"]) { S[k].supporterUsed = false; S[k].attachedTurn = false; }
  S.stadium = null; S.stadiumOwner = null;
  return { win, ctrl, S, ents: new EntityIds() };
}
const actionOf = (b, id) => b.win.CATALOG_SNAPSHOT.actions.find((a) => a.id === id);
const actionByName = (b, cardName, name) => {
  const d = b.win.CATALOG_SNAPSHOT.definitions.find((x) => x.name === cardName);
  return b.win.CATALOG_SNAPSHOT.actions.find((a) => a.definitionId === d.definitionId && (!name || a.name === name));
};
/**
 * 効果の判断の点で、picker(d, rec) の返す候補ID の列を流し込む（null なら教師のまま）。判断の列を返す。
 * picker の無い判断も記録する（外に出す判断だけ）。
 */
function drive(b, picker) {
  const seen = [];
  b.win.__decisionTap = (rec) => {
    if (b.win.S.matchId === "lookahead" || !isPortedEffect(rec)) return;
    const d = buildEffectDecision(b.win, rec, b.ents);
    seen.push({ d, rec });
    if (d.autoResolvedReason) return;
    const ids = picker ? picker(d, rec, seen.length - 1) : null;
    return ids ? d.toEngine(ids) : undefined;
  };
  return seen;
}
function runProgram(b, act, actorKey = "cpu") {
  const S = b.S;
  let done = false;
  const ctx = { actorKey, actionId: act.id, actionName: act.name || "効果", sourcePoke: act.kind === "trainer_effect" ? null : S[actorKey].active, targetPoke: S[actorKey === "cpu" ? "you" : "cpu"].active };
  b.win.catalogRunProgram(ctx, act.effectProgram.steps, () => { done = true; });
  return done;
}

// ---------- B3 を始める前の必須確認: 効果の手順の位置 ----------

test("必須確認: エネルギーつけかえの2つの選択は S が同じで、効果の手順の位置を入れた指紋で区別できる（案(a)）", () => {
  // 1つ目で選んだエネルギーは束縛するだけで、付け替えるのは2つ目（付ける先）を選んだ後。2つの判断の点で S・乱数・ログは同じ
  const b = board(3601);
  b.S.cpu.active = b.win.mkPoke("ドラメシヤ", 1);
  b.S.cpu.active.energies = [b.win.makeAttachedEnergy(card("基本炎エネルギー", "energy"))];
  b.S.cpu.bench = [b.win.mkPoke("ドロンチ", 1)];
  const sOnly = [], withPos = [], kinds = [];
  b.win.__decisionTap = (rec) => {
    if (!rec.spec) return;
    kinds.push(rec.kind);
    sOnly.push(stateFingerprint(b.win, { full: true }));
    withPos.push(stateFingerprint(b.win, { full: true, ctx: rec.ctx }));
  };
  assert.ok(runProgram(b, actionByName(b, "エネルギーつけかえ")));
  assert.deepEqual(kinds, ["chooseCards", "choosePokemon"]);
  assert.equal(new Set(sOnly).size, 1, "2つの判断の点で S・乱数・ログは同じ");
  assert.equal(new Set(withPos).size, 2, "効果の手順の位置を入れると違う");
});

test("必須確認: ファントムダイブの6回の選択は、効果の手順の位置（繰り返しの残り）で区別できる", () => {
  const b = board(3601);
  b.S.you.bench = [b.win.mkPoke("ドラメシヤ", 1), b.win.mkPoke("ピッピ", 1)];
  const pos = [];
  b.win.__decisionTap = (rec) => { if (rec.kind === "choosePokemon" && rec.spec) pos.push(JSON.stringify(effectPosition(rec.ctx).frames)); };
  assert.ok(runProgram(b, actionByName(b, "ドラパルトex", "ファントムダイブ")));
  assert.equal(pos.length, 6);
  assert.equal(new Set(pos).size, 6);
});

test("必須確認: 判断環境で、ファントムダイブの前の回の判断 ID は古い判断として拒否され、状態の指紋（効果の手順の位置を含む）は変わらない", () => {
  const e = env();
  const mk = jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", false);
  let found = null;
  for (const seed of [9300, 9301, 9302, 9303]) {
    e.start(mk(seed, "you", "you"));
    let d = e.advanceUntilDecision(), prev = null;
    while (!d.terminal) {
      if (d.kind === "choosePokemon" && d.effectContext && d.effectContext.repeatIndex === 1 && prev && prev.effectContext && prev.effectContext.repeatIndex === 0) { found = { d, prev }; break; }
      prev = d;
      const r = e.submit(d.decisionId, d.teacherPick); assert.ok(r.ok); d = r.next;
    }
    if (found) break;
  }
  assert.ok(found, "ファントムダイブの2回目の判断が見つかった");
  assert.equal(found.d.effectContext.repeatTotal, 6);
  const fp0 = e.stateFingerprint();
  const r = e.submit(found.prev.decisionId, found.prev.teacherPick);
  assert.equal(r.ok, false); assert.equal(r.code, "staleDecision");
  assert.deepEqual(e.stateFingerprint(), fp0);
  e.abort();
});

// ---------- 必須シナリオ ----------

test("シナリオ6（シークレットボックスで代用）: 手札コストは定義と重複数の候補、サーチの候補ID は山札の位置と無関係", () => {
  const b = board(3602);
  b.S.cpu.hand = [card("ネストボール"), card("ネストボール"), card("基本雷エネルギー", "energy"), card("ボスの指令"), card("基本雷エネルギー", "energy")];
  b.S.cpu.deck.push(card("ふうせん"), card("ペパー"), card("ジャミングタワー"));
  const hand0 = b.S.cpu.hand.slice();
  const seen = drive(b, (d) => {
    if (d.kind === "handCost") return ["hand.me:basic-lightning-energy", "hand.me:basic-lightning-energy", "hand.me:bosss-orders"]; // 教師と違う3枚
    if (d.kind === "search") {
      // H-2: 山札の並びを逆にしても、候補ID と並び・重複数は同じ
      const before = d.candidates.map((c) => c.candidateId + "x" + c.count).join("|");
      const sp = seen[seen.length - 1].rec.spec, keep = sp.candidates;
      sp.candidates = keep.slice().reverse();
      const again = buildEffectDecision(b.win, seen[seen.length - 1].rec, b.ents).candidates.map((c) => c.candidateId + "x" + c.count).join("|");
      sp.candidates = keep;
      assert.equal(again, before);
      assert.ok(d.candidates.every((c) => /^deck\.me:/.test(c.candidateId)));
      return null;
    }
    return null;
  });
  b.win.applyTrainer("シークレットボックス", "cpu");
  const hc = seen.find((x) => x.d.kind === "handCost").d;
  assert.deepEqual(hc.candidates.map((c) => [c.candidateId, c.count]), [["hand.me:basic-lightning-energy", 2], ["hand.me:bosss-orders", 1], ["hand.me:name:ネストボール", 2]]);
  assert.equal(hc.selectionConstraints.exact, true); assert.equal(hc.selectionConstraints.max, 3);
  assert.deepEqual(hc.teacherChoice.slice().sort(), ["hand.me:basic-lightning-energy", "hand.me:name:ネストボール", "hand.me:name:ネストボール"].sort());
  // 選んだ物が実行された: 雷エネルギー2枚とボスの指令がトラッシュに、ネストボール2枚は手札に残る
  assert.deepEqual(Array.from(b.S.cpu.trash.slice(0, 3), (c) => c.name).sort(), ["ボスの指令", "基本雷エネルギー", "基本雷エネルギー"].sort());
  assert.equal(b.S.cpu.hand.filter((c) => c.name === "ネストボール").length, 2);
  assert.ok(hand0.filter((c) => c.name === "基本雷エネルギー").every((c) => b.S.cpu.trash.includes(c)));
  assert.equal(seen.filter((x) => x.d.kind === "search").length, 4, "グッズ・どうぐ・サポート・スタジアムの4回");
});

test("シナリオ6: 本物のハイパーボールは B5 でカタログへ移した。手札コスト（handCost）とサーチ（search）の判断の点を通る", () => {
  const b = board(3603);
  b.S.cpu.hand = [card("ネストボール"), card("ボスの指令"), card("基本雷エネルギー", "energy")];
  const kinds = [];
  b.win.__decisionTap = (rec) => { kinds.push(rec.kind + ":" + (rec.cardName || (rec.ctx && rec.ctx.actionName))); };
  b.win.applyTrainer("ハイパーボール", "cpu");
  assert.deepEqual(kinds.filter((k) => /ハイパーボール/.test(k)), ["handCost:ハイパーボール", "search:ハイパーボール"]);
});

test("シナリオ7: アカマツは search を2回出し、2回目は1回目に選んだタイプの候補を除く", () => {
  const b = board(3604);
  b.S.cpu.deck = ["基本炎エネルギー", "基本炎エネルギー", "基本雷エネルギー", "基本水エネルギー"].map((n) => card(n, "energy")).concat(b.S.cpu.deck.filter((c) => c.kind !== "energy"));
  const seen = drive(b, (d, rec, i) => (d.kind === "search" && i === 0 ? ["deck.me:basic-water-energy"] : null)); // 教師と違うタイプ
  assert.ok(runProgram(b, actionByName(b, "アカマツ")));
  const s = seen.filter((x) => x.d.kind === "search").map((x) => x.d);
  assert.equal(s.length, 2);
  assert.ok(s[0].candidates.some((c) => c.candidateId === "deck.me:basic-water-energy"));
  assert.ok(!s[1].candidates.some((c) => c.candidateId === "deck.me:basic-water-energy"), "2回目に水が残っていない");
  assert.ok(s[1].candidates.some((c) => c.candidateId === "deck.me:basic-fire-energy"));
  const fire = s[0].candidates.find((c) => c.candidateId === "deck.me:basic-fire-energy");
  assert.equal(fire.count, 2, "同じ定義の炎エネルギー2枚は重複数2の1候補");
  assert.ok(b.S.cpu.hand.some((c) => c.name === "基本水エネルギー"), "選んだ水エネルギーが手札に来た");
});

test("シナリオ8: 任意の効果の辞退（ジュペッタ にんぎょうキャッチ）。DECLINE で効果全体が終わり、乱数・山札・ログが変わらない", () => {
  const b = board(3605);
  const deck0 = b.S.cpu.deck.slice(), rng0 = b.win._rngState, log0 = b.win.logLines.length;
  const seen = drive(b, (d) => (d.kind === "optional" ? ["DECLINE"] : null));
  assert.ok(runProgram(b, actionByName(b, "ジュペッタ", "にんぎょうキャッチ")));
  const o = seen.find((x) => x.d.kind === "optional").d;
  assert.deepEqual(o.candidates.map((c) => [c.candidateId, c.kind]), [["USE", "use"], ["DECLINE", "decline"]]);
  assert.equal(o.selectionConstraints.allowDecline, true);
  assert.ok(!seen.some((x) => x.d.kind === "search"), "辞退したのでサーチに来ない");
  assert.equal(b.win._rngState, rng0);
  assert.deepEqual(b.S.cpu.deck, deck0);
  assert.equal(b.win.logLines.length, log0);
  // 使うと選べば、サーチしてシャッフルする（乱数が進む）
  const b2 = board(3605);
  const seen2 = drive(b2, (d) => (d.kind === "optional" ? ["USE"] : null));
  assert.ok(runProgram(b2, actionByName(b2, "ジュペッタ", "にんぎょうキャッチ")));
  assert.ok(seen2.some((x) => x.d.kind === "search"));
  assert.notEqual(b2.win._rngState, rng0);
});

test("シナリオ9: ファントムダイブは choosePokemon を6回（repeatIndex 0〜5）出し、同じ相手を何度でも選べる", () => {
  const b = board(3606);
  b.S.you.bench = [b.win.mkPoke("ピッピ", 1), b.win.mkPoke("ドラメシヤ", 1)];
  const target = b.S.you.bench[1];
  let tid = null;
  const seen = drive(b, (d) => {
    if (d.kind !== "choosePokemon") return null;
    tid = tid || d.candidates.find((c) => c.payload.name === "ドラメシヤ").candidateId;
    return [tid];
  });
  assert.ok(runProgram(b, actionByName(b, "ドラパルトex", "ファントムダイブ")));
  const cp = seen.filter((x) => x.d.kind === "choosePokemon").map((x) => x.d);
  assert.equal(cp.length, 6);
  assert.deepEqual(cp.map((d) => d.effectContext.repeatIndex), [0, 1, 2, 3, 4, 5]);
  assert.ok(cp.every((d) => d.effectContext.repeatTotal === 6));
  assert.ok(cp.every((d) => d.candidates.length === 2), "選択済みで候補を減らさない");
  assert.ok(cp.every((d) => d.candidates.some((c) => c.candidateId === tid)));
  assert.equal(target.dmg, 60, "6個とも同じ相手に置いた");
});

test("シナリオ15: サーチで選べるカードが無いときは判断を出さず、autoResolvedReason 'empty' を記録し、効果は続く", () => {
  const b = board(3607);
  b.S.cpu.deck = b.S.cpu.deck.filter((c) => c.kind !== "pokemon");
  let shuffled = false;
  const sh = b.win.shuffle; b.win.shuffle = function (arr) { if (arr === b.win.S.cpu.deck) shuffled = true; return sh.apply(this, arguments); };
  const seen = drive(b, () => { throw new Error("判断が出た"); });
  assert.ok(runProgram(b, actionByName(b, "ポケパッド")));
  const s = seen.filter((x) => x.d.kind === "search");
  assert.equal(s.length, 1);
  assert.equal(s[0].d.autoResolvedReason, "empty");
  assert.ok(shuffled, "候補0件でもシャッフルの手順は通る");
});

test("シナリオ22: 相手に選ばせる効果は actor（選ぶ側）と effectOwner（効果の持ち主）が違い、候補は選ぶ側から見た形になる", () => {
  // main には「相手が選ぶ」効果（feat/same-name-cards の 5a5f71c）がまだ無い。エンジンの判断の点は spec.chooser を
  // actor として渡す形にしてあるので、統合後と同じ記録を作って、判断環境の側を確かめる
  const b = board(3608);
  b.S.you.bench = [b.win.mkPoke("ピッピ", 1), b.win.mkPoke("ドラメシヤ", 1)];
  const refs = b.S.you.bench.map((p, i) => ({ __pokeRef: true, sideKey: "you", zone: "bench", idx: i, name: p.name }));
  const rec = { kind: "choosePokemon", actor: "you", effectOwner: "cpu", ctx: { actorKey: "cpu", actionId: "x", actionName: "テスト", stack: [], vars: {} },
    spec: { min: 1, max: 1, candidates: refs.map((r) => ({ value: r, label: r.name })) }, chosenValues: [refs[0]] };
  const d = buildEffectDecision(b.win, rec, b.ents);
  assert.equal(d.actor, "you"); assert.equal(d.effectOwner, "cpu");
  assert.ok(d.candidates.every((c) => c.payload.owner === "me"), "選ぶ側（you）から見て自分のポケモン");
  const ret = d.toEngine([d.candidates.find((c) => c.payload.name === "ドラメシヤ").candidateId]);
  assert.equal(ret.values[0], refs[1]);
  // 普通の効果では、エンジンは effectOwner に効果の持ち主を渡す（actor と同じ）
  const b2 = board(3608);
  const recs = [];
  b2.win.__decisionTap = (r) => { if (r.spec) recs.push(r); };
  b2.S.you.bench = [b2.win.mkPoke("ピッピ", 1)];
  runProgram(b2, actionByName(b2, "ドラパルトex", "ファントムダイブ"));
  assert.ok(recs.length && recs.every((r) => r.actor === "cpu" && r.effectOwner === "cpu"));
});

// ---------- 3対面の自己対戦では到達しない種別（C3 の「到達しない場合の扱い」をシナリオで補う） ----------

test("energyUnits（メガヤンマex ジェットサイクロン＋メガニウム）: エネルギーを個数で選び、足りないうちは STOP できない", () => {
  const b = board(3612);
  const E = (n) => b.win.makeAttachedEnergy(card(n, "energy"));
  b.S.cpu.active = b.win.mkPoke("メガヤンマex", 1);
  b.S.cpu.active.energies = [E("基本草エネルギー"), E("基本草エネルギー"), E("基本炎エネルギー")];
  b.S.cpu.bench = [b.win.mkPoke("メガニウム", 1)]; // 基本草エネルギーは1枚で2個ぶん
  let grass = null;
  const seen = drive(b, (d) => { if (d.kind !== "energyUnits") return null; grass = d.candidates.find((c) => /basic-grass/.test(c.candidateId)).candidateId; return [grass, grass]; });
  assert.ok(runProgram(b, actionByName(b, "メガヤンマex", "ジェットサイクロン")));
  const d = seen.find((x) => x.d.kind === "energyUnits").d;
  assert.equal(d.selectionConstraints.unitsNeed, 3);
  assert.deepEqual(d.candidates.map((c) => [c.payload.name, c.count, c.payload.units]), [["基本炎エネルギー", 1, 1], ["基本草エネルギー", 2, 2]]);
  assert.deepEqual(d.teacherChoice.length, 2);
  assert.deepEqual(Array.from(b.S.cpu.active.energies, (r) => r.name), ["基本炎エネルギー"], "選んだ草エネルギー2枚をトラッシュし、炎エネルギーが残る");
  // 判断環境の段階: 草1枚（2個ぶん）では STOP できず、2枚目で決まる
  const cur = { terminal: false, decisionId: "x", candidates: d.candidates.concat([{ candidateId: "STOP", kind: "stop", payload: {} }]),
    selectionConstraints: { ...d.selectionConstraints, min: 1 }, selectedSoFar: [grass], legalMask: [true, true, true] };
  assert.equal(checkSubmit(cur, "x", "STOP", { shadow: false }).code, "constraint");
  assert.equal(selectionDone(d, [grass]), false);
  assert.equal(selectionDone(d, [grass, grass]), true);
});

test("chooseOption（タケシのスカウト）: 教師と違う選択肢を選ぶと、その効果のサーチになる", () => {
  const b = board(3613);
  b.S.cpu.bench = [b.win.mkPoke("ドラメシヤ", 1)];
  const seen = drive(b, (d) => (d.kind === "chooseOption" ? ["opt:evolution"] : null));
  assert.ok(runProgram(b, actionByName(b, "タケシのスカウト")));
  const o = seen.find((x) => x.d.kind === "chooseOption").d;
  assert.deepEqual(o.candidates.map((c) => c.candidateId), ["opt:basic", "opt:evolution"]);
  assert.deepEqual(Array.from(o.teacherChoice), ["opt:basic"]);
  const s = seen.find((x) => x.d.kind === "search");
  assert.ok(s, "進化ポケモンのサーチに来た");
  assert.ok(s.d.candidates.every((c) => !b.win.isBasicPokemon(c.payload.name)), "候補は進化ポケモンだけ: " + s.d.candidates.map((c) => c.payload.name).join(","));
});

test("chooseNumber（マシマシラ アドレナブレイン）: 数を選ぶ判断を出し、選んだ数だけダメカンを動かす", () => {
  const b = board(3614);
  b.S.cpu.active = b.win.mkPoke("マシマシラ", 1);
  b.S.cpu.bench = [b.win.mkPoke("ドラメシヤ", 1)]; b.S.cpu.bench[0].dmg = 50;
  const seen = drive(b, (d) => (d.kind === "chooseNumber" ? ["n1"] : null));
  assert.ok(runProgram(b, actionByName(b, "マシマシラ", "アドレナブレイン")));
  const n = seen.find((x) => x.d.kind === "chooseNumber").d;
  assert.deepEqual(n.candidates.map((c) => c.candidateId), ["n0", "n1", "n2", "n3"]);
  assert.deepEqual(n.teacherChoice, ["n3"]);
  assert.equal(b.S.cpu.bench[0].dmg, 40, "1個だけ動かした");
});

test("mightyChange（イルカマン）: 使わない（DECLINE）を選ぶと、入れ替えのサーチをせず、特性は使っていない", () => {
  for (const pick of ["DECLINE", "USE"]) {
    const b = board(3611);
    const kinds = [];
    b.win.__decisionTap = (rec) => {
      kinds.push(rec.kind);
      if (rec.kind !== "mightyChange") return;
      const d = buildEffectDecision(b.win, rec, b.ents);
      assert.deepEqual(d.candidates.map((c) => c.candidateId), ["USE", "DECLINE"]);
      assert.deepEqual(d.teacherChoice, ["USE"]);
      return d.toEngine([pick]);
    };
    const pal = b.win.mkPoke("イルカマン（変化）", 1);
    b.S.cpu.active = pal; b.S.cpu.bench = [b.win.mkPoke("ドラメシヤ", 1)];
    b.S.cpu.deck.push(card("イルカマンex", "pokemon"));
    b.win.renderAll();
    b.S.cpu.active = b.S.cpu.bench[0]; b.S.cpu.bench = [pal];
    b.win.renderAll();
    for (let i = 0; i < 50 && b.ctrl.queue.length; i++) { const q = b.ctrl.queue; b.ctrl.queue = []; q.forEach((f) => f()); }
    assert.ok(kinds.includes("mightyChange"));
    if (pick === "DECLINE") { assert.ok(!kinds.includes("search")); assert.ok(!pal.abilityUsed); assert.equal(b.S.cpu.bench[0], pal); }
    else { assert.ok(kinds.includes("search")); assert.equal(b.S.cpu.bench[0].name, "イルカマンex"); }
  }
});

test("promote E-16（ノココッチ にげあしドロー）: 効果でバトル場が空いたときの繰り上げは、教師と違うポケモンも選べる", () => {
  const b = board(3610);
  b.S.cpu.active = b.win.mkPoke("ノココッチ", 1);
  b.S.cpu.bench = [b.win.mkPoke("ドラメシヤ", 1), b.win.mkPoke("ドロンチ", 1)];
  const want = b.S.cpu.bench[0];
  let pd = null;
  b.win.__decisionTap = (rec) => {
    if (rec.kind !== "promote") return;
    assert.equal(rec.path, "catalogKO"); assert.ok(isPortedEffect(rec));
    pd = buildEffectDecision(b.win, rec, b.ents);
    return pd.toEngine([pd.candidates.find((c) => c.payload.name === "ドラメシヤ").candidateId]);
  };
  const mv = b.win.legalMoves(b.S, "cpu").find((m) => m.legal && m.type === "useAbility" && m.cardName === "ノココッチ");
  assert.equal(b.win.applyMove(b.S, mv).ok, true);
  assert.ok(pd);
  assert.equal(pd.subtype, "catalogKO");
  assert.equal(b.win.S.cpu.active, want);
  // ワザ・ポケモンチェックのきぜつの後の繰り上げ（K-03、attackKO）は B4 で口を付けた（同じ候補の形。decision-env-b4.test.mjs）
  assert.equal(isPortedEffect({ kind: "promote", path: "attackKO" }), true);
});

// ---------- 候補の重複数と戻す規則 ----------

test("同じ定義のカードは重複数付きの1候補。重複数まで選べ、戻すのはまだ選んでいない内部の順の先頭", () => {
  const b = board(3609);
  const e1 = card("基本炎エネルギー", "energy"), e2 = card("基本炎エネルギー", "energy"), e3 = card("基本炎エネルギー", "energy");
  const rec = { kind: "search", actor: "cpu", ctx: null, spec: { min: 0, max: 3, candidates: [e1, e2, e3].map((v) => ({ value: v, label: v.name })) }, chosenValues: [e2] };
  b.S.cpu.deck.push(e1, e2, e3);
  const d = buildEffectDecision(b.win, rec, b.ents);
  assert.equal(d.candidates.length, 1);
  assert.equal(d.candidates[0].count, 3);
  assert.deepEqual(d.restore(["deck.me:basic-fire-energy", "deck.me:basic-fire-energy"]), [e1, e2]);
  assert.throws(() => d.restore(Array(4).fill("deck.me:basic-fire-energy")), /重複数/);
  // 互換モードは1枚ずつ（c0, c1, c2）
  const c = buildEffectDecision(b.win, rec, b.ents, { order: "compat" });
  assert.deepEqual(c.candidates.map((x) => x.candidateId), ["c0", "c1", "c2"]);
  assert.deepEqual(c.teacherChoice, ["c1"]);
});

test("判断環境: 重複数付きの候補は重複数まで選べ、段階ごとに残りの最小・最大と STOP の可否が更新される", () => {
  const e = env();
  const mk = jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", false);
  let found = null;
  for (const seed of [9300, 9301, 9302, 9303, 9304, 9305]) {
    e.start(mk(seed, "you", "you"));
    let d = e.advanceUntilDecision();
    while (!d.terminal) {
      if (d.kind === "search" && d.selectionConstraints.max >= 2 && d.candidates.some((c) => c.count >= 2)) { found = d; break; }
      const r = e.submit(d.decisionId, d.teacherPick); assert.ok(r.ok); d = r.next;
    }
    if (found) break;
  }
  assert.ok(found, "2枚以上選べて重複数2以上の候補があるサーチ");
  const multi = found.candidates.find((c) => c.count >= 2);
  assert.deepEqual(found.remaining, { min: found.selectionConstraints.min, max: found.selectionConstraints.max, canStop: found.selectionConstraints.min === 0 });
  const r1 = e.submit(found.decisionId, multi.candidateId); assert.ok(r1.ok);
  const s2 = r1.next;
  assert.equal(s2.kind, "search"); assert.deepEqual(s2.selectedSoFar, [multi.candidateId]);
  assert.equal(s2.remaining.max, found.selectionConstraints.max - 1);
  assert.equal(s2.candidates.find((c) => c.candidateId === multi.candidateId).payload.remaining, multi.count - 1);
  const r2 = e.submit(s2.decisionId, multi.candidateId); assert.ok(r2.ok, "同じ候補を2回目も選べる");
  e.abort();
});

// ---------- C4: 拒否で何も変わらない ----------

test("C4: 効果の選択で、古い判断・候補にない候補・重複数を超えた選択・制約違反を拒否し、状態の指紋が変わらない", () => {
  const e = env();
  const mk = jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", false);
  let d = null;
  outer: for (const seed of [9306, 9307, 9308, 9309, 9310]) {
    e.start(mk(seed, "you", "you"));
    d = e.advanceUntilDecision();
    while (!d.terminal) {
      if (d.ported && d.kind === "search" && d.selectionConstraints.max >= 1) break outer;
      const r = e.submit(d.decisionId, d.teacherPick); assert.ok(r.ok); d = r.next;
    }
  }
  assert.ok(d && !d.terminal);
  const fp0 = e.stateFingerprint();
  const bad = [
    [d.decisionId.replace(/:(\d+):/, (m, n) => ":" + (n - 1) + ":"), d.candidates[0].candidateId, "staleDecision"],
    [d.decisionId, "deck.me:no-such-card", "unknownCandidate"],
  ];
  const single = d.candidates.find((c) => c.count === 1 && c.candidateId !== "STOP");
  for (const [id, pick, code] of bad) { const r = e.submit(id, pick); assert.equal(r.ok, false); assert.equal(r.code, code); assert.deepEqual(e.stateFingerprint(), fp0); }
  if (d.selectionConstraints.min > 0) { const r = e.submit(d.decisionId, "STOP"); assert.equal(r.ok, false); assert.ok(["constraint", "unknownCandidate"].includes(r.code)); assert.deepEqual(e.stateFingerprint(), fp0); }
  if (single && d.selectionConstraints.max >= 2) {
    const r1 = e.submit(d.decisionId, single.candidateId); assert.ok(r1.ok);
    const fp1 = e.stateFingerprint();
    const r2 = e.submit(r1.next.decisionId, single.candidateId);
    assert.equal(r2.ok, false); assert.equal(r2.code, "duplicate");
    assert.deepEqual(e.stateFingerprint(), fp1);
  }
  e.abort();
});

// ---------- 教師と同じ選択・違う選択 ----------

test("C1: 教師と同じ選択を流すと、互換モードでも安定順でも、従来の自己対戦と同じ試合になる", () => {
  const e = env();
  for (const [a, bb, look] of [["dragapult-fire-v2", "basicbox-v3", false], ["mega-sharpedo-v1", "basicbox-v3", true]]) {
    const mk = jobFactory(ROOT, loaded, a, bb, look);
    for (const order of ["compat", "stable"]) {
      const job = mk(9311, "you", "you");
      e.start({ ...job, effectOrder: order });
      let d = e.advanceUntilDecision(), ported = 0;
      while (!d.terminal) { if (d.ported && d.kind !== "action") ported++; const r = e.submit(d.decisionId, d.teacherPick); assert.ok(r.ok); d = r.next; }
      const plain = playMatch({ ...job, loaded });
      assert.equal(d.result.out.logHash, plain.logHash, `${a} ${order}`);
      assert.ok(ported > 0);
      assert.equal(e.substitutions, 0);
      assert.equal(d.result.eff.restoreDiffers, 0);
      assert.deepEqual(d.result.eff.presented, d.result.eff.asked, "C3: 外に出した回数と、外に聞いた回数が同じ");
    }
  }
});

test("外の方策が教師と違う選択をしても、その選択どおり実行され、置き換え（substitution）は0", () => {
  const e = env();
  const mk = jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", false);
  let differs = 0, checked = 0;
  for (const seed of [9312, 9313]) {
    e.start(mk(seed, "you", "you"));
    let d = e.advanceUntilDecision(), k = 0;
    while (!d.terminal) {
      let pick = d.teacherPick;
      if (d.ported && d.kind !== "action") {
        const ok = d.candidates.filter((c, i) => d.legalMask[i]);
        pick = ok[(k++ * 7) % ok.length].candidateId; // 決まった規則で、教師と違う物も選ぶ
        if (pick !== d.teacherPick) differs++;
      }
      const r = e.submit(d.decisionId, pick); assert.ok(r.ok, JSON.stringify(r)); d = r.next;
    }
    assert.equal(e.substitutions, 0);
    checked += d.result.eff.checked;
  }
  assert.ok(differs > 10, "教師と違う選択を流した: " + differs);
  assert.ok(checked > 0);
});

test("先読みの仮の盤面の効果の選択は、口を通さず数えるだけ", () => {
  const e = env();
  const mk = jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", true);
  e.start(mk(9314, "you", "you"));
  let d = e.advanceUntilDecision();
  while (!d.terminal) { const r = e.submit(d.decisionId, d.teacherPick); d = r.next; }
  const v = d.result.virtual;
  assert.ok((v.choosePokemon || 0) + (v.search || 0) > 0, "先読みの中にも効果の選択の点がある");
  assert.deepEqual(d.result.eff.presented, d.result.eff.asked);
});

// ---------- シャッフルを通らない経路 ----------

test("シャッフルを通らない経路（静的な読み）: 今のカタログの47件・62手順に迂回は無く、わざと作った迂回は見つける", () => {
  const r = analyzeCatalog(ROOT);
  assert.equal(r.programsWithSearch, 47); // 2026-12-20: イシズマイ「かくせい」で1件増えた
  assert.equal(r.searchSteps, 62);
  assert.deepEqual(r.bypass, []);
  const S = (o) => ({ op: "searchDeck", bind: "f", count: { kind: "upTo", value: 1 }, ...o });
  const sh = { op: "shuffleDeck", owner: "self" };
  assert.deepEqual(analyzeProgram([S(), sh]).map((x) => x.paths), [[]]);
  assert.equal(analyzeProgram([S()])[0].paths[0].type, "noShuffle");
  assert.equal(analyzeProgram([S(), { op: "if", when: { kind: "coinHeads", ref: "c" }, steps: [sh] }])[0].paths[0].type, "branch");
  assert.equal(analyzeProgram([S(), { op: "forEach", items: "$f", steps: [sh] }])[0].paths[0].type, "loop");
  const exact = { op: "chooseCards", from: { zone: "hand" }, count: { kind: "fixed", value: 2 }, selectionRequirement: "mandatoryExact" };
  const dec = analyzeProgram([{ op: "optional", steps: [S(), exact, sh] }])[0].paths;
  assert.equal(dec[0].type, "decline"); assert.deepEqual(dec[0].cpu, ["chooseCards"]);
  assert.deepEqual(analyzeProgram([{ op: "optional", steps: [S(), exact] }, sh])[0].paths, [], "シャッフルが枠の外にあれば辞退しても通る");
});

test("シャッフルを通らない経路（実際に動かす）: 47件を教師・最小の選択・山札0枚で動かし、サーチの後は必ずシャッフルを通る", () => {
  const r = sweepShuffle({ root: ROOT, loaded, decks: [A, B] });
  assert.equal(r.programs, 47);
  assert.equal(r.notRun.length, 0, JSON.stringify(r.notRun));
  assert.deepEqual(r.bypass, []);
  assert.equal(r.byMode.teacher.reached, 47);
  assert.equal(r.byMode.emptyDeck.reached, 47, "候補0件でもサーチの手順に来て、シャッフルを通る");
  assert.equal(r.shuffledAfter, r.searchReached);
});

// ---------- C7: 状態の組の試験（軸2・5・7・13） ----------

test("C7: 効果の選択で軸2・5・7・13 の差が0。互換モードの候補ID と、内部の順に依る教師では差を見つける（対照）", () => {
  const seeds = [9315, 9316];
  const r = sampleEffectPairs({ root: ROOT, loaded, seeds, perGame: 25 });
  assert.ok(r.points > 20 && r.axis7.n > 5 && r.axis13.n > 5);
  assert.equal(r.restoredSame, true);
  assert.equal(r.teacherRecomputeDiffers, 0);
  assert.equal(r.axis2.idsDiffer + r.axis2.teacherDiffers, 0);
  assert.equal(r.axis5.idsDiffer, 0);
  assert.equal(r.axis7.idsDiffer + r.axis7.teacherDiffers, 0);
  assert.equal(r.axis13.teacherDiffers, 0);
  const c = sampleEffectPairs({ root: ROOT, loaded, seeds, perGame: 25, idOrder: "compat" });
  assert.ok(c.axis5.idsDiffer > 0 && c.axis7.idsDiffer > 0, "位置の番号の候補ID は内部の順で変わる");
  const t = sampleEffectPairs({ root: ROOT, loaded, seeds, perGame: 25, teacherOverride: () => (cands) => cands.slice(0, 1).map((x) => x.value) });
  assert.ok(t.axis13.teacherDiffers > 0, "先頭を選ぶ教師は内部の順で変わる");
});
