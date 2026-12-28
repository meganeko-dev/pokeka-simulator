// 記録の判断1つの、観測の全部の領域と候補の中身から、カードを全部取り出して確かめる（モデル拡大。取り置き・未知カードの検査）。
// 文字列の置き場所を「カード名」「定義ID を含む物」「カードでない物」に分ける。どれにも入らない置き場所が出たら unclassified として数える（新しい欄を黙って見落とさない）。
//   holdout: 取り置きのデッキだけにあるカード。どの置き場所にあっても数える
//   outside: 学習の11デッキに無いカード
//   unknown: カードはあるのに、語彙に無いので番号が 0 になる物
//   blank: 何も無い所（null・空の文字列）。番号は同じ 0 だが、unknown とは分けて数える
import { HOLDOUT } from "./scale-guard.mjs";

const CARD = new Set(["name", "cardName", "targetName", "hand", "trash", "evolvedFrom", "tool", "partner", "names", "pokemon", "card", "list"]);
const DEF = new Set(["def", "definitionId"]);
// カードの定義ID を含む文字列（行動ID は「定義ID#a1」、候補の印は「場所:定義ID」）
const IDS = new Set(["actionId", "selectedSoFar", "combos", "candidateId"]);
const OTHER = new Set(["frame", "op", "kind", "actionName", "subtype", "owner", "side", "source", "target", "firstTurnAttackBan", "matchPhase", "attack", "attackName", "zone", "type", "who", "mode", "cause", "conditions", "duration", "noRetreatSource",
  "action", "entity", "holder", "holderOwner", "option"]);
/** 学習のカード（名前と定義ID）・取り置きのカードの表。V は語彙 */
export function cardSets(V, H = HOLDOUT) {
  return { V, train: new Set(H.trainCards), trainDefs: new Set(H.trainDefinitions), hold: new Set(H.cards), holdDefs: new Set(H.definitions) };
}
/** 判断1つを調べ、r（{ 種類: 数 }、names に名前）へ足す。返り値は、この判断で見つけた問題の名前の並び */
export function scanDecision(d, C, r = {}) {
  const bad = new Set(), hit = (k, area, v) => { bad.add(k); const o = (r[k] ??= {}), n = `${area}|${v}`; o[n] = (o[n] || 0) + 1; };
  const seen = (area) => { const a = (r.seen ??= {}); a[area] = (a[area] || 0) + 1; }, blank = (area) => { const a = (r.blank ??= {}); a[area] = (a[area] || 0) + 1; };
  const defOk = (area, v) => { if (C.holdDefs.has(v)) hit("holdout", area, v); if (!C.trainDefs.has(v)) hit("outside", area, v); if (!C.V.defIndex.get(v)) hit("unknown", area, v); };
  const walk = (v, key, area) => {
    if (v === null || v === undefined || v === "") { if (CARD.has(key) || key === "active" || key === "stadium") blank(area); return; }
    if (typeof v === "string") {
      if (C.hold.has(v)) hit("holdout", area, v);
      if (CARD.has(key)) { seen(area); if (!C.train.has(v)) hit("outside", area, v); if (!C.V.nameIndex.get(v)) hit("unknown", area, v); }
      else if (DEF.has(key)) { seen(area); defOk(area, v); }
      else if (IDS.has(key)) { for (const t of v.split(/[:#]/)) if (C.holdDefs.has(t)) hit("holdout", area, v); }
      else if (!OTHER.has(key)) hit("unclassified", area, key);
    } else if (Array.isArray(v)) for (const x of v) walk(x, key, area);
    else if (typeof v === "object") for (const k in v) walk(v[k], k, area);
  };
  const o = d.observation;
  for (const side of ["self", "opp"]) for (const k in o[side]) { if (k === "field") for (const f in o[side].field) walk(o[side].field[f], f, `${side}.${f}`); else walk(o[side][k], k, `${side}.${k}`); }
  for (const k in o.tracker) walk(o.tracker[k], k, "tracker." + k);
  walk(o.global, "global", "global"); walk(o.history, "history", "history"); walk(o.decision, "decision", "decision");
  for (const k in o) if (!["self", "opp", "tracker", "global", "history", "decision"].includes(k)) walk(o[k], k, k);
  for (const c of d.candidates) { walk(c.candidateId, "candidateId", "candidate.id"); walk(c.payload, "payload", "candidate." + c.kind); }
  return [...bad];
}
