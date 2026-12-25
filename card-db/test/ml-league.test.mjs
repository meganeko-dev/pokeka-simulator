// 直接対戦のリーグの試験: 割り当ての釣り合いと、集計。
import { test } from "node:test";
import assert from "node:assert/strict";
import { pairsOf, schedule } from "../../tools/ml/league-run.mjs";
import { summarize } from "../../tools/ml/league-summary.mjs";

test("リーグの割り当て: 総当たりで、X は席・デッキ・先攻の8通りを1回ずつ受け持つ", () => {
  assert.deepEqual(pairsOf(["r", "p", "q"]), [["r", "p"], ["r", "q"], ["p", "q"]]);
  const g = schedule("p", "q");
  assert.equal(new Set(g.map((x) => [x.xSeat, x.xDeck, x.xFirst].join())).size, 8);
  for (const x of g) {
    assert.equal(x.seats[x.xSeat], "p");
    assert.equal(x.xDeck === "A", x.aSide === x.xSeat);
    assert.equal(x.xFirst, x.first === x.xSeat);
  }
});

test("リーグの集計: 失敗は勝率から外し、相手側の成績は裏返す。区間はシードを単位にする", () => {
  const row = (seed, xWin, xDeck) => ({ x: "p", y: "q", a: "A1", b: "B1", seed, xDeck, xFirst: true, xWin, status: xWin == null ? "failed" : "ok", retries: 0, subs: 0 });
  const s = summarize([row(1, 1, "A1"), row(1, 0, "B1"), row(2, 1, "A1"), row(2, 1, "B1"), row(3, null, "A1")]);
  assert.equal(s.failed, 1);
  assert.deepEqual([s.pairs["p 対 q"].all.games, s.pairs["p 対 q"].all.seeds, s.pairs["p 対 q"].all.win], [4, 2, 0.75]);
  assert.equal(s.players.q.win, 0.25);
  assert.equal(s.pairs["p 対 q"].deck["A1:A"].win, 1);
  assert.equal(s.pairs["p 対 q"].deck["A1:B"].win, 0.5);
});
