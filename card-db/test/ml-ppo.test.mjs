// 案4（価値学習・PPO）の部品の試験: GAE の利得、softmax からの選び方、デッキを混ぜて変える道具、自己対戦のシードの決まり。
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { addGae } from "../../tools/ml/feed.mjs";
import { sampleIndex, rng, collect, gameSeed, collectRandSeed } from "../../tools/ml/ppo-collect.mjs";
import { TRAIN_DECKS, HOLDOUT_DECKS, loadDeckFile, buildPool, mutateDeck, checkDeck } from "../../tools/ml/deck-mutate.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("GAE: 指した側ごとに、報酬は最後の結果だけ（γ = 1）。手で計算した値と合う", () => {
  // you: 価値 0.2 → 0.5、結果は勝ち（+1）。cpu: 価値 −0.1 の1判断、結果は負け（−1）。順番は混ざっている
  const L = [{ actor: "you", oldv: 0.2, val: 1 }, { actor: "cpu", oldv: -0.1, val: -1 }, { actor: "you", oldv: 0.5, val: 1 }];
  addGae(L, 0.95);
  assert.ok(Math.abs(L[2].adv - 0.5) < 1e-12 && Math.abs(L[2].ret - 1.0) < 1e-12);
  assert.ok(Math.abs(L[0].adv - (0.3 + 0.95 * 0.5)) < 1e-12 && Math.abs(L[0].ret - 0.975) < 1e-12);
  assert.ok(Math.abs(L[1].adv - (-0.9)) < 1e-12 && Math.abs(L[1].ret - (-1)) < 1e-12);
});

test("softmax から選ぶ: 合法でない候補は選ばず、確率の対数は点数から出した値と合い、選ぶ割合が確率に近い", () => {
  const scores = [1.0, -Infinity, 0.0, 2.0];
  const z = Math.exp(1) + Math.exp(0) + Math.exp(2);
  const r = rng(11), n = [0, 0, 0, 0];
  for (let t = 0; t < 20000; t++) {
    const s = sampleIndex(scores, r, 1);
    assert.notEqual(s.index, 1);
    assert.ok(Math.abs(s.logp - (scores[s.index] - Math.log(z))) < 1e-12);
    n[s.index]++;
  }
  assert.ok(Math.abs(n[3] / 20000 - Math.exp(2) / z) < 0.02, String(n));
  assert.equal(sampleIndex([-Infinity, -Infinity], r).index, -1);
});

test("デッキを混ぜて変える: 60枚・同じ名前の上限・ACE SPEC 1枚まで。トレーナーズだけを同じ種類で入れ替え、材料にホールドアウトだけのカードは無い", () => {
  const P = buildPool(root);
  const trainNames = new Set(TRAIN_DECKS.flatMap((id) => loadDeckFile(root, id).cards.map((c) => c.name)));
  for (const id of HOLDOUT_DECKS) for (const c of loadDeckFile(root, id).cards) {
    if (trainNames.has(c.name)) continue;
    for (const g of Object.values(P.pool)) assert.ok(!g.some((p) => p.name === c.name), `ホールドアウトだけのカード ${c.name} が材料にある`);
  }
  const r = rng(12);
  for (const id of TRAIN_DECKS) {
    const deck = loadDeckFile(root, id);
    for (let t = 0; t < 20; t++) {
      const m = mutateDeck(deck, P, r, 3 + Math.floor(r() * 10));
      assert.equal(checkDeck(m.deck, P.defOf), null, id);
      const nonTrainer = (d) => JSON.stringify(d.cards.filter((c) => c.kind !== "trainer"));
      assert.equal(nonTrainer(m.deck), nonTrainer(deck), id);
      for (const [a, b] of m.swaps) assert.equal(P.defOf(a).subCategory.replace("ポケモンの", ""), P.defOf(b).subCategory.replace("ポケモンの", ""));
    }
  }
});

test("自己対戦のシードは、評価（700,000〜709,999）と最終評価（900,000〜）に入れない", async () => {
  await assert.rejects(collect({ root, model: "x", games: 1, seedStart: 705000, seedEnd: 705010, iter: 0, worker: 0, out: "/tmp/never" }), /評価/);
  await assert.rejects(collect({ root, model: "x", games: 1, seedStart: 699000, seedEnd: 800000, iter: 0, worker: 0, out: "/tmp/never" }), /評価/);
  await assert.rejects(collect({ root, model: "x", games: 1, seedStart: 899990, seedEnd: 900005, iter: 0, worker: 0, out: "/tmp/never" }), /評価/);
});

test("自己対戦のシードの決め方: legacy は元の式のまま（35回りで2,623種類）、sequential は範囲を使い切るまで重ならない", () => {
  const count = (scheme, i0, i1) => {
    const n = new Map();
    for (let iter = i0; iter <= i1; iter++) for (let worker = 0; worker < 8; worker++) for (let g = 0; g < 2500; g++) {
      const s = gameSeed({ scheme, seedStart: 800000, seedEnd: 899999, iter, worker, workers: 8, games: 2500, g });
      assert.ok(s >= 800000 && s <= 899999);
      n.set(s, (n.get(s) || 0) + 1);
    }
    return { kinds: n.size, max: Math.max(...n.values()) };
  };
  assert.equal(gameSeed({ seedStart: 800000, seedEnd: 899999, iter: 37, worker: 1, games: 2500, g: 5 }), 800000 + ((37 * 1000003 + 100003 + 5) % 100000));
  assert.deepEqual(count("legacy", 0, 34), { kinds: 2623, max: 280 });
  assert.deepEqual(count("sequential", 35, 39), { kinds: 100000, max: 1 });
  assert.deepEqual(count("sequential", 0, 34), { kinds: 100000, max: 7 });
  assert.throws(() => gameSeed({ scheme: "sequential", seedStart: 800000, seedEnd: 899999, iter: 0, worker: 0, games: 1, g: 0 }), /workers/);
  assert.throws(() => gameSeed({ scheme: "x", seedStart: 800000, seedEnd: 899999, iter: 0, worker: 0, games: 1, g: 0 }), /知らない/);
});

test("--run-seed: 0 は元の乱数のまま。違う番号なら、回り・ワーカー・番号の組ごとに種が違う", () => {
  const old = rng(((3 + 1) * 2654435761) ^ ((5 + 1) * 40503) ^ 0x5bd1e995), now = rng(collectRandSeed(3, 5));
  for (let i = 0; i < 5; i++) assert.equal(now(), old());
  const s = new Set();
  for (let r = 0; r < 3; r++) for (let i = 0; i < 40; i++) for (let w = 0; w < 8; w++) s.add(collectRandSeed(i, w, r));
  assert.equal(s.size, 960);
});

test("PPO の学習の止める線（WP2-PPO-4B）", async () => {
  const { guardReasons } = await import("../../tools/ml/ppo-guard.mjs");
  const ok = { collect: { games: 20000, failed: 100 }, train: { approxKlOld: 0.0048, klRef: 0.026 } };
  assert.deepEqual(guardReasons(ok), []);
  assert.equal(guardReasons({ ...ok, collect: { games: 20000, failed: 101 } }).length, 1);
  assert.equal(guardReasons({ ...ok, train: { approxKlOld: 0.06, klRef: 0.6 } }).length, 2);
});
