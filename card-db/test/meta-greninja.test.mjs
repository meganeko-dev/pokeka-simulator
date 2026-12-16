import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 ゲッコウガex／メガユキメノコex対応で追加した7種の宣言を確認する
   （代表リスト: 2026-12-12シティリーグ BOOKOFF札幌南2条店 優勝、
   デッキコード c8888x-ahYXei-YG8Dx8、公式デッキシート印刷ページで60枚確認。
   不足7種 / 13行動を追加し、210→217種、292→305行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加7種が存在し、公式出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["froakie", "50104", "J"], ["frogadier", "50105", "J"],
    ["greninja-ex", "45621", "H"], ["snorunt", "48557", "I"],
    ["mega-froslass-ex", "48558", "I"], ["grand-tree", "46040", "H"],
    ["ignition-energy", "47708", "I"],
  ];
  for (const [id, cardId, reg] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex"), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
  }
  // ACE SPEC は偉大な大樹のみ（公式確認、deckLimit 1）。
  assert.equal(def("grand-tree").isAceSpec, true);
  assert.equal(def("grand-tree").deckLimit, 1);
  for (const id of ["froakie", "frogadier", "greninja-ex", "snorunt", "mega-froslass-ex", "ignition-energy"]) {
    assert.equal(def(id).isAceSpec, false, id);
    assert.equal(def(id).deckLimit, null, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン5種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    ["froakie", 70, "basic", null, 1, 1, false, "water", "lightning"],
    ["frogadier", 100, "stage1", "ケロマツ", 1, 1, false, "water", "lightning"],
    ["greninja-ex", 310, "stage2", "ゲコガシラ", 1, 2, true, "fighting", "psychic"],
    ["snorunt", 70, "basic", null, 1, 1, false, "water", "metal"],
    ["mega-froslass-ex", 310, "stage1", "ユキワラシ", 1, 3, true, "water", "metal"],
  ];
  for (const [id, hp, stage, evolvesFrom, retreat, prize, ex, type, weak] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, [type], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: weak, modifier: "x2" }, id);
    assert.equal(d.resistance, null, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, ex, id);
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
  }
  // ケロマツ／ユキワラシは公式本文抽出が図鑑文のみのため HP も二次情報。
  assert.equal(def("froakie").fieldStatus.hp, "confirmed-tcgdex");
  assert.equal(def("snorunt").fieldStatus.hp, "confirmed-tcgdex");
  assert.equal(def("frogadier").fieldStatus.hp, "confirmed-official");
  assert.equal(def("greninja-ex").fieldStatus.hp, "confirmed-official");
  assert.equal(def("mega-froslass-ex").fieldStatus.prizeValue, "confirmed-official");
  // ゲッコウガex はテラスタル（ベンチではワザのダメージを受けない）。
  assert.equal(def("greninja-ex").isTerastal, true);
  assert.equal(def("grand-tree").subCategory, "スタジアム");
  assert.equal(def("ignition-energy").subCategory, "特殊エネルギー");
  assert.deepEqual(def("ignition-energy").types, ["colorless"]);
});

test("AST宣言9件（もってくる／よびよせのじゅつ／しのびのやいば／ぶんしんれんだ／アブソリュートスノーほか）", () => {
  assert.deepEqual(act("froakie#a1").effectProgram.steps,
    [{ op: "draw", count: { kind: "fixed", value: 1 } }]);
  assert.equal(act("froakie#a2").damage.base, 10);

  const call = act("frogadier#a1");
  assert.deepEqual(call.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "revealCards", "moveCards", "shuffleDeck"]);
  assert.deepEqual(call.effectProgram.steps[0].count, { kind: "upTo", value: 3 });
  assert.deepEqual(call.effectProgram.steps[0].filter, { category: "pokemon" });
  assert.equal(act("frogadier#a2").damage.base, 50);

  const blade = act("greninja-ex#a1");
  assert.equal(blade.damage.base, 170);
  assert.equal(blade.effectProgram.steps[0].op, "optional");
  assert.deepEqual(blade.effectProgram.steps[0].steps.map((s) => s.op),
    ["searchDeck", "moveCards", "shuffleDeck"]);
  assert.deepEqual(blade.effectProgram.steps[0].steps[0].count, { kind: "fixed", value: 1 });
  assert.equal(blade.effectProgram.steps[0].steps[0].selectionRequirement, "mandatoryIfCandidates");

  const clones = act("greninja-ex#a2");
  assert.equal(clones.damage.base, 0);
  assert.deepEqual(clones.effectProgram.steps.map((s) => s.op),
    ["chooseCards", "discard", "choosePokemon", "forEach"]);
  assert.deepEqual(clones.effectProgram.steps[0].count, { kind: "fixed", value: 2 });
  assert.equal(clones.effectProgram.steps[0].from.attachedTo, "source");
  assert.equal(clones.effectProgram.steps[2].target.owner, "opponent");
  assert.equal(clones.effectProgram.steps[2].target.zone, "field");
  assert.equal(clones.effectProgram.steps[2].target.min, 2);
  assert.equal(clones.effectProgram.steps[2].target.max, 2);
  assert.equal(clones.effectProgram.steps[3].steps[0].amount.value, 120);
  assert.deepEqual(clones.costs,
    [{ kind: "energy", energy: { count: 3, types: ["water", "colorless", "colorless"] } }]);

  assert.equal(act("snorunt#a1").damage.base, 10);

  const snow = act("mega-froslass-ex#a2");
  assert.equal(snow.damage.base, 150);
  assert.deepEqual(snow.effectProgram.steps,
    [{ op: "applyCondition", condition: "asleep",
       target: { owner: "opponent", selection: "auto", zone: "active" } }]);

  // イグニッションエネルギーの基本供給（無色1個ぶん）は継続効果で宣言。
  assert.deepEqual(act("ignition-energy#a1").continuousEffects[0].modify,
    { field: "energyProvision", operation: "countsAs",
      value: { types: ["colorless"], count: 1 } });
});

test("placeholder1件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["grand-tree#a1"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  // うらみぶしは相手の手札の枚数×50（第2弾 2a で宣言）。
  assert.equal(act("mega-froslass-ex#a1").damage.base, 0);
  assert.equal(act("mega-froslass-ex#a1").damage.formula.per, 50);
  assert.ok(act("mega-froslass-ex#a1").officialText.includes("相手の手札の枚数×50"));
  assert.ok(act("grand-tree#a1").officialText.includes("1進化ポケモン"));
  // イグニッションエネルギーは第3弾 3b で宣言。
  assert.deepEqual(act("ignition-energy#a2").continuousEffects[0].modify.value, { types: ["colorless"], count: 3, hostFilter: { isBasicPokemon: false } });
  assert.equal(act("ignition-energy#a3").trigger.type, "turn_end");
  assert.deepEqual(act("ignition-energy#a3").effectProgram.steps, [{ op: "discard", cards: "$thisCard" }]);
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/greninja-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "c8888x-ahYXei-YG8Dx8");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const byName = new Map(seed.definitions.map((d) => [d.name, d]));
  let ace = 0;
  for (const c of deck.cards) {
    const d = byName.get(c.name);
    assert.ok(d, c.name);
    assert.equal(d.category, c.kind, c.name);
    if (d.isAceSpec) ace += c.count;
  }
  assert.equal(ace, 1);
  // 進化連鎖が閉じている。
  assert.equal(byName.get("ゲコガシラ").evolvesFrom, "ケロマツ");
  assert.equal(byName.get("ゲッコウガex").evolvesFrom, "ゲコガシラ");
  assert.equal(byName.get("メガユキメノコex").evolvesFrom, "ユキワラシ");
});
