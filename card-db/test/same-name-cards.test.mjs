// 同じ名前で中身が違うカードを識別名で見分ける（docs/same-name-cards-plan-2026-12-18.md）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { identityName, validateCardSeedFile } from "../src/validator.mjs";
import { board } from "./helpers/extension-catalog.mjs";

const seed = () => JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
/** seed のリオルを写して1件足し、その検証のエラーコードを返す */
function codesWith(change) {
  const s = seed(), base = s.definitions.find((d) => d.definitionId === "riolu");
  s.definitions.push({ ...structuredClone(base), definitionId: "test-copy", actions: [], ...change });
  return validateCardSeedFile(s).errors.map((e) => e.code);
}

test("識別名は、variant があれば「名前（variant）」、無ければ名前のまま", () => {
  assert.equal(identityName({ name: "リオル" }), "リオル");
  assert.equal(identityName({ name: "リオル", variant: "TEST-1" }), "リオル（TEST-1）");
});

test("カード検証: 同じ名前を見分けなしで2つ登録すると止まる", () => {
  assert.ok(codesWith({}).includes("definition-name-duplicate"));
  const ok = codesWith({ variant: "TEST-1" });
  assert.ok(!ok.some((c) => /^definition-(name-duplicate|variant)/.test(c)), ok.join());
  assert.ok(codesWith({ variant: "" }).includes("definition-variant"));
  assert.ok(codesWith({ name: "無いカード", variant: "TEST-1" }).includes("definition-variant-base"));
});

test("選択画面: 名前そのものに括弧があるカードを、括弧を外した別のカードと読み違えない", () => {
  const { win } = board(["ドロンチ"], ["ドロンチ"]), read = (label) => win.candidateCardName({ label, value: 0 });
  assert.equal(read("イルカマン（変化）"), "イルカマン（変化）");
  assert.equal(read("自分の イルカマン（変化）"), "イルカマン（変化）");
  assert.equal(read("イルカマン（HP残り 150）"), "イルカマン");
  assert.equal(read("イルカマン（変化）（HP残り 100）"), "イルカマン（変化）");
});
