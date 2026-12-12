import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile, validateEffectProgram } from "../src/validator.mjs";

const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const defByName = (n) => seed.definitions.find((d) => d.name === n);
const actionOf = (defName) => {
  const d = defByName(defName);
  return seed.actions.find((a) => a.definitionId === d.definitionId && a.kind === "trainer_effect");
};

// 2026-12-10: プログラムなし9件（placeholder 8件＋アカマツ）の公式照合とAST化。
const TARGETS = [
  ["アカマツ", "SV7-097"],
  ["エネルギーつけかえ", "M5-103"],
  ["夜のタンカ", "SV6a-056"],
  ["ガラスのラッパ", "SV7-089"],
  ["スペシャルレッドカード", "M4-072"], // 公式名（2026-12-11 改名）
  ["ハイダイ", "SV7-099"],
  ["クラッシュハンマー", "M5-104"],
  ["メイのはげまし", "M3-075"],
  ["ともだちてちょう", "SV1S-069"],
];

test("プログラムなし9件: 公式テキストが TCGdex で確定し、出典が残る", () => {
  for (const [name, cardId] of TARGETS) {
    const d = defByName(name);
    assert.ok(d, name);
    assert.equal(d.implementationStatus, "draft", name);
    assert.equal(d.fieldStatus.officialText, "verified-tcgdex", name);
    assert.ok(
      (d.verificationSources || []).some((v) => v.source === "tcgdex" && v.cardId === cardId),
      `${name} の出典 ${cardId}`,
    );
    const a = actionOf(name);
    assert.equal(a.officialTextStatus, "verified-tcgdex", name);
    assert.ok(a.officialText && a.officialText.length > 10, name);
  }
});

test("プログラムなし9件: 全件に効果プログラムがあり、検証を通る", () => {
  for (const [name] of TARGETS) {
    const a = actionOf(name);
    assert.ok(a.effectProgram && Array.isArray(a.effectProgram.steps) && a.effectProgram.steps.length > 0, name);
    const r = validateEffectProgram(a.effectProgram);
    assert.equal(r.ok, true, `${name}: ${JSON.stringify(r.errors)}`);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("全行動が効果プログラムか継続効果宣言のどちらかを持つ（未作成ゼロ）", () => {
  for (const a of seed.actions) {
    // ふしぎなアメ（2026-12-12）は進化の規則と一体のためエンジン組み込み（effectStatus: engine-builtin-*）とし、
    // その場合は理由を sourceNote に残す。
    if (String(a.effectStatus).startsWith("engine-builtin")) { assert.ok(a.sourceNote && a.sourceNote.includes("エンジン"), a.id); continue; }
    assert.ok(
      a.effectProgram !== null && a.effectProgram !== undefined || Array.isArray(a.continuousEffects),
      `${a.id} にプログラムも継続効果宣言も無い`,
    );
  }
  const placeholders = seed.definitions.filter((d) => d.implementationStatus === "placeholder");
  assert.deepEqual(placeholders.map((d) => d.name), []);
});

test("アカマツ: 2回の探索で異なるタイプを表し、1枚は手札・残りは付着へ", () => {
  const steps = actionOf("アカマツ").effectProgram.steps;
  const searches = steps.filter((s) => s.op === "searchDeck");
  assert.equal(searches.length, 2);
  assert.equal(searches[0].bind, "handCard");
  assert.equal(searches[1].excludeTypesOf, "$handCard");
  assert.ok(steps.some((s) => s.op === "moveCards" && s.cards === "$handCard" && s.to === "hand"));
  assert.ok(steps.some((s) => s.op === "shuffleDeck"));
});

test("使用条件は宣言要件で表されている", () => {
  // スペシャルレッドカード: 相手サイド3枚以下 = not(4枚以上)
  assert.deepEqual(actionOf("スペシャルレッドカード").declaration, {
    kind: "not",
    item: { kind: "countAtLeast", target: { owner: "opponent", selection: "auto", zone: "prizes" }, value: 4 },
  });
  // ハイダイ: 手札2枚を戻せること
  assert.deepEqual(actionOf("ハイダイ").declaration, {
    kind: "countAtLeast",
    target: { owner: "self", selection: "auto", zone: "hand" },
    value: 2,
  });
  // メイのはげまし: 自分のサイドが相手より多い
  assert.equal(actionOf("メイのはげまし").declaration.kind, "countCompare");
  assert.equal(actionOf("メイのはげまし").declaration.comparison, "gt");
  // ガラスのラッパ: 自分の場にテラスタルがいる
  assert.deepEqual(actionOf("ガラスのラッパ").declaration, {
    kind: "exists",
    target: { owner: "self", selection: "auto", zone: "field", filter: { isTerastal: true } },
  });
  // エネルギーつけかえ: 別のポケモンが必要（場に2匹以上）
  assert.equal(actionOf("エネルギーつけかえ").declaration.kind, "countAtLeast");
  assert.equal(actionOf("エネルギーつけかえ").declaration.value, 2);
});

test("ハイダイ／スペシャルレッドカードは山札の下（deckBottom）へ戻す", () => {
  for (const name of ["ハイダイ", "スペシャルレッドカード"]) {
    assert.ok(
      actionOf(name).effectProgram.steps.some((s) => s.op === "moveCards" && s.to === "deckBottom"),
      name,
    );
  }
});

test("v1.2.9: searchDeck.excludeTypesOf はリスト変数以外を拒否する", () => {
  const bad = {
    schemaVersion: 1,
    steps: [
      { op: "chooseNumber", bind: "n", min: 0, max: 2, selectionRequirement: "mandatoryExact", skipIfNoCandidates: false },
      { op: "searchDeck", bind: "found", count: { kind: "upTo", value: 1 }, filter: { category: "energy" }, selectionRequirement: "optional", skipIfNoCandidates: false, excludeTypesOf: "$n" },
    ],
  };
  const r = validateEffectProgram(bad);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.code === "search-deck-exclude-types-of-kind"), JSON.stringify(r.errors));
});

test("v1.2.9: moveCards の未知の行き先は拒否され、deckBottom は受理される", () => {
  const bad = { schemaVersion: 1, steps: [{ op: "moveCards", cards: "$x", to: "sideways" }] };
  const r1 = validateEffectProgram(bad);
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some((e) => e.code === "move-cards-to"), JSON.stringify(r1.errors));
  const good = { schemaVersion: 1, steps: [{ op: "moveCards", cards: { owner: "opponent", zone: "hand", selection: "auto" }, to: "deckBottom" }] };
  const r2 = validateEffectProgram(good);
  assert.equal(r2.ok, true, JSON.stringify(r2.errors));
});
