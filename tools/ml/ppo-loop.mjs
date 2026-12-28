// 案4 段4B・4C: PPO を回す道具（docs/cpu-ml-wp2-value-ppo-design-2026-12-21.md 第3節）。回す前に条件を台帳に書くこと。
//   node tools/ml/ppo-loop.mjs --run-dir DIR --start DIR4A --ref v2b/model.pt --iters 30 [--games 20000] [--workers 8]
//     [--seed-start 800000 --seed-end 899999] [--eval-every 5] [--eval-seed-start 705000 --eval-seed-end 705499] --eval-base DIR
//     [--kl-coef 0.1 --kl-decay 0.95 --kl-min 0.02] [--lr 1e-4] [--ppo-epochs 3] [--batch 1024] [--check-val DIR] [--parity-shard X]
// 回り i: m{i}（i=0 は --start の model.pt・weights.json）で集める → data{i} → 学ぶ → m{i+1} → JS と Python の一致 → progress.jsonl に1行。
// (i+1) が --eval-every の倍数なら m{i+1} を評価: 7対面をモデルの試合だけ回し（--no-teacher）、教師の行と版2b の行は --eval-base
//   （段4A の評価。同じシードの v2b-<対面>.jsonl）から取って、同じシード・側・先攻で対にする。
// 止める線: 主評価（crustle-v1）で m − 版2b の区間の上限が0より下（有意に下）が、評価2回続いたら止めて STOPPED を書く。
// 過去の重み（相手の25%）: m0 と、評価した回りの m。途中で止めても、終わった回りは残り、--iters を増やして続けられる。
// 比較系列（モデル拡大）: --series s1 --cond a1|b0|b|c0 --a0 A0/weights.json --exo-store DIR --budget FILE [--smoke] [--gate5-approval "承認の記録"] [--budget-reviewed 45]
//   学習の設定・許容差・罰・温度・欠落は scale-config.json だけから読む（引数では変えられない）。始める前に、重みのハッシュと合わせて確かめる。
//   条件と結果の対応は RUN/run-config.json に固定し、重み・設定・コミットのどれかが違えば再開しない。5回りで必ず止まる。
//   試合を通し番号の区切り（--chunk）ごとのファイルに集める。止めても、終わった区切りは使い、残りだけを集める。並列の数は結果に影響しない。
//   過去の重みの枠は A0 に固定し、途中の評価と、自分の過去の重みの追加はしない。学ぶ前に一致の検査をする。
// 集めた記録は新しい3回り分だけ残す（1回り 約0.25GB の見込み）。重みと数の記録は全部残す。
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { guardReasons } from "./ppo-guard.mjs";
import { pairCompare } from "./pair-compare.mjs";
import { execFileSync } from "node:child_process";
import { engineSeed, roundHash, trainSeed } from "./series-seed.mjs";
import { CFG, CONFIG_FILE, assertGate5Approval, assertSameRun, checkDeckFiles, checkExoStore, checkHeader, collectReasons, expand, fileSha, gateStop, ppoPreflight, readDone } from "./scale-guard.mjs";
import { holdBudget, initLedger, ledgerPath, readLedger } from "./scale-budget.mjs";
import { distillGate } from "./scale-summary.mjs";
import { readHeader } from "./distill-data.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
const PY = arg("python", "/Users/takenaka/pokeka-data/ml-venv/bin/python");
const RUN = path.resolve(arg("run-dir"));
const START = path.resolve(arg("start")), REF = path.resolve(arg("ref"));
const ITERS = +arg("iters", 30), GAMES = +arg("games", 20000), WORKERS = +arg("workers", 8);
const SEED0 = +arg("seed-start", 800000), SEED1 = +arg("seed-end", 899999);
const SEED_SCHEME = arg("seed-scheme", "legacy"); // sequential: 範囲を使い切るまでシードが重ならない（ppo-collect.mjs の gameSeed）
const RUN_SEED = +arg("run-seed", 0); // 同じ条件で乱数だけ違う学習を回すとき（集めるときの乱数と、学ぶときの乱数）
const SERIES = arg("series"), COND = arg("cond"), SMOKE = process.argv.includes("--smoke"), REAL = SERIES && !SMOKE, EXO_STORE = REAL ? expand(CFG.exo.dir) : arg("exo-store"), BUDGET = REAL ? ledgerPath() : arg("budget"), GATE5 = arg("gate5-approval"), DISTILL_EVAL = arg("distill-eval");
const FIXED = { penalty: "penalty", "kl-coef": "klCoef", "kl-min": "klMin", lr: "lr", "ppo-epochs": "epochs", batch: "batch", mix: "mix", mutate: "mutate" }; // 比較系列では、固定した値を使う
if (SERIES) for (const k of [...Object.keys(FIXED), "kl-decay", "match-tol", "match-tol-value", "eval-every", "seed-scheme", "seed-start", "seed-end", "run-seed"]) if (arg(k) !== undefined) throw new Error(`--series では --${k} を指定できない（scale-config.json の値を使う）`);
const fixed = (k, d) => (SERIES ? String(CFG.ppo[FIXED[k]]) : arg(k, d));
const PENALTY = fixed("penalty", "0"); // 悪い手の罰（WP2-TRAIN-5 の D）。0 なら検出器も付けない
const CHUNK = +arg("chunk", 625);
if (SERIES && !(arg("a0") && EXO_STORE && BUDGET)) throw new Error("--series --smoke には --a0・--exo-store・--budget が要る");
if (REAL) { // 本番の置き場所は1つに決まる。予算台帳・外の条件の共有先・回す場所・初めの重みを、引数で変えられない
  for (const k of ["exo-store", "budget"]) if (arg(k) !== undefined) throw new Error(`本番では --${k} を指定できない（scale-config.json の場所を使う）`);
  if (RUN !== path.join(expand(CFG.runRoot), `ppo-${COND}-${SERIES}`)) throw new Error(`--run-dir は ${CFG.runRoot}/ppo-${COND}-${SERIES} だけ`);
  if (COND !== "a1" && START !== path.join(expand(CFG.runRoot), `distill-${COND}-${SERIES}`)) throw new Error(`--start は ${CFG.runRoot}/distill-${COND}-${SERIES} だけ`);
  if (COND !== "a1" && !DISTILL_EVAL) throw new Error("蒸留の後の主評価（--distill-eval DIR[,DIR]）が要る");
}
const A0_PT = SERIES && path.join(path.dirname(path.resolve(arg("a0"))), "model.pt"); // A0 との KL を記録するため
if (SERIES && !fs.existsSync(A0_PT)) throw new Error("A0 の model.pt が無い: " + A0_PT);
if (SERIES && !(arg("check-val") && arg("parity-shard"))) throw new Error("--series には --check-val と --parity-shard が要る");
const EVAL_EVERY = SERIES ? 0 : +arg("eval-every", 5), ES0 = +arg("eval-seed-start", 705000), ES1 = +arg("eval-seed-end", 705499);
const EVAL_BASE = arg("eval-base") ? path.resolve(arg("eval-base")) : null;
const KL0 = +fixed("kl-coef", 0.1), KLD = +arg("kl-decay", 0.95), KLMIN = +fixed("kl-min", 0.02);
const LR = fixed("lr", "0.0001"), PEPOCHS = fixed("ppo-epochs", "3"), BATCH = fixed("batch", "1024");
const MIX = fixed("mix", "0.5,0.25,0.25"), MUTATE = fixed("mutate", "0.3");
const CHECK_VAL = arg("check-val"), PARITY_SHARD = arg("parity-shard");
const MATCHUPS = ["crustle-v1", "dragapult-fire-v2", "raging-bolt-v1", "mega-sharpedo-v1", "mega-excadrill-v1", "toxtricity-v1", "blaziken-dragapult-v1"];

const pad = (i) => String(i).padStart(3, "0");
const mdir = (i) => (i === 0 ? START : path.join(RUN, "m" + pad(i)));
const log = (s) => console.log(`== ${new Date().toISOString()} ${s}`);
function run(cmd, args, { out = null, cwd = ROOT } = {}) {
  return new Promise((res, rej) => {
    const p = spawn(cmd, args, { cwd, stdio: ["ignore", out ? fs.openSync(out, "w") : "inherit", out ? fs.openSync(out + ".err", "w") : "inherit"] });
    p.on("exit", (code) => (code === 0 ? res() : rej(new Error(`${path.basename(cmd)} ${args.slice(0, 2).join(" ")} が ${code} で終わった`))));
  });
}
const readJsonl = (f) => fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse);
const appendJ = (f, o) => fs.appendFileSync(f, JSON.stringify(o) + "\n");

/** 比較系列の1回り。区切りごとのファイルに集め、外の条件のハッシュを出す */
async function collectSeries(i, frozen) {
  const dir = path.join(RUN, "data" + pad(i)), t0 = Date.now(), n = Math.ceil(GAMES / CHUNK), res = [];
  fs.mkdirSync(dir, { recursive: true });
  const read = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8").trim().split("\n").pop()); } catch { return null; } };
  if (REAL) checkExoStore(EXO_STORE, { series: SERIES, iter: i, games: GAMES, cond: COND, author: CFG.exo.author }); // 基準が無ければ、集める前に止める
  const modelHash = fileSha(path.join(mdir(i), "weights.json")), a0Hash = fileSha(frozen[0]);
  let next = 0;
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    for (let c; (c = next++) < n;) {
      const out = path.join(dir, `c${pad(c)}.rec.zst`);
      if (!(fs.existsSync(out) && read(out + ".json"))) {
        await run("node", ["tools/ml/ppo-collect.mjs", "--model", path.join(mdir(i), "weights.json"), "--frozen", frozen[0], "--seed-scheme", "series", "--series", SERIES, "--iter", String(i),
          "--games-per-iter", String(GAMES), "--index-start", String(c * CHUNK), "--index-end", String(Math.min(GAMES, (c + 1) * CHUNK) - 1), "--penalty", PENALTY, "--mix", MIX, "--mutate", MUTATE, "--out", out], { out: out + ".json" });
      }
      res[c] = read(out + ".json");
      // 前に集めた区切りも、いま集めた区切りも、いまの重み・相手・条件の物だけを使う。中身の全件の検査は、学ぶ前にする
      checkHeader(await readHeader(out), { modelHash, frozen: [a0Hash], series: SERIES, iter: i, gamesPerIter: GAMES, indexStart: c * CHUNK, indexEnd: Math.min(GAMES, (c + 1) * CHUNK) - 1, penalty: +PENALTY, temp: CFG.ppo.temp, mix: MIX.split(",").map(Number), mutate: +MUTATE, seedScheme: "series" }, out);
    }
  }));
  const tally = {};
  const sum = (a, b) => { for (const [k, v] of Object.entries(b)) if (typeof v === "object") sum((a[k] ??= {}), v); else a[k] = (a[k] || 0) + v; };
  for (const r of res) sum(tally, r.tally);
  const exo = roundHash(res.flatMap((r) => r.exo), GAMES);
  const exoCheck = checkExoStore(EXO_STORE, { series: SERIES, iter: i, games: GAMES, exoHash: exo, cond: COND, author: REAL ? CFG.exo.author : null });
  const uses = new Map(); // ここまでの回りで、同じエンジンのシードを何回使ったか
  for (let k = 0; k <= i; k++) for (let g = 0; g < GAMES; g++) { const s = engineSeed(k, g, GAMES); uses.set(s, (uses.get(s) || 0) + 1); }
  const dropped = res.flatMap((r) => r.dropped).sort((a, b) => a.index - b.index);
  return { dir, tally, dropped, seconds: (Date.now() - t0) / 1000, series: { id: SERIES, seedScheme: "series", exoHash: exo, exoCheck, uniqueSeeds: uses.size, maxSeedUse: Math.max(...uses.values()) } };
}

async function collect(i, frozen) {
  if (SERIES) return collectSeries(i, frozen);
  const dir = path.join(RUN, "data" + pad(i));
  fs.mkdirSync(dir, { recursive: true });
  const per = Math.ceil(GAMES / WORKERS);
  const t0 = Date.now();
  await Promise.all(Array.from({ length: WORKERS }, (_, k) => {
    const out = path.join(dir, `w${k}.rec.zst`);
    if (fs.existsSync(out) && fs.existsSync(out + ".json")) return Promise.resolve();
    return run("node", ["tools/ml/ppo-collect.mjs", "--model", path.join(mdir(i), "weights.json"), "--frozen", frozen.join(","),
      "--games", String(per), "--seed-start", String(SEED0), "--seed-end", String(SEED1), "--iter", String(i), "--worker", String(k),
      "--seed-scheme", SEED_SCHEME, "--run-seed", String(RUN_SEED), "--penalty", PENALTY, "--workers", String(WORKERS), "--mix", MIX, "--mutate", MUTATE, "--out", out], { out: out + ".json" });
  }));
  const tally = { games: 0, failed: 0, decisions: 0, byOpp: { self: 0, frozen: 0, rule: 0 }, ruleGames: 0, ruleWins: 0, ruleDraws: 0, mutated: 0, deckOutLossLearner: 0,
    ...(+PENALTY ? { pen: { applied: 0, hits: 0, forced: 0, capped: 0, overlap: 0, unmatched: 0, duplicate: 0, wrongSide: 0, probeErrors: 0 } } : {}) };
  for (let k = 0; k < WORKERS; k++) {
    const r = JSON.parse(fs.readFileSync(path.join(dir, `w${k}.rec.zst.json`), "utf8").trim().split("\n").pop());
    for (const [key, v] of Object.entries(r.tally)) {
      if (typeof v === "object") for (const [a, b] of Object.entries(v)) tally[key][a] += b; else tally[key] += v;
    }
  }
  return { dir, tally, seconds: (Date.now() - t0) / 1000 };
}

/** 学び終えた重みか。比較系列は、最後に書く印（done.json）と全ファイルのハッシュ、元の重み・種まで合う物だけ */
function learned(i, seed) {
  const out = mdir(i + 1); if (!SERIES) return fs.existsSync(path.join(out, "weights.json"));
  const d = readDone(out); return !!d && d.kind === "ppo" && d.from === fileSha(path.join(mdir(i), "model.pt")) && d.seed === seed;
}

async function learn(i, dataDir, plan) {
  const out = mdir(i + 1), seed = SERIES ? trainSeed(SERIES, i, "ppo") : RUN_SEED * 1000 + i + 1;
  if (SERIES) fs.writeFileSync(path.join(dataDir, "plan.json"), JSON.stringify(plan));
  const kl = Math.max(KLMIN, KL0 * Math.pow(KLD, i));
  if (!learned(i, seed)) {
    fs.rmSync(out, { recursive: true, force: true });
    await run(PY, ["tools/ml/train.py", "--ppo", "--model", path.join(mdir(i), "model.pt"), "--ref", REF, "--train-dir", dataDir,
      "--val-dir", CHECK_VAL, "--out", out, "--epochs", PEPOCHS, "--batch", BATCH, "--lr", LR, "--kl-coef", String(kl), "--workers", "8", "--seed", String(seed),
      ...(SERIES ? ["--match-tol", String(CFG.tolerance.ppoLogp), "--match-tol-value", String(CFG.tolerance.ppoValue), "--kl-a0", A0_PT, "--ppo-emb-dropout", String(CFG.ppo.dropout), "--match-games", String(GAMES), "--match-plan", path.join(dataDir, "plan.json"), ...(i === 0 ? ["--first-iter"] : [])] : [])],
      { out: out + ".train.out" });
  }
  const lines = readJsonl(path.join(out, "train-log.jsonl"));
  const ts = lines.filter((x) => x.event === "trainStats").pop(), val = lines.filter((x) => x.event === "val").pop();
  return { klCoef: kl, train: ts && { ...ts.mean, valueExplainedVar: ts.valueExplainedVar, steps: ts.steps, seen: ts.seen, order: ts.order, params: ts.params },
    ...(SERIES ? { match: JSON.parse(fs.readFileSync(path.join(out, "match-check.json"), "utf8")) } : {}),
    agree: val && { all: val.agreement, action: val.byKind.action.agreement } };
}

async function parity(i) {
  const m = mdir(i);
  await run(PY, ["tools/ml/train.py", "--val-dir", CHECK_VAL, "--model", path.join(m, "model.pt"), "--dump-logits", path.join(m, "parity-logits-f64.json"),
    "--dump-shard", PARITY_SHARD, "--dump-f64"], { out: path.join(m, "parity-dump.out") });
  await run("node", ["tools/ml/parity.mjs", "--weights", path.join(m, "weights.json"), "--shard", PARITY_SHARD, "--logits", path.join(m, "parity-logits-f64.json")],
    { out: path.join(m, "parity.json") }).catch(() => {});
  const r = JSON.parse(fs.readFileSync(path.join(m, "parity.json"), "utf8").trim() || "{}");
  if (!r.ok) throw new Error(`m${pad(i)} の JS と Python の一致が線を超えた: ${JSON.stringify(r)}`);
  return r;
}

async function evaluate(i) {
  const dir = path.join(RUN, "eval-m" + pad(i));
  fs.mkdirSync(dir, { recursive: true });
  await Promise.all(MATCHUPS.map((a) => {
    const out = path.join(dir, a + ".jsonl");
    if (fs.existsSync(out + ".done")) return Promise.resolve();
    fs.rmSync(out, { force: true });
    return run("node", ["tools/ml/eval-model.mjs", "--model", path.join(mdir(i), "weights.json"), "--a", a, "--b", "basicbox-v3", "--look", "on",
      "--seed-start", String(ES0), "--seed-end", String(ES1), "--no-teacher", "--out", out], { out: out + ".out" }).then(() => fs.writeFileSync(out + ".done", ""));
  }));
  const rows = {};
  for (const a of MATCHUPS) {
    const f = path.join(dir, a + ".jsonl"), base = path.join(EVAL_BASE, `v2b-${a}.jsonl`);
    const games = readJsonl(f);
    rows[a] = {
      games: games.length, failures: games.filter((g) => g.model.status !== "ok").length,
      deckOutLosses: games.filter((g) => g.model.youWin === 0 && g.model.primary === "deckOut").length,
      vsTeacher: pairCompare(f, "model", base, "teacher"), vsV2b: pairCompare(f, "model", base, "model"),
    };
  }
  return rows;
}

async function main() {
  fs.mkdirSync(RUN, { recursive: true });
  const prog = path.join(RUN, "progress.jsonl");
  if (fs.existsSync(path.join(RUN, "STOPPED"))) { log("STOPPED がある。止めた理由を見てから続けること"); process.exit(1); }
  const done = fs.existsSync(prog) ? readJsonl(prog) : [];
  const frozen = [SERIES ? path.resolve(arg("a0")) : path.join(START, "weights.json")];
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim();
  if (SERIES && execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: ROOT, encoding: "utf8" }).trim()) throw new Error("コミットしていない変更がある。凍結した作業ツリーで回すこと");
  for (const r of done) if (r.eval) frozen.push(path.join(mdir(r.iter + 1), "weights.json"));
  if (SERIES) {
    checkDeckFiles();
    const sha = { startWeights: fileSha(path.join(START, "weights.json")), startModelPt: fileSha(path.join(START, "model.pt")), a0Weights: fileSha(frozen[0]), a0ModelPt: fileSha(A0_PT), ref: fileSha(REF) };
    const conf = { cond: COND, series: SERIES, smoke: SMOKE, games: GAMES, chunk: CHUNK, epochs: +PEPOCHS, batch: +BATCH, lr: +LR, klCoef: KL0, klMin: KLMIN, penalty: +PENALTY, temp: CFG.ppo.temp, dropout: CFG.ppo.dropout, mix: MIX, mutate: +MUTATE, matchTolLogp: CFG.tolerance.ppoLogp, matchTolValue: CFG.tolerance.ppoValue, ...sha };
    ppoPreflight({ ...conf, iters: ITERS });
    log("条件の確認: " + assertSameRun(path.join(RUN, "run-config.json"), { ...conf, commit, config: fileSha(CONFIG_FILE), node: process.version }));
    for (const r of done) if (fileSha(path.join(mdir(r.iter + 1), "weights.json")) !== r.weightsSha256) throw new Error(`${r.model} の重みが、記録したハッシュと違う。再開しない`);
  }
  if (SERIES) {
    // 5回りの後の続行の承認は、5回りで止まって報告した後にだけ渡せる。先に渡しておくことはできない
    assertGate5Approval(GATE5, done.length, fs.existsSync(path.join(RUN, "GATE5")));
    if (SMOKE && !fs.existsSync(BUDGET)) initLedger(BUDGET, { smoke: true }); readLedger(BUDGET);
    if (REAL && COND !== "a1") {
      // 蒸留の2本ができあがっていて、同じ学習率の選択を使い、A0 相手の主評価と版2b との KL が線の中にあること
      const D = CFG.series.map((s) => readDone(path.join(expand(CFG.runRoot), `distill-${COND}-${s}`))); if (D.some((d) => !d || d.kind !== "distill" || d.arch !== COND)) throw new Error(`${COND} の蒸留の2本が、できあがっていない`);
      if (new Set(D.map((d) => d.trial)).size !== 1) throw new Error("2本の蒸留が、違う学習率の選択を使っている");
      const g = distillGate(DISTILL_EVAL.split(",").map((x) => path.resolve(x)), COND, D.map((d) => d.files["weights.json"]), D.map((d) => d.klRef)); fs.writeFileSync(path.join(RUN, "distill-gate.json"), JSON.stringify(g, null, 1));
      if (g.verdict !== "続行") throw new Error(`蒸留の後の判定が「${g.verdict}」なので、PPO を始めない: ${g.stop.join("、")}`);
      if (!done.length) log("蒸留した重みの JS と Python の一致: " + JSON.stringify(await parity(0)));
    }
  }
  let belowStreak = 0;
  for (const r of done) if (r.eval) belowStreak = r.eval["crustle-v1"].vsV2b.diffBySeed.hi < 0 ? belowStreak + 1 : 0;
  for (let i = done.length; i < ITERS; i++) {
    const t0 = Date.now(); let budget = null;
    if (SERIES) {
      if (gateStop(i, GATE5)) {
        fs.writeFileSync(path.join(RUN, "GATE5"), `${new Date().toISOString()} ${i}回り終わり。ここで必ず止める。評価して報告し、続きはユーザーの承認（--gate5-approval）の後\n`);
        log(`${i}回りで止める（5回りの後の必須停止）`); process.exit(5);
      }
      budget = await holdBudget({ task: "ppo", cond: COND, series: SERIES, iter: i }, SMOKE ? { ledger: path.resolve(BUDGET) } : {});
    }
    log(`iter ${i} collect`);
    const c = await collect(i, frozen);
    const halt = (what, why) => { fs.writeFileSync(path.join(RUN, "STOPPED"), `${what}。重みを更新せずに止めた（iter ${i}）: ${why.join("; ")}\n`); log("更新の前に止める: " + why.join("; ")); process.exit(4); };
    if (SERIES) {
      // 学習から外す試合は、記録のデータを消した後も残るよう、別の場所に一覧を書く
      fs.writeFileSync(path.join(RUN, `dropped-i${pad(i)}.json`), JSON.stringify({ iter: i, games: c.tally.games, failed: c.tally.failed, substituted: c.tally.substituted, limit: CFG.ppo.maxDropRate, list: c.dropped }, null, 1) + "\n");
      const hf = path.join(RUN, `hidden-i${pad(i)}.json`); fs.rmSync(hf, { force: true }); await run("node", ["tools/ml/hidden-scan.mjs", "--iter", String(i), "--out", hf], { out: hf + ".out" }).catch(() => {});
      const why = collectReasons(c.tally, GAMES, { dropped: c.dropped, hidden: fs.existsSync(hf) ? JSON.parse(fs.readFileSync(hf, "utf8")) : null }); // 失敗・置き換え・罰の対応の異常は、重みを更新する前に扱う
      if (why.length) halt("集めた記録の異常", why);
    }
    log(`iter ${i} learn`);
    const l = await learn(i, c.dir, SERIES && { games: c.tally.games, droppedGames: c.tally.failed + c.tally.substituted, decisions: c.tally.usable.decisions, byKind: c.tally.usable.byKind }).catch((e) => {
      const f = path.join(mdir(i + 1), "match-check.json"), m = SERIES && fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null;
      if (m && !m.ok) halt("学ぶ前の全件の検査の異常", Object.keys(m.problems).length ? Object.entries(m.problems).map(([k, n]) => `${k} ${n}`) : [`確率・価値の差が許容を超えたか、有限でない（${m.maxLogp}、${m.maxDistLogp}、${m.maxValue}、${m.nonFinite}）`]); throw e;
    });
    log(`iter ${i} parity`);
    const p = await parity(i + 1);
    const row = { iter: i, model: "m" + pad(i + 1), commit, ...(SERIES ? { weightsSha256: fileSha(path.join(mdir(i + 1), "weights.json")), ...(i >= CFG.ppo.gateIters ? { gate5Approval: GATE5 } : {}) } : {}), ...(c.series ? { series: c.series } : {}), collect: { ...c.tally, seconds: c.seconds, gamesPerSec: +(c.tally.games / c.seconds).toFixed(2),
      ruleWinRate: c.tally.ruleGames ? c.tally.ruleWins / c.tally.ruleGames : null }, ...l, parity: { maxAbsDiff: p.maxAbsDiff, valueMaxAbsDiff: p.valueMaxAbsDiff, ok: p.ok } };
    if (EVAL_EVERY && (i + 1) % EVAL_EVERY === 0) {
      log(`iter ${i} eval m${pad(i + 1)}`);
      row.eval = await evaluate(i + 1);
      frozen.push(path.join(mdir(i + 1), "weights.json"));
      belowStreak = row.eval["crustle-v1"].vsV2b.diffBySeed.hi < 0 ? belowStreak + 1 : 0;
    }
    row.seconds = (Date.now() - t0) / 1000;
    const guard = guardReasons(row);
    if (guard.length) row.guard = guard;
    appendJ(prog, row);
    if (budget) await budget.done();
    if (guard.length) {
      fs.writeFileSync(path.join(RUN, "STOPPED"), `学習の止める線に当たった（iter ${i}）: ${guard.join("; ")}\n`);
      log("学習の止める線に当たった: " + guard.join("; ")); process.exit(4);
    }
    done.push(row);
    const old = path.join(RUN, "data" + pad(i - 3));
    if (i - 3 >= 0 && fs.existsSync(old)) fs.rmSync(old, { recursive: true, force: true });
    if (belowStreak >= 2) {
      fs.writeFileSync(path.join(RUN, "STOPPED"), `主評価で版2b より有意に下が評価2回続いた（iter ${i}）\n`);
      log("止める線に当たった"); process.exit(3);
    }
  }
  log("ALLDONE");
}

main().catch((e) => {
  console.error(e.stack || String(e)); process.exit(1); });
