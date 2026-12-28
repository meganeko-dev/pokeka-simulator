// モデル拡大の比較条件 C0（Transformer）の順伝播。c0.py の C0.forward と同じ計算（学習の時だけの欠落は無し）を、f32 と WASM SIMD の行列積で行う。
// 入力は encodeDecision の結果と版2の追加の数だけ。候補の番号と候補ID は使わない。仕様: docs/cpu-ml-scaling-stage0-2026-12-28.md 第2・3節
import * as F from "./features.mjs";
import { createKernel, pad16 } from "./wasm-kernel.mjs";

export const C0_FORMAT = "pokeka-ml-c0", TOKEN_VERSION = 1;
const D = 128, HEADS = 4, H = D / HEADS, FFN = 320, D_CARD = 32, D_ACT = 16, D_VALUE = 128, EPS = 1e-5, MAX_T = 96;
const TY = { global: 0, ctx: 1, stadium: 2, sa: 3, sb: 4, oa: 5, ob: 6, selfHand: 7, oppKnownHand: 8, selfTrash: 9, oppTrash: 10, selfDeck: 11, selfPrizes: 12 };
const slotType = (n) => (n === 0 ? TY.sa : n < 9 ? TY.sb : n === 9 ? TY.oa : TY.ob);

export function decodeC0(obj, V) {
  if (obj.format !== C0_FORMAT) throw new Error("重みの形が違う: " + obj.format);
  if (obj.featureVersion !== F.FEATURE_VERSION_2 || obj.tokenVersion !== TOKEN_VERSION) throw new Error("特徴量かトークンの版が違う");
  if (V && obj.vocabHash !== V.hash) throw new Error("語彙のハッシュが違う（カードの表が学習の時と違う）");
  if (V && !V.rules) throw new Error("版2の特徴量に要るカードの規則が無い");
  const T = {};
  for (const [k, t] of Object.entries(obj.tensors)) {
    T[k] = { shape: t.shape, a: new Float32Array(Uint8Array.from(atob(t.data), (c) => c.charCodeAt(0)).buffer) };
  }
  const K = createKernel(), L = {};
  for (const [k, t] of Object.entries(T)) {
    if (!k.endsWith(".weight") || t.shape.length !== 2 || ["E.weight", "A.weight", "ttype.weight"].includes(k)) continue;
    const name = k.slice(0, -7), [nOut, nIn] = t.shape, panels = pad16(nOut) / 16, w = K.alloc(panels * 16 * nIn), b = K.alloc(panels * 16);
    for (let o = 0; o < nOut; o++) for (let j = 0; j < nIn; j++) K.f32[w + (o >> 4) * 16 * nIn + j * 16 + (o & 15)] = t.a[o * nIn + j];
    K.f32.set(T[name + ".bias"].a, b);
    L[name] = { w, b, nIn, nOut, panels };
  }
  const need = { tG: [F.GLOBAL_F + F.GLOBAL2_F, D], tX: [F.CTX_F + D_ACT, D], tS: [F.SLOT_F + 2 * D_CARD, D], tB: [D_CARD + 1, D], tC: [F.CAND_F + D_CARD + F.CAND2_F + D, D], h1: [D, 1], v1: [D, D_VALUE], v2: [D_VALUE, 1] };
  for (const [k, [i, o]] of Object.entries(need)) if (!L[k] || L[k].nIn !== i || L[k].nOut !== o) throw new Error(`重み ${k} の大きさが合わない`);
  const count = (p) => { let n = 0; while (L[`${p}.${n}.f1`]) n++; return n; };
  // カードのベクトル（E + Ws·static）は番号ごとに決まるので、先に全部作る
  const nDefs = T["E.weight"].shape[0], cards = new Float32Array(nDefs * D_CARD), W = T["Ws.weight"].a, B = T["Ws.bias"].a, st = T.static.a;
  for (let i = 1; i < nDefs; i++) for (let k = 0; k < D_CARD; k++) {
    let s = B[k]; for (let j = 0; j < F.CARD_F; j++) s += W[k * F.CARD_F + j] * st[i * F.CARD_F + j];
    cards[i * D_CARD + k] = s + T["E.weight"].a[i * D_CARD + k];
  }
  return { kind: "c0", T, K, L, cards, enc: count("enc"), dec: count("dec"), base: K.mark(), hasValue: true, v2: true, meta: obj.meta, vocabHash: obj.vocabHash };
}

export function evaluateC0(M, e, withValue = true, trace = null) {
  const { K, L, T, cards } = M, f = K.f32, X = e.extra;
  if (!X) throw new Error("C0 に、追加の特徴量が渡っていない");
  K.reset(M.base);
  const ty = T["ttype.weight"].a, note = (k, p, rows) => { if (trace) trace.push([k, rows, Float32Array.from(f.subarray(p, p + rows * D))]); };
  const lin = (name, x, m, y) => { const l = L[name]; K.gemm(x, m, l.nIn, l.w, l.b, y, l.panels); };
  const card = (i, o) => { if (i) f.set(cards.subarray(i * D_CARD, (i + 1) * D_CARD), o); else f.fill(0, o, o + D_CARD); };
  const addType = (y, t) => { for (let k = 0; k < D; k++) f[y + k] += ty[t * D + k]; };

  // --- トークン ---
  const x = K.alloc(MAX_T * D), tmp = K.alloc(MAX_T * (F.SLOT_F + 2 * D_CARD)); let n = 0;
  f.set(e.globalF, tmp); f.set(X.globalX, tmp + F.GLOBAL_F); lin("tG", tmp, 1, x); addType(x, TY.global); n++;
  f.set(e.ctxF, tmp);
  if (e.idx[1]) f.set(T["A.weight"].a.subarray(e.idx[1] * D_ACT, (e.idx[1] + 1) * D_ACT), tmp + F.CTX_F); else f.fill(0, tmp + F.CTX_F, tmp + F.CTX_F + D_ACT);
  lin("tX", tmp, 1, x + D); addType(x + D, TY.ctx); n++;
  const at = new Int32Array(F.N_SLOTS + 1).fill(-1), wS = F.SLOT_F + 2 * D_CARD, slots = [];
  for (let s = 0; s < F.N_SLOTS; s++) if (e.slotF[s * F.SLOT_F] > 0) {
    const o = tmp + slots.length * wS;
    f.set(e.slotF.subarray(s * F.SLOT_F, (s + 1) * F.SLOT_F), o); card(e.slotIdx[s * 2], o + F.SLOT_F); card(e.slotIdx[s * 2 + 1], o + F.SLOT_F + D_CARD);
    at[s + 1] = n + slots.length; slots.push(s);
  }
  if (slots.length) lin("tS", tmp, slots.length, x + n * D);
  for (const s of slots) addType(x + n++ * D, slotType(s));
  const types = [], put = (t) => { types.push(t); return tmp + (types.length - 1) * (D_CARD + 1); };
  if (e.idx[0]) { const o = put(TY.stadium); card(e.idx[0], o); f[o + D_CARD] = 0; }
  let bo = 0;
  for (const [name, len] of F.BAGS) {
    if (name === "selfHand" || name === "oppKnownHand") {
      const c = new Map();
      for (let j = 0; j < len; j++) { const i = e.bags[bo + j]; if (i) c.set(i, (c.get(i) || 0) + 1); }
      for (const [i, k] of c) { const o = put(TY[name]); card(i, o); f[o + D_CARD] = k / 4; }
    } else {
      const acc = new Float32Array(D_CARD); let any = false;
      for (let j = 0; j < len; j++) { const i = e.bags[bo + j]; if (!i) continue; any = true; for (let k = 0; k < D_CARD; k++) acc[k] += cards[i * D_CARD + k]; }
      if (any) { const o = put(TY[name]); for (let k = 0; k < D_CARD; k++) f[o + k] = acc[k] / 10; f[o + D_CARD] = 0; }
    }
    bo += len;
  }
  if (n + types.length > MAX_T) throw new Error("トークンが多すぎる");
  if (types.length) lin("tB", tmp, types.length, x + n * D);
  for (const t of types) addType(x + n++ * D, t);
  note("tokens", x, n);

  // --- 層 ---
  const N = Math.max(n, e.C), nM = pad16(n);
  const y = K.alloc(N * D), q = K.alloc(N * D), kk = K.alloc(n * D), vv = K.alloc(n * D), hid = K.alloc(N * FFN), out = K.alloc(N * D);
  const qh = K.alloc(N * H), kp = K.alloc(nM * H), vp = K.alloc(n * H), sc = K.alloc(N * nM), at2 = K.alloc(N * n), oh = K.alloc(N * H);
  const norm = (name, src, m, dst) => {
    const g = T[name + ".weight"].a, b = T[name + ".bias"].a;
    for (let r = 0; r < m; r++) {
      const a = src + r * D, d = dst + r * D; let s = 0, v = 0;
      for (let k = 0; k < D; k++) s += f[a + k]; s /= D;
      for (let k = 0; k < D; k++) { const z = f[a + k] - s; v += z * z; }
      const i = 1 / Math.sqrt(v / D + EPS);
      for (let k = 0; k < D; k++) f[d + k] = (f[a + k] - s) * i * g[k] + b[k];
    }
  };
  const attend = (p, src, m, mem) => {
    lin(p + ".q", src, m, q); lin(p + ".k", mem, n, kk); lin(p + ".v", mem, n, vv);
    const scale = 1 / Math.sqrt(H);
    for (let h = 0; h < HEADS; h++) {
      const o = h * H;
      for (let r = 0; r < m; r++) f.copyWithin(qh + r * H, q + r * D + o, q + r * D + o + H);
      f.fill(0, kp, kp + nM * H);
      for (let t = 0; t < n; t++) { const c = kp + (t >> 4) * 16 * H + (t & 15), a = kk + t * D + o; for (let k = 0; k < H; k++) f[c + k * 16] = f[a + k]; }
      for (let t = 0; t < n; t++) { const a = vv + t * D + o; f.copyWithin(vp + t * 16, a, a + 16); f.copyWithin(vp + n * 16 + t * 16, a + 16, a + 32); }
      K.gemm(qh, m, H, kp, 0, sc, nM / 16);
      for (let r = 0; r < m; r++) {
        const a = sc + r * nM, d = at2 + r * n; let mx = -Infinity, z = 0;
        for (let t = 0; t < n; t++) { const s = f[a + t]; if (s > mx) mx = s; }
        for (let t = 0; t < n; t++) { const w = Math.exp((f[a + t] - mx) * scale); f[d + t] = w; z += w; }
        z = 1 / z; for (let t = 0; t < n; t++) f[d + t] *= z;
      }
      K.gemm(at2, m, n, vp, 0, oh, H / 16);
      for (let r = 0; r < m; r++) f.copyWithin(out + r * D + o, oh + r * H, oh + (r + 1) * H);
    }
    lin(p + ".o", out, m, q);
  };
  const block = (p, z, m, mem) => {
    norm(p + ".n1", z, m, y); attend(p + ".att", y, m, mem ?? y);
    for (let i = 0, k = m * D; i < k; i++) f[z + i] += f[q + i];
    norm(p + ".n2", z, m, y); lin(p + ".f1", y, m, hid);
    for (let i = hid, k = hid + m * FFN; i < k; i++) if (f[i] < 0) f[i] = 0;
    lin(p + ".f2", hid, m, y);
    for (let i = 0, k = m * D; i < k; i++) f[z + i] += f[y + i];
  };
  for (let i = 0; i < M.enc; i++) { block("enc." + i, x, n, null); note("enc" + i, x, n); }
  const mem = K.alloc(n * D); norm("ne", x, n, mem); note("encOut", mem, n);

  // --- 候補（合法な物だけ）---
  const legal = []; for (let i = 0; i < e.C; i++) if (e.legal[i]) legal.push(i);
  const m = legal.length, wC = F.CAND_F + D_CARD + F.CAND2_F + D, ci = K.alloc(m * wC), c = K.alloc(m * D);
  legal.forEach((i, r) => {
    let o = ci + r * wC;
    f.set(e.candF.subarray(i * F.CAND_F, (i + 1) * F.CAND_F), o); o += F.CAND_F;
    card(e.candIdx[i * 2], o); o += D_CARD;
    f.set(X.candX.subarray(i * F.CAND2_F, (i + 1) * F.CAND2_F), o); o += F.CAND2_F;
    const s = at[e.candIdx[i * 2 + 1]] ?? -1;
    if (e.candIdx[i * 2 + 1] > 0 && s >= 0) f.copyWithin(o, mem + s * D, mem + (s + 1) * D); else f.fill(0, o, o + D);
  });
  const scores = new Float64Array(e.C).fill(-Infinity);
  if (m) {
    lin("tC", ci, m, c); note("cand", c, m);
    for (let i = 0; i < M.dec; i++) { block("dec." + i, c, m, mem); note("dec" + i, c, m); }
    norm("nd", c, m, y);
    const w = T["h1.weight"].a, b = T["h1.bias"].a[0];
    for (let r = 0; r < m; r++) { let s = b; for (let k = 0; k < D; k++) s += w[k] * f[y + r * D + k]; scores[legal[r]] = s; }
  }
  let value = null;
  if (withValue) {
    lin("v1", mem, 1, hid);
    const w = T["v2.weight"].a; let s = T["v2.bias"].a[0];
    for (let k = 0; k < D_VALUE; k++) if (f[hid + k] > 0) s += w[k] * f[hid + k];
    value = Math.tanh(s);
  }
  return { scores, value, tokens: n };
}
