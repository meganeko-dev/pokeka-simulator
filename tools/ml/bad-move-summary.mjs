// 悪い手の分類（WP2-DIAG-3）の集計。bad-move-run.mjs の出力（*.jsonl）を読み、表（Markdown）と代表例を出す。
//   node tools/ml/bad-move-summary.mjs --dir DIR [--examples 5] [--json out.json]
// 差の95%区間は、同じシードの試合をまとめた、シード単位の対の差（正規近似）。
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

// [行の名前, 数える札, 分母]。太字にする行（main）は、別に数えるものを含まない主な指標
export const ROWS = [
  ["1 無駄な手貼り", ["c1.main"], "attach", true],
  ["1 指定の定義どおり（進化先なし）", ["c1.main", "c1.progress", "c1.otherGain", "c1.specialEffect"], "attach"],
  ["1 別: 進化先あり", ["c1.evoHelps", "c1.evoNoHelp"], "attach"],
  ["1 別: 進化先ありで、進化先の足しにもならない", ["c1.evoNoHelp"], "attach"],
  ["2 効果のない道具", ["c2.main"], "tool", true],
  ["2 別: 条件待ち（くさりもち、今どくでない）", ["c2.conditionNotMet"], "tool"],
  ["3 重いポケモンの繰り上げ（算段なし）", ["c3.main"], "promoteMixed", true],
  ["3 別: 算段あり", ["c3.hasPlan"], "promoteMixed"],
  ["3 別: 自分の番のにげる・入れ替え（算段なし）", ["c3.move_main"], "moveMixed"],
  ["4 ワザに届かない手貼り", ["c4.main"], "attach", true],
  ["4 別: 進化先なら届く", ["c4.evoReach"], "attach"],
  ["4 別: にげる・特性の足しにはなる", ["c4.retreatHelps", "c4.ability"], "attach"],
  ["4 別: 効果で付けた（アカマツなど）", ["c4effect.main"], "effectAttach"],
  ["5 攻撃の算段なしで前へ", ["c5.main", "c5.mainEscape", "c5.noAlternative", "c5.noAlternativeEscape"], "front", true],
  ["5 うち、算段のある候補がいて、下がる算段もない", ["c5.main"], "front"],
  ["5 うち、算段のある候補がいた", ["c5.main", "c5.mainEscape"], "front"],
  ["5 うち、必要2エネルギーのポケモン", ["c5two.main", "c5two.mainEscape", "c5two.noAlternative", "c5two.noAlternativeEscape"], "frontTwo"],
  ["5 別: 壁（相手のワザのダメージを受けない）", ["c5.wall"], "front"],
  ["6 負け筋のベンチ出し（攻撃できる味方なし）", ["c6.main"], "bench", true],
  ["6 別: 攻撃できる味方あり", ["c6.attackerReady"], "bench"],
  ["6 うち、新しく負け筋を作った（両方の合計）", ["c6new.main", "c6new.attackerReady"], "bench"],
  ["6 別: 効果でベンチに出た（攻撃できる味方なし）", ["c6effect.main"], "benchEffect"],
];
const PLAYERS = ["m035", "v2b", "rule"];
const LABEL = { m035: "m035", v2b: "版2b", rule: "ルールCPU" };
const f2 = (x) => (x == null || !Number.isFinite(x) ? "—" : x.toFixed(2)), f3 = (x) => (Number.isFinite(x) ? x.toFixed(3) : "—");
const cnt = (side, row) => row[1].reduce((n, k) => n + (side.k[k] || 0), 0);

export function cell(rows, row, who = "self") {
  let c = 0, d = 0;
  for (const r of rows) { c += cnt(r[who], row); d += r[who].n[row[2]] || 0; }
  return { games: rows.length, count: c, denom: d, perGame: c / rows.length, per100: d ? (100 * c) / d : null };
}
/** 1試合あたりの回数の差（a − b）。シード単位の対 */
export function pairedDiff(a, b, val) {
  const bySeed = (rows) => { const m = new Map(); for (const r of rows) { const e = m.get(r.seed) || [0, 0]; e[0] += val(r); e[1]++; m.set(r.seed, e); } return m; };
  const A = bySeed(a), B = bySeed(b), d = [];
  for (const [s, [x, n]] of A) if (B.has(s)) d.push(x / n - B.get(s)[0] / B.get(s)[1]);
  const m = d.reduce((p, q) => p + q, 0) / d.length, sd = Math.sqrt(d.reduce((p, q) => p + (q - m) ** 2, 0) / (d.length - 1));
  return { diff: m, lo: m - (1.96 * sd) / Math.sqrt(d.length), hi: m + (1.96 * sd) / Math.sqrt(d.length) };
}
const ciText = (x, f = f3) => `${x.diff >= 0 ? "+" : "−"}${f(Math.abs(x.diff))} [${x.lo < 0 ? "−" : ""}${f(Math.abs(x.lo))}, ${x.hi < 0 ? "−" : ""}${f(Math.abs(x.hi))}]`;
const table = (head, body) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...body.map((r) => `| ${r.join(" | ")} |`)].join("\n");

export function report(rows) {
  const ok = rows.filter((r) => r.status === "ok"), of = (p, g = () => true) => ok.filter((r) => r.player === p && g(r)), out = [];
  const big = (g, title, who = "self", only = null) => {
    const body = ROWS.filter((r) => !only || r[3]).map((row) => {
      const c = PLAYERS.map((p) => cell(of(p, g), row, who));
      const d = (q) => ciText(pairedDiff(of("m035", g), of(q, g), (r) => cnt(r[who], row)));
      return [row[3] ? `**${row[0]}**` : row[0], ...c.map((x) => `${f3(x.perGame)} / ${f2(x.per100)}`), d("v2b"), d("rule")];
    });
    out.push(`\n#### ${title}\n`, table(["分類", ...PLAYERS.map((p) => LABEL[p] + "（1試合 / 100判断）"), "m035−版2b（1試合）", "m035−ルールCPU（1試合）"], body));
  };
  const decks = [...new Set(ok.map((r) => r.deck))], opps = [...new Set(ok.map((r) => r.opp))];
  out.push("#### 試合の数・失敗・置き換え\n", table(["指す側", "試合", "失敗", "流し直し", "置き換え", "拒否された手", "ルールCPUの手に戻した判断", "検出器の例外"], PLAYERS.map((p) => {
    const a = rows.filter((r) => r.player === p), s = (k) => a.reduce((n, r) => n + (r[k] || 0), 0);
    return [LABEL[p], a.length, a.filter((r) => r.status !== "ok").length, s("retries"), s("subs"), s("rejected"), s("teacherIllegal"), a.reduce((n, r) => n + Object.entries(r.errors || {}).filter(([k]) => k.startsWith("exception")).reduce((x, [, v]) => x + v, 0), 0)];
  })));
  out.push("\n#### 勝率（参考。過程指標とは別）\n", table(["指す側のデッキ", "相手", ...PLAYERS.map((p) => LABEL[p]), "m035−ルールCPU"], decks.flatMap((d) => opps.map((o) => {
    const g = (r) => r.deck === d && r.opp === o, w = (p) => { const a = of(p, g); return (100 * a.reduce((n, r) => n + r.win, 0)) / a.length; };
    return [d, o, ...PLAYERS.map((p) => w(p).toFixed(1) + "%"), ciText(pairedDiff(of("m035", g), of("rule", g), (r) => 100 * r.win), (x) => x.toFixed(1))];
  }))));
  big(() => true, "全部（10通り合計）");
  for (const d of decks) big((r) => r.deck === d, `指す側 ${d}`);
  for (const f of ["first", "second"]) big((r) => r.first === f, f === "first" ? "指す側が先攻" : "指す側が後攻", "self", true);
  for (const o of opps) big((r) => r.opp === o, `相手 ${o}`, "self", true);
  big(() => true, "相手側（どの条件でもルールCPU先読みあり）の手", "foe", true);
  const names = (row) => { const t = {}; for (const p of PLAYERS) for (const r of of(p)) for (const [k, v] of Object.entries(r.self.by)) { const [tag, n] = k.split("|"); if (row[1].includes(tag)) ((t[r.deck + " " + n] ??= {})[p] = (t[r.deck + " " + n][p] || 0) + v); } return Object.entries(t).sort((a, b) => Object.values(b[1]).reduce((x, y) => x + y) - Object.values(a[1]).reduce((x, y) => x + y)).slice(0, 12); };
  out.push("\n#### どのポケモンで起きているか（回数。上位12）");
  for (const row of ROWS.filter((r) => r[3])) out.push(`\n${row[0]}\n`, table(["デッキとポケモン", ...PLAYERS.map((p) => LABEL[p])], names(row).map(([k, v]) => [k, ...PLAYERS.map((p) => v[p] || 0)])));
  return out.join("\n");
}

/** 代表例: 試合の番号と分類のハッシュの順に選ぶ（結果を見て選ばない）。同じデッキが続かないように、デッキごとに1件ずつ回す */
export function pickExamples(rows, cls, n, player = "m035") {
  const all = rows.filter((r) => r.player === player && r.ex).flatMap((r) => r.ex.filter((e) => e.cls === cls && (cls === "c5" || e.tag === "main")).map((e) => ({ ...e, player: r.player, deck: r.deck, opp: r.opp, seed: r.seed, side: r.side, first: r.first })));
  const h = (e) => createHash("sha256").update([cls, e.deck, e.opp, e.seed, e.side, e.first].join("|")).digest("hex");
  const by = {}; for (const e of all) (by[e.deck] ??= []).push(e);
  for (const k in by) by[k].sort((a, b) => (h(a) < h(b) ? -1 : 1));
  const out = [], keys = Object.keys(by).sort();
  while (out.length < n && keys.some((k) => by[k].length)) for (const k of keys) if (out.length < n && by[k].length) out.push(by[k].shift());
  return { total: all.length, picks: out };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const dir = arg("dir"), rows = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort().flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  console.log(report(rows));
  const n = +arg("examples", 0);
  if (n) {
    const ex = Object.fromEntries(["c1", "c2", "c3", "c4", "c5", "c6"].map((c) => [c, pickExamples(rows, c, n)]));
    const side = (s) => `${s.active} ｜ ${s.bench.join("、") || "ベンチなし"} ｜ サイド残り${s.prizes}`;
    for (const [c, { total, picks }] of Object.entries(ex)) {
      console.log(`\n### ${c}（m035、記録した試合 ${total}）`);
      picks.forEach((e, i) => { const b = e.board; console.log(`\n${i + 1}. ${e.deck} 対 ${e.opp}、シード ${e.seed}（${e.side} 側、${e.first === "first" ? "先攻" : "後攻"}）、自分の${b.ownTurns}番目の番まで、スタジアム ${b.stadium || "なし"}\n   - 自分: ${side(b.self)}\n   - 相手: ${side(b.opp)}\n   - 手札: ${b.self.hand.join("、") || "なし"}\n   - 選んだ手: **${e.chosen}**（札 ${e.tag}）\n   - ほかの候補: ${[...new Set(e.cands)].join(" ／ ")}\n   - 根拠: \`${JSON.stringify(e.info)}\``); });
    }
  }
}
