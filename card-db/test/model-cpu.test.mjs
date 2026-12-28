import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadCatalog, loadSources } from "../../tools/selfplay/engine-host.mjs";
import { playMatch } from "../../tools/selfplay/match.mjs";
import { jobFactory } from "../../tools/decision-env/jobs.mjs";
import { createDecisionEnv } from "../../tools/decision-env/env.mjs";
import { samplePairs } from "../../tools/decision-env/observation-pairs.mjs";
import { buildVocab, encodeDecision } from "../../tools/ml/features.mjs";
import { evaluateDecision, scoreCandidates, pickIndex } from "../../tools/ml/model.mjs";
import { MODELS, unpack, installOpponent } from "../../tools/ml/browser.mjs";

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

// d005-2（WP2-TRAIN-5 の判定用評価に合格した基準モデル）。追加の特徴量（版2）を使い、カードの規則はアプリの CATALOG_SNAPSHOT から作る。
const pkgD = JSON.parse(fs.readFileSync(new URL("../../tools/ml/d005-2.json", import.meta.url)));
const modelD = unpack(pkgD, loadCatalog(root));

test("d005-2: 判定用評価の重みを配信し、ほかのモデルと取り違えない。カードデータ無しでは読み込まない", () => {
  assert.equal(pkgD.sourceSha256, "b2a7afa1f93af604b67cf73d5c8a556327500c8043f0c03604ae5b5a5df68911");
  assert.equal(MODELS["d005-2"].sha256, pkgD.sourceSha256);
  assert.equal(MODELS["d005-2"].label, "モデル（d005-2）");
  assert.equal(new Set(Object.values(MODELS).map((m) => m.sha256)).size, Object.keys(MODELS).length);
  assert.equal(pkgD.weights.featureVersion, 2);
  assert.ok(!pkgD.weights.meta);
  assert.equal(modelD.V.hash, buildVocab(root).hash);
  assert.throws(() => unpack(pkgD), /カードデータ/);
});

test("d005-2: アプリのカードデータから作る規則が、学習に使った規則と全カードで同じ", () => {
  const flat = (R) => JSON.parse(JSON.stringify({ byDef: [...R.byDef].sort(), byName: [...R.byName].sort(), selfSwitch: [...R.selfSwitch].sort(), switchCards: [...R.switchCards].sort() }));
  const app = flat(modelD.V.rules), node = flat(buildVocab(root).rules);
  assert.ok(app.byDef.length > 300 && app.selfSwitch.length > 0);
  assert.deepEqual(app, node);
});

test("d005-2: 判断環境で指した対戦と、画面の仕組みで指した対戦が、同じ入力・点数・価値・ログになる", () => {
  const V = buildVocab(root), env = createDecisionEnv({ root }), training = [], browser = [];
  // extra（追加の特徴量）は列挙されないので、明示して比べる
  const row = (M, e) => { const r = evaluateDecision(M, e), { label, ...rest } = e; return { ...rest, globalX: e.extra.globalX, candX: e.extra.candX, scores: [...r.scores], value: r.value, pick: pickIndex(r.scores) }; };
  let expected, differsM035 = 0;
  try {
    env.start(job);
    let d = env.advanceUntilDecision();
    while (!d.terminal) {
      let pick = d.teacherPick;
      if (d.actor === "cpu") {
        const e = encodeDecision(d, V), r = row(modelD.M, e);
        training.push(r);
        pick = d.candidates[r.pick].candidateId;
        if (scoreCandidates(model035.M, e).some((s, i) => s !== r.scores[i])) differsM035++;
      }
      const r = env.submit(d.decisionId, pick);
      assert.ok(r.ok);
      d = r.next;
    }
    expected = d.result.out;
  } finally { env.close(); }
  assert.equal(expected.status, "ok");
  assert.equal(differsM035, training.length, "m035 と同じ点数の判断がある（重みの取り違えの疑い）"); // 手は1試合では全部同じこともあるので、点数で見る
  assert.ok(training.some((r) => r.candX.some((x) => x !== 0)));
  const logs = [];
  const actual = playMatch({ ...job, loaded, onEngine(win) {
    const add = win.addLog;
    win.addLog = (k, t) => { logs.push(String(t)); return add(k, t); };
    const m = unpack(pkgD, win.CATALOG_SNAPSHOT); // 画面と同じく、エンジンが読んだカードデータから作る
    installOpponent(win, job.decks.cpu.cards, d => {
      const e = encodeDecision(d, m.V);
      browser.push(row(m.M, e));
      return scoreCandidates(m.M, e);
    }, MODELS["d005-2"].label);
  } });
  assert.equal(actual.status, "ok", JSON.stringify(actual.failure));
  assert.equal(actual.logHashNorm, expected.logHashNorm);
  assert.deepEqual(browser, training);
  for (const t of logs.filter(t => t.includes("→ ルールCPU"))) assert.match(t, /^モデル（d005-2）→ ルールCPU/);
});

test("d005-2: 相手の手札・山札・サイド、自分の未確認の山札とサイドを入れ替えても、入力・点数・価値・選ぶ手が同じ", () => {
  let n = 0;
  const inspect = (d) => {
    const e = encodeDecision(d, modelD.V), r = evaluateDecision(modelD.M, e); n++;
    return JSON.stringify([e, e.extra, [...r.scores], r.value, pickIndex(r.scores)], (k, v) => (ArrayBuffer.isView(v) ? [...v] : v));
  };
  for (const matchup of [["basicbox-v3", "dragapult-fire-v2"], ["crustle-v1", "mega-sharpedo-v1"]]) {
    const p = samplePairs({ root, loaded, seeds: [33, 34], perGame: 40, matchup, otherDeck: "toxtricity-v1", inspect });
    assert.equal(p.restoredSame, true);
    assert.deepEqual(p.trackerBad, []);
    for (const k of ["1 相手の手札", "2 山札の並び", "3 自分のサイド", "4 相手のサイド", "1〜4 の組み合わせ", "9 相手のデッキの非公開の中身"]) assert.ok(p.axes[k] && p.axes[k].n > 0, k);
    for (const [k, a] of Object.entries(p.axes)) assert.equal(a.inspectDiffer + a.obsDiffer, 0, k + JSON.stringify(p.examples.slice(0, 2)));
  }
  assert.ok(n > 500, String(n));
});

test("配信: browser.mjs がたどって読む部品と、選べるモデルの重みが、すべて配信の一覧に入っている", () => {
  const build = fs.readFileSync(new URL("../../tools/verify-build.mjs", import.meta.url), "utf8"), seen = new Set();
  const walk = (u) => {
    if (seen.has(u.href)) return;
    seen.add(u.href);
    for (const m of fs.readFileSync(u, "utf8").matchAll(/^(?:import|export) .*?from "(\.[^"]+)";/gm)) walk(new URL(m[1], u));
  };
  walk(new URL("../../tools/ml/browser.mjs", import.meta.url));
  assert.ok(seen.size > 6);
  for (const u of [...seen, ...Object.values(MODELS).map((m) => new URL("../../tools/ml/" + m.file, import.meta.url).href)]) assert.ok(build.includes("'" + u.split("/tools/")[1] + "'"), u);
  const html = fs.readFileSync(new URL("../../index.html", import.meta.url), "utf8");
  for (const [k, m] of Object.entries(MODELS)) assert.ok(html.includes(`<option value="${k}">${m.label}</option>`) && html.includes(`'${k}':'${m.label}'`), k);
});
