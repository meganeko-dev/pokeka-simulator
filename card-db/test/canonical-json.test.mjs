import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson } from '../../tools/decision-env/fingerprint.mjs';

describe('canonicalJson', () => {
  test('object keys are sorted recursively', () => {
    const input = { b: 2, a: 1, c: { z: 3, y: 2, x: 1 } };
    const expected = '{"a":1,"b":2,"c":{"x":1,"y":2,"z":3}}';
    assert.strictEqual(canonicalJson(input), expected);
  });

  test('undefined and function values are dropped from objects', () => {
    const input = { a: undefined, b: function() {}, c: 3 };
    const expected = '{"c":3}';
    assert.strictEqual(canonicalJson(input), expected);
  });

  test('undefined and function values in arrays become null', () => {
    const input = [undefined, function() {}, 2, null];
    const expected = '[null,null,2,null]';
    assert.strictEqual(canonicalJson(input), expected);
  });

  test('a circular reference becomes the string "[cycle]"', () => {
    const obj = { a: 1 };
    obj.self = obj;
    const expected = '{"a":1,"self":"[cycle]"}';
    assert.strictEqual(canonicalJson(obj), expected);
  });

  test('the same non-circular object referenced twice is serialized twice, not treated as a cycle', () => {
    const obj1 = { a: 1 };
    const obj2 = { b: obj1, c: obj1 };
    const expected = '{"b":{"a":1},"c":{"a":1}}';
    assert.strictEqual(canonicalJson(obj2), expected);
  });

  test('primitive values null, true, 42, and "text" serialize as JSON', () => {
    const input = [null, true, 42, 'text'];
    const expected = '[null,true,42,"text"]';
    assert.strictEqual(canonicalJson(input), expected);
  });
});
