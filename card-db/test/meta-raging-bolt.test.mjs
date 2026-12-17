import test from "node:test";
import assert from "node:assert/strict";
import { currentName } from "./helpers/card-names.mjs";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-13 タケルライコex対応で追加した1種の宣言を確認する
   （代表リスト: 2026-12-12シティリーグ TSUTAYA鴻巣吹上店 優勝、
   デッキコード DxcGKx-gDW6oh-88888x、公式デッキシートで60枚確認。
   不足はガチグマ アカツキex のみで、他は収集済み定義で解決できる） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加1種が存在し、公式出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const d = def("bloodmoon-ursaluna-ex");
  assert.ok(d);
  assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === "49341"));
  assert.deepEqual(d.regulationMarks, ["H"]);
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ガチグマ アカツキex: HP260・無色・たね・にげる3・闘弱点・抵抗力なし・サイド2", () => {
  const d = def("bloodmoon-ursaluna-ex");
  assert.equal(d.hp, 260);
  assert.deepEqual(d.types, ["colorless"]);
  assert.equal(d.stage, "basic");
  assert.equal(d.evolvesFrom, null);
  assert.equal(d.retreatCost, 3);
  assert.deepEqual(d.weakness, { type: "fighting", modifier: "x2" });
  assert.equal(d.resistance, null);
  assert.equal(d.prizeValue, 2);
  assert.equal(d.isPokemonEx, true);
  assert.equal(d.isBasicPokemon, true);
});

test("ろうれんのわざは attackCost の軽減、ブラッドムーンは無色5個240＋次番ワザ不可の宣言", () => {
  const ability = act("bloodmoon-ursaluna-ex#a1");
  assert.equal(ability.kind, "ability");
  assert.equal(ability.effectProgram, null);
  assert.equal(ability.continuousEffects[0].modify.field, "attackCost"); // 第1弾で宣言
  assert.equal(ability.continuousEffects[0].modify.operation, "reduce");
  const attack = act("bloodmoon-ursaluna-ex#a2");
  assert.equal(attack.damage.base, 240);
  assert.deepEqual(attack.costs[0].energy.types, ["colorless", "colorless", "colorless", "colorless", "colorless"]);
  assert.equal(attack.costs[0].energy.count, 5);
  assert.equal(attack.effectProgram.steps.length, 1);
  assert.equal(attack.effectProgram.steps[0].op, "addModifier");
  assert.equal(attack.effectProgram.steps[0].effect.modify.field, "attackUsage");
  assert.equal(attack.effectProgram.steps[0].effect.duration, "untilEndOfNextTurn");
});

test("評価用デッキ raging-bolt-v1 は60枚・ACE SPEC 1枚・全カード名がseedで解決できる", () => {
  const deck = JSON.parse(fs.readFileSync(new URL("../../tools/selfplay/decks/raging-bolt-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.cards.reduce((s, c) => s + c.count, 0), 60);
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "DxcGKx-gDW6oh-88888x");
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(currentName(c.name)), c.name);
  const ace = deck.cards.filter((c) => seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["アンフェアスタンプ", 1]]);
});
