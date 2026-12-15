import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-13 おまつりおんど対応で追加した11種の宣言を確認する
   （代表リスト: 2026-12-12シティリーグ東京都オープン優勝、
   デッキコード LnQnLg-6fc51M-nQ9LNN、公式デッキシートで60枚確認。
   カジッチュはSV8a-008版のみ登録。SV5a-077版はワザが異なる同名別カードで
   ブロッカーとして記録し追加していない） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);
const IDS = ["goldeen", "seaking", "applin", "dipplin", "grookey", "thwackey",
  "rellor", "rabsca", "tool-scrapper", "brave-bangle", "gladions-final-battle"];
// 公式カードID未確認でTCGdex出典のみの3種
const TCGDEX_ONLY = ["applin", "grookey", "rellor"];

test("追加11種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  for (const id of IDS) {
    assert.ok(def(id), id);
    assert.ok(def(id).verificationSources.length > 0, id);
    assert.ok(def(id).regulationMarks.length > 0, id);
    if (!TCGDEX_ONLY.includes(id)) {
      assert.ok(def(id).verificationSources.some((s) => s.source === "official-card-db"), id);
    }
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("おまつりおんど持ち3種: 特性は未実装、アズマオウはドロー、カミッチュはベンチ数式", () => {
  const go = def("goldeen");
  assert.equal(go.hp, 50);
  assert.deepEqual(go.types, ["water"]);
  assert.equal(go.retreatCost, 1);
  assert.deepEqual(go.weakness, { type: "lightning", modifier: "x2" });
  assert.equal(act("goldeen#a1").effectProgram, null);
  assert.ok(act("goldeen#a1").sourceNote.includes("未実装"));
  assert.equal(act("goldeen#a2").damage.base, 10);
  assert.equal(act("goldeen#a2").effectProgram, null); // うずしお追加効果は未実装
  const se = def("seaking");
  assert.equal(se.hp, 110);
  assert.equal(se.stage, "stage1");
  assert.equal(se.evolvesFrom, "トサキント");
  assert.equal(act("seaking#a1").effectProgram, null);
  assert.equal(act("seaking#a2").damage.base, 60);
  assert.deepEqual(act("seaking#a2").costs[0].energy.types, ["colorless"]);
  assert.equal(act("seaking#a2").effectProgram.steps[0].op, "draw");
  const di = def("dipplin");
  assert.equal(di.hp, 80);
  assert.equal(di.evolvesFrom, "カジッチュ");
  assert.equal(di.retreatCost, 2);
  assert.equal(act("dipplin#a1").effectProgram, null);
  assert.deepEqual(act("dipplin#a2").damage, {
    base: 0,
    formula: { op: "addPerCount", per: 20, count: { kind: "pokemonInZone", side: "self", zone: "bench" } },
  });
});

test("カジッチュはSV8a版（草・しるをとばす20）のみ登録され同名定義は1件", () => {
  const ap = def("applin");
  assert.equal(ap.hp, 40);
  assert.deepEqual(ap.types, ["grass"]);
  assert.equal(ap.retreatCost, 1);
  assert.deepEqual(ap.weakness, { type: "fire", modifier: "x2" });
  assert.equal(act("applin#a1").name, "しるをとばす");
  assert.equal(act("applin#a1").damage.base, 20);
  assert.equal(seed.definitions.filter((d) => d.name === "カジッチュ").length, 1);
  assert.ok(ap.regulationMarksNote.includes("SV5a-077"));
});

test("サルノリ／バチンキー: ドンドンだいこはバトルポケモンの「おまつりおんど」が条件（第2弾 2b）、ワザは草コスト", () => {
  const gr = def("grookey");
  assert.equal(gr.hp, 70);
  assert.equal(gr.retreatCost, 1);
  assert.equal(act("grookey#a1").damage.base, 10);
  assert.deepEqual(act("grookey#a2").costs[0].energy.types, ["grass", "grass"]);
  assert.equal(act("grookey#a2").damage.base, 30);
  const th = def("thwackey");
  assert.equal(th.hp, 100);
  assert.equal(th.evolvesFrom, "サルノリ");
  assert.equal(th.retreatCost, 2);
  assert.deepEqual(act("thwackey#a1").declaration.target.filter, { hasAbility: "おまつりおんど" });
  assert.equal(act("thwackey#a2").damage.base, 50);
});

test("シガロコは反動10、ベラカスはベンチ置換宣言と相手エネルギー数式", () => {
  const re = def("rellor");
  assert.equal(re.hp, 50);
  assert.equal(act("rellor#a1").damage.base, 30);
  assert.deepEqual(act("rellor#a1").costs[0].energy.types, ["colorless"]);
  assert.equal(act("rellor#a1").effectProgram.steps[0].op, "damage");
  const ra = def("rabsca");
  assert.equal(ra.hp, 70);
  assert.equal(ra.evolvesFrom, "シガロコ");
  assert.equal(ra.retreatCost, 1);
  const shield = act("rabsca#a1").continuousEffects[0];
  assert.equal(shield.kind, "replacement");
  assert.equal(shield.replaces.event, "attackDamageOrEffect");
  assert.equal(shield.appliesTo.zone, "bench");
  assert.equal(shield.appliesTo.filter, undefined); // ルールを持つポケモンも対象
  assert.deepEqual(act("rabsca#a2").damage, {
    base: 10,
    formula: { op: "addPerCount", per: 30, count: { kind: "attachedEnergyOnActive", side: "opponent" } },
  });
});

test("トレーナーズ: ツールスクラッパーはAST、ブレイブバングルは未実装、グラジオは宣言要件＋80", () => {
  assert.equal(def("tool-scrapper").subCategory, "グッズ");
  const steps = act("tool-scrapper#a1").effectProgram.steps;
  assert.deepEqual(steps.map((s) => s.op), ["chooseCards", "discard"]);
  assert.equal(steps[0].from.owner, "both");
  assert.equal(steps[0].from.zone, "attached");
  assert.equal(steps[0].filter.subCategory, "ポケモンのどうぐ");
  assert.equal(def("brave-bangle").subCategory, "ポケモンのどうぐ");
  assert.equal(act("brave-bangle#a1").effectProgram, null);
  assert.ok(act("brave-bangle#a1").sourceNote.includes("未実装"));
  assert.equal(def("gladions-final-battle").subCategory, "サポート");
  const gl = act("gladions-final-battle#a1");
  assert.equal(gl.declaration.kind, "and"); // 手札ちょうど1枚
  const mod = gl.effectProgram.steps[0].effect;
  assert.equal(mod.modify.field, "damage");
  assert.equal(mod.modify.value.amount, 80);
  assert.equal(mod.appliesTo.filter.isPokemonEx, false);
});

test("festival-lead-v1 デッキJSONは60枚で全カード名がseedで解決できる", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/festival-lead-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.cards.reduce((s, c) => s + c.count, 0), 60);
  assert.equal(deck.estimated, false);
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(c.name), c.name);
  const ace = deck.cards.filter((c) =>
    seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["シークレットボックス", 1]]);
});
