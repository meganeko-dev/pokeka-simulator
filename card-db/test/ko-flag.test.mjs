import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  validateCardSeedFile,
  validateConditionExpr,
  validateDamageFormula,
} from "../src/validator.mjs";

const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const defByName = (n) => seed.definitions.find((d) => d.name === n);
const actionOf = (defName) => {
  const d = defByName(defName);
  return seed.actions.find((a) => a.definitionId === d.definitionId && a.kind === "trainer_effect");
};

// 2026-12-11: 「前の相手の番に、自分のポケモンがきぜつした」状態フラグの一般機構化（設計書 v1.2.11）。
test("pokemonKoedOnOpponentPrevTurn: 条件式として検証を通る（owner 省略／self／opponent）", () => {
  for (const cond of [
    { kind: "pokemonKoedOnOpponentPrevTurn" },
    { kind: "pokemonKoedOnOpponentPrevTurn", owner: "self" },
    { kind: "pokemonKoedOnOpponentPrevTurn", owner: "opponent" },
    { kind: "not", item: { kind: "pokemonKoedOnOpponentPrevTurn" } },
  ]) {
    const r = validateConditionExpr(cond);
    assert.equal(r.ok, true, JSON.stringify(r.errors));
  }
});

test("pokemonKoedOnOpponentPrevTurn: 不正な owner は拒否する", () => {
  const r = validateConditionExpr({ kind: "pokemonKoedOnOpponentPrevTurn", owner: "both" });
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.code === "condition-owner"), JSON.stringify(r.errors));
});

test("pokemonKoedOnOpponentPrevTurn: ダメージ式 addIfCondition の条件としても使える", () => {
  const r = validateDamageFormula({
    op: "addIfCondition",
    amount: 60,
    condition: { kind: "pokemonKoedOnOpponentPrevTurn" },
  });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test("アンフェアスタンプ: 公式テキストが TCGdex で確定し、使用条件が宣言要件になっている", () => {
  const d = defByName("アンフェアスタンプ");
  assert.ok(d);
  assert.equal(d.fieldStatus.officialText, "verified-tcgdex");
  assert.ok(
    (d.verificationSources || []).some((v) => v.source === "tcgdex" && v.cardId === "SV5a-053"),
    "出典 SV5a-053",
  );
  const a = actionOf("アンフェアスタンプ");
  assert.equal(a.officialTextStatus, "verified-tcgdex");
  assert.match(a.officialText, /前の相手の番に、自分のポケモンがきぜつしていなければ使えない/);
  assert.deepEqual(a.trigger, { type: "played_from_hand", window: "immediate" });
  assert.deepEqual(a.declaration, { kind: "pokemonKoedOnOpponentPrevTurn" });
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("さかてにとる: 公式どおり起動型で、宣言要件と特性名単位の使用制限を持つ", () => {
  const d = defByName("キチキギスex");
  assert.ok(d);
  assert.ok(
    (d.verificationSources || []).some(
      (v) => v.source === "tcgdex" && v.cardId === "SV6a-038" && (v.fields || []).includes("abilityText"),
    ),
    "出典 SV6a-038 / abilityText",
  );
  const a = seed.actions.find((x) => x.definitionId === d.definitionId && x.name === "さかてにとる");
  assert.ok(a);
  assert.equal(a.officialTextStatus, "verified-tcgdex");
  assert.match(a.officialText, /前の相手の番に、自分のポケモンがきぜつしていたなら、自分の番に1回使える/);
  assert.match(a.officialText, /すでに別の「さかてにとる」を使っていたなら、この特性は使えない/);
  assert.deepEqual(a.trigger, { type: "activated" });
  assert.deepEqual(a.declaration, { kind: "pokemonKoedOnOpponentPrevTurn" });
  assert.deepEqual(a.usageLimit, { max: 1, period: "turn", scope: "abilityName" });
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});
