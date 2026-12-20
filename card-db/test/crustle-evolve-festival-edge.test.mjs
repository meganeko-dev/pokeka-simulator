// ローカルLLM作成（2026-12-20）+ Muse修正2点: どうぐ名（ロケット団のラムダ→ヒーローマント）、
// お祭り会場テストで自分のバトルポケモンにエネルギーを付け忘れていた点。
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const idx = (b, key, n) => b.win.pk(b.S[key].active.name).attacks.findIndex((a) => a.n === n);
const count = (list, name) => Array.from(list).filter((c) => c.name === name).length;

test("かくせい（2枚の進化先）: 両方が候補になり、選ぶと1枚だけ山札から減って進化する", () => {
  const b = board([{ n: "イシズマイ", e: ["grass"], dmg: 20 }, "イシズマイ"], [{ n: "イシズマイ" }],
    { deck: { you: ["イワパレス", "イワパレス", ...Array(18).fill("基本草エネルギー")], cpu: Array(20).fill("ボスの指令") } });
  b.win.applyMove(b.S, { type: "attack", player: "you", attackIndex: idx(b, "you", "かくせい") });
  b.drain();
  const p = b.S.pending;
  assert.ok(p);
  assert.deepEqual(Array.from(p.candidates, (c) => c.value.name), ["イワパレス", "イワパレス"]);
  b.win.applyMove(b.S, { type: "resolvePending", player: "you", selection: [p.candidates[0].value] }); b.drain();
  assert.equal(b.S.you.active.name, "イワパレス");
  assert.equal(count(b.S.you.deck, "イワパレス"), 1);
  assert.equal(b.S.you.bench[0].name, "イシズマイ", "ベンチのイシズマイは進化しない");
});

test("かくせい（どうぐ引き継ぎ）: ついているポケモンのどうぐも引き継ぐ", () => {
  const b = board([{ n: "イシズマイ", e: ["grass"], tool: "ヒーローマント" }], [{ n: "イシズマイ" }],
    { deck: { you: ["イワパレス", ...Array(19).fill("基本草エネルギー")], cpu: Array(20).fill("ボスの指令") } });
  b.win.applyMove(b.S, { type: "attack", player: "you", attackIndex: idx(b, "you", "かくせい") });
  b.drain();
  const p = b.S.pending;
  assert.ok(p);
  b.win.applyMove(b.S, { type: "resolvePending", player: "you", selection: [p.candidates[0].value] }); b.drain();
  assert.equal(b.S.you.active.name, "イワパレス");
  assert.equal(b.S.you.active.tool.name, "ヒーローマント");
});

test("お祭り会場（上書き後）: 別のスタジアムで上書きされると予防が切れる", () => {
  const b = board([{ n: "イシズマイ", e: ["grass"] }], [{ n: "イシズマイ", e: ["grass"] }],
    { stadium: "お祭り会場", hand: { you: ["エリアゼロの大空洞"] } });
  assert.equal(b.win.applySpecialCondition(b.S.you.active, "asleep", "試験"), false, "お祭り会場の間は特殊状態にならない");
  const m = Array.from(b.win.legalMoves(b.S, "you")).find((x) => x.cardName === "エリアゼロの大空洞");
  assert.ok(m && m.legal, "別のスタジアムを出せる");
  b.win.applyMove(b.S, m); b.drain();
  assert.equal(b.S.stadium, "エリアゼロの大空洞");
  assert.equal(b.win.applySpecialCondition(b.S.you.active, "asleep", "試験"), true, "上書き後は予防が切れる");
});
