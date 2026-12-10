import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  validateEffectProgram,
  validateSeedExample,
  validateSeedFile,
  validateTrigger,
  validateUsageLimit,
} from "../src/validator.mjs";

const seed = JSON.parse(
  readFileSync(new URL("../seed/chapter8-examples.json", import.meta.url), "utf8"),
);

function exampleById(id) {
  const example = seed.examples.find((entry) => entry.id === id);
  assert.ok(example, `seed例が見つからない: ${id}`);
  return structuredClone(example);
}

test("8章seed全件が本番用検証器を通る", () => {
  const result = validateSeedFile(seed);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  for (const example of seed.examples) {
    assert.equal(validateSeedExample(example).ok, true, example.id);
  }
});

test("searchDeck の selectionRequirement を落とした例は拒否される", () => {
  const cyrano = exampleById("8.3-cyrano");
  delete cyrano.effectProgram.steps[0].selectionRequirement;
  const result = validateSeedExample(cyrano);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "selection-requirement-missing"));
});

test("searchDeck の skipIfNoCandidates を落とした例は拒否される", () => {
  const ultraBall = exampleById("8.2-ultra-ball");
  delete ultraBall.effectProgram.steps[0].skipIfNoCandidates;
  const result = validateSeedExample(ultraBall);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "skip-if-no-candidates-missing"));
});

test("searchDeck で skipIfNoCandidates: true は拒否される（山札確認を省略しない）", () => {
  const cyrano = exampleById("8.3-cyrano");
  cyrano.effectProgram.steps[0].skipIfNoCandidates = true;
  const result = validateSeedExample(cyrano);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "search-deck-skip"));
});

test("chooseTarget の target.selection を落とした例は拒否される", () => {
  const attack = exampleById("8.5-attack-damage-plus-bench-counters");
  delete attack.effectProgram.steps[0].target.selection;
  const result = validateSeedExample(attack);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "target-selection-missing"));
});

test("chooseCards の selectionRequirement / skipIfNoCandidates 欠落は拒否される", () => {
  const discard = exampleById("8.1-discard-2-from-hand");
  delete discard.effectProgram.steps[0].selectionRequirement;
  delete discard.effectProgram.steps[0].skipIfNoCandidates;
  const result = validateSeedExample(discard);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "selection-requirement-missing"));
  assert.ok(result.errors.some((e) => e.code === "skip-if-no-candidates-missing"));
});

test("choosePokemon の target から必須指定を落とすと拒否される", () => {
  const ability = exampleById("8.4-ability-concept");
  delete ability.effectProgram.steps[1].target.selectionRequirement;
  const result = validateSeedExample(ability);
  assert.equal(result.ok, false);
});

test("未知の op は拒否される", () => {
  const result = validateEffectProgram({
    schemaVersion: 1,
    steps: [{ op: "freeDraw", count: { kind: "fixed", value: 1 } }],
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "unknown-op"));
});

test("schemaVersion が違うプログラムは拒否される", () => {
  const result = validateEffectProgram({ schemaVersion: 2, steps: [] });
  assert.equal(result.ok, false);
});

test("bind の重複と未束縛の $変数参照は拒否される", () => {
  const duplicate = validateEffectProgram({
    schemaVersion: 1,
    steps: [
      { op: "draw", count: { kind: "fixed", value: 1 }, bind: "x" },
      { op: "draw", count: { kind: "fixed", value: 1 }, bind: "x" },
    ],
  });
  assert.equal(duplicate.ok, false);
  assert.ok(duplicate.errors.some((e) => e.code === "bind-duplicate"));

  const unbound = validateEffectProgram({
    schemaVersion: 1,
    steps: [{ op: "discard", cards: "$nowhere" }],
  });
  assert.equal(unbound.ok, false);
  assert.ok(unbound.errors.some((e) => e.code === "unbound-variable"));
});

test("count 形式の不正は拒否される", () => {
  for (const count of [
    { kind: "fixed", value: 0 },
    { kind: "upTo", value: -1 },
    { kind: "sometimes", value: 2 },
    { value: 2 },
  ]) {
    const result = validateEffectProgram({
      schemaVersion: 1,
      steps: [{ op: "draw", count }],
    });
    assert.equal(result.ok, false, JSON.stringify(count));
  }
});

test("usageLimit 形式: 無制限は null、max: null は拒否", () => {
  assert.equal(validateUsageLimit(null).ok, true);
  assert.equal(validateUsageLimit({ max: 1, period: "turn", scope: "sourceInstance" }).ok, true);
  assert.equal(validateUsageLimit({ max: null, period: "turn", scope: "sourceInstance" }).ok, false);
  assert.equal(validateUsageLimit({ max: 1, period: "match", scope: "sourceInstance" }).ok, false);
  assert.equal(validateUsageLimit({ max: 1, period: "turn", scope: "everyone" }).ok, false);
});

test("8.1の解決時2枚捨ては mandatoryIfCandidates / skipIfNoCandidates: true", () => {
  const discard = exampleById("8.1-discard-2-from-hand");
  assert.equal(discard.effectProgram.steps[0].selectionRequirement, "mandatoryIfCandidates");
  assert.equal(discard.effectProgram.steps[0].skipIfNoCandidates, true);
});

test("8.5は選択結果リストへの forEach で、variableAtLeast を使わない", () => {
  const attack = exampleById("8.5-attack-damage-plus-bench-counters");
  assert.equal(attack.effectProgram.steps[0].bind, "benchTargets");
  assert.deepEqual(attack.effectProgram.steps[1], {
    op: "forEach",
    items: "$benchTargets",
    bind: "benchTarget",
    steps: [{ op: "placeDamageCounters", toPokemon: "$benchTarget", value: 2 }],
  });
  assert.equal(JSON.stringify(attack).includes("variableAtLeast"), false);
  assert.equal(validateSeedExample(attack).ok, true);
});

test("variableAtLeast を選択結果リストに使う例は拒否される", () => {
  const attack = exampleById("8.5-attack-damage-plus-bench-counters");
  attack.effectProgram.steps[1] = {
    op: "placeDamageCounters",
    toPokemon: "$benchTargets",
    value: 2,
    when: { kind: "variableAtLeast", ref: "benchTargets", value: 1 },
  };
  const result = validateSeedExample(attack);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "variable-at-least-kind"));
});

test("forEach の items / bind 欠落は拒否される", () => {
  const attack = exampleById("8.5-attack-damage-plus-bench-counters");
  delete attack.effectProgram.steps[1].items;
  delete attack.effectProgram.steps[1].bind;
  const result = validateSeedExample(attack);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "for-each-items"));
  assert.ok(result.errors.some((e) => e.code === "for-each-bind"));
});

test("8.4は receivers リストを forEach で取り出して単一対象へ付着し、ドローは外側にある", () => {
  const ability = exampleById("8.4-ability-concept");
  const steps = ability.effectProgram.steps;
  assert.equal(steps[1].bind, "receivers");
  assert.deepEqual(steps[2], {
    op: "forEach",
    items: "$receivers",
    bind: "receiver",
    steps: [{ op: "attachEnergy", cards: "$energy", toPokemon: "$receiver" }],
  });
  assert.deepEqual(steps[3], { op: "draw", count: { kind: "fixed", value: 1 } });
  assert.equal(validateSeedExample(ability).ok, true);
});

test("attachEnergy.toPokemon に選択結果リストを直接渡す例は拒否される", () => {
  const ability = exampleById("8.4-ability-concept");
  ability.effectProgram.steps[2] = {
    op: "attachEnergy",
    cards: "$energy",
    toPokemon: "$receivers",
  };
  const result = validateSeedExample(ability);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "single-target-kind"));
});

test("chooseNumber は数値、chooseOption は選択肢IDとして検証できる", () => {
  const result = validateEffectProgram({
    schemaVersion: 1,
    steps: [
      {
        op: "chooseNumber",
        min: 0,
        max: 3,
        selectionRequirement: "mandatoryExact",
        skipIfNoCandidates: false,
        bind: "chosenNumber",
      },
      {
        op: "draw",
        count: { kind: "fixed", value: 1 },
        when: { kind: "variableAtLeast", ref: "chosenNumber", value: 0 },
      },
      {
        op: "chooseOption",
        options: ["left", "right"],
        selectionRequirement: "mandatoryExact",
        skipIfNoCandidates: false,
        bind: "chosenOption",
      },
      {
        op: "branch",
        on: "$chosenOption",
        cases: {
          left: [{ op: "draw", count: { kind: "fixed", value: 1 } }],
          right: [{ op: "shuffleDeck", owner: "self" }],
        },
      },
    ],
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
});

test("branch.on に選択結果リストを渡す例は拒否される", () => {
  const result = validateEffectProgram({
    schemaVersion: 1,
    steps: [
      {
        op: "chooseCards",
        from: { zone: "hand", owner: "self" },
        count: { kind: "fixed", value: 1 },
        selectionRequirement: "mandatoryIfCandidates",
        skipIfNoCandidates: true,
        bind: "cards",
      },
      {
        op: "branch",
        on: "$cards",
        cases: { left: [{ op: "draw", count: { kind: "fixed", value: 1 } }] },
      },
    ],
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === "branch-on-kind"));
});

test("trigger: on_prize_taken + afterPrizeTaken は許可、不正な組み合わせは拒否", () => {
  assert.equal(validateTrigger({ type: "on_prize_taken", window: "afterPrizeTaken" }).ok, true);
  assert.equal(validateTrigger({ type: "on_prize_taken", window: "immediate" }).ok, false);
  assert.equal(validateTrigger({ type: "on_prize_taken" }).ok, false);
  assert.equal(validateTrigger({ type: "on_evolve", window: "immediate" }).ok, true);
  assert.equal(validateTrigger({ type: "on_damaged", window: "afterPrizeTaken" }).ok, false);
  assert.equal(validateTrigger({ type: "activated" }).ok, true);
  assert.equal(validateTrigger({ type: "unknown_event", window: "immediate" }).ok, false);
});
