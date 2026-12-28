// 評価の予定と実績の照合（モデル拡大 段階0。台帳「モデル拡大 段階0」の評価仕様）。
//   node tools/ml/eval-plan.mjs --dir DIR --players a0,b-1 --decks a,b --opps a,b --opp-policy a0 --seed-start S --seed-end E
// 対応キー = 操縦デッキ・相手デッキ・相手の方策・席・先攻・エンジンのシード。モデルは入れない（同じキーの試合どうしを比べる）。
// 予定に無い試合・同じモデルの同じキーの重なり・欠け・片側だけの欠け・失敗が1件でもあれば、集計に進まない（終了コード 3）。上書きや捨てる処理はしない。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const evalKey = (r) => [r.deck, r.opp, r.oppPolicy || "rule", r.side, r.first, r.seed].join("|");
export function plannedKeys({ decks, opps, oppPolicy = "rule", seedStart, seedEnd }) {
  const out = [];
  for (const deck of decks) for (const opp of opps) for (let seed = seedStart; seed <= seedEnd; seed++) for (const side of ["you", "cpu"]) for (const first of ["first", "second"]) out.push(evalKey({ deck, opp, oppPolicy, side, first, seed }));
  return out;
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
