// エンジン拡張 第3弾 3b: 特殊エネルギー（数え方 → きっかけで働く効果 → CPUのつけ方）。
import test from "node:test";
import assert from "node:assert/strict";
import { board, SEED } from "./helpers/extension-catalog.mjs";
import { validateContinuousEffect, validateTrigger } from "../src/validator.mjs";

const GRASS = "基本草エネルギー", PSY = "基本超エネルギー", WATER = "基本水エネルギー";
const names = (a) => Array.from(a, (c) => c.name);
const energies = (p) => names(p.energies);
const fill = (a, n = 20) => [...a, ...Array(n).fill(GRASS)];
const game = (you, foe = ["メガガルーラex", "ドロンチ"], opts = {}) => {
  const b = board(you, foe, { auto: { you: true }, ...opts });
  const { win, S } = b;
  return {
    ...b,
    units: (p) => Array.from(win.catalogEnergyUnits(S, p), (u) => (u.types.length === 8 ? "any" : Array.from(u.types).sort().join("/"))),
    can: (n) => win.legalMoves(S, "you").find((m) => m.type === "attack" && m.attackName === n).legal,
    attack(n) { const m = win.legalMoves(S, "you").find((x) => x.type === "attack" && x.attackName === n); const r = win.applyMove(S, { type: "attack", player: "you", attackIndex: m.attackIndex }); b.drain(); return r; },
    attach(n, target = { zone: "active" }) { const i = S.you.hand.findIndex((c) => c.name === n); const r = win.applyMove(S, { type: "attachEnergy", player: "you", handIndex: i, target, auto: true }); b.drain(); return r; },
    cpuMove() { const v = win.projectView(S, "you"); return win.cpuChooseAction(v, win.legalMoves(v, "you"), "you", {}); },
    // CPUが見る写し（projectView）の中のポケモンで点数を出す
    score(n, p, zone = "active") { const v = win.projectView(S, "you"); const q = zone === "active" ? v.you.active : v.you.bench[S.you.bench.indexOf(p)]; return win.cpuSpecialAttach(v, "you", n, q, zone, { missingType: 100, missingColorless: 45, deficitOne: 55, deficitMore: 25 }); },
  };
};
const answer = (b, ...labels) => {
  const p = b.S.pending;
  assert.ok(p, "選択待ちがない");
  const used = new Set();
  const sel = labels.map((l) => { const c = Array.from(p.candidates).find((x) => !used.has(x) && x.label.includes(l)); assert.ok(c, `${l} が無い: ${Array.from(p.candidates, (x) => x.label)}`); used.add(c); return c.value; });
  const r = b.win.applyMove(b.S, { type: "resolvePending", player: p.responder, selection: sel });
  b.drain();
  return r;
};

test("数え方: つけているポケモンの条件で、タイプと個数が変わる", () => {
  const on = (n, e) => { const b = game([{ n, e: [e] }]); return b.units(b.S.you.active); };
  assert.deepEqual(on("メガリザードンYex", "ネオアッパーエネルギー"), ["any", "any"]);
  assert.deepEqual(on("メガスターミーex", "ネオアッパーエネルギー"), ["colorless"]);
  assert.deepEqual(on("メガスターミーex", "イグニッションエネルギー"), ["colorless", "colorless", "colorless"]);
  assert.deepEqual(on("メガガルーラex", "イグニッションエネルギー"), ["colorless"]);
  assert.deepEqual(on("ケーシィ", "プリズムエネルギー"), ["any"]);
  assert.deepEqual(on("ユンゲラー", "プリズムエネルギー"), ["colorless"]);
  assert.deepEqual(on("メガスターミーex", "レガシーエネルギー"), ["any"]);
  assert.deepEqual(on("ロケット団のミュウツーex", "ロケット団エネルギー"), ["dark/psychic", "dark/psychic"]);
  assert.deepEqual(on("メガガルーラex", "ミストエネルギー"), ["colorless"]);
});

test("支払い: 2個ぶん・3個ぶんのカードでワザを使える。タイプが合わなければ使えない", () => {
  assert.equal(game([{ n: "メガスターミーex", e: ["イグニッションエネルギー"] }]).can("ネビュラビーム"), true);
  assert.equal(game([{ n: "メガスターミーex", e: ["イグニッションエネルギー"] }]).can("ジェットブロー"), false); // 水が要る
  assert.equal(game([{ n: "メガリザードンXex", e: ["ネオアッパーエネルギー"] }]).can("インフェルノX"), true);
  // 2個ぶんを、超2個／悪1個（と無色）のどちらとしても払える
  const pay = (costs) => { const b = game([{ n: "ロケット団のミュウツーex", e: ["ロケット団エネルギー"] }]); return b.win.catalogEnergyMissing(b.win.catalogEnergyUnits(b.S, b.S.you.active), costs).length; };
  assert.deepEqual([pay(["psychic", "psychic"]), pay(["dark", "dark"]), pay(["psychic", "dark"]), pay(["dark", "grass"])], [0, 0, 0, 1]);
});

test("メガニウム「おいしげる」: 自分の場の基本草だけが2個ぶん。重ならず、相手には働かない", () => {
  const b = game([{ n: "メガニウム", e: ["grass", "grass"] }, { n: "メガガルーラex", e: ["grass", "water"] }, "メガニウム"], [{ n: "メガガルーラex", e: ["grass"] }]);
  assert.equal(b.units(b.S.you.active).length, 4);
  assert.equal(b.can("ソーラービーム"), true);
  assert.deepEqual(b.units(b.S.you.bench[0]), ["grass", "grass", "water"]);
  assert.equal(b.units(b.S.cpu.active).length, 1);
  assert.equal(game([{ n: "メガニウム", e: ["grass", "grass"] }, "メガニウム"]).can("ソーラービーム"), true);
  const v = b.win.projectView(b.S, "cpu"); // 相手から見た盤面でも同じに数える
  assert.equal(b.win.catalogEnergyUnits(v, v.you.active).length, 4);
});

test("「個」で選ぶ効果: 2個ぶんのカード1枚で2個。余るカードは残す。「枚」はカードの枚数", () => {
  const b = game([{ n: "ゲッコウガex", e: ["water", "ネオアッパーエネルギー", "water"] }]);
  b.attack("ぶんしんれんだ");
  const left = b.units(b.S.you.active).length;
  assert.equal(left, 2); // 4個ぶんから、ちょうど2個
  assert.ok(b.S.cpu.active.dmg > 0 && b.S.cpu.bench.concat(b.S.cpu.trash).length > 0);
  const x = game([{ n: "メガリザードンXex", e: ["ネオアッパーエネルギー"] }]);
  x.attack("インフェルノX");
  assert.equal(x.S.cpu.active.dmg, 90); // 2個ぶんでも、トラッシュした枚数は1枚
});

test("「個」で選ぶ効果（人の操作）: 足りない選び方なら、残りを続けて選ぶ", () => {
  const b = game([{ n: "ゲッコウガex", e: ["water", "water", "ネオアッパーエネルギー"] }], undefined, { auto: { you: false } });
  b.attack("ぶんしんれんだ");
  assert.match(b.S.pending.catalogLabel, /あと2個ぶん/);
  assert.ok(Array.from(b.S.pending.candidates).some((c) => c.label === "【2個ぶん】ゲッコウガexについている ネオアッパーエネルギー"));
  answer(b, WATER);
  assert.match(b.S.pending.catalogLabel, /あと1個ぶん/);
  assert.equal(b.S.pending.candidates.length, 2); // もう選んだ1枚は出ない
  answer(b, WATER);
  assert.deepEqual(energies(b.S.you.active), ["ネオアッパーエネルギー"]);
});

test("ロケット団エネルギー: ロケット団のポケモンにしか手貼りできず、効果で別のポケモンについたらトラッシュ", () => {
  const N = "ロケット団エネルギー";
  const no = game(["メガガルーラex"], undefined, { hand: { you: [N] } });
  assert.equal(no.win.legalMoves(no.S, "you").find((m) => m.type === "attachEnergy").legal, false);
  assert.equal(no.cpuMove()?.type === "attachEnergy", false);
  const b = game(["メガガルーラex", "ロケット団のミュウツーex"], undefined, { hand: { you: [N] } });
  b.attach(N, { zone: "active" });
  assert.deepEqual([b.S.you.hand.length, b.S.you.active.energies.length], [1, 0]);
  b.attach(N, { zone: "bench", idx: 0 });
  assert.deepEqual(energies(b.S.you.bench[0]), [N]);
  b.win.attachEnergyToPoke(b.S.you.active, { name: N, kind: "energy" });
  assert.equal(b.S.you.active.energies.length, 0);
  assert.deepEqual(names(b.S.you.trash), [N]);
});

test("リッチエネルギー: 手札からつけると4枚引く。CPUは山札8枚以上のときだけつける", () => {
  const N = "リッチエネルギー";
  const b = game(["メガガルーラex"], undefined, { hand: { you: [N] } });
  b.attach(N);
  assert.equal(b.S.you.hand.length, 4);
  b.win.attachEnergyToPoke(b.S.you.active, { name: N, kind: "energy" }); // 効果でつけたときは引かない
  assert.equal(b.S.you.hand.length, 4);
  const few = game(["メガガルーラex"], undefined, { hand: { you: [N] }, deck: { you: fill([], 7) } });
  assert.equal(few.score(N, few.S.you.active), false);
  const ok = game(["メガガルーラex"], undefined, { hand: { you: [N] }, deck: { you: fill([], 8) } });
  assert.ok(ok.score(N, ok.S.you.active) > 0);
});

test("テレパス超エネルギー: 超ポケモンにつけたときだけ、超のたねを2枚までベンチへ", () => {
  const N = "テレパス超エネルギー", deck = { you: fill(["ケーシィ", "ラルトス", "ケーシィ", "メガガルーラex"]) };
  const b = game(["ケーシィ"], undefined, { hand: { you: [N] }, deck });
  b.attach(N);
  assert.equal(b.S.you.bench.length, 2);
  assert.ok(names(b.S.you.bench).every((n) => ["ケーシィ", "ラルトス"].includes(n)));
  const other = game(["メガガルーラex"], undefined, { hand: { you: [N] }, deck });
  other.attach(N);
  assert.deepEqual([other.S.you.bench.length, other.S.you.active.energies.length], [0, 1]);
});

test("手貼りの画面の操作でも、つけたときの効果が働く", () => {
  const b = game(["メガガルーラex"], undefined, { auto: { you: false }, hand: { you: ["リッチエネルギー"] } });
  b.win.startAttachSelection(0);
  b.win.applyMove(b.S, { type: "resolvePending", player: "you", selection: { zone: "active", idx: 0 } });
  b.drain();
  assert.deepEqual([b.S.you.active.energies.length, b.S.you.hand.length], [1, 4]);
});

test("イグニッションエネルギー: つけた側の番の終わりだけトラッシュ。CPUはこの番ワザを使えるようになるときだけ", () => {
  const N = "イグニッションエネルギー";
  const b = game([{ n: "メガスターミーex", e: [N, "water"] }], [{ n: "メガスターミーex", e: [N] }]);
  b.win.pokemonCheck(); // 自分の番の終わり
  assert.deepEqual(energies(b.S.you.active), [WATER]);
  assert.deepEqual(names(b.S.you.trash), [N]);
  assert.deepEqual(energies(b.S.cpu.active), [N]);
  const c = game(["メガスターミーex", "メガスターミーex"], undefined, { hand: { you: [N] } });
  assert.ok(c.score(N, c.S.you.active) > 0);
  assert.equal(c.score(N, c.S.you.bench[0], "bench"), false);
  // もう弱いワザが使えても、より強いワザに届くならつける。強いワザも使えるなら、つけない
  const up = (n, e) => { const g = game([{ n, e }], undefined, { hand: { you: [N] } }); return g.score(N, g.S.you.active); };
  assert.ok(up("メガスターミーex", ["water"]) > 0);
  assert.equal(up("メガスターミーex", ["water", "water", "water"]), false);
  const basic = game(["メガガルーラex"], undefined, { hand: { you: [N] } });
  assert.equal(basic.score(N, basic.S.you.active), false);
});

test("スパイクエネルギー: バトル場でワザのダメージを受けたら、ワザを使ったポケモンにダメカン2個。きぜつしても働く", () => {
  const N = "スパイクエネルギー", me = { n: "メガガルーラex", e: ["grass", "grass", "grass"] };
  const b = game([me], [{ n: "メガスターミーex", e: [N] }]);
  b.attack("マシンガンコンボ");
  assert.equal(b.S.you.active.dmg, 20);
  const ko = game([me], [{ n: "ケーシィ", e: [N, N] }, "ドロンチ"]);
  ko.attack("マシンガンコンボ");
  assert.equal(ko.S.you.active.dmg, 40);
  assert.equal(ko.S.you.prizes.length, 5);
  const bench = game([me], ["メガスターミーex", { n: "ドロンチ", e: [N] }]);
  bench.attack("マシンガンコンボ");
  assert.equal(bench.S.you.active.dmg, 0);
});

test("スパイクで、ワザを使ったポケモンがきぜつしたら、相手がサイドをとる（ワザのダメージによるきぜつではない）", () => {
  const b = game([{ n: "メガガルーラex", e: ["grass", "grass", "grass", "レガシーエネルギー"], dmg: 290 }, "ドロンチ"], [{ n: "メガスターミーex", e: ["スパイクエネルギー"] }]);
  b.attack("マシンガンコンボ");
  assert.equal(b.S.cpu.prizes.length, 3); // メガシンカexの3枚。レガシーは働かない
});

test("レガシーエネルギー: ワザのダメージできぜつしたら1枚少ない。対戦中1回だけ", () => {
  const N = "レガシーエネルギー", me = { n: "メガガルーラex", e: ["grass", "grass", "grass"] };
  const b = game([me], [{ n: "レシラムex", dmg: 100, e: [N] }, { n: "レシラムex", dmg: 100, e: [N] }]);
  b.attack("マシンガンコンボ");
  assert.equal(b.S.you.prizes.length, 5);
  assert.equal(b.win.projectView(b.S, "you").cpu.usedOncePerGame[N], true);
  if (!b.S.cpu.active) b.drain();
  b.S.phase = "自分の番"; b.S.turnActions = {};
  b.attack("マシンガンコンボ");
  assert.equal(b.S.you.prizes.length, 3); // 2回目は働かない
  const poison = game([me], [{ n: "レシラムex", dmg: 240, e: [N] }, "ドロンチ"]);
  poison.win.resolveKOCheckpoint("catalogEffect"); poison.drain();
  assert.equal(poison.S.you.prizes.length, 4); // ワザのダメージ以外
});

test("レガシーエネルギー: 効果の手順のダメージ（ベンチへのダメージ）できぜつしたときも働く", () => {
  const b = game([{ n: "ゲッコウガex", e: ["water", "water", "water"] }], [{ n: "メガスターミーex" }, { n: "レシラムex", dmg: 150, e: ["レガシーエネルギー"] }]);
  b.attack("ぶんしんれんだ");
  assert.equal(b.S.cpu.bench.length, 0);
  assert.equal(b.S.you.prizes.length, 5);
});

test("ブーメランエネルギー: 自分のワザの効果でトラッシュしたら、番が終わる前につけなおす", () => {
  const N = "ブーメランエネルギー";
  const b = game([{ n: "ゲッコウガex", e: ["water", N, N] }]);
  b.attack("ぶんしんれんだ");
  assert.equal(b.S.you.active.energies.length, 3 - names(b.S.you.trash).filter((n) => n === WATER).length);
  assert.equal(names(b.S.you.trash).includes(N), false);
  const all = game([{ n: "シロナのガブリアスex", e: ["fighting", "fighting", N] }]);
  all.attack("リューノバスター");
  assert.deepEqual(energies(all.S.you.active), [N]);
  const foe = game(["メガガルーラex"], [{ n: "メガスターミーex", e: [N] }], { hand: { you: ["クラッシュハンマー"] } });
  foe.win.Math.random = () => 0.99; // どちらの面でも、ワザではないので戻らない
  foe.win.applyMove(foe.S, { type: "playTrainer", player: "you", handIndex: 0, auto: true }); foe.drain();
  assert.equal(names(foe.S.cpu.trash).includes(N) && foe.S.cpu.active.energies.length > 0, false);
});

test("ロック闘エネルギー: 闘ポケモンだけ、相手のワザの効果を受けない", () => {
  const N = "ロック闘エネルギー";
  const b = game([{ n: "メガルカリオex", e: [N] }, { n: "メガガルーラex", e: [N] }]);
  const prevented = (p, k) => !!b.win.catalogAttackPrevented(p, "cpu", k, b.S.cpu.active);
  assert.equal(prevented(b.S.you.active, "effect"), true);
  assert.equal(prevented(b.S.you.active, "damage"), false);
  assert.equal(prevented(b.S.you.bench[0], "effect"), false);
  // 相手のワザで、ついているエネルギーをトラッシュされない（ミストエネルギーも同じ）。グッズなら選べる
  const bite = (n, e) => { const g = game([{ n: "サケブシッポex", e: ["psychic", "psychic", "psychic"] }], [{ n, e: [e] }, "ドロンチ"]); g.attack("かみくだく"); return g.S.cpu.active.energies.length; };
  assert.deepEqual([bite("メガルカリオex", N), bite("メガガルーラex", N), bite("メガガルーラex", "ミストエネルギー"), bite("メガガルーラex", "grass")], [1, 0, 1, 0]);
  // 相手のワザで入れ替えさせられない
  const push = (n, e) => { const g = game([{ n: "ベイリーフ", e: ["grass", "grass", "grass"] }], [{ n, e: [e] }, "ドロンチ"]); g.attack("つきとばす"); return g.S.cpu.active.name; };
  assert.deepEqual([push("メガルカリオex", N), push("メガガルーラex", N), push("メガガルーラex", "ミストエネルギー")], ["メガルカリオex", "ドロンチ", "メガガルーラex"]);
  const shift = game([{ n: "リグレー", e: ["psychic"] }], [{ n: "メガガルーラex", e: ["grass"] }, { n: "メガルカリオex", e: [N] }]);
  shift.attack("ちょっとずらす");
  assert.deepEqual([shift.S.cpu.active.energies.length, shift.S.cpu.bench[0].energies.length], [1, 1]);
});

test("グロウ草エネルギー: 草ポケモンだけ最大HP+20。枚数ぶん重なり、はずれたら戻る", () => {
  const N = "グロウ草エネルギー";
  const b = game([{ n: "フシギダネ", e: [N, N] }, { n: "ケーシィ", e: [N] }]);
  assert.equal(b.S.you.active.hp, 120);
  assert.equal(b.S.you.bench[0].hp, 40);
  b.S.you.active.energies.pop();
  b.win.catalogRefreshMaxHp(b.S);
  assert.equal(b.S.you.active.hp, 100);
  const hand = game(["フシギダネ"], undefined, { hand: { you: [N] } });
  hand.attach(N);
  assert.equal(hand.S.you.active.hp, 100);
});

test("CPU: 2個ぶんのエネルギーは、ワザに届くポケモンにつける。基本エネルギーの点数は変わらない", () => {
  const N = "ネオアッパーエネルギー";
  const b = game(["メガガルーラex", "メガリザードンXex"], undefined, { hand: { you: [N] } });
  assert.ok(b.score(N, b.S.you.bench[0], "bench") > b.score(N, b.S.you.active));
  assert.equal(b.score(GRASS, b.S.you.active), null);
});

test("検証器: 特殊エネルギーの宣言の誤りを見つける", () => {
  const eff = (modify, appliesTo = "$host") => validateContinuousEffect({ kind: "modifier", appliesTo, modify, duration: "whileSourceInPlay" }).ok;
  assert.equal(eff({ field: "energyProvision", operation: "countsAs", value: { types: ["any"], count: 2, hostFilter: { stage: "stage2" } } }), true);
  assert.equal(eff({ field: "energyProvision", operation: "countsAs", value: { types: [], count: 2 } }), false);
  assert.equal(eff({ field: "energyProvision", operation: "countsAs", value: { types: ["any"], count: 0 } }), false);
  assert.equal(eff({ field: "energyProvision", operation: "multiply", value: { energyName: GRASS, factor: 1 } }, "$self"), false);
  assert.equal(eff({ field: "energyAttachment", operation: "restrict", value: {} }), false);
  assert.equal(eff({ field: "maxHp", operation: "add", value: { amount: 20, oncePerGame: true } }), false);
  assert.equal(validateTrigger({ type: "on_attach", window: "immediate", hostFilter: { types: ["psychic"] } }).ok, true);
  assert.equal(validateTrigger({ type: "turn_end", window: "phaseWindow", hostFilter: { types: ["psychic"] } }).ok, false);
  assert.equal(validateTrigger({ type: "on_damaged", window: "afterAttackEffectsBeforeKnockOutCheck", hostZone: "hand" }).ok, false);
});

test("特殊エネルギーで、プログラムも継続効果も無い行動は残っていない", () => {
  const ids = new Set(SEED.definitions.filter((d) => d.subCategory === "特殊エネルギー").map((d) => d.definitionId));
  assert.deepEqual(SEED.actions.filter((a) => ids.has(a.definitionId) && !a.effectProgram && !a.continuousEffects).map((a) => a.id), []);
});

test("画面で作ったデッキの特殊エネルギーも、エネルギーとして手札に入る", () => {
  const { win } = game(["ドロンチ"]);
  for (const d of SEED.definitions) if (d.category === "energy") assert.equal(win.kindOfName(d.name), "energy", d.name);
  assert.equal(win.kindOfName("ボスの指令"), "trainer");
  // 以前の版で trainer として保存したデッキ
  assert.deepEqual(Array.from(win.expandCounts([{ name: "リッチエネルギー", count: 1, kind: "trainer" }]), (c) => c.kind), ["energy"]);
});
