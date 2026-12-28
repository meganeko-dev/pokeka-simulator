// 案4 段4B・4C: PPO を回す道具（docs/cpu-ml-wp2-value-ppo-design-2026-12-21.md 第3節）。回す前に条件を台帳に書くこと。
//   node tools/ml/ppo-loop.mjs --run-dir DIR --start DIR4A --ref v2b/model.pt --iters 30 [--games 20000] [--workers 8]
//     [--seed-start 800000 --seed-end 899999] [--eval-every 5] [--eval-seed-start 705000 --eval-seed-end 705499] --eval-base DIR
//     [--kl-coef 0.1 --kl-decay 0.95 --kl-min 0.02] [--lr 1e-4] [--ppo-epochs 3] [--batch 1024] [--check-val DIR] [--parity-shard X]
// 回り i: m{i}（i=0 は --start の model.pt・weights.json）で集める → data{i} → 学ぶ → m{i+1} → JS と Python の一致 → progress.jsonl に1行。
// (i+1) が --eval-every の倍数なら m{i+1} を評価: 7対面をモデルの試合だけ回し（--no-teacher）、教師の行と版2b の行は --eval-base
//   （段4A の評価。同じシードの v2b-<対面>.jsonl）から取って、同じシード・側・先攻で対にする。
// 止める線: 主評価（crustle-v1）で m − 版2b の区間の上限が0より下（有意に下）が、評価2回続いたら止めて STOPPED を書く。
// 過去の重み（相手の25%）: m0 と、評価した回りの m。途中で止めても、終わった回りは残り、--iters を増やして続けられる。
// 比較系列（モデル拡大）: --series s1 --a0 A0/weights.json --match-tol X --match-tol-value Y [--chunk 625] [--exo-ref 別の条件の run-dir]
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
const PY = arg("python", "/Users/takenaka/pokeka-data/ml-venv/bin/python");
const RUN = path.resolve(arg("run-dir"));
const START = path.resolve(arg("start")), REF = path.resolve(arg("ref"));
const ITERS = +arg("iters", 30), GAMES = +arg("games", 20000), WORKERS = +arg("workers", 8);
const SEED0 = +arg("seed-start", 800000), SEED1 = +arg("seed-end", 899999);
const SEED_SCHEME = arg("seed-scheme", "legacy"); // sequential: 範囲を使い切るまでシードが重ならない（ppo-collect.mjs の gameSeed）
const RUN_SEED = +arg("run-seed", 0); // 同じ条件で乱数だけ違う学習を回すとき（集めるときの乱数と、学ぶときの乱数）
const PENALTY = arg("penalty", "0"); // 悪い手の罰（WP2-TRAIN-5 の D）。0 なら検出器も付けない
const SERIES = arg("series"), CHUNK = +arg("chunk", 625), EXO_REF = arg("exo-ref");
if (SERIES && (!arg("a0") || !(+arg("match-tol", 0) > 0) || !(+arg("match-tol-value", 0) > 0))) throw new Error("--series には --a0 と --match-tol・--match-tol-value が要る");
const A0_PT = SERIES && path.join(path.dirname(path.resolve(arg("a0"))), "model.pt"); // A0 との KL を記録するため
if (SERIES && !fs.existsSync(A0_PT)) throw new Error("A0 の model.pt が無い: " + A0_PT);
if (SERIES && !(arg("check-val") && arg("parity-shard"))) throw new Error("--series には --check-val と --parity-shard が要る");
if (SERIES && arg("eval-every")) throw new Error("--series では途中の評価をしない（相手に自分の過去の重みが混ざるため）");
const EVAL_EVERY = SERIES ? 0 : +arg("eval-every", 5), ES0 = +arg("eval-seed-start", 705000), ES1 = +arg("eval-seed-end", 705499);
const EVAL_BASE = arg("eval-base") ? path.resolve(arg("eval-base")) : null;
const KL0 = +arg("kl-coef", 0.1), KLD = +arg("kl-decay", 0.95), KLMIN = +arg("kl-min", 0.02);
const LR = arg("lr", "0.0001"), PEPOCHS = arg("ppo-epochs", "3"), BATCH = arg("batch", "1024");
const MIX = arg("mix", "0.5,0.25,0.25"), MUTATE = arg("mutate", "0.3");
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
  let next = 0;
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    for (let c; (c = next++) < n;) {
      const out = path.join(dir, `c${pad(c)}.rec.zst`);
      if (!(fs.existsSync(out) && read(out + ".json"))) {
        await run("node", ["tools/ml/ppo-collect.mjs", "--model", path.join(mdir(i), "weights.json"), "--frozen", frozen[0], "--seed-scheme", "series", "--series", SERIES, "--iter", String(i),
          "--games-per-iter", String(GAMES), "--index-start", String(c * CHUNK), "--index-end", String(Math.min(GAMES, (c + 1) * CHUNK) - 1), "--penalty", PENALTY, "--mix", MIX, "--mutate", MUTATE, "--out", out], { out: out + ".json" });
      }
      res[c] = read(out + ".json");
    }
  }));
  const tally = {};
  const sum = (a, b) => { for (const [k, v] of Object.entries(b)) if (typeof v === "object") sum((a[k] ??= {}), v); else a[k] = (a[k] || 0) + v; };
  for (const r of res) sum(tally, r.tally);
  const exo = roundHash(res.flatMap((r) => r.exo), GAMES);
  if (EXO_REF) {
    const other = readJsonl(path.join(EXO_REF, "progress.jsonl")).find((r) => r.iter === i);
    if (other && other.series.exoHash !== exo) throw new Error(`外の条件のハッシュが ${EXO_REF} と違う（回り ${i}）`);
  }
  const uses = new Map(); // ここまでの回りで、同じエンジンのシードを何回使ったか
  for (let k = 0; k <= i; k++) for (let g = 0; g < GAMES; g++) { const s = engineSeed(k, g, GAMES); uses.set(s, (uses.get(s) || 0) + 1); }
  return { dir, tally, seconds: (Date.now() - t0) / 1000, series: { id: SERIES, seedScheme: "series", exoHash: exo, uniqueSeeds: uses.size, maxSeedUse: Math.max(...uses.values()) } };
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

async function learn(i, dataDir) {
  const out = mdir(i + 1);
  const kl = Math.max(KLMIN, KL0 * Math.pow(KLD, i));
  if (!fs.existsSync(path.join(out, "weights.json"))) {
    fs.rmSync(out, { recursive: true, force: true });
    await run(PY, ["tools/ml/train.py", "--ppo", "--model", path.join(mdir(i), "model.pt"), "--ref", REF, "--train-dir", dataDir,
      "--val-dir", CHECK_VAL, "--out", out, "--epochs", PEPOCHS, "--batch", BATCH, "--lr", LR, "--kl-coef", String(kl), "--workers", "8", "--seed", String(SERIES ? trainSeed(SERIES, i, "ppo") : RUN_SEED * 1000 + i + 1),
      ...(SERIES ? ["--match-tol", arg("match-tol"), "--match-tol-value", arg("match-tol-value"), "--kl-a0", A0_PT] : [])],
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
  let belowStreak = 0;
  for (const r of done) if (r.eval) belowStreak = r.eval["crustle-v1"].vsV2b.diffBySeed.hi < 0 ? belowStreak + 1 : 0;
  for (let i = done.length; i < ITERS; i++) {
    const t0 = Date.now();
    log(`iter ${i} collect`);
    const c = await collect(i, frozen);
    log(`iter ${i} learn`);
    const l = await learn(i, c.dir);
    log(`iter ${i} parity`);
    const p = await parity(i + 1);
    const row = { iter: i, model: "m" + pad(i + 1), commit, ...(c.series ? { series: c.series } : {}), collect: { ...c.tally, seconds: c.seconds, gamesPerSec: +(c.tally.games / c.seconds).toFixed(2),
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
    if (guard.length) {
      fs.writeFileSync(path.join(RUN, "STOPPED"), `学習の止める線に当たった（iter ${i}）: ${guard.join("; ")}\n`);
      log("学習の止める線に当たった: " + guard.join("; ")); process.exit(4);
    }
    const old = path.join(RUN, "data" + pad(i - 3));
    if (i - 3 >= 0 && fs.existsSync(old)) fs.rmSync(old, { recursive: true, force: true });
    if (belowStreak >= 2) {
      fs.writeFileSync(path.join(RUN, "STOPPED"), `主評価で版2b より有意に下が評価2回続いた（iter ${i}）\n`);
      log("止める線に当たった"); process.exit(3);
    }
  }
  log("ALLDONE");
}

main().catch((e) => { console.error(e.stack || String(e)); process.exit(1); });
