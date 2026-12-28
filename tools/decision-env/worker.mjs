// 判断環境の子スレッド（WP-1B B1、B2）。試合を playMatch で回し、判断の点で親の返事を待つ。
// B2: 番の行動（action）は、対象まで展開した候補を出し、親が選んだ候補の手をエンジンへ流し込む（cpuRunTurn の口）。
// B3: カタログ効果の選択（effect-candidates.mjs の種別）は、候補を出し、親が選んだ候補をエンジンへ返す（各判断の点の口）。
// B4: 準備・繰り上げ・サイドの位置・ベンチ上限の超過・にげるコストの支払いも、同じ形で外に出す（effect-candidates.mjs の SETUP_KO_KINDS）。
// ほかの種別は、まだ影の記録（エンジンは教師の選択で進む）。
import { workerData } from "node:worker_threads";
import { loadSources } from "../selfplay/engine-host.mjs";
import { playMatch, StopMatch } from "../selfplay/match.mjs";
import { childChannel } from "./bridge.mjs";
import { stateFingerprint } from "./fingerprint.mjs";
import { LoopDetector } from "./loop-detector.mjs";
import { toDecision } from "./shadow.mjs";
import { EntityIds, buildActionCandidates, teacherCandidateId, expectationOf } from "./action-candidates.mjs";
import { buildEffectDecision, isPortedEffect, B5_CARDS } from "./effect-candidates.mjs";
import { legacyReached } from "./kinds.mjs";
import { attachBadMoveProbe } from "../ml/bad-moves.mjs";
import { Tracker, buildObservation, attachTracker } from "./observation.mjs";

const ch = childChannel(workerData.buffers);
const loaded = loadSources(workerData.root);

function bump(o, k, n = 1) { o[k] = (o[k] || 0) + n; }

function runOne(job) {
  const detector = new LoopDetector(job.loopLimits || {});
  const tally = {}; // 種別（と小区分）ごとの数
  const notes = {}, virtual = {}, sources = {}, actionMoves = {};
  let seq = 0, aborted = false;
  let tapInfo = { seq: null, auto: true }; // いまの判断の番号（外に出さなかったら null）。罰の対応付け用（WP2-TRAIN-5）
  let altRets = null; // 同じ盤面の比較: 親が判定だけを頼んだ候補 [{ id, ret }]。試合には流し込まない
  const ents = new EntityIds();
  const act = { dropped: {}, filled: {}, teacherRejected: 0, teacherRejectedBy: {}, injected: 0, injectedDiffers: 0, injectedRejected: 0, checked: 0, substitutions: [], candidates: 0, maxCandidates: 0 };
  let expect = null; // 流し込んだ手の、実行の後に確かめること
  // B3: 効果の選択の記録
  const eff = { reached: {}, presented: {}, asked: {}, auto: {}, injectedDiffers: {}, byCard: {}, checked: 0, substitutions: [], restoreDiffers: 0, maxCandidates: 0,
    shuffle: { searches: 0, searchesWithPick: 0, shuffled: 0, bypass: [], deckChangedNoShuffle: 0 } };
  let effExpect = []; // 後で盤面で確かめること（promote, handCost, mightyChange）
  let curCtx = null; // 判断待ちの効果の ctx（状態の指紋に効果の手順の位置を入れるため）
  const order = job.effectOrder || "stable"; // 効果の選択の候補の作り方。既定は定義ID と重複数の安定順。"compat" はエンジンの並びのまま1枚ずつ
  const row = (key) => tally[key] || (tally[key] = { reached: 0, presented: 0, single: 0, empty: 0, hiddenPositions: 0, teacherIllegal: 0 });
  // B6: 観測（allowlist）と決定的トラッカー。外に出す判断には、判断する側から見た観測を付ける
  const mode = job.observationMode || "opponentUnknown";
  const tracker = new Tracker({ you: job.decks.you.cards, cpu: job.decks.cpu.cards });
  const observed = {}; // 種別ごとの、観測を付けて外に出した数（C3）
  const obsFor = (win, actor, kindKey) => {
    if (job.noObservation) return null; // 試験用（観測を作らなくても試合が同じことの対照）
    bump(observed, kindKey);
    return buildObservation(win, actor, tracker, null, { mode, oppDeckList: mode === "opponentKnown" ? job.decks[actor === "you" ? "cpu" : "you"].cards.map((c) => ({ name: win.normalizeCardName ? win.normalizeCardName(c.name) : c.name, count: c.count || 1 })) : null });
  };
  let trackSeen = () => {}; // attachTracker が返す（onEngine で）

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
    if (rec.kind === "evolveTarget") { tapInfo = { seq: null, auto: true }; bump(notes, "evolveWithoutTarget"); return; } // 対象のない進化（流し込んだ手には必ず相手がある）
    trackSeen(rec);
    const seq0 = seq;
    tapInfo = { seq: null, auto: true };
    try { return decide(win, rec); }
    finally { if (seq !== seq0) tapInfo = { seq, auto: false, ...(altRets ? { alts: altRets } : {}) }; altRets = null; }
  };

  function decide(win, rec) {
    if (effExpect.length) checkEffExpect(win);
    if (rec.kind === "action") return actionTap(win, rec);
    // job.shadowKinds: 口を付けた種別でも、影の記録として扱う（B1 の影の記録の試験のため。普通の実行では無い）
    if (isPortedEffect(rec) && !(job.shadowKinds && job.shadowKinds.includes(rec.kind))) return effectTap(win, rec);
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
    const present = !d.autoResolvedReason && job.present !== false && (!job.presentSide || job.presentSide === d.actor);
    const fp = stateFingerprint(win, { full: present });
    const stop = detector.onDecision(fp, d.kind + ":" + d.teacherChoice.join(","));
    if (stop) throw new StopMatch("loopDetected", stop.reason + ": " + stop.detail);
    if (!present) return;
    r.presented++;
    seq++;
    let reply = ch.request({ type: "decision", d: { ...d, workerSeq: seq, fp, turn: win.S ? win.S.turn : null, observation: obsFor(win, d.actor, kindKey) } });
    while (reply.cmd === "fingerprint") {
      reply = ch.request({ type: "fingerprint", fp: stateFingerprint(win, { full: true }), logLen: (win.logLines || []).length, rng: win._rngState });
    }
    if (reply.cmd === "abort") { aborted = true; throw new StopMatch("aborted", "親が試合を止めた"); }
    if (reply.cmd !== "continue") throw new Error("判断環境: 想定外の返事 " + reply.cmd);
    // B1 は影の記録なので、エンジンは教師（今の CPU）の選択のまま続ける。外の選択を流し込む口は B2 以降
  }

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
    const present = candidates.length >= 2 && job.present !== false && (!job.presentSide || job.presentSide === actor);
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
    let reply = ch.request({ type: "decision", d: { ...d, workerSeq: seq, fp, turn: win.S ? win.S.turn : null, observation: obsFor(win, actor, "action") } });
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
    if (reply.alts) altRets = reply.alts.map((id) => { const c = candidates.find((x) => x.candidateId === id); if (!c) throw new Error("判断環境: 比べる候補が無い " + id); return { id, ret: { override: true, move: c.move ? win.JSON.parse(JSON.stringify(c.move)) : null } }; });
    expect = cand.move ? { ...expectationOf(win, actor, cand), seq } : null;
    if (!cand.move) expect = null; // 番の終わり: cpuRunTurn は手を実行せずに番を終える
    // エンジンの世界の物にして渡す（手の中身は数と文字列だけ）
    return { override: true, move: cand.move ? win.JSON.parse(JSON.stringify(cand.move)) : null };
  }

  // 効果の選択（B3）。返り値をエンジンの判断の点が使う（requestSelection の values、ほかは value）
  function effectTap(win, rec) {
    if (rec.kind === "prizePosition") rec.known = prizeKnowledge(win, rec.actor); // 中身が正当に分かる位置（今のエンジンでは常に空）
    const d = buildEffectDecision(win, rec, ents, { order });
    const kindKey = d.kind + (d.subtype ? ":" + d.subtype : "");
    bump(eff.reached, kindKey);
    const r = row(kindKey);
    r.reached++;
    // B5 で移したカードは、カードごと・種別ごとにも数える（"カード名|種別|reached/presented/asked/auto:理由/differs"）
    const b5Card = B5_CARDS.find((n) => n === (rec.cardName || (rec.ctx && rec.ctx.actionName)));
    const b5 = (k) => { if (b5Card) bump(eff.byCard, b5Card + "|" + kindKey + "|" + k); };
    b5("reached");
    if (d.autoResolvedReason) b5("auto:" + d.autoResolvedReason);
    if (d.source && d.source.actionName) bump(sources[d.kind] || (sources[d.kind] = {}), d.source.actionName);
    if (d.effectOwner && d.actor && d.effectOwner !== d.actor) bump(notes, "effectOwnerDiffers");
    if (d.kind === "search") watchSearch(win, rec);
    if (d.autoResolvedReason) {
      r[d.autoResolvedReason] = (r[d.autoResolvedReason] || 0) + 1;
      bump(eff.auto, kindKey + ":" + d.autoResolvedReason);
      if (d.autoResolvedReason === "teacherIllegal") bump(notes, "chosenNotInCandidates:" + d.kind);
      const stop = detector.onDecision(stateFingerprint(win, { full: false, ctx: rec.ctx }), kindKey + ":" + d.teacherChoice.join(","));
      if (stop) throw new StopMatch("loopDetected", stop.reason + ": " + stop.detail);
      return undefined; // 外に出さない: 教師の選択のまま
    }
    if (job.present === false || (job.presentSide && job.presentSide !== d.actor)) { r.presented++; return undefined; } // presentSide: その側の判断だけ外に出す（WP2-DIAG-3。もう片方は教師のまま進む）
    r.presented++; bump(eff.presented, kindKey); b5("presented");
    eff.maxCandidates = Math.max(eff.maxCandidates, d.candidates.length);
    seq++;
    curCtx = rec.ctx || null;
    const fp = stateFingerprint(win, { full: true, ctx: curCtx });
    const msg = {
      kind: d.kind, tapKind: rec.kind, subtype: d.subtype, actor: d.actor, effectOwner: d.effectOwner, source: d.source, effectContext: d.effectContext,
      candidates: d.candidates, selectionConstraints: d.selectionConstraints, teacherChoice: d.teacherChoice, autoResolvedReason: null, ported: true,
      extra: { order },
    };
    let reply = ch.request({ type: "decision", d: { ...msg, workerSeq: seq, fp, turn: win.S ? win.S.turn : null, observation: obsFor(win, d.actor, kindKey) } });
    while (reply.cmd === "fingerprint") {
      reply = ch.request({ type: "fingerprint", fp: stateFingerprint(win, { full: true, ctx: curCtx }), logLen: (win.logLines || []).length, rng: win._rngState });
    }
    curCtx = null;
    if (reply.cmd === "abort") { aborted = true; throw new StopMatch("aborted", "親が試合を止めた"); }
    if (reply.cmd !== "continue") throw new Error("判断環境: 想定外の返事 " + reply.cmd);
    const picks = (reply.pick || []).filter((x) => x !== "STOP");
    const stop = detector.onDecision(fp, kindKey + ":" + picks.join(","));
    if (stop) throw new StopMatch("loopDetected", stop.reason + ": " + stop.detail);
    bump(eff.asked, kindKey); b5("asked");
    if (picks.join(",") !== d.teacherChoice.join(",")) { bump(eff.injectedDiffers, kindKey); b5("differs"); }
    const vals = d.restore(picks);
    // 教師と同じ候補ID なのに、戻した物が教師の物と違う（同じ定義の別のカード）。互換モードでは起きないはず
    if (picks.join(",") === d.teacherChoice.join(",") && vals.some((v, i) => v !== d.teacherValues[i])) eff.restoreDiffers++;
    const ret = d.toEngine(picks);
    if (reply.alts) altRets = reply.alts.map((id) => ({ id, ret: d.toEngine([id]) }));
    // 照合（仕様書 第2.6節）。requestSelection の種別は、エンジンが onPick に渡した物を確かめる
    if (rec.spec) {
      const sp = rec.spec, orig = sp.onPick, wseq = seq;
      sp.onPick = function (sel) {
        eff.checked++;
        const got = d.idsOfValues(sel);
        if (got.join(",") !== picks.join(",")) eff.substitutions.push({ workerSeq: wseq, turn: win.S.turn, kind: kindKey, expected: picks, executed: got, why: "エンジンが選んだ物と違う物を実行した" });
        return orig.apply(this, arguments);
      };
    } else if (d.kind === "promote" || d.kind === "setupActive") {
      const want = d.kind === "promote" ? win.S[d.actor].bench[ret.value] : null, card = d.kind === "setupActive" ? ret.value : null;
      if (d.kind === "setupActive") effExpect.push({ S: win.S, seq, kind: kindKey, expected: picks, check: (w) => (w.S[d.actor].active && w.S[d.actor].active.name === card.name && w.S[d.actor].hand.indexOf(card) < 0 ? null : "選んだたねポケモンがバトル場に出ていない") });
      else effExpect.push({ S: win.S, seq, kind: kindKey, expected: picks, check: (w) => (w.S[d.actor].active === want ? null : "選んだポケモンがバトル場に出ていない") });
    } else if (d.kind === "extraDraw") {
      const who = d.actor, n0 = win.S[who].hand.length, n = ret.value;
      effExpect.push({ S: win.S, seq, kind: kindKey, expected: picks, check: (w) => (w.S[who].hand.length === n0 + n ? null : "選んだ枚数だけ引いていない") });
    } else if (d.kind === "firstPlayer") {
      const want = ret.value;
      effExpect.push({ S: win.S, seq, kind: kindKey, expected: picks, check: (w) => (w.S.firstPlayer === want ? null : "選んだ側が先攻になっていない") });
    } else if (d.kind === "setupBench") {
      const cards = Array.from(ret.values), names = cards.map((c) => c.name);
      effExpect.push({ S: win.S, seq, kind: kindKey, expected: picks, check: (w) => { const b = w.S[d.actor].bench.map((p) => p.name); return b.length === names.length && b.every((n, i) => n === names[i]) && cards.every((c) => w.S[d.actor].hand.indexOf(c) < 0) ? null : "選んだポケモンがその順でベンチに出ていない"; } });
    } else if (d.kind === "benchOverflow") {
      const pokes = Array.from(ret.values);
      effExpect.push({ S: win.S, seq, kind: kindKey, expected: picks, check: (w) => (pokes.every((p) => w.S[d.actor].bench.indexOf(p) < 0) ? null : "選んだポケモンがトラッシュされていない") });
    } else if (d.kind === "retreatPayment") {
      const recs = Array.from(ret.values), poke = rec.poke, n0 = poke.energies.length; // rec.cands は poke.energies そのもの（後で減る）
      effExpect.push({ S: win.S, seq, kind: kindKey, expected: picks, check: () => (recs.every((r) => poke.energies.indexOf(r) < 0) && poke.energies.length === n0 - recs.length ? null : "選んだエネルギーがトラッシュされていない") });
    } else if (d.kind === "prizePosition") {
      const cards = Array.from(ret.values).map((i) => win.S[d.actor].prizes[i]);
      effExpect.push({ S: win.S, seq, kind: kindKey, expected: picks, check: (w) => (cards.every((c) => w.S[d.actor].prizes.indexOf(c) < 0) ? null : "選んだ位置のサイドを取っていない") });
    } else if (d.kind === "handCost") {
      const cards = Array.from(ret.values).map((i) => win.S[d.actor].hand[i]);
      effExpect.push({ S: win.S, seq, kind: kindKey, expected: picks, check: (w) => (cards.every((c) => w.S[d.actor].trash.indexOf(c) >= 0) ? null : "選んだ手札がトラッシュにない") });
    } else {
      eff.checked++; // chooseNumber・optional・mightyChange: エンジンは返した値をそのまま使う（その場で確かめる物がない）
    }
    return ret;
  }
  function checkEffExpect(win) {
    for (const e of effExpect) {
      eff.checked++;
      let why = e.check(win);
      // 選んだすぐ後に試合が決着のつけ直し（タイブレーク）へ入ると、盤面が新しい物に替わっている。その判断をした盤面のほうで確かめる
      if (why && e.S !== win.S && !e.check({ S: e.S })) { why = null; eff.checkedOnPrevBoard = (eff.checkedOnPrevBoard || 0) + 1; }
      if (why) eff.substitutions.push({ workerSeq: e.seq, turn: win.S.turn, kind: e.kind, expected: e.expected, why });
    }
    effExpect = [];
  }
  // シャッフルを通らない経路の確認（段階計画 第3節の B3 の必須確認）。サーチの判断の後、その効果が終わるまでに
  // サーチした側の山札がシャッフルされたかを見る。効果の終わりは ctx.onDone（catAdvance が最後に呼ぶ）で知る
  function watchSearch(win, rec) {
    const ctx = rec.ctx;
    if (!ctx || ctx.__shuffleWatch) return;
    const deck = win.S[ctx.actorKey].deck;
    const before = deck.slice();
    const w = { deck, shuffled: false, actionName: ctx.actionName, actionId: ctx.actionId, turn: win.S.turn };
    ctx.__shuffleWatch = w;
    eff.shuffle.searches++;
    watchers.push(w);
    const od = ctx.onDone;
    ctx.onDone = function () {
      const i = watchers.indexOf(w); if (i >= 0) watchers.splice(i, 1);
      const now = win.S[ctx.actorKey].deck;
      const changed = now.length !== before.length || now.some((c, k) => c !== before[k]);
      if (w.shuffled) eff.shuffle.shuffled++;
      else {
        eff.shuffle.bypass.push({ actionName: w.actionName, actionId: w.actionId, turn: w.turn, deckChanged: changed });
        if (changed) eff.shuffle.deckChangedNoShuffle++;
      }
      if (od) return od.apply(this, arguments);
    };
  }
  const watchers = [];
  // サイドの中身が正当に分かる位置（仕様書 第2.4節「サイドの位置」）。今のカタログには、サイドを表にしたり、
  // 位置を記録したりする効果が無い（サーチで分かるのは、サイドにある物の名前と枚数だけで、位置は分からない）。
  // そのため常に空で、サイドの位置は判断にならない（候補が「分からない位置」の1つにまとまり、single で自動）。
  // 位置が分かる効果が入ったら、ここでその記録を読む（job.prizeKnowledgeAll は試験用）
  function prizeKnowledge(win, taker) {
    if (job.prizeKnowledgeAll) return win.S[taker].prizes.map((c, pos) => ({ pos, name: c.name })); // 試験用: すべての位置が分かるとみなす
    return [];
  }

  let probe = null; // 悪い手の分類（WP2-DIAG-3。job.badMoves があるときだけ。記録だけで、選択は変えない）
  const out = playMatch({
    ...job,
    loaded,
    onEngine(win) {
      win.__decisionTap = makeTap(win);
      // シャッフルの呼び出しを見る（読むだけ。並べ替えはそのまま元の関数がする）
      // B6: ログの1行ごと・シャッフルごとにトラッカーを更新する（読むだけ）
      const watch = (arr) => { for (const w of watchers) if (arr === w.deck) w.shuffled = true; };
      if (job.noObservation) { // 観測もトラッカーも作らない（試験と速度の計測の対照）。シャッフルの見張りだけ
        const sh = win.shuffle;
        if (typeof sh === "function") win.shuffle = function (arr) { watch(arr); return sh.apply(this, arguments); };
      } else trackSeen = attachTracker(win, tracker, { onShuffle: watch });
      if (job.badMoves) probe = attachBadMoveProbe(win, { decks: job.decks, details: job.badMoves === true ? null : job.badMoves, tapInfo: job.badMoveSeq ? () => tapInfo : null });
    },
    onPump(win) {
      const stop = detector.onPump(stateFingerprint(win, { full: false }), win.S ? win.S.turn : null);
      if (stop) throw new StopMatch("loopDetected", stop.reason + ": " + stop.detail);
    },
  });
  // 旧トレーナー処理（L-01〜L-05）に入ったら、その試合は失敗にする（仕様書 第1.4節。WP-1B B5 で L-01〜L-04 を
  // カタログへ移したので、どれも通常は到達しない）。対戦はそのまま最後まで進めてあるので、結果の記録だけを変える
  const legacyHit = legacyReached(out.legacyTrainer);
  if (legacyHit.length && out.status === "ok") { out.status = "failed"; out.failure = { reason: "legacyTrainerReached", detail: legacyHit.join(",") }; }
  return {
    out: {
      matchId: out.matchId, seed: out.seed, status: out.status, failure: out.failure || null, winner: out.winner, primary: out.primary,
      turns: out.turns, actions: out.actions, timerCalls: out.timerCalls, ms: out.ms, logHash: out.logHash, logHashNorm: out.logHashNorm,
      legacyTrainer: out.legacyTrainer || {},
      // WP-2 記録器: 終わり方の全部と、区切り（タイブレーク）ごとの先攻・サイドを取った記録（結果だけ。試合には影響しない）
      reasons: out.reasons || [], tiebreaks: out.tiebreaks || 0,
      segments: (out.segments || []).map((g) => ({ index: g.index, matchPhase: g.matchPhase, firstPlayer: g.firstPlayer ?? null, turns: g.turns, prizeLog: g.prizeLog || [] })),
    },
    tally, notes, virtual, sources, actionMoves, presented: seq, act, eff,
    obs: { mode, observed, tracker: tracker.stats },
    ...(probe ? { badMoves: probe.result() } : {}),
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
