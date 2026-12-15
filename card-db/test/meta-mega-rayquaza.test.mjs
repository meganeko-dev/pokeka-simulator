import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-13 メガレックウザex／ファイアローex対応で追加した6種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ チェルモサード 優勝、
   デッキコード 2yyppM-mnLPlk-MXSMRy、公式デッキシート印刷ページで60枚確認。
   不足6種 / 10行動を追加し、168→174種、228→238行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

const ADDED = [
  ["ethans-ho-oh-ex", "47315", "I"], ["mega-rayquaza-ex", "50536", "J"],
  ["reshiram-ex", "48072", "I"], ["iron-thorns-ex", "45609", "H"],
  ["adventure-lantern", "50402", "J"], ["mortys-conviction", "45535", "H"],
];

test("追加6種が存在し、公式出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  for (const [id, cardId, reg] of ADDED) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex"), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン4種の数値（HP・タイプ・にげる・弱点/抵抗力・サイド）", () => {
  // メガレックウザex は Basic Box 対面検証の要: HP280・雷弱点×2・闘抵抗力-30・にげる2・サイド3。
  const rows = [
    ["ethans-ho-oh-ex", 230, ["fire"], 2, { type: "water", modifier: "x2" }, null, 2],
    ["mega-rayquaza-ex", 280, ["colorless"], 2, { type: "lightning", modifier: "x2" },
      { type: "fighting", modifier: "-30" }, 3],
    ["reshiram-ex", 230, ["fire"], 2, { type: "water", modifier: "x2" }, null, 2],
    ["iron-thorns-ex", 230, ["lightning"], 4, { type: "fighting", modifier: "x2" }, null, 2],
  ];
  for (const [id, hp, types, retreat, weakness, resistance, prize] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, types, id);
    assert.equal(d.stage, "basic", id);
    assert.equal(d.evolvesFrom, null, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, weakness, id);
    assert.deepEqual(d.resistance, resistance, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, true, id);
    assert.equal(d.isBasicPokemon, true, id);
    // アイコン項目は公式本文で欠落するため TCGdex 補完として記録する。
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
    assert.equal(d.fieldStatus.hp, "confirmed-official", id);
  }
});

test("AST宣言5件（こんじきのほのお／シャイニングフェザー／きりさく／ボルトサイクロン／ぼうけんのランタン）", () => {
  const hooh = act("ethans-ho-oh-ex#a1");
  assert.equal(hooh.trigger.type, "activated");
  assert.deepEqual(hooh.usageLimit, { max: 1, period: "turn", scope: "sourceInstance" });
  assert.ok(hooh.effectProgram.steps.some((s) => s.op === "choosePokemon"
    && s.target.zone === "bench" && s.target.filter.nameIncludes === "ヒビキの"));

  const feather = act("ethans-ho-oh-ex#a2");
  assert.deepEqual(feather.costs, [{ kind: "energy", energy: { count: 4, types: ["fire", "fire", "fire", "fire"] } }]);
  assert.equal(feather.damage.base, 160);
  // heal の count はダメカン個数単位（エンジンが×10）なので HP50 回復は value 5。
  const healStep = feather.effectProgram.steps[1].steps[0];
  assert.equal(healStep.op, "heal");
  assert.deepEqual(healStep.count, { kind: "fixed", value: 5 });

  const slash = act("reshiram-ex#a1");
  assert.equal(slash.damage.base, 50);
  assert.deepEqual(slash.effectProgram.steps, []);
  assert.equal(slash.additionalEffectStatus, "confirmed-none-official");

  const volt = act("iron-thorns-ex#a2");
  assert.deepEqual(volt.costs, [{ kind: "energy", energy: { count: 3, types: ["lightning", "colorless", "colorless"] } }]);
  assert.equal(volt.damage.base, 140);
  assert.equal(volt.effectProgram.steps[0].from.attachedTo, "source");

  const lantern = act("adventure-lantern#a1");
  const searches = lantern.effectProgram.steps.filter((s) => s.op === "searchDeck");
  assert.equal(searches.length, 2);
  assert.deepEqual(searches.map((s) => s.filter.types), [["fire"], ["lightning"]]);
  assert.ok(lantern.effectProgram.steps.some((s) => s.op === "shuffleDeck"));
  assert.ok(lantern.sourceNote.includes("CAT_TRAINER_PROGRAMS"));
});

test("イニシャライズは継続効果宣言のみで、近似とエンジン未接続を明記する", () => {
  const a = act("iron-thorns-ex#a1");
  assert.equal(a.effectProgram, null);
  assert.equal(a.continuousEffects.length, 1);
  const ce = a.continuousEffects[0];
  assert.equal(ce.kind, "prohibition");
  assert.equal(ce.sourceZone, "active");
  assert.deepEqual(ce.appliesTo.filter, { isPokemonEx: true });
  assert.deepEqual(ce.modify, { field: "ability", operation: "negate" });
  assert.ok(a.sourceNote.includes("「未来」のポケモンをのぞく"));
  assert.ok(a.sourceNote.includes("実行されない"));
});

test("placeholder4件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["mega-rayquaza-ex#a1", "mega-rayquaza-ex#a2",
    "reshiram-ex#a2", "mortys-conviction#a1"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  assert.equal(act("mega-rayquaza-ex#a2").damage.base, 0);
  assert.deepEqual(act("mega-rayquaza-ex#a2").costs,
    [{ kind: "energy", energy: { count: 3, types: ["fire", "lightning", "colorless"] } }]);
  assert.equal(act("reshiram-ex#a2").damage.base, 130);
  assert.deepEqual(act("mortys-conviction#a1").costs,
    [{ kind: "discardCards", count: { kind: "fixed", value: 1 }, from: "hand", excludeSourceCard: true }]);
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/mega-rayquaza-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "2yyppM-mnLPlk-MXSMRy");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const byName = new Map(seed.definitions.map((d) => [d.name, d]));
  let ace = 0;
  for (const c of deck.cards) {
    const d = byName.get(c.name);
    assert.ok(d, c.name);
    if (d.isAceSpec) ace += c.count;
  }
  assert.equal(ace, 1);
  // 伝説の溶岩洞4枚は左2／右2として記録する。
  const cave = Object.fromEntries(deck.cards
    .filter((c) => c.name.startsWith("伝説の溶岩洞")).map((c) => [c.name, c.count]));
  assert.deepEqual(cave, { "伝説の溶岩洞（左）": 2, "伝説の溶岩洞（右）": 2 });
});
