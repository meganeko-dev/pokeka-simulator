// WP-2 模倣学習のモデル（版1）の順伝播を JS で行う。train.py の Model.forward と同じ計算（学習の時だけの埋め込みの欠落は無し）。
// weights.json（train.py の export_weights）を読み、encodeDecision の結果から候補ごとの点数を返す。
// 価値の頭（案4 段4A）がある重みでは evaluateDecision が価値（指す側から見た勝ちの見込み −1〜+1）も返す。指すだけなら scoreCandidates（価値は計算しない）。
const fs = globalThis.process?.versions?.node ? await import("node:fs") : null;
import * as F from "./features.mjs";

// カードと行動の埋め込みの大きさは全部の重みで同じ。ほかの層の幅は重みから読む（モデル拡大の比較条件 B は、同じ形で幅だけ広い）
const D_CARD = 32, D_ACT = 16;
const BAG_SIZES = F.BAGS.map(([, n]) => n);

const stateIn = (v2, D_SLOT) => 6 * D_SLOT + BAG_SIZES.length * D_CARD + F.GLOBAL_F + F.CTX_F + D_CARD + D_ACT + (v2 ? F.GLOBAL2_F : 0);

export function loadModel(file, V) {
  return decodeModel(JSON.parse(fs.readFileSync(file, "utf8")), V);
}

export function decodeModel(obj, V) {
  if (obj.format !== "pokeka-ml-v1") throw new Error("重みの形が違う: " + obj.format);
  if (obj.featureVersion !== F.FEATURE_VERSION && obj.featureVersion !== F.FEATURE_VERSION_2) throw new Error("特徴量の版が違う");
  if (V && obj.vocabHash !== V.hash) throw new Error("語彙のハッシュが違う（カードの表が学習の時と違う）");
  const T = {};
  for (const [k, t] of Object.entries(obj.tensors)) {
    const b = typeof Buffer === "undefined"
      ? Uint8Array.from(atob(t.data), (c) => c.charCodeAt(0))
      : Buffer.from(t.data, "base64");
    T[k] = { shape: t.shape, a: new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)) };
  }
  // 特徴量の版と重みの大きさの組み合わせを確かめる（旧モデルに新しい特徴量、またはその逆を、読み込み時に断る）
  const v2 = obj.featureVersion === F.FEATURE_VERSION_2;
  const wide = (k) => { if (!T[k]) throw new Error("重みに " + k + " が無い"); return T[k].shape[0]; };
  const D_SLOT = wide("slot2.weight"), dims = { slot: D_SLOT, state: wide("st2.weight"), cand: wide("c1.weight"), head: wide("h1.weight"), value: T["v1.weight"] ? wide("v1.weight") : 0 };
  const nIn = { "E.weight": D_CARD, "A.weight": D_ACT, "st1.weight": stateIn(v2, D_SLOT), "c1.weight": F.CAND_F + D_CARD + D_SLOT + (v2 ? F.CAND2_F : 0) };
  for (const [k, n] of Object.entries(nIn)) if (!T[k] || T[k].shape[1] !== n) throw new Error(`特徴量の版 ${obj.featureVersion} と重み ${k} の大きさが合わない`);
  if (v2 && V && !V.rules) throw new Error("版2の特徴量に要るカードの規則が無い");
  return { T, meta: obj.meta, vocabHash: obj.vocabHash, hasValue: !!T["v1.weight"], v2, dims };
}

// y = W x + b（W は [out, in]）。relu を付けるか選べる
function linear(T, name, x, xo, n, out, oo, relu) {
  const W = T[name + ".weight"], B = T[name + ".bias"];
  const nOut = W.shape[0], nIn = W.shape[1];
  if (nIn !== n) throw new Error(`${name}: 入力の大きさ ${n} が ${nIn} と違う`);
  const w = W.a, bb = B.a;
  for (let i = 0; i < nOut; i++) {
    let s = bb[i]; const r = i * nIn;
    for (let j = 0; j < nIn; j++) s += w[r + j] * x[xo + j];
    out[oo + i] = relu && s < 0 ? 0 : s;
  }
}

/** カードの番号 → ベクトル（E[i] + Ws·static[i]、番号0は0） */
function cardVec(M, cache, i, out, o) {
  if (!i) { out.fill(0, o, o + D_CARD); return; }
  let v = cache.get(i);
  if (!v) {
    v = new Float32Array(D_CARD);
    const st = M.T.static.a.subarray(i * F.CARD_F, (i + 1) * F.CARD_F);
    linear(M.T, "Ws", st, 0, F.CARD_F, v, 0, false);
    const E = M.T["E.weight"].a;
    for (let k = 0; k < D_CARD; k++) v[k] += E[i * D_CARD + k];
    cache.set(i, v);
  }
  out.set(v, o);
}

/** 候補ごとの点数（合法でない候補は -Infinity） */
export function scoreCandidates(M, e) {
  return evaluateDecision(M, e, false).scores;
}

/** 候補ごとの点数と、withValue なら価値（価値の頭が無い重みでは null） */
export function evaluateDecision(M, e, withValue = true, trace = null) {
  const cache = M._cache || (M._cache = new Map());
  const { slot: D_SLOT, state: D_STATE, cand: D_CAND, head: D_HEAD, value: D_VALUE } = M.dims;
  const slotH = new Float32Array(F.N_SLOTS * D_SLOT);
  const xs = new Float32Array(F.SLOT_F + 2 * D_CARD), t1 = new Float32Array(D_SLOT);
  for (let n = 0; n < F.N_SLOTS; n++) {
    if (!(e.slotF[n * F.SLOT_F] > 0)) continue;
    xs.set(e.slotF.subarray(n * F.SLOT_F, (n + 1) * F.SLOT_F), 0);
    cardVec(M, cache, e.slotIdx[n * 2], xs, F.SLOT_F);
    cardVec(M, cache, e.slotIdx[n * 2 + 1], xs, F.SLOT_F + D_CARD);
    linear(M.T, "slot1", xs, 0, xs.length, t1, 0, true);
    linear(M.T, "slot2", t1, 0, D_SLOT, slotH, n * D_SLOT, true);
  }
  if (trace) trace.push(["slot", F.N_SLOTS, Float32Array.from(slotH)]);
  const X = M.v2 ? e.extra : null;
  if (M.v2 && !X) throw new Error("版2のモデルに、追加の特徴量が渡っていない");
  const dIn = stateIn(M.v2, D_SLOT);
  const x = new Float32Array(dIn);
  let o = 0;
  const pool = (start, count) => {
    const sum = new Float32Array(D_SLOT), max = new Float32Array(D_SLOT);
    for (let j = 0; j < count; j++) for (let k = 0; k < D_SLOT; k++) { const v = slotH[(start + j) * D_SLOT + k]; sum[k] += v; if (v > max[k]) max[k] = v; }
    return [sum, max];
  };
  x.set(slotH.subarray(0, D_SLOT), o); o += D_SLOT;
  let [s1, m1] = pool(1, 8); x.set(s1, o); o += D_SLOT; x.set(m1, o); o += D_SLOT;
  x.set(slotH.subarray(9 * D_SLOT, 10 * D_SLOT), o); o += D_SLOT;
  [s1, m1] = pool(10, 8); x.set(s1, o); o += D_SLOT; x.set(m1, o); o += D_SLOT;
  const cv = new Float32Array(D_CARD);
  let bo = 0;
  for (const n of BAG_SIZES) {
    const acc = new Float32Array(D_CARD);
    for (let j = 0; j < n; j++) { const i = e.bags[bo + j]; if (!i) continue; cardVec(M, cache, i, cv, 0); for (let k = 0; k < D_CARD; k++) acc[k] += cv[k]; }
    for (let k = 0; k < D_CARD; k++) x[o + k] = acc[k] / 10;
    o += D_CARD; bo += n;
  }
  x.set(e.globalF, o); o += F.GLOBAL_F;
  x.set(e.ctxF, o); o += F.CTX_F;
  cardVec(M, cache, e.idx[0], x, o); o += D_CARD;
  if (e.idx[1]) x.set(M.T["A.weight"].a.subarray(e.idx[1] * D_ACT, (e.idx[1] + 1) * D_ACT), o);
  o += D_ACT;
  if (X) x.set(X.globalX, o);
  const h1 = new Float32Array(D_STATE), s = new Float32Array(D_STATE);
  linear(M.T, "st1", x, 0, dIn, h1, 0, true);
  linear(M.T, "st2", h1, 0, D_STATE, s, 0, true);
  if (trace) trace.push(["stIn", 1, Float32Array.from(x)], ["st1", 1, Float32Array.from(h1)], ["st2", 1, Float32Array.from(s)]);
  const scores = new Float64Array(e.C);
  const xc = new Float32Array(F.CAND_F + D_CARD + D_SLOT + (X ? F.CAND2_F : 0)), c = new Float32Array(D_CAND);
  const z = new Float32Array(D_STATE + D_CAND), zh = new Float32Array(D_HEAD), y = new Float32Array(1);
  z.set(s, 0);
  for (let i = 0; i < e.C; i++) {
    if (!e.legal[i]) { scores[i] = -Infinity; continue; }
    xc.fill(0);
    xc.set(e.candF.subarray(i * F.CAND_F, (i + 1) * F.CAND_F), 0);
    cardVec(M, cache, e.candIdx[i * 2], xc, F.CAND_F);
    const ref = e.candIdx[i * 2 + 1];
    if (ref > 0) xc.set(slotH.subarray((ref - 1) * D_SLOT, ref * D_SLOT), F.CAND_F + D_CARD);
    if (X) xc.set(X.candX.subarray(i * F.CAND2_F, (i + 1) * F.CAND2_F), F.CAND_F + D_CARD + D_SLOT);
    linear(M.T, "c1", xc, 0, xc.length, c, 0, true);
    z.set(c, D_STATE);
    linear(M.T, "h1", z, 0, z.length, zh, 0, true);
    if (trace) trace.push(["cand", 1, Float32Array.from(c)], ["head", 1, Float32Array.from(zh)]);
    linear(M.T, "h2", zh, 0, D_HEAD, y, 0, false);
    scores[i] = y[0];
  }
  let value = null;
  if (withValue && M.hasValue) {
    const hv = new Float32Array(D_VALUE), yv = new Float32Array(1);
    linear(M.T, "v1", s, 0, D_STATE, hv, 0, true);
    linear(M.T, "v2", hv, 0, D_VALUE, yv, 0, false);
    value = Math.tanh(yv[0]);
  }
  return { scores, value };
}

/** 合法な候補の中で点数が最も高い物の番号（同点は前の物） */
export function pickIndex(scores) {
  let best = -1;
  for (let i = 0; i < scores.length; i++) if (scores[i] > -Infinity && (best < 0 || scores[i] > scores[best])) best = i;
  return best;
}
