import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 メガミミロップex対応で追加した4種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ GIRAFULLなんば店 ベスト8、
   デッキコード MyXRM3-pmPKwz-pyESMX、公式デッキシート印刷ページで60枚確認。
   不足4種 / 7行動を追加し、244→248種、347→354行動。
   ノコッチMC 574/742は同名ブロッカー。ACE SPECは既収録のリッチエネルギー） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加4種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["buneary", "48411", "M2-071", "I"],
    ["mega-lopunny-ex", "48412", "M2-072", "I"],
    ["cacnea", "50342", "M6-004", "J"],
    ["cacturne", "50343", "M6-005", "J"],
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
  // ACE SPECは既収録のリッチエネルギー1枚。
  assert.equal(def("rich-energy").isAceSpec, true);
  assert.equal(def("rich-energy").deckLimit, 1);
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン4種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    ["buneary", 70, "colorless", "basic", null, 1, 1, false, "fighting"],
    ["mega-lopunny-ex", 330, "colorless", "stage1", "ミミロル", 1, 3, true, "fighting"],
    ["cacnea", 70, "grass", "basic", null, 2, 1, false, "fire"],
    ["cacturne", 130, "grass", "stage1", "サボネア", 2, 1, false, "fire"],
  ];
  for (const [id, hp, type, stage, evolvesFrom, retreat, prize, isEx, weak] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, [type], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: weak, modifier: "x2" }, id);
    assert.equal(d.resistance, null, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, isEx, id);
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
  }
  // ミミロル／サボネアのHPは公式本文抽出で未確認のためTCGdex補完として記録する。
  assert.equal(def("buneary").fieldStatus.hp, "confirmed-tcgdex");
  assert.equal(def("cacnea").fieldStatus.hp, "confirmed-tcgdex");
  assert.equal(def("mega-lopunny-ex").fieldStatus.hp, "confirmed-official");
  assert.equal(def("cacturne").fieldStatus.hp, "confirmed-official");
  // メガミミロップexのサイド3枚は公式の特別なルールで確認。
  assert.equal(def("mega-lopunny-ex").fieldStatus.prizeValue, "confirmed-official");
});

test("AST宣言4件（はしゃぐ／キック／はねとばす／ちょくげきだん）", () => {
  // はしゃぐ: 自分のベンチ選択→入れ替え、コスト無1。キック: 無無20。
  assert.deepEqual(act("buneary#a1").costs[0].energy.types, ["colorless"]);
  assert.deepEqual(act("buneary#a1").effectProgram.steps.map((s) => s.op),
    ["chooseTarget", "switchActive"]);
  assert.equal(act("buneary#a1").effectProgram.steps[0].target.zone, "bench");
  assert.equal(act("buneary#a1").effectProgram.steps[0].target.owner, "self");
  assert.deepEqual(act("buneary#a2").costs[0].energy.types, ["colorless", "colorless"]);
  assert.equal(act("buneary#a2").damage.base, 20);

  // はねとばす: 基本10＋コイン1回オモテで10追加。
  assert.deepEqual(act("cacnea#a1").damage,
    { base: 10, formula: { op: "coinFlipTimes", flips: 1, perHeads: 10 } });

  // ちょくげきだん: 相手の場から対象選択（beforeDamage）、30ダメージ。
  const snipe = act("cacturne#a1");
  assert.deepEqual(snipe.costs[0].energy.types, ["colorless"]);
  assert.equal(snipe.damage.base, 30);
  assert.deepEqual(snipe.effectProgram.steps.map((s) => s.op), ["chooseTarget"]);
  assert.equal(snipe.effectProgram.steps[0].phase, "beforeDamage");
  assert.equal(snipe.effectProgram.steps[0].target.zone, "field");
  assert.equal(snipe.effectProgram.steps[0].target.owner, "opponent");
});

test("しっぷうづきは未実装（拡張案を明記）、パニッシュニードルは第2弾 2b で宣言", () => {
  const rows = [
    ["mega-lopunny-ex#a1", 60, ["colorless"]],
  ];
  for (const [id, base, types] of rows) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
    // 追加ダメージは未表現のため基本ダメージのみ記録（過小）。
    assert.equal(a.damage.base, base, id);
    assert.equal(a.damage.formula, null, id);
    assert.deepEqual(a.costs[0].energy.types, types, id);
  }
  const needle = act("cacturne#a2");
  assert.equal(needle.damage.base, 10);
  assert.equal(needle.damage.formula.per, 50);
  assert.deepEqual(needle.damage.formula.count.filter, { hasAbility: true });
  assert.deepEqual(needle.costs[0].energy.types, ["grass"]);
  // スパイクホッパーは第1弾で宣言。
  const hopper = act("mega-lopunny-ex#a2");
  assert.equal(hopper.damage.base, 160);
  assert.equal(hopper.damage.ignoreEffectsOnDefender, true);
  assert.deepEqual(hopper.costs[0].energy.types, ["colorless", "colorless"]);
});

test("代表リスト60枚・ACE SPEC1枚で、カード名がすべて定義に解決する", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/lopunny-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "MyXRM3-pmPKwz-pyESMX");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(c.name), c.name);
  const ace = deck.cards.filter((c) =>
    seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["リッチエネルギー", 1]]);
});
