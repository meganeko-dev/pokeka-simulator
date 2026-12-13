// 修正依頼1（docs/cpu-fix-request-1-2026-12-13.md）の受け入れ条件のテスト。
// 実際のエンジン（index.html＋js/）を画面なしで動かし、盤面を直接作って確かめる。
// シードは動作確認用の範囲（11〜9,999）だけを使う（docs/experiments/ledger.md）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { WRAPPERS } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed } from "../../tools/selfplay/setup.mjs";
import { validateCardSeedFile } from "../src/validator.mjs";
import { matchesFilter } from "../src/search-prototype.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const deck = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const DRAPA = deck("dragapult-fire-v1");
const BOX = deck("basicbox-v3");
const SEED = JSON.parse(fs.readFileSync(path.join(ROOT, "card-db/seed/decks-3-seed.json"), "utf8"));
const action = (id) => SEED.actions.find((a) => a.id === id);

const pokemon = (name) => ({ name, kind: "pokemon" });
const energy = (name) => ({ name, kind: "energy" });
const trainer = (name) => ({ name, kind: "trainer" });
const FILL = () => Array.from({ length: 10 }, () => energy("基本超エネルギー"));

// 準備を済ませ、指定した側の番（2回目以降）にした実行環境を作る
function boardFor(key, seed = 3100) {
  const { win, ctrl } = createEngine(loaded);
  installSetupHelpers(win);
  runIn(win, WRAPPERS);
  win.__spDecks = {
    __you: { id: "__you", name: DRAPA.name, versions: [{ ver: 1, cards: DRAPA.cards }] },
    __cpu: { id: "__cpu", name: BOX.name, versions: [{ ver: 1, cards: BOX.cards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  setNewGameSeed(ctrl, seed);
  win.newGame();
  runSetup(win, ctrl, "you");
  const S = win.S;
  S.phase = key === "you" ? "自分の番" : "相手の番";
  S.turn = 4; S.you.ownTurns = 2; S.cpu.ownTurns = 2; S.attackBanFor = null;
  for (const k of ["you", "cpu"]) { S[k].supporterUsed = false; S[k].attachedTurn = false; }
  const drain = () => { for (let i = 0; i < 500 && ctrl.queue.length; i++) { const q = ctrl.queue; ctrl.queue = []; q.forEach((f) => f()); } };
  return { win, ctrl, S, drain };
}

// 自動側（autoSides）で手札のトレーナーを使う
function playTrainerAuto(b, key, cardName) {
  const side = b.S[key];
  side.hand.push(trainer(cardName));
  const r = b.win.applyMove(b.S, { type: "playTrainer", player: key, handIndex: side.hand.length - 1 });
  b.drain();
  return r;
}

function setBench(b, key, names) {
  const side = b.S[key];
  side.bench.splice(0);
  names.forEach((n) => side.bench.push(b.win.mkPoke(n, 1)));
}

// ---------- 1. なかよしポフィン ----------

test("ポフィン: seed のフィルタに HP70以下の条件とベンチの空きの上限がある", () => {
  const step = action("buddy-buddy-poffin#a1").effectProgram.steps[0];
  assert.equal(step.op, "searchDeck");
  assert.equal(step.filter.hpAtMost, 70);
  assert.equal(step.limitToBenchSpace, true);
  assert.ok(validateCardSeedFile(SEED).ok, "seed 全体が検証器を通る");
});

test("ポフィン: 検証器は hpAtMost と limitToBenchSpace の型を確かめる", () => {
  const bad = structuredClone(SEED);
  const st = bad.actions.find((a) => a.id === "buddy-buddy-poffin#a1").effectProgram.steps[0];
  st.filter.hpAtMost = "70";
  st.limitToBenchSpace = "yes";
  const r = validateCardSeedFile(bad);
  assert.equal(r.ok, false);
  const codes = r.errors.map((e) => e.code);
  assert.ok(codes.includes("filter-hp-at-most"), codes.join(","));
  assert.ok(codes.includes("search-deck-limit-bench"), codes.join(","));
});

test("ポフィン: 試作の matchesFilter も hpAtMost を解釈する", () => {
  const f = { category: "pokemon", isBasicPokemon: true, hpAtMost: 70 };
  assert.equal(matchesFilter({ category: "pokemon", isBasicPokemon: true, hp: 70 }, f), true);
  assert.equal(matchesFilter({ category: "pokemon", isBasicPokemon: true, hp: 80 }, f), false);
  assert.equal(matchesFilter({ category: "trainer" }, f), false);
});

test("ポフィン: 山札に HP70超のたねしかなければ、ベンチに出ない", () => {
  const b = boardFor("cpu");
  setBench(b, "cpu", []);
  b.S.cpu.deck = [pokemon("ファイヤー"), pokemon("キチキギスex"), pokemon("マシマシラ"), pokemon("モモワロウ"), ...FILL()];
  const r = playTrainerAuto(b, "cpu", "なかよしポフィン");
  assert.ok(r.ok, r.reason);
  assert.equal(b.S.cpu.bench.length, 0);
  assert.equal(b.S.cpu.deck.filter((c) => c.kind === "pokemon").length, 4, "山札のポケモンは減っていない");
});

test("ポフィン: HP70以下のたねは従来どおり最大2枚ベンチに出る", () => {
  const b = boardFor("cpu");
  setBench(b, "cpu", []);
  b.S.cpu.deck = [pokemon("ドラメシヤ"), pokemon("ファイヤー"), pokemon("ヤヤコマ"), pokemon("スボミー"), pokemon("キチキギスex"), ...FILL()];
  const r = playTrainerAuto(b, "cpu", "なかよしポフィン");
  assert.ok(r.ok, r.reason);
  const placed = b.S.cpu.bench.map((p) => p.name);
  assert.equal(placed.length, 2, placed.join(","));
  for (const n of placed) assert.ok(["ドラメシヤ", "ヤヤコマ", "スボミー"].includes(n), n);
});

test("ポフィン: ベンチの空きが1つなら1枚だけ出て、残りは山札に残る（手札に来ない）", () => {
  const b = boardFor("cpu");
  setBench(b, "cpu", ["ニャースex", "ラティアスex", "パオジアン", "メレシー"]);
  const limit = b.win.catalogBenchLimit(b.S, "cpu");
  assert.equal(limit - b.S.cpu.bench.length, 1, "前提: 空きは1つ");
  b.S.cpu.deck = [pokemon("ドラメシヤ"), pokemon("ヤヤコマ"), pokemon("スボミー"), ...FILL()];
  const handBefore = b.S.cpu.hand.length;
  playTrainerAuto(b, "cpu", "なかよしポフィン");
  assert.equal(b.S.cpu.bench.length, 5);
  assert.equal(b.S.cpu.deck.filter((c) => c.kind === "pokemon").length, 2, "選ばれなかった2枚は山札に残る");
  assert.equal(b.S.cpu.hand.length, handBefore, "ポフィンを使った分だけ減り、たねは手札に来ない（追加した1枚と相殺）");
});

test("ポフィン: 人が使うとき、選べる上限はベンチの空きと HP条件で決まる", () => {
  const b = boardFor("you");
  b.S.autoSides = { you: false, cpu: true };
  setBench(b, "you", ["ドラメシヤ", "ドラメシヤ", "モモワロウ", "マシマシラ"]);
  b.S.you.deck = [pokemon("ヤヤコマ"), pokemon("スボミー"), pokemon("ファイヤー"), ...FILL()];
  b.S.you.hand.push(trainer("なかよしポフィン"));
  const r = b.win.applyMove(b.S, { type: "playTrainer", player: "you", handIndex: b.S.you.hand.length - 1 });
  assert.ok(r.ok, r.reason);
  const pd = b.S.pending;
  assert.ok(pd, "山札から選ぶ選択待ちになる");
  assert.equal(pd.max, 1, "空き1つなので最大1枚");
  const names = pd.candidates.map((c) => c.label || (c.value && c.value.name));
  assert.ok(!names.includes("ファイヤー"), "HP120 は候補に出ない: " + names.join(","));
});

// ポフィンの宣言要件（ゲートAレビュー 回答6。公式Q&A: ベンチがいっぱいなら使えない、4匹なら使えて1枚出す）
const poffinMove = (b, key) => {
  const v = b.win.projectView(b.S, key);
  return b.win.legalMoves(v, key).find((m) => m.type === "playTrainer" && m.cardName === "なかよしポフィン");
};

test("ポフィン: 宣言要件は seed にあり、ベンチの空き（実効上限から数える）が1以上", () => {
  const d = action("buddy-buddy-poffin#a1").declaration;
  assert.equal(d.kind, "benchSpaceAtLeast");
  assert.equal(d.value, 1);
  const bad = structuredClone(SEED);
  bad.actions.find((a) => a.id === "buddy-buddy-poffin#a1").declaration.value = 0;
  assert.equal(validateCardSeedFile(bad).ok, false, "value 0 は検査で落ちる");
});

test("ポフィン: ベンチが5匹（いっぱい）なら使えない（両側・人の操作も）", () => {
  for (const key of ["you", "cpu"]) {
    const b = boardFor(key);
    if (key === "you") b.S.autoSides = { you: false, cpu: true };
    setBench(b, key, ["ドラメシヤ", "ドラメシヤ", "モモワロウ", "マシマシラ", "スボミー"]);
    b.S[key].deck = [pokemon("ヤヤコマ"), pokemon("スボミー"), ...FILL()];
    b.S[key].hand.push(trainer("なかよしポフィン"));
    const m = poffinMove(b, key);
    assert.ok(m && m.legal === false, key + ": " + JSON.stringify(m));
    const deckBefore = b.S[key].deck.length;
    const r = b.win.applyMove(b.S, { type: "playTrainer", player: key, handIndex: b.S[key].hand.length - 1 });
    assert.ok(!r || r.ok === false, key + ": 使えてしまった");
    assert.equal(b.S[key].deck.length, deckBefore);
    assert.ok(b.S[key].hand.some((c) => c.name === "なかよしポフィン"), "手札に残る");
  }
});

test("ポフィン: ベンチが4匹なら使え、1枚だけ出る", () => {
  const b = boardFor("cpu");
  setBench(b, "cpu", ["ドラメシヤ", "ドラメシヤ", "モモワロウ", "マシマシラ"]);
  b.S.cpu.deck = [pokemon("ヤヤコマ"), pokemon("スボミー"), ...FILL()];
  b.S.cpu.hand.push(trainer("なかよしポフィン"));
  assert.equal(poffinMove(b, "cpu").legal, true);
  b.S.cpu.hand.pop();
  playTrainerAuto(b, "cpu", "なかよしポフィン");
  assert.equal(b.S.cpu.bench.length, 5);
});

test("ポフィン: ゼロの大空洞でベンチの上限が8なら、5匹でも使える（実効上限で数える）", () => {
  const b = boardFor("cpu");
  setBench(b, "cpu", ["テラパゴスex", "ドラメシヤ", "モモワロウ", "マシマシラ", "スボミー"].filter((n) => b.win.pk(n)));
  // テラスタルのポケモンがいれば上限8。いなければこのテストは前提が成り立たないので、上限を確かめてから見る
  b.S.stadium = "ゼロの大空洞";
  const hasTera = b.S.cpu.bench.some((p) => b.win.pk(p.name).terastal) || (b.S.cpu.active && b.win.pk(b.S.cpu.active.name).terastal);
  if (!hasTera) {
    const teraName = Object.keys(b.win.PK || {}).find((n) => b.win.PK[n].terastal);
    assert.ok(teraName, "前提: テラスタルのポケモンがカード表にある");
    setBench(b, "cpu", [teraName, "ドラメシヤ", "モモワロウ", "マシマシラ", "スボミー"]);
  }
  assert.equal(b.win.catalogBenchLimit(b.S, "cpu"), 8);
  b.S.cpu.deck = [pokemon("ヤヤコマ"), pokemon("スボミー"), ...FILL()];
  b.S.cpu.hand.push(trainer("なかよしポフィン"));
  assert.equal(poffinMove(b, "cpu").legal, true);
});

// ---------- 2. マイティチェンジ ----------

// バトル場のイルカマン（変化）が、自動側の「にげる」でベンチにもどる → マイティチェンジが誘発する
function mightyChangeOnce(withExInDeck) {
  const b = boardFor("cpu", 3200);
  const S = b.S;
  const shift = b.win.mkPoke("イルカマン（変化）", 1);
  shift.energies.push(b.win.makeAttachedEnergy(energy("基本水エネルギー")));
  S.cpu.active = shift;
  setBench(b, "cpu", ["ニャースex"]);
  S.cpu.deck = [...FILL(), ...(withExInDeck ? [pokemon("イルカマンex")] : []), energy("基本水エネルギー")];
  S.turnActions.retreated = false;
  b.win.renderAll(); // 誘発の検出は描画のたびにバトル場の入れ替わりを見る。いまのバトル場を覚えさせる
  const r = b.win.applyMove(S, { type: "retreat", player: "cpu", benchIndex: 0, auto: true });
  assert.ok(r.ok, r.reason);
  b.win.renderAll();
  b.drain();
  return { b, shift: S.cpu.bench.find((p) => p === shift) || S.cpu.bench[S.cpu.bench.length - 1] };
}

test("マイティチェンジ: CPU は山札の中身に関係なく、誘発したら使う（非公開情報だけを変えても判断が同じ）", () => {
  const withEx = mightyChangeOnce(true);
  const without = mightyChangeOnce(false);
  assert.equal(withEx.b.S.cpu.bench.some((p) => p.name === "イルカマンex"), true, "山札にいれば入れ替わる");
  assert.equal(withEx.shift.abilityUsed, true, "山札にいるとき使う");
  assert.equal(without.shift.abilityUsed, true, "山札にいなくても使う（判断が山札の中身で変わらない）");
});

test("マイティチェンジ: 山札にイルカマンexがいなければ不発で、選択待ちも残らず番を進められる", () => {
  const { b, shift } = mightyChangeOnce(false);
  assert.equal(shift.name, "イルカマン（変化）", "入れ替わらない");
  assert.equal(b.S.pending, null);
  assert.ok(b.win.logLines.some((l) => /マイティチェンジ/.test(l.text)), "使ったことがログに残る");
  const end = b.win.legalMoves(b.S, "cpu").find((m) => m.type === "endTurn");
  assert.ok(end && end.legal, "番を終えられる");
});

test("マイティチェンジ: CPU判断のコードは山札の中身を直接見ない", () => {
  const src = fs.readFileSync(path.join(ROOT, "js/catalog-engine.js"), "utf8");
  assert.ok(!/sd\.deck\.some\(function\(c\)\{return c\.name==='イルカマンex'\}\)/.test(src));
});

// ---------- 3. 山札サーチの同点処理 ----------

test("同点処理: 山札の順序だけを変えても、山札サーチの自動選択の結果が変わらない", () => {
  const base = [pokemon("ドラメシヤ"), pokemon("ヤヤコマ"), pokemon("スボミー"), pokemon("アチャモ"), pokemon("ノコッチ"), pokemon("ナミイルカ")];
  const orders = [[0, 1, 2, 3, 4, 5], [5, 4, 3, 2, 1, 0], [2, 0, 5, 1, 3, 4], [3, 5, 1, 4, 0, 2]];
  const results = orders.map((ord) => {
    const b = boardFor("cpu");
    setBench(b, "cpu", []);
    b.S.cpu.deck = [...FILL(), ...ord.map((i) => ({ ...base[i] }))];
    playTrainerAuto(b, "cpu", "なかよしポフィン");
    return b.S.cpu.bench.map((p) => p.name).sort().join(",");
  });
  assert.equal(new Set(results).size, 1, results.join(" / "));
});

// ---------- 4. ボスの指令 ----------

test("ボスの指令: 相手のベンチが空なら使えない（両側）、1匹いれば使える", () => {
  for (const key of ["you", "cpu"]) {
    const b = boardFor(key);
    const opp = key === "you" ? "cpu" : "you";
    b.S[key].hand.push(trainer("ボスの指令"));
    setBench(b, opp, []);
    const m = b.win.legalMoves(b.S, key).find((x) => x.type === "playTrainer" && x.cardName === "ボスの指令");
    assert.equal(m.legal, false, key + ": 相手のベンチが空");
    setBench(b, opp, ["ニャースex"]);
    const m2 = b.win.legalMoves(b.S, key).find((x) => x.type === "playTrainer" && x.cardName === "ボスの指令");
    assert.equal(m2.legal, true, key + ": 相手のベンチに1匹");
  }
});

test("ボスの指令: 人がタップしても、相手のベンチが空なら使われない（applyMove で止まる）", () => {
  const b = boardFor("you");
  b.S.autoSides = { you: false, cpu: true };
  setBench(b, "cpu", []);
  b.S.you.hand.push(trainer("ボスの指令"));
  const n = b.S.you.hand.length;
  const r = b.win.applyMove(b.S, { type: "playTrainer", player: "you", handIndex: n - 1 });
  assert.equal(r.ok, false);
  assert.equal(b.S.you.hand.length, n, "手札に残る");
  assert.equal(b.S.you.supporterUsed, false);
});

// ---------- 5. 公式文面 ----------

test("公式文面: 5枚の officialText が公式文面に差し替わり、照合済みになっている", () => {
  const expected = {
    "cyrano#a1": "自分の山札から「ポケモンex」を3枚まで選び、相手に見せて、手札に加える。そして山札を切る。",
    "bosss-orders#a1": "相手のベンチポケモンを1匹選び、バトルポケモンと入れ替える。",
    "ultra-ball#a1": "このカードは、自分の手札を2枚トラッシュしなければ使えない。自分の山札からポケモンを1枚選び、相手に見せて、手札に加える。そして山札を切る。",
    "buddy-buddy-poffin#a1": "自分の山札から、HPが「70」以下のたねポケモンを2枚まで選び、ベンチに出す。そして山札を切る。",
    "judge#a1": "おたがいのプレイヤーは、それぞれ手札をすべて山札にもどして切る。その後、それぞれ山札を4枚引く。",
  };
  for (const [id, text] of Object.entries(expected)) {
    const a = action(id);
    assert.equal(a.officialText, text, id);
    assert.equal(a.officialTextStatus, "verified-official", id);
    assert.match(a.sourceNote, /pokemon-card\.com/, id);
    assert.match(a.sourceNote, /2026-12-13/, id);
    const def = SEED.definitions.find((d) => d.definitionId === a.definitionId);
    assert.equal(def.fieldStatus.officialText, "confirmed-official", id);
  }
  assert.equal(SEED.actions.filter((a) => a.officialTextStatus === "app-recorded-summary").length, 0, "要約文面のままの行動は残っていない");
});
