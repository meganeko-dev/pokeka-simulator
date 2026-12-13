// カード修正: オーガポンex（いどのめん）のテラスタル属性（definitionId: ogerpon-wellspring-mask-ex、SV6-038）
// 確認メモ docs/card-correction-verification-2026-12-12.md 第4節。
// 定義の isTerastal は 645821b（2026-12-12、公式カードDB 45729）で記録済み。ここでは
// 定義・エンジンのカード表・実際のワザ（ベンチにいるかぎりワザのダメージを受けない）を確かめる。
// シードは動作確認用の範囲（11〜9,999）。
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
const WELL = "オーガポンex（いどのめん）";

function boardFor(seed = 3810) {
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
  const drain = () => { for (let i = 0; i < 500 && ctrl.queue.length; i++) { const q = ctrl.queue; ctrl.queue = []; q.forEach((f) => f()); } };
  return { win, ctrl, S, drain };
}

// 人がキチキギスexの「クルーエルアロー」（相手のポケモン1匹に100）で、相手のベンチの target を狙う
function cruelArrowAtBench(target) {
  const b = boardFor();
  const y = b.S.you, c = b.S.cpu;
  y.active = b.win.mkPoke("キチキギスex", 1);
  for (let k = 0; k < 4; k++) y.active.energies.push(b.win.makeAttachedEnergy({ name: "基本超エネルギー", kind: "energy" }));
  c.bench.splice(0);
  c.bench.push(b.win.mkPoke(target, 1));
  c.active.hp = 99999; // バトル場がきぜつして試合が進まないようにする
  const view = b.win.projectView(b.S, "you");
  const atk = b.win.legalMoves(view, "you").find((m) => m.type === "attack" && m.legal && m.attackName === "クルーエルアロー");
  assert.ok(atk, "クルーエルアローが使える");
  const r = b.win.applyMove(b.S, { type: "attack", player: "you", attackIndex: atk.attackIndex });
  b.drain();
  let offered = false;
  for (let g = 0; g < 4 && b.S.pending; g++) {
    const pd = b.S.pending;
    const pick = (pd.candidates || []).find((x) => (x.label || "").includes(target));
    if (pick) offered = true;
    const chosen = pick || pd.candidates[0];
    b.win.completePending(pd.max > 1 ? [chosen.value] : chosen.value);
    b.drain();
  }
  const log = Array.from(b.win.logLines, (l) => l.text);
  return { r, offered, dmg: c.bench[0] ? c.bench[0].dmg : null, log };
}

test("いどのめん: 定義はテラスタルのポケモンex（公式照合済み）", () => {
  const d = SEED.definitions.find((x) => x.definitionId === "ogerpon-wellspring-mask-ex");
  assert.equal(d.name, WELL);
  assert.equal(d.isTerastal, true);
  assert.equal(d.isPokemonEx, true);
  assert.equal(d.isBasicPokemon, true);
  assert.equal(d.fieldStatus.isTerastal, "confirmed-official");
});

test("いどのめん: エンジンのカード表でもテラスタルになっている", () => {
  const b = boardFor();
  assert.equal(b.win.pk(WELL).terastal, true);
});

test("いどのめん: ベンチにいるとき、相手のワザ（クルーエルアロー）のダメージを受けない", () => {
  const o = cruelArrowAtBench(WELL);
  assert.ok(o.r.ok, o.r.reason);
  assert.ok(o.offered, "対象の候補には出る（選べるがダメージを受けない）");
  assert.equal(o.dmg, 0);
  // クルーエルアローの経路では理由は書かれず「0 ダメージ」とだけ出る（ログの文言は今回の対象外）
  assert.ok(o.log.some((t) => t.includes("クルーエルアロー") && t.includes(WELL) && t.includes("0 ダメージ")), "ログに0ダメージと出る");
});

test("いどのめん: 比較として、テラスタルでないベンチのポケモンex（ラティアスex）は同じワザで100ダメージを受ける", () => {
  const o = cruelArrowAtBench("ラティアスex");
  assert.ok(o.r.ok, o.r.reason);
  assert.equal(o.dmg, 100);
});
