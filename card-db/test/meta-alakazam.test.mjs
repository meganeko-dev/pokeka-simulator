import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-13 フーディン対応で追加した13種の宣言を確認する
   （代表リスト: 2026-12-12シティリーグ高崎駅前オープン優勝、
   デッキコード yyMMy2-kSdhvf-22RMXp、公式デッキシートで60枚確認） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);
const IDS = ["abra", "kadabra", "alakazam", "smoochum", "mega-absol-z-ex",
  "wonder-patch", "sacred-ash", "dawn", "yukari", "colress-tenacity",
  "battle-colosseum", "telepath-psychic-energy", "rich-energy"];

test("追加13種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  for (const id of IDS) {
    assert.ok(def(id), id);
    assert.ok(def(id).verificationSources.length > 0, id);
    assert.ok(def(id).verificationSources.some((s) => s.source === "official-card-db"), id);
    assert.ok(def(id).regulationMarks.length > 0, id);
  }
  // メガアブソルZexはTCGdex未収録のため出典は公式のみ、アイコン項目は二次情報と明記
  assert.ok(def("mega-absol-z-ex").verificationSources.every((s) => s.source === "official-card-db"));
  assert.equal(def("mega-absol-z-ex").fieldStatus.retreatCost, "confirmed-secondary");
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ケーシィはSV8a版（HP40・テレポーター）で、特性は未実装、ビームは超1・10", () => {
  const a = def("abra");
  assert.equal(a.hp, 40);
  assert.deepEqual(a.types, ["psychic"]);
  assert.equal(a.retreatCost, 1);
  assert.deepEqual(a.weakness, { type: "dark", modifier: "x2" });
  assert.deepEqual(a.resistance, { type: "fighting", amount: -30 });
  assert.equal(act("abra#a1").effectProgram, null);
  assert.equal(act("abra#a1").declaration.kind, "zoneIs");
  assert.equal(act("abra#a2").damage.base, 10);
  assert.deepEqual(act("abra#a2").costs[0].energy.types, ["psychic"]);
});

test("ユンゲラー／フーディンのサイコドローは進化時誘発で2枚／3枚ドロー、ハンドパワーは手札×2個のダメカン", () => {
  assert.equal(def("kadabra").hp, 80);
  assert.equal(def("kadabra").evolvesFrom, "ケーシィ");
  assert.equal(act("kadabra#a1").trigger.type, "on_evolve");
  assert.equal(act("kadabra#a1").effectProgram.steps[0].op, "draw");
  assert.equal(act("kadabra#a1").effectProgram.steps[0].count.value, 2);
  assert.equal(act("kadabra#a2").damage.base, 30);
  const al = def("alakazam");
  assert.equal(al.hp, 140);
  assert.equal(al.stage, "stage2");
  assert.equal(al.evolvesFrom, "ユンゲラー");
  assert.equal(act("alakazam#a1").trigger.type, "on_evolve");
  assert.equal(act("alakazam#a1").effectProgram.steps[0].count.value, 3);
  const hand = act("alakazam#a2");
  assert.equal(hand.damage.base, 0); // ダメージ表記なし（ダメカン効果）
  assert.deepEqual(hand.costs[0].energy.types, ["psychic"]);
  assert.equal(hand.effectProgram.steps[1].steps[0].count.kind, "perCount"); // 第2弾 2a で宣言
});

test("ムチュールはコストなしで基本超エネルギーを2枚までベンチ1匹へ、メガアブソルZexはたね・サイド3", () => {
  const s = def("smoochum");
  assert.equal(s.hp, 30);
  assert.equal(s.retreatCost, 0);
  assert.deepEqual(act("smoochum#a1").costs, []);
  const steps = act("smoochum#a1").effectProgram.steps;
  assert.equal(steps[0].op, "searchDeck");
  assert.deepEqual(steps[0].filter.types, ["psychic"]);
  assert.equal(steps[0].count.value, 2);
  const ab = def("mega-absol-z-ex");
  assert.equal(ab.hp, 270);
  assert.equal(ab.stage, "basic");
  assert.equal(ab.isBasicPokemon, true);
  assert.equal(ab.isPokemonEx, true);
  assert.equal(ab.prizeValue, 3);
  assert.equal(ab.retreatCost, 1);
  const atk = act("mega-absol-z-ex#a1");
  assert.equal(atk.damage.base, 160);
  assert.deepEqual(atk.costs[0].energy.types, ["psychic", "psychic", "colorless"]);
  assert.equal(atk.effectProgram.steps.length, 2); // 特殊エネルギー／スタジアム禁止
});

test("トレーナーズ6種はAST宣言または継続宣言を持つ", () => {
  assert.equal(act("wonder-patch#a1").effectProgram.steps[0].op, "choosePokemon");
  assert.equal(act("sacred-ash#a1").effectProgram.steps[0].count.value, 5);
  const dawn = act("dawn#a1").effectProgram.steps;
  assert.deepEqual(dawn.slice(0, 3).map((s) => s.filter.stage), ["basic", "stage1", "stage2"]);
  const yukari = act("yukari#a1").effectProgram.steps;
  assert.equal(yukari[1].steps[0].op, "heal");
  assert.equal(yukari[1].steps[0].count.value, 150);
  assert.equal(act("colress-tenacity#a1").effectProgram.steps[0].filter.subCategory, "スタジアム");
  const colosseum = act("battle-colosseum#a1");
  assert.equal(colosseum.continuousEffects[0].modify.field, "damageCounterPlacement");
  assert.equal(colosseum.continuousEffects[0].appliesTo.zone, "bench");
});

test("特殊エネルギー: テレパスは超供給、リッチはACE SPECで無色供給、付けたとき効果は未実装", () => {
  const tele = act("telepath-psychic-energy#a1");
  assert.deepEqual(tele.continuousEffects[0].modify.value.types, ["psychic"]);
  assert.equal(act("telepath-psychic-energy#a2").effectProgram, null);
  assert.ok(act("telepath-psychic-energy#a2").sourceNote.includes("未実装"));
  const rich = def("rich-energy");
  assert.equal(rich.isAceSpec, true);
  assert.equal(rich.deckLimit, 1);
  assert.deepEqual(act("rich-energy#a1").continuousEffects[0].modify.value.types, ["colorless"]);
  assert.equal(act("rich-energy#a2").effectProgram, null);
  assert.ok(act("rich-energy#a2").sourceNote.includes("未実装"));
  for (const id of ["telepath-psychic-energy", "rich-energy"]) {
    assert.equal(def(id).subCategory, "特殊エネルギー", id);
  }
});
