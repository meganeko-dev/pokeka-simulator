import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-13 ヤドキング対応で追加した14種（進化元4種含む）の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ川崎駅前オープン優勝、
   デッキコード Myp2MM-QzAKwo-yRyXSM、公式デッキシートで60枚確認） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);
const IDS = ["slowpoke", "slowking", "kyurem", "pawmot", "mew-ex", "annihilape",
  "prime-catcher", "surfer", "night-academy", "boomerang-energy",
  "pawmi", "pawmo", "mankey", "primeape"];

test("追加14種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  for (const id of IDS) {
    assert.ok(def(id), id);
    assert.ok(def(id).verificationSources.length > 0, id);
    assert.ok(def(id).verificationSources.some((s) => s.source === "official-card-db"), id);
    assert.ok(def(id).regulationMarks.length > 0, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ヤドン／ヤドキングは超タイプ、ひらめきチャレンジは未実装、ちょうねんりきは超超無・120", () => {
  const sp = def("slowpoke");
  assert.equal(sp.hp, 80);
  assert.deepEqual(sp.types, ["psychic"]);
  assert.equal(sp.retreatCost, 2);
  assert.deepEqual(sp.weakness, { type: "dark", modifier: "x2" });
  assert.deepEqual(sp.resistance, { type: "fighting", amount: -30 });
  assert.equal(act("slowpoke#a1").effectProgram.steps[0].op, "chooseCards");
  assert.equal(act("slowpoke#a2").damage.base, 30);
  const sk = def("slowking");
  assert.equal(sk.hp, 120);
  assert.equal(sk.stage, "stage1");
  assert.equal(sk.evolvesFrom, "ヤドン");
  assert.equal(sk.retreatCost, 3);
  const copy = act("slowking#a1");
  assert.deepEqual(copy.costs[0].energy.types, ["psychic", "colorless"]);
  assert.equal(copy.damage.base, 0); // ダメージ表記なし（コピーしたワザで決まる）
  assert.equal(copy.effectProgram, null);
  assert.ok(copy.sourceNote.includes("未実装"));
  assert.equal(act("slowking#a2").damage.base, 120);
  assert.deepEqual(act("slowking#a2").costs[0].energy.types, ["psychic", "psychic", "colorless"]);
});

test("借りる対象: キュレムは竜・弱点抵抗なし、パーモット／コノヨザルは2進化、ミュウexはたね・サイド2", () => {
  const ky = def("kyurem");
  assert.equal(ky.hp, 130);
  assert.deepEqual(ky.types, ["dragon"]);
  assert.equal(ky.weakness, null);
  assert.equal(ky.resistance, null);
  assert.equal(ky.retreatCost, 2);
  assert.equal(act("kyurem#a1").continuousEffects[0].modify.field, "attackCost"); // 第1弾で宣言
  assert.deepEqual(act("kyurem#a2").costs[0].energy.types,
    ["water", "water", "metal", "metal", "colorless"]);
  assert.equal(act("kyurem#a2").effectProgram.steps[0].count.kind, "all"); // 第1弾で宣言
  const pa = def("pawmot");
  assert.equal(pa.hp, 140);
  assert.equal(pa.stage, "stage2");
  assert.equal(pa.evolvesFrom, "パモット");
  assert.equal(act("pawmot#a1").damage.base, 130);
  assert.equal(act("pawmot#a1").effectProgram.steps[0].op, "optional");
  const mew = def("mew-ex");
  assert.equal(mew.hp, 160);
  assert.equal(mew.stage, "basic");
  assert.equal(mew.isPokemonEx, true);
  assert.equal(mew.prizeValue, 2);
  assert.equal(mew.retreatCost, 0);
  assert.equal(act("mew-ex#a1").effectProgram, null);
  assert.ok(act("mew-ex#a1").sourceNote.includes("未実装"));
  assert.equal(act("mew-ex#a2").damage.base, 30);
  const an = def("annihilape");
  assert.equal(an.hp, 140);
  assert.equal(an.stage, "stage2");
  assert.equal(an.evolvesFrom, "オコリザル");
  assert.deepEqual(an.types, ["fighting"]);
  assert.equal(act("annihilape#a1").damage.base, 130);
  assert.equal(act("annihilape#a1").effectProgram.steps[0].condition, "confused");
  assert.equal(act("annihilape#a1").effectProgram.steps[0].target.owner, "self");
  assert.equal(act("annihilape#a2").effectProgram, null);
  assert.ok(act("annihilape#a2").sourceNote.includes("未実装"));
});

test("プライムキャッチャーはACE SPECで両者入れ替え、サーファーは入れ替えて5枚まで引く、夜のアカデミーは手札1枚を山札の上へ", () => {
  const pc = def("prime-catcher");
  assert.equal(pc.isAceSpec, true);
  assert.equal(pc.deckLimit, 1);
  assert.equal(pc.subCategory, "グッズ");
  const steps = act("prime-catcher#a1").effectProgram.steps;
  assert.deepEqual(steps.map((s) => s.op),
    ["chooseTarget", "switchActive", "chooseTarget", "switchActive"]);
  assert.equal(steps[0].target.owner, "opponent");
  assert.equal(steps[2].target.owner, "self");
  assert.equal(def("surfer").subCategory, "サポート");
  assert.equal(act("surfer#a1").effectProgram.steps[2].until, 5); // 第2弾 2a で宣言
  assert.equal(def("night-academy").subCategory, "スタジアム");
  assert.equal(act("night-academy#a1").continuousEffects[0].modify.value.action, "runProgram"); // 第2弾 2c で宣言
});

test("ブーメランエネルギーは無色供給、つけなおし効果は第3弾 3b で宣言", () => {
  const bo = def("boomerang-energy");
  assert.equal(bo.category, "energy");
  assert.equal(bo.subCategory, "特殊エネルギー");
  assert.deepEqual(act("boomerang-energy#a1").continuousEffects[0].modify.value.types, ["colorless"]);
  assert.equal(act("boomerang-energy#a2").trigger.type, "on_discarded_by_attack");
  assert.deepEqual(act("boomerang-energy#a2").effectProgram.steps, [{ op: "attachEnergy", cards: "$thisCard", toPokemon: "$self" }]);
});

test("slowking-v1 デッキJSONは60枚で全カード名がseedで解決できる", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/slowking-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.cards.reduce((s, c) => s + c.count, 0), 60);
  assert.equal(deck.estimated, false);
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(c.name), c.name);
  const ace = deck.cards.filter((c) =>
    seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["プライムキャッチャー", 1]]);
});

test("進化連鎖が閉じている（パモ→パモット→パーモット、マンキー→オコリザル→コノヨザル）", () => {
  assert.equal(def("pawmo").evolvesFrom, "パモ");
  assert.equal(def("pawmot").evolvesFrom, "パモット");
  assert.equal(def("primeape").evolvesFrom, "マンキー");
  assert.equal(def("annihilape").evolvesFrom, "オコリザル");
  assert.deepEqual(act("mankey#a1").damage.formula,
    { op: "coinFlipTimes", flips: 2, perHeads: 10 });
});
