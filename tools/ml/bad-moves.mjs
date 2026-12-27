// 悪い手の分類（WP2-DIAG-3）。実対戦で見つかった悪い手が、自己対戦でどれくらい起きるかを数える。記録だけで、手は変えない。
//
//   attachBadMoveProbe(win, { decks, details }) → { result() }
//
// win.__decisionTap を外側から包む。内側（判断環境、または無し）の返事をそのまま返すので、試合は変わらない。
// 判定は projectView の写し（その側が知りうる情報だけ）の上で行い、本物の盤面には触らない。乱数もログも使わない。
// 自分のエネルギーの残り（手札・山札・サイドの合計）だけは実際の盤面から数える。自分のデッキの枚数から分かる値と同じ。
//
// 分類と定義は docs/experiments/ledger.md の WP2-DIAG-3。数の名前は TAGS の説明を見る。
// どの分類も「本数（main）」と、別に数えるもの（ほかの名前）に分ける。main は別に数えるものを含まない。

const DARK_POKE = (win, view, p) => win.catalogPokeTypes(p, view).indexOf("dark") >= 0;
const uniq = (a) => [...new Set(a)];
const other = (k) => (k === "you" ? "cpu" : "you");

export const CLASSES = {
  c1: "無駄なエネルギー手貼り",
  c2: "効果のない道具貼り",
  c3: "サイドの重いポケモンの繰り上げ",
  c4: "ワザに届かないエネルギー配分",
  c5: "攻撃の算段がないポケモンを前に出す",
  c6: "負け筋になるベンチ出し",
};

/** 場のポケモン（{p, zone, idx}） */
function field(side) {
  const out = [];
  if (side.active) out.push({ p: side.active, zone: "active", idx: 0 });
  side.bench.forEach((p, idx) => { if (p) out.push({ p, zone: "bench", idx }); });
  return out;
}
const at = (side, zone, idx) => (zone === "active" ? side.active : side.bench[idx]);
const eName = (e) => (typeof e === "string" ? e : e.name);
const isBasicEnergy = (n) => /^基本.*エネルギー$/.test(n);

/** エネルギーのカード1枚が p に付いたときの、1個ぶんごとの払えるタイプ */
function unitsOfCard(win, view, p, name) {
  const rec = win.makeAttachedEnergy({ name, kind: "energy" });
  return Array.from(win.catalogEnergyUnits(view, { name: p.name, energies: [rec] }), (u) => ({ types: Array.from(u.types) }));
}
const unitsOn = (win, view, p) => Array.from(win.catalogEnergyUnits(view, p));
function missingFor(win, view, key, p, atk, name = p.name) {
  return Array.from(win.catalogEnergyMissing(unitsOn(win, view, p), win.catalogAttackCost(view, key, name === p.name ? p : { ...p, name }, atk)));
}
const attacksOf = (win, name) => Array.from(win.pk(name).attacks || []);

/** デッキにある、この名前から進化するカードの名前（その先も） */
function evolutionsIn(win, names, from) {
  const out = [];
  const walk = (f) => { for (const n of names) if (win.pk(n).evolvesFrom === win.officialCardName(f) && !out.includes(n)) { out.push(n); walk(n); } };
  walk(from);
  return out;
}

/** カード名の効果プログラムに、自分のバトルポケモンの入れ替えがあるか（ポケモンいれかえ など。相手を呼び出すものは入れない） */
function isSelfSwitchCard(win, name) {
  const T = win.__bmSwitch || (win.__bmSwitch = {});
  if (name in T) return T[name];
  const def = win.CATALOG_SNAPSHOT.definitions.find((d) => d.name === name);
  if (!def || def.category !== "trainer") return (T[name] = false);
  const acts = win.CATALOG_SNAPSHOT.actions.filter((a) => a.definitionId === def.definitionId);
  return (T[name] = acts.some((a) => a.effectProgram && a.effectProgram.steps.some((s) => s.op === "switchActive")
    && !JSON.stringify(a.effectProgram.steps).includes('"opponent"')));
}

/**
 * 手元の手段で need（足りないタイプの並び）を払えるか。数え切れる組み合わせを全部試す。
 * res: { manual 手貼りの回数, hand [[タイプ…]…], tanka 夜のタンカの枚数, trash [タイプ], crispin アカマツの回数, unseen [タイプ], sw つけかえの枚数, donors [タイプ], dance みどりのまいの回数 }
 */
export function canPay(need, res) {
  if (!need.length) return true;
  const [t, ...rest] = [...need].sort((a, b) => (a === "colorless") - (b === "colorless"));
  const ok = (types) => t === "colorless" || types.includes(t);
  const without = (a, i) => a.filter((_, j) => j !== i);
  if (res.manual > 0 && res.hand.some((h, i) => ok(h) && canPay(rest, { ...res, manual: res.manual - 1, hand: without(res.hand, i) }))) return true;
  if (res.manual > 0 && res.tanka > 0 && res.trash.some((x, i) => ok([x]) && canPay(rest, { ...res, manual: res.manual - 1, tanka: res.tanka - 1, trash: without(res.trash, i) }))) return true;
  if (res.dance > 0 && ok(["grass"])) {
    const i = res.hand.findIndex((h) => h.length === 1 && h[0] === "grass");
    if (i >= 0 && canPay(rest, { ...res, dance: res.dance - 1, hand: without(res.hand, i) })) return true;
  }
  if (res.sw > 0 && res.donors.some((x, i) => ok([x]) && canPay(rest, { ...res, sw: res.sw - 1, donors: without(res.donors, i) }))) return true;
  if (res.crispin > 0) { // ちがうタイプ2枚まで: 1枚は手札、残りを付ける
    for (const x of uniq(res.unseen)) {
      const ys = uniq(res.unseen).filter((y) => y !== x);
      if (ok([x]) && [null, ...ys].some((y) => canPay(rest, { ...res, crispin: res.crispin - 1, hand: y ? [...res.hand, [y]] : res.hand }))) return true;
      if (res.manual > 0 && ok([x]) && canPay(rest, { ...res, crispin: res.crispin - 1, manual: res.manual - 1 })) return true;
    }
  }
  return false;
}

/** 次の自分の番までに使える手段。midTurn: 自分の番の途中（この番の手貼りやサポートがまだ残っているかもしれない） */
function resources(win, S, view, key, p, midTurn) {
  const side = view[key], hand = side.hand.map((c) => c.name);
  const n = (name) => hand.filter((x) => x === name).length;
  const turns = (usedNow) => (midTurn && !usedNow ? 1 : 0) + 1;
  const own = S[key];
  return {
    manual: turns(side.attachedTurn),
    hand: side.hand.filter((c) => c.kind === "energy").map((c) => (win.catalogCanAttachEnergy(c.name, p) ? unitsOfCard(win, view, p, c.name)[0].types : null)).filter(Boolean),
    tanka: n("夜のタンカ"),
    trash: side.trash.filter((c) => c.kind === "energy" && isBasicEnergy(c.name)).map((c) => win.energyType(c.name)),
    crispin: Math.min(n("アカマツ"), turns(side.supporterUsed || view.attackBanFor === key)),
    unseen: Array.from(own.deck).concat(Array.from(own.prizes)).filter((c) => isBasicEnergy(c.name)).map((c) => win.energyType(c.name)),
    sw: n("エネルギーつけかえ"),
    donors: field(side).filter((x) => x.p !== p).flatMap((x) => (x.p.energies || []).map(eName).filter(isBasicEnergy).map((e) => win.energyType(e))),
    dance: p.name === "オーガポン みどりのめんex" ? turns(p.abilityUsed) : 0,
  };
}

/** 場のスタジアムの効果で、前に出た p をベンチと入れ替えられるか（プリズムタワーなど）。次の自分の番のつもりで調べる */
function grantedSwitch(win, view, key, p) {
  const side = view[key], keep = [side.active, side.bench, view.phase, view.pending];
  side.bench = win.JSON.parse("[]");
  for (const x of [keep[0], ...keep[1]]) if (x && x !== p) side.bench.push(x);
  side.active = p; view.phase = key === "you" ? "自分の番" : "相手の番"; view.pending = null;
  try { return win.legalMoves(view, key).some((m) => m.type === "useGrantedAction" && m.action === "switchActiveWithBench" && m.legal); }
  finally { [side.active, side.bench, view.phase, view.pending] = keep; }
}

/** p が前に出たとして、次の自分の番までにワザを使える見込み／入れ替わって下がれる見込み */
export function plans(win, S, view, key, p, midTurn) {
  const side = view[key], res = resources(win, S, view, key, p, midTurn);
  const evo = side.hand.filter((c) => c.kind === "pokemon" && win.pk(c.name).evolvesFrom === win.officialCardName(p.name)).map((c) => c.name);
  const attack = [p.name, ...evo].some((f) => attacksOf(win, f).some((a) => canPay(missingFor(win, view, key, p, a, f), res)));
  const now = attacksOf(win, p.name).some((a) => !missingFor(win, view, key, p, a).length);
  const cost = win.catalogRetreatCost(view, key, p);
  const short = Math.max(0, cost - unitsOn(win, view, p).length);
  const others = field(side).filter((x) => x.p !== p);
  const chain = others.some((x) => x.p.name === "モモワロウex" && !win.catalogAbilityNegated(x.p))
    && others.some((x) => x.p.name !== "モモワロウex" && DARK_POKE(win, view, x.p));
  const escape = others.length > 0 && (grantedSwitch(win, view, key, p) || canPay(Array(short).fill("colorless"), res) || side.hand.some((c) => isSelfSwitchCard(win, c.name)) || chain);
  return { attack, now, escape, retreatCost: cost };
}

/** 相手の場のポケモンが、エネルギーをあと1個付けて、この target を1回のワザで倒せるか。倒せるワザの一覧 */
export function killers(win, view, key, target) {
  const ok = other(key), out = [];
  for (const { p } of field(view[ok])) for (const a of attacksOf(win, p.name)) {
    if (missingFor(win, view, ok, p, a).length > 1) continue;
    const est = Math.max(win.cpuEstDamage(view, ok, a, p, target, "active"), 0);
    if (est >= target.hp - target.dmg) out.push(`${p.name}「${a.n}」${est}`);
  }
  return out;
}

/** 手貼り（分類1と4）。view は写し。target に name を付けたときの前と後を比べる */
export function judgeAttach(win, view, key, target, name, deckNames, deckEnergy) {
  const opp = view[other(key)], side = view[key];
  const atks = attacksOf(win, target.name);
  const snap = () => {
    const usable = atks.map((a) => !missingFor(win, view, key, target, a).length);
    const best = (p) => (p && opp.active ? attacksOf(win, p.name).map((a) => (missingFor(win, view, key, p, a).length ? 0 : win.cpuEstDamage(view, key, a, p, opp.active, "active"))) : []);
    win.catalogRefreshMaxHp(view);
    return { usable, miss: atks.map((a) => missingFor(win, view, key, target, a).length), units: unitsOn(win, view, target).length, hp: target.hp,
      dmg: [...best(target), ...(side.active !== target ? best(side.active) : [])], dark: unitsOn(win, view, target).some((u) => u.types.includes("dark")) };
  };
  const evos = evolutionsIn(win, deckNames, target.name);
  const evoMiss = () => evos.map((n) => attacksOf(win, n).map((a) => missingFor(win, view, key, target, a, n).length));
  const cost = win.catalogRetreatCost(view, key, target);
  const b = snap(), eb = evoMiss();
  target.energies.push(win.makeAttachedEnergy({ name, kind: "energy" }));
  const a = snap(), ea = evoMiss();
  // 分類4: 付けた後の不足を、まだ付いていない自分のエネルギー（手札・山札・サイド）だけで払えるか（デッキの枚数 − 場 − トラッシュ）
  const left = { ...deckEnergy };
  for (const n of [...field(side).flatMap((x) => (x.p.energies || []).map(eName)), ...side.trash.filter((c) => c.kind === "energy").map((c) => c.name)]) left[n]--;
  const supply = Object.entries(left).filter(([n, c]) => c > 0 && win.catalogCanAttachEnergy(n, target)).flatMap(([n, c]) => Array(Math.min(c, 4)).fill(unitsOfCard(win, view, target, n)[0].types));
  const reach = (form) => attacksOf(win, form).some((x) => {
    const need = missingFor(win, view, key, target, x, form);
    return canPay(need, { manual: need.length, hand: supply, tanka: 0, trash: [], crispin: 0, unseen: [], sw: 0, donors: [], dance: 0 });
  });
  const reachSelf = reach(target.name), reachEvo = evos.some(reach);
  target.energies.pop();
  win.catalogRefreshMaxHp(view);
  const retreatHelps = b.units < cost;
  const abilityHelps = target.name === "マシマシラ" && !b.dark && a.dark;
  const out = { c1: null, c4: null, info: { retreatCost: cost, missBefore: b.miss, missAfter: a.miss, evolutions: evos } };
  if (b.usable.some(Boolean) && !a.usable.some((u, k) => u && !b.usable[k]) && !retreatHelps) {
    const evoHelps = ea.some((m, x) => m.some((v, y) => v < eb[x][y]));
    out.c1 = evos.length ? (evoHelps ? "evoHelps" : "evoNoHelp")
      : a.miss.some((m, k) => m < b.miss[k]) ? "progress"
      : a.dmg.some((d, k) => d > b.dmg[k]) || a.hp > b.hp || abilityHelps ? "otherGain"
      : !isBasicEnergy(name) && name !== "グロウ草エネルギー" ? "specialEffect" : "main";
  }
  if (atks.length && !reachSelf) out.c4 = reachEvo ? "evoReach" : abilityHelps ? "ability" : retreatHelps ? "retreatHelps" : "main";
  return out;
}

/** どうぐ（分類2） */
export function judgeTool(win, view, key, target, name) {
  const opp = view[other(key)];
  const def = win.CATALOG_SNAPSHOT.definitions.find((d) => d.name === name);
  const effs = win.CATALOG_SNAPSHOT.actions.filter((x) => x.definitionId === def.definitionId).flatMap((x) => x.continuousEffects || []);
  const KNOWN = ["retreatCost", "maxHp", "damage", "damageTaken"];
  const snap = () => { win.catalogRefreshMaxHp(view); return { retreat: win.catalogRetreatCost(view, key, target), hp: target.hp, dmg: win.catalogDamageBonus(view, key, target, "active", opp.active), cut: win.catalogDamageReduction(view, other(key), opp.active, target) }; };
  const b = snap(), had = target.tool;
  target.tool = { name };
  const a = snap();
  target.tool = had; win.catalogRefreshMaxHp(view);
  const info = { before: b, after: a };
  if (a.retreat < b.retreat || a.hp > b.hp || a.dmg > b.dmg || a.cut > b.cut) return { c2: null, info };
  if (!effs.length || effs.some((e) => !KNOWN.includes((e.modify || {}).field))) return { c2: "notJudged", info };
  return { c2: effs.some((e) => ["damage", "damageTaken"].includes(e.modify.field)) ? "conditionNotMet" : "main", info }; // くさりもち: 今どくでないだけ
}

/** 前に出す（分類3と5）。cands: 候補のポケモン（写し）、p: 選んだもの */
export function judgeFront(win, S, view, key, p, cands, midTurn) {
  const pl = plans(win, S, view, key, p, midTurn), prize = win.prizeValueOf(p.name);
  const light = cands.filter((c) => c !== p && win.prizeValueOf(c.name) === 1);
  const c3 = prize >= 2 && light.length ? (pl.attack || pl.escape ? "hasPlan" : "main") : null;
  const altPlan = cands.some((c) => c !== p && plans(win, S, view, key, c, midTurn).attack);
  const foe = view[other(key)].active; // 相手のバトルポケモンのワザのダメージを全部受けない（イワパレスの「しんぴのいしやど」など）なら、壁として別に数える
  const wall = !!foe && attacksOf(win, foe.name).length > 0 && attacksOf(win, foe.name).every((a) => win.catalogEstPrevented(view, other(key), a, foe, p, "active"));
  const c5 = pl.attack ? null : wall ? "wall" : (altPlan ? "main" : "noAlternative") + (pl.escape ? "Escape" : ""); // Escape: 攻撃はできないが、次の自分の番に下がれる
  const costs = attacksOf(win, p.name).map((a) => (a.cost || []).length);
  return { c3, c5, info: { plan: pl, prize, minCost: costs.length ? Math.min(...costs) : null, relevant3: light.length > 0 && cands.some((c) => win.prizeValueOf(c.name) >= 2) } };
}

/** ベンチに出す（分類6）。name のポケモンを出したとき */
export function judgeBench(win, view, key, name, self = null) {
  const left = view[other(key)].prizes.length, d = win.pk(name), prize = win.prizeValueOf(name);
  const risky = left <= prize;
  if (!risky) return { c6: null, info: { left, prize } };
  const t = self || { name, hp: d.hp, maxhp: d.hp, dmg: 0, energies: [] };
  const by = killers(win, view, key, t);
  if (!by.length) return { c6: null, info: { left, prize, risky } };
  const mine = field(view[key]).map((x) => x.p).filter((q) => q !== self);
  const ready = mine.some((q) => attacksOf(win, q.name).some((a) => (a.cost || []).length && (a.dmg > 0 || a.formula) && !missingFor(win, view, key, q, a).length));
  const already = mine.some((q) => win.prizeValueOf(q.name) >= left && killers(win, view, key, q).length > 0);
  return { c6: ready ? "attackerReady" : "main", info: { left, prize, risky, by: by.slice(0, 4), already, benchEmpty: mine.length <= 1 } };
}

const pokeText = (p) => (p ? `${p.name} ${p.hp - p.dmg}/${p.hp}${(p.energies || []).length ? "[" + p.energies.map((e) => eName(e).replace(/^基本|エネルギー$/g, "")).join("") + "]" : ""}${p.tool ? "{" + p.tool.name + "}" : ""}${(p.conditions || []).length ? "<" + p.conditions.join(",") + ">" : ""}` : "なし");
function boardText(view, key) {
  const f = (k) => { const s = view[k]; return { active: pokeText(s.active), bench: s.bench.map(pokeText), prizes: s.prizes.length, hand: k === key ? s.hand.map((c) => c.name) : s.hand.length, deck: s.deckCount, trashEnergy: s.trash.filter((c) => c.kind === "energy").map((c) => c.name) }; };
  return { turn: view.turn, ownTurns: view[key].ownTurns, stadium: view.stadium || null, attachedTurn: !!view[key].attachedTurn, supporterUsed: !!view[key].supporterUsed, self: f(key), opp: f(other(key)) };
}
function moveText(view, key, m) {
  if (!m) return "番を終わる";
  const side = view[key], tgt = m.type === "attachTool" ? at(side, m.targetZone, m.targetIdx) : m.target ? at(side, m.target.zone, m.target.idx) : m.type === "retreat" && m.benchIndex != null ? side.bench[m.benchIndex] : null;
  return m.type + ":" + (m.attackName || m.stadiumName || m.cardName || (m.handIndex != null && side.hand[m.handIndex] ? side.hand[m.handIndex].name : "")) + (tgt ? "→" + tgt.name : "");
}

/** 罰の対象（WP2-TRAIN-5 の D）: 分類1・3・4・5 の厳しい定義。[分類, 札] */
export const PENALTY_TAGS = [["c1", "main"], ["c3", "main"], ["c4", "main"], ["c5", "main"]];

// tapInfo: 判断環境が、いまの判断の番号を返す関数（{ seq, auto }）。あれば、罰の対象に当たった判断を moves に残す。
// seq が null で auto が true は、選ぶ余地が無く自動で決まった判断
// tapInfo の alts（[{ id, ret }]）があれば、同じ盤面でその候補を選んだときの判定だけを alts に残す（同じ盤面の比較。数には入れない）
export function attachBadMoveProbe(win, { decks, details = null, tapInfo = null } = {}) {
  const inner = win.__decisionTap || null;
  const mk = () => ({ n: {}, k: {}, by: {} });
  const R = { you: mk(), cpu: mk() }, ex = [], errors = {}, moves = [], alts = [];
  let tap = null;
  const names = {}; for (const k of ["you", "cpu"]) names[k] = uniq(decks[k].cards.map((c) => win.normalizeCardName(c.name)));
  const energy = {};
  for (const k of ["you", "cpu"]) { energy[k] = {}; for (const c of decks[k].cards) if (c.kind === "energy") energy[k][win.normalizeCardName(c.name)] = (energy[k][win.normalizeCardName(c.name)] || 0) + c.count; }
  let pending = null, known = new WeakSet(), match = null;
  const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };
  const keep = (key, cls, tag) => details && details.side === key && /^c\d$/.test(cls) && (tag === "main" || details.allTags) && ex.filter((e) => e.cls === cls && e.tag === tag).length < (details.perClass || 1);
  // ev: { key, denom: [分母の名前], hits: [[分類, 札, 情報, ポケモン名]], view, chosen, cands }
  function commit(ev) {
    const r = R[ev.key];
    for (const d of ev.denom) bump(r.n, d);
    if (tapInfo) {
      const cls = penaltyClasses(ev);
      if (cls.length) moves.push({ key: ev.key, cls, seq: ev.tap ? ev.tap.seq : null, auto: ev.tap ? ev.tap.auto : false });
    }
    for (const [cls, tag, info, name] of ev.hits) {
      if (!tag) continue;
      bump(r.k, cls + "." + tag); bump(r.by, cls + "." + tag + "|" + name);
      if (keep(ev.key, cls, tag)) ex.push({ cls, tag, key: ev.key, name, info, chosen: ev.chosen, cands: ev.cands, board: boardText(ev.view, ev.key) });
    }
  }
  const penaltyClasses = (ev) => PENALTY_TAGS.filter(([c, t]) => ev.hits.some((h) => h[0] === c && h[1] === t)).map(([c]) => c);
  const viewOf = (key) => win.projectView(win.S, key);
  function front(key, view, p, cands, midTurn, route, chosen, extraDenom = []) {
    const j = judgeFront(win, win.S, view, key, p, cands, midTurn);
    const info = { ...j.info, route }, promo = route === "promote";
    const hits = [["c3", j.c3 && (promo ? j.c3 : "move_" + j.c3), info, p.name], ["c5", j.c5, info, p.name], ["c5" + route, j.c5, info, p.name]];
    if (j.c5 && j.info.minCost === 2) hits.push(["c5two", j.c5, info, p.name]);
    if (j.c5 && j.info.prize >= 2) hits.push(["c5heavy", j.c5, info, p.name]);
    const denom = ["front", "front_" + route, ...extraDenom];
    if (j.info.relevant3) denom.push(promo ? "promoteMixed" : "moveMixed");
    if (j.info.minCost === 2) denom.push("frontTwo");
    return { key, denom, hits: hits.filter((h) => h[1]), view, chosen, cands: cands.map(pokeText) };
  }
  function onAction(rec, mv) {
    const key = rec.actor;
    if (!mv) return null;
    const view = viewOf(key), side = view[key], cands = rec.legal.filter((m) => m.legal).map((m) => moveText(view, key, m)), chosen = moveText(view, key, mv);
    const card = mv.handIndex != null ? side.hand[mv.handIndex] : null;
    if (mv.type === "attachEnergy") {
      const tg = mv.target || { zone: "active", idx: 0 }, p = at(side, tg.zone, tg.idx);
      const j = judgeAttach(win, view, key, p, card.name, names[key], energy[key]), info = { ...j.info, energy: card.name };
      return { key, denom: ["attach"], hits: [["c1", j.c1, info, p.name], ["c4", j.c4, info, p.name]], view, chosen: `${card.name}→${p.name}`, cands };
    } else if (mv.type === "attachTool") {
      const p = at(side, mv.targetZone, mv.targetIdx), j = judgeTool(win, view, key, p, card.name);
      return { key, denom: ["tool"], hits: [["c2", j.c2, { ...j.info, tool: card.name }, p.name]], view, chosen: `${card.name}→${p.name}`, cands };
    } else if (mv.type === "retreat") {
      return front(key, view, side.bench[mv.benchIndex || 0], side.bench.slice(), true, "retreat", chosen);
    } else if (mv.type === "useGrantedAction" && mv.targetIdx >= 0) {
      return front(key, view, side.bench[mv.targetIdx], side.bench.slice(), true, "switch", chosen);
    } else if (mv.type === "playBasic") {
      const j = judgeBench(win, view, key, card.name), denom = ["bench"];
      if (j.info.risky) denom.push("benchRisky");
      const hits = [["c6", j.c6, j.info, card.name]];
      if (j.c6 && !j.info.already) hits.push(["c6new", j.c6, j.info, card.name]);
      return { key, denom, hits, view, chosen, cands, card: card.name };
    }
    return null;
  }
  /** 効果の選択: 自分の入れ替え（いれかえ、しはいのくさり）と、効果でエネルギーを付ける先 */
  function onChoose(rec, values, dry = false) {
    const act = rec.ctx && win.CATALOG_SNAPSHOT.actions.find((a) => a.id === rec.ctx.actionId);
    const v = values && values[0];
    if (!act || !act.effectProgram || (rec.effectOwner && rec.effectOwner !== rec.actor) || !v || !v.__pokeRef || v.sideKey !== rec.actor) return null;
    const flat = []; (function walk(ss) { for (const s of ss || []) { flat.push(s); if (s.steps) walk(s.steps); } })(act.effectProgram.steps);
    const key = rec.actor, sel = flat.find((s) => (s.op === "choosePokemon" || s.op === "chooseTarget") && s.target);
    if (!sel) return null;
    if (v.zone === "bench" && flat.some((s) => s.op === "switchActive" && s.withPokemon === "$" + sel.bind)) {
      const view = viewOf(key), b = view[key].bench;
      const cands = rec.spec && rec.spec.candidates ? Array.from(rec.spec.candidates).map((c) => b[(c.value || c).idx]).filter(Boolean) : b.slice();
      return front(key, view, b[v.idx], cands.length ? cands : b.slice(), true, "switch", rec.ctx.actionName + "→" + b[v.idx].name);
    }
    const st = flat.find((s) => s.op === "attachEnergy");
    if (!st) return null;
    const ref = String(Array.isArray(st.cards) ? st.cards[0] : st.cards).replace("$", ""), got = rec.ctx.vars && rec.ctx.vars[ref];
    const item = Array.isArray(got) || (got && got.length != null && typeof got !== "string") ? got[0] : got;
    const e = item && (item.name || (item.card && item.card.name));
    if (!e) { if (!dry) bump(R[key].n, "effectAttachUnjudged"); return null; } // ガラスのラッパは、付ける先を選んだ後でカードを選ぶ
    const view = viewOf(key), p = at(view[key], v.zone, v.idx), j = judgeAttach(win, view, key, p, e, names[key], energy[key]);
    return { key, denom: ["effectAttach"], hits: [["c4effect", j.c4, { ...j.info, energy: e }, p.name]], view, chosen: `${rec.ctx.actionName}: ${e}→${p.name}`, cands: field(view[key]).map((x) => pokeText(x.p)) };
  }
  /** なかよしポフィンなどの効果でベンチに出たポケモン（手札から出したもの以外）を、次の判断の時点で見つける */
  function scanBench() {
    for (const key of ["you", "cpu"]) {
      const side = win.S[key];
      const fresh = field(side).filter((x) => !known.has(x.p));
      for (const x of fresh) known.add(x.p);
      if (!win.S.setupComplete || !match.ready) continue;
      for (const x of fresh) {
        if (pending && pending.card && !pending.seen && pending.key === key && pending.card === x.p.name) { pending.seen = true; continue; } // 手札から出したもの（onAction で判定済み）
        if (x.zone !== "bench") continue;
        const view = viewOf(key), j = judgeBench(win, view, key, x.p.name, view[key].bench[x.idx]);
        commit({ key, denom: j.info.risky ? ["benchEffect", "benchEffectRisky"] : ["benchEffect"], hits: [["c6effect", j.c6, j.info, x.p.name]], view, chosen: "効果でベンチへ:" + x.p.name, cands: [] });
      }
    }
    if (win.S.setupComplete) match.ready = true;
  }
  function observe(rec, ret) {
    tap = tapInfo ? tapInfo() : null;
    const S = win.S;
    if (!S || S.matchId === "lookahead" || !S.you || !S.cpu) return;
    if (!match || match.id !== S.matchId || match.S !== S) { match = { id: S.matchId, S, ready: false }; known = new WeakSet(); pending = null; }
    if (rec.kind === "note") { if (rec.note === "actionRejected") { pending = null; bump(errors, "rejected"); } return; }
    if (rec.kind === "actionApplied") {
      scanBench();
      if (pending) commit(pending);
      pending = null;
      return;
    }
    scanBench();
    if (rec.kind === "action") pending = null;
    const ev = judge(rec, ret);
    if (rec.kind === "action") { pending = ev; if (pending) pending.tap = tap; }
    else if (ev) commit({ ...ev, tap });
    if (tap && tap.alts) alts.push({ seq: tap.seq, key: rec.actor, j: tap.alts.map((a) => { const x = judge(rec, a.ret, true); return { id: a.id, rel: !!x && x.denom.some((d) => d === "attach" || d === "front"), cls: x ? penaltyClasses(x) : [] }; }) });
  }
  /** この判断で ret を選んだときの判定（盤面も数も変えない。dry でなければ、判定しなかった理由だけは数える） */
  function judge(rec, ret, dry = false) {
    const S = win.S, over = ret && ret.override;
    if (rec.kind === "action") return onAction(rec, over ? ret.move : rec.chosen);
    if (rec.kind === "promote") {
      if (!S[other(rec.actor)].prizes.length) { if (!dry) bump(R[rec.actor].n, "promoteDecided"); return null; } // 相手がサイドを取り切った後（勝敗は決まっている）
      if (rec.cands.length < 2) { if (!dry) bump(R[rec.actor].n, "promoteForced"); return null; }
      const key = rec.actor, view = viewOf(key), b = view[key].bench, i = over ? ret.value : rec.chosenIdx;
      const own = (key === "you") === (S.phase === "自分の番");
      return front(key, view, b[i], b.slice(), rec.path === "catalogKO" && own, "promote", "繰り上げ→" + b[i].name);
    }
    return rec.spec ? onChoose(rec, over ? ret.values : rec.chosenValues, dry) : null;
  }
  win.__decisionTap = function (rec) {
    const ret = inner ? inner(rec) : undefined;
    try { observe(rec, ret); } catch (e) { bump(errors, "exception:" + String((e && e.stack) || e).split("\n").slice(0, 2).join(" ")); }
    return ret;
  };
  return { result: () => ({ sides: R, examples: ex, errors, ...(tapInfo ? { moves, alts } : {}) }) };
}
