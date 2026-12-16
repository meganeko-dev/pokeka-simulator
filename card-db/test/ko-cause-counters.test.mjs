// きぜつの原因: ワザの効果で「ダメカンをのせて」きぜつさせたときは、「ワザのダメージ」によるきぜつではない。
import test from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const dive = (foe, opts) => {
  const b = board([{ n: "ドラパルトex", e: ["fire", "psychic"] }, "ドロンチ"], foe, { auto: { you: true }, ...opts });
  const m = Array.from(b.win.legalMoves(b.S, "you")).find((x) => x.type === "attack" && x.attackName === "ファントムダイブ");
  b.win.applyMove(b.S, { type: "attack", player: "you", attackIndex: m.attackIndex }); b.drain();
  return b;
};
const LEGACY = ["レガシーエネルギー"];
const koMark = (b) => b.S.cpu.koByAttackDamageDuringOpponentTurnAtOwnTurns;

test("ベンチにダメカンをのせてきぜつさせたとき: レガシーエネルギーは働かず、使った記録も残らない", () => {
  const b = dive(["メガスターミーex", { n: "レシラムex", dmg: 200, e: LEGACY }]);
  assert.ok(Array.from(b.S.cpu.trash, (c) => c.name).includes("レシラムex"));
  assert.equal(b.S.you.prizes.length, 4);
  assert.ok(!(b.S.cpu.usedOncePerGame || {})["レガシーエネルギー"]);
  assert.equal(koMark(b), undefined); // 「ワザのダメージできぜつしていたなら」（コライドンex）に数えない
  assert.equal(b.S.cpu.koDuringOpponentTurnAtOwnTurns, b.S.cpu.ownTurns); // きぜつしたことは残る
});

test("ワザのダメージできぜつしたバトル場のポケモンには、今までどおり働く", () => {
  const b = dive([{ n: "レシラムex", dmg: 100, e: LEGACY }, "メガスターミーex"]);
  assert.equal(b.S.you.prizes.length, 5);
  assert.equal(koMark(b), b.S.cpu.ownTurns);
});

test("バトル場とベンチが同時にきぜつしたとき: 原因は1匹ずつ決まる", () => {
  const b = dive([{ n: "レシラムex", dmg: 100 }, { n: "レシラムex", dmg: 200, e: LEGACY }, "メガスターミーex"]);
  assert.equal(b.S.you.prizes.length, 2);
  assert.equal(koMark(b), b.S.cpu.ownTurns);
  assert.deepEqual(Array.from(b.S.cpu.koNames.list, (k) => k.cause), ["attackDamage", null]);
});
