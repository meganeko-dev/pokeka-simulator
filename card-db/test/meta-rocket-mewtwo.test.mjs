import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-15 ロケット団のミュウツーex対応で追加した4種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ GIRAFULLなんば店 準優勝 りょー選手、
   デッキコード H9LNNg-UXXLcF-gninnL、公式デッキシート印刷ページで60枚確認。
   不足4種 / 6行動を追加し、289→293種、414→420行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加4種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["team-rockets-tarountula", "48537", "M2a-015"],
    ["team-rockets-spidops", "47402", "SV10-009"],
    ["team-rockets-mimikyu", "48601", "M2a-079"],
    ["team-rockets-mewtwo-ex", "48585", "M2a-063"],
  ];
  for (const [id, cardId, tcgdexId] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex" && s.cardId === tcgdexId), id);
    assert.deepEqual(d.regulationMarks, ["I"], id);
    // 追加4種はいずれも ACE SPEC ではない（代表リストの ACE SPEC は既存のシークレットボックス）。
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  assert.equal(def("secret-box").isAceSpec, true);
  assert.equal(def("secret-box").deckLimit, 1);
  // タマンチュラは公式個別ページの本文抽出が欠落したため HP 等は二次情報。
  assert.equal(def("team-rockets-tarountula").fieldStatus.hp, "confirmed-tcgdex");
  assert.equal(def("team-rockets-spidops").fieldStatus.hp, "confirmed-official");
  assert.equal(def("team-rockets-mewtwo-ex").fieldStatus.ability, "confirmed-official");
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン4種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const rows = [
    // id, hp, stage, evolvesFrom, type, retreat, weak, res, prize, isEx
    ["team-rockets-tarountula", 50, "basic", null, "grass", 1, "fire", null, 1, false],
    ["team-rockets-spidops", 130, "stage1", "ロケット団のタマンチュラ", "grass", 2, "fire", null, 1, false],
    ["team-rockets-mimikyu", 60, "basic", null, "psychic", 0, "darkness", "fighting", 1, false],
    ["team-rockets-mewtwo-ex", 280, "basic", null, "psychic", 3, "darkness", "fighting", 2, true],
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
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
  }
});

test("AST宣言2件（とっしん反動／チャージアップ）", () => {
  const tackle = act("team-rockets-tarountula#a1");
  assert.equal(tackle.damage.base, 30);
  assert.deepEqual(tackle.costs[0].energy, { count: 1, types: ["grass"] });
  assert.deepEqual(tackle.effectProgram.steps.map((s) => s.op), ["damage"]);
  assert.equal(tackle.effectProgram.steps[0].toPokemon, "$self");
  assert.deepEqual(tackle.effectProgram.steps[0].amount, { kind: "fixed", value: 10 });

  const charge = act("team-rockets-spidops#a1");
  assert.equal(charge.kind, "ability");
  assert.deepEqual(charge.usageLimit, { max: 1, period: "turn", scope: "sourceInstance" });
  assert.deepEqual(charge.effectProgram.steps.map((s) => s.op), ["chooseCards", "forEach"]);
  assert.deepEqual(charge.effectProgram.steps[0].filter,
    { category: "energy", subCategory: "基本エネルギー" });
  assert.equal(charge.effectProgram.steps[0].from.zone, "discard");
  const attach = charge.effectProgram.steps[1].steps[0];
  assert.equal(attach.op, "attachEnergy");
  assert.equal(attach.toPokemon, "$self");
});

test("placeholder4件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["team-rockets-spidops#a2", "team-rockets-mimikyu#a1",
                    "team-rockets-mewtwo-ex#a1", "team-rockets-mewtwo-ex#a2"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  // ロケットラッシュ／ほうせきごっこは基本0、イレイザーボールは基本160のみ記録（追加分は未実装で過小）。
  assert.equal(act("team-rockets-spidops#a2").damage.base, 0);
  assert.deepEqual(act("team-rockets-spidops#a2").costs[0].energy,
    { count: 2, types: ["grass", "colorless"] });
  assert.equal(act("team-rockets-mimikyu#a1").damage.base, 0);
  assert.deepEqual(act("team-rockets-mimikyu#a1").costs[0].energy,
    { count: 2, types: ["psychic", "colorless"] });
  assert.equal(act("team-rockets-mewtwo-ex#a2").damage.base, 160);
  assert.deepEqual(act("team-rockets-mewtwo-ex#a2").costs[0].energy,
    { count: 3, types: ["psychic", "psychic", "colorless"] });
  assert.ok(act("team-rockets-mewtwo-ex#a1").officialText.includes("4匹以上"));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/rocket-mewtwo-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "H9LNNg-UXXLcF-gninnL");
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
  assert.equal(byName.get("ロケット団のワナイダー").evolvesFrom, "ロケット団のタマンチュラ");
});
