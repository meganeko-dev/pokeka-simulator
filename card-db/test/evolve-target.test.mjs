// 人の進化: 進化元が2匹以上いるとき、どのポケモンを進化させるかを選べる。
import test from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const FOE = ["メガガルーラex", "ドロンチ"];
const mk = (opts = {}) => board(["ドラメシヤ", "ドラメシヤ", { n: "ドラメシヤ", e: ["psychic"] }, "ビクティニ"], FOE, { hand: { you: ["基本草エネルギー", "ドロンチ"] }, ...opts });
const evolve = (b, target) => b.win.applyMove(b.S, { type: "evolve", player: "you", handIndex: 1, ...(target ? { target } : {}) });
const field = (b) => [b.S.you.active, ...b.S.you.bench].map((p) => p.name);

test("手札から: 2匹以上いれば選ぶ。選んだポケモンだけが進化する", () => {
  const b = mk(); assert.ok(evolve(b).ok);
  assert.deepEqual(Array.from(b.S.pending.candidates, (c) => c.value), ["active:0", "bench:0", "bench:1"]);
  assert.equal(b.S.you.hand.length, 2); // 選ぶまで手札は減らない
  b.win.applyMove(b.S, { type: "resolvePending", player: "you", selection: { zone: "bench", idx: 1 } });
  assert.deepEqual(field(b), ["ドラメシヤ", "ドラメシヤ", "ドロンチ", "ビクティニ"]);
  assert.equal(b.S.you.bench[1].energies.length, 1); assert.equal(b.S.pending, null);
  assert.deepEqual(Array.from(b.S.you.hand, (c) => c.name), ["基本草エネルギー"]);
});

test("やめられる。1匹だけなら聞かない。この番に出したポケモンは候補にならない", () => {
  let b = mk(); evolve(b);
  b.win.applyMove(b.S, { type: "resolvePending", player: "you", selection: null });
  assert.equal(b.S.pending, null); assert.equal(b.S.you.hand.length, 2); assert.ok(!field(b).includes("ドロンチ"));
  b = mk(); b.S.you.active.enteredTurn = 3; b.S.you.bench[0].enteredTurn = 3; evolve(b);
  assert.equal(b.S.pending, null); assert.equal(b.S.you.bench[1].name, "ドロンチ");
});

test("対象を指定すると、そのポケモンが進化する。進化できない対象は断る", () => {
  let b = mk(); assert.ok(evolve(b, { zone: "bench", idx: 0 }).ok); assert.equal(field(b)[1], "ドロンチ"); assert.equal(b.S.pending, null);
  b = mk(); const r = evolve(b, { zone: "bench", idx: 2 }); assert.equal(r.ok, false); assert.equal(b.S.you.hand.length, 2);
  b.S.you.bench[0].enteredTurn = 3; assert.equal(evolve(b, { zone: "bench", idx: 0 }).ok, false);
});

test("選んで進化させたときも、進化したときの特性が使える", () => {
  const b = board(["ケーシィ", "ケーシィ"], FOE, { hand: { you: ["基本草エネルギー", "ユンゲラー"] } });
  evolve(b); b.win.applyMove(b.S, { type: "resolvePending", player: "you", selection: { zone: "bench", idx: 0 } });
  assert.equal(b.S.you.bench[0].name, "ユンゲラー");
  assert.ok(b.S.pending.catalogLabel.includes("サイコドロー"));
});

test("自動側は今までどおり: 聞かずに、バトル場とエネルギーの多いポケモンを優先する", () => {
  const b = mk({ auto: { you: true } }); b.win.applyMove(b.S, { type: "evolve", player: "you", handIndex: 1, auto: true });
  assert.equal(b.S.pending, null); assert.equal(b.S.you.active.name, "ドロンチ");
});
