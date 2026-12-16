// エンジン拡張 第1弾「条件の汎用評価」（docs/engine-extension-1-design-2026-12-16.md 第2節）
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateCardSeedFile, validateConditionExpr, validateDamageFormula } from "../src/validator.mjs";
import { board, FIXTURE, SEED } from "./helpers/extension-catalog.mjs";

test("フィクスチャの宣言は、seed と合わせて検証器を通る", () => {
  const have = new Set(SEED.definitions.map((d) => d.definitionId)), haveA = new Set(SEED.actions.map((a) => a.id));
  const r = validateCardSeedFile({ ...SEED, definitions: [...SEED.definitions, ...FIXTURE.definitions.filter((d) => !have.has(d.definitionId))], actions: [...SEED.actions, ...FIXTURE.actions.filter((a) => !haveA.has(a.id))] });
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ハングリージョー: このポケモンにダメカンがのっているときだけ+150", () => {
  assert.equal(board(["メガサメハダーex"], ["メガガルーラex"]).dmg("ハングリージョー"), 120);
  assert.equal(board([{ n: "メガサメハダーex", dmg: 10 }], ["メガガルーラex"]).dmg("ハングリージョー"), 270);
  assert.equal(board(["メガサメハダーex"], [{ n: "メガガルーラex", dmg: 50 }]).dmg("ハングリージョー"), 120, "相手のダメカンは関係ない");
});

test("ジュエルブレイク: 相手のバトルポケモンがテラスタルのときだけ+230", () => {
  assert.equal(board(["レジギガス"], ["ドラパルトex"]).dmg("ジュエルブレイク"), 330);
  assert.equal(board(["レジギガス"], ["ラティアスex"]).dmg("ジュエルブレイク"), 100, "テラスタルでない ex");
  assert.equal(board(["レジギガス"], ["ラティアスex", "ドラパルトex"]).dmg("ジュエルブレイク"), 100, "ベンチのテラスタルは関係ない");
});

test("きあいタックル: 相手のバトルポケモンが1進化のときだけ+90", () => {
  assert.equal(board(["パルデア ケンタロス"], ["ドロンチ"]).dmg("きあいタックル"), 180);
  assert.equal(board(["パルデア ケンタロス"], ["ドラパルトex"]).dmg("きあいタックル"), 90, "2進化の ex");
  assert.equal(board(["パルデア ケンタロス"], ["ドラメシヤ"]).dmg("きあいタックル"), 90, "たね");
});

test("ダークフロスト: このポケモンにロケット団エネルギーがついているときだけ+60", () => {
  const n = "ロケット団のフリーザー";
  assert.equal(board([{ n, e: ["ロケット団エネルギー"] }], ["メガガルーラex"]).dmg("ダークフロスト"), 120);
  assert.equal(board([{ n, e: ["water", "water", "water"] }], ["メガガルーラex"]).dmg("ダークフロスト"), 60, "ほかのエネルギー");
  assert.equal(board([n, { n, e: ["ロケット団エネルギー"] }], ["メガガルーラex"]).dmg("ダークフロスト"), 60, "ベンチの別のポケモンについている");
});

test("マキシマムドリル・パワープレス: コストより2個以上多いときだけ追加", () => {
  const m = (k) => Array(k).fill("metal"), p = (k) => Array(k).fill("psychic");
  assert.equal(board([{ n: "メガドリュウズex", e: m(4) }], ["メガガルーラex"]).dmg("マキシマムドリル"), 200);
  assert.equal(board([{ n: "メガドリュウズex", e: m(5) }], ["メガガルーラex"]).dmg("マキシマムドリル"), 330);
  assert.equal(board([{ n: "ブルンゲルex", e: p(3) }], ["メガガルーラex"]).dmg("パワープレス"), 80);
  assert.equal(board([{ n: "ブルンゲルex", e: p(4) }], ["メガガルーラex"]).dmg("パワープレス"), 160);
  assert.equal(board([{ n: "ブルンゲルex", e: p(2) }, { n: "ブルンゲルex", e: p(4) }], ["メガガルーラex"]).dmg("パワープレス"), 80, "ベンチのエネルギーは数えない");
});

test("ビッグバイト: 相手のバトルポケモンにダメカンがのっていれば30になる", () => {
  assert.equal(board(["メガクチートex"], ["メガガルーラex"]).dmg("ビッグバイト"), 260);
  assert.equal(board(["メガクチートex"], [{ n: "メガガルーラex", dmg: 10 }]).dmg("ビッグバイト"), 30);
});

test("既存の条件付きダメージは変わらない（ひひいろのキバの原因、ex 判定、スタジアム、残りサイド）", () => {
  const fang = (f) => { const b = board(["コライドンex"], ["メガガルーラex"]); Object.assign(b.S.you, f); const a = b.win.pk("コライドンex").attacks.find((x) => x.formula && x.formula.condition); return b.win.calcAttackDamage(b.S.you, b.S.cpu, a).dmg - b.win.calcAttackDamage(b.S.you, b.S.cpu, { ...a, formula: null }).dmg; };
  // メガガルーラex は闘に弱いので、+120 は +240 になる
  assert.equal(fang({}), 0);
  assert.equal(fang({ koDuringOpponentTurnAtOwnTurns: 2 }), 0, "ワザのダメージ以外のきぜつでは増えない");
  assert.equal(fang({ koDuringOpponentTurnAtOwnTurns: 2, koByAttackDamageDuringOpponentTurnAtOwnTurns: 2 }), 240);
  const plus = (b) => { const a = b.win.pk(b.S.you.active.name).attacks.find((x) => x.formula && x.formula.op === "addIfCondition"); return b.win.evalCatalogDamageFormula(a.formula, 0, b.S.you, b.S.cpu, a).dmg; };
  assert.equal(plus(board(["ファイヤー"], ["ラティアスex"])), 90);
  assert.equal(plus(board(["ファイヤー"], ["ドロンチ"])), 0);
  assert.equal(plus(board(["イーユイ"], ["ドロンチ"], { stadium: "ゼロの大空洞" })), 60);
  assert.equal(plus(board(["イーユイ"], ["ドロンチ"])), 0);
  assert.equal(plus(board(["メレシー"], ["ドロンチ"], { prizes: { you: 6, cpu: 2 } })), 100);
  assert.equal(plus(board(["メレシー"], ["ドロンチ"])), 0);
});

test("検証器: 新しい形の書き間違いを通さない", () => {
  const ok = (c) => validateConditionExpr(c).ok;
  assert.equal(ok({ kind: "attachedEnergy", who: "source", overAttackCost: 2 }), true);
  assert.equal(ok({ kind: "attachedEnergy", overAttackCost: 2 }), false, "発生源の指定が無い");
  assert.equal(ok({ kind: "attachedEnergy", who: "source", atLeast: 1, overAttackCost: 2 }), false, "両方");
  assert.equal(ok({ kind: "attachedEnergy", who: "source" }), false, "どちらも無い");
  assert.equal(ok({ kind: "attachedEnergy", who: "bench", atLeast: 1 }), false);
  const c = { kind: "attachedEnergy", who: "source", atLeast: 1 };
  assert.equal(validateDamageFormula({ op: "setIfCondition", value: 30, condition: c }).ok, true);
  assert.equal(validateDamageFormula({ op: "setIfCondition", amount: 30, condition: c }).ok, false);
  assert.equal(validateDamageFormula({ op: "setIfCondition", value: 30 }).ok, false);
});

test("CPU の見積もり（cpuEstDamage）は、条件付きダメージで本番の計算と一致する", () => {
  const m = (k) => Array(k).fill("metal"), K = "メガガルーラex";
  const cases = [
    [["メガサメハダーex"], [K], "ハングリージョー"], [[{ n: "メガサメハダーex", dmg: 10 }], [K], "ハングリージョー"],
    [["レジギガス"], ["ドラパルトex"], "ジュエルブレイク"], [["レジギガス"], ["ラティアスex"], "ジュエルブレイク"],
    [["パルデア ケンタロス"], ["ドロンチ"], "きあいタックル"], [["パルデア ケンタロス"], ["ドラパルトex"], "きあいタックル"],
    [[{ n: "ロケット団のフリーザー", e: ["ロケット団エネルギー"] }], [K], "ダークフロスト"], [["ロケット団のフリーザー"], [K], "ダークフロスト"],
    [[{ n: "メガドリュウズex", e: m(5) }], [K], "マキシマムドリル"], [[{ n: "メガドリュウズex", e: m(4) }], [K], "マキシマムドリル"],
    [["メガクチートex"], [K], "ビッグバイト"], [["メガクチートex"], [{ n: K, dmg: 10 }], "ビッグバイト"],
  ];
  for (const [y, c, n] of cases) { const b = board(y, c); assert.equal(b.est(n), b.dmg(n), n + JSON.stringify([y, c])); }
  const t = board(["メレシー"], ["ドロンチ"], { prizes: { you: 6, cpu: 2 } });
  assert.equal(t.est("カウンタージュエル"), t.dmg("カウンタージュエル"), "以前は見積もりに入っていなかった+100");
});

test("CPU がベンチのポケモンのワザを見積もるとき、「このポケモン」はそのポケモンで判定する", () => {
  const est = (you) => { const b = board(you, ["メガガルーラex"]); const p = b.S.you.bench[0]; return b.win.cpuEstDamage(b.win.projectView(b.S, "you"), "you", b.attackOf(p, "ハングリージョー"), p, b.S.cpu.active, "active"); };
  assert.equal(est([{ n: "ドロンチ", dmg: 50 }, "メガサメハダーex"]), 120);
  assert.equal(est(["ドロンチ", { n: "メガサメハダーex", dmg: 50 }]), 270);
});

test("ひひいろのキバ: CPUの見積もりにも、前の相手の番にワザのダメージできぜつした記録が届く", () => {
  const both = (f) => { const b = board(["コライドンex"], ["ドラパルトex"]); Object.assign(b.S.you, f); return [b.est("ひひいろのキバ"), b.dmg("ひひいろのキバ")]; };
  assert.deepEqual(both({}), [50, 50]);
  assert.deepEqual(both({ koDuringOpponentTurnAtOwnTurns: 2 }), [50, 50], "特性などのきぜつでは増えない");
  assert.deepEqual(both({ koDuringOpponentTurnAtOwnTurns: 2, koByAttackDamageDuringOpponentTurnAtOwnTurns: 2 }), [170, 170]);
  assert.deepEqual(both({ koByAttackDamageDuringOpponentTurnAtOwnTurns: 1 }), [50, 50], "もっと前の番の記録");
});
