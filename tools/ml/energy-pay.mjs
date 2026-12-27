// エネルギーを払えるかの計算。悪い手の検出器（bad-moves.mjs）と、モデルの追加の特徴量（features2.mjs、ブラウザでも読む）の両方が使う。
const uniq = (a) => [...new Set(a)];

/**
 * 手元の手段で need（足りないタイプの並び）を払えるか。数え切れる組み合わせを全部試す。
 * res: { manual 手貼りの回数, hand [[タイプ…]…], tanka 夜のタンカの枚数, trash [タイプ], crispin アカマツの回数, unseen [タイプ], sw つけかえの枚数, donors [タイプ], dance みどりのまいの回数 }
 */
export function canPay(need, res) {
  if (!need.length) return true;
  const [t, ...rest] = [...need].sort((a, b) => (a === "colorless") - (b === "colorless"));
  const ok = (types) => t === "colorless" || types.includes(t);
  const without = (a, i) => a.filter((_, j) => j !== i);
  if (res.manual > 0 && res.hand.some((h, i) => ok(h) && canPay(rest, { ...res, manual: res.manual - 1, hand: without(res.hand, i) }))) return true;
  if (res.manual > 0 && res.tanka > 0 && res.trash.some((x, i) => ok([x]) && canPay(rest, { ...res, manual: res.manual - 1, tanka: res.tanka - 1, trash: without(res.trash, i) }))) return true;
  if (res.dance > 0 && ok(["grass"])) {
    const i = res.hand.findIndex((h) => h.length === 1 && h[0] === "grass");
    if (i >= 0 && canPay(rest, { ...res, dance: res.dance - 1, hand: without(res.hand, i) })) return true;
  }
  if (res.sw > 0 && res.donors.some((x, i) => ok([x]) && canPay(rest, { ...res, sw: res.sw - 1, donors: without(res.donors, i) }))) return true;
  if (res.crispin > 0) { // ちがうタイプ2枚まで: 1枚は手札、残りを付ける
    for (const x of uniq(res.unseen)) {
      const ys = uniq(res.unseen).filter((y) => y !== x);
      if (ok([x]) && [null, ...ys].some((y) => canPay(rest, { ...res, crispin: res.crispin - 1, hand: y ? [...res.hand, [y]] : res.hand }))) return true;
      if (res.manual > 0 && ok([x]) && canPay(rest, { ...res, crispin: res.crispin - 1, manual: res.manual - 1 })) return true;
    }
  }
  return false;
}
