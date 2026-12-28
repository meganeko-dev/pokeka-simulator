// モデル拡大の固定した条件（scale-config.json・holdout.json）を読み、始める前・再開・判定・予算の決まりを確かめる。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, "../..");
export const CONFIG_FILE = path.join(here, "scale-config.json"), HOLDOUT_FILE = path.join(here, "holdout.json");
export const CFG = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")), HOLDOUT = JSON.parse(fs.readFileSync(HOLDOUT_FILE, "utf8"));
export const fileSha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const bad = (m) => { throw new Error(m); };

// ---- 取り置き・最終判定の保護
const deckFile = (id) => path.join(root, "tools/selfplay/decks", id + ".json");
/** 学習デッキ・取り置きデッキのファイルが、決めたときのまま（ハッシュ）か */
export function checkDeckFiles(H = HOLDOUT, sha = (id) => fileSha(deckFile(id))) {
  for (const [id, want] of [...Object.entries(H.trainDecks), ...Object.entries(H.decks).map(([k, v]) => [k, v.sha256])]) if (sha(id) !== want) bad(`デッキのファイルが、固定したときと違う: ${id}`);
  for (const id of Object.keys(H.decks)) if (H.trainDecks[id]) bad(`取り置きのデッキが学習デッキにある: ${id}`);
}
/** 最終判定のシードとデッキは、--judge が無ければ、どの評価の道具でも使えない */
export function assertEvalAllowed({ seedStart, seedEnd, decks = [], judge = false }) {
  if (judge) return;
  for (const [a, b] of [[709500, 709999], ...CFG.judgeRanges]) if (seedEnd >= a && seedStart <= b) bad(`判定専用のシード ${a}〜${b} は --judge なしでは使えない`);
  for (const d of decks) if (HOLDOUT.decks[d]?.group === "final") bad(`最終判定用のデッキ ${d} は --judge なしでは使えない`);
}

// ---- 実行の条件の固定（再開のとき、1つでも違えば止める）
export function assertSameRun(file, now) {
  const text = JSON.stringify(now, null, 1);
  if (!fs.existsSync(file)) { fs.writeFileSync(file, text, { flag: "wx" }); return "new"; }
  const old = JSON.parse(fs.readFileSync(file, "utf8")), diff = [...new Set([...Object.keys(old), ...Object.keys(now)])].filter((k) => JSON.stringify(old[k]) !== JSON.stringify(now[k]));
  if (diff.length) bad(`前と違う条件では再開できない: ${diff.map((k) => `${k}（前 ${JSON.stringify(old[k])}、今 ${JSON.stringify(now[k])}）`).join("、")}`);
  return "resume";
}
/** 外の条件のハッシュ。最初の条件が書き、ほかの条件は同じ値でなければ止める。置き場所の指定は必須 */
export function checkExoStore(dir, { series, iter, games, exoHash, cond }) {
  if (!dir) bad("--exo-store（外の条件のハッシュを条件どうしで照合する場所）が要る");
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${series}-g${games}-i${String(iter).padStart(3, "0")}.json`);
  try { fs.writeFileSync(f, JSON.stringify({ series, iter, games, exoHash, firstBy: cond }), { flag: "wx" }); return { first: true }; } catch (e) { if (e.code !== "EEXIST") throw e; }
  const x = JSON.parse(fs.readFileSync(f, "utf8"));
  if (x.exoHash !== exoHash) bad(`外の条件のハッシュが、${x.firstBy} の値と違う（系列 ${series} 回り ${iter}: ${x.exoHash} と ${exoHash}）`);
  return { first: false, firstBy: x.firstBy };
}
/** 集めた記録の頭が、いまの重み・条件で集めた物か。want は頭の項目 → 値 */
export function checkHeader(h, want, name = "記録") {
  const d = Object.entries(want).filter(([k, v]) => JSON.stringify(h[k]) !== JSON.stringify(v)).map(([k, v]) => `${k}（記録 ${JSON.stringify(h[k])}、必要 ${JSON.stringify(v)}）`);
  if (d.length) bad(`${name} の条件が違う: ${d.join("、")}`);
}

/** PPO を始める前の確認。固定した値と1つでも違えば止める。smoke は小さな試し（条件の値は同じ、試合の数だけ小さい） */
export function ppoPreflight(x, cfg = CFG) {
  const p = cfg.ppo, want = { epochs: p.epochs, batch: p.batch, lr: p.lr, klCoef: p.klCoef, klMin: p.klMin, penalty: p.penalty, temp: p.temp, dropout: p.dropout, mix: p.mix, mutate: p.mutate, matchTolLogp: cfg.tolerance.ppoLogp, matchTolValue: cfg.tolerance.ppoValue, a0Weights: cfg.a0.weightsSha256, a0ModelPt: cfg.a0.modelPtSha256, ref: cfg.ref.modelPtSha256 };
  const diff = Object.entries(want).filter(([k, v]) => x[k] !== v).map(([k, v]) => `${k}（今 ${x[k]}、固定 ${v}）`);
  if (diff.length) bad(`固定した条件と違う: ${diff.join("、")}`);
  if (!cfg.conditions.includes(x.cond)) bad(`--cond は ${cfg.conditions.join("・")} のどれか`);
  if (x.cond === "a1" && x.startWeights !== cfg.a0.weightsSha256) bad("a1 は A0 の重みから始める");
  if (x.smoke) { if (x.games * x.iters > 4000) bad("--smoke は合計 4,000試合まで"); }
  else {
    if (!cfg.approved.ppo) bad("探索PPO はまだ承認されていない（scale-config.json の approved.ppo）。小さな試しは --smoke");
    if (!cfg.series.includes(x.series)) bad(`系列は ${cfg.series.join("・")} のどれか`);
    if (x.games !== p.games || x.chunk !== p.chunk) bad(`1回りは ${p.games}試合、区切りは ${p.chunk}試合`);
  }
  if (x.iters > p.maxIters) bad(`回りの上限は ${p.maxIters}`);
}
/** 5回りで必ず止める。続けるには、ユーザーの承認の記録（--gate5-approval）が要る */
export const gateStop = (doneIters, approval, cfg = CFG) => doneIters >= cfg.ppo.gateIters && !approval;

// ---- 予算（1行 { hours, phase: "gate5" か "after", what }）
export const budgetHours = (rows, phase = null) => rows.filter((r) => !phase || r.phase === phase).reduce((s, r) => s + r.hours, 0);
/** 次の作業（見込み need 時間）を始めてよいか。review は残りを計算し直すまで止まる線、stop は延ばさない線 */
export function budgetState(rows, need = 0, reviewed = [], cfg = CFG) {
  const b = cfg.budgetHours, g = budgetHours(rows, "gate5"), all = budgetHours(rows), after = rows.some((r) => r.phase === "after");
  if (all + need > b.totalStop || (!after && g + need > b.gate5Stop)) return { state: "stop", used: all, gate5: g };
  for (const [name, used, line] of [["gate5", g, b.gate5Review], ["total", all, b.totalReview]]) if (used >= line && !(name === "gate5" && after) && !reviewed.includes(String(line))) return { state: "review", line, used: all, gate5: g };
  return { state: "ok", used: all, gate5: g };
}

// ---- 5回りの後の判定（台帳「続けるか止めるか」）。差は { diff, lo, hi }、割合は 0.01 = 1ポイント
export function gate5Verdict({ main, improved = null, decks = {}, bad: b, holdout = null, holdoutDecks = {} }, cfg = CFG) {
  const L = cfg.limits, stop = [], hold = [], warn = [];
  if (main.lo < L.nonInferiority) {
    if (main.hi < L.nonInferiority) (improved && improved.lo > 0 ? hold : stop).push(improved && improved.lo > 0 ? "主評価は非劣性の線より下だが、蒸留の直後からは良くなっている" : "主評価が非劣性の線より下で、蒸留の直後からの改善もない");
    else if (!(improved && improved.lo > 0)) hold.push("主評価の区間が非劣性の線をまたぎ、改善も言えない");
  }
  for (const [d, c] of Object.entries(decks)) if (c.diff <= L.deckSevere) (c.hi < 0 ? stop : hold).push(`${d} の勝率が ${(100 * c.diff).toFixed(1)}ポイント`);
  if (b.rel >= L.badStop && b.relLo > 0) stop.push(`悪い手が ${(100 * b.rel).toFixed(1)}% 増えた。原因を調べる`);
  if (holdout && holdout.diff < L.holdoutWarn) warn.push(`未学習デッキの平均が ${(100 * holdout.diff).toFixed(1)}ポイント（警戒。これだけでは打ち切らない）`);
  for (const [d, c] of Object.entries(holdoutDecks)) if (c.diff <= L.holdoutDeckInvestigate) warn.push(`未学習デッキ ${d} が ${(100 * c.diff).toFixed(1)}ポイント。原因を調べる`);
  return { verdict: stop.length ? "停止" : hold.length ? "保留" : "続行", stop, hold, warn };
}
/** Holm 法。p 値の並び → 有意かどうか */
export function holm(ps, alpha = 0.05) {
  const o = ps.map((p, i) => [p, i]).sort((a, b) => a[0] - b[0]), out = ps.map(() => false);
  for (let k = 0; k < o.length; k++) { if (o[k][0] > alpha / (o.length - k)) break; out[o[k][1]] = true; }
  return out;
}
