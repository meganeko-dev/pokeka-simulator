import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-15 メガスターミーex単独デッキ対応で追加した1種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ BOOKOFFPLUS アミューあつぎ店 優勝、
   チーカマ選手、デッキコード cx8c8D-cMTiBE-8G8xax、公式デッキ表示ページで
   60枚・コードを確認し、内訳はデッキコード確認ページの収録版つき一覧で確定。
   不足1種 / 1行動を追加し、271→272種、385→386行動。
   ACE SPECはプライムキャッチャー1枚（既収録、isAceSpec: true／deckLimit: 1）。
   メガスターミーex・ヒトデマンはイルカマンex対応で追加済みで、
   ネビュラビームはplaceholderのまま既存定義を変更していない） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);
const deck = JSON.parse(fs.readFileSync(new URL("../../tools/selfplay/decks/mega-starmie-v1.json", import.meta.url), "utf8"));

test("夜の鉱山が存在し、公式出典とレギュレーションを持ち、seed全体がバリデータを通過する", () => {
  const d = def("nighttime-mine");
  assert.ok(d);
  assert.equal(d.name, "夜の鉱山");
  assert.equal(d.category, "trainer");
  assert.equal(d.subCategory, "スタジアム");
  assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === "48710"));
  assert.deepEqual(d.regulationMarks, ["I"]);
  assert.equal(d.isAceSpec, false);
  assert.equal(d.deckLimit, null);
  assert.equal(d.fieldStatus.subCategory, "confirmed-official");
  assert.equal(d.fieldStatus.officialText, "confirmed-official");
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("夜の鉱山は attackCost の継続効果として宣言されている", () => {
  const a = act("nighttime-mine#a1");
  assert.equal(a.kind, "stadium_effect");
  assert.equal(a.effectProgram, null);
  assert.equal(a.continuousEffects.length, 1); // 第1弾で宣言
  assert.equal(a.continuousEffects[0].modify.field, "attackCost");
  assert.equal(a.continuousEffects[0].modify.operation, "add");
  assert.ok(a.officialText.includes("テラスタル"));
  assert.ok(a.sourceNote.includes("attackCost"));
});

test("代表リスト60枚がすべて名前解決でき、ACE SPECはプライムキャッチャー1枚", () => {
  const byName = new Map(seed.definitions.map((d) => [d.name, d]));
  assert.equal(deck.cards.reduce((sum, c) => sum + c.count, 0), 60);
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "cx8c8D-cMTiBE-8G8xax");
  let aceCount = 0;
  for (const c of deck.cards) {
    const d = byName.get(c.name);
    assert.ok(d, c.name);
    if (d.isAceSpec) aceCount += c.count;
  }
  assert.equal(aceCount, 1);
  assert.equal(byName.get("プライムキャッチャー").deckLimit, 1);
});

test("メガスターミーex既存定義は不変（ジェットブロー宣言済み／ネビュラビームは第1弾で宣言）", () => {
  const d = def("mega-starmie-ex");
  assert.equal(d.hp, 330);
  assert.equal(d.prizeValue, 3);
  assert.ok(act("mega-starmie-ex#a1").effectProgram);
  assert.equal(act("mega-starmie-ex#a2").damage.ignoreWeaknessResistance, true);
  assert.equal(act("mega-starmie-ex#a2").damage.ignoreEffectsOnDefender, true);
});
