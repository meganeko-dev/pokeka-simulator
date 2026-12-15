// 実験の要約（tools/selfplay/analyze.mjs）。muse が読む docs/experiments/*-summary.json の元になる集計。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { breakdown, logIdentity, comparability, analyzePair, promotionStats, logDiffCauses, switchStats, gateStats, attackerStats } from "../../tools/selfplay/analyze.mjs";

// 1組2試合（担当側の入れ替え）。coin: コインに勝ったデッキ、first: デッキAが先攻か
const g = (pair, side, coin, first, winner, norm, status = "ok") => ({
  gameId: `p${pair}-${side}`, pairId: `p${pair}`, seed: 11 + pair, deckAside: side, variant: side,
  coinWinnerDeck: coin, deckAfirst: first, firstChosenBy: "policy:" + side, status, winnerDeck: status === "ok" ? winner : null,
  turns: 10, logHashNorm: norm, failure: status === "ok" ? null : { reason: "timeLimit" },
});

test("内訳: 失敗・引き分けを分けて数え、コインの勝者別・先攻後攻別・担当側別にデッキAの勝率を出す", () => {
  const games = [
    g(1, "you", "A", true, "A", "h1"), g(1, "cpu", "B", false, "B", "h2"),
    g(2, "you", "A", true, "B", "h3"), g(2, "cpu", "B", false, null, "h4"),
    g(3, "you", "A", true, null, null, "failed"),
  ];
  const b = breakdown(games);
  assert.equal(b.games, 5);
  assert.equal(b.failures, 1);
  assert.deepEqual(b.failureReasons, { timeLimit: 1 });
  assert.equal(b.draws, 1);
  assert.equal(b.deckA.deckAWins, 1);
  assert.equal(b.deckA.decided, 3, "失敗と引き分けは分母から外れる");
  assert.deepEqual([b.byCoinWinner.A.deckAWins, b.byCoinWinner.A.decided], [1, 2]);
  assert.deepEqual([b.byCoinWinner.B.deckAWins, b.byCoinWinner.B.decided], [0, 1]);
  assert.equal(b.byFirst.deckAFirst.decided, 2);
  assert.equal(b.bySide.deckAcpu.decided, 1);
});

test("ログの一致: 処置と対照で logHashNorm が同じ試合を、コインの勝者別に数える", () => {
  const ctrl = [g(1, "you", "A", true, "A", "x1"), g(1, "cpu", "B", false, "B", "y1")];
  const treat = [g(1, "you", "A", false, "B", "x2"), g(1, "cpu", "B", false, "B", "y1")];
  const li = logIdentity(treat, ctrl);
  assert.deepEqual(li.all, { identical: 1, games: 2 });
  assert.deepEqual(li.byCoinWinner.A, { identical: 0, games: 1 });
  assert.deepEqual(li.byCoinWinner.B, { identical: 1, games: 1 });
});

test("比べてよいか: 方針と先読み以外（シード・デッキ・エンジン・カタログなど）が違えば問題として出す", () => {
  const m = { seedStart: 1, seedEnd: 2, pairs: 2, games: null, decks: { A: { id: "a" }, B: { id: "b" } }, swap: "side", first: null, engineSourceHash: "e", catalogHash: "c", limits: {}, seedMapping: "mix32-v1" };
  assert.deepEqual(comparability(m, { ...m }), []);
  assert.deepEqual(comparability(m, { ...m, engineSourceHash: "f", seedStart: 3 }), ["シード範囲", "エンジンのソース"]);
  // CLI 1.11.0: カード中身のハッシュ。記録に無い（不明）実験と、ある実験は同じとみなさない
  assert.deepEqual(comparability({ ...m, contentHash: "x" }, { ...m, contentHash: "x" }), []);
  assert.deepEqual(comparability({ ...m, contentHash: "x" }, { ...m, contentHash: "y" }), ["カード中身"]);
  assert.deepEqual(comparability({ ...m, contentHash: "x" }, m), ["カード中身"]);
  // CLI 1.6.0: 繰り上げの記録で比べた相手（--promo-ref）が処置と対照で違えば問題として出す
  const ref = { A: { id: "promote-front-scored", resolvedHash: "9bdce92f" }, B: { id: "promote-front-scored", resolvedHash: "9bdce92f" } };
  assert.deepEqual(comparability({ ...m, promoRef: ref }, { ...m, promoRef: ref }), []);
  assert.deepEqual(comparability({ ...m, promoRef: ref }, { ...m }), ["繰り上げの記録の比較相手"]);
});

test("処置と対照の要約: 組単位の差（処置 − 対照）と条件、ログの一致がそろう", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "analyze-"));
  const meta = (pol) => ({
    experimentId: "e-" + pol, cliVersion: "1.3.0", engineCommit: "abcdef0123", worktreeDirty: false, engineSourceHash: "d33bae2a00", catalogHash: "20fa6871cb40aa",
    decks: { A: { id: "basicbox-v3" }, B: { id: "dragapult-fire-v1" } },
    policies: { A: { id: pol, resolvedHash: pol === "baseline" ? "6debd782ff" : "439a6e06ff", rulesApplied: [] }, B: { id: "baseline", resolvedHash: "6debd782ff", rulesApplied: [] } },
    lookahead: { A: true, B: true, configHash: "8fafffd7aa" }, swap: "side", first: null, seedStart: 12, seedEnd: 13, pairs: 2, games: null, limits: {}, seedMapping: "mix32-v1",
  });
  const write = (name, pol, rows) => {
    const d = path.join(tmp, name); fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, "meta.json"), JSON.stringify(meta(pol)));
    fs.writeFileSync(path.join(d, "games.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    return d;
  };
  // 対照: 組1は A が1勝1敗、組2は A が2勝。処置: 組1は A が0勝2敗、組2は A が2勝 → 差の平均は (−0.5 + 0) / 2 = −0.25
  const c = write("c", "baseline", [g(1, "you", "A", true, "A", "a"), g(1, "cpu", "B", false, "B", "b"), g(2, "you", "A", true, "A", "c"), g(2, "cpu", "B", false, "A", "d")]);
  const t = write("t", "choose-second", [g(1, "you", "A", false, "B", "a2"), g(1, "cpu", "B", false, "B", "b"), g(2, "you", "A", false, "A", "c2"), g(2, "cpu", "B", false, "A", "d")]);
  const res = analyzePair(t, c, "test");
  assert.equal(res.comparable, true);
  assert.equal(res.pairedDiff.pairs, 2);
  assert.equal(res.pairedDiff.mean, -0.25);
  assert.equal(res.conditions.treatment.policies.A, "choose-second@439a6e06");
  assert.deepEqual(res.logIdentity.byCoinWinner.B, { identical: 2, games: 2 });
  assert.ok(!JSON.stringify(res).includes(tmp), "出力に手元のパスを含めない");
});

test("繰り上げの集計: デッキ・経路ごとの回数と、既定と違う選択をした回数・試合を数える", () => {
  const rows = [
    { promotions: { A: { attackKO: { n: 3, multi: 2, diffFromBaseline: 1 } }, B: { attackKO: { n: 2, multi: 2, diffFromBaseline: 0 } } } },
    { promotions: { A: { attackKO: { n: 1, multi: 1, diffFromBaseline: 0 }, catalogKO: { n: 1, multi: 1, diffFromBaseline: 1 } }, B: {} } },
    { promotions: { A: {}, B: {} } },
    { status: "ok" }, // CLI 1.3.0 以前の記録（promotions なし）は数えない
  ];
  const p = promotionStats(rows);
  assert.equal(p.gamesWithRecord, 3);
  assert.deepEqual(p.A.attackKO, { promotions: 4, multi: 3, diffFromBaseline: 1, gamesWithDiff: 1 });
  assert.deepEqual(p.A.catalogKO, { promotions: 1, multi: 1, diffFromBaseline: 1, gamesWithDiff: 1 });
  assert.deepEqual(p.effectiveGames, { A: 2, B: 0 });
  assert.equal(promotionStats([{ status: "ok" }]), null);
});

test("ログが違った試合の内訳: 実際の繰り上げ／先読みの中だけ／どちらでもない", () => {
  const diff = { A: { attackKO: { n: 1, diffFromBaseline: 1 } }, B: {} }, none = { A: {}, B: {} };
  const ctrl = ["g1", "g2", "g3", "g4"].map((g) => ({ gameId: g, logHashNorm: "c" }));
  const treat = [
    { gameId: "g1", logHashNorm: "t", promotions: diff, lookPromotions: none },
    { gameId: "g2", logHashNorm: "t", promotions: none, lookPromotions: diff },
    { gameId: "g3", logHashNorm: "t", promotions: none, lookPromotions: none },
    { gameId: "g4", logHashNorm: "c", promotions: diff, lookPromotions: diff }, // ログが同じ試合は数えない
  ];
  assert.deepEqual(logDiffCauses(treat, ctrl), { logDiffGames: 3, realPromotion: 1, lookaheadOnly: 1, other: 1 });
  assert.equal(logDiffCauses([{ gameId: "g1", logHashNorm: "t" }], ctrl), null);
});

test("入れ替えの判断の集計（CLI 1.7.0）: 違う判断の回数・試合、保留出しの直後の番の入れ替え。ログの違いの内訳に実際の入れ替えを足す", () => {
  const sw = (n, held, dif, hr) => ({ n, held, diffFromBaseline: dif, heldRetreats: hr });
  const games = [
    { gameId: "g1", switches: { A: sw(10, 2, 1, 1), B: sw(8, 0, 0, 0) }, lookSwitches: { A: { n: 5, diffFromBaseline: 2 }, B: { n: 3, diffFromBaseline: 0 } } },
    { gameId: "g2", switches: { A: sw(6, 1, 0, 1), B: sw(4, 0, 0, 0) }, lookSwitches: { A: { n: 1, diffFromBaseline: 0 }, B: { n: 0, diffFromBaseline: 0 } } },
  ];
  const st = switchStats(games);
  assert.equal(st.A.decisions, 16); assert.equal(st.A.heldDecisions, 3); assert.equal(st.A.diffFromBaseline, 1); assert.equal(st.A.gamesWithDiff, 1);
  assert.equal(st.A.heldRetreats, 2); assert.equal(st.A.gamesWithHeldRetreat, 2); assert.equal(st.A.lookDiff, 2); assert.equal(st.A.effectiveRate, 0.5);
  assert.equal(st.B.gamesWithDiff, 0);
  assert.equal(switchStats([{ gameId: "x" }]), null);
  const none = { A: {}, B: {} };
  const treat = [
    { gameId: "g1", logHashNorm: "t1", promotions: none, lookPromotions: none, switches: { A: sw(1, 1, 1, 1), B: sw(0, 0, 0, 0) }, lookSwitches: { A: { n: 0, diffFromBaseline: 0 }, B: { n: 0, diffFromBaseline: 0 } } },
    { gameId: "g2", logHashNorm: "t2", promotions: none, lookPromotions: none, switches: { A: sw(1, 0, 0, 0), B: sw(0, 0, 0, 0) }, lookSwitches: { A: { n: 1, diffFromBaseline: 1 }, B: { n: 0, diffFromBaseline: 0 } } },
    { gameId: "g3", logHashNorm: "same", promotions: none, lookPromotions: none, switches: { A: sw(1, 0, 0, 0), B: sw(0, 0, 0, 0) }, lookSwitches: null },
  ];
  const ctrl = [{ gameId: "g1", logHashNorm: "c1" }, { gameId: "g2", logHashNorm: "c2" }, { gameId: "g3", logHashNorm: "same" }];
  assert.deepEqual(logDiffCauses(treat, ctrl), { logDiffGames: 2, realPromotion: 0, lookaheadOnly: 1, other: 0, realSwitch: 1 });
});

test("攻撃開始の条件の集計（CLI 1.8.0）: 止まった回数・試合、最初の攻撃の番の平均。ログの違いの内訳に「攻撃が止まった」を足す", () => {
  const games = [
    { gameId: "g1", gate: { A: { closed: 0, stopped: 0 }, B: { closed: 3, stopped: 2, changed: 3 } }, firstAttack: { A: 2, B: 4 } },
    { gameId: "g2", gate: { A: { closed: 0, stopped: 0 }, B: { closed: 1, stopped: 0 } }, firstAttack: { A: 3, B: null } },
  ];
  const g = gateStats(games);
  assert.equal(g.B.closed, 4); assert.equal(g.B.stopped, 2); assert.equal(g.B.gamesStopped, 1); assert.equal(g.B.effectiveRate, 0.5);
  assert.equal(g.B.changed, 3); assert.equal(g.B.gamesChanged, 1);
  assert.equal(g.B.firstAttackTurnMean, 4); assert.equal(g.B.gamesWithoutAttack, 1);
  assert.equal(g.A.firstAttackTurnMean, 2.5);
  assert.equal(gateStats([{ gameId: "x" }]), null);
  const none = { A: {}, B: {} };
  const sw0 = { A: { n: 0, held: 0, diffFromBaseline: 0, heldRetreats: 0 }, B: { n: 0, held: 0, diffFromBaseline: 0, heldRetreats: 0 } };
  const treat = [
    { gameId: "g1", logHashNorm: "t1", promotions: none, lookPromotions: none, switches: sw0, lookSwitches: null, gate: { A: null, B: { closed: 1, stopped: 1 } } },
    { gameId: "g2", logHashNorm: "t2", promotions: none, lookPromotions: none, switches: sw0, lookSwitches: null, gate: { A: null, B: { closed: 1, stopped: 0, changed: 1 } } },
    { gameId: "g3", logHashNorm: "t3", promotions: none, lookPromotions: none, switches: sw0, lookSwitches: null, gate: { A: null, B: { closed: 1, stopped: 0, changed: 0 } } },
  ];
  const ctrl = [{ gameId: "g1", logHashNorm: "c1" }, { gameId: "g2", logHashNorm: "c2" }, { gameId: "g3", logHashNorm: "c3" }];
  assert.deepEqual(logDiffCauses(treat, ctrl), { logDiffGames: 3, realPromotion: 0, lookaheadOnly: 0, other: 1, realSwitch: 0, realGate: 2 });
});

test("手貼りの判断と最初の攻撃者（CLI 1.9.0）: 違う対象の回数・試合、最初の攻撃者の内訳、どれかの判断が違った試合", () => {
  const sw = (d) => ({ n: 1, held: 0, diffFromBaseline: d, heldRetreats: 0 });
  const games = [
    { gameId: "g1", attaches: { A: { n: 5, diffFromBaseline: 2 }, B: { n: 4, diffFromBaseline: 0 } }, lookAttaches: { A: { n: 9, diffFromBaseline: 3 }, B: null }, firstAttacker: { A: "リーリエのピッピex", B: "ドラメシヤ" }, switches: { A: sw(0), B: sw(0) }, promotions: { A: {}, B: {} } },
    { gameId: "g2", attaches: { A: { n: 3, diffFromBaseline: 0 }, B: { n: 4, diffFromBaseline: 0 } }, lookAttaches: null, firstAttacker: { A: null, B: "ドラメシヤ" }, switches: { A: sw(1), B: sw(0) }, promotions: { A: {}, B: {} } },
    { gameId: "g3", attaches: { A: { n: 3, diffFromBaseline: 0 }, B: { n: 4, diffFromBaseline: 0 } }, lookAttaches: null, firstAttacker: { A: "タケルライコex", B: "ドラパルトex" }, switches: { A: sw(0), B: sw(0) }, promotions: { A: { attackKO: { n: 1, multi: 1, diffFromBaseline: 1 } }, B: {} } },
  ];
  const a = attackerStats(games);
  assert.equal(a.A.attachDecisions, 11); assert.equal(a.A.attachDiff, 2); assert.equal(a.A.gamesWithAttachDiff, 1); assert.equal(a.A.lookAttachDiff, 3);
  assert.deepEqual(a.A.firstAttacker, { "リーリエのピッピex": 1, "なし": 1, "タケルライコex": 1 });
  assert.equal(a.A.judgementsEffective, 3); assert.equal(a.B.judgementsEffective, 0);
  assert.deepEqual(a.B.firstAttacker, { "ドラメシヤ": 2, "ドラパルトex": 1 });
  assert.equal(attackerStats([{ gameId: "x" }]), null);
  const none = { A: {}, B: {} };
  const sw0 = { A: sw(0), B: sw(0) };
  const g0 = { A: { closed: 0, stopped: 0, changed: 0 }, B: { closed: 0, stopped: 0, changed: 0 } };
  const treat = [
    { gameId: "g1", logHashNorm: "t1", promotions: none, lookPromotions: none, switches: sw0, lookSwitches: null, gate: g0, attaches: { A: { n: 1, diffFromBaseline: 1 }, B: null }, lookAttaches: null },
    { gameId: "g2", logHashNorm: "t2", promotions: none, lookPromotions: none, switches: sw0, lookSwitches: null, gate: g0, attaches: { A: { n: 1, diffFromBaseline: 0 }, B: null }, lookAttaches: { A: { n: 1, diffFromBaseline: 1 }, B: null } },
  ];
  const ctrl = [{ gameId: "g1", logHashNorm: "c1" }, { gameId: "g2", logHashNorm: "c2" }];
  assert.deepEqual(logDiffCauses(treat, ctrl), { logDiffGames: 2, realPromotion: 0, lookaheadOnly: 1, other: 0, realSwitch: 0, realGate: 0, realAttach: 1 });
});
