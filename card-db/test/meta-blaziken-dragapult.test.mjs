import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-13 バシャーモドラパルト対応で追加した1種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ TSUTAYA函館白鳥店 優勝、
   デッキコード QLQLLn-PW2THp-n9iQnL、公式デッキ画像で60枚確認。
   不足はミネズミのみで、他は収集済み定義で解決できる） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加1種が存在し、公式出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const d = def("patrat");
  assert.ok(d);
  assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === "50152"));
  assert.deepEqual(d.regulationMarks, ["J"]);
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ミネズミ: HP70・無色・たね・にげる1・闘弱点・抵抗力なし・サイド1", () => {
  const d = def("patrat");
  assert.equal(d.hp, 70);
  assert.deepEqual(d.types, ["colorless"]);
  assert.equal(d.stage, "basic");
  assert.equal(d.evolvesFrom, null);
  assert.equal(d.retreatCost, 1);
  assert.deepEqual(d.weakness, { type: "fighting", modifier: "x2" });
  assert.equal(d.resistance, null);
  assert.equal(d.prizeValue, 1);
  assert.equal(d.isPokemonEx, false);
  assert.equal(d.isBasicPokemon, true);
});

test("かんしのめは継続効果prohibitionで宣言（エンジン未接続を明記）、かみつくは無色1個10", () => {
  const ability = act("patrat#a1");
  assert.equal(ability.kind, "ability");
  assert.equal(ability.effectProgram, null);
  assert.equal(ability.continuousEffects.length, 1);
  const ce = ability.continuousEffects[0];
  assert.equal(ce.kind, "prohibition");
  assert.equal(ce.appliesTo.owner, "both");
  assert.equal(ce.appliesTo.zone, "field");
  assert.equal(ce.modify.field, "damageCounterMovement");
  assert.equal(ce.modify.operation, "prevent");
  assert.equal(ce.duration, "whileSourceInPlay");
  assert.ok(ability.sourceNote.includes("エンジン接続も無い"));
  const attack = act("patrat#a2");
  assert.equal(attack.damage.base, 10);
  assert.deepEqual(attack.costs[0].energy.types, ["colorless"]);
  assert.equal(attack.costs[0].energy.count, 1);
  assert.deepEqual(attack.effectProgram.steps, []);
});

test("評価用デッキ blaziken-dragapult-v1 は60枚・ACE SPEC 1枚・全カード名がseedで解決できる", () => {
  const deck = JSON.parse(fs.readFileSync(new URL("../../tools/selfplay/decks/blaziken-dragapult-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.cards.reduce((s, c) => s + c.count, 0), 60);
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "QLQLLn-PW2THp-n9iQnL");
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(c.name), c.name);
  const ace = deck.cards.filter((c) => seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["シークレットボックス", 1]]);
});
