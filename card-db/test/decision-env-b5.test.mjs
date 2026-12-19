// WP-1B B5（旧処理 L-01〜L-04 をカタログへ移す）のテスト。
// 仕様書 docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md 第1.4節（旧処理の扱い）・第2.7節・第5節
// 段階計画 docs/cpu-ml-wp1b-stage-plan-2026-12-19.md 第3節の B5
// シードは動作確認用の範囲（11〜9,999）だけを使う。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { WRAPPERS, playMatch } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed } from "../../tools/selfplay/setup.mjs";
import { EntityIds } from "../../tools/decision-env/action-candidates.mjs";
import { buildEffectDecision, isPortedEffect, B5_CARDS } from "../../tools/decision-env/effect-candidates.mjs";
import { createDecisionEnv } from "../../tools/decision-env/env.mjs";
import { jobFactory } from "../../tools/decision-env/jobs.mjs";
import { legacyReached, legacyRowOf, rowCoverage } from "../../tools/decision-env/kinds.mjs";
import { sampleEffectPairs } from "../../tools/decision-env/effect-pairs.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const deck = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const A = deck("dragapult-fire-v2"), B = deck("basicbox-v3");
const card = (name, kind = "trainer") => ({ name, kind });
const poke = (name) => ({ name, kind: "pokemon" });

let sharedEnv = null;
const env = () => sharedEnv || (sharedEnv = createDecisionEnv({ root: ROOT }));
after(() => { if (sharedEnv) sharedEnv.close(); });
const mkMain = jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", false);

// 準備を済ませ、相手（cpu）が効果を使う側の盤面。場・手札・山札は呼ぶ側が置く
function board(seed = 3800) {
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
/** 効果の判断の点で picker(d, rec) の候補ID の列を流し込む（null なら教師のまま）。判断の列を返す */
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
const legacyCalls = (b) => { const got = []; const t = b.win.__legacyTrainerTap; b.win.__legacyTrainerTap = (n, w) => { got.push(n); return t && t(n, w); }; return got; };

// ---------- 移した3枚の経路 ----------

test("L-01〜L-04: 移した3枚はカタログの効果の選択（B3 の種別）を通り、旧処理に入らない", () => {
  const b = board(3801);
  const S = b.S;
  S.cpu.hand = [card("なかよしポフィン"), card("ボスの指令"), card("基本雷エネルギー", "energy")];
  S.cpu.active = b.win.mkPoke("ドラメシヤ", 1); S.cpu.active.enteredTurn = 0;
  const kinds = [], legacy = legacyCalls(b);
  b.win.__decisionTap = (rec) => { kinds.push(rec.kind + ":" + (rec.cardName || (rec.ctx && rec.ctx.actionName))); };
  b.win.applyTrainer("ハイパーボール", "cpu");
  b.win.applyTrainer("シアノ", "cpu");
  S.cpu.hand.push(poke("ドラパルトex"));
  b.win.applyTrainer("ふしぎなアメ", "cpu");
  assert.deepEqual(kinds.filter((k) => B5_CARDS.some((n) => k.endsWith(":" + n))),
    ["handCost:ハイパーボール", "search:ハイパーボール", "search:シアノ", "chooseCards:ふしぎなアメ", "choosePokemon:ふしぎなアメ"]);
  assert.deepEqual(legacy, [], "旧処理に入らない");
  assert.equal(S.cpu.active.name, "ドラパルトex", "ふしぎなアメで進化した");
});

test("L-01〜L-04 の行は B3 の種別に入り、L-05 だけが到達確認", () => {
  const cov = rowCoverage();
  assert.ok(cov.get("L-01").includes("chooseCards") && cov.get("L-01").includes("choosePokemon"));
  assert.ok(cov.get("L-02").includes("handCost"));
  assert.ok(cov.get("L-03").includes("search") && cov.get("L-04").includes("search"));
  assert.deepEqual(Array.from(cov.get("L-05")), ["(reachCheck)"]);
});

// ---------- C2: シナリオ ----------

test("シナリオ ハイパーボール: 手札コスト2枚とサーチ先を、教師と違う選択にすると、そのとおり実行する。候補は定義ID（山札の位置ではない）", () => {
  const b = board(3802);
  const S = b.S;
  S.cpu.hand = [card("なかよしポフィン"), card("ボスの指令"), card("基本雷エネルギー", "energy"), card("基本雷エネルギー", "energy")];
  S.cpu.deck = [poke("ドラメシヤ"), poke("ドラパルトex"), poke("スボミー"), card("なかよしポフィン")].concat(S.cpu.deck.filter((c) => c.kind !== "pokemon"));
  const seen = drive(b, (d) => {
    if (d.kind === "handCost") { const t = d.teacherChoice.slice().sort().join(","); const id = (n) => d.candidates.find((c) => c.payload.name === n).candidateId; const pick = [id("ボスの指令"), id("なかよしポフィン")]; assert.notEqual(pick.slice().sort().join(","), t, "教師と違うコスト"); return pick; }
    if (d.kind === "search") return [d.candidates.find((c) => c.payload.name === "スボミー").candidateId];
    return null;
  });
  b.win.applyTrainer("ハイパーボール", "cpu");
  const hc = seen.find((x) => x.d.kind === "handCost").d, sr = seen.find((x) => x.d.kind === "search").d;
  assert.ok(hc.candidates.every((c) => /^hand\.me:/.test(c.candidateId)));
  assert.equal(hc.selectionConstraints.min, 2); assert.equal(hc.selectionConstraints.max, 2);
  assert.ok(sr.candidates.every((c) => /^deck\.me:/.test(c.candidateId)), "候補ID は定義ID（H-2: 山札の位置の番号ではない）");
  assert.ok(sr.candidates.every((c) => c.kind === "card" && c.payload.name !== "なかよしポフィン"), "ポケモンだけ");
  assert.notDeepEqual(sr.teacherChoice, [sr.candidates.find((c) => c.payload.name === "スボミー").candidateId], "教師と違うサーチ先");
  assert.deepEqual(Array.from(S.cpu.trash.slice(-2), (c) => c.name).sort(), ["なかよしポフィン", "ボスの指令"].sort(), "選んだ2枚をトラッシュ");
  assert.equal(S.cpu.hand.filter((c) => c.name === "基本雷エネルギー").length, 2);
  assert.ok(S.cpu.hand.some((c) => c.name === "スボミー"), "選んだポケモンを手札に加えた");
});

test("シナリオ シアノ: ex だけが候補で、3枚まで（STOP 可）。教師と違う1枚だけを選ぶと、その1枚だけを手札に加える", () => {
  const b = board(3803);
  const S = b.S;
  S.cpu.deck = [poke("ドラパルトex"), poke("ドラパルトex"), poke("キチキギスex"), poke("ドラメシヤ"), card("なかよしポフィン")].concat(S.cpu.deck.filter((c) => c.kind !== "pokemon"));
  const hand0 = S.cpu.hand.length;
  const seen = drive(b, (d) => (d.kind === "search" ? [d.candidates.find((c) => c.payload.name === "キチキギスex").candidateId] : null));
  b.win.applyTrainer("シアノ", "cpu");
  const sr = seen.find((x) => x.d.kind === "search").d;
  assert.deepEqual(sr.candidates.map((c) => c.payload.name + "x" + c.count).sort(), ["ドラパルトexx2", "キチキギスexx1"].sort(), "ex だけ。同じ定義は重複数付きの1候補");
  assert.equal(sr.selectionConstraints.min, 0); assert.equal(sr.selectionConstraints.max, 3); assert.equal(sr.selectionConstraints.allowStop, true);
  assert.equal(sr.teacherChoice.length, 3, "教師は3枚とも取る");
  assert.equal(S.cpu.hand.length, hand0 + 1);
  assert.equal(S.cpu.hand[S.cpu.hand.length - 1].name, "キチキギスex");
  assert.equal(S.cpu.deck.filter((c) => c.name === "ドラパルトex").length, 2, "選ばなかった ex は山札に残る");
});

test("シナリオ ふしぎなアメ: 2進化ポケモン（手札）→ のせるたね（場）の順に選ぶ。教師（バトル場）と違うベンチのたねを選ぶと、そのたねが進化する", () => {
  const b = board(3804);
  const S = b.S;
  S.cpu.active = b.win.mkPoke("ドラメシヤ", 1); S.cpu.active.enteredTurn = 0;
  S.cpu.bench = [b.win.mkPoke("ドラメシヤ", 1)]; S.cpu.bench[0].enteredTurn = 0;
  S.cpu.hand = [poke("ドラパルトex"), poke("ドラパルトex")];
  const benchPoke = S.cpu.bench[0];
  const seen = drive(b, (d) => (d.kind === "choosePokemon" ? [d.candidates.find((c) => c.payload.position === 1).candidateId] : null));
  b.win.applyTrainer("ふしぎなアメ", "cpu");
  const cc = seen.find((x) => x.d.kind === "chooseCards"), cp = seen.find((x) => x.d.kind === "choosePokemon");
  assert.equal(cc.d.autoResolvedReason, "single", "同じ定義2枚は重複数2の1候補（選ぶ余地なし）");
  assert.deepEqual(cc.d.candidates.map((c) => c.candidateId + "x" + c.count), ["hand.me:dragapult-ex" + "x2"]);
  assert.deepEqual(cp.d.candidates.map((c) => c.payload.position), [0, 1]);
  assert.deepEqual(Array.from(cp.d.teacherChoice), [cp.d.candidates.find((c) => c.payload.position === 0).candidateId], "教師はバトル場（ex 50 + バトル場 30）");
  assert.equal(benchPoke.name, "ドラパルトex", "選んだベンチのたねが進化した");
  assert.equal(S.cpu.active.name, "ドラメシヤ");
  assert.equal(S.cpu.hand.filter((c) => c.name === "ドラパルトex").length, 1);
});

test("シナリオ ふしぎなアメ: 2進化ポケモンが2種類あれば、カードの選択も判断になり、選んだカードで進化する", () => {
  const b = board(3805);
  const S = b.S;
  S.cpu.active = b.win.mkPoke("ドラメシヤ", 1); S.cpu.active.enteredTurn = 0;
  S.cpu.bench = [b.win.mkPoke("ケーシィ", 1)]; S.cpu.bench[0].enteredTurn = 0;
  S.cpu.hand = [poke("ドラパルトex"), poke("フーディン")];
  const seen = drive(b, (d) => (d.kind === "chooseCards" ? [d.candidates.find((c) => c.payload.name === "フーディン").candidateId] : null));
  b.win.applyTrainer("ふしぎなアメ", "cpu");
  const cc = seen.find((x) => x.d.kind === "chooseCards").d;
  assert.equal(cc.autoResolvedReason, null);
  assert.deepEqual(Array.from(cc.teacherChoice), ["hand.me:dragapult-ex"], "教師は ex（50点）");
  assert.equal(S.cpu.bench[0].name, "フーディン", "選んだフーディンで進化した");
  assert.equal(S.cpu.active.name, "ドラメシヤ");
});

// ---------- L-05: 到達したら失敗 ----------

test("L-05: 旧処理に入ると自己対戦の記録が数え、判断環境はその試合を失敗にする規則で拾う", () => {
  const b = board(3806);
  const S = b.S;
  S.pending = { kind: "dummy" }; // カタログの経路は pending の間は通らないので、旧処理に入る
  b.win.applyTrainer("ボスの指令", "cpu");
  S.pending = null;
  assert.equal(b.win.__spTrace.legacy["ボスの指令"], 1, "自己対戦の記録（legacyTrainer）が数えた");
  assert.deepEqual(legacyReached(b.win.__spTrace.legacy), ["L-05:ボスの指令x1"]);
  assert.deepEqual(legacyReached({ "ハイパーボール": 2, "知らないカード": 1 }), ["L-02/L-03:ハイパーボールx2"]);
  assert.equal(legacyRowOf("知らないカード"), "L-other");
});

test("L-05: 自己対戦では L-01〜L-05 の旧処理に入らない（主・軽い・重い、先読みあり／なし）。表に無いカードの旧処理は数えるだけ", () => {
  for (const [a, bb] of [["dragapult-fire-v2", "basicbox-v3"], ["mega-sharpedo-v1", "basicbox-v3"], ["crustle-v1", "basicbox-v3"]]) {
    for (const look of [false, true]) {
      const mk = jobFactory(ROOT, loaded, a, bb, look);
      for (const seed of [9500, 9501]) {
        const out = playMatch({ ...mk(seed, "you", "you"), loaded });
        assert.deepEqual(legacyReached(out.legacyTrainer), [], a + " " + look + " " + seed + ": " + JSON.stringify(out.legacyTrainer));
      }
    }
  }
});

// ---------- 人の経路 ----------

test("人の経路: ハイパーボール（コスト → サーチ）、シアノ、ふしぎなアメ（カード → たね）は、カタログの選択の画面で選べる", () => {
  const b = board(3807);
  const S = b.S;
  runIn(b.win, "humanOperates=function(k){return k==='you'}");
  S.phase = "自分の番"; S.turn = 6;
  S.you.hand = [card("なかよしポフィン"), card("基本雷エネルギー", "energy"), card("基本雷エネルギー", "energy")];
  S.you.deck = [poke("スボミー"), poke("ラティアスex"), card("なかよしポフィン")].concat(S.you.deck.filter((c) => c.kind !== "pokemon"));
  b.win.applyTrainer("ハイパーボール", "you");
  assert.equal(S.pending.kind, "costDiscard"); assert.equal(S.pending.min, 2);
  b.win.completePending([1, 2]);
  assert.equal(S.pending.kind, "catalogPick"); assert.equal(S.pending.purpose, "catalog:ultra-ball#a1");
  assert.ok(S.pending.candidates.every((c) => c.value && typeof c.value === "object"), "候補の値はカード（山札の位置の番号ではない）");
  b.win.completePending([S.pending.candidates.find((c) => c.label === "スボミー").value]);
  assert.equal(S.pending, null);
  assert.ok(S.you.hand.some((c) => c.name === "スボミー"));
  assert.equal(S.you.hand.filter((c) => c.kind === "energy").length, 0);

  b.win.applyTrainer("シアノ", "you");
  assert.equal(S.pending.purpose, "catalog:cyrano#a1");
  assert.deepEqual(S.pending.candidates.map((c) => c.label), ["ラティアスex"]);
  b.win.completePending([S.pending.candidates[0].value]);
  assert.ok(S.you.hand.some((c) => c.name === "ラティアスex"));

  S.you.active = b.win.mkPoke("ドラメシヤ", 1); S.you.active.enteredTurn = 0;
  S.you.bench = [b.win.mkPoke("ドラメシヤ", 1)]; S.you.bench[0].enteredTurn = 0;
  S.you.hand.push(poke("ドラパルトex"));
  b.win.applyTrainer("ふしぎなアメ", "you");
  assert.equal(S.pending.purpose, "catalog:rare-candy#a1");
  assert.match(S.pending.catalogLabel, /2進化ポケモンを選ぶ/);
  b.win.completePending([S.pending.candidates[0].value]);
  assert.match(S.pending.catalogLabel, /たねポケモンを選ぶ/);
  assert.equal(S.pending.candidates.length, 2);
  b.win.completePending([S.pending.candidates[1].value]);
  assert.equal(S.pending, null);
  assert.equal(S.you.bench[0].name, "ドラパルトex");
  assert.equal(S.you.active.name, "ドラメシヤ");
});

// ---------- C1・C3・C5・C4 ----------

function gamesWith(cards, seeds, side = "you") {
  // 移したカードを使う試合（主の組）
  const out = [];
  for (const seed of seeds) {
    let used = false;
    playMatch({ ...mkMain(seed, side, "you"), loaded, onEngine(win) { const at = win.applyTrainer; win.applyTrainer = function (n) { if (cards.includes(n)) used = true; return at.apply(this, arguments); }; } });
    if (used) out.push(seed);
  }
  return out;
}

test("C1・C3: 教師と同じ選択を流すと、従来の自己対戦と同じ試合。移したカードの判断は、出した回数と聞いた回数が同じ", () => {
  const e = env();
  const seeds = gamesWith(["ハイパーボール", "シアノ"], [9510, 9511, 9512, 9513]);
  assert.ok(seeds.length >= 2);
  let asked = 0;
  for (const seed of seeds) {
    const job = mkMain(seed, "you", "you");
    e.start(job);
    let d = e.advanceUntilDecision();
    while (!d.terminal) {
      if (d.ported && d.source && B5_CARDS.includes(d.source.actionName)) asked++;
      d = e.submit(d.decisionId, d.teacherPick).next;
    }
    assert.equal(d.result.out.logHash, playMatch({ ...job, loaded }).logHash, "seed " + seed);
    assert.equal(e.substitutions, 0);
    const bc = d.result.eff.byCard;
    for (const n of B5_CARDS) {
      const pres = Object.entries(bc).filter(([k]) => k.startsWith(n + "|") && k.endsWith("|presented")).reduce((a, [, v]) => a + v, 0);
      const ask = Object.entries(bc).filter(([k]) => k.startsWith(n + "|") && k.endsWith("|asked")).reduce((a, [, v]) => a + v, 0);
      assert.equal(pres, ask, n);
    }
  }
  assert.ok(asked > 0);
});

test("C5: 外の方策が移したカードで教師と違う選択をしても、その選択どおり実行され、置き換えは0", () => {
  const e = env();
  let differs = 0;
  for (const seed of [9520, 9521, 9522]) {
    e.start(mkMain(seed, "you", "you"));
    let d = e.advanceUntilDecision(), k = 0;
    while (!d.terminal) {
      let pick = d.teacherPick;
      if (d.ported && d.source && B5_CARDS.includes(d.source.actionName)) {
        const ok = d.candidates.filter((c, i) => d.legalMask[i]);
        pick = ok[(k++ * 7) % ok.length].candidateId;
        if (pick !== d.teacherPick) differs++;
      }
      const r = e.submit(d.decisionId, pick); assert.ok(r.ok, JSON.stringify(r)); d = r.next;
    }
    assert.equal(e.substitutions, 0);
    assert.equal(d.result.out.status, "ok");
  }
  assert.ok(differs >= 3, "教師と違う選択: " + differs);
});

test("C4: 移したカードの判断の拒否（古い判断・候補にない候補）で、状態の指紋が変わらない", () => {
  const e = env();
  e.start(mkMain(9512, "you", "you"));
  let d = e.advanceUntilDecision();
  while (!d.terminal && !(d.ported && d.source && B5_CARDS.includes(d.source.actionName))) d = e.submit(d.decisionId, d.teacherPick).next;
  assert.ok(!d.terminal, "移したカードの判断に来る");
  const fp0 = e.stateFingerprint();
  for (const [id, pick, code] of [["stale:1:x", d.candidates[0].candidateId, "staleDecision"], [d.decisionId, "deck.me:no-such", "unknownCandidate"]]) {
    const r = e.submit(id, pick); assert.equal(r.code, code); assert.deepEqual(e.stateFingerprint(), fp0);
  }
  e.abort();
});

// ---------- C7: 状態の組の試験（一部） ----------

test("C7: 移したカードの判断で、軸2・5・7 の候補の差0（軸7・13 の教師の差は結果の文書に記録）", () => {
  const r = sampleEffectPairs({ root: ROOT, loaded, seeds: [9530, 9531], perGame: 60 });
  assert.equal(r.restoredSame, true);
  const b5 = B5_CARDS.map((n) => r.bySource[n]).filter(Boolean);
  assert.ok(b5.reduce((a, x) => a + x.points, 0) > 0, "移したカードの判断を試した: " + JSON.stringify(r.bySource));
  for (const x of b5) { assert.equal(x.axis2[1], 0); assert.equal(x.axis5[1], 0); assert.equal(x.axis7[1], 0); }
});
