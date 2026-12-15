// 分類の表記が「ポケモンのどうぐ」のカードも、「どうぐ」と同じようにポケモンに付けられる
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const K = "メガガルーラex", W = "シロナのパワーウエイト";
const NAMES = ["ブレイブバングル", "マキシマムベルト", "くさりもち", "とくちゅうチョッキ", W];
const moves = (b, n, k = "you") => Array.from(b.win.legalMoves(b.S, k)).filter((m) => m.cardName === n);

test("5枚とも、グッズとして使い捨てにはならず、ポケモンに付けられる", () => {
  for (const n of ["ふうせん", ...NAMES]) {
    const b = board([K, "ドロンチ"], [K], { hand: { you: [n] } });
    const ms = moves(b, n);
    assert.deepEqual(ms.filter((m) => m.legal).map((m) => m.type), ["attachTool", "attachTool"], n);
    assert.equal(b.win.applyMove(b.S, ms.find((m) => m.type === "attachTool" && m.targetZone === "bench")).ok, true, n);
    assert.equal(b.S.you.bench[0].tool.name, n);
    assert.equal(b.S.you.trash.length, 0, n);
  }
});

test("すでにどうぐがついているポケモンには付けられない", () => {
  const b = board([{ n: K, tool: "ふうせん" }], [K], { hand: { you: ["マキシマムベルト"] } });
  assert.equal(moves(b, "マキシマムベルト").some((m) => m.legal), false);
});

test("シロナのパワーウエイト: 最大HP+70は「シロナのポケモン」に付けたときだけ。ヒーローマントは誰でも+100", () => {
  const up = (n, tool) => board([{ n, tool }], [K]).S.you.active.hp - board([n], [K]).S.you.active.hp;
  assert.equal(up("シロナのガブリアスex", W), 70);
  assert.equal(up(K, W), 0);
  assert.equal(up(K, "ヒーローマント"), 100);
});
