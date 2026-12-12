// 画面なし自己対戦CLI（tools/selfplay）の不変条件テスト。
// シードは動作確認用の範囲（11〜9,999）だけを使う（docs/experiments/ledger.md）。
// 設計: docs/selfplay-cli-design-2026-12-13.md 第10節・第15節
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { playMatch, WRAPPERS } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed, tiebreakSeed, engineSeedOf } from "../../tools/selfplay/setup.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const deck = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const DRAPA = deck("dragapult-fire-v1");
const BOX = deck("basicbox-v3");

function match(seed, extra = {}) {
  return playMatch({
    loaded, seed, matchId: "t" + seed, decks: { you: DRAPA, cpu: BOX },
    lookahead: { you: true, cpu: true }, traceTurns: true, ...extra,
  });
}

// テストで盤面を直接作るための実行環境（準備まで済ませる）
function setupEngine(seed, first, decks = { you: DRAPA, cpu: BOX }) {
  const { win, ctrl } = createEngine(loaded);
  installSetupHelpers(win);
  runIn(win, WRAPPERS);
  win.__spDecks = {
    __you: { id: "__you", name: decks.you.name, versions: [{ ver: 1, cards: decks.you.cards }] },
    __cpu: { id: "__cpu", name: decks.cpu.name, versions: [{ ver: 1, cards: decks.cpu.cards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  setNewGameSeed(ctrl, seed);
  win.newGame();
  const setup = runSetup(win, ctrl, first);
  return { win, ctrl, setup };
}

// 何試合か回して、番ごとの記録を集める（両デッキ・両担当側・両先攻を含める）
const SAMPLE = [];
for (let i = 0; i < 8; i++) {
  const swap = i % 2 === 1;
  SAMPLE.push(match(1100 + i, swap ? { decks: { you: BOX, cpu: DRAPA }, first: i % 4 < 2 ? "you" : "cpu" } : { first: i % 4 < 2 ? "cpu" : "you" }));
}
const TURNS = SAMPLE.flatMap((r) => r.turnTrace);

test("10試合が完走し、すべて終わり方が記録される", () => {
  const rs = [...SAMPLE, match(1200), match(1201)];
  for (const r of rs) {
    assert.equal(r.status, "ok", JSON.stringify(r.failure));
    assert.ok(["prizes", "noPokemon", "deckOut", "tiebreakPrizes", "draw"].includes(r.primary), r.primary);
    assert.ok(r.reasons.length >= 1);
  }
});

test("自動操作の番では、ポケモンチェックがちょうど1回（試合が終わった番を除く）", () => {
  const seen = new Set();
  for (const t of TURNS) {
    if (t.over) continue;
    assert.equal(t.checkups, 1, JSON.stringify(t));
    seen.add(t.side + ":" + (t.attacked ? "attack" : "noattack"));
  }
  // you 側・cpu 側 × ワザを使う・使わない の4通りがすべて現れていること
  for (const k of ["you:attack", "you:noattack", "cpu:attack", "cpu:noattack"]) assert.ok(seen.has(k), "現れなかった: " + k);
});

test("ターン開始ドローは各番に1回（先攻 you の1ターン目は準備の中で1回）", () => {
  for (const t of TURNS) {
    const expected = t.firstTurn && t.side === "you" ? 0 : 1;
    // 番の始めに山札がなく負けた番（試合が終わった番）は、ドローが0回になる
    if (t.over) assert.ok(t.startDraws <= expected, JSON.stringify(t));
    else assert.equal(t.startDraws, expected, JSON.stringify(t));
  }
  const { win } = setupEngine(1300, "you");
  const draws = win.logLines.filter((l) => /ドロー（ターン開始）/.test(l.text)).length;
  assert.equal(draws, 1, "先攻 you は準備の最後に1枚引く");
});

test("ownTurns と S.turn が本番と同じ規則で進む", () => {
  for (const t of TURNS) {
    const other = t.side === "you" ? "cpu" : "you";
    if (t.firstTurn) assert.equal(t.ownBefore[t.side], 1, "先攻の ownTurns は準備で1");
    assert.equal(t.ownAfter[t.side], t.ownBefore[t.side] + (t.firstTurn ? 0 : 1), JSON.stringify(t));
    assert.equal(t.ownAfter[other], t.ownBefore[other], JSON.stringify(t));
    assert.equal(t.turnAfter, t.turnBefore + (t.side === "cpu" && !t.firstTurn ? 1 : 0), JSON.stringify(t));
  }
});

test("準備の直後、サイドは両者6枚、手札の枚数が正しい", () => {
  for (let s = 0; s < 12; s++) {
    const first = s % 2 ? "you" : "cpu";
    const { win } = setupEngine(1400 + s, first);
    const texts = win.logLines.map((l) => l.text);
    for (const k of ["you", "cpu"]) {
      const sd = win.S[k];
      const who = k === "you" ? "自分" : "相手";
      assert.equal(sd.prizes.length, 6);
      const placed = 1 + sd.bench.length;
      const drawnAtStart = k === "you" && first === "you" ? 1 : 0;
      // マリガンの追加ドローのうち、その側が最後に引き直したあとに引いたものだけが手札に残る
      // （追加ドローのあとで自分もマリガンすると、引いたカードは山札に戻る）
      const lastRedraw = texts.lastIndexOf(`準備 マリガン引き直し完了（${who}）`);
      const extraKept = texts.filter((t, i) => i > lastRedraw && t.startsWith(`${who} ドロー（マリガン追加ドロー）`)).length;
      assert.equal(sd.hand.length, 7 + extraKept - placed + drawnAtStart, `${k} seed=${1400 + s}`);
      assert.equal(sd.hand.length + sd.deck.length + sd.prizes.length + placed, 60);
    }
  }
});

test("you 側の配置の規則（__spPlaceLikeCpu）は本番の cpuPlace と同じ結果になる", () => {
  for (let s = 0; s < 20; s++) {
    for (const decks of [{ you: DRAPA, cpu: BOX }, { you: BOX, cpu: DRAPA }]) {
      const { win, ctrl } = createEngine(loaded);
      installSetupHelpers(win);
      win.__spDecks = {
        __you: { id: "__you", name: "y", versions: [{ ver: 1, cards: decks.you.cards }] },
        __cpu: { id: "__cpu", name: "c", versions: [{ ver: 1, cards: decks.cpu.cards }] },
      };
      runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
      setNewGameSeed(ctrl, 1500 + s);
      win.newGame();
      win.S.autoSides = { you: true, cpu: true };
      win.doCoinFlip();
      win.chooseFirst("you");
      while (win.S.setup.step === "mulligan") {
        if (win.S.setup.mullStage === "cpu-extra") win.chooseCpuExtra(win.cpuExtraAllowance());
        else win.finishCpuMulligan();
      }
      const snap = JSON.stringify(win.S.cpu);
      win.cpuPlace();
      const viaCpuPlace = JSON.stringify({ a: win.S.cpu.active.name, b: win.S.cpu.bench.map((p) => p.name), h: win.S.cpu.hand.map((c) => c.name) });
      win.S.cpu = JSON.parse(snap);
      win.__spPlaceLikeCpu("cpu");
      const viaHelper = JSON.stringify({ a: win.S.cpu.active.name, b: win.S.cpu.bench.map((p) => p.name), h: win.S.cpu.hand.map((c) => c.name) });
      assert.equal(viaHelper, viaCpuPlace, `seed=${1500 + s}`);
    }
  }
});

test("人間が操作する you 側：ワザを使った番も、番を終えた番も、ポケモンチェックは1回", () => {
  const ENERGY = ["基本草エネルギー", "基本炎エネルギー", "基本水エネルギー", "基本雷エネルギー", "基本超エネルギー", "基本闘エネルギー", "基本悪エネルギー"];
  // 番を終える
  {
    const { win } = setupEngine(1600, "cpu");
    let cpuTurns = 0;
    win.cpuTurn = () => { cpuTurns++; };
    win.S.autoSides = { you: false, cpu: true };
    win.S.phase = "自分の番";
    const c0 = win.__spTrace.checkups;
    win.execEndTurn();
    assert.equal(win.__spTrace.checkups - c0, 1);
    assert.equal(cpuTurns, 1);
  }
  // ワザを使う（選択待ちが出ない場面を探す）
  let checked = 0;
  for (let s = 0; s < 30 && checked < 3; s++) {
    const { win, ctrl } = setupEngine(1700 + s, "cpu");
    const drain = () => { for (let i = 0; i < 500 && ctrl.queue.length; i++) { const q = ctrl.queue; ctrl.queue = []; q.forEach((f) => f()); } };
    let cpuTurns = 0;
    win.cpuTurn = () => { cpuTurns++; };
    const S = win.S;
    S.autoSides = { you: false, cpu: true };
    S.phase = "自分の番"; S.attackBanFor = null; S.you.ownTurns = 2;
    for (let r = 0; r < 4; r++) for (const n of ENERGY) S.you.active.energies.push(win.makeAttachedEnergy({ name: n, kind: "energy" }));
    S.cpu.active.hp = 99999;
    const view = win.projectView(S, "you");
    const atk = win.legalMoves(view, "you").find((m) => m.type === "attack" && m.legal);
    if (!atk) continue;
    const c0 = win.__spTrace.checkups;
    const r = win.applyMove(S, { type: "attack", player: "you", attackIndex: atk.attackIndex });
    drain(); // ワザの解決の一部はタイマーで進む
    if (!r.ok || S.pending || S.over) continue; // 効果の選択待ちが出る場面・試合が終わった場面は対象外
    assert.equal(win.__spTrace.checkups - c0, 1, `seed=${1700 + s}`);
    assert.equal(cpuTurns, 1, "人間の番の終わりに cpu の番が1回だけ始まる");
    checked++;
  }
  assert.ok(checked >= 1, "ワザを使える場面が見つからなかった");
});

test("同じシード・同じ条件なら、試合のログ全体が一致する", () => {
  const a = match(1800, { keepLog: true, traceTurns: false });
  const b = match(1800, { keepLog: true, traceTurns: false });
  assert.equal(a.status, "ok");
  assert.deepEqual(a.log, b.log);
  assert.equal(a.winner, b.winner);
});

test("上限を超えた試合は、理由付きの失敗として記録される", () => {
  const r1 = match(1900, { limits: { actionLimit: 5 } });
  assert.equal(r1.status, "failed");
  assert.equal(r1.failure.reason, "actionLimit");
  assert.ok(r1.failureLog.length > 0 && r1.failureBoard);
  const r2 = match(1900, { limits: { turnLimit: 2 } });
  assert.equal(r2.failure.reason, "turnLimit");
  const r3 = match(1900, { limits: { timerLimit: 50 } });
  assert.equal(r3.failure.reason, "timerLimit");
});

test("引き分けはタイブレークへ進み、2回で決着しなければ「引き分け」として記録する", () => {
  const forceDraw = (win, info) => {
    if (info.turnInSegment === 2) { win.S.you.prizes = []; win.S.cpu.prizes = []; win.evaluateWinLoss(); }
  };
  const once = match(2000, {
    beforeTurn: (win, info) => { if (info.segment === 0) forceDraw(win, info); },
  });
  assert.equal(once.status, "ok", JSON.stringify(once.failure));
  assert.equal(once.tiebreaks, 1);
  assert.equal(once.segments[1].matchPhase, "tiebreak");
  assert.equal(once.segments[1].seed, tiebreakSeed(2000, 1));
  assert.ok(once.winner === "you" || once.winner === "cpu");
  const always = match(2001, { beforeTurn: forceDraw });
  assert.equal(always.status, "ok", JSON.stringify(always.failure));
  assert.equal(always.tiebreaks, 2);
  assert.equal(always.winner, null);
  assert.equal(always.primary, "draw");
});

test("終わり方：成り立った条件をすべて記録し、主な理由を順位で決める", () => {
  const r = match(2100, {
    beforeTurn: (win, info) => {
      if (info.turnInSegment === 3) { win.S.you.prizes = []; win.S.cpu.active = null; win.S.cpu.bench = []; win.evaluateWinLoss(); }
    },
  });
  assert.equal(r.winner, "you");
  assert.deepEqual([...r.reasons].sort(), ["noPokemon", "prizes"]);
  assert.equal(r.primary, "prizes");
});

test("非公開情報（相手の手札・山札の順番・裏向きのサイド）だけを入れ替えても、CPUの1手の判断は変わらない", () => {
  let compared = 0;
  for (const r0 of [2200, 2201, 2202]) {
    for (const stopAt of [2, 4, 6]) {
      let captured = null;
      match(r0, {
        traceTurns: false,
        beforeTurn: (win, info) => {
          if (captured || info.turnInSegment !== stopAt) return;
          const k = info.side, o = k === "you" ? "cpu" : "you", S = win.S;
          const decide = () => {
            const view = win.projectView(S, k);
            const mv = win.cpuChooseAction(view, win.legalMoves(view, k), k, {});
            return mv ? win.cpuMoveSig(mv) : "none";
          };
          const rng0 = win._rngState;
          const snap = JSON.stringify({ you: S.you, cpu: S.cpu });
          const a = decide();
          win._rngState = rng0;
          // 相手の手札と山札の中身を入れ替え（枚数は保つ）、自分の山札の順番とサイドの中身も入れ替える
          const pool = S[o].hand.concat(S[o].deck);
          pool.reverse();
          S[o].hand = pool.slice(0, S[o].hand.length);
          S[o].deck = pool.slice(S[o].hand.length);
          const mine = S[k].deck.concat(S[k].prizes).reverse();
          S[k].prizes = mine.slice(0, S[k].prizes.length);
          S[k].deck = mine.slice(S[k].prizes.length);
          const b = decide();
          win._rngState = rng0;
          const back = JSON.parse(snap);
          S.you = back.you; S.cpu = back.cpu;
          captured = { a, b };
        },
      });
      if (captured) { assert.equal(captured.b, captured.a); compared++; }
    }
  }
  assert.ok(compared >= 5, "比べられた場面が少なすぎる: " + compared);
});

test("マイティチェンジは、使う前に実際の山札の中身を見ない（既知の非公開情報の漏れ）", { todo: "既知の漏れ（js/catalog-engine.js のマイティチェンジのCPU判断）。別の作業単位で直す" }, () => {
  const src = fs.readFileSync(path.join(ROOT, "js/catalog-engine.js"), "utf8");
  assert.ok(!/sd\.deck\.some\(function\(c\)\{return c\.name==='イルカマンex'\}\)/.test(src), "CPU判断が実際の山札を見ている");
});

test("連番の実験シードでも、エンジンの最初の乱数が試合をまたいで偏らない（担当側の偏りの原因の再発防止）", () => {
  // index.html の rng と同じ線形合同法の最初の値
  const first = (seed) => ((Math.imul(seed >>> 0, 1664525) + 1013904223) >>> 0) / 4294967296;
  for (const start of [10000, 20000, 500000]) {
    const raw = [], mixed = [];
    for (let s = start; s < start + 25; s++) { raw.push(first(s)); mixed.push(first(engineSeedOf(s))); }
    const span = (a) => Math.max(...a) - Math.min(...a);
    const buckets = new Set(mixed.map((v) => Math.floor(v * 10))).size;
    if (start === 10000) assert.ok(span(raw) < 0.02, "混ぜないと最初の乱数がほぼ同じ（前提の確認）");
    assert.ok(buckets >= 6, `混ぜたあとの最初の乱数が十分に散らばる（10区間中 ${buckets}）`);
  }
  for (let s = 11; s < 5000; s += 97) { const e = engineSeedOf(s); assert.ok(e >= 11 && e <= 900000010); }
});
