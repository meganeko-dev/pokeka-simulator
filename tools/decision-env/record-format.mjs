// 教師データの記録の形（WP-2。docs/cpu-ml-wp2-plan-2026-12-20.md 第1・2節、承認済み）。
//
// 観測と候補は「数値の入れ子」に置き換える。元に戻せる（JSON.stringify した文字が元と同じになる）:
//   null・true・false        そのまま
//   0 以上の整数              そのまま
//   文字列                   -(1 + 辞書の番号)            （負の整数）
//   それ以外の数（負・小数）   [-1, 値]
//   配列                     [0, 要素…]
//   オブジェクト              [1 + 形の番号, 値…]          （形 = キーの並び。並びは元のまま持つので、戻すと同じ順になる）
// 入れ子の配列の先頭は必ず印（-1 か 0 以上）で、値ではない。undefined の値を持つキーは JSON と同じく落とす。
//
// 辞書（文字列 → 番号）と形の表（キーの並び）は、シャード（記録の1ファイル）ごとに持ち、使う前の行で足していく
// （["W", 足した文字列, 足した形]）。シャードは単独で読める。
//
// 1行は JSON の配列。行の種類:
//   ["H", 頭]                  形の版・エンジンのハッシュ・対面・条件
//   ["W", [文字列…], [[キー…]…]] 辞書と形の追加
//   ["D", …DECISION_FIELDS]     判断の段階1つ
//   ["G", 試合の行]             試合1つ（その試合の判断の行の後に書く）
//   ["E", 終わり]               試合数・判断数・失敗の数
// ファイル全体を zstd で圧縮する（拡張子 .rec.zst）。
import crypto from "node:crypto";

export const RECORD_FORMAT_VERSION = 1;
/** 判断の行（"D" の後ろ）の列の順 */
export const DECISION_FIELDS = [
  "gameIx", "seq", "actor", "effectOwner", "kind", "subtype", "observation", "candidates", "legalMask",
  "selectedSoFar", "teacherIndex", "teacherChoice", "observationHash", "candidatesHash", "fallback",
];
/** ハッシュは先頭8バイト（16桁の16進）だけを持つ */
export const HASH_HEX = 16;
export const hash8 = (hex) => (hex ? String(hex).slice(0, HASH_HEX) : null);
export const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");
const SIDE = { you: 0, cpu: 1 };
const SIDE_NAME = ["you", "cpu"];
export const sideCode = (k) => (k == null ? null : SIDE[k] ?? (() => { throw new Error("側の名前ではない: " + k); })());
export const sideName = (c) => (c == null ? null : SIDE_NAME[c]);

export class Encoder {
  constructor() { this.dict = new Map(); this.shapes = new Map(); this.newStrings = []; this.newShapes = []; }
  str(s) {
    let i = this.dict.get(s);
    if (i == null) { i = this.dict.size; this.dict.set(s, i); this.newStrings.push(s); }
    return -1 - i;
  }
  shape(keys) {
    const k = JSON.stringify(keys);
    let i = this.shapes.get(k);
    if (i == null) { i = this.shapes.size; this.shapes.set(k, i); this.newShapes.push(keys); }
    return i;
  }
  value(v) {
    if (v === null || v === undefined) return null;
    if (v === true || v === false) return v;
    if (typeof v === "number") return Number.isInteger(v) && v >= 0 && !Object.is(v, -0) ? v : [-1, v];
    if (typeof v === "string") return this.str(v);
    if (Array.isArray(v)) { const out = [0]; for (const x of v) out.push(this.value(x)); return out; }
    if (typeof v === "object") {
      if (typeof v.toJSON === "function") return this.value(v.toJSON());
      const keys = Object.keys(v).filter((k) => v[k] !== undefined && typeof v[k] !== "function");
      const out = [1 + this.shape(keys)];
      for (const k of keys) out.push(this.value(v[k]));
      return out;
    }
    throw new Error("記録できない値: " + typeof v);
  }
  /** 前回から足した辞書と形。無ければ null */
  takeAdditions() {
    if (!this.newStrings.length && !this.newShapes.length) return null;
    const a = ["W", this.newStrings, this.newShapes];
    this.newStrings = []; this.newShapes = [];
    return a;
  }
}

export class Decoder {
  constructor() { this.strings = []; this.shapes = []; }
  add(strings, shapes) { for (const s of strings) this.strings.push(s); for (const k of shapes) this.shapes.push(k); }
  value(e) {
    if (e === null || e === true || e === false) return e;
    if (typeof e === "number") {
      if (e >= 0) return e;
      const s = this.strings[-1 - e];
      if (s === undefined) throw new Error("辞書に無い番号: " + e);
      return s;
    }
    if (!Array.isArray(e) || !e.length) throw new Error("記録の形ではない値: " + JSON.stringify(e));
    const tag = e[0];
    if (tag === -1) return e[1];
    if (tag === 0) return e.slice(1).map((x) => this.value(x));
    const keys = this.shapes[tag - 1];
    if (!keys) throw new Error("形の表に無い番号: " + tag);
    const o = {};
    keys.forEach((k, i) => { o[k] = this.value(e[i + 1]); });
    return o;
  }
}

/** 判断の段階（判断環境の advanceUntilDecision の値）を、判断の行にする */
export function decisionRow(enc, gameIx, d, fallback = 0) {
  const cands = d.candidates.map(({ candidateId, kind, payload, count }) => ({ candidateId, kind, payload, count }));
  const ti = d.candidates.findIndex((c) => c.candidateId === d.teacherPick);
  return ["D", gameIx, d.seq, sideCode(d.actor), sideCode(d.effectOwner), enc.value(d.kind), enc.value(d.subtype ?? null),
    enc.value(d.observation), enc.value(cands), d.legalMask.map((x) => (x ? 1 : 0)), enc.value(d.selectedSoFar),
    ti, enc.value(d.teacherChoice), hash8(d.observationHash), hash8(d.candidatesHash), fallback ? 1 : 0];
}

/** 判断の行を元の値に戻す */
export function decodeDecision(dec, row) {
  const o = {};
  DECISION_FIELDS.forEach((f, i) => { o[f] = row[i + 1]; });
  o.actor = sideName(o.actor); o.effectOwner = sideName(o.effectOwner);
  for (const f of ["kind", "subtype", "observation", "candidates", "selectedSoFar", "teacherChoice"]) o[f] = dec.value(o[f]);
  o.legalMask = o.legalMask.map((x) => x === 1);
  o.fallback = o.fallback === 1;
  return o;
}
