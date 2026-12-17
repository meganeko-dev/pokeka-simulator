import test from "node:test";
import assert from "node:assert/strict";
import { currentName } from "./helpers/card-names.mjs";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 メガフシギバナex／メガメガニウムex対応で追加した10種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ トイコンプ住道店 優勝、
   デッキコード XSypRM-jUHatQ-XyUMpy、公式デッキシート印刷ページで60枚確認。
   不足10種 / 14行動を追加し、200→210種、278→292行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加10種が存在し、公式出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["bulbasaur", "47734", "I"], ["ivysaur", "47735", "I"],
    ["mega-venusaur-ex", "47736", "I"], ["chikorita", "48732", "J"],
    ["bayleef", "47800", "I"], ["meganium", "47801", "I"],
    ["mega-meganium-ex", "48734", "J"], ["celebi", "47739", "I"],
    ["bug-catching-set", "49383", "H"], ["lanas-aid", "45688", "H"],
  ];
  for (const [id, cardId, reg] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex"), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
    // 追加分に ACE SPEC は無い（代表リストの ACE SPEC は収集済みのアンフェアスタンプ）。
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン8種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    ["bulbasaur", 80, "basic", null, 2, 1, false],
    ["ivysaur", 110, "stage1", "フシギダネ", 3, 1, false],
    ["mega-venusaur-ex", 380, "stage2", "フシギソウ", 4, 3, true],
    ["chikorita", 70, "basic", null, 1, 1, false],
    ["bayleef", 110, "stage1", "チコリータ", 2, 1, false],
    ["meganium", 160, "stage2", "ベイリーフ", 2, 1, false],
    ["mega-meganium-ex", 360, "stage2", "ベイリーフ", 2, 3, true],
    ["celebi", 80, "basic", null, 1, 1, false],
  ];
  for (const [id, hp, stage, evolvesFrom, retreat, prize, ex] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, ["grass"], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: "fire", modifier: "x2" }, id);
    assert.equal(d.resistance, null, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, ex, id);
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
    assert.equal(d.fieldStatus.hp, "confirmed-official", id);
  }
  assert.equal(def("mega-venusaur-ex").fieldStatus.prizeValue, "confirmed-official");
  assert.equal(def("mega-meganium-ex").fieldStatus.prizeValue, "confirmed-official");
  assert.equal(def("bug-catching-set").subCategory, "グッズ");
  assert.equal(def("lanas-aid").subCategory, "サポート");
  // チコリータは代表リストの MC 016 版（なきごえ／タネばくだん）で登録した。
  assert.equal(act("chikorita#a1").name, "なきごえ");
  assert.equal(act("chikorita#a2").name, "タネばくだん");
});

test("AST宣言11件（しばりつける／ソーラートランス／ジャングルダンプ／なきごえ／つきとばす／ときをめぐる／スイレンのお世話ほか）", () => {
  assert.deepEqual(act("bulbasaur#a1").effectProgram.steps[0].effect.modify,
    { field: "retreat", operation: "prohibit" });
  assert.equal(act("ivysaur#a1").damage.base, 60);

  const solar = act("mega-venusaur-ex#a1");
  assert.equal(solar.usageLimit, null); // 何回でも使える
  assert.deepEqual(solar.effectProgram.steps.map((s) => s.op), ["chooseCards", "forEach"]);
  assert.deepEqual(solar.effectProgram.steps[0].filter,
    { category: "energy", subCategory: "基本エネルギー", types: ["grass"] });
  assert.ok(solar.sourceNote.includes("CAT_ABILITY_PROGRAMS"));

  const dump = act("mega-venusaur-ex#a2");
  assert.equal(dump.damage.base, 240);
  assert.deepEqual(dump.effectProgram.steps,
    [{ op: "heal", toPokemon: "$self", count: { kind: "fixed", value: 3 } }]);

  assert.equal(act("chikorita#a1").effectProgram.steps[0].effect.modify.value.amount, -20);
  assert.equal(act("chikorita#a2").damage.base, 30);
  assert.deepEqual(act("bayleef#a1").effectProgram.steps.map((s) => s.op),
    ["chooseTarget", "switchActive"]);
  assert.equal(act("bayleef#a1").effectProgram.steps[0].target.selection, "byOpponent");
  assert.equal(act("meganium#a2").damage.base, 140);

  const cycle = act("celebi#a1");
  assert.deepEqual(cycle.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "revealCards", "moveCards", "shuffleDeck"]);
  assert.deepEqual(cycle.effectProgram.steps[0].count, { kind: "upTo", value: 3 });
  assert.deepEqual(cycle.effectProgram.steps[0].filter,
    { or: [{ category: "pokemon", types: ["grass"] },
           { category: "trainer", subCategory: "スタジアム" }] });
  assert.equal(act("celebi#a2").damage.base, 30);

  const lana = act("lanas-aid#a1");
  assert.deepEqual(lana.effectProgram.steps.map((s) => s.op),
    ["chooseCards", "revealCards", "moveCards"]);
  assert.deepEqual(lana.effectProgram.steps[0].count, { kind: "upTo", value: 3 });
  assert.ok(lana.sourceNote.includes("CAT_TRAINER_PROGRAMS"));
});

test("placeholder1件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["meganium#a1"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  // ジャイアントブーケは70＋草エネルギーの数×50（第2弾 2a で宣言）。
  assert.equal(act("mega-meganium-ex#a1").damage.base, 70);
  assert.equal(act("mega-meganium-ex#a1").damage.formula.per, 50);
  assert.deepEqual(act("mega-meganium-ex#a1").costs,
    [{ kind: "energy", energy: { count: 3, types: ["colorless", "colorless", "colorless"] } }]);
  assert.ok(act("meganium#a1").officialText.includes("草エネルギー2個ぶん"));
  assert.ok(act("bug-catching-set#a1").officialText.includes("上から7枚"));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/mega-venusaur-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "XSypRM-jUHatQ-XyUMpy");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const byName = new Map(seed.definitions.map((d) => [d.name, d]));
  let ace = 0;
  for (const c of deck.cards) {
    const d = byName.get(currentName(c.name));
    assert.ok(d, c.name);
    if (d.isAceSpec) ace += c.count;
  }
  assert.equal(ace, 1);
  // 既存のアンフェアスタンプ定義は deckLimit 未設定のまま（記録のみ、変更しない）。
  assert.equal(byName.get("アンフェアスタンプ").isAceSpec, true);
  assert.equal(byName.get("アンフェアスタンプ").deckLimit, null);
  // 進化連鎖が閉じている。
  assert.equal(byName.get("フシギソウ").evolvesFrom, "フシギダネ");
  assert.equal(byName.get("メガフシギバナex").evolvesFrom, "フシギソウ");
  assert.equal(byName.get("ベイリーフ").evolvesFrom, "チコリータ");
  assert.equal(byName.get("メガニウム").evolvesFrom, "ベイリーフ");
  assert.equal(byName.get("メガメガニウムex").evolvesFrom, "ベイリーフ");
});
