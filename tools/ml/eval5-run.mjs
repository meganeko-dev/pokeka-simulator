// WP2-TRAIN-5 の評価（選択用・判定用）。1つのデッキと相手・シードの範囲について、同じシードで全モデルを順に回し、1試合1行で書く。
//   node tools/ml/eval5-run.mjs --players m035=w0.json,c-1=w1.json --base m035 --deck crustle-v1 --opp basicbox-v3 --seed-start 11 --seed-end 12 --out x.jsonl
// 指す側はいつも --deck（モデル、先読みなし、一番点の高い手）。相手はルールCPU（先読みあり）。--opp-model a0=w.json なら、相手もそのモデルが指す（先読みなし、一番点の高い手。モデル拡大の主評価）。4通り = 席 × 先攻。
// 同じ盤面の比較: 実際に出会った判断のうち、試合と判断の番号で決まる --sample（既定 1/4）を抜き出し、基準（--base）と比べる相手の両方に同じ観測と候補を渡して、
//   それぞれの選択を同じ盤面で判定する。基準の試合では全部のモデルと、ほかのモデルの試合では基準と比べる。試合の進みには使わない。
// 異常（failure・置き換え・ルールCPU への切り替え・拒否・有限でない値・検出器の例外・対応の誤り）は、種類ごとに数え、1件でもあればその試合の行を書いて終了コード 3 で止まる。流し直しはしない。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSources } from "../selfplay/engine-host.mjs";
import { createDecisionEnv } from "../decision-env/env.mjs";
import { jobFactory, VARIANTS } from "../decision-env/jobs.mjs";
import * as F from "./features.mjs";
import { loadModel, scoreCandidates, pickIndex } from "./any-model.mjs";

const MAIN = ["c1", "c3", "c4", "c5"];
/** 抜き出すか。試合の設定と判断の番号だけで決める（モデルの選択や結果は見ない） */
export function sampled(key, seq, rate) {
  let h = 2166136261;
  for (const ch of key + "|" + seq) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b) >>> 0; h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35) >>> 0; h ^= h >>> 16;
  return (h >>> 0) / 4294967296 < rate;
}
/** 2つの選択の判定 → 維持・改善・悪化・未解決。関係する選択（手貼り・前に出す）がどちらにも無ければ null */
export function boardOutcome(base, x) {
  if (!base.rel && !x.rel) return null;
  const b = base.cls.length > 0, n = x.cls.length > 0;
  return b && n ? "unresolved" : b ? "improved" : n ? "worse" : "kept";
}
/** 1手の点数と選択。有限でない点があれば数える */
export function choose(M, e, d, anomalies) {
  const s = scoreCandidates(M, e);
  d.legalMask.forEach((ok, i) => { if (ok && !Number.isFinite(s[i])) anomalies.nonFinite++; });
  const i = pickIndex(s);
  if (i < 0) throw new Error("合法な候補が無い");
  return d.candidates[i].candidateId;
}

export function playEval({ env, job, side, id, models, base, V, rate = 0.25, key = job.matchId, oppModel = null }) {
  const an = { failure: 0, substitution: 0, fallback: 0, rejected: 0, nonFinite: 0, probeException: 0, mapUnmatched: 0, mapDuplicate: 0, mapWrongSide: 0, boardMismatch: 0 };
  const M = models[id], others = Object.keys(models).filter((x) => x !== id && (id === base || x === base));
  env.start({ ...job, effectOrder: "stable", ...(oppModel ? { lookahead: { you: false, cpu: false } } : { presentSide: side, lookahead: { you: side !== "you", cpu: side !== "cpu" } }), badMoves: true, badMoveSeq: true });
  let d = env.advanceUntilDecision(), decisions = 0;
  const mon = { attacks: 0, endCanAttack: 0, endTurn: 0 }, asked = [];
  while (!d.terminal) {
    if (d.actor !== side) {
      if (!oppModel) throw new Error("相手側の判断が外に出た");
      const pick = choose(oppModel, F.encodeDecision(d, V), d, an);
      if (!d.ported && pick !== d.teacherPick) an.fallback++;
      const r = env.submit(d.decisionId, pick);
      if (!r.ok) throw new Error("判断環境が選択を拒否した: " + JSON.stringify(r).slice(0, 300));
      d = r.next; continue;
    }
    const e = F.encodeDecision(d, V), pick = choose(M, e, d, an);
    decisions++;
    if (!d.ported && pick !== d.teacherPick) an.fallback++; // 口の無い種別は、教師の手しか実行できない
    if (d.kind === "action") {
      const kind = d.candidates.find((c) => c.candidateId === pick).kind;
      if (kind === "attack") mon.attacks++;
      if (kind === "endTurn") { mon.endTurn++; if (d.candidates.some((c, i) => c.kind === "attack" && d.legalMask[i])) mon.endCanAttack++; }
    }
    let alts = null;
    if (others.length && d.ported && ["action", "promote", "choosePokemon"].includes(d.kind) && d.selectionConstraints.max === 1 && !d.selectedSoFar.length && pick !== "STOP" && sampled(key, d.seq, rate)) {
      const p = Object.fromEntries(others.map((o) => [o, choose(models[o], e, d, an)]));
      if (!Object.values(p).includes("STOP")) { alts = [...new Set([pick, ...Object.values(p)])]; asked.push({ pick, p }); }
    }
    const r = env.submit(d.decisionId, pick, { alts });
    if (!r.ok) throw new Error("判断環境が選択を拒否した: " + JSON.stringify(r).slice(0, 300));
    d = r.next;
  }
  const res = d.result, o = res ? res.out : { status: "failed", failure: { reason: d.reason, detail: d.detail } };
  if (o.status !== "ok") { an.failure++; return { o, an, decisions, mon }; }
  const bad = res.badMoves, seen = new Set(), rec = new Map(env.records.map((r) => [r.workerSeq, r]));
  an.substitution += env.substitutions;
  an.rejected += res.act.injectedRejected;
  an.fallback += Object.entries(res.eff.auto).filter(([k]) => k.endsWith(":teacherIllegal")).reduce((n, [, v]) => n + v, 0);
  an.probeException += Object.entries(bad.errors).reduce((n, [, v]) => n + v, 0);
  let badDecisions = 0, forced = 0;
  const hitAt = new Map();
  for (const m of bad.moves) {
    if (m.key !== side) continue;
    if (m.seq == null) { if (m.auto) forced++; else an.mapUnmatched++; continue; }
    const r = rec.get(m.seq);
    if (!r) an.mapUnmatched++; else if (r.actor !== m.key) an.mapWrongSide++; else if (seen.has(m.seq)) an.mapDuplicate++;
    else { badDecisions++; hitAt.set(m.seq, m.cls.join()); }
    seen.add(m.seq);
  }
  // 同じ盤面の比較
  const board = {};
  if (bad.alts.length !== asked.length) an.boardMismatch++;
  else bad.alts.forEach((a, i) => {
    const J = new Map(a.j.map((x) => [x.id, x])), own = J.get(asked[i].pick);
    if (own.cls.join() !== (hitAt.get(a.seq) || "")) an.boardMismatch++; // 実際に選んだ手の判定は、試合の中で数えた物と同じはず
    for (const [x, p] of Object.entries(asked[i].p)) {
      const other = J.get(p), m = id === base ? x : id, b = id === base ? own : other, n = id === base ? other : own;
      const t = (board[m] ??= { sampled: 0, differs: 0 }); t.sampled++; if (p !== asked[i].pick) t.differs++;
      const out = boardOutcome(b, n);
      if (!out) continue;
      t[out] = (t[out] || 0) + 1;
      for (const c of MAIN) { const bb = b.cls.includes(c), nn = n.cls.includes(c); if (bb !== nn) { const k = c + (bb ? ".improved" : ".worse"); t[k] = (t[k] || 0) + 1; } }
    }
  });
  const s = bad.sides[side];
  return { o, an, decisions, mon: { ...mon, attach: s.n.attach || 0 }, bad: badDecisions, forced, relevant: (s.n.attach || 0) + (s.n.front || 0), n: s.n, k: s.k, by: s.by, board };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const deck = arg("deck"), opp = arg("opp"), a = +arg("seed-start"), b = +arg("seed-end"), base = arg("base", "m035"), rate = +arg("sample", 0.25);
  if (![a, b].every(Number.isInteger) || a < 0 || b < a || b >= 900000) throw new Error("--seed-start / --seed-end が正しくない");
  if (b >= 709500 && a <= 709999 && !process.argv.includes("--judge")) throw new Error("判定専用のシード 709,500〜709,999 は --judge なしでは使えない");
  if (b >= 730000 && a <= 739999 && !process.argv.includes("--judge")) throw new Error("最終判定のシード 730,000〜739,999 は --judge なしでは使えない");
  const loaded = loadSources(root), V = F.buildVocab(root), mk = jobFactory(root, loaded, deck, opp, true);
  const models = Object.fromEntries(arg("players").split(",").map((x) => { const [id, w] = x.split("="); return [id, loadModel(w, V)]; }));
  const [oppId, oppW] = (arg("opp-model") || "rule=").split("="), oppModel = oppW ? loadModel(oppW, V) : null;
  if (!models[base]) throw new Error("--base のモデルが --players に無い");
  const out = arg("out"), fd = fs.openSync(out + ".part", "w"), t0 = Date.now(), env = createDecisionEnv({ root });
  let n = 0;
  for (let s = a; s <= b; s++) for (const [side, first] of VARIANTS) for (const id of Object.keys(models)) {
    const t = Date.now(), job = mk(s, side, first);
    let r;
    try { r = playEval({ env, job, side, id, models, base, V, rate, oppModel }); }
    catch (e) { r = { o: { status: "failed", failure: { reason: "exception", detail: String((e && e.stack) || e).slice(0, 600) } }, an: { failure: 1 } }; }
    const o = r.o;
    fs.writeSync(fd, JSON.stringify({ player: id, deck, opp, ...(oppModel ? { oppPolicy: oppId } : {}), seed: s, side, first: first === side ? "first" : "second", status: o.status, ...(o.failure ? { failure: o.failure } : {}),
      win: o.status !== "ok" ? null : o.winner === side ? 1 : o.winner ? 0 : 0.5, primary: o.primary, reasons: o.reasons, turns: o.turns, tiebreaks: o.tiebreaks, log: o.logHashNorm, ms: Date.now() - t,
      an: Object.fromEntries(Object.entries(r.an).filter(([, v]) => v)), decisions: r.decisions, bad: r.bad, forced: r.forced, relevant: r.relevant, mon: r.mon, n: r.n, k: r.k, by: r.by, board: r.board }) + "\n");
    n++;
    if (Object.values(r.an).some((v) => v)) {
      fs.closeSync(fd); fs.renameSync(out + ".part", out + ".anomaly");
      console.log(JSON.stringify({ ANOMALY: r.an, player: id, deck, opp, seed: s, side, first, failure: o.failure || null }));
      process.exit(3);
    }
  }
  env.close(); fs.closeSync(fd); fs.renameSync(out + ".part", out);
  console.log(JSON.stringify({ deck, opp, a, b, games: n, engine: loaded.sourceHash, ms: Date.now() - t0 }));
  process.exit(0);
}
