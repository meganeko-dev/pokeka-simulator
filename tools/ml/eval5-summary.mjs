// WP2-TRAIN-5 の評価（eval5-run.mjs の出力）の集計。選び方と悪化チェックは台帳の「評価」のとおり（結果を見る前に固定）。
//   node tools/ml/eval5-summary.mjs --dir DIR --seed-start 708500 --seed-end 708999 [--json out.json]
// 差の95%区間は、同じシードの試合（席・先攻・対面の全部）を平均した、シード単位の対の差（正規近似、両側）。学習の揺れ（2本の差）は含まないので、別に並べる。
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { assertEvalComplete, PLAN_FILE } from "./eval-plan.mjs";

export const GROUPS = { "甲": ["kou-1", "kou-2"], "B（乙）": ["b-1", "b-2"], C: ["c-1", "c-2"], D005: ["d005-1", "d005-2"], D010: ["d010-1", "d010-2"] };
export const CANDIDATES = ["C", "D005", "D010"];
const CLS = ["c1", "c3", "c4", "c5"];
const by = (r, k) => (r.by && r.by[k]) || 0;
/** 1試合から取る数。すべて1試合あたりの平均にして比べる */
export const METRICS = {
  win: (r) => r.win, bad: (r) => r.bad, sum4: (r) => CLS.reduce((n, c) => n + (r.k[c + ".main"] || 0), 0), relevant: (r) => r.relevant,
  ...Object.fromEntries(CLS.map((c) => [c, (r) => r.k[c + ".main"] || 0])), c6: (r) => r.k["c6.main"] || 0,
  deckOutLoss: (r) => (r.win === 0 && (r.reasons || []).includes("deckOut") ? 1 : 0),
  attach: (r) => r.mon.attach, attacks: (r) => r.mon.attacks, endCanAttack: (r) => r.mon.endCanAttack,
  wins: (r) => (r.win === 1 ? 1 : 0), losses: (r) => (r.win === 0 ? 1 : 0), badInWin: (r) => (r.win === 1 ? r.bad : 0), badInLoss: (r) => (r.win === 0 ? r.bad : 0),
  dragaAttach: (r) => by(r, "c1.main|ドラパルトex"), momoPromote: (r) => by(r, "c3.main|モモワロウex"),
  tatsuC5: (r) => by(r, "c5.main|シャリタツ"), latiasC5: (r) => by(r, "c5.main|ラティアスex"), forced: (r) => r.forced,
};
const MK = Object.keys(METRICS), NM = MK.length, MI = Object.fromEntries(MK.map((k, i) => [k, i]));

/** 悪化チェック（台帳の許容幅）。[見るもの, 数, 許容幅, 悪いほうの向き] */
export const LIMITS = [["分類6", "c6", 0.010, 1], ["ドラパルトexへの無駄な手貼り", "dragaAttach", 0.010, 1], ["モモワロウexの繰り上げ", "momoPromote", 0.015, 1], ["4分類の合計", "sum4", 0.025, 1], ["勝率", "win", 0.05, -1], ["山札切れ負け率", "deckOutLoss", 0.02, 1]];

export function ci(d) {
  const n = d.length, m = d.reduce((a, b) => a + b, 0) / n, se = Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1) / n);
  return { diff: m, lo: m - 1.96 * se, hi: m + 1.96 * se };
}
/** 点推定が許容幅を超え、区間が0をまたがなければ stop、またげば hold */
export function verdict(c, limit, dir) {
  const d = c.diff * dir, away = dir > 0 ? c.lo > 0 : c.hi < 0;
  return d > limit ? (away ? "stop" : "hold") : "ok";
}

export class Table {
  constructor(seedStart, seedEnd) { this.s0 = seedStart; this.ns = seedEnd - seedStart + 1; this.cells = new Map(); this.players = []; this.decks = []; this.opps = []; this.an = {}; this.board = new Map(); this.seen = new Set(); this.rows = 0; }
  add(r) {
    const s = r.seed - this.s0;
    if (s < 0 || s >= this.ns) throw new Error("範囲の外のシード " + r.seed);
    const id = [r.player, r.deck, r.opp, r.first, r.side, r.seed].join("|");
    if (this.seen.has(id)) throw new Error("同じ試合が2回ある " + id);
    this.seen.add(id); this.rows++;
    for (const [l, v] of [[this.players, r.player], [this.decks, r.deck], [this.opps, r.opp]]) if (!l.includes(v)) l.push(v);
    const a = (this.an[r.player] ??= {}); for (const [k, v] of Object.entries(r.an || {})) a[k] = (a[k] || 0) + v;
    if (r.status !== "ok") { a.failure = a.failure || 1; return; }
    const key = [r.player, r.deck, r.opp, r.first].join("|");
    let c = this.cells.get(key); if (!c) this.cells.set(key, (c = { v: new Float64Array(this.ns * NM), n: new Float64Array(this.ns) }));
    c.n[s]++; for (let i = 0; i < NM; i++) c.v[s * NM + i] += METRICS[MK[i]](r);
    for (const [m, t] of Object.entries(r.board || {})) {
      const k = [m, r.player === m ? "新モデルの試合" : "m035の試合", r.deck].join("|");
      let b = this.board.get(k); if (!b) this.board.set(k, (b = { net: new Float64Array(this.ns), t: {} }));
      for (const [x, v] of Object.entries(t)) b.t[x] = (b.t[x] || 0) + v;
      b.net[s] += (t.improved || 0) - (t.worse || 0);
    }
  }
  /** 1人（または組の平均）の、シードごとの1試合あたりの平均。対面は均等 */
  series(ids, m, f = {}) {
    const out = new Float64Array(this.ns), ok = (k, v) => !f[k] || f[k] === v; let cells = 0;
    for (const p of [].concat(ids)) for (const d of this.decks) for (const o of this.opps) for (const w of ["first", "second"]) if (ok("deck", d) && ok("opp", o) && ok("first", w)) {
      const c = this.cells.get([p, d, o, w].join("|")); cells++;
      for (let s = 0; s < this.ns; s++) out[s] += c.v[s * NM + MI[m]] / c.n[s];
    }
    return Array.from(out, (x) => x / cells);
  }
  mean(ids, m, f) { const a = this.series(ids, m, f); return a.reduce((x, y) => x + y, 0) / a.length; }
  diff(x, y, m, f) { const a = this.series(x, m, f), b = this.series(y, m, f); return ci(a.map((v, i) => v - b[i])); }
  /** 全部の組み合わせが、席2つずつ全シードそろっているか */
  check() {
    const bad = [];
    for (const p of this.players) for (const d of this.decks) for (const o of this.opps) for (const w of ["first", "second"]) { const c = this.cells.get([p, d, o, w].join("|")); if (!c || c.n.some((n) => n !== 2)) bad.push([p, d, o, w].join("|")); }
    return bad;
  }
  boardOf(ids, src = null, deck = null) {
    const t = {}, net = new Float64Array(this.ns);
    for (const [k, b] of this.board) { const [m, s, d] = k.split("|"); if ([].concat(ids).includes(m) && (!src || s === src) && (!deck || d === deck)) { for (const [x, v] of Object.entries(b.t)) t[x] = (t[x] || 0) + v; b.net.forEach((v, i) => { net[i] += v; }); } }
    return { t, net: ci(Array.from(net)) };
  }
}

/** 1つの組（またはモデル）の悪化チェック。指す側のデッキ別と全体 */
export function limitChecks(T, ids, base = "m035") {
  const out = [];
  for (const deck of [null, ...T.decks]) for (const [name, m, lim, dir] of LIMITS) {
    const f = deck ? { deck } : {}, c = T.diff(ids, base, m, f), v = verdict(c, lim, dir);
    out.push({ deck: deck || "全体", name, m, lim: lim * dir, ...c, verdict: v });
  }
  return out;
}
/** 出力の場所を読んで表にする。そろっていなければ止まる */
export async function readTable(dir, s0, s1) {
  if (fs.existsSync(path.join(dir, "ANOMALY"))) throw new Error("ANOMALY がある。集計しない");
  if (fs.existsSync(path.join(dir, PLAN_FILE))) assertEvalComplete(dir); // 予定がある出力（モデル拡大から）は、完全に一致したときだけ集計する
  const T = new Table(s0, s1);
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".jsonl")).sort()) for await (const l of readline.createInterface({ input: fs.createReadStream(path.join(dir, f)), crlfDelay: Infinity })) if (l) T.add(JSON.parse(l));
  T.players.sort((a, b) => (a === "m035" ? -1 : b === "m035" ? 1 : 0));
  const bad = T.check();
  if (bad.length) throw new Error(`そろっていない組み合わせが ${bad.length}: ${bad.slice(0, 5).join(" ")}`);
  return T;
}
/** 台帳の「選び方」。1〜4 */
export function select(T, groups = GROUPS, cands = CANDIDATES, base = "m035") {
  const rows = cands.filter((g) => groups[g] && groups[g].every((x) => T.players.includes(x))).map((g) => {
    const win = T.diff(groups[g], base, "win"), checks = limitChecks(T, groups[g], base), stops = checks.filter((c) => c.verdict === "stop"), holds = checks.filter((c) => c.verdict === "hold");
    return { g, win, winOk: win.lo > -0.02, stops, holds, bad: T.mean(groups[g], "bad"), pass: win.lo > -0.02 && !stops.length };
  });
  const left = rows.filter((r) => r.pass).sort((a, b) => a.bad - b.bad), g = left[0] || null;
  const run = g ? [...groups[g.g]].sort((a, b) => T.mean(a, "bad") - T.mean(b, "bad"))[0] : null;
  return { rows, group: g && g.g, run };
}

export const sg = (x, k = 3) => (x < 0 ? "−" : "+") + Math.abs(x).toFixed(k), cit = (c, k = 3, s = 1) => `${sg(c.diff * s, k)} [${sg(c.lo * s, k)}, ${sg(c.hi * s, k)}]`;
export const table = (h, b) => [`| ${h.join(" | ")} |`, `|${h.map(() => "---").join("|")}|`, ...b.map((r) => `| ${r.join(" | ")} |`)].join("\n");

export function report(T, groups = GROUPS, base = "m035") {
  const out = [], G = Object.entries(groups).filter(([, v]) => v.every((x) => T.players.includes(x))), who = [["m035", base], ...G.flatMap(([, v]) => v.map((x) => [x, x]))], all = [...G.map(([g, v]) => [g, v]), ...G.flatMap(([, v]) => v.map((x) => [x, x]))];
  const sect = (t, x) => out.push(`\n#### ${t}\n`, x);
  const kinds = ["failure", "substitution", "rejected", "fallback", "nonFinite", "probeException", "mapUnmatched", "mapDuplicate", "mapWrongSide", "boardMismatch"];
  sect("異常の件数", table(["モデル", "試合", "失敗", "置き換え", "拒否", "フォールバック", "非有限値", "検出器の例外", "罰の対応: 付け先なし", "重複", "相手側", "同じ盤面の判定の食い違い"], T.players.map((p) => [p, [...T.cells].filter(([k]) => k.startsWith(p + "|")).reduce((n, [, c]) => n + c.n.reduce((a, b) => a + b, 0), 0), ...kinds.map((k) => (T.an[p] || {})[k] || 0)])));
  const line = (ids, f) => [(100 * T.mean(ids, "win", f)).toFixed(1) + "%", T.mean(ids, "bad", f).toFixed(4), ((100 * T.mean(ids, "bad", f)) / T.mean(ids, "relevant", f)).toFixed(2), T.mean(ids, "sum4", f).toFixed(4)];
  const vs = (ids, f) => { const w = T.diff(ids, base, "win", f), b = T.diff(ids, base, "bad", f); return [cit(w, 1, 100), cit(b, 4), sg((100 * b.diff) / T.mean(base, "bad", f), 1) + "%"]; };
  const main = (f = {}, list = all) => table(["組・モデル", "勝率", "悪い判断/試合", "同/関係100判断", "4分類の合計/試合", "勝率 − m035（pt）", "悪い判断 − m035", "割合"], [["m035", ...line(base, f), "—", "—", "—"], ...list.map(([n, ids]) => [n, ...line(ids, f), ...vs(ids, f)])]);
  sect(`全体（${T.decks.length * T.opps.length}通りの平均）`, main());
  if (groups === GROUPS) sect("組どうしの差（B − A 追加のPPO、B − 甲 シード、C − B 特徴量、D − C 罰）", table(["差", "勝率（pt）", "悪い判断/試合"], [["B（乙）", null], ["甲", null], ["B（乙）", "甲"], ["C", "B（乙）"], ["D005", "C"], ["D010", "C"]].filter(([a, b]) => groups[a] && T.players.includes(groups[a][0]) && (!b || (groups[b] && T.players.includes(groups[b][0])))).map(([a, b]) => [`${a} − ${b || "A（m035）"}`, cit(T.diff(groups[a], b ? groups[b] : base, "win"), 1, 100), cit(T.diff(groups[a], b ? groups[b] : base, "bad"), 4)])));
  if (G.some(([, v]) => v.length > 1)) sect("2本の差（学習の揺れ。1本目 − 2本目）", table(["組", "勝率（pt）", "悪い判断/試合"], G.map(([g, v]) => [g, cit(T.diff(v[0], v[1], "win"), 1, 100), cit(T.diff(v[0], v[1], "bad"), 4)])));
  sect("分類別（厳しい定義、1試合あたり。組 − m035）", table(["分類", "m035", ...G.map(([g]) => g)], [["1 無駄な手貼り", "c1"], ["3 重いポケモンの繰り上げ", "c3"], ["4 ワザに届かない手貼り", "c4"], ["5 算段なしで前へ（算段のある候補がいて、下がる算段もない）", "c5"], ["6 負け筋のベンチ出し（監視だけ）", "c6"]].map(([n, m]) => [n, T.mean(base, m).toFixed(4), ...G.map(([, v]) => cit(T.diff(v, base, m), 4))])));
  for (const d of T.decks) sect(`指す側 ${d}`, main({ deck: d }, G) + "\n\n" + table(["分類", "m035", ...G.map(([g]) => g)], ["c1", "c3", "c4", "c5", "c6"].map((m) => [m, T.mean(base, m, { deck: d }).toFixed(4), ...G.map(([, v]) => cit(T.diff(v, base, m, { deck: d }), 4))])));
  for (const o of T.opps) sect(`相手 ${o}`, main({ opp: o }, G));
  for (const w of ["first", "second"]) sect(w === "first" ? "指す側が先攻" : "指す側が後攻", main({ first: w }, G));
  sect("勝ち試合・負け試合に分けた悪い判断（1試合あたり）と、罰の逃げ道の監視", table(["モデル", "勝ち試合", "負け試合", "手貼り/試合", "ワザ/試合", "ワザを使えるのに番を終えた/試合", "山札切れ負け", "シャリタツ 分類5", "ラティアスex 分類5", "選ぶ余地の無い当たり"], [["m035", base], ...all].map(([n, i]) => [n, (T.mean(i, "badInWin") / T.mean(i, "wins")).toFixed(4), (T.mean(i, "badInLoss") / T.mean(i, "losses")).toFixed(4), T.mean(i, "attach").toFixed(3), T.mean(i, "attacks").toFixed(3), T.mean(i, "endCanAttack").toFixed(4), (100 * T.mean(i, "deckOutLoss")).toFixed(2) + "%", T.mean(i, "tatsuC5").toFixed(4), T.mean(i, "latiasC5").toFixed(4), T.mean(i, "forced").toFixed(4)])));
  const bl = (ids, s, d) => { const { t, net } = T.boardOf(ids, s, d); return [t.sampled || 0, t.differs || 0, t.kept || 0, t.improved || 0, t.worse || 0, t.unresolved || 0, cit(net, 2), ...CLS.map((c) => `${t[c + ".improved"] || 0} / ${t[c + ".worse"] || 0}`)]; }, bh = ["抜き出した判断", "選択が違う", "維持", "改善", "悪化", "未解決", "改善 − 悪化（1シード）", ...CLS.map((c) => c + " 改善/悪化")];
  if (T.board.size) {
    sect("同じ盤面の比較（m035 → 新モデル）", table(["組・モデル", "盤面の出どころ", ...bh], all.flatMap(([n, ids]) => [null, "m035の試合", "新モデルの試合"].map((s) => [n, s || "両方", ...bl(ids, s)]))));
    sect("同じ盤面の比較、指す側のデッキ別", table(["組", "デッキ", ...bh], G.flatMap(([g, v]) => T.decks.map((d) => [g, d, ...bl(v, null, d)]))));
  }
  const lc = all.flatMap(([n, ids]) => limitChecks(T, ids, base).filter((c) => c.verdict !== "ok").map((c) => [n, c.deck, c.name, cit(c, 4), sg(c.lim, 3), c.verdict === "stop" ? "採用停止" : "判定保留"]));
  sect("悪化チェックに当たったもの", lc.length ? table(["組・モデル", "デッキ", "見るもの", "差 [95%区間]", "許容幅", "扱い"], lc) : "なし");
  const sel = select(T, groups, CANDIDATES, base);
  if (sel.rows.length) sect("選び方（台帳の1〜4）", table(["組", "勝率 − m035（pt）", "下限 > −2", "採用停止", "判定保留", "悪い判断/試合", "残るか"], sel.rows.map((r) => [r.g, cit(r.win, 1, 100), r.winOk ? "はい" : "いいえ", r.stops.length, r.holds.length, r.bad.toFixed(4), r.pass ? "残る" : "外す"])) + `\n\n判定に出す候補: ${sel.run ? `**${sel.run}**（組 ${sel.group}）` : "**なし**"}`);
  return { text: out.join("\n"), select: sel };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const T = await readTable(arg("dir"), +arg("seed-start"), +arg("seed-end"));
  const r = report(T);
  console.log(`試合 ${T.rows}\n` + r.text);
  if (arg("json")) fs.writeFileSync(arg("json"), JSON.stringify(r.select, null, 1));
}
