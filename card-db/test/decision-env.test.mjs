// 判断環境の骨格（WP-1B B1）のテスト。仕様書 docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md 第2節・第5節（シナリオ17〜19）、
// 段階計画 docs/cpu-ml-wp1b-stage-plan-2026-12-19.md の B1。
// シードは動作確認用の範囲（11〜9,999）だけを使う（docs/experiments/ledger.md）。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { loadSources, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { playMatch } from "../../tools/selfplay/match.mjs";
import { LoopDetector, LOOP_DEFAULTS } from "../../tools/decision-env/loop-detector.mjs";
import { DECISION_KINDS, NON_DECISION_ROWS, INVENTORY_ROWS, rowCoverage, legacyRowOf } from "../../tools/decision-env/kinds.mjs";
import { createDecisionEnv, checkSubmit, reconcile } from "../../tools/decision-env/env.mjs";
import { canonicalJson } from "../../tools/decision-env/fingerprint.mjs";
import { toDecision, moveSig } from "../../tools/decision-env/shadow.mjs";
import { jobFactory } from "../../tools/decision-env/jobs.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const mkMain = jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", false);
let sharedEnv = null;
const env = () => sharedEnv || (sharedEnv = createDecisionEnv({ root: ROOT }));
after(() => { if (sharedEnv) sharedEnv.close(); });

// ---------- ループの検出（仕様書 第2.9節） ----------

test("ループ検出: 自動の処理の回数の上限で止める", () => {
  const d = new LoopDetector({ timerLimit: 3 });
  assert.equal(d.onPump("a", 1), null);
  assert.equal(d.onPump("b", 1), null);
  assert.equal(d.onPump("c", 1), null);
  assert.equal(d.onPump("d", 1).reason, "timerLimit");
});

test("ループ検出: 番の数の上限で止める", () => {
  const d = new LoopDetector({ turnLimit: 5 });
  assert.equal(d.onPump("a", 5), null);
  assert.equal(d.onPump("b", 6).reason, "turnLimit");
});

test("ループ検出: 判断を挟まずに前の状態に戻ったら止める（A→B→A）", () => {
  const d = new LoopDetector();
  assert.equal(d.onPump("A", 1), null);
  assert.equal(d.onPump("B", 1), null);
  assert.equal(d.onPump("A", 1).reason, "stateCycle");
});

test("ループ検出: 同じ指紋が続くのは上限まで許し、超えたら止める", () => {
  const d = new LoopDetector({ sameStateRepeatLimit: 3 });
  assert.equal(d.onPump("A", 1), null);
  for (let i = 0; i < 3; i++) assert.equal(d.onPump("A", 1), null, `${i + 2} 回目`);
  assert.equal(d.onPump("A", 1).reason, "sameStateRepeat");
});

test("ループ検出: 判断を挟めば、前と同じ状態に戻っても止めない", () => {
  const d = new LoopDetector();
  d.onPump("A", 1); d.onPump("B", 1);
  assert.equal(d.onDecision("B", "action:c0"), null);
  assert.equal(d.onPump("A", 1), null);
});

test("ループ検出: 同じ状態で同じ選択が上限を超えたら止める", () => {
  const d = new LoopDetector({ decisionRepeatLimit: 2 });
  assert.equal(d.onDecision("S", "x"), null);
  assert.equal(d.onDecision("S", "y"), null); // 別の選択は別に数える
  assert.equal(d.onDecision("S", "x"), null);
  assert.equal(d.onDecision("S", "x").reason, "decisionCycle");
});

test("ループ検出: 既定の上限は自己対戦と同じ値から始める", () => {
  assert.equal(LOOP_DEFAULTS.timerLimit, 200000);
  assert.equal(LOOP_DEFAULTS.turnLimit, 80);
  assert.equal(LOOP_DEFAULTS.decisionRepeatLimit, 50);
});

test("ループ検出: 判断環境の中で上限に当たると打ち切りの終わりを返す", () => {
  const e = env();
  e.start({ ...mkMain(9001, "you", "cpu"), loopLimits: { turnLimit: 2 } });
  let d = e.advanceUntilDecision();
  while (!d.terminal) d = e.submit(d.decisionId, d.teacherPick).next;
  assert.equal(d.truncated, true);
  assert.equal(d.reason, "loopDetected");
  assert.match(d.detail, /^turnLimit/);
});

// ---------- 判断種別の一覧（C3） ----------

test("判断種別の一覧: 棚卸しの54行をすべて覆う（L-05 は到達確認だけ）", () => {
  assert.equal(INVENTORY_ROWS.length, 54);
  const cov = rowCoverage();
  const missing = [...cov].filter(([, ks]) => !ks.length).map(([r]) => r);
  assert.deepEqual(missing, []);
  for (const k of DECISION_KINDS) for (const r of k.rows) assert.ok(INVENTORY_ROWS.includes(r), `${k.kind} の行 ${r}`);
  assert.deepEqual(cov.get("L-05"), ["(reachCheck)"]);
  assert.ok(!DECISION_KINDS.some((k) => k.rows.includes("L-05")), "L-05 は判断種別の分母に入れない");
  assert.equal(new Set(DECISION_KINDS.map((k) => k.kind)).size, DECISION_KINDS.length);
});

test("判断種別の一覧: 記録だけの行と判断種別の行が重ならない", () => {
  const nonDec = new Set(Object.values(NON_DECISION_ROWS).flat());
  for (const k of DECISION_KINDS) for (const r of k.rows) assert.ok(!nonDec.has(r), r);
});

test("旧処理の名前の分類: L-05 の7枚", () => {
  for (const n of ["なかよしポフィン", "アカマツ", "トウコ", "ポケパッド", "リーリエの決心", "大漁ネット", "ボスの指令"]) assert.equal(legacyRowOf(n), "L-05");
  assert.equal(legacyRowOf("ふしぎなアメ"), "L-01");
});

// ---------- 影の記録の変換 ----------

test("影の記録: 番の行動の手を、対象を除いて突き合わせる", () => {
  const legal = [{ type: "attachEnergy", player: "you", handIndex: 2, legal: true }, { type: "endTurn", player: "you", legal: true }, { type: "retreat", player: "you", legal: false }];
  assert.equal(moveSig({ ...legal[0], target: { zone: "bench", idx: 1 }, auto: true }), moveSig(legal[0]));
  const d = toDecision({ kind: "action", actor: "you", legal, chosen: { ...legal[0], target: { zone: "bench", idx: 1 } } });
  assert.deepEqual(d.teacherChoice, ["c0"]);
  assert.equal(d.candidates.length, 2, "legal:false の手は候補にしない");
  const stop = toDecision({ kind: "action", actor: "you", legal, chosen: null });
  assert.deepEqual(stop.teacherChoice, ["c1"], "暗黙の STOP は endTurn として記録する");
  const bad = toDecision({ kind: "action", actor: "you", legal, chosen: { type: "retreat", player: "you", benchIndex: 0 } });
  assert.equal(bad.autoResolvedReason, "teacherIllegal", "legal:false の手を選んだ");
  const withCost = [{ type: "retreat", player: "you", legal: true, reason: "", catalogRetreatCost: 1 }, { type: "endTurn", player: "you", legal: true }];
  const ok = toDecision({ kind: "action", actor: "you", legal: withCost, chosen: { type: "retreat", player: "you", benchIndex: 2 } });
  assert.deepEqual(ok.teacherChoice, ["c0"], "legalMoves の手に説明の項目（catalogRetreatCost）があっても同じ手とみなす");
});

test("影の記録: 候補0件・1件・全部取るしかないものは外に出さない", () => {
  const sel = (n, min, max) => toDecision({ kind: "search", actor: "you", spec: { candidates: Array.from({ length: n }, (_, i) => ({ value: i, label: "x" + i })), min, max }, chosenValues: [] });
  assert.equal(sel(0, 0, 1).autoResolvedReason, "empty");
  assert.equal(sel(1, 1, 1).autoResolvedReason, "single");
  assert.equal(sel(2, 2, 3).autoResolvedReason, "single");
  assert.equal(sel(3, 0, 2).autoResolvedReason, null);
  assert.equal(sel(4, 0, 0).autoResolvedReason, "empty", "見るだけで選べるものがない（max 0）");
  assert.equal(sel(3, 0, 1).selectionConstraints.allowStop, true, "1つまで選べて0でもよいときは STOP を出す");
  assert.equal(sel(3, 1, 1).selectionConstraints.allowStop, false);
  assert.equal(toDecision({ kind: "prizePosition", actor: "you", nPrizes: 6, chosen: [0] }).autoResolvedReason, "hiddenPositions");
});

test("状態の指紋の正規化: キーの順に依らない", () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 3, c: 4 }] }), canonicalJson({ a: [2, { c: 4, d: 3 }], b: 1 }));
});

// ---------- 受け付けと拒否（仕様書 第2.5節、C4） ----------

const synth = () => ({
  terminal: false, decisionId: "m:5:abc",
  candidates: [{ candidateId: "c0" }, { candidateId: "c1" }, { candidateId: "c2" }, { candidateId: "STOP" }],
  selectionConstraints: { min: 1, max: 3, exact: false, distinct: true },
  selectedSoFar: ["c1"], legalMask: [true, true, false, true], teacherPick: "c0",
});

test("submit の検査: 拒否の理由ごとの code", () => {
  const cur = synth();
  assert.equal(checkSubmit(cur, "m:4:abc", "c0").code, "staleDecision");
  assert.equal(checkSubmit(cur, cur.decisionId, "c9").code, "unknownCandidate");
  assert.equal(checkSubmit(cur, cur.decisionId, "c1").code, "duplicate");
  assert.equal(checkSubmit(cur, cur.decisionId, "c2").code, "masked");
  assert.equal(checkSubmit({ ...cur, selectedSoFar: [] }, cur.decisionId, "STOP").code, "constraint");
  assert.equal(checkSubmit({ ...cur, selectionConstraints: { ...cur.selectionConstraints, exact: true } }, cur.decisionId, "STOP").code, "constraint");
  assert.equal(checkSubmit({ ...cur, teacherPick: "STOP" }, cur.decisionId, "STOP"), null);
  assert.equal(checkSubmit(cur, cur.decisionId, "STOP").code, "shadowOnly");
  assert.equal(checkSubmit(cur, cur.decisionId, "c0"), null);
});

test("照合: 選んだものと実行されたものが違えば substitution", () => {
  assert.equal(reconcile(["c0", "c2"], ["c0", "c2"]), null);
  assert.equal(reconcile(["c0"], ["c1"]).type, "substitution");
});

// 実際の試合で、複数選択（2つ目の段階がある判断）まで進める
function advanceToMultiSelect(e, seeds) {
  for (const seed of seeds) {
    // B4 で準備のベンチ（setupBench）にも口が付いた。影の記録の振る舞い（shadowOnly）を確かめるため、この種別を影の記録に戻す
    e.start({ ...mkMain(seed, "you", "cpu"), shadowKinds: ["setupBench"] });
    let d = e.advanceUntilDecision();
    while (!d.terminal) {
      if (!d.ported && d.selectionConstraints.max > 1 && d.teacherChoice.length >= 1 && d.candidates.filter((c) => c.candidateId !== "STOP").length > 1) return d;
      d = e.submit(d.decisionId, d.teacherPick).next;
    }
  }
  throw new Error("複数選択の判断が見つからなかった");
}

function assertUnchanged(e, before, label) {
  const now = e.stateFingerprint();
  assert.equal(now.engine, before.engine, label + ": 盤面・乱数・ログ");
  assert.equal(now.rng, before.rng, label + ": 乱数");
  assert.equal(now.logLen, before.logLen, label + ": ログの行数");
  assert.equal(now.decisions, before.decisions, label + ": 判断の列");
}

test("シナリオ17・18・19と C4: 拒否しても盤面・乱数・ログ・判断の列が変わらず、最後まで同じ試合になる", () => {
  const e = env();
  let d = advanceToMultiSelect(e, [9010, 9011, 9012, 9013]);
  const job = mkMain(d.matchId.split("-").slice(-3)[0] | 0, "you", "cpu"); // 素の試合（影の記録の種別は教師どおりに進むので、同じ試合になる）
  const fp0 = e.stateFingerprint();

  // 17: 候補にない候補
  const r17 = e.submit(d.decisionId, "c999");
  assert.equal(r17.ok, false); assert.equal(r17.code, "unknownCandidate");
  assertUnchanged(e, fp0, "シナリオ17");
  // B1 の制約: 教師と違う選択は受け付けない
  const other = d.candidates.find((c) => c.candidateId !== d.teacherPick && c.candidateId !== "STOP");
  assert.equal(e.submit(d.decisionId, other.candidateId).code, "shadowOnly");
  assertUnchanged(e, fp0, "教師と違う選択");

  // 1つ目を選ぶ（教師と同じ）→ 同じ判断の系列の次の段階
  const firstId = d.decisionId, firstPick = d.teacherPick;
  const r1 = e.submit(firstId, firstPick);
  assert.equal(r1.ok, true);
  d = r1.next;
  assert.equal(d.terminal, false);
  assert.deepEqual(d.selectedSoFar, [firstPick]);
  assert.notEqual(d.decisionId, firstId, "選ぶたびに decisionId を新しくする");
  const fp1 = e.stateFingerprint();

  // 18: 前の段階の decisionId で送る
  const r18 = e.submit(firstId, d.teacherPick);
  assert.equal(r18.ok, false); assert.equal(r18.code, "staleDecision");
  assertUnchanged(e, fp1, "シナリオ18");

  // 19: 選んだ候補をもう一度
  const r19 = e.submit(d.decisionId, firstPick);
  assert.equal(r19.ok, false); assert.equal(r19.code, "duplicate");
  assertUnchanged(e, fp1, "シナリオ19");

  // 制約違反（min に満たない STOP は、min>1 の判断でしか作れないので、ここでは STOP が出ているときだけ確かめる）
  if (d.selectionConstraints.min > 1 && d.candidates.some((c) => c.candidateId === "STOP")) {
    assert.equal(e.submit(d.decisionId, "STOP").code, "constraint");
    assertUnchanged(e, fp1, "制約違反");
  }

  // 残りを教師の選択で最後まで進め、普通の自己対戦と同じ試合になることを確かめる
  while (!d.terminal) { const r = e.submit(d.decisionId, d.teacherPick); assert.equal(r.ok, true); d = r.next; }
  const plain = playMatch({ ...job, loaded });
  assert.equal(d.result.out.status, "ok");
  assert.equal(d.result.out.logHash, plain.logHash, "拒否を挟んでもログ全文が同じ");
  assert.equal(e.substitutions, 0);
});

test("判断環境: 影の記録を付けても、普通の自己対戦と同じ試合になる（先読みあり・なし）", () => {
  const e = env();
  for (const look of [false, true]) {
    const mk = jobFactory(ROOT, loaded, "mega-sharpedo-v1", "basicbox-v3", look);
    for (const [aSide, first] of [["you", "you"], ["cpu", "you"]]) {
      const job = mk(9020, aSide, first);
      e.start(job);
      let d = e.advanceUntilDecision(), n = 0;
      while (!d.terminal) { d = e.submit(d.decisionId, d.teacherPick).next; n++; }
      const plain = playMatch({ ...job, loaded });
      assert.equal(d.result.out.status, plain.status);
      assert.equal(d.result.out.logHash, plain.logHash, `${job.matchId}: ログ全文`);
      assert.ok(n > 20, "判断が出ている");
      assert.equal(e.records.length > 0, true);
      const rec = e.records[0];
      for (const k of ["decisionId", "seq", "kind", "actor", "legalMask", "chosen", "logProb", "value", "reward", "done", "truncated", "endReason", "overriddenBySafety", "safetyReason", "teacherChoice", "autoResolvedReason", "observationHash", "candidatesHash"]) assert.ok(k in rec, `記録の項目 ${k}`);
      assert.equal(e.records[e.records.length - 1].done, true);
    }
  }
});

test("判断環境: 途中で止められる（abort）", () => {
  const e = env();
  e.start(mkMain(9030, "cpu", "cpu"));
  const d = e.advanceUntilDecision();
  assert.equal(d.terminal, false);
  const t = e.abort();
  assert.equal(t.terminal, true);
  assert.equal(t.reason, "aborted");
});

// ---------- 子スレッドの故障と後片付け（B1 レビュー必須修正1） ----------

function timed(fn) { const t = Date.now(); const r = fn(); return { r, ms: Date.now() - t }; }

for (const fault of ["exitInTap", "uncaught"]) {
  test(`子スレッドが止まったら（${fault}）、親は待たずに打ち切りの終わりを返し、後片付けできる`, () => {
    const e = createDecisionEnv({ root: ROOT });
    try {
      e.start({ ...mkMain(9040, "you", "cpu"), testFault: fault });
      const { r: d, ms } = timed(() => e.advanceUntilDecision());
      assert.equal(d.terminal, true);
      assert.equal(d.truncated, true);
      assert.equal(d.reason, "workerDead");
      assert.ok(ms < 10000, `${ms}ms で戻った（上限の120秒を待たない）`);
      assert.ok(e.dead);
      assert.throws(() => e.start(mkMain(9041, "you", "cpu")), /使えない/);
    } finally { e.close(); }
    e.close(); // 2回呼んでもよい
  });
}

test("エンジンの中の例外は、その試合の失敗として返り、環境は次の試合に使える", () => {
  const e = createDecisionEnv({ root: ROOT });
  try {
    e.start({ ...mkMain(9042, "you", "cpu"), testFault: "throwInTap" });
    const d = e.advanceUntilDecision();
    assert.equal(d.terminal, true);
    assert.equal(d.truncated, true);
    assert.equal(d.reason, "exception");
    e.start(mkMain(9042, "you", "cpu"));
    let d2 = e.advanceUntilDecision();
    while (!d2.terminal) d2 = e.submit(d2.decisionId, d2.teacherPick).next;
    assert.equal(d2.truncated, false);
  } finally { e.close(); }
});

test("判断待ちのまま close しても止まらずに片付く", () => {
  const e = createDecisionEnv({ root: ROOT });
  e.start(mkMain(9043, "you", "cpu"));
  const d = e.advanceUntilDecision();
  assert.equal(d.terminal, false);
  const { ms } = timed(() => e.close());
  assert.ok(ms < 10000, `${ms}ms`);
  assert.throws(() => e.start(mkMain(9043, "you", "cpu")), /close 済み/);
});
