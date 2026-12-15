// 修正依頼（docs/simulator-bug-fix-request-2026-12-15.md 第1節）: バトルポケモンが場を離れる効果のあとの繰り上げ。
// 同じ形の効果はカタログに2つ: ニャースexのワザ「しっぽをまく」（自分を手札へ）と、ノココッチの特性「にげあしドロー」（自分を山札へ）。
// きぜつではないのでサイドは取られない。ベンチがいれば持ち主が繰り上げ、いなければ場に出せないので負け。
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

function board(seed = 3910) {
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
  S.cpu.active.hp = 99999; // 相手のバトル場がきぜつしないようにする
  const drain = () => { for (let i = 0; i < 500 && ctrl.queue.length; i++) { const q = ctrl.queue; ctrl.queue = []; q.forEach((f) => f()); } };
  return { win, ctrl, S, drain };
}
const log = (b) => Array.from(b.win.logLines, (l) => l.text);

// 自分（you）のバトル場をニャースex（無色3個）にし、ベンチを bench に並べて「しっぽをまく」を使う
function tailFlee(b, bench) {
  const y = b.S.you;
  y.active = b.win.mkPoke("ニャースex", 1);
  for (let k = 0; k < 3; k++) y.active.energies.push(b.win.makeAttachedEnergy({ name: "基本炎エネルギー", kind: "energy" }));
  y.bench = bench.map((n) => b.win.mkPoke(n, 1));
  const view = b.win.projectView(b.S, "you");
  const atk = b.win.legalMoves(view, "you").find((m) => m.type === "attack" && m.legal && m.attackName === "しっぽをまく");
  assert.ok(atk, "しっぽをまくが使える");
  const prizesCpu = b.S.cpu.prizes.length;
  const r = b.win.applyMove(b.S, { type: "attack", player: "you", attackIndex: atk.attackIndex });
  assert.ok(r.ok, JSON.stringify(r));
  b.drain();
  return { prizesCpu };
}

test("しっぽをまく（人）: ベンチから出すポケモンを選ぶ待ちになり、選んだポケモンがバトル場に出る", () => {
  const b = board();
  const { prizesCpu } = tailFlee(b, ["ドラメシヤ", "スボミー"]);
  const pd = b.S.pending;
  assert.ok(pd && pd.kind === "promote" && pd.responder === "you", "繰り上げの選択待ち: " + JSON.stringify(pd && pd.kind));
  assert.equal(b.S.you.active, null);
  assert.ok(b.S.you.hand.some((c) => c.name === "ニャースex"), "ニャースexは手札にもどった");
  assert.equal(b.S.you.hand.filter((c) => c.name === "基本炎エネルギー").length >= 3, true, "ついていたエネルギーも手札にもどった");
  const pick = pd.candidates.find((c) => c.label.startsWith("スボミー"));
  b.win.completePending([pick.value]);
  b.drain();
  assert.ok(log(b).some((t) => t.includes("自分 ベンチから スボミー をバトル場に出した")));
  assert.equal(b.S.cpu.prizes.length, prizesCpu, "きぜつではないので相手はサイドを取らない");
  assert.ok(!b.S.over);
});

test("しっぽをまく: ベンチが空なら、場に出せないので負け", () => {
  const b = board();
  tailFlee(b, []);
  assert.ok(b.S.over, "試合が終わる");
  assert.equal(b.S.you.active, null);
  assert.ok(log(b).some((t) => /対戦終了：相手 の勝利/.test(t)), log(b).slice(-5).join("\n"));
});

test("しっぽをまく（自動側）: 方針の繰り上げで選ぶ（既定はにげるコスト0を保留して出す）", () => {
  const b = board();
  b.S.autoSides = { you: true, cpu: true };
  tailFlee(b, ["ドラメシヤ", "スボミー"]);
  assert.ok(!b.S.pending || b.S.pending.kind !== "promote", "自動側は選択待ちにならない");
  assert.equal(b.S.you.active && b.S.you.active.name, "スボミー");
  assert.ok(log(b).some((t) => t.includes("自分 ベンチから スボミー をバトル場に出した")));
});

test("しっぽをまく（自動側）: 方針を先頭にすると、ベンチの先頭が出る", () => {
  const b = board();
  b.S.autoSides = { you: true, cpu: true };
  const base = JSON.parse(runIn(b.win, "JSON.stringify(CPU_POLICY_BASELINE)"));
  base.promote = Object.assign({}, base.promote, { attackKO: "front" });
  runIn(b.win, "window.CPU_POLICIES={you:" + JSON.stringify(base) + "};");
  tailFlee(b, ["ドラメシヤ", "スボミー"]);
  assert.equal(b.S.you.active && b.S.you.active.name, "ドラメシヤ");
});

// ノココッチ（にげあしドロー）をバトル場に置いて特性を使う
function fleeDraw(b, bench) {
  const y = b.S.you;
  y.active = b.win.mkPoke("ノココッチ", 1);
  y.bench = bench.map((n) => b.win.mkPoke(n, 1));
  const view = b.win.projectView(b.S, "you");
  const ab = b.win.legalMoves(view, "you").find((m) => m.type === "useAbility" && m.legal && m.zone === "active");
  assert.ok(ab, "にげあしドローが使える");
  const r = b.win.applyMove(b.S, ab);
  assert.ok(r.ok, JSON.stringify(r));
  b.drain();
}

test("にげあしドロー（人）: バトル場から使うと、繰り上げの選択待ちになる", () => {
  const b = board();
  fleeDraw(b, ["ドラメシヤ"]);
  assert.equal(b.S.you.active, null);
  assert.ok(b.S.pending && b.S.pending.kind === "promote");
  b.win.completePending([b.S.pending.candidates[0].value]);
  b.drain();
  assert.equal(b.S.you.active && b.S.you.active.name, "ドラメシヤ");
  assert.ok(!b.S.over);
});

test("にげあしドロー: ベンチが空なら、場に出せないので負け", () => {
  const b = board();
  fleeDraw(b, []);
  assert.ok(b.S.over, "試合が終わる");
  assert.ok(log(b).some((t) => t.includes("対戦終了：相手 の勝利")));
});
