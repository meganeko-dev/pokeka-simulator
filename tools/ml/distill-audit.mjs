// 蒸留データの監査（モデル拡大 段階0）。シャードを全部読み、判断が壊れていないか、A0 で採点し直せるか、取り置きが混ざっていないかを数える。
//   node tools/ml/distill-audit.mjs --model A0/weights.json --rescore-every 50 --out x.json a.rec.zst b.rec.zst …
//   node tools/ml/distill-audit.mjs --merge x.json,y.json …   （まとめる）
// 数える物: 試合・判断、判断の種類ごとの除外（合法な候補が1つ以下・置き換え・正解が合法でない・記録の問題）、記録のハッシュの合わない物、
//   語彙に無いカード、学習の11デッキに無いカード（ホールドアウトの混入）、候補とトークンの数の分布、A0 の再採点（抜き出し）、シード。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readShard } from "../decision-env/recorder.mjs";
import { loadSources, createEngine } from "../selfplay/engine-host.mjs";
import { recordProblems } from "./feed.mjs";
import * as F from "./features.mjs";
import { loadModel, evaluateDecision, pickIndex } from "./any-model.mjs";
import { TRAIN_DECKS, loadDeckFile } from "./deck-mutate.mjs";
import { HOLDOUT, checkDeckFiles } from "./scale-guard.mjs";
import { MANIFEST } from "./distill-data.mjs";
import crypto from "node:crypto";

/** C0 のトークンの数（候補を除く）。c0.mjs と同じ数え方 */
export function tokenCount(e) {
  let n = 2 + (e.idx[0] ? 1 : 0), o = 0;
  for (let s = 0; s < F.N_SLOTS; s++) if (e.slotF[s * F.SLOT_F] > 0) n++;
  for (const [name, len] of F.BAGS) {
    const v = new Set(e.bags.subarray(o, o + len)); v.delete(0); o += len;
    n += name === "selfHand" || name === "oppKnownHand" ? v.size : v.size ? 1 : 0;
  }
  return n;
}
const add = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
export const mergeCounts = (a, b) => { for (const [k, v] of Object.entries(b)) { if (Array.isArray(v)) a[k] = [...new Set([...(a[k] || []), ...v])]; else if (v && typeof v === "object") mergeCounts((a[k] ??= {}), v); else if (typeof v === "number") a[k] = (a[k] || 0) + v; else a[k] = v; } return a; };

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  if (arg("merge")) {
    const t = {}; for (const f of arg("merge").split(",")) mergeCounts(t, JSON.parse(fs.readFileSync(f, "utf8")));
    t.uniqueSeeds = t.seeds.length; delete t.seeds; t.uniqueGames = t.gameDigests.length; t.duplicateGames = t.games - t.uniqueGames; delete t.gameDigests;
    t.seedOverlap = t.trainSeeds.filter((s) => new Set(t.valSeeds).has(s)).length; t.trainSeeds = t.trainSeeds.length; t.valSeeds = t.valSeeds.length; console.log(JSON.stringify(t)); process.exit(0);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), files = process.argv.slice(2).filter((x) => x.endsWith(".rec.zst"));
  const V = F.buildVocab(root), M = loadModel(arg("model"), V), every = +arg("rescore-every", 50);
  const { win } = createEngine(loadSources(root)), ix = (c) => V.nameIndex.get(win.normalizeCardName(c.name)) || 0; // デッキの表の古い名前は、エンジンと同じに読み替える
  const allowed = new Set([0, ...TRAIN_DECKS.flatMap((id) => loadDeckFile(root, id).cards.map(ix))]);
  checkDeckFiles(); // 固定したデッキのファイルのまま（holdout.json）
  const known = new Set(JSON.parse(fs.readFileSync(MANIFEST, "utf8")).files.map((x) => x.file)), holdOnly = new Set(HOLDOUT.cards.map((n) => V.nameIndex.get(n)).filter(Boolean));
  const r = { files: 0, games: 0, okGames: 0, droppedGames: 0, decisions: 0, usable: 0, valDecisions: 0, valGames: 0, kinds: {}, excluded: {}, problems: {}, headers: {}, decks: {}, unknownNames: {}, outsideTrainDecks: 0, holdoutCards: 0,
    multiStage: 0, multiKinds: {}, cands: {}, tokens: {}, rescore: { n: 0, bad: 0, sameAsPlayed: 0 }, seeds: [], trainSeeds: [], valSeeds: [], gameDigests: [], notInManifest: 0, holdoutDeckGames: 0, stageLinked: 0, byOpp: {}, value: { win: 0, loss: 0, draw: 0 } };
  const seeds = new Set(), digests = [], split = { true: new Set(), false: new Set() };
  for (const f of files) {
    r.files++; let pend = [], prev = null, h = crypto.createHash("sha256"); if (![...known].some((k) => path.resolve(f).endsWith("/" + k))) r.notInManifest++;
    for await (const x of readShard(f)) {
      if (x.type === "header") { const h = x.header; add(r.headers, [h.engineSourceHash.slice(0, 12), h.catalogHash.slice(0, 12), h.contentHash.slice(0, 12), h.seedScheme, "iter" + h.iter, "penalty" + h.penalty].join("/")); continue; }
      if (x.type === "decision") {
        const d = x.decision, k = d.kind + (d.subtype ? ":" + d.subtype : "");
        r.decisions++; const bad = recordProblems(d, prev); if (prev && d.selectedSoFar.length && d.seq === prev.seq + 1) r.stageLinked++; prev = d; h.update(d.observationHash + d.candidatesHash + d.teacherIndex); for (const b of bad) add(r.problems, b);
        const e = F.encodeDecision(d, V);
        if (e.kind < 0) add(r.problems, "unknownKind");
        for (const n of [...(d.observation.self.hand || []), ...(d.observation.self.trash || []), ...(d.observation.opp.trash || [])]) if (!V.nameIndex.has(n)) add(r.unknownNames, n);
        let out = false; for (const i of [...e.bags, ...e.slotIdx, e.idx[0]]) { if (!allowed.has(i)) out = true; if (holdOnly.has(i)) { r.holdoutCards++; break; } } if (out) r.outsideTrainDecks++;
        const nLegal = e.legal.reduce((s, y) => s + y, 0);
        const why = bad.length ? "problem" : nLegal <= 1 ? "single" : d.fallback ? "fallback" : !(e.label >= 0 && e.legal[e.label]) ? "badLabel" : null;
        if (d.selectedSoFar.length) { r.multiStage++; add(r.multiKinds, k); }
        add(r.cands, nLegal); add(r.tokens, tokenCount(e));
        if (r.decisions % every === 0) {
          const q = evaluateDecision(M, e), i = pickIndex(q.scores); r.rescore.n++;
          if (i < 0 || !e.legal[i] || !Number.isFinite(q.value) || q.scores.some((s, j) => (e.legal[j] ? !Number.isFinite(s) : s !== -Infinity))) r.rescore.bad++; else if (i === e.label) r.rescore.sameAsPlayed++;
        }
        pend.push([k, why, d.actor]);
      } else if (x.type === "game") {
        const g = x.game, ok = g.result && g.result.status === "ok" && !g.substitutions, val = g.seed % 20 === 0;
        r.games++; if (ok) r.okGames++; else r.droppedGames++; seeds.add(g.seed); add(r.byOpp, g.opp); add(r.decks, g.decks.A); add(r.decks, g.decks.B); if (val) r.valGames++;
        prev = null; split[val].add(g.seed); digests.push(h.update(JSON.stringify([g.seed, g.aSide, g.first, g.decks, g.opp])).digest("hex").slice(0, 16)); h = crypto.createHash("sha256");
        if (HOLDOUT.decks[g.decks.A] || HOLDOUT.decks[g.decks.B]) r.holdoutDeckGames++;
        if ([...g.ppo.lp, ...g.ppo.v].some((y) => !Number.isFinite(y))) add(r.problems, "nonFinite");
        if (g.ppo.lp.length !== pend.length) add(r.problems, "ppoLength");
        for (const [k, why, actor] of pend) {
          add(r.kinds, k); const w = ok ? why : "game";
          if (w) add((r.excluded[k] ??= {}), w); else { r.usable++; if (val) r.valDecisions++; r.value[!g.result.winner ? "draw" : g.result.winner === actor ? "win" : "loss"]++; }
        }
        pend = [];
      }
    }
  }
  r.seeds = [...seeds]; r.gameDigests = digests; r.trainSeeds = [...split.false]; r.valSeeds = [...split.true]; fs.writeFileSync(arg("out"), JSON.stringify(r)); console.log(JSON.stringify({ files: r.files, decisions: r.decisions, usable: r.usable, problems: r.problems }));
  process.exit(0);
}
