// 影の記録（WP-1B B1）: エンジンの判断の点（window.__decisionTap）で、今の CPU が選んだものを
// 判断の形（仕様書 第2.2節）にして記録する。判断の口ではないので、選ぶものは変えられない。
// ここでは盤面・乱数・ログを一切変えない（読むだけ）。
//
// 候補ID は B1 では仮のもので、エンジンが作った候補の並びの番号（c0, c1, …）にする。
// 山札のサーチの候補の並びは山札の並びに依ることがあるので、学習には使えない。安定順（定義ID と重複数）は B3 で入れる。
// 観測（observation）は B6 で allowlist から作る。B1 では null。

const HIDDEN_KEYS = new Set(["legal", "reason", "auto", "target", "benchIndex", "label"]);

/** 番の行動の手の要約（対象を除く）。影の記録の数え方のためだけに使う */
export function moveSig(m) {
  if (!m) return null;
  const o = {};
  for (const k of Object.keys(m).sort()) if (!HIDDEN_KEYS.has(k) && typeof m[k] !== "object") o[k] = m[k];
  return JSON.stringify(o);
}

/** 選んだ手が legalMoves の手と同じか。選んだ手の項目（対象を除く）がすべて同じなら同じとみなす。
    legalMoves の手には、にげるコスト（catalogRetreatCost）のような説明の項目が付いていることがあるため。
    これは影の記録（B1）の突き合わせで、対象を見ない。外の選択の同一性の判定には使わない（B1 レビュー必須修正3）。
    B2 では、手貼り・進化・にげる先を対象まで展開した候補にし、同じ種類・同じ名前でも対象の個体が違えば別の候補にする */
export function sameMove(chosen, legal) {
  for (const k of Object.keys(chosen)) {
    if (HIDDEN_KEYS.has(k) || typeof chosen[k] === "object") continue;
    if (chosen[k] !== legal[k]) return false;
  }
  return true;
}

function nameOf(x) {
  if (x == null) return null;
  if (typeof x !== "object") return String(x);
  if (x.p && x.p.name) return x.p.name; // evolveTargets の {zone, idx, p}
  return x.name || x.label || null;
}

/** 選んだ数の組み合わせの数（名前の多重集合で数える）。2通り以上かだけ分かればよいので、3で打ち切る */
function distinctNameCombos(names, k) {
  const seen = new Set();
  const rec = (start, acc) => {
    if (seen.size >= 3) return;
    if (acc.length === k) { seen.add(acc.slice().sort().join("|")); return; }
    for (let i = start; i < names.length; i++) { acc.push(names[i]); rec(i + 1, acc); acc.pop(); }
  };
  rec(0, []);
  return seen.size;
}

function sourceOf(ctx) {
  if (!ctx) return null;
  return { actionId: ctx.actionId || null, actionName: ctx.actionName || null };
}

/**
 * 生の記録（エンジンが渡すもの）を判断の形にする。
 * 返り値: { kind, tapKind, actor, effectOwner, source, effectContext, candidates, selectionConstraints, teacherChoice,
 *          autoResolvedReason, subtype, extra }
 * autoResolvedReason が null でないものは外に出さない（記録だけ）。
 */
export function toDecision(rec) {
  const kind = rec.kind;
  let cands = [], min = 1, max = 1, exact = true, ordered = false, distinct = true, chosen = [], subtype = rec.subtype || null;
  const extra = {};
  const C = (i, k, payload) => ({ candidateId: "c" + i, kind: k, payload });
  switch (kind) {
    case "action": {
      const L = (rec.legal || []).filter((m) => m.legal);
      cands = L.map((m, i) => C(i, m.type, { type: m.type, cardName: m.cardName || null }));
      if (rec.chosen) {
        const i = L.findIndex((m) => sameMove(rec.chosen, m));
        chosen = i >= 0 ? [i] : [];
        if (i < 0) extra.chosenNotInLegal = rec.chosen.type;
        extra.moveType = rec.chosen.type;
        if (rec.chosen.target) extra.withTarget = true;
        if (rec.chosen.benchIndex != null) extra.withBenchIndex = true;
      } else {
        const i = L.findIndex((m) => m.type === "endTurn");
        chosen = i >= 0 ? [i] : [];
        extra.moveType = "endTurn";
        extra.implicitStop = true; // 段がすべて手を返さなかった（仕様書 第2.7節）
      }
      extra.attempt = rec.attempt;
      break;
    }
    case "evolveTarget": {
      cands = (rec.cands || []).map((t, i) => C(i, "pokemon", { name: nameOf(t), zone: t.zone }));
      chosen = cands.length ? [rec.chosenIdx] : [];
      break;
    }
    case "retreatPayment": {
      const names = (rec.cands || []).map((e) => nameOf(e) || String(e.type || "?"));
      cands = names.map((n, i) => C(i, "energy", { name: n }));
      chosen = (rec.chosen || []).map((r) => rec.cands.indexOf(r)).filter((i) => i >= 0);
      min = max = chosen.length;
      extra.cost = rec.cost;
      extra.ways = distinctNameCombos(names, chosen.length);
      break;
    }
    case "extraDraw": {
      const n = Math.max(0, rec.max | 0);
      cands = Array.from({ length: n + 1 }, (_, i) => C(i, "count", { n: i }));
      chosen = [Math.max(0, Math.min(n, rec.chosenN | 0))];
      break;
    }
    case "setupActive": case "promote": {
      cands = (rec.cands || []).map((c, i) => C(i, "pokemon", { name: nameOf(c) }));
      chosen = cands.length ? [rec.chosenIdx] : [];
      if (rec.path) subtype = rec.path;
      break;
    }
    case "setupBench": {
      cands = (rec.cands || []).map((c, i) => C(i, "pokemon", { name: nameOf(c) }));
      chosen = (rec.chosen || []).map((c) => rec.cands.indexOf(c)).filter((i) => i >= 0);
      const bm = Number.isFinite(rec.benchMax) ? rec.benchMax : 5;
      min = 0; max = Math.min(cands.length, Math.max(0, bm)); exact = false;
      break;
    }
    case "benchOverflow": {
      cands = (rec.cands || []).map((c, i) => C(i, "pokemon", { name: nameOf(c) }));
      chosen = (rec.chosen || []).map((c) => rec.cands.indexOf(c)).filter((i) => i >= 0);
      min = max = chosen.length;
      break;
    }
    case "handCost": {
      cands = (rec.cands || []).map((c, i) => C(i, "card", { name: nameOf(c) }));
      chosen = (rec.chosenIdxs || []).slice();
      min = max = rec.n | 0;
      extra.cardName = rec.cardName;
      break;
    }
    case "prizePosition": {
      cands = Array.from({ length: rec.nPrizes | 0 }, (_, i) => C(i, "prize", { position: i }));
      chosen = (rec.chosen || []).slice();
      min = max = chosen.length;
      subtype = rec.path || null;
      break;
    }
    case "optional": case "mightyChange": {
      cands = [C(0, "use", {}), C(1, "decline", {})];
      chosen = [rec.chosen === "use" ? 0 : 1];
      break;
    }
    case "firstPlayer": {
      cands = [C(0, "first", { side: rec.actor }), C(1, "second", { side: rec.actor === "you" ? "cpu" : "you" })];
      chosen = [rec.chosen === rec.actor ? 0 : 1];
      break;
    }
    case "chooseNumber": {
      if (rec.spec) break; // requestSelection 経由（人間側）。CPU は下の chosenN の記録
      const lo = rec.min | 0, hi = rec.max | 0;
      cands = []; for (let v = lo; v <= hi; v++) cands.push(C(v - lo, "number", { n: v }));
      chosen = [Math.max(0, (rec.chosenN | 0) - lo)];
      break;
    }
    default: break;
  }
  // requestSelection の CPU 経路（search, lookTop, chooseCards, energyUnits, choosePokemon, chooseOption, chooseNumber, optional）
  if (rec.spec) {
    const sp = rec.spec, list = sp.candidates || [];
    cands = list.map((c, i) => C(i, "item", { label: c.label != null ? String(c.label) : null }));
    chosen = (rec.chosenValues || []).map((v) => list.findIndex((c) => c.value === v));
    if (chosen.some((i) => i < 0)) extra.chosenNotInCandidates = true;
    chosen = chosen.filter((i) => i >= 0);
    max = sp.max == null ? 1 : sp.max;
    min = sp.min == null ? 0 : sp.min;
    exact = !!sp.exact;
    ordered = !!sp.ordered;
    if (sp.repeatIndex != null) { subtype = "repeat"; extra.repeatIndex = sp.repeatIndex; }
  }
  const n = cands.length;
  // 外に出さないもの（仕様書 第2.1節・第2.7節）
  let autoResolvedReason = null;
  if (extra.chosenNotInLegal || extra.chosenNotInCandidates) autoResolvedReason = "teacherIllegal"; // 教師が候補にない手を選んだ（エンジンが拒否して選び直す）
  else if (kind === "prizePosition") autoResolvedReason = "hiddenPositions"; // 中身が分からない位置は判断にしない（B4 で記憶のある場合を判断にする）
  else if (n === 0 || max === 0) autoResolvedReason = "empty"; // 候補なし。見るだけで選べるものがない（max 0）も含む
  else if (kind === "retreatPayment" && extra.ways < 2) autoResolvedReason = "single";
  else if (n === 1 && min >= 1) autoResolvedReason = "single";
  else if (min >= Math.min(n, max) && n <= max) autoResolvedReason = "single"; // 全部取るしかない
  const ctx = rec.ctx || null;
  return {
    kind, tapKind: kind, subtype,
    actor: rec.actor || null,
    effectOwner: (ctx && ctx.effectOwnerKey) || rec.actor || null, // main では相手に選ばせる効果は未統合（actor と同じ）
    source: sourceOf(ctx) || (rec.actionId ? { actionId: rec.actionId, actionName: rec.actionName } : null),
    effectContext: ctx ? { depth: (ctx.stack || []).length, optional: (ctx.optionalDepth || 0) > 0, repeatIndex: extra.repeatIndex ?? null } : null,
    candidates: cands,
    selectionConstraints: { min, max, exact, distinct, ordered, allowStop: !exact && min < max, allowDecline: false },
    teacherChoice: chosen.map((i) => "c" + i),
    autoResolvedReason,
    extra,
  };
}
