import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 メガドリュウズex／メタング対応で追加した6種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ GIRAFULLなんば店 優勝、
   デッキコード K8c8xD-6KhbmQ-c4xxGD、公式デッキシート印刷ページで60枚確認。
   不足6種 / 8行動を追加し、194→200種、270→278行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加6種が存在し、公式出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["drilbur", "50263", "J"], ["mega-excadrill-ex", "50321", "J"],
    ["precious-trolley", "49374", "H"], ["team-rockets-transceiver", "47483", "I"],
    ["energy-recycler", "50068", "I"], ["kieran", "49429", "H"],
  ];
  for (const [id, cardId, reg] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.ok(d.verificationSources.some((s) => s.source === "tcgdex"), id);
    assert.deepEqual(d.regulationMarks, [reg], id);
  }
  // ACE SPECはプレシャスキャリーのみ（公式でデッキに1枚までを確認）。
  assert.equal(def("precious-trolley").isAceSpec, true);
  assert.equal(def("precious-trolley").deckLimit, 1);
  for (const id of ["drilbur", "mega-excadrill-ex", "team-rockets-transceiver", "energy-recycler", "kieran"]) {
    assert.equal(def(id).isAceSpec, false, id);
    assert.equal(def(id).deckLimit, null, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン2種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド）", () => {
  const drilbur = def("drilbur");
  assert.equal(drilbur.hp, 70);
  assert.deepEqual(drilbur.types, ["fighting"]);
  assert.equal(drilbur.stage, "basic");
  assert.equal(drilbur.evolvesFrom, null);
  assert.equal(drilbur.retreatCost, 2);
  assert.deepEqual(drilbur.weakness, { type: "grass", modifier: "x2" });
  assert.equal(drilbur.resistance, null);
  assert.equal(drilbur.prizeValue, 1);
  assert.equal(drilbur.isPokemonEx, false);
  assert.equal(drilbur.isBasicPokemon, true);

  const mega = def("mega-excadrill-ex");
  assert.equal(mega.hp, 340);
  assert.deepEqual(mega.types, ["metal"]);
  assert.equal(mega.stage, "stage1");
  assert.equal(mega.evolvesFrom, "モグリュー");
  assert.equal(mega.retreatCost, 4);
  assert.deepEqual(mega.weakness, { type: "fire", modifier: "x2" });
  assert.deepEqual(mega.resistance, { type: "grass", amount: -30 });
  assert.equal(mega.prizeValue, 3);
  assert.equal(mega.isPokemonEx, true);
  assert.equal(mega.isBasicPokemon, false);

  // アイコン項目は公式本文で欠落するため TCGdex 補完として記録する。
  for (const d of [drilbur, mega]) {
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", d.name);
    assert.equal(d.fieldStatus.types, "confirmed-tcgdex", d.name);
    assert.equal(d.fieldStatus.hp, "confirmed-official", d.name);
  }
  assert.equal(mega.fieldStatus.prizeValue, "confirmed-official");
  assert.equal(def("precious-trolley").subCategory, "グッズ");
  assert.equal(def("kieran").subCategory, "サポート");
});

test("AST宣言5件（なかまをよぶ／ツメをたてる／プレシャスキャリー／レシーバー／リサイクル）", () => {
  const call = act("drilbur#a1");
  assert.deepEqual(call.costs, [{ kind: "energy", energy: { count: 1, types: ["colorless"] } }]);
  assert.deepEqual(call.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "moveCards", "shuffleDeck"]);
  assert.deepEqual(call.effectProgram.steps[0].count, { kind: "upTo", value: 2 });
  assert.equal(call.effectProgram.steps[0].limitToBenchSpace, true);
  assert.equal(act("drilbur#a2").damage.base, 50);
  assert.deepEqual(act("drilbur#a2").costs,
    [{ kind: "energy", energy: { count: 3, types: ["colorless", "colorless", "colorless"] } }]);

  const trolley = act("precious-trolley#a1");
  assert.deepEqual(trolley.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "moveCards", "shuffleDeck"]);
  // 好きなだけ = count any、ベンチの空きで上限を切る。
  assert.deepEqual(trolley.effectProgram.steps[0].count, { kind: "any" });
  assert.equal(trolley.effectProgram.steps[0].limitToBenchSpace, true);
  assert.deepEqual(trolley.effectProgram.steps[0].filter,
    { category: "pokemon", isBasicPokemon: true });

  const receiver = act("team-rockets-transceiver#a1");
  assert.deepEqual(receiver.effectProgram.steps.map((s) => s.op),
    ["searchDeck", "revealCards", "moveCards", "shuffleDeck"]);
  assert.deepEqual(receiver.effectProgram.steps[0].filter,
    { category: "trainer", subCategory: "サポート", nameIncludes: "ロケット団" });

  const recycler = act("energy-recycler#a1");
  assert.deepEqual(recycler.effectProgram.steps.map((s) => s.op),
    ["chooseCards", "revealCards", "moveCards", "shuffleDeck"]);
  assert.deepEqual(recycler.effectProgram.steps[0].filter,
    { category: "energy", subCategory: "基本エネルギー" });
  assert.deepEqual(recycler.effectProgram.steps[0].count, { kind: "upTo", value: 5 });
  assert.equal(recycler.effectProgram.steps[2].to, "deck");

  // トレーナーズ実行ホワイトリスト未登録であることを明記する。
  for (const id of ["precious-trolley#a1", "team-rockets-transceiver#a1", "energy-recycler#a1"]) {
    assert.ok(act(id).sourceNote.includes("CAT_TRAINER_PROGRAMS"), id);
  }
});

test("placeholder2件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["mega-excadrill-ex#a1", "kieran#a1"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  // ほりくずすは基本ダメージ90のみ記録（山札破壊は未実装で過小）。
  assert.equal(act("mega-excadrill-ex#a1").damage.base, 90);
  assert.deepEqual(act("mega-excadrill-ex#a1").costs,
    [{ kind: "energy", energy: { count: 2, types: ["metal", "metal"] } }]);
  // マキシマムドリルは基本200、コストより2個以上多いとき+130（第1弾で宣言）。
  assert.equal(act("mega-excadrill-ex#a2").damage.base, 200);
  assert.equal(act("mega-excadrill-ex#a2").damage.formula.amount, 130);
  assert.deepEqual(act("mega-excadrill-ex#a2").costs,
    [{ kind: "energy", energy: { count: 3, types: ["metal", "metal", "metal"] } }]);
  assert.ok(act("kieran#a1").officialText.includes("2つの効果から1つを選んで使う"));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/mega-excadrill-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "K8c8xD-6KhbmQ-c4xxGD");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const byName = new Map(seed.definitions.map((d) => [d.name, d]));
  let ace = 0;
  for (const c of deck.cards) {
    const d = byName.get(c.name);
    assert.ok(d, c.name);
    if (d.isAceSpec) ace += c.count;
  }
  assert.equal(ace, 1);
  assert.equal(byName.get("プレシャスキャリー").deckLimit, 1);
  // 進化連鎖が閉じている。
  assert.equal(byName.get("メガドリュウズex").evolvesFrom, "モグリュー");
  assert.equal(byName.get("メタング").evolvesFrom, "ダンバル");
  assert.equal(byName.get("メタグロス").evolvesFrom, "メタング");
});
