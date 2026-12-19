// 未実装の効果の棚卸し（WP-2 準備の3）。学習対象のデッキと主評価の対面で、カードの行動（ワザ・特性・スタジアム・どうぐ・
// 特殊エネルギー・グッズ・サポート）ごとに、エンジンで効果が動くかを分ける。
//
//   node tools/decision-env/unimplemented-audit.mjs [--decks id,id,...] [--json out.json]
//
// 分け方（どれも静的に決まる。根拠はエンジンの一覧と、試験が持つ「つながっていない」一覧）:
//   noProgram   効果プログラムも継続効果の宣言も無い（card-db/test/no-program-actions.test.mjs の UNIMPLEMENTED）
//   notConnected 宣言はあるがエンジンにつながっていない（card-db/test/connected-effects.test.mjs の TRAINERS・ACTIVATED・CONTINUOUS）
//   unknownOp   効果プログラムに、エンジンの実行部（catalog-engine.js の switch(step.op)）が知らない手順がある
//   textOnly    ワザに文面（ダメージ以外の効果）があるのに、効果プログラムが無い
// 何も当たらない行動は「動く」とする。動くことの中身（文面どおりか）は、カードごとの試験が受け持つ。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSources, createEngine } from "../selfplay/engine-host.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };

// 学習対象（B7 第6.3節の、旧処理も効果なしのトレーナーズも無い14デッキ）と主評価の対面
export const TRAINING_DECKS = ["basicbox-v3", "blaziken-dragapult-v1", "cynthia-garchomp-v1", "dragapult-fire-v1", "dragapult-fire-v2",
  "lopunny-v1", "mega-excadrill-v1", "mega-lucario-z-metang-v1", "mega-rayquaza-v1", "mega-sharpedo-v1", "metagross-v1",
  "raging-bolt-v1", "steven-metagross-v1", "toxtricity-v1"];
export const EVAL_DECKS = ["crustle-v1"];

function listFromTest(file, constName) {
  const src = fs.readFileSync(path.join(ROOT, "card-db/test", file), "utf8");
  const i = src.indexOf("const " + constName + " = [");
  if (i < 0) throw new Error(constName + " が " + file + " に無い");
  const body = src.slice(i, src.indexOf("];", i)).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}
function engineOps() {
  const src = fs.readFileSync(path.join(ROOT, "js/catalog-engine.js"), "utf8");
  const i = src.indexOf("switch(step.op){");
  const body = src.slice(i, src.indexOf("\nfunction ", i));
  return new Set([...body.matchAll(/case '([A-Za-z]+)'/g)].map((m) => m[1]));
}
function opsOf(x, out = new Set()) {
  if (Array.isArray(x)) { for (const y of x) opsOf(y, out); return out; }
  if (x && typeof x === "object") { if (typeof x.op === "string") out.add(x.op); for (const v of Object.values(x)) opsOf(v, out); }
  return out;
}

export function audit(decks) {
  const seed = JSON.parse(fs.readFileSync(path.join(ROOT, "card-db/seed/decks-3-seed.json"), "utf8"));
  const defByName = new Map(seed.definitions.map((d) => [d.name, d]));
  const actsOf = (d) => seed.actions.filter((a) => a.definitionId === d.definitionId);
  const noProgram = new Set(listFromTest("no-program-actions.test.mjs", "UNIMPLEMENTED"));
  const trainers = new Set(listFromTest("connected-effects.test.mjs", "TRAINERS"));
  const activated = new Set(listFromTest("connected-effects.test.mjs", "ACTIVATED"));
  const continuous = new Set(listFromTest("connected-effects.test.mjs", "CONTINUOUS"));
  const ops = engineOps();
  const { win } = createEngine(loadSources(ROOT)); // デッキの名前の書き方を、エンジンと同じ読み替えでそろえる
  const norm = (n) => (typeof win.normalizeCardName === "function" ? win.normalizeCardName(n) : n);
  const out = { decks: {}, cards: {} };
  for (const id of decks) {
    const deck = JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
    const rows = [];
    for (const c of deck.cards) {
      const d = defByName.get(c.name) || defByName.get(norm(c.name));
      if (!d) { rows.push({ card: c.name, count: c.count, action: null, kind: null, reason: "noDefinition" }); continue; }
      for (const a of actsOf(d)) {
        const reasons = [];
        if (noProgram.has(a.id)) reasons.push("noProgram");
        if (a.kind === "trainer_effect" && trainers.has(d.name)) reasons.push("notConnected");
        if (activated.has(a.id) || continuous.has(a.id)) reasons.push("notConnected");
        const unk = [...opsOf(a.effectProgram)].filter((o) => !ops.has(o));
        if (unk.length) reasons.push("unknownOp:" + unk.join("+"));
        const hasCont = Array.isArray(a.continuousEffects) && a.continuousEffects.length;
        if (a.kind === "attack" && !a.effectProgram && !hasCont && a.officialText && a.officialText.trim() && !noProgram.has(a.id)) reasons.push("textOnly");
        if (reasons.length) rows.push({ card: d.name, count: c.count, action: a.id, kind: a.kind, sub: d.subCategory || d.category, name: a.name, reason: reasons.join(","), text: a.officialText });
      }
    }
    out.decks[id] = rows;
    for (const r of rows) (out.cards[r.action || r.card] ||= { ...r, decks: [] }).decks.push(id);
  }
  return out;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const decks = (arg("decks") || [...TRAINING_DECKS, ...EVAL_DECKS].join(",")).split(",");
  const r = audit(decks);
  for (const [id, rows] of Object.entries(r.decks)) console.log(id, rows.length ? rows.map((x) => `${x.card}(${x.kind}:${x.reason})`).join(" / ") : "なし");
  if (arg("json")) fs.writeFileSync(arg("json"), JSON.stringify(r, null, 1));
}
