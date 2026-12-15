// カード中身のハッシュ（2026-12-16 決定。docs/engine-extension-1-seed-review-2026-12-16.md）。
// catalog_hash はカードIDと改訂番号だけから計算するので、効果の宣言を変えても変わらない。
// こちらは定義と行動の中身から計算し、どの宣言内容で測った実験かを特定するために使う。
// 同じ内容なら、キーの順番や配列（definitions / actions）の並びによらず同じ値になる。
import { createHash } from "node:crypto";

// 対戦に使わない覚え書き。書き足しても中身は変わらないので、計算に入れない
export const CONTENT_HASH_IGNORED_KEYS = new Set(["sourceNote", "verificationSources", "regulationMarksNote"]);

function normalize(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(normalize);
  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) if (value[key] !== undefined) out[key] = normalize(value[key]);
    return out;
  }
  return value;
}

function strip(entry) {
  return Object.fromEntries(Object.entries(entry).filter(([key]) => !CONTENT_HASH_IGNORED_KEYS.has(key)));
}

const byKey = (key) => (a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);

export function computeContentHash({ definitions, actions }) {
  const payload = {
    definitions: definitions.map(strip).sort(byKey("definitionId")),
    actions: actions.map(strip).sort(byKey("id")),
  };
  return createHash("sha256").update(JSON.stringify(normalize(payload)), "utf8").digest("hex");
}
