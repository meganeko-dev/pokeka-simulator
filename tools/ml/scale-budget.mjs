// 実験全体で1つの予算台帳（モデル拡大）。場所は scale-config.json の budget.ledger だけ。蒸留・PPO・全部の評価は、ここを通らないと始まらない。
//   node tools/ml/scale-budget.mjs init                         台帳を作る（1回だけ。もうあれば断る）
//   node tools/ml/scale-budget.mjs status                       使った時間・残りの見積もり・次に始められるか
//   node tools/ml/scale-budget.mjs review --line 45 --by "誰が・何を見て"      見直しの線を越えて続けてよい、というユーザーの判断を記録する
//   node tools/ml/scale-budget.mjs drop --cond b0 --reason "…"  この条件は続けない（残りの見積もりから外す）
//   node tools/ml/scale-budget.mjs investigated --cond c0 --note "…"           やり直しの原因調査が終わった
//   （道具が使う）hold --task … --parent PID                     作業1つを開き、親が終わるまで時間を付け、上限で親を止める
// 時間は壁時計。作業は同時に1つだけ。開いた行（start）と閉じた行（end）で1組。見張り（hold）は親とは別の処理なので、親が強制終了されても閉じる。
// 見張りごと落ちたとき（電源断など）は、20秒ごとの印から、次に開くときに時間を戻す（recovered）。1行ごとに前の行のハッシュを持ち、消した・書き換えた台帳は読まない。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import readline from "node:readline";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { CFG, expand } from "./scale-guard.mjs";

const self = fileURLToPath(import.meta.url), h16 = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);
const bad = (m) => { throw new Error(m); };
export const BEAT_MS = +(process.env.POKEKA_BEAT_MS || 20000);
export const ledgerPath = (cfg = CFG) => expand(cfg.budget.ledger);
export const TASKS = ["trial", "distill", "ppo", "select", "extra", "main", "final"];

// ---- 台帳の読み書き
export function readLedger(file) {
  if (!fs.existsSync(file)) bad("予算台帳が無い（scale-budget.mjs init で作る）: " + file);
  const text = fs.readFileSync(file, "utf8"); if (!text.endsWith("\n")) bad("予算台帳の最後の行が書きかけ: " + file);
  let prev = ""; const rows = text.trimEnd().split("\n").map((l, i) => { const r = JSON.parse(l); if (r.prev !== (i ? h16(prev) : "")) bad(`予算台帳の ${i + 1}行目が、前の行とつながらない（消したか書き換えた）`); prev = l; return r; });
  if (rows[0].ev !== "init") bad("予算台帳の頭が無い"); return rows;
}
function locked(file, f) {
  const lock = file + ".lock"; let fd = null;
  for (let i = 0; fd === null; i++) {
    try { fd = fs.openSync(lock, "wx"); } catch (e) {
      if (e.code !== "EEXIST") throw e; let pid = 0; try { pid = +fs.readFileSync(lock, "utf8"); } catch { /* 消えた所 */ }
      if (i > 20 && !(pid && alive(pid))) { fs.rmSync(lock, { force: true }); continue; }
      if (i > 200) bad("予算台帳の鍵が開かない: " + lock); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  fs.writeSync(fd, String(process.pid)); try { return f(); } finally { fs.closeSync(fd); fs.rmSync(lock, { force: true }); }
}
function append(file, row) {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "", last = text.trimEnd().split("\n").pop();
  const fd = fs.openSync(file, "a"); fs.writeSync(fd, JSON.stringify({ prev: text ? h16(last) : "", at: new Date().toISOString(), ...row }) + "\n"); fs.fsyncSync(fd); fs.closeSync(fd);
}
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
/** その番号の処理が、見張り（この道具）か。番号の使い回しを、コマンドの名前で見分ける */
const isHold = (pid) => { if (!alive(pid)) return false; try { return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes("scale-budget.mjs hold"); } catch { return false; } };
const beatFile = (file, id) => path.join(file + ".beat", id);

/** 開いたままで見張りがもう居ない作業を、最後の印から時間を戻して閉じる */
function recover(file) {
  const rows = readLedger(file), ended = new Set(rows.filter((r) => r.ev === "end").map((r) => r.id)); let n = 0;
  for (const s of rows) if (s.ev === "start" && !ended.has(s.id)) {
    let b = null; try { b = JSON.parse(fs.readFileSync(beatFile(file, s.id), "utf8")); } catch { /* 印を書く前に落ちた */ }
    if (isHold(b ? b.pid : s.pid)) continue;
    // 印と印の間に落ちたので、1回分を足して多めに付ける
    append(file, { ev: "end", id: s.id, task: s.task, cond: s.cond, phase: s.phase, ok: false, recovered: true, hours: ((b ? b.at : Date.parse(s.at)) - Date.parse(s.at) + BEAT_MS) / 3600000 }); n++;
  }
  return n;
}
const openJobs = (rows) => { const e = new Set(rows.filter((r) => r.ev === "end").map((r) => r.id)); return rows.filter((r) => r.ev === "start" && !e.has(r.id)); };
export const used = (rows, phase = null) => rows.filter((r) => r.ev === "end" && (!phase || r.phase === phase)).reduce((s, r) => s + r.hours, 0);

// ---- 見積もり
export const phaseOf = (j, cfg = CFG) => (j.task === "ppo" ? (j.iter < cfg.ppo.gateIters ? "gate5" : "after") : j.task === "main" || j.task === "final" || j.stage === "iter20" ? "after" : "gate5");
/** 作業1つの時間。同じ工程・同じ構造で終わった実績があれば、いちばん長い実績を使う。無ければ設定の見積もり */
export function needHours(j, rows = [], cfg = CFG) {
  const E = cfg.budget.estimate;
  if (j.games) { const done = rows.filter((r) => r.ev === "end" && r.ok && r.games).map((r) => r.games / r.hours / 3600); return (j.needGames ?? j.games) / Math.min(E.evalGamesPerSec, ...done) / 3600; }
  const base = E[j.task]?.[j.cond]; if (!(base > 0)) bad(`見積もりの無い作業: ${j.task} ${j.cond}`);
  const done = rows.filter((r) => r.ev === "end" && r.ok && r.task === j.task && r.cond === j.cond).map((r) => r.hours); return done.length ? Math.max(...done) : base;
}
/** 決めた計画の全部の作業。評価は、モデル1つ分ずつ */
export function planUnits(cfg = CFG) {
  const g = cfg.budget.evalGames, out = [], S = cfg.series, N = cfg.conditions.filter((c) => c !== "a1");
  for (const cond of N) { out.push({ task: "trial", cond }); for (const series of S) { out.push({ task: "distill", cond, series }, { task: "select", stage: "distill", cond, series, games: g.select }); } }
  out.push({ task: "select", stage: "distill", cond: "a0", games: g.select });
  for (const cond of cfg.conditions) for (const series of S) { for (let iter = 0; iter < cfg.ppo.maxIters; iter++) out.push({ task: "ppo", cond, series, iter }); for (const stage of ["iter5", "iter20"]) out.push({ task: "select", stage, cond, series, games: g.select }); out.push({ task: "main", cond, series, games: g.main }); }
  out.push({ task: "main", cond: "a0", games: g.main }, { task: "final", cond: "a0", games: g.final }, { task: "final", cond: "candidate", games: g.final });
  return out.map((u) => ({ ...u, phase: phaseOf(u, cfg) }));
}
/** 残りの見積もり。{ gate5, after }（時間）。蒸留の後の評価の a0 は、後の段階でも同じ試合を使う */
export function remaining(rows, cfg = CFG) {
  const ok = rows.filter((r) => r.ev === "end" && r.ok), drop = new Set(rows.filter((r) => r.ev === "drop").map((r) => r.cond)), out = { gate5: 0, after: 0 };
  const key = (x) => [x.task, x.cond, x.series, x.iter].join("|"), done = new Set(ok.filter((r) => !r.games).map(key)), evalGames = {};
  for (const u of planUnits(cfg)) {
    if (drop.has(u.cond)) continue;
    if (u.games) { const k = [u.task, u.stage, u.phase].join("|"); evalGames[k] = (evalGames[k] || 0) + u.games; } else if (!done.has(key(u))) out[u.phase] += needHours(u, rows, cfg);
  }
  for (const [k, n] of Object.entries(evalGames)) { const [task, stage, phase] = k.split("|"), d = ok.filter((r) => r.games && r.task === task && String(r.stage ?? "") === stage).reduce((s, r) => s + r.games, 0); if (n > d) out[phase] += needHours({ games: n - d }, rows, cfg); }
  return out;
}

// ---- 始めてよいか
/** 予算消費を確認する時点のうち、もう来ていて、まだ確認していない物 */
export function dueCheckpoints(rows, next, cfg = CFG) {
  const ok = rows.filter((r) => r.ev === "end" && r.ok), has = new Set(rows.filter((r) => r.ev === "checkpoint").map((r) => r.name)), drop = new Set(rows.filter((r) => r.ev === "drop").map((r) => r.cond)), N = cfg.conditions.filter((c) => c !== "a1"), out = [];
  if (N.every((c) => drop.has(c) || ok.some((r) => r.task === "trial" && r.cond === c))) out.push("学習率の試行3構造の完了");
  if (ok.some((r) => r.task === "distill" && r.cond === "c0")) out.push("最初のC0蒸留の完了");
  for (const c of cfg.conditions) if (ok.some((r) => r.task === "ppo" && r.cond === c)) out.push(`${c} のPPO 1回りの完了`);
  if (next && next.task === "select" && next.stage === "iter5") out.push("5回り後の選抜評価の前");
  return out.filter((n) => !has.has(n));
}
/** 同じ構造（条件）の蒸留・試行で、終わらずに止まった数（原因調査の後は数え直す） */
export const failures = (rows, cond) => { let n = 0; for (const r of rows) { if (r.ev === "investigated" && r.cond === cond) n = 0; if (r.ev === "end" && !r.ok && r.cond === cond && ["trial", "distill"].includes(r.task)) n++; } return n; };
/** 次の作業を始めてよいか。{ ok, why, need, gate5, all } */
export function decide(rows, j, cfg = CFG) {
  const b = cfg.budgetHours, phase = phaseOf(j, cfg), need = needHours(j, rows, cfg), gate5 = used(rows, "gate5"), all = used(rows), rev = new Set(rows.filter((r) => r.ev === "review").map((r) => r.line)), no = (why) => ({ ok: false, why, need, gate5, all });
  if (!TASKS.includes(j.task)) return no("知らない作業: " + j.task);
  if (openJobs(rows).length) return no("ほかの作業が動いている: " + openJobs(rows).map((r) => r.what).join("、"));
  if (rows.some((r) => r.ev === "drop" && r.cond === j.cond)) return no(`${j.cond} は、続けないと決めた条件`);
  if (["trial", "distill"].includes(j.task)) {
    if (rows.some((r) => r.ev === "end" && r.ok && r.task === j.task && r.cond === j.cond && (j.task === "trial" || r.series === j.series))) return no("この作業はもう終わっている");
    if (failures(rows, j.cond) >= cfg.budget.maxFailures) return no(`${j.cond} の蒸留が ${failures(rows, j.cond)}回 途中で止まった。やり直しの前に原因を調べ、investigated を記録する`);
  }
  if (j.task === "extra" && rows.some((r) => r.ev === "end" && r.ok && r.task === "extra" && r.cond === j.cond && r.stage === j.stage)) return no(`${j.cond} の追加の評価は1回だけ`);
  if (all >= b.totalReview && !rev.has(b.totalReview)) return no(`全体の見直しの線 ${b.totalReview}時間に来た（${all.toFixed(1)}時間）。次の工程を始めない`);
  if (phase === "gate5" && gate5 >= b.gate5Review && !rev.has(b.gate5Review)) return no(`見直しの線 ${b.gate5Review}時間に来た（${gate5.toFixed(1)}時間）。次の工程を始めない`);
  if (phase === "gate5" && gate5 + need > b.gate5Stop) return no(`5回りの後までの上限 ${b.gate5Stop}時間の中で終わらない（使った ${gate5.toFixed(1)}、必要 ${need.toFixed(2)}）`);
  if (all + need > b.totalStop) return no(`全体の上限 ${b.totalStop}時間の中で終わらない（使った ${all.toFixed(1)}、必要 ${need.toFixed(2)}）`);
  return { ok: true, need, gate5, all };
}
/** この作業が、あと何時間動いてよいか */
export const leftHours = (rows, phase, cfg = CFG) => Math.min(cfg.budgetHours.totalStop - used(rows), phase === "gate5" ? cfg.budgetHours.gate5Stop - used(rows, "gate5") : Infinity);
export const projection = (rows, cfg = CFG) => { const r = remaining(rows, cfg); return { gate5: used(rows, "gate5") + r.gate5, total: used(rows) + r.gate5 + r.after }; };

/** 開く。確認の時点が来ていれば、見通しを計算して残す。見通しが上限を超えたら、ユーザーの判断（review --line projection）まで始めない */
export function openJob(file, j, cfg = CFG) {
  return locked(file, () => {
    recover(file);
    for (const name of dueCheckpoints(readLedger(file), j, cfg)) { const rows = readLedger(file), p = projection(rows, cfg); append(file, { ev: "checkpoint", name, gate5: used(rows, "gate5"), all: used(rows), projectedGate5: p.gate5, projectedTotal: p.total, over: p.gate5 > cfg.budgetHours.gate5Stop || p.total > cfg.budgetHours.totalStop }); }
    let rows = readLedger(file); const lastOver = rows.findLastIndex((r) => r.ev === "checkpoint" && r.over), d = lastOver >= 0 && !rows.slice(lastOver).some((r) => r.ev === "review" && r.line === "projection") ? { ok: false, why: `予算の確認「${rows[lastOver].name}」で、見通しが上限を超えた（5回りの後まで ${rows[lastOver].projectedGate5.toFixed(1)}、全体 ${rows[lastOver].projectedTotal.toFixed(1)}時間）` } : decide(rows, j, cfg);
    if (!d.ok) { append(file, { ev: "refused", task: j.task, cond: j.cond, why: d.why }); bad("予算: " + d.why); }
    const id = crypto.randomBytes(6).toString("hex"), phase = phaseOf(j, cfg);
    append(file, { ev: "start", id, ...j, phase, need: d.need, pid: process.pid, what: [j.task, j.cond, j.series, j.stage, j.iter].filter((x) => x !== undefined).join(" ") });
    rows = readLedger(file); return { id, phase, need: d.need, leftMs: leftHours(rows, phase, cfg) * 3600000 };
  });
}
export const closeJob = (file, id, r) => locked(file, () => { const s = readLedger(file).find((x) => x.ev === "start" && x.id === id), { task, cond, series, iter, stage, games, phase, dir } = s; append(file, { ev: "end", id, task, cond, series, iter, stage, phase, dir, ...(games && r.ok ? { games } : {}), ...r }); });

export function initLedger(file, more = {}) {
  if (fs.existsSync(file)) bad("予算台帳はもうある: " + file);
  fs.mkdirSync(path.dirname(file), { recursive: true }); append(file, { ev: "init", id: crypto.randomBytes(8).toString("hex"), limits: CFG.budgetHours, ...more });
}
// ---- 使う側（Node）。holdBudget が返すのは { id, done(追加の値) }。done を呼ばずに終われば、失敗として時間だけ付く
export async function holdBudget(j, { ledger } = {}) {
  const p = spawn("node", [self, "hold", "--job", JSON.stringify(j), "--parent", String(process.pid), ...(ledger ? ["--ledger", ledger] : [])], { stdio: ["pipe", "pipe", "inherit"], detached: true });
  const lines = readline.createInterface({ input: p.stdout })[Symbol.asyncIterator](), end = new Promise((r) => p.on("exit", r)), a = JSON.parse((await lines.next()).value || '{"ok":false,"why":"見張りが始まらない"}');
  if (!a.ok) bad(a.why);
  return { ...a, done: async (more = {}) => { p.stdin.end(JSON.stringify({ ok: true, ...more }) + "\n"); const c = await end; if (c !== 0) bad("予算台帳へ書けなかった"); } };
}

/** 親と、親が起動した処理（見張り自身を除く）の番号 */
function tree(pid) {
  const kids = {}; for (const l of execFileSync("ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n")) { const [p, q] = l.trim().split(/\s+/).map(Number); (kids[q] ??= []).push(p); }
  const out = [], go = (p) => { for (const k of kids[p] || []) if (k !== process.pid) { out.push(k); go(k); } }; go(pid); return [pid, ...out];
}
async function hold(arg) {
  const j = JSON.parse(arg("job")), parent = +arg("parent"), file = arg("ledger") ? path.resolve(arg("ledger")) : ledgerPath(); let o;
  try { o = openJob(file, j); } catch (e) { console.log(JSON.stringify({ ok: false, why: e.message })); process.exit(6); }
  const t0 = Date.now(), dir = file + ".beat"; fs.mkdirSync(dir, { recursive: true }); const beat = () => { const f = beatFile(file, o.id); fs.writeFileSync(f + ".tmp", JSON.stringify({ at: Date.now(), pid: process.pid })); fs.renameSync(f + ".tmp", f); }; beat();
  console.log(JSON.stringify({ ok: true, id: o.id, need: o.need })); let finished = false;
  const finish = (r) => { if (finished) return; finished = true; closeJob(file, o.id, { hours: (Date.now() - t0) / 3600000, ...r }); fs.rmSync(beatFile(file, o.id), { force: true }); };
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => {}); // 親が終わるまで居る
  let text = ""; process.stdin.on("data", (d) => { text += d; }).on("end", () => { let r = { ok: false, why: "途中で終わった" }; try { if (text) r = JSON.parse(text); } catch { /* 書きかけ */ } finish(r); process.exit(0); });
  setInterval(() => {
    beat(); if (finished || Date.now() - t0 < o.leftMs) return;
    const all = tree(parent); finish({ ok: false, why: "予算の上限に来たので止めた", limit: true });
    for (const p of all) try { process.kill(p, "SIGTERM"); } catch { /* もう無い */ }
    setTimeout(() => { for (const p of all) if (alive(p)) try { process.kill(p, "SIGKILL"); } catch { /* もう無い */ } process.exit(6); }, Math.min(10000, BEAT_MS));
  }, Math.min(BEAT_MS, 5000));
}

if (process.argv[1] && self === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; }, m = process.argv[2], file = ledgerPath(), put = (r) => { locked(file, () => { recover(file); readLedger(file); append(file, r); }); console.log(JSON.stringify(r)); };
  const need = (...k) => { for (const x of k) if (!arg(x)) bad(`--${x} が要る`); };
  if (m === "hold") await hold(arg);
  else if (m === "init") { initLedger(file); console.log("作った: " + file); }
  else if (m === "status") { const rows = locked(file, () => { recover(file); return readLedger(file); }), p = projection(rows), r = remaining(rows), g = used(rows, "gate5"); console.log(JSON.stringify({ ledger: file, used: { gate5: g, all: used(rows) }, remaining: r, projected: p, limits: CFG.budgetHours, open: openJobs(rows).map((x) => x.what), recovered: rows.filter((x) => x.recovered).length, checkpoints: rows.filter((x) => x.ev === "checkpoint").map((x) => x.name) }, null, 1)); }
  else if (m === "review") { need("line", "by"); const line = arg("line") === "projection" ? "projection" : +arg("line"), b = CFG.budgetHours; if (![b.gate5Review, b.totalReview, "projection"].includes(line)) bad(`--line は ${b.gate5Review}・${b.totalReview}・projection のどれか`); const rows = readLedger(file); if (line !== "projection" && used(rows, line === b.gate5Review ? "gate5" : null) < line) bad("まだ線に来ていない。先に認めておくことはできない"); put({ ev: "review", line, by: arg("by"), projected: projection(rows) }); }
  else if (m === "drop") { need("cond", "reason"); if (!CFG.conditions.includes(arg("cond"))) bad("知らない条件"); put({ ev: "drop", cond: arg("cond"), reason: arg("reason") }); }
  else if (m === "investigated") { need("cond", "note"); put({ ev: "investigated", cond: arg("cond"), note: arg("note") }); }
  else bad("使い方は、このファイルの頭を見る");
}
