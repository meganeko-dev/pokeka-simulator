// 宣言済みなのにエンジンにつながっていない効果の一覧（第2弾 設計メモ「0. 今の不具合」の8、ゲートAの必須修正2）。
// 一覧に無いものがつながっていなければ失敗する。つないだら、その行を一覧から消す（no-program-actions.test.mjs の
// UNIMPLEMENTED と同じ運用。効果プログラムも継続効果も無い「未実装」の行動は、そちらの一覧で数える）。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { board, SEED } from "./helpers/extension-catalog.mjs";

const ENGINE = fs.readFileSync(new URL("../../js/catalog-engine.js", import.meta.url), "utf8")
  + fs.readFileSync(new URL("../../index.html", import.meta.url), "utf8");

// グッズ・サポート: 使うと「仮置き」と記録され、効果なしで終わる
const TRAINERS = [/* ビワは WP-2 準備（2026-12-20）でつないだ */ "ワンダーパッチ", "せいなるはい", "ヒカリ", "ユカリ", "アクロマの執念",
  "プライムキャッチャー", "グラジオの決戦", "Nのポイントアップ", 
  "スイレンのお世話", "ミラクルインカム", "ロケット団のサカキ",
  "ロケット団のランス", "ポケモンキャッチャー", "AZの安らぎ", "パーフェクトミキサー", "ムク", "エネルギー回収",
  "ひふきやろう", "ゼイユ", "ヒビキの冒険", "スクランブルスイッチ"];
// 自分の番に使う特性: 使うための手が出ない
const ACTIVATED = ["ns-zoroark-ex#a1",
  "cynthias-gabite#a1", "mega-venusaur-ex#a1", "hydrapple-ex#a1", "ethans-quilava#a1", "chandelure#a1",
  "team-rockets-spidops#a1"];
// 常時働く効果: 宣言を読む処理が無い
const CONTINUOUS = [
  "ns-castle#a1", "charmander#a1", "mega-chandelure-ex#a1", // にげるコスト
  "battle-colosseum#a1", "patrat#a1", // ダメカンの配置・のせ替えの禁止
  "jellicent-ex#a1", // グッズ・どうぐの禁止
  "iron-thorns-ex#a1", "flutter-mane#a1", // ポケモンが相手の特性をなくす
  // festival-grounds#a1（スタジアムが特殊状態を防ぐ）は 2026-12-20 につないだ
];
// 宣言を読む処理があることを確かめた継続効果。この一覧は手で分類する（働きをまとめて調べる方法が無いため）。
// 新しい宣言は、どちらかの一覧に入れるまで失敗する
const CONTINUOUS_CONNECTED = ["latias-ex#a1", "lillies-clefairy-ex#a1", "pecharunt#a2", "air-balloon#a1", "surfing-beach#a1",
  "area-zero-underdepths#a1", "team-rockets-watchtower#a1", "legendary-lava-cave-left#a1", "legendary-lava-cave-right#a1",
  "bubble-water-energy#a1", "palafin-ex#a2", "lillies-pearl#a1", "jamming-tower#a1", "carbink#a1", "hero-cape#a1",
  "gravity-mountain#a1", "cynthias-power-weight#a1", "kyurem#a1", "bloodmoon-ursaluna-ex#a1", "nighttime-mine#a1",
  "cynthias-roserade#a1", "victini#a1",
  // 第2弾 2b のどうぐ（extension-2b-actions.test.mjs で確かめている）
  "brave-bangle#a1", "maximum-belt#a1", "binding-mochi#a1", "special-vest#a1",
  // 第2弾 2c のスタジアム（extension-2c-stadiums.test.mjs で確かめている）
  "prism-tower#a1", "night-academy#a1", "spikemuth-gym#a1", "fight-arena#a1", "mystery-garden#a1", "lumiose-city#a1", "team-rockets-factory#a1",
  // 第3弾 3b の特殊エネルギー（extension-3b-energy.test.mjs で確かめている）
  "grow-grass-energy#a1", "team-rockets-energy#a2", "legacy-energy#a2",
  // ワザを使える条件（card-audit-fixes.test.mjs で確かめている）
  "team-rockets-mewtwo-ex#a1", "mega-golurk-ex#a1",
  // スタジアムによる特殊状態の予防（crustle-evolve-festival.test.mjs で確かめている）
  "festival-grounds#a1"];

const defOf = (a) => SEED.definitions.find((d) => d.definitionId === a.definitionId);
const hasProgram = (a) => !!(a && a.effectProgram && (a.effectProgram.steps || []).length);

test("グッズ・サポート: 宣言した効果が動く（動かないものは一覧どおり）", () => {
  const found = [];
  for (const d of SEED.definitions) {
    if (!["グッズ", "サポート"].includes(d.subCategory)) continue;
    const a = SEED.actions.find((x) => x.definitionId === d.definitionId && x.kind === "trainer_effect");
    if (!hasProgram(a)) continue;
    const b = board(["メガガルーラex", "ドロンチ"], ["メガガルーラex", "ドロンチ"], { auto: { you: true }, hand: { you: Array(4).fill("基本草エネルギー") } });
    b.win.applyTrainer(d.name, "you");
    b.drain();
    if (b.log().some((l) => l.includes("仮置き"))) found.push(d.name);
  }
  assert.deepEqual(found.sort(), TRAINERS.slice().sort());
});

test("自分の番に使う特性: 使うための手が出る（出ないものは一覧どおり）", () => {
  const found = [];
  for (const a of SEED.actions) {
    if (a.kind !== "ability" || a.trigger?.type !== "activated" || !hasProgram(a)) continue;
    const d = defOf(a), b = board([d.name, "ドロンチ"], ["ドロンチ"], { hand: { you: [d.name] } });
    const onField = b.win.abilityMoveState(b.S, "you", b.S.you.active, "active").has;
    const fromHand = Array.from(b.win.legalMoves(b.S, "you")).some((m) => m.type === "useHandAbility" && m.abilityName === a.name);
    if (!onField && !fromHand) found.push(a.id);
  }
  assert.deepEqual(found.sort(), ACTIVATED.slice().sort());
});

test("場に出したとき・進化したとき・ベンチにもどったときの特性: エンジンに接続がある", () => {
  const found = [];
  for (const a of SEED.actions) {
    const t = a.trigger?.type;
    if (a.kind !== "ability" || !hasProgram(a) || t === "activated" || t === "continuous" || t === "on_evolve") continue;
    if (!ENGINE.includes(a.name) || !ENGINE.includes(`'${t}'`)) found.push(a.id);
  }
  assert.deepEqual(found, []);
});

test("進化したときの特性: 手札から進化させると、使うかどうかを聞く", () => {
  for (const a of SEED.actions.filter((x) => x.kind === "ability" && x.trigger?.type === "on_evolve" && hasProgram(x))) {
    const d = defOf(a), b = board(["メガガルーラex", d.evolvesFrom], ["メガガルーラex", "ドロンチ"], { hand: { you: [d.name] }, trash: { you: ["基本鋼エネルギー"] } });
    assert.ok(b.win.applyMove(b.S, { type: "evolve", player: "you", handIndex: 0 }).ok, a.id);
    b.drain();
    assert.ok(b.S.pending?.catalogLabel?.includes("「" + a.name + "」の効果を使いますか"), a.id + ": " + JSON.stringify(b.S.pending));
  }
});

test("常時働く効果: ワザのダメージや効果を受けない宣言は、実際に働く", () => {
  for (const a of SEED.actions) {
    if (!(a.continuousEffects || []).some((e) => e.kind === "replacement")) continue;
    // 「闘ポケモンは」のように、つけているポケモンの条件があるときは、合うポケモンにつける
    const hf = a.continuousEffects.find((e) => e.kind === "replacement").replaces.hostFilter;
    const d = defOf(a), me = d.category === "energy" ? { n: hf?.types?.[0] === "fighting" ? "メガルカリオex" : "メガガルーラex", e: [d.name] } : d.name;
    const prevents = [board([me, "ドロンチ"], ["メガガルーラex"]), board(["ドロンチ", me], ["メガガルーラex"])]
      .some((b) => ["damage", "effect"].some((k) => [b.S.you.active, b.S.you.bench[0]].some((p) => b.win.catalogAttackPrevented(p, "cpu", k, b.S.cpu.active))));
    assert.ok(prevents, a.id);
  }
});

test("常時働く効果: ほかの宣言は、確かめた一覧か、つながっていない一覧のどちらか1つにある", () => {
  // energyProvision（何エネルギーとして数えるか）は除く（extension-3b-energy.test.mjs で確かめている）
  const rest = SEED.actions.filter((a) => (a.continuousEffects || []).some((e) => e.kind !== "replacement" && e.modify?.field !== "energyProvision")).map((a) => a.id);
  assert.deepEqual(rest.sort(), [...CONTINUOUS, ...CONTINUOUS_CONNECTED].sort());
});
