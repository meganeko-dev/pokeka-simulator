// 蒸留の元の記録の、取り置き・未知カードの全件検査（独立監査の再監査への対応）。distill-audit.mjs が見ていなかった所を足す。
//   node tools/ml/distill-cards.mjs --data DIR --workers 10 --out 結果.json [--limit 数]    一覧の全ファイル
// 見る物: (1) 観測の全部の領域・候補の印と中身のカード（card-scan.mjs）、非公開情報の漏れ（hidden-scan.mjs）、(2) 入れ替えた後の両方のデッキ60枚（deck-rebuild.mjs で作り直す）
// (2) の確かめ: 学ぶ側の最初の判断（準備の前）の手札＋山札の表が、作り直した60枚と同じか。相手側は、見えた枚数が作り直したデッキの枚数を超えないか。
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readShard } from "../decision-env/recorder.mjs";
import { loadSources, createEngine } from "../selfplay/engine-host.mjs";
import * as F from "./features.mjs";
import { cardSets, scanDecision } from "./card-scan.mjs";
import { rebuildDecks } from "./deck-rebuild.mjs";
import { hiddenProblems } from "./hidden-scan.mjs";
import { MANIFEST } from "./distill-data.mjs";
import { mergeCounts } from "./distill-audit.mjs";
import { HOLDOUT, checkDeckFiles, fileSha, HOLDOUT_FILE } from "./scale-guard.mjs";

const self = fileURLToPath(import.meta.url), root = path.resolve(path.dirname(self), "../.."), arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
if (arg("one")) {
  const { win } = createEngine(loadSources(root)), norm = (n) => win.normalizeCardName(n), V = F.buildVocab(root), C = cardSets(V);
  const r = { files: 1, decisions: 0, games: 0, problemDecisions: 0, hiddenDecisions: 0, hidden: {}, scan: {}, ambiguous: [], decks: { rebuilt: 0, ambiguous: 0, candidates: 0, cards: 0, notSixty: 0, holdout: 0, outside: 0, unknown: 0, ownChecked: 0, ownDifferent: 0, oppChecked: 0, oppDifferent: 0 } };
  const games = []; let header, own = {}, opp = {}, used = 0;
  for await (const x of readShard(arg("one"))) {
    if (x.type === "header") header = x.header;
    else if (x.type === "decision") {
      const d = x.decision, o = d.observation; r.decisions++; used++;
      if (scanDecision(d, C, r.scan).length) r.problemDecisions++;
      const hp = hiddenProblems(d); if (hp.length) { r.hiddenDecisions++; for (const k of hp) r.hidden[k] = (r.hidden[k] || 0) + 1; }
      const t = o.tracker, f = (z) => !z.field.active && !z.field.bench.length && !z.trash.length;
      if (!own[d.actor] && f(o.self) && !o.self.prizeCount && t.selfDeck.cards.every((c) => c.min === c.max)) { const m = new Map(); for (const n of o.self.hand) m.set(n, (m.get(n) || 0) + 1); for (const c of t.selfDeck.cards) m.set(c.name, (m.get(c.name) || 0) + c.min); own[d.actor] = m; }
      opp[d.actor] = t.oppSeenMin.cards;
    } else if (x.type === "game") { games.push({ row: x.game, used, own, opp }); own = {}; opp = {}; used = 0; r.games++; }
  }
  const D = rebuildDecks(root, header, games, norm), k = r.decks;
  games.forEach((g, i) => {
    const deckOf = (d, side) => (g.row.aSide === side ? d.A : d.B), sides = (d) => [Object.entries(g.own).filter(([side, m]) => { const w = deckOf(d, side); return w.size !== m.size || [...w].some(([n, c]) => m.get(n) !== c); }).length, Object.entries(g.opp).filter(([side, l]) => { const w = deckOf(d, side === "you" ? "cpu" : "you"); return l.some((c) => (w.get(c.name) || 0) < c.min); }).length];
    // 候補が2つ以上残ったら、記録の手札＋山札・見えた相手のカードと合わない候補を落とす。それでも残れば ambiguous と数え、残った候補の全部を同じ検査にかける
    let L = D[i]; if (L.length > 1) { const fit = L.filter((d) => !sides(d).some(Boolean)); if (fit.length) L = fit; }
    if (L.length > 1) { k.ambiguous++; k.candidates += L.length; r.ambiguous.push({ file: path.basename(arg("one")), index: i, last: i === games.length - 1, before: D[i].length, candidates: L.length }); } else k.rebuilt++;
    for (const d of L) for (const m of [d.A, d.B]) { let n = 0; for (const [name, c] of m) { n += c; k.cards += c; if (C.hold.has(name)) k.holdout++; if (!C.train.has(name)) k.outside++; if (!V.nameIndex.get(name)) k.unknown++; } if (n !== 60) k.notSixty++; }
    k.ownChecked += Object.keys(g.own).length; k.oppChecked += Object.keys(g.opp).length; const w = L.map(sides); k.ownDifferent += Math.max(...w.map((x) => x[0])); k.oppDifferent += Math.max(...w.map((x) => x[1]));
  });
  console.log(JSON.stringify(r)); process.exit(0);
}
checkDeckFiles();
const files = JSON.parse(fs.readFileSync(MANIFEST, "utf8")).files.slice(0, +arg("limit", 1e9)), t = {}, t0 = Date.now(); let i = 0;
await Promise.all(Array.from({ length: +arg("workers", 10) }, async () => { for (let x; (x = files[i++]);) mergeCounts(t, await new Promise((ok, ng) => execFile("node", [self, "--one", path.join(path.resolve(arg("data")), x.file)], { maxBuffer: 1 << 28 }, (e, o, er) => (e ? ng(new Error(x.file + er.slice(-800))) : ok(JSON.parse(o)))))); }));
const s = t.scan, sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0), k = t.decks;
const out = { files: t.files, games: t.games, decisions: t.decisions, holdoutSha256: fileSha(HOLDOUT_FILE), holdoutCards: HOLDOUT.cards.length, trainCards: HOLDOUT.trainCards.length, seconds: Math.round((Date.now() - t0) / 1000), ...Object.fromEntries(["holdout", "outside", "unknown", "unclassified"].map((n) => [n, { count: sum(s[n]), what: s[n] || {} }])), problemDecisions: t.problemDecisions, hidden: { count: t.hiddenDecisions, what: t.hidden || {} }, seen: s.seen, blank: s.blank, decks: k, ambiguous: t.ambiguous };
out.ok = !t.problemDecisions && !t.hiddenDecisions && !["notSixty", "holdout", "outside", "unknown", "ownDifferent", "oppDifferent"].some((n) => k[n]);
if (arg("out")) fs.writeFileSync(arg("out"), JSON.stringify(out, null, 1) + "\n"); console.log(JSON.stringify(out)); process.exit(out.ok ? 0 : 3);
