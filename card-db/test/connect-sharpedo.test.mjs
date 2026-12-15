// メガサメハダーexの残り3枚（しはいのくさり、バッドアッパー、ロケット団のラムダ）の接続
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const D = "基本悪エネルギー", SHARK = "メガサメハダーex", MOMO = "モモワロウex", TOX = "ストリンダー";
const move = (b, n, k = "you") => Array.from(b.win.legalMoves(b.S, k)).find((m) => m.type === "useAbility" && m.cardName === n);
const pick = (b, test) => b.win.completePending([b.S.pending.candidates.find((c) => test(c.value, c)).value]);
const at = (zone, idx) => (v) => v.zone === zone && v.idx === idx;

test("しはいのくさり: ベンチの悪ポケモンと入れ替え、新しいバトルポケモンをどくにする。番に1回だけ", () => {
  const b = board(["ドロンチ", MOMO, MOMO, SHARK, "メガガルーラex"], ["ドラパルトex"]);
  b.win.executeMove(move(b, MOMO));
  assert.equal(b.S.pending.candidates.length, 1, "モモワロウexと、悪でないポケモンは選べない");
  pick(b, at("bench", 2)); b.drain();
  assert.equal(b.S.you.active.name, SHARK);
  assert.deepEqual(Array.from(b.S.you.active.conditions), ["poisoned"]);
  assert.ok(b.S.you.bench.some((p) => p.name === "ドロンチ"));
  assert.ok(!Array.from(b.win.legalMoves(b.S, "you")).some((m) => m.type === "useAbility" && m.cardName === MOMO && m.legal), "もう1匹の同じ特性も使えない");
});

test("しはいのくさり: モモワロウex以外の悪ポケモンがベンチにいなければ使えない。バトル場のモモワロウexからも使える", () => {
  assert.equal(move(board(["ドロンチ", MOMO, "メガガルーラex"], ["ドロンチ"]), MOMO).legal, false);
  assert.equal(move(board([SHARK, MOMO], ["ドロンチ"]), MOMO).legal, false, "バトル場の悪ポケモンは数えない");
  const b = board([MOMO, SHARK], ["ドラパルトex"]);
  b.win.executeMove(move(b, MOMO)); pick(b, at("bench", 0)); b.drain();
  assert.equal(b.S.you.active.name, SHARK);
});

test("しはいのくさり＋くさりもち: +40が働く", () => {
  const b = board(["ドロンチ", MOMO, { n: SHARK, e: [D, D], dmg: 20, tool: "くさりもち" }], ["ドラパルトex"]);
  b.S.you.bench[1].energies.length || assert.fail("エネルギーがない");
  b.win.executeMove(move(b, MOMO)); pick(b, at("bench", 1)); b.drain();
  assert.equal(b.dmg("ハングリージョー"), 310, "120+150+40");
  assert.equal(b.est("ハングリージョー"), 310);
});

test("バッドアッパー: 基本悪エネルギーをベンチの悪ポケモンにつけ、ダメカンを2個のせる", () => {
  const b = board([TOX, SHARK, "ドロンチ"], ["ドラパルトex"], { deck: { you: [D, "基本草エネルギー", D] } });
  b.win.executeMove(move(b, TOX));
  assert.ok(b.S.pending.candidates.every((c) => c.value.name === D));
  assert.equal(b.S.pending.min, 0, "選ばないこともできる");
  pick(b, (v) => v.name === D);
  assert.equal(b.S.pending.candidates.length, 1, "悪ポケモンだけ");
  pick(b, at("bench", 0)); b.drain();
  assert.deepEqual([b.S.you.bench[0].energies.length, b.S.you.bench[0].dmg, b.S.you.deck.length], [1, 20, 2]);
  assert.ok(!move(b, TOX)?.legal, "番に1回");
});

test("バッドアッパー: 2匹いれば2回使える。選ばなければ山札を切って終わる。山札が無ければ使えない", () => {
  const b = board([TOX, TOX, SHARK], ["ドラパルトex"], { deck: { you: [D, D, D] } });
  for (let i = 0; i < 2; i++) { b.win.executeMove(Array.from(b.win.legalMoves(b.S, "you")).find((m) => m.type === "useAbility" && m.legal)); pick(b, (v) => v.name === D); pick(b, at("bench", 1)); b.drain(); }
  assert.deepEqual([b.S.you.bench[1].energies.length, b.S.you.bench[1].dmg], [2, 40]);
  const c = board([TOX, SHARK], ["ドロンチ"], { deck: { you: [D] } });
  c.win.executeMove(move(c, TOX)); c.win.completePending([]); c.drain();
  assert.deepEqual([c.S.pending, c.S.you.bench[0].dmg, c.S.you.deck.length], [null, 0, 1]);
  const e = board([TOX, SHARK], ["ドロンチ"]); e.S.you.deck = [];
  assert.equal(move(e, TOX).legal, false);
});

test("バッドアッパー: ダメカン2個でHPがなくなったポケモンは、その場できぜつする", () => {
  const b = board([TOX, { n: SHARK, dmg: 0 }, "ドロンチ"], ["ドラパルトex"], { deck: { you: [D, D] } });
  b.S.you.bench[0].dmg = b.S.you.bench[0].hp - 20;
  b.win.executeMove(move(b, TOX)); pick(b, (v) => v.name === D); pick(b, at("bench", 0)); b.drain();
  assert.ok(!b.S.you.bench.some((p) => p.name === SHARK));
  assert.ok(b.S.you.trash.some((c) => c.name === SHARK));
});

test("ロケット団のラムダ: 山札からトレーナーズを1枚、手札に加える", () => {
  const b = board(["ドロンチ"], ["ドロンチ"], { hand: { you: ["ロケット団のラムダ"] }, deck: { you: ["ドロンチ", "くさりもち", D, "ロケット団の監視塔", "ボスの指令"] } });
  b.win.executeMove(Array.from(b.win.legalMoves(b.S, "you")).find((m) => m.type === "playTrainer"));
  assert.deepEqual(Array.from(b.S.pending.candidates, (c) => c.value.name).sort(), ["くさりもち", "ロケット団の監視塔", "ボスの指令"].sort());
  pick(b, (v) => v.name === "くさりもち"); b.drain();
  assert.deepEqual(Array.from(b.S.you.hand, (c) => c.name), ["くさりもち"]);
  assert.equal(b.S.you.deck.length, 4);
});

const chain = (you, cpu = ["ドラパルトex"]) => { const b = board(you, cpu), v = b.win.projectView(b.S, "you"); const t = b.win.cpuChainTarget(v, "you", b.win.legalMoves(v, "you")); return t && t.idx; };
const READY = { n: SHARK, e: [D, D], dmg: 20 };
test("CPU: しはいのくさりは、入れ替えてダメージが増えるときだけ使う", () => {
  assert.equal(chain(["シャリタツ", MOMO, READY]), 1);
  assert.equal(chain(["シャリタツ", MOMO, SHARK]), null, "ワザを使えるポケモンがいない");
  assert.equal(chain([READY, MOMO, READY]), null, "今のままで同じダメージ");
  assert.equal(chain([READY, MOMO, { ...READY, tool: "くさりもち" }]), 1, "+40の分だけ増える");
  assert.equal(chain([READY, MOMO, { ...READY, tool: "くさりもち" }], ["ドロンチ"]), null, "今のままできぜつさせられる");
  const hp = board([SHARK], ["ドロンチ"]).S.you.active.hp;
  assert.equal(chain(["シャリタツ", MOMO, { ...READY, dmg: hp - 10 }]), null, "どくのダメカンできぜつする");
});

test("CPU: バッドアッパーの相手の選び方", () => {
  const score = (x) => { const b = board(["ドロンチ", x], ["ドロンチ"]); return b.win.cpuBadUpperScore(b.S.you.bench[0], b.S, "you"); };
  assert.ok(score(SHARK) > score(READY));
  assert.equal(score(READY), -1, "エネルギーが足りていて、ダメカンもある");
  assert.ok(score({ n: SHARK, e: [D, D] }) > 0, "ダメカンをのせれば+150");
  assert.equal(score("ドロンチ"), -1, "悪でない");
  const hp = board([SHARK], ["ドロンチ"]).S.you.active.hp;
  assert.equal(score({ n: SHARK, dmg: hp - 20 }), -1, "きぜつする");
});

test("CPU: 自動で進めても、3枚とも最後まで解決する", () => {
  const b = board(["シャリタツ", MOMO, TOX, SHARK], ["ドラパルトex"], { auto: { you: true }, deck: { you: Array(10).fill(D) } });
  b.win.executeMove(move(b, TOX)); b.drain();
  const s = b.S.you.bench.find((p) => p.name === SHARK);
  assert.deepEqual([s.energies.length, s.dmg], [1, 20]);
  b.win.executeMove(move(b, MOMO)); b.drain();
  assert.equal(b.S.you.active.name, SHARK);
  assert.equal(b.S.pending, null);
});
