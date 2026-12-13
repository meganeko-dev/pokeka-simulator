// G-L08 サイド落ち確認（docs/cpu-prize-check-gatea-review-2026-12-14.md、作業ログ第20節）。
// 記憶はサーチで山札全体を見た時点でだけ作り、判断は記憶だけを読む（実物のサイドは読まない）。
// ゲートAの条件: 隠れた情報のテスト2つ、例A・Bの盤面で判断が変わるテスト、枚数が合わないときと先読みの中では記憶しない。
// シードは動作確認用の範囲（11〜9,999）だけを使う。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { WRAPPERS } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed } from "../../tools/selfplay/setup.mjs";
import { resolvePolicy } from "../../tools/selfplay/policy.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const deck = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const DRAPA = deck("dragapult-fire-v1");
const BOX = deck("basicbox-v3");

function board(policyYou = null, seed = 3300) {
  const { win, ctrl } = createEngine(loaded);
  installSetupHelpers(win);
  runIn(win, WRAPPERS);
  win.__spDecks = {
    __you: { id: "__you", name: DRAPA.name, versions: [{ ver: 1, cards: DRAPA.cards }] },
    __cpu: { id: "__cpu", name: BOX.name, versions: [{ ver: 1, cards: BOX.cards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  setNewGameSeed(ctrl, seed);
  win.newGame();
  runSetup(win, ctrl, "you");
  const base = JSON.parse(runIn(win, "JSON.stringify(CPU_POLICY_BASELINE)"));
  if (policyYou) {
    const p = resolvePolicy(policyYou, base, { deck: "dragapult-fire-v1", vsDeck: "basicbox-v3" }).resolved;
    runIn(win, "window.CPU_POLICIES={you:" + JSON.stringify(p) + "};");
  }
  const S = win.S;
  S.phase = "自分の番"; S.turn = 4; S.you.ownTurns = 2; S.cpu.ownTurns = 2; S.attackBanFor = null;
  for (const k of ["you", "cpu"]) { S[k].supporterUsed = false; S[k].attachedTurn = false; }
  const drain = () => { for (let i = 0; i < 500 && ctrl.queue.length; i++) { const q = ctrl.queue; ctrl.queue = []; q.forEach((f) => f()); } };
  return { win, ctrl, S, drain };
}

// 自分（you）の60枚を、指定どおりに並べ直す。リストの枚数は保つ（記憶の枚数の確認が通る）。
// spec: {active, bench:[…], hand:[…], prizes:[6枚], deckFirst:[…]}。残りは山札。トラッシュは空。
const REBUILD = `
window.__rebuild=function(spec){
  var sd=S.you, kinds={}, all=[];
  [].concat(sd.hand, sd.deck, sd.prizes, sd.trash).forEach(function(c){ kinds[c.name]=c.kind; });
  [sd.active].concat(sd.bench).forEach(function(p){ if(p){ kinds[p.name]='pokemon'; } });
  var list=S.prizeInfo.you.list; for(var n in list)for(var i=0;i<list[n];i++)all.push(n);
  function take(n){ var i=all.indexOf(n); if(i<0)throw new Error('リストに足りない: '+n); all.splice(i,1); return {name:n, kind:kinds[n]||(PK[n]?'pokemon':'trainer')}; }
  sd.active=mkPoke(take(spec.active).name,1);
  sd.bench=(spec.bench||[]).map(function(n){ return mkPoke(take(n).name,1); });
  sd.hand=(spec.hand||[]).map(take);
  sd.prizes=spec.prizes.map(take);
  var first=(spec.deckFirst||[]).map(take);
  sd.trash=[];
  sd.deck=all.map(function(n){ return {name:n, kind:kinds[n]||(PK[n]?'pokemon':'trainer')}; }).concat(first);
  S.prizeInfo.you.memo=null;
};`;
const FILL = ["基本炎エネルギー", "基本超エネルギー", "基本悪エネルギー", "クラッシュハンマー", "夜のタンカ", "ボスの指令"];

test("G-L08: 既定は使わない。リストは自分の60枚。記憶はサーチで山札全体を見たときだけ、枚数が合うときだけ作る", () => {
  const b = board();
  const base = JSON.parse(runIn(b.win, "JSON.stringify(CPU_POLICY_BASELINE.prizeCheck)"));
  assert.deepEqual(base, { use: false, lastCopyBonus: 60, deadBasicPenalty: 80 });
  const listTotal = JSON.parse(runIn(b.win, "JSON.stringify(Object.values(S.prizeInfo.you.list).reduce(function(a,b){return a+b},0))"));
  assert.equal(listTotal, 60);
  assert.equal(runIn(b.win, "S.prizeInfo.you.memo"), null, "準備の後はまだ記憶が無い");
  // 山札全体を見る（サーチの時点に相当）→ サイドの中身が確定する
  runIn(b.win, "cpuNotePrizeMemo(S,'you')");
  const memo = JSON.parse(runIn(b.win, "JSON.stringify(S.prizeInfo.you.memo)"));
  const actual = JSON.parse(runIn(b.win, "JSON.stringify(S.you.prizes.map(function(c){return c.name}).sort())"));
  const fromMemo = Object.entries(memo.names).flatMap(([n, k]) => Array(k).fill(n)).sort();
  assert.deepEqual(fromMemo, actual, "記憶はサイドの名前の多重集合と一致する");
  // 枚数が合わないとき（どこにも属さないカードがある）は記憶しない
  runIn(b.win, "S.prizeInfo.you.memo=null; window.__lost=S.you.deck.pop(); cpuNotePrizeMemo(S,'you');");
  assert.equal(runIn(b.win, "S.prizeInfo.you.memo"), null);
  runIn(b.win, "S.you.deck.push(window.__lost);");
  // 先読みの中（matchId lookahead）では記憶しない
  runIn(b.win, "var __mid=S.matchId; S.matchId='lookahead'; cpuNotePrizeMemo(S,'you'); S.matchId=__mid;");
  assert.equal(runIn(b.win, "S.prizeInfo.you.memo"), null);
  // ビューには自分の分だけ写る
  const v = JSON.parse(runIn(b.win, "cpuNotePrizeMemo(S,'you'); JSON.stringify([Object.keys(projectView(S,'you').prizeInfo), Object.keys(projectView(S,'cpu').prizeInfo)])"));
  assert.deepEqual(v, [["you"], ["cpu"]]);
});

test("G-L08: サイドを取ったら、取ったカードを記憶から引く（破棄しない）。記憶に無いカードなら捨てる", () => {
  const b = board();
  runIn(b.win, "cpuNotePrizeMemo(S,'you')");
  const before = JSON.parse(runIn(b.win, "JSON.stringify(S.prizeInfo.you.memo)"));
  const took = JSON.parse(runIn(b.win, "JSON.stringify(takePrizesAtPositions('you',[0]).map(function(c){return c.name}))"));
  const after = JSON.parse(runIn(b.win, "JSON.stringify(S.prizeInfo.you.memo)"));
  assert.equal(after.n, before.n - 1);
  assert.equal(after.names[took[0]] || 0, before.names[took[0]] - 1);
  // 記憶が誤っていた（取ったカードが記憶に無い）なら捨てる
  runIn(b.win, "S.prizeInfo.you.memo.names={}; S.prizeInfo.you.memo.n=S.you.prizes.length; takePrizesAtPositions('you',[0]);");
  assert.equal(runIn(b.win, "S.prizeInfo.you.memo"), null);
});

test("G-L08 例A: 山札に残る最後の1枚（ほかの写しがサイド）を、ハイパーボールで優先して取る", () => {
  const spec = {
    active: "ドラメシヤ", bench: ["ドラメシヤ", "スボミー", "スボミー", "マシマシラ", "マシマシラ"],
    hand: ["ハイパーボール", "基本炎エネルギー", "基本炎エネルギー"],
    prizes: ["ドラパルトex", "ドラパルトex", "基本超エネルギー", "基本超エネルギー", "基本悪エネルギー", "夜のタンカ"],
  };
  const pick = (policy) => {
    const b = board(policy);
    runIn(b.win, REBUILD);
    runIn(b.win, "__rebuild(" + JSON.stringify(spec) + ");");
    const h0 = JSON.parse(runIn(b.win, "JSON.stringify(S.you.hand.map(function(c){return c.name}))"));
    // 使ったハイパーボールは、効果の前にトラッシュへ移る（本体の流れと同じ。移さないと枚数が合わず、記憶は作られない）
    runIn(b.win, "__autoTrainerSide='you'; S.you.trash.push(S.you.hand.splice(0,1)[0]); applyTrainer('ハイパーボール','you'); __autoTrainerSide=null;");
    b.drain();
    const h1 = JSON.parse(runIn(b.win, "JSON.stringify(S.you.hand.map(function(c){return c.name}))"));
    const st = JSON.parse(runIn(b.win, "JSON.stringify(S.prizeInfo.you.stats)"));
    return { got: h1.filter((n) => !h0.includes(n) || n === "ドロンチ" || n === "ドラパルトex"), st };
  };
  const c = pick(null), t = pick("prize-check-drapa");
  assert.deepEqual(c.got, ["ドロンチ"], "既定: 進化元が場にいるドロンチ（90）を取る");
  assert.deepEqual(t.got, ["ドラパルトex"], "処置: 山札の最後の1枚のドラパルトex（40＋20＋60）を取る");
  assert.deepEqual(c.st, { applied: 0, changed: 0 });
  assert.deepEqual(t.st, { applied: 1, changed: 1 });
});

test("G-L08 例B: 進化先（ドロンチ）がすべてサイドのドラメシヤは、なかよしポフィンでも、ベンチに出す順でも後回し", () => {
  const spec = {
    active: "マシマシラ", bench: [],
    hand: ["ドラメシヤ", "モモワロウ"],
    prizes: ["ドロンチ", "ドロンチ", "ドロンチ", "ドロンチ", "基本超エネルギー", "夜のタンカ"],
  };
  const run = (policy) => {
    const b = board(policy);
    runIn(b.win, REBUILD);
    runIn(b.win, "__rebuild(" + JSON.stringify(spec) + ");");
    // ベンチに出す順（記憶はサーチで作られたものとして、先に山札全体を見る）
    runIn(b.win, "cpuNotePrizeMemo(S,'you');");
    const v = "projectView(S,'you')";
    const m = JSON.parse(runIn(b.win, `JSON.stringify(CPU_PHASES.playBasic({view:${v},legal:legalMoves(${v},'you'),playerKey:'you',side:${v}.you,pol:cpuPolicyFor('you'),ofType:function(t){return legalMoves(${v},'you').filter(function(m){return m.legal&&m.type===t})}}))`));
    // なかよしポフィン（ベンチに2匹）
    runIn(b.win, "__autoTrainerSide='you'; applyTrainer('なかよしポフィン','you'); __autoTrainerSide=null;");
    b.drain();
    const bench = JSON.parse(runIn(b.win, "JSON.stringify(S.you.bench.map(function(p){return p.name}))"));
    return { first: m && m.cardName, bench };
  };
  const c = run(null), t = run("prize-check-drapa");
  assert.equal(c.first, "ドラメシヤ", "既定: 進化元の加点でドラメシヤから出す");
  assert.equal(t.first, "モモワロウ", "処置: 進化先がすべてサイドのドラメシヤは後回し");
  assert.deepEqual(c.bench, ["ドラメシヤ", "ドラメシヤ"]);
  assert.deepEqual(t.bench, ["スボミー", "スボミー"]);
});

// ---------- 隠れた情報（ゲートAの条件） ----------
function decideAll(b) {
  return runIn(b.win, `(function(){var v=projectView(S,'you');var m=cpuChooseAction(v,legalMoves(v,'you'),'you',{});
    /* ベンチ（ビュー）とサーチ（実際の状態。サーチ中は山札が見えているので枚数1として聞く）の両方の項 */
    var adj=Object.keys(S.prizeInfo.you.list).map(function(n){return n+':'+cpuPrizeAdj(v,'you',n,'bench')+'/'+cpuPrizeAdj(S,'you',n,'search',1)}).join(',');
    return (m?cpuMoveSig(m):'none')+'|'+adj;})()`);
}
const SWAP_OWN = `(function(){ var sd=S.you; var pool=sd.deck.concat(sd.prizes).reverse(); sd.prizes=pool.slice(0,sd.prizes.length); sd.deck=pool.slice(sd.prizes.length); })()`;

test("隠れた情報: 記憶ができた後に、実物のサイドと山札の中身を入れ替えても、判断は同じ（記憶だけを読む）", () => {
  for (const seed of [3301, 3302, 3303]) {
    const b = board("prize-check-drapa", seed);
    runIn(b.win, "cpuNotePrizeMemo(S,'you')");
    assert.ok(JSON.parse(runIn(b.win, "JSON.stringify(!!S.prizeInfo.you.memo)")), "前提: 記憶がある");
    const rng0 = runIn(b.win, "_rngState");
    const a = decideAll(b);
    runIn(b.win, "_rngState=" + JSON.stringify(rng0) + ";" + SWAP_OWN);
    const before = JSON.parse(runIn(b.win, "JSON.stringify(S.you.prizes.map(function(c){return c.name}).sort())"));
    const bb = decideAll(b);
    assert.equal(bb, a, "seed " + seed);
    assert.ok(before.length === 6);
  }
});

test("隠れた情報: 記憶が無いときは、自分のサイドの中身を変えても、判断は同じ（項は付かない）", () => {
  for (const seed of [3304, 3305, 3306]) {
    const b = board("prize-check-drapa", seed);
    assert.equal(runIn(b.win, "S.prizeInfo.you.memo"), null);
    const rng0 = runIn(b.win, "_rngState");
    const a = decideAll(b);
    runIn(b.win, "_rngState=" + JSON.stringify(rng0) + ";" + SWAP_OWN);
    assert.equal(decideAll(b), a, "seed " + seed);
    assert.ok(!/[:/]-?[1-9]/.test(a.split("|")[1]), "記憶が無ければ項は0");
  }
});
