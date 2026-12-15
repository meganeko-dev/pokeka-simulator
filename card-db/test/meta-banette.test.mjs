import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 ばけがくれ（ジュペッタ）対応で追加した9種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ シーガル泉中央店 優勝、
   デッキコード 3ySSyy-JqXwEH-MRU2MM、公式デッキシート印刷ページで60枚確認。
   不足9種 / 13行動を追加し、248→257種、354→367行動。
   ACE SPECはパーフェクトミキサー1枚） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加9種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["poltchageist", "50224", "M5-005", "J"],
    ["sinistcha", "50225", "M5-006", "J"],
    ["shuppet", "50250", "M5-031", "J"],
    ["banette", "50251", "M5-032", "J"],
    ["spiritomb", "50252", "M5-033", "J"],
    ["dhelmise", "50256", "M5-037", "J"],
    ["explorers-guidance", "49433", "MC-717", "H"],
    ["gwynn", "50297", "M5-078", "J"],
  ];
  for (const [id, officialId, tcgdexId, reg] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === officialId), id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex" && s.cardId === tcgdexId), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  // パーフェクトミキサーは公式個別ページID未特定（TCGdex二次情報）。
  // ACE SPEC分類は公式デッキシートの明記で確認した。
  const blender = def("brilliant-blender");
  assert.ok(blender);
  assert.equal(blender.verificationSources.some((s) => s.source === "official-card-db"), false);
  assert.ok(blender.verificationSources.some((s) => s.source === "tcgdex" && s.cardId === "SVLS-014"));
  assert.deepEqual(blender.regulationMarks, ["H"]);
  assert.equal(blender.isAceSpec, true);
  assert.equal(blender.deckLimit, 1);
  assert.equal(blender.fieldStatus.officialText, "confirmed-tcgdex");
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン6種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    ["poltchageist", 30, "grass", "basic", null, 0, "fire", null],
    ["sinistcha", 60, "grass", "stage1", "チャデス", 1, "fire", null],
    ["shuppet", 50, "psychic", "basic", null, 1, "darkness", "fighting"],
    ["banette", 80, "psychic", "stage1", "カゲボウズ", 1, "darkness", "fighting"],
    ["spiritomb", 60, "psychic", "basic", null, 1, "darkness", "fighting"],
    ["dhelmise", 140, "psychic", "basic", null, 3, "darkness", "fighting"],
  ];
  for (const [id, hp, type, stage, evolvesFrom, retreat, weak, resist] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, [type], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: weak, modifier: "x2" }, id);
    assert.deepEqual(d.resistance, resist ? { type: resist, amount: -30 } : null, id);
    assert.equal(d.prizeValue, 1, id);
    assert.equal(d.isPokemonEx, false, id);
    assert.equal(d.fieldStatus.hp, "confirmed-official", id);
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
  }
  // チャデスのにげる0は明示記録（未記録=0ではない）。
  assert.equal(def("poltchageist").retreatCost, 0);
});

test("特性ばけがくれ4件は継続置換効果（attackEffect、$self）で宣言する", () => {
  for (const id of ["poltchageist#a1", "sinistcha#a1", "shuppet#a1", "banette#a1"]) {
    const a = act(id);
    assert.equal(a.kind, "ability", id);
    assert.equal(a.name, "ばけがくれ", id);
    assert.equal(a.effectProgram, null, id);
    assert.equal(a.continuousEffects.length, 1, id);
    assert.equal(a.continuousEffects[0].kind, "replacement", id);
    assert.equal(a.continuousEffects[0].appliesTo, "$self", id);
    assert.equal(a.continuousEffects[0].replaces.event, "attackEffect", id);
    // 特性の効果部分は未表現であることを明記する。
    assert.ok(a.sourceNote.includes("特性の効果"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
});

test("AST宣言5件（ひっそりのせる／ぶらさがる／にんぎょうキャッチ／パーフェクトミキサー／ムク）", () => {
  // ひっそりのせる: 相手のバトル場にダメカン1個、ダメージなし。
  const place = act("poltchageist#a2");
  assert.deepEqual(place.costs[0].energy.types, ["colorless"]);
  assert.equal(place.damage.base, 0);
  assert.deepEqual(place.effectProgram.steps.map((s) => s.op), ["choosePokemon", "forEach"]);
  assert.equal(place.effectProgram.steps[0].target.zone, "active");
  assert.equal(place.effectProgram.steps[0].target.owner, "opponent");
  assert.equal(place.effectProgram.steps[1].steps[0].op, "placeDamageCounters");
  assert.equal(place.effectProgram.steps[1].steps[0].value, 1);

  // ぶらさがる: 超10、追加効果なし。
  assert.deepEqual(act("shuppet#a2").costs[0].energy.types, ["psychic"]);
  assert.equal(act("shuppet#a2").damage.base, 10);
  assert.deepEqual(act("shuppet#a2").effectProgram.steps, []);

  // にんぎょうキャッチ: 超80＋任意で好きなカード1枚サーチ。
  const catchAct = act("banette#a2");
  assert.deepEqual(catchAct.costs[0].energy.types, ["psychic"]);
  assert.equal(catchAct.damage.base, 80);
  assert.deepEqual(catchAct.effectProgram.steps.map((s) => s.op), ["optional"]);
  assert.deepEqual(catchAct.effectProgram.steps[0].steps.map((s) => s.op),
    ["searchDeck", "moveCards", "shuffleDeck"]);

  // パーフェクトミキサー: 山札から5枚まで選びトラッシュして切る。
  const blender = act("brilliant-blender#a1");
  assert.deepEqual(blender.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "discard", "shuffleDeck"]);
  assert.deepEqual(blender.effectProgram.steps[0].count, { kind: "upTo", value: 5 });
  assert.ok(blender.sourceNote.includes("CAT_TRAINER_PROGRAMS"));

  // ムク: 手札のポケモン（ex以外で近似）2枚までトラッシュし、枚数×3枚引く。
  const gwynn = act("gwynn#a1");
  assert.deepEqual(gwynn.effectProgram.steps.map((s) => s.op),
    ["chooseCards", "discard", "forEach"]);
  assert.deepEqual(gwynn.effectProgram.steps[0].count, { kind: "upTo", value: 2 });
  assert.equal(gwynn.effectProgram.steps[0].filter.isPokemonEx, false);
  assert.equal(gwynn.effectProgram.steps[2].steps[0].op, "draw");
  assert.deepEqual(gwynn.effectProgram.steps[2].steps[0].count, { kind: "fixed", value: 3 });
  assert.ok(gwynn.sourceNote.includes("CAT_TRAINER_PROGRAMS"));
});

test("placeholder4件（まっちゃスピン／たましいエンド／むねんのイカリ／探検家の先導）は effectProgram null で未実装・拡張案を明記する", () => {
  const rows = [
    ["sinistcha#a2", 0, ["colorless"]],
    ["spiritomb#a1", 0, ["psychic"]],
    ["dhelmise#a1", 30, ["psychic"]],
  ];
  for (const [id, base, types] of rows) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
    // トラッシュの「ばけがくれ」枚数条件は未表現のため基本値のみ記録（過小）。
    assert.equal(a.damage.base, base, id);
    assert.equal(a.damage.formula, null, id);
    assert.deepEqual(a.costs[0].energy.types, types, id);
  }
  const guidance = act("explorers-guidance#a1");
  assert.equal(guidance.effectProgram, null);
  assert.ok(guidance.sourceNote.includes("未実装（placeholder）"));
  assert.ok(guidance.sourceNote.includes("拡張案"));
});

test("代表リスト60枚・ACE SPEC1枚で、カード名がすべて定義に解決する", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/banette-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "3ySSyy-JqXwEH-MRU2MM");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(c.name), c.name);
  const ace = deck.cards.filter((c) =>
    seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["パーフェクトミキサー", 1]]);
});
