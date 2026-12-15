// 修正依頼（docs/simulator-bug-fix-request-2026-12-15.md 第2節）: 2枚を選ぶ効果の、選ぶ順番の表示。
// アカマツ: 選択が2回あり、1枚目は手札、2枚目はポケモンにつける（見出しで示す）。
// 暗号マニアの解読（山札の上へ）・ハイダイ（山札の下へ）: 人が選んだ順の1つ目が、山札のいちばん上（下）になる。
// 表示だけの変更で、自動側（CPU・先読み）の選び方は変えない（基準の1,200戦のログ一致で確かめる）。
// シードは動作確認用の範囲（11〜9,999）だけを使う。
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

function board(seed = 3920) {
  const { win, ctrl } = createEngine(loaded);
  installSetupHelpers(win);
  runIn(win, WRAPPERS);
  win.__spDecks = {
    __you: { id: "__you", name: "you", versions: [{ ver: 1, cards: DRAPA.cards }] },
    __cpu: { id: "__cpu", name: "cpu", versions: [{ ver: 1, cards: BOX.cards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  setNewGameSeed(ctrl, seed);
  win.newGame();
  runSetup(win, ctrl, "you");
  const S = win.S;
  S.phase = "自分の番"; S.turn = 4; S.you.ownTurns = 2; S.cpu.ownTurns = 2; S.attackBanFor = null;
  S.autoSides = { you: false, cpu: true };
  for (const k of ["you", "cpu"]) { S[k].supporterUsed = false; S[k].attachedTurn = false; }
  const drain = () => { for (let i = 0; i < 500 && ctrl.queue.length; i++) { const q = ctrl.queue; ctrl.queue = []; q.forEach((f) => f()); } };
  return { win, ctrl, S, drain };
}
const log = (b) => Array.from(b.win.logLines, (l) => l.text);
function play(b, cardName) {
  const y = b.S.you;
  y.hand.push({ name: cardName, kind: "trainer" });
  const r = b.win.applyMove(b.S, { type: "playTrainer", player: "you", handIndex: y.hand.length - 1 });
  assert.ok(r.ok, JSON.stringify(r));
  b.drain();
}
// 候補から名前で1枚ずつ選ぶ（同じ名前が複数あれば先頭）
const pickByName = (pd, names) => names.map((n) => { const c = pd.candidates.find((x) => x.label === n); assert.ok(c, "候補にある: " + n); return c.value; });

test("暗号マニアの解読（人）: 選んだ順の1つ目が山札のいちばん上、2つ目がその下になり、画面とログに出る", () => {
  const b = board();
  const y = b.S.you;
  y.deck.push({ name: "ハイパーボール", kind: "trainer" }, { name: "ふしぎなアメ", kind: "trainer" });
  play(b, "暗号マニアの解読");
  const pd = b.S.pending;
  assert.equal(pd && pd.kind, "catalogPick");
  assert.equal(pd.catalogLabel, "暗号マニアの解読：山札から山札の上にもどすカードを選ぶ");
  assert.deepEqual([...pd.orderLabels], ["山札のいちばん上", "上から2枚目"]);
  b.win.completePending(pickByName(pd, ["ふしぎなアメ", "ハイパーボール"]));
  b.drain();
  const top = [...y.deck.slice(-2).reverse().map((c) => c.name)]; // 配列の末尾が山札の上
  assert.deepEqual(top, ["ふしぎなアメ", "ハイパーボール"]);
  assert.ok(log(b).some((t) => t.includes("暗号マニアの解読：選んだ順に 山札のいちばん上 ふしぎなアメ、上から2枚目 ハイパーボール")));
});

test("ハイダイ（人）: 選んだ順の1つ目が山札のいちばん下、2つ目がその上になる", () => {
  const b = board();
  const y = b.S.you;
  y.hand.splice(0, y.hand.length, { name: "ハイパーボール", kind: "trainer" }, { name: "ふしぎなアメ", kind: "trainer" }, { name: "基本炎エネルギー", kind: "energy" });
  play(b, "ハイダイ");
  const pd = b.S.pending;
  assert.equal(pd.catalogLabel, "ハイダイ：山札の下にもどすカードを選ぶ");
  assert.deepEqual([...pd.orderLabels], ["山札のいちばん下", "下から2枚目"]);
  b.win.completePending(pickByName(pd, ["ふしぎなアメ", "ハイパーボール"]));
  b.drain();
  assert.deepEqual([...y.deck.slice(0, 2).map((c) => c.name)], ["ふしぎなアメ", "ハイパーボール"]); // 配列の先頭が山札の下
});

test("アカマツ（人）: 1枚目は手札に加える、2枚目はポケモンにつける、と見出しで分かり、そのとおりになる", () => {
  const b = board();
  const y = b.S.you;
  y.deck.push({ name: "基本炎エネルギー", kind: "energy" }, { name: "基本超エネルギー", kind: "energy" });
  const fireInHand = y.hand.filter((c) => c.name === "基本炎エネルギー").length;
  play(b, "アカマツ");
  let pd = b.S.pending;
  assert.equal(pd.catalogLabel, "アカマツ（1枚目）：山札から手札に加える基本エネルギーを選ぶ");
  assert.equal(pd.orderLabels, null, "順番を選ぶ効果ではない");
  b.win.completePending(pickByName(pd, ["基本炎エネルギー"]));
  b.drain();
  pd = b.S.pending;
  assert.equal(pd.catalogLabel, "アカマツ（2枚目）：山札から自分のポケモンにつける基本エネルギーを選ぶ（1枚目とちがうタイプ）");
  assert.ok(!pd.candidates.some((c) => c.label === "基本炎エネルギー"), "1枚目と同じタイプは候補に無い");
  b.win.completePending(pickByName(pd, ["基本超エネルギー"]));
  b.drain();
  for (let g = 0; g < 3 && b.S.pending; g++) { b.win.completePending([b.S.pending.candidates[0].value]); b.drain(); } // つけるポケモンを選ぶ
  assert.equal(y.hand.filter((c) => c.name === "基本炎エネルギー").length, fireInHand + 1, "1枚目は手札");
  const field = [y.active].concat(y.bench);
  assert.ok(field.some((p) => p.energies.some((e) => b.win.attachedEnergyName(e) === "基本超エネルギー")), "2枚目はポケモンについた");
});

test("見出しを変えるのは、選択が2回ある効果と、山札の上・下へ順にもどす効果だけ（ポケパッドは今までどおり）", () => {
  const b = board();
  b.S.you.deck.push({ name: "ドラメシヤ", kind: "pokemon" });
  play(b, "ポケパッド");
  const pd = b.S.pending;
  assert.ok(pd && pd.kind === "catalogPick", "サーチの選択待ち");
  assert.equal(pd.catalogLabel, "山札から選ぶ（ポケパッド）");
  assert.equal(pd.orderLabels, null);
});

test("暗号マニアの解読（自動側）: 選んだカードを並べる順は今までどおり（選んだリストの最後が山札のいちばん上）", () => {
  const b = board();
  b.S.autoSides = { you: true, cpu: true };
  const y = b.S.you;
  play(b, "暗号マニアの解読");
  // 持ち主向けのログに、山札の上へ積んだ順（選んだリストの順）で名前が出る
  const line = log(b).find((t) => t.startsWith("自分 山札から山札の上へ："));
  assert.ok(line, log(b).slice(-6).join("\n"));
  const names = line.split("：")[1].split("・");
  assert.equal(names.length, 2);
  assert.deepEqual([...y.deck.slice(-2).map((c) => c.name)], names, "リストの順に積み、最後がいちばん上");
  assert.ok(!log(b).some((t) => t.includes("選んだ順に")), "自動側には順番のログを足さない");
});
