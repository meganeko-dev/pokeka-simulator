import { test } from "node:test";
import assert from "node:assert/strict";
import { planUltraBallDeclaration, runCyrano, runUltraBall } from "../src/search-prototype.mjs";

const ex = (id, name) => ({ id, name, category: "pokemon", isPokemonEx: true });
const pokemon = (id, name) => ({ id, name, category: "pokemon", isPokemonEx: false });
const trainer = (id, name) => ({ id, name, category: "trainer" });

test("シアノ: 候補ex0枚で0枚選択と候補ex1枚で0枚選択は、公開ログが同一で本人は山札を確認できる", () => {
  const noCandidate = runCyrano({
    deck: [pokemon("p1", "ポケモンA"), trainer("t1", "グッズA")],
    selectedIds: [],
  });
  const oneCandidateNotChosen = runCyrano({
    deck: [ex("e1", "ポケモンexA"), trainer("t1", "グッズA")],
    selectedIds: [],
  });

  // 本人はどちらも山札を確認できている。
  for (const result of [noCandidate, oneCandidateNotChosen]) {
    const inspected = result.privateEvents.find((event) => event.type === "deckInspected");
    assert.ok(inspected, "本人の山札確認イベントがある");
    assert.equal(inspected.deckCardNames.length, 2);
  }
  // 相手向け公開ログ・公開イベントは同一（公開0枚、山札を切った）。
  assert.deepEqual(noCandidate.publicLogLines, ["公開0枚", "山札を切った"]);
  assert.deepEqual(oneCandidateNotChosen.publicLogLines, noCandidate.publicLogLines);
  assert.deepEqual(oneCandidateNotChosen.publicEvents, noCandidate.publicEvents);
  // 公開側に候補の有無が漏れていない。
  assert.equal(JSON.stringify(noCandidate.publicEvents).includes("ポケモンexA"), false);
  assert.equal(JSON.stringify(oneCandidateNotChosen.publicEvents).includes("ポケモンexA"), false);
});

test("シアノ: 2枚選んだらその2枚の名前だけが相手に見え、選ばなかった候補は見えない", () => {
  const result = runCyrano({
    deck: [ex("e1", "ポケモンexA"), ex("e2", "ポケモンexB"), ex("e3", "ポケモンexC"), trainer("t1", "グッズA")],
    selectedIds: ["e1", "e3"],
  });
  assert.deepEqual(result.found.map((card) => card.name), ["ポケモンexA", "ポケモンexC"]);
  assert.deepEqual(result.publicLogLines, ["公開2枚: ポケモンexA、ポケモンexC", "山札を切った"]);
  const publicJson = JSON.stringify(result.publicEvents);
  assert.equal(publicJson.includes("ポケモンexB"), false, "選ばなかった候補は公開されない");
  assert.equal(publicJson.includes("グッズA"), false);
  // 残り山札には選ばなかった候補が残る。
  assert.deepEqual(result.remainingDeck.map((card) => card.id), ["e2", "t1"]);
});

test("シアノ: 候補でないカードや上限超過の選択は拒否される", () => {
  assert.throws(() =>
    runCyrano({ deck: [pokemon("p1", "ポケモンA")], selectedIds: ["p1"] }),
  );
  assert.throws(() =>
    runCyrano({
      deck: [ex("e1", "A"), ex("e2", "B"), ex("e3", "C"), ex("e4", "D")],
      selectedIds: ["e1", "e2", "e3", "e4"],
    }),
  );
});

test("ハイパーボール: 自身＋他1枚では宣言不可、自身＋他2枚ではコスト支払い後にサーチへ進める", () => {
  const ultraBall = trainer("ub", "ハイパーボール");
  const handTooSmall = [ultraBall, pokemon("p1", "ポケモンA")];
  const declaration = planUltraBallDeclaration({ hand: handTooSmall, sourceCardId: "ub" });
  assert.equal(declaration.canDeclare, false);
  assert.deepEqual(declaration.costCandidates.map((card) => card.id), ["p1"]);

  const cannotDeclare = runUltraBall({
    hand: handTooSmall,
    sourceCardId: "ub",
    costCardIds: ["p1"],
    deck: [pokemon("p2", "ポケモンB")],
    selectedIds: ["p2"],
  });
  assert.equal(cannotDeclare.status, "cannotDeclare");

  const hand = [ultraBall, pokemon("p1", "ポケモンA"), trainer("t1", "グッズA"), trainer("t2", "グッズB")];
  const result = runUltraBall({
    hand,
    sourceCardId: "ub",
    costCardIds: ["p1", "t1"],
    deck: [trainer("t3", "グッズC"), pokemon("p2", "ポケモンB")],
    selectedIds: ["p2"],
  });
  assert.equal(result.status, "resolved");
  assert.deepEqual(result.costDiscard.map((card) => card.id), ["p1", "t1"]);
  assert.deepEqual(result.handAfterCost.map((card) => card.id), ["t2"]);
  assert.deepEqual(result.handAfter.map((card) => card.id), ["t2", "p2"]);
  assert.deepEqual(result.publicLogLines, ["公開1枚: ポケモンB", "山札を切った"]);
});

test("ハイパーボール: 使用カード自身をコストに含める回答は拒否される", () => {
  const hand = [trainer("ub", "ハイパーボール"), pokemon("p1", "ポケモンA"), trainer("t1", "グッズA")];
  assert.throws(() =>
    runUltraBall({
      hand,
      sourceCardId: "ub",
      costCardIds: ["ub", "p1"],
      deck: [pokemon("p2", "ポケモンB")],
      selectedIds: [],
    }),
  );
});

test("ハイパーボール: サーチ不発（0枚選択）でも使用は成立する", () => {
  const hand = [trainer("ub", "ハイパーボール"), pokemon("p1", "ポケモンA"), trainer("t1", "グッズA")];
  const result = runUltraBall({
    hand,
    sourceCardId: "ub",
    costCardIds: ["p1", "t1"],
    deck: [trainer("t2", "グッズB")],
    selectedIds: [],
  });
  assert.equal(result.status, "resolved");
  assert.deepEqual(result.found, []);
  assert.deepEqual(result.publicLogLines, ["公開0枚", "山札を切った"]);
});
