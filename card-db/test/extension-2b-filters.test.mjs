// エンジン拡張 第2弾 2b: 新しいフィルタ（hasAbility、isMegaEvolutionEx、isRuleBox、場のポケモンの hasCondition）と、きぜつ条件の filter。
import { test } from "node:test";
import assert from "node:assert/strict";
import { board } from "./helpers/extension-catalog.mjs";
import { validateFilterExpr, validateConditionExpr } from "../src/validator.mjs";

const countField = (b, filter) => b.win.catalogCount(b.S, "you", { kind: "pokemonInZone", side: "opponent", zone: "field", filter });
const countTrash = (b, filter) => b.win.catalogCount(b.S, "you", { kind: "cardsInZone", side: "self", zone: "discard", filter });

test("hasAbility: 場では、なくなっている特性を数えない。トラッシュでは印刷された特性で数える", () => {
  const b = board(["シロナのロズレイド"], ["シロナのロズレイド", "ビクティニ", "ヒトモシ"]);
  assert.equal(countField(b, { hasAbility: true }), b.S.cpu.bench.concat(b.S.cpu.active).filter((p) => b.win.pk(p.name).ability).length);
  assert.equal(countField(b, { hasAbility: "グローリーエール" }), 1);
  const c = board(["シロナのロズレイド"], ["シロナのロズレイド", "ビクティニ"], { stadium: "伝説の溶岩洞（左）", trash: { you: ["シロナのロズレイド", "ジュペッタ", "カゲボウズ", "ヒトモシ", "基本草エネルギー"] } });
  assert.equal(countField(c, { hasAbility: true }), 1, "進化ポケモンの特性は溶岩洞でなくなる");
  assert.equal(countField(c, { hasAbility: false }), 1);
  assert.equal(countField(c, { not: { hasAbility: true } }), 1);
  assert.equal(countTrash(c, { hasAbility: "グローリーエール" }), 1);
  assert.equal(countTrash(c, { hasAbility: "ばけがくれ" }), 2);
});

test("isMegaEvolutionEx と isRuleBox", () => {
  const b = board(["ドロンチ"], ["メガガルーラex", "メガヤンマex", "ドラパルトex", "ドロンチ"]);
  assert.equal(countField(b, { isMegaEvolutionEx: true }), 1, "メガヤンマexは、名前が「メガ」で始まるがメガシンカexではない");
  assert.equal(countField(b, { isMegaEvolutionEx: false }), 3);
  assert.equal(countField(b, { isRuleBox: true }), 3);
  assert.equal(countField(b, { isRuleBox: false }), 1);
});

test("場のポケモンの hasCondition", () => {
  const b = board(["ドロンチ"], ["メガガルーラex", "ドロンチ"]);
  b.S.cpu.active.conditions = ["poisoned"];
  assert.equal(countField(b, { hasCondition: "poisoned" }), 1);
  assert.equal(countField(b, { hasCondition: ["burned", "poisoned"] }), 1);
  assert.equal(countField(b, { hasCondition: "asleep" }), 0);
});

test("きぜつ条件の filter: 前の相手の番にきぜつしたポケモンの名前で絞る。CPUの view でも同じ", () => {
  const at = (names, filter, o = {}) => {
    const b = board(["ドロンチ"], ["ドロンチ"], { turn: "cpu" });
    names.forEach((n) => b.win.recordPokemonKo("you", !!o.checkup, "attackDamage", n));
    b.S.phase = "自分の番"; b.S.you.ownTurns += o.turns || 1;
    const d = { kind: "pokemonKoedOnOpponentPrevTurn", ...(filter ? { filter } : {}) };
    const r = [b.S, b.win.projectView(b.S, "you")].map((st) => b.win.catalogEvalDeclaration(st, "you", d));
    assert.equal(r[0], r[1]);
    return r[0];
  };
  const R = { nameIncludes: "ロケット団の" };
  assert.equal(at(["ロケット団のデルビル"], R), true);
  assert.equal(at(["ドロンチ"], R), false);
  assert.equal(at(["ドロンチ"]), true);
  assert.equal(at(["ドロンチ", "ロケット団のデルビル"], R), true, "2匹きぜつしたら、どちらかが合えばよい");
  assert.equal(at(["ロケット団のデルビル"], R, { turns: 2 }), false, "1番たつと使えない");
  assert.equal(at(["ロケット団のデルビル"], R, { checkup: true }), false, "ポケモンチェックのきぜつは数えない");
});

test("検証器: 新しいフィルタのキーと、きぜつ条件の filter", () => {
  const n = (f) => validateFilterExpr(f).errors.length;
  assert.equal(n({ hasAbility: true }) + n({ hasAbility: "ばけがくれ" }) + n({ isMegaEvolutionEx: true, isRuleBox: false, minAttachedEnergy: 3 }), 0);
  for (const f of [{ hasAbility: "" }, { hasAbility: 1 }, { isMegaEvolutionEx: "yes" }, { isRuleBox: 1 }, { minAttachedEnergy: 0 }]) assert.ok(n(f) > 0, JSON.stringify(f));
  const c = (filter) => validateConditionExpr({ kind: "pokemonKoedOnOpponentPrevTurn", filter }).errors.length;
  assert.equal(c({ nameIncludes: "ロケット団の" }), 0);
  assert.ok(c({ nope: 1 }) > 0);
});
