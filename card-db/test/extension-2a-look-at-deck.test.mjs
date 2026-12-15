// エンジン拡張 第2弾 2a: 山札の上から見て選ぶ（lookAtDeck）。
// 山札・手札・トラッシュ・場のエネルギーの合計枚数が変わらないこと、残りの行き先、選べないカードの扱い。
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";
import { validateEffectProgram } from "../src/validator.mjs";

const SUPPORTER = { category: "trainer", subCategory: "サポート" };
const look = (pick, remainder, extra = {}) => ({ schemaVersion: 1, steps: [
  { op: "lookAtDeck", count: { kind: "fixed", value: 4 }, pick, remainder, selectionRequirement: "mandatoryIfCandidates", skipIfNoCandidates: false, ...extra }] });
// 山札は配列の末尾が上。上から ドロンチ・ハイダイ・基本炎エネルギー・ジャッジマン、その下に基本草エネルギー5枚
const DECK = [...Array(5).fill("基本草エネルギー"), "ジャッジマン", "基本炎エネルギー", "ハイダイ", "ドロンチ"];
const TOP = DECK.slice(-4).sort();
const names = (a) => Array.from(a, (c) => c.name);

function run(program, { deck = DECK, auto = false, choose } = {}) {
  assert.deepEqual(validateEffectProgram(program).errors, []);
  const b = board(["メガガルーラex", "ドロンチ"], ["ドロンチ"], { deck: { you: deck }, auto: { you: auto } });
  const you = b.S.you, total = () => you.deck.length + you.hand.length + you.trash.length + [you.active, ...you.bench].reduce((n, p) => n + p.energies.length, 0);
  const before = total();
  b.win.catalogRunProgram({ actorKey: "you", actionId: "test#a1", actionName: "テスト", sourcePoke: you.active }, program.steps, () => {});
  const pending = b.S.pending;
  let seen = null;
  if (pending) {
    seen = Array.from(pending.candidates, (c) => ({ name: c.label, disabled: !!c.disabled }));
    const picks = (choose || []).map((n) => pending.candidates.find((c) => c.label === n).value);
    b.win.completePending(picks);
  }
  b.drain();
  assert.equal(total(), before, "枚数の合計");
  return { b, you, seen, pending };
}

test("見たカードはすべて画面に出て、条件に合わないカードは選べない", () => {
  const r = run(look({ count: { kind: "upTo", value: 1 }, filter: SUPPORTER, to: "hand", reveal: true }, "shuffleIn"), { choose: ["ハイダイ"] });
  assert.deepEqual(r.seen.map((c) => c.name).sort(), TOP);
  assert.deepEqual(r.seen.filter((c) => !c.disabled).map((c) => c.name).sort(), ["ジャッジマン", "ハイダイ"].sort());
  assert.equal(r.pending.min, 0);
  assert.deepEqual(names(r.you.hand), ["ハイダイ"]);
  assert.ok(r.b.log().some((l) => l.includes("手札に加えた：ハイダイ")), "見せたカードの名前が全員のログに出る");
});

test("条件に合わないカードを渡しても、手札に加わらない", () => {
  const r = run(look({ count: { kind: "upTo", value: 1 }, filter: SUPPORTER, to: "hand" }, "deckBottom"), { choose: ["ドロンチ"] });
  assert.equal(r.you.hand.length, 0);
});

test("選ばない・合うカードが無いときも、残りの処理をする", () => {
  for (const [filter, label] of [[SUPPORTER, "選ばない"], [{ category: "pokemon", isPokemonEx: true }, "合うカードが無い"]]) {
    const r = run(look({ count: { kind: "upTo", value: 1 }, filter, to: "hand" }, "discard"));
    assert.ok(r.pending, label + ": 見たカードを確かめる画面が出る");
    assert.deepEqual(names(r.you.trash).sort(), TOP, label);
    assert.equal(r.you.deck.length, 5, label);
  }
});

test("shuffleToBottom: 残りだけが山札の下に入る", () => {
  const r = run(look({ count: { kind: "fixed", value: 1 }, to: "hand" }, "shuffleToBottom"), { choose: ["ドロンチ"] });
  assert.deepEqual(names(r.you.deck.slice(0, 3)).sort(), ["ジャッジマン", "ハイダイ", "基本炎エネルギー"].sort());
  assert.deepEqual(names(r.you.deck.slice(3)), Array(5).fill("基本草エネルギー"));
});

test("shuffleIn: 山札全体を切る（残りが上に残ったままにならない）", () => {
  const deck = [...Array(30).fill("基本草エネルギー"), "ジャッジマン", "基本炎エネルギー", "ハイダイ", "ドロンチ"];
  const r = run(look({ count: { kind: "upTo", value: 1 }, to: "hand" }, "shuffleIn"), { deck });
  assert.notDeepEqual(names(r.you.deck), deck);
  assert.deepEqual(names(r.you.deck).sort(), deck.slice().sort());
});

test("bind だけなら山札に置いたまま束縛し、続く手順でつけられる", () => {
  const p = look({ count: { kind: "upTo", value: 1 }, filter: { category: "energy", subCategory: "基本エネルギー" }, bind: "picked" }, "shuffleToBottom");
  p.steps.push({ op: "forEach", items: "$picked", bind: "e", steps: [{ op: "attachEnergy", cards: ["$e"], toPokemon: "$self" }] });
  const r = run(p, { choose: ["基本炎エネルギー"] });
  assert.deepEqual(names(r.you.active.energies), ["基本炎エネルギー"]);
  assert.equal(r.you.deck.length, 8);
  assert.deepEqual(names(r.you.deck.slice(3)), Array(5).fill("基本草エネルギー"));
});

test("min: 「3枚まで。0枚は選べない」", () => {
  const r = run(look({ count: { kind: "upTo", value: 3 }, min: 1, to: "hand" }, "shuffleIn"), { choose: ["ドロンチ", "ハイダイ"] });
  assert.equal(r.pending.min, 1);
  assert.equal(r.pending.max, 3);
  assert.equal(r.you.hand.length, 2);
});

test("山札が足りない・無いとき", () => {
  const two = run(look({ count: { kind: "fixed", value: 2 }, to: "hand" }, "discard"), { deck: ["ドロンチ", "ハイダイ"], choose: ["ドロンチ", "ハイダイ"] });
  assert.equal(two.you.hand.length, 2);
  const one = run(look({ count: { kind: "fixed", value: 2 }, to: "hand" }, "discard"), { deck: ["ドロンチ"], choose: ["ドロンチ"] });
  assert.equal(one.pending.min, 1);
  assert.equal(run(look({ count: { kind: "fixed", value: 2 }, to: "hand" }, "discard"), { deck: [] }).pending, null);
});

test("自動側も条件に合うカードだけを選ぶ。山札が2枚以下になるなら、選ばなくてよいカードは取らない", () => {
  const r = run(look({ count: { kind: "any" }, filter: SUPPORTER, to: "hand", reveal: true }, "shuffleIn"), { auto: true });
  assert.deepEqual(names(r.you.hand).sort(), ["ジャッジマン", "ハイダイ"].sort());
  const thin = run(look({ count: { kind: "any" }, filter: SUPPORTER, to: "hand" }, "shuffleIn"), { auto: true, deck: ["ジャッジマン", "ハイダイ"] });
  assert.equal(thin.you.hand.length, 0);
});

test("検証器: pick の書き間違いをエラーにする", () => {
  for (const [pick, rem] of [
    [{ count: { kind: "fixed", value: 1 } }, "shuffleIn"], [{ count: { kind: "fixed", value: 1 }, to: "bench" }, "shuffleIn"],
    [{ count: { kind: "fixed", value: 1 }, to: "hand", filter: { noSuchKey: 1 } }, "shuffleIn"], [{ count: { kind: "upTo", value: 3 }, min: 0, to: "hand" }, "shuffleIn"],
    [{ count: { kind: "fixed", value: 1 }, to: "hand", revael: true }, "shuffleIn"], [{ count: { kind: "fixed", value: 1 }, to: "hand" }, "trash"],
  ]) assert.equal(validateEffectProgram(look(pick, rem)).ok, false, JSON.stringify(pick) + rem);
});
