// 蒸留から外した重複試合（distill-exclude.json）を、残した側の試合と1件ずつ、全部の項目で比べる（独立監査の再監査への対応）。
//   node tools/ml/distill-dup.mjs --data DIR --out 結果.json
// 比べる物: 試合（シード・デッキと入れ替えの枚数・席・先攻・相手の種類・操縦・固定相手の番号・勝敗と理由・ターン数・残りサイド・置き換え）と、
//   判断1つずつ（順番・判断者・効果の持ち主・種類・観測の全部・候補の全部・合法マスク・選択済み・選んだ候補・教師の代用の有無）。
// 比べない物: 集めた方策が付けた確率と価値（系統ごとに重みが違うので、違って当たり前）。違いの大きさだけ残す。
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readShard } from "../decision-env/recorder.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
export const EXCLUDE = path.join(here, "distill-exclude.json");
// 欄の並び順の違いは、違いと数えない（ctl は、記録するときに「学ぶ側」を先に書くので、両側とも同じ方策でも並びが変わる）
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b) || JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
export const GAME_KEYS = ["seed", "aSide", "first", "decks", "opp", "ctl", "frozenIx", "ruleLook", "result", "substitutions"];
export const DECISION_KEYS = ["seq", "actor", "effectOwner", "kind", "subtype", "observation", "candidates", "legalMask", "selectedSoFar", "teacherIndex", "fallback"];
/** 2つの試合の違う項目の名前（空なら全部同じ） */
export function gameDiff(a, b) {
  const out = GAME_KEYS.filter((k) => !same(a.game[k], b.game[k])).map((k) => "game." + k);
  if (a.decisions.length !== b.decisions.length) return [...out, "decisions.length"];
  for (const k of DECISION_KEYS) if (a.decisions.some((d, i) => !same(d[k], b.decisions[i][k]))) out.push("decision." + k);
  return out;
}
/** 1ファイルから、番号の試合だけを取り出す */
export async function pickGames(file, want) {
  const out = new Map(); let list = [], n = 0; // 途中で読むのをやめると、圧縮の読み手が終わらずに止まることがある。最後まで読む
  for await (const r of readShard(file)) {
    if (r.type === "decision") { if (want.has(n)) list.push(r.decision); }
    else if (r.type === "game") { if (want.has(n)) out.set(n, { game: r.game, decisions: list }); list = []; n++; }
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; }, data = path.resolve(arg("data"));
  const X = JSON.parse(fs.readFileSync(EXCLUDE, "utf8")).list;
  if (arg("group")) { // 子の処理: 同じ位置のファイルの組を1つ
    const mine = X.filter((x) => x.sameAs.split("/").slice(1).join("/") === arg("group")), need = new Map();
    for (const x of mine) for (const f of [x.file, x.sameAs]) { if (!need.has(f)) need.set(f, new Set()); need.get(f).add(x.index); }
    const got = new Map(); for (const [f, w] of need) got.set(f, await pickGames(path.join(data, f), w));
    console.log(JSON.stringify(mine.map((x) => {
      const a = got.get(x.file).get(x.index), b = got.get(x.sameAs).get(x.index), diff = gameDiff(a, b); let maxLogp = 0; a.game.ppo.lp.forEach((v, i) => { maxLogp = Math.max(maxLogp, Math.abs(v - b.game.ppo.lp[i])); });
      return { ...x, seedOk: a.game.seed === x.seed && a.decisions.length === x.decisions, diff, winner: a.game.result.winner, turns: a.game.result.turns, opp: a.game.opp, swaps: a.game.decks.swapsA + a.game.decks.swapsB, maxLogpDiff: maxLogp };
    }))); process.exit(0);
  }
  const groups = [...new Set(X.map((x) => x.sameAs.split("/").slice(1).join("/")))], rows = []; let i = 0;
  await Promise.all(Array.from({ length: 9 }, async () => { for (let g; (g = groups[i++]);) rows.push(...await new Promise((ok, ng) => execFile("node", [fileURLToPath(import.meta.url), "--data", data, "--group", g], { maxBuffer: 1 << 26 }, (e, o) => (e ? ng(e) : ok(JSON.parse(o)))))); }));
  const n = (f) => rows.filter(f).length, ix = {}; for (const r of rows) { const k = r.index === 0 ? "0" : r.index < 5 ? "1-4" : r.index < 20 ? "5-19" : "20-"; ix[k] = (ix[k] || 0) + 1; }
  rows.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.index - b.index));
  const r = { pairs: rows.length, identical: n((x) => !x.diff.length && x.seedOk), different: rows.filter((x) => x.diff.length || !x.seedOk), byIndexInFile: ix, val: n((x) => x.seed % 20 === 0), valAtIndex0: n((x) => x.seed % 20 === 0 && x.index === 0), maxLogpDiffMin: Math.min(...rows.map((x) => x.maxLogpDiff)), rows };
  if (arg("out")) fs.writeFileSync(arg("out"), JSON.stringify(r, null, 0).replace(/(\{"file")/g, "\n  $1") + "\n");
  const { rows: _, ...s } = r; console.log(JSON.stringify(s)); process.exit(r.identical === rows.length && rows.length === X.length ? 0 : 3);
}
