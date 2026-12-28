// JS と Python の点数の一致を確かめる（設計 第6節）。train.py --dump-logits --dump-f64 の出力（Python の float64）と、同じシャードの先頭から同じ順の判断を比べる。
// 線: 点数の差の最大が 1×10^-4 以下、最高点の候補が全部同じ（ただし、2つの点数の差が A の形で 1×10^-5 以下、C0 で 1×10^-3 以下なら同点とみなし、件数を argmaxTie に出す。値は scale-config.json の parityTie*。2026-12-20、結果を見てから float32 → float64 に直した。台帳 WP2-TRAIN-1）。
// 価値の頭がある重み（案4 段4A）: Python の1行は {"s": 点数, "v": 価値}。価値の差の最大も 1×10^-4 以下を線にする。
//   node tools/ml/parity.mjs --weights weights.json --shard x.rec.zst --logits logits.json
// --browser d005-2: --weights の代わりに、配信する重みと語彙（browser.mjs の unpack）と、アプリの CATALOG_SNAPSHOT から作った規則で計算する
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as F from "./features.mjs";
import { usableDecisions } from "./feed.mjs";
import { loadModel, evaluateDecision, pickIndex } from "./any-model.mjs";
import { MODELS, unpack } from "./browser.mjs";
import { loadCatalog } from "../selfplay/engine-host.mjs";
import { CFG } from "./scale-guard.mjs";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const name = arg("browser"), pkg = name && JSON.parse(fs.readFileSync(new URL("./" + MODELS[name].file, import.meta.url)));
if (pkg && pkg.sourceSha256 !== MODELS[name].sha256) throw new Error("重みのハッシュが違う");
const V0 = F.buildVocab(root), { M, V } = pkg ? unpack(pkg, loadCatalog(root)) : { M: loadModel(arg("weights"), V0), V: V0 };
const py = JSON.parse(fs.readFileSync(arg("logits"), "utf8"));
const stats = { games: 0, droppedGames: 0, droppedDecisions: 0, single: 0, fallback: 0 };
// --layers: 層ごとの値（train.py --dump-layers、float64）とも比べ、差のいちばん大きい所を層の順に出す。C0 の JS は f32
const LY = arg("layers") ? JSON.parse(fs.readFileSync(arg("layers"), "utf8")) : null, layerDiff = {};
function checkLayers(trace, o) {
  const js = {};
  for (const [k, , v] of trace) (js[k] ??= []).push(v);
  for (const [k, [, b64]] of Object.entries(o)) {
    const b = Buffer.from(b64, "base64"), p = new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)), v = (js[k] || []).flatMap((x) => [...x]), t = (layerDiff[k] ??= { maxAbsDiff: 0, maxAbs: 0 });
    if (v.length !== p.length) { t.maxAbsDiff = Infinity; t.sizes = [v.length, p.length]; continue; }
    for (let i = 0; i < p.length; i++) { t.maxAbsDiff = Math.max(t.maxAbsDiff, Math.abs(v[i] - p[i])); t.maxAbs = Math.max(t.maxAbs, Math.abs(p[i])); }
  }
}
// 線は scale-config.json（台帳「モデル拡大 段階0」）: A の形は点数 1e-4。C0 は JS が f32 なので 1e-3（学習の前に、A0 の f32 と f64 の差から決めた）
const T0 = CFG.tolerance, tol = M.kind === "c0" ? T0.parityScoreC0 : T0.parityScoreA, tieTol = M.kind === "c0" ? T0.parityTieC0 : T0.parityTieA, tolV = T0.parityValue;
let n = 0, maxDiff = 0, argmaxSame = 0, argmaxTie = 0, argmaxDiff = 0, valueMaxDiff = null;
const t0 = process.hrtime.bigint();
for await (const e of usableDecisions(arg("shard"), V, stats)) {
  if (n >= py.length) break;
  const row = py[n], p = Array.isArray(row) ? row : row.s;
  const trace = LY && LY[n] ? [] : null;
  const r = evaluateDecision(M, e, !Array.isArray(row), trace), js = r.scores;
  if (!Array.isArray(row)) valueMaxDiff = Math.max(valueMaxDiff ?? 0, r.value == null ? Infinity : Math.abs(r.value - row.v));
  for (let i = 0; i < e.C; i++) {
    const a = js[i], b = p[i] == null ? -Infinity : p[i];
    if (a === -Infinity || b === -Infinity) { if (a !== b) maxDiff = Infinity; continue; }
    maxDiff = Math.max(maxDiff, Math.abs(a - b));
  }
  if (trace) checkLayers(trace, LY[n]);
  const ij = pickIndex(js), ip = pickIndex(p.map((x) => (x == null ? -Infinity : x)));
  if (ij === ip) argmaxSame++; else if (Math.abs(p[ij] - p[ip]) <= tieTol) argmaxTie++; else argmaxDiff++;
  n++;
}
const usPer = Number(process.hrtime.bigint() - t0) / 1000 / n;
const ok = maxDiff <= tol && argmaxDiff === 0 && n === py.length && (valueMaxDiff == null || valueMaxDiff <= tolV);
console.log(JSON.stringify({ decisions: n, tolerance: tol, maxAbsDiff: maxDiff, argmaxSame, argmaxTie, argmaxDiff, ...(valueMaxDiff == null ? {} : { valueMaxAbsDiff: valueMaxDiff }), jsMicrosPerDecision: +usPer.toFixed(0), ...(LY ? { layers: layerDiff } : {}), ok }));
process.exit(ok ? 0 : 1);
