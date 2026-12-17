import test from "node:test";
import assert from "node:assert/strict";
import { currentName } from "./helpers/card-names.mjs";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-16 メガヤンマex対応で追加した6種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ GIRAFULLなんば店 ベスト4 クワ選手、
   デッキコード fVVVfb-i6ccEu-1kFVk1、公式デッキシート印刷ページで60枚確認。
   不足6種 / 10行動を追加し、293→299種、420→430行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加6種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["mega-yanmega-ex", "47386", "SV9a-085", "I"],
    ["regigigas", "46793", "SV8a-132", "H"],
  ];
  for (const [id, cardId, tcgdexId, reg] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex" && s.cardId === tcgdexId), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
  }
  // ヤンヤンマはM7版（多数派）を登録。公式個別ページID未確認のため出典は空で明示する。
  const yanma = def("yanma");
  assert.deepEqual(yanma.verificationSources, []);
  assert.deepEqual(yanma.regulationMarks, ["J"]);
  assert.equal(yanma.fieldStatus.hp, "confirmed-secondary-2sources");
  assert.ok(yanma.regulationMarksNote.includes("SV9a 064/063"));
  // パルデア ケンタロスは公式48809、スクランブルスイッチは公式49362、プリズムエネルギーは公式49455。
  assert.ok(def("paldean-tauros").verificationSources.some((s) => s.cardId === "48809"));
  assert.deepEqual(def("paldean-tauros").regulationMarks, ["H"]);
  assert.ok(def("scramble-switch").verificationSources.some((s) => s.cardId === "49362"));
  assert.ok(def("prism-energy").verificationSources.some((s) => s.cardId === "49455"));
  // ACE SPECはスクランブルスイッチのみ（公式で1枚制限を確認）。
  assert.equal(def("scramble-switch").isAceSpec, true);
  assert.equal(def("scramble-switch").deckLimit, 1);
  for (const id of ["yanma", "mega-yanmega-ex", "regigigas", "paldean-tauros", "prism-energy"]) {
    assert.equal(def(id).isAceSpec, false, id);
    assert.equal(def(id).deckLimit, null, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン4種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    // id, hp, stage, evolvesFrom, type, retreat, weak, res, prize, isEx
    ["yanma", 60, "basic", null, "grass", 0, "lightning", "fighting", 1, false],
    ["mega-yanmega-ex", 280, "stage1", "ヤンヤンマ", "grass", 1, "lightning", "fighting", 2, true],
    ["regigigas", 160, "basic", null, "colorless", 4, "fighting", null, 1, false],
    ["paldean-tauros", 130, "basic", null, "fire", 2, "water", null, 1, false],
  ];
  for (const [id, hp, stage, evolvesFrom, type, retreat, weak, res, prize, isEx] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, [type], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: weak, modifier: "x2" }, id);
    assert.deepEqual(d.resistance, res ? { type: res, modifier: "-30" } : null, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, isEx, id);
    assert.equal(d.isBasicPokemon, stage === "basic", id);
  }
  assert.equal(def("yanma").fieldStatus.retreatCost, "confirmed-secondary-2sources");
  assert.equal(def("mega-yanmega-ex").fieldStatus.retreatCost, "confirmed-tcgdex");
});

test("AST宣言5件と継続効果宣言1件（通常ワザ／ジェットサイクロン／スクランブルスイッチ／プリズム供給）", () => {
  assert.equal(act("yanma#a1").damage.base, 10);
  assert.deepEqual(act("yanma#a1").costs[0].energy, { count: 1, types: ["grass"] });
  assert.equal(act("yanma#a2").damage.base, 40);
  assert.deepEqual(act("yanma#a2").costs[0].energy, { count: 3, types: ["grass", "colorless", "colorless"] });
  assert.equal(act("paldean-tauros#a1").damage.base, 30);

  const jet = act("mega-yanmega-ex#a2");
  assert.equal(jet.damage.base, 210);
  assert.deepEqual(jet.costs[0].energy, { count: 4, types: ["grass", "grass", "grass", "colorless"] });
  assert.deepEqual(jet.effectProgram.steps.map((s) => s.op), ["chooseCards", "forEach"]);
  assert.equal(jet.effectProgram.steps[0].from.attachedTo, "source");
  assert.deepEqual(jet.effectProgram.steps[0].count, { kind: "fixed", value: 3 });

  const scramble = act("scramble-switch#a1");
  assert.deepEqual(scramble.effectProgram.steps.map((s) => s.op),
    ["choosePokemon", "chooseTarget", "switchActive", "chooseCards", "forEach"]);
  assert.equal(scramble.effectProgram.steps[3].from.attachedTo, "$formerActive");
  assert.deepEqual(scramble.effectProgram.steps[3].count, { kind: "any" });
  assert.equal(scramble.declaration.kind, "exists");

  const prism = act("prism-energy#a1");
  assert.equal(prism.effectProgram, null);
  assert.deepEqual(prism.continuousEffects[0].modify.value, { types: ["colorless"], count: 1 });
});

test("placeholder2件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["mega-yanmega-ex#a1", "prism-energy#a2"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  // 条件つきの追加ダメージは第1弾で宣言。
  assert.equal(act("regigigas#a1").damage.base, 100);
  assert.deepEqual(act("regigigas#a1").costs[0].energy,
    { count: 4, types: ["colorless", "colorless", "colorless", "colorless"] });
  assert.equal(act("regigigas#a1").damage.formula.amount, 230);
  assert.equal(act("paldean-tauros#a2").damage.base, 90);
  assert.equal(act("paldean-tauros#a2").damage.formula.amount, 90);
  assert.ok(act("mega-yanmega-ex#a1").officialText.includes("基本草エネルギー"));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/mega-yanmega-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "fVVVfb-i6ccEu-1kFVk1");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const byName = new Map(seed.definitions.map((d) => [d.name, d]));
  let ace = 0;
  for (const c of deck.cards) {
    const d = byName.get(currentName(c.name));
    assert.ok(d, c.name);
    assert.equal(d.category, c.kind, c.name);
    if (d.isAceSpec) ace += c.count;
  }
  assert.equal(ace, 1);
  // 進化連鎖が閉じている。オーガポンは既存定義名で記録する。
  assert.equal(byName.get("メガヤンマex").evolvesFrom, "ヤンヤンマ");
  assert.ok(byName.get("オーガポン いどのめんex"));
});
