import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-13 Nのゾロアークex対応で追加した12種の宣言を確認する
   （代表リスト: 2026-12-12シティリーグ バトロコミニ十和田店 優勝、
   デッキコード inLgnP-9jBgWP-n9LgLn、公式デッキシート印刷ページで60枚確認。
   不足12種 / 19行動を追加し、156→168種、209→228行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

const ADDED = [
  ["ns-zorua", "49185", "I"], ["ns-zoroark-ex", "50002", "I"],
  ["ns-zekrom", "48651", "I"], ["pecharunt-ex", "45914", "H"],
  ["ns-reshiram", "49261", "I"], ["yveltal", "47773", "I"],
  ["ns-darumaka", "48834", "I"], ["ns-darmanitan", "48835", "I"],
  ["ns-pp-up", "49351", "I"], ["binding-mochi", "45932", "H"],
  ["special-vest", "50403", "J"], ["ns-castle", "47105", "I"],
];

test("追加12種が存在し、公式出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  for (const [id, cardId, reg] of ADDED) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン8種の数値（HP・タイプ・進化・にげる・弱点/抵抗力・サイド）", () => {
  const rows = [
    ["ns-zorua", 70, ["dark"], "basic", null, 1, { type: "grass", modifier: "x2" }, null, 1, false],
    ["ns-zoroark-ex", 280, ["dark"], "stage1", "Nのゾロア", 2, { type: "grass", modifier: "x2" }, null, 2, true],
    ["ns-zekrom", 130, ["dragon"], "basic", null, 2, null, null, 1, false],
    ["pecharunt-ex", 190, ["dark"], "basic", null, 1, { type: "fighting", modifier: "x2" }, null, 2, true],
    ["ns-reshiram", 130, ["dragon"], "basic", null, 2, null, null, 1, false],
    ["yveltal", 110, ["dark"], "basic", null, 0, { type: "lightning", modifier: "x2" }, { type: "fighting", modifier: "-30" }, 1, false],
    ["ns-darumaka", 80, ["fire"], "basic", null, 2, { type: "water", modifier: "x2" }, null, 1, false],
    ["ns-darmanitan", 140, ["fire"], "stage1", "Nのダルマッカ", 3, { type: "water", modifier: "x2" }, null, 1, false],
  ];
  for (const [id, hp, types, stage, evolves, retreat, weak, resist, prize, ex] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, types, id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolves, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, weak, id);
    assert.deepEqual(d.resistance, resist, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, ex, id);
    assert.equal(d.isBasicPokemon, stage === "basic", id);
  }
});

test("AST宣言10行動: とりひき・しはいのくさり・Nのポイントアップ等の形", () => {
  const trade = act("ns-zoroark-ex#a1");
  assert.equal(trade.usageLimit.scope, "sourceInstance");
  assert.equal(trade.declaration.kind, "countAtLeast");
  assert.deepEqual(trade.effectProgram.steps.map((s) => s.op), ["chooseCards", "discard", "draw"]);
  assert.equal(trade.effectProgram.steps[2].count.value, 2);

  const chain = act("pecharunt-ex#a1");
  assert.equal(chain.usageLimit.scope, "abilityName");
  assert.deepEqual(chain.effectProgram.steps[0].target.filter,
    { types: ["darkness"], not: { name: "モモワロウex" } });
  const inner = chain.effectProgram.steps[1].steps;
  assert.deepEqual(inner.map((s) => s.op), ["switchActive", "applyCondition"]);
  assert.equal(inner[1].condition, "poisoned");

  const pp = act("ns-pp-up#a1");
  assert.equal(pp.effectProgram.steps[0].target.filter.nameIncludes, "Nの");
  assert.ok(pp.sourceNote.includes("CAT_TRAINER_PROGRAMS"));

  for (const [id, base] of [["ns-zorua#a1", 20], ["ns-reshiram#a2", 170],
      ["yveltal#a1", 20], ["yveltal#a2", 110], ["ns-darumaka#a1", 20],
      ["ns-darumaka#a2", 50], ["ns-zekrom#a2", 250]]) {
    assert.equal(act(id).damage.base, base, id);
    assert.ok(act(id).effectProgram, id);
  }
  // ランページサンダー: 次の自分の番ワザが使えない
  const rampage = act("ns-zekrom#a2").effectProgram.steps[0];
  assert.equal(rampage.effect.modify.field, "attackUsage");
  assert.equal(rampage.effect.duration, "untilEndOfNextTurn");
  // わしづかみ: 次の相手の番にげられない
  const grip = act("yveltal#a1").effectProgram.steps[0];
  assert.equal(grip.effect.modify.field, "retreat");
  assert.equal(grip.effect.duration, "untilEndOfOpponentTurn");
});

test("Nの城は継続効果で宣言（エンジン未接続を明記）", () => {
  const castle = act("ns-castle#a1");
  assert.equal(castle.effectProgram, null);
  assert.equal(castle.continuousEffects.length, 1);
  const ce = castle.continuousEffects[0];
  assert.equal(ce.kind, "modifier");
  assert.equal(ce.appliesTo.owner, "both");
  assert.equal(ce.appliesTo.filter.nameIncludes, "Nの");
  assert.equal(ce.modify.field, "retreatCost");
  assert.equal(ce.modify.operation, "setToZero");
  assert.ok(castle.sourceNote.includes("現状実行されない"));
});

test("未実装placeholder6行動は effectProgram null で理由を明記", () => {
  for (const id of ["ns-zoroark-ex#a2", "pecharunt-ex#a2",
      "ns-reshiram#a1", "ns-darmanitan#a1",
      "binding-mochi#a1", "special-vest#a1"]) {
    assert.equal(act(id).effectProgram, null, id);
    assert.ok(act(id).sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(act(id).sourceNote.includes("拡張案"), id);
  }
  assert.deepEqual(act("ns-zoroark-ex#a2").costs[0].energy.types, ["darkness", "darkness"]);
  assert.equal(act("ns-zekrom#a1").damage.base, 70);
  assert.equal(act("ns-zekrom#a1").damage.ignoreEffectsOnDefender, true); // 第1弾で宣言
  assert.equal(act("ns-darmanitan#a2").damage.base, 90);
  assert.equal(act("ns-darmanitan#a2").effectProgram.steps[0].count.kind, "all"); // 第1弾で宣言
});

test("評価用デッキ n-zoroark-v1 は60枚・ACE SPEC 1枚・全カード名がseedで解決できる", () => {
  const deck = JSON.parse(fs.readFileSync(new URL("../../tools/selfplay/decks/n-zoroark-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.cards.reduce((s, c) => s + c.count, 0), 60);
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "inLgnP-9jBgWP-n9LgLn");
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(c.name), c.name);
  const ace = deck.cards.filter((c) => seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["シークレットボックス", 1]]);
});
