// WP-2 教師データ生成の手順（gen-teacher.mjs）の基本の試験: シードの割り当てと、小さい実行。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { planShards } from "../../tools/decision-env/gen-teacher.mjs";
import { isEvalSeed } from "../../tools/decision-env/record.mjs";
import { readShardSync } from "../../tools/decision-env/recorder.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TEN = ["basicbox-v3", "dragapult-fire-v1", "dragapult-fire-v2", "mega-excadrill-v1", "mega-lucario-z-metang-v1",
  "mega-sharpedo-v1", "metagross-v1", "raging-bolt-v1", "steven-metagross-v1", "toxtricity-v1"];

test("10デッキの総当たりは55組。区画5,000・シャード5つまでで、シードは重ならず 100,000〜399,999 の中、評価の範囲に入らない", () => {
  for (const d of TEN) assert.ok(fs.existsSync(path.join(root, "tools/selfplay/decks", d + ".json")), d);
  const { pairs, shards } = planShards({ decks: TEN, look: "on", base: 100000, block: 5000, shardSeeds: 1000, shardFrom: 0, shardTo: 4, outDir: "/x" });
  assert.equal(pairs.length, 55);
  assert.equal(pairs.filter(([a, b]) => a === b).length, 10);
  assert.equal(shards.length, 275);
  const seen = new Set();
  for (const s of shards) for (let x = s.seedStart; x <= s.seedEnd; x++) {
    assert.ok(!seen.has(x), "重なり " + x); seen.add(x);
    assert.ok(x >= 100000 && x <= 399999 && !isEvalSeed(x));
  }
  assert.equal(new Set(shards.map((s) => s.out)).size, 275);
  assert.throws(() => planShards({ decks: TEN, look: "on", base: 100000, block: 5000, shardSeeds: 1000, shardFrom: 0, shardTo: 5, outDir: "/x" }), /区画を越える/);
});

test("小さい実行: 同じデッキどうしを含む3組を書き、manifest と各シャードがそろう。2回目は飛ばす", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "teacher-gen-"));
  try {
    const run = () => execFileSync(process.execPath, [path.join(root, "tools/decision-env/gen-teacher.mjs"),
      "--decks", "basicbox-v3,mega-sharpedo-v1", "--look", "off", "--base", "9500", "--block", "2", "--shard-seeds", "1",
      "--shards", "0-0", "--jobs", "3", "--verify", "4", "--out-dir", dir], { encoding: "utf8" });
    const first = run();
    assert.match(first, /"done":3,"bad":0/);
    const rows = fs.readFileSync(path.join(dir, "manifest.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map((r) => r.seedStart).sort(), [9500, 9502, 9504]);
    for (const r of rows) {
      assert.equal(r.code, 0);
      const sh = readShardSync(path.join(dir, r.out));
      assert.equal(sh.games.length, 4);
      assert.equal(sh.end.verifiedPlain, 4);
      assert.equal(sh.end.verifyDiffers, 0);
      assert.equal(sh.header.deckA.id, r.a);
      assert.equal(sh.header.deckB.id, r.b);
    }
    assert.deepEqual(fs.readdirSync(dir).filter((f) => /\.(part|failed|mismatch)$/.test(f)), []);
    assert.match(run(), /"todo":0/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("RecordWriter.flush: 試合ごとに呼ぶと、close の前にファイルへ流れていく（全部をメモリに溜めない）", async () => {
  const { RecordWriter } = await import("../../tools/decision-env/recorder.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "teacher-flush-"));
  try {
    const file = path.join(dir, "x.rec.zst");
    const w = new RecordWriter(file, { test: true }, { level: 1 });
    let x = 1;
    const rnd = () => ((x = (x * 1103515245 + 12345) >>> 0) / 4294967296).toString(36);
    for (let i = 0; i < 40; i++) {
      for (let k = 0; k < 200; k++) w.line(["X", Array.from({ length: 20 }, rnd)]);
      await w.flush();
    }
    assert.ok(fs.statSync(file).size > 100000, "close の前に書かれている");
    await w.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("--pairs-with: 11デッキのうち crustle-v1 を含む組だけ（同じデッキどうし1つを含む11組）。番号は振り直す", () => {
  const decks = [...TEN, "crustle-v1"];
  const { pairs, shards } = planShards({ decks, look: "on", base: 410000, block: 5000, shardSeeds: 1000, shardFrom: 0, shardTo: 0, outDir: "/x", pairsWith: "crustle-v1" });
  assert.equal(pairs.length, 11);
  assert.ok(pairs.every(([a, b]) => a === "crustle-v1" || b === "crustle-v1"));
  assert.equal(pairs.filter(([a, b]) => a === b).length, 1);
  assert.deepEqual(shards.map((s) => s.seedStart), Array.from({ length: 11 }, (_, k) => 410000 + 5000 * k));
  assert.throws(() => planShards({ decks: TEN, look: "on", base: 1, block: 1, shardSeeds: 1, shardFrom: 0, shardTo: 0, outDir: "/x", pairsWith: "crustle-v1" }), /--decks に無い/);
});

test("DAgger の正解の付け直し: 先頭が同じなら teacherPick、違えば残りの先頭の合法な物、無ければ STOP、それも無ければ null", async () => {
  const { relabelStage } = await import("../../tools/decision-env/record.mjs");
  const C = (ids, mask) => ({ candidates: ids.map((candidateId) => ({ candidateId })), legalMask: mask || ids.map(() => true) });
  assert.equal(relabelStage({ ...C(["a", "b", "c", "STOP"]), teacherChoice: ["a", "b"], selectedSoFar: ["a"], teacherPick: "b" }), "b");
  assert.equal(relabelStage({ ...C(["a", "b", "c", "STOP"]), teacherChoice: ["a", "b"], selectedSoFar: ["b"], teacherPick: "b" }), "a");
  assert.equal(relabelStage({ ...C(["a", "b", "c", "STOP"]), teacherChoice: ["a", "b"], selectedSoFar: ["c"], teacherPick: "b" }), "a");
  assert.equal(relabelStage({ ...C(["a", "b", "c", "STOP"]), teacherChoice: ["a"], selectedSoFar: ["c"], teacherPick: "STOP" }), "a");
  assert.equal(relabelStage({ ...C(["a", "b", "c", "STOP"]), teacherChoice: ["a"], selectedSoFar: ["a", "c"], teacherPick: "STOP" }), "STOP");
  assert.equal(relabelStage({ ...C(["a", "b", "c"]), teacherChoice: ["a"], selectedSoFar: ["c", "a"], teacherPick: "STOP" }), null);
  assert.equal(relabelStage({ ...C(["a", "b", "STOP"], [false, true, true]), teacherChoice: ["a", "b"], selectedSoFar: ["c"], teacherPick: "b" }), "b");
});

test("DAgger の正解の付け直し: 先頭が同じでも teacherPick が合法な候補でなければ null（教師の選択が空で STOP が無い）", async () => {
  const { relabelStage } = await import("../../tools/decision-env/record.mjs");
  assert.equal(relabelStage({ candidates: [{ candidateId: "p1" }, { candidateId: "p2" }], legalMask: [true, true], teacherChoice: [], selectedSoFar: [], teacherPick: "STOP" }), null);
});
