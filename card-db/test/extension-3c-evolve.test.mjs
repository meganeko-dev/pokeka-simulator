// エンジン拡張 第3弾 3c: 手札から進化させたときの特性（ふつうの進化、ふしぎなアメ、CPU）。
import test from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const FOE = ["メガガルーラex", "ドロンチ"];
const G = "基本草エネルギー", M = "基本鋼エネルギー", D = "基本悪エネルギー";
const evolve = (b, name, zone = "bench", idx = 0, player = "you") => {
  const i = b.S[player].hand.findIndex((c) => c.name === name);
  const r = b.win.applyMove(b.S, { type: "evolve", player, handIndex: i, target: { zone, idx } }); b.drain();
  assert.ok(r.ok, JSON.stringify(r));
};
const pick = (b, ...labels) => {
  const p = b.S.pending; assert.ok(p, "選択待ちがない");
  const used = new Set();
  const sel = labels.map((l) => { const c = Array.from(p.candidates).find((x) => !used.has(x) && x.label.includes(l)); assert.ok(c, `${l} が無い: ${Array.from(p.candidates, (x) => x.label)}`); used.add(c); return c.value; });
  b.win.applyMove(b.S, { type: "resolvePending", player: p.responder, selection: sel }); b.drain();
};
const en = (p) => Array.from(p.energies, (e) => e.name);

test("ユンゲラー・フーディン: 使うと引く、使わないと引かない", () => {
  for (const [from, to, n] of [["ケーシィ", "ユンゲラー", 2], ["ユンゲラー", "フーディン", 3]]) {
    let b = board(["ドロンチ", from], FOE, { hand: { you: [to] } });
    evolve(b, to); pick(b, "使う"); assert.equal(b.S.you.hand.length, n); assert.equal(b.S.pending, null);
    b = board(["ドロンチ", from], FOE, { hand: { you: [to] } });
    evolve(b, to); pick(b, "使わない"); assert.equal(b.S.you.hand.length, 0); assert.equal(b.S.pending, null);
  }
});

test("ふしぎなアメで進化したときも使える（人と自動側）", () => {
  const b = board(["ドロンチ", "ケーシィ"], FOE, { hand: { you: ["ふしぎなアメ", "フーディン"] } });
  b.win.applyTrainer("ふしぎなアメ", "you"); pick(b, "フーディン"); pick(b, "ケーシィ");
  pick(b, "使う"); assert.equal(b.S.you.bench[0].name, "フーディン");
  assert.equal(b.S.you.deck.length, 17);
  const c = board(["ドロンチ", "ケーシィ"], FOE, { auto: { you: true }, hand: { you: ["ふしぎなアメ", "フーディン"] } });
  c.win.applyTrainer("ふしぎなアメ", "you"); c.drain(); assert.equal(c.S.you.deck.length, 17);
});

test("特性がなくなっている間は聞かない。何も起きないときも聞かない", () => {
  const b = board(["ドロンチ", "マリィのギモー"], FOE, { hand: { you: ["マリィのオーロンゲex"] }, deck: { you: [] } });
  evolve(b, "マリィのオーロンゲex"); assert.equal(b.S.pending, null);
  const c = board(["ドロンチ", "マクノシタ"], ["メガガルーラex"], { hand: { you: ["ハリテヤマ"] } });
  evolve(c, "ハリテヤマ"); assert.equal(c.S.pending, null);
  const d = board(["ドロンチ", "ジュラルドン"], FOE, { hand: { you: ["ブリジュラスex"] }, trash: { you: [G] } });
  evolve(d, "ブリジュラスex"); assert.equal(d.S.pending, null);
});

test("ハリテヤマ: 選んだ相手のベンチポケモンが、バトルポケモンと入れ替わる", () => {
  const b = board(["ドロンチ", "マクノシタ"], ["メガガルーラex", "ドロンチ", "ビクティニ"], { hand: { you: ["ハリテヤマ"] } });
  evolve(b, "ハリテヤマ"); pick(b, "使う"); pick(b, "ビクティニ");
  assert.equal(b.S.cpu.active.name, "ビクティニ"); assert.equal(b.S.pending, null);
});

test("ブリジュラスex: トラッシュの基本鋼を2枚まで、鋼ポケモンへ。分けてもよく、途中でやめられる", () => {
  const mk = () => { const b = board(["ジュラルドン", "ジュラルドン"], FOE, { hand: { you: ["ブリジュラスex"] }, trash: { you: [M, M, M, G] } }); evolve(b, "ブリジュラスex"); pick(b, "使う"); return b; };
  let b = mk(); pick(b, "ジュラルドン"); pick(b, "ブリジュラスex");
  assert.deepEqual([en(b.S.you.active), en(b.S.you.bench[0])], [[M], [M]]); assert.equal(b.S.pending, null); assert.equal(b.S.you.trash.length, 2);
  // 1枚目のつけ先は必ず選ぶ（「2枚まで」は1枚以上）。2枚目は、つけずに終えてよい
  b = mk(); assert.equal(b.S.pending.min, 1); assert.ok(b.S.pending.catalogLabel.includes("1枚目"));
  pick(b); assert.equal(b.S.pending.min, 1); assert.equal(b.S.you.trash.length, 4);
  pick(b, "ブリジュラスex"); assert.equal(b.S.pending.min, 0); pick(b);
  assert.deepEqual([en(b.S.you.active), en(b.S.you.bench[0])], [[], [M]]); assert.equal(b.S.pending, null);
});

test("マリィのオーロンゲex: 山札の基本悪を5枚まで。やめても、無くなっても、山札を切って終わる", () => {
  const mk = (n) => { const b = board(["マリィのベロバー", "マリィのギモー"], FOE, { hand: { you: ["マリィのオーロンゲex"] }, deck: { you: [...Array(n).fill(D), ...Array(10).fill(G)] } }); evolve(b, "マリィのオーロンゲex"); pick(b, "使う"); return b; };
  let b = mk(7); for (let i = 0; i < 5; i++) pick(b, i % 2 ? "ベロバー" : "オーロンゲex");
  assert.equal(b.S.pending, null); assert.equal(en(b.S.you.bench[0]).length, 3); assert.equal(en(b.S.you.active).length, 2); assert.equal(b.S.you.deck.length, 12);
  b = mk(7); assert.ok(b.S.pending.catalogLabel.includes("1枚目")); pick(b, "オーロンゲex"); assert.ok(b.S.pending.catalogLabel.includes("2枚目")); pick(b); assert.equal(b.S.pending, null); assert.equal(b.S.you.deck.length, 16);
  assert.notEqual(Array.from(b.S.you.deck, (c) => c.name).join(), [...Array(6).fill(D), ...Array(10).fill(G)].join()); // 切れている
  b = mk(2); pick(b, "オーロンゲex"); pick(b, "オーロンゲex"); assert.equal(b.S.pending, null); assert.equal(en(b.S.you.bench[0]).length, 2);
});

test("CPU: 引く、エネルギーをつける、きぜつさせられる相手だけ呼び出す", () => {
  const A = { you: true };
  let b = board(["ドロンチ", "ユンゲラー"], FOE, { auto: A, hand: { you: ["フーディン"] } }); evolve(b, "フーディン"); assert.equal(b.S.you.hand.length, 3);
  b = board(["ドロンチ", "ユンゲラー"], FOE, { auto: A, hand: { you: ["フーディン"] }, deck: { you: Array(5).fill(G) } }); evolve(b, "フーディン"); assert.equal(b.S.you.hand.length, 0); // 山札を減らしすぎない
  b = board(["ドロンチ", "ジュラルドン"], FOE, { auto: A, hand: { you: ["ブリジュラスex"] }, trash: { you: [M, M] } }); evolve(b, "ブリジュラスex"); assert.equal(en(b.S.you.bench[0]).length, 2);
  b = board(["ドロンチ", "マリィのギモー"], FOE, { auto: A, hand: { you: ["マリィのオーロンゲex"] }, deck: { you: Array(20).fill(D) } }); evolve(b, "マリィのオーロンゲex"); assert.equal(en(b.S.you.bench[0]).length, 5);
  const hari = (foe, hand = [], e = ["fighting", "fighting", "fighting"]) => { const x = board([{ n: "マクノシタ", e }], foe, { auto: A, hand: { you: ["ハリテヤマ", ...hand] } }); evolve(x, "ハリテヤマ", "active"); return x.S.cpu.active.name; };
  assert.equal(hari(["メガスターミーex", "ビクティニ"]), "ビクティニ");
  assert.equal(hari(["メガスターミーex", "メガリザードンXex"]), "メガスターミーex");
  assert.equal(hari(["メガスターミーex", "ビクティニ"], ["基本闘エネルギー"], ["fighting", "fighting"]), "ビクティニ"); // このあと手貼りすれば使える
  assert.equal(hari(["メガスターミーex", "ビクティニ"], [], ["fighting", "fighting"]), "メガスターミーex");
});
