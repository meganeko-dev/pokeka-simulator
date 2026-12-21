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
export function unitsOf(d, ids) {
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

export function selectionStage(w, selected) {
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
  // B6: 観測（子スレッドが allowlist で作った物）に、この段階の判断の文脈（選択済みを含む）を足す
  const observation = w.observation ? { ...w.observation, decision: {
    kind: w.kind, subtype: w.subtype || null, source: w.source || null, effectContext: w.effectContext || null,
    selectionConstraints: { ...sc }, selectedSoFar: selected.slice(), repeatIndex: (w.effectContext && w.effectContext.repeatIndex) ?? null,
  } } : null;
  return {
    actor: w.actor, effectOwner: w.effectOwner, kind: w.kind, subtype: w.subtype,
    source: w.source, effectContext: w.effectContext, observation, candidates,
    selectionConstraints: { ...sc },
    selectedSoFar: selected.slice(),
    remaining: { min: Math.max(0, min - selected.length), max: Math.max(0, sc.max - selected.length), canStop }, // 残りの最小・最大（仕様書 第2.8節）
    legalMask: candidates.map((c) => c.candidateId === "STOP" || ((c.count == null || c.payload.remaining > 0) && extendsCombo(sc, selected, c.candidateId))),
  };
}
