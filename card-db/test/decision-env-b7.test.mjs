// WP-1B B7（統合）のテスト。docs/cpu-ml-wp1b-b7-result-2026-12-19.md
// シードは動作確認用の範囲（11〜9,999）だけを使う。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { playMatch } from "../../tools/selfplay/match.mjs";
import { createDecisionEnv } from "../../tools/decision-env/env.mjs";
import { jobFactory } from "../../tools/decision-env/jobs.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const mk = jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", false);

test("旧分岐の削除: ふしぎなアメ・ハイパーボール・シアノの旧分岐と、シアノの選択画面（openExPicker）が無い", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  for (const s of ["openExPicker", "finishExPicker", 'id="exPicker"', "rareCandyTarget", "rareCandyCard", "purpose==='cyrano'", "purpose:'hyperBall'"]) assert.ok(!html.includes(s), s + " が残っている");
  for (const f of ["js/verify-mode.js", "js/verify-board.js"]) assert.ok(!fs.readFileSync(path.join(ROOT, f), "utf8").includes("exPicker"), f);
  const { win } = createEngine(loaded);
  assert.equal(typeof win.openExPicker, "undefined");
  // カタログの経路は残っている（ふしぎなアメの進化は doRareCandy、候補は rareCandyOptions）
  assert.equal(typeof win.doRareCandy, "function");
  assert.equal(typeof win.rareCandyOptions, "function");
});

/** 教師と同じ選択で1試合を最後まで流す */
function runTeacher(env, job) {
  env.start(job);
  let d = env.advanceUntilDecision();
  while (!d.terminal) { const r = env.submit(d.decisionId, d.teacherPick); assert.ok(r.ok); d = r.next; }
  return d.result.out;
}

test("受け渡しのバッファ: 大きさを変えられ、知らせの大きさを数える。1MB でも 32MB と同じ試合になる", () => {
  const job = { ...mk(3970, "you", "you"), effectOrder: "stable" };
  const small = createDecisionEnv({ root: ROOT, bridgeBytes: 1024 * 1024 });
  const big = createDecisionEnv({ root: ROOT });
  try {
    const a = runTeacher(small, job), b = runTeacher(big, job);
    assert.equal(a.logHash, b.logHash);
    assert.equal(small.bridgeStats.bufferBytes, 1024 * 1024);
    assert.equal(big.bridgeStats.bufferBytes, 32 * 1024 * 1024);
    assert.ok(small.bridgeStats.messages > 0 && small.bridgeStats.maxBytes > 0 && small.bridgeStats.maxBytes < 1024 * 1024);
  } finally { small.close(); big.close(); }
});

test("観測とトラッカーを作らない（noObservation）ときも、普通の自己対戦と同じ試合になり、観測は付かない", () => {
  const job = { ...mk(3971, "cpu", "you"), effectOrder: "stable" };
  const env = createDecisionEnv({ root: ROOT });
  try {
    env.start({ ...job, noObservation: true });
    let d = env.advanceUntilDecision(), n = 0;
    while (!d.terminal) { assert.equal(d.observation, null); n++; const r = env.submit(d.decisionId, d.teacherPick); assert.ok(r.ok); d = r.next; }
    assert.ok(n > 50);
    assert.equal(d.result.out.logHash, playMatch({ ...job, loaded }).logHash);
  } finally { env.close(); }
});
