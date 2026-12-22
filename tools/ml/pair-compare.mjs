// eval-model.mjs の出力2つを、同じシード・側・先攻で対にして、勝ちの差（x − y）をシード単位の95%区間で出す。
//   node tools/ml/pair-compare.mjs --x a.jsonl [--x-side model] --y b.jsonl [--y-side model|teacher]
// 側: model はモデルの試合（row.model）、teacher は同じシードの教師どうしの試合（row.teacher）。
// 案4 の途中の評価は、モデルの試合だけを回し（--no-teacher）、教師の行は段4A の評価のファイルから取る（同じシードの教師どうしは同じ試合）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { meanCI } from "../selfplay/stats.mjs";

const keyOf = (r) => `${r.seed}|${r.aSide}|${r.first}`;
function load(file, side) {
  const m = new Map();
  for (const l of fs.readFileSync(file, "utf8").split("\n")) {
    if (!l) continue;
    const r = JSON.parse(l), g = r[side];
    if (!g) throw new Error(`${file} に ${side} の試合が無い`);
    m.set(keyOf(r), { seed: r.seed, modelDeck: r.modelDeck, win: g.youWin });
  }
  return m;
}

export function pairCompare(xFile, xSide, yFile, ySide) {
  const X = load(xFile, xSide), Y = load(yFile, ySide);
  const bySeed = new Map(), byDeck = { A: new Map(), B: new Map() };
  let pairs = 0, missing = 0;
  const add = (m, s, d) => { if (!m.has(s)) m.set(s, []); m.get(s).push(d); };
  for (const [k, x] of X) {
    const y = Y.get(k);
    if (!y) { missing++; continue; }
    if (x.win == null || y.win == null) continue;
    const d = x.win - y.win;
    add(bySeed, x.seed, d); add(byDeck[x.modelDeck], x.seed, d); pairs++;
  }
  const avg = (m) => [...m.values()].map((v) => v.reduce((a, b) => a + b, 0) / v.length);
  return { pairs, missing, diffBySeed: meanCI(avg(bySeed)), diffBySeedModelA: meanCI(avg(byDeck.A)), diffBySeedModelB: meanCI(avg(byDeck.B)) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  console.log(JSON.stringify(pairCompare(arg("x"), arg("x-side", "model"), arg("y"), arg("y-side", "model"))));
}
