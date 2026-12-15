import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-16 ピッピフーディン（しんじゅ型）対応で追加した2種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ カードショップ裁龍 オープン 優勝 くすくす選手、
   デッキコード H9gLnn-yUlJB6-NnnLnL、公式デッキシート印刷ページで60枚確認。
   不足2種（ゲノセクト、ハンディサーキュレーター）/ 3行動を追加し、
   319→321種、461→464行動。
   ケーシィM1S 036/063版とノコッチMC 574/742版は既存定義と同名別文面のため
   追加せずブロッカーとして記録した。旧代表リスト alakazam-v1 は不変） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加2種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const genesect = def("genesect");
  assert.ok(genesect);
  assert.equal(genesect.name, "ゲノセクト");
  assert.equal(genesect.category, "pokemon");
  assert.equal(genesect.stage, "basic");
  assert.equal(genesect.hp, 110);
  assert.deepEqual(genesect.types, ["metal"]);
  assert.equal(genesect.retreatCost, 1);
  assert.ok(genesect.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === "45915"));
  assert.deepEqual(genesect.regulationMarks, ["H"]);

  const circulator = def("handy-circulator");
  assert.ok(circulator);
  assert.equal(circulator.name, "ハンディサーキュレーター");
  assert.equal(circulator.category, "trainer");
  assert.equal(circulator.subCategory, "ポケモンのどうぐ");
  assert.ok(circulator.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === "45786"));
  assert.deepEqual(circulator.regulationMarks, ["H"]);

  // どちらもACE SPECではない（代表リストのACE SPECは既存のリッチエネルギー）。
  for (const d of [genesect, circulator]) {
    assert.equal(d.isAceSpec, false, d.definitionId);
    assert.equal(d.deckLimit, null, d.definitionId);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("AST宣言1件・placeholder2件の内訳が正しい", () => {
  // マグネブラストは通常ワザ（鋼無無・100、追加効果なし）。
  const blast = act("genesect#a2");
  assert.ok(blast.effectProgram);
  assert.deepEqual(blast.effectProgram.steps, []);
  assert.equal(blast.damage.base, 100);
  assert.deepEqual(blast.costs[0].energy.types, ["metal", "colorless", "colorless"]);
  // エースキャンセラーは isAceSpec フィルタとどうぐ付着条件が無く placeholder。
  const canceler = act("genesect#a1");
  assert.equal(canceler.effectProgram, null);
  assert.ok(canceler.sourceNote.includes("未実装（placeholder）"));
  assert.ok(canceler.sourceNote.includes("拡張案"));
  // ハンディサーキュレーターは on_damaged 誘発解決が無く placeholder。
  const circulator = act("handy-circulator#a1");
  assert.equal(circulator.effectProgram, null);
  assert.equal(circulator.trigger.type, "on_damaged");
  assert.ok(circulator.sourceNote.includes("未実装（placeholder）"));
  assert.ok(circulator.sourceNote.includes("拡張案"));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/alakazam-shinju-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "H9gLnn-yUlJB6-NnnLnL");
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
  assert.equal(byName.get("リッチエネルギー").deckLimit, 1);
  // 旧代表リスト（メガアブソルZ型）は変更せず併存する。
  const old = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/alakazam-v1.json", import.meta.url), "utf8"));
  assert.equal(old.sourceRef.deckCode, "yyMMy2-kSdhvf-22RMXp");
  assert.equal(old.cards.reduce((n, c) => n + c.count, 0), 60);
});
