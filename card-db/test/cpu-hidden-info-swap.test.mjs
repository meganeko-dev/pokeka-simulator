// 非公開情報の入れ替えテスト（docs/cpu-policy-design-2026-12-13.md 第5.3節・第9節）。
// 同じ盤面を2つ作り、非公開情報だけを変えて、同じトレーナーを自動側で使わせ、自分の側の結果
// （手札・場・トラッシュの名前、山札の中身）と相手の場が同じことを確かめる。
//
// 変える非公開情報:
//   いつも   : 相手の手札（山札の札と入れ替える）、相手のサイド（山札の札と入れ替える）、相手の山札の順序、
//              自分のサイドの順序
//   ドローなし: 自分の山札の順序（ドローのある効果は、引く札が変わるのは正しいので変えない）
//   ドローもサーチもなし: 自分のサイドの中身（山札の札と入れ替える。サーチの候補は変えない）
// 対象: 評価用デッキ2つのトレーナーのうち、効果プログラムに自動選択（searchDeck / chooseCards /
//       choosePokemon / chooseTarget / 任意効果）があるもの。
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
const SEED = JSON.parse(fs.readFileSync(path.join(ROOT, "card-db/seed/decks-3-seed.json"), "utf8"));
const SELECT_OPS = new Set(["searchDeck", "chooseCards", "choosePokemon", "chooseTarget", "optional", "chooseOption", "chooseNumber"]);

function opsOf(name) {
  const def = SEED.definitions.find((d) => d.name === name);
  const ops = new Set();
  const walk = (x) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== "object") return;
    if (typeof x.op === "string") ops.add(x.op);
    if (x.selectionRequirement === "optional") ops.add("optional");
    Object.values(x).forEach(walk);
  };
  (def?.actions || []).forEach((id) => walk(SEED.actions.find((a) => a.id === id)?.effectProgram));
  return ops;
}

function board(seed) {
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
  const drain = () => { for (let i = 0; i < 500 && ctrl.queue.length; i++) { const q = ctrl.queue; ctrl.queue = []; q.forEach((f) => f()); } };
  return { win, ctrl, S: win.S, drain };
}

// 自分の番にし、効果が使える材料（トラッシュのポケモンと基本エネルギー、エネルギーのついたベンチ）を置く
function prepare(b, key) {
  const S = b.S, me = S[key];
  S.phase = key === "you" ? "自分の番" : "相手の番";
  S.turn = 6; S.you.ownTurns = 3; S.cpu.ownTurns = 3; S.attackBanFor = null;
  for (const k of ["you", "cpu"]) { S[k].supporterUsed = false; S[k].attachedTurn = false; }
  // 山札から、ポケモン1枚と基本エネルギー2枚をトラッシュへ（中身は山札の札なので、2つの盤面で同じ）
  const take = (pred) => { const i = me.deck.findIndex(pred); return i >= 0 ? me.deck.splice(i, 1)[0] : null; };
  [take((c) => c.kind === "pokemon"), take((c) => c.kind === "energy"), take((c) => c.kind === "energy")].forEach((c) => c && me.trash.push(c));
  // 相手のベンチにも1匹（引きずり出しの対象）
  const opp = S[key === "you" ? "cpu" : "you"];
  if (!opp.bench.length) { const i = opp.deck.findIndex((c) => c.kind === "pokemon" && b.win.isBasicPokemon(c.name)); if (i >= 0) opp.bench.push(b.win.mkPoke(opp.deck.splice(i, 1)[0].name, 1)); }
}

const reverse = (a) => { const r = a.slice().reverse(); a.splice(0, a.length, ...r); };
function exchange(a, b) { // a の各札を b の末尾側の札と入れ替える
  for (let i = 0; i < a.length && b.length - 1 - i >= 0; i++) { const j = b.length - 1 - i; const t = a[i]; a[i] = b[j]; b[j] = t; }
}
function perturb(b, key, { ownDeck, ownPrizeContents }) {
  const S = b.S, me = S[key], opp = S[key === "you" ? "cpu" : "you"];
  exchange(opp.hand, opp.deck);
  // サイドは山札の先頭側の札と入れ替える（手札と入れ替えた末尾側とは重ならない）
  reverse(opp.deck); exchange(opp.prizes, opp.deck); reverse(opp.deck);
  reverse(opp.deck);
  reverse(me.prizes);
  if (ownPrizeContents) exchange(me.prizes, me.deck);
  if (ownDeck) reverse(me.deck);
}

const names = (arr) => arr.map((c) => c.name);
const pokeSig = (p) => p ? `${p.name}[${(p.energies || []).length}e/${p.dmg || 0}d]` : null;
function signature(b, key) {
  const S = b.S, me = S[key], opp = S[key === "you" ? "cpu" : "you"];
  return {
    hand: names(me.hand).sort(),
    active: pokeSig(me.active), bench: me.bench.map(pokeSig),
    trash: names(me.trash).sort(), deckAndPrizes: names(me.deck.concat(me.prizes)).sort(), // サイドの中身を山札と入れ替えるので、合わせて比べる
    oppActive: pokeSig(opp.active), oppBench: opp.bench.map(pokeSig),
  };
}

function playAuto(b, key, cardName) {
  const side = b.S[key];
  side.hand.push({ name: cardName, kind: "trainer" });
  const r = b.win.applyMove(b.S, { type: "playTrainer", player: key, handIndex: side.hand.length - 1 });
  b.drain();
  return r;
}

const CASES = [];
for (const [key, dk] of [["you", DRAPA], ["cpu", BOX]]) {
  const trainers = [...new Set(dk.cards.filter((c) => c.kind === "trainer" || (!c.kind && !/エネルギー$/.test(c.name))).map((c) => c.name))];
  for (const name of trainers) {
    const ops = opsOf(name);
    if (![...ops].some((o) => SELECT_OPS.has(o))) continue;
    CASES.push({ key, name, draw: ops.has("draw"), search: ops.has("searchDeck") });
  }
}

test("入れ替えテストの対象（評価用デッキのトレーナーのうち自動選択のあるもの）がある", () => {
  console.log("HIDDEN-SWAP-CASES " + JSON.stringify(CASES));
  assert.ok(CASES.length >= 8, CASES.map((c) => c.name).join(","));
});

const played = new Map();
for (const c of CASES) {
  test(`非公開情報を変えても自動選択は同じ: ${c.name}（${c.key}）`, () => {
    let n = 0;
    for (const seed of [3700, 3701, 3702, 3703, 3704, 3705]) {
      const b0 = board(seed), b1 = board(seed);
      prepare(b0, c.key); prepare(b1, c.key);
      perturb(b1, c.key, { ownDeck: !c.draw, ownPrizeContents: !c.draw && !c.search });
      // 前提: 公開情報（ビュー）は同じ
      const v0 = runIn(b0.win, `JSON.stringify(projectView(S,'${c.key}'))`);
      const v1 = runIn(b1.win, `JSON.stringify(projectView(S,'${c.key}'))`);
      const pub = (v) => { const o = JSON.parse(v); return JSON.stringify({ me: { hand: o[c.key].hand, active: o[c.key].active, bench: o[c.key].bench, trash: o[c.key].trash } }); };
      assert.equal(pub(v0), pub(v1), "前提: 自分の公開情報は同じ");
      const r0 = playAuto(b0, c.key, c.name), r1 = playAuto(b1, c.key, c.name);
      const ok0 = !(r0 && r0.ok === false), ok1 = !(r1 && r1.ok === false);
      assert.equal(ok0, ok1, `seed ${seed}: 使えるかどうかが変わった`);
      if (!ok0) continue;
      const s0 = JSON.parse(JSON.stringify(signature(b0, c.key))), s1 = JSON.parse(JSON.stringify(signature(b1, c.key))); // 実行環境の配列は別の realm なので、JSON で写す
      for (const k of Object.keys(s0)) assert.deepEqual(s1[k], s0[k], `seed ${seed}: ${k} が違う（変更前 ${JSON.stringify(s0[k])} / 変更後 ${JSON.stringify(s1[k])}）`);
      n++;
    }
    played.set(`${c.name}（${c.key}）`, n);
  });
}

test("入れ替えテストで実際に効果を解決した回数（作業ログ用）", () => {
  console.log("HIDDEN-SWAP-PLAYED " + JSON.stringify(Object.fromEntries(played)));
  const resolved = [...played.values()].filter((n) => n > 0).length;
  assert.ok(resolved >= Math.ceil(CASES.length / 2), "半分以上のカードで、少なくとも1回は効果を解決する");
});
