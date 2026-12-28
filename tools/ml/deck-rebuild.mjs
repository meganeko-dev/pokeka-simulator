// 乙・C・D の記録（sequential の種）から、試合ごとの、入れ替えた後の両方のデッキ（60枚ずつ）を作り直す。
// 記録には入れ替えの枚数しか無い。集めた処理は1本の乱数を「デッキ選び → 入れ替え → 手の選び方」の順に使い続けるので、
// 1つ前の試合で手の選び方に使った回数（記録に無い）を順に試し、記録のデッキ名・席・先攻・相手・枚数・学ぶ側の側が全部合う続き方だけを残す。
// 合う続き方が2つ以上残る間は両方を進め、後の試合で合わなくなった方を捨てる。最後まで決まらない試合は、残った候補を全部返す。
import { TRAIN_DECKS, loadDeckFile, buildPool, mutateDeck } from "./deck-mutate.mjs";
import { collectRandSeed } from "./ppo-collect.mjs";

const step = (x) => ((x ^= x << 13), (x ^= x >>> 17), (x ^= x << 5), x >>> 0);
const tally = (cards, norm) => { const m = new Map(); for (const c of cards) if (c.count) m.set(norm(c.name), (m.get(norm(c.name)) || 0) + c.count); return m; };

/** games: [{ row（試合の行）, used（記録した判断の数 = 手の選び方の最低の回数） }]。返り値は試合ごとの、残った候補の配列 [{ A, B }]（名前 → 枚数。1つなら決まった） */
export function rebuildDecks(root, header, games, norm = (n) => n, maxDraws = 3000) {
  if (header.seedScheme !== "sequential") throw new Error("sequential の記録だけ");
  const decks = Object.fromEntries(TRAIN_DECKS.map((id) => [id, loadDeckFile(root, id)])), pool = buildPool(root, norm), N = TRAIN_DECKS.length, mix = header.mix;
  const plain = Object.fromEntries(TRAIN_DECKS.map((id) => [id, tally(decks[id].cards, norm)]));
  let front = [{ x: collectRandSeed(header.iter, header.worker, header.runSeed) >>> 0 || 1, prev: null, decks: null }], prevUsed = 0, first = true;
  const layers = [];
  for (const { row, used } of games) {
    const next = new Map();
    for (const f of front) {
      let base = f.x; for (let i = 0; i < prevUsed; i++) base = step(base);
      for (let k = 0; k <= (first ? 0 : maxDraws); k++, base = step(base)) {
        let x = base; const r = () => ((x = step(x)), x / 4294967296);
        if (TRAIN_DECKS[Math.floor(r() * N)] !== row.decks.A || TRAIN_DECKS[Math.floor(r() * N)] !== row.decks.B) continue;
        if ((r() < 0.5 ? "you" : "cpu") !== row.aSide || (r() < 0.5 ? "you" : "cpu") !== row.first) continue;
        const u = r(); if ((u < mix[0] ? "self" : u < mix[0] + mix[1] ? "frozen" : "rule") !== row.opp) continue;
        const mutated = r() < header.mutate; let ma = null, mb = null;
        if (mutated) { ma = mutateDeck(decks[row.decks.A], pool, r, 3 + Math.floor(r() * 10)); mb = mutateDeck(decks[row.decks.B], pool, r, 3 + Math.floor(r() * 10)); }
        if ((ma ? ma.swaps.length : 0) !== row.decks.swapsA || (mb ? mb.swaps.length : 0) !== row.decks.swapsB) continue;
        const learner = r() < 0.5 ? "you" : "cpu"; if (row.opp === "self" ? row.ctl.you !== "cur" || row.ctl.cpu !== "cur" : row.ctl[learner] !== "cur" || row.ctl[learner === "you" ? "cpu" : "you"] !== row.opp) continue;
        if (row.opp === "frozen" && Math.floor(r() * header.frozen.length) !== row.frozenIx) continue;
        if (row.opp === "rule" && r() < 0.5 !== row.ruleLook) continue;
        if (!next.has(x)) next.set(x, { x, prev: [], decks: { A: ma ? tally(ma.deck.cards, norm) : plain[row.decks.A], B: mb ? tally(mb.deck.cards, norm) : plain[row.decks.B] } });
        next.get(x).prev.push(f);
      }
    }
    if (!next.size) throw new Error("記録と合う続き方が無い: " + row.gameId);
    front = [...next.values()]; layers.push(front); prevUsed = used; first = false;
  }
  // 最後まで続いた物だけを残し、デッキの中身が1通りに決まるかを見る
  const alive = new Set(front), out = new Array(layers.length), key = (d) => JSON.stringify([d.A, d.B].map((m) => [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1))));
  for (let i = layers.length - 1; i >= 0; i--) {
    const L = layers[i].filter((n) => alive.has(n)); out[i] = [...new Map(L.map((n) => [key(n.decks), n.decks])).values()];
    for (const n of L) for (const p of n.prev) alive.add(p);
  }
  return out;
}
