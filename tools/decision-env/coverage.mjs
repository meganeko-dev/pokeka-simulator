#!/usr/bin/env node
// 判断種別ごとの到達回数（影の記録）を数える（WP-1B B1、C3）。
// 各試合を判断環境で、教師（今の CPU）の選択を submit して最後まで進め、同じ設定の普通の自己対戦とログ全文を比べる。
//   node tools/decision-env/coverage.mjs --matchup main --look off --seed-start 9100 --pairs 25 --out result.json
// 対面: main（dragapult-fire-v2 vs basicbox-v3）、light（mega-sharpedo-v1 vs basicbox-v3）、heavy（crustle-v1 vs basicbox-v3）
// 試合の作り方は --swap both と同じ（シード1つにつき4試合）。シードは動作確認用の範囲（11〜9,999）を使う。
import fs from "node:fs";
import { loadSources, repoRoot, gitInfo } from "../selfplay/engine-host.mjs";
import { playMatch } from "../selfplay/match.mjs";
import { createDecisionEnv } from "./env.mjs";
import { jobFactory, MATCHUPS, VARIANTS } from "./jobs.mjs";
import { legacyRowOf } from "./kinds.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith("--") ? a.concat([[x.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]]) : a), []));
const root = repoRoot();
const mu = args.matchup || "main", look = args.look === "on";
const seedStart = +(args["seed-start"] || 9100), pairs = +(args.pairs || 25);
if (!MATCHUPS[mu]) throw new Error("対面は main / light / heavy: " + mu);
if (seedStart < 11 || seedStart + pairs - 1 > 9999) throw new Error("シードは動作確認用の範囲（11〜9,999）にする");

const loaded = loadSources(root);
const [aId, bId] = MATCHUPS[mu];
const mk = jobFactory(root, loaded, aId, bId, look);
const env = createDecisionEnv({ root });
const add = (o, src) => { for (const [k, v] of Object.entries(src || {})) { if (typeof v === "number") o[k] = (o[k] || 0) + v; else add(o[k] || (o[k] = {}), v); } };
const sum = { tally: {}, notes: {}, virtual: {}, sources: {}, actionMoves: {}, legacy: {} };
const games = [];
let submitted = 0, rejected = 0;
const t0 = Date.now();
for (let i = 0; i < pairs; i++) {
  for (const [aSide, first] of VARIANTS) {
    const job = mk(seedStart + i, aSide, first);
    env.start(job);
    let d = env.advanceUntilDecision();
    while (!d.terminal) {
      const r = env.submit(d.decisionId, d.teacherPick);
      if (!r.ok) { rejected++; throw new Error(`${job.matchId}: 教師の選択が拒否された ${r.code} ${r.reason}`); }
      submitted++;
      d = r.next;
    }
    const res = d.result;
    const plain = playMatch({ ...job, loaded });
    add(sum.tally, res.tally); add(sum.notes, res.notes); add(sum.virtual, res.virtual); add(sum.sources, res.sources); add(sum.actionMoves, res.actionMoves);
    for (const [name, n] of Object.entries(res.out.legacyTrainer || {})) { const row = legacyRowOf(name); sum.legacy[row] = sum.legacy[row] || {}; sum.legacy[row][name] = (sum.legacy[row][name] || 0) + n; }
    games.push({
      matchId: job.matchId, seed: job.seed, aSide, first,
      env: { status: res.out.status, failure: res.out.failure, turns: res.out.turns, logHash: res.out.logHash },
      plain: { status: plain.status, failure: plain.failure || null, logHash: plain.logHash },
      sameLog: res.out.logHash === plain.logHash, presented: res.presented, substitutions: env.substitutions,
    });
  }
}
env.close();
const git = gitInfo(root);
const out = {
  tool: "decision-env/coverage", matchup: mu, decks: [aId, bId], lookahead: look, seedStart, seedEnd: seedStart + pairs - 1, pairs, games: games.length,
  commit: git.commit, dirty: git.dirty, sourceHash: loaded.sourceHash, catalogHash: loaded.catalogHash, contentHash: loaded.contentHash, node: process.version,
  wallMs: Date.now() - t0,
  envFailures: games.filter((g) => g.env.status !== "ok").length,
  plainFailures: games.filter((g) => g.plain.status !== "ok").length,
  logMismatches: games.filter((g) => !g.sameLog).length,
  substitutions: games.reduce((s, g) => s + g.substitutions, 0),
  submitted, rejected,
  ...sum,
  gameRows: games,
};
fs.writeFileSync(args.out || `coverage-${mu}-${look ? "on" : "off"}.json`, JSON.stringify(out, null, 1));
console.log(`${mu} look=${look ? "on" : "off"} games=${games.length} envFail=${out.envFailures} plainFail=${out.plainFailures} logMismatch=${out.logMismatches} subs=${out.substitutions} submitted=${submitted} ${(out.wallMs / 1000).toFixed(0)}s`);
