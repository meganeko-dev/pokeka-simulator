// 判断環境の子スレッド（WP-1B B1）。試合を playMatch で回し、影の記録の判断の点で親の返事を待つ。
import { workerData } from "node:worker_threads";
import { loadSources } from "../selfplay/engine-host.mjs";
import { playMatch, StopMatch } from "../selfplay/match.mjs";
import { childChannel } from "./bridge.mjs";
import { stateFingerprint } from "./fingerprint.mjs";
import { LoopDetector } from "./loop-detector.mjs";
import { toDecision } from "./shadow.mjs";

const ch = childChannel(workerData.buffers);
const loaded = loadSources(workerData.root);

function bump(o, k, n = 1) { o[k] = (o[k] || 0) + n; }

function runOne(job) {
  const detector = new LoopDetector(job.loopLimits || {});
  const tally = {}; // 種別（と小区分）ごとの数
  const notes = {}, virtual = {}, sources = {}, actionMoves = {};
  let seq = 0, aborted = false;
  const row = (key) => tally[key] || (tally[key] = { reached: 0, presented: 0, single: 0, empty: 0, hiddenPositions: 0, teacherIllegal: 0 });

  const makeTap = (win) => (rec) => {
    if (aborted) return;
    // 試験用の故障（card-db/test/decision-env.test.mjs）。普通の実行では job.testFault は無い
    if (job.testFault === "exitInTap") process.exit(9);
    if (job.testFault === "throwInTap") throw new Error("試験用の例外");
    if (win.S && win.S.matchId === "lookahead") { bump(virtual, rec.kind); return; } // 先読みの仮の盤面（T-17）は数えるだけ
    if (rec.kind === "note") { bump(notes, rec.note); return; }
    const d = toDecision(rec);
    const kindKey = d.kind + (d.subtype ? ":" + d.subtype : "");
    const r = row(kindKey);
    r.reached++;
    if (d.autoResolvedReason) r[d.autoResolvedReason] = (r[d.autoResolvedReason] || 0) + 1;
    if (d.source && d.source.actionName) bump(sources[d.kind] || (sources[d.kind] = {}), d.source.actionName);
    if (d.kind === "action") bump(actionMoves, d.extra.moveType + (d.autoResolvedReason ? "(auto)" : ""));
    if (d.selectionConstraints.ordered && d.teacherChoice.length > 1) bump(notes, "orderedMulti");
    if (d.extra.chosenNotInLegal || d.extra.chosenNotInCandidates) bump(notes, "chosenNotInCandidates:" + d.kind);
    if (d.effectOwner && d.actor && d.effectOwner !== d.actor) bump(notes, "effectOwnerDiffers");
    const present = !d.autoResolvedReason && job.present !== false;
    const fp = stateFingerprint(win, { full: present });
    const stop = detector.onDecision(fp, d.kind + ":" + d.teacherChoice.join(","));
    if (stop) throw new StopMatch("loopDetected", stop.reason + ": " + stop.detail);
    if (!present) return;
    r.presented++;
    seq++;
    let reply = ch.request({ type: "decision", d: { ...d, workerSeq: seq, fp, turn: win.S ? win.S.turn : null } });
    while (reply.cmd === "fingerprint") {
      reply = ch.request({ type: "fingerprint", fp: stateFingerprint(win, { full: true }), logLen: (win.logLines || []).length, rng: win._rngState });
    }
    if (reply.cmd === "abort") { aborted = true; throw new StopMatch("aborted", "親が試合を止めた"); }
    if (reply.cmd !== "continue") throw new Error("判断環境: 想定外の返事 " + reply.cmd);
    // B1 は影の記録なので、エンジンは教師（今の CPU）の選択のまま続ける。外の選択を流し込む口は B2 以降
  };

  const out = playMatch({
    ...job,
    loaded,
    onEngine(win) { win.__decisionTap = makeTap(win); },
    onPump(win) {
      const stop = detector.onPump(stateFingerprint(win, { full: false }), win.S ? win.S.turn : null);
      if (stop) throw new StopMatch("loopDetected", stop.reason + ": " + stop.detail);
    },
  });
  return {
    out: {
      matchId: out.matchId, seed: out.seed, status: out.status, failure: out.failure || null, winner: out.winner, primary: out.primary,
      turns: out.turns, actions: out.actions, timerCalls: out.timerCalls, ms: out.ms, logHash: out.logHash, logHashNorm: out.logHashNorm,
      legacyTrainer: out.legacyTrainer || {},
    },
    tally, notes, virtual, sources, actionMoves, presented: seq,
  };
}

let cmd = ch.request({ type: "ready", sourceHash: loaded.sourceHash, catalogHash: loaded.catalogHash, contentHash: loaded.contentHash });
while (cmd.cmd === "start") {
  if (cmd.job.testFault === "uncaught") throw new Error("試験用の捕まえない例外");
  let res;
  try { res = runOne(cmd.job); }
  catch (e) { res = { error: String(e && e.stack || e) }; }
  cmd = ch.request({ type: "end", ...res });
}
