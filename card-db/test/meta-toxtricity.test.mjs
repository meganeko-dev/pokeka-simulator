import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 ストリンダーバレット対応で追加した6種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ GIRAFULLなんば店 優勝、
   デッキコード Vkfwbf-81Hg9C-kkVVkV、公式デッキシート印刷ページで60枚確認。
   不足6種 / 11行動を追加し、234→240種、329→340行動。
   同名ブロッカーなし。代表リスト収録版の既収録ポケモン4種は同文面確認済み） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加6種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["toxel", "48482", "M-P-047", "I"],
    ["toxtricity", "48397", "M2-057", "I"],
    ["team-rockets-sneasel", "48626", "M2a-104", "I"],
    ["brute-bonnet", "49203", "MC-487", "H"],
    ["mega-absol-ex", "47771", "M1L-038", "I"],
    ["hassel", "45789", "SV6-098", "H"],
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
  assert.equal(def("hassel").subCategory, "サポート");
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン5種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    ["toxel", 70, "basic", null, "fighting", 1, 1, false],
    ["toxtricity", 140, "stage1", "エレズン", "fighting", 2, 1, false],
    ["team-rockets-sneasel", 80, "basic", null, "grass", 1, 1, false],
    ["brute-bonnet", 120, "basic", null, "grass", 3, 1, false],
    ["mega-absol-ex", 280, "basic", null, "grass", 2, 3, true],
  ];
  for (const [id, hp, stage, evolvesFrom, weak, retreat, prize, isEx] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, ["darkness"], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: weak, modifier: "x2" }, id);
    assert.equal(d.resistance, null, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, isEx, id);
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
    assert.equal(d.fieldStatus.resistance, "confirmed-official", id);
  }
  // エレズンのHPは公式本文抽出で未確認のためTCGdex補完として記録する。
  assert.equal(def("toxel").fieldStatus.hp, "confirmed-tcgdex");
  assert.equal(def("toxtricity").fieldStatus.hp, "confirmed-official");
  // メガアブソルexのサイド3枚は公式の特別なルールで確認。
  assert.equal(def("mega-absol-ex").fieldStatus.prizeValue, "confirmed-official");
  // 既収録メガアブソルZexとは別定義として共存する。
  assert.equal(def("mega-absol-z-ex").hp, 270);
});

test("AST宣言7件（なかまをよぶ／やんちゃげり／バッドアッパー／ひっぱたく／ひっかく／どくをとばす／あくのかぎづめ）", () => {
  // なかまをよぶ: モグリュー型 searchDeck upTo 2・limitToBenchSpace、コスト悪1。
  const call = act("toxel#a1");
  assert.deepEqual(call.costs[0].energy.types, ["darkness"]);
  assert.deepEqual(call.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "moveCards", "shuffleDeck"]);
  assert.equal(call.effectProgram.steps[0].limitToBenchSpace, true);
  assert.equal(act("toxel#a2").damage.base, 20);

  // バッドアッパー: 基本悪エネルギー探索（optional）→ベンチの悪ポケモンへ付着→ダメカン2個→切る。
  const upper = act("toxtricity#a1");
  assert.equal(upper.trigger.type, "activated");
  assert.deepEqual(upper.usageLimit, { max: 1, period: "turn", scope: "sourceInstance" });
  assert.deepEqual(upper.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "forEach", "shuffleDeck"]);
  assert.deepEqual(upper.effectProgram.steps[0].filter,
    { category: "energy", subCategory: "基本エネルギー", types: ["darkness"] });
  const attach = upper.effectProgram.steps[1].steps;
  assert.deepEqual(attach.map((s) => s.op), ["choosePokemon", "forEach"]);
  assert.equal(attach[0].target.zone, "bench");
  assert.deepEqual(attach[0].target.filter, { types: ["darkness"] });
  assert.deepEqual(attach[1].steps.map((s) => s.op), ["attachEnergy", "placeDamageCounters"]);
  assert.equal(attach[1].steps[1].value, 2);
  assert.equal(act("toxtricity#a2").damage.base, 100);

  assert.equal(act("team-rockets-sneasel#a1").damage.base, 20);

  // どくをとばす: applyCondition poisoned（相手バトル場）。
  const poison = act("brute-bonnet#a1");
  assert.deepEqual(poison.effectProgram.steps.map((s) => s.op), ["applyCondition"]);
  assert.equal(poison.effectProgram.steps[0].condition, "poisoned");

  // あくのかぎづめ: 悪悪無200＋相手手札1枚選択→トラッシュ（エリカ型）。
  const claw = act("mega-absol-ex#a2");
  assert.deepEqual(claw.costs[0].energy.types, ["darkness", "darkness", "colorless"]);
  assert.equal(claw.damage.base, 200);
  assert.deepEqual(claw.effectProgram.steps.map((s) => s.op), ["chooseCards", "discard"]);
  assert.deepEqual(claw.effectProgram.steps[0].from, { owner: "opponent", zone: "hand" });
});

test("placeholder4件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["team-rockets-sneasel#a2", "brute-bonnet#a2", "mega-absol-ex#a1", "hassel#a1"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  // ねくびをかくは0、まくしなぐるは基本50のみ記録（可変部は未実装で過小）。
  assert.equal(act("team-rockets-sneasel#a2").damage.base, 0);
  assert.deepEqual(act("team-rockets-sneasel#a2").costs[0].energy.types, ["darkness", "darkness"]);
  assert.equal(act("brute-bonnet#a2").damage.base, 50);
  assert.deepEqual(act("mega-absol-ex#a1").costs[0].energy.types, ["darkness", "colorless"]);
  // ハッサクの使用条件は declaration で記録する。
  assert.deepEqual(act("hassel#a1").declaration, { kind: "pokemonKoedOnOpponentPrevTurn" });
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/toxtricity-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "Vkfwbf-81Hg9C-kkVVkV");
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
  // ACE SPECはシークレットボックス（既収録、deckLimit 1）。
  assert.equal(byName.get("シークレットボックス").deckLimit, 1);
  // 進化連鎖が閉じている。
  assert.equal(byName.get("ストリンダー").evolvesFrom, "エレズン");
});
