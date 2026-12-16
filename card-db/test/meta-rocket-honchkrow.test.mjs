import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 ロケット団のドンカラス対応で追加した13種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ トーナメントセンターバトロコ柏駅前 優勝、
   デッキコード nNQLnL-B9xvnQ-g9NNgL、公式デッキシート印刷ページで60枚確認。
   不足13種 / 17行動を追加し、217→230種、305→322行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加13種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["team-rockets-murkrow", "47464", "I"], ["team-rockets-honchkrow", "48625", "I"],
    ["team-rockets-porygon", "47474", "I"], ["team-rockets-articuno", "48556", "I"],
    ["miracle-headset", "046437", "H"], ["team-rockets-giovanni", "47486", "I"],
    ["team-rockets-athena", "47484", "I"], ["team-rockets-apollo", "47485", "I"],
    ["team-rockets-lance", "47488", "I"], ["team-rockets-factory", "47490", "I"],
    ["team-rockets-energy", "47491", "I"],
  ];
  for (const [id, cardId, reg] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex"), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
  }
  // 公式個別ページIDを特定できなかった2種は TCGdex 由来の二次情報のみ。
  for (const [id, cardId, reg] of [["team-rockets-porygon2", "SV10-082", "I"], ["roto-stick", "SVP-160", "H"]]) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex" && s.cardId === cardId), id);
    assert.ok(!d.verificationSources.some((s) => s.source === "official-card-db"), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
  }
  // ACE SPEC はミラクルインカムのみ（公式確認、deckLimit 1）。
  assert.equal(def("miracle-headset").isAceSpec, true);
  assert.equal(def("miracle-headset").deckLimit, 1);
  for (const id of ["team-rockets-murkrow", "team-rockets-honchkrow", "team-rockets-porygon",
                    "team-rockets-porygon2", "team-rockets-articuno", "roto-stick",
                    "team-rockets-giovanni", "team-rockets-athena", "team-rockets-apollo",
                    "team-rockets-lance", "team-rockets-factory", "team-rockets-energy"]) {
    assert.equal(def(id).isAceSpec, false, id);
    assert.equal(def(id).deckLimit, null, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン5種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    ["team-rockets-murkrow", 80, "basic", null, "darkness", "lightning", "fighting"],
    ["team-rockets-honchkrow", 130, "stage1", "ロケット団のヤミカラス", "darkness", "lightning", "fighting"],
    ["team-rockets-porygon", 60, "basic", null, "colorless", "fighting", null],
    ["team-rockets-porygon2", 90, "stage1", "ロケット団のポリゴン", "colorless", "fighting", null],
    ["team-rockets-articuno", 120, "basic", null, "water", "lightning", "fighting"],
  ];
  for (const [id, hp, stage, evolvesFrom, type, weak, res] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, [type], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, 1, id);
    assert.deepEqual(d.weakness, { type: weak, modifier: "x2" }, id);
    assert.deepEqual(d.resistance, res ? { type: res, modifier: "-30" } : null, id);
    assert.equal(d.prizeValue, 1, id);
    assert.equal(d.isPokemonEx, false, id);
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
  }
  // ポリゴン2は公式個別ページID未特定のため HP も二次情報。
  assert.equal(def("team-rockets-porygon2").fieldStatus.hp, "confirmed-tcgdex");
  assert.equal(def("team-rockets-honchkrow").fieldStatus.hp, "confirmed-official");
  assert.equal(def("team-rockets-articuno").fieldStatus.ability, "confirmed-official");
  assert.equal(def("team-rockets-factory").subCategory, "スタジアム");
  assert.equal(def("team-rockets-energy").subCategory, "特殊エネルギー");
  assert.deepEqual(def("team-rockets-energy").types, ["psychic", "darkness"]);
});

test("AST宣言7件（たぶらかす／ぶちかます／レジストヴェール／ミラクルインカム／サカキ／ランス／ロケット団エネルギー供給）", () => {
  const trick = act("team-rockets-murkrow#a1");
  assert.deepEqual(trick.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "revealCards", "moveCards", "shuffleDeck"]);
  assert.deepEqual(trick.effectProgram.steps[0].filter,
    { category: "trainer", subCategory: "サポート" });
  assert.equal(act("team-rockets-honchkrow#a2").damage.base, 100);

  // レジストヴェール: 自分の場のたね・ロケット団のポケモンへのワザ効果置換。
  const veil = act("team-rockets-articuno#a1").continuousEffects[0];
  assert.equal(veil.kind, "replacement");
  assert.equal(veil.replaces.event, "attackEffect");
  assert.deepEqual(veil.appliesTo.filter, { isBasicPokemon: true, nameIncludes: "ロケット団の" });

  const headset = act("miracle-headset#a1");
  assert.deepEqual(headset.effectProgram.steps.map((s) => s.op),
    ["chooseCards", "revealCards", "moveCards"]);
  assert.deepEqual(headset.effectProgram.steps[0].count, { kind: "upTo", value: 2 });
  assert.equal(headset.effectProgram.steps[0].from.zone, "discard");

  const giovanni = act("team-rockets-giovanni#a1");
  assert.deepEqual(giovanni.effectProgram.steps.map((s) => s.op),
    ["chooseTarget", "switchActive", "chooseTarget", "switchActive"]);
  assert.deepEqual(giovanni.effectProgram.steps[0].target.filter, { nameIncludes: "ロケット団の" });
  assert.equal(giovanni.declaration.kind, "and");
  assert.equal(giovanni.declaration.items.length, 3);

  const lance = act("team-rockets-lance#a1");
  assert.deepEqual(lance.effectProgram.steps[0].count, { kind: "upTo", value: 3 });
  assert.deepEqual(lance.effectProgram.steps[0].filter,
    { category: "pokemon", isBasicPokemon: true, nameIncludes: "ロケット団の" });

  // ロケット団エネルギー: 超・悪2個ぶんの継続供給。
  assert.deepEqual(act("team-rockets-energy#a1").continuousEffects[0].modify,
    { field: "energyProvision", operation: "countsAs",
      value: { types: ["psychic", "darkness"], count: 2 } });
});

test("placeholder2件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["team-rockets-murkrow#a2",
                    "team-rockets-porygon#a1"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  assert.deepEqual(act("team-rockets-energy#a2").continuousEffects[0].modify.value, { allowedHost: { nameIncludes: "ロケット団の" } }); // 第3弾 3b で宣言
  assert.equal(act("team-rockets-factory#a1").continuousEffects[0].modify.value.action, "runProgram"); // 第2弾 2c で宣言
  // 可変ダメージは基本0。ダークフロストの+60は第1弾で宣言。
  assert.equal(act("team-rockets-honchkrow#a1").damage.base, 0);
  assert.equal(act("team-rockets-porygon2#a1").damage.base, 0);
  assert.equal(act("team-rockets-articuno#a2").damage.base, 60);
  assert.equal(act("team-rockets-articuno#a2").damage.formula.amount, 60);
  assert.equal(act("team-rockets-murkrow#a2").damage.base, 30);
  assert.deepEqual(act("team-rockets-apollo#a1").declaration.filter, { nameIncludes: "ロケット団の" }); // 第2弾 2b で宣言
  assert.ok(act("team-rockets-apollo#a1").officialText.includes("ロケット団のポケモン」がきぜつ"));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/rocket-honchkrow-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "nNQLnL-B9xvnQ-g9NNgL");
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
  assert.equal(byName.get("ロケット団のドンカラス").evolvesFrom, "ロケット団のヤミカラス");
  assert.equal(byName.get("ロケット団のポリゴン2").evolvesFrom, "ロケット団のポリゴン");
});
