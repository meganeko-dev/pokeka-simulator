// WP-1B B6（観測の allowlist と決定的トラッカー）のテスト。
// 仕様書 docs/cpu-ml-wp1-decision-api-spec-2026-12-19.md 第3.1節〜第3.5節・第3.8節、段階計画の B6
// シードは動作確認用の範囲（11〜9,999）だけを使う。
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { WRAPPERS, playMatch } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed } from "../../tools/selfplay/setup.mjs";
import { createDecisionEnv } from "../../tools/decision-env/env.mjs";
import { jobFactory } from "../../tools/decision-env/jobs.mjs";
import { Tracker, attachTracker, buildObservation, observationKeys, hashOf, ALLOWLIST, EXCLUDED, SOURCES } from "../../tools/decision-env/observation.mjs";
import { samplePairs, checkTracker } from "../../tools/decision-env/observation-pairs.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const deckOf = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const A = deckOf("dragapult-fire-v2"), B = deckOf("basicbox-v3");
const card = (name, kind = "trainer") => ({ name, kind });
const poke = (name) => ({ name, kind: "pokemon" });

let sharedEnv = null;
const env = () => sharedEnv || (sharedEnv = createDecisionEnv({ root: ROOT }));
after(() => { if (sharedEnv) sharedEnv.close(); });
const mkMain = jobFactory(ROOT, loaded, "dragapult-fire-v2", "basicbox-v3", false);

/** 準備を済ませた盤面。you は Basic Box、cpu はドラパルトv2。トラッカーをつなぐ */
function board(seed = 3900) {
  const { win, ctrl } = createEngine(loaded);
  installSetupHelpers(win);
  runIn(win, WRAPPERS);
  win.__spDecks = {
    __you: { id: "__you", name: B.name, versions: [{ ver: 1, cards: B.cards }] },
    __cpu: { id: "__cpu", name: A.name, versions: [{ ver: 1, cards: A.cards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  const tracker = new Tracker({ you: B.cards, cpu: A.cards });
  const trackSeen = attachTracker(win, tracker);
  win.__decisionTap = (rec) => { if (win.S && win.S.matchId !== "lookahead" && rec.kind !== "note") trackSeen(rec); };
  setNewGameSeed(ctrl, seed);
  win.newGame();
  runSetup(win, ctrl, "you");
  const S = win.S;
  S.phase = "相手の番"; S.turn = 5; S.you.ownTurns = 2; S.cpu.ownTurns = 3; S.attackBanFor = null;
  for (const k of ["you", "cpu"]) { S[k].supporterUsed = false; S[k].attachedTurn = false; }
  S.stadium = null; S.stadiumOwner = null;
  tracker.update(win);
  return { win, ctrl, S, tracker };
}
const obs = (b, viewer = "cpu", decision = { kind: "action" }, opt = {}) => buildObservation(b.win, viewer, b.tracker, decision, opt);
/** 観測の中の、ある項目の場所の値 */
function at(o, key) {
  const [a, b2] = key.split(".");
  if (a === "global") return o.global[b2];
  if (a === "self" || a === "opp") return o[a][b2];
  if (a === "tracker") return o.tracker[b2];
  return o[a];
}

// ---------- allowlist ----------

test("観測の項目は allowlist と一致し、出所はすべて決めた区分のどれか", () => {
  const b = board(3901);
  const keys = observationKeys(obs(b));
  const allowed = Object.keys(ALLOWLIST).filter((k) => k !== "opponentDeckList");
  assert.deepEqual(keys, allowed.slice().sort(), "相手デッキ未知の条件");
  assert.ok(observationKeys(obs(b, "cpu", { kind: "action" }, { mode: "opponentKnown", oppDeckList: B.cards })).includes("opponentDeckList"), "相手デッキ既知の条件だけ相手のリスト");
  for (const [k, v] of Object.entries(ALLOWLIST)) for (const s of v.source.split("/")) assert.ok(SOURCES[s] && s !== "estimate" && s !== "privileged", k + ": " + v.source);
  assert.ok(EXCLUDED.length >= 8);
});

test("非公開の物は観測に入らない: 相手の手札・両側の山札・サイドの中身、乱数、識別子、内部の印、prizeInfo、手札の位置", () => {
  const b = board(3902);
  const S = b.S;
  // 目印のカード（どこにも公開されていない名前）を、相手の手札・山札・サイドと、自分の山札・サイドに置く
  // 目印は、どちらのデッキリストにも無い名前
  S.you.hand.push(card("目印の手札")); S.you.deck.push(card("目印の山札")); S.you.prizes[0] = card("目印のサイドA"); S.cpu.prizes[0] = card("目印のサイドB");
  S.cpu.active.heldPromotion = 3; S.cpu.active.knockedOut = false; S.cpu.active.__secret = "x";
  S.prizeInfo = { cpu: { memo: { names: { "目印のサイド": 1 } }, stats: { applied: 1, changed: 1 } } };
  b.tracker.update(b.win);
  const o = obs(b, "cpu");
  const j = JSON.stringify(o);
  for (const hidden of ["目印の手札", "目印の山札", "目印のサイドA", "目印のサイドB", "目印のサイド", "heldPromotion", "knockedOut", "__secret", "rngSeed", "rngState", "matchId", "handIndex", "prizeInfo", "pending"])
    assert.ok(!j.includes(hidden), "入ってはいけない: " + hidden);
  assert.equal(o.opp.hand, undefined); assert.equal(o.opp.handCount, S.you.hand.length);
  assert.equal(o.self.hand.length, S.cpu.hand.length);
  // 手札の並びは入らない（定義の順）
  const before = hashOf(o); S.cpu.hand.reverse(); assert.equal(hashOf(obs(b, "cpu")), before, "手札の並びを変えても同じ");
});

test("allowlist の項目ごとの正例: その項目だけを変えると、観測のその場所が変わる", () => {
  const mutate = {
    "global.turn": (b) => { b.S.turn++; },
    "global.isMyTurn": (b) => { b.S.phase = b.S.phase === "相手の番" ? "自分の番" : "相手の番"; },
    "global.iAmFirst": (b) => { b.S.firstPlayer = b.S.firstPlayer === "you" ? "cpu" : "you"; },
    "global.setupComplete": (b) => { b.S.setupComplete = !b.S.setupComplete; },
    "global.matchPhase": (b) => { b.S.matchPhase = "tiebreak"; },
    "global.firstTurnAttackBan": (b) => { b.S.attackBanFor = "cpu"; },
    "global.stadium": (b) => { b.S.stadium = "ゼロの大空洞"; b.S.stadiumOwner = "you"; },
    "global.turnFlags": (b) => { b.S.turnActions = { ...(b.S.turnActions || {}), retreated: true }; },
    "global.itemBan": (b) => { b.S.catalogItemBan = { side: "cpu", stage: 0 }; },
    "global.damageMods": (b) => { b.S.__damageMods = [{ ownerKey: "you", ownAtSet: 2, filter: null, value: { amount: 30, target: "opponentActive" }, source: "スグリ" }]; },
    "global.mulligans": (b) => { b.S.setup.mulliganYou = (b.S.setup.mulliganYou || 0) + 1; },
    "self.hand": (b) => { b.S.cpu.hand.push(card("ボスの指令")); },
    "self.handCount": (b) => { b.S.cpu.hand.push(card("ボスの指令")); },
    "opp.handCount": (b) => { b.S.you.hand.push(b.S.you.deck.pop()); },
    "self.deckCount": (b) => { b.S.cpu.deck.pop(); },
    "opp.deckCount": (b) => { b.S.you.deck.pop(); },
    "self.prizeCount": (b) => { b.S.cpu.prizes.pop(); },
    "opp.prizeCount": (b) => { b.S.you.prizes.pop(); },
    "self.field": (b) => { b.S.cpu.active.dmg += 10; },
    "opp.field": (b) => { b.S.you.active.conditions = ["poisoned"]; },
    "self.trash": (b) => { b.S.cpu.trash.push(card("ボスの指令")); },
    "opp.trash": (b) => { b.S.you.trash.push(card("ボスの指令")); },
    "self.turnUsage": (b) => { b.S.cpu.supporterUsed = true; },
    "opp.turnUsage": (b) => { b.S.you.attachedTurn = true; },
    "self.events": (b) => { b.S.cpu.koNames = { at: 3, list: [{ name: "ドラメシヤ", cause: "attackDamage" }] }; },
    "opp.events": (b) => { b.S.you.supportersPlayed = { at: 2, list: ["アカマツ"] }; },
    "history": (b) => { b.S.moveHistory.push({ seq: 99, matchId: b.S.matchId, type: "playTrainer", player: "you", cardName: "ボスの指令", turn: b.S.turn }); },
    "tracker.selfDeck": (b) => { b.S.cpu.hand.push(b.S.cpu.deck.pop()); },
    "tracker.selfPrizes": (b) => { b.tracker.onSearch(b.win, "cpu"); },
    "tracker.deckTop": (b) => { const d = b.S.cpu.deck; b.tracker.onLookTop(b.win, "cpu", "cpu", [d[d.length - 1], d[d.length - 2]]); },
    "tracker.oppSeenMin": (b) => { b.S.you.trash.push(card("ボスの指令")); },
    "tracker.oppKnownHand": (b) => { b.tracker.onPublicLog(b.win, "自分 シアノ：ラティアスex を公開した"); b.S.you.hand.push({ name: "ラティアスex", kind: "pokemon" }); },
    "tracker.oppRevealedHands": (b) => { b.tracker.onPublicLog(b.win, "準備 マリガン（自分）：手札を公開する：基本草エネルギー、ボスの指令"); },
    "tracker.lastAttacks": (b) => { b.S.moveHistory.push({ seq: 98, matchId: b.S.matchId, type: "attack", player: "you", cardName: "メガガルーラex", attackName: "ジャストインパクト", turn: b.S.turn }); },
    "decision": null, // 下で、判断の文脈（selectedSoFar・repeatIndex）で確かめる
    "opponentDeckList": null, // 下で、観測の条件で確かめる
  };
  assert.deepEqual(Object.keys(mutate).sort(), Object.keys(ALLOWLIST).sort(), "allowlist の項目すべてに正例がある");
  for (const [key, f] of Object.entries(mutate)) {
    if (!f) continue;
    const b = board(3903);
    const o0 = obs(b);
    f(b); b.tracker.update(b.win);
    const o1 = obs(b);
    assert.notDeepEqual(at(o1, key), at(o0, key), "変わるべき: " + key);
  }
  const b = board(3903);
  assert.notDeepEqual(obs(b, "cpu", { kind: "search", selectedSoFar: ["deck.me:x"] }).decision, obs(b, "cpu", { kind: "search", selectedSoFar: [] }).decision, "decision: selectedSoFar");
  assert.notDeepEqual(obs(b, "cpu", { kind: "choosePokemon", repeatIndex: 2 }).decision, obs(b, "cpu", { kind: "choosePokemon", repeatIndex: 1 }).decision, "decision: repeatIndex");
  assert.notDeepEqual(obs(b, "cpu", { kind: "action" }, { mode: "opponentKnown", oppDeckList: B.cards }).opponentDeckList, obs(b, "cpu").opponentDeckList, "opponentDeckList: 条件");
});

test("準備で裏向きの相手のポケモンは数だけ。自分のポケモンは中身", () => {
  const b = board(3904);
  b.S.setupComplete = false;
  const o = obs(b, "cpu");
  assert.deepEqual(o.opp.field.active, { hidden: true });
  assert.equal(o.self.field.active.name, b.S.cpu.active.name);
});

// ---------- トラッカーのシナリオ ----------

test("トラッカー: サーチで山札全体を見るとサイドの中身が確定し、山札の中身も確定する。サイドを取ると、取ったカードが引かれる（軸12）", () => {
  const b = board(3905);
  const S = b.S;
  assert.equal(obs(b).tracker.selfPrizes, null);
  assert.equal(obs(b).tracker.selfDeck.source, "bound");
  b.tracker.onSearch(b.win, "cpu");
  const t = obs(b).tracker;
  assert.equal(t.selfPrizes.source, "derived");
  assert.deepEqual(checkTracker(b.win, b.tracker, "cpu"), []);
  assert.equal(t.selfDeck.source, "derived");
  assert.equal(t.selfDeck.cards.reduce((a, c) => a + c.min, 0), S.cpu.deck.length);
  // サイドを1枚取る（手札に入る）
  const taken = S.cpu.prizes.pop(); S.cpu.hand.push(taken); b.tracker.update(b.win);
  const t2 = obs(b).tracker;
  assert.equal(t2.selfPrizes.cards.reduce((a, c) => a + c.count, 0), S.cpu.prizes.length, "取ったカードが記憶から引かれた");
  assert.deepEqual(checkTracker(b.win, b.tracker, "cpu"), []);
  // 見えない出入り（山札の札がサイドに入った）で失効する
  S.cpu.prizes.push(S.cpu.deck.pop()); b.tracker.update(b.win);
  assert.equal(obs(b).tracker.selfPrizes, null, "サイドに見えない札が入ったら失効");
});

test("トラッカー: 2枚組のスタジアムは2枚とも公開の場所として数え、サーチでサイドが確定する。観測にも2枚目が入る", () => {
  const b = board(3911);
  const S = b.S, d = S.cpu.deck;
  const c1 = d.splice(0, 1)[0], c2 = d.splice(0, 1)[0];
  S.stadium = c1.name; S.stadiumPartner = c2.name; S.stadiumOwner = "cpu";
  b.tracker.update(b.win);
  b.tracker.onSearch(b.win, "cpu");
  assert.ok(obs(b).tracker.selfPrizes, "2枚目も数えるので、サイドが確定する");
  assert.deepEqual(checkTracker(b.win, b.tracker, "cpu"), []);
  assert.equal(obs(b).global.stadium.partner, c2.name);
});

test("トラッカー: 山札の上を見た記憶は、上から引くと減り、シャッフルで消え（軸10）、途中の出入りで消える", () => {
  const b = board(3906);
  const S = b.S, d = S.cpu.deck;
  const top = [d[d.length - 1], d[d.length - 2], d[d.length - 3]];
  b.tracker.onLookTop(b.win, "cpu", "cpu", top);
  assert.deepEqual(obs(b).tracker.deckTop.self.names, top.map((c) => c.name));
  assert.equal(obs(b, "you").tracker.deckTop.opp, null, "相手は見ていない");
  S.cpu.hand.push(d.pop()); b.tracker.update(b.win); // 1枚引く
  assert.deepEqual(obs(b).tracker.deckTop.self.names, top.slice(1).map((c) => c.name));
  assert.deepEqual(checkTracker(b.win, b.tracker, "cpu"), []);
  b.win.shuffle(d); // シャッフル
  assert.equal(obs(b).tracker.deckTop.self, null, "シャッフルで消える");
  const t2 = [d[d.length - 1], d[d.length - 2]];
  b.tracker.onLookTop(b.win, "cpu", "cpu", t2);
  d.push(S.cpu.hand.pop()); b.tracker.update(b.win); // 上に何かが置かれた（記憶と合わない）
  assert.equal(obs(b).tracker.deckTop.self, null, "上の並びが変わったら消える");
});

test("トラッカー: 見るだけで選べる物が無い効果（ポケギア3.0 でサポートが無い）でも、山札の上を見た事実が入る（B1 レビュー第5節）", () => {
  const b = board(3907);
  const S = b.S;
  S.cpu.deck = S.cpu.deck.filter((c) => !["リーリエの決心", "ボスの指令", "アカマツ", "メイのはげまし"].includes(c.name));
  const seen = [];
  const ol = b.tracker.onLookTop.bind(b.tracker);
  b.tracker.onLookTop = (win, viewer, owner, cards) => { seen.push({ viewer, owner, n: cards.length }); return ol(win, viewer, owner, cards); };
  b.win.applyTrainer("ポケギア3.0", "cpu");
  assert.deepEqual(seen, [{ viewer: "cpu", owner: "cpu", n: 7 }]);
  assert.equal(obs(b).tracker.deckTop.self, null, "見た後に山札を切ったので、並びの記憶は消えている");
});

test("トラッカー: 相手が公開して手札に加えたカードは、公開の場所へ出ると減り、手札が見えない場所へ行くと消える（軸11）", () => {
  const b = board(3908);
  const S = b.S;
  b.tracker.onPublicLog(b.win, "自分 シアノ：ラティアスex・コライドンex を公開した");
  S.you.hand.push(poke("ラティアスex"), poke("コライドンex")); b.tracker.update(b.win);
  S.you.hand.push(S.you.deck.pop()); b.tracker.update(b.win); // 引いても記憶は残る
  assert.deepEqual(obs(b).tracker.oppKnownHand.cards, [{ name: "コライドンex", count: 1 }, { name: "ラティアスex", count: 1 }].sort((a, c) => (a.name < c.name ? -1 : 1)));
  assert.deepEqual(checkTracker(b.win, b.tracker, "cpu"), []);
  // ラティアスex をベンチに出す（公開の場所へ）
  const li = S.you.hand.findIndex((c) => c.name === "ラティアスex");
  S.you.hand.splice(li, 1); S.you.bench.push(b.win.mkPoke("ラティアスex", 1)); b.tracker.update(b.win);
  assert.deepEqual(obs(b).tracker.oppKnownHand.cards, [{ name: "コライドンex", count: 1 }]);
  // 手札を山札へ戻す（見えない場所へ）
  S.you.deck.push(...S.you.hand.splice(0)); b.tracker.update(b.win);
  assert.deepEqual(obs(b).tracker.oppKnownHand.cards, []);
  assert.ok(obs(b).tracker.oppSeenMin.cards.some((c) => c.name === "コライドンex"), "見た枚数の下限は残る");
});

test("トラッカー: 自分のカードの公開は、後で相手が同じ名前のカードを引いても、相手の手札の記憶にならない（B7 で直した）", () => {
  const b = board(3912);
  const S = b.S;
  // cpu が自分のカードを公開して手札に加える
  b.tracker.onPublicLog(b.win, "相手 ボスの指令 を公開した");
  S.cpu.hand.push(card("ボスの指令")); b.tracker.update(b.win);
  for (let i = 0; i < 4; i++) { S.cpu.hand.push(S.cpu.deck.pop()); b.tracker.update(b.win); } // 何度か出入りがある
  // you（相手）がボスの指令を引く（見えない）
  S.you.hand.push(card("ボスの指令")); b.tracker.update(b.win);
  assert.deepEqual(obs(b, "cpu").tracker.oppKnownHand.cards, [], "引いたカードは知らない");
});

test("トラッカー: 山札の上から見て公開して手札に加えた（ポケギア3.0 など）カードは、相手の手札の記憶に入る", () => {
  const b = board(3913);
  const S = b.S;
  const before = S.you.hand.length;
  b.win.applyTrainer("ポケギア3.0", "you");
  b.tracker.update(b.win);
  const added = S.you.hand.slice(before).map((c) => c.name);
  assert.equal(added.length, 1, JSON.stringify(b.win.logLines.slice(-3).map((l) => l.text)));
  assert.deepEqual(obs(b, "cpu").tracker.oppKnownHand.cards, [{ name: added[0], count: 1 }]);
  assert.deepEqual(obs(b, "you").tracker.oppKnownHand.cards, [], "自分の公開は自分の側の記憶にならない");
});

test("トラッカー: マリガンで公開された相手の手札は、過去に公開された事実として残り、相手のデッキの下限に入る", () => {
  const b = board(3909);
  b.tracker.onPublicLog(b.win, "準備 マリガン（自分）：手札を公開する：基本草エネルギー、基本草エネルギー、ボスの指令");
  const t = obs(b).tracker;
  assert.equal(t.oppRevealedHands.length, 1);
  assert.equal(t.oppRevealedHands[0].source, "past");
  assert.ok(t.oppSeenMin.cards.some((c) => c.name === "基本草エネルギー" && c.count >= 2));
  assert.equal(obs(b, "you").tracker.oppRevealedHands.length, 0, "自分の手札の公開は、相手の側の記憶");
});

test("トラッカー: 使った特性・サポート・手貼り・にげる・直前のワザ、継続する効果、禁止は、観測の番の情報に入る", () => {
  const b = board(3910);
  const S = b.S;
  S.cpu.supporterUsed = true; S.cpu.attachedTurn = true; S.turnActions = { retreated: true, attacked: false, drawn: true };
  S.cpu.__abilityNameUsed = { "さかてにとる": 3 };
  S.cpu.active.atkBannedNext = true; S.cpu.active.noRetreat = true; S.cpu.active.noRetreatSource = "わしづかみ";
  S.cpu.active.__damageReductions = [{ name: S.cpu.active.name, ownerKey: "cpu", duration: "untilEndOfOpponentTurn", amount: 30, ownAtSet: 3, oppAtSet: 2, source: "プロテクトチャージ" }];
  S.moveHistory.push({ seq: 97, matchId: S.matchId, type: "attack", player: "you", cardName: "メガガルーラex", attackName: "ジャストインパクト", turn: 4 });
  const o = obs(b, "cpu");
  assert.deepEqual([o.self.turnUsage.supporterUsed, o.self.turnUsage.energyAttached, o.global.turnFlags.retreated], [true, true, true]);
  assert.deepEqual(o.self.turnUsage.abilitiesUsedAt, { "さかてにとる": 3 });
  assert.equal(o.self.field.active.attackBannedNext, true);
  assert.equal(o.self.field.active.noRetreatSource, "わしづかみ");
  assert.deepEqual(o.self.field.active.damageReductions, [{ source: "プロテクトチャージ", amount: 30, duration: "untilEndOfOpponentTurn", setOwnTurn: 3, setOppTurn: 2 }]);
  assert.deepEqual(o.tracker.lastAttacks.opp, { source: "past", turnAgo: 1, pokemon: "メガガルーラex", attack: "ジャストインパクト" });
});

// ---------- 判断環境 ----------

test("判断環境: 外に出す判断にはすべて観測が付き（C3）、観測のハッシュと候補のハッシュが記録に残る。観測を作っても試合は変わらない（C1）", () => {
  const e = env();
  for (const seed of [9630, 9631]) {
    const job = mkMain(seed, "you", "you");
    e.start(job);
    let d = e.advanceUntilDecision(), n = 0;
    const byKind = {};
    while (!d.terminal) {
      n++;
      const kk = d.kind + (d.subtype ? ":" + d.subtype : "");
      if (d.selectedSoFar.length === 0) byKind[kk] = (byKind[kk] || 0) + 1;
      assert.ok(d.observation && d.observationHash && d.candidatesHash, "観測とハッシュ");
      assert.equal(d.observationHash, hashOf(d.observation));
      assert.equal(d.observationMode, "opponentUnknown");
      assert.deepEqual(d.observation.decision.selectedSoFar, d.selectedSoFar);
      d = e.submit(d.decisionId, d.teacherPick).next;
    }
    assert.equal(d.result.out.logHash, playMatch({ ...job, loaded }).logHash, "観測を作っても同じ試合");
    assert.deepEqual(d.result.obs.observed, byKind, "種別ごとに、外に出した判断と観測を付けた判断が同じ数");
    assert.ok(e.records.every((r) => r.observationHash && r.candidatesHash));
    assert.equal(e.substitutions, 0);
  }
});

test("判断環境: 相手デッキ既知の条件では、相手のデッキリストが観測に入り、条件が記録に残る", () => {
  const e = env();
  e.start({ ...mkMain(9632, "you", "you"), observationMode: "opponentKnown" });
  const d = e.advanceUntilDecision();
  assert.equal(d.observationMode, "opponentKnown");
  assert.ok(d.observation.opponentDeckList.cards.length > 0);
  e.abort();
});

test("C4: 拒否しても、状態の指紋も観測も変わらない", () => {
  const e = env();
  e.start(mkMain(9633, "you", "you"));
  let d = e.advanceUntilDecision();
  for (let i = 0; i < 12 && !d.terminal; i++) d = e.submit(d.decisionId, d.teacherPick).next;
  const fp0 = e.stateFingerprint(), oh = d.observationHash;
  for (const [id, pick, code] of [["stale:1:x", d.candidates[0].candidateId, "staleDecision"], [d.decisionId, "no-such", "unknownCandidate"]]) {
    const r = e.submit(id, pick); assert.equal(r.code, code); assert.deepEqual(e.stateFingerprint(), fp0);
    assert.equal(e.advanceUntilDecision().observationHash, oh);
  }
  e.abort();
});

// ---------- C7: 状態の組と正例 ----------

test("C7: 非公開の部分だけを変えても観測・候補・教師の選択が変わらない。公開の部分を変えると観測が変わる。トラッカーは本当の盤面と矛盾しない", () => {
  const r = samplePairs({ root: ROOT, loaded, seeds: [9640], perGame: 25 });
  assert.equal(r.restoredSame, true);
  assert.deepEqual(r.trackerBad, []);
  assert.ok(r.points >= 20 && r.trackerChecks > 100);
  for (const [k, a] of Object.entries(r.axes)) { assert.ok(a.n > 0, k); assert.equal(a.obsDiffer + a.idsDiffer + a.teacherDiffer, 0, k + " " + JSON.stringify(a)); }
  for (const [k, p] of Object.entries(r.positives)) assert.equal(p.changed, p.n, "正例: " + k);
  for (const k of ["1 相手の手札", "2 山札の並び", "4 相手のサイド", "5 手札の並び（13 教師の同点）", "6 未来の乱数", "9 相手のデッキの非公開の中身", "14 分析ログと prizeInfo"]) assert.ok(r.axes[k], k);
});
