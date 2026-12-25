// 番の行動の候補（WP-1B B2）。仕様書 docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md 第2.3節・第2.4節・第2.6節
//
// legalMoves の合法手を「行動×対象」の1段の候補に展開する。
//   手貼り  attachEnergy(手札のカード, 相手)   catalogCanAttachEnergy が偽の相手は出さない
//   進化    evolve(手札のカード, 相手)         evolveTargets の相手ごと
//   にげる  retreat(にげる先)                  ベンチのポケモンごと（支払いは後の判断。B4）
//   どうぐ  attachTool(手札のカード, 相手)      legalMoves がすでに相手ごとに出している
//   付与行動 useGrantedAction(相手)            同上
//   その他  legalMoves の合法手そのまま（たね、トレーナーズ、特性、ワザ、番の終わり）
//
// 候補ID は個体の参照（entity ID）で作る。手札の位置・ベンチの位置（内部の配列の位置）は入れない。
// 同じ種類・同じカード名でも、手札の個体や対象の個体が違えば別の候補になる（第2.3節: 初期は統合しない）。
// 候補の並びは、種類 → 定義ID → 対象の公開位置 → 個体の番号（第2.4節）。
//
// エンジンの盤面は読むだけで、変えない。

/** その試合の中で個体ごとに付ける公開の番号。エンジンの物（手札のカード、場のポケモン）に、初めて見た順で付ける */
export class EntityIds {
  constructor() { this.map = new WeakMap(); this.next = 1; }
  of(obj) {
    if (!obj || typeof obj !== "object") return null;
    let id = this.map.get(obj);
    if (!id) { id = this.next++; this.map.set(obj, id); }
    return id;
  }
}

const KIND_ORDER = ["playBasic", "evolve", "attachEnergy", "attachTool", "playTrainer", "useHandAbility", "useAbility",
  "useGrantedAction", "retreat", "attack", "endTurn"];

const STRIP = new Set(["legal", "reason", "auto"]);
function bare(m) { const o = {}; for (const k of Object.keys(m)) if (!STRIP.has(k)) o[k] = m[k]; return o; }

function posOf(zone, idx) { return zone === "active" ? 0 : idx + 1; } // バトル場 0、ベンチ 1〜5（公開位置）

/** 定義ID（今のエンジンでは名前と1対1。仕様書 第2.4節）。カタログの写し（CATALOG_SNAPSHOT）から引く。無いもの（本体組込みのカード）は名前 */
const DEF_TABLES = new WeakMap();
export function defIdOf(win, name) {
  if (!name) return null;
  let t = DEF_TABLES.get(win);
  if (!t) {
    t = {};
    for (const d of (win.CATALOG_SNAPSHOT && win.CATALOG_SNAPSHOT.definitions) || []) t[d.name] = d.definitionId;
    DEF_TABLES.set(win, t);
  }
  return t[name] || "name:" + name;
}

/**
 * 手から候補ID・payload を作る。候補を作るときと、教師の手を候補に戻すときの両方で使う（同じ関数なので食い違わない）。
 * 手は実行の直前の盤面（win.S）で読む。対象の指定がない手は null を返す（呼ぶ側で補う）。
 */
export function describeMove(win, playerKey, m, ents) {
  const S = win.S, side = S[playerKey];
  const card = m.handIndex != null ? side.hand[m.handIndex] : null;
  const pokeAt = (zone, idx) => (zone === "active" ? side.active : side.bench[idx]);
  const h = () => "h" + ents.of(card);
  const p = (zone, idx) => "p" + ents.of(pokeAt(zone, idx));
  const base = { type: m.type, definitionId: defIdOf(win, m.cardName || (card && card.name)), cardName: m.cardName || (card && card.name) || null };
  switch (m.type) {
    case "attachEnergy":
    case "evolve": {
      if (!m.target) return null;
      const t = pokeAt(m.target.zone, m.target.idx);
      if (!card || !t) return null;
      return { id: `${m.type}:${h()}>${p(m.target.zone, m.target.idx)}`, payload: { ...base, sourceEntity: ents.of(card), targetEntity: ents.of(t), targetPos: posOf(m.target.zone, m.target.idx), targetName: t.name }, sortPos: posOf(m.target.zone, m.target.idx), sortEnt: ents.of(card) };
    }
    case "attachTool": {
      const t = pokeAt(m.targetZone, m.targetIdx);
      if (!card || !t) return null;
      return { id: `attachTool:${h()}>${p(m.targetZone, m.targetIdx)}`, payload: { ...base, sourceEntity: ents.of(card), targetEntity: ents.of(t), targetPos: posOf(m.targetZone, m.targetIdx), targetName: t.name }, sortPos: posOf(m.targetZone, m.targetIdx), sortEnt: ents.of(card) };
    }
    case "retreat": {
      if (m.benchIndex == null) return null;
      const t = side.bench[m.benchIndex];
      if (!t) return null;
      return { id: `retreat:${p("bench", m.benchIndex)}`, payload: { ...base, definitionId: defIdOf(win, t.name), cardName: null, targetEntity: ents.of(t), targetPos: posOf("bench", m.benchIndex), targetName: t.name }, sortPos: posOf("bench", m.benchIndex), sortEnt: ents.of(t) };
    }
    case "playBasic":
    case "playTrainer":
    case "useHandAbility": {
      if (!card) return null;
      return { id: `${m.type}:${h()}`, payload: { ...base, sourceEntity: ents.of(card) }, sortPos: 0, sortEnt: ents.of(card) };
    }
    case "useAbility": {
      const t = pokeAt(m.zone, m.idx);
      if (!t) return null;
      return { id: `useAbility:${p(m.zone, m.idx)}`, payload: { ...base, definitionId: defIdOf(win, t.name), sourceEntity: ents.of(t), sourcePos: posOf(m.zone, m.idx) }, sortPos: posOf(m.zone, m.idx), sortEnt: ents.of(t) };
    }
    case "useGrantedAction": {
      const hasT = m.targetIdx != null && m.targetIdx >= 0;
      const t = hasT ? side.bench[m.targetIdx] : null;
      if (hasT && !t) return null;
      return { id: `useGrantedAction:${m.actionId}${hasT ? ">" + p("bench", m.targetIdx) : ""}`, payload: { ...base, definitionId: defIdOf(win, m.stadiumName), cardName: m.stadiumName || null, action: m.action, actionId: m.actionId, targetEntity: t ? ents.of(t) : null, targetPos: hasT ? posOf("bench", m.targetIdx) : null, targetName: t ? t.name : null }, sortPos: hasT ? posOf("bench", m.targetIdx) : 0, sortEnt: t ? ents.of(t) : 0 };
    }
    case "attack":
      return { id: `attack:${m.attackIndex}`, payload: { ...base, definitionId: defIdOf(win, side.active && side.active.name), cardName: side.active ? side.active.name : null, attackIndex: m.attackIndex, attackName: m.attackName || null, sourceEntity: ents.of(side.active) }, sortPos: m.attackIndex, sortEnt: 0 };
    case "endTurn":
      return { id: "endTurn", payload: { type: "endTurn" }, sortPos: 0, sortEnt: 0 };
    default:
      return null;
  }
}

/** 合法手1つを、対象ごとの手に展開する */
function expand(win, playerKey, m) {
  const side = win.S[playerKey];
  const mv = bare(m);
  switch (m.type) {
    case "attachEnergy": {
      const card = side.hand[m.handIndex];
      if (!card) return [];
      return win.allPokesOf(side).filter((x) => win.catalogCanAttachEnergy(card.name, x.p))
        .map((x) => ({ ...mv, target: { zone: x.zone, idx: x.idx } }));
    }
    case "evolve":
      return win.evolveTargets(side, m.cardName).map((x) => ({ ...mv, target: { zone: x.zone, idx: x.idx } }));
    case "retreat":
      return side.bench.map((_, i) => ({ ...mv, benchIndex: i }));
    default:
      return [mv];
  }
}

/**
 * 番の行動の候補を作る。
 * legal: その判断の時点の legalMoves（CPU の見ている盤面で作ったもの。cpuRunTurn が渡す）
 * 返り値: { candidates: [{candidateId, kind, payload, move}], dropped: {理由: 数} }
 *   move はエンジンへ流し込む手（null は番の終わり）。外へ出すときは move を外す。
 *   dropped は、CPU の見ている盤面では合法だが、実際の盤面で applyMove が拒否する手（候補から外す）。
 */
export function buildActionCandidates(win, playerKey, legal, ents) {
  const out = [], dropped = {}, seen = new Set();
  for (const m of legal || []) {
    if (!m.legal) continue;
    for (const mv of expand(win, playerKey, m)) {
      const real = win.findLegalMove(win.S, { ...mv, player: playerKey });
      if (!real || !real.legal) { const k = mv.type + ":" + ((real && real.reason) || "notFound"); dropped[k] = (dropped[k] || 0) + 1; continue; }
      const d = describeMove(win, playerKey, mv, ents);
      if (!d) { const k = mv.type + ":noTarget"; dropped[k] = (dropped[k] || 0) + 1; continue; }
      if (seen.has(d.id)) throw new Error("番の行動の候補ID が重なった: " + d.id);
      seen.add(d.id);
      out.push({ candidateId: d.id, kind: m.type, payload: d.payload, move: m.type === "endTurn" ? null : mv, sortPos: d.sortPos, sortEnt: d.sortEnt });
    }
  }
  const ko = (k) => { const i = KIND_ORDER.indexOf(k); return i < 0 ? KIND_ORDER.length : i; };
  out.sort((a, b) => ko(a.kind) - ko(b.kind)
    || String(a.payload.definitionId || "").localeCompare(String(b.payload.definitionId || ""))
    || a.sortPos - b.sortPos || a.sortEnt - b.sortEnt || (a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0));
  for (const c of out) { delete c.sortPos; delete c.sortEnt; }
  return { candidates: out, dropped };
}

/**
 * 教師（今の CPU）が選んだ手を、候補ID に戻す。
 * 対象の指定がない手は、エンジンが自動で補う規則（execAutoMove）と同じに補ってから戻す。
 *   進化: autoEvolveTargets の先頭。手貼り: バトル場。にげる: ベンチの先頭。
 * 返り値: { candidateId, filled }（filled は補った項目の名前。補わなければ null）
 */
export function teacherCandidateId(win, playerKey, chosen, ents) {
  if (!chosen) return { candidateId: "endTurn", filled: "implicitStop" };
  const side = win.S[playerKey];
  let mv = chosen, filled = null;
  if (mv.type === "evolve" && !mv.target) {
    const t = win.autoEvolveTargets(side, mv.cardName || (side.hand[mv.handIndex] || {}).name)[0];
    if (t) { mv = { ...mv, target: { zone: t.zone, idx: t.idx } }; filled = "evolveTarget"; }
  } else if (mv.type === "attachEnergy" && !mv.target) {
    mv = { ...mv, target: { zone: "active", idx: 0 } }; filled = "attachTarget";
  } else if (mv.type === "retreat" && mv.benchIndex == null) {
    mv = { ...mv, benchIndex: 0 }; filled = "retreatBenchIndex";
  }
  const d = describeMove(win, playerKey, mv, ents);
  return { candidateId: d ? d.id : null, filled };
}

/**
 * 選んだ候補を実行する直前の盤面から、実行の後に確かめることを作る（仕様書 第2.6節の expected）。
 * check(win) は、実行の後に呼ぶと、違いがあれば説明の文字列、なければ null を返す。
 */
export function expectationOf(win, playerKey, cand) {
  const side = win.S[playerKey], m = cand.move;
  const histLen = win.S.moveHistory.length;
  const expected = { candidateId: cand.candidateId, type: cand.kind };
  if (!m) return { expected, check: () => null }; // 番の終わり: 手は実行されない
  const card = m.handIndex != null ? side.hand[m.handIndex] : null;
  const tgt = m.target ? (m.target.zone === "active" ? side.active : side.bench[m.target.idx])
    : m.type === "attachTool" ? (m.targetZone === "active" ? side.active : side.bench[m.targetIdx])
    : m.type === "retreat" ? side.bench[m.benchIndex] : null;
  const nE = tgt && tgt.energies ? tgt.energies.length : null;
  const check = (w) => {
    const s2 = w.S[playerKey];
    const h = w.S.moveHistory[histLen];
    if (!h || h.type !== m.type) return `実行の記録が違う（${h ? h.type : "なし"}）`;
    if (card && s2.hand.includes(card)) return "手札のカードが手札に残っている";
    switch (m.type) {
      case "attachEnergy":
        if (!tgt || tgt.energies.length !== nE + 1) return "選んだ相手にエネルギーが付いていない";
        if (tgt.energies[tgt.energies.length - 1].name !== card.name) return "付いたエネルギーが選んだカードでない";
        return null;
      case "evolve":
        if (!tgt || tgt.name !== card.name) return "選んだ相手が進化していない";
        return null;
      case "retreat":
        if (s2.active !== tgt) return "選んだにげる先がバトル場に出ていない";
        return null;
      case "attachTool":
        if (!tgt || !tgt.tool || tgt.tool.name !== card.name) return "選んだ相手にどうぐが付いていない";
        return null;
      default:
        return null;
    }
  };
  return { expected, check };
}
