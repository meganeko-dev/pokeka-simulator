// フェアリーゾーン（リーリエのピッピex）: 相手の場の「ドラゴン」ポケモン全員の弱点が超になる（×2）。
// 2026-12-16 までは、攻撃側がドラゴンで防御側の場にピッピex がいるときに働く、逆向きの実装だった
// （docs/engine-extension-1-design-2026-12-16.md「既存の不具合」）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSources, createEngine } from "../../tools/selfplay/engine-host.mjs";

const loaded = loadSources();
const CLEFAIRY = "リーリエのピッピex";

// you が攻撃側、cpu が防御側の盤面
function board(att, def, { stadium = null } = {}) {
  const { win } = createEngine(loaded);
  const side = ([active, ...bench]) => ({
    active: win.mkPoke(active, 1), bench: bench.map((n) => win.mkPoke(n, 1)),
    hand: [], deck: [], trash: [], prizes: [], ownTurns: 2,
  });
  win.S = { you: side(att), cpu: side(def), phase: "自分の番", turn: 4, stadium, koQueue: [] };
  const atk = { n: "テスト用", dmg: 100, cost: [] };
  return { win, atk, S: win.S, dealt: () => win.calcAttackDamage(win.S.you, win.S.cpu, atk) };
}

test("ピッピex → ドラゴンは、弱点で2倍になる", () => {
  for (const dragon of ["タケルライコex", "ドラパルトex", "ドロンチ", "ドラメシヤ"]) {
    const r = board([CLEFAIRY], [dragon]).dealt();
    assert.equal(r.dmg, 200, dragon);
    assert.ok(r.notes.some((n) => n.includes("フェアリーゾーン")), dragon);
  }
});

test("ピッピex がベンチにいても、ほかの超タイプの攻撃で2倍になる", () => {
  assert.equal(board(["ラティアスex", CLEFAIRY], ["ドラパルトex"]).dealt().dmg, 200);
  assert.equal(board(["ラティアスex"], ["ドラパルトex"]).dealt().dmg, 100, "ピッピex がいなければ変わらない");
});

test("超タイプ以外の攻撃は、フェアリーゾーンでは2倍にならない", () => {
  assert.equal(board(["コライドンex", CLEFAIRY], ["ドラパルトex"]).dealt().dmg, 100);
});

test("ドラゴン以外の弱点は変わらない", () => {
  assert.equal(board([CLEFAIRY], ["メガガルーラex"]).dealt().dmg, 100);
});

test("ドラゴンの攻撃は、防御側にピッピex がいても超の攻撃にならない（以前の逆向きの動き）", () => {
  assert.equal(board(["タケルライコex"], ["コライドンex", CLEFAIRY]).dealt().dmg, 100);
  assert.equal(board(["ドラパルトex"], ["コライドンex", CLEFAIRY]).dealt().dmg, 100);
});

test("防御側のピッピex は、自分の場のドラゴンの弱点を変えない", () => {
  assert.equal(board(["ラティアスex"], ["タケルライコex", CLEFAIRY]).dealt().dmg, 100);
});

test("印刷された弱点は今までどおり（コライドンex は超に弱い）", () => {
  assert.equal(board(["ラティアスex"], ["コライドンex"]).dealt().dmg, 200);
});

test("弱点・抵抗力の共通関数（damageAgainstTarget が使う）も同じ向き", () => {
  const b = board([CLEFAIRY], ["ドラパルトex"]);
  assert.equal(b.win.catalogWeakResist(b.S, b.S.you.active, b.S.cpu.active, "you").weak, true);
  assert.equal(b.win.catalogWeaknessOverrideType(b.S, "cpu", b.S.you.active), null);
});

test("CPU の見積もり（cpuEstDamage）も、フェアリーゾーンを同じ向きで反映する", () => {
  const est = (att, def) => {
    const b = board(att, def);
    return b.win.cpuEstDamage(b.S, "you", b.atk, b.S.you.active, b.S.cpu.active, "active");
  };
  assert.equal(est([CLEFAIRY], ["ドラパルトex"]), 200);
  assert.equal(est(["ラティアスex", CLEFAIRY], ["ドラパルトex"]), 200);
  assert.equal(est(["ラティアスex"], ["ドラパルトex"]), 100);
  assert.equal(est(["ドラパルトex"], ["コライドンex", CLEFAIRY]), 100);
});
