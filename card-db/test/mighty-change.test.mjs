// マイティチェンジ／マイティソウル実装（2026-12-09、設計書 v1.2.8）の単体テスト。
//
// v1.2.8 で追加した専用プリミティブ swapWithDeckCard と、誘発イベント種別
// on_return_to_bench の検証（バリデータ）、試作プリミティブの意味論
// （状態引き継ぎ）、トリガーキューでの誘発、seed への反映を確認する。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  validateCardSeedFile,
  validateEffectProgram,
  validateTrigger,
} from "../src/validator.mjs";
import { swapWithDeckCard } from "../src/effect-primitives.mjs";
import { createTriggerQueue } from "../src/trigger-queue.mjs";

const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const actionById = (id) => seed.actions.find((a) => a.id === id);

// ---- trigger 種別 on_return_to_bench の検証 ------------------------------

test("マイティチェンジ: trigger on_return_to_bench + immediate は受理される", () => {
  assert.equal(validateTrigger({ type: "on_return_to_bench", window: "immediate" }).ok, true);
});

test("マイティチェンジ: on_return_to_bench は window の明示が必須で、immediate 以外は拒否される", () => {
  assert.equal(validateTrigger({ type: "on_return_to_bench" }).ok, false);
  assert.equal(validateTrigger({ type: "on_return_to_bench", window: "phaseWindow" }).ok, false);
  assert.equal(validateTrigger({ type: "on_return_to_bench", window: "afterPrizeTaken" }).ok, false);
});

// ---- swapWithDeckCard の検証 ---------------------------------------------

const validProgram = {
  schemaVersion: 1,
  steps: [
    {
      op: "searchDeck",
      filter: { name: "イルカマンex" },
      count: { kind: "upTo", value: 1 },
      selectionRequirement: "optional",
      skipIfNoCandidates: false,
      bind: "foundEx",
    },
    { op: "swapWithDeckCard", pokemon: "$self", card: "$foundEx" },
    { op: "shuffleDeck" },
  ],
};

test("マイティチェンジ: searchDeck → swapWithDeckCard → shuffleDeck のプログラムが検証を通る", () => {
  const r = validateEffectProgram(validProgram);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test("マイティチェンジ: swapWithDeckCard の card にリストでない変数を渡すと拒否される", () => {
  const program = {
    schemaVersion: 1,
    steps: [
      {
        op: "chooseNumber",
        min: 0,
        max: 3,
        selectionRequirement: "mandatoryExact",
        skipIfNoCandidates: false,
        bind: "n",
      },
      { op: "swapWithDeckCard", pokemon: "$self", card: "$n" },
    ],
  };
  const r = validateEffectProgram(program);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.code === "swap-card-kind"));
});

test("マイティチェンジ: swapWithDeckCard の pokemon にリスト変数を渡すと拒否される", () => {
  const program = {
    schemaVersion: 1,
    steps: [
      {
        op: "searchDeck",
        count: { kind: "upTo", value: 1 },
        selectionRequirement: "optional",
        skipIfNoCandidates: false,
        bind: "foundEx",
      },
      { op: "swapWithDeckCard", pokemon: "$foundEx", card: "$foundEx" },
    ],
  };
  const r = validateEffectProgram(program);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.code === "swap-pokemon-kind"));
});

test("マイティチェンジ: swapWithDeckCard の未束縛変数と引数欠落は拒否される", () => {
  const unbound = {
    schemaVersion: 1,
    steps: [{ op: "swapWithDeckCard", pokemon: "$self", card: "$notBound" }],
  };
  assert.equal(validateEffectProgram(unbound).ok, false);
  const missing = { schemaVersion: 1, steps: [{ op: "swapWithDeckCard", pokemon: "$self" }] };
  const r = validateEffectProgram(missing);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.code === "swap-card-ref"));
});

// ---- 試作プリミティブの意味論（状態引き継ぎ） ----------------------------

test("マイティチェンジ: 試作 swapWithDeckCard は状態をすべて引き継ぎ、元のカードは山札へもどる", () => {
  const palafinEx = { id: "deck-ex", name: "イルカマンex", hp: 340 };
  const filler = { id: "deck-f", name: "基本水エネルギー" };
  const deck = [filler, palafinEx];
  const pokemon = {
    cardId: "field-shift",
    name: "イルカマン（変化）",
    hp: 100,
    attachedCards: ["energy-water-1", "energy-water-2"],
    damageCounters: 3,
    conditions: ["poisoned"],
    effects: ["noRetreat"],
    turnsInPlay: 2,
  };
  const result = swapWithDeckCard({ pokemon, deck, card: palafinEx });
  // 名前と性能だけが入れ替わる
  assert.equal(pokemon.name, "イルカマンex");
  assert.equal(pokemon.cardId, "deck-ex");
  assert.equal(pokemon.hp, 340);
  // 引き継ぎ対象はそのまま残る
  assert.deepEqual(pokemon.attachedCards, ["energy-water-1", "energy-water-2"]);
  assert.equal(pokemon.damageCounters, 3);
  assert.deepEqual(pokemon.conditions, ["poisoned"]);
  assert.deepEqual(pokemon.effects, ["noRetreat"]);
  assert.equal(pokemon.turnsInPlay, 2);
  // 山札: イルカマンex が抜け、イルカマン（変化）がもどる。枚数は不変
  assert.equal(deck.length, 2);
  assert.ok(!deck.includes(palafinEx));
  assert.deepEqual(result.outgoingCard, { id: "field-shift", name: "イルカマン（変化）" });
  assert.ok(deck.some((c) => c.name === "イルカマン（変化）"));
});

test("マイティチェンジ: 試作 swapWithDeckCard は山札に無いカードとの入れ替えを拒否する", () => {
  const deck = [{ id: "d1", name: "基本水エネルギー" }];
  const pokemon = { cardId: "f1", name: "イルカマン（変化）", hp: 100 };
  assert.throws(
    () => swapWithDeckCard({ pokemon, deck, card: { id: "x", name: "イルカマンex", hp: 340 } }),
    /山札に含まれていない/,
  );
});

// ---- トリガーキューでの誘発 ----------------------------------------------

test("マイティチェンジ: returned_to_bench イベントで immediate 窓に一度だけ誘発する", () => {
  const queue = createTriggerQueue();
  queue.register(actionById("palafin-shift#a1"));
  const enqueued = queue.emit("returned_to_bench", { sideKey: "you" });
  assert.equal(enqueued.length, 1);
  assert.equal(enqueued[0].window, "immediate");
  let runs = 0;
  queue.drainWindow("immediate", () => { runs++; });
  queue.drainWindow("immediate", () => { runs++; });
  assert.equal(runs, 1);
});

// ---- seed への反映 ---------------------------------------------------------

test("マイティチェンジ: seed の行動定義が誘発型トリガーとプログラムを持つ", () => {
  const a = actionById("palafin-shift#a1");
  assert.deepEqual(a.trigger, { type: "on_return_to_bench", window: "immediate" });
  assert.deepEqual(a.usageLimit, { max: 1, period: "turn", scope: "sourceInstance" });
  assert.equal(a.effectStatus, "draft");
  assert.deepEqual(
    a.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "swapWithDeckCard", "shuffleDeck"],
  );
  assert.deepEqual(a.effectProgram.steps[0].filter, { name: "イルカマンex" });
  assert.equal(a.effectProgram.steps[1].pokemon, "$self");
  assert.equal(a.effectProgram.steps[1].card, "$foundEx");
});

test("マイティソウル: seed では場に出す経路の制限として宣言され、検証を通る", () => {
  const a = actionById("palafin-ex#a2");
  assert.equal(a.trigger.type, "continuous");
  assert.equal(a.effectProgram, null);
  const eff = a.continuousEffects[0];
  assert.equal(eff.kind, "prohibition");
  assert.equal(eff.modify.field, "putIntoPlay");
  assert.equal(eff.modify.operation, "onlyViaNamedEffect");
  assert.equal(eff.modify.value.abilityName, "マイティチェンジ");
});

test("マイティチェンジ: seed 全体がバリデータを通過する", () => {
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors).slice(0, 1000));
});
