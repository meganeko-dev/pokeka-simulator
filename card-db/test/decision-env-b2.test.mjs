// WP-1B B2（番の行動の候補の展開と、番の行動の教師の接続）のテスト。
// 仕様書 docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md 第2.3節・第2.4節・第2.6節・第2.7節・第5節（シナリオ3, 4, 5, 13, 14, 16）
// シードは動作確認用の範囲（11〜9,999）だけを使う。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { WRAPPERS, playMatch } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed } from "../../tools/selfplay/setup.mjs";
import { EntityIds, buildActionCandidates, teacherCandidateId, describeMove } from "../../tools/decision-env/action-candidates.mjs";
import { createDecisionEnv } from "../../tools/decision-env/env.mjs";
import { jobFactory } from "../../tools/decision-env/jobs.mjs";
import { samplePairs } from "../../tools/decision-env/state-pairs.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const deck = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const A = deck("dragapult-fire-v2"), B = deck("basicbox-v3");
const pokemon = (name) => ({ name, kind: "pokemon" });
const energy = (name) => ({ name, kind: "energy" });
const trainer = (name) => ({ name, kind: "trainer" });

let sharedEnv = null;
const env = () => sharedEnv || (sharedEnv = createDecisionEnv({ root: ROOT }));
after(() => { if (sharedEnv) sharedEnv.close(); });

// 準備を済ませ、自分（you）の番の2回目以降にした実行環境。場と手札は呼ぶ側が置く
function board(seed = 3300) {
  const { win, ctrl } = createEngine(loaded);
  installSetupHelpers(win);
  runIn(win, WRAPPERS);
  win.__spDecks = {
    __you: { id: "__you", name: A.name, versions: [{ ver: 1, cards: A.cards }] },
    __cpu: { id: "__cpu", name: B.name, versions: [{ ver: 1, cards: B.cards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  setNewGameSeed(ctrl, seed);
  win.newGame();
  runSetup(win, ctrl, "you");
  const S = win.S;
  S.phase = "自分の番"; S.turn = 4; S.you.ownTurns = 2; S.cpu.ownTurns = 2; S.attackBanFor = null;
  for (const k of ["you", "cpu"]) { S[k].supporterUsed = false; S[k].attachedTurn = false; }
  S.stadium = null; S.stadiumOwner = null;
  return { win, ctrl, S, ents: new EntityIds() };
}
const poke = (b, name, energies = []) => { const p = b.win.mkPoke(name, 1); p.energies = energies.map((n) => b.win.makeAttachedEnergy(energy(n))); return p; };
function cands(b, key = "you") {
  const v = b.win.projectView(b.S, key);
  return buildActionCandidates(b.win, key, b.win.legalMoves(v, key), b.ents);
}
const ids = (cs) => cs.map((c) => c.candidateId);
function pump(ctrl) {
  for (let i = 0; i < 2000 && ctrl.queue.length; i++) { const q = ctrl.queue; ctrl.queue = []; for (const f of q) f(); }
}
/** 自分の番を1回動かす。番の行動の判断で picks の候補ID を順に流し込み、尽きたら番の終わりを選ぶ */
function runTurn(b, picks) {
  const log = []; let i = 0;
  b.win.__decisionTap = (rec) => {
    if (b.win.S.matchId === "lookahead") { log.push({ virtual: rec.kind }); return; }
    if (rec.kind === "actionApplied") { log.push({ applied: rec.move.type }); return; }
    if (rec.kind !== "action") return;
    const { candidates } = buildActionCandidates(b.win, rec.actor, rec.legal, b.ents);
    const want = i < picks.length ? picks[i++] : "endTurn";
    const c = candidates.find((x) => x.candidateId === want);
    if (!c) throw new Error("候補にない: " + want + " / " + ids(candidates).join(" "));
    log.push({ decision: ids(candidates), pick: want, teacher: teacherCandidateId(b.win, rec.actor, rec.chosen, b.ents).candidateId });
    return { override: true, move: c.move ? b.win.JSON.parse(JSON.stringify(c.move)) : null };
  };
  b.win.cpuRunTurn("you", { transition: "none", delay: 0, skipDraw: true, skipOwnTurnIncrement: true });
  pump(b.ctrl);
  b.win.__decisionTap = null;
  return log;
}

// ---------- 候補の展開と同一性 ----------

test("シナリオ3: 同じ名前のポケモンが複数いるときの進化は、相手ごとに別の候補になり、選んだ相手が進化する", () => {
  const b = board(3301);
  b.S.you.active = poke(b, "ドラメシヤ"); b.S.you.bench = [poke(b, "ドラメシヤ"), poke(b, "ドラメシヤ")];
  b.S.you.hand = [pokemon("ドロンチ")];
  const { candidates } = cands(b);
  const evo = candidates.filter((c) => c.kind === "evolve");
  assert.equal(evo.length, 3, "相手3匹ぶん");
  assert.equal(new Set(evo.map((c) => c.payload.targetEntity)).size, 3, "対象の個体が違う");
  assert.equal(new Set(evo.map((c) => c.payload.definitionId)).size, 1, "定義は同じ");
  // 今の CPU の並べ替えでは、バトル場（+100）が先頭。ベンチの2匹目を選んで流し込む
  const target = b.S.you.bench[1];
  const pick = evo.find((c) => c.payload.targetEntity === b.ents.of(target));
  assert.equal(teacherCandidateId(b.win, "you", { type: "evolve", player: "you", handIndex: 0, cardName: "ドロンチ" }, b.ents).candidateId,
    evo.find((c) => c.payload.targetPos === 0).candidateId, "対象のない教師の進化は、エンジンの並べ替えの先頭（バトル場）に戻る");
  runTurn(b, [pick.candidateId]);
  assert.equal(target.name, "ドロンチ", "選んだ相手が進化した");
  assert.equal(b.S.you.active.name, "ドラメシヤ");
  assert.equal(b.S.you.bench[0].name, "ドラメシヤ");
});

test("同じ名前の手札2枚 × 同じ名前の相手2匹は4つの候補（統合しない。仕様書 第2.3節）", () => {
  const b = board(3302);
  b.S.you.active = poke(b, "ドラメシヤ"); b.S.you.bench = [poke(b, "ドラメシヤ")];
  b.S.you.hand = [energy("基本炎エネルギー"), energy("基本炎エネルギー")];
  const att = cands(b).candidates.filter((c) => c.kind === "attachEnergy");
  assert.equal(att.length, 4);
  assert.equal(new Set(ids(att)).size, 4);
  assert.equal(new Set(att.map((c) => c.payload.sourceEntity)).size, 2);
  assert.equal(new Set(att.map((c) => c.payload.targetEntity)).size, 2);
});

test("シナリオ4: 特殊エネルギーは付けられる相手だけ（catalogCanAttachEnergy が偽の相手は候補にない）", () => {
  const b = board(3303);
  b.S.you.active = poke(b, "ロケット団のヤミカラス"); b.S.you.bench = [poke(b, "ドラメシヤ")];
  b.S.you.hand = [energy("ロケット団エネルギー"), energy("基本炎エネルギー")];
  const att = cands(b).candidates.filter((c) => c.kind === "attachEnergy");
  const rocket = att.filter((c) => c.payload.cardName === "ロケット団エネルギー");
  assert.deepEqual(rocket.map((c) => c.payload.targetName), ["ロケット団のヤミカラス"]);
  assert.equal(b.win.catalogCanAttachEnergy("ロケット団エネルギー", b.S.you.bench[0]), false);
  assert.equal(att.filter((c) => c.payload.cardName === "基本炎エネルギー").length, 2);
  // 基本エネルギーをベンチに付けると、その相手に付く（対象のない手貼りのようにバトル場へ付かない）
  const pick = att.find((c) => c.payload.cardName === "基本炎エネルギー" && c.payload.targetPos === 1);
  runTurn(b, [pick.candidateId]);
  assert.equal(b.S.you.bench[0].energies.length, 1);
  assert.equal(b.S.you.active.energies.length, 0);
});

test("シナリオ5: にげる先ごとに候補が出て、選んだポケモンがバトル場に出る。ねむり・まひ・にげられない効果では出ない", () => {
  const b = board(3305);
  b.S.you.active = poke(b, "ドラメシヤ", ["基本炎エネルギー", "基本炎エネルギー"]);
  b.S.you.bench = [poke(b, "ホーホー"), poke(b, "ドラメシヤ")];
  b.S.you.hand = [];
  const ret = cands(b).candidates.filter((c) => c.kind === "retreat");
  assert.equal(ret.length, 2);
  const target = b.S.you.bench[1];
  runTurn(b, [ret.find((c) => c.payload.targetEntity === b.ents.of(target)).candidateId]);
  assert.equal(b.S.you.active, target, "選んだにげる先がバトル場に出た");
  for (const set of [(p) => { p.conditions = ["asleep"]; }, (p) => { p.conditions = ["paralyzed"]; }, (p) => { p.noRetreat = true; }]) {
    const b2 = board(3306);
    b2.S.you.active = poke(b2, "ドラメシヤ", ["基本炎エネルギー", "基本炎エネルギー"]);
    b2.S.you.bench = [poke(b2, "ホーホー")];
    set(b2.S.you.active);
    assert.equal(cands(b2).candidates.filter((c) => c.kind === "retreat").length, 0);
  }
});

test("シナリオ13: 手札の特性とスタジアムの付与行動が候補に出て、付与行動は相手ごと。使った番はもう出ない", () => {
  const b = board(3313);
  b.S.you.active = poke(b, "ナミイルカ"); b.S.you.bench = [poke(b, "ケロマツ"), poke(b, "ポッチャマ"), poke(b, "メガガルーラex")];
  b.S.you.hand = [pokemon("ファイアローex")];
  b.S.stadium = "なみのりビーチ"; b.S.stadiumOwner = "you";
  const cs = cands(b).candidates;
  const ha = cs.filter((c) => c.kind === "useHandAbility");
  assert.equal(ha.length, 1);
  const ga = cs.filter((c) => c.kind === "useGrantedAction");
  assert.deepEqual(ga.map((c) => c.payload.targetName).sort(), ["ケロマツ", "ポッチャマ"], "水ポケモンのベンチ2匹ぶん");
  const target = b.S.you.bench[1];
  const log = runTurn(b, [ga.find((c) => c.payload.targetEntity === b.ents.of(target)).candidateId]);
  assert.equal(b.S.you.active, target);
  const second = log.filter((x) => x.decision)[1];
  assert.ok(second, "番の終わりを選ぶ2つめの判断がある");
  assert.ok(!second.decision.some((id) => id.startsWith("useGrantedAction")), "使った番はもう出ない");
});

test("シナリオ14: 攻撃せずに番を終える候補 endTurn があり、教師が何も選ばなかったときは endTurn として記録される", () => {
  const b = board(3314);
  b.S.you.active = poke(b, "ドラメシヤ", ["基本炎エネルギー"]); b.S.you.bench = [poke(b, "ホーホー")];
  b.S.you.hand = [energy("基本炎エネルギー")];
  const cs = cands(b).candidates;
  assert.ok(ids(cs).includes("endTurn"));
  assert.deepEqual(teacherCandidateId(b.win, "you", null, b.ents), { candidateId: "endTurn", filled: "implicitStop" });
  // 教師なら手貼りをする盤面で endTurn を流し込むと、何もせずに番が終わる（後から攻撃などが動かない）
  const hist = b.S.moveHistory.length, log0 = b.win.logLines.length;
  const log = runTurn(b, ["endTurn"]);
  assert.equal(log.filter((x) => x.decision).length, 1);
  assert.notEqual(log[0].teacher, "endTurn", "教師は手を選んでいた");
  assert.equal(b.S.moveHistory.length, hist, "手は実行されていない");
  assert.equal(b.S.you.hand.length, 1);
  assert.ok(b.win.logLines.slice(log0).some((l) => /番が終了/.test(JSON.stringify(l))));
});

test("シナリオ14（判断環境）: 暗黙の STOP は endTurn として外に出し、教師の選択も endTurn", () => {
  const e = env();
  e.start(jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", false)(9301, "you", "you"));
  let d = e.advanceUntilDecision(), found = 0;
  while (!d.terminal) {
    if (d.ported && d.extra.implicitStop) { assert.deepEqual(d.teacherChoice, ["endTurn"]); assert.ok(d.candidates.some((c) => c.candidateId === "endTurn")); found++; }
    d = e.submit(d.decisionId, d.teacherPick).next;
  }
  assert.ok(found > 0);
});

test("シナリオ16: 番の行動の候補が1つもない判断は出さず、打ち切りで失敗にする", () => {
  const e = env();
  e.start({ ...jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", false)(9302, "you", "you"), testFault: "noActionCandidates" });
  let d = e.advanceUntilDecision();
  for (let i = 0; !d.terminal && i < 50; i++) { assert.notEqual(d.kind, "action", "番の行動の判断は出ない"); d = e.submit(d.decisionId, d.teacherPick).next; } // 準備の判断は進める
  if (!d.terminal) e.abort();
  assert.equal(d.terminal, true);
  assert.equal(d.truncated, true);
  assert.equal(d.reason, "noCandidates");
});

test("教師の選択と候補は1対1: 候補ID は重ならず、どの候補の手も同じ候補ID に戻る。教師の手はちょうど1つの候補に当たる", () => {
  const b = board(3320);
  b.S.you.active = poke(b, "ドラメシヤ", ["基本炎エネルギー"]); b.S.you.bench = [poke(b, "ドラメシヤ"), poke(b, "ドラメシヤ"), poke(b, "ホーホー")];
  b.S.you.hand = [pokemon("ドロンチ"), pokemon("ドロンチ"), energy("基本炎エネルギー"), energy("基本炎エネルギー"), energy("基本超エネルギー")];
  const v = b.win.projectView(b.S, "you"), L = b.win.legalMoves(v, "you");
  const { candidates } = buildActionCandidates(b.win, "you", L, b.ents);
  assert.equal(new Set(ids(candidates)).size, candidates.length);
  for (const c of candidates) if (c.move) assert.equal(describeMove(b.win, "you", c.move, b.ents).id, c.candidateId);
  const chosen = b.win.cpuChooseAction(v, L, "you", {});
  const t = teacherCandidateId(b.win, "you", chosen, b.ents);
  assert.equal(candidates.filter((c) => c.candidateId === t.candidateId).length, 1);
});

test("判断環境: 番の行動は教師と違う候補も受け付けて流し込み、照合で代替がない。拒否は何も変えない", () => {
  const e = env();
  e.start(jobFactory(ROOT, loaded, "mega-sharpedo-v1", "basicbox-v3", false)(9303, "cpu", "you"));
  let d = e.advanceUntilDecision(), differ = 0, k = 0;
  while (!d.terminal) {
    let pick = d.teacherPick;
    if (d.ported && d.kind === "action") { // B3 から効果の選択にも口がある。ここでは番の行動だけを数える
      if (k++ === 3) {
        const before = e.stateFingerprint();
        for (const [id, code] of [["nope", "unknownCandidate"]]) assert.equal(e.submit(d.decisionId, id).code, code);
        assert.equal(e.submit("stale:1:x", d.candidates[0].candidateId).code, "staleDecision");
        assert.deepEqual(e.stateFingerprint(), before, "拒否で盤面・乱数・ログ・判断の列が変わらない");
      }
      const other = d.candidates.find((c) => c.candidateId !== d.teacherPick && c.kind !== "endTurn");
      if (other && k % 3 === 0) { pick = other.candidateId; differ++; }
    }
    const r = e.submit(d.decisionId, pick);
    assert.equal(r.ok, true, JSON.stringify(r));
    d = r.next;
  }
  assert.ok(differ > 5);
  assert.equal(e.substitutions, 0);
  assert.equal(d.result.act.injectedDiffers, differ);
  assert.ok(d.result.act.checked > 0);
});

test("先読みの仮盤面では判断の口を通さない（外の選択が先読みに入らない）", () => {
  const e = env();
  const job = jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", true)(9304, "you", "cpu");
  e.start(job);
  let d = e.advanceUntilDecision(), n = 0;
  while (!d.terminal) { if (d.ported && d.kind === "action") n++; d = e.submit(d.decisionId, d.teacherPick).next; } // 番の行動だけ（B3 から効果の選択にも口がある）
  const R = d.result;
  assert.ok(Object.keys(R.virtual).length > 0, "先読みは動いている");
  assert.equal(R.virtual.action || 0, 0, "先読みの中では番の行動の口が呼ばれない（先読みは cpuChooseAction を直接使う）");
  assert.equal(R.act.injected, n, "外に聞いた番の行動の数だけ流し込んだ");
  assert.equal(R.act.injected + R.tally.action.single, R.tally.action.reached);
  // 先読みの中の番の行動は数えるだけで、判断にも、流し込みにもならない
  const plain = playMatch({ ...job, loaded });
  assert.equal(R.out.logHash, plain.logHash, "教師の選択を流し込むと、従来の自己対戦と同じ試合");
});

test("C7: 状態の組の試験（軸5・6・9・13）を自己対戦の番の行動20点以上で行う", () => {
  const r = samplePairs({ root: ROOT, loaded, seeds: [9310, 9311], perGame: 15 });
  assert.ok(r.points >= 20, `点の数 ${r.points}`);
  assert.equal(r.restoredSame, true, "試験の後に盤面を戻して、試合が従来と同じに終わる");
  assert.equal(r.axis5.idSetDiffers, 0, "軸5: 手札・ベンチの並びを変えても候補ID の集合は同じ");
  assert.equal(r.axis6.idsDiffer, 0, "軸6: 未来の乱数だけ変えても候補は同じ");
  assert.equal(r.axis9.idsDiffer, 0, "軸9: 相手のデッキの中身が違っても候補は同じ");
  assert.equal(r.axis6.teacherDiffers, 0, "軸6: 教師の選択も同じ");
  assert.equal(r.axis9.teacherDiffers, 0, "軸9: 教師の選択も同じ");
  // 軸13: 教師の同点の処理を定義ID の順にした（cpuStableHandOrder）ので、手札の並びだけでは選ぶカード（同等クラス）が変わらない
  assert.ok(r.axis13.n >= 20, `軸13 の点の数 ${r.axis13.n}`);
  assert.equal(r.axis13.classDiffers, 0, "軸13: 手札の並びだけ違う組で、教師の選択の同等クラスは同じ");
});

test("グッズ禁止（むずむずかふん）は CPU の見ている盤面に入り、CPU はグッズを選ばない。候補から外す手も出ない", () => {
  const b = board(3330);
  b.S.you.active = poke(b, "ドラメシヤ"); b.S.you.bench = [poke(b, "ホーホー")];
  b.S.you.hand = [trainer("ハイパーボール"), trainer("夜のタンカ"), pokemon("ドラメシヤ"), pokemon("ドラメシヤ")];
  b.S.catalogItemBan = { side: "you", stage: 1 };
  const v = b.win.projectView(b.S, "you");
  assert.deepEqual(v.catalogItemBan, { side: "you", stage: 1 });
  const L = b.win.legalMoves(v, "you");
  assert.ok(L.filter((m) => m.trainerKind === "item").every((m) => !m.legal), "ビューの legalMoves でもグッズは使えない");
  const mv = b.win.cpuChooseAction(v, L, "you", {});
  assert.ok(!mv || mv.trainerKind !== "item", "CPU はグッズを選ばない");
  const { candidates, dropped } = buildActionCandidates(b.win, "you", L, b.ents);
  assert.deepEqual(dropped, {}, "実際の盤面で拒否される手は0件（安全策は残してある）");
  assert.ok(!candidates.some((c) => c.payload.cardName === "ハイパーボール"));
  // 禁止が無ければグッズは使える（比べるため）
  delete b.S.catalogItemBan;
  const L2 = b.win.legalMoves(b.win.projectView(b.S, "you"), "you");
  assert.ok(L2.some((m) => m.cardName === "ハイパーボール" && m.legal));
});

test("教師の同点の処理: 手札から使う手は定義ID の順に並び、手札以外の手の位置は変わらない", () => {
  const b = board(3331);
  const ms = [
    { type: "playTrainer", handIndex: 0, cardName: "夜のタンカ", legal: true },
    { type: "useAbility", zone: "active", idx: 0, cardName: "x", legal: true },
    { type: "playTrainer", handIndex: 1, cardName: "ハイパーボール", legal: true },
    { type: "attachEnergy", handIndex: 2, cardName: "基本炎エネルギー", legal: true },
    { type: "playTrainer", handIndex: 3, cardName: "ハイパーボール", legal: true },
  ];
  const out = b.win.cpuStableHandOrder(ms);
  assert.equal(out[1], ms[1], "手札以外の手は同じ位置");
  const hand = out.filter((m) => m.handIndex != null);
  const keys = hand.map((m) => b.win.catalogDefinitionId(m.cardName) || "name:" + m.cardName);
  assert.deepEqual(keys, keys.slice().sort(), "定義ID の順");
  const balls = hand.filter((m) => m.cardName === "ハイパーボール").map((m) => m.handIndex);
  assert.deepEqual(balls, [1, 3], "同じ定義どうしは手札の順のまま");
  // 手札の並びを変えても、並べた後のカード名の列は同じ
  const rev = b.win.cpuStableHandOrder(ms.slice().reverse()).filter((m) => m.handIndex != null).map((m) => m.cardName);
  assert.deepEqual(rev, hand.map((m) => m.cardName));
});
