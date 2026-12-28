// カード背面（山札・サイド）は、アプリに同梱した図だけで表示する。外部サイトの画像に頼らない。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (f) => fs.readFileSync(new URL("../../" + f, import.meta.url), "utf8");
const BACK = "js/card-back.svg";

test("カード背面の参照は、すべて同梱の図を指す", () => {
  const html = read("index.html"), tags = html.match(/<img class="cardback"[^>]*>/g);
  assert.equal(tags.length, 3); // 相手と自分の山札、サイドを作る cardBackImgHTML
  assert.equal(tags.filter((t) => t.includes(`src="${BACK}"`)).length, 2);
  assert.ok(html.includes(`window.CARD_BACK_IMAGE)||'${BACK}'`));
  const w = {};
  new Function("window", read("js/card-images.js"))(w);
  assert.equal(w.CARD_BACK_IMAGE, BACK);
  assert.ok(!html.includes("pokemontcg.io"));
});

test("背面の図は1つのファイルで完結し、js/ ごと配信される", () => {
  const svg = read(BACK);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 630 880"/);
  assert.ok(!/<script|<image|<foreignObject|<text/i.test(svg));
  for (const [, v] of svg.matchAll(/(?:href|src)="([^"]*)"/g)) assert.match(v, /^#/);
  for (const [, v] of svg.matchAll(/url\(([^)]*)\)/g)) assert.match(v, /^#/);
  assert.match(read("tools/verify-build.mjs"), /cpSync\('js','dist\/js'/);
});
