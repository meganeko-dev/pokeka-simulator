// スタジアムをタップして開くメニュー（表示と、押したときの動き）。
import test from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const DARK = "基本悪エネルギー", GRASS = "基本草エネルギー";
const ME = ["コライドンex", "マクノシタ"];

function screen(stadium, opts = {}, you = ME) {
  const b = board(you, ME, { stadium, ...opts });
  const w = b.win, base = w.document, els = {}, toasts = [];
  for (const id of ["sheetName", "sheetSub", "sheetCmds", "cmdSheet", "sheetScrim"]) {
    els[id] = { textContent: "", innerHTML: "", classList: { add() {}, remove() {} } };
  }
  let buttons = [];
  els.sheetCmds.querySelectorAll = (sel) => {
    const cmd = /data-cmd="(\w+)"/.exec(sel);
    buttons = [...els.sheetCmds.innerHTML.matchAll(/<button[^>]*data-cmd="(\w+)"(?: data-i="(-?\d+)")?/g)]
      .filter((m) => !cmd || m[1] === cmd[1])
      .map((m) => ({ getAttribute: (k) => (k === "data-i" ? m[2] : m[1]), addEventListener(_, fn) { this.click = fn; } }));
    return buttons;
  };
  w.document = new Proxy(base, { get: (t, k) => (k === "getElementById" ? (id) => els[id] || t.getElementById(id) : t[k]) });
  w.toast = (m) => toasts.push(m);
  w.sheetBuilt = true;
  b.S.phase = "自分の番";
  const open = () => { buttons = []; els.sheetCmds.innerHTML = ""; w.openStadiumSheet(); return { name: els.sheetName.textContent, sub: els.sheetSub.textContent, html: els.sheetCmds.innerHTML, buttons }; };
  return { ...b, w, open, toasts };
}

test("ロケット団のファクトリー: 条件を満たす前は押せず、理由が出る", () => {
  const b = screen("ロケット団のファクトリー", { hand: { you: [], cpu: [] } });
  b.S.stadiumOwner = "cpu";
  let s = b.open();
  assert.equal(s.name, "ロケット団のファクトリー");
  assert.match(s.sub, /相手が出した/);
  assert.equal(s.buttons.length, 0);
  assert.match(s.html, /条件を満たしていません/);
  assert.equal(b.w.stadiumActionReady(), false);
});

test("プリズムタワー: ボタンを押すと効果が始まり、使った後は押せない", () => {
  const b = screen("プリズムタワー", { hand: { you: Array(4).fill(GRASS), cpu: [] } });
  assert.equal(b.w.stadiumActionReady(), true);
  const s = b.open();
  assert.equal(s.buttons.length, 1);
  assert.match(s.html, /効果を使う/);
  s.buttons[0].click();
  assert.equal(b.w.sheetOpen, false);
  assert.ok(b.S.pending); // トラッシュする2枚を選ぶ
  b.w.applyMove(b.S, { type: "resolvePending", player: "you", selection: b.S.pending.candidates.slice(0, 2).map((c) => c.value) });
  assert.equal(b.S.you.hand.length, 3);
  assert.equal(b.w.stadiumActionReady(), false);
  assert.equal(b.open().buttons.length, 0);
});

test("バトルポケモンのメニューには、スタジアムの効果を出さない", () => {
  const b = screen("プリズムタワー", { hand: { you: Array(4).fill(DARK), cpu: [] } });
  b.w.boardSel = { zone: "active", idx: 0 };
  b.w.openCmdSheet();
  const html = b.w.document.getElementById("sheetCmds").innerHTML;
  assert.match(html, /にげる/);
  assert.doesNotMatch(html, /スタジアム|プリズムタワー/);
});

test("なみのりビーチ: 入れ替え先のベンチを選ぶ行が出て、押すと入れ替わる", () => {
  const b = screen("なみのりビーチ", {}, ["オーガポン いどのめんex", "オーガポン いどのめんex", "マクノシタ"]);
  const target = b.S.you.bench[0];
  const s = b.open();
  assert.equal(s.buttons.length, 1); // 水ポケモンのベンチだけ
  s.buttons[0].click();
  assert.equal(b.S.you.active, target);
  assert.equal(b.open().buttons.length, 0);
});

test("タップで使う効果がないスタジアムは説明だけを出す。相手の番と選択待ちでは開かない", () => {
  const b = screen("ゼロの大空洞");
  const s = b.open();
  assert.equal(s.buttons.length, 0);
  assert.match(s.html, /タップして使う効果はありません/);
  b.w.closeCmdSheet();
  b.S.phase = "相手の番";
  b.w.openStadiumSheet();
  assert.equal(b.w.sheetOpen, false);
  assert.equal(b.toasts.length, 1);
  b.S.phase = "自分の番";
  b.S.pending = { kind: "x" };
  b.w.openStadiumSheet();
  assert.equal(b.w.sheetOpen, false);
});
