import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-13 フーディン／ヨノワール対応で追加した4種の宣言を確認する
   （代表リスト: 2026-12-12シティリーグ BOOKOFF SUPER BAZZAR 東千葉祐光店 優勝、
   デッキコード GxJccx-R8MoSn-Y88xcx、公式デッキシート印刷ページで60枚確認。
   不足3種＋進化連鎖用のサマヨール / 8行動を追加し、174→178種、238→246行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加4種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["duskull", "49024"], ["dusclops", "49025"], ["dusknoir", "45895"],
  ];
  for (const [id, cardId] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex"), id);
    assert.deepEqual(d.regulationMarks, ["H"], id);
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  // ネオアッパーエネルギーは公式カードID未確認のため TCGdex 出典のみ。
  const neo = def("neo-upper-energy");
  assert.ok(neo.verificationSources.some((s) => s.source === "tcgdex" && s.cardId === "SV5K-071"));
  assert.deepEqual(neo.regulationMarks, ["H"]);
  assert.equal(neo.category, "energy");
  assert.equal(neo.subCategory, "特殊エネルギー");
  assert.equal(neo.isAceSpec, true);
  assert.equal(neo.deckLimit, 1);
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン3種の数値（HP・タイプ・進化・にげる・弱点/抵抗力・サイド）", () => {
  const rows = [
    ["duskull", 60, "basic", null, 1, true],
    ["dusclops", 90, "stage1", "ヨマワル", 2, false],
    ["dusknoir", 160, "stage2", "サマヨール", 3, false],
  ];
  for (const [id, hp, stage, evolvesFrom, retreat, isBasic] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, ["psychic"], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: "dark", modifier: "x2" }, id);
    assert.deepEqual(d.resistance, { type: "fighting", modifier: "-30" }, id);
    assert.equal(d.prizeValue, 1, id);
    assert.equal(d.isPokemonEx, false, id);
    assert.equal(d.isBasicPokemon, isBasic, id);
    // アイコン項目は公式本文で欠落するため TCGdex 補完として記録する。
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
    assert.equal(d.fieldStatus.hp, "confirmed-official", id);
  }
});

test("AST宣言4件（むかえにいく／つぶやく／おにび／かげしばり）とネオアッパーの供給宣言", () => {
  const come = act("duskull#a1");
  assert.deepEqual(come.costs, [{ kind: "energy", energy: { count: 1, types: ["psychic"] } }]);
  assert.equal(come.damage.base, 0);
  const choose = come.effectProgram.steps[0];
  assert.equal(choose.op, "chooseCards");
  assert.deepEqual(choose.from, { owner: "self", zone: "discard" });
  assert.deepEqual(choose.filter, { category: "pokemon", name: "ヨマワル" });
  assert.deepEqual(choose.count, { kind: "upTo", value: 3 });
  assert.deepEqual(come.effectProgram.steps[1], { op: "moveCards", cards: "$found", to: "bench" });

  for (const [id, dmg] of [["duskull#a2", 30], ["dusclops#a2", 50]]) {
    const a = act(id);
    assert.deepEqual(a.costs, [{ kind: "energy", energy: { count: 2, types: ["psychic", "psychic"] } }], id);
    assert.equal(a.damage.base, dmg, id);
    assert.deepEqual(a.effectProgram.steps, [], id);
    assert.equal(a.additionalEffectStatus, "confirmed-none-official", id);
  }

  const bind = act("dusknoir#a2");
  assert.deepEqual(bind.costs,
    [{ kind: "energy", energy: { count: 3, types: ["psychic", "psychic", "colorless"] } }]);
  assert.equal(bind.damage.base, 150);
  const mod = bind.effectProgram.steps[0];
  assert.equal(mod.op, "addModifier");
  assert.equal(mod.effect.kind, "prohibition");
  assert.deepEqual(mod.effect.modify, { field: "retreat", operation: "prohibit" });
  assert.equal(mod.effect.duration, "untilEndOfOpponentTurn");

  const neo = act("neo-upper-energy#a1");
  assert.equal(neo.continuousEffects.length, 1);
  assert.deepEqual(neo.continuousEffects[0].modify,
    { field: "energyProvision", operation: "countsAs", value: { types: ["colorless"], count: 1 } });
  assert.ok(neo.sourceNote.includes("過小"));
});

test("カースドボム: ダメカンをのせてから、このポケモンをきぜつさせる（第3弾 3c で宣言）", () => {
  for (const [id, n] of [["dusclops#a1", 5], ["dusknoir#a1", 13]]) {
    const steps = act(id).effectProgram.steps;
    assert.deepEqual(steps.map((s) => s.op), ["choosePokemon", "forEach", "knockOut"], id);
    assert.equal(steps[1].steps[0].value, n, id);
    assert.equal(steps[2].toPokemon, "$self", id);
  }
  assert.deepEqual(act("neo-upper-energy#a2").continuousEffects[0].modify.value, { types: ["any"], count: 2, hostFilter: { stage: "stage2" } }); // 第3弾 3b で宣言
  assert.ok(act("dusknoir#a1").officialText.includes("ダメカンを13個"));
  assert.ok(act("dusclops#a1").officialText.includes("ダメカンを5個"));
  assert.deepEqual(act("dusknoir#a1").usageLimit,
    { max: 1, period: "turn", scope: "sourceInstance" });
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/alakazam-dusknoir-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "GxJccx-R8MoSn-Y88xcx");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const byName = new Map(seed.definitions.map((d) => [d.name, d]));
  let ace = 0;
  for (const c of deck.cards) {
    const d = byName.get(c.name);
    assert.ok(d, c.name);
    if (d.isAceSpec) ace += c.count;
  }
  assert.equal(ace, 1);
  // サマヨールは代表リストに含まれない（ふしぎなアメで直接進化）。
  assert.equal(deck.cards.some((c) => c.name === "サマヨール"), false);
  // ケーシィは代表リスト（M1S-036、HP50）と seed 定義（SV8a-057、HP40）で版が異なる。
  assert.equal(byName.get("ケーシィ").hp, 40);
  assert.ok(deck.note.includes("M1S-036"));
});
