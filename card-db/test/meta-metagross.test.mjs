import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 メタグロス／ゲノセクトex対応で追加した3種の宣言を確認する
   （代表リスト: 2026-12-12シティリーグ 三洋堂書店新開橋店 準優勝、
   デッキコード yRyMyX-jk416j-yMXyMX、公式デッキシート印刷ページで60枚確認。
   不足3種 / 4行動を追加し、191→194種、266→270行動） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加3種が存在し、公式出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["mega-mawile-ex", "48437", "I"], ["mega-skarmory-ex", "50066", "I"],
    ["philippe", "50160", "J"],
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
  // ジプソは鋼限定（公式本文抽出では［鋼］アイコンが欠落する）。
  assert.ok(def("philippe").regulationMarksNote.includes("鋼限定"));
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン2種の数値（HP・タイプ・にげる・弱点/抵抗力・サイド）", () => {
  const mawile = def("mega-mawile-ex");
  assert.equal(mawile.hp, 270);
  assert.deepEqual(mawile.types, ["metal"]);
  assert.equal(mawile.stage, "basic");
  assert.equal(mawile.evolvesFrom, null);
  assert.equal(mawile.retreatCost, 2);
  assert.deepEqual(mawile.weakness, { type: "fire", modifier: "x2" });
  assert.deepEqual(mawile.resistance, { type: "grass", amount: -30 });
  assert.equal(mawile.prizeValue, 3);
  assert.equal(mawile.isPokemonEx, true);
  assert.equal(mawile.isBasicPokemon, true);

  const skarmory = def("mega-skarmory-ex");
  assert.equal(skarmory.hp, 260);
  assert.deepEqual(skarmory.types, ["metal"]);
  assert.equal(skarmory.stage, "basic");
  assert.equal(skarmory.evolvesFrom, null);
  // にげる0は明示記録（未記録の0と区別する）。
  assert.equal(skarmory.retreatCost, 0);
  assert.deepEqual(skarmory.weakness, { type: "lightning", modifier: "x2" });
  assert.deepEqual(skarmory.resistance, { type: "fighting", amount: -30 });
  assert.equal(skarmory.prizeValue, 3);
  assert.equal(skarmory.isPokemonEx, true);
  assert.equal(skarmory.isBasicPokemon, true);

  // アイコン項目は公式本文で欠落するため TCGdex 補完として記録する。
  for (const d of [mawile, skarmory]) {
    assert.equal(d.fieldStatus.retreatCost, "confirmed-tcgdex", d.name);
    assert.equal(d.fieldStatus.types, "confirmed-tcgdex", d.name);
    assert.equal(d.fieldStatus.hp, "confirmed-official", d.name);
    assert.equal(d.fieldStatus.prizeValue, "confirmed-official", d.name);
  }
  assert.equal(def("philippe").category, "trainer");
  assert.equal(def("philippe").subCategory, "サポート");
});

test("AST宣言2件（ソニックリッパー／ジプソ）", () => {
  const ripper = act("mega-skarmory-ex#a1");
  assert.deepEqual(ripper.costs,
    [{ kind: "energy", energy: { count: 3, types: ["metal", "metal", "colorless"] } }]);
  // ダメージは対象選択型のため damage.base は0。
  assert.equal(ripper.damage.base, 0);
  assert.deepEqual(ripper.effectProgram.steps.map((s) => s.op),
    ["moveCards", "shuffleDeck", "choosePokemon", "forEach"]);
  // 付いているエネルギー全て（どうぐは含めない）を山札へ戻す。
  assert.deepEqual(ripper.effectProgram.steps[0].cards.filter, { category: "energy" });
  assert.equal(ripper.effectProgram.steps[0].cards.attachedTo, "source");
  assert.equal(ripper.effectProgram.steps[0].to, "deck");
  assert.equal(ripper.effectProgram.steps[2].target.zone, "field");
  assert.equal(ripper.effectProgram.steps[2].target.owner, "opponent");
  const dmg = ripper.effectProgram.steps[3].steps[0];
  assert.equal(dmg.op, "damage");
  assert.deepEqual(dmg.amount, { kind: "fixed", value: 220 });

  const philippe = act("philippe#a1");
  assert.deepEqual(philippe.trigger, { type: "played_from_hand", window: "immediate" });
  assert.deepEqual(philippe.effectProgram.steps.map((s) => s.op),
    ["choosePokemon", "chooseCards", "forEach"]);
  // 付け先は自分の鋼ポケモン、対象はトラッシュの基本鋼エネルギー2枚まで。
  assert.deepEqual(philippe.effectProgram.steps[0].target.filter, { types: ["metal"] });
  assert.equal(philippe.effectProgram.steps[0].target.zone, "field");
  assert.deepEqual(philippe.effectProgram.steps[1].filter,
    { category: "energy", subCategory: "基本エネルギー", types: ["metal"] });
  assert.deepEqual(philippe.effectProgram.steps[1].count, { kind: "upTo", value: 2 });
  // トレーナーズ実行ホワイトリスト未登録であることを明記する。
  assert.ok(philippe.sourceNote.includes("CAT_TRAINER_PROGRAMS"));
});

test("placeholder2件は effectProgram null で未実装・拡張案を明記する", () => {
  for (const id of ["mega-mawile-ex#a1", "mega-mawile-ex#a2"]) {
    const a = act(id);
    assert.equal(a.effectProgram, null, id);
    assert.ok(a.sourceNote.includes("未実装（placeholder）"), id);
    assert.ok(a.sourceNote.includes("拡張案"), id);
  }
  // がっつくは変動ダメージのため base 0。
  assert.equal(act("mega-mawile-ex#a1").damage.base, 0);
  assert.deepEqual(act("mega-mawile-ex#a1").costs,
    [{ kind: "energy", energy: { count: 2, types: ["metal", "metal"] } }]);
  // ビッグバイトは基本ダメージ260のみ記録（ダメカン条件は未実装で過大）。
  assert.equal(act("mega-mawile-ex#a2").damage.base, 260);
  assert.deepEqual(act("mega-mawile-ex#a2").costs,
    [{ kind: "energy", energy: { count: 3, types: ["metal", "metal", "colorless"] } }]);
  assert.ok(act("mega-mawile-ex#a2").sourceNote.includes("過大"));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/metagross-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "yRyMyX-jk416j-yMXyMX");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const byName = new Map(seed.definitions.map((d) => [d.name, d]));
  let ace = 0;
  for (const c of deck.cards) {
    const d = byName.get(c.name);
    assert.ok(d, c.name);
    if (d.isAceSpec) ace += c.count;
  }
  assert.equal(ace, 1);
  // ACE SPECはヒーローマント（収集済み、isAceSpec: true / deckLimit: 1）。
  assert.equal(byName.get("ヒーローマント").isAceSpec, true);
  assert.equal(byName.get("ヒーローマント").deckLimit, 1);
  // リオルは代表リストの2版とも seed 版と別文面（同名別文面ブロッカー）。
  assert.ok(deck.note.includes("同名別文面ブロッカー"));
  assert.equal(byName.get("リオル").hp, 80);
  // 進化連鎖が閉じている。
  assert.equal(byName.get("メタング").evolvesFrom, "ダンバル");
  assert.equal(byName.get("メタグロス").evolvesFrom, "メタング");
});
