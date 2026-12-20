// WP-2 教師比較（準備文書 第6節）。モデル 対 教師 と、同じシードの 教師 対 教師 を回し、対にした勝率の差を出す。
//   node tools/ml/eval-model.mjs --model weights.json --a crustle-v1 --b basicbox-v3 --look on --seed-start 700000 --seed-end 700499 --out x.jsonl
// モデルは "you" の側だけを指す（先読みなし）。4通り: デッキA が you 側か（＝モデルがデッキA か B か）× 先攻。もう片方は教師（--look の先読み）。
// 対照: 同じ設定・同じシードの普通の自己対戦（教師どうし）での you 側の勝ち。差 = モデルの勝ち − 教師の勝ち。
// 時間切れの試合は、同じシードで最大2回まで流し直す（機械が止まったときのため。回数は記録する）。合法の外は選ばない。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSources } from "../selfplay/engine-host.mjs";
import { playMatch } from "../selfplay/match.mjs";
import { createDecisionEnv } from "../decision-env/env.mjs";
import { jobFactory, VARIANTS } from "../decision-env/jobs.mjs";
import { isEvalSeed } from "../decision-env/record.mjs";
import * as F from "./features.mjs";
import { loadModel, scoreCandidates, pickIndex } from "./model.mjs";

const youWin = (o) => (o.status !== "ok" ? null : o.winner === "you" ? 1 : o.winner === "cpu" ? 0 : 0.5);

export async function evalRange({ root, model, a, b, look, seedStart, seedEnd, out, onGame }) {
  const loaded = loadSources(root);
  const V = F.buildVocab(root);
  const M = loadModel(model, V);
  const mk = jobFactory(root, loaded, a, b, look);
  const env = createDecisionEnv({ root });
  const w = fs.createWriteStream(out, { flags: "a" });
  const playModel = (job) => {
    env.start({ ...job, effectOrder: "stable" });
    let d = env.advanceUntilDecision();
    const agree = {}, n = {};
    let decisions = 0;
    while (!d.terminal) {
      let pick = d.teacherPick;
      if (d.actor === "you") {
        const e = F.encodeDecision(d, V);
        const i = pickIndex(scoreCandidates(M, e));
        if (i < 0) throw new Error("合法な候補が無い");
        pick = d.candidates[i].candidateId;
        const k = d.kind + (d.subtype ? ":" + d.subtype : "");
        n[k] = (n[k] || 0) + 1; if (pick === d.teacherPick) agree[k] = (agree[k] || 0) + 1;
        decisions++;
      }
      const r = env.submit(d.decisionId, pick);
      if (!r.ok) throw new Error("判断環境が選択を拒否した: " + JSON.stringify(r).slice(0, 300));
      d = r.next;
    }
    return { o: d.result ? d.result.out : { status: "failed", failure: d.reason }, agree, n, decisions, subs: env.substitutions };
  };
  try {
    for (let s = seedStart; s <= seedEnd; s++) {
      for (const [aSide, first] of VARIANTS) {
        const job = mk(s, aSide, first);
        let base, retriesT = 0;
        for (;;) { base = playMatch({ ...job, loaded }); if (base.status === "ok" || base.failure !== "timeLimit" || retriesT >= 2) break; retriesT++; }
        let m, retriesM = 0;
        for (;;) { m = playModel(job); if (m.o.status === "ok" || m.o.failure !== "timeLimit" || retriesM >= 2) break; retriesM++; }
        const row = { a, b, look, seed: s, aSide, first, modelDeck: aSide === "you" ? "A" : "B",
          teacher: { status: base.status, failure: base.failure || null, youWin: youWin(base), turns: base.turns, primary: base.primary, retries: retriesT },
          model: { status: m.o.status, failure: m.o.failure || null, youWin: youWin(m.o), turns: m.o.turns, primary: m.o.primary, retries: retriesM,
            decisions: m.decisions, agree: m.agree, n: m.n, substitutions: m.subs } };
        w.write(JSON.stringify(row) + "\n");
        if (onGame) onGame(row);
      }
    }
  } finally {
    env.close();
    await new Promise((r) => w.end(r));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const seedStart = +arg("seed-start"), seedEnd = +arg("seed-end");
  const t0 = Date.now();
  let n = 0;
  await evalRange({ root, model: arg("model"), a: arg("a"), b: arg("b"), look: arg("look", "on") === "on", seedStart, seedEnd, out: arg("out"),
    onGame: () => { if (++n % 100 === 0) process.stderr.write(`${n} games ${Math.round((Date.now() - t0) / 1000)}s\n`); } });
  console.log(JSON.stringify({ games: n, ms: Date.now() - t0, evalSeeds: isEvalSeed(seedStart) }));
}
