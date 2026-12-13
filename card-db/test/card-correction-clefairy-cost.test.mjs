// カード修正: リーリエのピッピex「フルムーンロンド」のワザコスト
// （definitionId: lillies-clefairy-ex、SV9-033）
// 公式カードDB（SV9 033/100）・TCGdex SV9-033: コストは超・無色、
// ダメージ 20＋「おたがいのベンチポケモンの数×20ダメージ追加。」
// seed が超1個のみだったため、基本超エネルギー1個で使えてしまう実機バグ
// （2026-12-13 ユーザー報告）が出ていた。seed・スナップショット由来の
// エンジンカード表・実際の合法手判定を確かめる。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { WRAPPERS } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed } from "../../tools/selfplay/setup.mjs";
import { validateCostSpec } from "../src/validator.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const deck = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const DRAPA = deck("dragapult-fire-v1");
const BOX = deck("basicbox-v3");
const SEED = JSON.parse(fs.readFileSync(path.join(ROOT, "card-db/seed/decks-3-seed.json"), "utf8"));
const CLEFAIRY = "リーリエのピッピex";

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
  return { win, ctrl, S };
}

function rondoMove(energyNames) {
  const b = boardFor();
  const y = b.S.you;
  y.active = b.win.mkPoke(CLEFAIRY, 1);
  for (const name of energyNames) {
    y.active.energies.push(b.win.makeAttachedEnergy({ name, kind: "energy" }));
  }
  const view = b.win.projectView(b.S, "you");
  return b.win.legalMoves(view, "you").find((m) => m.type === "attack" && m.attackName === "フルムーンロンド");
}

test("ピッピex: seed のフルムーンロンドは超・無色（公式照合済み）", () => {
  const a = SEED.actions.find((x) => x.id === "lillies-clefairy-ex#a2");
  assert.equal(a.name, "フルムーンロンド");
  assert.deepEqual(a.costs, [{ kind: "energy", energy: { count: 2, types: ["psychic", "colorless"] } }]);
  assert.equal(a.damage.base, 20);
});

test("ピッピex: エンジンのカード表でもコストは超・無色", () => {
  const b = boardFor();
  const atk = b.win.pk(CLEFAIRY).attacks.find((x) => x.n === "フルムーンロンド");
  assert.deepEqual(Array.from(atk.cost), ["psychic", "colorless"]);
});

test("ピッピex: 基本超エネルギー1個だけではフルムーンロンドを使えない", () => {
  const move = rondoMove(["基本超エネルギー"]);
  assert.ok(move, "ワザ自体は候補に出る");
  assert.equal(move.legal, false);
});

test("ピッピex: 超＋任意のエネルギー2個ではフルムーンロンドを使える", () => {
  assert.equal(rondoMove(["基本超エネルギー", "基本草エネルギー"]).legal, true);
  assert.equal(rondoMove(["基本草エネルギー", "基本超エネルギー"]).legal, true);
  // 超が無い2個では使えない
  assert.equal(rondoMove(["基本草エネルギー", "基本草エネルギー"]).legal, false);
});

test("バリデータ: energy.count と types の長さの食い違いを弾く", () => {
  const bad = validateCostSpec({ kind: "energy", energy: { count: 2, types: ["psychic"] } });
  assert.equal(bad.ok, false);
  const good = validateCostSpec({ kind: "energy", energy: { count: 2, types: ["psychic", "colorless"] } });
  assert.equal(good.ok, true);
});
