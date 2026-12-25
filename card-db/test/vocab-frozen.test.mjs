import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { buildVocab, VOCAB_ALIASES } from "../../tools/ml/features.mjs";
import { unpack } from "../../tools/ml/browser.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (f) => JSON.parse(fs.readFileSync(new URL("../../" + f, import.meta.url)));

test("カードを足しても、学習済みの重み（版2b・m035）の語彙のハッシュは変わらない", () => {
  const V = buildVocab(root);
  for (const f of ["tools/ml/v2b.json", "tools/ml/m035.json"]) assert.equal(read(f).weights.vocabHash, V.hash);
  assert.ok(read("card-db/seed/decks-3-seed.json").definitions.length > V.nDefs - 1);
});

test("後から足したリオル（SVM-064）は、道具でも画面でも元のリオルの番号で読む", () => {
  const V = buildVocab(root), B = unpack(read("tools/ml/m035.json")).V;
  for (const v of [V, B]) for (const a of VOCAB_ALIASES) {
    assert.ok(v.defIndex.get(a.base) > 0);
    assert.equal(v.defIndex.get(a.definitionId), v.defIndex.get(a.base));
    assert.equal(v.nameIndex.get(a.name), v.defIndex.get(a.base));
  }
  const names = new Set(read("card-db/seed/decks-3-seed.json").definitions.map((d) => d.variant ? `${d.name}（${d.variant}）` : d.name));
  for (const a of VOCAB_ALIASES) assert.ok(names.has(a.name));
});
