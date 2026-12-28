// モデル拡大の評価の集計。予定（plan.json）と実績が完全に一致した出力だけを読む。数値の線は scale-config.json。
//   node tools/ml/scale-summary.mjs --main DIR[,DIR…] --cond b0=b0-s1,b0-s2 [--distilled b0d-s1,b0d-s2] [--rule DIR] [--holdout DIR] [--gate5] [--json out.json]
// --main: 主評価（相手 A0）。A0 自身（id は a0）と条件の2本を含む。--distilled: 蒸留直後の2本（同じシード。別の DIR でもよい）。
// 差は、同じシードの試合の平均どうしの対の差（95%、正規近似）。2本の学習の揺れは区間に入らないので、1本ずつの値を並べる。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Table, cit, table } from "./eval5-summary.mjs";
import { assertEvalComplete } from "./eval-plan.mjs";
import { CFG, gate5Verdict } from "./scale-guard.mjs";

/** 1つ以上の出力を、それぞれ予定と照合してから、1つの表にする。シード・対面・相手の方策が違う物は混ぜない */
export function readPlanned(dirs, { oppPolicy = null, seeds = null } = {}) {
  let T = null, first = null; const plans = [];
  for (const dir of dirs) {
    const { plan } = assertEvalComplete(dir), key = JSON.stringify([plan.decks, plan.opps, plan.oppPolicy, plan.oppWeights, plan.seedStart, plan.seedEnd]);
    if (oppPolicy && plan.oppPolicy !== oppPolicy) throw new Error(`相手の方策が違う: ${plan.oppPolicy}（必要 ${oppPolicy}）`);
    if (seeds && (plan.seedStart !== seeds[0] || plan.seedEnd !== seeds[1])) throw new Error(`シードの範囲が、決めた ${seeds.join("〜")} と違う: ${plan.seedStart}〜${plan.seedEnd}`);
    if (first && first !== key) throw new Error("予定の違う評価を混ぜようとした");
    first = key; plans.push(plan); T ??= new Table(plan.seedStart, plan.seedEnd);
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".jsonl")).sort()) for (const l of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) if (l) T.add(JSON.parse(l));
  }
  const bad = T.check(); if (bad.length) throw new Error("そろっていない組み合わせ: " + bad.slice(0, 3).join(" "));
  return { T, plans };
}
/** 条件1つの、5回りの後の判定に要る数 */
export function gateInput(T, ids, { base = "a0", distilled = null, H = null } = {}) {
  const b = T.diff(ids, base, "bad"), b0 = T.mean(base, "bad"), perDeck = (X) => Object.fromEntries(X.decks.map((d) => [d, X.diff(ids, base, "win", { deck: d })]));
  return { main: T.diff(ids, base, "win"), improved: distilled ? T.diff(ids, distilled, "win") : null, decks: perDeck(T), bad: { rel: b.diff / b0, relLo: b.lo / b0, relHi: b.hi / b0 }, ...(H ? { holdout: H.diff(ids, base, "win"), holdoutDecks: perDeck(H) } : {}) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; }, L = (k) => (arg(k) ? arg(k).split(",") : null);
  const gate = process.argv.includes("--gate5"), { T, plans } = readPlanned(L("main"), { oppPolicy: "a0", seeds: gate ? CFG.seeds.select : null }), H = arg("holdout") ? readPlanned(L("holdout"), { oppPolicy: "a0" }).T : null, R = arg("rule") ? readPlanned(L("rule"), { oppPolicy: "rule" }).T : null;
  for (const p of plans) if (p.oppWeights.a0 !== CFG.a0.weightsSha256 || (p.players.a0 && p.players.a0 !== CFG.a0.weightsSha256)) throw new Error("相手か基準が、固定した A0 の重みではない");
  const [cond, list] = arg("cond").split("="), ids = list.split(","), x = gateInput(T, ids, { distilled: L("distilled"), H }), v = gate5Verdict(x), out = [];
  if (gate && ids.length !== CFG.series.length) throw new Error("条件は2本そろえて判定する");
  if (gate && cond !== "a1" && !x.improved) throw new Error("a1 以外では、蒸留直後の2本（--distilled）が要る");
  out.push(`試合 ${T.rows}（相手 A0）${H ? `、未学習デッキ ${H.rows}` : ""}${R ? `、相手ルールCPU ${R.rows}` : ""}`, table(["", "勝率の差（pt）", "悪い手の差（1試合）"], [[cond + "（2本の平均）", ids], ...ids.map((i) => [i, i])].map(([n, i]) => [n, cit(T.diff(i, "a0", "win"), 2, 100), cit(T.diff(i, "a0", "bad"), 4)])));
  if (ids.length > 1) out.push(`2本の差（学習の揺れ）: ${cit(T.diff(ids[0], ids[1], "win"), 2, 100)} pt`);
  if (x.improved) out.push(`蒸留直後からの改善: ${cit(x.improved, 2, 100)} pt`);
  out.push(`悪い手の割合の差: ${(100 * x.bad.rel).toFixed(1)}%（区間 ${(100 * x.bad.relLo).toFixed(1)}〜${(100 * x.bad.relHi).toFixed(1)}%）`, table(["デッキ", "差（pt）"], [...Object.entries(x.decks), ...Object.entries(x.holdoutDecks || {}).map(([k, c]) => ["未学習 " + k, c])].map(([k, c]) => [k, cit(c, 2, 100)])));
  if (R) out.push(`副評価（相手ルールCPU）: ${cit(R.diff(ids, "a0", "win"), 2, 100)} pt`);
  if (gate) out.push(`**5回りの後の判定: ${v.verdict}**`, ...v.stop.map((s) => "- 停止: " + s), ...v.hold.map((s) => "- 保留: " + s), ...v.warn.map((s) => "- 警戒: " + s), "どの判定でも、ここで止めて報告し、続きはユーザーが決める。");
  console.log(out.join("\n\n")); if (arg("json")) fs.writeFileSync(arg("json"), JSON.stringify({ cond, ids, ...x, ...(gate ? { verdict: v } : {}) }, null, 1));
}
