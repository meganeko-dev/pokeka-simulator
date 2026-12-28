// モデル拡大 段階0: C0 と B の順伝播、非公開情報の不変性、乱数の分離、記録から作り直した入力、評価の対応キーの試験。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSources } from "../../tools/selfplay/engine-host.mjs";
import { createDecisionEnv } from "../../tools/decision-env/env.mjs";
import { jobFactory, VARIANTS } from "../../tools/decision-env/jobs.mjs";
import { samplePairs } from "../../tools/decision-env/observation-pairs.mjs";
import { isEvalSeed } from "../../tools/decision-env/record.mjs";
import { RecordWriter, readShardSync } from "../../tools/decision-env/recorder.mjs";
import * as F from "../../tools/ml/features.mjs";
import { decodeModel, evaluateDecision, pickIndex } from "../../tools/ml/any-model.mjs";
import { usableDecisions, recordProblems } from "../../tools/ml/feed.mjs";
import { collect, rng, sampleIndex, logProbs } from "../../tools/ml/ppo-collect.mjs";
import { inputHash } from "../../tools/ml/rebuild-live-check.mjs";
import { purposeSeed, engineSeed, exoHash, roundHash, trainSeed, EXO_KEYS, PURPOSES } from "../../tools/ml/series-seed.mjs";
import { evalKey, plannedKeys, checkEval } from "../../tools/ml/eval-plan.mjs";
import { playEval } from "../../tools/ml/eval5-run.mjs";
import { createKernel } from "../../tools/ml/wasm-kernel.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const loaded = loadSources(root), V = F.buildVocab(root);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ml-scale-"));
let shared = null;
const env = () => shared || (shared = createDecisionEnv({ root }));
after(() => { if (shared) shared.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

/** 乱数の重み。c0 は Transformer、b は幅の広い今の形、a0 は今の形 */
function randomWeights(arch, seed = 5) {
  const r = rng(seed), T = {}, put = (k, shape, s = 0.3) => { const a = new Float32Array(shape.reduce((x, y) => x * y, 1)); for (let i = 0; i < a.length; i++) a[i] = (r() - 0.5) * s; T[k] = { shape, data: Buffer.from(a.buffer).toString("base64") }; };
  const lin = (k, o, i) => { put(k + ".weight", [o, i]); put(k + ".bias", [o]); };
  put("E.weight", [V.nDefs, 32]); put("A.weight", [V.nActs, 16]); lin("Ws", 32, F.CARD_F);
  T.static = { shape: [V.nDefs, F.CARD_F], data: Buffer.from(V.cardStatic.buffer).toString("base64") };
  const obj = { featureVersion: 2, vocabHash: V.hash, meta: {}, tensors: T };
  if (arch === "c0") {
    const D = 128, norm = (k) => { put(k + ".weight", [D], 2); put(k + ".bias", [D]); };
    put("ttype.weight", [13, D]); lin("tG", D, 80); lin("tX", D, 42); lin("tS", D, 96); lin("tB", D, 33); lin("tC", D, F.CAND_F + 32 + F.CAND2_F + D);
    for (const p of ["enc.0", "enc.1", "enc.2", "dec.0"]) { norm(p + ".n1"); norm(p + ".n2"); for (const q of ["q", "k", "v", "o"]) lin(`${p}.att.${q}`, D, D); lin(p + ".f1", 320, D); lin(p + ".f2", D, 320); }
    norm("ne"); norm("nd"); lin("h1", 1, D); lin("v1", 128, D); lin("v2", 1, 128);
    return { format: "pokeka-ml-c0", tokenVersion: 1, ...obj };
  }
  const [s, st, c, h, v] = arch === "b" ? [96, 352, 192, 192, 176] : [64, 256, 128, 128, 128];
  lin("slot1", s, F.SLOT_F + 64); lin("slot2", s, s); lin("st1", st, 6 * s + 6 * 32 + F.GLOBAL_F + F.CTX_F + 48 + F.GLOBAL2_F); lin("st2", st, st);
  lin("c1", c, F.CAND_F + 32 + s + F.CAND2_F); lin("h1", h, st + c); lin("h2", 1, h); lin("v1", v, st); lin("v2", 1, v);
  return { format: "pokeka-ml-v1", ...obj };
}
const W = { b0: randomWeights("a0", 6), b: randomWeights("b", 7), c0: randomWeights("c0", 8) };
const file = (k) => { const f = path.join(tmp, k + ".json"); if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(W[k])); return f; };
const models = () => Object.fromEntries(Object.entries(W).map(([k, w]) => [k, decodeModel(w, V)]));

/** 教師の手で1試合を進め、判断を集める */
function decisionsOf(a, b, seed) {
  const out = []; env().start({ ...jobFactory(root, loaded, a, b, false)(seed, "you", "cpu"), effectOrder: "stable" });
  for (let d = env().advanceUntilDecision(); !d.terminal; d = env().submit(d.decisionId, d.teacherPick).next) out.push(d);
  return out;
}

test("WASM の行列の積: 行の数・幅が半端でも、f32 で順に足した値とちょうど同じ", () => {
  const K = createKernel(1 << 20), r = rng(3);
  for (const [m, n, p] of [[1, 5, 1], [4, 1, 1], [7, 33, 2], [22, 128, 3]]) for (const bias of [true, false]) {
    const at = K.mark(), x = K.alloc(m * n), w = K.alloc(n * p * 16), b = K.alloc(p * 16), y = K.alloc(m * p * 16), f = K.f32;
    for (let i = x; i < y; i++) f[i] = r() - 0.5;
    K.gemm(x, m, n, w, bias ? b : 0, y, p);
    for (let i = 0; i < m; i++) for (let c = 0; c < p * 16; c++) { let s = bias ? f[b + c] : 0; for (let j = 0; j < n; j++) s = Math.fround(s + Math.fround(f[x + i * n + j] * f[w + (c >> 4) * 16 * n + j * 16 + (c & 15)])); assert.equal(f[y + i * p * 16 + c], s); }
    K.reset(at);
  }
});

test("非公開情報: 相手の手札・山札・サイド・未来の乱数などを入れ替えても、B0・B・C0 の入力・トークン・合法・点数・価値・選ぶ手が同じ", () => {
  const M = models(); let n = 0, tokens = 0;
  const inspect = (d) => {
    // 入力は袋（手札・トラッシュ・山札・サイド・知っている相手の手札）を含む全部の配列、C0 のトークンと中間の値は全部の要素、選ぶ手は最高点の手と、確率で実際に引いた手（同じ乱数で5回）
    const e = F.encodeDecision(d, V), out = [inputHash(e), [...e.bags]]; n++;
    for (const m of Object.values(M)) {
      const tr = [], r = evaluateDecision(m, e, true, tr), q = rng(77), drawn = Array.from({ length: 5 }, () => { const s = sampleIndex(r.scores, q); return [d.candidates[s.index].candidateId, s.logp]; });
      if (m.kind === "c0") { assert.ok(tr.some((t) => t[0] === "tokens" || t[0] === "encOut")); tokens += tr.length; }
      out.push([...r.scores].map(String), r.value, d.candidates[pickIndex(r.scores)].candidateId, drawn, [...logProbs(r.scores)].map(String), createHash("sha256").update(tr.map((t) => JSON.stringify([t[0], t[1]]) + Buffer.from(Float64Array.from(t[2]).buffer).toString("base64")).join("|")).digest("hex"));
    }
    return JSON.stringify(out);
  };
  // 手札の並び（軸5）は袋の並びも変えるので、f32 の足す順の差が出る。別の試験で、許す差を決めて見る
  for (const matchup of [["dragapult-fire-v2", "basicbox-v3"], ["crustle-v1", "toxtricity-v1"]]) {
    const p = samplePairs({ root, loaded, seeds: [35], perGame: 25, matchup, otherDeck: "mega-sharpedo-v1", inspect });
    assert.equal(p.restoredSame, true); assert.deepEqual(p.trackerBad, []);
    for (const k of ["1 相手の手札", "2 山札の並び", "4 相手のサイド", "1〜4 の組み合わせ", "9 相手のデッキの非公開の中身", "6 未来の乱数", "14 分析ログと prizeInfo"]) {
      const a = p.axes[k]; assert.ok(a && a.n > 0, k); assert.equal(a.inspectDiffer + a.obsDiffer + a.idsDiffer, 0, k + JSON.stringify(p.examples.slice(0, 2)));
    }
  }
  assert.ok(n > 200 && tokens > 0, String(n));
});

test("候補の順番・個体の番号・手札の並び・前の判断・キャッシュは、点数と価値と選ぶ手を変えない", () => {
  const M = models(), L = decisionsOf("basicbox-v3", "mega-sharpedo-v1", 36).filter((d) => d.candidates.length > 2); let ties = 0;
  assert.ok(L.length > 30);
  const first = new Map();
  for (const [k, m] of Object.entries(M)) for (const [i, d] of L.entries()) {
    const r = evaluateDecision(m, F.encodeDecision(d, V)), top = pickIndex(r.scores); first.set(k + i, r);
    ties += [...r.scores].filter((s) => s === r.scores[top]).length > 1 ? 1 : 0;
    // 候補を逆の順で渡す: 同じ候補には同じ点。同点のときは判断環境の並びで前の候補を選ぶので、元の並びに戻して選べば同じ手
    const n = d.candidates.length, rev = evaluateDecision(m, F.encodeDecision({ ...d, candidates: [...d.candidates].reverse(), legalMask: [...d.legalMask].reverse() }, V));
    assert.deepEqual([...rev.scores].reverse(), [...r.scores], k); assert.equal(rev.value, r.value); assert.equal(pickIndex([...rev.scores].reverse()), top);
    // 符号化した候補の行を1つ減らしても、残りの点は同じ（モデルは候補どうしを見ない。候補の数の入力は、特徴量が数える「ほかの候補」だけ）
    const e = F.encodeDecision(d, V), cut = { ...e, C: n - 1, candF: e.candF.slice(0, (n - 1) * F.CAND_F), candIdx: e.candIdx.slice(0, (n - 1) * 2), legal: e.legal.slice(0, n - 1), extra: { globalX: e.extra.globalX, candX: e.extra.candX.slice(0, (n - 1) * F.CAND2_F) } };
    assert.deepEqual([...evaluateDecision(m, cut).scores], [...r.scores].slice(0, -1), k);
    // 個体の番号（候補ID と payload の番号）だけを変える
    const ren = (s) => (typeof s === "string" ? s.replace(/([hp])(\d+)/g, (_, a, b) => a + (+b + 1000)) : s), sel = d.selectedSoFar.map(ren);
    const q = { ...d, selectedSoFar: sel, candidates: d.candidates.map((c) => ({ ...c, candidateId: ren(c.candidateId), payload: { ...c.payload, sourceEntity: (c.payload.sourceEntity || 0) + 1000, targetEntity: (c.payload.targetEntity || 0) + 1000 } })) };
    assert.deepEqual([...evaluateDecision(m, F.encodeDecision(q, V)).scores], [...r.scores], k);
    // 手札の並び: 足す順が変わるので、点の差は 1e-3 まで許す（C0 は f32）
    const h = { ...d, observation: { ...d.observation, self: { ...d.observation.self, hand: [...d.observation.self.hand].reverse() } } }, s = evaluateDecision(m, F.encodeDecision(h, V)).scores;
    s.forEach((x, j) => assert.ok(x === r.scores[j] || Math.abs(x - r.scores[j]) < 1e-3, k));
  }
  // 別の試合・別の順番の後でも、新しく読んだ重み（キャッシュが空）でも同じ
  const other = decisionsOf("crustle-v1", "toxtricity-v1", 37), fresh = models();
  for (const [k, m] of Object.entries(M)) {
    for (const d of other) evaluateDecision(m, F.encodeDecision(d, V));
    for (const i of [L.length - 1, 0, 7]) for (const mm of [m, fresh[k]]) { const r = evaluateDecision(mm, F.encodeDecision(L[i], V)); assert.deepEqual([...r.scores], [...first.get(k + i).scores]); assert.equal(r.value, first.get(k + i).value); }
  }
  assert.ok(ties > 0, "同点の例が無い"); // 手札の同じ札2枚など
});

test("記録に書いて読み直した判断から作る入力は、対戦中とすべて同じ（入れ替えの効果の choosePokemon を含む）。待ち列に渡すまで追加の数を読める", async () => {
  const f = path.join(tmp, "live.rec.zst"), w = new RecordWriter(f, {}), live = []; let switching = 0;
  const str = (e) => JSON.stringify([e.slotF, e.slotIdx, e.globalF, e.ctxF, e.idx, e.bags, e.candF, e.candIdx, e.legal, e.extra.globalX, e.extra.candX].map((a) => [...a]));
  for (const [a, b, s] of [["basicbox-v3", "dragapult-fire-v2", 21], ["mega-sharpedo-v1", "toxtricity-v1", 22]]) {
    for (const d of decisionsOf(a, b, s)) { live.push(str(F.encodeDecision(d, V))); if (d.kind === "choosePokemon" && d.source && V.rules.selfSwitch.has(d.source.actionId)) switching++; w.decision(d); }
    w.game({ seed: s, result: { status: "ok", winner: "you" }, substitutions: 0 });
  }
  await w.close();
  const L = readShardSync(f).decisions; assert.equal(L.length, live.length); assert.ok(switching > 0);
  L.forEach((d, i) => { assert.equal(str(F.encodeDecision(d, V)), live[i], d.kind); assert.deepEqual(recordProblems(d), []); });
  const broken = structuredClone(L[0]); broken.observation.self.handCount++; assert.deepEqual(recordProblems(broken), ["observationHash"]);
  for await (const e of usableDecisions(f, V, { games: 0, droppedGames: 0, droppedDecisions: 0, single: 0, fallback: 0 })) { assert.ok(e.extra); e.release(); assert.ok(e.extra); break; }
});

test("乱数の種: 系列・回り・番号・用途のどれが違っても違う。並列の数は入らず、エンジンのシードは20回りで最大4回", () => {
  const s = new Set(); let n = 0;
  for (const a of ["s1", "s2"]) for (const i of [0, 1]) for (let g = 0; g < 500; g++) for (const p of PURPOSES) { s.add(purposeSeed(a, i, g, p)); n++; }
  assert.ok(n - s.size <= 1);
  const use = new Map(); for (let i = 0; i < 20; i++) for (let g = 0; g < 20000; g++) { const x = engineSeed(i, g, 20000); use.set(x, (use.get(x) || 0) + 1); }
  assert.equal(use.size, 100000); assert.equal(Math.max(...use.values()), 4); assert.ok([...use.keys()].every((x) => x >= 800000 && x <= 899999));
  assert.throws(() => purposeSeed("s1", 0, 0, "worker"), /用途/); assert.throws(() => engineSeed(0, 20000, 20000), /超えて/);
  assert.notEqual(trainSeed("s1", 0, "ppo"), trainSeed("s2", 0, "ppo"));
  const x = Object.fromEntries(EXO_KEYS.map((k) => [k, 1])); assert.notEqual(exoHash(x), exoHash({ ...x, seed: 2 })); assert.throws(() => exoHash({ ...x, model: 1 }), /余分/);
  assert.throws(() => roundHash([[0, "a"], [0, "b"]], 2), /欠けか重なり/); assert.throws(() => roundHash([[0, "a"]], 2), /欠けか重なり/);
  assert.equal(roundHash([[1, "b"], [0, "a"]], 2), roundHash([[0, "a"], [1, "b"]], 2));
});

test("比較系列の収集: 分け方を変えても同じ試合になり、モデルが違っても外の条件は同じ。1試合だけ作り直せる", async () => {
  const run = async (model, a, b, tag) => {
    const out = path.join(tmp, tag + ".rec.zst"), r = await collect({ root, model: file(model), frozen: [file("b0")], seedScheme: "series", series: "s1", iter: 1, gamesPerIter: 6, indexStart: a, indexEnd: b, penalty: 0.005, out });
    const s = readShardSync(out); return { exo: r.exo, games: s.games.map((g) => { const { gameIx, decisions, ...x } = g; return JSON.stringify([x, s.decisions.slice(decisions.start, decisions.start + decisions.count).map((d) => [d.candidatesHash, d.observationHash, d.teacherIndex])]); }), raw: s.games };
  };
  const all = await run("b0", 0, 3, "all"), left = await run("b0", 0, 1, "left"), right = await run("b0", 2, 3, "right"), one = await run("b0", 3, 3, "one"), c0 = await run("c0", 0, 3, "c0");
  assert.deepEqual([...left.games, ...right.games], all.games); assert.deepEqual(one.games, all.games.slice(3));
  assert.deepEqual(c0.exo, all.exo); assert.notDeepEqual(c0.games, all.games); assert.deepEqual(all.exo.map((x) => x[0]), [0, 1, 2, 3]);
  assert.ok(all.raw.every((g) => g.result.status === "ok" && g.opp !== undefined && g.exo));
  await assert.rejects(collect({ root, model: file("b0"), frozen: [], seedScheme: "series", series: "s1", iter: 0, gamesPerIter: 6, indexStart: 0, indexEnd: 0, out: path.join(tmp, "x") }), /A0/);
  await assert.rejects(collect({ root, model: file("b0"), frozen: [file("b0")], seedScheme: "series", series: "s1", iter: 0, gamesPerIter: 6, indexStart: 0, indexEnd: 6, out: path.join(tmp, "x") }), /範囲/);
});

test("学習側は、モデル拡大の評価のシード 710,000〜799,999 も断る", async () => {
  for (const s of [700000, 710000, 735000, 799999, 900000]) assert.equal(isEvalSeed(s), true);
  for (const s of [699999, 800000, 899999]) assert.equal(isEvalSeed(s), false);
  await assert.rejects(collect({ root, model: "x", games: 1, seedStart: 710000, seedEnd: 710010, iter: 0, worker: 0, out: "/tmp/never" }), /評価/);
  await assert.rejects(collect({ root, model: "x", games: 1, seedStart: 600000, seedEnd: 810000, iter: 0, worker: 0, out: "/tmp/never" }), /評価/);
});

test("評価の対応キー: 予定 = 実績だけを通し、重なり・欠け・片側だけ・予定外・失敗を数える", () => {
  const plan = { players: ["a0", "b"], decks: ["d1", "d2"], opps: ["d1"], oppPolicy: "a0", seedStart: 1, seedEnd: 2 }, rows = [];
  for (const player of plan.players) for (const deck of plan.decks) for (const seed of [1, 2]) for (const side of ["you", "cpu"]) for (const first of ["first", "second"]) rows.push({ player, deck, opp: "d1", oppPolicy: "a0", seed, side, first, status: "ok" });
  assert.equal(new Set(plannedKeys(plan)).size, 16); assert.equal(checkEval(rows, plan).ok, true);
  const bad = (f) => { const x = structuredClone(rows); f(x); const r = checkEval(x, plan); assert.equal(r.ok, false); return r; };
  assert.equal(bad((x) => x.push(x[0])).duplicates, 1);
  assert.deepEqual((({ missing, oneSided }) => [missing, oneSided])(bad((x) => x.pop())), [1, 1]);
  assert.equal(bad((x) => { x[0].oppPolicy = undefined; }).unplanned, 1); assert.equal(bad((x) => { x[0].seed = 3; }).unplanned, 1);
  assert.equal(bad((x) => { x[0].status = "failed"; }).failures, 1); assert.equal(bad((x) => { x[0].player = "z"; }).unknownPlayer, 1);
  assert.notEqual(evalKey(rows[0]), evalKey({ ...rows[0], side: "cpu" }));
});

test("評価: 席と先攻の4通りで、操縦デッキはいつも --deck。相手もモデルの試合が異常なく終わり、流し直しても同じ", () => {
  const mk = jobFactory(root, loaded, "basicbox-v3", "crustle-v1", true), M = models(), deckOf = (j, s) => j.decks[s].cards.map((c) => c.name + c.count).join();
  const mine = deckOf(mk(9001, "you", "you"), "you");
  for (const [side, first] of VARIANTS) { const j = mk(9001, side, first); assert.equal(deckOf(j, side), mine); assert.notEqual(deckOf(j, side === "you" ? "cpu" : "you"), mine); assert.equal(j.first, first); }
  const play = (side) => playEval({ env: env(), job: mk(9001, side, "you"), side, id: "c0", models: { b0: M.b0, c0: M.c0 }, base: "b0", V, oppModel: M.b0 });
  for (const side of ["you", "cpu"]) { const a = play(side), b = play(side); assert.equal(a.o.status, "ok"); assert.ok(Object.values(a.an).every((x) => !x), JSON.stringify(a.an)); assert.equal(a.o.logHashNorm, b.o.logHashNorm); assert.ok(a.decisions > 0); }
});
