// モデル拡大の、始める前の検査・止める条件・評価の照合の異常系（独立監査の指摘への対応）。
// Python の部分は、学習用の環境（POKEKA_PY か ~/pokeka-data/ml-venv）がある所だけで動く。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { RecordWriter, readShardSync } from "../../tools/decision-env/recorder.mjs";
import * as F from "../../tools/ml/features.mjs";
import { recordProblems, usableDecisions } from "../../tools/ml/feed.mjs";
import { collect } from "../../tools/ml/ppo-collect.mjs";
import { assertEvalComplete, distinctPlayers, finalParts, PLAN_FILE, scaleTask } from "../../tools/ml/eval-plan.mjs";
import { cardSets, scanDecision } from "../../tools/ml/card-scan.mjs";
import { dynamicCheck, hiddenProblems } from "../../tools/ml/hidden-scan.mjs";
import { hash8 } from "../../tools/decision-env/record-format.mjs";
import { hashOf } from "../../tools/decision-env/observation.mjs";
import { gameDiff } from "../../tools/ml/distill-dup.mjs";
import * as B from "../../tools/ml/scale-budget.mjs";
import { TRAIN_DECKS, buildPool } from "../../tools/ml/deck-mutate.mjs";
import * as DD from "../../tools/ml/distill-data.mjs";
import * as G from "../../tools/ml/scale-guard.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), CFG = G.CFG;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ml-guard-")); after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const PY = process.env.POKEKA_PY || path.join(os.homedir(), "pokeka-data/ml-venv/bin/python"), skip = fs.existsSync(PY) ? false : "学習用の Python が無い";
const run = (cmd, args, env = {}) => new Promise((res) => execFile(cmd, args, { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...env }, maxBuffer: 1 << 26 }, (e, out, err) => res({ code: e ? e.code ?? 1 : 0, out, err })));
const py = (args, env) => run(PY, args, env);

const withApproval = (v) => ({ ...CFG, approved: { distill: v, ppo: v } });
/** 試験専用の設定のファイル。承認の値を決め、置き場所は一時フォルダ、量は小さくする */
const testConfig = (name, { approved = false, ...more } = {}) => {
  const dir = path.join(tmp, "cfg-" + name); fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, "config.json");
  fs.writeFileSync(f, JSON.stringify({ ...withApproval(approved), test: true, runRoot: dir, exo: { ...CFG.exo, dir: path.join(dir, "exo") }, budget: { ...CFG.budget, ledger: path.join(dir, "budget.jsonl") }, ppo: { ...CFG.ppo, games: 400 },
    distill: { ...CFG.distill, testTrainSteps: 10, testValBatches: 2, expected: { ...CFG.distill.expected, val: 2048 }, lrTrial: { ...CFG.distill.lrTrial, steps: 10 } }, ...more })); return { f, dir, ledger: path.join(dir, "budget.jsonl"), env: { POKEKA_SCALE_CONFIG: f } };
};
test("固定した条件: 承認が無ければ断り、承認があっても試験の中から本番は始めない。取り置きのデッキのハッシュが合い、学習の材料に混ざらない", () => {
  // 承認の値そのものは試験しない（承認した後も、この試験は通る）。承認が無い設定では断り、承認があっても試験の中からは本番を始めないこと
  for (const kind of ["distill", "ppo"]) {
    assert.throws(() => G.assertApproved(kind, withApproval(false), {}), /承認されていない/); G.assertApproved(kind, withApproval(true), {});
    assert.throws(() => G.assertApproved(kind, withApproval(true), { NODE_TEST_CONTEXT: "child-v8" }), /試験の中から/); G.assertApproved(kind, { ...withApproval(true), test: true }, { NODE_TEST_CONTEXT: "child-v8" });
  }
  assert.ok(process.env.NODE_TEST_CONTEXT, "試験の印が無い");
  G.checkDeckFiles(); assert.throws(() => G.checkDeckFiles(G.HOLDOUT, () => "x"), /違う/);
  assert.deepEqual(Object.keys(G.HOLDOUT.trainDecks).sort(), [...TRAIN_DECKS].sort()); assert.equal(Object.values(G.HOLDOUT.decks).filter((d) => d.group === "final").length, 4);
  const hold = new Set(G.HOLDOUT.cards); for (const l of Object.values(buildPool(root).pool)) for (const c of l) assert.ok(!hold.has(c.name), c.name);
});

test("最終判定のシードとデッキは、--judge が無ければ断る", () => {
  const ok = (seedStart, seedEnd, decks = []) => G.assertEvalAllowed({ seedStart, seedEnd, decks });
  ok(710000, 710199); ok(740000, 740049, ["palafin-v1"]); ok(744000, 744999);
  for (const [a, b] of [[709600, 709600], [730000, 730000], [729000, 731000], [745000, 745049], [749999, 760000]]) { assert.throws(() => ok(a, b), /判定専用/); G.assertEvalAllowed({ seedStart: a, seedEnd: b, judge: true }); }
  assert.throws(() => ok(11, 12, ["greninja-v1"]), /最終判定用/);
});
test("評価の道具は、どれも最終判定のシードを断る", async () => {
  const S = ["--seed-start", "745000", "--seed-end", "745001"], o = path.join(tmp, "never");
  const r = await Promise.all([["eval5-run.mjs", "--deck", "crustle-v1", "--opp", "basicbox-v3", "--players", "a=x", "--out", o], ["eval5-drive.mjs", "--out-dir", o, "--decks", "crustle-v1", "--opps", "basicbox-v3", "--players", "a=x"], ["league-run.mjs", "--a", "crustle-v1", "--b", "basicbox-v3", "--players", "a=x", "--out", o],
    ["bad-move-run.mjs", "--deck", "crustle-v1", "--opp", "basicbox-v3", "--players", "rule", "--out", o], ["eval-model.mjs", "--a", "crustle-v1", "--b", "basicbox-v3", "--model", "x", "--out", o], ["model-cpu-smoke.mjs", "--games", "1"]].map(([t, ...a]) => run("node", ["tools/ml/" + t, ...a, ...S])));
  r.forEach((x, i) => { assert.notEqual(x.code, 0, String(i)); assert.match(x.err, /判定専用/, i + x.err.slice(-300)); });
  assert.ok(!fs.existsSync(o));
});

test("再開: 重み・設定・コミットのどれかが違えば断る。外の条件のハッシュは置き場所が必須で、違えば止める", () => {
  const f = path.join(tmp, "run.json"), c = { startWeights: "a", lr: 1e-4, commit: "x" };
  assert.equal(G.assertSameRun(f, c), "new"); assert.equal(G.assertSameRun(f, { ...c }), "resume");
  for (const d of [{ startWeights: "b" }, { lr: 2e-4 }, { commit: "y" }, { more: 1 }]) assert.throws(() => G.assertSameRun(f, { ...c, ...d }), /再開できない/);
  const e = path.join(tmp, "exo"), x = { series: "s1", iter: 0, games: 9, exoHash: "h", cond: "a1" };
  assert.equal(G.checkExoStore(e, x).first, true); assert.deepEqual(G.checkExoStore(e, { ...x, cond: "b" }), { first: false, firstBy: "a1" });
  assert.throws(() => G.checkExoStore(e, { ...x, cond: "b", exoHash: "z" }), /a1 の値と違う/); assert.throws(() => G.checkExoStore(undefined, x), /exo-store/);
  assert.throws(() => G.checkHeader({ modelHash: "a", penalty: 0 }, { modelHash: "a", penalty: 0.005 }), /penalty/);
});

const good = () => ({ cond: "a1", series: "s1", smoke: true, games: 400, chunk: 100, iters: 1, epochs: 3, batch: 1024, lr: 1e-4, klCoef: 0.02, klMin: 0.02, penalty: 0.005, temp: 1, dropout: 0, mix: "0.5,0.25,0.25", mutate: 0.3, matchTolLogp: 1e-3, matchTolValue: 1e-4,
  startWeights: CFG.a0.weightsSha256, a0Weights: CFG.a0.weightsSha256, a0ModelPt: CFG.a0.modelPtSha256, ref: CFG.ref.modelPtSha256 });
test("PPO を始める前の確認: 罰・温度・欠落・許容差・重みのどれが違っても止める。本番は承認が要る。5回りで止まる", () => {
  G.ppoPreflight(good());
  for (const d of [{ penalty: 0 }, { temp: 0.9 }, { dropout: 0.1 }, { lr: 3e-4 }, { klCoef: 0.1 }, { matchTolLogp: 1 }, { matchTolValue: 0 }, { a0Weights: "x" }, { ref: "x" }, { startWeights: "x" }, { cond: "z" }, { games: 20000 }]) assert.throws(() => G.ppoPreflight({ ...good(), ...d }), undefined, JSON.stringify(d));
  const real = { ...good(), smoke: false, games: 20000, chunk: 625, iters: 20 }, yes = { ...CFG, approved: { distill: true, ppo: true } };
  assert.throws(() => G.ppoPreflight(real, withApproval(false), {}), /承認/); G.ppoPreflight(real, yes, {}); assert.throws(() => G.ppoPreflight(real, yes), /試験の中から/); assert.throws(() => G.ppoPreflight({ ...real, games: 400 }, yes, {}), /1回り/); assert.throws(() => G.ppoPreflight({ ...real, iters: 21 }, yes, {}), /上限/);
  G.assertGate5Approval(undefined, 0, false); for (const [n, stop] of [[0, false], [4, true], [5, false]]) assert.throws(() => G.assertGate5Approval("続けてよい", n, stop), /止まった後/); assert.throws(() => G.assertGate5Approval(" ", 5, true), /承認の文/); G.assertGate5Approval("続けてよい", 5, true);
  assert.deepEqual([4, 5, 6].map((i) => G.gateStop(i, undefined)), [false, true, true]); assert.equal(G.gateStop(5, "承認"), false);
});
test("PPO の道具: 比較系列では、固定した値を引数で変えられず、照合の場所と予算が無ければ始まらない", async () => {
  const b = ["tools/ml/ppo-loop.mjs", "--run-dir", path.join(tmp, "r"), "--series", "s1", "--cond", "a1", "--start", tmp, "--ref", "x", "--check-val", tmp, "--parity-shard", "x", "--iters", "1", "--games", "4", "--smoke"], all = ["--a0", "x", "--exo-store", "e", "--budget", "b"];
  const r = await Promise.all([[...b, ...all, "--match-tol", "1"], [...b, ...all, "--penalty", "0"], [...b, ...all, "--lr", "1"], [...b, "--a0", "x", "--budget", "b"], [...b, "--a0", "x", "--exo-store", "e"]].map((a) => run("node", a)));
  r.slice(0, 3).forEach((x) => { assert.notEqual(x.code, 0); assert.match(x.err, /指定できない/); }); r.slice(3).forEach((x) => { assert.notEqual(x.code, 0); assert.match(x.err, /--exo-store・--budget が要る/); });
});
test("学ぶ前の判定: 失敗と置き換えの合計が 0.1% を超える・試合の数が違う・罰の対応の誤り1件・漏れ1件は、重みを更新する前に止める", () => {
  assert.equal(CFG.ppo.maxDropRate, 0.001); assert.equal(CFG.ppo.games, 20000);
  const pen = { applied: 9, hits: 9, forced: 0, capped: 0, overlap: 0, unmatched: 0, duplicate: 0, wrongSide: 0, probeErrors: 0 }, ok = { games: 20000, failed: 8, substituted: 12, pen }, hidden = { ok: true, points: 9, leaks: 0, trackerBad: 0, notRestored: 0 };
  const n = (x, more = {}) => { const t = { ...ok, ...x }; return G.collectReasons(t, 20000, { dropped: Array(t.failed + t.substituted || 0).fill({}), hidden, ...more }).length; };
  assert.equal(n({}), 0); assert.equal(n({ failed: 9 }), 1); assert.equal(n({ substituted: 13 }), 1); assert.equal(n({ failed: 20, substituted: 0 }), 0); assert.equal(n({ failed: 0, substituted: 21 }), 1); // 20試合ちょうどは続け、21試合で止める
  assert.ok(n({ substituted: undefined, failed: NaN }) >= 1); assert.equal(n({ games: 19999 }), 1); assert.equal(n({ pen: undefined }), 1);
  for (const k of ["unmatched", "duplicate", "wrongSide", "probeErrors"]) assert.equal(n({ pen: { ...pen, [k]: 1 } }), 1, k); assert.equal(n({ pen: { ...pen, unmatched: undefined } }), 1);
  assert.equal(n({}, { hidden: { ...hidden, ok: false, leaks: 1 } }), 1); assert.equal(n({}, { hidden: null }), 1); assert.equal(n({}, { dropped: [{}] }), 1); assert.equal(n({}, { dropped: undefined }), 1); // 外した試合の記録が欠けても止める
});
test("できあがりの印: 無い・書きかけ・中身が違う物は、完成とみなさない", () => {
  const d = path.join(tmp, "done"); fs.mkdirSync(d); for (const f of ["model.pt", "weights.json"]) fs.writeFileSync(path.join(d, f), f); assert.equal(G.readDone(d), null);
  const put = (x) => fs.writeFileSync(path.join(d, "done.json"), x), files = Object.fromEntries(["model.pt", "weights.json"].map((f) => [f, G.fileSha(path.join(d, f))])); put('{"files":{'); assert.equal(G.readDone(d), null); put(JSON.stringify({ files: { "weights.json": files["weights.json"] } })); assert.equal(G.readDone(d), null);
  put(JSON.stringify({ kind: "x", files })); assert.equal(G.readDone(d).kind, "x"); fs.appendFileSync(path.join(d, "weights.json"), " "); assert.equal(G.readDone(d), null);
});
test("外の条件: 基準を書くのは決めた条件だけ。基準が無ければ、ほかの条件は始められない", () => {
  const e = path.join(tmp, "exo-author"), x = { series: "s1", iter: 0, games: 9, exoHash: "h", author: "a1" };
  assert.equal(CFG.exo.author, "a1"); assert.throws(() => G.checkExoStore(e, { ...x, cond: "b" }), /基準が無い/); assert.throws(() => G.checkExoStore(e, { ...x, cond: "c0", exoHash: undefined }), /基準が無い/); assert.equal(fs.readdirSync(e).length, 0);
  G.checkExoStore(e, { ...x, cond: "a1", exoHash: undefined }); assert.equal(fs.readdirSync(e).length, 0); assert.equal(G.checkExoStore(e, { ...x, cond: "a1" }).first, true); assert.equal(G.checkExoStore(e, { ...x, cond: "b" }).first, false);
});

test("試験用の設定: 置き場所が一時フォルダの外・量が大きい・印の無い設定は断る", async () => {
  const base = JSON.parse(fs.readFileSync(testConfig("base").f, "utf8")); G.assertTestConfig(base);
  for (const [n, x] of Object.entries({ mark: { test: undefined }, root: { runRoot: "~/pokeka-data/scale-run" }, ledger: { budget: CFG.budget }, exo: { exo: CFG.exo }, steps: { distill: CFG.distill }, games: { ppo: CFG.ppo } })) assert.throws(() => G.assertTestConfig({ ...base, ...x }), undefined, n);
  const f = path.join(tmp, "bad.json"); fs.writeFileSync(f, JSON.stringify(withApproval(true))); const r = await run("node", ["tools/ml/scale-budget.mjs", "status"], { POKEKA_SCALE_CONFIG: f }); assert.notEqual(r.code, 0); assert.match(r.err, /test: true/);
});

// ---- 予算台帳
const row = (ev, x) => ({ ev, ...x }), end = (task, cond, hours, x = {}) => row("end", { id: Math.random(), ok: true, task, cond, hours, phase: B.phaseOf({ task, cond, ...x }), ...x });
test("予算: 45・144時間に来たら次を始めない。上限までに終わらない作業は始めない。見直しは線ごと", () => {
  const D = (rows, j = { task: "distill", cond: "c0", series: "s1" }) => B.decide([row("init"), ...rows], j), big = (h, phase = "gate5") => row("end", { id: "x", ok: true, task: "ppo", cond: "zz", hours: h, phase }), late = { task: "ppo", cond: "a1", series: "s1", iter: 7 };
  assert.equal(D([]).ok, true); assert.equal(D([big(44.9)]).ok, true); assert.match(D([big(45)]).why, /見直しの線 45/); assert.equal(D([big(45), row("review", { line: 45 })]).ok, true); assert.match(D([big(47.6), row("review", { line: 45 })]).why, /上限 50/);
  assert.equal(D([big(48), big(90, "after")], late).ok, true); assert.match(D([big(48), big(96, "after")], late).why, /見直しの線 144/); assert.match(D([big(48), big(96, "after"), row("review", { line: 45 })], late).why, /144/);
  assert.match(D([big(48), big(111.5, "after"), row("review", { line: 144 })], late).why, /上限 160/); assert.match(D([row("start", { id: "q", what: "x" })]).why, /ほかの作業/);
  assert.equal(D([big(45)], { task: "select", stage: "iter5", games: 24000 }).ok, false); for (const task of ["main", "final"]) assert.equal(B.phaseOf({ task }), "after"); assert.equal(B.phaseOf({ task: "extra", stage: "iter5" }), "gate5");
});
test("予算: 実績があれば見積もりを置き換える。同じ構造で2回止まったら、原因調査まで始めない。終わった作業・続けない条件は始めない", () => {
  const j = { task: "distill", cond: "c0", series: "s2" }, fail = end("distill", "c0", 1, { ok: false, series: "s1" }), D = (rows, x = j) => B.decide([row("init"), ...rows], x);
  assert.equal(D([]).need, CFG.budget.estimate.distill.c0); assert.equal(D([end("distill", "c0", 3.4, { series: "s1" })]).need, 3.4); assert.match(D([big49(), row("review", { line: 45 }), end("distill", "c0", 3.4, { series: "s1" })]).why, /上限 50/);
  assert.equal(D([fail]).ok, true); assert.match(D([fail, end("trial", "c0", 1, { ok: false })]).why, /原因を調べ/); assert.equal(D([fail, fail], { ...j, cond: "b" }).ok, true); assert.equal(D([fail, fail, row("investigated", { cond: "c0" })]).ok, true);
  assert.match(D([end("distill", "c0", 2, { series: "s2" })]).why, /もう終わっている/); assert.match(D([end("trial", "b", 1)], { task: "trial", cond: "b" }).why, /もう終わっている/); assert.match(D([row("drop", { cond: "c0" })]).why, /続けないと決めた/);
  const x = { task: "extra", stage: "iter5", cond: "b", games: 50000 }; assert.equal(D([], x).ok, true); assert.match(D([end("extra", "b", 1, { stage: "iter5", games: 50000 })], x).why, /1回だけ/);
  const r0 = B.remaining([row("init")]), r1 = B.remaining([row("init"), end("distill", "c0", 3.4, { series: "s1" }), row("drop", { cond: "b0" })]); assert.ok(r0.gate5 < 45 && r0.gate5 + r0.after < 144, JSON.stringify(r0)); assert.ok(r1.after < r0.after && r1.gate5 < r0.gate5);
  assert.ok(Math.abs(B.remaining([row("init"), end("distill", "c0", 3.4, { series: "s1" })]).gate5 - (r0.gate5 - 2 * 2.55 + 3.4)) < 1e-9);
});
const big49 = () => row("end", { id: "x", ok: true, task: "ppo", cond: "zz", hours: 44, phase: "gate5" });
test("予算: 決めた4つの時点で消費を確認して残し、見通しが上限を超えたら、判断を記録するまで始めない", () => {
  const f = testConfig("check").ledger, rows = () => B.readLedger(f), names = () => rows().filter((r) => r.ev === "checkpoint").map((r) => r.name), go = (j, h, more = {}) => { const o = B.openJob(f, j); B.closeJob(f, o.id, { ok: true, hours: h, ...more }); };
  B.initLedger(f); assert.throws(() => B.initLedger(f), /もうある/); for (const c of ["b0", "b", "c0"]) go({ task: "trial", cond: c }, 0.4); assert.deepEqual(names(), []);
  go({ task: "distill", cond: "c0", series: "s1" }, 2.5); assert.deepEqual(names(), ["学習率の試行3構造の完了"]); go({ task: "ppo", cond: "a1", series: "s1", iter: 0 }, 0.6); go({ task: "ppo", cond: "a1", series: "s1", iter: 1 }, 0.6); go({ task: "select", stage: "iter5", games: 1000 }, 0.1);
  assert.deepEqual(names().slice(1), ["最初のC0蒸留の完了", "a1 のPPO 1回りの完了", "5回り後の選抜評価の前"]); assert.ok(rows().filter((r) => r.ev === "checkpoint").every((r) => !r.over && r.projectedTotal > 100));
  go({ task: "ppo", cond: "c0", series: "s1", iter: 0 }, 3); assert.throws(() => B.openJob(f, { task: "ppo", cond: "c0", series: "s1", iter: 1 }), /見通しが上限を超えた/); assert.equal(rows().at(-1).ev, "refused");
  const L = fs.readFileSync(f, "utf8").trimEnd().split("\n"); fs.writeFileSync(f, L.filter((_, i) => i !== 3).join("\n") + "\n"); assert.throws(rows, /つながらない/); fs.writeFileSync(f, L.join("\n")); assert.throws(rows, /書きかけ/); assert.throws(() => B.readLedger(f + "x"), /台帳が無い/);
});
test("予算: 強制終了・見張りごとの停止の時間を戻し、上限に来たら動いている作業を止める", { timeout: 60000 }, async () => {
  const c = testConfig("hold", { budgetHours: { gate5Review: 45, gate5Stop: 0.8, totalReview: 144, totalStop: 160 } }), f = c.ledger, env = { ...process.env, ...c.env, POKEKA_BEAT_MS: "200" }, wait = (g) => new Promise((ok, ng) => { const t = Date.now(), k = setInterval(() => { let v; try { v = g(); } catch { v = null; } if (v) { clearInterval(k); ok(v); } else if (Date.now() - t > 20000) { clearInterval(k); ng(new Error("待っても来ない: " + fs.readFileSync(f, "utf8"))); } }, 50); });
  B.initLedger(f); const rows = () => B.readLedger(f), last = (id) => rows().find((r) => r.ev === "end" && r.id === id);
  const job = (s = 60) => { const p = spawn("node", ["--input-type=module", "-e", `const B = await import("./tools/ml/scale-budget.mjs"); const { spawn } = await import("node:child_process"); const j = await B.holdBudget({ task: "distill", cond: "b0", series: "s1" }); const k = spawn("sleep", ["${s}"]); console.log(JSON.stringify({ id: j.id, kid: k.pid })); setTimeout(() => {}, 60000);`], { cwd: root, env, stdio: ["ignore", "pipe", "inherit"] }); return new Promise((r) => p.stdout.once("data", (d) => r({ p, ...JSON.parse(d) }))); };
  // 1) 親だけが強制終了
  const a = await job(); await new Promise((r) => setTimeout(r, 600)); assert.throws(() => B.openJob(f, { task: "trial", cond: "b" }), /ほかの作業/); a.p.kill("SIGKILL"); const ra = await wait(() => last(a.id)); assert.equal(ra.ok, false); assert.ok(ra.hours * 3600 >= 0.5 && ra.hours * 3600 < 10, ra.hours); try { process.kill(a.kid); } catch { /* 無い */ }
  // 2) 見張りも一緒に強制終了（電源断にあたる）。次に開くとき、最後の印から戻す
  const b = await job(), hold = rows().find((r) => r.ev === "start" && r.id === b.id).pid; await new Promise((r) => setTimeout(r, 800)); process.kill(hold, "SIGKILL"); b.p.kill("SIGKILL"); try { process.kill(b.kid); } catch { /* 無い */ } await wait(() => !B.alive(hold)); assert.equal(last(b.id), undefined);
  const s = await run("node", ["tools/ml/scale-budget.mjs", "status"], c.env); assert.equal(s.code, 0, s.err); const rb = last(b.id); assert.equal(rb.recovered, true); assert.ok(rb.hours * 3600 >= 0.4, rb.hours); assert.equal(JSON.parse(s.out).recovered, 1);
  // 3) 上限。必要 0.88時間は 0.8時間に収まらないので始まらない。収まる作業の途中で上限に来たら、親も、親が起動した処理も止まる
  assert.throws(() => B.openJob(f, { task: "distill", cond: "b", series: "s1" }, JSON.parse(fs.readFileSync(c.f, "utf8"))), /終わらない/);
  const c2 = testConfig("limit", { budgetHours: { gate5Review: 45, gate5Stop: 0.0005, totalReview: 144, totalStop: 160 }, budget: { ...CFG.budget, ledger: path.join(tmp, "cfg-limit/budget.jsonl"), estimate: { ...CFG.budget.estimate, distill: { b0: 0.0001, b: 1, c0: 1 } } } }); B.initLedger(c2.ledger); Object.assign(env, c2.env);
  const d = await job(), exit = new Promise((r) => d.p.on("exit", (code, sig) => r(sig || code))); assert.equal(await exit, "SIGTERM"); await wait(() => !B.alive(d.kid)); const rd = B.readLedger(c2.ledger).find((r) => r.ev === "end"); assert.equal(rd.limit, true); assert.ok(rd.hours >= 0.0005 && rd.hours * 3600 < 10);
});

const c = (diff, w = 0.004) => ({ diff, lo: diff - w, hi: diff + w }), HD = Object.keys(G.HOLDOUT.decks).filter((d) => G.HOLDOUT.decks[d].group === "select");
const g5 = () => ({ cond: "b0", main: c(0), improved: c(0.01), decks: Object.fromEntries(CFG.evalDecks.map((d) => [d, c(0)])), bad: { rel: 0, relLo: -0.05, relHi: 0.05 }, holdout: c(0), holdoutDecks: Object.fromEntries(HD.map((d) => [d, c(0)])), rule: c(0) });
test("5回りの後の判定: 承認された線のとおり。未学習デッキだけでは止めない", () => {
  const v = (x) => G.gate5Verdict({ ...g5(), ...x }).verdict, one = (x) => ({ ...g5().decks, "crustle-v1": x }); assert.equal(HD.length, 4);
  assert.equal(v({}), "続行"); assert.equal(v({ main: c(-0.03), improved: c(-0.01) }), "停止"); assert.equal(v({ main: c(-0.03) }), "保留"); assert.equal(v({ main: c(-0.008), improved: c(0) }), "保留"); assert.equal(v({ main: c(-0.008) }), "続行");
  assert.equal(v({ decks: one(c(-0.06, 0.02)) }), "停止"); assert.equal(v({ decks: one(c(-0.06, 0.08)) }), "保留"); assert.equal(v({ decks: one(c(-0.04, 0.01)) }), "続行");
  assert.equal(v({ bad: { rel: 0.12, relLo: 0.01, relHi: 0.2 } }), "停止"); assert.equal(v({ bad: { rel: 0.12, relLo: -0.01, relHi: 0.2 } }), "続行"); assert.equal(v({ bad: { rel: 0.05, relLo: 0.01, relHi: 0.1 } }), "続行");
  const h = G.gate5Verdict({ ...g5(), holdout: c(-0.04), holdoutDecks: { ...g5().holdoutDecks, [HD[0]]: c(-0.09) } }); assert.equal(h.verdict, "続行"); assert.equal(h.warn.length, 2);
  assert.deepEqual(G.holm([0.04, 0.001, 0.03]), [false, true, false]);
});
test("5回りの後の判定: 有限でない値・区間の逆転・必須の結果の不足は、合否を出さずに技術停止", () => {
  const v = (x) => G.gate5Verdict({ ...g5(), ...x }).verdict, no = (o, k) => { const r = { ...o }; delete r[k]; return r; };
  const cases = { nan: { main: c(NaN) }, inf: { main: { diff: 0, lo: -Infinity, hi: 1 } }, flip: { main: { diff: 0, lo: 0.1, hi: -0.1 } }, outside: { main: { diff: 0.2, lo: -0.1, hi: 0.1 } }, noMain: { main: undefined }, noImproved: { improved: null }, noDeck: { decks: no(g5().decks, "crustle-v1") }, badNan: { bad: { rel: NaN, relLo: 0, relHi: 0 } }, noBad: { bad: undefined }, noHoldout: { holdout: null }, noHoldoutDeck: { holdoutDecks: no(g5().holdoutDecks, HD[1]) }, noRule: { rule: null }, noCond: { cond: "z" } };
  for (const [k, x] of Object.entries(cases)) assert.equal(v(x), "技術停止", k); assert.equal(v({ cond: "a1", improved: null }), "続行");
  const d = (main, kl) => G.distillVerdict({ main, kl }).verdict; assert.equal(d(c(-0.05), [0.2, 0.3]), "続行"); assert.equal(d(c(-0.06), [0.2, 0.3]), "停止"); assert.equal(d(c(0), [0.2, 0.5]), "停止"); for (const [m, k] of [[c(NaN), [0.2, 0.2]], [c(0), [0.2]], [c(0), [0.2, NaN]], [c(0), undefined]]) assert.equal(d(m, k), "技術停止");
});
test("モデル拡大の評価の範囲: 決めたシード・デッキの組だけ。同じ名前・同じ重みの二重の指定は断る", () => {
  const e = CFG.evalDecks, t = (seeds, decks = e, opps = e, stage = "iter5", cond) => scaleTask({ seedStart: seeds[0], seedEnd: seeds[1], decks, opps, stage, cond }), Q = CFG.seeds;
  assert.deepEqual(t(Q.select), { task: "select", stage: "iter5" }); assert.deepEqual(t(Q.holdoutSelect, HD), { task: "select", stage: "iter5" }); assert.deepEqual(t(Q.main), { task: "main" }); assert.deepEqual(t(Q.selectExtra, e, e, "iter5", "b"), { task: "extra", stage: "iter5", cond: "b" }); assert.equal(t([11, 12]), null); assert.equal(t([750000, 750001]), null);
  for (const [a, re] of [[[[710000, 710050]], /シード/], [[Q.select, e.slice(1)], /操縦のデッキ/], [[Q.select, e, e.slice(1)], /相手のデッキ/], [[Q.select, [...e.slice(1), e[1]]], /操縦のデッキ/], [[Q.holdoutSelect, e], /操縦のデッキ/], [[Q.select, e, e, null], /--stage/], [[Q.selectExtra], /--cond/], [[Q.selectExtra, e, e, "distill", "b"], /--cond/]]) assert.throws(() => t(...a), re);
  assert.deepEqual(distinctPlayers([["a", "1"], ["b", "2"]]), { a: "1", b: "2" }); assert.throws(() => distinctPlayers([["a", "1"], ["a", "2"]]), /同じ名前/); assert.throws(() => distinctPlayers([["a", "1"], ["b", "1"]]), /同じ重み/);
});
test("対m035（最終判定）: 専用の100シードを全部・25対面・A0 と候補1本・固定した m035 のときだけ受け付け、予算の試合数と合う", () => {
  const e = CFG.evalDecks, S = CFG.seeds.finalRobust, M = CFG.robust.weightsSha256, A = CFG.a0.weightsSha256, ok = { seedStart: S[0], seedEnd: S[1], decks: e, opps: e, players: { a0: A, "c0-s1": "w" }, oppWeights: { m035: M } }, t = (x = {}) => scaleTask({ ...ok, ...x });
  assert.deepEqual(t(), { task: "final" }); assert.equal(M, JSON.parse(fs.readFileSync(path.join(root, "tools/ml/m035.json"), "utf8")).sourceSha256);
  for (const [x, re] of [[{ seedEnd: S[0] + 49 }, /シード/], [{ seedStart: S[0] + 1 }, /シード/], [{ seedEnd: S[1] + 1 }, /シード/], [{ seedStart: S[1] + 1, seedEnd: S[1] + 100 }, /シード/], [{ seedStart: 730500, seedEnd: 730599 }, /シード/], [{ decks: e.slice(1) }, /操縦のデッキ/], [{ opps: e.slice(1) }, /相手のデッキ/], [{ opps: [...e.slice(1), e[1]] }, /相手のデッキ/],
    [{ oppWeights: null }, /固定した m035/], [{ oppWeights: { m035: "z" } }, /固定した m035/], [{ oppWeights: { a0: A } }, /固定した m035/], [{ players: { a0: A } }, /候補1本/], [{ players: { a0: A, x: "1", y: "2" } }, /候補1本/], [{ players: { x: "1", y: "2" } }, /候補1本/], [{ players: { a0: "z", x: "1" } }, /候補1本/], [{ players: undefined }, /候補1本/], [{ players: { a0: A, x: M } }, /同じ重み/]]) assert.throws(() => t(x), re, JSON.stringify(x));
  assert.throws(() => G.assertEvalAllowed({ seedStart: S[0], seedEnd: S[1] }), /--judge/); G.assertEvalAllowed({ seedStart: S[0], seedEnd: S[1], judge: true });
  const R = Object.entries(CFG.seeds); for (const [a, x] of R) for (const [b, y] of R) if (a < b) assert.ok(x[1] < y[0] || y[1] < x[0], `${a} と ${b} のシードが重なる`);
  const n = finalParts(), sum = Object.values(n).reduce((a, b) => a + b, 0); assert.deepEqual(n, { main: 50000, rule: 50000, holdout: 4000, robust: 10000 }); assert.equal(sum, CFG.budget.evalGames.final);
  const fin = B.planUnits(CFG).filter((u) => u.task === "final"); assert.equal(fin.length, 2); assert.equal(fin.reduce((s, u) => s + u.games, 0), 228000); assert.equal(2 * sum, 228000);
  const end = (games) => ({ ev: "end", ok: true, task: "final", phase: "after", games, hours: games / 13.3 / 3600 }), left = (...g) => B.remaining(g.map(end), CFG).after, all = Object.values(n).map((x) => 2 * x);
  assert.ok(Math.abs(left() - left(...all) - 228000 / 13.3 / 3600) < 1e-6); assert.ok(Math.abs(left(...all.slice(0, 3)) - left(...all) - 20000 / 13.3 / 3600) < 1e-6);
});
test("最終判定の集計: 候補1本 − A0 の形だけで出し、欠け・違う相手・余分なモデルを断る", async () => {
  const { finalFrom, finalReport } = await import("../../tools/ml/scale-summary.mjs"), S = CFG.seeds, A = CFG.a0.weightsSha256, M = CFG.robust.weightsSha256, FD = Object.keys(G.HOLDOUT.decks).filter((d) => G.HOLDOUT.decks[d].group === "final"), W = { a0: A, "c0-s1": "w1" };
  const put = (name, seeds, oppPolicy, { decks = CFG.evalDecks, players = W, oppWeights = { [oppPolicy]: oppPolicy === "a0" ? A : M }, drop = 0 } = {}) => {
    const d = path.join(tmp, "fin-" + name), l = []; fs.mkdirSync(d); fs.writeFileSync(path.join(d, PLAN_FILE), JSON.stringify({ players, decks, opps: CFG.evalDecks, oppPolicy, oppWeights: oppPolicy === "rule" ? null : oppWeights, seedStart: seeds[0], seedEnd: seeds[1] }));
    for (const player of Object.keys(players)) for (const deck of decks) for (const opp of CFG.evalDecks) for (let seed = seeds[0]; seed <= seeds[1]; seed++) for (const side of ["you", "cpu"]) for (const first of ["first", "second"]) l.push(JSON.stringify({ player, deck, opp, ...(oppPolicy === "rule" ? {} : { oppPolicy }), seed, side, first, status: "ok", an: {}, win: player === "a0" ? (seed % 2) : 1, bad: player === "a0" ? 2 : 1, forced: 0, relevant: 1, k: {}, by: {}, mon: { attach: 1, attacks: 1, endCanAttack: 0, endTurn: 1 }, reasons: [] }));
    fs.writeFileSync(path.join(d, "x.jsonl"), l.slice(drop).join("\n") + "\n"); return d;
  };
  const x = { cand: "c0-s1", main: put("main", S.final, "a0"), rule: put("rule", S.final, "rule"), holdout: put("hold", S.holdoutFinal, "a0", { decks: FD }), robust: put("robust", S.finalRobust, "m035") }, r = finalFrom(x), text = finalReport(r);
  assert.equal(r.games, 228000); assert.equal(r.robust.games, 20000); for (const k of ["main", "rule", "holdout", "robust"]) { assert.ok(Math.abs(r[k].win.diff - 0.5) < 1e-9); assert.ok(Math.abs(r[k].bad.rel + 0.5) < 1e-9); }
  assert.match(text, /候補 c0-s1/); assert.match(text, /対 m035/); assert.doesNotMatch(text, /本の平均|合格$|不合格/m);
  for (const k of ["main", "rule", "holdout", "robust"]) assert.throws(() => finalFrom({ ...x, [k]: undefined }), /足りない/); assert.throws(() => finalFrom({ ...x, cand: "c0-s1,c0-s2" }), /候補1本/); assert.throws(() => finalFrom({ ...x, cand: "b-s1" }), /候補 b-s1/); assert.throws(() => finalFrom({ ...x, robust: x.main }), /相手の方策/);
  assert.throws(() => finalFrom({ ...x, robust: put("r-w", S.finalRobust, "m035", { oppWeights: { m035: "z" } }) }), /固定した m035/); assert.throws(() => finalFrom({ ...x, robust: put("r-d", S.finalRobust, "m035", { drop: 1 }) }), /予定と実績/); assert.throws(() => finalFrom({ ...x, robust: put("r-c", S.finalRobust, "m035", { players: { a0: A, "c0-s1": "other" } }) }), /重みが、評価によって違う/);
  assert.throws(() => finalFrom({ ...x, robust: put("r-3", S.finalRobust, "m035", { players: { ...W, "c0-s2": "w2" } }) }), /2つだけ/);
});
test("5回りの後の集計: 重みの食い違い・デッキ不足・二重の指定を断り、保留のときだけ追加の100シードと合わせる", async () => {
  const { gate5From, distillGate } = await import("../../tools/ml/scale-summary.mjs"), A = CFG.a0.weightsSha256, W = { a0: A, "b-s1": "w1", "b-s2": "w2", "d-s1": "v1", "d-s2": "v2" };
  const mon = { attach: 1, attacks: 1, endCanAttack: 0, endTurn: 1 }, put = (name, { seeds = CFG.seeds.select, decks = CFG.evalDecks, players = W, oppPolicy = "a0", rate = {} } = {}) => {
    const d = path.join(tmp, "g5-" + name); fs.mkdirSync(d); fs.writeFileSync(path.join(d, PLAN_FILE), JSON.stringify({ players, decks, opps: CFG.evalDecks, oppPolicy, oppWeights: oppPolicy === "a0" ? { a0: A } : null, seedStart: seeds[0], seedEnd: seeds[1] }));
    const l = []; for (const player of Object.keys(players)) for (const deck of decks) for (const opp of CFG.evalDecks) for (let seed = seeds[0]; seed <= seeds[1]; seed++) ["you", "cpu"].forEach((side, a) => ["first", "second"].forEach((first, b) => { const u = parseInt(createHash("md5").update([seed, deck, opp, side, first].join()).digest("hex").slice(0, 8), 16) / 2 ** 32; l.push(JSON.stringify({ player, deck, opp, ...(oppPolicy === "rule" ? {} : { oppPolicy }), seed, side, first, status: "ok", an: {}, win: u < 0.5 + (rate[player] || 0) ? 1 : 0, bad: 1, forced: 0, relevant: 1, k: {}, by: {}, mon, reasons: [] })); }));
    fs.writeFileSync(path.join(d, "x.jsonl"), l.join("\n") + "\n"); return d;
  };
  const three = (o) => Object.fromEntries(["a0", "b-s1", "b-s2"].map((k) => [k, (o || W)[k]])), hold = { "b-s1": -0.008, "b-s2": -0.008 }, main = put("main", { rate: hold }), rule = put("rule", { players: three(), oppPolicy: "rule" }), holdout = put("holdout", { players: three(), seeds: CFG.seeds.holdoutSelect, decks: HD });
  const x = { cond: "b", ids: ["b-s1", "b-s2"], distilled: ["d-s1", "d-s2"], main: [main], rule: [rule], holdout: [holdout] }, g = gate5From(x); assert.equal(g.v.verdict, "保留", JSON.stringify(g)); assert.equal(g.M.T.ns, 100);
  assert.throws(() => gate5From({ ...x, rule: [put("rule-w", { players: { ...three(), "b-s2": "other" }, oppPolicy: "rule" })] }), /b-s2 の重みが、評価によって違う/); assert.throws(() => gate5From({ ...x, rule: null }), /評価が無い/); assert.throws(() => gate5From({ ...x, holdout: null }), /評価が無い/);
  assert.throws(() => gate5From({ ...x, holdout: [put("hd", { players: three(), seeds: CFG.seeds.holdoutSelect, decks: HD.slice(1) })] }), /操縦のデッキ/); assert.throws(() => gate5From({ ...x, ids: ["b-s1", "b-s1"] }), /違う2本/); assert.throws(() => gate5From({ ...x, distilled: ["d-s1", "b-s1"] }), /違う2本/); assert.throws(() => gate5From({ ...x, distilled: null }), /--distilled/);
  assert.throws(() => gate5From({ ...x, main: [put("dup", { players: { ...W, "d-s2": "v1" } })] }), /同じ重み/); assert.throws(() => gate5From({ ...x, main: [put("a0w", { players: { ...W, a0: "z" } })] }), /A0 の重みではない/);
  const extra = put("extra", { seeds: CFG.seeds.selectExtra, rate: hold });
  const e = gate5From({ ...x, extra: [extra] }); assert.equal(e.M.T.ns, 200); assert.equal(e.before.verdict, "保留"); assert.ok(Math.abs(e.x.main.diff - (g.x.main.diff + E1(extra)) / 2) < 1e-9);
  const good = put("good", { rate: { "b-s1": 0.1, "b-s2": 0.1 } }); assert.equal(gate5From({ ...x, main: [good] }).v.verdict, "続行"); assert.throws(() => gate5From({ ...x, main: [good], extra: [extra] }), /保留のときだけ/);
  const q = (d, w = ["v1", "v2"], kl = [0.2, 0.2]) => distillGate([d], "b", w, kl); assert.equal(q(put("dg", { rate: { "d-s1": 0.1, "d-s2": 0.1 } })).verdict, "続行"); const low = q(put("dg2", { rate: { "d-s1": -0.3, "d-s2": -0.3 } })); assert.equal(low.verdict, "停止", JSON.stringify(low)); assert.equal(q(good, ["v1", "v2"], [0.2, 0.6]).verdict, "停止"); assert.throws(() => q(good, ["v1", "zz"]), /入っていない/);
  function E1(dir) { const r = fs.readFileSync(path.join(dir, "x.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)), m = (p) => { const y = r.filter((z) => p.includes(z.player)); return y.reduce((s, z) => s + z.win, 0) / y.length; }; return m(["b-s1", "b-s2"]) - m(["a0"]); }
});

test("取り置き・未知カードの検査: 観測の各領域・候補の印と中身・新しい欄を見て、番号0の未知と空欄を分ける", () => {
  const V = F.buildVocab(root), C = cardSets(V), H = G.HOLDOUT, hold = H.cards[0], hd = H.definitions[0], t = H.trainCards[0], td = H.trainDefinitions[0], side = () => ({ hand: [t], trash: [], field: { active: { name: t, def: td, tool: null, energies: [], evolvedFrom: [] }, bench: [] }, events: { koList: null } });
  assert.equal(H.trainCards.filter((x) => H.cards.includes(x)).length, 0); assert.ok(H.trainCards.every((x) => V.nameIndex.get(x)) && H.trainDefinitions.every((x) => V.defIndex.get(x)));
  const base = () => ({ observation: { schema: 1, mode: "opponentUnknown", global: { stadium: null }, self: side(), opp: side(), history: [], tracker: { selfDeck: { source: "bound", cards: [{ name: t, min: 1, max: 1 }] }, selfPrizes: null }, decision: { source: null, selectedSoFar: [] } }, candidates: [{ candidateId: "hand.me:" + td, kind: "card", payload: { name: t, definitionId: td, zone: "hand", owner: "me" } }] });
  const r0 = {}; assert.deepEqual(scanDecision(base(), C, r0), []); assert.equal(r0.blank["self.active"], 1); assert.equal(r0.unknown, undefined);
  const put = { hand: (d) => d.observation.self.hand.push(hold), oppTrash: (d) => d.observation.opp.trash.push(hold), bench: (d) => d.observation.opp.field.bench.push({ name: hold, def: hd }), tool: (d) => { d.observation.self.field.active.tool = hold; }, energy: (d) => d.observation.self.field.active.energies.push({ name: hold, type: "fire" }), under: (d) => d.observation.self.field.active.evolvedFrom.push(hold), stadium: (d) => { d.observation.global.stadium = { name: hold, owner: "opp" }; }, deck: (d) => d.observation.tracker.selfDeck.cards.push({ name: hold, min: 1, max: 1 }), prizes: (d) => { d.observation.tracker.selfPrizes = { source: "derived", cards: [{ name: hold }] }; }, history: (d) => d.observation.history.push({ who: "opp", type: "playTrainer", card: hold }), source: (d) => { d.observation.decision.source = { actionId: hd + "#a1" }; }, candName: (d) => { d.candidates[0].payload.name = hold; }, candDef: (d) => { d.candidates[0].payload.definitionId = hd; }, candId: (d) => { d.candidates[0].candidateId = "hand.me:" + hd; }, target: (d) => { d.candidates[0].payload.targetName = hold; }, effect: (d) => { d.observation.global.damageMods = [{ source: hold }]; } };
  for (const [k, f] of Object.entries(put)) { const d = base(); f(d); assert.ok(scanDecision(d, C).includes("holdout"), k); }
  let d = base(), r = {}; d.observation.self.hand.push("知らないカード"); assert.deepEqual(scanDecision(d, C, r).sort(), ["outside", "unknown"]); assert.equal(r.unknown["self.hand|知らないカード"], 1); d = base(); d.observation.self.newField = "x"; assert.ok(scanDecision(d, C).includes("unclassified"));
});
test("重複の除外: 72組の全部が、勝敗・判断者・順・観測・候補・マスク・選択まで一致した記録がある。一覧のハッシュは固定", () => {
  const f = (n) => path.join(root, n), r = JSON.parse(fs.readFileSync(f("docs/experiments/scaling-duplicates-2026-12-28.json"), "utf8")), x = JSON.parse(fs.readFileSync(f("tools/ml/distill-exclude.json"), "utf8")), D = CFG.distill;
  assert.equal(G.fileSha(f("tools/ml/distill-exclude.json")), D.excludeSha256); assert.equal(JSON.parse(fs.readFileSync(DD.MANIFEST, "utf8")).listSha256, D.manifestListSha256);
  assert.equal(r.pairs, 72); assert.equal(r.identical, 72); const k = (y) => `${y.file}#${y.index}`; assert.deepEqual(r.rows.map(k).sort(), x.list.map(k).sort()); const v = x.list.filter((y) => y.seed % 20 === 0); assert.equal(v.length, D.expected.excludedVal); assert.equal(x.list.length - v.length, D.expected.excludedTrain); assert.ok(v.every((y) => y.index === 0));
  const g = { game: { seed: 1, result: { winner: "you" }, ctl: { you: "cur", cpu: "cur" } }, decisions: [{ seq: 1, actor: "you", legalMask: [true], teacherIndex: 0 }] }, e = (h) => { const y = structuredClone(g); h(y); return gameDiff(g, y); };
  assert.deepEqual(e((y) => { y.game.ctl = { cpu: "cur", you: "cur" }; }), []); assert.deepEqual(e((y) => { y.game.result.winner = "cpu"; }), ["game.result"]); assert.deepEqual(e((y) => { y.decisions[0].legalMask = [false]; }), ["decision.legalMask"]); assert.deepEqual(e((y) => { y.decisions[0].actor = "cpu"; }), ["decision.actor"]); assert.deepEqual(e((y) => { y.decisions[0].teacherIndex = 1; }), ["decision.teacherIndex"]);
});

test("評価の集計: 予定が無い・欠け・重なり・異常が1件でもあれば止まる", () => {
  const plan = { players: { a0: "w", b: "v" }, decks: ["d"], opps: ["d"], oppPolicy: "a0", seedStart: 1, seedEnd: 1 }, rows = [];
  for (const player of ["a0", "b"]) for (const side of ["you", "cpu"]) for (const first of ["first", "second"]) rows.push({ player, deck: "d", opp: "d", oppPolicy: "a0", seed: 1, side, first, status: "ok", an: { rejected: 0 } });
  const put = (name, l, p = plan) => { const d = path.join(tmp, name); fs.mkdirSync(d); if (p) fs.writeFileSync(path.join(d, PLAN_FILE), JSON.stringify(p)); fs.writeFileSync(path.join(d, "x.jsonl"), l.map((x) => JSON.stringify(x) + "\n").join("")); return d; };
  assert.equal(assertEvalComplete(put("ok", rows)).check.games, 8); assert.throws(() => assertEvalComplete(put("noplan", rows, null)), /予定/);
  assert.throws(() => assertEvalComplete(put("miss", rows.slice(1))), /合わない/); assert.throws(() => assertEvalComplete(put("dup", [...rows, rows[0]])), /合わない/);
  assert.throws(() => assertEvalComplete(put("an", rows.map((r, i) => (i ? r : { ...r, an: { rejected: 1 } })))), /anomalies":1/);
});

test("蒸留の元の一覧: 192ファイル、甲と回り1・5を含まない。頭の違い・欠けを見つける", async () => {
  const m = JSON.parse(fs.readFileSync(DD.MANIFEST, "utf8")); assert.equal(m.files.length, 192); assert.ok(m.files.every((x) => !x.run.startsWith("kou") && [2, 3, 4].includes(x.iter))); assert.equal(DD.listHash(m.files), m.listSha256);
  assert.equal(m.decisions, 53589638); const e = CFG.distill.expected; const x0 = JSON.parse(fs.readFileSync(path.join(root, "tools/ml/distill-exclude.json"), "utf8"));
  assert.equal(x0.list.length, 72); assert.equal(e.train + x0.trainDecisions, 50906901); assert.equal(e.val + x0.valDecisions, 2668157); assert.ok(x0.list.every((y) => m.files.some((f) => f.file === y.file) && m.files.some((f) => f.file === y.sameAs)));
  const x = m.files[0], h = { iter: 2, worker: 0, seedScheme: "sequential", workers: 8, games: 2500, runSeed: 1, temp: 1, modelHash: x.modelSha256, seedStart: 800000, seedEnd: 899999 };
  assert.deepEqual(DD.headerProblems(x, h, x.modelSha256), []); for (const d of [{ seedScheme: "legacy" }, { iter: 3 }, { modelHash: "z" }, { penalty: 0.01 }]) assert.equal(DD.headerProblems(x, { ...h, ...d }, x.modelSha256).length, 1);
  assert.equal((await DD.verify(path.join(tmp, "none"), m)).length, 192); assert.ok((await DD.verify(path.join(tmp, "none"), { ...m, files: m.files.slice(1) })).some((b) => /192ファイルと違う/.test(b)));
});

// ---- 記録の異常。小さな比較系列の記録を作り、1か所だけ壊す
const lines = (f) => zlib.zstdDecompressSync(fs.readFileSync(f)).toString().trimEnd().split("\n").map((x) => JSON.parse(x)), write = (f, l) => fs.writeFileSync(f, zlib.zstdCompressSync(Buffer.from(l.map((x) => JSON.stringify(x) + "\n").join(""))));
let made = null;
const make = () => (made ??= (async () => {
  const w = path.join(tmp, "w"); const r = await py(["tools/ml/train.py", "--init-arch", "b0", "--out", w]); assert.equal(r.code, 0, r.err);
  const dir = path.join(tmp, "data"); fs.mkdirSync(dir);
  const c = await collect({ root, model: path.join(w, "weights.json"), frozen: [path.join(w, "weights.json")], seedScheme: "series", series: "s1", iter: 0, gamesPerIter: 3, indexStart: 0, indexEnd: 2, penalty: 0.005, out: path.join(dir, "c000.rec.zst") });
  assert.equal(c.tally.failed, 0); assert.equal(c.dropped.length, c.tally.failed + c.tally.substituted); const u = c.tally.usable, plan = { games: 3, droppedGames: c.tally.substituted, decisions: u.decisions, byKind: u.byKind }; assert.equal(Object.values(u.byKind).reduce((a, b) => a + b, 0), u.decisions); assert.equal(u.decisions, c.tally.decisions);
  return { w, dir, f: path.join(dir, "c000.rec.zst"), plan };
})());

test("記録の検査: マスク・選択済み・残り枚数・段階の順・合法でない手・候補の重なりを、1つずつ見つける", { skip }, async () => {
  const { f } = await make(), L = readShardSync(f).decisions; let p = null; for (const d of L) { assert.deepEqual(recordProblems(d, p), []); p = d; }
  const has = (d, k, prev) => assert.ok(recordProblems(d, prev).includes(k), k + JSON.stringify(recordProblems(d, prev))), c = (d) => structuredClone(d), d0 = L.find((d) => d.kind === "action");
  let b = c(d0); b.legalMask[b.teacherIndex] = false; has(b, "legalMask"); has(b, "illegalPick");
  b = c(d0); b.legalMask = b.legalMask.map(() => false); has(b, "noLegal"); b = c(d0); b.candidates[1] = c(b.candidates[0]); has(b, "duplicateCandidate"); b = c(d0); b.legalMask.pop(); has(b, "maskLength");
  b = c(d0); b.selectedSoFar = [b.candidates[0].candidateId]; has(b, "selectedSoFarObservation"); b = c(d0); b.candidates[0].payload.x = 1; has(b, "candidatesHash");
  const i = L.findIndex((d, k) => k && d.selectedSoFar.length && d.seq === L[k - 1].seq + 1); assert.ok(i > 0, "複数選択の例が無い");
  b = c(L[i - 1]); b.teacherIndex = b.candidates.findIndex((x, j) => j !== b.teacherIndex); has(L[i], "stageOrder", b);
  const s = L.find((d) => d.candidates.some((x) => x.candidateId === "STOP")); if (s) { b = c(s); b.candidates = b.candidates.filter((x) => x.candidateId !== "STOP"); b.legalMask = b.legalMask.slice(0, b.candidates.length); has(b, "stopCandidate"); }
});

test("非公開情報の漏れの検査: 許した項目だけの記録は通り、相手の手札・乱数・サイドなどを1か所でも足せば見つける", { skip }, async () => {
  const { f } = await make(), L = readShardSync(f).decisions; for (const d of L) assert.deepEqual(hiddenProblems(d), [], d.kind);
  const d0 = L.find((d) => d.kind === "action" && d.observation.global.setupComplete), n = L[0].observation.self.hand[0], put = {
    oppHand: (d) => { d.observation.opp.hand = [n]; }, oppDeck: (d) => { d.observation.opp.deck = [n]; }, prizes: (d) => { d.observation.self.prizes = [n]; }, rng: (d) => { d.observation.global.rngState = 1; }, id: (d) => { d.observation.matchId = "x"; }, deckList: (d) => { d.observation.opponentDeckList = { cards: [] }; }, mode: (d) => { d.observation.mode = "opponentKnown"; },
    nested: (d) => { d.observation.opp.handCount = { cards: [n] }; }, tracker: (d) => { d.observation.tracker.oppPrizes = [n]; }, slot: (d) => { d.observation.opp.field.active = { name: n, secret: 1 }; }, history: (d) => { d.observation.history = [{ who: "opp", handIndex: 3 }]; }, faceDown: (d) => { d.observation.global.setupComplete = false; d.observation.opp.field.active = { name: n }; }, faceDownExtra: (d) => { d.observation.opp.field.active = { hidden: true, name: n }; },
    derived: (d) => { d.observation.tracker.selfPrizes = null; d.observation.tracker.selfDeck.source = "derived"; }, known: (d) => { d.observation.tracker.oppKnownHand.cards = [{ name: n, count: d.observation.opp.handCount + 1 }]; }, payload: (d) => { d.candidates[0].payload.handIndex = 2; }, payloadDeep: (d) => { d.candidates[0].payload.name = { n }; }, prize: (d) => { d.candidates[0] = { candidateId: "x", kind: "prize", payload: { known: false, name: n } }; } };
  for (const [k, g] of Object.entries(put)) { const d = structuredClone(d0); g(d); assert.equal(hiddenProblems(d).length, 1, k + JSON.stringify(hiddenProblems(d))); }
});
test("非公開情報の漏れの検査: 実際の試合で、非公開の部分だけを入れ替えても観測・候補が同じ。違いが出れば不合格になる", async () => {
  const pairs = [["dragapult-fire-v2", "basicbox-v3"]], a = await dynamicCheck(root, 0, { perGame: 15, pairs }); assert.equal(a.ok, true, JSON.stringify(a)); assert.ok(a.points >= 10);
  let k = 0; const b = await dynamicCheck(root, 0, { perGame: 15, pairs, inspect: () => String(k++) }); assert.equal(b.ok, false); assert.ok(b.leaks > 0);
});
test("PPO の異常系: 欠け・重なり・不正なマスク・有限でない値・許容差を超えるずれは、最初の更新の前に止まり、重みを書かない", { skip, timeout: 300000 }, async () => {
  const { w, dir, f, plan } = await make(), base = lines(f), V = F.buildVocab(root), jobs = [], k0 = Object.keys(plan.byKind)[0], plans = { "plan-kind": { ...plan, byKind: { ...plan.byKind, [k0]: plan.byKind[k0] - 1, chooseNumber: (plan.byKind.chooseNumber || 0) + 1 } }, "plan-decisions": { ...plan, decisions: plan.decisions + 1 }, "plan-dropped": { ...plan, droppedGames: 1 } };
  const train = (name, data, more = {}) => { const out = path.join(tmp, "out-" + name), P0 = path.join(tmp, name + "-plan.json"), o = { "--match-games": 3, "--match-plan": P0, "--epochs": 3, "--batch": 1024, "--lr": 0.0001, "--kl-coef": 0.02, "--match-tol": 0.001, "--match-tol-value": 0.0001, ...more }; fs.writeFileSync(P0, JSON.stringify(plans[name] || plan));
    return py(["tools/ml/train.py", "--ppo", "--model", w + "/model.pt", "--ref", w + "/model.pt", "--kl-a0", w + "/model.pt", "--train-dir", data, "--out", out, "--workers", "2", "--max-ppo-steps", "2", ...Object.entries(o).flatMap(([k, v]) => [k, String(v)])]).then((r) => ({ name, ...r, wrote: ["model.pt", "weights.json", "train-log.jsonl"].concat("done.json").filter((x) => fs.existsSync(path.join(out, x))) })); };
  const broken = (name, edit, more) => { const d = path.join(tmp, "bad-" + name), l = structuredClone(base); fs.mkdirSync(d); write(path.join(d, "c000.rec.zst"), edit(l) || l); jobs.push(train(name, d, more)); };
  const at = (t) => (l) => l.find((x) => x[0] === t), G1 = at("G"), P = (l) => { const g = G1(l); return (g[1].ppo ? g[1] : g.find((x) => x && x.ppo)).ppo; };
  assert.ok(P(structuredClone(base)).lp.length > 1);
  broken("truncated", (l) => l.slice(0, -1)); broken("missing-game", (l) => { const g = l.flatMap((x, i) => (x[0] === "G" ? [i] : [])); l.splice(g.at(-2) + 1, g.at(-1) - g.at(-2)); }); broken("nan-logp", (l) => { P(l).lp[0] = null; }); broken("nan-value", (l) => { P(l).v[1] = null; });
  broken("shift-logp", (l) => { P(l).lp[0] -= 0.01; }); broken("shift-value", (l) => { P(l).v[0] += 0.001; }); broken("short", (l) => { P(l).lp.pop(); P(l).v.pop(); }); broken("no-dist", (l) => { for (const x of l) if (x[0] === "G") for (const y of x) if (y && y.ppo) delete y.ppo.dist; });
  // 判断や試合を変えた記録は、同じ書き手で書き直す（終わりの行の数も合う。中身の検査だけが見つけられる）
  const S = readShardSync(f), rewrite = async (name, dec, keep = () => true) => {
    const d = path.join(tmp, "bad-" + name); fs.mkdirSync(d); const o = new RecordWriter(path.join(d, "c000.rec.zst"), S.header);
    for (const g of S.games) { const { gameIx, decisions, ...x } = g; if (!keep(x)) continue; for (let i = 0; i < decisions.count; i++) { const q = structuredClone(S.decisions[decisions.start + i]); o.decision({ ...(dec(q, decisions.start + i) || q), teacherPick: q.candidates[q.teacherIndex].candidateId }); } o.game(x); }
    await o.close(); jobs.push(train(name, d));
  };
  const at0 = S.decisions.findIndex((d) => d.kind === "action" && d.legalMask.filter(Boolean).length > 2);
  await rewrite("mask", (d, i) => { if (i === at0) d.legalMask[d.legalMask.findIndex((x, j) => x && j !== d.teacherIndex)] = false; });
  await rewrite("leak", (d, i) => { if (i === at0) { d.observation.opp.hand = [d.observation.self.hand[0]]; d.observationHash = hash8(hashOf(d.observation)); } }); // ハッシュも合う形で漏らす。見つけられるのは漏れの検査だけ
  await rewrite("lost-game", () => {}, (g) => g.index !== 1);
  const twice = path.join(tmp, "twice"); fs.mkdirSync(twice); for (const n of ["c000", "c001"]) fs.copyFileSync(f, path.join(twice, n + ".rec.zst")); jobs.push(train("duplicate", twice));
  jobs.push(train("lost-file", dir, { "--match-games": 6 }), train("dropout", dir, { "--ppo-emb-dropout": 0.1 }), train("loose", dir, { "--match-tol": 1 }), ...Object.keys(plans).map((n) => train(n, dir)));
  const r = await Promise.all(jobs), good = await train("good", dir);
  // どれも、狙った検査が見つけたこと（別の理由で落ちたのではないこと）
  const why = { truncated: /終わりの行/, "missing-game": /終わりの行の数/, "nan-logp": /有限でない/, "nan-value": /有限でない/, "shift-logp": /"maxLogp": 0\.0(09|1)/, "shift-value": /"maxValue": 0\.00[01]/, short: /数が判断の数と合わない/, "no-dist": /distMissing/, mask: /"legalMask": 1/, leak: /"problems": \{"hidden:key:opp\.hand": 1\}/, "lost-game": /"games": 1/, duplicate: /"games": 3/, "lost-file": /"games": 3/, dropout: /固定した値と違う.*dropout/, loose: /固定した値と違う.*match_tol/, "plan-kind": /"planKind:chooseNumber": -1/, "plan-decisions": /"planDecisions": -1/, "plan-dropped": /"planDropped": -1/ };
  assert.deepEqual(r.map((x) => x.name).sort(), Object.keys(why).sort()); for (const x of r) assert.match(x.out + x.err, why[x.name], x.name + x.err.slice(-400));
  for (const x of r) { assert.notEqual(x.code, 0, x.name); assert.deepEqual(x.wrote, [], x.name + x.out.slice(-300)); }
  assert.equal(good.code, 0, good.err.slice(-600)); assert.ok(good.wrote.includes("weights.json")); assert.equal(G.readDone(path.join(tmp, "out-good")).kind, "ppo");
  const m = JSON.parse(good.out.split("\n").find((x) => x.includes('"matchCheck"'))); assert.equal(m.ok, true); assert.equal(m.allFiles, true); assert.equal(m.distSaved, m.distDecisions); assert.ok(m.distDecisions > 0); assert.ok(m.before.klPolicyA0 < 1e-9);
  const t = JSON.parse(good.out.split("\n").find((x) => x.includes('"trainStats"'))).mean; for (const k of ["klRef", "klA0", "approxKlOld", "klCollect", "ratioMean", "ratioMax", "clipFrac", "entropy"]) assert.ok(Number.isFinite(t[k]), k);
  await assert.rejects(async () => { for await (const e of usableDecisions(path.join(tmp, "bad-truncated/c000.rec.zst"), V, { games: 0, droppedGames: 0, droppedDecisions: 0, single: 0, fallback: 0 })) e.release(); }, /終わりの行/);
});

test("蒸留: 損失は A0 の値と勝敗だけを使い、係数は固定。学習率の選び方・本番の拒否・供給の停止", { skip, timeout: 120000 }, async () => {
  const code = `
import sys, math, os; sys.path.insert(0, "tools/ml")
import torch, train as T, distill as X
legal = torch.tensor([[True, True, False]]); a = torch.log_softmax(torch.tensor([[1.0, 0.0, -math.inf]]), -1).masked_fill(~legal, 0); p = torch.log_softmax(torch.tensor([[0.0, 0.0, -math.inf]]), -1).masked_fill(~legal, 0)
L = X.losses(p, torch.tensor([0.5]), legal, a, torch.tensor([0.1]), torch.tensor([1.0])); q = a.exp()[0, :2]
assert abs(L["policyKl"].item() - float((q * (q.log() - math.log(0.5))).sum())) < 1e-6; assert abs(L["total"].item() - (L["policyKl"].item() + 0.25 * 0.16 + 0.25 * 0.25)) < 1e-6
assert X.losses.__code__.co_varnames[:6] == ("lp", "v", "legal", "a0Logp", "a0Value", "outcome")
class A:
    def __init__(s, lg, v): s.lg, s.v = lg, v
    def __call__(s, b, with_value): return s.lg, s.v
inf = -math.inf; b = {"legal": legal}
assert not X.teach(A(torch.tensor([[1.0, 0, inf]]), torch.tensor([0.2])), b)[2].any()
for lg, v in (([1.0, inf, inf], 0.2), ([1.0, 0, 3.0], 0.2), ([math.nan, 0, inf], 0.2), ([1.0, 0, inf], math.nan), ([1.0, 0, inf], 1.5)): assert X.teach(A(torch.tensor([lg]), torch.tensor([v])), b)[2].any(), lg
R = lambda *t: [{"lr": l, "finite": x is not None, "total": x if x is not None else math.nan} for l, x in zip((3e-4, 1e-3, 3e-3), t)]
assert X.choose_lr(R(1.0, 0.995, 2)) == 3e-4 and X.choose_lr(R(1.0, 0.9, 0.95)) == 1e-3 and X.choose_lr(R(None, None, 1)) == 3e-3
try: X.choose_lr(R(None, None, None)); raise AssertionError
except SystemExit: pass
import time; t = time.time()
try: list(T.feeds(["x.rec.zst"], 1, 8, 1, 1, stall=2)); raise AssertionError
except RuntimeError as e: assert "止まっている" in str(e), e
assert time.time() - t < 20; print("OK")
`;
  const bin = path.join(tmp, "bin"); fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, "node"), "#!/bin/sh\nexec sleep 60\n", { mode: 0o755 });
  const [a, b, c] = await Promise.all([py(["-c", code], { PATH: bin + ":" + process.env.PATH }), ...["trial", "train"].map((m) => py(["tools/ml/distill.py", m, "--data", "x", "--a0", "x", "--arch", "b0", "--series", "s1"], testConfig("off-" + m).env))]);
  assert.equal(a.out.trim(), "OK", a.err.slice(-800)); for (const x of [b, c]) { assert.notEqual(x.code, 0); assert.match(x.err, /承認/); }
});

test("蒸留: 承認があっても、試験の中からは本番の設定で始まらない。試験用の設定では、次の検査（A0 の重み）まで進んで止まり、何も作らない", { skip }, async () => {
  const args = (m) => ["tools/ml/distill.py", m, "--data", "x", "--a0", tmp, "--arch", "b0", "--series", "s1"], on = testConfig("on", { approved: true }); for (const f of ["model.pt", "weights.json"]) fs.writeFileSync(path.join(tmp, f), "x");
  const [a, b, c] = await Promise.all([py(args("trial")), py(args("trial"), on.env), py(args("train"), on.env)]);
  assert.notEqual(a.code, 0); assert.match(a.err, /試験の中から/); for (const x of [b, c]) { assert.notEqual(x.code, 0); assert.match(x.err, /A0 の重みが、固定したハッシュと違う/); } assert.deepEqual(fs.readdirSync(on.dir), ["config.json"]);
});
test("学習率の選択と本学習の対応: 台帳のハッシュ・コミット・設定・一覧・歩数・確認の数のどれが違っても、本学習を始めない", { skip }, async () => {
  const f = path.join(tmp, "t.json"), code = `
import sys, json, copy; sys.path.insert(0, "tools/ml")
import distill as X
base = dict(commit="c", config="k", manifest="m", exclude="e", a0="a", arch="b", ledger="l"); n = X.D["expected"]["val"]; f = ${JSON.stringify(f)}
row = lambda lr, t: {"lr": lr, "finite": True, "steps": 5000, "decisions": n, "total": t}
good = {**base, "steps": 5000, "valDecisions": n, "rows": [row(3e-4, 1.2), row(1e-3, 1.0), row(3e-3, 1.1)], "lr": 1e-3}
def go(t, b=base, led=None):
    json.dump(t, open(f, "w")); return X.load_trial(f, led or [{"ev": "end", "ok": True, "task": "trial", "cond": "b", "trialSha256": X.sha(f)}], b, 5000)
lr, h = go(good); assert lr == 1e-3 and (lr, h) == go(good)
def ng(word, *a, **k):
    try: go(*a, **k)
    except SystemExit as e: assert word in str(e), (word, str(e)); return
    raise AssertionError(word)
for k in base: ng("条件が違う" if k != "arch" else "", good, {**base, k: "z"})
def ch(g): t = copy.deepcopy(good); g(t); return t
ng("決めた量", ch(lambda t: t["rows"][0].update(steps=4999))); ng("決めた量", ch(lambda t: t["rows"][2].update(decisions=n - 1))); ng("候補", ch(lambda t: t["rows"].pop())); ng("決め方", ch(lambda t: t.update(lr=3e-3))); ng("歩数", ch(lambda t: t.update(steps=1)))
ng("ハッシュ", good, led=[{"ev": "end", "ok": True, "task": "trial", "cond": "b", "trialSha256": "z"}]); ng("終わっていない", good, led=[{"ev": "end", "ok": False, "task": "trial", "cond": "b"}]); ng("1つに決まらない", good, led=[{"ev": "end", "ok": True, "task": "trial", "cond": "b", "trialSha256": "z"}] * 2)
print("OK")
`, r = await py(["-c", code]); assert.equal(r.out.trim(), "OK", r.err.slice(-800));
});
