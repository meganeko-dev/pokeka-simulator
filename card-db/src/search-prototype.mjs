// シアノ／ハイパーボール相当の searchDeck 最小試作。
//
// 本人向け非公開イベントと相手向け公開イベントを分けて生成する。
// レビュー指摘への対応:
// - シアノで候補ex0枚・0枚選択と、候補ex1枚・0枚選択では、本人はどちらも
//   山札を確認でき、相手向け公開ログは同一（公開0枚、山札を切った）になる。
//   同一にするのは「公開結果が同じで、非公開の候補数だけが異なる」場合に限る。
// - 2枚選んだ場合はその2枚の名前だけが相手に見え、選ばなかった候補は見えない。
// - ハイパーボールでは使用カード自身をコスト候補から除外する。
//
// カードは { id, name, category, isPokemonEx, ... } のオブジェクトで表す。
// シャッフルの乱数自体は試作範囲外とし、残り山札の順序はそのまま返す
// （公開イベントとして「山札を切った」ことだけを記録する）。

import { planSelection, validateSelectionAnswer } from "./selection.mjs";

export function matchesFilter(card, filter) {
  if (!filter) return true;
  if (filter.category !== undefined && card.category !== filter.category) return false;
  if (filter.subCategory !== undefined && card.subCategory !== filter.subCategory) return false;
  if (filter.isPokemonEx !== undefined && Boolean(card.isPokemonEx) !== filter.isPokemonEx) return false;
  if (filter.isBasicPokemon !== undefined && Boolean(card.isBasicPokemon) !== filter.isBasicPokemon) return false;
  if (filter.name !== undefined && card.name !== filter.name) return false;
  if (filter.hpAtMost !== undefined && !(card.category === "pokemon" && typeof card.hp === "number" && card.hp <= filter.hpAtMost)) return false;
  if (filter.types !== undefined && !filter.types.some((t) => (card.types ?? []).includes(t))) return false;
  if (filter.and !== undefined && !filter.and.every((f) => matchesFilter(card, f))) return false;
  if (filter.or !== undefined && !filter.or.some((f) => matchesFilter(card, f))) return false;
  if (filter.not !== undefined && matchesFilter(card, filter.not)) return false;
  return true;
}

/**
 * searchDeck 相当の処理を実行する。
 * 本人は候補の有無にかかわらず山札全体を確認できる（skipIfNoCandidates: false）。
 * 相手向け公開イベントには、選ばれたカードの名前と「山札を切った」ことだけを含め、
 * 候補数や選ばなかった候補は含めない。
 */
export function runSearchDeck({ deck, filter, maxCount, selectedIds }) {
  const candidates = deck.filter((card) => matchesFilter(card, filter));
  const plan = planSelection({
    candidateCount: candidates.length,
    count: { kind: "upTo", value: maxCount },
    selectionRequirement: "optional",
    skipIfNoCandidates: false,
    phase: "resolution",
  });
  const answerCheck = validateSelectionAnswer(
    plan.pendingSelection,
    selectedIds,
    candidates.map((card) => card.id),
  );
  if (!answerCheck.ok) {
    throw new Error(`searchDeck の選択が不正: ${answerCheck.errors.join("; ")}`);
  }
  const selectedIdSet = new Set(selectedIds);
  const found = candidates.filter((card) => selectedIdSet.has(card.id));
  const remainingDeck = deck.filter((card) => !selectedIdSet.has(card.id));

  const privateEvents = [
    {
      visibility: "actor",
      type: "deckInspected",
      deckCardNames: deck.map((card) => card.name),
      candidateNames: candidates.map((card) => card.name),
    },
    {
      visibility: "actor",
      type: "searchSelected",
      selectedNames: found.map((card) => card.name),
    },
  ];
  const publicEvents = [
    {
      visibility: "public",
      type: "cardsRevealed",
      cardNames: found.map((card) => card.name),
    },
    { visibility: "public", type: "deckShuffled" },
  ];
  const publicLogLines = [
    found.length === 0
      ? "公開0枚"
      : `公開${found.length}枚: ${found.map((card) => card.name).join("、")}`,
    "山札を切った",
  ];

  return { found, remainingDeck, candidates, privateEvents, publicEvents, publicLogLines };
}

/** シアノ相当: 山札からポケモンexを3枚まで選び、相手に見せて手札に加える。 */
export function runCyrano({ deck, selectedIds }) {
  return runSearchDeck({
    deck,
    filter: { category: "pokemon", isPokemonEx: true },
    maxCount: 3,
    selectedIds,
  });
}

/**
 * ハイパーボールの宣言可否。コスト候補は使用カード自身を除く手札。
 * 自身＋他1枚では宣言不可、自身＋他2枚では宣言可能。
 */
export function planUltraBallDeclaration({ hand, sourceCardId }) {
  const costCandidates = hand.filter((card) => card.id !== sourceCardId);
  const plan = planSelection({
    candidateCount: costCandidates.length,
    count: { kind: "fixed", value: 2 },
    selectionRequirement: "mandatoryExact",
    skipIfNoCandidates: false,
    phase: "cost",
  });
  return { ...plan, costCandidates };
}

/**
 * ハイパーボール相当: 自身を除く手札2枚をコストとして捨て、
 * 山札からポケモンを1枚まで探して相手に見せ、手札に加える。
 * 宣言できない場合は { status: "cannotDeclare" } を返す。
 * コスト回答が不正（自身を含む、枚数が違う等）な場合は例外を投げる。
 */
export function runUltraBall({ hand, sourceCardId, costCardIds, deck, selectedIds }) {
  const declaration = planUltraBallDeclaration({ hand, sourceCardId });
  if (!declaration.canDeclare) {
    return { status: "cannotDeclare", reason: declaration.reason, costCandidates: declaration.costCandidates };
  }
  const costCheck = validateSelectionAnswer(
    declaration.pendingSelection,
    costCardIds,
    declaration.costCandidates.map((card) => card.id),
  );
  if (!costCheck.ok) {
    throw new Error(`ハイパーボールのコスト選択が不正: ${costCheck.errors.join("; ")}`);
  }
  const costIdSet = new Set(costCardIds);
  const costDiscard = hand.filter((card) => costIdSet.has(card.id));
  const handAfterCost = hand.filter((card) => card.id !== sourceCardId && !costIdSet.has(card.id));

  const search = runSearchDeck({
    deck,
    filter: { category: "pokemon" },
    maxCount: 1,
    selectedIds,
  });

  return {
    status: "resolved",
    costDiscard,
    handAfterCost,
    handAfter: [...handAfterCost, ...search.found],
    found: search.found,
    remainingDeck: search.remainingDeck,
    privateEvents: search.privateEvents,
    publicEvents: search.publicEvents,
    publicLogLines: search.publicLogLines,
  };
}
