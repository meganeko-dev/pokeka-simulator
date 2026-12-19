// サーチの教師の同点を、山札の並びではなくカードの定義IDの順で決める（B5 のレビューで決めた修正）。
// cpuPrizeOrder は、ハイパーボール・シアノのサーチ、カタログの山札サーチ、ベンチに出すたねの選び方で使う。
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSources, createEngine, runIn } from "../../tools/selfplay/engine-host.mjs";
import { WRAPPERS } from "../../tools/selfplay/match.mjs";

const loaded = loadSources();
function engine() { const { win } = createEngine(loaded); runIn(win, WRAPPERS); win.newGame(); return win; }

test("同点の候補は、入力の並びを逆にしても同じ順になる（定義IDの順）。同じ定義のコピーどうしは入力の順のまま", () => {
  const win = engine();
  const names = ["ラティアスex", "フェザンディピティex", "コライドンex", "ラティアスex"];
  const items = names.map((n, i) => ({ ix: i, c: { name: n, kind: "pokemon" } }));
  const order = (list) => win.cpuPrizeOrder(win.S, "cpu", list, () => 10, () => 0, 3);
  const a = order(items), b = order(items.slice().reverse());
  assert.deepEqual(a.map((x) => x.c.name), b.map((x) => x.c.name), "名前の並びが同じ");
  const ids = a.map((x) => win.catalogDefinitionId(x.c.name));
  assert.deepEqual(ids, ids.slice().sort(), "定義IDの順");
  const lat = a.filter((x) => x.c.name === "ラティアスex").map((x) => x.ix);
  assert.deepEqual(lat, [0, 3], "同じ定義のコピーは入力の順");
});

test("点数が違えば、点数の順が先（同点のときだけ定義IDの順）", () => {
  const win = engine();
  const items = [{ ix: 0, c: { name: "ラティアスex" } }, { ix: 1, c: { name: "コライドンex" } }];
  const r = win.cpuPrizeOrder(win.S, "cpu", items, (x) => (x.c.name === "ラティアスex" ? 20 : 10), () => 0, 1);
  assert.equal(r[0].c.name, "ラティアスex");
});

test("ベンチに出すたね（手の候補、cardName）も定義IDの順で決まる", () => {
  const win = engine();
  const moves = [{ type: "playBasic", cardName: "ニャースex", handIndex: 0 }, { type: "playBasic", cardName: "キチキギスex", handIndex: 1 }];
  const r1 = win.cpuPrizeOrder(win.S, "cpu", moves, () => 5, () => 0, 1).map((m) => m.cardName);
  const r2 = win.cpuPrizeOrder(win.S, "cpu", moves.slice().reverse(), () => 5, () => 0, 1).map((m) => m.cardName);
  assert.deepEqual(r1, r2);
});

test("keepInputTies のときは、同点は渡された順のまま（カタログの山札サーチは名前の順に並べてから渡す）", () => {
  const win = engine();
  const items = [{ name: "フェザンディピティex" }, { name: "コライドンex" }];
  const r = win.cpuPrizeOrder(win.S, "cpu", items, () => 1, () => 0, 1, { keepInputTies: true });
  assert.deepEqual(r.map((x) => x.name), ["フェザンディピティex", "コライドンex"]);
});
