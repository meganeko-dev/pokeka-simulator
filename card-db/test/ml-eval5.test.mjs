// WP2-TRAIN-5 の評価の道具（eval5-run.mjs・eval5-drive.mjs）と、同じ盤面の判定の試験。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadSources } from "../../tools/selfplay/engine-host.mjs";
import { createDecisionEnv } from "../../tools/decision-env/env.mjs";
import { jobFactory } from "../../tools/decision-env/jobs.mjs";
import * as F from "../../tools/ml/features.mjs";
import { decodeModel } from "../../tools/ml/model.mjs";
import { sampled, boardOutcome, playEval } from "../../tools/ml/eval5-run.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const loaded = loadSources(root), V = F.buildVocab(root);
const weights = (f) => JSON.parse(fs.readFileSync(path.join(root, "tools/ml", f), "utf8")).weights;
const models = { m035: decodeModel(weights("m035.json"), V), v2b: decodeModel(weights("v2b.json"), V) };
let shared = null;
const env = () => shared || (shared = createDecisionEnv({ root }));
after(() => { if (shared) shared.close(); });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "eval5-"));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("抜き出し: 試合と番号だけで決まり、割合は指定どおり", () => {
  let n = 0;
  for (let i = 0; i < 20000; i++) if (sampled("a-b-on-1-you-cpu", i, 0.25)) n++;
  assert.ok(Math.abs(n / 20000 - 0.25) < 0.015, String(n));
  assert.equal(sampled("x", 3, 0.25), sampled("x", 3, 0.25));
  assert.equal(sampled("x", 3, 1), true); assert.equal(sampled("x", 3, 0), false);
});

test("同じ盤面の分け方", () => {
  const g = { rel: true, cls: [] }, b = { rel: true, cls: ["c1", "c4"] }, none = { rel: false, cls: [] };
  assert.deepEqual([boardOutcome(b, g), boardOutcome(b, none), boardOutcome(g, b), boardOutcome(b, b), boardOutcome(g, none), boardOutcome(none, none)],
    ["improved", "improved", "worse", "unresolved", "kept", null]);
});

test("同じ盤面の比較を付けても、試合も数も変わらない。異常は0件", () => {
  for (const [deck, opp, s] of [["mega-sharpedo-v1", "toxtricity-v1", 51], ["dragapult-fire-v2", "basicbox-v3", 52]]) {
    const mk = jobFactory(root, loaded, deck, opp, true), a = (rate, id) => playEval({ env: env(), job: mk(s, "cpu", "you"), side: "cpu", id, models, base: "m035", V, rate });
    for (const id of ["m035", "v2b"]) {
      const x = a(0, id), y = a(1, id);
      assert.equal(y.o.logHashNorm, x.o.logHashNorm);
      for (const k of ["k", "n", "by", "mon", "bad", "relevant", "decisions"]) assert.deepEqual(y[k], x[k], k);
      for (const r of [x, y]) assert.ok(Object.values(r.an).every((v) => v === 0), JSON.stringify(r.an));
      assert.deepEqual(x.board, {}); assert.ok(y.board.v2b.sampled > 20);
    }
  }
});

test("選ばなかった候補の判定は、本当にその手を選んだときに検出器が数える分類と同じ", () => {
  const mk = jobFactory(root, loaded, "mega-sharpedo-v1", "basicbox-v3", true), base = { effectOrder: "stable", presentSide: "you", badMoves: true, badMoveSeq: true };
  /** 教師の手で進め、判断 at だけ pick を選ぶ。askAll なら全部の判断で全候補の判定を頼む */
  const run = (s, at = null, pick = null, askAll = false) => {
    env().start({ ...mk(s, "you", "you"), ...base }); let d = env().advanceUntilDecision(); const seen = [];
    while (!d.terminal) {
      const ok = askAll && d.ported && ["action", "promote", "choosePokemon"].includes(d.kind) && d.selectionConstraints.max === 1 && d.teacherPick !== "STOP";
      const alts = ok ? d.candidates.filter((c, i) => d.legalMask[i] && c.candidateId !== "STOP").map((c) => c.candidateId) : null;
      if (ok) seen.push(d.seq);
      d = env().submit(d.decisionId, d.seq === at ? pick : d.teacherPick, { alts }).next;
    }
    return { bad: d.result.badMoves, seen, records: env().records };
  };
  let checked = 0, hits = 0;
  for (const s of [61, 62, 63]) {
    const all = run(s, null, null, true), plain = run(s);
    assert.deepEqual(all.bad.moves, plain.bad.moves); assert.deepEqual(all.bad.sides, plain.bad.sides); assert.deepEqual(all.bad.errors, {});
    assert.equal(all.bad.alts.length, all.seen.length);
    const seqOf = new Map(all.records.map((r) => [r.workerSeq, r.seq]));
    // 悪い手と判定した候補を全部と、そうでない関係する候補をいくつか、本当に選んで確かめる
    const list = all.bad.alts.flatMap((a) => a.j.filter((x) => x.rel).map((x) => ({ seq: a.seq, ...x })));
    const pick = [...list.filter((x) => x.cls.length).slice(0, 12), ...list.filter((x) => !x.cls.length).slice(0, 6)];
    for (const x of pick) {
      const r = run(s, seqOf.get(x.seq), x.id), got = r.bad.moves.filter((m) => m.seq === x.seq && m.key === "you").flatMap((m) => m.cls);
      assert.deepEqual(got, x.cls, `${s} ${x.seq} ${x.id}`); checked++; if (x.cls.length) hits++;
    }
  }
  assert.ok(checked >= 20 && hits >= 5, `${checked} ${hits}`);
});

test("有限でない値・置き換え・判定シードの扱い: 1件でも止まり、残りも始めない", () => {
  const good = path.join(tmp, "good.json"), badW = path.join(tmp, "bad.json"), w = weights("m035.json");
  fs.writeFileSync(good, JSON.stringify(w));
  const t = { ...w.tensors }, k = "c1.weight", b = Buffer.from(t[k].data, "base64"); for (let i = 0; i < 40; i++) b.writeFloatLE(NaN, i * 4);
  t[k] = { ...t[k], data: b.toString("base64") }; fs.writeFileSync(badW, JSON.stringify({ ...w, tensors: t }));
  const drive = (players, dir, s, extra = []) => spawnSync("node", ["tools/ml/eval5-drive.mjs", "--players", players, "--decks", "basicbox-v3", "--opps", "basicbox-v3", "--seed-start", String(s), "--seed-end", String(s + 1), "--chunk", "1", "--workers", "1", "--out-dir", path.join(tmp, dir), ...extra], { cwd: root, encoding: "utf8" });
  const ng = drive(`m035=${good},x=${badW}`, "ng", 71);
  assert.equal(ng.status, 3, ng.stdout + ng.stderr);
  assert.match(fs.readFileSync(path.join(tmp, "ng/ANOMALY"), "utf8"), /ANOMALY/);
  assert.equal(fs.readdirSync(path.join(tmp, "ng")).filter((f) => f.endsWith(".jsonl")).length, 0);
  assert.equal(fs.existsSync(path.join(tmp, "ng/basicbox-v3--basicbox-v3--72.jsonl.log")), false);
  assert.equal(drive(`m035=${good}`, "ng", 71).status, 3); // 止まった場所では、報告の前に続きを始めない
  const j = drive(`m035=${good}`, "judge", 709500);
  assert.notEqual(j.status, 0); assert.match(j.stderr, /判定専用/); assert.equal(fs.existsSync(path.join(tmp, "judge")), false); // 1試合も始めず、場所も作らない
  const ok = drive(`m035=${good}`, "ok", 73);
  assert.equal(ok.status, 0, ok.stdout); assert.equal(fs.readdirSync(path.join(tmp, "ok")).filter((f) => f.endsWith(".jsonl")).length, 2);
});

test("対m035の回し方: 試験用の設定と開発用のシードで、A0 と候補1本が同じ試合を m035 相手に指し、予算台帳へ最終判定として付く", async () => {
  const { CFG, fileSha } = await import("../../tools/ml/scale-guard.mjs"), { initLedger, readLedger } = await import("../../tools/ml/scale-budget.mjs"), { assertEvalComplete } = await import("../../tools/ml/eval-plan.mjs");
  const dir = path.join(tmp, "robust"), W = (n, v, sp) => { const f = path.join(dir, n + ".json"); fs.writeFileSync(f, JSON.stringify(v, null, sp)); return f; }; fs.mkdirSync(dir);
  const m = W("m035", weights("m035.json")), a0 = W("a0", weights("v2b.json")), cand = W("cand", weights("v2b.json"), 1), D = "basicbox-v3"; // 候補は、A0 の代わりと中身が同じでハッシュだけ違う物
  const cfg = W("config", { ...CFG, test: true, approved: { distill: false, ppo: false }, a0: { ...CFG.a0, weightsSha256: fileSha(a0) }, robust: { id: "m035", weightsSha256: fileSha(m) }, evalDecks: [D], seeds: { finalRobust: [75, 75] }, runRoot: dir, exo: { ...CFG.exo, dir: path.join(dir, "exo") },
    budget: { ...CFG.budget, ledger: path.join(dir, "budget.jsonl") }, ppo: { ...CFG.ppo, games: 400 }, distill: { ...CFG.distill, testTrainSteps: 10, testValBatches: 2, lrTrial: { ...CFG.distill.lrTrial, steps: 10 } } });
  const ledger = path.join(dir, "budget.jsonl"); initLedger(ledger);
  const drive = (out, players, opp) => spawnSync("node", ["tools/ml/eval5-drive.mjs", "--players", players, "--base", "a0", "--opp-model", opp, "--decks", D, "--opps", D, "--seed-start", "75", "--seed-end", "75", "--chunk", "1", "--workers", "1", "--out-dir", path.join(dir, out)], { cwd: root, encoding: "utf8", env: { ...process.env, POKEKA_SCALE_CONFIG: cfg } });
  for (const [players, opp, re] of [[`a0=${a0},c=${cand}`, `a0=${a0}`, /固定した m035/], [`a0=${a0},c=${cand}`, `m035=${cand}`, /固定した m035/], [`c=${cand}`, `m035=${m}`, /候補1本/]]) { const r = drive("ng", players, opp); assert.notEqual(r.status, 0); assert.match(r.stderr, re); }
  assert.equal(fs.existsSync(path.join(dir, "ng")), false); assert.equal(readLedger(ledger).filter((r) => r.ev === "start").length, 0);
  const r = drive("ok", `a0=${a0},c=${cand}`, `m035=${m}`); assert.equal(r.status, 0, r.stdout + r.stderr);
  const { plan, check } = assertEvalComplete(path.join(dir, "ok")); assert.deepEqual(plan.oppWeights, { m035: fileSha(m) }); assert.equal(check.games, 8);
  const rows = fs.readFileSync(path.join(dir, `ok/${D}--${D}--75.jsonl`), "utf8").trim().split("\n").map(JSON.parse), key = (x) => [x.seed, x.side, x.first, x.oppPolicy, x.log].join(), of = (p) => rows.filter((x) => x.player === p).map(key);
  assert.deepEqual(of("a0"), of("c")); assert.ok(rows.every((x) => x.oppPolicy === "m035")); // 同じ中身の2つは、同じ条件で指せば試合のログまで同じになる
  const end = readLedger(ledger).filter((x) => x.ev === "end"); assert.deepEqual(end.map((x) => [x.task, x.games, x.ok]), [["final", 8, true]]);
});

test("集計: シード単位の対の差、悪化チェックの停止と保留、選び方", async () => {
  const { Table, ci, verdict, select, limitChecks, report } = await import("../../tools/ml/eval5-summary.mjs");
  assert.deepEqual([verdict({ diff: 0.02, lo: 0.01, hi: 0.03 }, 0.01, 1), verdict({ diff: 0.02, lo: -0.01, hi: 0.05 }, 0.01, 1), verdict({ diff: 0.005, lo: 0.001, hi: 0.009 }, 0.01, 1),
    verdict({ diff: -0.06, lo: -0.09, hi: -0.03 }, 0.05, -1), verdict({ diff: -0.06, lo: -0.13, hi: 0.01 }, 0.05, -1), verdict({ diff: 0.09, lo: 0.08, hi: 0.1 }, 0.05, -1)], ["stop", "hold", "ok", "stop", "hold", "ok"]);
  assert.ok(Math.abs(ci([1, 2, 3]).lo - (2 - 1.96 / Math.sqrt(3))) < 1e-12);
  const groups = { C: ["c-1", "c-2"], D005: ["d005-1", "d005-2"], D010: ["d010-1", "d010-2"] }, T = new Table(1, 40);
  // 悪い判断の割合: m035 40%、C 30%、D005 20%（2本目のほうが少ない）、D010 5% だが勝率が大きく落ちる
  const rate = { m035: 0.4, "c-1": 0.3, "c-2": 0.3, "d005-1": 0.25, "d005-2": 0.15, "d010-1": 0.05, "d010-2": 0.05 };
  let x = 1; const rnd = () => ((x = (x * 48271) % 2147483647) / 2147483647);
  for (const [p, q] of Object.entries(rate)) for (const deck of ["a", "b"]) for (const opp of ["a", "b"]) for (let seed = 1; seed <= 40; seed++) for (const side of ["you", "cpu"]) for (const first of ["first", "second"]) {
    const bad = rnd() < q ? 1 : 0, win = seed % 5 < (p.startsWith("d010") ? 1 : 3) ? 1 : 0; // 勝ち負けはシードで決め、D010 だけ落とす
    T.add({ player: p, deck, opp, seed, side, first, status: "ok", win, reasons: [], an: {}, bad, forced: 0, relevant: 5, mon: { attach: 4, attacks: 5, endCanAttack: 0 }, k: bad ? { "c1.main": 1 } : {}, by: {}, board: p === "m035" ? {} : { [p]: { sampled: 3, differs: 1, improved: bad, kept: 1 } } });
  }
  assert.deepEqual(T.check(), []);
  const s = select(T, groups);
  assert.deepEqual([s.group, s.run], ["D005", "d005-2"]);
  assert.equal(s.rows.find((g) => g.g === "D010").pass, false);
  assert.ok(limitChecks(T, groups.D010).some((c) => c.name === "勝率" && c.verdict === "stop"));
  assert.match(report(T, groups).text, /判定に出す候補: \*\*d005-2\*\*/);
  assert.throws(() => T.add({ player: "m035", deck: "a", opp: "a", seed: 1, side: "you", first: "first" }), /2回/);
  assert.throws(() => T.add({ player: "m035", seed: 41 }), /範囲/);
});

test("判定: 合否の線（減り10%・区間・同じ盤面・悪化チェック・異常）", async () => {
  const { Table } = await import("../../tools/ml/eval5-summary.mjs"), { judge } = await import("../../tools/ml/eval5-judge.mjs");
  /** 悪い判断は20試合に、m035 が10件、新モデルが b1 件 */
  const make = ({ b1, win = 0, an = {}, improved = 2, c6 = 0 }) => {
    const T = new Table(1, 20); let i = 0;
    for (const p of ["m035", "n"]) { i = 0; for (const deck of ["a", "b"]) for (const opp of ["a", "b"]) for (const side of ["you", "cpu"]) for (const first of ["first", "second"]) { i++; for (let seed = 1; seed <= 20; seed++) {
      const n = p === "n", bad = i % 20 < (n ? b1 : 10) ? 1 : 0, w = seed % 2 && !(n && i % 100 < win) ? 1 : 0; i += 7;
      T.add({ player: p, deck, opp, seed, side, first, status: "ok", win: w, reasons: [], an: n && seed === 1 ? an : {}, bad, forced: 0, relevant: 5, mon: { attach: 4, attacks: 5, endCanAttack: 0 }, k: { ...(bad ? { "c1.main": 1 } : {}), "c6.main": n ? c6 : 0 }, by: {}, board: n ? { n: { sampled: 3, improved, worse: 1 } } : {} });
    } } }
    return judge(T, "n");
  };
  const v = (o) => { const j = make(o); return [j.verdict, j.rows.map((r) => r[1]).join()]; };
  assert.deepEqual(v({ b1: 8 }), ["合格", "pass,pass,pass,pass,pass,pass"]);
  assert.equal(make({ b1: 10 }).rows[2][1], "fail"); assert.equal(make({ b1: 10 }).verdict, "不合格");
  assert.equal(make({ b1: 8, improved: 1 }).rows[3][1], "fail");
  assert.equal(make({ b1: 8, c6: 1 }).rows[4][1], "fail");
  assert.equal(make({ b1: 8, win: 60 }).rows[0][1], "fail");
  assert.deepEqual([make({ b1: 8, an: { substitution: 1 } }).rows[5][1], make({ b1: 8, an: { substitution: 1 } }).verdict], ["fail", "不合格"]);
});
