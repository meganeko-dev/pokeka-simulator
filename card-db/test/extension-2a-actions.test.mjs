// エンジン拡張 第2弾 2a: 残り32行動（seed の宣言をエンジンで動かす）
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const E = (t, n) => Array(n).fill(t);
const names = (a) => Array.from(a, (c) => c.name).sort();
const idx = (b, n) => b.win.pk(b.S.you.active.name).attacks.findIndex((a) => a.n === n);
const energyTotal = (sd) => [sd.active, ...sd.bench].reduce((n, p) => n + p.energies.length, 0);
/** you のワザを自動側として使い、相手の番が始まる前の盤面を返す */
const attack = (b, n) => { b.win.execAttack(idx(b, n)); return b; };
const autoYou = { auto: { you: true } };

// 弱点が関わらないよう、相手は種類ごとに選ぶ。[ワザ, 自分の場, 相手の場, 盤面, 期待するダメージ]
test("数を数えるワザ: ダメージと、CPUの見積もり", () => {
  const G = "メガガルーラex", D = "ドロンチ";
  const rows = [
    ["イライラバースト", ["モモワロウex"], [D], { prizes: { you: 6, cpu: 4 } }, 120],
    ["パワーレイジ", [{ n: "Nのレシラム", dmg: 40 }], [G], {}, 80],
    ["バックドラフト", ["Nのヒヒダルマ"], [G], { trash: { cpu: ["基本炎エネルギー", "基本草エネルギー", "ミストエネルギー", D] } }, 60],
    ["がっつく", ["メガクチートex"], [G], { prizes: { you: 3, cpu: 6 } }, 240],
    ["ジャイアントブーケ", [{ n: "メガメガニウムex", e: ["grass", "grass", "fire"] }], [G], {}, 170],
    ["うらみぶし", ["メガユキメノコex"], [G], { hand: { cpu: E(D, 5) } }, 250],
    ["Rコマンド", ["ロケット団のポリゴン2"], [D], { trash: { you: ["ロケット団のアテナ", "ロケット団のサカキ", "ハイダイ", "ロケット団のレシーバー"] } }, 40],
    ["レイジングハンマー", [{ n: "ジュラルドン", dmg: 50 }], [G], {}, 130],
    ["まくしなぐる", ["アラブルタケ"], [{ n: G, dmg: 30 }], {}, 200],
    ["メガシンフォニア", [{ n: "メガサーナイトex", e: ["psychic"] }, { n: D, e: ["psychic", "fire"] }], [G], {}, 100],
    ["しんえんほむら", ["ソウブレイズex"], [G], { trash: { you: ["基本炎エネルギー", "ミストエネルギー", D] } }, 70],
    ["みつあめストーム", [{ n: "カミツオロチex", e: ["grass"] }, { n: D, e: ["grass", "grass"] }], [G], {}, 120],
    ["バディブラスト", ["ヒビキのバクフーン"], [G], { trash: { you: E("ヒビキの冒険", 2) } }, 160],
    ["マインドルーラー", ["シャンデラ"], [G], { hand: { cpu: E(D, 4) } }, 120],
    ["ロケットラッシュ", ["ロケット団のワナイダー", "ロケット団のニューラ", D], [G], {}, 60],
  ];
  for (const [atk, you, cpu, opts, want] of rows) {
    const b = board(you, cpu, opts);
    assert.ok(idx(b, atk) >= 0, atk);
    const raw = b.win.evalCatalogDamageFormula(b.attackOf(b.S.you.active, atk).formula, b.attackOf(b.S.you.active, atk).dmg, b.S.you, b.S.cpu, b.attackOf(b.S.you.active, atk)).dmg;
    assert.equal(raw, want, atk);
    assert.equal(b.est(atk), b.dmg(atk), atk + " の見積もりは本番と同じ");
  }
});

test("ファントムメイズ: にげるコストの変わった後の値×50", () => {
  const b = board(["メガシャンデラex"], ["メガガルーラex"]);
  const cost = () => b.win.catalogRetreatCost(b.S, "cpu", b.S.cpu.active);
  assert.equal(b.dmg("ファントムメイズ"), 130 + 50 * cost());
  const before = cost(); b.S.cpu.active.tool = { name: "ふうせん", kind: "trainer" };
  assert.ok(cost() < before);
  assert.equal(b.dmg("ファントムメイズ"), 130 + 50 * cost());
});

test("レイジングカース: ベンチの「シロナの」だけを数え、弱点を計算しない", () => {
  const b = board([{ n: "シロナのミカルゲ", dmg: 30 }, { n: "シロナのガブリアスex", dmg: 120 }, { n: "ドロンチ", dmg: 50 }], ["メガガルーラex"]);
  assert.equal(b.dmg("レイジングカース"), 120);
  assert.equal(b.win.catalogAttackMeta(b.attackOf(b.S.you.active, "レイジングカース")).ignoreWeakness, true);
});

test("ハンドパワー: 手札×2個のダメカンをのせる。見積もりも同じ", () => {
  const b = board([{ n: "フーディン", e: ["psychic"] }], ["メガガルーラex", "ドロンチ"], { hand: { you: E("ドロンチ", 7) }, ...autoYou });
  assert.equal(b.est("ハンドパワー"), 140);
  attack(b, "ハンドパワー");
  assert.equal(b.S.cpu.active.dmg, 140);
});

test("ハンドパワー: ワザの効果を受けないポケモンにはのらない", () => {
  const b = board([{ n: "フーディン", e: ["psychic"] }], [{ n: "メガガルーラex", e: ["ミストエネルギー"] }], { hand: { you: E("ドロンチ", 3) }, ...autoYou });
  assert.equal(attack(b, "ハンドパワー").S.cpu.active.dmg, 0);
});

test("メタリックハンマー（自動）: きぜつさせられるときだけ鋼3個をトラッシュする", () => {
  const mk = (dmg) => board([{ n: "メタグロス", e: [...E("metal", 3), "fire"] }], [{ n: "メガガルーラex", dmg }, "ドロンチ"], autoYou);
  const hp = mk(0).S.cpu.active.hp;
  const full = mk(0); assert.equal(full.est("メタリックハンマー"), hp <= 300 ? 300 : 150);
  const ko = mk(hp - 250);
  assert.equal(ko.est("メタリックハンマー"), 300);
  attack(ko, "メタリックハンマー");
  assert.equal(ko.S.you.trash.length, 3);
  assert.ok(ko.log().some((l) => l.includes("300 ダメージ")), "トラッシュした後もワザが最後まで進む");
  const easy = attack(mk(hp - 100), "メタリックハンマー");
  assert.equal(easy.S.you.trash.length, 0, "150で足りるなら使わない");
});

test("メタリックハンマー（人）: 3個選べば300、断れば150。鋼が3個ないと足せない", () => {
  const mk = (e) => board([{ n: "メタグロス", e }], ["メガフシギバナex", "ドロンチ"]);
  for (const use of [true, false]) {
    const b = mk([...E("metal", 3), "fire"]); attack(b, "メタリックハンマー");
    const c = Array.from(b.S.pending.candidates), metal = c.filter((x) => x.value !== "__decline__");
    assert.equal(metal.length, 3);
    assert.equal(b.S.pending.min, 3, "1〜2個だけは選べない");
    b.win.completePending(use ? metal.map((x) => x.value) : ["__decline__"]);
    assert.equal(b.S.cpu.active.dmg, use ? 300 : 150);
    assert.equal(energyTotal(b.S.you), use ? 1 : 4);
  }
  const few = attack(mk([...E("metal", 2), ...E("プリズムエネルギー", 2)]), "メタリックハンマー");
  assert.equal(few.S.pending, null);
});

test("メタリックハンマー（CPUの番）: トラッシュした後もダメージが入る", () => {
  const hp = board(["ドロンチ"], ["メガガルーラex"]).S.cpu.active.hp;
  const b = board([{ n: "メガガルーラex", dmg: hp - 250 }, "ドロンチ"], [{ n: "メタグロス", e: [...E("metal", 3), "fire"] }], { turn: "cpu" });
  b.win.execCpuAttack(b.win.pk("メタグロス").attacks.findIndex((a) => a.n === "メタリックハンマー"));
  assert.ok(b.log().some((l) => l.includes("300 ダメージ")));
  assert.equal(b.S.cpu.trash.length, 3);
});

test("ロケットフェザー: 選んだ枚数×60（人は好きなだけ、自動はきぜつに足りる分だけ）", () => {
  const hand = { you: [...E("ロケット団のアテナ", 3), "ハイダイ", "ロケット団のレシーバー"] }, me = { n: "ロケット団のドンカラス", e: E("dark", 2) };
  const h = board([me], ["メガガルーラex", "ドロンチ"], { hand }); attack(h, "ロケットフェザー");
  assert.equal(h.S.pending.candidates.length, 3, "「ロケット団」とつくサポートだけ");
  h.win.completePending(Array.from(h.S.pending.candidates).slice(0, 2).map((c) => c.value));
  assert.equal(h.S.cpu.active.dmg, 120);
  assert.equal(h.S.you.trash.length, 2);
  const left = board(["ドロンチ"], ["メガガルーラex"]).S.cpu.active.hp - 100;
  const a = board([me], [{ n: "メガガルーラex", dmg: left }, "ドロンチ"], { hand, ...autoYou });
  assert.equal(a.est("ロケットフェザー"), 120);
  attack(a, "ロケットフェザー");
  assert.equal(a.S.you.trash.length, 2);
});

test("ねくびをかく: 選んだベンチ1匹に、そのダメカンの数×20。自動はきぜつさせられる相手を選ぶ", () => {
  const b = board([{ n: "ロケット団のニューラ", e: E("dark", 2) }], [{ n: "メガガルーラex", dmg: 90 }, "ドロンチ", { n: "ドロンチ", dmg: 40 }], autoYou);
  attack(b, "ねくびをかく");
  assert.equal(b.S.cpu.active.dmg, 90);
  const hurt = Array.from(b.S.cpu.bench).map((p) => p.dmg);
  assert.ok(hurt.length === 1 || hurt[1] === 120, JSON.stringify(hurt));
  assert.equal(hurt[0], 0);
});

test("スクリューダイブ: 手札6枚まで引く。人は断れる", () => {
  const mk = (o) => board([{ n: "シロナのガブリアスex", e: ["fighting"] }], ["メガガルーラex", "ドロンチ"], { hand: { you: E("ドロンチ", 2) }, ...o });
  assert.equal(attack(mk(autoYou), "スクリューダイブ").S.you.hand.length, 6);
  assert.equal(attack(mk({ ...autoYou, deck: { you: E("ドロンチ", 5) } }), "スクリューダイブ").S.you.hand.length, 2, "山札が少なければ引かない");
  for (const [v, n] of [["__use__", 6], ["__decline__", 2]]) {
    const b = attack(mk({}), "スクリューダイブ");
    assert.match(b.S.pending.catalogLabel, /使いますか/);
    b.win.completePending([v]);
    assert.equal(b.S.you.hand.length, n);
  }
});

const play = (name, you, opts = {}, cpu = ["メガガルーラex"]) => { const b = board(you, cpu, { ...autoYou, ...opts }); b.win.applyTrainer(name, "you"); b.drain(); return b; };

test("サーファー: 入れ替えてから手札5枚まで引く", () => {
  const b = play("サーファー", ["ドロンチ", "メガガルーラex"], { hand: { you: ["ドロンチ"] } });
  assert.equal(b.S.you.active.name, "メガガルーラex");
  assert.equal(b.S.you.hand.length, 5);
  assert.equal(play("サーファー", ["ドロンチ", "メガガルーラex"], { hand: { you: E("ドロンチ", 7) } }).S.you.hand.length, 7, "すでに多ければ引かない");
});

test("ロケット団のアテナ: 場の全員が「ロケット団の」なら8枚、ちがえば5枚", () => {
  assert.equal(play("ロケット団のアテナ", ["ロケット団のニューラ", "ロケット団のワナイダー"]).S.you.hand.length, 8);
  assert.equal(play("ロケット団のアテナ", ["ロケット団のニューラ", "ドロンチ"]).S.you.hand.length, 5);
});

test("おいしいおむすび: 30＋トラッシュの同名×30（使った1枚はのぞく）", () => {
  const heal = (n) => play("おいしいおむすび", [{ n: "メガガルーラex", dmg: 200 }], { trash: { you: E("おいしいおむすび", n) } }).S.you.active.dmg;
  assert.equal(heal(1), 170, "使った1枚だけ");
  assert.equal(heal(3), 110);
});

const DECK = [...E("基本草エネルギー", 10), "ジャッジマン", "シャリタツ", "基本鋼エネルギー", "メガメガニウムex", "ハイダイ", "基本鋼エネルギー", "ドロンチ"];
test("山札を見るグッズ・サポート（自動）", () => {
  const go = (n) => play(n, ["メガガルーラex"], { deck: { you: DECK } }).S.you;
  const gear = go("ポケギア3.0"); assert.equal(gear.hand.length, 1); assert.ok(["ジャッジマン", "ハイダイ"].includes(gear.hand[0].name));
  assert.deepEqual(names(go("ロトりぼう").hand), ["ハイダイ"]);
  assert.deepEqual(names(go("むしとりセット").hand), ["メガメガニウムex"], "上から7枚の草ポケモンか基本草エネルギー");
  const h = go("ハッサク"); assert.equal(h.hand.length, 3); assert.equal(h.deck.length, 14); assert.equal(h.trash.length, 0);
  const g = go("探検家の先導"); assert.equal(g.hand.length, 2); assert.equal(g.trash.length, 4); assert.equal(g.deck.length, 11);
});

test("ハッサク（人）: 1〜3枚", () => {
  const b = board(["メガガルーラex"], ["ドロンチ"], { deck: { you: DECK } }); b.win.applyTrainer("ハッサク", "you");
  assert.deepEqual([b.S.pending.min, b.S.pending.max], [1, 3]);
});

test("きゃくよせ: バトル場にいるときだけ使える", () => {
  const st = (you, i) => { const b = board(you, ["ドロンチ"], { deck: { you: DECK } }); const p = i < 0 ? b.S.you.active : b.S.you.bench[i]; return b.win.abilityMoveState(b.S, "you", p, i < 0 ? "active" : "bench"); };
  assert.equal(st(["シャリタツ", "ドロンチ"], -1).ok, true);
  assert.equal(st(["ドロンチ", "シャリタツ"], 0).ok, false);
  const b = board(["シャリタツ"], ["ドロンチ"], { deck: { you: DECK }, ...autoYou });
  assert.ok(b.win.applyMove(b.S, { type: "useAbility", player: "you", zone: "active", idx: 0, auto: true }).ok); b.drain();
  assert.equal(b.S.you.hand.length, 1);
});

test("メタルメーカー（人）: 選んだ基本鋼を1枚ごとに好きなポケモンへつけ、残りは下へ", () => {
  const b = board(["メタング", "ドロンチ"], ["ドロンチ"], { deck: { you: DECK } });
  b.win.applyMove(b.S, { type: "useAbility", player: "you", zone: "active", idx: 0 });
  const p = b.S.pending, metal = Array.from(p.candidates).filter((c) => !c.disabled);
  assert.equal(p.candidates.length, 4);
  assert.equal(metal.length, 1 + (DECK.slice(-4)[0] === "基本鋼エネルギー" ? 1 : 0));
  b.win.completePending(metal.map((c) => c.value));
  for (let i = 0; i < metal.length; i++) b.win.completePending([b.S.pending.candidates[i % 2].value]);
  assert.equal(b.S.pending, null);
  assert.equal(energyTotal(b.S.you), metal.length);
  assert.equal(b.S.you.deck.length, DECK.length - metal.length);
  assert.ok(Array.from(b.S.you.deck.slice(0, 4 - metal.length)).every((c) => DECK.slice(-4).includes(c.name)));
});

test("ワザのダメージの表示は、カードの印刷と同じ形（基本ダメージが無ければ「n×」、あれば「n+」）", () => {
  const b = board(["ドロンチ"], ["ドロンチ"]);
  for (const [p, n, want] of [["メガレックウザex", "ストームエメラルダ", "50×"], ["ソウブレイズex", "しんえんほむら", "30+"], ["メタグロス", "メタリックハンマー", "150+"],
    ["ロケット団のドンカラス", "ロケットフェザー", "60×"], ["ロケット団のニューラ", "ねくびをかく", "20×"], ["フーディン", "ハンドパワー", ""]])
    assert.equal(b.win.attackDamageShort(b.win.pk(p).attacks.find((a) => a.n === n)), want, n);
});
