// 2026-12-17 カード監査の修正（docs/card-audit-impact-2026-12-17.md）の動き。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { board, SEED } from "./helpers/extension-catalog.mjs";
import { validateEffectProgram } from "../src/validator.mjs";

const E = (t, n) => Array(n).fill(t);
const M2 = "ロケット団のミュウツーex", BALL = "イレイザーボール", G = "メガガルーラex";
const ready = { n: M2, e: E("psychic", 3) };
const rockets = (...es) => es.map((e) => ({ n: "ロケット団のタマンチュラ", e }));
const idx = (b, n) => b.win.pk(b.S.you.active.name).attacks.findIndex((a) => a.n === n);
const attackMove = (b, n) => Array.from(b.win.legalMoves(b.S, "you")).find((m) => m.type === "attack" && m.attackName === n);
const autoYou = { auto: { you: true } };

test("パワーセーバー: 自分の場の「ロケット団のポケモン」が4匹以上（自身を含む）でなければワザを使えない", () => {
  const b3 = board([ready, ...rockets([], []), "ドロンチ"], [G]);
  const no = attackMove(b3, BALL);
  assert.equal(no.legal, false);
  assert.match(no.reason, /パワーセーバー/);
  assert.equal(b3.win.applyMove(b3.S, { type: "attack", player: "you", attackIndex: idx(b3, BALL) }).ok, false);
  assert.equal(b3.S.cpu.active.dmg, 0);
  assert.equal(b3.est(BALL), 0, "CPUの見積もりも、使えないワザは0");
  const b4 = board([ready, ...rockets([], [], [])], [G]);
  assert.equal(attackMove(b4, BALL).legal, true);
  assert.ok(b4.est(BALL) >= 160);
  // 相手の場のロケット団は数えない
  assert.equal(attackMove(board([ready, ...rockets([], [])], [G, ...rockets([], [], [])]), BALL).legal, false);
});

test("きどうせいげん（メガゴルーグex）: 手札が10枚以上のときだけワザを使える", () => {
  const at = (n) => attackMove(board([{ n: "メガゴルーグex", e: E("psychic", 5) }], [G], { hand: { you: E("基本超エネルギー", n) } }), "ゴライアスパンチ");
  assert.equal(at(9).legal, false);
  assert.equal(at(10).legal, true);
});

test("イレイザーボール: ベンチのエネルギーを0〜2枚トラッシュし、1枚につき60追加（160／220／280）", () => {
  for (const [n, dmg] of [[0, 160], [1, 220], [2, 280]]) {
    const b = board([ready, ...rockets(["grass", "grass"], ["grass"], [])], [G, "ドロンチ"]);
    b.win.execAttack(idx(b, BALL));
    const pend = b.S.pending;
    assert.deepEqual([pend.candidates.length, pend.min, pend.max], [3, 0, 2], "バトル場の自身のエネルギーは候補に入らない");
    b.win.completePending(Array.from(pend.candidates).slice(0, n).map((c) => c.value));
    b.drain();
    assert.equal(b.S.cpu.active.dmg, dmg);
    assert.equal(b.S.you.trash.length, n);
    assert.equal(b.S.you.active.energies.length, 3);
    assert.equal(b.S.you.bench.reduce((s, p) => s + p.energies.length, 0), 3 - n);
  }
});

test("イレイザーボール: ベンチにエネルギーがなければ、選ばずに160。2個ぶんのエネルギーも1枚と数える", () => {
  const none = board([ready, ...rockets([], [], [])], [G, "ドロンチ"]);
  none.win.execAttack(idx(none, BALL));
  assert.equal(none.S.cpu.active.dmg, 160);
  const one = board([ready, ...rockets(["ロケット団エネルギー"], [], [])], [G, "ドロンチ"]);
  one.win.execAttack(idx(one, BALL));
  one.win.completePending(Array.from(one.S.pending.candidates).map((c) => c.value));
  one.drain();
  assert.equal(one.S.cpu.active.dmg, 220);
});

test("イレイザーボール: 自動は、きぜつに足りる枚数だけトラッシュし、見積もりも同じ", () => {
  for (const [left, n] of [[160, 0], [200, 1], [280, 2]]) {
    const hp = board([G], [G]).S.cpu.active.hp;
    const b = board([ready, ...rockets(["grass", "grass"], ["grass"], [])], [{ n: G, dmg: hp - left }, "ドロンチ"], autoYou);
    assert.equal(b.est(BALL), 160 + 60 * n);
    b.win.execAttack(idx(b, BALL));
    assert.equal(b.S.you.trash.length, n, `残り${left}`);
  }
});

test("検証器: attachedZone は、自分のベンチについているカードを選ぶときだけ書ける", () => {
  const prog = (from) => validateEffectProgram({ schemaVersion: 1, steps: [{ op: "chooseCards", bind: "x", from, count: { kind: "upTo", value: 2 }, selectionRequirement: "optional", skipIfNoCandidates: true }] });
  const bad = (from) => prog(from).errors.some((e) => e.code === "choose-cards-attached-zone");
  assert.equal(bad({ owner: "self", zone: "attached", attachedZone: "bench" }), false);
  assert.equal(bad({ owner: "self", zone: "attached", attachedZone: "active" }), true);
  assert.equal(bad({ owner: "self", zone: "hand", attachedZone: "bench" }), true);
  assert.equal(bad({ owner: "self", zone: "attached", attachedTo: "source", attachedZone: "bench" }), true);
});

const P = "基本超エネルギー", W = "基本水エネルギー", M = "基本鋼エネルギー";
const use = (b, name) => { b.win.applyTrainer(name, "you"); return b.S.pending; };
const pick = (b, n) => { b.win.completePending(Array.from(b.S.pending.candidates).slice(0, n).map((c) => c.value)); b.drain(); };

test("トレーナーズの「N枚まで」は1枚以上を選ぶ（0枚では決定できない）", () => {
  const psy = [{ n: "ラルトス" }, "ラルトス"];
  const rows = [
    ["エネルギーリサイクル", { trash: { you: E(P, 3) } }],
    ["ジプソ", { trash: { you: E(M, 3) } }, ["メガガルーラex", "ジュラルドン"]],
    ["ともだちてちょう", { trash: { you: E("ハイダイ", 3) } }],
    ["メイのはげまし", { trash: { you: E(P, 3) }, prizes: { you: 6, cpu: 4 } }, ["メガガルーラex", "ドロンチ", "ドラパルトex"]],
    ["ツールスクラッパー", {}, [{ n: "ラルトス", tool: "ヒーローマント" }, "ラルトス"]],
  ];
  for (const [name, opts, you = psy] of rows) {
    const b = board(you, [G, "ドロンチ"], opts), pd = use(b, name);
    assert.ok(pd, `${name}: 選択の画面が出る`);
    assert.equal(pd.min, 1, name);
    const seq = pd.id ?? pd.seq;
    b.win.completePending([]);
    assert.ok(b.S.pending && (b.S.pending.id ?? b.S.pending.seq) === seq, `${name}: 0枚では進まない`);
    pick(b, 1);
    assert.ok(!b.S.pending || b.S.pending !== pd, name);
  }
});

test("大漁ネット: 片方だけでもよいが、合わせて1枚以上", () => {
  const net = (trash) => board(["ラルトス", "ラルトス"], [G], { trash: { you: trash } });
  // 両方ある: ポケモン0枚 → エネルギーは1枚以上
  const b = net(["パオジアン", W, W]);
  assert.equal(use(b, "大漁ネット").min, 0);
  b.win.completePending([]);
  assert.equal(b.S.pending.min, 1);
  b.win.completePending([]);
  assert.equal(b.S.pending.min, 1, "両方0枚では進まない");
  pick(b, 1);
  assert.equal(b.S.pending, null);
  // 両方ある: ポケモンを選べば、エネルギーは0枚でもよい
  const c = net(["パオジアン", W, W]);
  use(c, "大漁ネット"); pick(c, 1);
  assert.equal(c.S.pending.min, 0);
  c.win.completePending([]);
  // 片方しかない: その選択が1枚以上
  assert.equal(use(net(["パオジアン"]), "大漁ネット").min, 1);
  assert.equal(use(net([W]), "大漁ネット").min, 1);
});

test("ガラスのラッパ: つけるポケモンを1匹以上選ぶ", () => {
  const b = board(["コライドンex", G, G], [G], { trash: { you: E(P, 2) } });
  const pd = use(b, "ガラスのラッパ");
  assert.deepEqual([pd.min, pd.max], [1, 2]);
});

test("ワザの「N枚まで」と、手札から選ぶ特性は、0枚でもよい", () => {
  const b = board([ready, ...rockets(["grass"], [], [])], [G, "ドロンチ"]);
  b.win.execAttack(idx(b, BALL));
  b.win.completePending([]);
  assert.equal(b.S.cpu.active.dmg, 160);
  const prog = (extra) => validateEffectProgram({ schemaVersion: 1, steps: [{ op: "chooseCards", bind: "x", from: { owner: "self", zone: "discard" }, skipIfNoCandidates: true, minGroup: "net", ...extra }] });
  const bad = (extra) => prog(extra).errors.some((e) => e.code === "choose-cards-min-group");
  assert.equal(bad({ count: { kind: "upTo", value: 2 }, selectionRequirement: "optional" }), false);
  assert.equal(bad({ count: { kind: "fixed", value: 2 }, selectionRequirement: "mandatoryIfCandidates" }), true);
});

test("スグリ: +30は、ポケモンexとポケモンVに働き、ほかのポケモンには働かない（ポケモンVは仮の定義）", () => {
  const plus = (foe, asV) => {
    const b = board([{ n: "メガドリュウズex", e: ["metal", "metal"] }, "ドロンチ"], [foe, "ドロンチ"], { hand: { you: ["スグリ"] } });
    // 収録カードにポケモンVは無いので、この対戦の中だけ、ドロンチを「ポケモンV」の定義にする
    if (asV) Object.assign(b.win.CATALOG_DEF_BY_NAME[foe], { isPokemonV: true, isPokemonEx: false });
    const name = "ほりくずす", before = b.dmg(name);
    b.win.applyTrainer("スグリ", "you");
    const up = Array.from(b.S.pending.candidates).find((c) => c.label.includes("＋30"));
    b.win.completePending([up.value]); b.drain();
    assert.ok(b.log().some((l) => l.includes("ポケモンex・V")));
    return b.dmg(name) - before;
  };
  assert.equal(plus(G), 30);
  assert.equal(plus("ドロンチ"), 0);
  assert.equal(plus("ドロンチ", true), 30);
});

test("オーガポン3種: 旧名で保存したデッキも、公式名のカードとして読める（画像の一覧も公式名）", () => {
  const { win } = board([G], [G]);
  const images = fs.readFileSync(new URL("../../js/card-images.js", import.meta.url), "utf8");
  for (const [mask, id] of [["いしずえのめん", "cornerstone"], ["みどりのめん", "teal"], ["いどのめん", "wellspring"]]) {
    const OLD = `オーガポンex（${mask}）`, NEW = `オーガポン ${mask}ex`;
    assert.equal(win.normalizeCardName(OLD), NEW);
    assert.equal(win.CATALOG_DEF_BY_NAME[NEW].definitionId, `ogerpon-${id}-mask-ex`);
    assert.equal(win.CATALOG_DEF_BY_NAME[OLD], undefined);
    assert.equal(win.kindOfName(OLD), "pokemon");
    // デッキを読み込む入口で、公式名に変わる
    assert.equal(win.newSide([{ name: OLD, kind: "pokemon" }]).deck[0].name, NEW);
    assert.equal(win.pk(NEW).hp, 210);
    assert.ok(images.includes(`"${NEW}":`) && !images.includes(`"${OLD}":`));
  }
});

test("出典: 公式カードDBのカードIDが、記録した収録番号のページを指す（公式サイトで照合した4件）", () => {
  const ids = { スパイクエネルギー: "47108", メガスターミーex: "49654", ゲッコウガex: "45621", メガリザードンXex: "48353" };
  for (const [name, id] of Object.entries(ids)) {
    const src = SEED.definitions.find((d) => d.name === name).verificationSources.find((v) => v.source === "official-card-db");
    assert.equal(src.cardId, id, name);
    assert.ok(src.url.includes(`/card/${id}`), name);
  }
});
