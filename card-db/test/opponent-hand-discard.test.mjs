// 相手の手札をトラッシュする効果: カードは持ち主（相手）のトラッシュに入る（2aのゲートB、判断2）
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const names = (a) => Array.from(a, (c) => c.name);
const idx = (b) => b.win.pk("メガアブソルex").attacks.findIndex((a) => a.n === "あくのかぎづめ");
const ABSOL = { n: "メガアブソルex", e: ["dark", "dark", "dark"] }, HAND = ["ハイダイ", "ドロンチ", "シアノ"];

function check(b, me, opp, before) {
  assert.equal(b.S[opp].hand.length, 2);
  assert.equal(b.S[opp].trash.length, 1);
  assert.deepEqual(names(b.S[me].trash), []);
  assert.deepEqual([...names(b.S[opp].hand), ...names(b.S[opp].trash)].sort(), before.slice().sort());
}

test("あくのかぎづめ: 自分が使うと、相手のトラッシュに入る", () => {
  const b = board([ABSOL], ["メガガルーラex", "ドロンチ"], { hand: { cpu: HAND }, auto: { you: true } });
  b.win.execAttack(idx(b));
  check(b, "you", "cpu", HAND);
});

test("あくのかぎづめ: CPUが使うと、人のトラッシュに入る", () => {
  const b = board(["メガガルーラex", "ドロンチ"], [ABSOL], { hand: { you: HAND }, turn: "cpu" });
  b.win.execCpuAttack(idx(b));
  check(b, "cpu", "you", HAND);
});

test("自分の手札をトラッシュする効果は、これまでどおり自分のトラッシュに入る", () => {
  const b = board([{ n: "ロケット団のドンカラス", e: ["dark", "dark"] }], ["メガガルーラex"], { hand: { you: ["ロケット団のアテナ", "ハイダイ"] }, auto: { you: true } });
  b.win.execAttack(b.win.pk("ロケット団のドンカラス").attacks.findIndex((a) => a.n === "ロケットフェザー"));
  assert.deepEqual(names(b.S.you.trash), ["ロケット団のアテナ"]);
  assert.equal(b.S.cpu.trash.length, 0);
});
