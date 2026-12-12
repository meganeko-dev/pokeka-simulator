import test from "node:test";
import assert from "node:assert/strict";
import { validateContinuousEffect, REPLACEMENT_EVENTS } from "../src/validator.mjs";

const base = (replaces, extra = {}) => ({ kind: "replacement", appliesTo: "$self", replaces, duration: "untilEndOfOpponentTurn", ...extra });

test("置換効果: 事象の語彙は attackDamageOrEffect / attackDamage / attackEffect", () => {
  assert.deepEqual([...REPLACEMENT_EVENTS].sort(), ["attackDamage", "attackDamageOrEffect", "attackEffect"]);
  for (const event of REPLACEMENT_EVENTS) {
    const r = validateContinuousEffect(base({ event, handlerProgram: { schemaVersion: 1, steps: [] } }));
    assert.equal(r.ok, true, JSON.stringify(r.errors));
  }
});

test("置換効果: 未知の事象は拒否する", () => {
  const r = validateContinuousEffect(base({ event: "knockOut" }));
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.path.endsWith("replaces.event")));
});

test("置換効果: attackerFilter は FilterExpr として検証する", () => {
  const ok = validateContinuousEffect(base({ event: "attackDamage", attackerFilter: { isPokemonEx: true } }, { duration: "whileSourceInPlay" }));
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  const bad = validateContinuousEffect(base({ event: "attackDamage", attackerFilter: { unknownKey: 1 } }));
  assert.equal(bad.ok, false);
});

test("置換効果: 常時効果（$host・TargetSpec）と各持続期間を宣言できる", () => {
  for (const duration of ["whileSourceInPlay", "untilEndOfTurn", "untilEndOfOpponentTurn", "untilEndOfNextTurn", "permanent"]) {
    const r = validateContinuousEffect(base({ event: "attackEffect" }, { duration }));
    assert.equal(r.ok, true, duration);
  }
  const host = validateContinuousEffect(base({ event: "attackDamage" }, { appliesTo: "$host", duration: "whileSourceInPlay" }));
  assert.equal(host.ok, true, JSON.stringify(host.errors));
  const bench = validateContinuousEffect(base({ event: "attackDamage" }, {
    appliesTo: { owner: "self", zone: "bench", selection: "auto" }, duration: "whileSourceInPlay",
  }));
  assert.equal(bench.ok, true, JSON.stringify(bench.errors));
});
