import { test } from "node:test";
import assert from "node:assert/strict";
import { Encoder, Decoder, hash8, sideCode, sideName } from "../../tools/decision-env/record-format.mjs";

test("Encoder/Decoder round-trip preserves empty array, empty object, nested empty containers, -0 becomes 0 or -0 consistently with JSON", () => {
  const values = [
    [],
    {},
    { a: [], b: {} },
    [{}],
    [-0]
  ];

  for (const v of values) {
    const enc = new Encoder();
    const encoded = enc.value(v);
    const additions = enc.takeAdditions();
    const dec = new Decoder();
    if (additions) dec.add(additions[1], additions[2]);
    const decoded = dec.value(encoded);
    assert.equal(JSON.stringify(decoded), JSON.stringify(v));
  }
});

test("Encoder/Decoder round-trip large integer, unicode/Japanese strings, and an object whose undefined and function values are dropped", () => {
  const v = {
    largeInt: 9007199254740991,
    unicodeString: "Hello, 世界!",
    func: () => {},
    undef: undefined
  };

  const enc = new Encoder();
  const encoded = enc.value(v);
  const additions = enc.takeAdditions();
  const dec = new Decoder();
  if (additions) dec.add(additions[1], additions[2]);
  const decoded = dec.value(encoded);

  assert.equal(decoded.largeInt, v.largeInt);
  assert.equal(decoded.unicodeString, v.unicodeString);
  assert(!decoded.func);
  assert(!("undef" in decoded));
});

test("Decoder throws on an unknown dictionary index and on an unknown shape tag", () => {
  const dec = new Decoder();

  assert.throws(() => dec.value(-5), /辞書に無い番号/);
  assert.throws(() => dec.value([99]), /形の表に無い番号/);
});

test("hash8 truncates a long hex string to 16 chars and returns null for null/undefined/empty", () => {
  const longHex = "a".repeat(32);
  assert.equal(hash8(longHex), "aaaaaaaaaaaaaaaa");

  assert.equal(hash8(null), null);
  assert.equal(hash8(undefined), null);
  assert.equal(hash8(""), null);
});

test("sideCode/sideName round-trip you/cpu and sideCode throws on an invalid name", () => {
  assert.equal(sideName(sideCode("you")), "you");
  assert.equal(sideName(sideCode("cpu")), "cpu");

  assert.throws(() => sideCode("invalid"), /側の名前ではない/);
});
