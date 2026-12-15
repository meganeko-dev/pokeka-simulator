// エンジン拡張 第2弾 2b で宣言した18行動と、ミツルの思いやりの判定。盤面で動かして確かめる。
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const E = (t, n) => Array(n).fill(t);
const both = (b, n, want, msg) => { assert.equal(b.dmg(n), want, msg); assert.equal(b.est(n), want, `${msg}（CPUの見積もり）`); };
const idx = (b, p, n) => b.win.pk(p).attacks.findIndex((a) => a.n === n);
const moves = (b, k = "you") => b.win.legalMoves(b.win.projectView(b.S, k), k);
const trainer = (b, name, k = "you") => moves(b, k).find((m) => m.type === "playTrainer" && m.cardName === name);
const play = (b, name) => { b.win.executeMove({ ...trainer(b, name), auto: true }); b.drain(); };
const pick = (b, test) => b.win.completePending([b.S.pending.candidates.find((c) => test(c.value, c)).value]);
const GABU = "シロナのガブリアスex", DIVE = "スクリューダイブ";

test("ブレイブバングル・マキシマムベルト・くさりもち", () => {
  // ドロンチのワザは、弱点・抵抗力の無い相手で比べる
  const at = (tool, me, foe, o = {}) => {
    const b = board([{ n: me, e: E("colorless", 0), tool }], [foe], o);
    if (o.poison) b.S.you.active.conditions = ["poisoned"];
    return b.win.catalogDamageBonus(b.S, "you", b.S.you.active, o.zone || "active");
  };
  assert.equal(at("ブレイブバングル", "ドロンチ", "ドラパルトex"), 30);
  assert.equal(at("ブレイブバングル", "ドロンチ", "ドロンチ"), 0, "ポケモンexでない相手");
  assert.equal(at("ブレイブバングル", GABU, "ドラパルトex"), 0, "ルールを持つポケモンにつけた");
  assert.equal(at("マキシマムベルト", GABU, "ドラパルトex"), 50);
  assert.equal(at("マキシマムベルト", GABU, "ドラパルトex", { zone: "bench" }), 0, "ベンチへのダメージ");
  assert.equal(at("マキシマムベルト", GABU, "ドラパルトex", { stadium: "ジャミングタワー" }), 0, "ジャミングタワー");
  assert.equal(at("くさりもち", GABU, "ドロンチ"), 0, "どくでない");
  assert.equal(at("くさりもち", GABU, "ドロンチ", { poison: true }), 40);
  const b = board([{ n: GABU, e: ["fighting"], tool: "マキシマムベルト" }], ["ドラパルトex"]);
  both(b, DIVE, 150, "マキシマムベルト");
});

test("とくちゅうチョッキ: メガシンカexから受けるワザのダメージが−60。メガシンカexにつけても働かない。ネビュラビームは無視する", () => {
  const cut = (me, foe, o) => { const b = board([foe], [{ n: me, tool: "とくちゅうチョッキ" }], o); return b.win.catalogDamageReduction(b.S, "you", b.S.you.active, b.S.cpu.active); };
  assert.equal(cut("ドラパルトex", "メガガルーラex"), 60);
  assert.equal(cut("ドラパルトex", "メガヤンマex"), 0, "メガヤンマexはメガシンカexではない");
  assert.equal(cut("メガガルーラex", "メガガルーラex"), 0);
  assert.equal(cut("ドラパルトex", "メガガルーラex", { stadium: "ジャミングタワー" }), 0);
  const nebula = (tool) => { const b = board([{ n: "メガスターミーex", e: E("water", 3) }], [{ n: "ドラパルトex", tool }]); return [b.dmg("ネビュラビーム"), b.est("ネビュラビーム"), b.dmg("ジェットブロー"), b.est("ジェットブロー")]; };
  const [n0, m0, j0, k0] = nebula(null), [n1, m1, j1, k1] = nebula("とくちゅうチョッキ");
  assert.deepEqual([n1, m1], [n0, m0], "ネビュラビームは軽減を無視する");
  assert.deepEqual([j1, k1], [j0 - 60, k0 - 60]);
});

test("プロテクトチャージ・ガイアウェーブ・アイアンフェザー: ワザを使うと、次の相手の番の軽減が登録される", () => {
  for (const [n, atk, e, amount] of [["ゲノセクトex", "プロテクトチャージ", E("metal", 3), 30], ["メガジガルデex", "ガイアウェーブ", E("fighting", 3), 30], ["エンペルトex", "アイアンフェザー", E("metal", 3), 60]]) {
    const b = board([{ n, e }], ["メガガルーラex", "ドロンチ"], { auto: { you: true } });
    const me = b.S.you.active;
    b.win.execAttack(idx(b, n, atk));
    assert.equal(me.__damageReductions?.length, 1, n);
    const at = me.__damageReductions[0].oppAtSet;
    b.S.phase = "相手の番"; b.S.cpu.ownTurns = at + 1;
    assert.equal(b.win.catalogDamageReduction(b.S, "cpu", b.S.cpu.active, me), amount, n);
    b.S.cpu.ownTurns = at + 2;
    assert.equal(b.win.catalogDamageReduction(b.S, "cpu", b.S.cpu.active, me), 0, n + ": その次の番");
  }
});

test("からておうの稽古: この番だけ、ポケモンexへのダメージ+40。CPUはきぜつさせられるときに高い点数で使う", () => {
  const mk = (dmg, foe = "ドラパルトex") => board([{ n: GABU, e: ["fighting"] }], [{ n: foe, dmg }], { hand: { you: ["からておうの稽古"] }, auto: { you: true } });
  const b = mk(0);
  play(b, "からておうの稽古");
  both(b, DIVE, 140, "使った番");
  assert.equal(b.S.you.supporterUsed, true);
  b.S.you.ownTurns++;
  both(b, DIVE, 100, "次の自分の番");
  const hp = b.S.cpu.active.hp, s = (x) => x.win.cpuSupporterScore(x.win.projectView(x.S, "you"), "you", "からておうの稽古", moves(x));
  assert.ok(s(mk(hp - 120)) > s(mk(0)), "使えばきぜつさせられる");
  assert.ok(s(mk(0)) > 0);
  assert.equal(s(mk(hp - 100)), -1, "使わなくてもきぜつさせられる");
  assert.equal(s(mk(0, "ドロンチ")), -1, "ポケモンexでない相手");
});

test("コルニの本気: メガシンカexだけ、相手がとったサイド1枚につき+20", () => {
  const b = board(["メガガルーラex", GABU], ["ドロンチ"], { hand: { you: ["コルニの本気"] }, prizes: { you: 6, cpu: 3 }, auto: { you: true } });
  play(b, "コルニの本気");
  assert.equal(b.win.catalogDamageBonus(b.S, "you", b.S.you.active, "active"), 60);
  assert.equal(b.win.catalogDamageBonus(b.S, "you", b.S.you.bench[0], "active"), 0);
});

test("いしずえのかまえ: 特性を持つポケモンからワザのダメージを受けない。特性がなくなっていれば受ける", () => {
  const hit = (n, e, atk, o) => { const b = board([{ n, e }], ["オーガポンex（いしずえのめん）"], o); return [!!b.win.catalogAttackPrevented(b.S.cpu.active, "you", "damage"), b.dmg(atk)]; };
  const dra = ["fire", "psychic"], A = (n) => board([n], ["ドロンチ"]).win.pk(n).attacks.find((a) => a.dmg).n;
  assert.deepEqual(hit("ドロンチ", dra, A("ドロンチ")), [true, 0]);
  assert.equal(hit(GABU, ["fighting"], DIVE)[0], !!board([GABU], ["ドロンチ"]).win.pk(GABU).ability);
  assert.equal(hit("ドロンチ", dra, A("ドロンチ"), { stadium: "伝説の溶岩洞（左）" })[0], false);
});

const BAKE = (n) => Array(n).fill("ジュペッタ");
test("ばけがくれの3行動: トラッシュの枚数で働く", () => {
  const maccha = (n) => { const b = board([{ n: "ヤバソチャ", e: ["grass"] }], ["メガガルーラex", "ドラパルトex"], { trash: { you: BAKE(n) }, auto: { you: true } }); const est = b.est("まっちゃスピン"); b.win.execAttack(idx(b, "ヤバソチャ", "まっちゃスピン")); b.drain(); return [est, b.S.cpu.active.dmg, b.S.cpu.bench[0].dmg]; };
  assert.deepEqual(maccha(6), [40, 40, 40]);
  assert.deepEqual(maccha(5), [0, 0, 0]);
  const soul = (n) => { const b = board([{ n: "ミカルゲ", e: ["psychic"] }], [{ n: "メガガルーラex", dmg: 50 }, { n: "ドラパルトex", dmg: 20 }, "ドロンチ"], { trash: { you: BAKE(n) }, auto: { you: true } }); const est = b.est("たましいエンド"); b.win.execAttack(idx(b, "ミカルゲ", "たましいエンド")); b.drain(); return [est, b.S.cpu.active.dmg, b.S.cpu.bench[0].dmg, b.S.cpu.bench[1].dmg]; };
  assert.deepEqual(soul(13), [150, 200, 80, 0]);
  assert.deepEqual(soul(12), [0, 50, 20, 0]);
  both(board([{ n: "ダダリン", e: ["psychic"] }], ["メガルカリオex"], { trash: { you: BAKE(3) } }), "むねんのイカリ", board(["ダダリン"], ["メガルカリオex"]).dmg("むねんのイカリ"), "3枚");
  const b4 = board([{ n: "ダダリン", e: ["psychic"] }], ["ドロンチ"], { trash: { you: BAKE(4) } });
  both(b4, "むねんのイカリ", 170, "4枚");
});

test("パニッシュニードル: 相手の場の、特性を持つポケモンの数×50を足す", () => {
  const b = board([{ n: "ノクタス", e: ["grass"] }], ["ドロンチ", "シロナのロズレイド", "ヒトモシ"]);
  const n = [b.S.cpu.active, ...b.S.cpu.bench].filter((p) => b.win.pk(p.name).ability).length;
  assert.ok(n >= 2);
  both(b, "パニッシュニードル", 10 + 50 * n, `${n}匹`);
  const c = board([{ n: "ノクタス", e: ["grass"] }], ["ドロンチ", "シロナのロズレイド"], { stadium: "伝説の溶岩洞（左）" });
  both(c, "パニッシュニードル", 10, "特性がなくなっている");
});

const ability = (b, name, k = "you") => moves(b, k).find((m) => m.type === "useAbility" && m.cardName === name);
test("ドンドンだいこ: バトルポケモンが「おまつりおんど」を持つときだけ、山札の好きなカード1枚を見せて手札へ", () => {
  const mk = (act, bench) => board([act, ...bench], ["ドロンチ"], { deck: { you: ["ボスの指令", "ドロンチ", "基本草エネルギー"] } });
  assert.equal(ability(mk("ドロンチ", ["バチンキー"]), "バチンキー").legal, false);
  const b = mk("カミッチュ", ["バチンキー"]);
  assert.equal(ability(b, "バチンキー").legal, true);
  b.win.executeMove(ability(b, "バチンキー"));
  assert.equal(b.S.pending.min, 1, "必ず1枚選ぶ");
  pick(b, (v) => v.name === "ボスの指令");
  assert.deepEqual(b.S.you.hand.map((c) => c.name), ["ボスの指令"]);
  assert.ok(b.log().some((l) => l.includes("ボスの指令")));
  assert.equal(b.S.you.deck.length, 2);
  assert.ok(!ability(b, "バチンキー")?.legal, "番に1回");
});

test("エキサイトターボ: 炎のメガシンカexがいれば、手札の基本炎エネルギーがあるだけ何回でも使える", () => {
  const mk = (active, hand) => board([active, "オドリドリex", "ドロンチ"], ["ドロンチ"], { hand: { you: hand } });
  const F = "基本炎エネルギー";
  assert.equal(ability(mk("ドロンチ", [F]), "オドリドリex").legal, false, "オドリドリex自身では条件を満たさない");
  assert.equal(ability(mk("メガリザードンXex", ["基本草エネルギー"]), "オドリドリex").legal, false);
  const b = mk("メガリザードンXex", [F, F]);
  for (let i = 1; i <= 2; i++) {
    b.win.executeMove(ability(b, "オドリドリex"));
    for (let k = 0; k < 4 && b.S.pending; k++) pick(b, (v) => v.name === F || v.name === "オドリドリex");
    assert.equal(b.S.you.bench[0].energies.length, i);
  }
  assert.equal(b.S.you.bench[1].energies.length, 0);
  assert.equal(ability(b, "オドリドリex").legal, false, "手札に無くなれば使えない");
});

test("ジャンボアイス: エネルギー3個以上のバトルポケモンを80回復", () => {
  const mk = (n, dmg) => board([{ n: GABU, e: E("fighting", n), dmg }], ["ドロンチ"], { hand: { you: ["ジャンボアイス"] }, auto: { you: true } });
  assert.equal(trainer(mk(2, 100), "ジャンボアイス").legal, false);
  assert.equal(trainer(mk(3, 0), "ジャンボアイス").legal, false);
  const b = mk(3, 100); play(b, "ジャンボアイス");
  assert.equal(b.S.you.active.dmg, 20);
  assert.deepEqual(b.S.you.trash.map((c) => c.name), ["ジャンボアイス"]);
});

test("ロケット団のアポロ: ロケット団のポケモンがきぜつしたときだけ。自分5枚、相手3枚に引き直す", () => {
  const mk = (ko) => { const b = board(["ドロンチ"], ["ドロンチ"], { turn: "cpu", hand: { you: ["ロケット団のアポロ", "ドロンチ"], cpu: E("ドロンチ", 6) }, auto: { you: true } }); b.win.recordPokemonKo("you", false, "attackDamage", ko); b.S.phase = "自分の番"; b.S.you.ownTurns++; return b; };
  assert.equal(trainer(mk("ドロンチ"), "ロケット団のアポロ").legal, false);
  const b = mk("ロケット団のデルビル"); assert.equal(trainer(b, "ロケット団のアポロ").legal, true);
  play(b, "ロケット団のアポロ");
  assert.equal(b.S.you.hand.length, 5);
  assert.equal(b.S.cpu.hand.length, 3);
  assert.equal(b.S.you.deck.length + b.S.you.hand.length, 21);
});

test("ミツルの思いやり: メガヤンマexには使えない（不具合7）", () => {
  const ok = (n) => trainer(board([{ n, dmg: 100 }], ["ドロンチ"], { hand: { you: ["ミツルの思いやり"] } }), "ミツルの思いやり").legal;
  assert.equal(ok("メガヤンマex"), false);
  assert.equal(ok("メガガルーラex"), true);
});

test("ダメージのどうぐ: CPUは、効果のある相手だけにつける", () => {
  const sc = (tool, me, foe, zone = "active") => { const b = board([me, me], [foe]); const v = b.win.projectView(b.S, "you"); return b.win.cpuDamageToolScore(v, "you", { cardName: tool, targetZone: zone, targetIdx: 0 }, v.you.active, 999); };
  assert.equal(sc("ブレイブバングル", GABU, "ドラパルトex"), -1);
  assert.equal(sc("ブレイブバングル", "ドロンチ", "ドロンチ"), -1);
  assert.ok(sc("マキシマムベルト", GABU, "ドラパルトex") > sc("マキシマムベルト", GABU, "ドラパルトex", "bench"));
  assert.equal(sc("とくちゅうチョッキ", "メガガルーラex", "メガガルーラex"), -1);
  assert.equal(sc("ヒーローマント", GABU, "ドロンチ"), 999, "ほかのどうぐの点数は変えない");
});
