// 教師データの記録器（WP-2）の基本の試験。形は docs/cpu-ml-wp2-plan-2026-12-20.md 第1・2節（承認済み）。
// 往復・境界値の詳しい試験は別に作る。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { Encoder, Decoder, hash8, sha256, HASH_HEX } from "../../tools/decision-env/record-format.mjs";
import { readShard, readShardSync } from "../../tools/decision-env/recorder.mjs";
import { recordRange, isEvalSeed } from "../../tools/decision-env/record.mjs";
import { hashOf } from "../../tools/decision-env/observation.mjs";

const ROOT = repoRoot();
const tmp = (name) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "rec-")), name);

test("数値の入れ子: 戻すと JSON の文字まで元と同じ（キーの順・文字列・負の数・小数・入れ子）", () => {
  const v = { z: 1, a: [0, -3, 2.5, "カード", null, true, false, { y: "x", b: [] }], m: {}, s: "", u: undefined };
  const enc = new Encoder();
  const e = enc.value(v);
  const dec = new Decoder();
  const add = enc.takeAdditions();
  dec.add(add[1], add[2]);
  assert.equal(JSON.stringify(dec.value(e)), JSON.stringify(v));
  assert.equal(enc.takeAdditions(), null, "足した辞書は一度だけ出す");
  assert.equal(hash8("ab".repeat(32)).length, HASH_HEX);
});

test("記録器: 1シード4試合を書いて読むと、試合の表・判断の表がそろい、ハッシュが作り直せて、普通の自己対戦と同じ試合", async () => {
  const file = tmp("t.rec.zst");
  const r = await recordRange({ root: ROOT, a: "dragapult-fire-v2", b: "basicbox-v3", look: false, seedStart: 9872, seedEnd: 9872, out: file, verifyPlain: 4 });
  assert.equal(r.games, 4);
  assert.equal(r.verified, 4, "4試合とも普通の自己対戦とログが一致した");
  const x = readShardSync(file);
  assert.equal(x.header.formatVersion, 1);
  assert.equal(x.header.deckA.id, "dragapult-fire-v2");
  assert.match(x.header.engineSourceHash, /^[0-9a-f]{64}$/);
  assert.equal(x.games.length, 4);
  assert.equal(x.decisions.length, r.decisions);
  assert.deepEqual(x.end, { ...x.end, games: 4, decisions: r.decisions, failures: 0, fallbacks: 0, verifyDiffers: 0 });
  // 試合の行: 先攻・後攻と側の4通り、勝敗、判断の行の範囲
  assert.deepEqual(x.games.map((g) => [g.aSide, g.first]), [["you", "you"], ["you", "cpu"], ["cpu", "you"], ["cpu", "cpu"]]);
  let start = 0;
  for (const g of x.games) {
    assert.equal(g.seed, 9872);
    assert.equal(g.result.status, "ok");
    assert.ok(["A", "B", null].includes(g.result.winnerDeck));
    assert.match(g.fingerprint, /^[0-9a-f]{64}$/);
    assert.equal(g.decisions.start, start);
    start += g.decisions.count;
    const ds = x.decisions.slice(g.decisions.start, g.decisions.start + g.decisions.count);
    assert.ok(ds.every((d) => d.gameIx === g.gameIx));
  }
  // 判断の行: 観測・候補のハッシュ（先頭8バイト）が、戻した値から作り直せる。教師の選択は合法
  for (const d of x.decisions) {
    assert.equal(hash8(hashOf(d.observation)), d.observationHash);
    assert.equal(hash8(sha256(JSON.stringify(d.candidates))), d.candidatesHash);
    assert.ok(d.teacherIndex >= 0 && d.legalMask[d.teacherIndex], "教師の選択は合法");
    assert.ok(["you", "cpu"].includes(d.actor));
    assert.equal(d.fallback, false);
  }
  // 流して読んでも同じ数
  let n = 0;
  for await (const row of readShard(file)) if (row.type === "decision") n++;
  assert.equal(n, r.decisions);
});

test("記録器: 教師比較・最終評価のシードは、教師データに使わない", async () => {
  assert.equal(isEvalSeed(705000), true);
  assert.equal(isEvalSeed(900001), true);
  assert.equal(isEvalSeed(100000), false);
  await assert.rejects(recordRange({ root: ROOT, a: "dragapult-fire-v2", b: "basicbox-v3", look: false, seedStart: 709999, seedEnd: 710000, out: tmp("x.rec.zst") }), /教師比較・最終評価/);
});
