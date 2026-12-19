// 状態の指紋（WP-1B B1。仕様書 docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md 第2.9節・第2.5節）
// 盤面（S 全体）、乱数の状態、ログの行数と中身から、正規化した JSON の sha256 を作る。
// 拒否のときに状態が変わらないこと（C4）と、ループの検出に使う。
import { sha256 } from "../selfplay/engine-host.mjs";

/** キーを並べ替えた JSON。undefined と関数は落とす（JSON.stringify と同じ） */
export function canonicalJson(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return "[" + v.map((x) => (x === undefined || typeof x === "function" ? "null" : canonicalJson(x))).join(",") + "]";
  const keys = Object.keys(v).filter((k) => v[k] !== undefined && typeof v[k] !== "function").sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(v[k])).join(",") + "}";
}

/**
 * エンジンの状態の指紋。
 * full=true: ログの全文の sha256 も入れる（拒否の確認用）。
 * full=false: ログは行数だけ（自動処理のたびに取るループ検出用。軽い）。
 */
export function stateFingerprint(win, { full = true } = {}) {
  const log = win.logLines || [];
  const obj = {
    S: win.S || null,
    rng: typeof win._rngState === "number" ? win._rngState : null, // index.html の rng の状態（S.rngState と同じはず。念のため両方）
    logLen: log.length,
    logHash: full ? sha256(Array.from(log, (l) => l.text).join("\n")) : null,
  };
  return sha256(canonicalJson(obj));
}
