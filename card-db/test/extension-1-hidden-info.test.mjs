// エンジン拡張 第1弾のカードがある盤面で、CPU の判断が非公開情報に左右されないこと
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const K = "メガガルーラex", C = (n) => Array(n).fill("psychic");
const BOARDS = {
  "ガチグマ ex（実効コスト）": [["ドロンチ", K], [{ n: "ガチグマ アカツキex", e: C(3) }], { prizes: { you: 4, cpu: 4 }, hand: { cpu: ["基本超エネルギー"] } }],
  "キュレム（アンチプラズマ）": [[K, "ドロンチ"], [{ n: "キュレム", e: ["fire"] }, "キュレム"], { trash: { you: ["アクロマの執念"] }, hand: { cpu: ["基本水エネルギー"] } }],
  "夜の鉱山とツールスクラッパー": [[{ n: "ドラパルトex", tool: "ふうせん" }], [{ n: "ドラパルトex", e: ["fire", "psychic"] }, K], { stadium: "夜の鉱山", hand: { cpu: ["ツールスクラッパー", "基本炎エネルギー"] } }],
  "メガサメハダー（ダメカンの条件）": [[K], [{ n: "メガサメハダーex", dmg: 50, e: ["dark", "dark"] }, "レジギガス"], { hand: { cpu: ["基本悪エネルギー"] } }],
};
for (const [name, [you, cpu, opts]] of Object.entries(BOARDS)) {
  test("相手の手札・両者の山札・サイドの中身を入れ替えても、CPU の1手は同じ: " + name, () => {
    const pick = (secret) => {
      const h = (n) => Array(n).fill(secret);
      const b = board(you, cpu, { ...opts, turn: "cpu", hand: { ...opts.hand, you: h(5) }, deck: { you: h(20), cpu: h(20) } });
      for (const k of ["you", "cpu"]) b.S[k].prizes.forEach((c) => { c.name = secret; c.kind = b.win.kindOfName(secret); });
      const v = b.win.projectView(b.S, "cpu");
      return JSON.stringify(b.win.cpuChooseAction(v, b.win.legalMoves(v, "cpu"), "cpu", {}));
    };
    const a = pick("基本草エネルギー");
    assert.ok(a && a !== "null", "何か1手を選ぶ");
    for (const s of ["アクロマの執念", "ドラパルトex", "ふうせん"]) assert.equal(pick(s), a, s);
  });
}
