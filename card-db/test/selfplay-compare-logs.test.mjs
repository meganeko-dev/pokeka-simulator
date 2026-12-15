// ログ一致の比較で、release 固定の行の snapshot_hash を伏せる（ゲートBレビュー 2026-12-13、
// docs/cpu-policy-gateb-review-2026-12-13.md「判断してほしい3点への回答」1）。
// カタログを作り直すたびにこの行は変わるので、伏せずに比べると毎回「全件不一致」になる。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadSources, repoRoot, sha256 } from "../../tools/selfplay/engine-host.mjs";
import { playMatch, normalizeLogForCompare, LOG_NORMALIZATION } from "../../tools/selfplay/match.mjs";

const ROOT = repoRoot();
const RELEASE_A = "対戦開始時に release を固定しました: 2026.12.1（catalog_hash=20fa6871cb40… / snapshot_hash=e1a0e39c2204…）";
const RELEASE_B = "対戦開始時に release を固定しました: 2026.12.1（catalog_hash=20fa6871cb40… / snapshot_hash=5f1153dc9d3e…）";

test("正規化: release 固定の行の snapshot_hash だけを伏せ、ほかの行と catalog_hash は変えない", () => {
  const a = normalizeLogForCompare(["対戦準備開始", RELEASE_A, "自分 ドロー：snapshot_hash=abc"]);
  const b = normalizeLogForCompare(["対戦準備開始", RELEASE_B, "自分 ドロー：snapshot_hash=abc"]);
  assert.deepEqual(a, b);
  assert.match(a[1], /catalog_hash=20fa6871cb40…/);
  assert.match(a[1], /snapshot_hash=\*/);
  assert.equal(a[2], "自分 ドロー：snapshot_hash=abc", "release 固定の行以外は触らない");
  assert.notDeepEqual(normalizeLogForCompare([RELEASE_A, "x"]), normalizeLogForCompare([RELEASE_A, "y"]));
});

test("正規化: content_hash は取り除くので、content_hash が無かった頃の記録と同じ行になる", () => {
  const withHash = (h) => RELEASE_A.replace(" / snapshot_hash", ` / content_hash=${h} / snapshot_hash`);
  const old = normalizeLogForCompare([RELEASE_A, "x"]);
  assert.deepEqual(normalizeLogForCompare([withHash("0123456789ab…"), "x"]), old);
  assert.deepEqual(normalizeLogForCompare([withHash("ffffffffffff…"), "x"]), old);
  assert.deepEqual(normalizeLogForCompare([withHash("不明"), "x"]), old);
});

test("試合の記録: logHashNorm は snapshot_hash を伏せたログのハッシュで、release 固定の行がある", () => {
  const out = playMatch({
    loaded: loadSources(ROOT), seed: 3900, matchId: "t3900",
    decks: {
      you: JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks/dragapult-fire-v1.json"), "utf8")),
      cpu: JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks/basicbox-v3.json"), "utf8")),
    },
    lookahead: { you: false, cpu: false }, keepLog: true,
  });
  assert.equal(out.status, "ok");
  assert.ok(out.log.some((t) => /release を固定しました.*snapshot_hash=[0-9a-f]/.test(t)), "release 固定の行がある");
  assert.ok(out.log.some((t) => t.includes(`content_hash=${loadSources(ROOT).contentHash.slice(0, 12)}…`)), "対戦ログの冒頭にカード中身のハッシュが出る");
  assert.equal(out.logHash, sha256(out.log.join("\n")));
  assert.equal(out.logHashNorm, sha256(normalizeLogForCompare(out.log).join("\n")));
  assert.notEqual(out.logHash, out.logHashNorm);
});

// --compare-logs を、手で作った2つの記録に対して実行する
function writeRun(dir, rows, extraMeta = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const meta = {
    seedStart: 11, pairs: 1, games: null, decks: { A: { id: "a" }, B: { id: "b" } }, swap: "both", first: null,
    lookahead: { A: false, B: false, config: {} }, seedMapping: "mix32-v1", limits: {}, ...extraMeta,
  };
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta));
  fs.writeFileSync(path.join(dir, "games.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return path.join(dir, "games.jsonl");
}
const row = (gameId, logHash, logHashNorm) => ({ gameId, seed: 11, deckAside: "you", variant: "v0", winnerSide: "you", turns: 10, logHash, ...(logHashNorm ? { logHashNorm } : {}) });
function compare(x, y) {
  const r = spawnSync(process.execPath, [path.join(ROOT, "tools/selfplay/run.mjs"), "--compare-logs", x, y], { encoding: "utf8" });
  return { code: r.status, res: JSON.parse(r.stdout) };
}

test("--compare-logs: snapshot_hash の行だけが違う記録は一致として数え、伏せない一致数も出す", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmp-logs-"));
  const x = writeRun(path.join(tmp, "x"), [row("g1", "raw-1", "norm-1"), row("g2", "raw-2", "norm-2")]);
  const y = writeRun(path.join(tmp, "y"), [row("g1", "raw-1b", "norm-1"), row("g2", "raw-2", "norm-2")]);
  const { code, res } = compare(x, y);
  assert.equal(code, 0);
  assert.equal(res.normalization, LOG_NORMALIZATION);
  assert.equal(res.logsIdentical, 2);
  assert.equal(res.rawLogHashIdentical, 1);
  assert.equal(res.differences, 0);
});

test("--compare-logs: 伏せたあとも違う記録は不一致で、終了コード1", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmp-logs-"));
  const x = writeRun(path.join(tmp, "x"), [row("g1", "raw-1", "norm-1")]);
  const y = writeRun(path.join(tmp, "y"), [row("g1", "raw-1b", "norm-1b")]);
  const { code, res } = compare(x, y);
  assert.equal(code, 1);
  assert.equal(res.logsIdentical, 0);
  assert.equal(res.differences, 1);
});

test("--compare-logs: 片方が古い記録（logHashNorm なし）なら、伏せない logHash で判定し、その旨を出す", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cmp-logs-"));
  const x = writeRun(path.join(tmp, "x"), [row("g1", "raw-1")]);
  const y = writeRun(path.join(tmp, "y"), [row("g1", "raw-1", "norm-1")]);
  const { code, res } = compare(x, y);
  assert.equal(code, 0);
  assert.match(res.normalization, /なし/);
  assert.equal(res.logsIdentical, 1);
});
