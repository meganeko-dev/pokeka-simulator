// カタログ効果の選択の候補（WP-1B B3）。仕様書 docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md 第2.2節・第2.4節・第2.7節・第2.8節
//
// 対象の判断種別（段階計画 第3節の B3）:
//   search, lookTop, chooseCards, energyUnits, choosePokemon, chooseOption  … requestSelection の CPU の経路
//   chooseNumber, optional（進化したときの特性を含む）, handCost, mightyChange, promote（E-16。path が catalogKO のものだけ）
//
// 候補の作り方は2つ（order）:
//   'compat'  互換モード。エンジンが作った候補の並びのまま、1枚ずつ別の候補にする（候補ID は c0, c1, …）。
//             段階計画の「まず従来の順のまま外に出し、C1 を確かめる」のためだけに使う。候補ID が山札の位置に依るので、学習には使わない。
//   'stable'  安定順（既定）。候補ID と並びを、カード定義ID と重複数で決める（第2.4節）。
//             - 山札・手札・トラッシュ・山札の上から見たカード: 同じ定義のカードは、重複数（count）付きの1候補にまとめる。
//               山札の順（内部の順）は候補ID にも並びにも入らない。
//             - 付いているエネルギー: 付いているポケモン（個体の番号）と定義で1候補にまとめる。
//             - 場のポケモン、どうぐ、スタジアム: まとめない（個体の番号）。
//             - 並び: 候補の種類 → 定義ID → 公開位置（自分が先、バトル場 0・ベンチ 1〜5）→ 個体の番号。
//
// 戻す規則（候補ID → エンジンの物）: まとめた候補では、その定義のカードのうち、まだ選んでいないものの中で
// エンジンの候補の並び（内部の順）の先頭を使う（第2.4節の案A。乱数を使わない）。
// 重複数は、その候補を選んだ回数だけ減る（同じ候補を重複数まで選べる）。
//
// エンジンの盤面は読むだけで、変えない。
import { defIdOf } from "./action-candidates.mjs";

export const EFFECT_KINDS = ["search", "lookTop", "chooseCards", "energyUnits", "choosePokemon", "chooseNumber", "chooseOption",
  "optional", "handCost", "mightyChange", "promote"];

/** B4 で口を付けた種別（準備・繰り上げ・サイドの位置・ベンチ上限の超過・にげるコストの支払い） */
export const SETUP_KO_KINDS = ["firstPlayer", "extraDraw", "setupActive", "setupBench", "prizePosition", "benchOverflow", "retreatPayment"];

/** B3・B4 で口を付けた記録か（promote は E-16 の catalogKO と、B4 の K-03 の attackKO） */
// WP-1B B5（移行のコミット）: 旧処理から移したカードの選択は、まだ影の記録のまま。判断の口は次のコミットで付ける
// （仕様書: 移すことと判断の口とを、同じコミットに入れない）
export const B5_HOLD = ["ハイパーボール", "シアノ", "ふしぎなアメ"];
const heldB5 = (rec) => B5_HOLD.includes(rec.cardName || (rec.ctx && rec.ctx.actionName));
export function isPortedEffect(rec) {
  if (!rec) return false;
  if (heldB5(rec)) return false;
  if (SETUP_KO_KINDS.includes(rec.kind)) return true;
  if (!EFFECT_KINDS.includes(rec.kind)) return false;
  if (rec.kind === "promote") return rec.path === "catalogKO" || rec.path === "attackKO";
  if (rec.kind === "chooseNumber") return !rec.spec; // CPU の経路（requestSelection を通らない）
  if (rec.kind === "optional" || rec.kind === "mightyChange") return !rec.spec;
  return true;
}

const TYPE_RANK = { pokemon: 0, energy: 1, tool: 2, stadium: 3, card: 4, prize: 5, option: 6, number: 7, use: 8, decline: 9 };
const other = (k) => (k === "you" ? "cpu" : "you");
const posOf = (zone, idx) => (zone === "active" ? 0 : idx + 1);

function locatePoke(S, obj) {
  for (const k of ["you", "cpu"]) {
    if (S[k].active === obj) return { sideKey: k, zone: "active", idx: 0 };
    const i = S[k].bench.indexOf(obj);
    if (i >= 0) return { sideKey: k, zone: "bench", idx: i };
  }
  return null;
}
function zoneOfCard(S, card) {
  for (const k of ["you", "cpu"]) for (const z of ["deck", "hand", "trash", "prizes"]) {
    const arr = S[k][z];
    if (Array.isArray(arr) && arr.indexOf(card) >= 0) return { sideKey: k, zone: z };
  }
  return { sideKey: null, zone: "unknown" };
}

/** エンジンの候補の値1つを、候補の記述にする。group が同じものは1候補にまとめる */
function describeValue(win, actor, kind, v, ents) {
  const S = win.S;
  const rel = (k) => (k === actor ? "me" : "opp");
  if (typeof v === "string") return { type: "option", group: "opt:" + v, payload: { option: v } };
  if (typeof v === "number") return { type: "number", group: "n" + v, payload: { n: v } };
  if (v && v.__pokeRef) {
    const obj = v.zone === "active" ? S[v.sideKey].active : S[v.sideKey].bench[v.idx];
    const e = ents.of(obj);
    return { type: "pokemon", group: "p" + e, defId: defIdOf(win, v.name), sortPos: [rel(v.sideKey) === "me" ? 0 : 1, posOf(v.zone, v.idx)], ent: e,
      payload: { name: v.name, definitionId: defIdOf(win, v.name), owner: rel(v.sideKey), position: posOf(v.zone, v.idx), entity: "p" + e,
        hp: obj ? obj.hp : null, dmg: obj ? obj.dmg : null } };
  }
  if (v && v.__energy) {
    const holder = v.fromPoke, e = ents.of(holder), loc = locatePoke(S, holder), name = v.name || null;
    return { type: "energy", group: "e" + e + ":" + defIdOf(win, name), defId: defIdOf(win, name),
      sortPos: loc ? [rel(loc.sideKey) === "me" ? 0 : 1, posOf(loc.zone, loc.idx)] : [9, 9], ent: e,
      payload: { name, definitionId: defIdOf(win, name), holder: "p" + e, holderOwner: loc ? rel(loc.sideKey) : null, holderPosition: loc ? posOf(loc.zone, loc.idx) : null } };
  }
  if (v && v.__tool) {
    const holder = v.fromPoke, e = ents.of(holder), loc = locatePoke(S, holder);
    return { type: "tool", group: "t" + e, defId: defIdOf(win, v.name), sortPos: loc ? [rel(loc.sideKey) === "me" ? 0 : 1, posOf(loc.zone, loc.idx)] : [9, 9], ent: e,
      payload: { name: v.name, definitionId: defIdOf(win, v.name), holder: "p" + e } };
  }
  if (v && v.__prize) {
    // サイドの位置（B4）。中身が分かる位置だけを1つずつの候補にする。分からない位置は区別しない（1候補にまとめる）
    // 並び: 分かる位置を位置の順に先に、分からない位置のまとまりを最後に（定義ID では並べない。位置そのものが同一性）
    if (v.known) return { type: "prize", group: "prize:" + v.pos, defId: "", sortPos: [0, v.pos], payload: { position: v.pos, name: v.known, definitionId: defIdOf(win, v.known), known: true } };
    return { type: "prize", group: "prize:unknown", defId: "~", sortPos: [1, 0], payload: { known: false } };
  }
  if (v && v.__stadium) return { type: "stadium", group: "stadium:" + defIdOf(win, v.name), defId: defIdOf(win, v.name), payload: { name: v.name, definitionId: defIdOf(win, v.name) } };
  if (v && typeof v === "object" && v.name) {
    const z = zoneOfCard(S, v);
    const zone = kind === "lookTop" ? "top" : z.zone;
    const owner = z.sideKey ? rel(z.sideKey) : "me";
    return { type: "card", group: zone + "." + owner + ":" + defIdOf(win, v.name), defId: defIdOf(win, v.name), sortPos: [owner === "me" ? 0 : 1, 0],
      payload: { name: v.name, definitionId: defIdOf(win, v.name), zone, owner } };
  }
  return { type: "card", group: "x:" + String(v), payload: {} };
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function cmpArr(a = [], b = []) { for (let i = 0; i < Math.max(a.length, b.length); i++) { const c = cmp(a[i] ?? -1, b[i] ?? -1); if (c) return c; } return 0; }

/**
 * 値の列（エンジンの並び）から候補を作る。
 * 返り値: { candidates: [{candidateId, kind, payload, count}], groupOf: Map(値 → 候補ID), members: Map(候補ID → [値…]) }
 */
function buildFromValues(win, actor, kind, values, ents, order, extraOf) {
  const groupOf = new Map(), members = new Map(), info = new Map();
  values.forEach((v, i) => {
    const d = order === "compat" ? { ...describeValue(win, actor, kind, v, ents), group: "c" + i } : describeValue(win, actor, kind, v, ents);
    groupOf.set(v, d.group);
    if (!members.has(d.group)) { members.set(d.group, []); info.set(d.group, { d, first: i }); }
    members.get(d.group).push(v);
  });
  let ids = [...members.keys()];
  if (order !== "compat") {
    ids.sort((a, b) => {
      const A = info.get(a).d, B = info.get(b).d;
      return cmp(TYPE_RANK[A.type] ?? 9, TYPE_RANK[B.type] ?? 9) || cmp(A.defId || "", B.defId || "") || cmpArr(A.sortPos, B.sortPos) || cmp(A.ent || 0, B.ent || 0) || cmp(a, b);
    });
  }
  const candidates = ids.map((id) => {
    const { d } = info.get(id), n = members.get(id).length;
    const payload = { ...d.payload, ...(extraOf ? extraOf(members.get(id)[0]) : {}) };
    if (order !== "compat") payload.count = n;
    return { candidateId: id, kind: d.type, payload, count: order === "compat" ? 1 : n };
  });
  return { candidates, groupOf, members };
}

function effectContextOf(rec) {
  const ctx = rec.ctx;
  if (!ctx || !Array.isArray(ctx.stack)) return null;
  // 繰り返しの何回目か: いちばん内側の repeat の枠（total と残り left）から。重ねて集める選択（accumulate）は、集めた数
  let ri = null, repeatTotal = null;
  for (let i = ctx.stack.length - 1; i >= 0; i--) {
    const fr = ctx.stack[i];
    if (fr.kind === "repeat" && fr.data && fr.data.total != null) { repeatTotal = fr.data.total; ri = fr.data.total - fr.data.left; break; }
  }
  if (ri == null && rec.spec && rec.spec.repeatIndex != null) ri = rec.spec.repeatIndex;
  return {
    programStack: ctx.stack.map((fr) => ({ actionId: ctx.actionId || null, stepIndex: fr.i - 1, op: fr.i > 0 && fr.steps[fr.i - 1] ? fr.steps[fr.i - 1].op : null, frame: fr.kind })),
    depth: ctx.stack.length, optional: (ctx.optionalDepth || 0) > 0, repeatIndex: ri, repeatTotal,
  };
}

/**
 * 外に出す判断の形を作る。
 * 返り値: { kind, subtype, actor, effectOwner, source, effectContext, candidates, selectionConstraints, teacherChoice,
 *          autoResolvedReason, toEngine(ids) → タップの返り値, executedIds(values) → 候補ID の列 }
 */
export function buildEffectDecision(win, rec, ents, { order = "stable" } = {}) {
  const kind = rec.kind, actor = rec.actor;
  const ctx = rec.ctx || null;
  const base = {
    kind, subtype: rec.subtype || (rec.kind === "promote" ? rec.path : null), actor,
    effectOwner: rec.effectOwner || actor,
    source: ctx ? { actionId: ctx.actionId || null, actionName: ctx.actionName || null } : (rec.actionId ? { actionId: rec.actionId, actionName: rec.actionName || null } : null),
    effectContext: effectContextOf(rec),
  };
  const winArr = (xs) => { const a = win.JSON.parse("[]"); for (const x of xs) a.push(x); return a; }; // エンジンの世界の配列にする
  let built, teacherValues, min = 1, max = 1, exact = true, ordered = false, allowDecline = false, unitsNeed = null, toValue, combos = null;

  if (rec.empty) {
    // 候補0件（サーチで選べるカードが無い）。判断は出さず、記録だけ（autoResolvedReason: empty）
    built = { candidates: [], groupOf: new Map(), members: new Map() };
    teacherValues = []; min = 0; max = 0;
    toValue = () => undefined;
  } else if (rec.spec) {
    // requestSelection の CPU の経路
    const sp = rec.spec;
    const values = (sp.candidates || []).filter((c) => !c.disabled).map((c) => c.value);
    const unitsOf = new Map((sp.candidates || []).map((c) => [c.value, c.units]));
    built = buildFromValues(win, actor, kind, values, ents, order, kind === "energyUnits" ? (v) => ({ units: unitsOf.get(v) || 1 }) : null);
    teacherValues = rec.chosenValues || [];
    min = sp.min == null ? 0 : sp.min; max = sp.max == null ? 1 : sp.max;
    if (sp.mustPick) min = Math.max(min, 1);
    exact = !!sp.exact; ordered = !!sp.ordered;
    if (kind === "energyUnits" && sp.unitsNeed != null) unitsNeed = sp.unitsNeed;
    toValue = (vals) => ({ override: true, values: winArr(vals) });
  } else if (kind === "chooseNumber") {
    const values = []; for (let v = rec.min | 0; v <= (rec.max | 0); v++) values.push(v);
    built = buildFromValues(win, actor, kind, values, ents, order === "compat" ? "compat" : "stable");
    teacherValues = [rec.chosenN];
    toValue = (vals) => ({ override: true, value: vals[0] });
  } else if (kind === "optional" || kind === "mightyChange") {
    const ids = order === "compat" ? ["c0", "c1"] : ["USE", "DECLINE"];
    built = {
      candidates: [{ candidateId: ids[0], kind: "use", payload: {}, count: 1 }, { candidateId: ids[1], kind: "decline", payload: {}, count: 1 }],
      groupOf: new Map([["use", ids[0]], ["decline", ids[1]]]), members: new Map([[ids[0], ["use"]], [ids[1], ["decline"]]]),
    };
    teacherValues = [rec.chosen === "decline" ? "decline" : "use"];
    allowDecline = true;
    toValue = (vals) => ({ override: true, value: vals[0] });
  } else if (kind === "handCost") {
    const hand = Array.from(rec.cands || []);
    built = buildFromValues(win, actor, kind, hand, ents, order);
    teacherValues = (rec.chosenIdxs || []).map((i) => hand[i]);
    min = max = rec.n | 0; exact = true;
    toValue = (vals) => ({ override: true, values: winArr(vals.map((c) => hand.indexOf(c))) });
  } else if (kind === "promote") {
    const bench = Array.from(rec.cands || []);
    const S = win.S, refs = bench.map((p, i) => ({ __pokeRef: true, sideKey: actor, zone: "bench", idx: i, name: p.name }));
    built = buildFromValues(win, actor, kind, refs, ents, order);
    teacherValues = [refs[rec.chosenIdx]];
    toValue = (vals) => ({ override: true, value: refs.indexOf(vals[0]) });
    void S;
  } else if (kind === "firstPlayer") {
    // コインに勝った側（actor）から見て、先攻か後攻か
    const ids = order === "compat" ? ["c0", "c1"] : ["opt:first", "opt:second"];
    built = {
      candidates: [{ candidateId: ids[0], kind: "option", payload: { option: "first" }, count: 1 }, { candidateId: ids[1], kind: "option", payload: { option: "second" }, count: 1 }],
      groupOf: new Map([["first", ids[0]], ["second", ids[1]]]), members: new Map([[ids[0], ["first"]], [ids[1], ["second"]]]),
    };
    teacherValues = [rec.chosen === actor ? "first" : "second"];
    toValue = (vals) => ({ override: true, value: vals[0] === "first" ? actor : other(actor) });
  } else if (kind === "extraDraw") {
    // 相手のマリガンによる追加ドローの枚数（0〜上限）。相手のマリガン1回につき1判断（上限0なら1通り）
    const values = []; for (let v = 0; v <= (rec.max | 0); v++) values.push(v);
    built = buildFromValues(win, actor, kind, values, ents, order === "compat" ? "compat" : "stable");
    teacherValues = [rec.chosenN];
    toValue = (vals) => ({ override: true, value: vals[0] });
  } else if (kind === "setupActive" || kind === "setupBench") {
    // 準備の配置。手札のたねポケモンを定義ID と重複数でまとめる。戻す規則: 手札の並びで、まだ選んでいないものの先頭
    const hand = Array.from(win.S[actor].hand);
    const cands = Array.from(rec.cands || []);
    const values = hand.filter((c) => cands.indexOf(c) >= 0);
    built = buildFromValues(win, actor, kind, values, ents, order);
    if (kind === "setupActive") {
      teacherValues = [cands[rec.chosenIdx | 0]];
      toValue = (vals) => ({ override: true, value: vals[0] });
    } else {
      teacherValues = Array.from(rec.chosen || []);
      min = 0; max = rec.benchLimit != null ? rec.benchLimit : 5; exact = false; ordered = true; // 選んだ順がベンチの並び
      toValue = (vals) => ({ override: true, values: winArr(vals) });
    }
  } else if (kind === "prizePosition") {
    // サイドを取る位置。中身が正当に分かる位置（rec.known: [{pos, name}]）だけを区別する。今のカタログには位置が分かる効果が無い
    const n = rec.nPrizes | 0, known = new Map((rec.known || []).map((k) => [k.pos, k.name]));
    const refs = []; for (let i = 0; i < n; i++) refs.push({ __prize: true, pos: i, known: known.get(i) || null });
    built = buildFromValues(win, actor, kind, refs, ents, order);
    teacherValues = Array.from(rec.chosen || []).map((pos) => refs[pos]);
    min = max = teacherValues.length; exact = true;
    toValue = (vals) => ({ override: true, values: winArr(vals.map((r) => r.pos)) });
  } else if (kind === "benchOverflow") {
    const bench = Array.from(rec.cands || []);
    const refs = bench.map((p, i) => ({ __pokeRef: true, sideKey: actor, zone: "bench", idx: i, name: p.name }));
    built = buildFromValues(win, actor, kind, refs, ents, order);
    teacherValues = Array.from(rec.chosen || []).map((p) => refs[bench.indexOf(p)]);
    min = max = rec.excess != null ? rec.excess : teacherValues.length; exact = true;
    toValue = (vals) => ({ override: true, values: winArr(vals.map((r) => bench[r.idx])) });
  } else if (kind === "retreatPayment") {
    // にげるコストの支払い。同じポケモンに付いた同じ定義のエネルギーを1候補にまとめる。
    // 戻す規則: 付いたのが新しい順（教師 catalogRetreatPayment が見る順）で、まだ選んでいないものの先頭
    const p = rec.poke, recs = Array.from(rec.cands || []);
    const us = win.catalogEnergyUnits(win.S, p);
    const unitsOfRec = (r) => us.filter((u) => u.record === r).length;
    const refs = recs.slice().reverse().map((r) => ({ __energy: true, fromPoke: p, name: win.attachedEnergyName(r), record: r, units: unitsOfRec(r) }));
    built = buildFromValues(win, actor, kind, refs, ents, order, (v) => ({ units: v.units }));
    const refOf = new Map(refs.map((x) => [x.record, x]));
    teacherValues = Array.from(rec.chosen || []).map((r) => refOf.get(r));
    combos = minimalPayments(built.candidates, rec.cost | 0);
    min = Math.min(...combos.map((c) => c.length)); max = Math.max(...combos.map((c) => c.length)); exact = false;
    toValue = (vals) => ({ override: true, values: winArr(vals.map((x) => x.record)) });
  } else {
    throw new Error("口を付けていない判断種別: " + kind);
  }

  const { candidates, groupOf, members } = built;
  const teacherChoice = teacherValues.map((v) => groupOf.get(v));
  const teacherIllegal = teacherChoice.some((x) => x == null);
  const total = candidates.reduce((a, c) => a + c.count, 0);
  const M = Math.min(max, total), m = Math.min(min, M);
  let autoResolvedReason = null;
  if (teacherIllegal) autoResolvedReason = "teacherIllegal";
  else if (!candidates.length || M <= 0) autoResolvedReason = "empty";
  else if (combos) { if (combos.length < 2) autoResolvedReason = "single"; } // にげるコスト: 最小の払い方（定義の多重集合）が1通り
  else if (kind === "setupBench") { if (!candidates.length) autoResolvedReason = "empty"; } // 0匹も選べるので、候補があれば判断
  else if (kind !== "optional" && kind !== "mightyChange" && kind !== "firstPlayer" && m === M && (candidates.length === 1 || (total === M && !(ordered && candidates.length > 1 && M > 1)))) autoResolvedReason = "single";

  /** 候補ID の列 → エンジンの値の列（戻す規則: まだ選んでいないものの中で、エンジンの並びの先頭） */
  function restore(ids) {
    const used = new Map();
    return ids.map((id) => {
      const list = members.get(id);
      if (!list) throw new Error("候補にない: " + id);
      const k = used.get(id) || 0;
      if (k >= list.length) throw new Error("重複数を超えた: " + id);
      used.set(id, k + 1);
      return list[k];
    });
  }
  return {
    ...base,
    candidates,
    selectionConstraints: { min: m, max: M, exact: exact && m === M, distinct: true, ordered, allowStop: !combos && !(exact && m === M) && m < M, allowDecline, unitsNeed, ...(combos ? { combos } : {}) },
    teacherChoice: teacherIllegal ? [] : teacherChoice,
    teacherValues,
    autoResolvedReason,
    restore,
    toEngine(ids) { return toValue(restore(ids)); },
    /** 実行された値の列を候補ID の列に戻す（照合用） */
    idsOfValues(vals) { return Array.from(vals || []).map((v) => groupOf.get(v) ?? null); },
    members,
  };
}

/**
 * にげるコストの最小の払い方（どの1枚を外しても足りなくなる選び方）を、候補ID の多重集合（並べた列）で返す（B4）。
 * candidates: [{candidateId, count, payload.units}]
 */
export function minimalPayments(candidates, cost) {
  const out = [], cur = [];
  const rec = (i, total) => {
    if (i === candidates.length) {
      if (total < cost) return;
      const used = candidates.filter((c, k) => cur[k] > 0);
      if (used.some((c) => total - (c.payload.units || 1) >= cost)) return;
      const ids = []; candidates.forEach((c, k) => { for (let j = 0; j < cur[k]; j++) ids.push(c.candidateId); });
      if (ids.length) out.push(ids);
      return;
    }
    const c = candidates[i];
    for (let n = 0; n <= c.count; n++) { cur[i] = n; rec(i + 1, total + n * (c.payload.units || 1)); if (total + n * (c.payload.units || 1) >= cost) break; }
    cur[i] = 0;
  };
  rec(0, 0);
  return out;
}
