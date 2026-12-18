#!/usr/bin/env node
// 画面なし自己対戦CLI（設計: docs/selfplay-cli-design-2026-12-13.md）
//
// 例:
//   node tools/selfplay/run.mjs --a dragapult-fire-v1 --b basicbox-v3 --pairs 25 --swap both \
//        --seed-start 10000 --seed-end 19999 --out selfplay-results/exp-001
//   node tools/selfplay/run.mjs --replay selfplay-results/exp-001/games.jsonl --game g000012
//   node tools/selfplay/run.mjs --compare selfplay-results/x/games.jsonl selfplay-results/y/games.jsonl
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { loadSources, gitInfo, repoRoot, sha256, createEngine, runIn, contentHashOf } from "./engine-host.mjs";
import { resolvePolicy } from "./policy.mjs";
import { playMatch, DEFAULT_LIMITS, LOG_NORMALIZATION } from "./match.mjs";
import { summarize, pairedDiff } from "./stats.mjs";
import { SEED_MAPPING } from "./setup.mjs";

export const CLI_VERSION = "1.15.0"; // 1.15.0: 序盤の攻撃者の順序（attackerPriorityEarly）が手貼りの判断に当たった回数と、選ぶ対象が変わった回数。1.14.0: サーチ先の優先（searchPriority）で選ぶカードが変わった回数。1.13.0: 自分の番の最初にバトル場にいたポケモンの番の数（activeTurns）と、きぜつしたポケモンごとに取られたサイドの枚数（koPrizes）。1.12.0: 繰り上げから次の攻撃までの番の数（promoToAttack）と、起動型特性をカードごとに使った回数（abilityUses）。1.11.0: カード中身のハッシュ（contentHash）を meta.json・台帳・対戦ログの1行目に記録する。1.1.0: 実験のシードを混ぜてからエンジンに渡す（SEED_MAPPING）。1.2.0: CPU方針の指定（--policy-a/b）と --compare-logs。1.3.0: 比較用に snapshot_hash を伏せたログのハッシュ（logHashNorm）。1.4.0: きぜつ後の繰り上げの記録（promotions）。1.5.0: 先読みの中の繰り上げの記録（lookPromotions）。1.6.0: 繰り上げの記録で比べる相手の方針（--promo-ref）。1.7.0: 入れ替えの判断の記録（switches・lookSwitches。--promo-ref はこちらの比べる相手にもなる）。1.8.0: 攻撃開始の条件の記録（gate）と最初の攻撃の番（firstAttack）。1.9.0: エネルギー手貼りの判断の記録（attaches・lookAttaches）と最初の攻撃者（firstAttacker）。1.10.0: G-L08 サイド落ち確認の記録（prizeCheck）
const HERE = path.dirname(new URL(import.meta.url).pathname);

function parseArgs(argv) {
  const a = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t.startsWith("--")) {
      const k = t.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) a[k] = true;
      else { a[k] = next; i++; }
    } else a._.push(t);
  }
  return a;
}

function die(msg) {
  console.error("エラー: " + msg);
  process.exit(2);
}

function readJsonFile(file) {
  const text = fs.readFileSync(file, "utf8");
  return { data: JSON.parse(text), hash: sha256(text) };
}

function loadDeck(id) {
  const file = path.join(HERE, "decks", id + ".json");
  if (!fs.existsSync(file)) die(`デッキが見つからない: ${id}（tools/selfplay/decks/ を確認）`);
  const { data, hash } = readJsonFile(file);
  const n = data.cards.reduce((s, c) => s + c.count, 0);
  if (n !== 60) die(`デッキ ${id} が60枚ではない（${n}枚）`);
  return { ...data, fileHash: hash };
}

/** エンジンの既定の方針（js/cpu-policy.js の CPU_POLICY_BASELINE）を取り出す */
function engineBaselinePolicy(loaded) {
  const { win } = createEngine(loaded);
  return JSON.parse(runIn(win, "JSON.stringify(window.CPU_POLICY_BASELINE)"));
}
// デッキ別の既定（js/cpu-policy.js の CPU_DECK_DEFAULTS）のうち、このデッキの60枚に一致する項目。なければ null
function engineDeckDefault(loaded, deckId) {
  const { win } = createEngine(loaded);
  return JSON.parse(runIn(win, "JSON.stringify(window.cpuDeckDefaultEntry?window.cpuDeckDefaultEntry(" + JSON.stringify(loadDeck(deckId).cards) + "):null)"));
}
function loadPolicy(id, loaded, deck, vsDeck) {
  try { return resolvePolicy(id, engineBaselinePolicy(loaded), { deck, vsDeck, deckDefault: engineDeckDefault(loaded, deck) }); }
  catch (e) { die(e.message); }
}

function onOff(v, def) {
  if (v === undefined) return def;
  if (v === "on" || v === true) return true;
  if (v === "off") return false;
  die("on か off を指定する: " + v);
}

/** 試合の一覧を作る（第7.1・15.1・15.3節） */
function buildJobs(o) {
  const jobs = [];
  const variants = {
    // [デッキAの担当側, 先攻の固定（null はコイン）]
    none: [["you", o.first || null]],
    side: [["you", o.first || null], ["cpu", o.first || null]],
    first: [["you", "you"], ["you", "cpu"]],
    both: [["you", "you"], ["you", "cpu"], ["cpu", "you"], ["cpu", "cpu"]],
  }[o.swap];
  const units = o.pairs != null ? o.pairs : o.games;
  for (let i = 0; i < units; i++) {
    const seed = o.seedStart + i;
    const vs = o.pairs != null ? variants : variants.slice(0, 1);
    vs.forEach(([aSide, first], j) => {
      jobs.push({ gameId: `g${String(jobs.length).padStart(6, "0")}`, pairId: `p${String(i).padStart(5, "0")}`, seed, deckAside: aSide, first, variant: j });
    });
  }
  return jobs;
}

class WorkerPool {
  constructor(root, timeLimitMs) { this.root = root; this.timeLimitMs = timeLimitMs; this.worker = null; this.ready = null; }
  async start() {
    this.worker = new Worker(path.join(HERE, "worker.mjs"));
    this.ready = new Promise((res, rej) => {
      const onMsg = (m) => { if (m.type === "ready") { this.worker.off("message", onMsg); res(m); } };
      this.worker.on("message", onMsg);
      this.worker.once("error", rej);
    });
    this.worker.postMessage({ type: "init", root: this.root });
    return this.ready;
  }
  play(job) {
    return new Promise((resolve) => {
      let last = null, done = false;
      const w = this.worker;
      const finish = (v) => { if (done) return; done = true; clearTimeout(timer); w.off("message", onMsg); w.off("error", onErr); resolve(v); };
      const onMsg = (m) => {
        if (m.gameId !== job.matchId) return;
        if (m.type === "progress") last = m.progress;
        else if (m.type === "result") finish({ out: m.out });
      };
      const onErr = (e) => finish({ crashed: String(e && e.stack || e), last });
      const timer = setTimeout(() => finish({ timedOut: true, last }), this.timeLimitMs);
      w.on("message", onMsg);
      w.once("error", onErr);
      w.postMessage({ type: "play", job });
    });
  }
  async restart() { try { await this.worker.terminate(); } catch {} await this.start(); }
  async stop() { try { await this.worker.terminate(); } catch {} }
}

function forcedFailure(job, kind, last, crashed) {
  return {
    matchId: job.matchId, seed: job.seed, status: "failed", segments: [], winner: null, reasons: [], primary: null, tiebreaks: 0,
    failure: { reason: kind, detail: crashed || "親スレッドが子スレッドを止めた", at: last ? { segment: last.segment, turn: last.board && last.board.turn } : null },
    failureLog: last ? last.logTail : [], failureBoard: last ? last.board : null,
    failureNote: "強制停止のため、止まった番の途中のログは残っていない（最後に受け取った番の境目までのログと盤面）",
    turns: last ? last.turns : 0, actions: null, timerCalls: null, legacyTrainer: {}, ms: null,
  };
}

function appendLedger(root, row) {
  for (const cell of row) if (/[|\r\n]/.test(String(cell))) die("台帳に書く値に「|」や改行は使えない: " + cell);
  const file = path.join(root, "docs", "experiments", "ledger.md");
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "# 実験台帳\n\n自己対戦の実験を1行ずつ記録する（設計メモ 第7.4節）。結果のファイルは gitに入れないので、再現は下の条件と `meta.json` で行う。\n\n| 実験ID | 日付 | 目的 | シード範囲 | デッキA | デッキB | 方針A/B | 先読みA/B | 試合数 | エンジンのコミット | 未コミットの変更 | カタログのハッシュ | カード中身のハッシュ | 結果の置き場所 | 結論として採用 |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n");
  }
  fs.appendFileSync(file, "| " + row.join(" | ") + " |\n");
}

async function runExperiment(args) {
  const root = repoRoot();
  const pairs = args.pairs != null ? +args.pairs : null;
  const games = args.games != null ? +args.games : null;
  if ((pairs == null) === (games == null)) die("--pairs か --games のどちらか一方を指定する");
  const swap = pairs != null ? (args.swap || "both") : "none";
  if (games != null && args.swap) die("--swap は --pairs と一緒に使う");
  if (!["side", "first", "both", "none"].includes(swap)) die("--swap は side / first / both");
  const first = args.first || null;
  if (first && !["you", "cpu"].includes(first)) die("--first は you か cpu");
  if (first && (swap === "first" || swap === "both")) die("--first は --swap first / both と同時に使えない");
  if (args["seed-start"] == null || args["seed-end"] == null) die("--seed-start と --seed-end を指定する");
  const seedStart = +args["seed-start"], seedEnd = +args["seed-end"];
  const units = pairs != null ? pairs : games;
  if (!(seedStart >= 11 && seedEnd <= 900000010 && seedStart <= seedEnd)) die("シードの範囲は 11〜900,000,010");
  if (seedStart + units - 1 > seedEnd) die(`シードが足りない: ${units} 個必要だが範囲は ${seedEnd - seedStart + 1} 個`);
  if (!args.a || !args.b) die("--a と --b でデッキを指定する");

  const deckA = loadDeck(args.a), deckB = loadDeck(args.b);
  const loadedMain = loadSources(root);
  const policyA = loadPolicy(args["policy-a"] || "baseline", loadedMain, deckA.id, deckB.id);
  const policyB = loadPolicy(args["policy-b"] || "baseline", loadedMain, deckB.id, deckA.id);
  const promoRefId = args["promo-ref"] || null;
  const refA = promoRefId ? loadPolicy(promoRefId, loadedMain, deckA.id, deckB.id) : null;
  const refB = promoRefId ? loadPolicy(promoRefId, loadedMain, deckB.id, deckA.id) : null;
  const lookA = onOff(args["lookahead-a"], true), lookB = onOff(args["lookahead-b"], true);
  const lookCfgFile = args["lookahead-config"] ? path.resolve(args["lookahead-config"]) : path.join(HERE, "policies", "lookahead-default.json");
  const lookCfg = readJsonFile(lookCfgFile);
  const limits = { ...DEFAULT_LIMITS };
  for (const k of Object.keys(DEFAULT_LIMITS)) if (args[k] != null) limits[k] = +args[k];

  const expId = args.id || ("exp-" + new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-"));
  const outDir = path.resolve(args.out || path.join(root, "selfplay-results", expId));
  fs.mkdirSync(path.join(outDir, "failures"), { recursive: true });

  const jobs = buildJobs({ pairs, games, swap, first, seedStart });
  const pool = new WorkerPool(root, limits.timeLimitMs);
  const ready = await pool.start();
  const git = gitInfo(root);
  const meta = {
    experimentId: expId, cliVersion: CLI_VERSION, seedMapping: SEED_MAPPING, logNormalization: LOG_NORMALIZATION, argv: process.argv.slice(2), startedAt: new Date().toISOString(),
    engineCommit: git.commit, worktreeDirty: git.dirty, catalogHash: ready.catalogHash, contentHash: ready.contentHash, engineSourceHash: ready.sourceHash,
    decks: { A: { id: deckA.id, version: deckA.version, fileHash: deckA.fileHash }, B: { id: deckB.id, version: deckB.version, fileHash: deckB.fileHash } },
    policies: {
      A: { id: policyA.id, resolvedHash: policyA.resolvedHash, rulesApplied: policyA.rulesApplied, files: policyA.files },
      B: { id: policyB.id, resolvedHash: policyB.resolvedHash, rulesApplied: policyB.rulesApplied, files: policyB.files },
    },
    lookahead: { A: lookA, B: lookB, config: lookCfg.data, configHash: lookCfg.hash },
    promoRef: promoRefId ? { A: { id: refA.id, resolvedHash: refA.resolvedHash }, B: { id: refB.id, resolvedHash: refB.resolvedHash } } : null, // 繰り上げの記録の diffFromBaseline で比べた相手。null は既定（CPU_POLICY_BASELINE）
    swap, pairs, games, first, seedStart, seedEnd, limits,
    notes: "同じシードの組は関連のある組であって、同一の初期条件ではない（設計メモ 第7.2節）",
  };
  fs.writeFileSync(path.join(outDir, "meta.json"), JSON.stringify(meta, null, 1));
  fs.mkdirSync(path.join(outDir, "policies"), { recursive: true });
  fs.writeFileSync(path.join(outDir, "policies", "A.resolved.json"), JSON.stringify(policyA.resolved, null, 1));
  fs.writeFileSync(path.join(outDir, "policies", "B.resolved.json"), JSON.stringify(policyB.resolved, null, 1));

  const rows = [];
  const gamesFile = path.join(outDir, "games.jsonl");
  fs.writeFileSync(gamesFile, "");
  const t0 = Date.now();
  let peakRss = 0;
  for (let i = 0; i < jobs.length; i++) {
    const j = jobs[i];
    const aIsYou = j.deckAside === "you";
    const job = {
      matchId: j.gameId, seed: j.seed, first: j.first, limits,
      decks: { you: aIsYou ? deckA : deckB, cpu: aIsYou ? deckB : deckA },
      lookahead: { you: aIsYou ? lookA : lookB, cpu: aIsYou ? lookB : lookA },
      lookaheadConfig: lookCfg.data,
      policies: { you: aIsYou ? policyA.resolved : policyB.resolved, cpu: aIsYou ? policyB.resolved : policyA.resolved },
      promoRef: promoRefId ? { you: aIsYou ? refA.resolved : refB.resolved, cpu: aIsYou ? refB.resolved : refA.resolved } : null,
    };
    const r = await pool.play(job);
    let out;
    if (r.out) out = r.out;
    else {
      out = forcedFailure(job, r.timedOut ? "timeLimit" : "workerCrash", r.last, r.crashed);
      await pool.restart();
    }
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    const seg0 = out.segments[0] || {};
    const winnerDeck = out.winner ? ((out.winner === "you") === aIsYou ? "A" : "B") : null;
    const row = {
      experimentId: expId, gameId: j.gameId, pairId: j.pairId, seed: j.seed, variant: j.variant,
      deckA: deckA.id, deckB: deckB.id, deckAside: j.deckAside, deckAfirst: seg0.firstPlayer ? seg0.firstPlayer === j.deckAside : null, // 本戦の区間の先攻（区間ごとの値は segments）
      policyA: policyA.id, policyB: policyB.id, policyAHash: policyA.resolvedHash, policyBHash: policyB.resolvedHash, lookaheadA: lookA, lookaheadB: lookB,
      firstForced: j.first, coinWinner: seg0.coinWinner || null, firstPlayer: seg0.firstPlayer || null, firstChosenBy: seg0.firstChosenBy || null,
      coinWinnerDeck: seg0.coinWinner ? ((seg0.coinWinner === "you") === aIsYou ? "A" : "B") : null,
      status: out.status, winnerSide: out.winner, winnerDeck, reasons: out.reasons, primary: out.primary, tiebreaks: out.tiebreaks,
      turns: out.turns, actions: out.actions, failure: out.failure,
      segments: out.segments.map((s) => ({ index: s.index, seed: s.seed, coinWinner: s.coinWinner, firstPlayer: s.firstPlayer, firstChosenBy: s.firstChosenBy, mulligans: s.mulligans, extra: s.extra, placement: s.placement, turns: s.turns, prizeLog: s.prizeLog, result: s.result })),
      moveTypes: out.moveTypes, legacyTrainer: out.legacyTrainer, logHash: out.logHash || null, logHashNorm: out.logHashNorm || null, ms: out.ms,
      promotions: out.promotions ? { A: out.promotions[aIsYou ? "you" : "cpu"] || {}, B: out.promotions[aIsYou ? "cpu" : "you"] || {} } : null,
      lookPromotions: out.lookPromotions ? { A: out.lookPromotions[aIsYou ? "you" : "cpu"] || {}, B: out.lookPromotions[aIsYou ? "cpu" : "you"] || {} } : null,
      switches: out.switches ? { A: out.switches[aIsYou ? "you" : "cpu"] || null, B: out.switches[aIsYou ? "cpu" : "you"] || null } : null,
      lookSwitches: out.lookSwitches ? { A: out.lookSwitches[aIsYou ? "you" : "cpu"] || null, B: out.lookSwitches[aIsYou ? "cpu" : "you"] || null } : null,
      gate: out.gate ? { A: out.gate[aIsYou ? "you" : "cpu"] || null, B: out.gate[aIsYou ? "cpu" : "you"] || null } : null,
      firstAttack: out.firstAttack ? { A: out.firstAttack[aIsYou ? "you" : "cpu"], B: out.firstAttack[aIsYou ? "cpu" : "you"] } : null,
      prizeCheck: out.prizeCheck ? { A: out.prizeCheck[aIsYou ? "you" : "cpu"], B: out.prizeCheck[aIsYou ? "cpu" : "you"] } : null,
      promoToAttack: out.promoToAttack ? { A: out.promoToAttack[aIsYou ? "you" : "cpu"], B: out.promoToAttack[aIsYou ? "cpu" : "you"] } : null,
      searchPriority: out.searchPriority ? { A: out.searchPriority[aIsYou ? "you" : "cpu"], B: out.searchPriority[aIsYou ? "cpu" : "you"] } : null,
      attackerEarly: out.attackerEarly ? { A: out.attackerEarly[aIsYou ? "you" : "cpu"], B: out.attackerEarly[aIsYou ? "cpu" : "you"] } : null,
      activeTurns: out.activeTurns ? { A: out.activeTurns[aIsYou ? "you" : "cpu"], B: out.activeTurns[aIsYou ? "cpu" : "you"] } : null,
      koPrizes: out.koPrizes ? { A: out.koPrizes[aIsYou ? "you" : "cpu"], B: out.koPrizes[aIsYou ? "cpu" : "you"] } : null,
      abilityUses: out.abilityUses ? { A: out.abilityUses[aIsYou ? "you" : "cpu"], B: out.abilityUses[aIsYou ? "cpu" : "you"] } : null,
      firstAttacker: out.firstAttacker ? { A: out.firstAttacker[aIsYou ? "you" : "cpu"], B: out.firstAttacker[aIsYou ? "cpu" : "you"] } : null,
      attaches: out.attaches ? { A: out.attaches[aIsYou ? "you" : "cpu"] || null, B: out.attaches[aIsYou ? "cpu" : "you"] || null } : null,
      lookAttaches: out.lookAttaches ? { A: out.lookAttaches[aIsYou ? "you" : "cpu"] || null, B: out.lookAttaches[aIsYou ? "cpu" : "you"] || null } : null,
    };
    rows.push(row);
    fs.appendFileSync(gamesFile, JSON.stringify(row) + "\n");
    if (out.status !== "ok") {
      fs.writeFileSync(path.join(outDir, "failures", j.gameId + ".json"), JSON.stringify({ row, failure: out.failure, note: out.failureNote || null, board: out.failureBoard, log: out.failureLog }, null, 1));
    }
    if (!args.quiet && (i + 1) % 50 === 0) process.stderr.write(`  ${i + 1}/${jobs.length} 試合\n`);
  }
  await pool.stop();
  const elapsed = Date.now() - t0;
  const legacy = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.legacyTrainer || {})) legacy[k] = (legacy[k] || 0) + v;
  const summary = {
    experimentId: expId, ...summarize(rows),
    legacyTrainerCalls: legacy,
    msPerGame: rows.length ? elapsed / rows.length : null, elapsedMs: elapsed, peakRssMB: Math.round(peakRss / 1e6),
  };
  fs.writeFileSync(path.join(outDir, "summary.json"), JSON.stringify(summary, null, 1));
  if (args.ledger) {
    appendLedger(root, [expId, meta.startedAt.slice(0, 10), String(args.ledger === true ? "" : args.ledger), `${seedStart}〜${seedStart + units - 1}`,
      `${deckA.id}`, `${deckB.id}`, `${policyA.id}@${policyA.resolvedHash.slice(0, 8)}/${policyB.id}@${policyB.resolvedHash.slice(0, 8)}`, `${lookA ? "on" : "off"}/${lookB ? "on" : "off"}`, String(rows.length),
      (git.commit || "").slice(0, 7), git.dirty ? "あり" : "なし", (ready.catalogHash || "").slice(0, 12), contentHashOf(ready, 12), path.relative(root, outDir), "未"]);
  }
  console.log(JSON.stringify(summary, null, 1));
}

async function runReplay(args) {
  const file = path.resolve(args.replay);
  const dir = path.dirname(file);
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  const row = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((r) => r.gameId === args.game);
  if (!row) die("試合が見つからない: " + args.game);
  const root = repoRoot();
  const loaded = loadSources(root);
  const git = gitInfo(root);
  const deckA = loadDeck(meta.decks.A.id), deckB = loadDeck(meta.decks.B.id);
  const warnings = [];
  if (git.commit !== meta.engineCommit) warnings.push(`エンジンのコミットが違う（記録 ${meta.engineCommit} / 今 ${git.commit}）`);
  if (loaded.sourceHash !== meta.engineSourceHash) warnings.push("エンジンのソースが記録時と違う");
  if (loaded.catalogHash !== meta.catalogHash) warnings.push("カタログのハッシュが違う");
  if (meta.contentHash && loaded.contentHash !== meta.contentHash) warnings.push("カード中身のハッシュが違う");
  if ((meta.seedMapping || "identity") !== SEED_MAPPING) warnings.push(`シードの渡し方が違う（記録 ${meta.seedMapping || "identity（1.0.0）"} / 今 ${SEED_MAPPING}）。同じ試合にはならない`);
  if (deckA.fileHash !== meta.decks.A.fileHash || deckB.fileHash !== meta.decks.B.fileHash) warnings.push("デッキファイルが記録時と違う");
  const lookCfg = meta.lookahead.config;
  let polA = null, polB = null;
  if (meta.policies && meta.policies.A && meta.policies.A.resolvedHash) {
    polA = loadPolicy(meta.policies.A.id, loaded, deckA.id, deckB.id);
    polB = loadPolicy(meta.policies.B.id, loaded, deckB.id, deckA.id);
    if (polA.resolvedHash !== meta.policies.A.resolvedHash || polB.resolvedHash !== meta.policies.B.resolvedHash) warnings.push("解決後の方針が記録時と違う（方針ファイルか既定値が変わった）");
  }
  if (warnings.length) {
    console.error("警告:\n  " + warnings.join("\n  "));
    if (!args.force) die("条件が記録時と違うので止めた（そのまま回すときは --force）");
  }
  const aIsYou = row.deckAside === "you";
  const out = playMatch({
    loaded, matchId: row.gameId, seed: row.seed, first: row.firstForced, limits: meta.limits, keepLog: true,
    decks: { you: aIsYou ? deckA : deckB, cpu: aIsYou ? deckB : deckA },
    lookahead: { you: aIsYou ? meta.lookahead.A : meta.lookahead.B, cpu: aIsYou ? meta.lookahead.B : meta.lookahead.A },
    lookaheadConfig: lookCfg,
    policies: polA ? { you: aIsYou ? polA.resolved : polB.resolved, cpu: aIsYou ? polB.resolved : polA.resolved } : null,
  });
  const logFile = path.join(dir, `replay-${row.gameId}.log`);
  fs.writeFileSync(logFile, (out.log || out.failureLog || []).join("\n"));
  const same = out.status === row.status && out.winner === row.winnerSide && out.turns === row.turns && (!row.logHash || out.logHash === row.logHash);
  console.log(JSON.stringify({ gameId: row.gameId, recorded: { status: row.status, winner: row.winnerSide, turns: row.turns }, replayed: { status: out.status, winner: out.winner, turns: out.turns, failure: out.failure }, sameLog: row.logHash ? out.logHash === row.logHash : null, sameResult: same, log: logFile }, null, 1));
}

function runCompare(args) {
  const [fx, fy] = [args.compare, args._[0]];
  if (!fx || !fy) die("--compare <Xのgames.jsonl> <Yのgames.jsonl>");
  const read = (f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const readMeta = (f) => { const m = path.join(path.dirname(path.resolve(f)), "meta.json"); return fs.existsSync(m) ? JSON.parse(fs.readFileSync(m, "utf8")) : null; };
  const X = read(fx), Y = read(fy), mx = readMeta(fx), my = readMeta(fy);
  const problems = [];
  // 比べてよい条件か（同じシード・同じデッキ・同じ入れ替え方式・同じエンジンとカタログ）
  if (!mx || !my) problems.push("meta.json が見つからない");
  else {
    const same = (label, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`${label} が違う（X: ${JSON.stringify(a)} / Y: ${JSON.stringify(b)}）`); };
    same("シード範囲", [mx.seedStart, mx.pairs, mx.games], [my.seedStart, my.pairs, my.games]);
    same("デッキ", [mx.decks.A, mx.decks.B], [my.decks.A, my.decks.B]);
    same("入れ替え方式", [mx.swap, mx.first], [my.swap, my.first]);
    same("エンジンのソース", mx.engineSourceHash, my.engineSourceHash);
    same("カタログ", mx.catalogHash, my.catalogHash);
    same("カード中身", contentHashOf(mx), contentHashOf(my));
    same("停止条件", mx.limits, my.limits);
    same("シードの渡し方", mx.seedMapping || "identity", my.seedMapping || "identity");
  }
  // 行ごとの対応（試合IDで突き合わせ、シード・デッキ・入れ替えの番号が同じこと）
  const byId = new Map(Y.map((r) => [r.gameId, r]));
  if (X.length !== Y.length) problems.push(`試合数が違う（X: ${X.length} / Y: ${Y.length}）`);
  let rowMismatch = 0;
  for (const r of X) {
    const o = byId.get(r.gameId);
    if (!o || o.seed !== r.seed || o.deckA !== r.deckA || o.deckB !== r.deckB || o.variant !== r.variant || o.deckAside !== r.deckAside || o.firstForced !== r.firstForced) rowMismatch++;
  }
  if (rowMismatch) problems.push(`試合の条件が対応しない行が ${rowMismatch} 行ある`);
  if (problems.length) {
    console.error("比べる条件が一致しない:\n  " + problems.join("\n  "));
    if (!args.force) die("条件が違う結果は比べない（そのまま比べるときは --force）");
  }
  // 方針として違ってよいもの（比べたいもの）を表示する
  const what = mx && my ? { policies: { X: mx.policies, Y: my.policies }, lookahead: { X: mx.lookahead, Y: my.lookahead } } : null;
  const rates = (rows) => ({
    games: rows.length,
    failed: rows.filter((r) => r.status !== "ok").length,
    failureRate: rows.length ? rows.filter((r) => r.status !== "ok").length / rows.length : 0,
    draws: rows.filter((r) => r.status === "ok" && r.winnerDeck === null).length,
  });
  console.log(JSON.stringify({
    compared: what,
    conditionsMatch: problems.length === 0,
    X: rates(X), Y: rates(Y),
    note: "失敗と引き分けは組スコアの分母から外れる。失敗率が X と Y で違う場合、差に偏りが入る（ゲートCの条件）",
    ...pairedDiff(X, Y),
  }, null, 1));
}

/**
 * 2つの実験の試合ログを1試合ずつ比べる（設計メモ 第3.1節）。エンジンのソースが違うことは許し、
 * 代わりに全試合のログの一致を求める。既定の方針で挙動が変わっていないことの確認に使う。
 * 比べるのは release 固定の行の snapshot_hash を伏せ、content_hash を除いたログのハッシュ（logHashNorm。ゲートBレビュー）。
 * 両方の記録にあるときはそれで判定し、伏せない logHash の一致数も参考に出す。片方でも古い記録
 * （CLI 1.2.0 以前で logHashNorm が無い）なら、伏せない logHash で判定し、その旨を出す。
 */
function runCompareLogs(args) {
  const [fx, fy] = [args["compare-logs"], args._[0]];
  if (!fx || !fy) die("--compare-logs <変更前のgames.jsonl> <変更後のgames.jsonl>");
  const read = (f) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const readMeta = (f) => JSON.parse(fs.readFileSync(path.join(path.dirname(path.resolve(f)), "meta.json"), "utf8"));
  const X = read(fx), Y = read(fy), mx = readMeta(fx), my = readMeta(fy);
  const problems = [];
  const same = (label, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) problems.push(`${label} が違う（X: ${JSON.stringify(a)} / Y: ${JSON.stringify(b)}）`); };
  same("シード範囲", [mx.seedStart, mx.pairs, mx.games], [my.seedStart, my.pairs, my.games]);
  same("デッキ", [mx.decks.A.id, mx.decks.B.id], [my.decks.A.id, my.decks.B.id]);
  same("入れ替え方式", [mx.swap, mx.first], [my.swap, my.first]);
  same("先読み", [mx.lookahead.A, mx.lookahead.B, mx.lookahead.config], [my.lookahead.A, my.lookahead.B, my.lookahead.config]);
  same("シードの渡し方", mx.seedMapping || "identity", my.seedMapping || "identity");
  same("停止条件", mx.limits, my.limits);
  if (problems.length) { console.error("比べる条件が一致しない:\n  " + problems.join("\n  ")); die("条件が違う結果のログは比べない"); }
  const byId = new Map(Y.map((r) => [r.gameId, r]));
  let match = 0, rawMatch = 0, normUsed = 0; const diffs = [];
  for (const r of X) {
    const o = byId.get(r.gameId);
    if (!o || o.seed !== r.seed || o.deckAside !== r.deckAside || o.variant !== r.variant) { diffs.push({ gameId: r.gameId, why: "試合の条件が対応しない" }); continue; }
    if (!r.logHash || !o.logHash) { diffs.push({ gameId: r.gameId, why: "logHash が記録されていない" }); continue; }
    if (r.logHash === o.logHash) rawMatch++;
    const useNorm = !!(r.logHashNorm && o.logHashNorm);
    if (useNorm) normUsed++;
    if (useNorm ? r.logHashNorm === o.logHashNorm : r.logHash === o.logHash) match++;
    else diffs.push({ gameId: r.gameId, seed: r.seed, why: "ログが違う", X: { winner: r.winnerSide, turns: r.turns }, Y: { winner: o.winnerSide, turns: o.turns } });
  }
  const res = {
    X: { dir: path.dirname(path.resolve(fx)), engineCommit: mx.engineCommit, engineSourceHash: mx.engineSourceHash, contentHash: contentHashOf(mx), policies: mx.policies },
    Y: { dir: path.dirname(path.resolve(fy)), engineCommit: my.engineCommit, engineSourceHash: my.engineSourceHash, contentHash: contentHashOf(my), policies: my.policies },
    games: X.length, normalization: normUsed === X.length ? LOG_NORMALIZATION : (normUsed ? "一部の試合だけ（片方が古い記録）" : "なし（片方が古い記録。伏せない logHash で判定）"),
    logsIdentical: match, rawLogHashIdentical: rawMatch, differences: diffs.length, firstDifferences: diffs.slice(0, 10),
    note: diffs.length ? "1件でも違えば原因を特定する（再生 --replay --keepLog で両方のログを出して比べる）" : "全試合のログが一致した",
  };
  console.log(JSON.stringify(res, null, 1));
  if (diffs.length || X.length !== Y.length) process.exitCode = 1;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || process.argv.length <= 2) {
  console.log(fs.readFileSync(path.join(HERE, "README.md"), "utf8"));
} else if (args.replay) {
  await runReplay(args);
} else if (args["compare-logs"]) {
  runCompareLogs(args);
} else if (args.compare) {
  runCompare(args);
} else {
  await runExperiment(args);
}
