// 乙（版1のモデル）の試合で、版2の入力を記録から正しく作り直せるかの確認（モデル拡大。独立監査の項目）。
// 乙の保存した確率は版1の入力だけを見ているので、版2の追加の数は、保存した値との照合では確かめられない。
// そこで、乙の回りの先頭の --games 試合を、集めたときの重み・乱数でもう一度対戦し、
//   1. 判断・候補・指した手・確率・価値が、元の記録と全部同じ（同じ試合を再現できた）こと
//   2. 対戦中の判断から作った入力（版2の追加・袋を含む全部の配列）が、元の記録から作り直した入力と全部同じこと
// を確かめる。
//   node tools/ml/rebuild-live-check.mjs --data ~/pokeka-data/scale-distill-src --file b-1/data002/w0.rec.zst --games 40 --tmp DIR
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { readShard } from "../decision-env/recorder.mjs";
import * as F from "./features.mjs";
import { collect } from "./ppo-collect.mjs";
import { readHeader } from "./distill-data.mjs";

/** 入力の全部の配列のハッシュ */
export const inputHash = (e) => { const h = crypto.createHash("sha256"); for (const a of [e.slotF, e.slotIdx, e.globalF, e.ctxF, e.idx, e.bags, e.candF, e.candIdx, e.legal, e.extra.globalX, e.extra.candX]) h.update(a.length + ":").update(Buffer.from(a.buffer, a.byteOffset, a.byteLength)); return h.digest("hex"); };

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), data = path.resolve(arg("data")), rel = arg("file"), n = +arg("games", 40), src = path.join(data, rel), [run, dir] = rel.split("/");
  const h = await readHeader(src), RUN = path.join(data, run), live = [], out = path.join(arg("tmp"), rel.replaceAll("/", "-"));
  const m = (i) => path.join(RUN, "m" + String(i).padStart(3, "0"), "weights.json"), V = F.buildVocab(root);
  const frozen = arg("frozen").split(","); fs.mkdirSync(arg("tmp"), { recursive: true });
  const r = await collect({ root, model: m(+dir.slice(4)), frozen, games: h.games, seedStart: h.seedStart, seedEnd: h.seedEnd, iter: h.iter, worker: h.worker, workers: h.workers, seedScheme: h.seedScheme, runSeed: h.runSeed, penalty: h.penalty || 0,
    mix: h.mix, mutate: h.mutate, temp: h.temp, out, stopAfter: n, onDecision: (d, e) => live.push([inputHash(e), d.kind, !!(d.kind === "choosePokemon" && d.source && V.rules.selfSwitch.has(d.source.actionId))]) });
  const h2 = await readHeader(out), res = { file: rel, sameModels: h.modelHash === h2.modelHash && JSON.stringify(h.frozen) === JSON.stringify(h2.frozen), headerDiffer: ["engineSourceHash", "catalogHash", "contentHash"].filter((k) => h[k] !== h2[k]), // 頭の違いは記録だけ。試合が同じかは下で全部比べる
     games: 0, decisions: 0, playDiffer: 0, inputDiffer: 0, gameDiffer: 0, kinds: {}, switching: 0 };
  const read = async function* (f) { let L = []; for await (const x of readShard(f)) { if (x.type === "decision") L.push(x.decision); else if (x.type === "game") { yield [L, x.game]; L = []; } } };
  const A = read(src), B = read(out); let k = 0;
  for (let g = 0; g < n; g++) {
    const [a, ga] = (await A.next()).value, [b, gb] = (await B.next()).value; res.games++;
    if (JSON.stringify([ga.seed, ga.result, ga.decks, ga.opp, ga.ppo]) !== JSON.stringify([gb.seed, gb.result, gb.decks, gb.opp, gb.ppo]) || a.length !== b.length) res.gameDiffer++;
    a.forEach((d, i) => {
      const q = b[i]; res.decisions++;
      if (!q || q.observationHash !== d.observationHash || q.candidatesHash !== d.candidatesHash || q.teacherIndex !== d.teacherIndex) res.playDiffer++;
      const [x, kind, sw] = live[k++] || []; res.kinds[kind] = (res.kinds[kind] || 0) + 1; if (sw) res.switching++;
      if (inputHash(F.encodeDecision(d, V)) !== x) res.inputDiffer++;
    });
  }
  res.ok = res.sameModels && live.length === res.decisions && r.games === n && !res.playDiffer && !res.inputDiffer && !res.gameDiffer && res.switching > 0;
  console.log(JSON.stringify(res)); process.exit(res.ok ? 0 : 3);
}
