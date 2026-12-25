import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadSources } from "../../tools/selfplay/engine-host.mjs";
import { playMatch } from "../../tools/selfplay/match.mjs";
import { jobFactory } from "../../tools/decision-env/jobs.mjs";
import { createDecisionEnv } from "../../tools/decision-env/env.mjs";
import { buildVocab, encodeDecision } from "../../tools/ml/features.mjs";
import { scoreCandidates, pickIndex } from "../../tools/ml/model.mjs";
import { unpack, installOpponent } from "../../tools/ml/browser.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const loaded = loadSources(root);
const job = jobFactory(root, loaded, "dragapult-fire-v2", "basicbox-v3", false)(9234, "you", "cpu");
const pkg = JSON.parse(fs.readFileSync(new URL("../../tools/ml/v2b.json", import.meta.url)));
const model = unpack(pkg);

test("WP2-DIAG-2 の版2bの全テンソルを配信する", () => {
  assert.equal(pkg.sourceSha256, "c394911f1f8223f668dd5aa0b6721a0c88c774e2f9070a2598df5fdbb5c8166b");
  const digest = createHash("sha256").update(JSON.stringify(pkg.weights.tensors)).digest("hex");
  assert.equal(digest, "21b458e7189075938c009595b399bc454f27b0bc6657225e581157183f50de89");
  assert.ok(!pkg.weights.meta);
});

test("版2b: 配信語彙の特徴量と判断環境の特徴量が一致し、同じ対戦ログになる", () => {
  const V = buildVocab(root);
  assert.equal(model.V.hash, V.hash);
  const env = createDecisionEnv({ root });
  let expected, differences = 0;
  const training = [], browser = [];
  // 教師ラベルはモデルの入力に含まれない。
  const inputs = ({ label, ...rest }) => rest;
  try {
    env.start(job);
    let d = env.advanceUntilDecision();
    while (!d.terminal) {
      let pick = d.teacherPick;
      if (d.actor === "cpu") {
        const e = encodeDecision(d, V);
        training.push(inputs(e));
        pick = d.candidates[pickIndex(scoreCandidates(model.M, e))].candidateId;
        if (pick !== d.teacherPick) differences++;
      }
      const r = env.submit(d.decisionId, pick);
      assert.ok(r.ok);
      d = r.next;
    }
    expected = d.result.out;
  } finally { env.close(); }
  assert.equal(expected.status, "ok");
  assert.ok(differences > 0);
  const actual = playMatch({ ...job, loaded, onEngine(win) {
    installOpponent(win, job.decks.cpu.cards, d => {
      const e = encodeDecision(d, model.V);
      browser.push(inputs(e));
      return scoreCandidates(model.M, e);
    });
  } });
  assert.equal(actual.status, "ok", JSON.stringify(actual.failure));
  assert.equal(actual.logHashNorm, expected.logHashNorm);
  assert.deepEqual(browser, training);
});

test("版2b: 推論失敗時はルールの選択を維持して記録し、次の対戦にフックを残さない", () => {
  let checked = false;
  const actual = playMatch({ ...job, loaded, onEngine(win) {
    const start = win.newGame;
    win.newGame = () => {
      start();
      const { shuffle, addLog, __decisionTap } = win;
      const session = installOpponent(win, job.decks.cpu.cards, () => { throw new Error("推論失敗"); });
      const choice = { kind: "firstPlayer", actor: "cpu", chosen: "cpu" };
      const n = win.logLines.length;
      assert.equal(win.__decisionTap({ ...choice, actor: "you" }), undefined);
      assert.equal(win.logLines.length, n);
      assert.equal(win.__decisionTap(choice), undefined);
      assert.match(win.logLines.at(-1).text, /ルールCPU/);
      session.dispose();
      assert.equal(win.shuffle, shuffle);
      assert.equal(win.addLog, addLog);
      assert.equal(win.__decisionTap, __decisionTap);
      checked = true;
    };
  } });
  assert.equal(actual.status, "ok", JSON.stringify(actual.failure));
  assert.ok(checked);
});

test("版2b: 相手の手札・山札・サイドの中身を変えても最初の行動の入力は同じ", () => {
  const inputs = [];
  const actual = playMatch({ ...job, loaded, onEngine(win) {
    const session = installOpponent(win, job.decks.cpu.cards, d => {
      if (d.kind === "action") inputs.push(encodeDecision(d, model.V));
      return scoreCandidates(model.M, encodeDecision(d, model.V));
    });
    const tap = win.__decisionTap;
    win.__decisionTap = rec => {
      const result = tap(rec);
      if (inputs.length && win.S.matchId !== "lookahead") {
        const { hand, deck, prizes } = win.S.you;
        const cards = [...hand, ...deck, ...prizes];
        const names = cards.map(c => c.name);
        try {
          cards.forEach(c => { c.name = "非公開"; });
          tap(rec);
        } finally {
          cards.forEach((c, i) => { c.name = names[i]; });
          session.dispose();
        }
      }
      return result;
    };
  } });
  assert.equal(actual.status, "ok", JSON.stringify(actual.failure));
  assert.equal(inputs.length, 2);
  assert.deepEqual(inputs[0], inputs[1]);
});

// m035（WP2-PPO-4C で第2段階に合格した重み）。版2b と同じ仕組みで、重みだけが違う。
const pkg035 = JSON.parse(fs.readFileSync(new URL("../../tools/ml/m035.json", import.meta.url)));
const model035 = unpack(pkg035);

test("m035: WP2-PPO-4C の m035 の重みを配信し、版2b と取り違えない", async () => {
  const { MODELS } = await import("../../tools/ml/browser.mjs");
  assert.equal(pkg035.sourceSha256, "69804732d7149f9f639445daf38597e8b59cf4a8bf1819b567d4388a061477da");
  assert.equal(MODELS.m035.sha256, pkg035.sourceSha256);
  assert.equal(MODELS["2b"].sha256, pkg.sourceSha256);
  assert.notEqual(pkg035.sourceSha256, pkg.sourceSha256);
  assert.equal(MODELS.m035.label, "モデル（m035）");
  assert.ok(!pkg035.weights.meta);
  assert.equal(model035.V.hash, buildVocab(root).hash);
});

test("m035: 判断環境で指した対戦と、画面の仕組みで指した対戦が同じログになる", () => {
  const V = buildVocab(root);
  const env = createDecisionEnv({ root });
  let expected, differences = 0, differs2b = 0;
  const training = [], browser = [];
  const inputs = ({ label, ...rest }) => rest;
  try {
    env.start(job);
    let d = env.advanceUntilDecision();
    while (!d.terminal) {
      let pick = d.teacherPick;
      if (d.actor === "cpu") {
        const e = encodeDecision(d, V);
        training.push(inputs(e));
        pick = d.candidates[pickIndex(scoreCandidates(model035.M, e))].candidateId;
        if (pick !== d.teacherPick) differences++;
        if (pick !== d.candidates[pickIndex(scoreCandidates(model.M, e))].candidateId) differs2b++;
      }
      const r = env.submit(d.decisionId, pick);
      assert.ok(r.ok);
      d = r.next;
    }
    expected = d.result.out;
  } finally { env.close(); }
  assert.equal(expected.status, "ok");
  assert.ok(differences > 0);
  assert.ok(differs2b > 0, "版2b と同じ手しか指さない（重みの取り違えの疑い）");
  const logs = [];
  const actual = playMatch({ ...job, loaded, onEngine(win) {
    const add = win.addLog;
    win.addLog = (k, t) => { logs.push(String(t)); return add(k, t); };
    installOpponent(win, job.decks.cpu.cards, d => {
      const e = encodeDecision(d, model035.V);
      browser.push(inputs(e));
      return scoreCandidates(model035.M, e);
    }, "モデル（m035）");
  } });
  assert.equal(actual.status, "ok", JSON.stringify(actual.failure));
  assert.equal(actual.logHashNorm, expected.logHashNorm);
  assert.deepEqual(browser, training);
  assert.ok(logs.length > 0);
  for (const t of logs.filter(t => t.includes("→ ルールCPU"))) assert.match(t, /^モデル（m035）→ ルールCPU/);
});
