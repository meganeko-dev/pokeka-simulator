// スナップショットハッシュの覚え置き（docs/cpu-ml-snapshot-hash-cache-proposal-2026-12-19.md）のテスト。
// シードは動作確認用の範囲（11〜9,999）だけを使う（docs/experiments/ledger.md）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot, createSnapshotHashMemo, SNAPSHOT_HASH_MEMO_LIMIT } from "../../tools/selfplay/engine-host.mjs";
import { playMatch, WRAPPERS } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, setNewGameSeed } from "../../tools/selfplay/setup.mjs";

const ROOT = repoRoot();
const deck = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const DECKS = ["basicbox-v3", "dragapult-fire-v2", "mega-sharpedo-v1", "crustle-v1", "raging-bolt-v1"].map(deck);
const HEX64 = /^[0-9a-f]{64}$/;

// 試合を始めて（newGame まで）、記録されたスナップショットハッシュを返す
function snapshotHashOf(loaded, you, cpu, seed = 1300) {
  const { win, ctrl } = createEngine(loaded);
  installSetupHelpers(win);
  runIn(win, WRAPPERS);
  win.__spDecks = {
    __you: { id: "__you", name: you.name, versions: [{ ver: 1, cards: you.cards }] },
    __cpu: { id: "__cpu", name: cpu.name, versions: [{ ver: 1, cards: cpu.cards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  setNewGameSeed(ctrl, seed);
  win.newGame();
  return { hash: win.S.catalogRelease.snapshotHash, win };
}

test("覚え置きの有無で、どのデッキの組でもスナップショットハッシュが同じ", () => {
  const withMemo = loadSources(ROOT);
  const noMemo = { ...loadSources(ROOT), snapshotHashMemo: null };
  for (const a of DECKS) for (const b of DECKS) {
    const h1 = snapshotHashOf(withMemo, a, b).hash;
    const h2 = snapshotHashOf(withMemo, a, b).hash; // 2回目は覚えた値
    const h0 = snapshotHashOf(noMemo, a, b).hash;
    assert.match(h0, HEX64);
    assert.equal(h1, h0, `${a.name} / ${b.name}`);
    assert.equal(h2, h0, `${a.name} / ${b.name}（2回目）`);
  }
  const st = withMemo.snapshotHashMemo.stats();
  assert.equal(st.misses, DECKS.length * DECKS.length);
  assert.equal(st.hits, DECKS.length * DECKS.length);
  assert.equal(st.rejected, 0);
});

test("覚え置きがないとき（ブラウザと同じ）は、口を渡さず毎回計算する", () => {
  const noMemo = { ...loadSources(ROOT), snapshotHashMemo: null };
  const { hash, win } = snapshotHashOf(noMemo, DECKS[0], DECKS[1]);
  assert.equal(win.__snapshotHashMemo, undefined);
  assert.equal(win.__catalogSnapshotSha256, undefined);
  assert.match(hash, HEX64);
});

test("デッキを1枚変えると別のキーになり、計算し直す", () => {
  const loaded = loadSources(ROOT);
  const a = DECKS[0], b = DECKS[1];
  const h0 = snapshotHashOf(loaded, a, b).hash;
  const changed = JSON.parse(JSON.stringify(a));
  const i = changed.cards.findIndex((c) => c.count > 1);
  changed.cards[i].count -= 1;
  changed.cards.push({ name: "基本雷エネルギー", count: 1 });
  const h1 = snapshotHashOf(loaded, changed, b).hash;
  const h1ref = snapshotHashOf({ ...loadSources(ROOT), snapshotHashMemo: null }, changed, b).hash;
  assert.notEqual(h1, h0);
  assert.equal(h1, h1ref);
  assert.equal(loaded.snapshotHashMemo.stats().misses, 2);
  assert.equal(loaded.snapshotHashMemo.stats().hits, 0);
});

test("カタログの本文が変わると別のキーになる（本文の sha256 をキーに入れる）", () => {
  const loaded = loadSources(ROOT);
  const h0 = snapshotHashOf(loaded, DECKS[0], DECKS[1]).hash;
  // 本文が1文字違うファイルを読んだことにする（値は同じでも、キーが違えば覚えた値を使わない）
  const other = { ...loaded, catalogSnapshotSha256: loaded.catalogSnapshotSha256.replace(/^./, (c) => (c === "0" ? "1" : "0")) };
  const h1 = snapshotHashOf(other, DECKS[0], DECKS[1]).hash;
  assert.equal(h1, h0);
  assert.equal(loaded.snapshotHashMemo.stats().misses, 2);
  assert.equal(loaded.snapshotHashMemo.stats().hits, 0);
});

test("上限を超えると、いちばん長く使っていない組から捨てる", () => {
  const memo = createSnapshotHashMemo();
  assert.equal(memo.limit, SNAPSHOT_HASH_MEMO_LIMIT);
  const val = (i) => i.toString(16).padStart(64, "0");
  for (let i = 0; i < SNAPSHOT_HASH_MEMO_LIMIT; i++) memo.lookup("k" + i, () => val(i));
  memo.lookup("k0", () => assert.fail("k0 は覚えているはず")); // k0 を使ったので、いちばん古いのは k1
  memo.lookup("k" + SNAPSHOT_HASH_MEMO_LIMIT, () => val(SNAPSHOT_HASH_MEMO_LIMIT));
  assert.equal(memo.size(), SNAPSHOT_HASH_MEMO_LIMIT);
  assert.equal(memo.stats().evicted, 1);
  let recomputed = false;
  memo.lookup("k1", () => { recomputed = true; return val(1); });
  assert.ok(recomputed, "k1 は捨てられているはず");
  memo.lookup("k0", () => assert.fail("k0 は残っているはず"));
});

test("型の違う値やキーは覚えず、計算した値をそのまま返す", () => {
  const memo = createSnapshotHashMemo();
  const warn = console.warn; console.warn = () => {};
  try {
    assert.equal(memo.lookup("k", () => "not-a-hash"), "not-a-hash");
    assert.equal(memo.lookup("k", () => "A".repeat(64)), "A".repeat(64)); // 大文字は不可
    assert.equal(memo.lookup("k", () => 123), 123);
    assert.equal(memo.lookup(42, () => "0".repeat(64)), "0".repeat(64));
    assert.equal(memo.lookup("x".repeat(64 * 1024 + 1), () => "0".repeat(64)), "0".repeat(64));
  } finally { console.warn = warn; }
  assert.equal(memo.size(), 0);
  assert.equal(memo.stats().rejected, 5);
});

test("vm に渡すのは検査つきの関数だけで、入れ物そのものは渡さない", () => {
  const loaded = loadSources(ROOT);
  const { win } = snapshotHashOf(loaded, DECKS[0], DECKS[1]);
  assert.equal(typeof win.__snapshotHashMemo, "function");
  assert.equal(win.__snapshotHashMemo, loaded.snapshotHashMemo.lookup);
  const visible = Object.keys(win).filter((k) => /snapshotHash/i.test(k)).sort();
  assert.deepEqual(visible, ["__snapshotHashMemo"]);
  for (const v of Object.values(win)) assert.ok(!(v instanceof Map && v.size > 0 && [...v.values()].every((x) => HEX64.test(x))), "覚え置きの Map が vm に見えている");
});

test("覚え置きの有無で、試合のログ全文（snapshot_hash の行を含む）が同じ", () => {
  const withMemo = loadSources(ROOT);
  const noMemo = { ...loadSources(ROOT), snapshotHashMemo: null };
  const [A, B] = [DECKS[1], DECKS[0]];
  for (const seed of [1310, 1311]) {
    const cfg = { seed, matchId: "m" + seed, decks: { you: A, cpu: B }, lookahead: { you: false, cpu: false } };
    const r1 = playMatch({ ...cfg, loaded: withMemo });
    const r2 = playMatch({ ...cfg, loaded: withMemo }); // 2試合目は覚えた値
    const r0 = playMatch({ ...cfg, loaded: noMemo });
    assert.equal(r0.status, "ok");
    assert.equal(r1.logHash, r0.logHash);
    assert.equal(r2.logHash, r0.logHash);
    assert.equal(r1.logHashNorm, r0.logHashNorm);
  }
  assert.ok(withMemo.snapshotHashMemo.stats().hits >= 3);
});
