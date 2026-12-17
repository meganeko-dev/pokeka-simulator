import test from "node:test";
import assert from "node:assert/strict";
import { currentName } from "./helpers/card-names.mjs";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 オーガポン みどりのめんex／オリーヴァex対応で追加した4種の宣言を確認する
   （代表リスト: 2026-12-05シティリーグ GIRAFULLなんば店 優勝、
   デッキコード EypSpy-7Q3ZQM-RRMM2X、公式デッキシート印刷ページで60枚確認。
   不足4種 / 5行動を追加し、264→268種、376→381行動。
   ACE SPECはアンフェアスタンプ1枚（既収録）。
   チコリータ代表収録版 M1S 003/063 は既存定義（MC 016/742）と同名別文面のため
   追加せずブロッカーとして記録） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加4種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["arboliva-ex", "48787", "I"],
    ["briar", "46174", "H"],
  ];
  for (const [id, officialId, reg] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === officialId), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  // ミニーブ／オリーニョは公式個別ページIDを二次情報で特定したが公式ページ未確認
  // （二次情報2件以上の一致で記録）。
  for (const [id, officialId] of [["smoliv", "50457"], ["dolliv", "50458"]]) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === officialId), id);
    assert.deepEqual(d.regulationMarks, ["J"], id);
    assert.equal(d.fieldStatus.hp, "confirmed-secondary-2sources", id);
    assert.equal(d.fieldStatus.retreatCost, "confirmed-secondary-2sources", id);
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン3種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    ["smoliv", 60, "basic", null, 1, 1, false],
    ["dolliv", 90, "stage1", "ミニーブ", 1, 1, false],
    ["arboliva-ex", 310, "stage2", "オリーニョ", 2, 2, true],
  ];
  for (const [id, hp, stage, evolvesFrom, retreat, prize, isEx] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, ["grass"], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: "fire", modifier: "x2" }, id);
    assert.equal(d.resistance, null, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, isEx, id);
  }
});

test("AST宣言3件（しるをとばす／リーフステップ／アロマシュート）", () => {
  assert.deepEqual(act("smoliv#a1").costs[0].energy.types, ["grass"]);
  assert.equal(act("smoliv#a1").damage.base, 20);
  assert.deepEqual(act("smoliv#a1").effectProgram.steps, []);

  assert.deepEqual(act("dolliv#a1").costs[0].energy.types, ["grass"]);
  assert.equal(act("dolliv#a1").damage.base, 40);
  assert.deepEqual(act("dolliv#a1").effectProgram.steps, []);

  // アロマシュート: 無無無160＋自分の特殊状態をすべて回復（5種のremoveCondition）。
  const aroma = act("arboliva-ex#a2");
  assert.deepEqual(aroma.costs[0].energy.types, ["colorless", "colorless", "colorless"]);
  assert.equal(aroma.damage.base, 160);
  assert.deepEqual(aroma.effectProgram.steps.map((s) => s.op),
    ["removeCondition", "removeCondition", "removeCondition", "removeCondition", "removeCondition"]);
  assert.deepEqual(aroma.effectProgram.steps.map((s) => s.condition),
    ["poisoned", "burned", "asleep", "paralyzed", "confused"]);
  for (const s of aroma.effectProgram.steps) {
    assert.equal(s.target.owner, "self");
    assert.equal(s.target.zone, "active");
  }
});

test("オイルマシンガンは6回選んで、選んだ回数×20を1回で与える宣言、ブライアは未実装で理由を明記する", () => {
  const oil = act("arboliva-ex#a1");
  assert.equal(oil.kind, "attack");
  assert.equal(oil.name, "オイルマシンガン");
  assert.deepEqual(oil.costs[0].energy.types, ["grass"]);
  assert.equal(oil.damage.base, 0);
  assert.equal(oil.effectProgram.steps[0].op, "repeat");
  assert.equal(oil.effectProgram.steps[0].times, 6);
  assert.equal(oil.effectProgram.steps[1].perTargetHits, 20);

  const briar = act("briar#a1");
  assert.equal(briar.kind, "trainer_effect");
  assert.equal(briar.effectProgram, null);
  assert.ok(briar.sourceNote.includes("未実装（placeholder）"));
  assert.ok(briar.sourceNote.includes("CAT_TRAINER_PROGRAMS"));
  // 使用条件「相手のサイドの残り枚数が2枚」は宣言要件で記録する。
  assert.deepEqual(briar.declaration, {
    kind: "and",
    items: [
      { kind: "prizesRemainingAtMost", owner: "opponent", value: 2 },
      { kind: "not", item: { kind: "prizesRemainingAtMost", owner: "opponent", value: 1 } },
    ],
  });
});

test("代表リスト60枚・ACE SPEC1枚で、カード名がすべて定義に解決する", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/ogerpon-arboliva-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "EypSpy-7Q3ZQM-RRMM2X");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(currentName(c.name)), c.name);
  const ace = deck.cards.filter((c) =>
    seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["アンフェアスタンプ", 1]]);
});
