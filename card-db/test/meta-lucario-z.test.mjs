import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-13 メガルカリオZex純メタング型対応で追加した12種の宣言を確認する */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);
const IDS = ["mega-lucario-z-ex", "metang", "beldum", "metagross", "genesect-ex", "shaymin",
  "brocks-scouting", "team-rockets-lambda", "karate-king-training", "korrinas-seriousness",
  "fight-arena", "basic-metal-energy"];

test("追加12種が存在し、公式出典を持ち、seed 全体がバリデータを通過する", () => {
  for (const id of IDS) {
    assert.ok(def(id), id);
    assert.ok(def(id).verificationSources.some((s) => s.source === "official-card-db"), id);
  }
  // 基本鋼エネルギーは既存の基本エネルギーと同様にレギュレーションマークを持たない
  for (const id of IDS.filter((i) => i !== "basic-metal-energy")) {
    assert.ok(def(id).regulationMarks.length > 0, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("メガルカリオZex: 鋼・HP330・サイド3枚、ハドウシーカーはバトル場限定、ダンシングフィストはexに+120", () => {
  const m = def("mega-lucario-z-ex");
  assert.equal(m.hp, 330);
  assert.deepEqual(m.types, ["metal"]);
  assert.equal(m.evolvesFrom, "リオル");
  assert.equal(m.retreatCost, 2);
  assert.equal(m.prizeValue, 3);
  assert.deepEqual(m.weakness, { type: "fire", modifier: "x2" });
  assert.deepEqual(m.resistance, { type: "grass", modifier: "-30" });
  const ability = act("mega-lucario-z-ex#a1");
  assert.deepEqual(ability.declaration.items[0], { kind: "zoneIs", who: "source", zone: "active" }); // 第3弾 3a で山札1枚以上の条件も足した
  assert.equal(ability.effectProgram.steps[0].filter.subCategory, "サポート");
  const f = act("mega-lucario-z-ex#a2").damage.formula;
  assert.equal(f.op, "addIfCondition");
  assert.equal(f.amount, 120);
  assert.equal(f.condition.target.filter.isPokemonEx, true);
});

test("メタング「メタルメーカー」は山札を見てつける、ビームは鋼無無60", () => {
  assert.equal(act("metang#a1").effectProgram.steps[0].remainder, "shuffleToBottom"); // 第2弾 2a で宣言
  assert.equal(def("metang").retreatCost, 2);
  assert.equal(act("metang#a2").damage.base, 60);
});

test("ダンバル／メタグロス／ゲノセクトex／シェイミの基本性能と宣言", () => {
  assert.equal(def("beldum").hp, 70);
  assert.equal(def("beldum").retreatCost, 1);
  assert.equal(act("beldum#a2").effectProgram.steps[0].op, "damage");
  assert.equal(def("metagross").stage, "stage2");
  assert.equal(def("metagross").retreatCost, 3);
  assert.equal(act("metagross#a1").effectProgram.steps[0].target.selection, "byOpponent");
  assert.equal(act("metagross#a2").damage.formula.count.kind, "variable"); // 第2弾 2a で宣言
  assert.equal(def("genesect-ex").prizeValue, 2);
  assert.equal(act("genesect-ex#a1").effectProgram.steps[0].filter.isBasicPokemon, false);
  assert.equal(act("genesect-ex#a2").effectProgram.steps[0].effect.modify.value.amount, 30); // 第2弾 2b で宣言
  assert.equal(def("shaymin").hp, 80);
  assert.equal(act("shaymin#a1").continuousEffects[0].replaces.event, "attackDamage");
  assert.equal(act("shaymin#a1").continuousEffects[0].appliesTo.zone, "bench");
});

test("トレーナーズ: ラムダ、タケシのスカウト、ファイトアリーナはAST宣言済み", () => {
  assert.equal(act("team-rockets-lambda#a1").effectProgram.steps[0].op, "searchDeck");
  assert.deepEqual(act("brocks-scouting#a1").effectProgram.steps.map((s) => s.op), ["chooseOption", "branch", "shuffleDeck"]); // 第3弾 3a で宣言
  assert.equal(act("fight-arena#a1").continuousEffects[0].modify.value.action, "runProgram"); // 第2弾 2c で宣言
  assert.equal(def("fight-arena").subCategory, "スタジアム");
});

test("基本鋼エネルギーは行動なし・鋼タイプ", () => {
  assert.deepEqual(def("basic-metal-energy").types, ["metal"]);
  assert.deepEqual(def("basic-metal-energy").actions, []);
});

test("リオルは SVM-064 版を別に持ち、既存の M1L-028 版は変わらない", () => {
  assert.equal(seed.definitions.filter((d) => d.name === "リオル").length, 2);
  assert.deepEqual([def("riolu").hp, def("riolu").retreatCost, def("riolu").variant], [80, 2, undefined]);
  assert.deepEqual([def("riolu-svm064").hp, def("riolu-svm064").retreatCost, def("riolu-svm064").variant], [70, 1, "SVM-064"]);
  assert.deepEqual(act("riolu-svm064#a1").damage, { base: 10, formula: { op: "coinFlipTimes", flips: 1, perHeads: 20 } });
});
