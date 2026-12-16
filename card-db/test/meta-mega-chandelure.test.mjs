import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-15 メガシャンデラexデッキ対応で追加した7種の宣言を確認する
   （代表リスト: 2026-12-09シティリーグ BOOKOFFSUPERBAZAAR54号広島八木店 優勝、
   綾鷹選手、デッキコード R3yXyy-zFOP23-MpRypy、公式デッキシート印刷ページで
   60枚を確認。不足7種 / 12行動を追加し、282→289種、402→414行動。
   ACE SPECはレガシーエネルギー1枚（公式確認、isAceSpec: true／deckLimit: 1）。
   同名別文面ブロッカーなし。ヒトモシは公式個別ページID未確認のため
   verificationSources は空で、二次情報複数件の一致で記録） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);
const deck = JSON.parse(fs.readFileSync(new URL("../../tools/selfplay/decks/mega-chandelure-v1.json", import.meta.url), "utf8"));

test("追加7種が存在し、公式出典（ヒトモシ除く）とレギュレーションを持ち、seed全体がバリデータを通過する", () => {
  const expected = [
    ["litwick", "ヒトモシ", "basic", 70, ["psychic"], null, 1, 1, null, "J"],
    ["lampent", "ランプラー", "stage1", 90, ["psychic"], "ヒトモシ", 1, 1, "50254", "J"],
    ["mega-chandelure-ex", "メガシャンデラex", "stage2", 350, ["psychic"], "ランプラー", 2, 3, "50255", "J"],
    ["chandelure", "シャンデラ", "stage2", 130, ["fire"], "ランプラー", 2, 1, "45712", "H"],
    ["comfey", "キュワワー", "basic", 70, ["psychic"], null, 1, 1, "45981", "H"],
    ["elgyem", "リグレー", "basic", 60, ["psychic"], null, 1, 1, "48126", "I"],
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
    assert.deepEqual(d.regulationMarks, [reg]);
    assert.equal(d.isAceSpec, false);
    assert.equal(d.deckLimit, null);
    if (officialId) {
      assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === officialId), id);
    } else {
      assert.deepEqual(d.verificationSources, [], id);
      assert.equal(d.fieldStatus.hp, "confirmed-secondary-2sources", id);
    }
  }
  assert.deepEqual(def("mega-chandelure-ex").weakness, { type: "darkness", modifier: "x2" });
  assert.deepEqual(def("mega-chandelure-ex").resistance, { type: "fighting", modifier: "-30" });
  assert.equal(def("mega-chandelure-ex").isPokemonEx, true);
  assert.deepEqual(def("chandelure").weakness, { type: "water", modifier: "x2" });
  assert.equal(def("chandelure").resistance, null);
  assert.deepEqual(def("comfey").weakness, { type: "metal", modifier: "x2" });
  const legacy = def("legacy-energy");
  assert.equal(legacy.category, "energy");
  assert.equal(legacy.subCategory, "特殊エネルギー");
  assert.equal(legacy.isAceSpec, true);
  assert.equal(legacy.deckLimit, 1);
  assert.ok(legacy.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === "49457"));
  assert.deepEqual(legacy.regulationMarks, ["H"]);
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("おにび・ふえるあかり・いざなうあかり・フラワーシャワー・じゃれつく・ちょっとずらす・ビームはAST宣言済み", () => {
  assert.equal(act("litwick#a1").damage.base, 20);
  const search = act("lampent#a1").effectProgram.steps.find((s) => s.op === "searchDeck");
  assert.equal(search.filter.name, "ランプラー");
  assert.equal(search.count.value, 3);
  assert.equal(search.limitToBenchSpace, true);
  const ability = act("chandelure#a1");
  assert.equal(ability.usageLimit.max, 1);
  assert.ok(ability.effectProgram.steps.some((s) => s.op === "draw" && s.owner === "opponent" && s.count.value === 1));
  assert.ok(act("comfey#a1").effectProgram.steps.some((s) => s.op === "draw" && s.owner === "opponent" && s.count.value === 3));
  assert.deepEqual(act("comfey#a2").damage, { base: 20, formula: { op: "coinFlipTimes", flips: 1, perHeads: 20 } });
  assert.ok(JSON.stringify(act("elgyem#a1").effectProgram).includes('"moveEnergy"'));
  assert.equal(act("elgyem#a1").declaration.value, 2);
  assert.equal(act("elgyem#a2").damage.base, 40);
});

test("じゅばくのほのおとレガシーエネルギー供給は継続効果宣言済み（エンジン未接続を明記）", () => {
  const curse = act("mega-chandelure-ex#a1");
  assert.equal(curse.effectProgram, null);
  assert.equal(curse.continuousEffects[0].appliesTo.owner, "opponent");
  assert.equal(curse.continuousEffects[0].appliesTo.zone, "active");
  assert.deepEqual(curse.continuousEffects[0].modify, { field: "retreatCost", operation: "add", value: 1 });
  assert.ok(curse.sourceNote.includes("未接続"));
  const provision = act("legacy-energy#a1");
  assert.deepEqual(provision.continuousEffects[0].modify.value, { types: ["any"], count: 1 });
});

test("ファントムメイズとマインドルーラー（第2弾 2a で宣言）、レガシーエネルギーのサイド減少（第3弾 3b で宣言）", () => {
  const maze = act("mega-chandelure-ex#a2");
  assert.equal(maze.damage.base, 130);
  assert.deepEqual(maze.damage.formula.count, { kind: "retreatCost", on: "defender" });
  assert.ok(maze.sourceNote.includes("未確認"));
  assert.ok(maze.sourceNote.includes("placeholder"));
  assert.ok(maze.sourceNote.includes("retreatCostOfActive"));
  const ruler = act("chandelure#a2");
  assert.equal(ruler.damage.base, 0);
  assert.deepEqual(ruler.damage.formula.count, { kind: "cardsInZone", side: "opponent", zone: "hand" });
  assert.ok(ruler.sourceNote.includes("cardsInHand"));
  const legacy = act("legacy-energy#a2");
  assert.equal(legacy.effectProgram, null);
  assert.deepEqual(legacy.continuousEffects[0].modify, { field: "prizesTakenOnKnockOut", operation: "add", value: { amount: -1, cause: "attackDamage", oncePerGame: true } });
});

test("代表リストは60枚で、全カード名がseedに解決し、ACE SPECは1枚", () => {
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "R3yXyy-zFOP23-MpRypy");
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(c.name), c.name);
  const ace = deck.cards.filter((c) => seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["レガシーエネルギー", 1]]);
});
