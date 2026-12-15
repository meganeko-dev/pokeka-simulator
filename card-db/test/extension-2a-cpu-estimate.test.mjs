// エンジン拡張 第2弾 2a: CPUの打点見積もり（cpuEstDamage）。ワザの手順を読む一般の見積もり。
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";

const E = (t, n) => Array(n).fill(t);

test("きょくらいごう: 差し替える前の式（基本エネルギーを、きぜつに足りる枚数だけ）と同じ値", () => {
  for (const opp of ["メガガルーラex", "ドロンチ", "シロナのガブリアスex", "リザードンex"].filter((n) => board(["ドロンチ"], ["ドロンチ"]).win.CATALOG_DEF_BY_NAME[n])) {
    for (const dmg of [0, 70, 130]) for (const own of [0, 1, 3]) for (const bench of [0, 2, 4]) {
      const b = board([{ n: "タケルライコex", e: [...E("lightning", own), "ミストエネルギー"] }, { n: "ドロンチ", e: E("fighting", bench) }], [{ n: opp, dmg }]);
      const p = b.S.cpu.active, remain = p.hp - p.dmg, weak = b.win.pk(opp).weak === "dragon" ? 2 : 1;
      let want = 70 * Math.min(Math.max(0, Math.ceil(remain / (70 * weak))), own + bench);
      if (want) want = want * weak;
      assert.equal(b.est("きょくらいごう"), want, `${opp} dmg${dmg} 自${own} ベンチ${bench}`);
    }
  }
});

test("インフェルノX: 炎エネルギーだけを90ずつ数える（差し替える前は0と見積もっていた）", () => {
  const est = (e, bench = [], dmg = 0) => board([{ n: "メガリザードンXex", e }, { n: "ドロンチ", e: bench }], [{ n: "メガガルーラex", dmg }]).est("インフェルノX");
  assert.equal(est(["fire", "fire", "water"]), 180);
  assert.equal(est(["fire", "fire"], ["fire", "grass"]), 270);
  const b = board([{ n: "メガリザードンXex", e: E("fire", 6) }], [{ n: "メガガルーラex", dmg: 200 }]);
  const need = Math.ceil((b.S.cpu.active.hp - 200) / 90);
  assert.equal(b.est("インフェルノX"), 90 * need, "きぜつに足りる分だけ");
});

test("見積もりは盤面を変えない", () => {
  const b = board([{ n: "タケルライコex", e: E("lightning", 3) }], ["メガガルーラex"]);
  const before = JSON.stringify(b.S);
  b.est("きょくらいごう");
  assert.equal(JSON.stringify(b.S), before);
});
