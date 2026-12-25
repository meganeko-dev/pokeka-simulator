// WP-1 計測専用。カタログの効果プログラムを再帰的にたどり、山札サーチとシャッフルの手順を数える。
// 使い方: node tools/wp1-measure/count-search-shuffle.mjs
// 数え方: 各アクションの effectProgram の中の、op を持つオブジェクトをすべて（入れ子・分岐の中も）数える。
// 「シャッフルあり」は、同じプログラムのどこかに shuffleDeck がある、という意味で、
// サーチの後に必ず通ることまでは示さない（辞退・分岐で通らない経路は WP-1B の B3 で確かめる）。
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import crypto from "node:crypto";
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const src = fs.readFileSync(path.join(root, "js/catalog-snapshot.js"), "utf8");
const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(src, ctx);
const SNAP = ctx.window.CATALOG_SNAPSHOT;
const ops = {}, withSearch = [], noShuffle = [];
const walk = (v, out) => { if (Array.isArray(v)) v.forEach((x) => walk(x, out)); else if (v && typeof v === "object") { if (v.op) out.push(v.op); for (const k in v) walk(v[k], out); } };
for (const a of SNAP.actions) {
  const o = []; walk(a.effectProgram, o); o.forEach((x) => (ops[x] = (ops[x] || 0) + 1));
  if (o.includes("searchDeck")) { withSearch.push(a.id); if (!o.includes("shuffleDeck")) noShuffle.push(a.id); }
}
const names = {}; for (const d of SNAP.definitions) names[d.name] = (names[d.name] || 0) + 1;
console.log(JSON.stringify({
  catalogSnapshotSha256: crypto.createHash("sha256").update(src).digest("hex"),
  definitions: SNAP.definitions.length, actions: SNAP.actions.length,
  programsWithSearchDeck: withSearch.length, searchDeckSteps: ops.searchDeck || 0, shuffleDeckSteps: ops.shuffleDeck || 0,
  programsWithSearchButNoShuffle: noShuffle, sameNameDefinitions: Object.entries(names).filter((x) => x[1] > 1).map((x) => x[0]),
}, null, 1));
