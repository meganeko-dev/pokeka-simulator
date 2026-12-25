// 状態の組の点が少なかった種別（B7 第1.3節）を、その種別がよく出る対面で集める（WP-2 準備の4）。
//   node tools/decision-env/pairs-lowkinds.mjs --seed-start 9300 --games 40 --out out.json
// 対面ごと・先読みあり／なしごとに、シードを games 本ずつ回し、onlyKinds の判断の点だけで組を作る。
import fs from "node:fs";
import { loadSources, repoRoot } from "../selfplay/engine-host.mjs";
import { samplePairs } from "./observation-pairs.mjs";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
export const LOW_KINDS = ["retreatPayment", "chooseOption", "benchOverflow", "optional", "promote:catalogKO"];
// 種別がよく出る対面（B7 の網羅の表の生の要約で到達の多い組）と、軸9で使う別のデッキ
export const SET_TABLE = {
  exca: [["mega-excadrill-v1", "basicbox-v3"], "dragapult-fire-v2"], // chooseOption・optional・benchOverflow
  tox: [["toxtricity-v1", "basicbox-v3"], "dragapult-fire-v2"], // retreatPayment・benchOverflow
  shark: [["mega-sharpedo-v1", "basicbox-v3"], "raging-bolt-v1"], // benchOverflow・retreatPayment
  main: [["dragapult-fire-v2", "basicbox-v3"], "raging-bolt-v1"], // promote:catalogKO
  drapa: [["dragapult-fire-v2", "dragapult-fire-v2"], "basicbox-v3"], // promote:catalogKO
  alakazam: [["alakazam-dusknoir-v1", "basicbox-v3"], "dragapult-fire-v2"], // optional（学習対象の外のデッキ。観測の作り方はデッキに依らない）
};
const SETS = (arg("sets", "exca,tox,shark")).split(",").map((k) => SET_TABLE[k]);
const R = repoRoot(), loaded = loadSources(R);
const start = +arg("seed-start", 9300), games = +arg("games", 20), out = arg("out", null);
const all = { runs: [], byKind: {}, axes: {}, positives: {}, points: 0, trackerChecks: 0, trackerBad: [], restoredSame: true, provenance: {}, examples: [] };
let seed = start;
for (const [mu, otherDeck] of SETS) for (const look of [false, true]) {
  const seeds = Array.from({ length: games }, () => seed++);
  const t0 = Date.now();
  const r = samplePairs({ root: R, loaded, seeds, perGame: 40, look, matchup: mu, otherDeck, onlyKinds: LOW_KINDS, maxPerKind: 1e9 });
  all.runs.push({ matchup: mu.join(" vs "), look, seeds: [seeds[0], seeds[seeds.length - 1]], byKind: r.byKind, restoredSame: r.restoredSame, trackerBad: r.trackerBad.length, sec: Math.round((Date.now() - t0) / 1000) });
  all.points += r.points; all.trackerChecks += r.trackerChecks; all.restoredSame &&= r.restoredSame; all.trackerBad.push(...r.trackerBad.slice(0, 5)); all.examples.push(...r.examples.slice(0, 5));
  for (const [k, v] of Object.entries(r.byKind)) all.byKind[k] = (all.byKind[k] || 0) + v;
  for (const [k, a] of Object.entries(r.axes)) { const t = all.axes[k] || (all.axes[k] = { n: 0, obsDiffer: 0, idsDiffer: 0, teacherDiffer: 0 }); for (const f of Object.keys(t)) t[f] += a[f]; }
  for (const [k, p] of Object.entries(r.positives)) { const t = all.positives[k] || (all.positives[k] = { n: 0, changed: 0 }); t.n += p.n; t.changed += p.changed; }
  for (const [k, v] of Object.entries(r.provenance)) all.provenance[k] = (all.provenance[k] || 0) + v;
  console.log(JSON.stringify(all.runs[all.runs.length - 1]));
}
if (out) fs.writeFileSync(out, JSON.stringify(all, null, 1));
console.log(JSON.stringify({ points: all.points, byKind: all.byKind, restoredSame: all.restoredSame, trackerChecks: all.trackerChecks, trackerBad: all.trackerBad.length, provenance: all.provenance }));
for (const [k, a] of Object.entries(all.axes)) console.log(k, JSON.stringify(a));
