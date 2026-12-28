// 速度の関門（モデル拡大 段階0）の1つ目: 記録した判断を固定の入力にして、特徴量の計算と順伝播の時間を測る。ほかの重い処理を止めてから回すこと。
//   node tools/ml/speed-fixed.mjs --models a0=w.json,c0=w2.json --per-shard 700 a.rec.zst b.rec.zst …
// --browser-out f.json: 試合を丸ごと続けて取り、ブラウザで測るための入力（符号化した後の配列）を書く
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readShard } from "../decision-env/recorder.mjs";
import * as F from "./features.mjs";
import { loadModel, evaluateDecision } from "./any-model.mjs";
import { tokenCount } from "./distill-audit.mjs";

export const dist = (a) => { const s = [...a].sort((x, y) => x - y), q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]; return { mean: +(s.reduce((x, y) => x + y, 0) / s.length).toFixed(4), p50: +q(0.5).toFixed(4), p95: +q(0.95).toFixed(4), p99: +q(0.99).toFixed(4), max: +s.at(-1).toFixed(4) }; };
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), V = F.buildVocab(root), per = +arg("per-shard", 700);
const L = [];
for (const f of process.argv.slice(2).filter((x) => x.endsWith(".rec.zst"))) { let n = 0; for await (const r of readShard(f)) if (r.type === "decision") { L.push(r.decision); if (++n >= per) break; } }
if (arg("browser-out")) {
  const E = L.map((d) => { const e = F.encodeDecision(d, V); return { g: L.indexOf(d), t: `${d.gameIx}|${d.actor}|${d.observation.global.turn}`, own: d.observation.global.isMyTurn, C: e.C, slotF: [...e.slotF], slotIdx: [...e.slotIdx], globalF: [...e.globalF], ctxF: [...e.ctxF], idx: [...e.idx], bags: [...e.bags], candF: [...e.candF], candIdx: [...e.candIdx], legal: [...e.legal], globalX: [...e.extra.globalX], candX: [...e.extra.candX] }; });
  fs.writeFileSync(arg("browser-out"), JSON.stringify(E)); console.log(JSON.stringify({ decisions: E.length })); process.exit(0);
}
const enc = [], E = L.map((d) => { const t = performance.now(), e = F.encodeDecision(d, V); e.extra; enc.push(performance.now() - t); return e; });
const out = { decisions: L.length, legal: dist(E.map((e) => e.legal.reduce((a, b) => a + b, 0))), tokens: dist(E.map(tokenCount)), encodeMs: dist(enc.slice(500)), forwardMs: {} };
for (const x of arg("models").split(",")) {
  const [id, w] = x.split("="), M = loadModel(w, V), ms = [];
  for (const e of E.slice(0, 1500)) evaluateDecision(M, e); // 温める
  for (const e of E) { const t = performance.now(); evaluateDecision(M, e); ms.push(performance.now() - t); }
  out.forwardMs[id] = dist(ms);
}
console.log(JSON.stringify(out, null, 1)); process.exit(0);
