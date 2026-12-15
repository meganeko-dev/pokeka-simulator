import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 メガサーナイトex対応で追加した4種の宣言を確認する
   （代表リスト: 2026-12-08シティリーグ トーナメントセンターバトロコ柏駅前 ベスト16、
   デッキコード c8xcGc-uhJAHa-488cYa、公式デッキシート印刷ページで60枚確認。
   不足4種 / 7行動を追加し、240→244種、340→347行動。
   同名ブロッカーなし。ACE SPECは既収録の偉大な大樹） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加4種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["ralts", "47836", "M1S-040", "I"],
    ["kirlia", "47837", "M1S-041", "I"],
    ["mega-gardevoir-ex", "49986", "M2a-226", "I"],
    ["azs-tranquility", "50217", "M4-075", "J"],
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
  assert.equal(def("azs-tranquility").subCategory, "サポート");
  // ACE SPECは既収録の偉大な大樹1枚。
  assert.equal(def("grand-tree").isAceSpec, true);
  assert.equal(def("grand-tree").deckLimit, 1);
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン3種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    ["ralts", 70, "basic", null, 1, 1, false],
    ["kirlia", 100, "stage1", "ラルトス", 1, 1, false],
    ["mega-gardevoir-ex", 360, "stage2", "キルリア", 2, 3, true],
  ];
  for (const [id, hp, stage, evolvesFrom, retreat, prize, isEx] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, ["psychic"], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: "darkness", modifier: "x2" }, id);
    assert.deepEqual(d.resistance, { type: "fighting", amount: -30 }, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, isEx, id);
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
    assert.equal(d.fieldStatus.resistance, "confirmed-tcgdex", id);
  }
  // ラルトスのHPは公式本文抽出で未確認のためTCGdex補完として記録する。
  assert.equal(def("ralts").fieldStatus.hp, "confirmed-tcgdex");
  assert.equal(def("kirlia").fieldStatus.hp, "confirmed-official");
  assert.equal(def("mega-gardevoir-ex").fieldStatus.hp, "confirmed-official");
  // メガサーナイトexのサイド3枚は公式の特別なルールで確認。
  assert.equal(def("mega-gardevoir-ex").fieldStatus.prizeValue, "confirmed-official");
});

test("AST宣言6件（もってくる／ずつき／コールサイン／サイコショット／あふれるねがい／AZの安らぎ）", () => {
  // もってくる: draw 1、コスト無1。ずつき: 超10。
  assert.deepEqual(act("ralts#a1").costs[0].energy.types, ["colorless"]);
  assert.deepEqual(act("ralts#a1").effectProgram.steps.map((s) => s.op), ["draw"]);
  assert.equal(act("ralts#a2").damage.base, 10);

  // コールサイン: searchDeck（ポケモン3枚まで）→公開→手札→切る、コスト超1。
  const call = act("kirlia#a1");
  assert.deepEqual(call.costs[0].energy.types, ["psychic"]);
  assert.deepEqual(call.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "revealCards", "moveCards", "shuffleDeck"]);
  assert.deepEqual(call.effectProgram.steps[0].count, { kind: "upTo", value: 3 });
  assert.deepEqual(call.effectProgram.steps[0].filter, { category: "pokemon" });
  assert.equal(act("kirlia#a2").damage.base, 30);

  // あふれるねがい: ベンチ全員選択→各ベンチに基本超エネルギー探索→付着→切る。
  const wish = act("mega-gardevoir-ex#a1");
  assert.deepEqual(wish.costs[0].energy.types, ["psychic"]);
  assert.deepEqual(wish.effectProgram.steps.map((s) => s.op),
    ["choosePokemon", "forEach", "shuffleDeck"]);
  assert.equal(wish.effectProgram.steps[0].target.zone, "bench");
  assert.equal(wish.effectProgram.steps[0].target.min, 8);
  const inner = wish.effectProgram.steps[1].steps;
  assert.deepEqual(inner.map((s) => s.op), ["searchDeck", "forEach"]);
  assert.deepEqual(inner[0].filter,
    { category: "energy", subCategory: "基本エネルギー", types: ["psychic"] });
  assert.deepEqual(inner[1].steps.map((s) => s.op), ["attachEnergy"]);
  assert.equal(inner[1].steps[0].toPokemon, "$benchPokemon");

  // AZの安らぎ: バトル場ex束縛→ベンチ選択→入れ替え→束縛分のみ heal 8。
  const az = act("azs-tranquility#a1");
  assert.deepEqual(az.effectProgram.steps.map((s) => s.op),
    ["choosePokemon", "chooseTarget", "switchActive", "forEach"]);
  assert.equal(az.effectProgram.steps[0].target.zone, "active");
  assert.deepEqual(az.effectProgram.steps[0].target.filter, { isPokemonEx: true });
  assert.deepEqual(az.effectProgram.steps[3].steps.map((s) => s.op), ["heal"]);
  assert.deepEqual(az.effectProgram.steps[3].steps[0].count, { kind: "fixed", value: 8 });
});

test("placeholder1件（メガシンフォニア）は effectProgram null で未実装・拡張案を明記する", () => {
  const a = act("mega-gardevoir-ex#a2");
  assert.equal(a.effectProgram, null);
  assert.ok(a.sourceNote.includes("未実装（placeholder）"));
  assert.ok(a.sourceNote.includes("拡張案"));
  // 超エネルギーの数を数える count 種別が無いため0ダメージで記録（過小）。
  assert.equal(a.damage.base, 0);
  assert.equal(a.damage.formula, null);
  assert.deepEqual(a.costs[0].energy.types, ["psychic"]);
});

test("代表リスト60枚・ACE SPEC1枚で、カード名がすべて定義に解決する", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/gardevoir-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "c8xcGc-uhJAHa-488cYa");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(c.name), c.name);
  const ace = deck.cards.filter((c) =>
    seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["偉大な大樹", 1]]);
});
