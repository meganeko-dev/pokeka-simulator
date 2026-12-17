// 同じ名前で中身が違うカードを識別名で見分ける（docs/same-name-cards-plan-2026-12-18.md）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { identityName, validateCardSeedFile } from "../src/validator.mjs";
import { board } from "./helpers/extension-catalog.mjs";

const seed = () => JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
/** seed のリオルを写して1件足し、その検証のエラーコードを返す */
function codesWith(change) {
  const s = seed(), base = s.definitions.find((d) => d.definitionId === "riolu");
  s.definitions.push({ ...structuredClone(base), definitionId: "test-copy", actions: [], ...change });
  return validateCardSeedFile(s).errors.map((e) => e.code);
}

test("識別名は、variant があれば「名前（variant）」、無ければ名前のまま", () => {
  assert.equal(identityName({ name: "リオル" }), "リオル");
  assert.equal(identityName({ name: "リオル", variant: "TEST-1" }), "リオル（TEST-1）");
});

test("カード検証: 同じ名前を見分けなしで2つ登録すると止まる", () => {
  assert.ok(codesWith({}).includes("definition-name-duplicate"));
  const ok = codesWith({ variant: "TEST-1" });
  assert.ok(!ok.some((c) => /^definition-(name-duplicate|variant)/.test(c)), ok.join());
  assert.ok(codesWith({ variant: "" }).includes("definition-variant"));
  assert.ok(codesWith({ name: "無いカード", variant: "TEST-1" }).includes("definition-variant-base"));
});

test("選択画面: 名前そのものに括弧があるカードを、括弧を外した別のカードと読み違えない", () => {
  const { win } = board(["ドロンチ"], ["ドロンチ"]), read = (label) => win.candidateCardName({ label, value: 0 });
  assert.equal(read("イルカマン（変化）"), "イルカマン（変化）");
  assert.equal(read("自分の イルカマン（変化）"), "イルカマン（変化）");
  assert.equal(read("イルカマン（HP残り 150）"), "イルカマン");
  assert.equal(read("イルカマン（変化）（HP残り 100）"), "イルカマン（変化）");
});

/* ---------- 実際の2種類のリオルで、ルール上の「同じ名前」を確かめる ---------- */
const SVM = "リオル（SVM-064）", M1L = "リオル";
const ENERGY = "基本闘エネルギー";

test("2種類のリオルは、それぞれのHP・にげる・ワザのまま同時に使える", () => {
  const { win, S } = board([SVM, M1L], ["コライドンex"]);
  assert.deepEqual([S.you.active.maxhp, S.you.bench[0].maxhp], [70, 80]);
  assert.deepEqual(Array.from(win.pk(SVM).attacks, (a) => a.n), ["でんこうせっか"]);
  assert.deepEqual(Array.from(win.pk(M1L).attacks, (a) => a.n), ["かそくづき"]);
  assert.equal(win.officialCardName(SVM), "リオル");
  assert.equal(win.officialCardName(M1L), "リオル");
  const images = fs.readFileSync(new URL("../../js/card-images.js", import.meta.url), "utf8");
  assert.match(images, /"リオル（SVM-064）":"[^"]*\/SVM\/046518_/);
  assert.match(images, /"リオル":"[^"]*\/M1L\/047761_/);
});

test("どちらのリオルからも進化でき、ログには実際のリオルの名前が残る", () => {
  for (const base of [SVM, M1L]) for (const evo of ["メガルカリオZex", "メガルカリオex"]) {
    const b = board([base], ["コライドンex"], { hand: { you: [evo], cpu: [] } });
    const mv = b.win.legalMoves(b.S, "you").find((m) => m.type === "evolve");
    assert.ok(mv && mv.legal, `${base}→${evo}: ${mv && mv.reason}`);
    assert.equal(b.win.applyMove(b.S, mv).ok, true);
    assert.equal(b.S.you.active.name, evo);
    assert.deepEqual(Array.from(b.S.you.active.evo), [base]);
  }
});

test("同名4枚までは2種類の合計で数える", () => {
  const { win } = board([SVM], ["コライドンex"]);
  const errors = (a, b) => Array.from(win.validateCounts([
    { name: SVM, kind: "pokemon", count: a }, { name: M1L, kind: "pokemon", count: b }, { name: ENERGY, kind: "energy", count: 60 - a - b }]).errors);
  assert.deepEqual(errors(2, 2), []);
  assert.deepEqual(errors(4, 0), []);
  assert.deepEqual(errors(2, 3), ["「リオル」が 5 枚です（同名は4枚まで、基本エネルギーを除く）"]);
});

test("なかよしポフィン（HP70以下）は、HP70の SVM-064 だけを出せる", () => {
  const P = "なかよしポフィン"; // HP70以下のたねポケモンを山札からベンチに出す
  const b = board(["コライドンex"], ["コライドンex"], { hand: { you: [P], cpu: [] }, deck: { you: [SVM, M1L, "ダンバル"] } });
  b.S.you.hand.splice(0, 1);
  b.win.applyTrainer(P, "you");
  const labels = Array.from(b.S.pending.candidates, (c) => c.label);
  assert.ok(labels.some((l) => l.includes(SVM)), labels.join());
  assert.ok(!labels.some((l) => l === M1L), labels.join());
});

test("テキスト貼り付け: 番号なしのリオルは今までのカードになり、別の版があると注意が出る", () => {
  const { win } = board([SVM], ["コライドンex"]);
  win.editing = { counts: {} };
  assert.match(win.parseTextList("リオル 4").warns.join(), /リオル（SVM-064）/);
  assert.deepEqual(Array.from(win.parseTextList("リオル（SVM-064） 4").warns), []);
  assert.deepEqual(Array.from(win.parseTextList("ダンバル 4").warns), []);
});

test("選択画面: 2種類のリオルを読み分ける", () => {
  const { win } = board([SVM], ["コライドンex"]), read = (label) => win.candidateCardName({ label, value: 0 });
  assert.deepEqual([SVM, `自分の ${SVM}`, `${SVM}（HP残り 70）`, M1L, "リオル（HP残り 80）"].map(read), [SVM, SVM, SVM, M1L, M1L]);
});

test("テキスト貼り付け: 名前の末尾の x を枚数の記号と読み違えない", () => {
  const { win } = board([SVM], ["コライドンex"]);
  for (const [line, name, count] of [["メガルカリオZex 2", "メガルカリオZex", 2], ["メガルカリオZex ×2", "メガルカリオZex", 2], ["メガルカリオZex×2", "メガルカリオZex", 2],
    ["ダンバル x4", "ダンバル", 4], ["ダンバルx4", "ダンバル", 4], ["4 ダンバル", "ダンバル", 4], ["2 メガルカリオZex", "メガルカリオZex", 2]]) {
    win.editing = { counts: {} };
    assert.deepEqual(Array.from(win.parseTextList(line).warns), [], line);
    assert.deepEqual({ ...win.editing.counts }, { [name]: count }, line);
  }
});
