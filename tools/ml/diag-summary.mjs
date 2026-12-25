// 切り分け（WP2-DIAG-1）のまとめ。種別を教師に任せた試合を、同じシード・同じ側・同じ先攻の「モデルだけ」の試合と対にする。
//   node tools/ml/diag-summary.mjs base.jsonl run1.jsonl run2.jsonl ...
// base はモデルだけ（--teacher-kinds 無し）で、教師どうしの試合も入っている物。
// 出す物: 取り戻した差（任せた試合 − モデルだけ、ポイント、シード単位の95%区間）、教師との残りの差（任せた試合 − 教師）、
// 取り戻した割合（取り戻した差の平均 ÷ 教師とモデルだけの差の平均）、1試合あたり任せた判断の数、失敗。
import fs from "node:fs";
import { meanCI } from "../selfplay/stats.mjs";

const read = (f) => fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const key = (r) => r.seed + "/" + r.aSide + "/" + r.first;
const bySeedMean = (pairs) => {
  const m = new Map();
  for (const [seed, d] of pairs) { if (!m.has(seed)) m.set(seed, []); m.get(seed).push(d); }
  return [...m.values()].map((v) => v.reduce((x, y) => x + y, 0) / v.length);
};
const pt = (c) => (c ? { mean: +(c.mean * 100).toFixed(2), lo: +(c.lo * 100).toFixed(2), hi: +(c.hi * 100).toFixed(2), n: c.n } : null);

export function summarize(baseRows, runRows) {
  const base = new Map(baseRows.map((r) => [key(r), r]));
  const rec = { all: [], A: [], B: [] }, rest = { all: [], A: [], B: [] }, gap = { all: [] };
  let fails = 0, retries = 0, taken = 0, games = 0, missing = 0;
  for (const r of runRows) {
    games++;
    if (r.model.status !== "ok") fails++;
    retries += r.model.retries || 0;
    taken += Object.values(r.model.taken || {}).reduce((s, x) => s + x, 0);
    const b = base.get(key(r));
    if (!b) { missing++; continue; }
    if (r.model.youWin == null || b.model.youWin == null || !b.teacher || b.teacher.youWin == null) continue;
    const d = r.model.youWin - b.model.youWin, t = r.model.youWin - b.teacher.youWin;
    for (const g of ["all", r.modelDeck]) { rec[g].push([r.seed, d]); rest[g].push([r.seed, t]); }
    gap.all.push([r.seed, b.teacher.youWin - b.model.youWin]);
  }
  const m = (xs) => xs.reduce((s, x) => s + x[1], 0) / (xs.length || 1);
  return {
    games, failures: fails, retries, missing, takenPerGame: +(taken / (games || 1)).toFixed(2),
    recovered: pt(meanCI(bySeedMean(rec.all))), recoveredModelA: pt(meanCI(bySeedMean(rec.A))), recoveredModelB: pt(meanCI(bySeedMean(rec.B))),
    vsTeacher: pt(meanCI(bySeedMean(rest.all))), vsTeacherModelA: pt(meanCI(bySeedMean(rest.A))), vsTeacherModelB: pt(meanCI(bySeedMean(rest.B))),
    share: gap.all.length && m(gap.all) ? +(m(rec.all) / m(gap.all)).toFixed(3) : null,
  };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const [baseFile, ...runs] = process.argv.slice(2);
  const baseRows = read(baseFile);
  const out = { base: baseFile, gapTeacherMinusModel: summarize(baseRows, baseRows.map((r) => ({ ...r, model: r.teacher })) ).recovered, runs: {} };
  for (const f of runs) out.runs[f.split("/").pop()] = summarize(baseRows, read(f));
  console.log(JSON.stringify(out, null, 1));
}
