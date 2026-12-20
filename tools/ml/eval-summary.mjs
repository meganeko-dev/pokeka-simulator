// eval-model.mjs の出力（jsonl、条件ごとに1ファイル）をまとめる。対にした勝率の差と95%区間、勝率と Wilson 区間、失敗、試合の中の一致率。
//   node tools/ml/eval-summary.mjs a.jsonl b.jsonl ...
import fs from "node:fs";
import { meanCI, wilson } from "../selfplay/stats.mjs";

const out = [];
for (const file of process.argv.slice(2)) {
  const rows = fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
  const diffs = [], byDeck = { A: [], B: [] }, bySeed = new Map();
  let mw = 0, mn = 0, tw = 0, tn = 0, fails = { model: 0, teacher: 0 }, retries = { model: 0, teacher: 0 }, subs = 0;
  const agree = {}, nk = {};
  const primary = { model: {}, teacher: {} };
  for (const r of rows) {
    if (r.model.status !== "ok") fails.model++;
    if (r.teacher.status !== "ok") fails.teacher++;
    retries.model += r.model.retries; retries.teacher += r.teacher.retries; subs += r.model.substitutions || 0;
    for (const [k, v] of Object.entries(r.model.n || {})) { nk[k] = (nk[k] || 0) + v; agree[k] = (agree[k] || 0) + ((r.model.agree || {})[k] || 0); }
    if (r.model.youWin != null) { mw += r.model.youWin; mn++; primary.model[r.model.primary] = (primary.model[r.model.primary] || 0) + 1; }
    if (r.teacher.youWin != null) { tw += r.teacher.youWin; tn++; primary.teacher[r.teacher.primary] = (primary.teacher[r.teacher.primary] || 0) + 1; }
    if (r.model.youWin != null && r.teacher.youWin != null) { const d = r.model.youWin - r.teacher.youWin; diffs.push(d); byDeck[r.modelDeck].push(d); if (!bySeed.has(r.seed)) bySeed.set(r.seed, []); bySeed.get(r.seed).push(d); }
  }
  const tot = Object.values(nk).reduce((s, x) => s + x, 0), hit = Object.values(agree).reduce((s, x) => s + x, 0);
  const r0 = rows[0] || {};
  out.push({
    file, a: r0.a, b: r0.b, teacherLook: r0.look, games: rows.length, pairs: diffs.length,
    diff: meanCI(diffs), diffBySeed: meanCI([...bySeed.values()].map((v) => v.reduce((x, y) => x + y, 0) / v.length)), diffModelA: meanCI(byDeck.A), diffModelB: meanCI(byDeck.B),
    modelWinRate: mn ? { rate: mw / mn, ci: wilson(Math.round(mw), mn) } : null,
    teacherWinRate: tn ? { rate: tw / tn, ci: wilson(Math.round(tw), tn) } : null,
    failures: fails, retries, substitutions: subs,
    inGameAgreement: { all: tot ? hit / tot : null, action: nk.action ? agree.action / nk.action : null, decisions: tot },
    endings: primary,
  });
}
console.log(JSON.stringify(out, null, 1));
