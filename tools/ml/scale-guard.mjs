// モデル拡大の固定した条件（scale-config.json・holdout.json）を読み、始める前・再開・判定・予算の決まりを確かめる。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, "../..");
export const expand = (f) => path.resolve(f.replace(/^~(?=\/)/, os.homedir()));
// 試験のときだけ、POKEKA_SCALE_CONFIG で別の設定を渡せる。その設定には "test": true が要り、置き場所は一時フォルダの中、量は小さい物に限る（本番の台帳・本番の量には届かない）
export const REAL_CONFIG = path.join(here, "scale-config.json"), CONFIG_FILE = process.env.POKEKA_SCALE_CONFIG || REAL_CONFIG, HOLDOUT_FILE = path.join(here, "holdout.json");
export const CFG = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")), HOLDOUT = JSON.parse(fs.readFileSync(HOLDOUT_FILE, "utf8"));
export const fileSha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const bad = (m) => { throw new Error(m); };
export function assertTestConfig(cfg) {
  const tmp = [os.tmpdir(), "/tmp", "/private/tmp"].flatMap((d) => (fs.existsSync(d) ? [d, fs.realpathSync(d)] : [d])), inTmp = (f) => tmp.some((d) => expand(f).startsWith(d + "/"));
  if (cfg.test !== true) bad("別の設定には test: true が要る");
  for (const f of [cfg.budget.ledger, cfg.runRoot, cfg.exo.dir]) if (!inTmp(f)) bad("試験の設定の置き場所は、一時フォルダの中だけ: " + f);
  if (!(cfg.distill.lrTrial.steps <= 50) || !(cfg.distill.testTrainSteps <= 50) || !(cfg.distill.testValBatches <= 20) || !(cfg.ppo.games <= 400)) bad("試験の設定の量が大きすぎる");
}
if (CONFIG_FILE !== REAL_CONFIG) assertTestConfig(CFG);
/** 本番を始めてよいか。kind は distill か ppo。試験の中からは、承認の値に関係なく、本番の設定では始めない */
export function assertApproved(kind, cfg = CFG, env = process.env) {
  if (env.NODE_TEST_CONTEXT && !cfg.test) bad("試験の中から、本番の実験は始めない");
  if (cfg.approved[kind] !== true) bad(kind === "distill" ? "共通蒸留はまだ承認されていない（scale-config.json の approved.distill）" : "探索PPO はまだ承認されていない（scale-config.json の approved.ppo）。小さな試しは --smoke");
}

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
/** 外の条件のハッシュ。基準を書くのは author（scale-config.json の exo.author）だけ。ほかの条件は、基準が無ければ始めず、値が違えば止める。author が無い（小さな試し）ときは、最初の条件が書く */
export function checkExoStore(dir, { series, iter, games, exoHash, cond, author = null }) {
  if (!dir) bad("--exo-store（外の条件のハッシュを条件どうしで照合する場所）が要る");
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${series}-g${games}-i${String(iter).padStart(3, "0")}.json`);
  if (author && cond !== author && !fs.existsSync(f)) bad(`外の条件の基準が無い（系列 ${series} 回り ${iter}）。基準を作るのは ${author} だけ。先に ${author} を回す`);
  if (exoHash === undefined) return { first: false }; // 集める前の、基準があるかの確認だけ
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
export function ppoPreflight(x, cfg = CFG, env = process.env) {
  const p = cfg.ppo, want = { epochs: p.epochs, batch: p.batch, lr: p.lr, klCoef: p.klCoef, klMin: p.klMin, penalty: p.penalty, temp: p.temp, dropout: p.dropout, mix: p.mix, mutate: p.mutate, matchTolLogp: cfg.tolerance.ppoLogp, matchTolValue: cfg.tolerance.ppoValue, a0Weights: cfg.a0.weightsSha256, a0ModelPt: cfg.a0.modelPtSha256, ref: cfg.ref.modelPtSha256 };
  const diff = Object.entries(want).filter(([k, v]) => x[k] !== v).map(([k, v]) => `${k}（今 ${x[k]}、固定 ${v}）`);
  if (diff.length) bad(`固定した条件と違う: ${diff.join("、")}`);
  if (!cfg.conditions.includes(x.cond)) bad(`--cond は ${cfg.conditions.join("・")} のどれか`);
  if (x.cond === "a1" && x.startWeights !== cfg.a0.weightsSha256) bad("a1 は A0 の重みから始める");
  if (x.smoke) { if (x.games * x.iters > 4000) bad("--smoke は合計 4,000試合まで"); }
  else {
    assertApproved("ppo", cfg, env);
    if (!cfg.series.includes(x.series)) bad(`系列は ${cfg.series.join("・")} のどれか`);
    if (x.games !== p.games || x.chunk !== p.chunk) bad(`1回りは ${p.games}試合、区切りは ${p.chunk}試合`);
  }
  if (x.iters > p.maxIters) bad(`回りの上限は ${p.maxIters}`);
}
/** 5回りで必ず止める。続けるには、ユーザーの承認の記録（--gate5-approval）が要る */
/** 続行の承認の指定が、早すぎないか。5回りで止まった印（GATE5）ができる前の指定は断る */
export function assertGate5Approval(approval, doneIters, stopped, cfg = CFG) {
  if (approval === undefined) return;
  if (doneIters < cfg.ppo.gateIters || !stopped) bad(`--gate5-approval は、${cfg.ppo.gateIters}回りで止まった後にだけ指定できる（今は ${doneIters}回り）`);
  if (!String(approval).trim()) bad("--gate5-approval には、承認の文が要る");
}
export const gateStop = (doneIters, approval, cfg = CFG) => doneIters >= cfg.ppo.gateIters && !approval;

// ---- できあがりの印。done.json は最後に書く。無い・中身のハッシュが合わない物は、途中の物として扱う
export function readDone(dir) {
  const f = path.join(dir, "done.json"); if (!fs.existsSync(f)) return null;
  let d; try { d = JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; }
  if (!d.files || !d.files["weights.json"] || !d.files["model.pt"]) return null;
  for (const [n, h] of Object.entries(d.files)) { const x = path.join(dir, n); if (!fs.existsSync(x) || fileSha(x) !== h) return null; }
  return d;
}

// ---- 集めた後、学ぶ前の判定。置き換え・失敗の試合は学習に入れない（feed.mjs が外す）。合計が maxDropRate（0.1%）を超えるときと、
// 罰の対応の誤り・非公開情報の漏れの1件は、重みを更新する前に止める。候補の異常と記録の欠陥の1件は、同じく更新の前の全件の検査（feed.mjs --check、train.py の match_check）が止める
export function collectReasons(t, games, { dropped, hidden } = {}, cfg = CFG) {
  const r = [], n = t.failed + (t.substituted || 0);
  if (t.games !== games) r.push(`試合の数 ${t.games}（予定 ${games}）`);
  if (!Number.isFinite(n) || n / games > cfg.ppo.maxDropRate) r.push(`学習に使えない試合 ${n}/${games}（失敗 ${t.failed}、置き換え ${t.substituted}）`);
  if (!Array.isArray(dropped) || dropped.length !== n) r.push(`外した試合の一覧 ${dropped ? dropped.length : "無し"} が、数 ${n} と合わない`);
  if (!hidden || hidden.ok !== true) r.push("非公開情報の漏れの検査: " + (hidden ? `漏れ ${hidden.leaks}、記憶の誤り ${hidden.trackerBad}、戻せない ${hidden.notRestored}、点 ${hidden.points}` : "結果が無い"));
  if (cfg.ppo.penalty && !t.pen) r.push("罰の数の記録が無い");
  for (const k of ["unmatched", "duplicate", "wrongSide", "probeErrors"]) if (t.pen && t.pen[k] !== 0) r.push(`罰の対応付け ${k} ${t.pen[k]}`);
  return r;
}

// ---- 判定。差は { diff, lo, hi }、割合は 0.01 = 1ポイント
const okCi = (c) => !!c && [c.diff, c.lo, c.hi].every(Number.isFinite) && c.lo <= c.diff && c.diff <= c.hi;
const tech = (m) => ({ verdict: "技術停止", stop: m, hold: [], warn: [] });
/** 蒸留の後、その条件の PPO を始めてよいか。main は2本の平均の A0 との差、kl は1本ずつの版2b との KL */
export function distillVerdict({ main, kl }, cfg = CFG) {
  const L = cfg.limits, m = [];
  if (!okCi(main)) m.push("主評価の差が、有限でないか区間が逆"); if (!Array.isArray(kl) || kl.length !== cfg.series.length || kl.some((x) => !Number.isFinite(x) || x < 0)) m.push("版2b との KL が2本分そろわない");
  if (m.length) return tech(m); const stop = [];
  if (main.hi < L.distillStop) stop.push(`A0 との差の区間の上限が ${(100 * main.hi).toFixed(1)}ポイント（線 ${100 * L.distillStop}）`);
  kl.forEach((x, i) => { if (x >= L.klRefStop) stop.push(`${cfg.series[i]} の版2b との KL が ${x.toFixed(3)}（線 ${L.klRefStop}）`); });
  return { verdict: stop.length ? "停止" : "続行", stop, hold: [], warn: [] };
}
/** 5回りの後の判定（台帳「続けるか止めるか」）。必須の結果が欠ける・有限でない・区間が逆なら、合否を出さずに技術停止 */
export function gate5Verdict({ cond, main, improved = null, decks = {}, bad: b, holdout = null, holdoutDecks = {}, rule = null }, cfg = CFG, H = HOLDOUT) {
  const L = cfg.limits, stop = [], hold = [], warn = [], m = [], want = (name, c) => { if (!okCi(c)) m.push(`${name} が無いか、有限でないか、区間が逆`); };
  if (!cfg.conditions.includes(cond)) m.push("条件の名前が無い"); want("主評価", main); if (cond !== "a1") want("蒸留直後からの改善", improved); else if (improved) want("改善", improved);
  for (const d of cfg.evalDecks) want("デッキ別 " + d, decks[d]); want("未学習デッキの平均", holdout); for (const [d, x] of Object.entries(H.decks)) if (x.group === "select") want("未学習デッキ " + d, holdoutDecks[d]); want("副評価", rule);
  want("悪い手", b && { diff: b.rel, lo: b.relLo, hi: b.relHi }); if (m.length) return tech(m);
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
