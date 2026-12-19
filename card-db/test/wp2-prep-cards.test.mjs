// WP-2 準備: 主評価の対面（crustle-v1）の未実装2枚、ビワとクセロシキのたくらみ。
// 公式サイトのカード検索の文面（2026-12-20 に照合）:
//   ビワ（公式ID 45214）「相手の手札を見て、その中からグッズを2枚まで選び、トラッシュする。」
//     公式Q&A: グッズが1枚以上あれば、1枚もトラッシュしないことはできない（docs/card-audit-fixes-2026-12-17.md）
//   クセロシキのたくらみ（公式ID 49421）「相手は相手自身の手札を、3枚になるようにトラッシュする。」
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";
import { validateEffectProgram } from "../src/validator.mjs";

const play = (b, key, name) => {
  const m = b.win.legalMoves(b.S, key).find((x) => x.type === "playTrainer" && x.cardName === name);
  assert.ok(m && m.legal, name + " を使える");
  b.win.applyMove(b.S, m); b.drain();
};
const names = (list) => Array.from(list, (c) => c.name).sort();
const ITEMS = ["ハイパーボール", "ポケモンいれかえ", "なかよしポフィン"];

test("ビワ（人が使う）: 相手の手札のグッズだけが候補で、1枚以上2枚まで選んでトラッシュする", () => {
  const b = board(["イシズマイ"], ["イシズマイ"], { hand: { you: ["ビワ"], cpu: [...ITEMS, "ボスの指令", "基本草エネルギー"] } });
  play(b, "you", "ビワ");
  const p = b.S.pending;
  assert.equal(p.responder, "you");
  assert.deepEqual(Array.from(p.candidates, (c) => c.value.name).sort(), ITEMS.slice().sort());
  assert.equal(p.min, 1, "グッズがあれば0枚は選べない");
  assert.equal(p.max, 2);
  b.win.applyMove(b.S, { type: "resolvePending", player: "you", selection: [p.candidates[0].value, p.candidates[1].value] }); b.drain();
  assert.equal(b.S.cpu.hand.length, 3);
  assert.equal(b.S.cpu.trash.filter((c) => ITEMS.includes(c.name)).length, 2);
  assert.ok(b.S.you.trash.some((c) => c.name === "ビワ"));
});

test("ビワ: 相手の手札にグッズが無ければ、何もトラッシュせずに使い終わる", () => {
  const b = board(["イシズマイ"], ["イシズマイ"], { hand: { you: ["ビワ"], cpu: ["ボスの指令", "基本草エネルギー"] } });
  play(b, "you", "ビワ");
  assert.equal(b.S.pending, null);
  assert.deepEqual(names(b.S.cpu.hand), ["ボスの指令", "基本草エネルギー"].sort());
  assert.ok(b.S.you.trash.some((c) => c.name === "ビワ"));
});

test("ビワ（CPUが使う）: 相手のグッズを2枚トラッシュする。1枚しかなければ1枚", () => {
  const b = board(["イシズマイ"], ["イシズマイ"], { turn: "cpu", hand: { cpu: ["ビワ"], you: [...ITEMS, "ボスの指令"] } });
  play(b, "cpu", "ビワ");
  assert.equal(b.S.pending, null);
  assert.equal(b.S.you.trash.filter((c) => ITEMS.includes(c.name)).length, 2);
  assert.deepEqual(b.S.you.hand.filter((c) => !ITEMS.includes(c.name)).map((c) => c.name), ["ボスの指令"]);
  const b1 = board(["イシズマイ"], ["イシズマイ"], { turn: "cpu", hand: { cpu: ["ビワ"], you: ["ポケモンいれかえ", "ボスの指令"] } });
  play(b1, "cpu", "ビワ");
  assert.deepEqual(names(b1.S.you.hand), ["ボスの指令"]);
});

test("クセロシキのたくらみ（人が使う）: 相手（CPU）が自分の手札から選び、3枚になるようにトラッシュする。選択画面は出ない", () => {
  const hand = ["ボスの指令", "基本草エネルギー", "基本草エネルギー", "基本草エネルギー", "ポケモンいれかえ", "イシズマイ"];
  const b = board(["イシズマイ"], ["イシズマイ"], { hand: { you: ["クセロシキのたくらみ"], cpu: hand } });
  play(b, "you", "クセロシキのたくらみ");
  assert.equal(b.S.pending, null);
  assert.equal(b.S.cpu.hand.length, 3);
  assert.equal(b.S.cpu.trash.length, 3);
  assert.deepEqual([...names(b.S.cpu.hand), ...names(b.S.cpu.trash)].sort(), hand.slice().sort());
  // 3枚以下なら何もしない
  const b2 = board(["イシズマイ"], ["イシズマイ"], { hand: { you: ["クセロシキのたくらみ"], cpu: ["ボスの指令", "イシズマイ"] } });
  play(b2, "you", "クセロシキのたくらみ");
  assert.equal(b2.S.pending, null);
  assert.equal(b2.S.cpu.hand.length, 2);
});

test("クセロシキのたくらみ（CPUが使う）: 人に、自分の手札から2枚ちょうど選ぶ画面が出て、選んだ物がトラッシュされる", () => {
  const b = board(["イシズマイ"], ["イシズマイ"], { turn: "cpu", hand: { cpu: ["クセロシキのたくらみ"], you: ["ボスの指令", "基本草エネルギー", "ポケモンいれかえ", "イシズマイ", "なかよしポフィン"] } });
  play(b, "cpu", "クセロシキのたくらみ");
  const p = b.S.pending;
  assert.equal(p.responder, "you");
  assert.equal(p.min, 2); assert.equal(p.max, 2);
  assert.equal(p.candidates.length, 5);
  const pick = [p.candidates[0].value, p.candidates[4].value];
  b.win.applyMove(b.S, { type: "resolvePending", player: "you", selection: pick }); b.drain();
  assert.equal(b.S.you.hand.length, 3);
  assert.deepEqual(names(b.S.you.trash), names(pick));
});

test("クセロシキのたくらみ（CPUが選ぶ側）: 有用度の低い手札からトラッシュする（ハイパーボールのコストと同じ点数）", () => {
  const b = board(["イシズマイ"], ["イシズマイ"], { hand: { you: ["クセロシキのたくらみ"], cpu: ["基本草エネルギー", "基本草エネルギー", "基本草エネルギー", "基本草エネルギー", "ボスの指令"] } });
  play(b, "you", "クセロシキのたくらみ");
  assert.ok(b.S.cpu.hand.some((c) => c.name === "ボスの指令"), "ボスの指令は残す");
});

test("検証器: excess と chooser の宣言を受け入れ、間違った使い方を拒む", () => {
  const ok = { schemaVersion: 1, steps: [
    { op: "chooseCards", bind: "t", from: { owner: "opponent", zone: "hand" }, chooser: "opponent",
      count: { kind: "excess", limit: 3, of: { kind: "cardsInZone", side: "opponent", zone: "hand" } }, selectionRequirement: "mandatoryIfCandidates", skipIfNoCandidates: true },
    { op: "discard", cards: "$t" }] };
  assert.deepEqual(validateEffectProgram(ok).errors, []);
  const bad1 = JSON.parse(JSON.stringify(ok)); bad1.steps[0].from.owner = "self";
  assert.ok(validateEffectProgram(bad1).errors.some((e) => e.code === "choose-cards-chooser"));
  const bad2 = JSON.parse(JSON.stringify(ok)); bad2.steps[0].count.limit = -1;
  assert.ok(validateEffectProgram(bad2).errors.some((e) => e.code === "count-limit"));
  const bad3 = JSON.parse(JSON.stringify(ok)); bad3.steps[0].count.of = { kind: "fixed", value: 2 };
  assert.ok(validateEffectProgram(bad3).errors.some((e) => e.code === "count-of"));
});
