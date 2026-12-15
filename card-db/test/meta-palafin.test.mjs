import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-13 イルカマンex対応で追加した5種の宣言を確認する
   （代表リスト: シティリーグ2027シーズン2 ベスト8、予選5-1、
   デッキコード YxG8x8-HQu5b3-xYcGKx、公式デッキシートで60枚確認。
   知人のリストは不明カードが残るため代表リストであり知人の60枚ではない。
   イルカマン MC-215 はHP100・マイティチェンジ版で、seedの「イルカマン」
   （SV5K-023、HP150・特性なし）とは別カード。マイティチェンジ版は
   「イルカマン（変化）」として登録済みのため追加していない） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);
const IDS = ["staryu", "mega-starmie-ex", "psyduck", "maximum-belt", "maxis-passion"];

test("追加5種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  for (const id of IDS) {
    assert.ok(def(id), id);
    assert.ok(def(id).verificationSources.length > 0, id);
    assert.ok(def(id).regulationMarks.length > 0, id);
    if (id !== "staryu") { // ヒトデマンは公式ID未確認でTCGdex出典のみ
      assert.ok(def(id).verificationSources.some((s) => s.source === "official-card-db"), id);
    }
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ヒトデマン／メガスターミーex: 進化連鎖、ジェットブローはベンチ50、ネビュラビームは弱点・抵抗力・効果を計算しない", () => {
  const st = def("staryu");
  assert.equal(st.hp, 70);
  assert.deepEqual(st.types, ["water"]);
  assert.equal(st.retreatCost, 1);
  assert.deepEqual(st.weakness, { type: "lightning", modifier: "x2" });
  assert.equal(act("staryu#a1").damage.base, 20);
  assert.deepEqual(act("staryu#a1").costs[0].energy.types, ["water"]);
  const ms = def("mega-starmie-ex");
  assert.equal(ms.hp, 330);
  assert.equal(ms.stage, "stage1");
  assert.equal(ms.evolvesFrom, "ヒトデマン");
  assert.equal(ms.retreatCost, 2);
  assert.equal(ms.prizeValue, 3);
  assert.equal(ms.isPokemonEx, true);
  const jet = act("mega-starmie-ex#a1");
  assert.equal(jet.damage.base, 120);
  assert.deepEqual(jet.costs[0].energy.types, ["water"]);
  assert.deepEqual(jet.effectProgram.steps.map((s) => s.op), ["choosePokemon", "forEach"]);
  assert.equal(jet.effectProgram.steps[0].target.zone, "bench");
  assert.equal(jet.effectProgram.steps[1].steps[0].amount.value, 50);
  const nebula = act("mega-starmie-ex#a2");
  assert.equal(nebula.damage.base, 210);
  assert.deepEqual(nebula.costs[0].energy.types, ["colorless", "colorless", "colorless"]);
  assert.equal(nebula.damage.ignoreWeaknessResistance, true); // 第1弾で宣言
  assert.equal(nebula.damage.ignoreEffectsOnDefender, true);
});

test("コダック: しめりけは未実装、ぶつかるは通常ワザ", () => {
  const ps = def("psyduck");
  assert.equal(ps.hp, 70);
  assert.equal(ps.retreatCost, 1);
  assert.equal(act("psyduck#a1").kind, "ability");
  assert.equal(act("psyduck#a1").effectProgram, null);
  assert.ok(act("psyduck#a1").sourceNote.includes("未実装"));
  assert.equal(act("psyduck#a2").damage.base, 20);
  assert.deepEqual(act("psyduck#a2").costs[0].energy.types, ["colorless", "colorless"]);
});

test("マキシマムベルトはACE SPEC（deckLimit 1）で未実装、マキシの熱血はサポートで未実装", () => {
  const belt = def("maximum-belt");
  assert.equal(belt.subCategory, "ポケモンのどうぐ");
  assert.equal(belt.isAceSpec, true);
  assert.equal(belt.deckLimit, 1);
  assert.equal(act("maximum-belt#a1").effectProgram, null);
  assert.ok(act("maximum-belt#a1").sourceNote.includes("未実装"));
  const maxi = def("maxis-passion");
  assert.equal(maxi.subCategory, "サポート");
  assert.equal(maxi.isAceSpec, false);
  assert.equal(act("maxis-passion#a1").effectProgram, null);
  assert.ok(act("maxis-passion#a1").sourceNote.includes("未実装"));
});

test("イルカマン同名問題: seedの「イルカマン」はHP150版のまま、マイティチェンジ版は別名で1件ずつ", () => {
  const palafin = seed.definitions.filter((d) => d.name === "イルカマン");
  assert.equal(palafin.length, 1);
  assert.equal(palafin[0].hp, 150); // SV5K-023。代表リストのMC-215（HP100）とは別カード
  const shift = seed.definitions.filter((d) => d.name === "イルカマン（変化）");
  assert.equal(shift.length, 1);
  assert.equal(shift[0].hp, 100);
});

test("評価用デッキ palafin-v1 は60枚・ACE SPEC 1枚・全カード名がseedで解決できる", () => {
  const deck = JSON.parse(fs.readFileSync(new URL("../../tools/selfplay/decks/palafin-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.cards.reduce((s, c) => s + c.count, 0), 60);
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "YxG8x8-HQu5b3-xYcGKx");
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(c.name), c.name);
  const ace = deck.cards.filter((c) => seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["マキシマムベルト", 1]]);
});
