// 比較系列の乱数（モデル拡大 段階0。docs/cpu-ml-scaling-stage0-2026-12-28.md 第4節）。
// 1試合の外の条件は「系列・回り・回りの中の通し番号・用途」だけで決まる。ワーカーの番号や、前の試合の長さは入らない。
import crypto from "node:crypto";

export const SERIES_SEED_START = 800000, SERIES_SEED_SPAN = 100000;
/** series の記録で、合法な候補全部の確率の対数を残す判断。(通し番号 × 31 + 判断の番号) がこの数で割り切れる所 */
export const DIST_EVERY = 100;
export const distSaved = (index, i) => (index * 31 + i) % DIST_EVERY === 0;
export const PURPOSES = ["deal", "swap", "policy:you", "policy:cpu"];

const u32 = (s) => crypto.createHash("sha256").update(s).digest().readUInt32LE(0);
const check = (series, ...ns) => {
  if (!/^[a-z0-9-]+$/.test(series || "")) throw new Error("系列の名前が正しくない: " + series);
  for (const n of ns) if (!Number.isInteger(n) || n < 0) throw new Error("回り・通し番号が正しくない: " + n);
};

/** 試合1つの、用途ごとの乱数の種 */
export function purposeSeed(series, iter, index, purpose) {
  check(series, iter, index);
  if (!PURPOSES.includes(purpose)) throw new Error("知らない用途: " + purpose);
  return u32(`${series}|${iter}|${index}|${purpose}`);
}

/** エンジンのシード。範囲を使い切るまで重ならない（20回り × 2万試合なら、1つを最大4回） */
export function engineSeed(iter, index, gamesPerIter) {
  if (!Number.isInteger(gamesPerIter) || index >= gamesPerIter) throw new Error("通し番号が、1回りの試合数を超えている");
  return SERIES_SEED_START + ((iter * gamesPerIter + index) % SERIES_SEED_SPAN);
}

/** 学習の処理の種（重みの初め init、蒸留の順 distill、PPO のバッチの順 ppo）。train.py --seed に渡す（feed が ×1000 するので小さくする） */
export function trainSeed(series, iter, purpose) {
  check(series, iter);
  if (!["init", "distill", "ppo"].includes(purpose)) throw new Error("知らない用途: " + purpose);
  return 1 + (u32(`${series}|${iter}|train|${purpose}`) % 4000000);
}

/** 外の条件のハッシュ（16進16桁）。キーの順はここで固定する */
export const EXO_KEYS = ["series", "iter", "index", "seed", "deckYou", "deckCpu", "aSide", "first", "opp", "learner", "ruleLook", "fixedOpp", "rulePolicies", "penalty", "temp"];
export function exoHash(x) {
  const miss = EXO_KEYS.filter((k) => x[k] === undefined), more = Object.keys(x).filter((k) => !EXO_KEYS.includes(k));
  if (miss.length || more.length) throw new Error(`外の条件の項目が合わない: 無い ${miss} 余分 ${more}`);
  return crypto.createHash("sha256").update(JSON.stringify(EXO_KEYS.map((k) => [k, x[k]]))).digest("hex").slice(0, 16);
}
/** 1回り全体のハッシュ。rows: [[通し番号, ハッシュ]…]。欠け・重なりがあれば止める */
export function roundHash(rows, gamesPerIter) {
  const s = rows.slice().sort((a, b) => a[0] - b[0]);
  if (s.length !== gamesPerIter || s.some(([i], k) => i !== k)) throw new Error(`通し番号に欠けか重なりがある（${s.length} / ${gamesPerIter}）`);
  return crypto.createHash("sha256").update(s.map((x) => x[1]).join("")).digest("hex");
}
