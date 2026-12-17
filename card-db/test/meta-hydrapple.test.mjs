import test from "node:test";
import assert from "node:assert/strict";
import { currentName } from "./helpers/card-names.mjs";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-15 カミツオロチexデッキ対応で追加した1種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ トレカステーション佐鳴台店 優勝、
   なすおーじ選手、デッキコード J8DG8x-3IlMrW-888cxY、公式デッキシート
   印刷ページで60枚を確認。不足1種 / 2行動を追加し、272→273種、386→388行動。
   ACE SPECはアンフェアスタンプ1枚（既収録、isAceSpec: true／deckLimit: null の
   既知の不整合は未修正）。カジッチュSV6版・チコリータM1S版・ベイリーフMC版は
   同名別文面ブロッカーとして既存定義に解決する） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);
const deck = JSON.parse(fs.readFileSync(new URL("../../tools/selfplay/decks/hydrapple-v1.json", import.meta.url), "utf8"));

test("カミツオロチexが存在し、公式出典とレギュレーションを持ち、seed全体がバリデータを通過する", () => {
  const d = def("hydrapple-ex");
  assert.ok(d);
  assert.equal(d.name, "カミツオロチex");
  assert.equal(d.category, "pokemon");
  assert.equal(d.stage, "stage2");
  assert.equal(d.hp, 330);
  assert.deepEqual(d.types, ["grass"]);
  assert.equal(d.evolvesFrom, "カミッチュ");
  assert.equal(d.retreatCost, 3);
  assert.equal(d.prizeValue, 2);
  assert.deepEqual(d.weakness, { type: "fire", modifier: "x2" });
  assert.equal(d.resistance, null);
  assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === "46175"));
  assert.deepEqual(d.regulationMarks, ["H"]);
  assert.equal(d.isAceSpec, false);
  assert.equal(d.deckLimit, null);
  assert.equal(d.fieldStatus.hp, "confirmed-official");
  assert.equal(d.fieldStatus.resistance, "confirmed-none-official");
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("じゅくせいチャージはAST宣言済み（手札の基本草エネルギー選択→つける→30回復）", () => {
  const a = act("hydrapple-ex#a1");
  assert.equal(a.kind, "ability");
  assert.equal(a.trigger.type, "activated");
  assert.equal(a.usageLimit.max, 1);
  assert.ok(a.effectProgram);
  const steps = JSON.stringify(a.effectProgram);
  assert.ok(steps.includes("attachEnergy"));
  assert.ok(steps.includes('"heal"'));
  assert.ok(a.officialText.includes("基本草エネルギー"));
});

test("みつあめストームは場全体の草エネルギー×30（第2弾 2a で宣言）", () => {
  const a = act("hydrapple-ex#a2");
  assert.equal(a.kind, "attack");
  assert.equal(a.damage.base, 30);
  assert.deepEqual(a.damage.formula.count, { kind: "attachedEnergy", side: "self", zone: "field", types: ["grass"] });
  assert.ok(a.officialText.includes("草エネルギーの数×30"));
  assert.ok(a.sourceNote.includes("attachedEnergyInPlay"));
});

test("代表リスト60枚がすべて名前解決でき、ACE SPECはアンフェアスタンプ1枚", () => {
  const byName = new Map(seed.definitions.map((d) => [d.name, d]));
  assert.equal(deck.cards.reduce((sum, c) => sum + c.count, 0), 60);
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "J8DG8x-3IlMrW-888cxY");
  let aceCount = 0;
  for (const c of deck.cards) {
    const d = byName.get(currentName(c.name));
    assert.ok(d, c.name);
    if (d.isAceSpec) aceCount += c.count;
  }
  assert.equal(aceCount, 1);
  assert.equal(byName.get("アンフェアスタンプ").isAceSpec, true);
});
