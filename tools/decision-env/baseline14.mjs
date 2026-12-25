// 正式な基準14組（docs/experiments/ledger.md）を、判断環境を通して回す（WP-1B B2 の C1・C5・C8）。
//
//   node tools/decision-env/baseline14.mjs --group main --look on --policy teacher --out dir
//
// 自己対戦 CLI（tools/selfplay/run.mjs --swap both）と同じ試合を、同じ gameId の順で作る。
// --policy teacher: 口を付けた判断（番の行動）でも教師（今の CPU）と同じ候補を送り、その手をエンジンへ流し込む。
//   指紋（gameId とログのハッシュを並べた sha256 の先頭16桁）が、外の方策なしの基準と一致すれば C1。
// --policy random: 口を付けた判断で候補を一様に選ぶ（シードは試合ごとに決まる）。流し込みと照合の確認用。指紋は比べない。
// --order compat|stable（B3）: 効果の選択の候補の作り方。compat はエンジンの並びのまま1枚ずつ、stable は定義ID と重複数（既定）。
// 結果: <out>/games.jsonl（試合ごと）と <out>/summary.json（指紋、照合、失敗、番の行動の内訳）
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadSources } from "../selfplay/engine-host.mjs";
import { createDecisionEnv } from "./env.mjs";
import { jobFactory, VARIANTS } from "./jobs.mjs";

// 台帳の基準14組（7組×先読みあり／なし）。run.mjs の --a --b --pairs --seed-start と同じ
export const GROUPS = {
  main: ["dragapult-fire-v2", "basicbox-v3", 100, 4100],
  drapa: ["dragapult-fire-v2", "dragapult-fire-v2", 25, 4200],
  box: ["basicbox-v3", "basicbox-v3", 25, 4300],
  bolt: ["raging-bolt-v1", "basicbox-v3", 100, 4400],
  shark: ["mega-sharpedo-v1", "basicbox-v3", 100, 4500],
  exca: ["mega-excadrill-v1", "basicbox-v3", 100, 4600],
  tox: ["toxtricity-v1", "basicbox-v3", 100, 4700],
};

/** run.mjs の結果と同じ指紋（fp14 の計算と同じ） */
export function groupHash(games, key) {
  const g = games.slice().sort((a, b) => (a.gameId < b.gameId ? -1 : 1));
  return createHash("sha256").update(g.map((x) => x.gameId + " " + x[key]).join("\n")).digest("hex").slice(0, 16);
}

function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function bump(o, k, n = 1) { o[k] = (o[k] || 0) + n; }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (x.startsWith("--") ? a.concat([[x.slice(2), arr[i + 1]]]) : a), []));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const group = args.group, look = args.look === "on", policy = args.policy || "teacher", out = args.out, order = args.order || "stable";
  if (!GROUPS[group] || !out) throw new Error("--group と --out を指定する");
  const [aId, bId, pairs, seedStart] = GROUPS[group];
  const pairLimit = args.pairs ? +args.pairs : pairs;
  const loaded = loadSources(root);
  const mk = jobFactory(root, loaded, aId, bId, look);
  const env = createDecisionEnv({ root });
  fs.mkdirSync(out, { recursive: true });
  const games = [];
  const effSum = { reached: {}, presented: {}, asked: {}, auto: {}, injectedDiffers: {}, byCard: {}, legacyTrainer: {}, checked: 0, substitutions: 0, restoreDiffers: 0, maxCandidates: 0,
    shuffle: { searches: 0, shuffled: 0, bypass: 0, deckChangedNoShuffle: 0, bypassBy: {} } };
  const sum = { presented: 0, ported: 0, differs: 0, substitutions: 0, failures: {}, act: { dropped: {}, filled: {}, teacherRejected: 0, teacherRejectedBy: {}, injected: 0, injectedDiffers: 0, injectedRejected: 0, checked: 0, candidates: 0, maxCandidates: 0 }, notes: {}, tally: {}, virtual: {} };
  // B6（C3）: 種別ごとに、外に出した判断の数（複数選択の2段目以降は数えない）と、観測を付けた数。観測のハッシュが無い判断の数
  const obsSum = { presentedByKind: {}, observedByKind: {}, missingHash: 0, mode: {}, tracker: { updates: 0, searches: 0, lookTops: 0, shuffles: 0, invalidations: {} } };
  const t0 = Date.now();
  for (let i = 0; i < pairLimit; i++) {
    VARIANTS.forEach(([aSide, first], v) => {
      const job = { ...mk(seedStart + i, aSide, first), effectOrder: order };
      const rand = mulberry((seedStart + i) * 4 + v);
      env.start(job);
      let d = env.advanceUntilDecision();
      while (!d.terminal) {
        let pick = d.teacherPick;
        if (d.ported) {
          sum.ported++;
          if (policy === "random") { const ok = d.candidates.filter((c, k) => d.legalMask[k]); pick = ok[Math.floor(rand() * ok.length)].candidateId; }
          if (pick !== d.teacherPick) sum.differs++;
        }
        sum.presented++;
        if (d.selectedSoFar.length === 0) bump(obsSum.presentedByKind, d.kind + (d.subtype ? ":" + d.subtype : ""));
        if (!d.observationHash || !d.candidatesHash) obsSum.missingHash++;
        const r = env.submit(d.decisionId, pick);
        if (!r.ok) throw new Error("判断環境が拒否した: " + JSON.stringify(r));
        d = r.next;
      }
      const R = d.result, o = R.out;
      if (o.status !== "ok") bump(sum.failures, (o.failure && o.failure.reason) || o.status);
      sum.substitutions += env.substitutions;
      const a = R.act;
      for (const k of ["teacherRejected", "injected", "injectedDiffers", "injectedRejected", "checked", "candidates"]) sum.act[k] += a[k];
      sum.act.maxCandidates = Math.max(sum.act.maxCandidates, a.maxCandidates);
      for (const k of ["dropped", "filled", "teacherRejectedBy"]) for (const [x, n] of Object.entries(a[k])) bump(sum.act[k], x, n);
      for (const [x, n] of Object.entries(R.notes)) bump(sum.notes, x, n);
      const e = R.eff;
      for (const k of ["reached", "presented", "asked", "auto", "injectedDiffers", "byCard"]) for (const [x, n] of Object.entries(e[k] || {})) bump(effSum[k], x, n);
      for (const [x, n] of Object.entries(o.legacyTrainer || {})) bump(effSum.legacyTrainer, x, n); // 旧トレーナー処理に入った回数（B5）
      effSum.checked += e.checked; effSum.substitutions += e.substitutions.length; effSum.restoreDiffers += e.restoreDiffers;
      effSum.maxCandidates = Math.max(effSum.maxCandidates, e.maxCandidates);
      effSum.shuffle.searches += e.shuffle.searches; effSum.shuffle.shuffled += e.shuffle.shuffled;
      effSum.shuffle.bypass += e.shuffle.bypass.length; effSum.shuffle.deckChangedNoShuffle += e.shuffle.deckChangedNoShuffle;
      for (const b of e.shuffle.bypass) bump(effSum.shuffle.bypassBy, b.actionName + (b.deckChanged ? ":deckChanged" : ""));
      for (const [x, n] of Object.entries(R.virtual)) bump(sum.virtual, x, n);
      if (R.obs) {
        bump(obsSum.mode, R.obs.mode);
        for (const [x, n] of Object.entries(R.obs.observed)) bump(obsSum.observedByKind, x, n);
        for (const k of ["updates", "searches", "lookTops", "shuffles"]) obsSum.tracker[k] += R.obs.tracker[k];
        for (const [x, n] of Object.entries(R.obs.tracker.invalidations)) bump(obsSum.tracker.invalidations, x, n);
      }
      for (const [x, r2] of Object.entries(R.tally)) { const t = sum.tally[x] || (sum.tally[x] = {}); for (const [k, n] of Object.entries(r2)) bump(t, k, n); }
      games.push({
        gameId: "g" + String(i * 4 + v).padStart(6, "0"), seed: job.seed, deckAside: aSide, firstForced: first,
        status: o.status, failure: o.failure, winner: o.winner, primary: o.primary, turns: o.turns,
        logHash: o.logHash, logHashNorm: o.logHashNorm, substitutions: env.substitutions,
        presented: R.presented, injected: a.injected, injectedDiffers: a.injectedDiffers,
      });
    });
  }
  env.close();
  fs.writeFileSync(path.join(out, "games.jsonl"), games.map((g) => JSON.stringify(g)).join("\n") + "\n");
  const summary = {
    tool: "decision-env/baseline14", group, decks: [aId, bId], lookahead: look, policy, order, eff: effSum, seedStart, seedEnd: seedStart + pairLimit - 1, games: games.length,
    sourceHash: env.ready.sourceHash, norm: groupHash(games, "logHashNorm"), raw: groupHash(games, "logHash"),
    ms: Date.now() - t0, ...sum, obs: obsSum,
  };
  fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(summary, null, 1));
  console.log(group, look ? "on" : "off", policy, order, games.length, "norm", summary.norm, "raw", summary.raw, "fail", JSON.stringify(sum.failures), "subs", sum.substitutions, "presented", sum.presented, "ms", summary.ms);
}
