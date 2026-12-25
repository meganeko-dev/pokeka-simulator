// league-run.mjs の出力をまとめる。勝率の区間は、シードを単位にした95%区間（同じシードの試合は独立でないため）。
//   node tools/ml/league-summary.mjs a.jsonl b.jsonl …
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { meanCI } from "../selfplay/stats.mjs";

export function rate(rows) {
  const m = new Map();
  for (const r of rows) if (r.xWin != null) { if (!m.has(r.seed)) m.set(r.seed, []); m.get(r.seed).push(r.xWin); }
  const c = meanCI([...m.values()].map((v) => v.reduce((p, q) => p + q, 0) / v.length));
  return c && { games: rows.filter((r) => r.xWin != null).length, seeds: c.n, win: c.mean, lo: c.lo, hi: c.hi };
}
const by = (rows, f) => { const m = {}; for (const r of rows) (m[f(r)] ??= []).push(r); return m; };
const deckOf = (r) => (r.xDeck === r.a ? "A" : "B");

export function summarize(rows) {
  const pairs = {};
  for (const [k, rs] of Object.entries(by(rows, (r) => `${r.x} 対 ${r.y}`))) {
    const cut = (f) => Object.fromEntries(Object.entries(by(rs, f)).map(([n, v]) => [n, rate(v)]));
    pairs[k] = { all: rate(rs), matchup: cut((r) => r.a), deck: cut((r) => `${r.a}:${deckOf(r)}`), first: cut((r) => (r.xFirst ? "先攻" : "後攻")) };
  }
  const players = {};
  for (const id of new Set(rows.flatMap((r) => [r.x, r.y]))) // 自分から見た勝ちに直して、全部の相手との平均
    players[id] = rate(rows.filter((r) => r.x === id || r.y === id).map((r) => (r.x === id ? r : { ...r, xWin: r.xWin == null ? null : 1 - r.xWin })));
  return { games: rows.length, failed: rows.filter((r) => r.status !== "ok").length, retried: rows.filter((r) => r.retries).length,
    subs: rows.reduce((n, r) => n + (r.subs || 0), 0), players, pairs };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const rows = process.argv.slice(2).flatMap((f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  console.log(JSON.stringify(summarize(rows), null, 1));
}
