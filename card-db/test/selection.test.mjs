import { test } from "node:test";
import assert from "node:assert/strict";
import {
  branchSteps,
  numberBinding,
  optionBinding,
  planSelection,
  selectionBinding,
  validateSelectionAnswer,
} from "../src/selection.mjs";
import { attachEnergy, drawCards } from "../src/effect-primitives.mjs";

test("コストで fixed 2 が必要で候補1件なら宣言不可", () => {
  const plan = planSelection({
    candidateCount: 1,
    count: { kind: "fixed", value: 2 },
    selectionRequirement: "mandatoryExact",
    skipIfNoCandidates: false,
    phase: "cost",
  });
  assert.equal(plan.status, "cannotDeclare");
  assert.equal(plan.canDeclare, false);
  assert.equal(plan.createsPendingSelection, false);
});

test("コストで候補が足りれば、ちょうど必要数の選択待ちになる", () => {
  const plan = planSelection({
    candidateCount: 3,
    count: { kind: "fixed", value: 2 },
    selectionRequirement: "mandatoryExact",
    skipIfNoCandidates: false,
    phase: "cost",
  });
  assert.equal(plan.status, "pending");
  assert.equal(plan.pendingSelection.min, 2);
  assert.equal(plan.pendingSelection.max, 2);
  assert.equal(validateSelectionAnswer(plan.pendingSelection, ["a"], ["a", "b", "c"]).ok, false);
  assert.equal(validateSelectionAnswer(plan.pendingSelection, ["a", "b"], ["a", "b", "c"]).ok, true);
});

test("解決時処理で fixed 2・候補1件なら1件で確定でき、0件回答は拒否される", () => {
  const plan = planSelection({
    candidateCount: 1,
    count: { kind: "fixed", value: 2 },
    selectionRequirement: "mandatoryIfCandidates",
    skipIfNoCandidates: true,
    phase: "resolution",
  });
  assert.equal(plan.status, "pending");
  // min/max が候補数に合わせて1になる（可能な範囲で処理する）。
  assert.equal(plan.pendingSelection.min, 1);
  assert.equal(plan.pendingSelection.max, 1);
  assert.equal(validateSelectionAnswer(plan.pendingSelection, [], ["a"]).ok, false);
  assert.equal(validateSelectionAnswer(plan.pendingSelection, ["a"], ["a"]).ok, true);
});

test("候補0件で skipIfNoCandidates: true なら選択待ちを作らない", () => {
  const plan = planSelection({
    candidateCount: 0,
    min: 1,
    max: 1,
    selectionRequirement: "mandatoryIfCandidates",
    skipIfNoCandidates: true,
    phase: "resolution",
  });
  assert.equal(plan.status, "skip");
  assert.equal(plan.createsPendingSelection, false);
  assert.equal(plan.pendingSelection, null);
});

test("ベンチ2匹では1匹の選択が必須で、0匹回答は拒否される", () => {
  const plan = planSelection({
    candidateCount: 2,
    min: 1,
    max: 1,
    selectionRequirement: "mandatoryIfCandidates",
    skipIfNoCandidates: true,
    phase: "resolution",
  });
  assert.equal(plan.status, "pending");
  assert.equal(validateSelectionAnswer(plan.pendingSelection, [], ["bench1", "bench2"]).ok, false);
  assert.equal(validateSelectionAnswer(plan.pendingSelection, ["bench1"], ["bench1", "bench2"]).ok, true);
});

test("optional / upTo は候補があっても0件で確定できる", () => {
  const plan = planSelection({
    candidateCount: 3,
    count: { kind: "upTo", value: 3 },
    selectionRequirement: "optional",
    skipIfNoCandidates: false,
    phase: "resolution",
  });
  assert.equal(plan.status, "pending");
  assert.equal(plan.pendingSelection.min, 0);
  assert.equal(plan.pendingSelection.max, 3);
  assert.equal(validateSelectionAnswer(plan.pendingSelection, [], ["a", "b", "c"]).ok, true);
});

test("候補0件でも skipIfNoCandidates: false なら確認の選択待ちを作る（サーチ）", () => {
  const plan = planSelection({
    candidateCount: 0,
    count: { kind: "upTo", value: 3 },
    selectionRequirement: "optional",
    skipIfNoCandidates: false,
    phase: "resolution",
  });
  assert.equal(plan.status, "pending");
  assert.equal(plan.pendingSelection.min, 0);
  assert.equal(plan.pendingSelection.max, 0);
  assert.equal(validateSelectionAnswer(plan.pendingSelection, [], []).ok, true);
});

test("解決効果の2枚捨て: 手札1枚ならその1枚、0枚なら選択待ちなしで完了", () => {
  const oneCardPlan = planSelection({
    candidateCount: 1,
    count: { kind: "fixed", value: 2 },
    selectionRequirement: "mandatoryIfCandidates",
    skipIfNoCandidates: true,
    phase: "resolution",
  });
  assert.equal(oneCardPlan.status, "pending");
  assert.deepEqual(selectionBinding(oneCardPlan, ["only-card"], ["only-card"]), ["only-card"]);

  const zeroCardPlan = planSelection({
    candidateCount: 0,
    count: { kind: "fixed", value: 2 },
    selectionRequirement: "mandatoryIfCandidates",
    skipIfNoCandidates: true,
    phase: "resolution",
  });
  assert.equal(zeroCardPlan.status, "skip");
  assert.equal(zeroCardPlan.createsPendingSelection, false);
  assert.deepEqual(selectionBinding(zeroCardPlan, [], []), []);
});

test("選択結果は空リストでも束縛され、forEach相当の後続処理は0回になる", () => {
  const bench0Plan = planSelection({
    candidateCount: 0,
    min: 1,
    max: 1,
    selectionRequirement: "mandatoryIfCandidates",
    skipIfNoCandidates: true,
    phase: "resolution",
  });
  const benchTargets = selectionBinding(bench0Plan, [], []);
  const counters = [];
  benchTargets.forEach((target) => counters.push([target, 2]));
  assert.deepEqual(benchTargets, []);
  assert.deepEqual(counters, []);

  const bench2Plan = planSelection({
    candidateCount: 2,
    min: 1,
    max: 1,
    selectionRequirement: "mandatoryIfCandidates",
    skipIfNoCandidates: true,
    phase: "resolution",
  });
  const selected = selectionBinding(bench2Plan, ["bench2"], ["bench1", "bench2"]);
  const selectedCounters = [];
  selected.forEach((target) => selectedCounters.push([target, 2]));
  assert.deepEqual(selectedCounters, [["bench2", 2]]);
});

test("8.4相当: 選んだ1匹にだけエネルギーが付き、ドローは1回だけ起きる", () => {
  const receivers = ["pokemon-a"];
  const attachedByPokemon = { "pokemon-a": [], "pokemon-b": [] };
  let attachCount = 0;
  receivers.forEach((receiver) => {
    attachEnergy({
      cards: ["basic-energy"],
      toPokemon: receiver,
      attachedByPokemon,
    });
    attachCount += 1;
  });
  const deck = ["next-card", "another-card"];
  const hand = [];
  const drawn = drawCards({ deck, hand, count: 1 });

  assert.equal(attachCount, 1);
  assert.deepEqual(attachedByPokemon, {
    "pokemon-a": ["basic-energy"],
    "pokemon-b": [],
  });
  assert.deepEqual(drawn, ["next-card"]);
  assert.deepEqual(hand, ["next-card"]);
  assert.deepEqual(deck, ["another-card"]);
  assert.throws(() =>
    attachEnergy({ cards: ["basic-energy"], toPokemon: receivers, attachedByPokemon }),
  );
});

test("chooseNumber の0は未回答ではなく数値として束縛される", () => {
  const chosen = numberBinding(0, { min: 0, max: 3 });
  assert.equal(chosen, 0);
  assert.equal(chosen === undefined, false);
  assert.throws(() => numberBinding(undefined, { min: 0, max: 3 }));
});

test("chooseOption と branch は選んだ分岐だけを1回実行対象にする", () => {
  const chosen = optionBinding("right", ["left", "right"]);
  const step = {
    op: "branch",
    on: "$chosenOption",
    cases: {
      left: [{ op: "draw", count: { kind: "fixed", value: 1 } }],
      right: [{ op: "shuffleDeck", owner: "self" }],
    },
  };
  const executed = [];
  branchSteps(step, chosen).forEach((child) => executed.push(child.op));
  assert.deepEqual(executed, ["shuffleDeck"]);
  assert.throws(() => optionBinding("middle", ["left", "right"]));
  assert.throws(() => branchSteps(step, "middle"));
});

test("selectionRequirement / skipIfNoCandidates の明示がない計画は例外になる", () => {
  assert.throws(() =>
    planSelection({ candidateCount: 1, count: { kind: "fixed", value: 1 } }),
  );
});
