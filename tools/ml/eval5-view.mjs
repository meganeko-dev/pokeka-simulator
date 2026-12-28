// 評価（eval5-run.mjs の出力）の試合を同じ設定で再生し、指定した場面を1件1行で書く。数え直しや判定には使わない。
//   node tools/ml/eval5-view.mjs --dir DIR --deck crustle-v1 --player d005-2 --what c3 --players m035=w0.json,d005-2=w1.json --base m035 --part 0/4 --out x.jsonl
// --what end: ワザを使えるのに番を終えた判断。--what c3 など: その分類（厳しい定義）に当たった判断。
// 記録とログのハッシュ・当たりの数が違えば止まる。場面には、同じ盤面で --base のモデルが選ぶ手も付ける。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadSources } from "../selfplay/engine-host.mjs";
import { createDecisionEnv } from "../decision-env/env.mjs";
import { jobFactory } from "../decision-env/jobs.mjs";
import * as F from "./features.mjs";
import { loadModel, scoreCandidates, pickIndex } from "./model.mjs";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), dir = arg("dir"), deck = arg("deck"), player = arg("player"), base = arg("base", "m035"), what = arg("what");
const [part, parts] = arg("part", "0/1").split("/").map(Number);
const count = (r) => (what === "end" ? r.mon.endCanAttack : (r.k && r.k[what + ".main"]) || 0);
const rows = [];
for (const f of fs.readdirSync(dir).filter((x) => x.startsWith(deck + "--") && x.endsWith(".jsonl")).sort()) for (const l of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) if (l) { const r = JSON.parse(l); if (r.player === player && count(r)) rows.push(r); }
const V = F.buildVocab(root), loaded = loadSources(root), models = Object.fromEntries(arg("players").split(",").map((x) => { const [id, w] = x.split("="); return [id, loadModel(w, V)]; }));
const poke = (p) => (p ? p.energies === undefined ? (p.name || "伏せ") : `${p.name} ${p.hp - p.damage}/${p.maxHp}${p.energies.length ? "[" + p.energies.map((e) => e.name.replace(/^基本|エネルギー$/g, "")).join("") + "]" : ""}${p.tool ? "{" + p.tool + "}" : ""}${p.attackBanned ? "<ワザ不可>" : ""}${p.conditions.length ? "<" + p.conditions.map((c) => c.name || c).join() + ">" : ""}` : "なし");
const name = (c) => { const p = c.payload || {}; return c.candidateId === "endTurn" ? "番を終える" : `${c.kind}:${p.attackName || p.cardName || p.name || ""}${p.targetName ? "→" + p.targetName : ""}`; };
const rank = (M, d, e) => { const s = scoreCandidates(M, e), ok = d.candidates.map((c, i) => i).filter((i) => d.legalMask[i]), m = Math.max(...ok.map((i) => s[i])), z = ok.reduce((n, i) => n + Math.exp(s[i] - m), 0); return { pick: pickIndex(s), p: ok.map((i) => [name(d.candidates[i]), +(Math.exp(s[i] - m) / z).toFixed(3)]).sort((a, b) => b[1] - a[1]).slice(0, 5) }; };
const env = createDecisionEnv({ root }), jobs = {}, out = [];
for (const r of rows.filter((_, i) => i % parts === part)) {
  const mk = (jobs[r.opp] ??= jobFactory(root, loaded, r.deck, r.opp, true)), first = r.first === "first" ? r.side : r.side === "you" ? "cpu" : "you", job = mk(r.seed, r.side, first), all = [];
  env.start({ ...job, effectOrder: "stable", presentSide: r.side, lookahead: { you: r.side !== "you", cpu: r.side !== "cpu" }, badMoves: true, badMoveSeq: true });
  let d = env.advanceUntilDecision();
  while (!d.terminal) {
    const e = F.encodeDecision(d, V), a = rank(models[player], d, e), c = d.candidates[a.pick];
    if (what === "end" ? d.kind === "action" && c.kind === "endTurn" && d.candidates.some((x, i) => x.kind === "attack" && d.legalMask[i]) : d.kind !== "action" || c.kind === "retreat" || c.kind === "useGrantedAction" || c.kind === "attachEnergy") {
      const o = d.observation, b = rank(models[base], d, e), f = (s) => ({ active: poke(s.field.active), bench: s.field.bench.map(poke), prizes: s.prizeCount, deck: s.deckCount, hand: s.hand || s.handCount });
      all.push({ seq: d.seq, turn: o.global.turn, kind: d.kind, stadium: o.global.stadium && o.global.stadium.name, pick: name(c), pickId: c.candidateId, basePick: name(d.candidates[b.pick]), p: a.p, baseP: b.p, attacks: d.candidates.filter((x, i) => x.kind === "attack" && d.legalMask[i]).map((x) => x.payload.attackName), cands: d.kind === "action" ? undefined : d.candidates.map(name), self: f(o.self), opp: f(o.opp) });
    }
    const n = env.submit(d.decisionId, c.candidateId); if (!n.ok) throw new Error("拒否"); d = n.next;
  }
  const bad = d.result.badMoves, at = new Map(env.records.map((x) => [x.workerSeq, x.seq])), hit = new Set(bad.moves.filter((m) => m.key === r.side && m.seq != null && m.cls.includes(what)).map((m) => at.get(m.seq))), got = what === "end" ? all : all.filter((x) => hit.has(x.seq));
  if (d.result.out.logHashNorm !== r.log || got.length !== count(r)) throw new Error(`記録と違う ${job.matchId}: ${got.length} 対 ${count(r)}`);
  for (const x of got) out.push({ id: job.matchId, key: crypto.createHash("sha256").update(job.matchId + "|" + x.seq).digest("hex").slice(0, 16), oppDeck: r.opp, seed: r.seed, side: r.side, first: r.first, win: r.win, lastTurn: r.turns, reasons: r.reasons, ...x });
}
fs.writeFileSync(arg("out"), out.map((x) => JSON.stringify(x) + "\n").join(""));
console.log(JSON.stringify({ games: rows.filter((_, i) => i % parts === part).length, found: out.length })); env.close(); process.exit(0);
