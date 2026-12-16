// エンジン拡張 第3弾 3b: エネルギーの支払いの計算（1か所にまとめた catalogEnergyMissing と catalogRetreatPayment）。
import test from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const { win } = board(["ドロンチ"], ["ドロンチ"]);
const missing = (units, costs) => Array.from(win.catalogEnergyMissing(units.map((t) => ({ types: [].concat(t) })), costs));
const lists = (types, max) => { let out = [[]], last = [[]]; for (let i = 0; i < max; i++) { last = last.flatMap((l) => types.map((t) => [...l, t])); out = out.concat(last); } return out; };

test("1枚が1タイプだけのとき、まとめる前の計算とすべて同じ（総当たり）", () => {
  // まとめる前の計算: タイプ指定のコストを先に、先頭から取る
  const before = (units, costs) => {
    const pool = units.slice(), out = [];
    for (const need of costs.slice().sort((x, y) => (x === "colorless") - (y === "colorless"))) {
      const i = need === "colorless" ? (pool.length ? 0 : -1) : pool.indexOf(need);
      if (i < 0) out.push(need); else pool.splice(i, 1);
    }
    return out;
  };
  const all = lists(["grass", "fire", "colorless"], 4);
  let n = 0;
  for (const u of all) for (const c of all) { n++; assert.deepEqual(missing(u, c), before(u, c), JSON.stringify([u, c])); }
  assert.equal(n, 121 * 121);
});

test("複数のタイプで払えるエネルギーは、払える組み合わせを探す", () => {
  const PD = ["psychic", "dark"];
  assert.deepEqual(missing([PD, "psychic"], ["psychic", "dark"]), []); // 先頭から取ると悪が足りなくなる並び
  assert.deepEqual(missing([PD, PD], ["psychic", "psychic"]), []);
  assert.deepEqual(missing([PD, PD], ["dark", "psychic"]), []);
  assert.deepEqual(missing([PD, "psychic"], ["dark", "dark"]), ["dark"]);
  assert.deepEqual(missing([PD, "fire"], ["fire", "colorless"]), []);
  assert.deepEqual(missing([PD], ["colorless", "dark", "colorless"]), ["colorless", "colorless"]);
  assert.deepEqual(missing([], ["grass", "colorless"]), ["grass", "colorless"]);
});

test("にげるコスト: 基本エネルギーだけなら、今までどおり最後につけたカードから", () => {
  const b = board([{ n: "ドロンチ", e: ["grass", "fire", "water"] }], ["ドロンチ"]);
  const pay = (cost) => Array.from(b.win.catalogRetreatPayment(b.S, b.S.you.active, cost), (r) => r.type);
  assert.deepEqual([0, 1, 2, 3].map(pay), [[], ["water"], ["water", "fire"], ["water", "fire", "grass"]]);
});
