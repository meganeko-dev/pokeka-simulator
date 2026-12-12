import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile } from "../src/validator.mjs";

/* 2026-12-12 環境上位デッキ（ドラパルトex最新型）対応で追加した8種の宣言を確認する */
const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const def = (id) => seed.definitions.find((d) => d.definitionId === id);
const act = (id) => seed.actions.find((a) => a.id === id);

test("追加8種が存在し、seed 全体がバリデータを通過する", () => {
  for (const id of ["torchic", "combusken", "blaziken-ex", "chi-yu", "rare-candy", "secret-box", "lillies-pearl", "jamming-tower"]) {
    assert.ok(def(id), id);
    assert.ok(def(id).regulationMarks.length > 0, id);
  }
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});

test("進化連鎖 アチャモ → ワカシャモ → バシャーモex が閉じている", () => {
  assert.equal(def("combusken").evolvesFrom, "アチャモ");
  assert.equal(def("blaziken-ex").evolvesFrom, "ワカシャモ");
  assert.equal(def("blaziken-ex").stage, "stage2");
  assert.equal(def("blaziken-ex").prizeValue, 2);
  assert.equal(def("blaziken-ex").hp, 320);
});

test("たぎるとうし: 1ターン1回、トラッシュの基本エネルギーを自分のポケモンにつける", () => {
  const a = act("blaziken-ex#a1");
  assert.equal(a.kind, "ability");
  assert.deepEqual(a.usageLimit, { max: 1, period: "turn", scope: "sourceInstance" });
  const s = JSON.stringify(a.effectProgram);
  assert.ok(s.includes('"zone":"discard"') && s.includes("基本エネルギー") && s.includes("attachEnergy"));
});

test("バーニングソルト: 次の自分の番ワザが使えない（prohibition）", () => {
  const eff = act("blaziken-ex#a2").effectProgram.steps[0].effect;
  assert.equal(eff.modify.field, "attackUsage");
  assert.equal(eff.duration, "untilEndOfNextTurn");
});

test("グラウンドメルト: スタジアムがあれば+60、その後スタジアムをトラッシュ", () => {
  const a = act("chi-yu#a2");
  assert.equal(a.damage.base, 60);
  assert.equal(a.damage.formula.op, "addIfCondition");
  assert.equal(a.damage.formula.amount, 60);
  assert.equal(a.damage.formula.condition.filter.subCategory, "スタジアム");
  assert.equal(a.effectProgram.steps.at(-1).op, "discard");
});

test("シークレットボックス: ACE SPEC、手札3枚のコスト、4種を1枚ずつ", () => {
  assert.equal(def("secret-box").isAceSpec, true);
  const a = act("secret-box#a1");
  assert.equal(a.costs[0].kind, "discardCards");
  assert.equal(a.costs[0].count.value, 3);
  const subs = a.effectProgram.steps.filter((s) => s.op === "searchDeck").map((s) => s.filter.subCategory);
  assert.deepEqual(subs, ["グッズ", "どうぐ", "サポート", "スタジアム"]);
});

test("リーリエのしんじゅ／ジャミングタワー: 継続効果として宣言されている", () => {
  const pearl = act("lillies-pearl#a1").continuousEffects[0];
  assert.equal(pearl.modify.field, "prizesTakenOnKnockOut");
  assert.equal(pearl.modify.value.amount, -1);
  assert.equal(pearl.modify.value.cause, "attackDamage");
  assert.equal(pearl.modify.value.hostFilter.nameIncludes, "リーリエの");
  const tower = act("jamming-tower#a1").continuousEffects[0];
  assert.deepEqual(tower.modify, { field: "toolEffects", operation: "negate" });
});

test("ふしぎなアメ: エンジン組み込みであることと理由が記録されている", () => {
  const a = act("rare-candy#a1");
  assert.equal(a.effectStatus, "engine-builtin-evolution");
  assert.ok(a.sourceNote.includes("エンジン"));
});
