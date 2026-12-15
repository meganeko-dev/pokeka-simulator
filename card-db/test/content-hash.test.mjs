// カード中身のハッシュ（2026-12-16）: 宣言内容から決まり、宣言を変えれば変わる
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { computeContentHash } from "../src/content-hash.mjs";
import { loadSources, contentHashOf, CONTENT_HASH_UNKNOWN } from "../../tools/selfplay/engine-host.mjs";

const readSeed = () => JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const reverseKeys = (v) => Array.isArray(v) ? v.map(reverseKeys)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, reverseKeys(x)])) : v;

test("スナップショットのハッシュは、seed の中身から計算した値と一致する", () => {
  assert.equal(loadSources().contentHash, computeContentHash(readSeed()));
});

test("並び順・キーの順・覚え書きだけの違いでは変わらない", () => {
  const seed = readSeed(), base = computeContentHash(seed);
  const other = reverseKeys({ definitions: [...seed.definitions].reverse(), actions: [...seed.actions].reverse() });
  assert.equal(computeContentHash(other), base);
  const noted = readSeed();
  noted.actions[0].sourceNote = "追記"; noted.definitions[0].verificationSources = []; noted.definitions[0].regulationMarksNote = "追記";
  assert.equal(computeContentHash(noted), base);
});

test("効果の宣言・配列の順・カードの値を変えると変わる", () => {
  const base = computeContentHash(readSeed());
  const changed = (edit) => { const s = readSeed(); edit(s); return computeContentHash(s); };
  const steps = (s) => s.actions.find((a) => a.effectProgram && a.effectProgram.steps && a.effectProgram.steps.length > 1).effectProgram.steps;
  assert.notEqual(changed((s) => { steps(s).pop(); }), base);
  assert.notEqual(changed((s) => { steps(s).reverse(); }), base, "手順の順番は中身の一部");
  assert.notEqual(changed((s) => { s.definitions.find((d) => d.hp).hp += 10; }), base);
  assert.notEqual(changed((s) => { s.actions.pop(); }), base);
});

test("ハッシュの記録が無い実験は「中身ハッシュ不明」になる", () => {
  assert.equal(contentHashOf({}), CONTENT_HASH_UNKNOWN);
  assert.equal(contentHashOf({ contentHash: null }, 12), CONTENT_HASH_UNKNOWN);
  assert.equal(contentHashOf({ contentHash: "0123456789abcdef" }, 12), "0123456789ab");
});
