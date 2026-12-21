import { buildActionCandidates, EntityIds } from "../decision-env/action-candidates.mjs";
import { buildEffectDecision, isPortedEffect } from "../decision-env/effect-candidates.mjs";
import { Tracker, attachTracker, buildObservation } from "../decision-env/observation-core.mjs";
import { selectionStage, selectionDone } from "../decision-env/selection.mjs";
import { encodeDecision } from "./features.mjs";
import { decodeModel, scoreCandidates, pickIndex } from "./model.mjs";

export function unpack({ weights, vocab }) {
  const V = { hash: vocab.hash };
  for (const key of ["defIndex", "nameIndex", "actIndex"]) V[key] = new Map(vocab[key]);
  const M = decodeModel(weights, V);
  return { M, V };
}

let cached;
export async function loadOpponent() {
  if (!cached) {
    const response = await fetch(new URL("./v2b.json", import.meta.url));
    if (!response.ok) throw new Error("HTTP " + response.status);
    cached = unpack(await response.json());
  }
  const { M, V } = cached;
  return (win, deck) => installOpponent(win, deck, d => scoreCandidates(M, encodeDecision(d, V)));
}

// 行動本体・教師の手・エンジンの参照は特徴量に渡さない。
function actionDecision(win, rec, ids) {
  const { candidates } = buildActionCandidates(win, rec.actor, rec.legal, ids);
  return {
    actor: rec.actor, effectOwner: rec.actor, kind: "action", subtype: null,
    candidates: candidates.map(({ candidateId, kind, payload }) => ({ candidateId, kind, payload })),
    selectionConstraints: { min: 1, max: 1, exact: true, distinct: true, ordered: false, allowStop: false, allowDecline: false },
    toEngine([id]) {
      const { move } = candidates.find(c => c.candidateId === id);
      return { override: true, move: move ? win.JSON.parse(JSON.stringify(move)) : null };
    },
  };
}

export function installOpponent(win, deck, score) {
  const { shuffle, addLog, __decisionTap } = win;
  let tracker, seen, ids;
  function dispose() {
    Object.assign(win, { shuffle, addLog, __decisionTap });
  }
  function reset() {
    // Undo ではカード参照が全て変わる。取り消したサーチ等の記憶も破棄する。
    dispose();
    tracker = new Tracker({ cpu: deck, you: [] });
    ids = new EntityIds();
    seen = attachTracker(win, tracker);
    win.__decisionTap = tap;
  }
  function fallback(kind) {
    // override を返さなければエンジンが既に選んだルールCPUの手を使う。
    addLog("sys", "モデル（版2b）→ ルールCPU（今回の判断：" + kind + "）");
  }
  function tap(rec) {
    if (!Tracker.ready(win.S) || win.S.verify || win.mode !== "cpu" || rec.actor !== "cpu") return;
    if (rec.kind === "note" || rec.kind === "actionApplied") return;
    try {
      seen(rec);
      if (rec.kind === "action" && rec.attempt > 1) return fallback("行動の再選択");
      if (rec.kind !== "action" && !isPortedEffect(rec)) return fallback(rec.kind);
      const w = rec.kind === "action" ? actionDecision(win, rec, ids) : buildEffectDecision(win, rec, ids);
      if ((!w.candidates.length && !w.autoResolvedReason) || w.autoResolvedReason === "teacherIllegal") return fallback(w.kind);
      if (w.autoResolvedReason || (w.kind === "action" && w.candidates.length === 1)) return;
      w.observation = buildObservation(win, "cpu", tracker);
      const selected = [];
      do {
        const d = selectionStage(w, selected);
        const scores = score(d);
        const i = pickIndex(scores);
        if (!d.legalMask[i] || !Number.isFinite(scores[i])) return fallback(w.kind);
        const id = d.candidates[i].candidateId;
        if (id === "STOP") break;
        selected.push(id);
      } while (!selectionDone(w, selected));
      return w.toEngine(selected);
    } catch {
      return fallback(rec.kind);
    }
  }
  reset();
  return { reset, dispose };
}
