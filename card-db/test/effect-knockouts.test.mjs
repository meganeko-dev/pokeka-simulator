// ワザ以外の効果（特性・トレーナーズ・スタジアム）でHPが0になったポケモンは、その場できぜつする
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const M = { n: "マシマシラ", e: ["dark"] };
/** player がアドレナブレインを使い、自分の from 番目から相手の to 番目へ3個のせ替える（0＝バトル場） */
function brain(b, player, from = 0, to = 0) {
  const m = Array.from(b.win.legalMoves(b.S, player)).find((x) => x.type === "useAbility" && x.cardName === "マシマシラ" && x.legal);
  assert.equal(b.win.applyMove(b.S, m).ok, true);
  b.drain();
  const picks = [from, to, 3];
  for (let i = 0; i < 3 && player === "you" && b.S.pending; i++) {
    const c = Array.from(b.S.pending.candidates).filter((x) => x.value !== "__decline__");
    b.win.completePending([c[picks[i]].value]);
    b.drain();
  }
}
/** 残りの選択待ち（サイド・繰り上げ）を先頭から選んで進め、種類を返す */
function settle(b) {
  const kinds = [];
  for (let i = 0; i < 8 && b.S.pending; i++) {
    const p = b.S.pending; kinds.push(p.kind);
    b.win.completePending(Array.from(p.candidates).slice(0, p.max).map((c) => c.value));
    b.drain();
  }
  return kinds;
}
const cpuSide = [{ n: "ドラメシヤ", dmg: 40 }, "ドロンチ"];

test("アドレナブレイン（人）: 相手のバトルポケモンがその場できぜつし、サイドを取り、繰り上がり、番は続く", () => {
  const b = board([{ n: "ドロンチ", dmg: 30 }, M], cpuSide);
  brain(b, "you");
  assert.deepEqual(settle(b), ["prize"]);
  assert.equal(b.S.cpu.active.name, "ドロンチ");
  assert.equal(b.S.you.prizes.length, 5);
  assert.ok(Array.from(b.S.cpu.trash).some((c) => c.name === "ドラメシヤ"));
  assert.equal(b.S.phase, "自分の番");
  assert.equal(b.S.turnActions.attacked, undefined);
  assert.ok(Array.from(b.win.legalMoves(b.S, "you")).some((m) => m.type === "endTurn" && m.legal));
});

test("アドレナブレイン（人）: ベンチのポケモンexなら、サイドを2枚取る", () => {
  const b = board([{ n: "ドロンチ", dmg: 30 }, M], ["ドロンチ", { n: "ラティアスex", dmg: 180 }]);
  brain(b, "you", 0, 1);
  settle(b);
  assert.equal(b.S.cpu.bench.length, 0);
  assert.equal(b.S.you.prizes.length, 4);
});

test("アドレナブレイン（人）: HPが残れば何も起きない", () => {
  const b = board([{ n: "ドロンチ", dmg: 30 }, M], [{ n: "ドラメシヤ", dmg: 30 }, "ドロンチ"]);
  brain(b, "you");
  assert.equal(b.S.pending, null);
  assert.equal(b.S.cpu.active.dmg, 60);
  assert.equal(b.S.you.prizes.length, 6);
});

test("アドレナブレイン: 最後のサイドを取ったら、その場で勝つ。ベンチがいない相手をきぜつさせても勝つ", () => {
  const a = board([{ n: "ドロンチ", dmg: 30 }, M], cpuSide, { prizes: { you: 1, cpu: 6 } });
  brain(a, "you"); settle(a);
  assert.equal(a.S.over, true);
  const b = board([{ n: "ドロンチ", dmg: 30 }, M], [cpuSide[0]]);
  brain(b, "you"); settle(b);
  assert.equal(b.S.over, true);
});

test("アドレナブレイン（CPU）: 自分のバトルポケモンがきぜつすると、人に繰り上げの選択が出る。前の相手の番のきぜつとして記録する", () => {
  const b = board([{ n: "ドラメシヤ", dmg: 40 }, "ドロンチ"], [{ n: "ドロンチ", dmg: 30 }, M], { turn: "cpu" });
  brain(b, "cpu");
  assert.deepEqual(settle(b), ["promote"]);
  assert.equal(b.S.you.active.name, "ドロンチ");
  assert.equal(b.S.cpu.prizes.length, 5);
  assert.equal(b.S.phase, "相手の番", "CPU の番は続く");
  assert.equal(b.S.you.koDuringOpponentTurnAtOwnTurns, b.S.you.ownTurns);
  assert.equal(b.S.you.koByAttackDamageDuringOpponentTurnAtOwnTurns, undefined, "ワザのダメージによるきぜつではない");
});

test("グラビティーマウンテン: 最大HPが下がってダメージ以下になった2進化ポケモンは、その場できぜつする", () => {
  for (const [dmg, prizes] of [[290, 4], [280, 6]]) {
    const b = board(["ドロンチ"], ["ドロンチ", { n: "ドラパルトex", dmg }], { hand: { you: ["グラビティーマウンテン"] } });
    const m = Array.from(b.win.legalMoves(b.S, "you")).find((x) => x.cardName === "グラビティーマウンテン" && x.legal);
    assert.equal(b.win.applyMove(b.S, m).ok, true);
    b.drain(); settle(b);
    assert.equal(b.S.you.prizes.length, prizes, "ダメージ " + dmg);
    assert.equal(b.S.phase, "自分の番");
  }
});
