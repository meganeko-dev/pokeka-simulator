import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-12 環境上位デッキ（メガルカリオex）対応で追加した13種の宣言を確認する */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);
const IDS = ["riolu", "mega-lucario-ex", "solrock", "lunatone", "carbink", "fighting-gong", "premium-power-pro", "hero-cape", "gilly", "wallys-compassion", "gravity-mountain", "legendary-lava-cave-left", "legendary-lava-cave-right"];

test("追加13種が存在し、出典とマークを持ち、seed 全体がバリデータを通過する", () => {
  for (const id of IDS) {
    assert.ok(def(id), id);
    assert.ok(def(id).regulationMarks.length > 0, id);
    assert.ok(def(id).verificationSources.length > 0, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("メガルカリオex: リオルから進化する1進化、サイド3枚、メガブレイブは次の番に名前指定で使えない", () => {
  const m = def("mega-lucario-ex");
  assert.equal(m.evolvesFrom, "リオル");
  assert.equal(m.prizeValue, 3);
  assert.equal(act("mega-lucario-ex#a2").effectProgram.steps[0].effect.modify.value.attackName, "メガブレイブ");
  assert.equal(act("riolu#a1").effectProgram.steps[0].effect.modify.value.attackName, "かそくづき");
});

test("コスモビーム: ベンチにルナトーンがいなければ失敗、弱点・抵抗力を計算しない", () => {
  const a = act("solrock#a1");
  assert.equal(a.damage.ignoreWeaknessResistance, true);
  assert.equal(a.attackFailsUnless.target.filter.name, "ルナトーン");
  assert.equal(a.attackFailsUnless.target.zone, "bench");
});

test("ルナサイクル: ソルロックと手札の基本闘エネルギーが宣言要件、特性名単位で1回", () => {
  const a = act("lunatone#a1");
  assert.equal(a.usageLimit.scope, "abilityName");
  assert.equal(a.declaration.kind, "and");
  assert.equal(a.effectProgram.steps.at(-1).op, "draw");
});

test("メレシー: ダブルタイプ（闘・超）、カウンタージュエルは相手サイド2枚以下で+100", () => {
  assert.deepEqual(act("carbink#a1").continuousEffects[0].modify.value.types, ["fighting", "psychic"]);
  const f = act("carbink#a2").damage.formula;
  assert.deepEqual(f.condition, { kind: "prizesRemainingAtMost", owner: "opponent", value: 2 });
});

test("最大HP・与ダメージの修正と2枚1組のスタジアムが宣言されている", () => {
  assert.equal(act("hero-cape#a1").continuousEffects[0].modify.value.amount, 100);
  assert.equal(def("hero-cape").isAceSpec, true);
  assert.equal(act("gravity-mountain#a1").continuousEffects[0].modify.value.amount, -30);
  const pp = act("premium-power-pro#a1").effectProgram.steps[0].effect;
  assert.equal(pp.damageStage, "attackerPreWeakness");
  assert.equal(pp.modify.value.amount, 30);
  assert.deepEqual(def("legendary-lava-cave-left").combinedStadium, { name: "伝説の溶岩洞", partner: "伝説の溶岩洞（右）" });
  assert.deepEqual(def("legendary-lava-cave-right").combinedStadium, { name: "伝説の溶岩洞", partner: "伝説の溶岩洞（左）" });
});

test("2枚1組のスタジアムは相方が欠けているとバリデータが拒否する", () => {
  const broken = JSON.parse(JSON.stringify(seed));
  broken.definitions = broken.definitions.filter((d) => d.definitionId !== "legendary-lava-cave-right");
  broken.actions = broken.actions.filter((a) => a.definitionId !== "legendary-lava-cave-right");
  const r = validateCardSeedFile(broken);
  assert.ok(r.errors.some((e) => e.code === "combined-stadium-partner"));
});
