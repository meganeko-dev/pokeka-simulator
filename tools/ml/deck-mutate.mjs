// 案4 デッキを混ぜて変える（docs/cpu-ml-wp2-value-ppo-design-2026-12-21.md 5.3 の1、2026-12-21 承認）。
// 学習の11デッキのトレーナーズを、同じ種類（サポート・グッズ・どうぐ・スタジアム）の、学習の11デッキに入っているトレーナーズと入れ替える。
// ポケモンとエネルギーは変えない（進化の流れとワザのエネルギーが崩れるため。第1版の限り）。ホールドアウトのデッキのカードは使わない。
// 守ること: 60枚のまま、同じ名前は deckLimit（無ければ4）まで、ACE SPEC はデッキに1枚まで。
//   node tools/ml/deck-mutate.mjs --deck crustle-v1 --seed 11 [--k 8]   （試し: 入れ替えた結果を出す）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TRAIN_DECKS = ["basicbox-v3", "dragapult-fire-v1", "dragapult-fire-v2", "mega-excadrill-v1", "mega-lucario-z-metang-v1",
  "mega-sharpedo-v1", "metagross-v1", "raging-bolt-v1", "steven-metagross-v1", "toxtricity-v1", "crustle-v1"];
export const HOLDOUT_DECKS = ["blaziken-dragapult-v1"];
const GROUP = { "サポート": "supporter", "グッズ": "item", "どうぐ": "tool", "ポケモンのどうぐ": "tool", "スタジアム": "stadium" };

export function loadDeckFile(root, id) {
  return JSON.parse(fs.readFileSync(path.join(root, "tools/selfplay/decks", id + ".json"), "utf8"));
}

/** 入れ替えの材料: 学習の11デッキのトレーナーズを種類ごとに（名前 → 定義）。normalize はエンジンの名前の読み替え（無ければそのまま） */
export function buildPool(root, normalize = (n) => n) {
  const seed = JSON.parse(fs.readFileSync(path.join(root, "card-db/seed/decks-3-seed.json"), "utf8"));
  const defByName = new Map(seed.definitions.map((d) => [d.name, d]));
  const defOf = (name) => defByName.get(name) || defByName.get(normalize(name)) || null;
  const pool = { supporter: [], item: [], tool: [], stadium: [] };
  const seen = new Set();
  for (const id of TRAIN_DECKS) {
    for (const c of loadDeckFile(root, id).cards) {
      if (c.kind !== "trainer" || seen.has(c.name)) continue;
      const d = defOf(c.name);
      const g = d && GROUP[d.subCategory];
      if (!g) continue;
      seen.add(c.name);
      pool[g].push({ name: c.name, aceSpec: !!d.isAceSpec, limit: d.deckLimit || 4 });
    }
  }
  return { pool, defOf };
}

/**
 * deck のトレーナーズから k 枚を、同じ種類の材料のカードに入れ替えた新しいデッキ（元は変えない）。
 * rand は 0〜1 の乱数。入れ替えられない1枚（材料に置ける物が無い）は飛ばす。返り値 { deck, swaps: [[元, 先]…] }
 */
export function mutateDeck(deck, { pool, defOf }, rand, k) { // pool は種類ごとの材料
  const counts = new Map(deck.cards.map((c) => [c.name, { ...c }]));
  const info = (name) => { const d = defOf(name); return d ? { group: GROUP[d.subCategory] || null, aceSpec: !!d.isAceSpec, limit: d.deckLimit || 4 } : null; };
  const aceCount = () => [...counts.values()].reduce((a, c) => a + (info(c.name)?.aceSpec ? c.count : 0), 0);
  const swaps = [];
  for (let t = 0; t < k; t++) {
    const trainers = [...counts.values()].filter((c) => c.kind === "trainer" && c.count > 0 && info(c.name)?.group);
    const total = trainers.reduce((a, c) => a + c.count, 0);
    if (!total) break;
    let r = rand() * total, from = trainers[trainers.length - 1];
    for (const c of trainers) { if (r < c.count) { from = c; break; } r -= c.count; }
    const fi = info(from.name);
    const aceAfterRemove = aceCount() - (fi.aceSpec ? 1 : 0);
    const options = pool[fi.group].filter((p) => p.name !== from.name && (counts.get(p.name)?.count || 0) < p.limit && !(p.aceSpec && aceAfterRemove >= 1));
    if (!options.length) continue;
    const to = options[Math.floor(rand() * options.length)];
    from.count--;
    const cur = counts.get(to.name);
    if (cur) cur.count++; else counts.set(to.name, { count: 1, kind: "trainer", name: to.name });
    swaps.push([from.name, to.name]);
  }
  const cards = [...counts.values()].filter((c) => c.count > 0);
  return { deck: { ...deck, cards, mutated: swaps.length }, swaps };
}

/** デッキの検査: 60枚、同じ名前の上限（基本エネルギーは除く）、ACE SPEC 1枚まで。だめなら理由の文、良ければ null */
export function checkDeck(deck, defOf) {
  const n = deck.cards.reduce((a, c) => a + c.count, 0);
  if (n !== 60) return `枚数が ${n}`;
  let ace = 0;
  for (const c of deck.cards) {
    const d = defOf(c.name);
    if (d && d.isAceSpec) ace += c.count;
    if (d && d.subCategory === "基本エネルギー") continue;
    if (c.count > ((d && d.deckLimit) || 4)) return `${c.name} が ${c.count} 枚`;
  }
  if (ace > 1) return `ACE SPEC が ${ace} 枚`;
  return null;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  let x = (+arg("seed", 11)) >>> 0 || 1;
  const rand = () => ((x ^= x << 13), (x ^= x >>> 17), (x ^= x << 5), (x >>> 0) / 4294967296);
  const P = buildPool(root);
  const deck = loadDeckFile(root, arg("deck", "crustle-v1"));
  const r = mutateDeck(deck, P, rand, +arg("k", 8));
  console.log(JSON.stringify({ swaps: r.swaps, check: checkDeck(r.deck, P.defOf), poolSizes: Object.fromEntries(Object.entries(P.pool).map(([k, v]) => [k, v.length])) }));
}
