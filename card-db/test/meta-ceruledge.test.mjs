import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-14 ソウブレイズex対応で追加した3種の宣言を確認する
   （代表リスト: 2026-12-13シティリーグ カードスタジアム小禄店 優勝、
   デッキコード fkFbVf-WHVKZD-FFwVkk、公式デッキシート印刷ページで60枚確認。
   不足3種 / 4行動を追加し、268→271種、381→385行動。
   ACE SPECはパーフェクトミキサー1枚（既収録）。
   カルボウは代表リストでSVLS 005/022×3とM2 083/080×1の別文面混在のため
   多数派のSVLS版のみ登録し、M2版は同名ブロッカーとして記録。
   モグリュー代表収録版 SV5M 039/071（特性ほりまくり）は既存定義
   （M5-044、なかまをよぶ）と同名別文面のため追加せずブロッカーとして記録） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加3種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const rows = [
    ["charcadet", "46188"],
    ["ceruledge-ex", "46189"],
    ["carmine", "45865"],
  ];
  for (const [id, officialId] of rows) {
    const d = def(id);
    assert.ok(d, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === officialId), id);
    assert.deepEqual(d.regulationMarks, ["H"], id);
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  // カルボウは公式個別ページの抽出が図鑑文のみで、数値は二次情報2件以上の一致。
  assert.equal(def("charcadet").fieldStatus.hp, "confirmed-secondary-2sources");
  assert.equal(def("charcadet").fieldStatus.retreatCost, "confirmed-secondary-2sources");
  // ソウブレイズexはHP・1進化・抵抗力なし・サイド2枚を公式で確認。
  assert.equal(def("ceruledge-ex").fieldStatus.hp, "confirmed-official");
  assert.equal(def("ceruledge-ex").fieldStatus.resistance, "confirmed-none-official");
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("ポケモン2種の数値（HP・タイプ・にげる・弱点/抵抗力・進化・サイド・テラスタル）", () => {
  const rows = [
    ["charcadet", 70, "basic", null, 1, 1, false],
    ["ceruledge-ex", 270, "stage1", "カルボウ", 2, 2, true],
  ];
  for (const [id, hp, stage, evolvesFrom, retreat, prize, isEx] of rows) {
    const d = def(id);
    assert.equal(d.hp, hp, id);
    assert.deepEqual(d.types, ["fire"], id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.evolvesFrom, evolvesFrom, id);
    assert.equal(d.retreatCost, retreat, id);
    assert.deepEqual(d.weakness, { type: "water", modifier: "x2" }, id);
    assert.equal(d.resistance, null, id);
    assert.equal(d.prizeValue, prize, id);
    assert.equal(d.isPokemonEx, isEx, id);
  }
  // テラスタル（ベンチでワザのダメージを受けない）は isTerastal で宣言。
  assert.equal(def("ceruledge-ex").isTerastal, true);
});

test("AST宣言2件（おにび／ゼイユ）", () => {
  assert.deepEqual(act("charcadet#a1").costs[0].energy.types, ["fire"]);
  assert.equal(act("charcadet#a1").damage.base, 20);
  assert.deepEqual(act("charcadet#a1").effectProgram.steps, []);

  // ゼイユ: 手札をすべてトラッシュして5枚引く（サポート）。
  const carmine = act("carmine#a1");
  assert.equal(carmine.kind, "trainer_effect");
  assert.equal(def("carmine").subCategory, "サポート");
  assert.deepEqual(carmine.effectProgram.steps.map((s) => s.op), ["discard", "draw"]);
  assert.deepEqual(carmine.effectProgram.steps[0].cards,
    { owner: "self", zone: "hand", selection: "auto" });
  assert.deepEqual(carmine.effectProgram.steps[1].count, { kind: "fixed", value: 5 });
  assert.ok(carmine.officialText.includes("先攻プレイヤーの最初の番でも使える"));
  // トレーナーズ実行ホワイトリスト未登録であることを明記する。
  assert.ok(carmine.sourceNote.includes("CAT_TRAINER_PROGRAMS"));
});

test("placeholder2件（しんえんほむら／アメジストレイジ）は effectProgram null で未実装・理由を明記する", () => {
  const flame = act("ceruledge-ex#a1");
  assert.equal(flame.kind, "attack");
  assert.equal(flame.name, "しんえんほむら");
  assert.deepEqual(flame.costs[0].energy.types, ["fire"]);
  assert.equal(flame.damage.base, 30);
  assert.equal(flame.damage.formula, null);
  assert.equal(flame.effectProgram, null);
  assert.ok(flame.officialText.includes("トラッシュにあるエネルギーの枚数×20"));
  assert.ok(flame.sourceNote.includes("未実装（placeholder）"));
  assert.ok(flame.sourceNote.includes("DAMAGE_COUNT_KINDS"));

  const rage = act("ceruledge-ex#a2");
  assert.equal(rage.kind, "attack");
  assert.equal(rage.name, "アメジストレイジ");
  assert.deepEqual(rage.costs[0].energy.types, ["fire", "psychic", "metal"]);
  assert.equal(rage.damage.base, 280);
  assert.equal(rage.effectProgram, null);
  assert.ok(rage.officialText.includes("すべてトラッシュする"));
  assert.ok(rage.sourceNote.includes("未実装（placeholder）"));
  assert.ok(rage.sourceNote.includes("countVal"));
});

test("同名ブロッカー（カルボウM2版／モグリューSV5M版）は追加されず既存定義のままである", () => {
  // カルボウ定義はSVLS版（おにび・にげる1）のみで、M2版のワザは無い。
  const charcadets = seed.definitions.filter((d) => d.name === "カルボウ");
  assert.equal(charcadets.length, 1);
  assert.equal(charcadets[0].definitionId, "charcadet");
  assert.equal(seed.actions.some((a) => a.name === "ちからをあつめる"), false);
  // モグリュー定義は既存M5-044版のみで、SV5M版の特性ほりまくりは無い。
  const drilburs = seed.definitions.filter((d) => d.name === "モグリュー");
  assert.equal(drilburs.length, 1);
  assert.equal(drilburs[0].definitionId, "drilbur");
  assert.equal(seed.actions.some((a) => a.name === "ほりまくり"), false);
});

test("代表リスト60枚・ACE SPEC1枚で、カード名がすべて定義に解決する", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/ceruledge-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "fkFbVf-WHVKZD-FFwVkk");
  assert.equal(deck.cards.reduce((n, c) => n + c.count, 0), 60);
  const names = new Set(seed.definitions.map((d) => d.name));
  for (const c of deck.cards) assert.ok(names.has(c.name), c.name);
  const ace = deck.cards.filter((c) =>
    seed.definitions.find((d) => d.name === c.name)?.isAceSpec);
  assert.deepEqual(ace.map((c) => [c.name, c.count]), [["パーフェクトミキサー", 1]]);
  const blender = seed.definitions.find((d) => d.name === "パーフェクトミキサー");
  assert.equal(blender.deckLimit, 1);
});
