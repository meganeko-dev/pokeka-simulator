import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-13 イワパレス対応で追加した15種の宣言を確認する
   （代表リスト12種＋オーガポン いしずえのめんex＋特殊エネルギー3種のうち
   代表リスト内は14種、いしずえは採用率約56%のため対面検証用に追加） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);
const IDS = ["dwebble", "crustle", "azurill", "ogerpon-cornerstone-mask-ex",
  "jumbo-ice-cream", "tasty-rice-ball", "pokegear-3-0", "erika", "xerosics-machinations",
  "lumiose-city", "festival-grounds", "prism-tower",
  "spiky-energy", "mist-energy", "grow-grass-energy"];

test("追加15種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  for (const id of IDS) {
    assert.ok(def(id), id);
    assert.ok(def(id).verificationSources.length > 0, id);
    assert.ok(def(id).regulationMarks.length > 0, id);
  }
  // イワパレスはMC版の公式カードIDが未確認のため出典はTCGdexのみ
  assert.ok(def("crustle").verificationSources.every((s) => s.source === "tcgdex"));
  for (const id of IDS.filter((i) => i !== "crustle")) {
    assert.ok(def(id).verificationSources.some((s) => s.source === "official-card-db"), id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("イワパレス: 草・HP150・にげる3、しんぴのいしやどはex限定の置換、グレートシザーは効果を計算しない", () => {
  const c = def("crustle");
  assert.equal(c.hp, 150);
  assert.deepEqual(c.types, ["grass"]);
  assert.equal(c.evolvesFrom, "イシズマイ");
  assert.equal(c.retreatCost, 3);
  assert.deepEqual(c.weakness, { type: "fire", modifier: "x2" });
  assert.equal(c.resistance, null);
  const ability = act("crustle#a1");
  assert.equal(ability.continuousEffects[0].kind, "replacement");
  assert.equal(ability.continuousEffects[0].replaces.event, "attackDamage");
  assert.equal(ability.continuousEffects[0].replaces.attackerFilter.isPokemonEx, true);
  assert.equal(ability.continuousEffects[0].appliesTo, "$self");
  const attack = act("crustle#a2");
  assert.equal(attack.damage.base, 120);
  assert.deepEqual(attack.costs[0].energy.types, ["grass", "colorless", "colorless"]);
  assert.equal(attack.damage.ignoreEffectsOnDefender, true); // 第1弾で宣言
  assert.equal(attack.damage.ignoreWeaknessResistance, undefined); // 弱点・抵抗力は計算する
});

test("イシズマイ「かくせい」は山札から進化するカードを選んで進化させる宣言、ルリリはコストなしで山札からベンチへ付ける", () => {
  assert.equal(def("dwebble").hp, 70);
  assert.equal(def("dwebble").retreatCost, 2);
  assert.deepEqual(act("dwebble#a1").effectProgram.steps.map((s) => s.op), ["searchDeck", "evolveSource", "shuffleDeck"]);
  assert.equal(act("dwebble#a1").effectProgram.steps[0].filter.evolvesFromSource, true);
  const az = def("azurill");
  assert.equal(az.hp, 30);
  assert.deepEqual(az.types, ["colorless"]);
  assert.equal(az.retreatCost, 0);
  assert.deepEqual(az.weakness, { type: "fighting", modifier: "x2" });
  const steps = act("azurill#a1").effectProgram.steps;
  assert.deepEqual(act("azurill#a1").costs, []);
  assert.equal(steps[0].op, "searchDeck");
  assert.equal(steps[0].filter.category, "energy");
  assert.equal(steps[1].target.zone, "bench");
  assert.equal(steps[steps.length - 1].op, "shuffleDeck");
});

test("オーガポン いしずえのめんex: 闘・HP210・テラスタル、特性は特性持ちからのダメージを防ぐ（第2弾 2b）、ワザは弱点・抵抗力・効果を計算しない", () => {
  const o = def("ogerpon-cornerstone-mask-ex");
  assert.equal(o.hp, 210);
  assert.deepEqual(o.types, ["fighting"]);
  assert.equal(o.retreatCost, 1);
  assert.equal(o.prizeValue, 2);
  assert.equal(o.isTerastal, true);
  assert.deepEqual(o.weakness, { type: "grass", modifier: "x2" });
  assert.equal(act("ogerpon-cornerstone-mask-ex#a1").effectProgram, null);
  assert.deepEqual(act("ogerpon-cornerstone-mask-ex#a1").continuousEffects[0].replaces.attackerFilter, { hasAbility: true });
  assert.equal(act("ogerpon-cornerstone-mask-ex#a2").damage.base, 140);
  assert.equal(act("ogerpon-cornerstone-mask-ex#a2").damage.ignoreWeaknessResistance, true);
  assert.equal(act("ogerpon-cornerstone-mask-ex#a2").damage.ignoreEffectsOnDefender, true);
});

test("トレーナーズ: ビワ・クセロシキのたくらみ（とおいしいおむすび、ポケギア3.0）をAST化、他は継続宣言", () => {
  const erika = act("erika#a1").effectProgram.steps;
  assert.equal(erika[0].op, "chooseCards");
  assert.equal(erika[0].from.owner, "opponent");
  assert.equal(erika[0].filter.subCategory, "グッズ");
  assert.equal(erika[1].op, "discard");
  assert.equal(act("jumbo-ice-cream#a1").declaration.target.filter.minAttachedEnergy, 3); // 第2弾 2b で宣言
  // クセロシキのたくらみは WP-2 準備（2026-12-20）で宣言した: 相手が自分の手札から、3枚を超える分を選んでトラッシュする
  const xero = act("xerosics-machinations#a1").effectProgram.steps;
  assert.equal(xero[0].op, "chooseCards");
  assert.equal(xero[0].chooser, "opponent");
  assert.deepEqual(xero[0].count, { kind: "excess", limit: 3, of: { kind: "cardsInZone", side: "opponent", zone: "hand" } });
  assert.equal(xero[1].op, "discard");
  assert.equal(act("lumiose-city#a1").continuousEffects[0].modify.value.action, "runProgram"); // 第2弾 2c で宣言
  assert.equal(act("prism-tower#a1").continuousEffects[0].modify.value.action, "runProgram"); // 第2弾 2c で宣言
  const festival = act("festival-grounds#a1");
  assert.equal(festival.continuousEffects[0].modify.field, "specialConditions");
  assert.equal(festival.continuousEffects[0].appliesTo.owner, "both");
});

test("特殊エネルギー: 供給タイプと継続宣言、スパイクの反撃は第3弾 3b で宣言", () => {
  const spiky = act("spiky-energy#a1");
  assert.deepEqual(spiky.continuousEffects[0].modify.value.types, ["colorless"]);
  assert.equal(act("spiky-energy#a2").trigger.type, "on_damaged");
  assert.deepEqual(act("spiky-energy#a2").effectProgram.steps, [{ op: "placeDamageCounters", toPokemon: "$attacker", value: 2 }]);
  const mist = act("mist-energy#a1");
  assert.equal(mist.continuousEffects[1].kind, "replacement");
  assert.equal(mist.continuousEffects[1].replaces.event, "attackEffect");
  assert.equal(mist.continuousEffects[1].appliesTo, "$host");
  const grow = act("grow-grass-energy#a1");
  assert.deepEqual(grow.continuousEffects[0].modify.value.types, ["grass"]);
  assert.equal(grow.continuousEffects[1].modify.field, "maxHp");
  assert.deepEqual(grow.continuousEffects[1].modify.value, { amount: 20, hostFilter: { types: ["grass"] } }); // 条件は第3弾 3b で追加
  for (const id of ["spiky-energy", "mist-energy", "grow-grass-energy"]) {
    assert.equal(def(id).subCategory, "特殊エネルギー", id);
  }
});
