import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 ブリジュラスex対応で追加した4種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ トーナメントセンターバトロコ水戸駅前 優勝、
   デッキコード 9n9ngn-zalzvS-LgPNLn、公式デッキシート印刷ページで60枚確認。
   不足4種 / 7行動を追加し、230→234種、322→329行動。
   代表リストのノコッチ SV9 078/100 は既存定義と別文面のため同名ブロッカー） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加4種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["duraludon", "46773", "SV8a-112", "H"],
    ["archaludon-ex", "46334", "SV7a-037", "H"],
    ["fan-rotom", "46792", "SV8a-131", "H"],
    ["pokemon-catcher", "47354", "SV9a-059", "I"],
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
  // ポケモンキャッチャーのレギュレーションは二次情報の食い違い（TCGdexはG）を記録する。
  assert.ok(def("pokemon-catcher").regulationMarksNote.includes("食い違い"));
  assert.equal(def("pokemon-catcher").subCategory, "グッズ");
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン3種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    ["duraludon", 130, "basic", null, "metal", "fire", "grass", 2, 1, false],
    ["archaludon-ex", 300, "stage1", "ジュラルドン", "metal", "fire", "grass", 2, 2, true],
    ["fan-rotom", 70, "basic", null, "colorless", "lightning", "fighting", 1, 1, false],
  ];
  for (const [id, hp, stage, evolvesFrom, type, weak, res, retreat, prize, isEx] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, [type], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: weak, modifier: "x2" }, id);
    assert.deepEqual(d.resistance, { type: res, modifier: "-30" }, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, isEx, id);
    assert.equal(d.fieldStatus.hp, "confirmed-official", id);
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
  }
  assert.equal(def("duraludon").fieldStatus.ability, "confirmed-none-official");
  assert.equal(def("archaludon-ex").fieldStatus.prizeValue, "confirmed-official");
});

test("AST宣言5件（ぶちかます／ごうきんビルド／メタルディフェンダー／とつげきランディング／ポケモンキャッチャー）", () => {
  assert.equal(act("duraludon#a1").damage.base, 30);
  assert.deepEqual(act("duraludon#a1").effectProgram.steps, []);

  // ごうきんビルド: on_evolve＋（対象選択→トラッシュの基本鋼選択→付着）×2で分配を表す。
  const alloy = act("archaludon-ex#a1");
  assert.equal(alloy.trigger.type, "on_evolve");
  assert.deepEqual(alloy.effectProgram.steps.map((s) => s.op),
    ["choosePokemon", "forEach", "choosePokemon", "forEach"]);
  assert.deepEqual(alloy.effectProgram.steps[0].target.filter, { types: ["metal"] });
  const inner = alloy.effectProgram.steps[1].steps;
  assert.deepEqual(inner.map((s) => s.op), ["chooseCards", "forEach"]);
  assert.equal(inner[0].from.zone, "discard");
  assert.deepEqual(inner[0].filter,
    { category: "energy", subCategory: "基本エネルギー", types: ["metal"] });
  assert.equal(inner[1].steps[0].op, "attachEnergy");

  // メタルディフェンダー: 鋼鋼鋼220＋弱点消去modifier宣言（エンジン未接続）。
  const defender = act("archaludon-ex#a2");
  assert.deepEqual(defender.costs[0].energy.types, ["metal", "metal", "metal"]);
  assert.equal(defender.damage.base, 220);
  assert.deepEqual(defender.effectProgram.steps[0].effect.modify,
    { field: "weakness", operation: "remove" });
  assert.equal(defender.effectProgram.steps[0].effect.duration, "untilEndOfOpponentTurn");
  assert.ok(defender.sourceNote.includes("エンジン"));

  // とつげきランディング: スタジアム有無を宣言要件で表す。
  const landing = act("fan-rotom#a2");
  assert.equal(landing.damage.base, 70);
  assert.equal(landing.declaration.kind, "hasCardInZone");
  assert.deepEqual(landing.declaration.filter, { category: "trainer", subCategory: "スタジアム" });

  // ポケモンキャッチャー: coinFlip→if→相手ベンチ選択→入れ替え、宣言要件は相手ベンチ存在。
  const catcher = act("pokemon-catcher#a1");
  assert.equal(catcher.declaration.kind, "exists");
  assert.deepEqual(catcher.effectProgram.steps.map((s) => s.op), ["coinFlip", "if"]);
  assert.deepEqual(catcher.effectProgram.steps[1].steps.map((s) => s.op),
    ["chooseTarget", "switchActive"]);
});

test("placeholder1件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["fan-rotom#a1"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  // レイジングハンマーは基本80＋ダメカンの数×10（第2弾 2a で宣言）。
  assert.equal(act("duraludon#a2").damage.base, 80);
  assert.equal(act("duraludon#a2").damage.formula.per, 10);
  assert.deepEqual(act("duraludon#a2").costs[0].energy.types, ["metal", "metal", "colorless"]);
  // ファンコールの同名制限は usageLimit（abilityName）で記録する。
  assert.deepEqual(act("fan-rotom#a1").usageLimit, { max: 1, period: "turn", scope: "abilityName" });
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/archaludon-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "9n9ngn-zalzvS-LgPNLn");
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
  assert.equal(byName.get("ブリジュラスex").evolvesFrom, "ジュラルドン");
  assert.equal(byName.get("ノココッチ").evolvesFrom, "ノコッチ");
  // 同名ブロッカー: 代表リストのノコッチ（SV9 078/100、HP70）とは別文面の既存定義に解決される。
  assert.equal(byName.get("ノコッチ").hp, 60);
  assert.ok(deck.note.includes("同名ブロッカー"));
});
