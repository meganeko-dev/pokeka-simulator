// 効果プリミティブの引数型を確認するための最小試作。
//
// attachEnergy.toPokemon は単一の対象IDであり、選択結果リストではない。
// 選択結果リストから1匹へ付ける場合は、forEach で個別の対象IDを取り出す。

export function attachEnergy({ cards, toPokemon, attachedByPokemon }) {
  if (!Array.isArray(cards)) {
    throw new Error("attachEnergy: cards はカードIDリストでなければならない");
  }
  if (Array.isArray(toPokemon) || typeof toPokemon !== "string" || toPokemon.length === 0) {
    throw new Error("attachEnergy: toPokemon は単一の対象IDでなければならない");
  }
  if (!attachedByPokemon || typeof attachedByPokemon !== "object") {
    throw new Error("attachEnergy: attachedByPokemon が必要");
  }
  const attached = attachedByPokemon[toPokemon] ?? [];
  attachedByPokemon[toPokemon] = [...attached, ...cards];
  return { toPokemon, attachedCards: [...cards] };
}

// swapWithDeckCard（設計書 v1.2.8、4.5.1）: 場のポケモンと山札内カードを、
// 状態を引き継いで入れ替える専用プリミティブの最小試作。
//
// pokemon は盤面のポケモン個体（オブジェクト）を、deck は山札（カードの配列）、
// card は deck に含まれるカード（オブジェクト）を表す。
// 入れ替え後の個体は、ついているカード（attachedCards）・ダメカン
// （damageCounters）・特殊状態（conditions）・かかっている効果（effects）・
// 場に出てからの経過ターン（turnsInPlay）をすべて引き継ぎ、名前と性能
// （name / hp）だけが card のものになる。進化前のカードは個体の一部として
// 場に残る前提のため、ここでは扱わない（個体モデルの外）。
// 入れ替えた元のカードは deck へもどす。シャッフルは含まない
// （必要な場合は後続の shuffleDeck で行う）。
export function swapWithDeckCard({ pokemon, deck, card }) {
  if (!pokemon || typeof pokemon !== "object" || Array.isArray(pokemon)) {
    throw new Error("swapWithDeckCard: pokemon はポケモン個体でなければならない");
  }
  if (!Array.isArray(deck)) {
    throw new Error("swapWithDeckCard: deck はカードの配列でなければならない");
  }
  if (!card || typeof card !== "object") {
    throw new Error("swapWithDeckCard: card は山札内カードでなければならない");
  }
  const ix = deck.indexOf(card);
  if (ix < 0) {
    throw new Error("swapWithDeckCard: card が山札に含まれていない");
  }
  deck.splice(ix, 1);
  const outgoing = { id: pokemon.cardId, name: pokemon.name };
  pokemon.cardId = card.id;
  pokemon.name = card.name;
  if (card.hp !== undefined) pokemon.hp = card.hp;
  deck.push(outgoing);
  return { pokemon, outgoingCard: outgoing, incomingCard: card };
}

export function drawCards({ deck, hand, count }) {
  if (!Array.isArray(deck) || !Array.isArray(hand)) {
    throw new Error("drawCards: deck と hand は配列でなければならない");
  }
  if (!Number.isInteger(count) || count < 0) {
    throw new Error("drawCards: count は0以上の整数でなければならない");
  }
  const drawn = deck.splice(0, count);
  hand.push(...drawn);
  return drawn;
}
