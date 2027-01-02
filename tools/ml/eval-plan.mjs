// 評価の予定と実績の照合（モデル拡大 段階0。台帳「モデル拡大 段階0」の評価仕様）。
//   node tools/ml/eval-plan.mjs --dir DIR --players a0,b-1 --decks a,b --opps a,b --opp-policy a0 --seed-start S --seed-end E
// 対応キー = 操縦デッキ・相手デッキ・相手の方策・席・先攻・エンジンのシード。モデルは入れない（同じキーの試合どうしを比べる）。
// 予定に無い試合・同じモデルの同じキーの重なり・欠け・片側だけの欠け・失敗が1件でもあれば、集計に進まない（終了コード 3）。上書きや捨てる処理はしない。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CFG, HOLDOUT } from "./scale-guard.mjs";

export const evalKey = (r) => [r.deck, r.opp, r.oppPolicy || "rule", r.side, r.first, r.seed].join("|");
export function plannedKeys({ decks, opps, oppPolicy = "rule", seedStart, seedEnd }) {
  const out = [];
  for (const deck of decks) for (const opp of opps) for (let seed = seedStart; seed <= seedEnd; seed++) for (const side of ["you", "cpu"]) for (const first of ["first", "second"]) out.push(evalKey({ deck, opp, oppPolicy, side, first, seed }));
  return out;
}
const sameSet = (a, b) => a.length === b.length && new Set(a).size === a.length && a.every((x) => b.includes(x));
/** 同じ名前・同じ重みの二重の指定を断る。l: [[名前, 重みのハッシュ]…] */
export function distinctPlayers(l) {
  if (new Set(l.map((x) => x[0])).size !== l.length) throw new Error("同じ名前のモデルが2回ある: " + l.map((x) => x[0]));
  const by = new Map(); for (const [id, h] of l) { if (by.has(h)) throw new Error(`同じ重みが2回ある: ${by.get(h)} と ${id}`); by.set(h, id); }
  return Object.fromEntries(l);
}
/** 対m035（finalRobust）の評価の形: 相手は固定した m035 だけ、指すのは A0 と候補1本だけ。player・相手は { 名前: 重みのハッシュ } */
export function assertRobust({ players, oppWeights }, cfg = CFG) {
  const o = Object.entries(oppWeights || {}), p = players || {};
  if (o.length !== 1 || o[0][0] !== cfg.robust.id || o[0][1] !== cfg.robust.weightsSha256) throw new Error(`対${cfg.robust.id}の評価の相手が、固定した ${cfg.robust.id} の重みではない: ${JSON.stringify(oppWeights || null)}`);
  if (Object.keys(p).length !== 2 || p.a0 !== cfg.a0.weightsSha256) throw new Error(`対${cfg.robust.id}の評価は、固定した A0（名前 a0）と候補1本の2つだけ: ${Object.keys(p)}`);
  if (Object.values(p).includes(cfg.robust.weightsSha256)) throw new Error(`候補が、相手の ${cfg.robust.id} と同じ重み`);
}
/** 最終判定の内訳（1モデルの試合数）。合計は予算の evalGames.final と同じ（試験で確かめる） */
export function finalParts(cfg = CFG, H = HOLDOUT) {
  const n = (k, decks) => 4 * decks * cfg.evalDecks.length * (cfg.seeds[k][1] - cfg.seeds[k][0] + 1), D = cfg.evalDecks.length, h = Object.values(H.decks).filter((d) => d.group === "final").length;
  return { main: n("final", D), rule: n("final", D), holdout: n("holdoutFinal", h), robust: n("finalRobust", D) };
}
/** モデル拡大の評価の範囲（710,000〜749,999）なら、予算台帳の作業。決めたシード・デッキの組と少しでも違えば断る。範囲の外なら null。players・oppWeights は finalRobust だけで確かめる */
export function scaleTask({ seedStart, seedEnd, decks, opps, stage, cond, players, oppWeights }, cfg = CFG, H = HOLDOUT) {
  const mine = cfg.test && Object.values(cfg.seeds).some((x) => x[0] === seedStart && x[1] === seedEnd); // 試験用の設定だけ、技術確認のシードを割り当てられる
  if (!mine && (seedEnd < 710000 || seedStart > 749999)) return null;
  const k = Object.keys(cfg.seeds).find((x) => cfg.seeds[x][0] === seedStart && cfg.seeds[x][1] === seedEnd); if (!k) throw new Error(`モデル拡大の評価のシードが、決めた範囲と違う: ${seedStart}〜${seedEnd}`);
  const group = { holdoutSelect: "select", holdoutFinal: "final" }[k], want = group ? Object.keys(H.decks).filter((d) => H.decks[d].group === group) : cfg.evalDecks;
  if (!sameSet(decks, want)) throw new Error(`操縦のデッキが、決めた組と違う: ${decks}（必要 ${want}）`); if (!sameSet(opps, cfg.evalDecks)) throw new Error(`相手のデッキが、決めた組と違う: ${opps}（必要 ${cfg.evalDecks}）`);
  if (k === "finalRobust") assertRobust({ players, oppWeights }, cfg);
  const task = { select: "select", holdoutSelect: "select", selectExtra: "extra", main: "main", final: "final", holdoutFinal: "final", finalRobust: "final" }[k];
  if (["select", "extra"].includes(task) && !["distill", "iter5", "iter20"].includes(stage)) throw new Error("--stage distill・iter5・iter20 のどれかが要る");
  if (task === "extra" && !(cfg.conditions.includes(cond) && stage !== "distill")) throw new Error("追加の評価には、--cond（条件）と --stage iter5・iter20 が要る");
  return { task, ...(stage && ["select", "extra"].includes(task) ? { stage } : {}), ...(task === "extra" ? { cond } : {}) };
}
/** 予定のファイル（eval5-drive.mjs が、始める前に書く） */
export const PLAN_FILE = "plan.json";
/** 出力の場所を、予定と照合する。予定が無い・1件でも合わなければ止める。集計は、必ずこれを通してから */
export function assertEvalComplete(dir) {
  const f = path.join(dir, PLAN_FILE);
  if (!fs.existsSync(f)) throw new Error("予定（plan.json）が無い。集計しない: " + dir);
  if (fs.existsSync(path.join(dir, "ANOMALY"))) throw new Error("ANOMALY がある。集計しない: " + dir);
  const plan = JSON.parse(fs.readFileSync(f, "utf8")), players = Object.keys(plan.players);
  const rows = fs.readdirSync(dir).filter((x) => x.endsWith(".jsonl")).flatMap((x) => fs.readFileSync(path.join(dir, x), "utf8").trim().split("\n").filter(Boolean).map((l) => { const { player, deck, opp, oppPolicy, side, first, seed, status, an } = JSON.parse(l); return { player, deck, opp, oppPolicy, side, first, seed, status, an }; }));
  const r = checkEval(rows, { ...plan, players });
  if (!r.ok) throw new Error("評価の予定と実績が合わない。集計しない: " + JSON.stringify(r));
  return { plan, check: r };
}
export function checkEval(rows, plan) {
  const keys = plannedKeys(plan), want = new Set(keys), seen = new Map(plan.players.map((p) => [p, new Map()]));
  const r = { plannedKeys: keys.length, plannedGames: keys.length * plan.players.length, games: rows.length, duplicates: 0, unplanned: 0, unknownPlayer: 0, failures: 0, anomalies: 0, missing: 0, oneSided: 0 };
  for (const x of rows) {
    const k = evalKey(x), m = seen.get(x.player);
    if (!m) { r.unknownPlayer++; continue; }
    if (!want.has(k)) { r.unplanned++; continue; }
    if (m.has(k)) r.duplicates++;
    m.set(k, x);
    if (x.status !== "ok") r.failures++;
    if (Object.values(x.an || {}).some((v) => v)) r.anomalies++;
  }
  for (const k of keys) {
    const n = plan.players.filter((p) => seen.get(p).has(k)).length;
    r.missing += plan.players.length - n;
    if (n > 0 && n < plan.players.length) r.oneSided++;
  }
  r.ok = r.games === r.plannedGames && !["duplicates", "unplanned", "unknownPlayer", "failures", "anomalies", "missing", "oneSided"].some((k) => r[k]);
  return r;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; }, dir = arg("dir");
  const rows = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").trim().split("\n").filter(Boolean).map(JSON.parse));
  const r = checkEval(rows, { players: arg("players").split(","), decks: arg("decks").split(","), opps: arg("opps").split(","), oppPolicy: arg("opp-policy", "rule"), seedStart: +arg("seed-start"), seedEnd: +arg("seed-end") });
  console.log(JSON.stringify(r)); process.exit(r.ok ? 0 : 3);
}
