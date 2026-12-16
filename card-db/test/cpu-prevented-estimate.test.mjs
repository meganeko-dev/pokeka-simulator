// CPUの見積もりが「ワザのダメージを受けない」効果を本番の計算と同じに扱うか（docs/cpu-prevented-estimate-report-2026-12-16.md）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const E = (t, n) => Array(n).fill(t);
const CRUSTLE = "イワパレス", STONE = "オーガポンex（いしずえのめん）", DIVE = "スクリューダイブ", GABU = "シロナのガブリアスex";
const both = (b, n, msg) => { const d = b.dmg(n); assert.equal(b.est(n), d, `${msg}: 見積もりと本番が同じ`); return d; };
const opts = (b) => { const v = b.win.projectView(b.S, "you"); return b.win.cpuAttackOptions(v, "you", b.win.legalMoves(v, "you")); };
const gust = (b) => { const v = b.win.projectView(b.S, "you"); return b.win.cpuGustTarget(v, "you", b.win.legalMoves(v, "you")); };
const estOn = (b, n, p, zone) => { const v = b.win.projectView(b.S, "you"); return b.win.cpuEstDamage(v, "you", b.attackOf(v.you.active, n), v.you.active, v.cpu.bench[p], zone); };

test("イワパレス: ポケモンexからは0、exでないポケモンからは通る", () => {
  assert.equal(both(board([{ n: "ドラパルトex", e: ["fire", "psychic"] }], [CRUSTLE]), "ファントムダイブ", "ドラパルトex"), 0);
  const n = board(["ドロンチ"], [CRUSTLE]).win.pk("ドロンチ").attacks.find((a) => a.dmg).n;
  assert.ok(both(board([{ n: "ドロンチ", e: ["fire", "psychic"] }], [CRUSTLE]), n, "ドロンチ") > 0);
});

test("効果を計算しないワザ（ネビュラビーム）は、イワパレスにも通る", () => {
  const b = board([{ n: "メガスターミーex", e: E("water", 3) }], [CRUSTLE]);
  assert.ok(both(b, "ネビュラビーム", "ネビュラビーム") > 0);
  assert.equal(both(b, "ジェットブロー", "ジェットブロー"), 0);
});

test("いしずえのかまえ: 特性を持つポケモンからは0。特性がなくなっていれば通る", () => {
  const n = board(["ドロンチ"], [STONE]).win.pk("ドロンチ").attacks.find((a) => a.dmg).n, me = { n: "ドロンチ", e: ["fire", "psychic"] };
  assert.equal(both(board([me], [STONE]), n, "特性あり"), 0);
  assert.ok(both(board([me], [STONE], { stadium: "伝説の溶岩洞（左）" }), n, "特性なし") > 0);
});

test("あなをほる（次の相手の番だけ）: 見積もりも0になる", () => {
  const b = board([{ n: GABU, e: ["fighting"] }], ["ノコッチ"]);
  assert.ok(both(b, DIVE, "使う前") > 0);
  b.S.cpu.active.__replacements = [{ name: "ノコッチ", ownerKey: "cpu", event: "attackDamageOrEffect", attackerFilter: null, duration: "untilEndOfOpponentTurn", ownAtSet: b.S.cpu.ownTurns, oppAtSet: b.S.you.ownTurns - 1 }];
  assert.equal(both(b, DIVE, "使った後"), 0);
});

test("はなのカーテン: ベンチにいる間だけ受けない。呼び出した後のダメージは通る", () => {
  const b = board([{ n: GABU, e: ["fighting"] }], ["メガガルーラex", "ドロンチ", "シェイミ", "ドラパルトex"]);
  assert.equal(estOn(b, DIVE, 0, "bench"), 0, "ルールを持たないベンチ");
  assert.ok(estOn(b, DIVE, 0, "active") > 0, "バトル場に呼び出したと考えたとき");
  const c = board([{ n: GABU, e: ["fighting"] }], ["メガガルーラex", "ドロンチ"]);
  assert.ok(estOn(c, DIVE, 0, "bench") > 0, "シェイミがいない");
});

test("CPUは、イワパレスをきぜつさせられると考えない。ボスの指令はきぜつさせられるベンチに使う", () => {
  const me = { n: "ドラパルトex", e: ["fire", "psychic"] };
  const b = board([me], [CRUSTLE, "ドロンチ"]);
  assert.ok(opts(b).every((o) => o.est === 0 && !o.ko));
  assert.equal(gust(b).p.name, "ドロンチ");
  assert.equal(gust(board([me], [CRUSTLE, CRUSTLE])), null, "ベンチもイワパレス");
});

test("相手を選ぶワザ: ダメージを受けないポケモンは選ばず、受ける相手を選ぶ", () => {
  const hit = (foe) => { const b = board([{ n: "メガエアームドex", e: E("metal", 3) }], foe, { auto: { you: true } }); b.win.execAttack(0); b.drain(); return [b.S.cpu.active, ...b.S.cpu.bench].map((p) => p && `${p.name}${p.dmg}`); };
  assert.deepEqual(hit([CRUSTLE, "メガガルーラex"]), ["イワパレス0", "メガガルーラex220"]);
});

test("どのワザも通らない相手には、元のダメージの順で選ぶ（ファントムダイブはベンチにダメカンをのせられる）", () => {
  const b = board([{ n: "ドラパルトex", e: ["fire", "psychic"] }], [CRUSTLE, "メガガルーラex"]);
  assert.equal(opts(b)[0].atk.n, "ファントムダイブ");
});

test("バトル場がワザを使えないときは、見積もりが全部0でも、ワザを使えるポケモンに入れ替える。通るポケモンがいれば、そちらを選ぶ", () => {
  const sw = (bench) => { const b = board(["メガガルーラex", ...bench], [CRUSTLE]), v = b.win.projectView(b.S, "you"); const d = b.win.cpuSwitchDecision(v, "you", b.win.legalMoves(v, "you")); return d && d.p.name; };
  const ex = { n: "ドラパルトex", e: ["fire", "psychic"] }, single = { n: "ドロンチ", e: ["fire", "psychic"] };
  assert.equal(sw([ex]), "ドラパルトex");
  assert.equal(sw([ex, single]), "ドロンチ");
});
