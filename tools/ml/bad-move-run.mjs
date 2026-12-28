// 悪い手の分類の測定（WP2-DIAG-3）。1つのデッキと相手について、同じシードでモデルとルールCPUを順に回し、悪い手の数を1試合1行で書く。
//   node tools/ml/bad-move-run.mjs --players rule,m035=w1.json,v2b=w2.json --deck crustle-v1 --opp basicbox-v3 --seed-start 11 --seed-end 20 --out x.jsonl
// 指す側はいつも --deck。4通り = 指す側の席 × 先攻。相手側はいつもルールCPU（先読みあり）。モデルは先読みなし、rule は先読みあり。
// 検出は記録だけ（bad-moves.mjs）。--no-probe は検出器なしの対照（試合の結果が同じことを確かめる）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSources } from "../selfplay/engine-host.mjs";
import { playMatch } from "../selfplay/match.mjs";
import { createDecisionEnv } from "../decision-env/env.mjs";
import { jobFactory, VARIANTS } from "../decision-env/jobs.mjs";
import * as F from "./features.mjs";
import { loadModel, scoreCandidates, pickIndex } from "./model.mjs";
import { attachBadMoveProbe } from "./bad-moves.mjs";
import { assertEvalAllowed } from "./scale-guard.mjs";

export function playRule(job, loaded, details) {
  let probe = null;
  const o = playMatch({ ...job, loaded, onEngine(win) { if (details) probe = attachBadMoveProbe(win, { decks: job.decks, details }); } });
  return { o, bad: probe && probe.result(), subs: 0, decisions: null };
}

export function playModel(job, side, env, M, V, details, full = false) {
  env.start({ ...job, effectOrder: "stable", ...(full ? {} : { presentSide: side }), ...(details ? { badMoves: details } : {}) });
  let d = env.advanceUntilDecision(), decisions = 0;
  while (!d.terminal) {
    let pick = d.teacherPick;
    if (d.actor === side) {
      const i = pickIndex(scoreCandidates(M, F.encodeDecision(d, V)));
      if (i < 0) throw new Error("合法な候補が無い");
      pick = d.candidates[i].candidateId; decisions++;
    }
    const r = env.submit(d.decisionId, pick);
    if (!r.ok) throw new Error("判断環境が選択を拒否した: " + JSON.stringify(r).slice(0, 300));
    d = r.next;
  }
  const res = d.result;
  return { o: res ? res.out : { status: "failed", failure: { reason: d.reason, detail: d.detail } }, bad: res ? res.badMoves : null, subs: env.substitutions, decisions,
    rejected: res ? res.act.injectedRejected : null, teacherIllegal: res ? Object.entries(res.eff.auto).filter(([k]) => k.endsWith(":teacherIllegal")).reduce((n, [, v]) => n + v, 0) : null };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const deck = arg("deck"), opp = arg("opp"), a = +arg("seed-start"), b = +arg("seed-end");
  if (![a, b].every(Number.isInteger) || a < 0 || b < a) throw new Error("--seed-start / --seed-end が正しくない");
  assertEvalAllowed({ seedStart: a, seedEnd: b, decks: [deck, opp], judge: process.argv.includes("--judge") });
  const loaded = loadSources(root), V = F.buildVocab(root), mk = jobFactory(root, loaded, deck, opp, true);
  const players = arg("players").split(",").map((x) => { const [id, w] = x.split("="); return { id, M: w ? loadModel(w, V) : null }; });
  let env = null;
  const fd = fs.openSync(arg("out"), "w"), t0 = Date.now();
  let n = 0;
  for (let s = a; s <= b; s++) for (const [side, first] of VARIANTS) for (const p of players) {
    const base = mk(s, side, first), foeSide = side === "you" ? "cpu" : "you";
    // モデルの側の先読み（選ばれない教師の手の計算）と、相手側の判断の受け渡しは省く。--full-look は省かない対照（試合の結果は同じ）
    const job = p.M && !process.argv.includes("--full-look") ? { ...base, lookahead: { [side]: false, [foeSide]: true } } : base, details = process.argv.includes("--no-probe") ? null : { side, perClass: 1, allTags: process.argv.includes("--all-tags") };
    let r, retries = 0;
    for (;;) { // 時間切れだけ、同じシードで最大2回まで流し直す
      if (p.M && (!env || env.dead)) env = createDecisionEnv({ root });
      const t = Date.now();
      r = p.M ? playModel(job, side, env, p.M, V, details, process.argv.includes("--full-look")) : playRule(job, loaded, details);
      r.ms = Date.now() - t;
      if (r.o.status === "ok" || (r.o.failure && r.o.failure.reason) !== "timeLimit" || retries >= 2) break;
      retries++;
    }
    const o = r.o, bad = r.bad, foe = side === "you" ? "cpu" : "you";
    fs.writeSync(fd, JSON.stringify({ player: p.id, deck, opp, seed: s, side, first: first === side ? "first" : "second", status: o.status, failure: o.failure || null, retries,
      win: o.status !== "ok" ? null : o.winner === side ? 1 : o.winner ? 0 : 0.5, primary: o.primary, turns: o.turns, log: o.logHashNorm, ms: r.ms, decisions: r.decisions, subs: r.subs,
      rejected: r.rejected ?? null, teacherIllegal: r.teacherIllegal ?? null,
      ...(bad ? { self: bad.sides[side], foe: bad.sides[foe], errors: bad.errors, ex: bad.examples } : {}) }) + "\n");
    if (++n % 300 === 0) process.stderr.write(`${deck}/${opp} ${n} games ${Math.round((Date.now() - t0) / 1000)}s\n`);
  }
  if (env) env.close();
  fs.closeSync(fd);
  console.log(JSON.stringify({ deck, opp, games: n, ms: Date.now() - t0 }));
}
