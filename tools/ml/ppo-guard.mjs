// 段4B で決めた学習の止める線（WP2-PPO-4B）。失敗 > 0.5%、1回りの平均 approx KL > 0.05、版2b との KL > 0.5。
export function guardReasons(row) {
  const r = [], c = row.collect || {}, t = row.train || {};
  if (c.games && c.failed / c.games > 0.005) r.push(`集めた試合の失敗 ${c.failed}/${c.games}`);
  // 比較系列では、失敗・置き換え・罰の対応は、学ぶ前に scale-guard.mjs の collectReasons でも見る（線は 0.1% と、罰・漏れの1件。ここの 0.5% より先に止まる）
  if (t.approxKlOld > 0.05) r.push(`approx KL ${t.approxKlOld}`);
  if (t.klRef > 0.5) r.push(`版2b との KL ${t.klRef}`);
  // 罰の対応付け（WP2-TRAIN-5）: 失敗・重複・相手側への誤り・検出器の例外は、1件でも止める
  if (c.pen) for (const k of ["unmatched", "duplicate", "wrongSide", "probeErrors"]) if (c.pen[k] > 0) r.push(`罰の対応付け ${k} ${c.pen[k]}`);
  return r;
}
