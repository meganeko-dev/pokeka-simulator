// 記録から作り直した入力の監査（モデル拡大 段階0）。全部の判断について:
//   1. 影響の件数: 効果の元の行動（d.source）を渡さない昔の作り方と、今の作り方で、版2の追加の数が違う判断を数える。
//   2. 影響を受けた判断の全件と、それ以外の --every 件に1件を、集めたときの重みで計算し直し（JS の float64。対戦中と同じ計算）、保存した確率の対数・価値と比べる。
//   node tools/ml/rebuild-audit.mjs --every 200 --out x.json RUN/data002/w0.rec.zst …   （重みは RUN/m002/weights.json）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readShard } from "../decision-env/recorder.mjs";
import * as F from "./features.mjs";
import * as F2 from "./features2.mjs";
import { loadModel, evaluateDecision } from "./model.mjs";
import { logProbs } from "./ppo-collect.mjs";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), V = F.buildVocab(root), every = +arg("every", 200), res = {}, models = new Map();
const same = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false; return true; };
for (const f of process.argv.slice(2).filter((x) => x.endsWith(".rec.zst"))) {
  const run = path.basename(path.dirname(path.dirname(f))), it = path.basename(path.dirname(f)).slice(4), wf = path.join(path.dirname(path.dirname(f)), "m" + it, "weights.json");
  if (!models.has(wf)) models.set(wf, loadModel(wf, V));
  const M = models.get(wf), r = (res[run] ??= { v2: M.v2, decisions: 0, affected: 0, kinds: {}, okGames: 0, affectedGames: 0, checkedAffected: 0, checkedOther: 0, over1e9: 0, over1e9Value: 0, maxLogp: 0, maxValue: 0, oldOver1e9: 0, oldOver1e3: 0, oldMaxLogp: 0 });
  let L = [];
  for await (const x of readShard(f)) {
    if (x.type === "decision") {
      const d = x.decision, k = r.decisions++; let hit = false;
      // 今の作り方が元の行動を見るのは choosePokemon だけ。ほかの種類は、昔も今も同じ計算になる
      if (d.kind === "choosePokemon") {
        const now = F2.extraFeatures(d, V.rules), o = d.observation, old = F2.extraFeatures({ ...d, source: null, observation: { ...o, decision: { ...o.decision, source: null } } }, V.rules);
        hit = !same(now.candX, old.candX) || !same(now.globalX, old.globalX);
      }
      if (hit) { r.affected++; r.kinds[d.kind] = (r.kinds[d.kind] || 0) + 1; }
      L.push(hit || k % every === 0 ? [d, hit] : null);
    } else if (x.type === "game") {
      if (L.some((y) => y && y[1])) r.affectedGames++;
      r.okGames++;
      L.forEach((y, i) => {
        if (!y) return;
        const [d, hit] = y, e = F.encodeDecision(d, V), q = evaluateDecision(M, e), a = Math.abs(logProbs(q.scores)[d.teacherIndex] - x.game.ppo.lp[i]), b = Math.abs(q.value - x.game.ppo.v[i]);
        r[hit ? "checkedAffected" : "checkedOther"]++; if (!(a <= 1e-9)) r.over1e9++; if (!(b <= 1e-9)) r.over1e9Value++;
        r.maxLogp = Math.max(r.maxLogp, a); r.maxValue = Math.max(r.maxValue, b);
        if (hit && M.v2) { // 直す前に学習が見ていた入力での差
          const o = d.observation, w = Object.assign(Object.create(null), e, { extra: F2.extraFeatures({ ...d, source: null, observation: { ...o, decision: { ...o.decision, source: null } } }, V.rules) });
          const c = Math.abs(logProbs(evaluateDecision(M, w, false).scores)[d.teacherIndex] - x.game.ppo.lp[i]); if (c > 1e-9) r.oldOver1e9++; if (c > 1e-3) r.oldOver1e3++; r.oldMaxLogp = Math.max(r.oldMaxLogp, c);
        }
      });
      L = [];
    }
  }
}
fs.writeFileSync(arg("out"), JSON.stringify(res)); process.exit(0);
