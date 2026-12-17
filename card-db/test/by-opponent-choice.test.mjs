// 「バトル場に出すポケモンは相手が選ぶ」効果（byOpponent）は、相手が選ぶ（docs/same-name-cards-report-2026-12-18.md 4.1）
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const attack = (b, key, name) => {
  const m = b.win.legalMoves(b.S, key).find((x) => x.type === "attack" && x.attackName === name);
  assert.ok(m && m.legal, name);
  b.win.applyMove(b.S, m); b.drain();
};

test("人が使うと、相手（CPU）が自分のベンチから選ぶ。選択画面は出ない", () => {
  const b = board([{ n: "メタグロス", e: ["metal"] }], ["メガサメハダーex", "ドラメシヤ", { n: "ニャースex", e: ["colorless"] }]);
  attack(b, "you", "はねかえす");
  assert.equal(b.S.pending, null);
  assert.equal(b.S.cpu.active.name, "ニャースex"); // 次のポケモンを選ぶときと同じ点数（ワザを使える方）
  assert.deepEqual(b.S.cpu.bench.map((p) => p.name).sort(), ["ドラメシヤ", "メガサメハダーex"].sort());
});

test("CPUが使うと、人に選択画面が出て、選んだポケモンがバトル場に出る", () => {
  const b = board(["メガサメハダーex", "ドラメシヤ", "ニャースex"], [{ n: "メタグロス", e: ["metal"] }], { turn: "cpu" });
  attack(b, "cpu", "はねかえす");
  const p = b.S.pending;
  assert.equal(p.responder, "you");
  assert.deepEqual(Array.from(p.candidates, (c) => c.label), ["自分の ドラメシヤ（HP残り70）", "自分の ニャースex（HP残り170）"]);
  b.win.applyMove(b.S, { type: "resolvePending", player: "you", selection: [p.candidates[0].value] }); b.drain();
  assert.equal(b.S.you.active.name, "ドラメシヤ");
});

test("ベイリーフ「つきとばす」も同じ", () => {
  const b = board(["メガサメハダーex", "ドラメシヤ", "ニャースex"], [{ n: "ベイリーフ", e: ["grass", "grass", "grass"] }], { turn: "cpu" });
  const name = Array.from(b.win.pk("ベイリーフ").attacks, (a) => a.n).find((n) => n === "つきとばす");
  assert.ok(name);
  attack(b, "cpu", name);
  assert.equal(b.S.pending.responder, "you");
});

test("先読みの中（両側とも自動）では止まらない", () => {
  const b = board(["メガサメハダーex", "ドラメシヤ", "ニャースex"], [{ n: "メタグロス", e: ["metal"] }], { turn: "cpu", auto: { you: true } });
  attack(b, "cpu", "はねかえす");
  assert.equal(b.S.pending, null);
  assert.notEqual(b.S.you.active.name, "メガサメハダーex");
});
