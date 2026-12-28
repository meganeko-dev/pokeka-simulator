import { buildActionCandidates, EntityIds } from "../decision-env/action-candidates.mjs";
import { buildEffectDecision, isPortedEffect } from "../decision-env/effect-candidates.mjs";
import { Tracker, attachTracker, buildObservation } from "../decision-env/observation-core.mjs";
import { selectionStage, selectionDone } from "../decision-env/selection.mjs";
import { addAliases, encodeDecision, FEATURE_VERSION_2 } from "./features.mjs";
import { buildRules } from "./features2.mjs";
import { decodeModel, scoreCandidates, pickIndex } from "./model.mjs";

/** catalog: アプリの CATALOG_SNAPSHOT。追加の特徴量（版2）を使う重みでだけ要る */
export function unpack({ weights, vocab }, catalog = null) {
  const V = { hash: vocab.hash };
  for (const key of ["defIndex", "nameIndex", "actIndex"]) V[key] = new Map(vocab[key]);
  addAliases(V);
  if (weights.featureVersion === FEATURE_VERSION_2) {
    if (!catalog) throw new Error("版2の特徴量に要るカードデータが無い");
    V.rules = buildRules(catalog);
  }
  const M = decodeModel(weights, V);
  return { M, V };
}

// 画面で選べるモデル。重みは package-browser.mjs が名前ごとの sha256 を確かめて作る。
export const MODELS = {
  "2b": { file: "v2b.json", label: "モデル（版2b）", sha256: "c394911f1f8223f668dd5aa0b6721a0c88c774e2f9070a2598df5fdbb5c8166b" },
  m035: { file: "m035.json", label: "モデル（m035）", sha256: "69804732d7149f9f639445daf38597e8b59cf4a8bf1819b567d4388a061477da" },
  "d005-2": { file: "d005-2.json", label: "モデル（d005-2）", sha256: "b2a7afa1f93af604b67cf73d5c8a556327500c8043f0c03604ae5b5a5df68911" },
};

const cached = new Map();
export async function loadOpponent(name = "2b") {
  const spec = MODELS[name];
  if (!spec) throw new Error("知らないモデル: " + name);
  if (!cached.has(name)) {
    const response = await fetch(new URL("./" + spec.file, import.meta.url));
    if (!response.ok) throw new Error("HTTP " + response.status);
    const pkg = await response.json();
    // モデルの取り違えを防ぐ。
    if (pkg.sourceSha256 !== spec.sha256) throw new Error(spec.label + " の重みが違います");
    cached.set(name, unpack(pkg, globalThis.CATALOG_SNAPSHOT));
  }
  const { M, V } = cached.get(name);
  return (win, deck) => installOpponent(win, deck, d => scoreCandidates(M, encodeDecision(d, V)), spec.label);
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

export function installOpponent(win, deck, score, label = MODELS["2b"].label) {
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
    addLog("sys", label + "→ ルールCPU（今回の判断：" + kind + "）");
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
