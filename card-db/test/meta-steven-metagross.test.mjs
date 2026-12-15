import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-16 ダイゴのメタグロスex対応で追加した6種の宣言を確認する
   （代表リスト: 2026-12-05シティリーグ GIRAFULLなんば店 ベスト4 りんパパ選手、
   デッキコード xx8D48-1LRRmN-xJ8G8c、公式デッキシート印刷ページで60枚確認。
   代表リストの不足5種＋進化連鎖の閉包1種（ポッタイシ）/ 10行動を追加し、
   313→319種、451→461行動。
   リオルは代表リストのSVM 064/175版が既存定義M1L-028版と同名別文面のため
   追加せずブロッカーとして記録した） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加6種が存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const expected = {
    "piplup": ["ポッチャマ", "basic", 70, "48367"],
    "prinplup": ["ポッタイシ", "stage1", 100, "48368"],
    "empoleon-ex": ["エンペルトex", "stage2", 320, "48398"],
    "stevens-beldum": ["ダイゴのダンバル", "basic", 70, "47291"],
    "stevens-metang": ["ダイゴのメタング", "stage1", 100, "47277"],
    "stevens-metagross-ex": ["ダイゴのメタグロスex", "stage2", 340, "47278"],
  };
  for (const [id, [name, stage, hp, cardId]] of Object.entries(expected)) {
    const d = def(id);
    assert.ok(d, id);
    assert.equal(d.name, name, id);
    assert.equal(d.category, "pokemon", id);
    assert.equal(d.stage, stage, id);
    assert.equal(d.hp, hp, id);
    assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === cardId), id);
    assert.deepEqual(d.regulationMarks, ["I"], id);
    // ACE SPECではない（代表リストのACE SPECは既存のプレシャスキャリー）。
    assert.equal(d.isAceSpec, false, id);
    assert.equal(d.deckLimit, null, id);
  }
  assert.equal(def("empoleon-ex").prizeValue, 2);
  assert.equal(def("stevens-metagross-ex").prizeValue, 2);
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("AST宣言8件・継続宣言1件・placeholder1件の内訳が正しい", () => {
  for (const id of ["piplup#a1", "piplup#a2", "prinplup#a1", "prinplup#a2",
    "stevens-beldum#a1", "stevens-metang#a1",
    "stevens-metagross-ex#a1", "stevens-metagross-ex#a2"]) {
    assert.ok(act(id).effectProgram, id);
  }
  // こうていのかまえは継続効果（replacement）で宣言。
  const stance = act("empoleon-ex#a1");
  assert.equal(stance.effectProgram, null);
  assert.equal(stance.continuousEffects[0].kind, "replacement");
  assert.equal(stance.continuousEffects[0].replaces.event, "attackEffect");
  // アイアンフェザーはダメージ軽減の語彙が無く placeholder。
  const feather = act("empoleon-ex#a2");
  assert.equal(feather.effectProgram, null);
  assert.equal(feather.damage.base, 210);
  assert.ok(feather.sourceNote.includes("未実装（placeholder）"));
  assert.ok(feather.sourceNote.includes("拡張案"));
  // エクスブートは超・鋼それぞれ最大1枚サーチ＋付ける形。
  const xboot = act("stevens-metagross-ex#a1");
  assert.equal(xboot.usageLimit.max, 1);
  assert.ok(JSON.stringify(xboot.effectProgram).includes('"psychic"'));
  assert.ok(JSON.stringify(xboot.effectProgram).includes('"metal"'));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/steven-metagross-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "xx8D48-1LRRmN-xJ8G8c");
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
  assert.equal(byName.get("プレシャスキャリー").deckLimit, 1);
  // 進化連鎖が閉じている（ポッタイシは代表リスト外の閉包追加）。
  assert.equal(byName.get("ポッタイシ").evolvesFrom, "ポッチャマ");
  assert.equal(byName.get("エンペルトex").evolvesFrom, "ポッタイシ");
  assert.equal(byName.get("ダイゴのメタング").evolvesFrom, "ダイゴのダンバル");
  assert.equal(byName.get("ダイゴのメタグロスex").evolvesFrom, "ダイゴのメタング");
});
