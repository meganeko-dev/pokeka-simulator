// 段4B で決めた学習の止める線（WP2-PPO-4B）。失敗 > 0.5%、1回りの平均 approx KL > 0.05、版2b との KL > 0.5。
export function guardReasons(row) {
  const r = [], c = row.collect || {}, t = row.train || {};
  if (c.games && c.failed / c.games > 0.005) r.push(`集めた試合の失敗 ${c.failed}/${c.games}`);
  if (t.approxKlOld > 0.05) r.push(`approx KL ${t.approxKlOld}`);
  if (t.klRef > 0.5) r.push(`版2b との KL ${t.klRef}`);
  return r;
}
