import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { identityName, validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 旧メガルカリオex（闘タイプ）対応で追加した5種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ ブックオフ武蔵小金井 優勝、
   デッキコード kF5wVf-mD4nj3-VkVVkb、公式デッキシート印刷ページで60枚確認。
   不足5種 / 9行動を追加し、178→183種、246→255行動。
   鋼タイプのメガルカリオZexとは別カード） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加5種が存在し、公式出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["makuhita", "48250", "I"], ["hariyama", "50779", "I"],
    ["mega-zygarde-ex", "49679", "J"], ["salvatore", "45285", "H"],
    ["rocky-fighting-energy", "49713", "J"],
  ];
  for (const [id, cardId, reg] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex"), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  // M3収録の2種はJ。TCGdex派生サイトの一部がIと表示する食い違いは注記に記録する。
  assert.ok(def("mega-zygarde-ex").regulationMarksNote.includes("食い違い"));
  assert.ok(def("rocky-fighting-energy").regulationMarksNote.includes("食い違い"));
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン3種の数値（HP・タイプ・進化・にげる・弱点/抵抗力・サイド）", () => {
  const rows = [
    ["makuhita", 80, "basic", null, 2, 1, false, true, "psychic"],
    ["hariyama", 150, "stage1", "マクノシタ", 3, 1, false, false, "psychic"],
    ["mega-zygarde-ex", 310, "basic", null, 2, 3, true, true, "grass"],
  ];
  for (const [id, hp, stage, evolvesFrom, retreat, prize, isEx, isBasic, weak] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, ["fighting"], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: weak, modifier: "x2" }, id);
    assert.equal(d.resistance, null, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, isEx, id);
    assert.equal(d.isBasicPokemon, isBasic, id);
    // アイコン項目は公式本文で欠落するため TCGdex 補完として記録する。
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", id);
    assert.equal(d.fieldStatus.hp, "confirmed-official", id);
  }
  assert.equal(def("salvatore").category, "trainer");
  assert.equal(def("salvatore").subCategory, "サポート");
  assert.equal(def("rocky-fighting-energy").category, "energy");
  assert.equal(def("rocky-fighting-energy").subCategory, "特殊エネルギー");
  assert.deepEqual(def("rocky-fighting-energy").types, ["fighting"]);
});

test("AST宣言4件（どつく／がちんこ／どすこいキャッチャー／ワイルドプレス）とロック闘の供給宣言", () => {
  const punch = act("makuhita#a1");
  assert.deepEqual(punch.costs, [{ kind: "energy", energy: { count: 1, types: ["fighting"] } }]);
  assert.equal(punch.damage.base, 10);
  assert.deepEqual(punch.effectProgram.steps, []);
  assert.equal(punch.additionalEffectStatus, "confirmed-none-official");
  const confront = act("makuhita#a2");
  assert.deepEqual(confront.costs, [{ kind: "energy", energy: { count: 2, types: ["fighting", "fighting"] } }]);
  assert.equal(confront.damage.base, 30);
  assert.deepEqual(confront.effectProgram.steps, []);

  const catcher = act("hariyama#a1");
  assert.deepEqual(catcher.trigger, { type: "on_evolve", window: "immediate" });
  assert.equal(catcher.effectProgram.steps[0].op, "chooseTarget");
  assert.equal(catcher.effectProgram.steps[0].target.owner, "opponent");
  assert.equal(catcher.effectProgram.steps[0].target.zone, "bench");
  assert.deepEqual(catcher.effectProgram.steps[1], { op: "switchActive", withPokemon: "$target" });
  // 任意使用の表現と on_evolve のエンジン接続は未確認として明記する。
  assert.ok(catcher.sourceNote.includes("未確認"));

  const press = act("hariyama#a2");
  assert.deepEqual(press.costs,
    [{ kind: "energy", energy: { count: 3, types: ["fighting", "fighting", "fighting"] } }]);
  assert.equal(press.damage.base, 210);
  assert.deepEqual(press.effectProgram.steps,
    [{ op: "damage", toPokemon: "$self", amount: { kind: "fixed", value: 70 } }]);

  const rock = act("rocky-fighting-energy#a1");
  assert.equal(rock.continuousEffects.length, 1);
  assert.deepEqual(rock.continuousEffects[0].modify,
    { field: "energyProvision", operation: "countsAs", value: { types: ["fighting"], count: 1 } });
  assert.ok(rock.sourceNote.includes("過小"));
});

test("placeholder2件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["mega-zygarde-ex#a2", "salvatore#a1"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  // ガイアウェーブの軽減は第2弾 2b で宣言。
  assert.equal(act("mega-zygarde-ex#a1").damage.base, 200);
  assert.equal(act("mega-zygarde-ex#a1").additionalEffectStatus, "confirmed-official-ast-created");
  assert.equal(act("mega-zygarde-ex#a1").effectProgram.steps[0].effect.modify.field, "damageTaken");
  // ムニキスゼロは闘×5・基本ダメージ表示なし。
  assert.deepEqual(act("mega-zygarde-ex#a2").costs,
    [{ kind: "energy", energy: { count: 5, types: Array(5).fill("fighting") } }]);
  assert.equal(act("mega-zygarde-ex#a2").damage.base, 0);
  // セイジは特性なし進化の検索＋即時進化。シアノとは別カード。
  assert.ok(act("salvatore#a1").officialText.includes("特性を持つポケモンをのぞく"));
  // ロック闘の無効化は闘ポケモン限定（第3弾 3b で、条件 hostFilter を付けて宣言）。
  assert.deepEqual(act("rocky-fighting-energy#a2").continuousEffects[0].replaces.hostFilter, { types: ["fighting"] });
  assert.ok(act("rocky-fighting-energy#a2").officialText.includes("闘ポケモン"));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/mega-lucario-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "kF5wVf-mD4nj3-VkVVkb");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const byName = new Map(seed.definitions.map((d) => [identityName(d), d]));
  let ace = 0;
  for (const c of deck.cards) {
    const d = byName.get(c.name);
    assert.ok(d, c.name);
    if (d.isAceSpec) ace += c.count;
  }
  assert.equal(ace, 1);
  // ACE SPECはマキシマムベルト（収集済み、isAceSpec / deckLimit 1）。
  assert.equal(byName.get("マキシマムベルト").isAceSpec, true);
  assert.equal(byName.get("マキシマムベルト").deckLimit, 1);
  // メガルカリオexは闘HP340で、鋼のメガルカリオZexとは別定義。
  assert.equal(byName.get("メガルカリオex").hp, 340);
  assert.deepEqual(byName.get("メガルカリオex").types, ["fighting"]);
  assert.deepEqual(byName.get("メガルカリオZex").types, ["metal"]);
  // リオルは代表リストのM-P 155版もseed定義（M1L-028）と同一文面で、ブロッカーなし。
  assert.equal(byName.get("リオル").hp, 80);
  assert.ok(deck.note.includes("ブロッカーなし"));
});
