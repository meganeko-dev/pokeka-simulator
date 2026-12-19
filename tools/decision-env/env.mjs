// 判断環境（WP-1B B1 の骨格）。仕様書 docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md 第2.1節・第2.5節・第2.6節・第2.8節・第2.9節
//
//   const env = createDecisionEnv({ root });
//   env.start(job);                         // job は playMatch と同じ形（decks, policies, seed, first, lookahead, …）
//   let d = env.advanceUntilDecision();
//   while (!d.terminal) { const r = env.submit(d.decisionId, pick); d = r.ok ? r.next : d; }
//   env.close();
//
// 口を付けた種別（判断の ported が真）は、候補のどれでも受け付けて、その手をエンジンへ流し込む。
//   B2: 番の行動（action）。
//   B3: カタログ効果の選択（search, lookTop, chooseCards, energyUnits, choosePokemon, chooseNumber, chooseOption, optional,
//       handCost, mightyChange, promote の E-16）。同じ定義のカードは重複数付きの候補で、重複数まで選べる。
//   B4: 準備（firstPlayer, extraDraw, setupActive, setupBench）、繰り上げ（promote の attackKO）、サイドの位置（prizePosition）、
//       ベンチ上限の超過（benchOverflow）、にげるコストの支払い（retreatPayment。最小の払い方が2通り以上のときだけ）。
// まだ口のない種別は影の記録で、エンジンは今の CPU（教師）の選択で進む。submit が受け付けるのは教師と同じ選択だけ
// （違えば code 'shadowOnly' で拒否し、何も変えない）。口は B3（効果の選択）、B4（準備・きぜつ）で付ける。
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { sha256 } from "../selfplay/engine-host.mjs";
import { createBridgeBuffers, parentChannel, WorkerDeadError } from "./bridge.mjs";
import { hashOf } from "./observation.mjs";

const WORKER = fileURLToPath(new URL("./worker.mjs", import.meta.url));

export const REJECT_CODES = ["staleDecision", "unknownCandidate", "duplicate", "masked", "constraint", "shadowOnly"];

/** 選んだもの（expected）と実行されたもの（executed）の照合（仕様書 第2.6節）。違えば substitution */
export function reconcile(expected, executed) {
  const a = (expected || []).join(","), b = (executed || []).join(",");
  return a === b ? null : { type: "substitution", expected: expected || [], executed: executed || [] };
}

/**
 * submit の検査（状態を読むだけ。変えない）。通れば null、だめなら {code, reason}
 * cur: 今出している判断（複数選択の途中の段階を含む）
 */
export function checkSubmit(cur, decisionId, pick, { shadow = true } = {}) {
  if (!cur || cur.terminal) return { code: "staleDecision", reason: "今は判断待ちではない" };
  if (decisionId !== cur.decisionId) return { code: "staleDecision", reason: "今の判断の ID ではない（古い判断か、別の試合の判断）" };
  const ix = cur.candidates.findIndex((c) => c.candidateId === pick);
  if (ix < 0) return { code: "unknownCandidate", reason: `候補にない: ${pick}` };
  // 同じ候補は重複数（count。まとめていない候補は1）まで選べる（B3: 同じ定義のカードの重複数付きの候補）
  if (pick !== "STOP" && cur.selectionConstraints.distinct && cur.selectedSoFar.filter((x) => x === pick).length >= (cur.candidates[ix].count || 1)) return { code: "duplicate", reason: `もう選んだ（重複数 ${cur.candidates[ix].count || 1}）: ${pick}` };
  if (cur.legalMask[ix] === false) return { code: "masked", reason: `選べない候補: ${pick}` };
  if (pick !== "STOP" && !extendsCombo(cur.selectionConstraints, cur.selectedSoFar, pick)) return { code: "constraint", reason: `どの払い方にも続かない: ${pick}` };
  if (pick === "STOP") {
    const sc = cur.selectionConstraints, n = cur.selectedSoFar.length;
    if (n < sc.min) return { code: "constraint", reason: `${sc.min} 個以上選ぶ前に STOP した` };
    if (sc.exact && n !== sc.max) return { code: "constraint", reason: `ちょうど ${sc.max} 個選ぶ判断で STOP した` };
    if (sc.unitsNeed != null && n > 0 && unitsOf(cur, cur.selectedSoFar) < sc.unitsNeed) return { code: "constraint", reason: `エネルギーが ${sc.unitsNeed} 個ぶんに足りないうちに STOP した` };
  }
  if (shadow && pick !== cur.teacherPick) return { code: "shadowOnly", reason: "B1 は影の記録だけなので、教師と同じ選択しか受け付けない" };
  return null;
}

/** 多重集合 a が b に含まれるか（候補ID の列） */
function subMulti(a, b) {
  const m = new Map(); for (const x of b) m.set(x, (m.get(x) || 0) + 1);
  for (const x of a) { const k = m.get(x) || 0; if (!k) return false; m.set(x, k - 1); }
  return true;
}
/** 決まった組み合わせ（combos。にげるコストの最小の払い方、B4）の中で、selected に続けて pick を選べるか */
export function extendsCombo(sc, selected, pick) {
  if (!sc.combos) return true;
  const want = selected.concat([pick]);
  return sc.combos.some((c) => subMulti(want, c));
}

/** 選んだ候補のエネルギーの個数の合計（energyUnits。payload.units、無ければ1） */
function unitsOf(d, ids) {
  return ids.reduce((a, id) => { const c = d.candidates.find((x) => x.candidateId === id); return a + ((c && c.payload && c.payload.units) || 1); }, 0);
}
/** 複数選択の判断が、選んだもの selected で終わるか（STOP を待たずに決まる） */
export function selectionDone(w, selected) {
  const sc = w.selectionConstraints;
  if (sc.combos) return sc.combos.some((c) => c.length === selected.length && subMulti(selected, c)); // 最小の払い方のどれかに一致した
  if (sc.max <= 1 && selected.length >= 1) return true;
  if (selected.length >= sc.max) return true;
  const total = w.candidates.reduce((a, c) => a + (c.count || 1), 0);
  if (selected.length >= total) return true;
  if (sc.unitsNeed != null && unitsOf(w, selected) >= sc.unitsNeed) return true; // 必要な個数ぶん選んだ
  return false;
}

export function createDecisionEnv({ root, timeoutMs = 120000, bridgeBytes } = {}) {
  const buffers = createBridgeBuffers(bridgeBytes ? { bytes: bridgeBytes } : {});
  const worker = new Worker(WORKER, { workerData: { root, buffers } });
  const ch = parentChannel(buffers, { timeoutMs });
  let workerError = null;
  worker.on("error", (e) => { workerError = e; });
  let ready;
  try { ready = ch.receive(); }
  catch (e) { worker.terminate(); throw e; }
  if (ready.type !== "ready") { worker.terminate(); throw new Error("判断環境: 子スレッドが準備できなかった"); }

  let job = null, pending = null, cur = null, seq = 0, result = null, records = [], substitutions = 0, closed = false, dead = null;

  // 子スレッドが止まった（例外、終了、時間切れ）: 子を片付けて、打ち切りの終わりを返す。この環境はもう使えない
  function onDead(e) {
    dead = e.message;
    pending = null;
    worker.terminate();
    cur = { terminal: true, truncated: true, reason: "workerDead", detail: e.message, winner: null, result: null };
    if (records.length) Object.assign(records[records.length - 1], { done: true, truncated: true, endReason: "workerDead" });
    return cur;
  }
  function receive() {
    try { return ch.receive(); }
    catch (e) { if (e instanceof WorkerDeadError) return { type: "dead", error: e }; throw e; }
  }

  // 子スレッドの判断 w を、複数選択なら1つずつの段階にして出す（仕様書 第2.8節）
  function stage(w, selected) {
    const sc = w.selectionConstraints;
    const min = sc.exact ? sc.max : sc.min;
    // energyUnits: 必要な個数に足りないうちは STOP を出さない（1つも選ばずにやめる任意の選択を除く。仕様書 第2.8節）
    const unitsShort = sc.unitsNeed != null && selected.length > 0 && unitsOf(w, selected) < sc.unitsNeed;
    const canStop = sc.allowStop && selected.length >= min && !unitsShort;
    // 候補ごとの残りの重複数（B3）。選び切った候補は legalMask を偽にする
    const candidates = w.candidates.map((c) => {
      if (c.count == null) return c;
      const left = c.count - selected.filter((x) => x === c.candidateId).length;
      return { ...c, payload: { ...c.payload, remaining: left } };
    });
    if (canStop) candidates.push({ candidateId: "STOP", kind: "stop", payload: {} });
    const k = selected.length;
    const teacherPick = k < w.teacherChoice.length ? w.teacherChoice[k] : "STOP";
    seq++;
    // B6: 観測（子スレッドが allowlist で作った物）に、この段階の判断の文脈（選択済みを含む）を足す
    const observation = w.observation ? { ...w.observation, decision: {
      kind: w.kind, subtype: w.subtype || null, source: w.source || null, effectContext: w.effectContext || null,
      selectionConstraints: { ...sc }, selectedSoFar: selected.slice(), repeatIndex: (w.effectContext && w.effectContext.repeatIndex) ?? null,
    } } : null;
    const candHash = sha256(JSON.stringify(candidates.map(({ candidateId, kind, payload, count }) => ({ candidateId, kind, payload, count }))));
    return {
      terminal: false,
      decisionId: `${job.matchId}:${seq}:${w.fp.slice(0, 16)}`,
      matchId: job.matchId, seq,
      actor: w.actor, effectOwner: w.effectOwner, kind: w.kind, subtype: w.subtype,
      source: w.source, effectContext: w.effectContext,
      observation, observationHash: observation ? hashOf(observation) : null, candidatesHash: candHash,
      observationMode: w.observation ? w.observation.mode : null,
      candidates,
      selectionConstraints: { ...sc },
      selectedSoFar: selected.slice(),
      remaining: { min: Math.max(0, min - selected.length), max: Math.max(0, sc.max - selected.length), canStop }, // 残りの最小・最大（仕様書 第2.8節）
      legalMask: candidates.map((c) => c.candidateId === "STOP" || ((c.count == null || c.payload.remaining > 0) && extendsCombo(sc, selected, c.candidateId))),
      teacherChoice: w.teacherChoice.slice(),
      teacherPick,
      ported: !!w.ported,
      turn: w.turn,
      extra: w.extra,
    };
  }

  function pull() {
    const msg = receive();
    if (msg.type === "dead") return onDead(workerError ? new Error(msg.error.message + ": " + workerError.message) : msg.error);
    if (msg.type === "decision") {
      pending = msg.d;
      cur = stage(pending, []);
      return cur;
    }
    if (msg.type === "end") {
      if (msg.error) throw new Error("判断環境の子スレッドで例外: " + msg.error);
      result = msg;
      pending = null;
      // 口を付けた種別の照合（子スレッドが実行の後に盤面で確かめたもの）を、記録に戻す
      for (const s of [...((msg.act && msg.act.substitutions) || []), ...((msg.eff && msg.eff.substitutions) || [])]) {
        substitutions++;
        const rec = records.find((r) => r.workerSeq === s.workerSeq);
        if (rec) rec.substitution = { type: "substitution", expected: s.expected, why: s.why };
      }
      const o = msg.out;
      cur = { terminal: true, truncated: o.status !== "ok", reason: o.failure ? o.failure.reason : (o.primary || null), detail: o.failure ? o.failure.detail : null, winner: o.winner, result: msg };
      if (records.length) Object.assign(records[records.length - 1], { done: true, truncated: cur.truncated, endReason: cur.reason });
      return cur;
    }
    throw new Error("判断環境: 想定外の知らせ " + msg.type);
  }

  const env = {
    ready,
    start(j) {
      if (dead) throw new Error("判断環境: 子スレッドが止まったので使えない（" + dead + "）");
      if (closed) throw new Error("判断環境: close 済み");
      if (pending) throw new Error("前の試合が終わっていない（abort してから start する）");
      job = j; seq = 0; records = []; substitutions = 0; result = null; cur = null;
      ch.reply({ cmd: "start", job: j });
      return env;
    },
    /** 次の判断まで進める。今出している判断があれば、それをそのまま返す（進めない） */
    advanceUntilDecision() {
      if (cur) return cur;
      return pull();
    },
    submit(decisionId, pick) {
      const bad = checkSubmit(cur, decisionId, pick, { shadow: !(pending && pending.ported) });
      if (bad) return { ok: false, ...bad };
      const w = pending;
      const selected = cur.selectedSoFar.concat(pick === "STOP" ? [] : [pick]);
      const sc = w.selectionConstraints;
      const done = pick === "STOP" || selectionDone(w, selected);
      if (!done) { cur = stage(w, selected); return { ok: true, next: cur }; }
      // 1つの判断が決まった: 照合し、記録を残し、エンジンを続ける
      // 影の記録の種別は、実行されるのは教師の選択（executed）。口を付けた種別は、子スレッドが実行の後に盤面で照合する（終わりに数える）
      const sub = w.ported ? null : reconcile(selected, w.teacherChoice);
      if (sub) substitutions++;
      records.push({
        decisionId, seq: cur.seq, kind: w.kind, subtype: w.subtype, actor: w.actor,
        legalMask: cur.legalMask, chosen: selected, logProb: null, value: null, reward: 0,
        done: false, truncated: false, endReason: null, overriddenBySafety: false, safetyReason: null,
        teacherChoice: w.teacherChoice, autoResolvedReason: null, observationHash: cur.observationHash, observationMode: cur.observationMode,
        candidatesHash: sha256(JSON.stringify(w.candidates)), substitution: sub, workerSeq: w.workerSeq, ported: !!w.ported,
      });
      cur = null; pending = null;
      ch.reply({ cmd: "continue", pick: selected });
      return { ok: true, next: pull() };
    },
    /** 判断待ちのときの状態の指紋。盤面・乱数・ログ（子スレッド）と、判断の列（この側）を合わせる */
    stateFingerprint() {
      if (!pending) throw new Error("判断待ちのときだけ取れる");
      ch.reply({ cmd: "fingerprint" });
      const m = receive();
      if (m.type === "dead") { onDead(m.error); throw new Error("判断環境: 指紋を取る前に子スレッドが止まった"); }
      if (m.type !== "fingerprint") throw new Error("判断環境: 指紋の返事ではない " + m.type);
      const decisions = sha256(JSON.stringify({ seq, selected: cur && cur.selectedSoFar, records: records.map((r) => [r.seq, r.chosen]) }));
      return { engine: m.fp, logLen: m.logLen, rng: m.rng, decisions, seq, all: sha256(m.fp + "|" + decisions) };
    },
    abort() {
      if (!pending) return;
      ch.reply({ cmd: "abort" });
      pending = null; cur = null;
      return pull();
    },
    get records() { return records; },
    get substitutions() { return substitutions; },
    /** 受け渡しの大きさ（子からの知らせの数、最大と合計のバイト数）。B7 の計測用 */
    get bridgeStats() { return { ...ch.stats, bufferBytes: buffers.dataSab.byteLength }; },
    get result() { return result; },
    get dead() { return dead; },
    close() {
      if (closed) return;
      closed = true;
      if (!dead) {
        if (pending) { try { env.abort(); } catch {} }
        try { ch.reply({ cmd: "exit" }); } catch {}
      }
      worker.terminate();
    },
  };
  return env;
}
