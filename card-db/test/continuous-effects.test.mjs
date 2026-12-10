// 継続効果ラウンド（2026-12-08、設計書 v1.2.6）の単体テスト。
//
// D4 で placeholder にしていた継続効果4件（ゼロの大空洞／ふうせん／
// なみのりビーチ／スカイライン）を、公式テキスト確認のうえ正式な
// 継続効果データに引き上げたことと、試作レジストリ
// （src/continuous-effects.mjs）が実際に効くことを確認する。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { validateCardSeedFile, validateContinuousEffect } from "../src/validator.mjs";
import {
  buildRegistry,
  canUseGrantedSwitch,
  effectiveBenchLimit,
  effectiveRetreatCost,
  useGrantedSwitch,
} from "../src/continuous-effects.mjs";

const seed = JSON.parse(fs.readFileSync(new URL("../seed/decks-3-seed.json", import.meta.url), "utf8"));
const actionById = (id) => seed.actions.find((a) => a.id === id);
const defById = (id) => seed.definitions.find((d) => d.definitionId === id);

const mon = (over) => ({
  id: "p1", owner: "self", stage: "basic", types: ["colorless"],
  retreatCost: 1, zone: "bench", ...over,
});

// ---- seed 側の引き上げ ---------------------------------------------------

test("継続効果4件: placeholder を外れ、公式テキストと出典が記録されている", () => {
  for (const id of ["latias-ex#a1", "air-balloon#a1", "surfing-beach#a1", "area-zero-underdepths#a1"]) {
    const a = actionById(id);
    assert.equal(a.effectStatus, "draft", id);
    assert.equal(a.officialTextStatus, "verified-tcgdex", id);
    assert.ok(Array.isArray(a.continuousEffects) && a.continuousEffects.length >= 1, id);
    for (const effect of a.continuousEffects) {
      assert.equal(validateContinuousEffect(effect).ok, true, id);
    }
  }
  for (const id of ["air-balloon", "surfing-beach", "area-zero-underdepths"]) {
    const d = defById(id);
    assert.equal(d.implementationStatus, "draft", id);
    assert.ok(Array.isArray(d.verificationSources) && d.verificationSources.length >= 1, id);
  }
  // なみのりビーチの旧要約（にげる無償化）は公式と異なる誤りだったこと
  assert.ok(actionById("surfing-beach#a1").officialText.includes("入れ替えてよい"));
  assert.ok(!actionById("surfing-beach#a1").officialText.includes("にげる"));
  // ふうせんは「2個ぶん」が公式値
  assert.ok(actionById("air-balloon#a1").officialText.includes("2個ぶん"));
});

test("継続効果: condition の無い効果は従来どおり検証を通り、不正な condition は拒否される", () => {
  const areaZero = actionById("area-zero-underdepths#a1").continuousEffects[0];
  assert.equal(areaZero.condition.kind, "exists");
  assert.equal(areaZero.condition.target.filter.isTerastal, true);
  const bad = JSON.parse(JSON.stringify(areaZero));
  bad.condition = { kind: "unknownKind" };
  assert.equal(validateContinuousEffect(bad).ok, false);
  const badFilter = JSON.parse(JSON.stringify(areaZero));
  badFilter.condition.target.filter.isTerastal = "yes";
  assert.equal(validateContinuousEffect(badFilter).ok, false);
});

// ---- スカイライン: 実効にげるコスト --------------------------------------

test("スカイライン: 自分のたねポケモンのにげるコストが0になる", () => {
  const latias = mon({ id: "latias", types: ["psychic"], retreatCost: 2, zone: "active" });
  const basic = mon({ id: "basic1", retreatCost: 2 });
  const evolved = mon({ id: "evo1", stage: "stage1", retreatCost: 2 });
  const oppBasic = mon({ id: "opp1", owner: "opponent", retreatCost: 3 });
  const all = [latias, basic, evolved, oppBasic];
  const registry = buildRegistry(seed, [
    { actionId: "latias-ex#a1", controller: "self", hostId: "latias" },
  ]);
  assert.equal(effectiveRetreatCost(basic, registry, all), 0);
  // 進化ポケモンは対象外（公式テキストは「たねポケモン全員」）
  assert.equal(effectiveRetreatCost(evolved, registry, all), 2);
  // 相手のたねポケモンには効かない
  assert.equal(effectiveRetreatCost(oppBasic, registry, all), 3);
  // スカイラインが場に無ければ通常どおり
  assert.equal(effectiveRetreatCost(basic, buildRegistry(seed, []), all), 2);
});

// ---- ふうせん: 実効にげるコスト -------------------------------------------

test("ふうせん: つけているポケモンのにげるコストが2個ぶん少なくなる", () => {
  const host = mon({ id: "host", retreatCost: 3 });
  const other = mon({ id: "other", retreatCost: 3 });
  const all = [host, other];
  const registry = buildRegistry(seed, [
    { actionId: "air-balloon#a1", controller: "self", hostId: "host" },
  ]);
  assert.equal(effectiveRetreatCost(host, registry, all), 1);
  // つけていないポケモンには効かない
  assert.equal(effectiveRetreatCost(other, registry, all), 3);
  // 0未満にはならない
  const cheap = mon({ id: "host", retreatCost: 1 });
  assert.equal(effectiveRetreatCost(cheap, registry, [cheap]), 0);
});

test("ふうせん＋スカイライン: 重なっても結果は0（setToZero が最終値）", () => {
  const host = mon({ id: "host", retreatCost: 3 });
  const latias = mon({ id: "latias", types: ["psychic"], retreatCost: 2, zone: "active" });
  const all = [host, latias];
  const registry = buildRegistry(seed, [
    { actionId: "latias-ex#a1", controller: "self", hostId: "latias" },
    { actionId: "air-balloon#a1", controller: "self", hostId: "host" },
  ]);
  assert.equal(effectiveRetreatCost(host, registry, all), 0);
});

// ---- ゼロの大空洞: ベンチ上限 ----------------------------------------------

test("ゼロの大空洞: テラスタルがいるプレイヤーだけベンチ上限が8になる", () => {
  const terastal = mon({ id: "tera", isTerastal: true, zone: "active" });
  const plain = mon({ id: "plain" });
  const all = [terastal, plain];
  const registry = buildRegistry(seed, [
    { actionId: "area-zero-underdepths#a1", controller: "self" },
  ]);
  // self の場にはテラスタルがいる → 8
  assert.equal(effectiveBenchLimit("self", registry, all), 8);
  // opponent の場にはテラスタルがいない → 5のまま
  assert.equal(effectiveBenchLimit("opponent", registry, all), 5);
  // スタジアムが無ければ両者5
  const empty = buildRegistry(seed, []);
  assert.equal(effectiveBenchLimit("self", empty, all), 5);
  assert.equal(effectiveBenchLimit("opponent", empty, all), 5);
  // テラスタルが場を離れると self も5に戻る（上限低下時のトラッシュ処理自体は
  // エンジン側の残課題で、ここでは上限値だけを確認する）
  assert.equal(effectiveBenchLimit("self", registry, [plain]), 5);
});

// ---- なみのりビーチ: 付与アクション -----------------------------------------

test("なみのりビーチ: バトル場の水ポケモンは番ごとに1回、ベンチの水ポケモンと入れ替えられる", () => {
  const registry = buildRegistry(seed, [
    { actionId: "surfing-beach#a1", controller: "self" },
  ]);
  const sides = {
    self: {
      active: mon({ id: "aqua-a", types: ["water"], zone: "active" }),
      bench: [mon({ id: "aqua-b", types: ["water"] }), mon({ id: "leaf-b", types: ["grass"] })],
    },
    opponent: {
      active: mon({ id: "opp-a", owner: "opponent", types: ["water"], zone: "active" }),
      bench: [mon({ id: "opp-b", owner: "opponent", types: ["water"] })],
    },
  };
  const used = new Set();
  assert.equal(canUseGrantedSwitch(registry, sides, "self", used).available, true);
  // ベンチの草ポケモンとは入れ替えられない（対象は水ポケモンのみ）
  assert.equal(useGrantedSwitch(registry, sides, "self", "leaf-b", used).switched, false);
  // 水ポケモンと入れ替えられる
  const result = useGrantedSwitch(registry, sides, "self", "aqua-b", used);
  assert.equal(result.switched, true);
  assert.equal(sides.self.active.id, "aqua-b");
  assert.equal(sides.self.bench[0].id, "aqua-a");
  // 同じ番に2回目は使えない
  assert.equal(canUseGrantedSwitch(registry, sides, "self", used).available, false);
  // おたがいに効くので、相手も自分の番に使える
  assert.equal(canUseGrantedSwitch(registry, sides, "opponent", used).available, true);
});

test("なみのりビーチ: バトル場が水ポケモンでなければ使えない", () => {
  const registry = buildRegistry(seed, [
    { actionId: "surfing-beach#a1", controller: "self" },
  ]);
  const sides = {
    self: {
      active: mon({ id: "fire-a", types: ["fire"], zone: "active" }),
      bench: [mon({ id: "aqua-b", types: ["water"] })],
    },
    opponent: { active: null, bench: [] },
  };
  assert.equal(canUseGrantedSwitch(registry, sides, "self", new Set()).available, false);
});

// ---- seed 全体の再検証 --------------------------------------------------------

test("継続効果ラウンド後の seed 全体がバリデータを通過する", () => {
  const r = validateCardSeedFile(seed);
  assert.equal(r.ok, true, JSON.stringify(r.errors, null, 1));
});
