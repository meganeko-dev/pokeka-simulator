// エンジン拡張 第2弾 2a: 数え方（count）。盤面から数える関数 catalogCount と、検証器の照合。
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";
import * as V from "../src/validator.mjs";

const setup = () => board(
  [{ n: "メガガルーラex", e: ["grass", "fire", "fire"], dmg: 30 }, { n: "ドロンチ", e: ["fire"], dmg: 20 }, "シロナのガブリアスex"],
  [{ n: "ドロンチ", e: ["water"], dmg: 50 }, { n: "メガガルーラex", dmg: 10 }],
  { prizes: { you: 4, cpu: 1 }, hand: { you: ["基本炎エネルギー", "ドロンチ"], cpu: ["基本炎エネルギー", "ドロンチ", "ドロンチ"] },
    trash: { you: ["基本炎エネルギー", "ドロンチ"], cpu: ["基本草エネルギー"] } });

test("検証器とエンジンが扱う数え方の種類は同じ", () => {
  assert.deepEqual(Array.from(board(["ドロンチ"], ["ドロンチ"]).win.CAT_COUNT_KINDS).sort(), [...V.COUNT_KINDS].sort());
});

test("盤面から数える", () => {
  const b = setup();
  const opts = { source: b.S.you.active, defender: b.S.cpu.active, target: b.S.cpu.bench[0], vars: { n: 3 } };
  const c = (spec, actor = "you") => b.win.catalogCount(b.S, actor, spec, opts);
  const cases = [
    [{ kind: "prizesTaken", side: "self" }, 2], [{ kind: "prizesTaken", side: "opponent" }, 5],
    [{ kind: "cardsInZone", side: "self", zone: "hand" }, 2], [{ kind: "cardsInZone", side: "opponent", zone: "hand" }, 3],
    [{ kind: "cardsInZone", side: "self", zone: "hand", excludeThisCard: true }, 1],
    [{ kind: "cardsInZone", side: "self", zone: "discard", filter: { category: "energy" } }, 1],
    [{ kind: "cardsInZone", side: "both", zone: "discard" }, 3],
    [{ kind: "pokemonInZone", side: "self", zone: "field" }, 3], [{ kind: "pokemonInZone", side: "opponent", zone: "bench" }, 1],
    [{ kind: "pokemonInZone", side: "self", zone: "field", filter: { nameIncludes: "シロナの" } }, 1],
    [{ kind: "damageCounters", on: "source" }, 3], [{ kind: "damageCounters", on: "defender" }, 5], [{ kind: "damageCounters", on: "target" }, 1],
    [{ kind: "damageCounters", side: "self", zone: "field" }, 5], [{ kind: "damageCounters", side: "self", zone: "bench" }, 2],
    [{ kind: "attachedEnergy", on: "source" }, 3], [{ kind: "attachedEnergy", on: "source", types: ["fire"] }, 2],
    [{ kind: "attachedEnergy", side: "self", zone: "field", types: ["fire"] }, 3], [{ kind: "attachedEnergy", side: "both", zone: "active" }, 4],
    [{ kind: "attachedEnergyOnActive", side: "both" }, 4],
    [{ kind: "variable", ref: "n" }, 3],
    [{ kind: "perCount", base: 5, per: 2, of: { kind: "cardsInZone", side: "opponent", zone: "hand" } }, 11],
  ];
  for (const [spec, want] of cases) {
    assert.equal(c(spec), want, JSON.stringify(spec));
    assert.deepEqual(V.validateCountSpec(spec).errors, [], JSON.stringify(spec));
  }
});

test("side は効果を使う側から見る（CPUが使うとき）", () => {
  const b = setup();
  assert.equal(b.win.catalogCount(b.S, "cpu", { kind: "prizesTaken", side: "self" }), 5);
  assert.equal(b.win.catalogCount(b.S, "cpu", { kind: "cardsInZone", side: "opponent", zone: "hand" }), 2);
});

test("相手の手札は、CPUの view からも枚数だけ数えられる", () => {
  const b = setup();
  assert.equal(b.win.catalogCount(b.win.projectView(b.S, "you"), "you", { kind: "cardsInZone", side: "opponent", zone: "hand" }), 3);
});

test("にげるコストは、変わった後の値で数える（裁定は未確認の仮実装）", () => {
  const b = board(["ドロンチ"], ["メガガルーラex"]);
  const n = () => b.win.catalogCount(b.S, "you", { kind: "retreatCost", on: "defender" });
  const base = b.win.catalogRetreatCost(b.S, "cpu", b.S.cpu.active);
  assert.ok(base >= 2);
  assert.equal(n(), base);
  b.S.cpu.active.tool = { name: "ふうせん", kind: "trainer" };
  assert.equal(n(), b.win.catalogRetreatCost(b.S, "cpu", b.S.cpu.active));
  assert.ok(n() < base);
});

test("知らない数え方は検証器がエラーにし、エンジンは0と数える", () => {
  const b = setup();
  assert.equal(b.win.catalogCount(b.S, "you", { kind: "mystery" }), 0);
  assert.ok(V.validateCountSpec({ kind: "mystery" }).errors.length);
});

test("検証器: 書き間違いをエラーにする", () => {
  const bad = [
    { kind: "cardsInZone", side: "opponent", zone: "hand", filter: { category: "energy" } }, // 相手の手札の中身
    { kind: "cardsInZone", side: "self", zone: "deck" }, { kind: "prizesTaken" }, { kind: "retreatCost" },
    { kind: "damageCounters", on: "source", side: "self" }, { kind: "pokemonInZone", on: "source" },
    { kind: "prizesTaken", side: "self", zone: "bench" }, { kind: "pokemonInZone", side: "self", zone: "bench", types: ["fire"] },
    { kind: "perCount", per: 0, of: { kind: "prizesTaken", side: "self" } }, { kind: "perCount", per: 1, of: { kind: "fixed", value: 1 } },
  ];
  for (const s of bad) assert.ok(V.validateCountSpec(s).errors.length > 0, JSON.stringify(s));
});
