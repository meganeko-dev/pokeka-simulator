// 集計（設計メモ 第6.3・7.5・15.3節）。
// 組の中の試合は独立ではないので、主な値は組を単位に計算する。
// 試合を独立とみなした Wilson の区間は参考値として並べる（狭く見える可能性がある）。

export function wilson(wins, n, z = 1.96) {
  if (!n) return null;
  const p = wins / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { p, lo: Math.max(0, c - h), hi: Math.min(1, c + h), n };
}

// 決まった種から作る疑似乱数（ブートストラップを再現できるようにする）
function lcg(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

/** 値の配列の平均と95%信頼区間。30個以上は正規近似、30個未満はブートストラップ。 */
export function meanCI(values, { seed = 12345, resamples = 4000 } = {}) {
  const n = values.length;
  if (!n) return null;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  if (n >= 30) {
    const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
    const se = sd / Math.sqrt(n);
    return { mean, lo: mean - 1.96 * se, hi: mean + 1.96 * se, n, method: "normal" };
  }
  const rnd = lcg(seed);
  const means = [];
  for (let r = 0; r < resamples; r++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += values[Math.floor(rnd() * n)];
    means.push(s / n);
  }
  means.sort((a, b) => a - b);
  return { mean, lo: means[Math.floor(resamples * 0.025)], hi: means[Math.floor(resamples * 0.975)], n, method: "bootstrap" };
}

/**
 * games: games.jsonl の行（status, winnerDeck, pairId, deckAside, deckAfirst ...）
 * 返り値: summary.json の集計部分
 */
export function summarize(games) {
  const ok = games.filter((g) => g.status === "ok");
  const failed = games.filter((g) => g.status !== "ok");
  const decided = ok.filter((g) => g.winnerDeck === "A" || g.winnerDeck === "B");
  const draws = ok.filter((g) => g.winnerDeck === null);
  const aWins = decided.filter((g) => g.winnerDeck === "A").length;

  const failureReasons = {};
  for (const g of failed) failureReasons[g.failure.reason] = (failureReasons[g.failure.reason] || 0) + 1;

  // 組スコア: 組の中で決着した試合のうち、デッキAが勝った割合
  const byPair = new Map();
  for (const g of ok) {
    if (!byPair.has(g.pairId)) byPair.set(g.pairId, { w: 0, n: 0, wHalf: 0, nHalf: 0 });
    const p = byPair.get(g.pairId);
    p.nHalf++;
    if (g.winnerDeck === "A") { p.w++; p.n++; p.wHalf += 1; }
    else if (g.winnerDeck === "B") { p.n++; }
    else p.wHalf += 0.5;
  }
  const pairScores = [...byPair.values()].filter((p) => p.n > 0).map((p) => p.w / p.n);
  const pairScoresHalf = [...byPair.values()].filter((p) => p.nHalf > 0).map((p) => p.wHalf / p.nHalf);

  const split = (pred) => {
    const sub = decided.filter(pred);
    return wilson(sub.filter((g) => g.winnerDeck === "A").length, sub.length);
  };
  const turns = ok.map((g) => g.turns);
  return {
    games: games.length,
    completed: ok.length,
    failed: failed.length,
    failureRate: games.length ? failed.length / games.length : 0,
    failureReasons,
    draws: draws.length,
    decided: decided.length,
    deckA: {
      winRateByPair: meanCI(pairScores),
      winRateByPairDrawHalf: meanCI(pairScoresHalf),
      winRateWilsonReference: wilson(aWins, decided.length),
      whenYouSide: split((g) => g.deckAside === "you"),
      whenCpuSide: split((g) => g.deckAside === "cpu"),
      whenFirst: split((g) => g.deckAfirst === true),
      whenSecond: split((g) => g.deckAfirst === false),
    },
    sideBias: {
      youSideWinRate: wilson(decided.filter((g) => g.winnerSide === "you").length, decided.length),
      firstPlayerWinRate: wilson(decided.filter((g) => g.winnerSide === g.firstPlayer).length, decided.length),
    },
    avgTurns: turns.length ? turns.reduce((a, b) => a + b, 0) / turns.length : null,
    reasons: ok.reduce((m, g) => { m[g.primary] = (m[g.primary] || 0) + 1; return m; }, {}),
    tiebreakGames: ok.filter((g) => g.tiebreaks > 0).length,
  };
}

/** 方針どうしの比較: 同じ組IDの組スコアの差（X − Y）の平均と信頼区間 */
export function pairedDiff(gamesX, gamesY) {
  const score = (games) => {
    const m = new Map();
    for (const g of games) {
      if (g.status !== "ok") continue;
      if (!m.has(g.pairId)) m.set(g.pairId, { w: 0, n: 0 });
      const p = m.get(g.pairId);
      if (g.winnerDeck === "A") { p.w++; p.n++; } else if (g.winnerDeck === "B") p.n++;
    }
    return m;
  };
  const x = score(gamesX), y = score(gamesY);
  const diffs = [];
  for (const [id, px] of x) {
    const py = y.get(id);
    if (py && px.n > 0 && py.n > 0) diffs.push(px.w / px.n - py.w / py.n);
  }
  const ci = meanCI(diffs);
  return { pairs: diffs.length, diff: ci, significant: ci ? (ci.lo > 0 || ci.hi < 0) : false };
}
