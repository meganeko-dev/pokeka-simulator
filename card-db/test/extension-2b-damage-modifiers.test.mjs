// エンジン拡張 第2弾 2b: ワザのダメージの加算と軽減。4つの経路（本体、ベンチへのワザ、手順の damage、CPUの見積もり）で同じに働く。
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";
import { validateContinuousEffect, validateEffectProgram } from "../src/validator.mjs";

const E = (t, n) => Array(n).fill(t);
const mod = (field, operation, value, appliesTo = "$self") => ({ op: "addModifier", effect: { kind: "modifier", appliesTo, modify: { field, operation, value }, duration: field === "damage" ? "untilEndOfTurn" : "untilEndOfOpponentTurn" } });
const run = (b, key, poke, steps) => b.win.catalogRunProgram({ actorKey: key, actionName: "試験", sourcePoke: poke }, steps);
const idx = (b, p, n) => b.win.pk(p).attacks.findIndex((a) => a.n === n);
const both = (b, n, want, msg) => { assert.equal(b.dmg(n), want, msg); assert.equal(b.est(n), want, `${msg}（CPUの見積もり）`); };

test("グローリーエール: ロズレイドがいるかぎり、シロナのポケモンのワザは+30。2匹で+60。加算は弱点の前", () => {
  const mk = (bench, opp = "メガガルーラex", o) => board([{ n: "シロナのガブリアスex", e: ["fighting"] }, ...bench], [opp], o);
  const base = mk([]).dmg("スクリューダイブ");
  assert.equal(base, 100 * (mk([]).win.pk("メガガルーラex").weak === "fighting" ? 2 : 1));
  const k = base / 100;
  both(mk(["シロナのロズレイド"]), "スクリューダイブ", 130 * k, "1匹");
  both(mk(["シロナのロズレイド", "シロナのロズレイド"]), "スクリューダイブ", 160 * k, "2匹");
  both(mk(["シロナのロズレイド"], "メガガルーラex", { stadium: "伝説の溶岩洞（左）" }), "スクリューダイブ", base, "特性がなくなっている");
  const b = board([{ n: "ドロンチ", e: ["fire", "psychic"] }, "シロナのロズレイド"], ["メガガルーラex"]);
  const a = b.win.pk("ドロンチ").attacks.find((x) => x.dmg);
  assert.equal(b.dmg(a.n), a.dmg, "シロナのポケモンでなければ増えない");
});

test("ビクトリーエール: 炎の進化ポケモンだけ+10", () => {
  const b = board(["ソウブレイズex", "ビクティニ"], ["ドロンチ"]);
  assert.equal(b.win.catalogDamageBonus(b.S, "you", b.S.you.active, "active"), 10);
  assert.equal(b.win.catalogDamageBonus(b.S, "you", b.S.you.active, "bench"), 0, "ベンチへのダメージは増えない");
  assert.equal(b.win.catalogDamageBonus(b.S, "you", b.S.you.bench[0], "active"), 0, "たねポケモンは対象外");
  assert.equal(b.win.catalogDamageBonus(b.S, "cpu", b.S.cpu.active, "active"), 0, "相手のポケモンは対象外");
});

test("この番の加算: CPUの見積もりにも入り、手順で書いたダメージ（きょくらいごう）にも1回だけ乗る", () => {
  const b = board([{ n: "タケルライコex", e: ["lightning", "fighting", "lightning"] }], ["メガガルーラex"], { auto: { you: true } });
  run(b, "you", b.S.you.active, [mod("damage", "add", { amount: 30, target: "opponentActive" }, { owner: "self", selection: "auto", zone: "field" })]);
  const a = idx(b, "タケルライコex", "きょくらいごう"), hp = b.S.cpu.active.hp;
  b.win.execAttack(a); b.drain();
  const used = b.S.you.trash.length;
  assert.ok(used > 0);
  assert.equal(b.S.cpu.active.dmg, 70 * used + 30);
  assert.ok(hp > 0);
  assert.ok(b.win.projectView(b.S, "you").__damageMods.length === 1);
});

test("なきごえ: 受けたポケモンのワザは、次の相手の番だけ−30。ベンチに下がると消える", () => {
  const b = board([{ n: "パモ", e: ["lightning"] }], [{ n: "メガガルーラex", e: E("grass", 3) }, "ドロンチ"], { auto: { you: true } });
  const cpuDmg = () => b.win.calcAttackDamage(b.S.cpu, b.S.you, b.win.pk("シロナのガブリアスex").attacks[0]).dmg;
  const before = cpuDmg();
  b.win.execAttack(idx(b, "パモ", "なきごえ")); b.drain();
  if (b.S.phase === "自分の番") b.win.execEndTurn();
  const p = b.S.cpu.active;
  assert.equal(p.__attackMods.length, 1);
  b.S.phase = "相手の番"; b.S.cpu.ownTurns = p.__attackMods[0].oppAtSet + 1;
  assert.equal(b.win.catalogDamageBonus(b.S, "cpu", p, "active"), -30);
  assert.equal(b.win.catalogDamageBonus(b.S, "cpu", p, "bench"), -30, "ベンチへのダメージも減る");
  assert.equal(cpuDmg(), before - 30);
  b.S.cpu.ownTurns++;
  assert.equal(b.win.catalogDamageBonus(b.S, "cpu", p, "active"), 0, "その次の番には残らない");
  b.S.cpu.ownTurns--; b.S.cpu.active = b.S.cpu.bench[0]; b.S.cpu.bench[0] = p; b.win.renderAll();
  assert.equal(p.__attackMods, undefined);
});

test("受けるダメージの軽減: 次の相手の番だけ、弱点・抵抗力の後に引く。ベンチに下がる・進化すると消える", () => {
  const mk = () => {
    const b = board([{ n: "シロナのガブリアスex", e: ["fighting"] }], ["メガガルーラex", "ドロンチ"]);
    run(b, "cpu", b.S.cpu.active, [mod("damageTaken", "reduce", { amount: 30 })]);
    return b;
  };
  let b = mk();
  const full = board([{ n: "シロナのガブリアスex", e: ["fighting"] }], ["メガガルーラex", "ドロンチ"]).dmg("スクリューダイブ");
  assert.equal(b.dmg("スクリューダイブ"), full, "登録した番には働かない");
  b.S.you.ownTurns++;
  both(b, "スクリューダイブ", full - 30, "次の相手の番");
  b.S.you.ownTurns++;
  both(b, "スクリューダイブ", full, "その次の番には残らない");
  b = mk(); b.S.you.ownTurns++;
  const p = b.S.cpu.active; b.S.cpu.active = b.S.cpu.bench[0]; b.S.cpu.bench[0] = p; b.win.renderAll();
  assert.equal(b.win.catalogDamageReduction(b.S, "you", b.S.you.active, p), 0);
  b = mk(); b.S.you.ownTurns++; b.S.cpu.active.name = "ドロンチ";
  assert.equal(b.win.catalogDamageReduction(b.S, "you", b.S.you.active, b.S.cpu.active), 0, "進化すると消える");
});

test("軽減は、手順で書いたダメージにも働き、0未満にはならない", () => {
  const b = board([{ n: "シロナのガブリアスex", e: ["fighting"] }], ["メガガルーラex"]);
  run(b, "cpu", b.S.cpu.active, [mod("damageTaken", "reduce", { amount: 30 })]);
  b.S.you.ownTurns++;
  const hit = (value) => { const d0 = b.S.cpu.active.dmg; run(b, "you", b.S.you.active, [{ op: "damage", target: { owner: "opponent", selection: "auto", zone: "active" }, amount: { kind: "fixed", value }, ignoreWeaknessResistance: true }]); return b.S.cpu.active.dmg - d0; };
  assert.equal(hit(100), 70);
  assert.equal(hit(20), 0);
  const me = b.S.you.active; run(b, "you", me, [{ op: "damage", toPokemon: "$self", amount: { kind: "fixed", value: 10 } }]);
  assert.equal(me.dmg, 10, "自分へのダメージは変えない");
});

test("検証器: damage と damageTaken の書き方", () => {
  const ok = (e) => validateContinuousEffect(e).errors.length;
  const base = (field, operation, value, appliesTo = "$host") => ({ kind: "modifier", appliesTo, modify: { field, operation, value }, duration: "whileSourceInPlay" });
  assert.equal(ok(base("damage", "add", { amount: 30, target: "opponentActive", hostFilter: { isPokemonEx: false }, defenderFilter: { isPokemonEx: true } })), 0);
  assert.equal(ok(base("damageTaken", "reduce", { amount: 60, attackerFilter: { isPokemonEx: true } })), 0);
  for (const bad of [base("damage", "reduce", { amount: 30, target: "opponentActive" }), base("damage", "add", { amount: 30 }), base("damage", "add", 30), base("damageTaken", "reduce", { amount: -30 }),
    base("damageTaken", "reduce", { amount: 30, defenderFilter: {} }), base("damage", "add", { amount: 30, target: "opponentActive", hostFilter: {} }, "$self"),
    base("damage", "add", { amount: 20, target: "opponentActive", count: { kind: "nowhere" } })]) assert.ok(ok(bad) > 0, JSON.stringify(bad));
});

// ---- オイルマシンガン: 選んだ回数×20を、ポケモンごとに1回のダメージで与える ----
const OIL = "オリーヴァex", OA = "オイルマシンガン";
const oil = (opp, o) => board([{ n: OIL, e: ["grass"] }], opp, o);
const fire = (b) => b.win.execAttack(idx(b, OIL, OA));

test("オイルマシンガン: 選ぶ画面で同じポケモンを何回でも選べ、軽減は1匹につき1回だけ引く", () => {
  const b = oil(["メガガルーラex", "メガクチートex"]);
  run(b, "cpu", b.S.cpu.active, [mod("damageTaken", "reduce", { amount: 30 })]);
  b.S.you.ownTurns++;
  const [act, bench] = [b.S.cpu.active, b.S.cpu.bench[0]];
  fire(b);
  for (let i = 0; i < 6; i++) {
    const pd = b.S.pending;
    assert.match(pd.catalogLabel, new RegExp(`${i + 1}回目`));
    assert.equal(act.dmg + bench.dmg, 0, "選び終えるまでダメージを与えない");
    b.win.completePending([pd.candidates.find((c) => c.value.name === (i < 4 ? "メガガルーラex" : "メガクチートex")).value]);
  }
  b.drain();
  assert.equal(act.dmg, 4 * 20 - 30);
  assert.equal(bench.dmg, 2 * 20);
});

test("オイルマシンガン: CPUの見積もりは弱点・抵抗力を計算しない120。きぜつする分を選んだら、残りは別のポケモンへ", () => {
  const b = oil([{ n: "オーガポンex（いしずえのめん）" }]);
  assert.equal(b.est(OA), 120);
  const c = oil([{ n: "ドロンチ", dmg: 50 }, "メガガルーラex"], { auto: { you: true } });
  const [act, bench] = [c.S.cpu.active, c.S.cpu.bench[0]], left = act.hp - act.dmg;
  fire(c); c.drain();
  assert.equal(act.dmg, 50 + Math.ceil(left / 20) * 20);
  assert.equal(act.dmg - 50 + bench.dmg, 120);
});

test("検証器: perTargetHits と accumulate の書き方", () => {
  const pick = (x) => ({ op: "choosePokemon", bind: "targets", accumulate: true, target: { min: 1, max: 1, owner: "opponent", selection: "byActor", selectionRequirement: "mandatoryIfCandidates", skipIfNoCandidates: true, zone: "field" }, ...x });
  const errs = (p, d) => validateEffectProgram({ schemaVersion: 1, steps: [{ op: "repeat", times: 6, steps: [pick(p)] }, { op: "damage", toPokemon: "$targets", perTargetHits: 20, ...d }] }).errors.length;
  assert.equal(errs(), 0);
  assert.ok(errs({}, { perTargetHits: 0 }) > 0);
  assert.ok(errs({}, { amount: { kind: "fixed", value: 20 } }) > 0);
  assert.ok(errs({ accumulate: "yes" }) > 0);
  assert.ok(errs({}, { perTargetHits: undefined, amount: { kind: "fixed", value: 20 } }) > 0, "perTargetHits が無ければ、リストは渡せない");
});
