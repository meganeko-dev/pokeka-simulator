// エンジン拡張 第1弾「count: all」と、付着カードの filter（docs/engine-extension-1-design-2026-12-16.md 第4節）
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const K = "メガガルーラex";
const names = (cards) => Array.from(cards, (c) => c.name).sort();
/** side のバトルポケモンのワザを、実際の宣言の経路で使う */
function use(b, n, side = "you") {
  const p = b.S[side].active, i = b.win.pk(p.name).attacks.findIndex((a) => a.n === n);
  const t0 = b.S[side].trash.length;
  (side === "you" ? b.win.execAttack : b.win.execCpuAttack)(i);
  b.drain();
  return { p, trashed: names(b.S[side].trash.slice(t0)) };
}

test("リューノバスター・アメジストレイジ: ダメージを与え、エネルギーをすべてトラッシュする。どうぐは残り、選択画面は出ない", () => {
  for (const [n, atk, e, d] of [["シロナのガブリアスex", "リューノバスター", ["fighting", "fighting", "water"], 260], ["ソウブレイズex", "アメジストレイジ", ["fire", "psychic", "metal"], 280]]) {
    const b = board([{ n, e, tool: "ふうせん" }, { n: K, e: ["fire"] }], ["ドラパルトex"]);
    const r = use(b, atk);
    assert.equal(b.S.cpu.active.dmg, d, atk);
    assert.equal(b.S.pending, null, atk + " で選択待ちにならない");
    assert.equal(r.p.energies.length, 0, atk);
    assert.equal(r.trashed.length, e.length, atk);
    assert.equal(r.p.tool.name, "ふうせん", "どうぐは残る");
    assert.equal(b.S.you.bench[0].energies.length, 1, "ほかのポケモンのエネルギーは残る");
  }
});

test("トライフロスト（CPU）: 全エネルギーをトラッシュし、相手の3匹に110ずつ。ベンチは弱点を計算しない", () => {
  const b = board(["メガサメハダーex", "ドラパルトex", K], [{ n: "キュレム", e: ["water", "water", "metal", "metal", "fire"] }], { turn: "cpu" });
  const all = [b.S.you.active, ...b.S.you.bench];
  const r = use(b, "トライフロスト", "cpu");
  assert.equal(r.trashed.length, 5);
  assert.deepEqual(all.map((p) => p.dmg), [110, 0, 110], "ベンチのドラパルトex はテラスタルなので受けない");
});

test("トライフロスト: 相手が3匹より少なければ、いるぶんだけに与える", () => {
  const b = board([K], [{ n: "キュレム", e: ["water", "water", "metal", "metal", "fire"] }], { turn: "cpu" });
  use(b, "トライフロスト", "cpu");
  assert.equal(b.S.you.active.dmg, 110);
});

test("ひだるまキャノン（CPU）: バトル場に90、ベンチ1匹にも90", () => {
  const b = board(["ドラパルトex", K], [{ n: "Nのヒヒダルマ", e: ["fire", "fire", "fire"] }], { turn: "cpu" });
  const [a, c] = [b.S.you.active, b.S.you.bench[0]];
  const r = use(b, "ひだるまキャノン", "cpu");
  assert.deepEqual([a.dmg, c.dmg, r.trashed.length], [90, 90, 3]);
});

test("ソニックリッパー: 山札にもどるのはエネルギーだけ。どうぐは残る", () => {
  const b = board([K], [{ n: "メガエアームドex", e: ["metal", "metal", "fire"], tool: "ふうせん" }], { turn: "cpu" });
  const p = b.S.cpu.active;
  use(b, "ソニックリッパー", "cpu");
  assert.equal(p.energies.length, 0);
  assert.equal(p.tool && p.tool.name, "ふうせん");
  assert.deepEqual(names(b.S.cpu.deck).filter((n) => n !== "基本草エネルギー"), ["基本炎エネルギー", "基本鋼エネルギー", "基本鋼エネルギー"]);
  assert.equal(b.S.you.active.dmg, 220);
});
