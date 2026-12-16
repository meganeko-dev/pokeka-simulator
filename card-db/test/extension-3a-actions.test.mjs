// エンジン拡張 第3弾 3a: つないだ7枚と、宣言した3行動（使用条件 → 実行 → CPUの使い方）。
import test from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";
import { validateEffectProgram } from "../src/validator.mjs";

const METAL = "基本鋼エネルギー", PSY = "基本超エネルギー", GRASS = "基本草エネルギー";
const names = (a) => Array.from(a, (c) => c.name);
const fill = (a, n = 20) => ({ you: [...a, ...Array(n).fill(GRASS)] });
const game = (you, opts = {}, foe = ["メガガルーラex", "ドロンチ"]) => {
  const b = board(you, foe, { auto: { you: true }, ...opts });
  const legalOf = (f) => b.win.legalMoves(b.S, "you").find(f);
  const play = (n) => { const i = b.S.you.hand.findIndex((c) => c.name === n); const r = b.win.applyMove(b.S, { type: "playTrainer", player: "you", handIndex: i, auto: true }); b.drain(); return r; };
  const ability = (zone = "active", idx = 0) => { const r = b.win.applyMove(b.S, { type: "useAbility", player: "you", zone, idx, auto: true }); b.drain(); return r; };
  const cpuMove = () => { const v = b.win.projectView(b.S, "you"); return b.win.cpuChooseAction(v, b.win.legalMoves(v, "you"), "you", {}); };
  const score = (kind, n) => { const v = b.win.projectView(b.S, "you"); return b.win[kind === "item" ? "cpuItemScore" : "cpuSupporterScore"](v, "you", n, b.win.legalMoves(v, "you")); };
  const energies = (p) => names(p.energies);
  return { ...b, play, ability, cpuMove, score, energies, legalTrainer: (n) => legalOf((m) => m.type === "playTrainer" && m.cardName === n), legalAbility: (zone = "active", idx = 0) => legalOf((m) => m.type === "useAbility" && m.zone === zone && m.idx === idx) };
};
// 人が操作する側の選択を、ラベルで答える
const answer = (b, ...labels) => {
  const p = b.S.pending;
  assert.ok(p, "選択待ちがない");
  const sel = labels.map((l) => { const c = Array.from(p.candidates).find((x) => x.label === l || x.label.startsWith(`自分の ${l}（`)); assert.ok(c, `${l} が無い: ${Array.from(p.candidates, (x) => x.label)}`); return c.value; });
  b.win.applyMove(b.S, { type: "resolvePending", player: p.responder, selection: sel });
  b.drain();
};

test("ロケット団のレシーバー: 名前に「ロケット団」とつくサポートだけ。山札0枚では使えない", () => {
  const N = "ロケット団のレシーバー";
  const b = game(["ドロンチ"], { hand: { you: [N] }, deck: fill(["ボスの指令", "ロケット団のラムダ"]) });
  assert.equal(b.play(N).ok, true);
  assert.deepEqual(names(b.S.you.hand), ["ロケット団のラムダ"]);
  assert.equal(b.S.you.deck.length, 21);
  const none = game(["ドロンチ"], { hand: { you: [N] }, deck: fill(["ボスの指令"]) });
  none.play(N);
  assert.equal(none.S.you.hand.length, 0); // 見つからなくても使える
  assert.equal(game(["ドロンチ"], { hand: { you: [N] }, deck: { you: [] } }).legalTrainer(N).legal, false);
});

test("エネルギーリサイクル: 基本エネルギーを5枚まで山札へ。特殊エネルギーは選べない", () => {
  const N = "エネルギーリサイクル";
  const b = game(["ドロンチ"], { hand: { you: [N] }, trash: { you: [...Array(6).fill(METAL), "ミストエネルギー"] } });
  b.play(N);
  assert.equal(b.S.you.deck.length, 25);
  assert.deepEqual(names(b.S.you.trash).sort(), [METAL, "ミストエネルギー", N].sort());
  assert.equal(game(["ドロンチ"], { hand: { you: [N] }, trash: { you: ["ミストエネルギー"] } }).legalTrainer(N).legal, false);
});

test("プレシャスキャリー: ベンチの空きまで。空きか山札が無ければ使えない。CPUは同じ名前を場と合わせて2匹まで", () => {
  const N = "プレシャスキャリー";
  const b = game(["ドロンチ", "ダンバル", "ドラメシヤ"], { hand: { you: [N] }, deck: fill(["ダンバル", "ダンバル", "ダンバル", "ドラメシヤ", "メタング"]) });
  b.play(N);
  assert.deepEqual(names(b.S.you.bench), ["ダンバル", "ドラメシヤ", "ダンバル", "ドラメシヤ"]);
  const human = game(["ドロンチ", "ダンバル", "ドラメシヤ"], { auto: {}, hand: { you: [N] }, deck: fill(Array(6).fill("ダンバル")) });
  human.win.applyTrainer(N, "you");
  assert.equal(human.S.pending.max, 3); // ベンチの空き
  const full = ["ドロンチ", ...Array(5).fill("ダンバル")];
  assert.equal(game(full, { hand: { you: [N] } }).legalTrainer(N).legal, false);
  assert.equal(game(["ドロンチ"], { hand: { you: [N] }, deck: { you: [] } }).legalTrainer(N).legal, false);
});

test("ジプソ: 基本鋼2枚までを鋼ポケモン1匹に。つける先かエネルギーが無ければ使えず、CPUも使わない", () => {
  const N = "ジプソ", trash = { you: [METAL, METAL, METAL, PSY] };
  const b = game(["ドロンチ", "ゲノセクトex"], { hand: { you: [N] }, trash });
  assert.ok(b.score("supporter", N) > 0);
  b.play(N);
  assert.deepEqual(b.energies(b.S.you.bench[0]), [METAL, METAL]);
  assert.equal(b.S.you.active.energies.length, 0);
  assert.equal(game(["ドロンチ"], { hand: { you: [N] }, trash }).legalTrainer(N).legal, false);
  const noE = game(["ゲノセクトex"], { hand: { you: [N] }, trash: { you: [PSY] } });
  assert.equal(noE.legalTrainer(N).legal, false);
  assert.equal(noE.score("supporter", N), -1);
});

test("メタルシグナル: 鋼の進化ポケモンを2枚まで。ベンチからも使え、番に1回だけ", () => {
  const b = game(["ドロンチ", "ゲノセクトex"], { deck: fill(["ダンバル", "メタング", "ドラパルトex", "ダイゴのメタグロスex"]) });
  assert.equal(b.ability("bench", 0).ok, true);
  assert.deepEqual(names(b.S.you.hand).sort(), ["ダイゴのメタグロスex", "メタング"].sort());
  assert.equal(b.ability("bench", 0).ok, false);
  assert.equal(game(["ゲノセクトex"], { deck: { you: [] } }).legalAbility().legal, false);
});

test("ハドウシーカー: バトル場にいるときだけ使える", () => {
  const b = game(["メガルカリオZex"], { deck: fill(["ボスの指令", "ポケギア3.0"]) });
  assert.equal(b.ability().ok, true);
  assert.deepEqual(names(b.S.you.hand), ["ボスの指令"]);
  const bench = game(["ドロンチ", "メガルカリオZex"], { deck: fill(["ボスの指令"]) });
  assert.equal(bench.legalAbility("bench", 0).legal, false);
  assert.match(bench.legalAbility("bench", 0).reason, /バトル場/);
  // CPUの view から見ても同じ
  const v = bench.win.projectView(bench.S, "you");
  assert.equal(bench.win.legalMoves(v, "you").find((m) => m.type === "useAbility" && m.zone === "bench").legal, false);
});

test("きゃくよせ（名前の特例から zoneIs に替えた）: 今までどおりバトル場だけ", () => {
  assert.equal(game(["シャリタツ"]).legalAbility().legal, true);
  assert.equal(game(["ドロンチ", "シャリタツ"]).legalAbility("bench", 0).legal, false);
});

test("エクスブート: 基本超と基本鋼を1枚ずつ、超か鋼のポケモンへ。1匹ごとに番1回", () => {
  const deck = fill([PSY, PSY, METAL, METAL]);
  const b = game(["ドロンチ", "ダイゴのメタグロスex", "ダイゴのメタグロスex"], { deck });
  const count = () => [0, 1].flatMap((i) => b.energies(b.S.you.bench[i])).sort();
  b.ability("bench", 0);
  assert.deepEqual(count(), [METAL, PSY].sort());
  assert.equal(b.ability("bench", 0).ok, false);
  assert.equal(b.ability("bench", 1).ok, true); // もう1匹は使える
  assert.deepEqual(count(), [METAL, METAL, PSY, PSY].sort());
  assert.equal(b.S.you.active.energies.length, 0); // 超でも鋼でもないポケモンにはつかない
  assert.equal(b.S.you.deck.length, 20);
  assert.equal(game(["ダイゴのメタグロスex"], { deck: { you: [] } }).legalAbility().legal, false);
});

test("ほりくずす: 90ダメージの後、相手の山札を上から2枚トラッシュ。足りなければあるだけで、その場では負けない", () => {
  for (const [deck, left] of [[["ドロンチ", GRASS, PSY, METAL], 2], [[METAL], 0], [[], 0]]) {
    const b = game([{ n: "メガドリュウズex", e: ["metal", "metal"] }], { deck: { cpu: deck } });
    b.win.applyMove(b.S, { type: "attack", player: "you", attackIndex: 0, auto: true });
    assert.equal(b.S.cpu.active.dmg, 90);
    assert.equal(b.S.cpu.deck.length, left);
    assert.deepEqual(names(b.S.cpu.trash), deck.slice(left).reverse());
    assert.equal(b.S.over, false);
  }
});

test("タケシのスカウト: たねを2枚まで、または進化ポケモンを1枚。両方は取れない", () => {
  const N = "タケシのスカウト", deck = fill(["ダンバル", "ドラメシヤ", "メタング", "ドロンチ"]);
  for (const [label, max, pool] of [["たねポケモンを2枚まで", 2, ["ダンバル", "ドラメシヤ"]], ["進化ポケモンを1枚", 1, ["ドロンチ", "メタング"]]]) {
    const b = game(["ドロンチ"], { auto: {}, deck });
    b.win.applyTrainer(N, "you");
    answer(b, label);
    assert.equal(b.S.pending.max, max);
    assert.deepEqual(Array.from(b.S.pending.candidates, (c) => c.label).sort(), pool);
    answer(b, ...pool.slice(0, max));
    assert.deepEqual(names(b.S.you.hand).sort(), pool.slice(0, max));
    assert.equal(b.S.you.deck.length, 24 - max);
    assert.ok(!b.S.pending);
  }
  // CPU: 場から進化できるポケモンがあれば進化ポケモン、なければたね
  const evo = game(["ドロンチ", "ダンバル"], { deck }); evo.win.applyTrainer(N, "you");
  assert.deepEqual(names(evo.S.you.hand), ["メタング"]);
  const basic = game(["メガガルーラex"], { deck }); basic.win.applyTrainer(N, "you");
  assert.deepEqual(names(basic.S.you.hand).sort(), ["ダンバル", "ドラメシヤ"]);
});

test("スグリ: 入れ替えか、この番ポケモンexへ+30。ベンチがいなければ入れ替えは選べない", () => {
  const N = "スグリ", SW = "バトルポケモンを入れ替える", UP = "この番、相手のバトル場のポケモンex・Vへ＋30";
  const me = { n: "メガドリュウズex", e: ["metal", "metal"] };
  const b = game([me, "ドロンチ"], { auto: {} });
  b.win.applyTrainer(N, "you"); answer(b, UP);
  assert.equal(b.dmg("ほりくずす"), 120); // メガガルーラexへ
  assert.equal(b.S.you.active.name, "メガドリュウズex");
  b.S.you.ownTurns++;
  assert.equal(b.dmg("ほりくずす"), 90); // 次の番には残らない
  const plain = game([me], { auto: {} }, ["ドロンチ"]);
  plain.win.applyTrainer(N, "you");
  assert.equal(Array.from(plain.S.pending.candidates).find((c) => c.label === SW).disabled, true);
  answer(plain, UP);
  assert.equal(plain.dmg("ほりくずす"), 90); // exではない
  const sw = game([me, "ドロンチ", "ダンバル"], { auto: {} });
  sw.win.applyTrainer(N, "you"); answer(sw, SW); answer(sw, "ダンバル");
  assert.equal(sw.S.you.active.name, "ダンバル");
  assert.ok(sw.S.you.bench.some((p) => p.name === "メガドリュウズex"));
});

test("スグリのCPU: ちょうど倒せるなら+30、ワザを使えないなら入れ替え、どちらも役に立たなければ使わない", () => {
  const N = "スグリ", me = { n: "メガドリュウズex", e: ["metal", "metal"] }, hand = { you: [N] };
  const ko = game([me], { hand }, [{ n: "メガガルーラex", dmg: 180 }]); // 残り120
  assert.ok(ko.score("supporter", N) >= 90);
  ko.play(N);
  assert.equal(ko.dmg("ほりくずす"), 120);
  const sw = game(["ドロンチ", me], { hand });
  assert.ok(sw.score("supporter", N) > 0);
  sw.play(N);
  assert.equal(sw.S.you.active.name, "メガドリュウズex");
  assert.equal(game(["ドロンチ", "ドロンチ"], { hand }).score("supporter", N), -1);
});

test("CPUのサポート探し: 今使いたいサポートを取る。探すカードが残っていなければ特性もグッズも使わない", () => {
  const b = game(["メガルカリオZex"], { deck: fill(["ジプソ", "リーリエの決心"]) }); // 手札0、トラッシュに鋼なし
  b.ability();
  assert.deepEqual(names(b.S.you.hand), ["リーリエの決心"]);
  const list = (cards) => { const g = game(["メガルカリオZex", "ゲノセクトex"], { hand: { you: ["ロケット団のレシーバー"] } }); g.S.prizeInfo = { you: { list: cards, memo: null, stats: {} } }; return g; };
  const none = list({ メガルカリオZex: 1, ゲノセクトex: 1, [GRASS]: 40, "ロケット団のレシーバー": 1 });
  assert.ok(!["useAbility", "playTrainer"].includes(none.cpuMove()?.type));
  assert.equal(none.score("item", "ロケット団のレシーバー"), -1);
  assert.equal(list({ "リーリエの決心": 4 }).cpuMove().type, "useAbility");
  assert.ok(list({ "ロケット団のラムダ": 1 }).score("item", "ロケット団のレシーバー") > 0);
});

test("検証器: chooseOption の labels・requires と discardDeckTop", () => {
  const opt = (extra) => validateEffectProgram({ schemaVersion: 1, steps: [{ op: "chooseOption", bind: "k", options: ["a", "b"], selectionRequirement: "mandatoryExact", skipIfNoCandidates: false, ...extra }] }).ok;
  assert.equal(opt({ labels: { a: "あ" }, requires: { b: { kind: "benchSpaceAtLeast", owner: "self", value: 1 } } }), true);
  assert.equal(opt({ labels: { c: "う" } }), false);
  assert.equal(opt({ labels: { a: "" } }), false);
  assert.equal(opt({ requires: { b: { kind: "unknown" } } }), false);
  const top = (extra) => validateEffectProgram({ schemaVersion: 1, steps: [{ op: "discardDeckTop", owner: "opponent", count: { kind: "fixed", value: 2 }, ...extra }] }).ok;
  assert.equal(top({}), true);
  assert.equal(top({ owner: "both" }), false);
  assert.equal(top({ count: undefined }), false);
});
