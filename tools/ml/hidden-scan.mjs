// 非公開情報の漏れの検査（モデル拡大。1件でも、重みを更新する前に止める）。
// (1) hiddenProblems(d): 記録の判断1つ。観測と候補の項目が、下の一覧にある物だけか。一覧に無い項目・相手のデッキを知る条件・準備中に見える相手の場・山札やサイドを知っているはずがないのに確定している、を問題として返す。
// (2) node tools/ml/hidden-scan.mjs --iter N [--out 結果.json]: 学習の11デッキで実際に試合を動かし、相手の手札・両側の山札の並び・サイド・未来の乱数などの非公開の部分だけを入れ替えても、観測・候補が同じかを見る（observation-pairs.mjs）。
//     項目の名前が正しくても中身が漏れていれば、ここで見つかる。漏れが1件でもあれば 3 で終わる。
// (1) は集めた全部の判断、(2) は見本の試合。(1) だけでは、許した項目の値に漏れが混ざった場合は分からない。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const set = (s) => new Set(s.split(" ")), LEAF = true, ANY = "any"; // LEAF: 文字・数・真偽・null だけ。ANY: 中を見ない（公開の効果の決まりだけ）
const list = (x) => [x], obj = (leaves, more = {}) => ({ ...Object.fromEntries((leaves ? leaves.split(" ") : []).map((k) => [k, LEAF])), ...more });
const names = obj("source transit", { cards: list(obj("name count min max")) }), top = obj("source", { names: list(LEAF) }), last = obj("source turnAgo pokemon attack");
const poke = obj("name def hp maxHp damage tool enteredTurnAgo abilityUsed attackBanned attackBannedNext noRetreat noRetreatNext noRetreatSource", { conditions: list(LEAF), energies: list(obj("name type")), evolvedFrom: list(LEAF), damageReductions: list(obj("source amount duration setOwnTurn setOppTurn")) });
const used = ANY; // 使った特性などの番号の表。キーは公開の名前
const side = obj("handCount deckCount prizeCount", { trash: list(LEAF), field: obj("", { active: poke, bench: list(poke) }),
  turnUsage: obj("supporterUsed energyAttached stadiumUsed ownTurns", { abilitiesUsedAt: used, handAbilitiesUsedAt: used, grantedActionsUsedAt: used, oncePerGame: used }),
  events: obj("koDuringOpponentTurnAtOwnTurns koByAttackDamageDuringOpponentTurnAtOwnTurns", { supportersPlayed: obj("at", { list: list(LEAF) }), koList: obj("at", { list: list(obj("name cause")) }) }) });
/** 観測に入ってよい項目。opp に hand は無い。乱数・山札の中身・サイドの中身・識別子はどこにも無い */
export const OBSERVATION = obj("schema mode", {
  global: obj("turn isMyTurn iAmFirst setupComplete matchPhase firstTurnAttackBan", { stadium: obj("name partner owner"), turnFlags: obj("attacked drawn retreated otsukaiUsed"), itemBan: obj("side stage"),
    damageMods: list(obj("owner source setOwnTurn", { filter: ANY, value: ANY })), mulligans: obj("self opp selfExtra oppExtra") }),
  self: { ...side, hand: list(LEAF) }, opp: side,
  history: list(obj("turnAgo who type card attack", { target: obj("zone idx side") })),
  tracker: obj("", { selfDeck: names, selfPrizes: names, deckTop: obj("", { self: top, opp: top }), oppSeenMin: names, oppKnownHand: names, oppRevealedHands: list(obj("source turnAgo", { names: list(LEAF) })), lastAttacks: obj("", { self: last, opp: last }) }),
  decision: obj("kind subtype repeatIndex", { source: obj("actionId actionName"), selectedSoFar: list(LEAF), selectionConstraints: obj("min max exact distinct ordered allowStop allowDecline unitsNeed", { combos: list(list(LEAF)) }),
    effectContext: obj("depth optional repeatIndex repeatTotal", { programStack: list(obj("actionId stepIndex op frame")) }) }),
});
/** 候補の中身に入ってよい項目 */
export const PAYLOAD = set("type definitionId cardName sourceEntity sourcePos targetEntity targetPos targetName action actionId attackIndex attackName name zone owner position entity hp dmg holder holderOwner holderPosition units option n known count remaining");
const HIDDEN = new Set(["hidden"]);

export function hiddenProblems(d) {
  const bad = new Set(), o = d.observation;
  const walk = (v, spec, at) => {
    if (v === null || v === undefined || spec === ANY) return;
    if (Array.isArray(spec)) { if (!Array.isArray(v)) bad.add("shape:" + at); else for (const x of v) walk(x, spec[0], at); return; }
    if (spec === LEAF) { if (typeof v === "object") bad.add("shape:" + at); return; }
    if (typeof v !== "object" || Array.isArray(v)) { bad.add("shape:" + at); return; }
    if (spec === poke && v.hidden) { for (const k in v) if (!HIDDEN.has(k)) bad.add("faceDown:" + at); return; } // 準備で裏向きの間は、いることだけ
    for (const k in v) { if (!Object.hasOwn(spec, k)) bad.add(`key:${at}.${k}`); else walk(v[k], spec[k], at ? at + "." + k : k); }
  };
  walk(o, OBSERVATION, "");
  if (o.mode !== "opponentUnknown") bad.add("mode");
  const t = o.tracker, f = o.opp && o.opp.field;
  if (o.global && !o.global.setupComplete && f) for (const p of [f.active, ...(f.bench || [])]) if (p && !p.hidden) bad.add("faceDown:opp.field");
  if (t && t.selfDeck && t.selfDeck.source === "derived" && !t.selfPrizes) bad.add("selfDeckKnown");
  if (t && t.oppKnownHand && t.oppKnownHand.cards.reduce((s, c) => s + c.count, 0) > o.opp.handCount) bad.add("oppKnownHand");
  for (const c of d.candidates) {
    const p = c.payload || {}; for (const k in p) if (!PAYLOAD.has(k) || (p[k] !== null && typeof p[k] === "object")) bad.add("key:candidate." + k);
    if (c.kind === "prize" && !p.known && (p.name || p.definitionId || p.position !== undefined)) bad.add("prize");
  }
  return [...bad];
}

/** (2) の本体。seed は開発用の範囲（5,000〜5,999）。返り値の leaks が 0 でなければ漏れ */
export async function dynamicCheck(root, iter, { perGame = 40, pairs = null, inspect = null } = {}) {
  const { samplePairs } = await import("../decision-env/observation-pairs.mjs"), { loadSources } = await import("../selfplay/engine-host.mjs"), { TRAIN_DECKS } = await import("./deck-mutate.mjs");
  const loaded = loadSources(root), N = TRAIN_DECKS.length, r = { iter, points: 0, leaks: 0, trackerBad: 0, notRestored: 0, axes: {}, seeds: [], examples: [] };
  const use = pairs || TRAIN_DECKS.map((a, i) => [a, TRAIN_DECKS[(i + 1 + (iter % (N - 1))) % N]]); // 11デッキ全部を1回ずつ。相手は回りごとに変える
  use.forEach(([a, b], i) => {
    const seed = 5000 + ((iter * N + i) % 1000), other = TRAIN_DECKS.find((x) => x !== a && x !== b), p = samplePairs({ root, loaded, seeds: [seed], perGame, matchup: [a, b], otherDeck: other, inspect });
    r.seeds.push(seed); r.points += p.points; r.trackerBad += p.trackerBad.length; r.notRestored += p.restoredSame ? 0 : 1;
    for (const [k, x] of Object.entries(p.axes)) { const n = x.obsDiffer + x.idsDiffer + x.teacherDiffer + (x.inspectDiffer || 0), y = (r.axes[k] ??= { n: 0, leaks: 0 }); y.n += x.n; y.leaks += n; r.leaks += n; }
    if (p.examples.length && r.examples.length < 5) r.examples.push(...p.examples.slice(0, 2)); if (p.trackerBad.length && r.examples.length < 5) r.examples.push(p.trackerBad[0]);
  });
  r.ok = r.points > 0 && !r.leaks && !r.trackerBad && !r.notRestored && ["1 相手の手札", "2 山札の並び", "4 相手のサイド", "6 未来の乱数"].every((k) => r.axes[k] && r.axes[k].n > 0);
  return r;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const r = await dynamicCheck(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), +arg("iter", 0));
  if (arg("out")) fs.writeFileSync(arg("out"), JSON.stringify(r, null, 1) + "\n"); console.log(JSON.stringify(r)); process.exit(r.ok ? 0 : 3);
}
