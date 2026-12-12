// AST化ラウンド（2026-12-08、設計書 v1.2.5）の単体テスト。
//
// 公式テキスト確認済みだった行動の effectProgram 化／継続効果の宣言化が
// seed に反映されていることと、v1.2.5 で追加した語彙
// （damage.formula の addIfCondition、CountSpec の any、bindCount、
// damage ステップの amount、ConditionExpr の countCompare /
// abilityUsedThisTurn、Trigger の subject、ContinuousEffect の検証）が
// 試作レベルで意図どおり振る舞うことを確認する。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  validateCardSeedFile,
  validateConditionExpr,
  validateContinuousEffect,
  validateDamageFormula,
  validateEffectProgram,
  validateSeedExample,
  validateTrigger,
} from "../src/validator.mjs";
import { numberBinding, planSelection, selectionBinding } from "../src/selection.mjs";

const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const actionById = (id) => seed.actions.find((a) => a.id === id);

// ---- 変換の網羅性 -------------------------------------------------------

test("AST化: 追加効果が ast-pending のまま残っている行動はない", () => {
  const pending = seed.actions.filter((a) => String(a.additionalEffectStatus).includes("ast-pending"));
  assert.deepEqual(pending.map((a) => a.id), []);
});

test("AST化: text-confirmed-ast-not-created として残る行動はない（マイティチェンジは v1.2.8 で解決）", () => {
  const remaining = seed.actions.filter((a) => a.effectStatus === "text-confirmed-ast-not-created");
  assert.deepEqual(remaining.map((a) => a.id), []);
  // マイティチェンジは、専用プリミティブ swapWithDeckCard（設計書 v1.2.8）の
  // 追加により effectProgram 化された（詳細は mighty-change.test.mjs）
  const mc = actionById("palafin-shift#a1");
  assert.equal(mc.effectStatus, "draft");
  assert.ok(mc.effectProgram && mc.effectProgram.steps.some((s) => s.op === "swapWithDeckCard"));
});

test("AST化: パイプライン化した行動は effectProgram を持ち、継続効果の4件は宣言で表される", () => {
  const pipelineIds = [
    "talonflame-ex#a3", "dudunsparce#a2", "munkidori#a1",
    "cryptomaniacs-deciphering#a1", "counter-catcher#a1", "risky-ruins#a1",
    "meowth-ex#a3", "koraidon-ex#a2", "iron-leaves-ex#a3", "drakloak#a2",
  ];
  for (const id of pipelineIds) {
    const a = actionById(id);
    assert.equal(a.effectStatus, "draft", id);
    assert.ok(a.effectProgram && a.effectProgram.steps.length >= 1, id);
  }
  const continuousIds = [
    "lillies-clefairy-ex#a1", "team-rockets-watchtower#a1",
    "bubble-water-energy#a1", "palafin-ex#a2",
  ];
  for (const id of continuousIds) {
    const a = actionById(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(Array.isArray(a.continuousEffects) && a.continuousEffects.length >= 1, id);
    for (const effect of a.continuousEffects) {
      assert.equal(validateContinuousEffect(effect).ok, true, id);
    }
  }
  // スカイラインは設計書 7.1 の形式に正規化された（当初は D4 により placeholder。
  // 継続効果ラウンドで公式テキスト確認のうえ draft に引き上げ済み）
  const skyline = actionById("latias-ex#a1");
  assert.equal(skyline.effectStatus, "draft");
  assert.equal(skyline.continuousEffects[0].kind, "modifier");
  assert.equal(skyline.continuousEffects[0].modify.field, "retreatCost");
});

test("AST化: 宣言要件と endsTurn がデータで表されている", () => {
  assert.equal(actionById("talonflame-ex#a3").declaration.kind, "exists");
  assert.equal(actionById("counter-catcher#a1").declaration.kind, "countCompare");
  assert.equal(actionById("counter-catcher#a1").declaration.comparison, "gt");
  assert.equal(actionById("munkidori#a1").declaration.kind, "attachedEnergy");
  assert.equal(actionById("meowth-ex#a3").declaration.item.kind, "abilityUsedThisTurn");
  // コライドンexはMC版是正（2026-12-12）で特性なしとなり、endsTurn の行動は無くなった
  assert.equal(seed.actions.some((a) => a.endsTurn), false);
});

// ---- ファントムダイブの配分（選択セマンティクスの試作で確認） -------------

test("ファントムダイブ: repeat 6回 × 1個で、好きなように配分できる", () => {
  const program = actionById("dragapult-ex#a3").effectProgram;
  assert.equal(program.steps.length, 1);
  const repeat = program.steps[0];
  assert.equal(repeat.op, "repeat");
  assert.equal(repeat.times, 6);
  const [choose, distribute] = repeat.steps;
  assert.equal(choose.op, "choosePokemon");
  assert.equal(distribute.op, "forEach");
  assert.equal(distribute.steps[0].op, "placeDamageCounters");
  assert.equal(distribute.steps[0].value, 1);

  // 試作の選択計画で6回分の選択を模擬し、配分が任意（重ね置き可）であることを確認する
  const bench = ["benchA", "benchB"];
  const plan = planSelection({
    candidateCount: bench.length,
    min: choose.target.min,
    max: choose.target.max,
    selectionRequirement: choose.target.selectionRequirement,
    skipIfNoCandidates: choose.target.skipIfNoCandidates,
  });
  assert.equal(plan.status, "pending");
  assert.deepEqual([plan.pendingSelection.min, plan.pendingSelection.max], [1, 1]);
  const totals = { benchA: 0, benchB: 0 };
  for (const pick of ["benchA", "benchA", "benchB", "benchA", "benchB", "benchB"]) {
    const bound = selectionBinding(plan, [pick], bench);
    for (const id of bound) totals[id] += distribute.steps[0].value;
  }
  assert.deepEqual(totals, { benchA: 3, benchB: 3 });
});

test("ファントムダイブ: 相手ベンチ0匹なら選択待ちを作らず、その回は置けない", () => {
  const choose = actionById("dragapult-ex#a3").effectProgram.steps[0].steps[0];
  const plan = planSelection({
    candidateCount: 0,
    min: choose.target.min,
    max: choose.target.max,
    selectionRequirement: choose.target.selectionRequirement,
    skipIfNoCandidates: choose.target.skipIfNoCandidates,
  });
  assert.equal(plan.status, "skip");
  // 読み飛ばしても空リストが束縛され、forEach は0回実行される
  assert.deepEqual(selectionBinding(plan, []), []);
});

// ---- アドレナブレインの個数選択 -----------------------------------------

test("アドレナブレイン: chooseNumber は 0〜3 で、0 も回答済みの値になる", () => {
  const program = actionById("munkidori#a1").effectProgram;
  const chooseNumber = program.steps.find((s) => s.op === "chooseNumber");
  assert.deepEqual([chooseNumber.min, chooseNumber.max], [0, 3]);
  assert.equal(numberBinding(0, { min: 0, max: 3 }), 0);
  assert.equal(numberBinding(3, { min: 0, max: 3 }), 3);
  assert.throws(() => numberBinding(4, { min: 0, max: 3 }));
  // heal / placeDamageCounters が同じ数値変数を参照している
  const heal = program.steps.find((s) => s.op === "forEach" && s.items === "$sourcePokemon");
  const place = program.steps.find((s) => s.op === "forEach" && s.items === "$destPokemon");
  assert.equal(heal.steps[0].count.ref, "counterCount");
  assert.equal(place.steps[0].count.ref, "counterCount");
  assert.equal(validateEffectProgram(program).ok, true);
});

// ---- きょくらいごう: bindCount と damage amount -------------------------

test("きょくらいごう: bindCount で数えた枚数を perBoundVariable でダメージにする", () => {
  const program = actionById("raging-bolt-ex#a2").effectProgram;
  const [choose, discard, damage] = program.steps;
  assert.equal(choose.bindCount, "trashedCount");
  assert.equal(choose.count.kind, "any");
  assert.equal(discard.cards, "$trashedEnergy");
  assert.deepEqual(damage.amount, { kind: "perBoundVariable", per: 70, ref: "trashedCount" });
  assert.equal(validateEffectProgram(program).ok, true);
});

test("きょくらいごう: perBoundVariable にリスト変数は使えない", () => {
  const bad = {
    schemaVersion: 1,
    steps: [
      {
        op: "chooseCards", bind: "energies", bindCount: "energyCount",
        from: { owner: "self", zone: "attached" },
        count: { kind: "any" }, selectionRequirement: "optional", skipIfNoCandidates: true,
      },
      // $energies はリスト束縛。ダメージの倍率参照には使えない
      { op: "damage", target: { owner: "opponent", zone: "active", selection: "auto" },
        amount: { kind: "perBoundVariable", per: 70, ref: "energies" } },
    ],
  };
  assert.equal(validateEffectProgram(bad).ok, false);
});

test("CountSpec any: 好きなだけ選べる（0枚でも確定でき、上限は候補数）", () => {
  const plan = planSelection({
    candidateCount: 4, count: { kind: "any" },
    selectionRequirement: "optional", skipIfNoCandidates: true,
  });
  assert.equal(plan.status, "pending");
  assert.deepEqual([plan.pendingSelection.min, plan.pendingSelection.max], [0, 4]);
  assert.deepEqual(selectionBinding(plan, [], ["a", "b", "c", "d"]), []);
  const empty = planSelection({
    candidateCount: 0, count: { kind: "any" },
    selectionRequirement: "optional", skipIfNoCandidates: true,
  });
  assert.equal(empty.status, "skip");
});

// ---- damage.formula の addIfCondition ------------------------------------

test("addIfCondition: 条件付き加算の式を検証できる", () => {
  const formula = actionById("moltres#a1").damage.formula;
  assert.equal(validateDamageFormula(formula).ok, true);
  assert.equal(validateDamageFormula({ op: "addIfCondition", amount: -90, condition: formula.condition }).ok, false);
  assert.equal(validateDamageFormula({ op: "addIfCondition", amount: 90 }).ok, false);
  assert.equal(
    validateDamageFormula({ op: "addIfCondition", amount: 90, condition: { kind: "unknownKind" } }).ok,
    false,
  );
});

// ---- 条件式の追加語彙 ------------------------------------------------------

test("countCompare / abilityUsedThisTurn: 宣言条件を検証できる", () => {
  assert.equal(validateConditionExpr(actionById("counter-catcher#a1").declaration).ok, true);
  assert.equal(
    validateConditionExpr({
      kind: "countCompare",
      left: { owner: "self", zone: "prizes", selection: "auto" },
      right: { owner: "opponent", zone: "prizes", selection: "auto" },
      comparison: "greater",
    }).ok,
    false,
  );
  assert.equal(validateConditionExpr(actionById("meowth-ex#a3").declaration).ok, true);
  assert.equal(validateConditionExpr({ kind: "abilityUsedThisTurn" }).ok, false);
});

// ---- Trigger の subject と $eventTarget ------------------------------------

test("危ない廃墟: subject 付き trigger と $eventTarget の参照が検証を通る", () => {
  const a = actionById("risky-ruins#a1");
  assert.equal(validateTrigger(a.trigger).ok, true);
  assert.equal(validateSeedExample(a, "risky-ruins").ok, true);
  // subject を外すと $eventTarget は未束縛になり、検証で拒否される
  const withoutSubject = { ...a, trigger: { type: "on_play", window: "immediate" } };
  assert.equal(validateSeedExample(withoutSubject, "risky-ruins-nosubject").ok, false);
  // subject のゾーンが不正なら拒否される
  assert.equal(
    validateTrigger({ type: "on_play", window: "immediate", subject: { owner: "both", zone: "nowhere", selection: "auto" } }).ok,
    false,
  );
});

// ---- 継続効果と addModifier -------------------------------------------------

test("継続効果: 宣言の形を検証し、不正な duration や対象は拒否する", () => {
  const effect = actionById("palafin-ex#a1").effectProgram.steps[0].effect;
  assert.equal(validateContinuousEffect(effect).ok, true);
  assert.equal(validateContinuousEffect({ ...effect, duration: "forever" }).ok, false);
  assert.equal(validateContinuousEffect({ ...effect, appliesTo: "$someList" }).ok, false);
  assert.equal(validateContinuousEffect({ ...effect, kind: "triggered" }).ok, false);
});

test("addModifier: effect の無い登録は拒否される", () => {
  assert.equal(validateEffectProgram({ schemaVersion: 1, steps: [{ op: "addModifier" }] }).ok, false);
  assert.equal(validateEffectProgram(actionById("budew#a1").effectProgram).ok, true);
});

// ---- lookAtDeck の行き先指定 -------------------------------------------------

test("ていさつしれい: lookAtDeck の pick / remainder が検証を通り、不正な remainder は拒否される", () => {
  const program = actionById("drakloak#a2").effectProgram;
  assert.equal(validateEffectProgram(program).ok, true);
  const bad = JSON.parse(JSON.stringify(program));
  bad.steps[0].remainder = "discard";
  assert.equal(validateEffectProgram(bad).ok, false);
});

// ---- seed 全体の再検証 --------------------------------------------------------

test("AST化後の seed 全体がバリデータを通過する", () => {
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});
