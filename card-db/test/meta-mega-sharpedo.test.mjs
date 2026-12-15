import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-15 メガサメハダーexデッキ対応で追加した3種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ バトロコミニ十和田店 優勝、ひかる選手、
   デッキコード ESXRMU-FjrTlS-2MyypS、公式デッキシート印刷ページで60枚を確認。
   不足3種 / 5行動を追加し、279→282種、397→402行動。
   ACE SPECはアンフェアスタンプ1枚（既収録、isAceSpec: true／deckLimit: null の
   既知の不整合は未修正）。同名別文面ブロッカーなし） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);
const deck = JSON.parse(fs.readFileSync(new URL("../../tools/selfplay/decks/mega-sharpedo-v1.json", import.meta.url), "utf8"));

test("キバニア／メガサメハダーex／シャリタツが存在し、公式出典とレギュレーションを持ち、seed全体がバリデータを通過する", () => {
  const expected = [
    ["carvanha", "キバニア", "basic", 70, ["darkness"], null, 1, 1, "48390", "I"],
    ["mega-sharpedo-ex", "メガサメハダーex", "stage1", 330, ["darkness"], "キバニア", 0, 3, "48504", "I"],
    ["tatsugiri", "シャリタツ", "basic", 70, ["dragon"], null, 1, 1, "48270", "H"],
  ];
  for (const [id, name, stage, hp, types, evolvesFrom, retreat, prize, officialId, reg] of expected) {
    const d = def(id);
    assert.ok(d, id);
    assert.equal(d.name, name);
    assert.equal(d.category, "pokemon");
    assert.equal(d.stage, stage);
    assert.equal(d.hp, hp);
    assert.deepEqual(d.types, types);
    assert.equal(d.evolvesFrom, evolvesFrom);
    assert.equal(d.retreatCost, retreat);
    assert.equal(d.prizeValue, prize);
    assert.equal(d.resistance, null);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === officialId), id);
    assert.deepEqual(d.regulationMarks, [reg]);
    assert.equal(d.isAceSpec, false);
    assert.equal(d.deckLimit, null);
  }
  assert.deepEqual(def("carvanha").weakness, { type: "grass", modifier: "x2" });
  assert.deepEqual(def("mega-sharpedo-ex").weakness, { type: "grass", modifier: "x2" });
  assert.equal(def("mega-sharpedo-ex").isPokemonEx, true);
  assert.equal(def("tatsugiri").weakness, null);
  assert.equal(def("tatsugiri").fieldStatus.weakness, "confirmed-none-official");
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("とつげき・よくばるキバ・なみのりはAST宣言済み", () => {
  const tackle = act("carvanha#a1");
  assert.equal(tackle.damage.base, 30);
  assert.ok(JSON.stringify(tackle.effectProgram).includes('"$self"'));
  const fang = act("mega-sharpedo-ex#a1");
  assert.equal(fang.damage.base, 70);
  assert.ok(fang.effectProgram.steps.some((s) => s.op === "draw" && s.count.value === 2));
  const surf = act("tatsugiri#a2");
  assert.equal(surf.damage.base, 50);
  assert.deepEqual(surf.costs[0].energy.types, ["fire", "water"]);
  assert.ok(surf.effectProgram);
});

test("ハングリージョーときゃくよせはplaceholderとして明示される", () => {
  const jaws = act("mega-sharpedo-ex#a2");
  assert.equal(jaws.damage.base, 120);
  assert.equal(jaws.damage.formula, null);
  assert.equal(jaws.effectProgram, null);
  assert.ok(jaws.sourceNote.includes("placeholder"));
  assert.ok(jaws.sourceNote.includes("hasDamage"));
  const ability = act("tatsugiri#a1");
  assert.equal(ability.kind, "ability");
  assert.equal(ability.usageLimit.max, 1);
  assert.equal(ability.effectProgram, null);
  assert.ok(ability.sourceNote.includes("placeholder"));
  assert.ok(ability.sourceNote.includes("lookAtDeck"));
});

test("代表リストは60枚で、全カード名がseedに解決し、ACE SPECは1枚", () => {
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "ESXRMU-FjrTlS-2MyypS");
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(c.name), c.name);
  const ace = deck.cards.filter((c) => seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["アンフェアスタンプ", 1]]);
});
