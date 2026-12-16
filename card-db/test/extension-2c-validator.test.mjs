// エンジン拡張 第2弾 2c: スタジアムが付与する「条件と手順」の宣言（grantedAction の runProgram）の検証。
import test from "node:test";
import assert from "node:assert/strict";
import { validateContinuousEffect, validateConditionExpr, validateEffectProgram } from "../src/validator.mjs";

const LIMIT = { max: 1, period: "turn", scope: "player" };
const draw = (d) => ({ schemaVersion: 1, steps: [{ op: "draw", ...d }] });
const PSY = { kind: "pokemonInZone", side: "self", zone: "field", filter: { types: ["psychic"] } };
const effect = (value) => ({ kind: "modifier", appliesTo: { owner: "both", selection: "auto", zone: "field" },
  modify: { field: "grantedAction", operation: "add", value }, duration: "whileSourceInPlay" });
const good = { action: "runProgram", program: draw({ until: PSY }), endsTurn: false, usageLimit: LIMIT };
const codes = (value) => validateContinuousEffect(effect(value)).errors.map((e) => e.code);

test("runProgram は条件・手順・番の終了・使用回数を宣言でき、書き間違いを拒否する", () => {
  assert.deepEqual(codes(good), []);
  assert.deepEqual(codes({ ...good, declaration: { kind: "supporterPlayedThisTurn", filter: { nameIncludes: "ロケット団" } } }), []);
  assert.ok(codes({ ...good, action: "draw" }).includes("granted-action-kind"));
  assert.ok(codes({ ...good, endTurn: true }).includes("granted-action-key"));
  assert.ok(codes({ ...good, endsTurn: undefined }).includes("granted-action-ends-turn"));
  assert.ok(codes({ ...good, usageLimit: null }).includes("granted-action-limit"));
  assert.ok(codes({ ...good, program: null }).length > 0);
  assert.ok(codes({ ...good, declaration: { kind: "unknown" } }).length > 0);
  // スタジアムの効果には発生源のポケモンがいない
  assert.ok(codes({ ...good, program: { schemaVersion: 1, steps: [{ op: "heal", toPokemon: "$self", count: { kind: "fixed", value: 2 } }] } }).includes("granted-action-source"));
});

test("draw の until は、枚数のほかに、場から数える count を書ける", () => {
  const errs = (d) => validateEffectProgram(draw(d)).errors.map((e) => e.code);
  assert.deepEqual(errs({ until: 5 }), []);
  assert.deepEqual(errs({ until: PSY }), []);
  assert.ok(errs({ until: 0 }).includes("draw-until"));
  assert.ok(errs({ until: { kind: "fixed", value: 3 } }).includes("draw-until"));
  assert.ok(errs({ until: PSY, count: { kind: "fixed", value: 1 } }).includes("draw-until"));
});

test("supporterPlayedThisTurn の filter も検証する", () => {
  assert.equal(validateConditionExpr({ kind: "supporterPlayedThisTurn" }).errors.length, 0);
  assert.ok(validateConditionExpr({ kind: "supporterPlayedThisTurn", filter: { bogus: 1 } }).errors.length > 0);
});
