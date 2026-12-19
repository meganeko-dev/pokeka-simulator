#!/usr/bin/env node
// coverage.mjs の結果（JSON）をまとめて、判断種別ごとの網羅の表（Markdown）を作る（WP-1B B1 で形を決めた。B2〜B7 も同じ形で使う）。
//   node tools/decision-env/coverage-table.mjs main-off.json main-on.json light-off.json …
// 表の列（段階計画の C3）:
//   シナリオ試験 … その種別の必須シナリオの結果（通った／失敗／保留）。この表の外（テスト）から書き込む
//   自己対戦での到達 … 影の記録で、その判断の点に来た回数（先読みの仮の盤面は除く）
//   外に出す判断 … そのうち、候補0件・1件・全部取るしかない・非公開の位置・教師が候補外 を除いた回数
//   API で外に聞いた回数 … 判断の口を付けた種別で、外の方策に聞いた回数（B1 は口が無いので全部0）
//   到達しない場合の扱い … 到達不能として分ける／シナリオで補う
import fs from "node:fs";
import { DECISION_KINDS, TAP_TO_KIND } from "./kinds.mjs";

const files = process.argv.slice(2);
const runs = files.map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
const label = (r) => `${r.matchup}/${r.lookahead ? "on" : "off"}`;

// 種別（小区分を落とす）ごとに足す。evolveTarget は action の内訳として足す
function byKind(run) {
  const o = {};
  for (const [key, v] of Object.entries(run.tally)) {
    const base = key.split(":")[0], kind = TAP_TO_KIND[base] || base;
    const t = o[kind] || (o[kind] = { reached: 0, presented: 0, single: 0, empty: 0, hiddenPositions: 0, teacherIllegal: 0, parts: {} });
    if (base === kind) { for (const k of ["reached", "presented", "single", "empty", "hiddenPositions", "teacherIllegal"]) t[k] += v[k] || 0; }
    t.parts[key] = (t.parts[key] || 0) + v.reached;
  }
  return o;
}
const per = runs.map(byKind);
const cols = runs.map(label);
const lines = [];
lines.push(`| 判断種別 | 棚卸しの行 | 口を付ける段階 | 到達（${cols.join(" / ")}） | 外に出す判断（同） | 自動で進めた内訳（全条件の計） | API で外に聞いた回数 | 到達しない場合の扱い |`);
lines.push(`|---|---|---|---|---|---|---:|---|`);
const totals = { reached: 0, presented: 0 };
for (const k of DECISION_KINDS) {
  const cells = per.map((p) => p[k.kind] || { reached: 0, presented: 0 });
  const reached = cells.map((c) => c.reached), presented = cells.map((c) => c.presented);
  const sum = (key) => per.reduce((s, p) => s + ((p[k.kind] || {})[key] || 0), 0);
  totals.reached += sum("reached"); totals.presented += sum("presented");
  const auto = ["single", "empty", "hiddenPositions", "teacherIllegal"].map((x) => [x, sum(x)]).filter(([, n]) => n).map(([x, n]) => `${x} ${n}`).join("、") || "―";
  const never = reached.every((n) => n === 0);
  // 到達0は、シナリオで補うまで「未確認」。到達不能（その作り方では起こり得ない）とは分けて書く（B1 レビュー必須修正4）
  const handling = never
    ? (k.kind === "firstPlayer"
      ? "この作り方では到達不能（--swap both は先攻を外から決める）。方針で先攻を選ぶ自己対戦では判断になるので、未確認。B4 のシナリオで補う"
      : "未確認（この3対面のデッキに効果が無い。到達不能ではない）。" + k.stage + " のシナリオで補う")
    : "―";
  lines.push(`| ${k.kind} | ${k.rows.join("、")} | ${k.stage} | ${reached.join(" / ")} | ${presented.join(" / ")} | ${auto} | 0 | ${handling} |`);
}
console.log(lines.join("\n"));
console.log();
console.log(`合計: 到達 ${totals.reached}、外に出す判断 ${totals.presented}（${runs.reduce((s, r) => s + r.games, 0)} 試合）`);
console.log();
// 内訳（action の手の種類、効果の発生源の上位、記録だけの数）
const merge = (key) => runs.reduce((o, r) => { for (const [k, v] of Object.entries(r[key] || {})) o[k] = typeof v === "number" ? (o[k] || 0) + v : o[k] || v; return o; }, {});
const notes = merge("notes"), virtual = merge("virtual"), moves = merge("actionMoves");
console.log("番の行動の手の種類（教師が選んだもの、全条件の計）: " + Object.entries(moves).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join("、"));
console.log();
console.log("記録だけの数（全条件の計）: " + Object.entries(notes).sort().map(([k, v]) => `${k} ${v}`).join("、"));
console.log();
console.log("先読みの仮の盤面での判断の点（T-17、数えるだけ）: " + (Object.entries(virtual).sort().map(([k, v]) => `${k} ${v}`).join("、") || "0"));
console.log();
const src = {};
for (const r of runs) for (const [kind, m] of Object.entries(r.sources || {})) { src[kind] = src[kind] || {}; for (const [n, c] of Object.entries(m)) src[kind][n] = (src[kind][n] || 0) + c; }
for (const kind of ["search", "lookTop", "chooseCards", "energyUnits", "choosePokemon", "chooseNumber", "chooseOption", "optional", "handCost"]) {
  if (!src[kind]) continue;
  console.log(`- ${kind} の発生源（上位5）: ` + Object.entries(src[kind]).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, c]) => `${n} ${c}`).join("、"));
}
const legacy = {};
for (const r of runs) for (const [row, m] of Object.entries(r.legacy || {})) for (const [n, c] of Object.entries(m)) legacy[row + " " + n] = (legacy[row + " " + n] || 0) + c;
console.log();
console.log("旧トレーナー処理への到達: " + (Object.entries(legacy).map(([k, v]) => `${k} ${v}`).join("、") || "0"));
