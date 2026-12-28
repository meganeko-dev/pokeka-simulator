// モデル拡大の評価の集計。予定（plan.json）と実績が完全に一致した出力だけを読む。数値の線は scale-config.json。
//   node tools/ml/scale-summary.mjs --main DIR[,DIR…] --cond b0=b0-s1,b0-s2 [--distilled b0d-s1,b0d-s2] [--rule DIR] [--holdout DIR] [--extra DIR] [--gate5] [--json out.json]
// --main: 主評価（相手 A0）。A0 自身（id は a0）と条件の2本を含む。--distilled: 蒸留直後の2本（同じシード。別の DIR でもよい）。
// 差は、同じシードの試合の平均どうしの対の差（95%、正規近似）。2本の学習の揺れは区間に入らないので、1本ずつの値を並べる。
// --extra: 判定が保留のときだけの、1回だけの追加の評価（710,100〜710,199、相手 A0）。最初の100シードと合わせた200シードを、1シード1つの重みで1つにまとめ、同じ線で判定し直す。
//   追加の分だけで判定しない。副評価と未学習デッキは足さず、最初の値を使う。まだ保留なら、保留のまま報告する（3回目は無い）。区間は 95% のまま（2回見る分の広げはしない。報告に書く）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Table, cit, table } from "./eval5-summary.mjs";
import { assertEvalComplete, distinctPlayers } from "./eval-plan.mjs";
import { CFG, HOLDOUT, distillVerdict, gate5Verdict } from "./scale-guard.mjs";

const setEq = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
/** 1つ以上の出力を、それぞれ予定と照合してから、1つの表にする。デッキ・相手の方策が違う物は混ぜない。seeds は許す範囲の並び（全部が要る）。players を渡すと、その名前の試合だけを表に入れる（予定との照合は全部にする） */
export function readPlanned(dirs, { oppPolicy = null, seeds = null, decks = null, opps = null, players = null } = {}) {
  let first = null; const plans = dirs.map((dir) => assertEvalComplete(dir).plan), S = (p) => `${p.seedStart}〜${p.seedEnd}`;
  for (const plan of plans) {
    const key = JSON.stringify([plan.decks, plan.opps, plan.oppPolicy, plan.oppWeights, ...(seeds ? [] : [plan.seedStart, plan.seedEnd])]);
    if (oppPolicy && plan.oppPolicy !== oppPolicy) throw new Error(`相手の方策が違う: ${plan.oppPolicy}（必要 ${oppPolicy}）`);
    if (seeds && !seeds.some((s) => s[0] === plan.seedStart && s[1] === plan.seedEnd)) throw new Error(`シードの範囲が、決めた ${seeds.map((s) => s.join("〜"))} と違う: ${S(plan)}`);
    if (decks && !setEq(plan.decks, decks)) throw new Error(`操縦のデッキが足りないか、違う: ${plan.decks}（必要 ${decks}）`);
    if (opps && !setEq(plan.opps, opps)) throw new Error(`相手のデッキが足りないか、違う: ${plan.opps}（必要 ${opps}）`);
    if (first && first !== key) throw new Error("予定の違う評価を混ぜようとした"); first = key;
  }
  if (seeds) for (const s of seeds) if (!plans.some((p) => p.seedStart === s[0])) throw new Error(`シード ${s.join("〜")} の評価が無い`);
  const T = new Table(Math.min(...plans.map((p) => p.seedStart)), Math.max(...plans.map((p) => p.seedEnd)));
  for (const dir of dirs) for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".jsonl")).sort()) for (const l of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) if (l) { const r = JSON.parse(l); if (!players || players.includes(r.player)) T.add(r); }
  const bad = T.check(); if (bad.length) throw new Error("そろっていない組み合わせ: " + bad.slice(0, 3).join(" "));
  weightsOf(plans); return { T, plans };
}
/** 全部の評価を通して、同じ名前は同じ重み・違う名前は違う重みか（主評価と副評価で、別の重みを混ぜない）。名前 → 重みのハッシュ */
export function weightsOf(plans) {
  const m = new Map(); for (const p of plans) for (const [id, h] of Object.entries(p.players)) { if (m.has(id) && m.get(id) !== h) throw new Error(`${id} の重みが、評価によって違う`); m.set(id, h); }
  if (m.has("a0") && m.get("a0") !== CFG.a0.weightsSha256) throw new Error("基準が、固定した A0 の重みではない");
  for (const p of plans) if (p.oppPolicy === "a0" && p.oppWeights.a0 !== CFG.a0.weightsSha256) throw new Error("相手が、固定した A0 の重みではない");
  return distinctPlayers([...m]);
}
/** 蒸留の後の評価から、その条件の PPO を始めてよいかを決める（ppo-loop.mjs が、始める前に毎回呼ぶ）。weights: 2本の重みのハッシュ、kl: 版2b との KL（どちらも蒸留の done.json の値） */
export function distillGate(dirs, cond, weights, kl) {
  const { T, plans } = readPlanned(dirs, { oppPolicy: "a0", seeds: [CFG.seeds.select], decks: CFG.evalDecks, opps: CFG.evalDecks }), W = weightsOf(plans), ids = weights.map((h) => Object.keys(W).find((id) => W[id] === h));
  if (weights.length !== CFG.series.length || ids.some((x) => !x)) throw new Error(`${cond} の蒸留の2本が、主評価に入っていない`); if (!W.a0) throw new Error("主評価に A0 自身が無い");
  const main = T.diff(ids, "a0", "win"); return { cond, ids, main, kl, ...distillVerdict({ main, kl }) };
}
/** 条件1つの、5回りの後の判定に要る数 */
export function gateInput(T, ids, { base = "a0", distilled = null, H = null } = {}) {
  const b = T.diff(ids, base, "bad"), b0 = T.mean(base, "bad"), perDeck = (X) => Object.fromEntries(X.decks.map((d) => [d, X.diff(ids, base, "win", { deck: d })]));
  return { main: T.diff(ids, base, "win"), improved: distilled ? T.diff(ids, distilled, "win") : null, decks: perDeck(T), bad: { rel: b.diff / b0, relLo: b.lo / b0, relHi: b.hi / b0 }, ...(H ? { holdout: H.diff(ids, base, "win"), holdoutDecks: perDeck(H) } : {}) };
}

/** 5回りの後の判定に要る評価を全部読み、判定する。保留のときだけ、追加の評価を合わせられる */
export function gate5From({ cond, ids, distilled, main, rule, holdout, extra = null }) {
  const need = ["a0", ...ids, ...(cond !== "a1" && distilled ? distilled : [])], same = { decks: CFG.evalDecks, opps: CFG.evalDecks, players: need }, M = readPlanned(main, { oppPolicy: "a0", seeds: [CFG.seeds.select], ...same }), R = readPlanned(rule || [], { oppPolicy: "rule", seeds: [CFG.seeds.select], ...same });
  const H = readPlanned(holdout || [], { oppPolicy: "a0", seeds: [CFG.seeds.holdoutSelect], decks: Object.keys(HOLDOUT.decks).filter((d) => HOLDOUT.decks[d].group === "select"), opps: CFG.evalDecks, players: need });
  if (new Set(ids).size !== CFG.series.length || ids.length !== CFG.series.length) throw new Error("条件は、違う2本をそろえて判定する"); if (cond !== "a1" && (!distilled || new Set([...distilled, ...ids]).size !== 4)) throw new Error("a1 以外では、蒸留直後の違う2本（--distilled）が要る");
  const all = [...M.plans, ...R.plans, ...H.plans], W = weightsOf(all);
  for (const id of need) if (!M.T.players.includes(id)) throw new Error(`主評価に ${id} が無い`); for (const id of ["a0", ...ids]) for (const [n, X] of [["副評価", R], ["未学習デッキ", H]]) if (!X.T.players.includes(id)) throw new Error(`${n}に ${id} が無い`);
  const judge = (T) => { const x = { cond, ...gateInput(T, ids, { distilled: cond !== "a1" ? distilled : null, H: H.T }), rule: R.T.diff(ids, "a0", "win") }; return { x, v: gate5Verdict(x) }; };
  const one = judge(M.T); if (!extra) return { ...one, M, R, H, weights: W };
  if (one.v.verdict !== "保留") throw new Error(`追加の評価は、保留のときだけ使う（今は ${one.v.verdict}）`);
  const E = readPlanned([...main, ...extra], { oppPolicy: "a0", seeds: [CFG.seeds.select, CFG.seeds.selectExtra], ...same }); weightsOf([...all, ...E.plans]);
  return { ...judge(E.T), before: one.v, M: E, R, H, weights: W };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; }, L = (k) => (arg(k) ? arg(k).split(",") : null);
  const gate = process.argv.includes("--gate5"), [cond, idl] = arg("cond").split("="), ids = idl.split(","), out = []; let T, H, R, x, v, before;
  if (gate) { const g = gate5From({ cond, ids, distilled: L("distilled"), main: L("main"), rule: L("rule"), holdout: L("holdout"), extra: L("extra") }); T = g.M.T; H = g.H.T; R = g.R.T; x = g.x; v = g.v; before = g.before; }
  else {
    if (L("extra")) throw new Error("--extra は --gate5 のときだけ"); const m = readPlanned(L("main"), { oppPolicy: "a0" }), h = L("holdout") && readPlanned(L("holdout"), { oppPolicy: "a0" }), r = L("rule") && readPlanned(L("rule"), { oppPolicy: "rule" });
    weightsOf([m, h, r].filter(Boolean).flatMap((y) => y.plans)); T = m.T; H = h && h.T; R = r && r.T; x = gateInput(T, ids, { distilled: L("distilled"), H });
  }
  out.push(`試合 ${T.rows}（相手 A0）${H ? `、未学習デッキ ${H.rows}` : ""}${R ? `、相手ルールCPU ${R.rows}` : ""}`, table(["", "勝率の差（pt）", "悪い手の差（1試合）"], [[cond + "（2本の平均）", ids], ...ids.map((i) => [i, i])].map(([n, i]) => [n, cit(T.diff(i, "a0", "win"), 2, 100), cit(T.diff(i, "a0", "bad"), 4)])));
  if (ids.length > 1) out.push(`2本の差（学習の揺れ）: ${cit(T.diff(ids[0], ids[1], "win"), 2, 100)} pt`);
  if (x.improved) out.push(`蒸留直後からの改善: ${cit(x.improved, 2, 100)} pt`);
  out.push(`悪い手の割合の差: ${(100 * x.bad.rel).toFixed(1)}%（区間 ${(100 * x.bad.relLo).toFixed(1)}〜${(100 * x.bad.relHi).toFixed(1)}%）`, table(["デッキ", "差（pt）"], [...Object.entries(x.decks), ...Object.entries(x.holdoutDecks || {}).map(([k, c]) => ["未学習 " + k, c])].map(([k, c]) => [k, cit(c, 2, 100)])));
  if (R) out.push(`副評価（相手ルールCPU）: ${cit(R.diff(ids, "a0", "win"), 2, 100)} pt`);
  if (before) out.push("最初の100シードでは保留だったので、追加の100シードと合わせた200シードで判定し直した。区間は、2回見る分を広げていない");
  if (gate) out.push(`**5回りの後の判定: ${v.verdict}**`, ...v.stop.map((s) => "- 停止: " + s), ...v.hold.map((s) => "- 保留: " + s), ...v.warn.map((s) => "- 警戒: " + s), "どの判定でも、ここで止めて報告し、続きはユーザーが決める。");
  console.log(out.join("\n\n")); if (arg("json")) fs.writeFileSync(arg("json"), JSON.stringify({ cond, ids, ...x, ...(gate ? { verdict: v, ...(before ? { before } : {}) } : {}) }, null, 1));
}
