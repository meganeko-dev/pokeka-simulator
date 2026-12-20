// 教師データを記録する（WP-2）。判断環境を教師の選択で流し、1つのシード範囲を1つのシャードに書く。
//
//   node tools/decision-env/record.mjs --a dragapult-fire-v2 --b basicbox-v3 --look on \
//     --seed-start 100000 --seed-end 100999 --out data/teacher/drapa-bb-on-100000.rec.zst [--verify-plain 8]
//
// 1シードで `--swap both` の4試合（デッキA の側 × 先攻）。自己対戦 CLI・baseline14.mjs と同じ試合を作る。
// --verify-plain N: 先頭の N 試合を普通の自己対戦でも流し、試合ごとのログのハッシュ（logHashNorm）が一致するかを確かめる。
//   一致しなければ止める（記録した試合が、普通の自己対戦と同じ試合でない）。
// シードの決まり（docs/cpu-ml-wp2-plan-2026-12-20.md 第7節）: 教師比較（700,000〜709,999）と最終評価（900,000〜）は、
//   教師データに使わない。--allow-eval-seeds が無ければ止める。
// 回す前に、条件を台帳（docs/experiments/ledger.md）に書くこと。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSources } from "../selfplay/engine-host.mjs";
import { playMatch } from "../selfplay/match.mjs";
import { createDecisionEnv } from "./env.mjs";
import { jobFactory, VARIANTS } from "./jobs.mjs";
import { hashOf } from "./observation.mjs";
import { RecordWriter } from "./recorder.mjs";
import { sha256, hash8 } from "./record-format.mjs";

export const EVAL_SEED_RANGES = [[700000, 709999], [900000, Infinity]];
export const isEvalSeed = (s) => EVAL_SEED_RANGES.some(([a, b]) => s >= a && s <= b);

/** 自己対戦 CLI の版（run.mjs は読み込むと CLI が動くので、文字で読む） */
function cliVersion(root) {
  const m = fs.readFileSync(path.join(root, "tools/selfplay/run.mjs"), "utf8").match(/export const CLI_VERSION = "([^"]+)"/);
  return m ? m[1] : null;
}
function deckInfo(root, id) {
  const text = fs.readFileSync(path.join(root, "tools/selfplay/decks", id + ".json"), "utf8");
  const d = JSON.parse(text);
  return { id, version: d.version ?? null, fileHash: sha256(text) };
}

/** 試合の結果（worker の out）から、試合の表の行の結果の部分を作る */
export function resultOf(out, aSide) {
  const segs = out.segments || [];
  const last = segs[segs.length - 1] || null;
  const taken = { you: 0, cpu: 0 };
  for (const p of (last && last.prizeLog) || []) taken[p.side] += p.n;
  const winner = out.winner ?? null;
  return {
    status: out.status, failure: out.failure ? out.failure.reason : null,
    winner, winnerDeck: winner == null ? null : (winner === aSide ? "A" : "B"),
    primary: out.primary ?? null, reasons: out.reasons || [], turns: out.turns ?? null, tiebreaks: out.tiebreaks ?? 0,
    prizesLeft: last ? { you: 6 - taken.you, cpu: 6 - taken.cpu } : null,
  };
}

/**
 * 1つのシード範囲を記録する。
 * opts: { root, a, b, look, seedStart, seedEnd, out, order, verifyPlain, allowEvalSeeds, onGame, level（zstd、既定 9） }
 */
export async function recordRange(opts) {
  const { root, a, b, look, seedStart, seedEnd, out, order = "stable", verifyPlain = 0, allowEvalSeeds = false, onGame, level } = opts;
  if (!allowEvalSeeds) for (let s = seedStart; s <= seedEnd; s++) if (isEvalSeed(s)) throw new Error(`シード ${s} は教師比較・最終評価の範囲（教師データに使わない）`);
  const loaded = opts.loaded || loadSources(root);
  const mk = jobFactory(root, loaded, a, b, look);
  const env = createDecisionEnv({ root });
  const lookCfg = fs.readFileSync(path.join(root, "tools/selfplay/policies/lookahead-default.json"), "utf8");
  const header = {
    createdAt: new Date().toISOString(), tool: "decision-env/record", cliVersion: cliVersion(root),
    engineSourceHash: env.ready.sourceHash, catalogHash: env.ready.catalogHash, contentHash: env.ready.contentHash,
    deckA: deckInfo(root, a), deckB: deckInfo(root, b), lookahead: look, lookaheadHash: sha256(lookCfg),
    seedStart, seedEnd, variants: VARIANTS, policy: "teacher", effectOrder: order,
  };
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  // 書いている間は out.part。全部書けて照合も合ったときだけ out にする。
  // 途中の例外は out.failed、普通の自己対戦との不一致は out.mismatch に残す（学習には使わない）
  const part = out + ".part";
  const w = new RecordWriter(part, header, level != null ? { level } : {});
  let verified = 0, verifyDiffers = [];
  const t0 = Date.now();
  try {
    for (let s = seedStart; s <= seedEnd; s++) {
      for (const [aSide, first] of VARIANTS) {
        const job = { ...mk(s, aSide, first), effectOrder: order };
        env.start(job);
        let d = env.advanceUntilDecision();
        let mode = null;
        while (!d.terminal) {
          if (mode == null) mode = d.observationMode;
          w.decision(d);
          const r = env.submit(d.decisionId, d.teacherPick);
          if (!r.ok) throw new Error("判断環境が教師の選択を拒否した: " + JSON.stringify(r));
          d = r.next;
        }
        const R = d.result, o = R ? R.out : { status: "failed", failure: { reason: d.reason } };
        const auto = {};
        for (const [k, t] of Object.entries((R && R.tally) || {})) { const n = (t.single || 0) + (t.empty || 0) + (t.hiddenPositions || 0); if (n) auto[k] = n; }
        const g = w.game({
          gameId: job.matchId, seed: s, aSide, first, lookahead: look, observationMode: mode,
          policies: { A: hash8(hashOf(job.policies[aSide])), B: hash8(hashOf(job.policies[aSide === "you" ? "cpu" : "you"])) },
          result: resultOf(o, aSide), fingerprint: o.logHashNorm ?? null, logHash: o.logHash ?? null,
          substitutions: env.substitutions, auto,
        });
        if (verified < verifyPlain) {
          const plain = playMatch({ ...job, loaded });
          if (plain.logHashNorm !== g.fingerprint) verifyDiffers.push(job.matchId);
          verified++;
        }
        if (onGame) onGame(g);
        await w.flush();
      }
    }
  } catch (e) {
    await w.abort();
    if (fs.existsSync(part)) fs.renameSync(part, out + ".failed");
    throw e;
  } finally {
    env.close();
  }
  const sum = await w.close({ verifiedPlain: verified, verifyDiffers: verifyDiffers.length, ms: Date.now() - t0 });
  if (verifyDiffers.length) {
    fs.renameSync(part, out + ".mismatch");
    throw new Error("普通の自己対戦とログが一致しない試合（シャードは .mismatch に移した）: " + verifyDiffers.slice(0, 5).join(", "));
  }
  fs.renameSync(part, out);
  sum.bytes = fs.statSync(out).size;
  return { ...sum, verified, ms: Date.now() - t0 };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const a = arg("a"), b = arg("b"), out = arg("out");
  const seedStart = +arg("seed-start"), seedEnd = +arg("seed-end", arg("seed-start"));
  if (!a || !b || !out || !Number.isInteger(seedStart) || !Number.isInteger(seedEnd) || seedEnd < seedStart) {
    console.error("使い方: --a デッキ --b デッキ --look on|off --seed-start N --seed-end M --out file.rec.zst [--verify-plain N]");
    process.exit(2);
  }
  const r = await recordRange({ root, a, b, look: arg("look", "on") === "on", seedStart, seedEnd, out, order: arg("order", "stable"),
    verifyPlain: +arg("verify-plain", 0), allowEvalSeeds: process.argv.includes("--allow-eval-seeds"), level: arg("level") != null ? +arg("level") : undefined });
  console.log(JSON.stringify({ out, ...r, bytesPerDecision: +(r.bytes / Math.max(1, r.decisions)).toFixed(1) }));
}
