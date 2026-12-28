// 直接対戦のリーグ。参加者どうし（モデルかルールCPU）を総当たりで対戦させ、1試合1行で書く。
//   node tools/ml/league-run.mjs --players rule,v2b=w2.json,m035=w1.json --a crustle-v1 --b basicbox-v3 --seed-start 11 --seed-end 12 --out x.jsonl
// 1つの組（X 対 Y）につき、シード1つで8試合: X の席（you・cpu）× デッキA の側 × 先攻。X と Y は、両方のデッキ・両方の席・先攻と後攻を同じ数だけ受け持つ。
// モデルは一番点の高い手を指し、先読みなし。ルールCPUは先読みあり（画面の既定と同じ強さの設定）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSources } from "../selfplay/engine-host.mjs";
import { createDecisionEnv } from "../decision-env/env.mjs";
import { jobFactory, VARIANTS } from "../decision-env/jobs.mjs";
import * as F from "./features.mjs";
import { loadModel, scoreCandidates, pickIndex } from "./model.mjs";
import { assertEvalAllowed } from "./scale-guard.mjs";

export const pairsOf = (ids) => ids.flatMap((x, i) => ids.slice(i + 1).map((y) => [x, y]));

/** 1つの組の、シード1つ分の8試合の割り当て */
export function schedule(x, y) {
  const out = [];
  for (const xSeat of ["you", "cpu"]) for (const [aSide, first] of VARIANTS)
    out.push({ xSeat, aSide, first, seats: xSeat === "you" ? { you: x, cpu: y } : { you: y, cpu: x }, xDeck: aSide === xSeat ? "A" : "B", xFirst: first === xSeat });
  return out;
}

/** models: { you, cpu }。null の席はルールCPU（teacherPick）が指す */
export function playSeats(env, job, models, V) {
  const only = models.you && models.cpu ? null : models.you ? "you" : "cpu"; // 両方モデルなら両方の判断を受け取る
  env.start({ ...job, effectOrder: "stable", ...(only ? { presentSide: only } : {}), lookahead: { you: !models.you, cpu: !models.cpu } });
  let d = env.advanceUntilDecision(), decisions = 0;
  while (!d.terminal) {
    let pick = d.teacherPick;
    const M = models[d.actor];
    if (M) {
      const i = pickIndex(scoreCandidates(M, F.encodeDecision(d, V)));
      if (i < 0) throw new Error("合法な候補が無い");
      pick = d.candidates[i].candidateId; decisions++;
    }
    const r = env.submit(d.decisionId, pick);
    if (!r.ok) throw new Error("判断環境が選択を拒否した: " + JSON.stringify(r).slice(0, 300));
    d = r.next;
  }
  return { o: d.result ? d.result.out : { status: "failed", failure: { reason: d.reason, detail: d.detail } }, decisions, subs: env.substitutions,
    subKinds: d.result ? [...(d.result.act.substitutions || []), ...(d.result.eff.substitutions || [])].map((x) => `${x.kind || "action"}@${x.turn}`) : [] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const a = arg("a"), b = arg("b"), s0 = +arg("seed-start"), s1 = +arg("seed-end");
  if (![s0, s1].every(Number.isInteger) || s0 < 0 || s1 < s0 || s1 >= 900000) throw new Error("--seed-start / --seed-end が正しくない");
  assertEvalAllowed({ seedStart: s0, seedEnd: s1, decks: [a, b], judge: process.argv.includes("--judge") });
  const loaded = loadSources(root), V = F.buildVocab(root), mk = jobFactory(root, loaded, a, b, true);
  const M = Object.fromEntries(arg("players").split(",").map((x) => { const [id, w] = x.split("="); return [id, w ? loadModel(w, V) : null]; }));
  const fd = fs.openSync(arg("out"), "w"), t0 = Date.now();
  let env = null, n = 0;
  for (let s = s0; s <= s1; s++) for (const [x, y] of pairsOf(Object.keys(M))) for (const g of schedule(x, y)) {
    let r, retries = 0;
    for (;;) { // 時間切れだけ、同じシードで最大2回まで流し直す
      if (!env || env.dead) env = createDecisionEnv({ root });
      r = playSeats(env, mk(s, g.aSide, g.first), { you: M[g.seats.you], cpu: M[g.seats.cpu] }, V);
      if (r.o.status === "ok" || (r.o.failure && r.o.failure.reason) !== "timeLimit" || retries >= 2) break;
      retries++;
    }
    const o = r.o;
    fs.writeSync(fd, JSON.stringify({ x, y, a, b, seed: s, xSeat: g.xSeat, xDeck: g.xDeck === "A" ? a : b, xFirst: g.xFirst, status: o.status, failure: o.failure || null, retries,
      xWin: o.status !== "ok" ? null : o.winner === g.xSeat ? 1 : o.winner ? 0 : 0.5, primary: o.primary, turns: o.turns, tiebreaks: o.tiebreaks, log: o.logHashNorm, decisions: r.decisions, subs: r.subs, ...(r.subs ? { subKinds: r.subKinds } : {}) }) + "\n");
    n++;
  }
  if (env) env.close();
  fs.closeSync(fd);
  console.log(JSON.stringify({ a, b, s0, s1, games: n, ms: Date.now() - t0 }));
}
