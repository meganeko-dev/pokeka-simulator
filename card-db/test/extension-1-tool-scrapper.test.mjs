// エンジン拡張 第1弾「ツールスクラッパー」（docs/engine-extension-1-design-2026-12-16.md 第5節）
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const T = "ツールスクラッパー", K = "メガガルーラex", CAPE = "ヒーローマント", BAL = "ふうせん";
const move = (b, k) => Array.from(b.win.legalMoves(b.S, k)).find((m) => m.type === "playTrainer" && m.cardName === T);
function play(b, k, picks) {
  const r = b.win.applyMove(b.S, { type: "playTrainer", player: k, handIndex: 0 });
  assert.equal(r.ok, true, JSON.stringify(r));
  b.drain();
  if (picks) {
    const pd = b.S.pending, cands = Array.from(pd.candidates).filter((c) => c.value !== "__decline__");
    const labels = cands.map((c) => c.label);
    b.win.completePending(cands.filter((c) => picks.some((s) => c.label.includes(s))).map((c) => c.value));
    b.drain();
    return { labels, min: pd.min, max: pd.max };
  }
}
const tools = (b, k) => [b.S[k].active, ...b.S[k].bench].map((p) => (p.tool ? p.tool.name : null));

test("どうぐが1枚も無いときは使えない。どちらかの場にあれば使える", () => {
  const legal = (y, c) => move(board(y, c, { hand: { you: [T] } }), "you").legal;
  assert.equal(legal([K], [K]), false);
  assert.equal(legal([{ n: K, e: ["fire"] }], [K]), false, "エネルギーは数えない");
  assert.equal(legal([{ n: K, tool: BAL }], [K]), true);
  assert.equal(legal([K], [K, { n: K, tool: "ブレイブバングル" }]), true, "seed の分類が「ポケモンのどうぐ」のカード");
});

test("人の操作: おたがいの場のどうぐから2枚まで選び、それぞれの持ち主のトラッシュに置く", () => {
  const b = board([{ n: K, tool: BAL, e: ["fire"] }], [{ n: K, tool: CAPE }, { n: K, tool: "ブレイブバングル" }], { hand: { you: [T] } });
  const r = play(b, "you", ["ふうせん", "ヒーローマント"]);
  assert.equal(r.labels.length, 3);
  assert.ok(r.labels.some((l) => l.startsWith("自分の ")) && r.labels.some((l) => l.startsWith("相手の ")), r.labels.join());
  assert.deepEqual([r.min, r.max], [1, 2]); // 「2枚まで」は1枚以上
  assert.deepEqual([tools(b, "you"), tools(b, "cpu")], [[null], [null, "ブレイブバングル"]]);
  const names = (k) => Array.from(b.S[k].trash, (c) => c.name).sort();
  assert.deepEqual(names("you"), [BAL, T].sort());
  assert.deepEqual(names("cpu"), [CAPE]);
  assert.equal(b.S.you.active.energies.length, 1);
});

test("CPU は相手のどうぐだけを外す。相手にどうぐが無ければ使う点数を付けない", () => {
  const b = board([{ n: K, tool: BAL }], [{ n: K, tool: BAL }, K], { hand: { cpu: [T] }, turn: "cpu" });
  const score = (x) => { const v = x.win.projectView(x.S, "cpu"); return x.win.cpuItemScore(v, "cpu", T, x.win.legalMoves(v, "cpu")); };
  assert.ok(score(b) > 0);
  play(b, "cpu");
  assert.deepEqual([tools(b, "you"), tools(b, "cpu")], [[null], [BAL, null]]);
  assert.ok(score(board([K], [{ n: K, tool: BAL }], { hand: { cpu: [T] }, turn: "cpu" })) < 0);
});

test("ヒーローマントを外して最大HPがダメージ以下になったら、その場できぜつし、番は続く（バトル場）", () => {
  const b = board(["ドロンチ"], [{ n: K, tool: CAPE, dmg: 300 }, "ドロンチ"], { hand: { you: [T] } });
  assert.equal(b.S.cpu.active.hp, 400, "マントで+100");
  play(b, "you", [CAPE]);
  for (let i = 0; i < 4 && b.S.pending; i++) { const pd = b.S.pending; b.win.completePending(Array.from(pd.candidates).slice(0, pd.max).map((c) => c.value)); b.drain(); }
  assert.equal(b.S.cpu.active.name, "ドロンチ", "繰り上げ");
  assert.equal(b.S.you.prizes.length, 3, "メガシンカex なのでサイド3枚");
  assert.equal(b.S.phase, "自分の番");
});

test("ヒーローマントを外してきぜつ（ベンチ）。きぜつしなければサイドは取らない", () => {
  const run = (dmg) => { const b = board([K, { n: "ラティアスex", tool: CAPE, dmg }], ["ドロンチ"], { hand: { cpu: [T] }, turn: "cpu" }); play(b, "cpu"); return [b.S.you.bench.length, b.S.cpu.prizes.length]; };
  assert.deepEqual(run(210), [0, 4]);
  assert.deepEqual(run(200), [1, 6]);
});
