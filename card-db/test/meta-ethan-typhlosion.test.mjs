import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-15 ヒビキのバクフーンデッキ対応で追加した6種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ 宝島 酒田店 優勝、きゃん選手、
   デッキコード x884xG-WVCGea-8cxxxx、公式デッキシート印刷ページで60枚を確認。
   不足6種 / 9行動を追加し、273→279種、388→397行動。
   ACE SPECはアンフェアスタンプ1枚（既収録、isAceSpec: true／deckLimit: null の
   既知の不整合は未修正）。ノコッチSV9 078/100版は同名別文面ブロッカーとして
   既存定義（SV5K-056版）に解決する） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);
const deck = JSON.parse(fs.readFileSync(new URL("../../tools/selfplay/decks/ethan-typhlosion-v1.json", import.meta.url), "utf8"));

test("ヒビキの進化ラインとビクティニが存在し、公式出典とレギュレーションを持ち、seed全体がバリデータを通過する", () => {
  const expected = [
    ["ethans-cyndaquil", "ヒビキのヒノアラシ", "basic", 70, null, 1, "47310", "I"],
    ["ethans-quilava", "ヒビキのマグマラシ", "stage1", 100, "ヒビキのヒノアラシ", 1, "47311", "I"],
    ["ethans-typhlosion", "ヒビキのバクフーン", "stage2", 170, "ヒビキのマグマラシ", 2, "47371", "I"],
    ["victini", "ビクティニ", "basic", 70, null, 1, "46352", "H"],
  ];
  for (const [id, name, stage, hp, evolvesFrom, retreat, officialId, reg] of expected) {
    const d = def(id);
    assert.ok(d, id);
    assert.equal(d.name, name);
    assert.equal(d.category, "pokemon");
    assert.equal(d.stage, stage);
    assert.equal(d.hp, hp);
    assert.deepEqual(d.types, ["fire"]);
    assert.equal(d.evolvesFrom, evolvesFrom);
    assert.equal(d.retreatCost, retreat);
    assert.equal(d.prizeValue, 1);
    assert.deepEqual(d.weakness, { type: "water", modifier: "x2" });
    assert.equal(d.resistance, null);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === officialId), id);
    assert.deepEqual(d.regulationMarks, [reg]);
    assert.equal(d.isAceSpec, false);
    assert.equal(d.deckLimit, null);
    assert.equal(d.fieldStatus.hp, "confirmed-official");
    assert.equal(d.fieldStatus.resistance, "confirmed-none-official");
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ひのこ・たびのきずな・ヒビキの冒険はAST宣言済み", () => {
  const ember = act("ethans-cyndaquil#a1");
  assert.equal(ember.damage.base, 30);
  assert.ok(ember.effectProgram);
  assert.ok(JSON.stringify(ember.effectProgram).includes('"attachedTo":"source"'));
  const bond = act("ethans-quilava#a1");
  assert.equal(bond.kind, "ability");
  assert.equal(bond.usageLimit.max, 1);
  assert.ok(bond.effectProgram);
  assert.ok(JSON.stringify(bond.effectProgram).includes("ヒビキの冒険"));
  const adventure = act("ethans-adventure#a1");
  assert.equal(def("ethans-adventure").subCategory, "サポート");
  assert.ok(adventure.effectProgram);
  assert.ok(adventure.officialText.includes("基本炎エネルギー"));
  assert.ok(JSON.stringify(adventure.effectProgram).includes("ヒビキの"));
});

test("ビクトリーエールは継続効果で宣言済み（炎タイプの進化ポケモンへ+10）", () => {
  const a = act("victini#a1");
  assert.equal(a.kind, "ability");
  assert.equal(a.trigger.type, "continuous");
  assert.equal(a.effectProgram, null);
  assert.ok(Array.isArray(a.continuousEffects));
  assert.equal(a.continuousEffects[0].modify.value.amount, 10);
  assert.ok(JSON.stringify(a.continuousEffects).includes('"fire"'));
  assert.ok(a.sourceNote.includes("未接続"));
});

test("バディブラストととりかえチケットはplaceholderとして明示される", () => {
  const blast = act("ethans-typhlosion#a1");
  assert.equal(blast.damage.base, 40);
  assert.equal(blast.damage.formula, null);
  assert.equal(blast.effectProgram, null);
  assert.ok(blast.officialText.includes("ヒビキの冒険"));
  assert.ok(blast.sourceNote.includes("未実装"));
  assert.ok(blast.sourceNote.includes("cardsInZone"));
  const ticket = act("redeemable-ticket#a1");
  assert.equal(def("redeemable-ticket").subCategory, "グッズ");
  assert.equal(ticket.effectProgram, null);
  assert.ok(ticket.sourceNote.includes("未実装"));
});

test("代表リスト60枚がすべて名前解決でき、ACE SPECはアンフェアスタンプ1枚", () => {
  const byName = new Map(seed.definitions.map((d) => [d.name, d]));
  assert.equal(deck.cards.reduce((sum, c) => sum + c.count, 0), 60);
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "x884xG-WVCGea-8cxxxx");
  let aceCount = 0;
  for (const c of deck.cards) {
    const d = byName.get(c.name);
    assert.ok(d, c.name);
    if (d.isAceSpec) aceCount += c.count;
  }
  assert.equal(aceCount, 1);
  assert.equal(byName.get("アンフェアスタンプ").isAceSpec, true);
});
