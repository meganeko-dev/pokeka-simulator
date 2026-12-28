// モデル拡大の、始める前の検査・止める条件・評価の照合の異常系（独立監査の指摘への対応）。
// Python の部分は、学習用の環境（POKEKA_PY か ~/pokeka-data/ml-venv）がある所だけで動く。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { RecordWriter, readShardSync } from "../../tools/decision-env/recorder.mjs";
import * as F from "../../tools/ml/features.mjs";
import { recordProblems, usableDecisions } from "../../tools/ml/feed.mjs";
import { collect } from "../../tools/ml/ppo-collect.mjs";
import { assertEvalComplete, PLAN_FILE } from "../../tools/ml/eval-plan.mjs";
import { TRAIN_DECKS, buildPool } from "../../tools/ml/deck-mutate.mjs";
import * as DD from "../../tools/ml/distill-data.mjs";
import * as G from "../../tools/ml/scale-guard.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), CFG = G.CFG;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ml-guard-")); after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const PY = process.env.POKEKA_PY || path.join(os.homedir(), "pokeka-data/ml-venv/bin/python"), skip = fs.existsSync(PY) ? false : "学習用の Python が無い";
const run = (cmd, args, env = {}) => new Promise((res) => execFile(cmd, args, { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...env }, maxBuffer: 1 << 26 }, (e, out, err) => res({ code: e ? e.code ?? 1 : 0, out, err })));
const py = (args, env) => run(PY, args, env);

test("固定した条件: 学習の承認は偽のまま。取り置きのデッキのハッシュが合い、学習の材料に混ざらない", () => {
  assert.deepEqual(CFG.approved, { distill: false, ppo: false });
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
  assert.throws(() => G.ppoPreflight(real), /承認/); G.ppoPreflight(real, yes); assert.throws(() => G.ppoPreflight({ ...real, games: 400 }, yes), /1回り/); assert.throws(() => G.ppoPreflight({ ...real, iters: 21 }, yes), /上限/);
  assert.deepEqual([4, 5, 6].map((i) => G.gateStop(i, undefined)), [false, true, true]); assert.equal(G.gateStop(5, "承認"), false);
});
test("PPO の道具: 比較系列では、固定した値を引数で変えられず、照合の場所と予算が無ければ始まらない", async () => {
  const b = ["tools/ml/ppo-loop.mjs", "--run-dir", path.join(tmp, "r"), "--series", "s1", "--cond", "a1", "--start", tmp, "--ref", "x", "--check-val", tmp, "--parity-shard", "x", "--iters", "1", "--games", "4", "--smoke"], all = ["--a0", "x", "--exo-store", "e", "--budget", "b"];
  const r = await Promise.all([[...b, ...all, "--match-tol", "1"], [...b, ...all, "--penalty", "0"], [...b, ...all, "--lr", "1"], [...b, "--a0", "x", "--budget", "b"], [...b, "--a0", "x", "--exo-store", "e"]].map((a) => run("node", a)));
  r.slice(0, 3).forEach((x) => { assert.notEqual(x.code, 0); assert.match(x.err, /指定できない/); }); r.slice(3).forEach((x) => { assert.notEqual(x.code, 0); assert.match(x.err, /--exo-store・--budget が要る/); });
});
test("予算: 45・144時間で見直しまで止まり、50・160時間を超える作業は始めない", () => {
  const g = (h, a = 0) => [{ hours: h, phase: "gate5" }, ...(a ? [{ hours: a, phase: "after" }] : [])], s = (...x) => G.budgetState(...x).state;
  assert.equal(s(g(44), 1), "ok"); assert.equal(s(g(45), 1), "review"); assert.equal(s(g(45), 1, ["45"]), "ok"); assert.equal(s(g(49.5), 1, ["45"]), "stop");
  assert.equal(s(g(48, 90), 1), "ok"); assert.equal(s(g(48, 96), 1), "review"); assert.equal(s(g(48, 96), 1, ["144"]), "ok"); assert.equal(s(g(48, 111.5), 1, ["144"]), "stop");
});
test("5回りの後の判定: 承認された線のとおり。未学習デッキだけでは止めない", () => {
  const c = (diff, w = 0.004) => ({ diff, lo: diff - w, hi: diff + w }), base = { main: c(0), improved: c(0.01), decks: { a: c(0) }, bad: { rel: 0, relLo: -0.05, relHi: 0.05 } }, v = (x) => G.gate5Verdict({ ...base, ...x }).verdict;
  assert.equal(v({}), "続行"); assert.equal(v({ main: c(-0.03), improved: c(-0.01) }), "停止"); assert.equal(v({ main: c(-0.03) }), "保留"); assert.equal(v({ main: c(-0.008), improved: c(0) }), "保留"); assert.equal(v({ main: c(-0.008) }), "続行");
  assert.equal(v({ decks: { a: c(-0.06, 0.02) } }), "停止"); assert.equal(v({ decks: { a: c(-0.06, 0.08) } }), "保留"); assert.equal(v({ decks: { a: c(-0.04, 0.01) } }), "続行");
  assert.equal(v({ bad: { rel: 0.12, relLo: 0.01 } }), "停止"); assert.equal(v({ bad: { rel: 0.12, relLo: -0.01 } }), "続行"); assert.equal(v({ bad: { rel: 0.05, relLo: 0.01 } }), "続行");
  const h = G.gate5Verdict({ ...base, holdout: c(-0.04), holdoutDecks: { z: c(-0.09) } }); assert.equal(h.verdict, "続行"); assert.equal(h.warn.length, 2);
  assert.deepEqual(G.holm([0.04, 0.001, 0.03]), [false, true, false]);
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
  assert.equal(c.tally.failed, 0); return { w, dir, f: path.join(dir, "c000.rec.zst") };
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

test("PPO の異常系: 欠け・重なり・不正なマスク・有限でない値・許容差を超えるずれは、最初の更新の前に止まり、重みを書かない", { skip, timeout: 300000 }, async () => {
  const { w, dir, f } = await make(), base = lines(f), V = F.buildVocab(root), jobs = [];
  const train = (name, data, more = {}) => { const out = path.join(tmp, "out-" + name), o = { "--match-games": 3, "--epochs": 3, "--batch": 1024, "--lr": 0.0001, "--kl-coef": 0.02, "--match-tol": 0.001, "--match-tol-value": 0.0001, ...more };
    return py(["tools/ml/train.py", "--ppo", "--model", w + "/model.pt", "--ref", w + "/model.pt", "--kl-a0", w + "/model.pt", "--train-dir", data, "--out", out, "--workers", "2", "--max-ppo-steps", "2", ...Object.entries(o).flatMap(([k, v]) => [k, String(v)])]).then((r) => ({ name, ...r, wrote: ["model.pt", "weights.json", "train-log.jsonl"].filter((x) => fs.existsSync(path.join(out, x))) })); };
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
  await rewrite("lost-game", () => {}, (g) => g.index !== 1);
  const twice = path.join(tmp, "twice"); fs.mkdirSync(twice); for (const n of ["c000", "c001"]) fs.copyFileSync(f, path.join(twice, n + ".rec.zst")); jobs.push(train("duplicate", twice));
  jobs.push(train("lost-file", dir, { "--match-games": 6 }), train("dropout", dir, { "--ppo-emb-dropout": 0.1 }), train("loose", dir, { "--match-tol": 1 }));
  const r = await Promise.all(jobs), good = await train("good", dir);
  // どれも、狙った検査が見つけたこと（別の理由で落ちたのではないこと）
  const why = { truncated: /終わりの行/, "missing-game": /終わりの行の数/, "nan-logp": /有限でない/, "nan-value": /有限でない/, "shift-logp": /"maxLogp": 0\.0(09|1)/, "shift-value": /"maxValue": 0\.00[01]/, short: /数が判断の数と合わない/, "no-dist": /distMissing/, mask: /"legalMask": 1/, "lost-game": /"games": 1/, duplicate: /"games": 3/, "lost-file": /"games": 3/, dropout: /固定した値と違う.*dropout/, loose: /固定した値と違う.*match_tol/ };
  assert.deepEqual(r.map((x) => x.name).sort(), Object.keys(why).sort()); for (const x of r) assert.match(x.out + x.err, why[x.name], x.name + x.err.slice(-400));
  for (const x of r) { assert.notEqual(x.code, 0, x.name); assert.deepEqual(x.wrote, [], x.name + x.out.slice(-300)); }
  assert.equal(good.code, 0, good.err.slice(-600)); assert.ok(good.wrote.includes("weights.json"));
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
  const [a, b, c] = await Promise.all([py(["-c", code], { PATH: bin + ":" + process.env.PATH }), ...["trial", "train"].map((m) => py(["tools/ml/distill.py", m, "--data", "x", "--a0", "x", "--arch", "b0", "--out", path.join(tmp, "d-" + m), "--budget", "b"]))]);
  assert.equal(a.out.trim(), "OK", a.err.slice(-800)); for (const x of [b, c]) { assert.notEqual(x.code, 0); assert.match(x.err, /承認/); }
});
