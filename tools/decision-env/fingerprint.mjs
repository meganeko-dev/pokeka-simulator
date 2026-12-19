// 状態の指紋（WP-1B B1。仕様書 docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md 第2.9節・第2.5節）
// 盤面（S 全体）、乱数の状態、ログの行数と中身から、正規化した JSON の sha256 を作る。
// 拒否のときに状態が変わらないこと（C4）と、ループの検出に使う。
import { sha256 } from "../selfplay/engine-host.mjs";

/** キーを並べ替えた JSON。undefined と関数は落とす（JSON.stringify と同じ）。同じ物への循環は "[cycle]" にする */
export function canonicalJson(v, seen = new Set()) {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (seen.has(v)) return '"[cycle]"';
  seen.add(v);
  let out;
  if (Array.isArray(v)) out = "[" + v.map((x) => (x === undefined || typeof x === "function" ? "null" : canonicalJson(x, seen))).join(",") + "]";
  else {
    const keys = Object.keys(v).filter((k) => v[k] !== undefined && typeof v[k] !== "function").sort();
    out = "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(v[k], seen)).join(",") + "}";
  }
  seen.delete(v);
  return out;
}

/**
 * 効果の手順の位置（WP-1B B3 の開始前の必須確認。B1 レビュー必須修正5、段階計画 第3節の B3）。
 * CPU の経路では、効果の途中の状態は S の外の一時的な ctx にある（手順のスタック、繰り返しの残り、束縛した変数）。
 * 判断を効果の途中で止めると、同じ S で手順の位置だけが違う状態がある（例: ファントムダイブの6回の選択は、
 * ダメカンを全部選んでから置くので、6回とも S が同じ）。そこで、効果の中の判断では、この位置を状態の指紋に入れる。
 * 決めたこと: 案(a)「効果の手順の位置を指紋に入れる」。古い判断の検出とループの検出は、この指紋をそのまま使う。
 */
export function effectPosition(ctx) {
  if (!ctx || !Array.isArray(ctx.stack)) return null;
  return {
    actionId: ctx.actionId || null,
    frames: ctx.stack.map((fr) => ({
      kind: fr.kind, i: fr.i, n: (fr.steps || []).length,
      op: fr.i > 0 && fr.steps && fr.steps[fr.i - 1] ? fr.steps[fr.i - 1].op : null,
      idx: fr.data && fr.data.idx != null ? fr.data.idx : null,
      left: fr.data && fr.data.left != null ? fr.data.left : null,
    })),
    optionalDepth: ctx.optionalDepth || 0,
    vars: ctx.vars || null,
  };
}

/**
 * エンジンの状態の指紋。
 * full=true: ログの全文の sha256 も入れる（拒否の確認用）。
 * full=false: ログは行数だけ（自動処理のたびに取るループ検出用。軽い）。
 * ctx: 効果の中の判断のときの ctx。効果の手順の位置（effectPosition）を入れる。
 */
export function stateFingerprint(win, { full = true, ctx = null } = {}) {
  const log = win.logLines || [];
  const obj = {
    effect: effectPosition(ctx), // 効果の中の判断だけ。番の行動などでは null
    S: win.S || null,
    rng: typeof win._rngState === "number" ? win._rngState : null, // index.html の rng の状態（S.rngState と同じはず。念のため両方）
    logLen: log.length,
    logHash: full ? sha256(Array.from(log, (l) => l.text).join("\n")) : null,
  };
  return sha256(canonicalJson(obj));
}
