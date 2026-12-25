// WP-2 準備: トラッカー照合の追加（既知の相手の手札は、公開された記録から説明できるか）。
// B7 で見つけた不具合1（公開された名前の記憶が失効せず、相手が見えないまま引いた同じ名前のカードを既知と数えた）の再発を見つける。
// シードは動作確認用の範囲（11〜9,999）だけを使う。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { WRAPPERS } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed } from "../../tools/selfplay/setup.mjs";
import { Tracker, attachTracker } from "../../tools/decision-env/observation.mjs";
import { samplePairs, checkTracker } from "../../tools/decision-env/observation-pairs.mjs";
import { HandProvenance } from "../../tools/decision-env/provenance.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const deckOf = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const A = deckOf("dragapult-fire-v2"), B = deckOf("basicbox-v3");
const card = (name, kind = "trainer") => ({ name, kind });

/** B7 の不具合1を戻す: 公開の記憶（pendingReveal）を失効させない。戻す関数を返す */
function reintroduceBug1() {
  const up = Tracker.prototype.update;
  Tracker.prototype.update = function (win) {
    if (this.v) for (const k of ["you", "cpu"]) if (this.v[k]) for (const x of this.v[k].pendingReveal) x.ttl = 99;
    return up.call(this, win);
  };
  return () => { Tracker.prototype.update = up; };
}

/** 準備を済ませた盤面（you は Basic Box、cpu はドラパルトv2）。トラッカーと出所の記録をつなぐ */
function board(seed) {
  const { win, ctrl } = createEngine(loaded);
  installSetupHelpers(win);
  runIn(win, WRAPPERS);
  win.__spDecks = {
    __you: { id: "__you", name: B.name, versions: [{ ver: 1, cards: B.cards }] },
    __cpu: { id: "__cpu", name: A.name, versions: [{ ver: 1, cards: A.cards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  const tracker = new Tracker({ you: B.cards, cpu: A.cards });
  attachTracker(win, tracker);
  setNewGameSeed(ctrl, seed);
  win.newGame();
  runSetup(win, ctrl, "you");
  const S = win.S;
  S.phase = "相手の番"; S.turn = 5; S.you.ownTurns = 2; S.cpu.ownTurns = 3;
  tracker.update(win);
  const prov = new HandProvenance(win).attach();
  prov.boundary();
  return { win, S, tracker, prov };
}

/** 不具合1の場面: cpu が自分のカードを公開して手札に加え、何度か出入りの後、you が同じ名前を見えないまま引く。行動ごとに区切る */
function bug1Scene(b) {
  const { win, S, tracker, prov } = b;
  win.addLog("sys", "ボスの指令 を公開した", "public"); // エンジンの revealCards と同じ形
  S.cpu.hand.push(card("ボスの指令")); tracker.update(win); prov.boundary();
  for (let i = 0; i < 4; i++) { S.cpu.hand.push(S.cpu.deck.pop()); tracker.update(win); prov.boundary(); }
  S.you.hand.push(card("ボスの指令")); tracker.update(win); prov.boundary();
}

test("トラッカー照合（出所）: 不具合1を戻すと、既知の相手の手札が公開の記録から説明できないことを見つける。今のトラッカーでは何も出ない", () => {
  // 今のトラッカー
  const ok = board(3914);
  bug1Scene(ok);
  assert.deepEqual(checkTracker(ok.win, ok.tracker, "cpu", ok.prov), []);
  // 不具合1を戻したトラッカー
  const restore = reintroduceBug1();
  try {
    const b = board(3914);
    bug1Scene(b);
    const known = b.tracker.view(b.win, "cpu").oppKnownHand.cards;
    assert.deepEqual(known, [{ name: "ボスの指令", count: 1 }], "戻した不具合で、引いたカードを既知と数える");
    assert.deepEqual(checkTracker(b.win, b.tracker, "cpu"), [], "これまでの照合（本当の手札にあるか）は通ってしまう");
    const bad = checkTracker(b.win, b.tracker, "cpu", b.prov);
    assert.deepEqual(bad, ["oppKnownHand provenance ボスの指令x1 > explained 0"]);
  } finally { restore(); }
});

test("トラッカー照合（出所）: 公開して手札に加えたカード（ポケギア3.0）と、公開の場所から手札に戻ったカードは説明できる", () => {
  const b = board(3913); // ポケギア3.0 でサポートが見つかるシード（decision-env-b6.test.mjs と同じ）
  const { win, S, tracker, prov } = b;
  const before = S.you.hand.length;
  win.applyTrainer("ポケギア3.0", "you"); tracker.update(win); prov.boundary();
  const added = S.you.hand.slice(before).map((c) => c.name);
  assert.equal(added.length, 1);
  assert.deepEqual(prov.explainedBag("you"), { [added[0]]: 1 });
  assert.deepEqual(checkTracker(win, tracker, "cpu", prov), []);
  // トラッシュ（公開の場所）から手札へ戻す
  const t = S.you.trash.length ? S.you.trash[S.you.trash.length - 1] : null;
  if (t) {
    S.you.trash.pop(); S.you.hand.push(t); tracker.update(win); prov.boundary();
    assert.equal(prov.explainedBag("you")[t.name] >= 1, true);
  }
});

test("トラッカー照合（出所）: 自己対戦の判断の点で、今のトラッカーは説明できない既知を持たない。不具合1を戻すと見つかる", () => {
  const seeds = [9700];
  const r = samplePairs({ root: ROOT, loaded, seeds, perGame: 2 });
  assert.deepEqual(r.trackerBad, []);
  assert.ok(r.provenance.arrivals > 0 && r.provenance.explainedLine > 0, JSON.stringify(r.provenance));
  const restore = reintroduceBug1();
  try {
    const rb = samplePairs({ root: ROOT, loaded, seeds, perGame: 2 });
    assert.ok(rb.trackerBad.length > 0, "戻した不具合が見つかる");
    assert.ok(rb.trackerBad.every((x) => x.bad.every((m) => m.startsWith("oppKnownHand provenance"))), JSON.stringify(rb.trackerBad.slice(0, 2)));
  } finally { restore(); }
});
