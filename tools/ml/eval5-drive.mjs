// eval5-run.mjs を、シードの区切り × 対面で並列に回す。1つでも異常で終わったら、自分が起動した残りを止めて ANOMALY を書き、終了コード 3 で終わる。
//   node tools/ml/eval5-drive.mjs --players … --decks a,b --opps a,b --seed-start S --seed-end E --chunk 10 --workers 8 --out-dir DIR [--judge]
// 終わった区切り（*.jsonl）は飛ばすので、同じ引数で続きから回せる。DIR に ANOMALY があれば始めない（報告してから、人が決める）。
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { assertEvalAllowed, assertSameRun, fileSha } from "./scale-guard.mjs";
import { PLAN_FILE, distinctPlayers, scaleTask } from "./eval-plan.mjs";
import { holdBudget, ledgerPath, readLedger } from "./scale-budget.mjs";
const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
const here = path.dirname(fileURLToPath(import.meta.url)), DIR = path.resolve(arg("out-dir")), S0 = +arg("seed-start"), S1 = +arg("seed-end"), C = +arg("chunk", 10), W = +arg("workers", 8);
const list = (k) => arg(k).split(",");
assertEvalAllowed({ seedStart: S0, seedEnd: S1, decks: [...list("decks"), ...list("opps")], judge: process.argv.includes("--judge") });
// モデル拡大の評価（710,000〜749,999）は、決めたシードの範囲・デッキの組だけ。予算台帳に記帳する（select・extra は --stage distill・iter5・iter20、extra は --cond も要る）
const named = (s) => distinctPlayers(s.split(",").map((x) => { const [id, w] = x.split("="); return [id, fileSha(w)]; })), oppModel = arg("opp-model");
const PLAYERS = named(arg("players")), OPPW = oppModel ? named(oppModel) : null;
const TASK = scaleTask({ seedStart: S0, seedEnd: S1, decks: list("decks"), opps: list("opps"), stage: arg("stage"), cond: arg("cond"), players: PLAYERS, oppWeights: OPPW });
fs.mkdirSync(DIR, { recursive: true });
const stop = path.join(DIR, "ANOMALY");
if (fs.existsSync(stop)) { console.log("ANOMALY がある: " + fs.readFileSync(stop, "utf8")); process.exit(3); }
if (S1 >= 710000 && S0 <= 749999 && execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: here, encoding: "utf8" }).trim()) throw new Error("コミットしていない変更がある。モデル拡大の評価は、凍結した作業ツリーで回すこと");
// 始める前に予定を書く。同じ場所で続きから回すとき、重み・対面・シード・コミットのどれかが違えば止める。集計は、この予定との完全な一致が条件（eval-plan.mjs）
assertSameRun(path.join(DIR, PLAN_FILE), { players: PLAYERS, base: arg("base", "m035"), decks: list("decks"), opps: list("opps"), oppPolicy: oppModel ? oppModel.split("=")[0] : "rule", oppWeights: OPPW,
  seedStart: S0, seedEnd: S1, chunk: C, sample: arg("sample", "0.25"), commit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: here, encoding: "utf8" }).trim() });
if (TASK) readLedger(ledgerPath()); // 台帳が無ければ、予定も書かない
const jobs = [];
for (let s = S0; s <= S1; s += C) for (const d of arg("decks").split(",")) for (const o of arg("opps").split(",")) jobs.push({ d, o, s, e: Math.min(S1, s + C - 1), out: path.join(DIR, `${d}--${o}--${s}.jsonl`) });
const todo = jobs.filter((j) => !fs.existsSync(j.out)), live = new Set(), t0 = Date.now();
let done = 0, failed = false, budget = null;
const nPlayers = arg("players").split(",").length, count = (l) => l.reduce((n, j) => n + 4 * (j.e - j.s + 1) * nPlayers, 0);
const booked = () => readLedger(ledgerPath()).some((r) => r.ev === "end" && r.ok && r.dir === DIR);
if (TASK && (todo.length || !booked())) budget = await holdBudget({ ...TASK, games: count(jobs), needGames: count(todo), dir: DIR });
const finish = async (code) => { if (budget && code === 0) await budget.done(); process.exit(code); };
console.log(`${new Date().toISOString()} 区切り ${jobs.length}、残り ${todo.length}`);
function next() {
  if (failed || !todo.length) return;
  const j = todo.shift(), log = fs.openSync(j.out + ".log", "w");
  const p = spawn("node", [path.join(here, "eval5-run.mjs"), "--players", arg("players"), "--base", arg("base", "m035"), "--sample", arg("sample", "0.25"), "--deck", j.d, "--opp", j.o,
    "--seed-start", String(j.s), "--seed-end", String(j.e), "--out", j.out, ...(arg("opp-model") ? ["--opp-model", arg("opp-model")] : []), ...(process.argv.includes("--judge") ? ["--judge"] : [])], { stdio: ["ignore", log, log] });
  live.add(p);
  p.on("exit", (code) => {
    fs.closeSync(log); live.delete(p);
    if (code !== 0 && !failed) {
      failed = true;
      fs.writeFileSync(stop, `${new Date().toISOString()} ${path.basename(j.out)} code ${code}\n${fs.readFileSync(j.out + ".log", "utf8").slice(-1500)}`);
      for (const q of live) q.kill();
    }
    if (code === 0 && ++done % 25 === 0) console.log(`${new Date().toISOString()} ${done} 終わり、残り ${todo.length + live.size}、${Math.round((Date.now() - t0) / 60000)}分`);
    if (!live.size && (failed || !todo.length)) { console.log(failed ? "異常で止めた\n" + fs.readFileSync(stop, "utf8") : `ALLDONE ${done} ${Math.round((Date.now() - t0) / 60000)}分`); finish(failed ? 3 : 0); return; }
    next();
  });
}
if (!todo.length) { console.log("ALLDONE 0"); await finish(0); } else for (let i = 0; i < W; i++) next();
