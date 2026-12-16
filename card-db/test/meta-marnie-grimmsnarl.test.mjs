import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-16 マリィのオーロンゲex対応で追加した5種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ カードショップリドル京急蒲田店 ベスト8 蓮選手、
   デッキコード MMMypU-NrnztF-XMRy3p、公式デッキシート印刷ページで60枚確認。
   不足5種 / 8行動を追加し、299→304種、430→438行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加5種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["marnies-impidimp", "47257", "I"],
    ["marnies-morgrem", "47258", "I"],
    ["marnies-grimmsnarl-ex", "47259", "I"],
    ["froslass", "45846", "H"],
    ["spikemuth-gym", "47271", "I"],
  ];
  for (const [id, cardId, reg] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
    // 追加5種はACE SPECではない（代表リストのACE SPECは既存のアンフェアスタンプ）。
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  assert.equal(def("spikemuth-gym").subCategory, "スタジアム");
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン4種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    // id, hp, stage, evolvesFrom, type, retreat, weak, prize, isEx
    ["marnies-impidimp", 70, "basic", null, "darkness", 1, "grass", 1, false],
    ["marnies-morgrem", 100, "stage1", "マリィのベロバー", "darkness", 1, "grass", 1, false],
    ["marnies-grimmsnarl-ex", 320, "stage2", "マリィのギモー", "darkness", 2, "grass", 2, true],
    ["froslass", 90, "stage1", "ユキワラシ", "water", 1, "metal", 1, false],
  ];
  for (const [id, hp, stage, evolvesFrom, type, retreat, weak, prize, isEx] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, [type], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.equal(d.fieldStatus.retreatCost, "confirmed-secondary-2sources", id);
    assert.deepEqual(d.weakness, { type: weak, modifier: "x2" }, id);
    assert.equal(d.resistance, null, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, isEx, id);
    assert.equal(d.isBasicPokemon, stage === "basic", id);
  }
});

test("AST宣言6件（くすねる／通常ワザ／パンクアップ／シャドーバレット）", () => {
  assert.deepEqual(act("marnies-impidimp#a1").costs[0].energy, { count: 1, types: ["colorless"] });
  assert.deepEqual(act("marnies-impidimp#a1").effectProgram.steps.map((s) => s.op), ["draw"]);
  assert.equal(act("marnies-impidimp#a2").damage.base, 10);
  assert.equal(act("marnies-morgrem#a1").damage.base, 60);
  assert.deepEqual(act("marnies-morgrem#a1").costs[0].energy, { count: 2, types: ["darkness", "darkness"] });
  assert.equal(act("froslass#a2").damage.base, 60);
  assert.deepEqual(act("froslass#a2").costs[0].energy, { count: 2, types: ["water", "colorless"] });

  const punk = act("marnies-grimmsnarl-ex#a1");
  assert.equal(punk.trigger.type, "on_evolve");
  const searches = punk.effectProgram.steps.flatMap((s) => s.steps || [])
    .filter((s) => s.op === "searchDeck");
  assert.equal(searches.length, 5);
  assert.equal(searches[0].filter.nameIncludes, undefined);
  assert.deepEqual(searches[0].filter.types, ["darkness"]);
  assert.equal(punk.effectProgram.steps.at(-1).op, "shuffleDeck");
  const choosers = punk.effectProgram.steps.filter((s) => s.op === "choosePokemon");
  assert.equal(choosers.length, 5);
  assert.equal(choosers[0].target.filter.nameIncludes, "マリィの");

  const bullet = act("marnies-grimmsnarl-ex#a2");
  assert.equal(bullet.damage.base, 180);
  assert.deepEqual(bullet.costs[0].energy, { count: 2, types: ["darkness", "darkness"] });
  assert.deepEqual(bullet.effectProgram.steps.map((s) => s.op), ["choosePokemon", "forEach"]);
  assert.equal(bullet.effectProgram.steps[0].target.zone, "bench");
});

test("placeholder1件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["froslass#a1"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  assert.ok(act("froslass#a1").officialText.includes("ポケモンチェック"));
  assert.equal(act("spikemuth-gym#a1").continuousEffects[0].modify.value.action, "runProgram"); // 第2弾 2c で宣言
  assert.ok(act("spikemuth-gym#a1").officialText.includes("マリィのポケモン"));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/marnie-grimmsnarl-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "MMMypU-NrnztF-XMRy3p");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const byName = new Map(seed.definitions.map((d) => [d.name, d]));
  let ace = 0;
  for (const c of deck.cards) {
    const d = byName.get(c.name);
    assert.ok(d, c.name);
    assert.equal(d.category, c.kind, c.name);
    if (d.isAceSpec) ace += c.count;
  }
  assert.equal(ace, 1);
  // 進化連鎖が閉じている。
  assert.equal(byName.get("マリィのギモー").evolvesFrom, "マリィのベロバー");
  assert.equal(byName.get("マリィのオーロンゲex").evolvesFrom, "マリィのギモー");
  assert.equal(byName.get("ユキメノコ").evolvesFrom, "ユキワラシ");
});
