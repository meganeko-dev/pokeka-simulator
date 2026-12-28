// WP2-TRAIN-5 の判定用の集計。合否は台帳の「合否」のとおり（判定用シードを使う前に固定）。
//   node tools/ml/eval5-judge.mjs --dir MAIN --extra DIR2 --model d005-2 --seed-start 709500 --seed-end 709999 [--json out.json]
// --dir は主評価の25通り（合否はここだけで決める）。--extra は従来の7対面のうち25通りに無い対面（並べるだけ）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readTable, limitChecks, report, table, sg, cit } from "./eval5-summary.mjs";

/** 合否。判定は pass（満たす）・fail（満たさない）・hold（区間が広くて言えない） */
export function judge(T, id, base = "m035") {
  const win = T.diff(id, base, "win"), bad = T.diff(id, base, "bad"), b0 = T.mean(base, "bad"), cut = -bad.diff / b0, { t } = T.boardOf(id), lc = limitChecks(T, id, base);
  const stops = lc.filter((c) => c.verdict === "stop"), holds = lc.filter((c) => c.verdict === "hold"), an = T.players.flatMap((p) => Object.values(T.an[p] || {})).reduce((a, b) => a + b, 0);
  const rows = [
    ["勝率差の区間の下限が −2.0ポイントを超える", win.lo > -0.02 ? "pass" : win.hi > -0.02 ? "hold" : "fail", `${cit(win, 2, 100)} pt`],
    ["悪い判断の差の区間の上限が0未満", bad.hi < 0 ? "pass" : bad.lo < 0 ? "hold" : "fail", cit(bad, 4)],
    ["悪い判断の減りが、点推定で10%以上", cut >= 0.1 ? "pass" : "fail", `${(100 * cut).toFixed(1)}%（区間 ${((-100 * bad.hi) / b0).toFixed(1)}〜${((-100 * bad.lo) / b0).toFixed(1)}%）`],
    ["同じ盤面で、改善の数が悪化の数を上回る", (t.improved || 0) > (t.worse || 0) ? "pass" : "fail", `${t.improved || 0} / ${t.worse || 0}`],
    ["悪化チェック（分類6を含む、デッキ別と全体）に当たらない", stops.length ? "fail" : holds.length ? "hold" : "pass", [...stops, ...holds].map((c) => `${c.deck} ${c.name} ${cit(c, 4)}（${c.verdict}）`).join("、") || "0件"],
    ["技術的な異常が0件", an ? "fail" : "pass", `${an}件`],
  ];
  const verdict = rows.some((r) => r[1] === "fail") ? "不合格" : rows.some((r) => r[1] === "hold") ? "判定保留" : "合格";
  return { rows, verdict };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const id = arg("model"), base = "m035", s = [+arg("seed-start"), +arg("seed-end")], T = await readTable(arg("dir"), ...s), J = judge(T, id), out = [];
  const JA = { pass: "満たす", fail: "満たさない", hold: "判定保留" };
  out.push(`試合 ${T.rows}`, "\n#### 合否（主評価）\n", table(["基準", "判定", "値"], J.rows.map(([a, b, c]) => [a, JA[b], c])), `\n**${J.verdict}**`);
  const line = (X, f) => { const w = X.diff(id, base, "win", f), b = X.diff(id, base, "bad", f), m = X.mean(base, "bad", f); return [(100 * X.mean(base, "win", f)).toFixed(1) + "%", (100 * X.mean(id, "win", f)).toFixed(1) + "%", cit(w, 1, 100), m.toFixed(4), X.mean(id, "bad", f).toFixed(4), cit(b, 4), sg((100 * b.diff) / m, 1) + "%"]; };
  const H = ["対面（指す側 対 相手）", "勝率 m035", "勝率 新", "差（pt）", "悪い判断 m035", "新", "差", "割合"];
  out.push("\n#### 対面別（主評価の25通り。1対面2,000試合ずつなので参考）\n", table(H, T.decks.flatMap((d) => T.opps.map((o) => [`${d} 対 ${o}`, ...line(T, { deck: d, opp: o })]))));
  const watch = [["ワザを使えるのに番を終えた", "endCanAttack"], ["分類3 重いポケモンの繰り上げ", "c3"], ["分類6（監視）", "c6"]];
  out.push("\n#### 気をつけて見る数（1試合あたり、指す側のデッキ別）\n", table(["数", "デッキ", "m035", "新", "差"], watch.flatMap(([n, m]) => [null, ...T.decks].map((d) => { const f = d ? { deck: d } : {}; return [n, d || "全体", T.mean(base, m, f).toFixed(4), T.mean(id, m, f).toFixed(4), cit(T.diff(id, base, m, f), 4)]; }))));
  if (arg("extra")) {
    const X = await readTable(arg("extra"), ...s), an = X.players.flatMap((p) => Object.values(X.an[p] || {})).reduce((a, b) => a + b, 0), o = "basicbox-v3";
    out.push(`\n#### 従来の対面のうち25通りに無いもの（参考、合否に使わない。${X.rows}試合、異常 ${an}件）\n`, table(H, X.decks.map((d) => [`${d} 対 ${o}`, ...line(X, { deck: d, opp: o })])));
    const lc = limitChecks(X, id, base).filter((c) => c.verdict !== "ok" && c.deck !== "全体");
    out.push("\n許容幅を超えたもの: " + (lc.map((c) => `${c.deck} ${c.name} ${cit(c, 4)}（${c.verdict}）`).join("、") || "なし"));
    const b = X.decks.map((d) => { const { t } = X.boardOf(id, null, d); return [d, t.improved || 0, t.worse || 0]; }); out.push("\n" + table(["同じ盤面", "改善", "悪化"], b));
  }
  out.push("\n### 主評価の内訳\n" + report(T, { [id]: [id] }, base).text);
  console.log(out.join("\n"));
  if (arg("json")) fs.writeFileSync(arg("json"), JSON.stringify(J, null, 1));
}
