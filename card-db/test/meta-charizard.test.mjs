import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 メガリザードンXex／メガリザードンYex対応で追加した7種の宣言を確認する
   （代表リスト: 2026-12-05シティリーグ GIRAFULLなんば店 ベスト8、
   デッキコード kVvkVk-UBBQeR-bfFVkF、公式デッキシート印刷ページで60枚確認。
   不足7種 / 9行動を追加し、257→264種、367→376行動。
   ACE SPECはネオアッパーエネルギー1枚（既収録）） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加7種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["mega-charizard-x-ex", "48500", "M2-013", "I"],
    ["mega-charizard-y-ex", "50034", "MC-085", "J"],
    ["oricorio-ex", "48517", "M2-018", "I"],
    ["energy-retrieval", "49352", "MC-636", "I"],
    ["firebreather", "48513", "M2-078", "I"],
  ];
  for (const [id, officialId, tcgdexId, reg] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === officialId), id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex" && s.cardId === tcgdexId), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  // ヒトカゲ／リザードは公式個別ページID未特定（TCGdex二次情報）。
  for (const [id, tcgdexId] of [["charmander", "M2-011"], ["charmeleon", "M2-012"]]) {
    const d = def(id);
    assert.ok(d, id);
    assert.equal(d.verificationSources.some((s) => s.source === "official-card-db"), false, id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex" && s.cardId === tcgdexId), id);
    assert.deepEqual(d.regulationMarks, ["I"], id);
    assert.equal(d.fieldStatus.hp, "confirmed-tcgdex", id);
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン5種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    ["charmander", 80, "basic", null, 2, 1, false],
    ["charmeleon", 110, "stage1", "ヒトカゲ", 2, 1, false],
    ["mega-charizard-x-ex", 360, "stage2", "リザード", 2, 3, true],
    ["mega-charizard-y-ex", 360, "stage2", "リザード", 1, 3, true],
    ["oricorio-ex", 190, "basic", null, 1, 2, true],
  ];
  for (const [id, hp, stage, evolvesFrom, retreat, prize, isEx] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, ["fire"], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: "water", modifier: "x2" }, id);
    assert.equal(d.resistance, null, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, isEx, id);
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
  }
});

test("ヒトカゲ「みがる」は条件つき継続効果（エネルギー未付着で にげる0、$self）で宣言する", () => {
  const a = act("charmander#a1");
  assert.equal(a.kind, "ability");
  assert.equal(a.name, "みがる");
  assert.equal(a.effectProgram, null);
  assert.equal(a.continuousEffects.length, 1);
  const eff = a.continuousEffects[0];
  assert.equal(eff.kind, "modifier");
  assert.equal(eff.appliesTo, "$self");
  assert.deepEqual(eff.modify, { field: "retreatCost", operation: "setToZero" });
  assert.equal(eff.condition.kind, "not");
  assert.equal(eff.condition.item.kind, "attachedEnergy");
  assert.equal(eff.condition.item.atLeast, 1);
  // エンジン未接続であることを明記する。
  assert.ok(a.sourceNote.includes("未接続"));
  assert.ok(a.sourceNote.includes("拡張案"));
});

test("AST宣言7件（ひだね／ひをはく／インフェルノX／プロージョンY／ほのおのつばさ／エネルギー回収／ひふきやろう）", () => {
  assert.deepEqual(act("charmander#a2").costs[0].energy.types, ["fire"]);
  assert.equal(act("charmander#a2").damage.base, 20);
  assert.deepEqual(act("charmander#a2").effectProgram.steps, []);

  assert.deepEqual(act("charmeleon#a1").costs[0].energy.types, ["fire"]);
  assert.equal(act("charmeleon#a1").damage.base, 40);
  assert.deepEqual(act("charmeleon#a1").effectProgram.steps, []);

  // インフェルノX: 炎エネルギーを好きなだけトラッシュし枚数×90。
  const inferno = act("mega-charizard-x-ex#a1");
  assert.deepEqual(inferno.costs[0].energy.types, ["fire", "fire"]);
  assert.equal(inferno.damage.base, 0);
  assert.deepEqual(inferno.effectProgram.steps.map((s) => s.op),
    ["chooseCards", "discard", "damage"]);
  assert.deepEqual(inferno.effectProgram.steps[0].count, { kind: "any" });
  assert.deepEqual(inferno.effectProgram.steps[0].filter.types, ["fire"]);
  assert.equal(inferno.effectProgram.steps[0].bindCount, "trashedCount");
  assert.deepEqual(inferno.effectProgram.steps[2].amount,
    { kind: "perBoundVariable", per: 90, ref: "trashedCount" });

  // プロージョンY: 自分のエネルギーを3個トラッシュし相手1匹に280。
  const plosion = act("mega-charizard-y-ex#a1");
  assert.deepEqual(plosion.costs[0].energy.types, ["fire", "fire", "colorless"]);
  assert.equal(plosion.damage.base, 0);
  assert.deepEqual(plosion.effectProgram.steps.map((s) => s.op),
    ["chooseCards", "discard", "choosePokemon", "forEach"]);
  assert.deepEqual(plosion.effectProgram.steps[0].count, { kind: "fixed", value: 3 });
  assert.equal(plosion.effectProgram.steps[0].from.attachedTo, "source");
  assert.equal(plosion.effectProgram.steps[2].target.zone, "field");
  assert.equal(plosion.effectProgram.steps[3].steps[0].op, "damage");
  assert.deepEqual(plosion.effectProgram.steps[3].steps[0].amount,
    { kind: "fixed", value: 280 });

  assert.deepEqual(act("oricorio-ex#a2").costs[0].energy.types,
    ["fire", "fire", "colorless"]);
  assert.equal(act("oricorio-ex#a2").damage.base, 110);
  assert.deepEqual(act("oricorio-ex#a2").effectProgram.steps, []);

  // エネルギー回収: トラッシュの基本エネルギー2枚までを手札へ。
  const retrieval = act("energy-retrieval#a1");
  assert.deepEqual(retrieval.effectProgram.steps.map((s) => s.op),
    ["chooseCards", "revealCards", "moveCards"]);
  assert.deepEqual(retrieval.effectProgram.steps[0].count, { kind: "upTo", value: 2 });
  assert.ok(retrieval.sourceNote.includes("CAT_TRAINER_PROGRAMS"));

  // ひふきやろう: 山札の基本炎エネルギー7枚までを手札へ。
  const firebreather = act("firebreather#a1");
  assert.deepEqual(firebreather.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "revealCards", "moveCards", "shuffleDeck"]);
  assert.deepEqual(firebreather.effectProgram.steps[0].count, { kind: "upTo", value: 7 });
  assert.deepEqual(firebreather.effectProgram.steps[0].filter.types, ["fire"]);
  assert.ok(firebreather.sourceNote.includes("CAT_TRAINER_PROGRAMS"));
});

test("placeholder1件（エキサイトターボ）は effectProgram null で未実装・拡張案を明記する", () => {
  const a = act("oricorio-ex#a1");
  assert.equal(a.kind, "ability");
  assert.equal(a.name, "エキサイトターボ");
  assert.equal(a.effectProgram, null);
  assert.equal(a.usageLimit, null);
  assert.ok(a.sourceNote.includes("未実装（placeholder）"));
  assert.ok(a.sourceNote.includes("拡張案"));
  assert.ok(a.sourceNote.includes("isMegaEvolutionEx"));
});

test("代表リスト60枚・ACE SPEC1枚で、カード名がすべて定義に解決する", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/charizard-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "kVvkVk-UBBQeR-bfFVkF");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(c.name), c.name);
  const ace = deck.cards.filter((c) =>
    seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["ネオアッパーエネルギー", 1]]);
});
