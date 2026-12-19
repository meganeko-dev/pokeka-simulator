#!/usr/bin/env node
// 判断環境の速さ・メモリ・判断の数を測る（WP-1B B7。docs/cpu-ml-wp1b-b7-result-2026-12-19.md 第4節・第5節）。
// 試合の作り方は WP-1 の計測（tools/wp1-measure/measure.mjs）と同じ: 1つのシードで両側と先攻後攻を入れ替えて4試合。
//   node tools/decision-env/measure-env.mjs --mode plain|env --matchup main --look on|off --pairs 25 --seed-start 9000 \
//        [--policy teacher|random] [--obs on|off] [--bridge-mb 32] --out result.json
// --mode plain: 判断環境を使わない普通の自己対戦（playMatch）。比べるための基準
// --mode env:   判断環境（子スレッドでエンジン、判断ごとに親へ知らせる）。--policy は外の方策（教師と同じ選択／一様に選ぶ）
// --obs off:    観測とトラッカーを作らない（job.noObservation）
// --bridge-mb:  親と子の受け渡しの共有メモリの大きさ（MB）。既定は bridge.mjs の BRIDGE_BYTES（32MB）
// 計測するだけで、エンジンの挙動は変えない。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSources } from "../selfplay/engine-host.mjs";
import { playMatch } from "../selfplay/match.mjs";
import { createDecisionEnv } from "./env.mjs";
import { jobFactory, MATCHUPS, VARIANTS } from "./jobs.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (x.startsWith("--") ? a.concat([[x.slice(2), arr[i + 1]]]) : a), []));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const mode = args.mode || "env", mu = args.matchup || "main", look = args.look === "on";
const pairs = +(args.pairs || 25), seedStart = +(args["seed-start"] || 9000);
const policy = args.policy || "teacher", obs = args.obs !== "off";
const bridgeBytes = args["bridge-mb"] ? Math.round(+args["bridge-mb"] * 1024 * 1024) : undefined;
if (!MATCHUPS[mu]) throw new Error("対面は " + Object.keys(MATCHUPS).join(" / "));
if (seedStart < 11 || seedStart + pairs - 1 > 9999) throw new Error("シードは動作確認用の範囲（11〜9,999）にする");

function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const bump = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const q = (xs, p) => { const s = xs.slice().sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : null; };

const rss0 = process.memoryUsage().rss;
const tLoad0 = performance.now();
const loaded = loadSources(root);
const [aId, bId] = MATCHUPS[mu];
const mk = jobFactory(root, loaded, aId, bId, look);
const tCreate0 = performance.now();
const env = mode === "env" ? createDecisionEnv({ root, bridgeBytes }) : null;
const tSetup = performance.now() - tLoad0, tCreate = performance.now() - tCreate0;

const gameMs = [], failures = {}, presentedByKind = {}, stepsByKind = {}, reachedByKind = {}, autoByKind = {};
let presented = 0, steps = 0, differs = 0, substitutions = 0, games = 0, turns = 0;
let maxRss = process.memoryUsage().rss;
const t0 = performance.now();
for (let i = 0; i < pairs; i++) {
  VARIANTS.forEach(([aSide, first], v) => {
    const job = { ...mk(seedStart + i, aSide, first), effectOrder: "stable", ...(obs ? {} : { noObservation: true }) };
    const g0 = performance.now();
    let out;
    if (mode === "plain") {
      out = playMatch({ ...job, loaded });
    } else {
      const rand = mulberry((seedStart + i) * 4 + v);
      env.start(job);
      let d = env.advanceUntilDecision();
      while (!d.terminal) {
        let pick = d.teacherPick;
        if (d.ported && policy === "random") { const ok = d.candidates.filter((c, k) => d.legalMask[k]); pick = ok[Math.floor(rand() * ok.length)].candidateId; }
        if (pick !== d.teacherPick) differs++;
        steps++; bump(stepsByKind, d.kind);
        if (d.selectedSoFar.length === 0) { presented++; bump(presentedByKind, d.kind + (d.subtype ? ":" + d.subtype : "")); }
        const r = env.submit(d.decisionId, pick);
        if (!r.ok) throw new Error("判断環境が拒否した: " + JSON.stringify(r));
        d = r.next;
      }
      out = d.result.out;
      substitutions += env.substitutions;
      const e = d.result.eff || {};
      for (const [k, n] of Object.entries(e.reached || {})) bump(reachedByKind, k, n);
      for (const [k, n] of Object.entries(e.auto || {})) bump(autoByKind, k, n);
    }
    gameMs.push(performance.now() - g0);
    games++;
    turns += (out && out.turns) || 0;
    if (!out || out.status !== "ok") bump(failures, (out && out.failure && out.failure.reason) || (out && out.status) || "unknown");
    const r = process.memoryUsage().rss; if (r > maxRss) maxRss = r;
  });
}
const wall = performance.now() - t0;
const ru = process.resourceUsage();
const result = {
  tool: "decision-env/measure-env", mode, matchup: mu, decks: [aId, bId], lookahead: look, policy: mode === "env" ? policy : null, observation: mode === "env" ? obs : null,
  seedStart, seedEnd: seedStart + pairs - 1, games, wallMs: Math.round(wall), gamesPerSec: +(games / (wall / 1000)).toFixed(3),
  gameMs: { median: Math.round(q(gameMs, 0.5)), p95: Math.round(q(gameMs, 0.95)), max: Math.round(Math.max(...gameMs)) },
  setupMs: Math.round(tSetup), envCreateMs: env ? Math.round(tCreate) : null,
  cpuPercent: Math.round(((ru.userCPUTime + ru.systemCPUTime) / 1000) / wall * 100),
  rssStartMB: Math.round(rss0 / 1048576), rssMaxSampledMB: Math.round(maxRss / 1048576), maxRssMB: Math.round(ru.maxRSS / 1024),
  failures, substitutions, turnsPerGame: games ? +(turns / games).toFixed(2) : null,
  decisions: env ? {
    presented, steps, differsFromTeacher: differs,
    presentedPerGame: +(presented / games).toFixed(2), stepsPerGame: +(steps / games).toFixed(2),
    presentedPerSec: +(presented / (wall / 1000)).toFixed(1),
    presentedByKind, stepsByKind, reachedByKind, autoByKind,
  } : null,
  bridge: env ? env.bridgeStats : null,
  node: process.version,
};
if (env) env.close();
fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
fs.writeFileSync(args.out, JSON.stringify(result, null, 2));
console.log(JSON.stringify({ mode, look, policy: result.policy, obs: result.observation, gps: result.gamesPerSec, med: result.gameMs.median, rss: result.maxRssMB, fail: failures, sub: substitutions, pres: result.decisions && result.decisions.presentedPerGame, bridgeMax: result.bridge && result.bridge.maxBytes }));
