// フィルタのキーの照合（ゲートAレビューの指摘: 種データで使っているキーを照合器が扱わなければ失敗、
// 種データで使っていない未対応キーは作業ログに一覧する）。
// 照合器が知らないキーは無視される（＝条件が無いのと同じに働く）ため、黙って効果が広がるのを防ぐ。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";

const ROOT = repoRoot();
const seed = JSON.parse(fs.readFileSync(path.join(ROOT, "card-db/seed/decks-3-seed.json"), "utf8"));
const validatorSrc = fs.readFileSync(path.join(ROOT, "card-db/src/validator.mjs"), "utf8");
const engineSrc = fs.readFileSync(path.join(ROOT, "js/catalog-engine.js"), "utf8");
const { win } = createEngine(loadSources(ROOT));
const KEYS = JSON.parse(runIn(win, "JSON.stringify(window.CAT_FILTER_KEYS)"));

// 照合器（cardMatchesFilter / pokeMatchesFilter）の外で、専用の処理が読むキー。読む場所を正規表現で確かめる
const DEDICATED = {
  hasCondition: /at\.filter&&at\.filter\.hasCondition/, // 特殊状態に応じた継続効果（モモワロウ等）
};

function seedFilterKeys() {
  const used = new Map(); // key -> [action id]
  const walk = (x, id) => {
    if (Array.isArray(x)) return x.forEach((v) => walk(v, id));
    if (!x || typeof x !== "object") return;
    for (const [k, v] of Object.entries(x)) {
      if (/^filter$|Filter$/.test(k) && v && typeof v === "object" && !Array.isArray(v)) collect(v, id);
      walk(v, id);
    }
  };
  const collect = (f, id) => {
    for (const [k, v] of Object.entries(f)) {
      if (!used.has(k)) used.set(k, new Set());
      used.get(k).add(id);
      if (k === "and" || k === "or") v.forEach((g) => collect(g, id));
      if (k === "not") collect(v, id);
    }
  };
  for (const a of seed.actions) walk(a, a.id);
  return used;
}

test("種データのフィルタで使っているキーは、照合器か専用の処理のどれかが扱う", () => {
  const handled = new Set([...KEYS.card, ...KEYS.poke]);
  const missing = [];
  for (const [k, ids] of seedFilterKeys()) {
    if (handled.has(k)) continue;
    if (DEDICATED[k] && DEDICATED[k].test(engineSrc)) continue;
    missing.push(`${k}（${[...ids].join(", ")}）`);
  }
  assert.deepEqual(missing, [], "照合されないキー: " + missing.join(" / "));
});

test("検査器が許すフィルタのキーのうち、照合器が扱わないもの（作業ログ用の一覧。失敗しない）", () => {
  const m = validatorSrc.match(/const FILTER_KEYS = new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(m, "validator.mjs の FILTER_KEYS");
  const allowed = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  const used = seedFilterKeys();
  const rows = allowed.map((k) => ({
    key: k,
    card: KEYS.card.includes(k),
    poke: KEYS.poke.includes(k),
    dedicated: !!(DEDICATED[k] && DEDICATED[k].test(engineSrc)),
    usedInSeed: used.has(k),
  })).filter((r) => !(r.card && r.poke));
  // node --test の出力に一覧を出す（作業ログに写す）
  console.log("FILTER-KEY-GAPS " + JSON.stringify(rows));
  for (const r of rows) if (r.usedInSeed) assert.ok(r.card || r.poke || r.dedicated, r.key);
});
