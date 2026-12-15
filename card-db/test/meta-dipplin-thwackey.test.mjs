import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-16 カミッチュ／バチンキー対応で追加した1種の宣言を確認する
   （代表リスト: 2026-12-05シティリーグ ブックオフ相模大野店 優勝 だらる選手、
   デッキコード vkV1kb-lW7KOl-5dFVvf、公式デッキシート印刷ページで60枚確認。
   不足1種 / 1行動を追加し、312→313種、450→451行動。
   カジッチュは代表リストのSV5a 048/066版が既存定義SV8a-008版と同名別文面のため
   追加せずブロッカーとして記録した） */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("ハンドトリマーが存在し、出典とレギュレーションマークを持ち、seed全体がバリデータを通過する", () => {
  const d = def("hand-trimmer");
  assert.ok(d);
  assert.equal(d.name, "ハンドトリマー");
  assert.equal(d.category, "trainer");
  assert.equal(d.subCategory, "グッズ");
  assert.ok(d.verificationSources.some((s) => s.source === "official-card-db" && s.cardId === "49369"));
  assert.deepEqual(d.regulationMarks, ["H"]);
  // ACE SPECではない（代表リストのACE SPECは既存のシークレットボックス）。
  assert.equal(d.isAceSpec, false);
  assert.equal(d.deckLimit, null);
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("placeholder1件は effectProgram null で未実装・拡張案を明記する", () => {
  const a = act("hand-trimmer#a1");
  assert.equal(a.effectProgram, null);
  assert.ok(a.officialText.includes("手札が5枚になるようにトラッシュする"));
  assert.ok(a.sourceNote.includes("未実装（placeholder）"));
  assert.ok(a.sourceNote.includes("拡張案"));
});

test("代表リスト60枚・ACE SPEC1枚・全カード名がseedで引ける", () => {
  const deck = JSON.parse(fs.readFileSync(
    new URL("../../tools/selfplay/decks/dipplin-thwackey-v1.json", import.meta.url), "utf8"));
  assert.equal(deck.estimated, false);
  assert.equal(deck.sourceRef.deckCode, "vkV1kb-lW7KOl-5dFVvf");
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
  assert.equal(byName.get("シークレットボックス").deckLimit, 1);
  // 進化連鎖が閉じている（カジッチュは同名別文面ブロッカーで既存定義に解決）。
  assert.equal(byName.get("カミッチュ").evolvesFrom, "カジッチュ");
  assert.equal(byName.get("バチンキー").evolvesFrom, "サルノリ");
  assert.equal(byName.get("アズマオウ").evolvesFrom, "トサキント");
});
