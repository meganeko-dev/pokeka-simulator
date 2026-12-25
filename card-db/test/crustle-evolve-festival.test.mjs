// 主評価の対面（crustle-v1）の残り2枚: イシズマイ「かくせい」とスタジアム「お祭り会場」（2026-12-20）。
// 公式サイトのカード検索の文面（2026-12-20 に照合。どちらも Q&A の表示は無い）:
//   イシズマイ（公式ID 49847、M2a 013）ワザ「かくせい」
//     「このポケモンから進化するカードを、自分の山札から1枚選び、このポケモンにのせて進化させる。そして山札を切る。」
//   お祭り会場（公式ID 45790、SV6 099）
//     「エネルギーがついているおたがいのポケモン全員は、特殊状態にならず、受けている特殊状態は、すべて回復する。」
// 基本の試験だけを置く（境界値などの追加の試験は別に作る）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";
import { validateEffectProgram } from "../src/validator.mjs";

const idx = (b, key, n) => b.win.pk(b.S[key].active.name).attacks.findIndex((a) => a.n === n);
const attack = (b, n) => {
  const r = b.win.applyMove(b.S, { type: "attack", player: "you", attackIndex: idx(b, "you", n) });
  assert.ok(r.ok, JSON.stringify(r)); b.drain(); return b;
};
const count = (list, name) => Array.from(list).filter((c) => c.name === name).length;
const EN = Array(6).fill("基本草エネルギー");
// 相手は何もできない盤面（エネルギーも進化先も無い）にして、相手の番の動きで結果が変わらないようにする
const OPP = { n: "イシズマイ" };
const oppDeck = Array(20).fill("ボスの指令");

// ---------- かくせい ----------

test("かくせい（人が使う）: 候補は山札の進化先だけ。選ぶと、ダメカン・エネルギーを引き継いで進化し、特殊状態は回復する", () => {
  const b = board([{ n: "イシズマイ", e: ["grass"], dmg: 20 }, "イシズマイ"], [OPP],
    { deck: { you: ["イワパレス", ...EN, "イシズマイ"], cpu: oppDeck } });
  b.S.you.active.conditions = ["confused"];
  b.win.applyMove(b.S, { type: "attack", player: "you", attackIndex: idx(b, "you", "かくせい") });
  b.drain();
  const p = b.S.pending;
  assert.ok(p, "山札から選ぶ選択待ちになる");
  assert.equal(p.responder, "you");
  assert.deepEqual(Array.from(p.candidates, (c) => c.value.name), ["イワパレス"], "進化先（イシズマイから進化するカード）だけが候補");
  assert.equal(p.min, 0, "山札から探す効果なので、選ばないこともできる");
  assert.equal(p.max, 1);
  b.win.applyMove(b.S, { type: "resolvePending", player: "you", selection: [p.candidates[0].value] }); b.drain();
  const a = b.S.you.active;
  assert.equal(a.name, "イワパレス");
  assert.deepEqual(Array.from(a.evo), ["イシズマイ"], "進化元は下に重ねて持つ");
  assert.equal(a.maxhp, 150);
  assert.equal(a.dmg, 20, "ダメカンは引き継ぐ");
  assert.equal(a.energies.length, 1, "エネルギーは引き継ぐ");
  assert.deepEqual(Array.from(a.conditions), [], "進化すると特殊状態は回復する");
  assert.equal(count(b.S.you.deck, "イワパレス"), 0, "山札から取り除く");
  assert.equal(b.S.you.bench[0].name, "イシズマイ", "ベンチのイシズマイは進化しない");
  assert.ok(b.log().some((l) => l.includes("かくせい") && l.includes("イワパレス に進化")));
});

test("かくせい: 選ばなければ進化しない。山札に進化先が無ければ選択待ちにならない", () => {
  const b = board([{ n: "イシズマイ", e: ["grass"] }], [OPP], { deck: { you: ["イワパレス", ...EN], cpu: oppDeck } });
  b.win.applyMove(b.S, { type: "attack", player: "you", attackIndex: idx(b, "you", "かくせい") });
  b.drain();
  b.win.applyMove(b.S, { type: "resolvePending", player: "you", selection: [] }); b.drain();
  assert.equal(b.S.you.active.name, "イシズマイ");
  // 相手の番の後、自分の番の最初に1枚引くので、山札か手札にある
  assert.equal(count(b.S.you.deck, "イワパレス") + count(b.S.you.hand, "イワパレス"), 1);

  const b2 = board([{ n: "イシズマイ", e: ["grass"] }], [OPP], { deck: { you: EN, cpu: oppDeck } });
  attack(b2, "かくせい");
  assert.equal(b2.S.pending, null);
  assert.equal(b2.S.you.active.name, "イシズマイ");
});

test("かくせい（自動側が使う）: 山札の進化先を選んで進化する", () => {
  const b = board([{ n: "イシズマイ", e: ["grass"] }], [OPP], { deck: { you: ["イワパレス", ...EN], cpu: oppDeck }, auto: { you: true } });
  attack(b, "かくせい");
  assert.equal(b.S.pending, null);
  assert.equal(b.S.you.active.name, "イワパレス");
  assert.equal(count(b.S.you.deck, "イワパレス"), 0);
});

test("検証器: evolveSource と evolvesFromSource の宣言を受け入れ、間違った使い方を拒む", () => {
  const S = (filter) => ({ op: "searchDeck", bind: "evo", count: { kind: "upTo", value: 1 }, filter, selectionRequirement: "optional", skipIfNoCandidates: false });
  const ok = { schemaVersion: 1, steps: [S({ category: "pokemon", evolvesFromSource: true }), { op: "evolveSource", cards: "$evo" }, { op: "shuffleDeck", owner: "self" }] };
  assert.deepEqual(validateEffectProgram(ok).errors, []);
  const codes = (p) => validateEffectProgram(p).errors.map((e) => e.code);
  assert.ok(codes({ schemaVersion: 1, steps: [S({ evolvesFromSource: true }), { op: "evolveSource", cards: "evo" }] }).includes("evolve-source-cards"));
  assert.ok(codes({ schemaVersion: 1, steps: [S({ evolvesFromSource: "yes" })] }).includes("filter-boolean"));
  assert.ok(codes({ schemaVersion: 1, steps: [S({ evolvesFrom: "$source" })] }).includes("filter-evolves-from"));
  assert.deepEqual(validateEffectProgram({ schemaVersion: 1, steps: [S({ evolvesFrom: "イシズマイ" })] }).errors, []);
});

// ---------- お祭り会場 ----------

test("お祭り会場: エネルギーがついているポケモンだけが特殊状態にならない（おたがい）", () => {
  const b = board([{ n: "イシズマイ", e: ["grass"] }, "イシズマイ"], [{ n: "イシズマイ", e: ["grass"] }], { stadium: "お祭り会場" });
  assert.equal(b.win.applySpecialCondition(b.S.you.active, "poisoned", "試験"), false);
  assert.deepEqual(Array.from(b.S.you.active.conditions), []);
  assert.equal(b.win.applySpecialCondition(b.S.cpu.active, "asleep", "試験"), false, "相手のポケモンにも効く");
  assert.equal(b.win.applySpecialCondition(b.S.you.bench[0], "poisoned", "試験"), true, "エネルギーがついていないポケモンには効かない");
  assert.deepEqual(Array.from(b.S.you.bench[0].conditions), ["poisoned"]);
  assert.ok(b.log().some((l) => l.includes("お祭り会場 の効果で、特殊状態にならない")));
});

test("お祭り会場: 場に出すと、エネルギーがついているポケモンの特殊状態がすべて回復する", () => {
  // 特殊状態はバトルポケモンだけがなるので、エネルギーのある側・無い側をバトル場どうしで比べる
  const b = board(["イシズマイ"], [{ n: "イシズマイ", e: ["grass"] }], { hand: { you: ["お祭り会場"] } });
  b.S.you.active.conditions = ["poisoned", "confused"];
  b.S.cpu.active.conditions = ["burned"];
  const m = Array.from(b.win.legalMoves(b.S, "you")).find((x) => x.cardName === "お祭り会場");
  assert.ok(m && m.legal, "お祭り会場を出せる");
  b.win.applyMove(b.S, m); b.drain();
  assert.equal(b.S.stadium, "お祭り会場");
  assert.deepEqual(Array.from(b.S.cpu.active.conditions), [], "相手のポケモンも回復する（エネルギーがついている）");
  assert.deepEqual(Array.from(b.S.you.active.conditions).sort(), ["confused", "poisoned"], "エネルギーがついていないポケモンは回復しない");
});

test("お祭り会場: 特殊状態のポケモンにエネルギーをつけると回復する。スタジアムが無ければ働かない", () => {
  const b = board(["イシズマイ"], [OPP], { stadium: "お祭り会場", hand: { you: ["基本草エネルギー"] } });
  b.S.you.active.conditions = ["poisoned"];
  const r = b.win.applyMove(b.S, { type: "attachEnergy", player: "you", handIndex: 0, target: { zone: "active" }, auto: true });
  assert.ok(r.ok, JSON.stringify(r)); b.drain();
  assert.equal(b.S.you.active.energies.length, 1);
  assert.deepEqual(Array.from(b.S.you.active.conditions), []);

  const b2 = board([{ n: "イシズマイ", e: ["grass"] }], [OPP]);
  assert.equal(b2.win.applySpecialCondition(b2.S.you.active, "poisoned", "試験"), true);
});
