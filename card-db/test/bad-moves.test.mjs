// 悪い手の分類（WP2-DIAG-3、tools/ml/bad-moves.mjs）のテスト。ユーザーが実対戦で見つけた例と、数えてはいけない例。
// シードは動作確認用の範囲（11〜9,999）だけを使う（docs/experiments/ledger.md）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createEngine, loadSources, repoRoot, runIn } from "../../tools/selfplay/engine-host.mjs";
import { playMatch } from "../../tools/selfplay/match.mjs";
import { jobFactory, loadDeck } from "../../tools/decision-env/jobs.mjs";
import { attachBadMoveProbe, canPay, judgeAttach, judgeBench, judgeFront, judgeTool } from "../../tools/ml/bad-moves.mjs";

const ROOT = repoRoot(), loaded = loadSources(ROOT);
const E = (n) => ({ name: `基本${n}エネルギー`, kind: "energy" });
const T = (name) => ({ name, kind: "trainer" });
const P = (name) => ({ name, kind: "pokemon" });

/** 手で作った盤面。poke は "名前:超草" の形。返り値の view と S は別の写し */
function board({ self, opp, hand = [], deck = [], trash = [], prizes = [6, 6], stadium = null, own = {}, phase = "自分の番" }) {
  const { win } = createEngine(loaded);
  const poke = (t) => {
    const [name, es = "", tool] = t.split(":"), d = win.pk(name);
    return { name, hp: d.hp, maxhp: d.hp, dmg: 0, energies: [...es].map((e) => win.makeAttachedEnergy(E(e))), enteredTurn: 0, conditions: [], ...(tool ? { tool: { name: tool } } : {}) };
  };
  const side = (l, h, dk, tr, n) => ({ active: l[0] ? poke(l[0]) : null, bench: l.slice(1).map(poke), hand: h, deck: dk, prizes: Array.from({ length: n }, () => P("ニャースex")), trash: tr, attachedTurn: false, supporterUsed: false, stadiumUsed: false, ownTurns: 3 });
  const S = { matchId: "t", turn: 3, phase, over: false, setupComplete: true, firstPlayer: "you", attackBanFor: null, matchPhase: "main", stadium, pending: null, turnActions: {}, you: { ...side(self, hand, deck, trash, prizes[0]), ...own }, cpu: side(opp, [], [], [], prizes[1]) };
  runIn(win, "S=" + JSON.stringify(S) + ";");
  const view = win.projectView(win.S, "you");
  return { win, S: win.S, view, me: view.you, foe: view.cpu };
}
const deckOf = (win, id) => {
  const names = [], energy = {};
  for (const c of loadDeck(ROOT, id).cards) { const n = win.normalizeCardName(c.name); names.push(n); if (c.kind === "energy") energy[n] = (energy[n] || 0) + c.count; }
  return { names, energy };
};
const attach = (b, target, e, id) => { const d = deckOf(b.win, id); return judgeAttach(b.win, b.view, "you", target, e, d.names, d.energy); };

test("分類1: スボミーへの手貼りは無駄。ワザが使えるようになる手貼りと、進化先のある手貼りは別", () => {
  const b = board({ self: ["スボミー", "ドラパルトex:炎", "ドラメシヤ:超", "マシマシラ:超超"], opp: ["メガガルーラex"] });
  assert.equal(attach(b, b.me.active, "基本超エネルギー", "dragapult-fire-v2").c1, "main");
  assert.equal(attach(b, b.me.bench[0], "基本超エネルギー", "dragapult-fire-v2").c1, null, "ファントムダイブが使えるようになる");
  assert.equal(attach(b, b.me.bench[1], "基本炎エネルギー", "dragapult-fire-v2").c1, null, "かみつくが使えるようになる");
  assert.equal(attach(b, b.me.bench[2], "基本悪エネルギー", "dragapult-fire-v2").c1, "otherGain", "アドレナブレインが使えるようになる");
  const c = board({ self: ["ドラメシヤ:超炎", "ドラパルトex:悪"], opp: ["メガガルーラex"] });
  assert.equal(attach(c, c.me.active, "基本悪エネルギー", "dragapult-fire-v2").c1, "evoNoHelp");
  assert.equal(attach(c, c.me.bench[0], "基本炎エネルギー", "dragapult-fire-v2").c1, "progress", "ファントムダイブの不足は減る");
  const d = board({ self: ["オーガポン みどりのめんex:草草草", "リーリエのピッピex:超草"], opp: ["メガガルーラex"] });
  assert.equal(attach(d, d.me.active, "基本草エネルギー", "basicbox-v3").c1, "otherGain", "まんようしぐれのダメージが増える");
  assert.equal(attach(d, d.me.bench[0], "基本草エネルギー", "basicbox-v3").c1, "main");
});

test("分類1: 判定しても写しの盤面は元のまま（付けたエネルギーを外す）", () => {
  const b = board({ self: ["スボミー"], opp: ["メガガルーラex"] }), before = JSON.stringify(b.view);
  attach(b, b.me.active, "基本超エネルギー", "dragapult-fire-v2");
  assert.equal(JSON.stringify(b.view), before);
});

test("分類2: にげるコスト0のスボミーへのふうせんは効果なし。コスト1へのふうせん・マントは効果あり。くさりもちは条件待ち", () => {
  const b = board({ self: ["スボミー", "マシマシラ", "メガサメハダーex"], opp: ["メガガルーラex"] });
  const f = (p, t) => judgeTool(b.win, b.view, "you", p, t).c2;
  assert.equal(f(b.me.active, "ふうせん"), "main");
  assert.equal(f(b.me.bench[0], "ふうせん"), null);
  assert.equal(f(b.me.active, "ヒーローマント"), null);
  assert.equal(f(b.me.bench[1], "くさりもち"), "conditionNotMet");
  b.me.bench[1].conditions = b.win.JSON.parse('["poisoned"]');
  assert.equal(f(b.me.bench[1], "くさりもち"), null);
  assert.equal(b.me.active.tool, undefined);
  assert.equal(b.me.active.hp, 30, "HP も戻る");
});

const promote = (o, i) => { const b = board({ phase: "相手の番", ...o }); b.me.active = null; b.S.you.active = null; const c = Array.from(b.me.bench); return judgeFront(b.win, b.S, b.view, "you", c[i], c, false); };

test("分類3: エネルギーの無いキチキギスexをドロンチより前に出す。にげる・攻撃する算段があれば除く", () => {
  const self = ["ニャースex", "キチキギスex", "ドロンチ"], opp = ["メガガルーラex:超超超"];
  assert.equal(promote({ self, opp }, 0).c3, "main");
  assert.equal(promote({ self, opp }, 1).c3, null, "サイド1枚の方を出した");
  assert.equal(promote({ self, opp, hand: [E("超")] }, 0).c3, "hasPlan", "手貼りしてにげられる");
  assert.equal(promote({ self, opp, hand: [T("ポケモンいれかえ")] }, 0).c3, "hasPlan");
  assert.equal(promote({ self, opp, hand: [T("ボスの指令")] }, 0).c3, "main", "相手を呼ぶカードは入れ替え札ではない");
  assert.equal(promote({ self: ["ニャースex", "ドラパルトex:炎", "ドロンチ"], opp }, 0).c3, "hasPlan", "ジェットヘッドが使える");
  assert.equal(promote({ self: ["ニャースex", "キチキギスex", "ニャースex"], opp }, 0).c3, null, "サイド1枚の候補が無い");
});

test("分類4: ラティアスexへの手貼り。超エネルギーの残りが足りなければ届かない", () => {
  const opp = ["メガガルーラex"];
  // basicbox-v3 の超エネルギーは3枚。ピッピに1枚・トラッシュに1枚 → 残り1枚で「超超無」に届かない
  const a = board({ self: ["ニャースex", "ラティアスex", "リーリエのピッピex:超"], opp, trash: [E("超")] });
  assert.equal(attach(a, a.me.bench[0], "基本草エネルギー", "basicbox-v3").c4, "main");
  const b = board({ self: ["ニャースex", "ラティアスex", "リーリエのピッピex:超"], opp });
  assert.equal(attach(b, b.me.bench[0], "基本草エネルギー", "basicbox-v3").c4, null, "残り2枚で届く");
  const c = board({ self: ["ニャースex", "ラティアスex:超", "リーリエのピッピex:超"], opp, trash: [] });
  assert.equal(attach(c, c.me.bench[0], "基本超エネルギー", "basicbox-v3").c4, null, "この手貼りで超が2枚付く");
  const d = board({ self: ["ニャースex", "ドロンチ"], opp, trash: [E("炎"), E("炎"), E("炎"), E("超"), E("超"), E("超")] });
  assert.equal(attach(d, d.me.bench[0], "基本悪エネルギー", "dragapult-fire-v2").c4, "evoReach", "進化先のジェットヘッド（無色1個）は使える");
});

test("分類5: 攻撃の算段。手札のエネルギー・加速で届けば数えない", () => {
  const opp = ["メガガルーラex:超超超"], self = ["ニャースex", "コライドンex", "カプ・コケコex:雷雷", "メガガルーラex"];
  assert.equal(promote({ self, opp }, 0).c5, "main");
  assert.equal(promote({ self, opp }, 1).c5, null);
  assert.equal(promote({ self, opp, hand: [E("闘")] }, 0).c5, "main", "手貼り1回では2エネルギーに届かない");
  assert.equal(promote({ self, opp, hand: [T("アカマツ")], deck: [E("闘"), E("草")] }, 0).c5, null, "アカマツ＋手貼りで届く");
  assert.equal(promote({ self, opp, hand: [T("アカマツ")], deck: [E("草"), E("草")] }, 0).c5, "main", "ちがうタイプが無く、闘も無い");
  assert.equal(promote({ self: ["ニャースex", "コライドンex", "メガガルーラex"], opp }, 0).c5, "noAlternative");
  assert.equal(promote({ self: ["ニャースex", "カプ・コケコex", "コライドンex:闘闘"], opp }, 0).c5, "mainEscape", "にげるコスト0で下がれる");
  assert.equal(promote({ self: ["ニャースex", "イワパレス", "ニャースex"], opp }, 0).c5, "wall", "相手はポケモンex");
  assert.equal(promote({ self: ["ニャースex", "イワパレス", "ニャースex"], opp: ["ドロンチ:炎"] }, 0).c5, "noAlternative");
});

test("分類6: 相手の残りサイド1枚で、倒されるHPのパオジアンをベンチに出す", () => {
  const mk = (self, prizes, opp = ["メガガルーラex:超超超"]) => board({ self, opp, prizes: [6, prizes] });
  const f = (b) => judgeBench(b.win, b.view, "you", "パオジアン");
  assert.equal(f(mk(["ニャースex"], 1)).c6, "main");
  assert.equal(f(mk(["カプ・コケコex:雷雷"], 1)).c6, "attackerReady");
  assert.equal(f(mk(["ニャースex"], 2)).c6, null, "残り2枚なら1枚取られても負けない");
  assert.equal(f(mk(["ニャースex"], 1, ["メガガルーラex:超"])).c6, null, "相手はあと1個付けてもワザが使えない");
  assert.equal(f(mk(["ニャースex"], 1)).info.already, true, "ニャースex がすでに同じ負け筋");
});

test("支払いの探索: 手貼りの回数、夜のタンカ、つけかえ、みどりのまい", () => {
  const r = { manual: 1, hand: [], tanka: 0, trash: [], crispin: 0, unseen: [], sw: 0, donors: [], dance: 0 };
  assert.ok(canPay([], r));
  assert.ok(!canPay(["fire"], r));
  assert.ok(canPay(["fire"], { ...r, hand: [["fire"]] }));
  assert.ok(!canPay(["fire", "fire"], { ...r, hand: [["fire"], ["fire"]] }), "手貼りは1回");
  assert.ok(canPay(["fire"], { ...r, tanka: 1, trash: ["fire"] }));
  assert.ok(canPay(["fire", "fire"], { ...r, hand: [["fire"]], sw: 1, donors: ["fire"] }));
  assert.ok(canPay(["grass", "grass"], { ...r, dance: 1, hand: [["grass"], ["grass"]] }));
});

test("記録は、外の方策が選んだ手（差し替えた後の手）で数え、拒否された手と先読みの盤面は数えない", () => {
  const b = board({ self: ["ドラパルトex:炎", "スボミー"], opp: ["メガガルーラex"], hand: [E("超")] }), { win } = b;
  const to = (zone, idx) => ({ type: "attachEnergy", handIndex: 0, cardName: "基本超エネルギー", target: { zone, idx } });
  win.__decisionTap = (rec) => (rec.kind === "action" ? { override: true, move: to("bench", 0) } : undefined);
  const decks = { you: loadDeck(ROOT, "dragapult-fire-v2"), cpu: loadDeck(ROOT, "basicbox-v3") };
  const probe = attachBadMoveProbe(win, { decks, details: { side: "you" } });
  const rec = { kind: "action", actor: "you", legal: [], chosen: to("active", 0) };
  const ret = win.__decisionTap(rec);
  assert.deepEqual(ret.move, to("bench", 0), "返事はそのまま");
  win.__decisionTap({ kind: "note", note: "actionRejected", actor: "you" });
  assert.equal(probe.result().sides.you.n.attach, undefined, "拒否された手");
  win.__decisionTap(rec);
  win.__decisionTap({ kind: "actionApplied", actor: "you", move: ret.move });
  const res = probe.result();
  assert.equal(res.sides.you.n.attach, 1);
  assert.equal(res.sides.you.k["c1.main"], 1);
  assert.equal(res.examples[0].name, "スボミー");
  win.S.matchId = "lookahead";
  win.__decisionTap(rec); win.__decisionTap({ kind: "actionApplied", actor: "you", move: ret.move });
  assert.equal(probe.result().sides.you.n.attach, 1);
});

test("検出器を付けても、試合（ログ全体）は同じ。例外も出ない", () => {
  for (const [a, b, seed] of [["basicbox-v3", "dragapult-fire-v2", 21], ["crustle-v1", "basicbox-v3", 22]]) {
    const job = jobFactory(ROOT, loaded, a, b, false)(seed, "you", "you");
    const plain = playMatch({ ...job, loaded });
    let probe;
    const seen = playMatch({ ...job, loaded, onEngine(win) { probe = attachBadMoveProbe(win, { decks: job.decks }); } });
    assert.equal(seen.logHash, plain.logHash);
    const r = probe.result();
    assert.deepEqual(Object.keys(r.errors).filter((k) => k.startsWith("exception")), []);
    assert.ok(r.sides.you.n.attach > 0 && r.sides.cpu.n.attach > 0);
  }
});
