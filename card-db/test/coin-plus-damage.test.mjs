// 「コインを投げてオモテなら追加」のワザは、基本のダメージに足す（以前は基本のダメージが抜けていた）
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

function damages(name, attack) {
  const b = board([name], [name.startsWith("リオル") ? "メガサメハダーex" : "メガガルーラex"]); // 弱点にならない相手
  return ["ウラ", "オモテ"].map((side) => { b.win.rng = () => (side === "オモテ" ? 0 : 0.99); return b.dmg(attack); });
}
const shown = (name, attack) => { const b = board([name], ["メガサメハダーex"]), a = b.attackOf(b.S.you.active, attack); return [b.win.attackDamageShort(a), b.win.attackDamagePreviewText(a)]; };

test("10＋・20＋のワザ: ウラなら基本、オモテなら追加される", () => {
  assert.deepEqual(damages("リオル（SVM-064）", "でんこうせっか"), [10, 30]);
  assert.deepEqual(damages("サボネア", "はねとばす"), [10, 20]);
  assert.deepEqual(damages("キュワワー", "じゃれつく"), [20, 40]);
  assert.deepEqual(shown("リオル（SVM-064）", "でんこうせっか"), ["10+", "10+（コインを1回投げ、オモテ×20追加）"]);
});

test("オモテの数だけで決まるワザは変わらない", () => {
  assert.deepEqual(damages("イルカマン", "ダブルアタック"), [0, 180]);
  assert.deepEqual(damages("ヤヤコマ", "ふいをつく"), [0, 30]);
  assert.deepEqual(shown("イルカマン", "ダブルアタック"), ["90×", "コインを2回投げ、オモテ×90ダメージ"]);
});
