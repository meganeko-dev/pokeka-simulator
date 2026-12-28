// WP2-TRAIN-5 の追加の特徴量（特徴量の版2）。版1（features.mjs）の数はそのままで、末尾に足す数だけをここで作る。
// 入力は、判断の観測・公開の候補・カードの静的な定義だけ。エンジンの盤面（win.S）には触れない。
// 限り: ワザやにげるコスト・ダメージ・エネルギーを変える効果（特性・スタジアム・道具・条件つきの特殊エネルギー）は反映しない。台帳の WP2-TRAIN-5 を参照。
// ブラウザでも読む（browser.mjs）。カードの規則は、Node ではカードデータの元（seed）から、ブラウザではアプリの CATALOG_SNAPSHOT から同じ関数で作る。
import { canPay } from "./energy-pay.mjs";

export const ETYPES = ["grass", "fire", "water", "lightning", "psychic", "fighting", "dark", "metal"];
export const GLOBAL2 = ["hand", "trash", "deckMin", "deckMax", "deckExact"].flatMap((k) => ETYPES.map((t) => k + ":" + t));
export const CAND2 = [
  "usableBefore", "newlyUsable", "missBefore", "missAfter", "evoHelps", "retreatShortBefore", "retreatShortAfter", "reachSure", "reachMaybe", // 手貼り
  ...ETYPES.map((t) => "need:" + t), "need:colorless", // いちばん近いワザまでに足りないエネルギー（手貼りは付けた後）
  "front", "prize", "attackNow", "attackNext", "retreatShort", "escapeEnergy", "escapeCard", "otherAttackPlan", "otherOnePrize", // 前に出す
  "bossNew", "bossAny", "koRisk", // ベンチに出す
];
export const GLOBAL2_F = GLOBAL2.length, CAND2_F = CAND2.length;
const IX = Object.fromEntries(CAND2.map((n, i) => [n, i]));

const conv = (t) => (t === "darkness" ? "dark" : t);
const ALL = [...ETYPES, "colorless", "dragon", "fairy"];

/** catalog: { definitions, actions }。seed の name は公式名、CATALOG_SNAPSHOT の name は variant 付きの名前なので、どちらでも同じ規則にする */
export function buildRules(catalog) {
  const byDef = new Map(), byName = new Map(), selfSwitch = new Set(), switchCards = new Set();
  const acts = new Map();
  for (const a of catalog.actions) { if (!acts.has(a.definitionId)) acts.set(a.definitionId, []); acts.get(a.definitionId).push(a); }
  for (const d of catalog.definitions) {
    // ワザの並びは定義の actions の順にそろえる（seed と CATALOG_SNAPSHOT で、行動の一覧の並びが違うカードがある）
    const own = (acts.get(d.definitionId) || []).sort((a, b) => d.actions.indexOf(a.id) - d.actions.indexOf(b.id)), suffix = d.variant ? `（${d.variant}）` : "";
    const official = suffix && d.name.endsWith(suffix) ? d.name.slice(0, -suffix.length) : d.name, name = official + suffix;
    const prov = own.flatMap((a) => a.continuousEffects || []).find((e) => (e.modify || {}).field === "energyProvision" && e.modify.operation === "countsAs" && e.appliesTo === "$host");
    const v = prov && prov.modify.value;
    const r = {
      id: d.definitionId, name, official, category: d.category, types: (d.types || []).map(conv), hp: d.hp || 0, prize: d.prizeValue || 1,
      retreat: Array.isArray(d.retreatCost) ? d.retreatCost.length : +d.retreatCost || 0, evolvesFrom: d.evolvesFrom || null, weak: d.weakness ? conv(d.weakness.type) : null,
      attacks: own.filter((a) => a.kind === "attack").map((a) => ({ cost: (a.costs || []).flatMap((c) => (c.kind === "energy" ? c.energy.types.map(conv) : [])), base: (a.damage && a.damage.base) || 0 })),
      units: d.category !== "energy" ? null : v ? Array.from({ length: v.count || 1 }, () => (v.types.includes("any") ? ALL : v.types.map(conv))) : null,
    };
    byDef.set(r.id, r);
    if (!byName.has(name)) byName.set(name, r);
    for (const a of own) { // 自分のバトルポケモンの入れ替え（bad-moves.mjs の isSelfSwitchCard と同じ見分け方）
      const steps = JSON.stringify((a.effectProgram || {}).steps || []);
      if (!steps.includes('"switchActive"') || steps.includes('"opponent"')) continue;
      selfSwitch.add(a.id); if (d.category === "trainer") switchCards.add(name);
    }
  }
  const BASIC = { 草: "grass", 炎: "fire", 水: "water", 雷: "lightning", 超: "psychic", 闘: "fighting", 悪: "dark", 鋼: "metal" };
  for (const r of byDef.values()) if (r.category === "energy" && !r.units) {
    const m = /^基本(.)エネルギー$/.exec(r.name);
    if (!m) throw new Error("エネルギーのタイプが分からない: " + r.name);
    r.units = [[BASIC[m[1]]]]; r.basic = BASIC[m[1]];
  }
  return { byDef, byName, selfSwitch, switchCards };
}

/** 付いているエネルギー units（1個ぶんごとの払えるタイプ）で cost を払ったときに足りないタイプの並び */
export function missing(units, cost) {
  const left = units.slice().sort((a, b) => a.length - b.length), out = [];
  for (const t of cost) if (t !== "colorless") { const i = left.findIndex((u) => u.includes(t)); if (i >= 0) left.splice(i, 1); else out.push(t); }
  let c = cost.filter((t) => t === "colorless").length - left.length;
  while (c-- > 0) out.push("colorless");
  return out;
}

/** 追加の数。{ globalX: Float32Array(GLOBAL2_F), candX: Float32Array(C × CAND2_F) } */
export function extraFeatures(d, R) {
  const o = d.observation, self = o.self, opp = o.opp, hand = self.hand || [], trash = self.trash || [];
  const deck = ((o.tracker || {}).selfDeck || {}).cards || [];
  const unitsOf = (n) => { const r = R.byName.get(n); return r && r.units ? r.units : null; };
  const unitsOn = (p) => (p.energies || []).flatMap((e) => unitsOf(e.name) || [[e.type]]);
  const G = new Float32Array(GLOBAL2_F);
  ETYPES.forEach((t, i) => {
    const has = (n) => { const u = unitsOf(n); return u && u[0].includes(t); };
    let lo = 0, hi = 0;
    for (const c of deck) if (has(c.name)) { lo += c.min; hi += c.max; }
    G[i] = hand.filter(has).length / 5; G[8 + i] = trash.filter(has).length / 5; G[16 + i] = lo / 5; G[24 + i] = hi / 5; G[32 + i] = lo === hi ? 1 : 0;
  });

  const X = new Float32Array(d.candidates.length * CAND2_F);
  const field = [self.field.active, ...(self.field.bench || [])], at = (i) => (i == null ? null : field[i] || null);
  const ruleOf = (p) => (p ? R.byDef.get(p.def) || R.byName.get(p.name) || null : null);
  const mine = field.filter(Boolean), u = self.turnUsage || {}, count = (n) => hand.filter((x) => x === n).length;
  const evosOf = (r, names) => [...names].map((n) => R.byName.get(n)).filter((x) => x && x.category === "pokemon" && x.evolvesFrom === r.official);
  const deckNames = new Set([...hand, ...deck.filter((c) => c.max > 0).map((c) => c.name)]), handNames = new Set(hand);
  const best = (r, units) => { let b = null; for (const a of r.attacks) { const m = missing(units, a.cost); if (!b || m.length < b.length) b = m; } return b; };
  const supply = (key) => [...hand.map((n) => [n, 1]), ...deck.map((c) => [c.name, c[key]])].flatMap(([n, k]) => { const x = unitsOf(n); return x ? Array.from({ length: k }, () => x).flat() : []; });
  let sure = null, maybe = null;

  /** 次の自分の番までに使える手段（bad-moves.mjs の resources と同じ考え。山札は tracker のありうる最大枚数だけを見る） */
  const planOf = (p, mid) => {
    const r = ruleOf(p), units = unitsOn(p), turns = (used) => (mid && !used ? 1 : 0) + 1;
    const basic = (n) => (R.byName.get(n) || {}).basic;
    const res = {
      manual: turns(u.energyAttached), hand: hand.map(unitsOf).filter(Boolean).map((x) => x[0]), tanka: count("夜のタンカ"), trash: [...new Set(trash.map(basic).filter(Boolean))].flatMap((t) => [t, t]).slice(0, 16),
      crispin: Math.min(count("アカマツ"), turns(u.supporterUsed)), unseen: [...new Set(deck.filter((c) => c.max > 0).map((c) => basic(c.name)).filter(Boolean))],
      sw: count("エネルギーつけかえ"), donors: mine.filter((q) => q !== p).flatMap((q) => (q.energies || []).map((e) => basic(e.name)).filter(Boolean)), dance: p.name === "オーガポン みどりのめんex" ? turns(p.abilityUsed) : 0,
    };
    const forms = r ? [r, ...evosOf(r, handNames)] : [];
    const short = Math.max(0, (r ? r.retreat : 0) - units.length), others = mine.length > 1;
    return { need: r ? best(r, units) : null, short, prize: r ? r.prize : 1,
      next: forms.some((f) => f.attacks.some((a) => canPay(missing(units, a.cost), res))),
      escE: others && canPay(Array(short).fill("colorless"), res), escC: others && hand.some((n) => R.switchCards.has(n)) };
  };
  const putNeed = (f, need) => { for (const t of need || []) { const i = t === "colorless" ? 8 : ETYPES.indexOf(t); if (i >= 0) X[f + IX["need:grass"] + i] += 0.25; } };

  const isPromote = d.kind === "promote", src = d.source || (o.decision || {}).source, // 記録の判断には d.source が無い。観測の中の同じ値を使う（無いと、対戦中と学習のときで入力が変わる）
    switching = d.kind === "choosePokemon" && !!src && R.selfSwitch.has(src.actionId);
  const frontPos = (c) => {
    const p = c.payload || {};
    if (c.kind === "pokemon" && p.owner === "me" && (isPromote || switching)) return p.position;
    if ((c.kind === "retreat" || c.kind === "useGrantedAction") && p.targetPos > 0) return p.targetPos;
    return null;
  };
  const mid = isPromote ? !!o.global.isMyTurn : true, plans = new Map();
  const plan = (i) => { if (!plans.has(i)) plans.set(i, planOf(at(i), mid)); return plans.get(i); };
  const fronts = [...new Set(d.candidates.map(frontPos).filter((i) => i != null && at(i)))];

  d.candidates.forEach((c, k) => {
    const f = k * CAND2_F, p = c.payload || {}, set = (n, v) => { X[f + IX[n]] = +v; };
    if (c.kind === "attachEnergy") {
      const t = at(p.targetPos), r = ruleOf(t), e = R.byDef.get(p.definitionId);
      if (!r || !e || !e.units) return;
      const b = unitsOn(t), a = [...b, ...e.units], ub = r.attacks.map((x) => !missing(b, x.cost).length), ua = r.attacks.map((x) => !missing(a, x.cost).length);
      const nb = best(r, b), na = best(r, a);
      set("usableBefore", ub.some(Boolean)); set("newlyUsable", ua.some((x, i) => x && !ub[i]));
      if (nb) { set("missBefore", nb.length / 4); set("missAfter", na.length / 4); putNeed(f, na); }
      set("evoHelps", evosOf(r, deckNames).some((x) => x.attacks.some((y) => missing(a, y.cost).length < missing(b, y.cost).length)));
      set("retreatShortBefore", Math.max(0, r.retreat - b.length) / 4); set("retreatShortAfter", Math.max(0, r.retreat - a.length) / 4);
      sure ??= supply("min"); maybe ??= supply("max");
      // supply には、いま付ける1枚が手札の分として入っている。付けた後の残りにするため、同じ物を1枚ぶん除く
      const rest = (s) => { const q = s.slice(); for (const x of e.units) { const i = q.findIndex((y) => y.join() === x.join()); if (i >= 0) q.splice(i, 1); } return q; };
      const reach = (s) => r.attacks.some((x) => !missing([...a, ...s], x.cost).length);
      set("reachSure", reach(rest(sure))); set("reachMaybe", reach(rest(maybe)));
      return;
    }
    if (c.kind === "playBasic") {
      const r = R.byDef.get(p.definitionId), left = opp.prizeCount;
      if (!r || !(left > 0)) return;
      const any = r.prize >= left;
      set("prize", r.prize / 3); set("bossAny", any); set("bossNew", any && !mine.some((q) => (ruleOf(q) || { prize: 1 }).prize >= left));
      set("koRisk", [opp.field.active, ...(opp.field.bench || [])].some((q) => {
        const y = q && !q.hidden ? ruleOf(q) : null;
        return y && y.attacks.some((a) => missing(unitsOn(q), a.cost).length <= 1 && a.base > 0 && a.base * (y.types.includes(r.weak) ? 2 : 1) >= r.hp);
      }));
      return;
    }
    const fp = frontPos(c), i = fp ?? (c.kind === "pokemon" && p.owner === "me" ? p.position : null);
    if (i == null || !at(i)) return;
    const q = plan(i);
    set("prize", q.prize / 3); putNeed(f, q.need); set("attackNow", q.need && !q.need.length); set("attackNext", q.next);
    set("retreatShort", q.short / 4); set("escapeEnergy", q.escE); set("escapeCard", q.escC);
    if (fp == null) return;
    set("front", 1);
    const rest = fronts.filter((j) => j !== i).map(plan);
    set("otherAttackPlan", rest.some((x) => x.next)); set("otherOnePrize", rest.some((x) => x.prize === 1));
  });
  return { globalX: G, candX: X };
}
