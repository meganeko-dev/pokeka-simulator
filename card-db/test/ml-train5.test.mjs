// WP2-TRAIN-5: 追加の特徴量（版2）・重みの移植・隠れた情報が入らないこと・罰の対応付けの試験。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSources } from "../../tools/selfplay/engine-host.mjs";
import { createDecisionEnv } from "../../tools/decision-env/env.mjs";
import { jobFactory } from "../../tools/decision-env/jobs.mjs";
import { samplePairs } from "../../tools/decision-env/observation-pairs.mjs";
import * as F from "../../tools/ml/features.mjs";
import { extraFeatures, missing, CAND2, GLOBAL2, CAND2_F } from "../../tools/ml/features2.mjs";
import { decodeModel, evaluateDecision, scoreCandidates, pickIndex } from "../../tools/ml/model.mjs";
import { addGae } from "../../tools/ml/feed.mjs";
import { assignPenalties, rng } from "../../tools/ml/ppo-collect.mjs";
import { guardReasons } from "../../tools/ml/ppo-guard.mjs";
import { PENALTY_TAGS } from "../../tools/ml/bad-moves.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const loaded = loadSources(root), V = F.buildVocab(root);
const m035 = JSON.parse(fs.readFileSync(path.join(root, "tools/ml/m035.json"), "utf8")).weights;
let shared = null;
const env = () => shared || (shared = createDecisionEnv({ root }));
after(() => { if (shared) shared.close(); });

/** 版1の重みの st1・c1 の末尾に列を足す（transplant.py と同じ）。fill が無ければ0 */
function widen(w, fill = () => 0) {
  const t = { ...w.tensors };
  for (const [k, n] of [["st1.weight", F.GLOBAL2_F], ["c1.weight", F.CAND2_F]]) {
    const [o, i] = t[k].shape, b = Buffer.from(t[k].data, "base64"), a = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)), x = new Float32Array(o * (i + n));
    for (let r = 0; r < o; r++) { x.set(a.subarray(r * i, (r + 1) * i), r * (i + n)); for (let j = 0; j < n; j++) x[r * (i + n) + i + j] = fill(); }
    t[k] = { shape: [o, i + n], data: Buffer.from(x.buffer).toString("base64") };
  }
  return { ...w, featureVersion: 2, tensors: t };
}

const poke = (def, o = {}) => { const r = V.rules.byDef.get(def); assert.ok(r, def); return { name: r.name, def, hp: r.hp, maxHp: r.hp, damage: 0, conditions: [], energies: [], tool: null, evolvedFrom: [], ...o }; };
const e = (name, type) => ({ name, type });
function decision(o) {
  const side = (s) => ({ handCount: 0, deckCount: 40, prizeCount: 6, trash: [], turnUsage: {}, field: { active: null, bench: [] }, ...s });
  return { kind: "action", subtype: null, source: null, actor: "you", effectOwner: "you", legalMask: o.candidates.map(() => true), ...o,
    observation: { global: { isMyTurn: true }, self: side({ hand: [], ...o.self }), opp: side(o.opp), tracker: { selfDeck: { source: "bound", cards: o.deck || [] } } } };
}
const get = (d, k, n) => extraFeatures(d, V.rules).candX[k * CAND2_F + CAND2.indexOf(n)];
const attach = (def, pos) => ({ candidateId: "a" + pos, kind: "attachEnergy", payload: { definitionId: def, targetPos: pos } });

test("足りないエネルギー: タイプの指定を先に、払えるタイプの少ない物から当て、残りを無色に回す", () => {
  assert.deepEqual(missing([["fire"], ["fire", "water"]], ["water", "colorless", "colorless"]), ["colorless"]);
  assert.deepEqual(missing([["fire"]], ["water", "colorless"]), ["water"]);
  assert.deepEqual(missing([], []), []);
});

test("手貼りの特徴量: 新しく使えるワザ、足りない種類、山札に確実にある分とありうる分", () => {
  const r = V.rules.byDef.get("dreepy"), cost = r.attacks[r.attacks.length - 1].cost;
  assert.ok(cost.length >= 2 && cost.some((t) => t !== "colorless"), "試験に使うワザの前提: " + JSON.stringify(r.attacks));
  const NAME = { grass: "草", fire: "炎", water: "水", lightning: "雷", psychic: "超", fighting: "闘", dark: "悪", metal: "鋼" }, ID = { dark: "darkness" };
  const typed = cost.filter((t) => t !== "colorless"), nm = (t) => `基本${NAME[t]}エネルギー`, id = (t) => `basic-${ID[t] || t}-energy`;
  const last = typed[typed.length - 1], before = typed.slice(0, -1).map((t) => e(nm(t), t));
  const only = { ...V.rules, byDef: new Map(V.rules.byDef) }; // ワザを1つだけにした写し
  only.byDef.set("dreepy", { ...r, attacks: [{ cost, base: 40 }] });
  const at = (d, n) => extraFeatures(d, only).candX[CAND2.indexOf(n)];
  const full = decision({ self: { hand: [nm(last)], field: { active: poke("dreepy", { energies: before }), bench: [] } }, candidates: [attach(id(last), 0)] });
  assert.deepEqual([at(full, "usableBefore"), at(full, "newlyUsable"), at(full, "missAfter")], [0, 1, 0]);
  // 1枚付けただけでは足りない: 残りが山札に「確実」か「ありうる」かを分ける
  const mk = (min, max) => decision({ self: { hand: [nm(last)], field: { active: poke("dreepy"), bench: [] } }, deck: [{ name: nm(typed[0]), min, max }], candidates: [attach(id(last), 0)] });
  assert.equal(at(mk(0, 2), "newlyUsable"), 0);
  assert.equal(at(mk(0, 2), "need:" + typed[0]), 0.25);
  assert.deepEqual([at(mk(0, 2), "reachSure"), at(mk(0, 2), "reachMaybe")], [0, 1]);
  assert.deepEqual([at(mk(1, 2), "reachSure"), at(mk(0, 0), "reachMaybe")], [1, 0]);
  const G = extraFeatures(mk(1, 2), V.rules).globalX, g = (k) => G[GLOBAL2.indexOf(k + ":" + typed[0])];
  assert.ok(Math.abs(g("deckMin") - 0.2) < 1e-6 && Math.abs(g("deckMax") - 0.4) < 1e-6 && g("deckExact") === 0);
  assert.equal(extraFeatures(mk(2, 2), V.rules).globalX[GLOBAL2.indexOf("deckExact:" + typed[0])], 1);
});

test("前に出す特徴量: 攻撃と逃げる算段、渡すサイド、ほかの候補", () => {
  const heavy = V.rules.byDef.get("mega-kangaskhan-ex"); // にげる3、サイド3、ワザは無色3
  assert.deepEqual([heavy.retreat, heavy.prize], [3, 3]);
  const cand = (pos) => ({ candidateId: "p" + pos, kind: "pokemon", payload: { owner: "me", position: pos } });
  const mk = (hand, on = []) => decision({ kind: "promote", subtype: "attackKO", candidates: [cand(1), cand(2)],
    self: { hand, turnUsage: {}, field: { active: null, bench: [poke("mega-kangaskhan-ex", { energies: on }), poke("dreepy")] } } });
  const G = "基本草エネルギー", two = [e(G, "grass"), e(G, "grass")];
  let d = mk([]); d.observation.global.isMyTurn = false;
  assert.deepEqual(["front", "prize", "attackNow", "attackNext", "retreatShort", "escapeEnergy", "escapeCard", "otherOnePrize"].map((n) => get(d, 0, n)), [1, 1, 0, 0, 0.75, 0, 0, 1]);
  d = mk([G], two); d.observation.global.isMyTurn = false; // あと1枚の手貼りで、攻撃も逃げるもできる
  assert.deepEqual(["attackNow", "attackNext", "escapeEnergy", "escapeCard"].map((n) => get(d, 0, n)), [0, 1, 1, 0]);
  d = mk(["ポケモンいれかえ"]); d.observation.global.isMyTurn = false;
  assert.deepEqual(["escapeEnergy", "escapeCard"].map((n) => get(d, 0, n)), [0, 1]);
  assert.equal(get(d, 0, "otherAttackPlan"), 0);
  d = mk([G], two); d.observation.global.isMyTurn = false;
  assert.equal(get(d, 1, "otherAttackPlan"), 1); // ドラメシヤから見ると、ガルーラに攻撃の算段がある
});

test("ベンチの特徴量: 相手の残りサイドに対して、ボスの指令で負ける的を新しく作るか", () => {
  const bench = { candidateId: "b", kind: "playBasic", payload: { definitionId: "mega-kangaskhan-ex" } };
  const mk = (left, active, foe = []) => decision({ candidates: [bench], self: { hand: ["メガガルーラex"], field: { active: poke(active), bench: [] } }, opp: { prizeCount: left, field: { active: poke("mega-kangaskhan-ex", { energies: foe }), bench: [] } } });
  const v = (d) => ["bossNew", "bossAny", "koRisk"].map((n) => get(d, 0, n));
  assert.deepEqual(v(mk(4, "dreepy")), [0, 0, 0]);
  assert.deepEqual(v(mk(3, "dreepy")), [1, 1, 0]);
  assert.deepEqual(v(mk(3, "mega-kangaskhan-ex")), [0, 1, 0]); // もう同じ的がある
  assert.equal(get(mk(3, "dreepy"), 0, "prize"), 1);
});

test("重みの移植: 足した列が0なら、点数・選ぶ手・価値が旧 m035 と完全に同じ。版と大きさの違う組み合わせは読み込み時に断る", () => {
  const A = decodeModel(m035, V), B = decodeModel(widen(m035), V);
  const job = jobFactory(root, loaded, "toxtricity-v1", "basicbox-v3", false)(21, "you", "you");
  env().start({ ...job, effectOrder: "stable" });
  let d = env().advanceUntilDecision(), n = 0, used = 0;
  while (!d.terminal) {
    const x = F.encodeDecision(d, V), a = evaluateDecision(A, x), b = evaluateDecision(B, x), i = pickIndex(a.scores);
    assert.deepEqual([...b.scores], [...a.scores]); assert.equal(b.value, a.value); assert.equal(pickIndex(b.scores), i);
    if (x.extra.candX.some((v) => v !== 0)) used++;
    assert.ok([...x.extra.candX, ...x.extra.globalX].every((v) => Number.isFinite(v) && v >= 0 && v <= 16));
    d = env().submit(d.decisionId, d.candidates[i].candidateId).next; n++;
  }
  assert.ok(n > 30 && used > 10, `${n} ${used}`);
  assert.throws(() => decodeModel({ ...m035, featureVersion: 2 }, V), /大きさが合わない/);
  assert.throws(() => decodeModel({ ...widen(m035), featureVersion: 1 }, V), /大きさが合わない/);
  assert.throws(() => decodeModel(widen(m035), { ...V, rules: undefined }), /規則/);
  const x = F.encodeDecision(decision({ candidates: [attach("basic-fire-energy", 0)], self: { field: { active: poke("dreepy"), bench: [] } } }), { ...V, rules: undefined });
  assert.throws(() => scoreCandidates(B, x), /渡っていない/);
});

test("隠れた情報: 相手の手札・山札・サイド、自分の未確認の山札とサイド、山札の順を入れ替えても、追加の数・点数・選ぶ手が同じ", () => {
  const r = rng(77), M = decodeModel(widen(m035, () => r() - 0.5), V); // 足した列を0以外にして、漏れがあれば点数に出るようにする
  let n = 0, exact = 0, bound = 0;
  const inspect = (d) => {
    const x = F.encodeDecision(d, V), s = evaluateDecision(M, x); n++;
    if (d.observation.tracker.selfDeck.source === "derived") exact++; else bound++;
    return JSON.stringify([[...x.extra.globalX], [...x.extra.candX], [...s.scores], s.value, pickIndex(s.scores)]);
  };
  for (const matchup of [["dragapult-fire-v2", "basicbox-v3"], ["toxtricity-v1", "mega-sharpedo-v1"]]) {
    const p = samplePairs({ root, loaded, seeds: [31, 32], perGame: 40, matchup, otherDeck: "crustle-v1", inspect });
    assert.equal(p.restoredSame, true); assert.deepEqual(p.trackerBad, []);
    for (const k of ["1 相手の手札", "2 山札の並び", "3 自分のサイド", "4 相手のサイド", "1〜4 の組み合わせ", "9 相手のデッキの非公開の中身"]) assert.ok(p.axes[k] && p.axes[k].n > 0, k);
    for (const [k, a] of Object.entries(p.axes)) assert.equal(a.inspectDiffer + a.obsDiffer, 0, k + JSON.stringify(p.examples.slice(0, 2)));
  }
  assert.ok(n > 500 && exact > 0 && bound > 0, JSON.stringify({ n, exact, bound })); // サーチ前（範囲だけ）と、サーチ後（確定）の両方
});

test("サーチで分かったことは反映され、失効したら元の範囲へ戻る", () => {
  const G = "基本炎エネルギー", v = (source, min, max) => {
    const d = decision({ candidates: [{ candidateId: "endTurn", kind: "endTurn", payload: {} }], deck: [{ name: G, min, max }] });
    d.observation.tracker.selfDeck.source = source;
    const g = extraFeatures(d, V.rules).globalX;
    return ["deckMin", "deckMax", "deckExact"].map((k) => Math.round(g[GLOBAL2.indexOf(k + ":fire")] * 5 * 100) / 100);
  };
  assert.deepEqual(v("bound", 0, 4), [0, 4, 0]);
  assert.deepEqual(v("derived", 3, 3), [3, 3, 5]);
  assert.deepEqual(v("bound", 0, 3), [0, 3, 0]);
});

test("罰: 学ぶ側の、実際に選んだ判断にだけ、1判断1回・片側5回まで付ける。付け先が無ければ失敗と数える", () => {
  const learned = new Map([[1, { actor: "you", index: 0 }], [2, { actor: "cpu", index: 1 }], [3, { actor: "you", index: null }], ...[4, 5, 6, 7, 8].map((s, i) => [s, { actor: "you", index: i + 2 }])]);
  const m = (key, seq, cls = ["c1"], auto = false) => ({ key, seq, cls, auto });
  const a = assignPenalties([m("you", 1, ["c3", "c5"]), m("cpu", 2), m("you", 3), m("you", null, ["c3"], true)], learned, ["you"], 0.005);
  assert.deepEqual(a, { pen: [[0, 0.005, "c3+c5"]], hits: 3, forced: 2, capped: 0, overlap: 1, unmatched: 0, duplicate: 0, wrongSide: 0 });
  const b = assignPenalties([m("you", 1), m("you", 1), m("you", 2), m("you", 99), m("you", null)], learned, ["you", "cpu"], 0.01);
  assert.deepEqual([b.pen.length, b.duplicate, b.wrongSide, b.unmatched], [1, 1, 1, 2]);
  const c = assignPenalties([1, 4, 5, 6, 7, 8].map((s) => m("you", s)), learned, ["you"], 0.005);
  assert.deepEqual([c.pen.length, c.capped], [5, 1]);
  const row = { collect: { games: 10, failed: 0, pen: { unmatched: 0, duplicate: 0, wrongSide: 0, probeErrors: 0 } } };
  assert.deepEqual(guardReasons(row), []);
  for (const k of ["unmatched", "duplicate", "wrongSide", "probeErrors"]) assert.equal(guardReasons({ collect: { ...row.collect, pen: { ...row.collect.pen, [k]: 1 } } }).length, 1, k);
});

test("罰は GAE の前に、その判断の報酬へ入る。勝敗の値と相手側の利得は変えない", () => {
  const mk = () => [{ actor: "you", oldv: 0.2, val: 1 }, { actor: "cpu", oldv: -0.1, val: -1 }, { actor: "you", oldv: 0.5, val: 1 }];
  const A = mk(), B = mk(); B[0].pen = 0.005; addGae(A, 0.95); addGae(B, 0.95);
  assert.ok(Math.abs(A[0].adv - B[0].adv - 0.005) < 1e-12);
  assert.deepEqual([B[1].adv, B[2].adv, B[0].val], [A[1].adv, A[2].adv, 1]);
});

test("検出器が残す判断の番号: 数が分類の本数と合い、番号の判断が同じ側の、対応する種別である", () => {
  let hits = 0;
  for (const s of [41, 42, 43, 44]) {
    env().start({ ...jobFactory(root, loaded, "mega-sharpedo-v1", "dragapult-fire-v2", false)(s, "you", "you"), effectOrder: "stable", badMoves: true, badMoveSeq: true });
    let d = env().advanceUntilDecision();
    while (!d.terminal) d = env().submit(d.decisionId, d.teacherPick).next;
    const b = d.result.badMoves; assert.deepEqual(b.errors, {});
    for (const k of ["you", "cpu"]) for (const [c, t] of PENALTY_TAGS)
      assert.equal(b.moves.filter((x) => x.key === k && x.cls.includes(c)).length, b.sides[k].k[c + "." + t] || 0, `${s} ${k} ${c}`);
    for (const x of b.moves) {
      hits++;
      if (x.seq == null) { assert.equal(x.auto, true); continue; }
      const rec = env().records.find((q) => q.workerSeq === x.seq);
      assert.equal(rec.actor, x.key);
      if (x.cls.includes("c1") || x.cls.includes("c4")) assert.match(rec.chosen[0], /^attachEnergy:/);
      if (x.cls.includes("c3")) assert.equal(rec.kind, "promote");
    }
    assert.equal(new Set(b.moves.filter((x) => x.seq != null).map((x) => x.seq)).size, b.moves.filter((x) => x.seq != null).length);
  }
  assert.ok(hits > 0);
});
