// 並列の数と中断・再開で、結果が変わらないことの確認（モデル拡大。比較系列の小さな試し）。
//   node tools/ml/scale-repro.mjs --dir 空の場所 --a0 A0の場所 --ref v2b-v2/model.pt --check-val DIR --parity-shard F --out 結果.json
// 同じ条件（a1、128試合、1回り）を、1・4・8並列と、8並列の途中で全部の処理を止めて再開した物の4通りで回し、
// 記録の中身（作った時刻などを除く全部の行）・外の条件・学習のバッチの順が完全に同じかを比べる。
// 学んだ後の重みは、同じ入力・同じ順でも GPU（MPS）の計算の揺れで少し違う。合否には入れず、いちばん大きい差を weightsMaxDiff に残す。さらに、違う重み・設定では再開できないことを確かめる。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), DIR = path.resolve(arg("dir")), A0 = path.resolve(arg("a0")), GAMES = +arg("games", 128), CH = +arg("chunk", 8);
if (fs.existsSync(DIR)) throw new Error("--dir はまだ無い場所にする"); fs.mkdirSync(DIR, { recursive: true });
const args = (name, workers, over = {}) => { const o = { "run-dir": path.join(DIR, name), start: A0, a0: path.join(A0, "weights.json"), ref: arg("ref"), "check-val": arg("check-val"), "parity-shard": arg("parity-shard"), series: "s1", cond: "a1", "exo-store": path.join(DIR, "exo"), budget: path.join(DIR, "budget-" + name + ".jsonl"), iters: 1, games: GAMES, chunk: CH, workers, ...over }; return ["tools/ml/ppo-loop.mjs", "--smoke", ...Object.entries(o).flatMap(([k, v]) => ["--" + k, String(v)])]; };
const start = (a, log) => { const fd = fs.openSync(path.join(DIR, log), "w"), p = spawn("node", a, { cwd: root, detached: true, stdio: ["ignore", fd, fd] }); p.done = new Promise((r) => p.on("exit", (c, s) => r(s || c))); return p; };
const chunks = (n) => { const d = path.join(DIR, n, "data000"); return fs.existsSync(d) ? fs.readdirSync(d).filter((x) => x.endsWith(".rec.zst")).sort() : []; };
const recHash = (n) => { const h = crypto.createHash("sha256"); for (const f of chunks(n)) for (const l of zlib.zstdDecompressSync(fs.readFileSync(path.join(DIR, n, "data000", f))).toString().split("\n")) if (l && !/^\["[HE]"/.test(l)) h.update(l + "\n"); return h.digest("hex"); };
const result = (n) => { const r = JSON.parse(fs.readFileSync(path.join(DIR, n, "progress.jsonl"), "utf8").trim()); return { games: r.collect.games, decisions: r.collect.decisions, records: recHash(n), exoHash: r.series.exoHash, exoCheck: r.series.exoCheck, order: r.train.order.orderHash, match: { ok: r.match.ok, files: r.match.files, games: r.match.games, decisions: r.match.decisions, dists: r.match.distDecisions, maxLogp: r.match.maxLogp, maxValue: r.match.maxValue } }; };
const tensors = (n) => { const t = JSON.parse(fs.readFileSync(path.join(DIR, n, "m001/weights.json"), "utf8")).tensors; return Object.keys(t).sort().map((k) => { const b = Buffer.from(t[k].data, "base64"); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); }); };
const maxDiff = (a, b) => { const x = tensors(a), y = tensors(b); let m = 0; x.forEach((t, i) => t.forEach((v, j) => { m = Math.max(m, Math.abs(v - y[i][j])); })); return m; };
const out = { at: new Date().toISOString(), commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(), condition: `a1・系列s1・${GAMES}試合・区切り${CH}試合・1回り`, runs: {}, refusals: {} };
for (const w of [8, 4, 1]) { const c = await start(args("w" + w, w), `w${w}.log`).done; if (c !== 0) throw new Error(`w${w} が失敗: ${c}`); out.runs["w" + w] = result("w" + w); }
// 途中で止める: 区切りが3つできた所で、起動した処理の組を丸ごと止める
const p = start(args("cut", 8), "cut-1.log"); while (chunks("cut").length < 3) { if (p.exitCode !== null) throw new Error("止める前に終わった"); await new Promise((r) => setTimeout(r, 50)); }
process.kill(-p.pid, "SIGKILL"); await p.done; out.interrupted = { chunksDone: chunks("cut").length, chunksAll: Math.ceil(GAMES / CH), progress: fs.existsSync(path.join(DIR, "cut/progress.jsonl")) };
{ const c = await start(args("cut", 8), "cut-2.log").done; if (c !== 0) throw new Error("再開が失敗: " + c); out.runs.resumed = result("cut"); }
// 違う条件での再開
for (const [k, over] of Object.entries({ games: { games: GAMES * 2 }, chunk: { chunk: CH * 2 }, weights: { cond: "b0", start: path.resolve(arg("other")) } })) { const c = await start(args("cut", 8, over), `refuse-${k}.log`).done; out.refusals[k] = { exit: c, reason: (fs.readFileSync(path.join(DIR, `refuse-${k}.log`), "utf8").match(/Error: ([^\n]{0,120})/) || [])[1] }; }
const R = Object.values(out.runs); out.same = Object.fromEntries(["records", "exoHash", "order"].map((k) => [k, new Set(R.map((r) => r[k])).size === 1]));
out.weightsMaxDiff = { "w8-w4": maxDiff("w8", "w4"), "w8-w1": maxDiff("w8", "w1"), "w8-resumed": maxDiff("w8", "cut") };
out.ok = Object.values(out.same).every(Boolean) && R.every((r) => r.match.ok) && Object.values(out.refusals).every((r) => r.exit !== 0 && /再開できない/.test(r.reason || ""));
fs.writeFileSync(arg("out"), JSON.stringify(out, null, 1) + "\n"); console.log(JSON.stringify({ ok: out.ok, same: out.same, weightsMaxDiff: out.weightsMaxDiff, interrupted: out.interrupted, refusals: out.refusals })); process.exit(out.ok ? 0 : 3);
