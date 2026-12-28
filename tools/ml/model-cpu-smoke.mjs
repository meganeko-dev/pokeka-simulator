// 画面と同じ仕組み（browser.mjs の installOpponent）で、モデルCPU を相手側にして試合を流す。
// 失敗・置き換え（モデルが合法でない手を選んだ数）・フォールバック（ルールCPU への切り替え、種類別）・判断1つあたりの時間を数える。
//   node tools/ml/model-cpu-smoke.mjs --model m035 --games 8 --seed-start 9300
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { loadCatalog, loadSources } from "../selfplay/engine-host.mjs";
import { playMatch } from "../selfplay/match.mjs";
import { jobFactory, VARIANTS } from "../decision-env/jobs.mjs";
import { encodeDecision } from "./features.mjs";
import { scoreCandidates, pickIndex } from "./model.mjs";
import { unpack, installOpponent, MODELS } from "./browser.mjs";
import { assertEvalAllowed } from "./scale-guard.mjs";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i >= 0 ? process.argv[i + 1] : d; };
const root = fileURLToPath(new URL("../../", import.meta.url));
const name = arg("model", "m035"), spec = MODELS[name];
const pkg = JSON.parse(fs.readFileSync(new URL("./" + spec.file, import.meta.url)));
if (pkg.sourceSha256 !== spec.sha256) throw new Error("重みのハッシュが違う");
const loaded = loadSources(root);
const { M, V } = unpack(pkg, loadCatalog(root));
const games = +arg("games", 8), seed0 = +arg("seed-start", 9300);
const decks = (arg("decks", "crustle-v1,dragapult-fire-v2,raging-bolt-v1,mega-sharpedo-v1,mega-excadrill-v1,toxtricity-v1,blaziken-dragapult-v1")).split(",");
assertEvalAllowed({ seedStart: seed0, seedEnd: seed0 + games - 1, decks });
const out = { model: name, sha256: pkg.sourceSha256, games: 0, ok: 0, failed: [], modelWins: 0, fallbacks: 0, fallbackKinds: {}, modelCalls: 0, substitutions: 0, decisionMs: [], tapMs: [], matchMs: [] };
for (const a of decks) {
  const make = jobFactory(root, loaded, a, "basicbox-v3", true);
  for (let g = 0; g < games; g++) {
    const [, first] = VARIANTS[g % 4];
    const job = make(seed0 + g, "cpu", first); // モデルCPU は cpu 側でデッキ A を指す
    const t0 = performance.now();
    const r = playMatch({ ...job, loaded, onEngine(win) {
      const add = win.addLog;
      win.addLog = (k, t) => {
        const m = /→ ルールCPU（今回の判断：(.*)）/.exec(String(t));
        if (m) { out.fallbacks++; out.fallbackKinds[m[1]] = (out.fallbackKinds[m[1]] || 0) + 1; }
        return add(k, t);
      };
      installOpponent(win, job.decks.cpu.cards, d => {
        const s = performance.now();
        const sc = scoreCandidates(M, encodeDecision(d, V));
        out.decisionMs.push(performance.now() - s); out.modelCalls++;
        const i = pickIndex(sc);
        if (!d.legalMask[i] || !Number.isFinite(sc[i])) out.substitutions++; // 合法でない手を選んだ（ルールCPU に置き換わる）
        return sc;
      }, spec.label);
      const tap = win.__decisionTap;
      win.__decisionTap = rec => { const s = performance.now(); const x = tap(rec); if (rec.actor === "cpu" && !(win.S && win.S.matchId === "lookahead")) out.tapMs.push(performance.now() - s); return x; };
    } });
    out.matchMs.push(performance.now() - t0);
    out.games++;
    if (r.status === "ok") { out.ok++; if (r.winner === "cpu") out.modelWins++; } else out.failed.push({ a, seed: job.seed, failure: r.failure });
  }
}
const q = (xs, p) => { const s = [...xs].sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2); };
const mean = (xs) => +(xs.reduce((x, y) => x + y, 0) / xs.length).toFixed(2);
console.log(JSON.stringify({ ...out, decisionMs: { mean: mean(out.decisionMs), p95: q(out.decisionMs, 0.95), max: q(out.decisionMs, 1) },
  tapMs: { n: out.tapMs.length, mean: mean(out.tapMs), p95: q(out.tapMs, 0.95), max: q(out.tapMs, 1) },
  matchMs: { mean: mean(out.matchMs), max: q(out.matchMs, 1) } }, null, 1));
