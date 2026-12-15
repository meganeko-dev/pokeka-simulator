// 古いカード名のままのデッキで、効果の無いカードとして動いていたことがある（docs/connect-sharpedo-report-2026-12-16.md）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { board } from "./helpers/extension-catalog.mjs";

test("自己対戦のデッキのカードは、どれもカタログに見つかる（古い名前は読み替える）", () => {
  const { win } = board(["ドロンチ"], ["ドロンチ"]), dir = new URL("../../tools/selfplay/decks/", import.meta.url), missing = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json")))
    for (const c of JSON.parse(fs.readFileSync(new URL(f, dir), "utf8")).cards)
      if (!win.CATALOG_DEF_BY_NAME[win.normalizeCardName(c.name)]) missing.push(f + ": " + c.name);
  assert.deepEqual(missing, []);
});
