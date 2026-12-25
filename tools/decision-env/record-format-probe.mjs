// 教師データの記録の形の比べ（WP-2 準備の5）。判断環境（教師と同じ選択）で試合を流し、外に出した判断の観測と候補を集めて、
// 記録の形ごとの大きさと、書く・読む時間を測る。
//
//   node tools/decision-env/record-format-probe.mjs --pairs 5 --seed-start 9850 [--look off] [--out probe.json]
//
// 比べる形（どれも同じ判断の列。1判断 = 観測・候補・教師の選択・観測と候補のハッシュ）:
//   json        観測と候補をそのまま JSON の1行に（B7 で約11KB/判断と見積もった形）
//   json+gzip / json+br / json+zstd   その列を1つのかたまりとして圧縮
//   num         数値にする: 文字列（カード名・定義ID・キー以外の文字の値）を辞書の番号に、オブジェクトのキーを外して
//               値だけの入れ子の配列に（キーの並びは型ごとに決まった順。辞書とキーの表は別に1回だけ持つ）
//   num+zstd    num を圧縮
//   delta+zstd  同じ試合・同じ視点の直前の観測との差（平らにした「場所 → 値」のうち変わった所と消えた所）を num で書き、圧縮
//   hash        ハッシュを16進の文字列でなく32バイトの値で持つ
import fs from "node:fs";
import zlib from "node:zlib";
import { loadSources, repoRoot } from "../selfplay/engine-host.mjs";
import { createDecisionEnv } from "./env.mjs";
import { jobFactory, VARIANTS, MATCHUPS } from "./jobs.mjs";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
const R = repoRoot(), loaded = loadSources(R);
const pairs = +arg("pairs", 5), start = +arg("seed-start", 9850), look = arg("look", "off") === "on";
const [A, B] = MATCHUPS[arg("matchup", "main")];

// ---------- 集める ----------
const env = createDecisionEnv({ root: R });
const mk = jobFactory(R, loaded, A, B, look);
const recs = [];
const t0 = Date.now();
for (let s = start; s < start + pairs; s++) for (const [a, f] of VARIANTS) {
  const job = mk(s, a, f);
  env.start({ ...job, effectOrder: "stable" });
  let x = env.advanceUntilDecision();
  while (!x.terminal) {
    recs.push({ game: job.matchId, actor: x.actor, kind: x.kind, obs: x.observation, cands: x.candidates.map(({ candidateId, kind, payload, count }) => ({ candidateId, kind, payload, count })),
      mask: x.legalMask, teacher: x.candidates.findIndex((c) => c.candidateId === x.teacherPick), oh: x.observationHash, ch: x.candidatesHash });
    const r = env.submit(x.decisionId, x.teacherPick); if (!r.ok) throw new Error(JSON.stringify(r)); x = r.next;
  }
}
env.close();
const collectSec = (Date.now() - t0) / 1000;

// ---------- 形 ----------
const dict = new Map(); const sym = (s) => { let i = dict.get(s); if (i == null) { i = dict.size; dict.set(s, i); } return i; };
const shapes = new Map(); // キーの並び → 番号
function num(v) { // 文字列は辞書の番号（負の数と区別するため [番号] の1要素配列でなく、"#番号" は使わず、オブジェクトの番号を先頭に置く）
  if (v == null) return null;
  if (typeof v === "string") return { s: sym(v) };
  if (typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(num);
  const ks = Object.keys(v).sort(); const key = ks.join(","); let si = shapes.get(key); if (si == null) { si = shapes.size; shapes.set(key, si); }
  return [si, ...ks.map((k) => num(v[k]))];
}
// 文字列の値を数値として書く（{s:i} を -1-i にする。数値の値は0以上の整数がほとんどで、負の値は別の印にする）
const pack = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) && "s" in x ? -1 - x.s : typeof x === "number" && x < 0 ? "n" + x : x));
function flat(v, p = "", out = {}) {
  if (v && typeof v === "object") { const ks = Array.isArray(v) ? v.map((_, i) => i) : Object.keys(v); if (!ks.length) out[p] = Array.isArray(v) ? "[]" : "{}"; for (const k of ks) flat(v[k], p + "/" + k, out); }
  else out[p] = v;
  return out;
}

const time = (f) => { const t = process.hrtime.bigint(); const r = f(); return [r, Number(process.hrtime.bigint() - t) / 1e6]; };
const results = {};
const add = (name, bytes, writeMs, readMs) => { results[name] = { bytes, perDecision: +(bytes / recs.length).toFixed(1), writeMs: +writeMs.toFixed(1), readMs: readMs == null ? null : +readMs.toFixed(1) }; };

const rowJson = (r) => JSON.stringify({ g: r.game, a: r.actor, k: r.kind, o: r.obs, c: r.cands, m: r.mask, t: r.teacher, oh: r.oh, ch: r.ch });
const [jsonText, jw] = time(() => recs.map(rowJson).join("\n"));
const jsonBuf = Buffer.from(jsonText);
add("json", jsonBuf.length, jw, time(() => jsonText.split("\n").map((l) => JSON.parse(l)))[1]);
for (const [name, c, d] of [["json+gzip", (b) => zlib.gzipSync(b, { level: 6 }), zlib.gunzipSync], ["json+br", (b) => zlib.brotliCompressSync(b, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } }), zlib.brotliDecompressSync],
  ...(zlib.zstdCompressSync ? [["json+zstd", (b) => zlib.zstdCompressSync(b), zlib.zstdDecompressSync]] : [])]) {
  const [z, w] = time(() => c(jsonBuf)); add(name, z.length, jw + w, time(() => d(z))[1]);
}
const Z = zlib.zstdCompressSync ? [(b) => zlib.zstdCompressSync(b), zlib.zstdDecompressSync, "zstd"] : [(b) => zlib.brotliCompressSync(b), zlib.brotliDecompressSync, "br"];

// num: ハッシュは別の列（32バイト）に出す
const [numText, nw] = time(() => recs.map((r) => pack([sym(r.game), sym(r.actor), sym(r.kind), num(r.obs), num(r.cands), r.mask.map((x) => (x ? 1 : 0)), r.teacher])).join("\n"));
const numBuf = Buffer.from(numText);
const hashBuf = Buffer.concat(recs.flatMap((r) => [Buffer.from(r.oh, "hex"), Buffer.from(r.ch, "hex")]));
const tables = Buffer.from(JSON.stringify({ dict: [...dict.keys()], shapes: [...shapes.keys()] }));
add("num", numBuf.length + hashBuf.length + tables.length, nw, null);
{ const [z, w] = time(() => Z[0](numBuf)); const zt = Z[0](tables); add("num+" + Z[2], z.length + hashBuf.length + zt.length, nw + w, time(() => Z[1](z))[1]); }

// delta: 同じ試合・同じ視点の直前の観測との差
const last = new Map();
const [deltaText, dw] = time(() => recs.map((r) => {
  const key = r.game + ":" + r.actor, f = flat(r.obs), prev = last.get(key); last.set(key, f);
  let o;
  if (!prev) o = { full: num(r.obs) };
  else { const set = [], del = []; for (const [p, v] of Object.entries(f)) if (prev[p] !== v) set.push([sym(p), num(v)]); for (const p of Object.keys(prev)) if (!(p in f)) del.push(sym(p)); o = { set, del }; }
  return pack([sym(r.game), sym(r.actor), sym(r.kind), o, num(r.cands), r.mask.map((x) => (x ? 1 : 0)), r.teacher]);
}).join("\n"));
{ const db = Buffer.from(deltaText); const [z, w] = time(() => Z[0](db)); const zt = Z[0](Buffer.from(JSON.stringify({ dict: [...dict.keys()], shapes: [...shapes.keys()] })));
  add("delta+" + Z[2], z.length + hashBuf.length + zt.length, dw + w, time(() => Z[1](z))[1]); }
add("hash(hex,2本)", recs.length * 128, 0, null);
add("hash(binary,2本)", hashBuf.length, 0, null);

// 内訳: 観測と候補のどちらが大きいか（JSON）
const obsBytes = recs.reduce((n, r) => n + JSON.stringify(r.obs).length, 0), candBytes = recs.reduce((n, r) => n + JSON.stringify(r.cands).length, 0);
const out = { matchup: A + " vs " + B, look, pairs, seeds: [start, start + pairs - 1], games: pairs * 4, decisions: recs.length, collectSec,
  jsonParts: { observationPerDecision: Math.round(obsBytes / recs.length), candidatesPerDecision: Math.round(candBytes / recs.length) },
  dict: dict.size, shapes: shapes.size, zstd: !!zlib.zstdCompressSync, node: process.version, results };
console.log(JSON.stringify(out, null, 1));
if (arg("out")) fs.writeFileSync(arg("out"), JSON.stringify(out, null, 1));
