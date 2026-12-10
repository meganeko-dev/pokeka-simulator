// どく実装（2026-12-09、設計書 v1.2.7）の単体テスト。
//
// 語彙追加3点（継続効果の sourceZone、フィルタの hasCondition、
// modify.field: checkupDamageCounters）の検証と、試作レジストリ
// （src/continuous-effects.mjs の checkupDamageCounters）が
// もうどくしはい（モモワロウ）の宣言どおりに効くことを確認する。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  validateCardSeedFile,
  validateContinuousEffect,
  validateEffectProgram,
  validateFilterExpr,
} from "../src/validator.mjs";
import { buildRegistry, checkupDamageCounters } from "../src/continuous-effects.mjs";

const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const actionById = (id) => seed.actions.find((a) => a.id === id);

// ---- バリデータ: 新語彙 -------------------------------------------------

test("v1.2.7語彙: もうどくしはいの継続効果宣言が検証を通る", () => {
  const a = actionById("pecharunt#a2");
  assert.ok(Array.isArray(a.continuousEffects) && a.continuousEffects.length === 1);
  const e = a.continuousEffects[0];
  assert.equal(e.sourceZone, "active");
  assert.equal(e.appliesTo.filter.hasCondition, "poisoned");
  assert.equal(e.modify.field, "checkupDamageCounters");
  assert.deepEqual(e.modify.value, { condition: "poisoned", amount: 5 });
  assert.equal(validateContinuousEffect(e).ok, true);
});

test("v1.2.7語彙: 不正な sourceZone / hasCondition / checkupDamageCounters は拒否される", () => {
  const good = actionById("pecharunt#a2").continuousEffects[0];
  const clone = () => JSON.parse(JSON.stringify(good));

  const badZone = clone();
  badZone.sourceZone = "hand";
  assert.equal(validateContinuousEffect(badZone).ok, false);

  const badFilter = clone();
  badFilter.appliesTo.filter.hasCondition = "sleepy";
  assert.equal(validateContinuousEffect(badFilter).ok, false);

  const badOp = clone();
  badOp.modify.operation = "set";
  assert.equal(validateContinuousEffect(badOp).ok, false);

  const badAmount = clone();
  badAmount.modify.value.amount = 0;
  assert.equal(validateContinuousEffect(badAmount).ok, false);

  const badCondition = clone();
  badCondition.modify.value.condition = "poison";
  assert.equal(validateContinuousEffect(badCondition).ok, false);

  // フィルタ単体でも、特殊状態名とその配列は通り、未知の名前は拒否される
  assert.equal(validateFilterExpr({ hasCondition: "poisoned" }).ok, true);
  assert.equal(validateFilterExpr({ hasCondition: ["poisoned", "burned"] }).ok, true);
  assert.equal(validateFilterExpr({ hasCondition: [] }).ok, false);
  assert.equal(validateFilterExpr({ hasCondition: "unknown" }).ok, false);
});

test("v1.2.7語彙: applyCondition の condition は特殊状態名でなければならない", () => {
  const okProgram = {
    schemaVersion: 1,
    steps: [{ op: "applyCondition", condition: "poisoned", target: { owner: "opponent", selection: "auto", zone: "active" } }],
  };
  assert.equal(validateEffectProgram(okProgram).ok, true);
  const badProgram = {
    schemaVersion: 1,
    steps: [{ op: "applyCondition", condition: "どく", target: { owner: "opponent", selection: "auto", zone: "active" } }],
  };
  assert.equal(validateEffectProgram(badProgram).ok, false);
});

// ---- レジストリ: もうどくしはいの効き方 ---------------------------------

const momo = (zone) => ({
  id: "momo", owner: "self", stage: "basic", types: ["darkness"],
  retreatCost: 1, zone, conditions: [],
});
const victim = (over) => ({
  id: "victim", owner: "opponent", stage: "basic", types: ["psychic"],
  retreatCost: 1, zone: "active", conditions: ["poisoned"], ...over,
});
const registryWithMomo = () =>
  buildRegistry(seed, [{ actionId: "pecharunt#a2", controller: "self", hostId: "momo" }]);

test("もうどくしはい: モモワロウがバトル場にいると、相手のどくは6個になる", () => {
  const pokemons = [momo("active"), victim()];
  assert.equal(checkupDamageCounters(pokemons[1], "poisoned", registryWithMomo(), pokemons), 6);
});

test("もうどくしはい: モモワロウがベンチにいる間は効かず、通常の1個", () => {
  const pokemons = [momo("bench"), victim()];
  assert.equal(checkupDamageCounters(pokemons[1], "poisoned", registryWithMomo(), pokemons), 1);
});

test("もうどくしはい: モモワロウが場にいなければ通常の1個", () => {
  const pokemons = [victim()];
  assert.equal(checkupDamageCounters(pokemons[0], "poisoned", buildRegistry(seed, []), pokemons), 1);
  // レジストリに登録があっても、発生源が盤面にいなければ不成立
  assert.equal(checkupDamageCounters(pokemons[0], "poisoned", registryWithMomo(), pokemons), 1);
});

test("もうどくしはい: どくでないポケモンには0個、自分のポケモンには効かない", () => {
  const pokemons = [momo("active"), victim({ conditions: [] })];
  assert.equal(checkupDamageCounters(pokemons[1], "poisoned", registryWithMomo(), pokemons), 0);
  const own = [momo("active"), victim({ id: "own", owner: "self" })];
  assert.equal(checkupDamageCounters(own[1], "poisoned", registryWithMomo(), own), 1);
});

test("ポケモンチェックの規定数: やけどは2個（継続効果が無ければそのまま）", () => {
  const burned = victim({ conditions: ["burned"] });
  assert.equal(checkupDamageCounters(burned, "burned", buildRegistry(seed, []), [burned]), 2);
  assert.equal(checkupDamageCounters(burned, "poisoned", buildRegistry(seed, []), [burned]), 0);
});

test("どく実装後の seed 全体がバリデータを通過する", () => {
  assert.equal(validateCardSeedFile(seed).ok, true);
});
