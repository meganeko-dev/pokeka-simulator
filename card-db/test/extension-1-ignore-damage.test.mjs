// エンジン拡張 第1弾「計算しないダメージ」（docs/engine-extension-1-design-2026-12-16.md 第3節）
import { test } from "node:test";
import assert from "node:assert/strict";
import { validateEffectProgram } from "../src/validator.mjs";
import { board } from "./helpers/extension-catalog.mjs";

const K = "メガガルーラex", ROCK = "イワパレス", DIG = "ノコッチ";
/** 「あなをほる」成功後と同じ予防（次の相手の番、ワザのダメージや効果を受けない）を相手のバトルポケモンに付ける */
function shield(b, p = b.S.cpu.active) {
  p.__replacements = [{ name: p.name, ownerKey: "cpu", event: "attackDamageOrEffect", attackerFilter: null, duration: "untilEndOfOpponentTurn", ownAtSet: b.S.cpu.ownTurns, oppAtSet: b.S.you.ownTurns - 1 }];
  return b;
}

test("前提: 予防中のポケモンは、フラグの無いワザのダメージを受けない", () => {
  assert.equal(shield(board([K], [DIG])).win.catalogAttackPrevented(shield(board([K], [DIG])).S.cpu.active, "you", "damage"), null, "別の盤面のポケモンは対象外");
  assert.equal(shield(board(["メガスターミーex"], [DIG])).dmg("ジェットブロー"), 0);
  assert.equal(board(["メガミミロップex"], [ROCK]).dmg("しっぷうづき"), 0, "しんぴのいしやど（ex からのダメージ）");
});

test("グレートシザー・ひきさく・スパイクホッパー: 予防を無視してダメージを与える", () => {
  for (const [p, n, d] of [[ROCK, "グレートシザー", 120], ["Nのゼクロム", "ひきさく", 70], ["メガミミロップex", "スパイクホッパー", 160]]) {
    assert.equal(shield(board([p], [DIG])).dmg(n), d, n + "（予防中）");
    assert.equal(board([p], [DIG]).dmg(n), d, n + "（予防なし）");
  }
  assert.equal(board(["メガミミロップex"], [ROCK]).dmg("スパイクホッパー"), 160, "しんぴのいしやど");
  assert.equal(shield(board(["Nのゼクロム"], [DIG])).dmg("ランページサンダー"), 0, "同じポケモンの、フラグの無いワザ");
});

test("グレートシザー: 弱点は計算する", () => {
  assert.equal(board([ROCK], ["ソルロック"]).dmg("グレートシザー"), 240);
});

test("ぶちやぶる・ネビュラビーム: 弱点・抵抗力・予防のどれも計算しない", () => {
  const O = "オーガポンex（いしずえのめん）";
  assert.equal(board([O], [K]).dmg("ぶちやぶる"), 140, "弱点");
  assert.equal(board([O], ["ラティアスex"]).dmg("ぶちやぶる"), 140, "抵抗力");
  assert.equal(shield(board([O], [DIG])).dmg("ぶちやぶる"), 140, "予防");
  assert.equal(board(["メガスターミーex"], ["バシャーモex"]).dmg("ネビュラビーム"), 210, "弱点");
  assert.equal(board(["メガスターミーex"], ["バシャーモex"]).dmg("ジェットブロー"), 240, "比較: フラグの無いワザは弱点2倍");
  assert.equal(board(["メガスターミーex"], [ROCK]).dmg("ネビュラビーム"), 210, "しんぴのいしやど");
});

test("いわとばし: 抵抗力だけ計算しない", () => {
  const G = "シロナのフカマル";
  assert.equal(board([G], ["ラティアスex"]).dmg("いわとばし"), 20);
  assert.equal(board([G], [K]).dmg("いわとばし"), 40, "弱点は計算する");
  assert.equal(shield(board([G], [DIG])).dmg("いわとばし"), 0, "予防は効く");
});

test("ワザの追加効果への予防は、フラグがあっても飛ばさない", () => {
  const b = shield(board([ROCK], [DIG]));
  assert.ok(b.win.catalogAttackPrevented(b.S.cpu.active, "you", "effect"));
});

test("CPU の見積もりも、弱点・抵抗力のフラグに従う", () => {
  for (const [y, c, n] of [["シロナのフカマル", "ラティアスex", "いわとばし"], ["シロナのフカマル", K, "いわとばし"], ["オーガポンex（いしずえのめん）", K, "ぶちやぶる"], ["メガスターミーex", "バシャーモex", "ネビュラビーム"], ["メガスターミーex", "バシャーモex", "ジェットブロー"]]) {
    const b = board([y], [c]);
    assert.equal(b.est(n), b.dmg(n), `${y} ${n} → ${c}`);
  }
});

// 選んだ回数×20を1回のダメージで与える（第2弾 2b。細かいテストは extension-2b-damage-modifiers.test.mjs）
test("オイルマシンガン: 合計120ダメージ。弱点・抵抗力を計算しない", () => {
  for (const [target, why] of [["オーガポンex（いしずえのめん）", "草が弱点"], ["メガクチートex", "草に抵抗力"]]) {
    const b = board([target], [{ n: "オリーヴァex", e: ["grass"] }], { turn: "cpu" });
    b.win.execCpuAttack(b.win.pk("オリーヴァex").attacks.findIndex((a) => a.n === "オイルマシンガン"));
    b.drain();
    assert.equal(b.S.you.active.dmg, 120, why);
  }
});

test("検証器: damage ステップのフラグは真偽値だけ", () => {
  const ok = (v) => validateEffectProgram({ schemaVersion: 1, steps: [{ op: "damage", target: { owner: "opponent", zone: "active", selection: "auto" }, amount: { kind: "fixed", value: 20 }, ignoreWeaknessResistance: v }] }).errors.filter((e) => /ignoreWeaknessResistance/.test(e.path)).length === 0;
  assert.equal(ok(true), true);
  assert.equal(ok("yes"), false);
});
