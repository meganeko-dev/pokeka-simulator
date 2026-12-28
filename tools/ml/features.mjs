// WP-2 模倣学習の特徴量（版1）。判断の段階1つ（観測・候補）を、固定の長さの数の並びにする。
// 学習（feed.mjs → Python）と、モデルで指すとき（model-policy.mjs）の両方がこの1つの実装を使う。
// 設計: docs/cpu-ml-wp2-training-2026-12-20.md
const fs = globalThis.process?.versions?.node ? await import("node:fs") : null;
const path = globalThis.process?.versions?.node ? await import("node:path") : null;
const crypto = globalThis.process?.versions?.node ? await import("node:crypto") : null;
import * as F2 from "./features2.mjs"; // 追加の特徴量（版2、WP2-TRAIN-5）

export const FEATURE_VERSION = 1;   // 語彙のハッシュに入る。版2は版1の末尾に数を足しただけなので、語彙は同じ
export const FEATURE_VERSION_2 = 2;
export const GLOBAL2_F = 40, CAND2_F = 30; // features2.mjs の数（読み込み時に照合する）
if (F2.GLOBAL2_F !== GLOBAL2_F || F2.CAND2_F !== CAND2_F) throw new Error("features2.mjs の数の大きさが違う");
export const TYPES = ["grass", "fire", "water", "lightning", "psychic", "fighting", "dark", "metal", "dragon", "colorless", "fairy"];
export const CONDS = ["asleep", "burned", "confused", "paralyzed", "poisoned"];
export const DKINDS = ["setupActive", "setupBench", "action", "search", "choosePokemon", "promote:attackKO", "promote:catalogKO",
  "handCost", "chooseCards", "retreatPayment", "benchOverflow", "extraDraw", "lookTop", "chooseOption", "optional", "chooseNumber"];
export const CKINDS = ["card", "stop", "attachEnergy", "playTrainer", "useAbility", "retreat", "endTurn", "playBasic", "pokemon", "attack",
  "useHandAbility", "energy", "number", "attachTool", "evolve", "option", "use", "decline", "useGrantedAction", "tool"];
export const ZONES = ["hand", "deck", "trash", "top"];
export const CATS = ["pokemon", "trainer", "energy"];
export const SUBCATS = ["グッズ", "サポート", "スタジアム", "どうぐ", "基本エネルギー", "特殊エネルギー"];

export const N_SLOTS = 18;          // 自分のバトル場・ベンチ8、相手のバトル場・ベンチ8
export const SLOT_F = 32;
export const GLOBAL_F = 40;
export const CTX_F = 26;
export const CAND_F = 44;
export const CARD_F = 32;           // カードの静的な属性
// 袋（カードの集まり）: 名前 → 定義の番号の並び（0 は空き）
export const BAGS = [["selfHand", 32], ["selfTrash", 60], ["oppTrash", 60], ["selfDeck", 60], ["selfPrizes", 6], ["oppKnownHand", 10]];
export const BAG_LEN = BAGS.reduce((s, [, n]) => s + n, 0);

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const oneHot = (arr, off, list, v) => { const i = list.indexOf(v); if (i >= 0) arr[off + i] = 1; return off + list.length; };

// 語彙を固定した後に足したカード。学習済みのモデルは知らないので、同じ公式名の元のカードの番号で読む
// （HP や付いたエネルギーなど場の数は、番号とは別に実際の値が入る）。ここに無い新しいカードは 0（不明）になる
export const VOCAB_ALIASES = [{ definitionId: "riolu-svm064", name: "リオル（SVM-064）", base: "riolu" }];
export function addAliases(V) {
  for (const a of VOCAB_ALIASES) {
    const i = V.defIndex.get(a.base);
    if (i && !V.defIndex.has(a.definitionId)) { V.defIndex.set(a.definitionId, i); V.nameIndex.set(a.name, i); }
  }
  return V;
}

/**
 * 語彙: 定義ID・カード名・行動ID（1 から。0 は無し・不明）と、カードの静的な属性の表。
 * 番号は学習した時のカードの一覧（tools/ml/vocab-v1.json）で決める。カードを足しても、学習済みの重みの番号がずれないようにするため
 */
export function buildVocab(root) {
  const seed = JSON.parse(fs.readFileSync(path.join(root, "card-db/seed/decks-3-seed.json"), "utf8"));
  const fixed = JSON.parse(fs.readFileSync(path.join(root, "tools/ml/vocab-v1.json"), "utf8"));
  const inVocab = new Set(fixed.definitionIds), actInVocab = new Set(fixed.actionIds);
  const defs = seed.definitions.filter((d) => inVocab.has(d.definitionId)).sort((a, b) => (a.definitionId < b.definitionId ? -1 : 1));
  if (defs.length !== inVocab.size) throw new Error("語彙のカードがカードデータに無い");
  const defIndex = new Map(defs.map((d, i) => [d.definitionId, i + 1]));
  const nameIndex = new Map();
  for (const d of defs) if (!nameIndex.has(d.name)) nameIndex.set(d.name, defIndex.get(d.definitionId));
  const actions = seed.actions.map((a) => a.id).filter((id) => actInVocab.has(id)).sort();
  if (actions.length !== actInVocab.size) throw new Error("語彙の行動がカードデータに無い");
  const actIndex = new Map(actions.map((a, i) => [a, i + 1]));
  const cardStatic = new Float32Array((defs.length + 1) * CARD_F);
  defs.forEach((d, i) => {
    const o = (i + 1) * CARD_F; const a = cardStatic;
    let k = oneHot(a, o, CATS, d.category);
    k = oneHot(a, k, SUBCATS, d.subCategory === "ポケモンのどうぐ" ? "どうぐ" : d.subCategory);
    a[k++] = d.stage === "basic" || d.isBasicPokemon ? 1 : 0;
    a[k++] = d.stage === "stage1" ? 1 : 0;
    a[k++] = d.stage === "stage2" ? 1 : 0;
    a[k++] = (d.hp || 0) / 300;
    const types = (d.types || []).map((t) => (t === "darkness" ? "dark" : t));
    for (const t of TYPES) a[k++] = types.includes(t) ? 1 : 0;
    a[k++] = (Array.isArray(d.retreatCost) ? d.retreatCost.length : +d.retreatCost || 0) / 4;
    a[k++] = (d.prizeValue || 0) / 3;
    a[k++] = d.isPokemonEx ? 1 : 0;
    a[k++] = d.evolvesFrom ? 1 : 0;
    if (k > o + CARD_F) throw new Error("CARD_F が足りない");
  });
  const h = crypto.createHash("sha256");
  h.update(JSON.stringify([FEATURE_VERSION, defs.map((d) => d.definitionId), actions])); h.update(Buffer.from(cardStatic.buffer));
  return addAliases({ defIndex, nameIndex, actIndex, nDefs: defs.length + 1, nActs: actions.length + 1, cardStatic, hash: h.digest("hex"), rules: F2.buildRules(seed) });
}

function slotFeatures(p, out, o) {
  if (!p) return;
  out[o] = 1;
  if (p.hidden) { out[o + 1] = 1; return; }
  const hp = p.hp || 0, maxHp = p.maxHp || hp, dmg = p.damage || 0;
  let k = o + 2;
  out[k++] = hp / 300; out[k++] = maxHp / 300; out[k++] = dmg / 300; out[k++] = Math.max(0, maxHp - dmg) / 300;
  const en = p.energies || [];
  out[k++] = en.length / 5;
  for (const t of TYPES) out[k++] = en.filter((e) => e.type === t).length / 3;
  out[k++] = p.tool ? 1 : 0;
  for (const c of CONDS) out[k++] = (p.conditions || []).includes(c) ? 1 : 0;
  out[k++] = p.enteredTurnAgo === 0 ? 1 : 0;
  out[k++] = p.abilityUsed ? 1 : 0;
  out[k++] = p.attackBanned ? 1 : 0;
  out[k++] = p.attackBannedNext ? 1 : 0;
  out[k++] = p.noRetreat ? 1 : 0;
  out[k++] = p.noRetreatNext ? 1 : 0;
  out[k++] = (p.evolvedFrom || []).length / 2;
  out[k++] = (p.damageReductions || []).length ? 1 : 0;
}

/** 候補が指す場のポケモンの番号（0〜17）。無ければ -1 */
function slotRef(owner, pos) {
  if (pos == null || pos < 0 || pos > 8) return -1;
  return (owner === "opp" ? 9 : 0) + pos;
}

/**
 * 追加の数（版2）は、使うモデルのときだけ計算する。release() で元の観測を手放す（先に extra を読んでいれば、その値は残る）。
 * encodeDecision の中に書くと、中のほかの関数が使う変数ごと観測が残り、学習の並べ替えの待ち列が数万件の観測を抱え続ける。だから外に出す
 */
function withExtra(e, d, rules) {
  let extra = null, src = d;
  Object.defineProperty(e, "extra", { enumerable: false, get: () => (extra ??= rules && src ? F2.extraFeatures(src, rules) : null) });
  Object.defineProperty(e, "release", { enumerable: false, value: () => { src = null; } });
  return e;
}

/**
 * 判断の段階1つを数にする。d は判断環境の段階（または記録の判断の行）。
 * 返り値: { slotF, slotIdx(def, tool の順で 2*N_SLOTS), globalF, ctxF, idx(stadium, srcAct), bags, candF, candIdx(def, slotRef+1 の順), legal, label }
 */
export function encodeDecision(d, V) {
  const o = d.observation, g = o.global, self = o.self, opp = o.opp, dec = o.decision || {};
  const slotF = new Float32Array(N_SLOTS * SLOT_F), slotIdx = new Int32Array(N_SLOTS * 2);
  const sides = [self, opp];
  sides.forEach((s, si) => {
    const f = s.field || {};
    const list = [f.active, ...(f.bench || []).slice(0, 8)];
    list.forEach((p, j) => {
      if (!p) return;
      const n = si * 9 + j;
      slotFeatures(p, slotF, n * SLOT_F);
      if (!p.hidden) {
        slotIdx[n * 2] = V.defIndex.get(p.def) || 0;
        slotIdx[n * 2 + 1] = p.tool ? V.nameIndex.get(typeof p.tool === "string" ? p.tool : p.tool.name) || 0 : 0;
      }
    });
  });
  const globalF = new Float32Array(GLOBAL_F);
  let k = 0;
  globalF[k++] = clamp((g.turn || 0) / 20, 0, 3); globalF[k++] = g.isMyTurn ? 1 : 0; globalF[k++] = g.iAmFirst ? 1 : 0;
  globalF[k++] = g.setupComplete ? 1 : 0; globalF[k++] = g.firstTurnAttackBan ? 1 : 0; globalF[k++] = g.itemBan ? 1 : 0;
  globalF[k++] = (g.damageMods || []).length / 2;
  const m = g.mulligans || {};
  globalF[k++] = (m.self || 0) / 3; globalF[k++] = (m.opp || 0) / 3; globalF[k++] = (m.selfExtra || 0) / 3; globalF[k++] = (m.oppExtra || 0) / 3;
  const tf = g.turnFlags || {};
  globalF[k++] = tf.attacked ? 1 : 0; globalF[k++] = tf.drawn ? 1 : 0; globalF[k++] = tf.retreated ? 1 : 0; globalF[k++] = tf.otsukaiUsed ? 1 : 0;
  globalF[k++] = g.stadium ? 1 : 0; globalF[k++] = g.stadium && g.stadium.owner === "self" ? 1 : 0; globalF[k++] = g.stadium && g.stadium.owner === "opp" ? 1 : 0;
  for (const s of sides) {
    globalF[k++] = (s.handCount || 0) / 10; globalF[k++] = (s.deckCount || 0) / 60; globalF[k++] = (s.prizeCount || 0) / 6;
    globalF[k++] = (s.trash || []).length / 30;
    const u = s.turnUsage || {};
    globalF[k++] = u.supporterUsed ? 1 : 0; globalF[k++] = u.energyAttached ? 1 : 0; globalF[k++] = u.stadiumUsed ? 1 : 0;
    globalF[k++] = clamp((u.ownTurns || 0) / 20, 0, 3);
    globalF[k++] = ((s.field && s.field.bench) || []).length / 8;
  }
  if (k > GLOBAL_F) throw new Error("GLOBAL_F が足りない");

  const ctxF = new Float32Array(CTX_F);
  const dk = d.kind + (d.subtype ? ":" + d.subtype : "");
  k = oneHot(ctxF, 0, DKINDS, dk);
  const sc = dec.selectionConstraints || {}, ec = dec.effectContext || {};
  const sel = d.selectedSoFar || dec.selectedSoFar || [];
  ctxF[k++] = (sc.min || 0) / 5; ctxF[k++] = clamp((sc.max || 0) / 5, 0, 3); ctxF[k++] = sel.length / 5;
  ctxF[k++] = sc.allowStop ? 1 : 0; ctxF[k++] = ec.optional ? 1 : 0; ctxF[k++] = (ec.depth || 0) / 3;
  ctxF[k++] = (dec.repeatIndex ?? ec.repeatIndex ?? 0) / 6; ctxF[k++] = (ec.repeatTotal || 0) / 6;
  ctxF[k++] = d.actor !== d.effectOwner && d.effectOwner != null ? 1 : 0;
  if (k > CTX_F) throw new Error("CTX_F が足りない");
  const idx = new Int32Array(2);
  idx[0] = g.stadium ? V.nameIndex.get(g.stadium.name) || 0 : 0;
  idx[1] = dec.source ? V.actIndex.get(dec.source.actionId) || 0 : 0;

  const bags = new Int32Array(BAG_LEN);
  let bo = 0;
  const tr = o.tracker || {};
  const fill = (names, n) => { let j = 0; for (const x of names) { if (j >= n) break; bags[bo + j++] = V.nameIndex.get(x) || 0; } bo += n; };
  const expand = (list, key) => { const out = []; for (const c of list || []) for (let i = 0; i < (c[key] || 0); i++) out.push(c.name); return out; };
  fill(self.hand || [], 32);
  fill(self.trash || [], 60);
  fill(opp.trash || [], 60);
  fill(expand(tr.selfDeck && tr.selfDeck.cards, "min"), 60);
  fill(expand(tr.selfPrizes && tr.selfPrizes.cards, "count"), 6);
  fill(expand(tr.oppKnownHand && tr.oppKnownHand.cards, "count"), 10);

  const C = d.candidates.length;
  const candF = new Float32Array(C * CAND_F), candIdx = new Int32Array(C * 2), legal = new Uint8Array(C);
  const selSet = new Set(sel);
  d.candidates.forEach((c, i) => {
    const p = c.payload || {}, f = i * CAND_F;
    legal[i] = d.legalMask[i] ? 1 : 0;
    let q = oneHot(candF, f, CKINDS, c.kind);
    q = oneHot(candF, q, ZONES, p.zone);
    const owner = p.owner ?? p.holderOwner;
    candF[q++] = owner === "me" ? 1 : 0; candF[q++] = owner === "opp" ? 1 : 0;
    candF[q++] = (p.hp || 0) / 300; candF[q++] = (p.dmg || 0) / 300;
    candF[q++] = (c.count ?? p.count ?? 0) / 4; candF[q++] = (p.remaining ?? 0) / 4;
    candF[q++] = p.n != null ? p.n / 6 : 0;
    candF[q++] = p.attackIndex === 0 ? 1 : 0; candF[q++] = p.attackIndex === 1 ? 1 : 0; candF[q++] = p.attackIndex >= 2 ? 1 : 0;
    candF[q++] = (p.units || 0) / 2;
    candF[q++] = selSet.has(c.candidateId) ? 1 : 0;
    candF[q++] = p.option != null ? 1 : 0;
    candF[q++] = (p.targetPos ?? p.position ?? p.holderPosition ?? p.sourcePos ?? -1) === 0 ? 1 : 0;
    if (q > f + CAND_F) throw new Error("CAND_F が足りない");
    candIdx[i * 2] = p.definitionId ? V.defIndex.get(p.definitionId) || 0 : 0;
    let ref = -1;
    if (p.targetPos != null) ref = slotRef("me", p.targetPos);
    else if (c.kind === "pokemon") ref = slotRef(p.owner, p.position);
    else if (c.kind === "energy") ref = slotRef(p.holderOwner, p.holderPosition);
    else if (c.kind === "useAbility") ref = slotRef("me", p.sourcePos);
    else if (c.kind === "attack") ref = 0;
    candIdx[i * 2 + 1] = ref + 1;
  });
  const label = d.teacherIndex ?? d.candidates.findIndex((c) => c.candidateId === d.teacherPick);
  const e = { slotF, slotIdx, globalF, ctxF, idx, bags, candF, candIdx, legal, C, label, kind: DKINDS.indexOf(dk) };
  return withExtra(e, d, V.rules);
}
