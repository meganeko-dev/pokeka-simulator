import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-16 ブルンゲルex対応で追加した8種の宣言を確認する
   （代表リスト: 2026-12-05シティリーグ 宝島高蔵寺店 ベスト4 ノエル選手、
   デッキコード 99LngL-dhm6dq-nHnLnH、公式デッキシート印刷ページで60枚確認。
   不足8種 / 12行動を追加し、304→312種、438→450行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加8種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["golett", "50778", "J"],
    ["mega-golurk-ex", "50371", "J"],
    ["frillish", "47663", "I"],
    ["jellicent-ex", "48082", "I"],
    ["scream-tail-ex", "49069", "H"],
    ["unown", "50672", "J"],
    ["flutter-mane", "49071", "H"],
    ["mystery-garden", "48709", "I"],
  ];
  for (const [id, cardId, reg] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
    // 追加8種はACE SPECではない（代表リストのACE SPECは既存のシークレットボックス）。
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  assert.equal(def("mystery-garden").subCategory, "スタジアム");
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン7種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    // id, hp, stage, evolvesFrom, retreat, weak, resist, prize, isEx
    ["golett", 90, "basic", null, 3, "darkness", "fighting", 1, false],
    ["mega-golurk-ex", 350, "stage1", "ゴビット", 3, "darkness", "fighting", 3, true],
    ["frillish", 80, "basic", null, 3, "darkness", "fighting", 1, false],
    ["jellicent-ex", 270, "stage1", "プルリル", 3, "darkness", "fighting", 2, true],
    ["scream-tail-ex", 190, "basic", null, 1, "darkness", "fighting", 2, true],
    ["unown", 80, "basic", null, 1, "darkness", "fighting", 1, false],
    ["flutter-mane", 90, "basic", null, 1, "metal", null, 1, false],
  ];
  for (const [id, hp, stage, evolvesFrom, retreat, weak, resist, prize, isEx] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, ["psychic"], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.equal(d.fieldStatus.retreatCost, "confirmed-secondary-2sources", id);
    assert.deepEqual(d.weakness, { type: weak, modifier: "x2" }, id);
    assert.deepEqual(d.resistance, resist ? { type: resist, modifier: "-30" } : null, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, isEx, id);
    assert.equal(d.isBasicPokemon, stage === "basic", id);
  }
});

test("AST宣言5件（なぐる／ゴライアスパンチ／うみのかげ／かみくだく／たたりとばす）", () => {
  assert.equal(act("golett#a1").damage.base, 50);
  assert.deepEqual(act("golett#a1").costs[0].energy, { count: 2, types: ["psychic", "psychic"] });
  assert.deepEqual(act("golett#a1").effectProgram.steps, []);

  const punch = act("mega-golurk-ex#a2");
  assert.equal(punch.damage.base, 300);
  assert.deepEqual(punch.effectProgram.steps.map((s) => s.op), ["damage"]);
  assert.equal(punch.effectProgram.steps[0].toPokemon, "$self");
  assert.equal(punch.effectProgram.steps[0].amount.value, 30);

  const shade = act("frillish#a1");
  assert.equal(shade.damage.base, 20);
  assert.equal(shade.effectProgram.steps[0].op, "addModifier");
  assert.equal(shade.effectProgram.steps[0].effect.modify.field, "cardPlay");
  assert.equal(shade.effectProgram.steps[0].effect.appliesTo.filter.subCategory, "グッズ");
  assert.equal(shade.effectProgram.steps[0].effect.duration, "untilEndOfOpponentTurn");

  const crunch = act("scream-tail-ex#a2");
  assert.equal(crunch.damage.base, 120);
  assert.deepEqual(crunch.costs[0].energy, { count: 3, types: ["psychic", "colorless", "colorless"] });
  assert.deepEqual(crunch.effectProgram.steps.map((s) => s.op), ["chooseCards", "discard"]);

  const hex = act("flutter-mane#a2");
  assert.equal(hex.damage.base, 90);
  assert.equal(hex.effectProgram.steps[0].op, "repeat");
  assert.equal(hex.effectProgram.steps[0].times, 2);
});

test("継続効果宣言3件（きどうせいげん／うみののろい／あんやのはばたき）", () => {
  const restriction = act("mega-golurk-ex#a1");
  assert.equal(restriction.effectProgram, null);
  assert.equal(restriction.continuousEffects[0].modify.field, "attackUsage");
  assert.equal(restriction.continuousEffects[0].condition.item.value, 10);
  assert.ok(restriction.sourceNote.includes("未確認"));

  const curse = act("jellicent-ex#a1");
  assert.equal(curse.effectProgram, null);
  assert.deepEqual(curse.continuousEffects.map((e) => e.appliesTo.filter.subCategory),
    ["グッズ", "ポケモンのどうぐ"]);
  assert.equal(curse.continuousEffects[0].sourceZone, "active");
  assert.ok(curse.sourceNote.includes("未確認"));

  const flutter = act("flutter-mane#a1");
  assert.equal(flutter.effectProgram, null);
  assert.equal(flutter.continuousEffects[0].modify.field, "ability");
  assert.equal(flutter.continuousEffects[0].appliesTo.zone, "active");
  assert.ok(flutter.sourceNote.includes("実行されない"));
});

test("placeholder2件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["scream-tail-ex#a1", "unown#a1"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  assert.equal(act("jellicent-ex#a2").damage.base, 80);
  assert.equal(act("jellicent-ex#a2").damage.formula.amount, 80); // 第1弾で宣言
  assert.equal(act("unown#a1").damage.base, 40);
  assert.ok(act("scream-tail-ex#a1").officialText.includes("後攻プレイヤーの最初の番"));
  assert.equal(act("mystery-garden#a1").continuousEffects[0].modify.value.action, "runProgram"); // 第2弾 2c で宣言
  assert.ok(act("mystery-garden#a1").officialText.includes("［超］ポケモン"));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/jellicent-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "99LngL-dhm6dq-nHnLnH");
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
  assert.equal(byName.get("シークレットボックス").deckLimit, 1);
  // 進化連鎖が閉じている。
  assert.equal(byName.get("メガゴルーグex").evolvesFrom, "ゴビット");
  assert.equal(byName.get("ブルンゲルex").evolvesFrom, "プルリル");
});
