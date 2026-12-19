// 判断環境の子スレッド（WP-1B B1、B2）。試合を playMatch で回し、判断の点で親の返事を待つ。
// B2: 番の行動（action）は、対象まで展開した候補を出し、親が選んだ候補の手をエンジンへ流し込む（cpuRunTurn の口）。
// ほかの種別は、まだ影の記録（エンジンは教師の選択で進む）。
import { workerData } from "node:worker_threads";
import { loadSources } from "../selfplay/engine-host.mjs";
import { playMatch, StopMatch } from "../selfplay/match.mjs";
import { childChannel } from "./bridge.mjs";
import { stateFingerprint } from "./fingerprint.mjs";
import { LoopDetector } from "./loop-detector.mjs";
import { toDecision } from "./shadow.mjs";
import { EntityIds, buildActionCandidates, teacherCandidateId, expectationOf } from "./action-candidates.mjs";

const ch = childChannel(workerData.buffers);
const loaded = loadSources(workerData.root);

function bump(o, k, n = 1) { o[k] = (o[k] || 0) + n; }

function runOne(job) {
  const detector = new LoopDetector(job.loopLimits || {});
  const tally = {}; // 種別（と小区分）ごとの数
  const notes = {}, virtual = {}, sources = {}, actionMoves = {};
  let seq = 0, aborted = false;
  const ents = new EntityIds();
  const act = { dropped: {}, filled: {}, teacherRejected: 0, teacherRejectedBy: {}, injected: 0, injectedDiffers: 0, injectedRejected: 0, checked: 0, substitutions: [], candidates: 0, maxCandidates: 0 };
  let expect = null; // 流し込んだ手の、実行の後に確かめること
  const row = (key) => tally[key] || (tally[key] = { reached: 0, presented: 0, single: 0, empty: 0, hiddenPositions: 0, teacherIllegal: 0 });

  const makeTap = (win) => (rec) => {
    if (aborted) return;
    // 試験用の故障（card-db/test/decision-env.test.mjs）。普通の実行では job.testFault は無い
    if (job.testFault === "exitInTap") process.exit(9);
    if (job.testFault === "throwInTap") throw new Error("試験用の例外");
    if (win.S && win.S.matchId === "lookahead") { bump(virtual, rec.kind); return; } // 先読みの仮の盤面（T-17）は数えるだけ。口を通さない
    if (rec.kind === "note") {
      bump(notes, rec.note);
      if (rec.note === "actionRejected" && expect) { act.injectedRejected++; act.substitutions.push({ workerSeq: expect.seq, turn: win.S.turn, expected: expect.expected, why: "流し込んだ手をエンジンが拒否した" }); expect = null; }
      return;
    }
    if (rec.kind === "actionApplied") {
      if (expect) {
        act.checked++;
        const why = expect.check(win);
        if (why) act.substitutions.push({ workerSeq: expect.seq, turn: win.S.turn, expected: expect.expected, why });
        expect = null;
      }
      return;
    }
    if (rec.kind === "evolveTarget") { bump(notes, "evolveWithoutTarget"); return; } // 対象のない進化（流し込んだ手には必ず相手がある）
    if (rec.kind === "action") return actionTap(win, rec);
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

  // 番の行動（B2）。返り値の {override, move} を cpuRunTurn が実行する
  function actionTap(win, rec) {
    const r = row("action");
    const actor = rec.actor;
    const built = buildActionCandidates(win, actor, rec.legal, ents);
    const { dropped } = built;
    const candidates = job.testFault === "noActionCandidates" ? [] : built.candidates; // 試験用（シナリオ16）
    for (const k of Object.keys(dropped)) bump(act.dropped, k, dropped[k]);
    if (!candidates.length) throw new StopMatch("noCandidates", "番の行動の候補が1つもない（仕様書 第5節 シナリオ16）");
    const t = teacherCandidateId(win, actor, rec.chosen, ents);
    const ti = candidates.findIndex((c) => c.candidateId === t.candidateId);
    if (ti < 0) {
      // 教師の手が候補にない。実際の盤面で applyMove が拒否する手なら、エンジンが拒否して CPU が同じ盤面で選び直す（判断ではない）
      const real = rec.chosen ? win.findLegalMove(win.S, rec.chosen) : null;
      if (rec.chosen && (!real || !real.legal)) {
        act.teacherRejected++;
        bump(act.teacherRejectedBy, rec.chosen.type + ":" + ((real && real.reason) || "notFound"));
        return undefined;
      }
      throw new StopMatch("teacherUnmapped", "教師の手が候補にない: " + JSON.stringify(rec.chosen) + " → " + t.candidateId);
    }
    if (t.filled) bump(act.filled, t.filled);
    r.reached++;
    bump(actionMoves, candidates[ti].kind + (t.filled === "implicitStop" ? "(implicitStop)" : ""));
    act.candidates += candidates.length; act.maxCandidates = Math.max(act.maxCandidates, candidates.length);
    const teacherChoice = [candidates[ti].candidateId];
    const present = candidates.length >= 2 && job.present !== false;
    const fp = stateFingerprint(win, { full: present });
    if (!present) {
      r.single++;
      const stop = detector.onDecision(fp, "action:" + teacherChoice[0]);
      if (stop) throw new StopMatch("loopDetected", stop.reason + ": " + stop.detail);
      return undefined; // 1つしかない（番の終わりだけ）: 教師の手のまま
    }
    r.presented++;
    seq++;
    const d = {
      kind: "action", tapKind: "action", subtype: null, actor, effectOwner: actor, source: null, effectContext: null,
      candidates: candidates.map(({ candidateId, kind, payload }) => ({ candidateId, kind, payload })),
      selectionConstraints: { min: 1, max: 1, exact: true, distinct: true, ordered: false, allowStop: false, allowDecline: false },
      teacherChoice, autoResolvedReason: null, ported: true,
      extra: { attempt: rec.attempt, implicitStop: t.filled === "implicitStop", teacherFilled: t.filled },
    };
    let reply = ch.request({ type: "decision", d: { ...d, workerSeq: seq, fp, turn: win.S ? win.S.turn : null } });
    while (reply.cmd === "fingerprint") {
      reply = ch.request({ type: "fingerprint", fp: stateFingerprint(win, { full: true }), logLen: (win.logLines || []).length, rng: win._rngState });
    }
    if (reply.cmd === "abort") { aborted = true; throw new StopMatch("aborted", "親が試合を止めた"); }
    if (reply.cmd !== "continue") throw new Error("判断環境: 想定外の返事 " + reply.cmd);
    const pickId = reply.pick && reply.pick[0];
    const cand = candidates.find((c) => c.candidateId === pickId);
    if (!cand) throw new Error("判断環境: 親が候補にない手を送った " + pickId);
    const stop = detector.onDecision(fp, "action:" + pickId);
    if (stop) throw new StopMatch("loopDetected", stop.reason + ": " + stop.detail);
    act.injected++;
    if (pickId !== teacherChoice[0]) act.injectedDiffers++;
    expect = cand.move ? { ...expectationOf(win, actor, cand), seq } : null;
    if (!cand.move) expect = null; // 番の終わり: cpuRunTurn は手を実行せずに番を終える
    // エンジンの世界の物にして渡す（手の中身は数と文字列だけ）
    return { override: true, move: cand.move ? win.JSON.parse(JSON.stringify(cand.move)) : null };
  }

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
    tally, notes, virtual, sources, actionMoves, presented: seq, act,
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
