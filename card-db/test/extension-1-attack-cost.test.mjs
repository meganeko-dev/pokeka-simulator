// エンジン拡張 第1弾「ワザのコストを変える効果」（docs/engine-extension-1-design-2026-12-16.md 第1節）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateContinuousEffect } from "../src/validator.mjs";
import { board } from "./helpers/extension-catalog.mjs";

const root = new URL("../../", import.meta.url);
const BEAR = "ガチグマ アカツキex", K = "メガガルーラex", MINE = "夜の鉱山", TOWER = "ロケット団の監視塔", DRAGA = "ドラパルトex";
const cost = (b, n, p = b.S.you.active, k = "you") => Array.from(b.win.catalogAttackCost(b.S, k, p, b.attackOf(p, n)));
const canAttack = (b, n) => Array.from(b.win.legalMoves(b.S, "you")).some((m) => m.type === "attack" && m.attackName === n && m.legal);
const fill = (n) => Array(n).fill("colorless");
const E = (k, t = "psychic") => Array(k).fill(t);

test("ろうれんのわざ: 相手がとったサイドの枚数ぶん、無色が減る。0個未満にはならない", () => {
  const at = (cpu) => cost(board([BEAR], [K], { prizes: { you: 6, cpu } }), "ブラッドムーン");
  assert.deepEqual(at(6), fill(5));
  assert.deepEqual(at(4), fill(3));
  assert.deepEqual(at(1), []);
  assert.deepEqual(cost(board([BEAR], [K], { prizes: { you: 1, cpu: 6 } }), "ブラッドムーン"), fill(5), "自分がとったサイドは関係ない");
});

test("アンチプラズマ: 相手のトラッシュに「アクロマ」があるときだけ、トライフロストが無1個になる", () => {
  const at = (trash) => cost(board(["キュレム"], [K], { trash }), "トライフロスト");
  assert.deepEqual(at({}), ["water", "water", "metal", "metal", "colorless"]);
  assert.deepEqual(at({ cpu: ["アクロマの執念"] }), ["colorless"]);
  assert.deepEqual(at({ you: ["アクロマの執念"] }), ["water", "water", "metal", "metal", "colorless"], "自分のトラッシュ");
});

test("夜の鉱山: おたがいの場のテラスタルだけ、無1個ぶん多くなる", () => {
  const b = board([DRAGA, "ドロンチ"], [DRAGA], { stadium: MINE }), off = board([DRAGA], [DRAGA]);
  const base = cost(off, "ファントムダイブ");
  assert.deepEqual(cost(b, "ファントムダイブ"), [...base, "colorless"]);
  assert.deepEqual(cost(b, "ファントムダイブ", b.S.cpu.active, "cpu"), [...base, "colorless"], "相手の場");
  const d = b.S.you.bench[0], n = b.win.pk("ドロンチ").attacks[0];
  assert.deepEqual(Array.from(b.win.catalogAttackCost(b.S, "you", d, n)), Array.from(n.cost), "テラスタルでない");
});

test("特性がなくなったら、コストは印刷どおりに戻る（監視塔でガチグマ ex）", () => {
  assert.deepEqual(cost(board([BEAR], [K], { prizes: { you: 6, cpu: 2 }, stadium: TOWER }), "ブラッドムーン"), fill(5));
});

test("使えるワザの一覧・宣言・CPU の不足数が、同じ実効コストを使う", () => {
  for (const [cpu, e, ok] of [[3, 2, true], [3, 1, false], [6, 4, false], [6, 5, true], [1, 0, true]]) {
    const b = board([{ n: BEAR, e: E(e) }], [K], { prizes: { you: 6, cpu } }), a = b.attackOf(b.S.you.active, "ブラッドムーン"), m = `残り${cpu}・エネ${e}`;
    assert.equal(canAttack(b, "ブラッドムーン"), ok, "legalMoves " + m);
    assert.equal(b.win.energySufficient(b.S.you.active, a, b.S, "you"), ok, "energySufficient " + m);
    const v = b.win.projectView(b.S, "you");
    assert.equal(b.win.cpuDeficit(v.you.active, v, "you").deficit === 0, ok, "cpuDeficit " + m);
  }
  const c = (stadium) => canAttack(board([{ n: DRAGA, e: ["fire", "psychic"] }], [K], { stadium }), "ファントムダイブ");
  assert.equal(c(null), true);
  assert.equal(c(MINE), false, "夜の鉱山では1個足りない");
});

test("「コストより2個以上多い」は実効コストで数える", () => {
  const b = board([BEAR], [K], { prizes: { you: 6, cpu: 3 } }), p = b.S.you.active, a = b.attackOf(p, "ブラッドムーン");
  const hold = (n) => { p.energies = E(n).map(() => b.win.makeAttachedEnergy({ name: "基本超エネルギー", kind: "energy" })); return b.win.catalogFormulaConditionHolds(b.S, "you", { kind: "attachedEnergy", who: "source", overAttackCost: 2 }, p, a); };
  assert.equal(hold(3), false);
  assert.equal(hold(4), true);
});

test("コストが変わらないときは、印刷されたコストの配列をそのまま返す", () => {
  const b = board([DRAGA], [K]), a = b.attackOf(b.S.you.active, "ファントムダイブ");
  assert.equal(b.win.catalogAttackCost(b.S, "you", b.S.you.active, a), a.cost);
});

test("印刷されたコスト（.cost）を直接読むのは、決めた場所だけ", () => {
  const allowed = {
    "index.html": [/var cost=\(a\.cost\|\|\[\]\)\.map/, /印刷されたコスト atk\.cost を直接/, /catalogAttackCost\(state,sideKey,p,atk\):\(atk\.cost\|\|\[\]\)/],
    "js/catalog-engine.js": [/var printed=\(atk&&atk\.cost\)/],
    "js/cpu-lookahead.js": [], "js/cpu-policy.js": [],
  };
  for (const [f, ok] of Object.entries(allowed)) {
    const bad = fs.readFileSync(new URL(f, root), "utf8").split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => /\.cost\b/.test(l) && !ok.some((r) => r.test(l)));
    assert.deepEqual(bad, [], f);
  }
});

test("cpuDeficit・energySufficient の呼び出しは、必ず盤面と側を渡す（渡し忘れると印刷のコストに戻る）", () => {
  for (const f of ["index.html", "js/catalog-engine.js", "js/cpu-lookahead.js", "js/cpu-policy.js"]) {
    const src = fs.readFileSync(new URL(f, root), "utf8");
    for (const m of src.matchAll(/\b(cpuDeficit|energySufficient)\(/g)) {
      let d = 1, i = m.index + m[0].length, commas = 0;
      for (; d; i++) { const c = src[i]; if ("([{".includes(c)) d++; else if (")]}".includes(c)) d--; else if (c === "," && d === 1) commas++; }
      assert.equal(commas, m[1] === "cpuDeficit" ? 2 : 3, `${f}: ${src.slice(m.index, i)}`);
    }
  }
});

test("検証器: attackCost の書き間違いを通さない", () => {
  const ok = (operation, value) => validateContinuousEffect({ kind: "modifier", appliesTo: "$self", modify: { field: "attackCost", operation, value }, duration: "whileSourceInPlay" }).ok;
  assert.equal(ok("add", { energyTypes: ["colorless"] }), true);
  assert.equal(ok("add", {}), false);
  assert.equal(ok("set", { attackName: "", energyTypes: ["colorless"] }), false);
  assert.equal(ok("multiply", { energyTypes: ["colorless"] }), false);
  assert.equal(ok("reduce", { energyType: "colorless", count: { kind: "prizesTaken", side: "opponent" } }), true);
  assert.equal(ok("reduce", { energyType: "colorless", count: { kind: "prizesTaken" } }), false);
  assert.equal(ok("reduce", { count: { kind: "fixed", value: 1 } }), false);
});
