// WP-1 計測専用。matrix.sh の出力をまとめる。使い方: node tools/wp1-measure/summarize.mjs <出力ディレクトリ>
import fs from "node:fs";
import path from "node:path";
const O = process.argv[2];
const ls = fs.readdirSync(O);
const J = (f) => JSON.parse(fs.readFileSync(path.join(O, f), "utf8"));
const q = (a, p) => { const s = a.slice().sort((x, y) => x - y); if (!s.length) return null; const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1)); };
const time = (f) => { const t = fs.readFileSync(path.join(O, f), "utf8"); const g = (re) => { const m = t.match(re); return m ? +m[1] : null; };
  return { real: g(/([\d.]+) real/), user: g(/([\d.]+) user/), sys: g(/([\d.]+) sys/), maxrss: g(/(\d+)\s+maximum resident set size/) }; };
const r2 = (x, d = 2) => (x == null ? null : +x.toFixed(d));
const out = { A: {}, B: {}, C: {}, D: {} };
// A
for (const f of ls.filter((f) => /^A-.*\.json$/.test(f))) {
  const m = f.match(/^A-(.*)-(on|off)-r(\d)\.json$/); const key = m[1] + "|" + m[2];
  const r = J(f), t = time(f.replace(/\.json$/, ".time"));
  const ms = r.games.map((g) => g.ms);
  (out.A[key] = out.A[key] || []).push({ rep: +m[3], games: r.games.length, ok: r.games.filter((g) => g.status === "ok").length, gps: r.games.length / (r.wallMs / 1000),
    msMed: q(ms, 0.5), msP95: q(ms, 0.95), msMax: Math.max(...ms), cpuPct: t.real ? (t.user + t.sys) / t.real * 100 : null, rssMB: t.maxrss ? t.maxrss / 1048576 : null, load: fs.readFileSync(path.join(O, f.replace(/\.json$/, ".load")), "utf8").trim().replace(/.*load averages?: /, "") });
}
const Asum = Object.fromEntries(Object.entries(out.A).map(([k, v]) => [k, { reps: v.length, gpsMean: r2(mean(v.map((x) => x.gps))), gpsSd: r2(sd(v.map((x) => x.gps)), 3), msMed: r2(mean(v.map((x) => x.msMed)), 0), msP95: r2(mean(v.map((x) => x.msP95)), 0), msMax: r2(Math.max(...v.map((x) => x.msMax)), 0), cpuPct: r2(mean(v.map((x) => x.cpuPct)), 0), rssMB: r2(Math.max(...v.map((x) => x.rssMB)), 0), failures: v.reduce((s, x) => s + x.games - x.ok, 0), loads: v.map((x) => x.load) }]));
// B
for (const f of ls.filter((f) => /^B-p\d+-(on|off)-r\d\.wall$/.test(f))) {
  const m = f.match(/^B-p(\d+)-(on|off)-r(\d)\.wall$/); const P = +m[1], key = "p" + P + "|" + m[2];
  const [t0, t1] = fs.readFileSync(path.join(O, f), "utf8").trim().split(" ").map(Number);
  let games = 0, ok = 0, ms = [], cpu = 0, rss = 0;
  for (let k = 1; k <= P; k++) { const r = J(`B-p${P}-${m[2]}-r${m[3]}-w${k}.json`); games += r.games.length; ok += r.games.filter((g) => g.status === "ok").length; ms.push(...r.games.map((g) => g.ms)); const t = time(`B-p${P}-${m[2]}-r${m[3]}-w${k}.time`); cpu += (t.user + t.sys); rss = Math.max(rss, t.maxrss || 0); }
  (out.B[key] = out.B[key] || []).push({ rep: +m[3], games, ok, wall: t1 - t0, gps: games / (t1 - t0), msMed: q(ms, 0.5), msP95: q(ms, 0.95), cpuCores: cpu / (t1 - t0), rssMB: rss / 1048576 });
}
const Bsum = Object.fromEntries(Object.entries(out.B).map(([k, v]) => [k, { reps: v.length, gpsMean: r2(mean(v.map((x) => x.gps))), gpsSd: r2(sd(v.map((x) => x.gps)), 3), msMed: r2(mean(v.map((x) => x.msMed)), 0), msP95: r2(mean(v.map((x) => x.msP95)), 0), cpuCores: r2(mean(v.map((x) => x.cpuCores)), 1), rssMBperProc: r2(Math.max(...v.map((x) => x.rssMB)), 0), failures: v.reduce((s, x) => s + x.games - x.ok, 0) }]));
// C
for (const f of ls.filter((f) => /^C-(on|off)-r\d$/.test(f))) {
  const m = f.match(/^C-(on|off)-r(\d)$/); const t = time(f + ".time");
  const g = fs.readFileSync(path.join(O, f, "games.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  (out.C[m[1]] = out.C[m[1]] || []).push({ rep: +m[2], games: g.length, ok: g.filter((x) => x.status === "ok").length, gps: g.length / t.real, msMed: q(g.map((x) => x.ms), 0.5), msP95: q(g.map((x) => x.ms), 0.95), cpuPct: (t.user + t.sys) / t.real * 100, rssMB: t.maxrss / 1048576 });
}
const Csum = Object.fromEntries(Object.entries(out.C).map(([k, v]) => [k, { reps: v.length, gpsMean: r2(mean(v.map((x) => x.gps))), gpsSd: r2(sd(v.map((x) => x.gps)), 3), msMed: r2(mean(v.map((x) => x.msMed)), 0), msP95: r2(mean(v.map((x) => x.msP95)), 0), cpuPct: r2(mean(v.map((x) => x.cpuPct)), 0), rssMB: r2(Math.max(...v.map((x) => x.rssMB)), 0), failures: v.reduce((s, x) => s + x.games - x.ok, 0) }]));
// D
const Dsum = {};
for (const f of ls.filter((f) => /^D-.*\.json$/.test(f))) {
  const key = f.replace(/^D-|\.json$/g, ""); const r = J(f); const n = r.games.length;
  const real = {}, look = {}, hist = {}, names = {}, legacy = {};
  const addN = (o, s) => { for (const [k, v] of Object.entries(s || {})) o[k] = (o[k] || 0) + v; };
  for (const g of r.games) { addN(real, g.wp1.real); addN(look, g.wp1.look); for (const [h, v] of Object.entries(g.wp1.hist || {})) { hist[h] = hist[h] || {}; addN(hist[h], v); } for (const [h, v] of Object.entries(g.wp1.names || {})) { names[h] = names[h] || {}; addN(names[h], v); } addN(legacy, g.legacy); }
  const per = (o) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, r2(v / n, 2)]));
  const hq = (h) => { if (!h) return null; const a = []; for (const [k, v] of Object.entries(h)) for (let i = 0; i < v; i++) a.push(+k); return { n: a.length, mean: r2(mean(a)), med: q(a, 0.5), p95: q(a, 0.95), max: Math.max(...a) }; };
  const pay = hist["retreatPay.units"] || {}; let payChoice = 0, payTot = 0; for (const [k, v] of Object.entries(pay)) { const [u, c] = k.split("/").map(Number); payTot += v; if (u > c) payChoice += v; }
  Dsum[key] = { games: n, ok: r.games.filter((g) => g.status === "ok").length, turnsMean: r2(mean(r.games.map((g) => g.turns))), actionsMean: r2(mean(r.games.map((g) => g.actions))), timerCallsMean: r2(mean(r.games.map((g) => g.timerCalls))),
    realPerGame: per(real), lookPerGame: per(look), actionLegal: hq(hist["action.legal"]), actionExpanded: hq(hist["action.expanded"]), selectCands: hq(hist["select.cands"]), selectMax: hq(hist["select.max"]), promoteCands: hq(hist["promote.cands"]),
    retreatPay: { total: payTot, withChoice: payChoice }, pendingKinds: names["pending.kind"] || {}, applyTypes: per(names["apply.type"] || {}), selectChoiceByAction: names["select.choiceByAction"] || {}, selectForcedByAction: names["select.forcedByAction"] || {}, legacy: per(legacy) };
}
fs.writeFileSync(path.join(O, "summary.json"), JSON.stringify({ A: Asum, B: Bsum, C: Csum, D: Dsum }, null, 1));
console.log(JSON.stringify({ A: Asum, B: Bsum, C: Csum }, null, 1));
