// CPUのアドレナブレイン: 自分のダメカンで強くなるワザを持つポケモンから、必要なダメカンを動かさない
// （docs/connect-sharpedo-review-2026-12-16.md の3）
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const MUNKI = { n: "マシマシラ", e: ["dark"] }, SHARK = "メガサメハダーex";
/** CPU（自動）がアドレナブレインを使った後の、自分の場のダメージと、相手に乗ったダメージの合計 */
function use(you) {
  const b = board(you, ["ドラパルトex"], { auto: { you: true } });
  const m = Array.from(b.win.legalMoves(b.S, "you")).find((x) => x.type === "useAbility" && x.cardName === "マシマシラ");
  b.win.executeMove(m); b.drain();
  return [[b.S.you.active, ...b.S.you.bench].map((p) => p.dmg), b.S.cpu.active.dmg];
}
/** CPUの特性の段が選ぶカード（使わなければ null） */
function phase(you) {
  const b = board(you, ["ドラパルトex"], { auto: { you: true } }), view = b.win.projectView(b.S, "you"), legal = Array.from(b.win.legalMoves(view, "you"));
  const m = b.win.CPU_PHASES.ability({ view, legal, playerKey: "you", side: view.you, pol: b.win.cpuPolicyFor("you"), ofType: (t) => legal.filter((x) => x.type === t && x.legal) });
  return m && m.cardName;
}

test("ハングリージョーのダメカンは1個残し、残りだけを動かす", () => {
  assert.deepEqual(use([{ n: SHARK, dmg: 40 }, MUNKI]), [[10, 0], 30]);
  assert.deepEqual(use([{ n: SHARK, dmg: 20 }, MUNKI]), [[10, 0], 10]);
  assert.deepEqual(use([{ n: SHARK, dmg: 100 }, MUNKI]), [[70, 0], 30]);
});

test("動かしてよいダメカンがあるポケモンを、先に選ぶ", () => {
  assert.deepEqual(use([{ n: SHARK, dmg: 20 }, MUNKI, { n: "ドロンチ", dmg: 30 }]), [[20, 0, 0], 30]);
  assert.deepEqual(use([{ n: SHARK, dmg: 10 }, MUNKI, { n: "ドロンチ", dmg: 10 }]), [[10, 0, 0], 10]);
});

test("動かしてよいダメカンが無ければ、使わない", () => {
  assert.equal(phase([{ n: SHARK, dmg: 10 }, MUNKI]), null);
  assert.equal(phase([{ n: SHARK, dmg: 20 }, MUNKI]), "マシマシラ");
  assert.equal(phase([{ n: "Nのレシラム", dmg: 90 }, MUNKI]), null, "数だけダメージが増えるワザは、全部残す");
  assert.equal(phase([{ n: "ジュラルドン", dmg: 90 }, MUNKI]), null);
});

test("ほかのポケモンからの動かし方は変わらない", () => {
  assert.deepEqual(use([{ n: "ドロンチ", dmg: 50 }, MUNKI]), [[20, 0], 30]);
  assert.deepEqual(use([{ n: "ドロンチ", dmg: 20 }, MUNKI]), [[0, 0], 20]);
  assert.equal(phase([{ n: "ドラメシヤ", dmg: 10 }, MUNKI]), "マシマシラ");
});

test("人が使うときは、どのダメカンも選べる", () => {
  const b = board([{ n: SHARK, dmg: 10 }, MUNKI], ["ドラパルトex"]);
  b.win.executeMove(Array.from(b.win.legalMoves(b.S, "you")).find((x) => x.type === "useAbility" && x.cardName === "マシマシラ"));
  assert.equal(b.S.pending.candidates.length, 1);
});
