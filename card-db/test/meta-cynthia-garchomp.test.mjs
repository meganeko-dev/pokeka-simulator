import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 シロナのガブリアスex対応で追加した8種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ 竜星の嵐名古屋店 優勝、
   デッキコード V5kVbV-GnXYI1-VFFkfd、公式デッキシート印刷ページで60枚確認。
   不足8種 / 11行動を追加し、183→191種、255→266行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加8種が存在し、公式出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["cynthias-gible", "47337"], ["cynthias-gabite", "47338"],
    ["cynthias-garchomp-ex", "47339"], ["cynthias-roselia", "47299"],
    ["cynthias-roserade", "47300"], ["cynthias-spiritomb", "47345"],
    ["cynthias-power-weight", "47355"], ["forest-of-vitality", "47857"],
  ];
  for (const [id, cardId] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex"), id);
    assert.deepEqual(d.regulationMarks, ["I"], id);
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  // 代表リストの収録版（UR/AR）は通常版と同一文面であることを注記に記録する。
  assert.ok(def("cynthias-garchomp-ex").regulationMarksNote.includes("091"));
  assert.ok(def("cynthias-roserade").regulationMarksNote.includes("065"));
  assert.ok(def("cynthias-spiritomb").regulationMarksNote.includes("M2a 208"));
  // 活力の森は草ポケモン限定（公式本文抽出では［草］アイコンが欠落する）。
  assert.ok(def("forest-of-vitality").regulationMarksNote.includes("草限定"));
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン6種の数値（HP・タイプ・進化・にげる・弱点/抵抗力・サイド）", () => {
  const rows = [
    ["cynthias-gible", 70, "basic", null, 1, 1, false, true, "fighting", "grass"],
    ["cynthias-gabite", 100, "stage1", "シロナのフカマル", 1, 1, false, false, "fighting", "grass"],
    ["cynthias-garchomp-ex", 330, "stage2", "シロナのガバイト", 0, 2, true, false, "fighting", "grass"],
    ["cynthias-roselia", 70, "basic", null, 1, 1, false, true, "grass", "fire"],
    ["cynthias-roserade", 130, "stage1", "シロナのロゼリア", 1, 1, false, false, "grass", "fire"],
    ["cynthias-spiritomb", 70, "basic", null, 1, 1, false, true, "darkness", "grass"],
  ];
  for (const [id, hp, stage, evolvesFrom, retreat, prize, isEx, isBasic, type, weak] of rows) {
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
    assert.equal(d.isBasicPokemon, isBasic, id);
    // アイコン項目は公式本文で欠落するため TCGdex 補完として記録する。
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
    assert.equal(d.fieldStatus.types, "confirmed-tcgdex", id);
  }
  // ガブリアスexのにげる0は明示記録（未記録の0と区別する）。
  assert.equal(def("cynthias-garchomp-ex").retreatCost, 0);
  // フカマル／ロゼリアは公式ページ抽出でHP・ワザ文面が取れず TCGdex 確認として記録する。
  assert.equal(def("cynthias-gible").fieldStatus.hp, "confirmed-tcgdex");
  assert.equal(def("cynthias-roselia").fieldStatus.hp, "confirmed-tcgdex");
  assert.equal(def("cynthias-power-weight").category, "trainer");
  assert.equal(def("cynthias-power-weight").subCategory, "ポケモンのどうぐ");
  assert.equal(def("forest-of-vitality").category, "trainer");
  assert.equal(def("forest-of-vitality").subCategory, "スタジアム");
});

test("AST宣言3件（おうじゃのよびごえ／リューノスライス／トゲでさす／リーフステップ）と継続宣言2件", () => {
  const call = act("cynthias-gabite#a1");
  assert.deepEqual(call.trigger, { type: "activated" });
  assert.deepEqual(call.usageLimit, { max: 1, period: "turn", scope: "sourceInstance" });
  assert.equal(call.effectProgram.steps[0].op, "searchDeck");
  assert.deepEqual(call.effectProgram.steps[0].filter,
    { category: "pokemon", nameIncludes: "シロナの" });
  assert.deepEqual(call.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "revealCards", "moveCards", "shuffleDeck"]);

  const slice = act("cynthias-gabite#a2");
  assert.deepEqual(slice.costs, [{ kind: "energy", energy: { count: 1, types: ["fighting"] } }]);
  assert.equal(slice.damage.base, 40);
  assert.deepEqual(slice.effectProgram.steps, []);
  assert.equal(slice.additionalEffectStatus, "confirmed-none-official");

  const sting = act("cynthias-roselia#a1");
  assert.deepEqual(sting.costs, [{ kind: "energy", energy: { count: 1, types: ["colorless"] } }]);
  assert.equal(sting.damage.base, 20);
  assert.deepEqual(sting.effectProgram.steps, []);

  const step = act("cynthias-roserade#a2");
  assert.deepEqual(step.costs,
    [{ kind: "energy", energy: { count: 3, types: ["grass", "colorless", "colorless"] } }]);
  assert.equal(step.damage.base, 80);
  assert.deepEqual(step.effectProgram.steps, []);

  // グローリーエールは継続ダメージ修正で宣言するが、エンジン未接続を明記する。
  const cheer = act("cynthias-roserade#a1");
  assert.equal(cheer.effectProgram, null);
  assert.equal(cheer.continuousEffects.length, 1);
  assert.deepEqual(cheer.continuousEffects[0].modify,
    { field: "damage", operation: "add", value: { amount: 30, target: "opponentActive" } });
  assert.deepEqual(cheer.continuousEffects[0].appliesTo.filter, { nameIncludes: "シロナの" });
  assert.ok(cheer.sourceNote.includes("未接続"));

  // パワーウエイトは maxHp +70＋hostFilter で宣言するが、maxHpOf の未評価を明記する。
  const weight = act("cynthias-power-weight#a1");
  assert.equal(weight.effectProgram, null);
  assert.deepEqual(weight.continuousEffects[0].modify,
    { field: "maxHp", operation: "add", value: { amount: 70, hostFilter: { nameIncludes: "シロナの" } } });
  assert.ok(weight.sourceNote.includes("過大"));
});

test("placeholder1件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["forest-of-vitality#a1"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  // いわとばしは抵抗力だけ無視。弱点・抵抗力の両方無視では宣言しない。
  assert.equal(act("cynthias-gible#a1").damage.base, 20);
  assert.equal(act("cynthias-gible#a1").damage.ignoreWeaknessResistance, undefined);
  assert.equal(act("cynthias-gible#a1").damage.ignoreResistance, true); // 第1弾で宣言
  // スクリューダイブの「6枚になるように引く」は第2弾 2a で宣言。リューノバスターは第1弾でエネルギーの全量トラッシュを宣言。
  assert.equal(act("cynthias-garchomp-ex#a1").damage.base, 100);
  assert.deepEqual(act("cynthias-garchomp-ex#a2").costs,
    [{ kind: "energy", energy: { count: 2, types: ["fighting", "fighting"] } }]);
  assert.equal(act("cynthias-garchomp-ex#a2").damage.base, 260);
  assert.equal(act("cynthias-garchomp-ex#a2").effectProgram.steps[0].count.kind, "all");
  // レイジングカースは変動ダメージのため base 0。
  assert.equal(act("cynthias-spiritomb#a1").damage.base, 0);
  assert.equal(act("cynthias-spiritomb#a1").damage.ignoreWeakness, true);
  assert.ok(act("cynthias-spiritomb#a1").officialText.includes("弱点を計算しない"));
  // 活力の森は草ポケモン限定。
  assert.ok(act("forest-of-vitality#a1").officialText.includes("草ポケモン全員"));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/cynthia-garchomp-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "V5kVbV-GnXYI1-VFFkfd");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const byName = new Map(seed.definitions.map((d) => [d.name, d]));
  let ace = 0;
  for (const c of deck.cards) {
    const d = byName.get(c.name);
    assert.ok(d, c.name);
    if (d.isAceSpec) ace += c.count;
  }
  assert.equal(ace, 1);
  // ACE SPECはアンフェアスタンプ（収集済み、isAceSpec: true）。
  // 既存定義の deckLimit が null のままである不整合は記録のみで、本作業では直さない。
  assert.equal(byName.get("アンフェアスタンプ").isAceSpec, true);
  assert.equal(byName.get("アンフェアスタンプ").deckLimit, null);
  assert.ok(deck.note.includes("deckLimit"));
  // 進化連鎖が閉じている。
  assert.equal(byName.get("シロナのガバイト").evolvesFrom, "シロナのフカマル");
  assert.equal(byName.get("シロナのガブリアスex").evolvesFrom, "シロナのガバイト");
  assert.equal(byName.get("シロナのロズレイド").evolvesFrom, "シロナのロゼリア");
});
