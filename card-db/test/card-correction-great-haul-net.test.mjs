// カード修正: グレートキャッチャーネット → 大漁ネット（definitionId: great-catch-net、M4-073）
// 確認メモ docs/card-correction-verification-2026-12-12.md 第1節のテストケース。
// 公式アジア版Q&Aにより「水ポケモンと基本水エネルギーをそれぞれ3枚まで（最大6枚）」
// 「片方だけ・エネルギー1枚だけでも使える」「特殊エネルギーは対象外」を正とする。
// 実際のエンジン（index.html＋js/）を画面なしで動かし、人の操作（カタログの選択）と
// 自動側（CPU・自動操作）の両方を確かめる。シードは動作確認用の範囲（11〜9,999）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { WRAPPERS } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed } from "../../tools/selfplay/setup.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const deck = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const DRAPA = deck("dragapult-fire-v1");
const BOX = deck("basicbox-v3");
const SEED = JSON.parse(fs.readFileSync(path.join(ROOT, "card-db/seed/decks-3-seed.json"), "utf8"));

const P = (name) => ({ name, kind: "pokemon" });
const E = (name) => ({ name, kind: "energy" });
const NET = "大漁ネット";

function boardFor(key, { youCards = DRAPA.cards, cpuCards = BOX.cards } = {}) {
  const { win, ctrl } = createEngine(loaded);
  installSetupHelpers(win);
  runIn(win, WRAPPERS);
  win.__spDecks = {
    __you: { id: "__you", name: "you", versions: [{ ver: 1, cards: youCards }] },
    __cpu: { id: "__cpu", name: "cpu", versions: [{ ver: 1, cards: cpuCards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  setNewGameSeed(ctrl, 3800);
  win.newGame();
  runSetup(win, ctrl, "you");
  const S = win.S;
  S.phase = key === "you" ? "自分の番" : "相手の番";
  S.turn = 4; S.you.ownTurns = 2; S.cpu.ownTurns = 2; S.attackBanFor = null;
  const drain = () => { for (let i = 0; i < 500 && ctrl.queue.length; i++) { const q = ctrl.queue; ctrl.queue = []; q.forEach((f) => f()); } };
  return { win, ctrl, S, drain };
}

// トラッシュを置き換えて大漁ネットを使う。human=true なら you を人の操作にし、
// 選択待ちのたびに pick(候補, 上限) で選ぶ。各選択の候補と上限を steps に残す。
function playNet(key, trash, { human = false, pick = (c, max) => c.slice(0, max) } = {}) {
  const b = boardFor(key);
  if (human) b.S.autoSides = { you: false, cpu: true };
  const side = b.S[key];
  side.trash = trash.map((c) => ({ ...c }));
  side.hand.push({ name: NET, kind: "trainer" });
  const deck0 = side.deck.length;
  const view = b.win.projectView(b.S, key);
  const move = b.win.legalMoves(view, key).find((m) => m.type === "playTrainer" && m.cardName === NET);
  const r = b.win.applyMove(b.S, { type: "playTrainer", player: key, handIndex: side.hand.length - 1 });
  b.drain();
  const steps = [];
  for (let g = 0; g < 5 && b.S.pending; g++) {
    const pd = b.S.pending;
    const cands = (pd.candidates || []).filter((x) => x.value !== "__decline__");
    steps.push({ min: pd.min, max: pd.max, names: cands.map((x) => x.value.name) });
    b.win.completePending(pick(cands, pd.max).map((x) => x.value));
    b.drain();
  }
  // 戻ったカードは山札の中（JSON で取り出して realm をそろえる）
  const trashLeft = JSON.parse(JSON.stringify(side.trash.map((c) => c.name).filter((n) => n !== NET))).sort();
  return { r, move, steps, returned: side.deck.length - deck0, trashLeft, pending: b.S.pending };
}

const FULL = [
  P("ナミイルカ"), P("ナミイルカ"), P("イルカマンex"), P("イルカマン"),
  E("基本水エネルギー"), E("基本水エネルギー"), E("基本水エネルギー"), E("基本水エネルギー"),
  E("バブル水エネルギー"), P("スボミー"),
];

// ---------- seed の定義 ----------

test("大漁ネット: seed は水ポケモンと基本水エネルギーを別々の選択で、それぞれ3枚まで選ぶ（合計3枚ではない）", () => {
  const act = SEED.actions.find((a) => a.id === "great-catch-net#a1");
  const choose = act.effectProgram.steps.filter((s) => s.op === "chooseCards");
  assert.equal(choose.length, 2);
  assert.deepEqual(choose[0].filter, { category: "pokemon", types: ["water"] });
  assert.deepEqual(choose[1].filter, { category: "energy", subCategory: "基本エネルギー", types: ["water"] });
  for (const c of choose) {
    assert.deepEqual(c.count, { kind: "upTo", value: 3 });
    assert.equal(c.selectionRequirement, "optional");
    assert.equal(c.skipIfNoCandidates, true, "片方に候補がなくても、もう片方だけで使える");
  }
});

// ---------- 自動側（CPU・自動操作） ----------

for (const key of ["cpu", "you"]) {
  test(`大漁ネット（自動・${key}）: 水ポケモン3＋基本水エネルギー3の計6枚を山札にもどす`, () => {
    const o = playNet(key, FULL);
    assert.ok(o.r.ok, o.r.reason);
    assert.equal(o.returned, 6);
    // 4枚目の水ポケモン・4枚目の基本水エネルギー・特殊エネルギー・水以外は残る
    assert.equal(o.trashLeft.filter((n) => n === "基本水エネルギー").length, 1);
    assert.ok(o.trashLeft.includes("バブル水エネルギー"), "特殊エネルギーは対象外");
    assert.ok(o.trashLeft.includes("スボミー"), "水以外のポケモンは対象外");
    assert.equal(o.trashLeft.length, 4);
  });

  test(`大漁ネット（自動・${key}）: 基本水エネルギー1枚だけでも使え、その1枚がもどる`, () => {
    const o = playNet(key, [E("基本水エネルギー")]);
    assert.ok(o.move && o.move.legal, "使える");
    assert.ok(o.r.ok, o.r.reason);
    assert.equal(o.returned, 1);
    assert.deepEqual(o.trashLeft, []);
  });

  test(`大漁ネット（自動・${key}）: 水ポケモン0・基本水エネルギー2なら、エネルギー2枚だけがもどる`, () => {
    const o = playNet(key, [E("基本水エネルギー"), E("基本水エネルギー"), P("スボミー")]);
    assert.ok(o.r.ok, o.r.reason);
    assert.equal(o.returned, 2);
    assert.deepEqual(o.trashLeft, ["スボミー"]);
  });

  test(`大漁ネット（自動・${key}）: 特殊エネルギー（バブル水エネルギー）はもどらない`, () => {
    const o = playNet(key, [E("バブル水エネルギー")]);
    assert.equal(o.returned, 0);
    assert.deepEqual(o.trashLeft, ["バブル水エネルギー"]);
  });
}

// ---------- 人の操作（カタログの選択） ----------

test("大漁ネット（人の操作）: 水ポケモンの選択と基本水エネルギーの選択が別々に出て、それぞれ最大3枚・計6枚もどせる", () => {
  const o = playNet("you", FULL, { human: true });
  assert.ok(o.r.ok, o.r.reason);
  assert.equal(o.steps.length, 2);
  assert.equal(o.steps[0].max, 3);
  assert.equal(o.steps[0].min, 0, "0枚も選べる（片方だけでよい）");
  assert.deepEqual([...o.steps[0].names].sort(), ["イルカマン", "イルカマンex", "ナミイルカ", "ナミイルカ"].sort(), "水ポケモンだけが候補");
  assert.equal(o.steps[1].max, 3);
  assert.equal(o.steps[1].min, 0);
  assert.deepEqual(o.steps[1].names, ["基本水エネルギー", "基本水エネルギー", "基本水エネルギー", "基本水エネルギー"], "特殊エネルギーは候補に出ない");
  assert.equal(o.returned, 6);
  assert.equal(o.pending, null);
});

test("大漁ネット（人の操作）: ポケモンを選ばずエネルギー1枚だけを選んでもよい", () => {
  const o = playNet("you", FULL, { human: true, pick: (c, max) => (c[0].value.kind === "energy" ? c.slice(0, 1) : []) });
  assert.equal(o.steps.length, 2);
  assert.equal(o.returned, 1);
  assert.equal(o.trashLeft.filter((n) => n === "基本水エネルギー").length, 3);
});

test("大漁ネット（人の操作）: トラッシュが基本水エネルギー1枚だけなら、その選択だけが出て1枚もどる", () => {
  const o = playNet("you", [E("基本水エネルギー")], { human: true });
  assert.ok(o.move && o.move.legal, "使える");
  assert.equal(o.steps.length, 1);
  assert.equal(o.steps[0].max, 1);
  assert.equal(o.returned, 1);
});

test("大漁ネット（人の操作）: 水ポケモン0・基本水エネルギー2なら、エネルギーの選択だけが出る", () => {
  const o = playNet("you", [E("基本水エネルギー"), E("基本水エネルギー"), P("スボミー")], { human: true });
  assert.equal(o.steps.length, 1);
  assert.deepEqual(o.steps[0].names, ["基本水エネルギー", "基本水エネルギー"]);
  assert.equal(o.returned, 2);
  assert.deepEqual(o.trashLeft, ["スボミー"]);
});

test("大漁ネット（人の操作）: 特殊エネルギーしかなければ選択は出ず、何ももどらない", () => {
  const o = playNet("you", [E("バブル水エネルギー")], { human: true });
  assert.equal(o.steps.length, 0);
  assert.equal(o.returned, 0);
  assert.deepEqual(o.trashLeft, ["バブル水エネルギー"]);
});

// ---------- 旧名 ----------

test("大漁ネット: 保存済みデッキの旧名「グレートキャッチャーネット」は、対戦開始時に大漁ネットとして読み込まれる", () => {
  const cards = BOX.cards.map((c) => ({ ...c }));
  const i = cards.findIndex((c) => c.kind === "trainer" && c.count >= 2);
  cards[i].count -= 1;
  cards.push({ kind: "trainer", name: "グレートキャッチャーネット", count: 1 });
  for (const key of ["you", "cpu"]) {
    const b = boardFor(key, key === "you" ? { youCards: cards } : { cpuCards: cards });
    const side = b.S[key];
    const names = [...side.deck, ...side.hand, ...side.prizes, ...(side.active ? [side.active] : []), ...side.bench].map((c) => c.name);
    assert.equal(names.filter((n) => n === "グレートキャッチャーネット").length, 0, key);
    assert.equal(names.filter((n) => n === NET).length, 1, key);
  }
});
