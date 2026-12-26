// 案4 段4B: PPO の自己対戦を集める（docs/cpu-ml-wp2-value-ppo-design-2026-12-21.md 第3節）。
//   node tools/ml/ppo-collect.mjs --model cur/weights.json [--frozen a.json,b.json] --games 2500 --seed-start 800000 --seed-end 899999 \
//     --iter 3 --worker 0 --mix 0.5,0.25,0.25 --mutate 0.3 --out iter3/w0.rec.zst
// 1試合ごとに、学習の11デッキから A・B を一様に選ぶ（同じデッキどうしを含む）。側と先攻も一様。相手の種類は --mix（自分どうし・過去の重み・ルール CPU）。
//   自分どうし: 両側を今の方策が指し、両側を学ぶ。過去の重み: 片側を今の方策（学ぶ）、もう片側を --frozen から一様に選んだ重み（学ばない）。
//   ルール CPU: 片側を今の方策（学ぶ）、もう片側を教師（ルール CPU。先読みあり・なしを半々）。
// 方策は候補の点数の softmax（温度 --temp）から選ぶ。モデルが指す側は先読みを切る（教師の手を使わないので）。
// --mutate p: 試合の p の割合で、両方のデッキのトレーナーズを 3〜12枚入れ替える（deck-mutate.mjs）。
// 記録: 今の方策が学ぶ側の、合法な候補が2つ以上の判断だけを書く。選んだ候補を teacherPick に入れる（feed.mjs の label になる）。
//   試合の行の ppo に、書いた判断と同じ順で、選んだ確率の対数（lp）と価値（v、指す側から見た勝ちの見込み）を持つ。
// シード: 評価（700,000〜709,999）・最終評価（900,000〜）は使えない。試合 g（このワーカーの何番目か）のシードは
//   seed-start + ((iter × 1,000,003 + worker × 100,003 + g) mod 範囲の大きさ)。同じシードでもデッキ・相手・選ぶ乱数が違う（--seed-scheme legacy、既定）。
//   legacy は範囲が 100,000 のとき、回りもワーカーも3つずつしかずれない（m035 までの70万試合で 2,623種類）。同じシード・デッキ・席なら初期の手札・サイド・山札の順もほぼ同じ。
//   --seed-scheme sequential --workers W は、全体の通し番号 (iter × W + worker) × games + g を範囲の中で順に使う。範囲を使い切るまで重ならない。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSources, createEngine, runIn } from "../selfplay/engine-host.mjs";
import { DEFAULT_LIMITS } from "../selfplay/match.mjs";
import { resolvePolicy } from "../selfplay/policy.mjs";
import { createDecisionEnv } from "../decision-env/env.mjs";
import { deckDefaultFor } from "../decision-env/jobs.mjs";
import { isEvalSeed, resultOf } from "../decision-env/record.mjs";
import { RecordWriter } from "../decision-env/recorder.mjs";
import { sha256 } from "../decision-env/record-format.mjs";
import * as F from "./features.mjs";
import { loadModel, evaluateDecision } from "./model.mjs";
import { TRAIN_DECKS, loadDeckFile, buildPool, mutateDeck, checkDeck } from "./deck-mutate.mjs";

export function rng(seed) { let x = seed >>> 0 || 1; return () => ((x ^= x << 13), (x ^= x >>> 17), (x ^= x << 5), (x >>> 0) / 4294967296); }

/** 試合のシード。legacy は m040 までの学習を再現するための元の式。sequential は範囲を使い切るまで重ならない */
export function gameSeed({ scheme = "legacy", seedStart, seedEnd, iter, worker, workers, games, g }) {
  const span = seedEnd - seedStart + 1;
  if (scheme === "legacy") return seedStart + ((iter * 1000003 + worker * 100003 + g) % span);
  if (scheme !== "sequential") throw new Error("知らないシードの決め方: " + scheme);
  if (!(Number.isInteger(workers) && worker < workers)) throw new Error("sequential には --workers（全体の並列数）が要る");
  return seedStart + (((iter * workers + worker) * games + g) % span);
}

/** 点数から温度 temp の softmax で1つ選ぶ。{ index, logp }（合法でない候補は -Infinity） */
export function sampleIndex(scores, rand, temp = 1) {
  let mx = -Infinity;
  for (const s of scores) if (s > mx) mx = s;
  if (mx === -Infinity) return { index: -1, logp: 0 };
  const w = new Float64Array(scores.length);
  let z = 0;
  for (let i = 0; i < scores.length; i++) { w[i] = scores[i] === -Infinity ? 0 : Math.exp((scores[i] - mx) / temp); z += w[i]; }
  let r = rand() * z, idx = -1;
  for (let i = 0; i < w.length; i++) { if (!w[i]) continue; idx = i; if (r < w[i]) break; r -= w[i]; }
  return { index: idx, logp: Math.log(w[idx] / z) };
}

/** デッキ・相手・手の選び方の乱数の種。runSeed 0 は m040 までと同じ。試合のシード（gameSeed）は変えない */
export const collectRandSeed = (iter, worker, runSeed = 0) => (((iter + 1) * 2654435761) ^ ((worker + 1) * 40503) ^ 0x5bd1e995 ^ Math.imul(runSeed, 0x2545f491)) >>> 0;

// 罰（WP2-TRAIN-5 の D）: 判断1つにつき最大1回、1試合・片側の合計は5回分まで
export const PENALTY_CAP = 5;
/**
 * 検出器が当てた判断（moves）を、学ぶ判断の並びの番号へ対応付ける。
 * learned: Map(判断の番号 → { actor, index })。index は lp の並びの番号、選ぶ余地が無く記録しなかった判断は null。
 * 返り値の pen は [並びの番号, 罰の大きさ, 分類] の並び（番号の順）。unmatched・duplicate・wrongSide は、どれも0でなければならない
 */
export function assignPenalties(moves, learned, learnSides, penalty) {
  const r = { pen: [], hits: 0, forced: 0, capped: 0, overlap: 0, unmatched: 0, duplicate: 0, wrongSide: 0 };
  const seen = new Set(), n = {};
  for (const m of moves) {
    if (!learnSides.includes(m.key)) continue; // 学ばない側（ルールCPU・過去の重み）の手には付けない
    r.hits++;
    if (m.seq == null) { if (m.auto) r.forced++; else r.unmatched++; continue; }
    const t = learned.get(m.seq);
    if (!t) { r.unmatched++; continue; } // 直前の判断に寄せない
    if (t.actor !== m.key) { r.wrongSide++; continue; }
    if (seen.has(m.seq)) { r.duplicate++; continue; }
    seen.add(m.seq);
    if (t.index == null) { r.forced++; continue; }
    if (m.cls.length > 1) r.overlap++; // 重なっても1回だけ（どの分類も同じ大きさなので、最大値も同じ）
    n[m.key] = (n[m.key] || 0) + 1;
    if (n[m.key] > PENALTY_CAP) { r.capped++; continue; }
    r.pen.push([t.index, penalty, m.cls.join("+")]);
  }
  r.pen.sort((a, b) => a[0] - b[0]);
  return r;
}

export async function collect(opts) {
  const { root, model, frozen = [], games, seedStart, seedEnd, iter, worker, mix = [0.5, 0.25, 0.25], mutate = 0.3, temp = 1, out, seedScheme = "legacy", workers, runSeed = 0, penalty = 0 } = opts;
  if (!(seedEnd >= seedStart)) throw new Error("シードの範囲が無い");
  for (const s of [seedStart, seedEnd]) if (isEvalSeed(s)) throw new Error(`シード ${s} は評価・最終評価の範囲`);
  if (seedStart <= 709999 && seedEnd >= 700000) throw new Error("シードの範囲が評価の範囲 700,000〜709,999 に重なる");
  gameSeed({ scheme: seedScheme, seedStart, seedEnd, iter, worker, workers, games, g: 0 }); // 決め方の指定が正しいか、始める前に見る
  const loaded = loadSources(root);
  const V = F.buildVocab(root);
  const cur = loadModel(model, V);
  if (!cur.hasValue) throw new Error("今の方策に価値の頭が無い");
  const frozenM = frozen.map((f) => loadModel(f, V));
  const mixN = frozenM.length ? mix : [mix[0] + mix[1], 0, mix[2]]; // 過去の重みがまだ無い回りは、その分を自分どうしに回す
  const { win } = createEngine(loaded);
  const base = JSON.parse(runIn(win, "JSON.stringify(window.CPU_POLICY_BASELINE)"));
  const norm = (n) => (typeof win.normalizeCardName === "function" ? win.normalizeCardName(n) : n);
  const pool = buildPool(root, norm);
  const lookCfg = JSON.parse(fs.readFileSync(path.join(root, "tools/selfplay/policies/lookahead-default.json"), "utf8"));
  const decks = Object.fromEntries(TRAIN_DECKS.map((id) => [id, loadDeckFile(root, id)]));
  const ddCache = new Map(), polCache = new Map();
  const deckDefaultOf = (id) => { if (!ddCache.has(id)) ddCache.set(id, deckDefaultFor(loaded, decks[id])); return ddCache.get(id); };
  const rand = rng(collectRandSeed(iter, worker, runSeed));
  const env = createDecisionEnv({ root });
  const header = { createdAt: new Date().toISOString(), tool: "ml/ppo-collect", engineSourceHash: env.ready.sourceHash, catalogHash: env.ready.catalogHash,
    contentHash: env.ready.contentHash, modelHash: sha256(fs.readFileSync(model)), frozen: frozen.map((f) => sha256(fs.readFileSync(f))),
    iter, worker, games, seedStart, seedEnd, seedScheme, ...(workers ? { workers } : {}), runSeed, penalty, mix: mixN, mutate, temp, policy: "ppo-selfplay" };
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  const part = out + ".part";
  const w = new RecordWriter(part, header);
  const tally = { games: 0, failed: 0, decisions: 0, byOpp: { self: 0, frozen: 0, rule: 0 }, ruleGames: 0, ruleWins: 0, ruleDraws: 0, mutated: 0, deckOutLossLearner: 0,
    ...(penalty ? { pen: { applied: 0, hits: 0, forced: 0, capped: 0, overlap: 0, unmatched: 0, duplicate: 0, wrongSide: 0, probeErrors: 0 } } : {}) };
  const t0 = Date.now();
  try {
    for (let g = 0; g < games; g++) {
      const seed = gameSeed({ scheme: seedScheme, seedStart, seedEnd, iter, worker, workers, games, g });
      const aId = TRAIN_DECKS[Math.floor(rand() * TRAIN_DECKS.length)], bId = TRAIN_DECKS[Math.floor(rand() * TRAIN_DECKS.length)];
      const aSide = rand() < 0.5 ? "you" : "cpu", first = rand() < 0.5 ? "you" : "cpu";
      const u = rand(), opp = u < mixN[0] ? "self" : u < mixN[0] + mixN[1] ? "frozen" : "rule";
      let A = decks[aId], B = decks[bId], swapsA = 0, swapsB = 0;
      if (rand() < mutate) {
        const ma = mutateDeck(A, pool, rand, 3 + Math.floor(rand() * 10)), mb = mutateDeck(B, pool, rand, 3 + Math.floor(rand() * 10));
        const ea = checkDeck(ma.deck, pool.defOf), eb = checkDeck(mb.deck, pool.defOf);
        if (ea || eb) throw new Error("入れ替えたデッキが検査を通らない: " + (ea || eb));
        A = ma.deck; B = mb.deck; swapsA = ma.swaps.length; swapsB = mb.swaps.length; tally.mutated++;
      }
      const youId = aSide === "you" ? aId : bId, cpuId = aSide === "you" ? bId : aId;
      const youDeck = aSide === "you" ? A : B, cpuDeck = aSide === "you" ? B : A;
      // 誰が指すか: cur（今の方策、学ぶ）・frozen（過去の重み）・rule（教師）
      const learner = rand() < 0.5 ? "you" : "cpu", other = learner === "you" ? "cpu" : "you";
      const ctl = { [learner]: "cur", [other]: opp === "self" ? "cur" : opp };
      const fz = opp === "frozen" ? Math.floor(rand() * frozenM.length) : -1;
      const ruleLook = opp === "rule" ? rand() < 0.5 : false;
      // デッキ別の既定は60枚が一致するときだけ（入れ替えたデッキには当たらないので null）。同じ組は覚えておく
      const pol = (id, vs, deck) => {
        const key = id + "|" + vs + "|" + (deck.mutated ? "m" : "");
        if (!polCache.has(key)) polCache.set(key, resolvePolicy("baseline", base, { deck: id, vsDeck: vs, deckDefault: deck.mutated ? null : deckDefaultOf(id) }).resolved);
        return polCache.get(key);
      };
      const job = {
        matchId: `ppo-${iter}-${worker}-${g}-${aId}-${bId}-${seed}-${aSide}-${first}`, seed, first, limits: { ...DEFAULT_LIMITS },
        decks: { you: youDeck, cpu: cpuDeck },
        lookahead: { you: ctl.you === "rule" ? ruleLook : false, cpu: ctl.cpu === "rule" ? ruleLook : false }, lookaheadConfig: lookCfg,
        policies: { you: pol(youId, cpuId, youDeck), cpu: pol(cpuId, youId, cpuDeck) }, effectOrder: "stable",
        ...(penalty ? { badMoves: true, badMoveSeq: true } : {}),
      };
      env.start(job);
      let d = env.advanceUntilDecision();
      const lp = [], vv = [], learned = new Map();
      let firstIx; // いまの判断で、最初の1つを選んだ段階の並びの番号（複数選択の罰はここに付ける）
      while (!d.terminal) {
        const c = ctl[d.actor];
        let pick = d.teacherPick, index = null;
        const actor = d.actor, nRec = env.records.length;
        if (c !== "rule") {
          const M = c === "cur" ? cur : frozenM[fz];
          const e = F.encodeDecision(d, V);
          const nLegal = d.legalMask.reduce((s, x) => s + (x ? 1 : 0), 0);
          const learn = c === "cur" && nLegal >= 2;
          const r = evaluateDecision(M, e, learn);
          const sIx = sampleIndex(r.scores, rand, temp);
          if (sIx.index < 0) throw new Error("合法な候補が無い");
          pick = d.candidates[sIx.index].candidateId;
          if (learn) { w.decision({ ...d, teacherPick: pick }); index = lp.length; lp.push(sIx.logp); vv.push(r.value); }
        }
        const res = env.submit(d.decisionId, pick);
        if (!res.ok) throw new Error("判断環境が選択を拒否した: " + JSON.stringify(res).slice(0, 300));
        if (firstIx === undefined) firstIx = index;
        if (env.records.length > nRec) { learned.set(env.records[nRec].workerSeq, { actor, index: firstIx }); firstIx = undefined; }
        d = res.next;
      }
      const R = d.result, o = R ? R.out : { status: "failed", failure: { reason: d.reason } };
      const result = resultOf(o, aSide);
      let pen = null;
      if (penalty && result.status === "ok") {
        const bad = R.badMoves, a = assignPenalties(bad.moves, learned, opp === "self" ? ["you", "cpu"] : [learner], penalty);
        pen = a.pen;
        tally.pen.applied += pen.length;
        for (const k of ["hits", "forced", "capped", "overlap", "unmatched", "duplicate", "wrongSide"]) tally.pen[k] += a[k];
        tally.pen.probeErrors += Object.entries(bad.errors).filter(([k]) => k.startsWith("exception")).reduce((s, [, v]) => s + v, 0);
      }
      w.game({ gameId: job.matchId, seed, aSide, first, decks: { A: aId, B: bId, swapsA, swapsB }, opp, ctl, frozenIx: fz, ruleLook,
        result, substitutions: env.substitutions, ppo: { lp, v: vv, ...(pen ? { pen } : {}) } });
      tally.games++; tally.decisions += lp.length; tally.byOpp[opp]++;
      if (result.status !== "ok") tally.failed++;
      else {
        if (opp === "rule") { tally.ruleGames++; if (result.winner === learner) tally.ruleWins++; else if (!result.winner) tally.ruleDraws++; }
        const learnerSides = opp === "self" ? ["you", "cpu"] : [learner];
        for (const s of learnerSides) if (result.winner && result.winner !== s && (result.reasons || []).includes("deckOut")) tally.deckOutLossLearner++;
      }
      await w.flush();
    }
  } catch (e) {
    await w.abort();
    if (fs.existsSync(part)) fs.renameSync(part, out + ".failed");
    throw e;
  } finally {
    env.close();
  }
  const sum = await w.close({ tally, ms: Date.now() - t0 });
  fs.renameSync(part, out);
  return { ...sum, tally, ms: Date.now() - t0 };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const r = await collect({ root, model: arg("model"), frozen: (arg("frozen") || "").split(",").filter(Boolean), games: +arg("games", 10),
    seedStart: +arg("seed-start"), seedEnd: +arg("seed-end"), iter: +arg("iter", 0), worker: +arg("worker", 0),
    mix: arg("mix", "0.5,0.25,0.25").split(",").map(Number), mutate: +arg("mutate", 0.3), temp: +arg("temp", 1), out: arg("out"),
    seedScheme: arg("seed-scheme", "legacy"), workers: arg("workers") ? +arg("workers") : undefined, runSeed: +arg("run-seed", 0), penalty: +arg("penalty", 0) });
  console.log(JSON.stringify({ out: arg("out"), ...r }));
}
