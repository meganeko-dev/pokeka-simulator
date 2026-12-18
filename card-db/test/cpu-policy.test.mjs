// CPU方針のパラメーター化（docs/cpu-policy-design-2026-12-13.md）のテスト。
// - 既定の方針が今のCPUの値そのものであること
// - 方針ファイルの読み込み・重ねがけ・検査
// - 実装した規則が、効く盤面で本当に判断を変えること（効いていない規則で A/B をしないため。第7節3）
// シードは動作確認用の範囲（11〜9,999）だけを使う。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadSources, createEngine, runIn, repoRoot } from "../../tools/selfplay/engine-host.mjs";
import { WRAPPERS, playMatch } from "../../tools/selfplay/match.mjs";
import { installSetupHelpers, runSetup, setNewGameSeed } from "../../tools/selfplay/setup.mjs";
import { resolvePolicy, loadPolicyChain } from "../../tools/selfplay/policy.mjs";

const ROOT = repoRoot();
const loaded = loadSources(ROOT);
const deck = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools/selfplay/decks", id + ".json"), "utf8"));
const DRAPA = deck("dragapult-fire-v1");
const BOX = deck("basicbox-v3");
const pokemon = (name) => ({ name, kind: "pokemon" });
const trainer = (name) => ({ name, kind: "trainer" });
const energy = (name) => ({ name, kind: "energy" });

function baselineObj() {
  const { win } = createEngine(loaded);
  return JSON.parse(runIn(win, "JSON.stringify(window.CPU_POLICY_BASELINE)"));
}
const BASE = baselineObj();
const pol = (id, d = "dragapult-fire-v1", vs = "basicbox-v3") => resolvePolicy(id, BASE, { deck: d, vsDeck: vs });

// 準備を済ませ、指定した側の番（2回目以降）にした実行環境。policies: { you, cpu }（解決済み）
function board(key, policies = null, seed = 3300, first = "you") {
  const { win, ctrl } = createEngine(loaded);
  installSetupHelpers(win);
  runIn(win, WRAPPERS);
  win.__spDecks = {
    __you: { id: "__you", name: DRAPA.name, versions: [{ ver: 1, cards: DRAPA.cards }] },
    __cpu: { id: "__cpu", name: BOX.name, versions: [{ ver: 1, cards: BOX.cards }] },
  };
  runIn(win, "getDeck=function(id){return window.__spDecks[id]||null}; mode='cpu'; battleCtx={mode:'cpu',myDeckId:'__you',myVer:1,oppDeckId:'__cpu',oppVer:1};");
  if (policies) runIn(win, "window.CPU_POLICIES=" + JSON.stringify(policies) + ";");
  setNewGameSeed(ctrl, seed);
  win.newGame();
  const setup = runSetup(win, ctrl, first);
  const S = win.S;
  if (key) {
    S.phase = key === "you" ? "自分の番" : "相手の番";
    S.turn = 4; S.you.ownTurns = 2; S.cpu.ownTurns = 2; S.attackBanFor = null;
    for (const k of ["you", "cpu"]) { S[k].supporterUsed = false; S[k].attachedTurn = false; }
  }
  return { win, ctrl, S, setup };
}
function choose(b, key) {
  return JSON.parse(runIn(b.win, `(function(){var v=projectView(S,'${key}');var l=legalMoves(v,'${key}');var m=cpuChooseAction(v,l,'${key}',{});return JSON.stringify(m);})()`));
}

// ---------- 既定の方針 ----------

test("既定の方針: 段の並びは段に分ける前の cpuChooseAction の順（コメントの1〜8）と同じ", () => {
  assert.deepEqual(BASE.phaseOrder, ["playBasic", "handAbility", "evolve", "ability", "stadium", "tool", "item", "supporter",
    "attachEnergy", "gust", "energySwitch", "grantedAction", "switch", "attack"]);
  assert.deepEqual(BASE.guards, []);
  assert.equal(BASE.attackGate, null);
  assert.equal(BASE.chooseFirst, "first");
  // G-L09 の保留出しを既定にした（2026-12-13、P3-02・P3-03 の採用）
  assert.deepEqual(BASE.promote, { attackKO: "retreatZeroHold", catalogKO: "retreatZeroHold", holdFallback: null, leadFirst: null });
  assert.equal(BASE.retreat.leaveActive, null);
  assert.equal(BASE.retreat.leadSwap, null);
  assert.equal(BASE.searchPriority, null);
  assert.equal(BASE.setupBenchMax, 5);
});

test("既定の方針: index.html に移す前の表・閾値が残っていない（二重管理にしない）", () => {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  assert.ok(!/var CPU_ACTIVE_PRIORITY=/.test(html));
  assert.ok(!/var CPU_ATTACK_EFFECT_BONUS=/.test(html));
  assert.ok(!/var order=\{'メガガルーラex':0/.test(html));
  assert.ok(/<script src="js\/cpu-policy\.js"><\/script>/.test(html), "画面でも読み込む");
});

test("方針ファイル baseline は差分なしで、解決後は既定の方針と同じ", () => {
  const r = pol("baseline");
  assert.deepEqual(r.rulesApplied, []);
  const { id: _a, ...x } = r.resolved; const { id: _b, ...y } = BASE;
  assert.deepEqual(x, y);
  assert.equal(r.resolvedHash, pol("baseline").resolvedHash, "解決後のハッシュは決定的");
});

test("方針ファイル: 例の3つが読み込め、規則には出典IDがある", () => {
  for (const id of ["l02-draw-before-search", "l09-retreat-zero-hold", "choose-second"]) {
    const r = pol(id);
    assert.ok(r.rulesApplied.length >= 1, id);
    assert.notEqual(r.resolvedHash, pol("baseline").resolvedHash, id + " は既定と違う");
    const chain = loadPolicyChain(id);
    assert.equal(chain[0].data.id, "baseline");
    for (const rule of chain.at(-1).data.rules) assert.match(rule.source, /^G-/);
  }
});

test("方針ファイルの検査: 既定に無い項目・出典なし・知らない kind は拒否する", () => {
  const dir = path.join(ROOT, "tools/selfplay/policies");
  const tmp = (id, rules) => { fs.writeFileSync(path.join(dir, id + ".json"), JSON.stringify({ id, extends: "baseline", rules })); return id; };
  try {
    assert.throws(() => pol(tmp("__t1", [{ id: "x", kind: "param", source: "G-X", target: "noSuchKey", value: 1 }])), /既定の方針に無い項目/);
    assert.throws(() => pol(tmp("__t2", [{ id: "x", kind: "param", target: "chooseFirst", value: "second" }])), /source/);
    assert.throws(() => pol(tmp("__t3", [{ id: "x", kind: "weird", source: "G-X", target: "chooseFirst", value: 1 }])), /kind/);
    fs.writeFileSync(path.join(dir, "__t4.json"), JSON.stringify({ id: "__t4", extends: "baseline", scope: { deck: "basicbox-v3" }, rules: [] }));
    assert.throws(() => pol("__t4", "dragapult-fire-v1"), /デッキ basicbox-v3 用/);
  } finally {
    for (const f of ["__t1", "__t2", "__t3", "__t4"]) fs.rmSync(path.join(dir, f + ".json"), { force: true });
  }
});

// ---------- 規則が効く盤面で判断が変わること ----------

test("G-L02（phaseOrder）: ドローのサポートと確定サーチのグッズがあるとき、既定はグッズ、規則ありはサポートを選ぶ", () => {
  const setHand = (b) => {
    const y = b.S.you;
    y.hand.splice(0); y.hand.push(trainer("ポケパッド"), trainer("リーリエの決心"), energy("基本悪エネルギー"));
    y.attachedTurn = true; // 手貼りは済ませた扱い（段の比較だけにする）
    y.bench.splice(0); y.active = b.win.mkPoke("ドラメシヤ", 1);
  };
  const b0 = board("you"); setHand(b0);
  const m0 = choose(b0, "you");
  assert.equal(m0.cardName, "ポケパッド");
  const L02 = pol("l02-draw-before-search").resolved;
  const b1 = board("you", { you: L02 }); setHand(b1);
  const m1 = choose(b1, "you");
  assert.equal(m1.cardName, "リーリエの決心");
  assert.equal(runIn(b1.win, "cpuCardRole('ポケパッド', cpuPolicyFor('you'))"), "search");
  assert.equal(runIn(b1.win, "cpuCardRole('リーリエの決心', cpuPolicyFor('you'))"), "draw");
});

test("cardRoles で役割を上書きできる", () => {
  const p = JSON.parse(JSON.stringify(pol("l02-draw-before-search").resolved));
  p.cardRoles = { "ポケパッド": "draw" };
  const b = board("you", { you: p });
  assert.equal(runIn(b.win, "cpuCardRole('ポケパッド', cpuPolicyFor('you'))"), "draw");
});

test("硬い制約（guard）: たねを出す手を禁じると、その手は選ばれない", () => {
  const setHand = (b) => { const y = b.S.you; y.hand.splice(0); y.hand.push(pokemon("スボミー")); y.bench.splice(0); };
  const b0 = board("you"); setHand(b0);
  assert.equal(choose(b0, "you").cardName, "スボミー");
  const g = JSON.parse(JSON.stringify(BASE));
  g.guards = [{ id: "T-G1", source: "test", forbid: { type: "playBasic", cardName: "スボミー" }, condition: null }];
  const b1 = board("you", { you: g }); setHand(b1);
  const m1 = choose(b1, "you");
  assert.ok(!m1 || m1.cardName !== "スボミー", JSON.stringify(m1));
});

test("硬い制約の条件はビューの値で評価される（条件を満たさなければ制約は効かない）", () => {
  const setHand = (b) => { const y = b.S.you; y.hand.splice(0); y.hand.push(pokemon("スボミー")); y.bench.splice(0); };
  const g = JSON.parse(JSON.stringify(BASE));
  g.guards = [{ id: "T-G2", source: "test", forbid: { type: "playBasic" }, condition: { metric: "benchCount", who: "self", atLeast: 3 } }];
  const b = board("you", { you: g }); setHand(b);
  assert.equal(choose(b, "you").cardName, "スボミー", "ベンチ0匹なので制約は効かない");
});

test("攻撃の条件（attackGate）: 条件を満たさないときは攻撃しない。先読みありでも同じ", () => {
  // バトル場にワザが使えるポケモンを置き、他に手が無い盤面
  const setBoard = (b) => {
    const y = b.S.you;
    y.hand.splice(0); y.bench.splice(0); y.attachedTurn = true;
    const a = b.win.mkPoke("ドラメシヤ", 1);
    a.energies.push(b.win.makeAttachedEnergy(energy("基本超エネルギー")));
    y.active = a;
  };
  const b0 = board("you"); setBoard(b0);
  const m0 = choose(b0, "you");
  assert.equal(m0 && m0.type, "attack", "前提: 既定では攻撃する " + JSON.stringify(m0));
  const g = JSON.parse(JSON.stringify(BASE));
  g.attackGate = { id: "T-AG", source: "test", condition: { metric: "handCount", who: "self", atLeast: 5 } };
  const b1 = board("you", { you: g }); setBoard(b1);
  const m1 = choose(b1, "you");
  assert.ok(!m1 || m1.type !== "attack", JSON.stringify(m1));
  // 先読みありでも、制約は先読みより外側で効く
  const b2 = board("you", { you: g }); setBoard(b2);
  runIn(b2.win, "CPU_LOOKAHEAD.enabled=true; CPU_LOOKAHEAD.players={you:true,cpu:true};");
  const m2 = choose(b2, "you");
  assert.ok(!m2 || m2.type !== "attack", JSON.stringify(m2));
});

test("P3-05 attack-gate-drapa: 後続が2匹以上・きぜつさせられる・残りサイド2枚以下のどれかのときだけ攻撃する", () => {
  const AG = pol("attack-gate-drapa", "dragapult-fire-v1", "basicbox-v3").resolved;
  assert.equal(AG.attackGate.id, "R-D19-1");
  const b = board("you", { you: AG });
  const y = b.S.you;
  y.hand.splice(0); y.bench.splice(0); y.attachedTurn = true;
  const a = b.win.mkPoke("ドラメシヤ", 1);
  a.energies.push(b.win.makeAttachedEnergy(energy("基本超エネルギー")));
  y.active = a;
  b.S.cpu.active = b.win.mkPoke("メガガルーラex", 1);
  const isAtk = () => { const m = choose(b, "you"); return !!m && m.type === "attack"; };
  assert.equal(isAtk(), false, "攻撃できるのは1匹、きぜつさせられない、サイド6枚: 攻撃しない");
  b.S.cpu.active.dmg = 295;
  assert.equal(isAtk(), true, "相手の残り5ならきぜつさせられる");
  b.S.cpu.active.dmg = 0;
  const d2 = b.win.mkPoke("ドラメシヤ", 1);
  d2.energies.push(b.win.makeAttachedEnergy(energy("基本超エネルギー")));
  y.bench.push(d2);
  assert.equal(isAtk(), true, "攻撃できるポケモンが2匹");
  y.bench.splice(0);
  y.prizes.splice(2);
  assert.equal(isAtk(), true, "残りサイド2枚");
  // 既定（attackGate なし）では、最初の盤面でも攻撃する
  runIn(b.win, "window.CPU_POLICIES=null;");
  y.prizes.push({ name: "x", kind: "pokemon" }, { name: "y", kind: "pokemon" }, { name: "z", kind: "pokemon" });
  assert.equal(isAtk(), true);
});

test("attackerPriority: 既定はリーリエのピッピex（P3-06A 採用）。優先したポケモンへ、手貼り・入れ替え先・繰り上げ（保留がいないとき）の点数に加点する", () => {
  assert.deepEqual(BASE.attackerPriority, { "リーリエのピッピex": 1 });
  const NONE = JSON.parse(JSON.stringify(BASE)); NONE.attackerPriority = {};
  const setNone = (w) => runIn(w, "window.CPU_POLICIES={cpu:" + JSON.stringify(NONE) + "};");
  assert.deepEqual(BASE.attackerPriorityBonus, { attach: 60, switch: 300, promote: 200 });
  const PA = pol("priority-clefairy-box", "basicbox-v3", "dragapult-fire-v1").resolved;
  const PB = pol("priority-ragingbolt-box", "basicbox-v3", "dragapult-fire-v1").resolved;
  assert.deepEqual(PA.attackerPriority, { "リーリエのピッピex": 1 });
  assert.deepEqual(PB.attackerPriority, { "タケルライコex": 1 });
  // 繰り上げ（先頭の経路・点数の経路）: 保留（にげるコスト0）がいないベンチ
  const b = board(null);
  runIn(b.win, "S.cpu.bench=[mkPoke('ニャースex',1),mkPoke('タケルライコex',1),mkPoke('リーリエのピッピex',1)];");
  assert.equal(runIn(b.win, "S.cpu.bench.some(function(p){return catalogRetreatCost(S,'cpu',p)===0})"), false, "前提: 保留がいない");
  const promo = (path) => runIn(b.win, `cpuPromoteIndex('cpu', S.cpu.bench, '${path}', function(bp){return bp.hp-bp.dmg})`);
  assert.equal(promo("attackKO"), 2, "既定（方針なし）: ピッピex");
  setNone(b.win);
  assert.equal(promo("attackKO"), 0, "加点なし: 先頭");
  assert.equal(promo("catalogKO"), 1, "既定: 点数（残りHP）でタケルライコex 240");
  runIn(b.win, "window.CPU_POLICIES={cpu:" + JSON.stringify(PA) + "};");
  assert.equal(promo("attackKO"), 2, "ピッピ先行: 先頭の経路でもピッピex");
  assert.equal(promo("catalogKO"), 2, "ピッピ先行: 点数＋200");
  runIn(b.win, "window.CPU_POLICIES={cpu:" + JSON.stringify(PB) + "};");
  assert.equal(promo("attackKO"), 1, "タケルライコ先行");
  // 手貼り: 基本超エネルギー1枚を、バトル場のニャースexとベンチのピッピex・タケルライコexのどれにつけるか
  const at = board("cpu");
  runIn(at.win, `S.cpu.active=mkPoke('ニャースex',1); S.cpu.bench=[mkPoke('タケルライコex',1),mkPoke('リーリエのピッピex',1)];
    S.cpu.hand=[{name:'基本超エネルギー',kind:'energy'}]; S.cpu.attachedTurn=false; CPU_LOOKAHEAD.players={you:false,cpu:false};`);
  const target = () => { const m = choose(at, "cpu"); assert.equal(m && m.type, "attachEnergy", JSON.stringify(m)); return m.target.zone + m.target.idx; };
  setNone(at.win);
  const t0 = target();
  runIn(at.win, "window.CPU_POLICIES={cpu:" + JSON.stringify(PB) + "};");
  assert.equal(target(), "bench0", "タケルライコ先行: タケルライコexにつける");
  runIn(at.win, "window.CPU_POLICIES={cpu:" + JSON.stringify(PA) + "};");
  assert.equal(target(), "bench1", "ピッピ先行: ピッピexにつける");
  assert.ok(typeof t0 === "string", "既定の対象: " + t0);
  // 入れ替え先: バトル場がワザを使えず、ベンチの2匹とも攻撃できる
  const sw = board("cpu");
  runIn(sw.win, `S.you.active=mkPoke('ドラパルトex',1); S.cpu.hand=[];
    S.cpu.active=mkPoke('ニャースex',1);
    S.cpu.bench=[mkPoke('タケルライコex',1),mkPoke('リーリエのピッピex',1)];
    S.cpu.bench[0].energies=[${E("基本雷エネルギー")},${E("基本闘エネルギー")}];
    S.cpu.bench[1].energies=[${E("基本超エネルギー")},${E("基本草エネルギー")}];`);
  const idx = () => JSON.parse(runIn(sw.win, "JSON.stringify((function(){var v=projectView(S,'cpu');var r=cpuSwitchDecision(v,'cpu',legalMoves(v,'cpu'));return r&&r.idx})())"));
  setNone(sw.win);
  const i0 = idx();
  assert.equal(i0, 0, "前提: 既定は推定ダメージ最大のタケルライコex（280）に入れ替える");
  runIn(sw.win, "window.CPU_POLICIES={cpu:" + JSON.stringify(PA) + "};");
  assert.equal(idx(), 1, "ピッピ先行");
  runIn(sw.win, "window.CPU_POLICIES={cpu:" + JSON.stringify(PB) + "};");
  assert.equal(idx(), 0, "タケルライコ先行");
  // 相手をきぜつさせられる入れ替え先があるときは、加点があってもそれを手放さない（タケルライコex 280 で残り200をきぜつ）
  runIn(sw.win, "S.you.active.dmg=120; window.CPU_POLICIES={cpu:" + JSON.stringify(PA) + "};");
  assert.equal(idx(), 0, "ピッピ先行でも、きぜつさせられるタケルライコexを選ぶ");
});

test("G-L09（promote）: にげるコスト0のポケモンがベンチにいれば、以前の既定（先頭）ではなくそれを選ぶ", () => {
  const PRE = pol("promote-front-scored").resolved;
  const b0 = board(null, { cpu: PRE });
  const L09 = pol("l09-retreat-zero-hold").resolved;
  const b1 = board(null, { cpu: L09 });
  for (const b of [b0, b1]) {
    b.S.cpu.bench.splice(0);
    b.S.cpu.bench.push(b.win.mkPoke("メガガルーラex", 1), b.win.mkPoke("スボミー", 1), b.win.mkPoke("ニャースex", 1));
  }
  const ix0 = runIn(b0.win, "cpuPromoteIndex('cpu', S.cpu.bench, 'attackKO', null)");
  const ix1 = runIn(b1.win, "cpuPromoteIndex('cpu', S.cpu.bench, 'attackKO', null)");
  assert.equal(ix0, 0);
  assert.equal(ix1, 1, "スボミー（にげるコスト0）");
  const ixc = runIn(b1.win, "cpuPromoteIndex('cpu', S.cpu.bench, 'catalogKO', function(bp){return bp.hp-bp.dmg})");
  assert.equal(ixc, 1, "特性・ベンチきぜつの経路でも");
  // にげるコスト0がいなければ、経路ごとの既定に戻る
  runIn(b1.win, "S.cpu.bench.splice(1,1)");
  assert.equal(runIn(b1.win, "cpuPromoteIndex('cpu', S.cpu.bench, 'attackKO', null)"), 0);
  assert.equal(runIn(b1.win, "cpuPromoteIndex('cpu', S.cpu.bench, 'catalogKO', function(bp){return bp.hp-bp.dmg})"), 0, "点数（残りHP）で選ぶ: メガガルーラex 300");
});

test("G-L09 は既定: 方針の指定なしでも保留出しをし、いなければ経路ごとに先頭／点数に戻る", () => {
  const b = board(null);
  const strip = (id) => { const r = JSON.parse(JSON.stringify(pol(id).resolved)); delete r.id; return r; };
  assert.deepEqual(strip("l09-retreat-zero-hold"), strip("baseline"), "取り込んだ方針は既定と同じ内容に解決される（方針名だけが違う）");
  const pre = strip("promote-front-scored");
  assert.deepEqual(pre.promote, { attackKO: "front", catalogKO: "scored", holdFallback: null, leadFirst: null }, "以前の既定を再現する方針");
  b.S.cpu.bench.splice(0);
  b.S.cpu.bench.push(b.win.mkPoke("ニャースex", 1), b.win.mkPoke("スボミー", 1), b.win.mkPoke("メガガルーラex", 1));
  assert.equal(runIn(b.win, "cpuPromoteIndex('cpu', S.cpu.bench, 'attackKO', null)"), 1, "スボミー");
  assert.equal(runIn(b.win, "cpuPromoteIndex('cpu', S.cpu.bench, 'catalogKO', function(bp){return bp.hp-bp.dmg})"), 1);
  runIn(b.win, "S.cpu.bench.splice(1,1)");
  assert.equal(runIn(b.win, "cpuPromoteIndex('cpu', S.cpu.bench, 'attackKO', null)"), 0, "先頭（ニャースex）");
  assert.equal(runIn(b.win, "cpuPromoteIndex('cpu', S.cpu.bench, 'catalogKO', function(bp){return bp.hp-bp.dmg})"), 1, "点数: メガガルーラex");
});

test("BB-01（promote.leadFirst）: ラティアスexとメガガルーラexがベンチにいれば、ワザなどのきぜつの後はメガガルーラexを先に出す", () => {
  const BB = pol("bb-01-kangaskhan-lead", "basicbox-v3", "dragapult-fire-v2");
  assert.deepEqual(BB.rulesApplied, ["R-BB01-1"]);
  const b0 = board(null, { cpu: BASE }), b1 = board(null, { cpu: BB.resolved }); // b0: デッキ別の既定を入れない素の既定
  const set = (b, names) => { runIn(b.win, "S.cpu.active=null; S.cpu.bench.splice(0)"); b.S.cpu.bench.push(...names.map((n) => b.win.mkPoke(n, 1))); };
  const ix = (b, path, info) => runIn(b.win, `cpuPromoteIndex('cpu', S.cpu.bench, '${path}', function(bp){return bp.hp-bp.dmg}, ${JSON.stringify(info || null)})`);
  for (const b of [b0, b1]) set(b, ["ニャースex", "ラティアスex", "メガガルーラex"]);
  assert.equal(ix(b0, "attackKO", { koName: "タケルライコex" }), 0, "既定: 保留出し（ラティアスexがいて、たねはにげるコスト0）");
  assert.equal(ix(b1, "attackKO", { koName: "タケルライコex" }), 2, "処置: メガガルーラex");
  assert.equal(ix(b1, "attackKO", null), 2, "きぜつしたポケモンが分からないときも当てる");
  assert.equal(ix(b1, "attackKO", { koName: "メガガルーラex" }), ix(b0, "attackKO", { koName: "メガガルーラex" }), "きぜつしたのがメガガルーラex自身なら当てない");
  assert.equal(ix(b1, "catalogKO"), ix(b0, "catalogKO"), "自分の特性でバトル場が空いたときは当てない");
  for (const b of [b0, b1]) set(b, ["ニャースex", "メガガルーラex"]);
  assert.equal(ix(b1, "attackKO", { koName: "タケルライコex" }), ix(b0, "attackKO", { koName: "タケルライコex" }), "ラティアスexがいなければ当てない");
  assert.throws(() => pol("bb-01-kangaskhan-lead", "dragapult-fire-v2", "basicbox-v3"), /basicbox-v3 用/);
});

test("DP-01（attackerPriorityEarly）: 相手の場にドラパルトexがいない間、手貼りの攻撃者の順序を差し替える。出たら今のピッピ先行に戻る", () => {
  assert.equal(BASE.attackerPriorityEarly, null, "既定は使わない");
  const DP = pol("dp-01-dragapult-first-attacker", "basicbox-v3", "dragapult-fire-v2").resolved;
  assert.deepEqual(DP.attackerPriorityEarly.kinds, ["attach"]);
  const at = board("cpu");
  runIn(at.win, `S.you.active=mkPoke('ドラメシヤ',1); S.you.bench=[];
    S.cpu.active=mkPoke('ニャースex',1); S.cpu.bench=[mkPoke('キチキギスex',1),mkPoke('リーリエのピッピex',1)];
    S.cpu.hand=[{name:'基本超エネルギー',kind:'energy'}]; S.cpu.attachedTurn=false; CPU_LOOKAHEAD.players={you:false,cpu:false};`);
  const target = () => { const m = choose(at, "cpu"); assert.equal(m && m.type, "attachEnergy", JSON.stringify(m)); return m.target.zone + m.target.idx; };
  const trace = () => JSON.parse(runIn(at.win, "JSON.stringify(CPU_TRACE.attackerEarly.cpu)"));
  runIn(at.win, "window.CPU_POLICIES={cpu:CPU_POLICY_BASELINE}; cpuResetTrace();");
  assert.equal(target(), "bench1", "対照（ピッピ先行）: ピッピexにつける");
  assert.deepEqual(trace(), { applied: 0, changed: 0 });
  runIn(at.win, "window.CPU_POLICIES={cpu:" + JSON.stringify(DP) + "};");
  assert.equal(target(), "bench0", "処置: ドラパルトexがいない間はキチキギスexにつける");
  assert.deepEqual(trace(), { applied: 1, changed: 1 });
  runIn(at.win, "S.you.bench=[mkPoke('ドラパルトex',1)];");
  assert.equal(target(), "bench1", "相手のベンチにドラパルトexが出たら、ピッピ先行に戻る");
  assert.deepEqual(trace(), { applied: 1, changed: 1 });
  // 入れ替え先・繰り上げは view を渡さないので今のまま
  assert.equal(runIn(at.win, "cpuAttackerBonus('cpu','リーリエのピッピex','promote')"), 200);
  runIn(at.win, "S.you.bench=[];");
  assert.equal(runIn(at.win, "cpuAttackerBonus('cpu','リーリエのピッピex','attach',S)"), 0, "その間、手貼りのピッピexの加点はなくなる");
  assert.equal(runIn(at.win, "cpuAttackerBonus('cpu','オーガポン いどのめんex','attach',S)"), 60);
});

test("デッキ別の既定: Basic Box（basicbox-v3 の60枚ちょうど）にだけ BB-01・BB-03 が入る", () => {
  // 画面の対戦（CPU_POLICIES なし）: newGame で各側のデッキを見て決める。board() は you=ドラパルトv1、cpu=Basic Box
  const b = board(null);
  const lf = (k) => JSON.parse(runIn(b.win, `JSON.stringify(cpuPolicyFor('${k}').promote.leadFirst)`));
  assert.deepEqual(lf("cpu"), { name: "メガガルーラex", whenOnField: ["ラティアスex"], paths: ["attackKO"], exceptKo: ["メガガルーラex"] });
  assert.equal(lf("you"), null, "ドラパルト側には入らない");
  const pf = (k, path) => JSON.parse(runIn(b.win, `JSON.stringify(cpuPolicyFor('${k}').${path})`));
  assert.equal(pf("cpu", "searchPriority").bonus, 1000);
  assert.equal(pf("cpu", "retreat.leadSwap").name, "メガガルーラex");
  assert.equal(pf("you", "searchPriority"), null);
  assert.equal(pf("you", "retreat.leadSwap"), null);
  assert.equal(runIn(b.win, "cpuPolicyFor('cpu').id"), "baseline+basicbox-v3");
  // 1枚でも違えば当てない
  const entry = (cards) => JSON.parse(runIn(b.win, `JSON.stringify(cpuDeckDefaultEntry(${JSON.stringify(cards)}))`));
  assert.equal(entry(BOX.cards).id, "basicbox-v3");
  const edited = BOX.cards.map((c) => (c.name === "ハイパーボール" ? { ...c, count: c.count - 1 } : c)).concat([{ kind: "trainer", name: "ネストボール", count: 1 }]);
  assert.equal(entry(edited), null);
  for (const id of ["raging-bolt-v1", "charizard-v1", "gardevoir-v1", "mega-rayquaza-v1", "mega-starmie-v1", "slowking-v1", "dragapult-fire-v2", "mega-sharpedo-v1"])
    assert.equal(entry(deck(id).cards), null, id + "（ラティアスexとメガガルーラexを使うデッキを含め、ほかのデッキには入らない）");
  // 方針ファイルの CPU_POLICIES が置かれていれば、そちらを使う
  runIn(b.win, "window.CPU_POLICIES={cpu:CPU_POLICY_BASELINE}");
  assert.equal(lf("cpu"), null);
  // 自己対戦の解決: 既定の次に重ね、方針ファイルで外せる
  const e = entry(BOX.cards);
  const r1 = resolvePolicy("baseline", BASE, { deck: "basicbox-v3", deckDefault: e });
  assert.deepEqual(r1.rulesApplied, ["basicbox-v3:D-BB01", "basicbox-v3:D-BB03-1", "basicbox-v3:D-BB03-2"]);
  assert.deepEqual(r1.resolved.promote.leadFirst, e.rules[0].value);
  const bb = resolvePolicy("bb-01-kangaskhan-lead", BASE, { deck: "basicbox-v3", deckDefault: e });
  const strip = (x) => { const o = JSON.parse(JSON.stringify(x.resolved)); delete o.id; return o; };
  assert.deepEqual(strip(bb), strip(r1), "BB-01 の方針ファイルは、デッキ別の既定と同じ内容に解決される");
  const b3 = resolvePolicy("bb-03-kangaskhan-latias-early", BASE, { deck: "basicbox-v3", deckDefault: e });
  assert.deepEqual(strip(b3), strip(r1), "BB-03 の方針ファイルも、デッキ別の既定と同じ内容に解決される");
  const no = resolvePolicy("no-kangaskhan-lead", BASE, { deck: "basicbox-v3", deckDefault: e });
  assert.equal(no.resolved.promote.leadFirst, null);
  assert.deepEqual(resolvePolicy("baseline", BASE, { deck: "raging-bolt-v1", deckDefault: null }).rulesApplied, []);
});

test("BB-02（retreat.leaveActive）: バトル場がメガガルーラexで、ベンチにワザを使えるポケモンがいれば入れ替える", () => {
  const BB = pol("bb-02-kangaskhan-leave", "basicbox-v3", "dragapult-fire-v2");
  const b0 = board("cpu", { cpu: BASE }), b1 = board("cpu", { cpu: BB.resolved });
  const setUp = (b, benchReady) => {
    runIn(b.win, `(function(){var s=S.cpu; s.active=mkPoke('メガガルーラex',1); s.active.energies=['基本草エネルギー','基本草エネルギー','基本草エネルギー','基本草エネルギー']; s.bench.splice(0);
      var r=mkPoke('タケルライコex',1); ${benchReady ? "r.energies=['基本雷エネルギー','基本闘エネルギー'];" : ""} s.bench.push(r, mkPoke('ニャースex',1));
      S.you.active=mkPoke('ドラメシヤ',1); })()`);
  };
  const dec = (b) => JSON.parse(runIn(b.win, "(function(){var v=projectView(S,'cpu');var d=cpuSwitchDecision(v,'cpu',legalMoves(v,'cpu'));return JSON.stringify(d?{idx:d.idx,name:d.p.name}:null)})()"));
  setUp(b0, true); setUp(b1, true);
  assert.deepEqual(dec(b1), { idx: 0, name: "タケルライコex" }, "処置: 攻撃できるタケルライコexへ入れ替える");
  assert.equal(dec(b0), null, "既定: メガガルーラexがワザを使えるので入れ替えない");
  setUp(b1, false);
  assert.equal(dec(b1), null, "攻撃できるポケモンがいなければ入れ替えない");
  for (const b of [b0, b1]) { setUp(b, true); runIn(b.win, "S.cpu.active=mkPoke('ニャースex',1); S.cpu.active.energies=['基本草エネルギー','基本草エネルギー','基本草エネルギー']"); }
  assert.deepEqual(dec(b1), dec(b0), "バトル場がメガガルーラexでなければ当てない（既定と同じ判断）");
});

test("BB-03（retreat.leadSwap）: 序盤、ラティアスexが場にいれば、ベンチのメガガルーラexを前に出す。ダッシュを使った番や3番目の番からは出さない", () => {
  const BB = pol("bb-03-kangaskhan-latias-early", "basicbox-v3", "dragapult-fire-v2");
  const b0 = board("cpu", { cpu: BASE }), b1 = board("cpu", { cpu: BB.resolved });
  const setUp = (b) => runIn(b.win, `(function(){var s=S.cpu; s.active=mkPoke('ニャースex',1); s.bench.splice(0); s.bench.push(mkPoke('ラティアスex',1), mkPoke('メガガルーラex',1)); s.ownTurns=2; S.otsukaiUsed=false; delete s.__abilityNameUsed; S.you.active=mkPoke('ドラメシヤ',1); })()`);
  const dec = (b) => JSON.parse(runIn(b.win, "(function(){var v=projectView(S,'cpu');var d=cpuSwitchDecision(v,'cpu',legalMoves(v,'cpu'));return JSON.stringify(d?{idx:d.idx,name:d.p.name}:null)})()"));
  setUp(b0); setUp(b1);
  assert.deepEqual(dec(b1), { idx: 1, name: "メガガルーラex" });
  assert.notDeepEqual(dec(b0), { idx: 1, name: "メガガルーラex" }, "既定では出さない");
  runIn(b1.win, "S.cpu.__abilityNameUsed={'おつかいダッシュ':S.cpu.ownTurns}");
  assert.equal(dec(b1), dec(b0) && null, "この番ダッシュを使っていれば出さない");
  setUp(b1); runIn(b1.win, "S.cpu.ownTurns=3");
  assert.equal(dec(b1), null, "3番目の番からは出さない");
  setUp(b1); runIn(b1.win, "S.cpu.bench.splice(0,1)");
  assert.equal(dec(b1), null, "ラティアスexがいなければ出さない");
});

test("BB-03（searchPriority）: 序盤のサーチ先で、場にも手札にもないメガガルーラexとラティアスexを先に選ぶ（同じ名前は1枚）", () => {
  const BB = pol("bb-03-kangaskhan-latias-early", "basicbox-v3", "dragapult-fire-v2");
  const pick = (policy, ownTurns, handNames = []) => {
    const b = board("cpu", { cpu: policy });
    return JSON.parse(runIn(b.win, `(function(){var s=S.cpu; s.ownTurns=${ownTurns}; s.active=mkPoke('ニャースex',1); s.bench.splice(0); s.supporterUsed=false;
      s.hand=[{name:'シアノ',kind:'trainer'}].concat(${JSON.stringify(handNames)}.map(function(n){return {name:n,kind:'pokemon'}}));
      var names=['タケルライコex','メガガルーラex','メガガルーラex','ラティアスex','オーガポン みどりのめんex','基本草エネルギー','基本草エネルギー','基本草エネルギー'];
      s.deck=names.map(function(n){return {name:n,kind:/エネルギー/.test(n)?'energy':'pokemon'}});
      var before=s.hand.map(function(c){return c.name});
      var m=legalMoves(S,'cpu').find(function(x){return x.type==='playTrainer'&&x.cardName==='シアノ'&&x.legal});
      applyMove(S,m);
      var got=s.hand.map(function(c){return c.name}).filter(function(n){var k=before.indexOf(n); if(k>=0){before.splice(k,1); return false;} return true;});
      return JSON.stringify({picked:got.sort(), trace:CPU_TRACE.searchPriority.cpu});})()`));
  };
  const t1 = pick(BB.resolved, 1), b1 = pick(BASE, 1);
  assert.ok(t1.picked.includes("メガガルーラex") && t1.picked.includes("ラティアスex"), JSON.stringify(t1));
  assert.equal(t1.trace.applied, 1);
  assert.deepEqual(pick(BB.resolved, 3).picked, pick(BASE, 3).picked, "3番目の番からは既定と同じ");
  assert.equal(pick(BB.resolved, 3).trace.applied, 0);
  // 既定で選ばれないものがあるなら、それは処置で入れ替わっている
  if (!(b1.picked.includes("メガガルーラex") && b1.picked.includes("ラティアスex"))) assert.ok(t1.trace.changed >= 1);
  const inHand = pick(BB.resolved, 1, ["メガガルーラex", "ラティアスex"]);
  assert.deepEqual(inHand.picked, pick(BASE, 1, ["メガガルーラex", "ラティアスex"]).picked, "手札にあれば加点しない（既定と同じ）");
});

test("保留出しの印（指針の後半）: 保留出しで出たポケモンに印が付き、直後の番だけ activeHeldPromotion が真。にげると消える", () => {
  const b = board("cpu");
  const cond = `{metric:'activeHeldPromotion', eq:true}`;
  const held = () => runIn(b.win, `cpuPolicyCond(projectView(S,'cpu'),'cpu',${cond},legalMoves(projectView(S,'cpu'),'cpu'))`);
  b.S.cpu.bench.splice(0);
  b.S.cpu.bench.push(b.win.mkPoke("ニャースex", 1), b.win.mkPoke("スボミー", 1));
  // 既定（保留出し）: にげるコスト0のスボミーを出すので印が付く。値は出したときの持ち主の番数
  runIn(b.win, "var ix=cpuPromoteIndex('cpu', S.cpu.bench, 'attackKO', null); cpuNoteHeldPromotion('cpu', S.cpu.bench[ix], 'attackKO', S.cpu.ownTurns); S.cpu.bench.push(S.cpu.active); S.cpu.active=S.cpu.bench.splice(ix,1)[0];");
  assert.equal(b.S.cpu.active.name, "スボミー");
  assert.equal(b.S.cpu.active.heldPromotion, 2);
  assert.equal(held(), true, "出した番");
  b.S.cpu.ownTurns = 3;
  assert.equal(held(), true, "直後の自分の番");
  b.S.cpu.ownTurns = 4;
  assert.equal(held(), false, "その次の番では偽");
  b.S.cpu.ownTurns = 3;
  // にげると印が消える
  runIn(b.win, "S.turnActions.retreated=false; applyMove(S,{type:'retreat',player:'cpu',benchIndex:0})");
  assert.notEqual(b.S.cpu.active.name, "スボミー");
  assert.equal(b.S.cpu.bench.find((p) => p.name === "スボミー").heldPromotion, undefined);
  assert.equal(held(), false);
  // 以前の既定（先頭）の方針では、にげるコスト0のポケモンを出しても印は付かない（保留出しを選んでいない）
  const PRE = pol("promote-front-scored", "basicbox-v3", "dragapult-fire-v1").resolved;
  runIn(b.win, "window.CPU_POLICIES={cpu:" + JSON.stringify(PRE) + "};");
  const p = b.win.mkPoke("スボミー", 1);
  b.win.cpuNoteHeldPromotion("cpu", p, "attackKO", 3);
  assert.equal(p.heldPromotion, undefined);
  // にげるコストが0でないポケモンには、既定でも印は付かない（保留出しの戻り先で出た場合）
  runIn(b.win, "window.CPU_POLICIES=null;");
  const q = b.win.mkPoke("ニャースex", 1);
  b.win.cpuNoteHeldPromotion("cpu", q, "attackKO", 3);
  assert.equal(q.heldPromotion, undefined);
});

// ---------- 指針の後半（holdSwap、docs/cpu-retreat-rule-spec-2026-12-13.md） ----------
const E = (name) => `makeAttachedEnergy({name:'${name}',kind:'energy'})`;
function swDecision(b, key) {
  return JSON.parse(runIn(b.win, `JSON.stringify((function(){var v=projectView(S,'${key}');var r=cpuSwitchDecision(v,'${key}',legalMoves(v,'${key}'));return r&&{idx:r.idx,ko:r.ko};})())`));
}

test("holdSwap: 保留出しの直後の番だけ、攻撃できる入れ替え先がいれば入れ替える（引いたエネルギーをつけた後の盤面で判断が変わる）", () => {
  const HB = pol("hold-swap-box", "basicbox-v3", "dragapult-fire-v1").resolved;
  assert.deepEqual(HB.retreat, { mode: "holdSwap", swapWhen: "attackerReady", targetOrder: "koFirst", holdExceptions: [], leaveActive: null, leadSwap: null });
  assert.deepEqual(BASE.retreat, { mode: "baseline", swapWhen: "attackerReady", targetOrder: "maxDamage", holdExceptions: [], leaveActive: null, leadSwap: null });
  const b = board("cpu");
  // 基本箱（cpu）: バトル場は保留出しで出たカプ・コケコex（ワザは使えるが相手をきぜつさせられない）。ベンチのメガガルーラexはエネルギーなし
  runIn(b.win, `S.you.active=mkPoke('ドラパルトex',1); S.you.active.dmg=100; S.cpu.hand=[];
    S.cpu.active=mkPoke('カプ・コケコex',1); S.cpu.active.heldPromotion=1; S.cpu.active.energies=[${E("基本雷エネルギー")},${E("基本草エネルギー")}];
    S.cpu.bench=[mkPoke('メガガルーラex',1),mkPoke('ニャースex',1)];`);
  assert.equal(runIn(b.win, "catalogRetreatCost(S,'cpu',S.cpu.active)"), 0, "前提: にげるコスト0");
  runIn(b.win, "window.CPU_POLICIES={cpu:" + JSON.stringify(HB) + "};");
  assert.equal(swDecision(b, "cpu"), null, "攻撃できる入れ替え先がいなければ入れ替えない");
  // 引いたエネルギーをメガガルーラexにつけ終えた盤面
  runIn(b.win, `S.cpu.bench[0].energies=[${E("基本草エネルギー")},${E("基本草エネルギー")},${E("基本草エネルギー")}];`);
  assert.deepEqual(swDecision(b, "cpu"), { idx: 0, ko: true }, "入れ替える");
  assert.deepEqual(choose(b, "cpu"), { type: "retreat", player: "cpu", benchIndex: 0 }, "段 switch が、にげるを選ぶ");
  // 既定では、バトル場がワザを使え、残りHPも60より多いので入れ替えない（今の3条件のまま）
  runIn(b.win, "window.CPU_POLICIES=null;");
  assert.equal(swDecision(b, "cpu"), null);
  // 直後の番を過ぎたら holdSwap でも今の判断に戻る
  runIn(b.win, "window.CPU_POLICIES={cpu:" + JSON.stringify(HB) + "}; S.cpu.ownTurns=3;");
  assert.equal(swDecision(b, "cpu"), null);
  // 印が無ければ（保留出しで出たのでなければ）今の判断
  runIn(b.win, "S.cpu.ownTurns=2; delete S.cpu.active.heldPromotion;");
  assert.equal(swDecision(b, "cpu"), null);
});

test("holdSwap の例外: スボミーは入れ替え先で相手をきぜつさせられるときだけ入れ替える（ドラパルト側）", () => {
  const HD = pol("hold-swap-drapa", "dragapult-fire-v1", "basicbox-v3").resolved;
  assert.deepEqual(HD.retreat.holdExceptions, ["スボミー"]);
  const b = board("you", { you: HD });
  runIn(b.win, `S.you.hand=[]; S.cpu.active=mkPoke('ニャースex',1);
    S.you.active=mkPoke('スボミー',1); S.you.active.heldPromotion=1;
    S.you.bench=[mkPoke('ドロンチ',1)]; S.you.bench[0].energies=[${E("基本炎エネルギー")},${E("基本超エネルギー")}];`);
  assert.equal(swDecision(b, "you"), null, "きぜつさせられない（ニャースexの残り170）ので保留のまま");
  runIn(b.win, "S.cpu.active.dmg=110;");
  assert.deepEqual(swDecision(b, "you"), { idx: 0, ko: true }, "残り60ならドロンチできぜつさせられるので入れ替える");
  // 例外の無い基本箱側の方針なら、きぜつさせられなくても入れ替える
  runIn(b.win, "S.cpu.active.dmg=0; window.CPU_POLICIES={you:" + JSON.stringify({ ...HD, retreat: { ...HD.retreat, holdExceptions: [] } }) + "};");
  assert.deepEqual(swDecision(b, "you"), { idx: 0, ko: false });
});

test("保留出しの印は、相手の入れ替え効果（ボスの指令）でベンチに戻されても消える", () => {
  const b = board("cpu");
  runIn(b.win, `S.you.bench=[mkPoke('ドラメシヤ',1)]; S.you.active=mkPoke('スボミー',1); S.you.active.heldPromotion=2;
    S.cpu.hand=[{name:'ボスの指令',kind:'trainer'}]; S.cpu.supporterUsed=false;`);
  const mv = JSON.parse(runIn(b.win, "JSON.stringify(legalMoves(S,'cpu').filter(function(m){return m.cardName==='ボスの指令'&&m.legal})[0])"));
  assert.ok(mv, "前提: ボスの指令が使える");
  assert.equal(JSON.parse(runIn(b.win, "JSON.stringify(applyMove(S," + JSON.stringify(mv) + "))")).ok, true);
  assert.equal(b.S.you.active.name, "ドラメシヤ");
  const sb = b.S.you.bench.find((p) => p.name === "スボミー");
  assert.ok(sb && sb.heldPromotion === undefined);
});

test("G-L09: 実際の対戦のきぜつで、方針どおりに繰り上がる", () => {
  const L09 = pol("l09-retreat-zero-hold", "basicbox-v3", "dragapult-fire-v1").resolved;
  const PRE = pol("promote-front-scored", "basicbox-v3", "dragapult-fire-v1").resolved;
  const promos = (r) => r.log.filter((l) => /^相手 ベンチから .* をバトル場に出した/.test(l));
  // 1つのシードに頼ると、エンジンの別の修正で展開が変わっただけで前提が崩れる（2026-12-16 フェアリーゾーンの修正で
  // シード3400の繰り上げが起きなくなった）。複数のシードで、繰り上げが起きた試合のどれかで判断が変わることを見る
  let withPromo = 0, changed = 0;
  for (let seed = 3400; seed < 3420; seed++) {
    const play = (policy) => playMatch({ loaded, seed, matchId: "p" + seed, decks: { you: DRAPA, cpu: BOX }, lookahead: { you: false, cpu: false }, keepLog: true, policies: { you: null, cpu: policy } });
    const r0 = play(PRE), r1 = play(L09);
    assert.equal(r0.status, "ok", "seed " + seed);
    assert.equal(r1.status, "ok", "seed " + seed);
    if (!promos(r0).length) {
      assert.equal(r0.logHash, r1.logHash, "繰り上げが無ければ、規則の有無でログは変わらない: seed " + seed);
      continue;
    }
    withPromo++;
    // 規則ありでは、にげるコスト0のポケモンがベンチにいればそれを出す。ログが違う＝判断が変わった
    if (r0.logHash !== r1.logHash) changed++;
  }
  assert.ok(withPromo >= 1, "前提: 繰り上げが起きる");
  assert.ok(changed >= 1, "規則で繰り上げの判断が変わる試合がある");
});

test("先攻・後攻（chooseFirst）: コインに勝った側が方針で後攻を選ぶ", () => {
  for (const seed of [3500, 3501, 3502, 3503]) {
    const second = pol("choose-second").resolved;
    const b0 = board(null, null, seed, null);
    const b1 = board(null, { you: second, cpu: second }, seed, null);
    assert.equal(b0.setup.firstPlayer, b0.setup.coinWinner, "既定はコインの勝者が先攻");
    assert.equal(b1.setup.coinWinner, b0.setup.coinWinner, "コインの結果は方針で変わらない");
    assert.notEqual(b1.setup.firstPlayer, b1.setup.coinWinner, "後攻を選ぶ");
    assert.equal(b1.setup.firstChosenBy, "policy:" + b1.setup.coinWinner);
  }
});

test("準備の配置（setupBenchMax）: 上限を下げるとベンチに置く数が減る", () => {
  const p = JSON.parse(JSON.stringify(BASE)); p.setupBenchMax = 0;
  let checked = 0;
  for (let seed = 3600; seed < 3620 && checked < 3; seed++) {
    const b0 = board(null, null, seed);
    if (b0.S.cpu.bench.length === 0) continue;
    const b1 = board(null, { cpu: p }, seed);
    assert.equal(b1.S.cpu.bench.length, 0, "seed " + seed);
    checked++;
  }
  assert.ok(checked >= 1);
});

test("先読みの設定（lookahead）は方針で上書きでき、無ければ CPU_LOOKAHEAD のまま", () => {
  const p = JSON.parse(JSON.stringify(BASE)); p.lookahead = { attackMargin: 999 };
  const b = board(null, { you: p });
  assert.equal(runIn(b.win, "cpuLookaheadParam('you','attackMargin')"), 999);
  assert.equal(runIn(b.win, "cpuLookaheadParam('cpu','attackMargin')"), runIn(b.win, "CPU_LOOKAHEAD.attackMargin"));
});

test("条件の評価器は知らない metric を拒否する（黙って真にしない）", () => {
  const b = board("you");
  assert.throws(() => runIn(b.win, "cpuPolicyCond(projectView(S,'you'),'you',{metric:'oppHandContents'},[])"), /知らない metric/);
});
