// エンジン拡張 第2弾 2a: メガレックウザexのデッキの行動（seed の宣言をエンジンで動かす）
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const names = (a) => Array.from(a, (c) => c.name);
const DECK = [...Array(6).fill("ドロンチ"), "ハイダイ", "基本雷エネルギー", "ジャッジマン", "基本炎エネルギー"];
const E = (t, n) => Array(n).fill(t);

function playRayquaza(auto) {
  const b = board(["メガガルーラex"], ["ドロンチ"], { hand: { you: ["メガレックウザex"] }, deck: { you: DECK }, auto: { you: auto } });
  const r = b.win.applyMove(b.S, { type: "playBasic", player: "you", handIndex: 0, cardName: "メガレックウザex", auto });
  assert.ok(r.ok, r.reason);
  if (auto) b.drain();
  return b;
}

test("ストームエメラルダ: 場全体の炎と雷×50。見積もりも同じ", () => {
  const b = board([{ n: "メガレックウザex", e: ["fire", "lightning", "water"] }, { n: "ドロンチ", e: E("fire", 2) }], ["メガガルーラex"]);
  const n = b.win.pk("メガレックウザex").attacks[0].n;
  assert.equal(b.dmg(n), 200);
  assert.equal(b.est(n), 200);
});

test("ブレイズバースト: 130＋相手がとったサイド×50", () => {
  const b = board(["レシラムex"], ["メガガルーラex"], { prizes: { you: 6, cpu: 4 } });
  const a = b.win.pk("レシラムex").attacks.find((x) => x.dmg === 130);
  assert.equal(b.dmg(a.n), 230);
});

test("はしゃのほうこう（人）: 使うと決めてから山札を見て、基本エネルギーだけを選んでつける", () => {
  const b = playRayquaza(false), ray = b.S.you.bench[0];
  assert.match(b.S.pending.catalogLabel, /使いますか/);
  b.win.completePending(["__use__"]);
  const p = b.S.pending;
  assert.equal(p.candidates.length, 4);
  assert.deepEqual(Array.from(p.candidates).filter((c) => !c.disabled).map((c) => c.label).sort(), ["基本炎エネルギー", "基本雷エネルギー"].sort());
  b.win.completePending([p.candidates.find((c) => c.label === "基本炎エネルギー").value]);
  assert.deepEqual(names(ray.energies), ["基本炎エネルギー"]);
  assert.equal(b.S.you.deck.length, DECK.length - 1);
  assert.deepEqual(names(b.S.you.deck.slice(3)), E("ドロンチ", 6));
});

test("はしゃのほうこう（人）: 使わないなら山札は動かない", () => {
  const b = playRayquaza(false);
  b.win.completePending(["__decline__"]);
  assert.equal(b.S.pending, null);
  assert.deepEqual(names(b.S.you.deck), DECK);
});

test("はしゃのほうこう（自動）: 基本エネルギー1枚をつける", () => {
  assert.equal(playRayquaza(true).S.you.bench[0].energies.length, 1);
});

test("マツバの確信: 手札1枚をトラッシュし、相手のベンチの数ぶん引く", () => {
  const b = board(["メガガルーラex"], ["ドロンチ", "ドロンチ", "ドロンチ"], { hand: { you: ["ドロンチ", "ドロンチ"] }, auto: { you: true } });
  b.win.applyTrainer("マツバの確信", "you"); b.drain();
  assert.equal(b.S.you.hand.length, 3);
  assert.equal(b.S.you.trash.length, 1);
});

test("ぼうけんのランタン: 基本炎と基本雷を1枚ずつ手札に加える", () => {
  const b = board(["メガガルーラex"], ["ドロンチ"], { deck: { you: DECK }, auto: { you: true } });
  b.win.applyTrainer("ぼうけんのランタン", "you"); b.drain();
  assert.deepEqual(names(b.S.you.hand).sort(), ["基本炎エネルギー", "基本雷エネルギー"].sort());
});

test("こんじきのほのお: 手札の基本炎とベンチの「ヒビキの」が要る。2枚までつける", () => {
  const mk = (hand, bench) => board(["ヒビキのホウオウex", ...bench], ["ドロンチ"], { hand: { you: hand }, auto: { you: true } });
  const ok = (b) => b.win.abilityMoveState(b.S, "you", b.S.you.active, "active").ok;
  assert.equal(ok(mk([], ["ヒビキのホウオウex"])), false);
  assert.equal(ok(mk(["基本炎エネルギー"], ["ドロンチ"])), false);
  const b = mk(E("基本炎エネルギー", 3), ["ヒビキのホウオウex"]);
  assert.equal(ok(b), true);
  b.win.applyMove(b.S, { type: "useAbility", player: "you", zone: "active", idx: 0, auto: true }); b.drain();
  assert.equal(b.S.you.bench[0].energies.length, 2);
  assert.equal(ok(b), false, "1回だけ");
});
