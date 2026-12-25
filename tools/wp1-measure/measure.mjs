// WP-1 計測専用（docs/cpu-ml-wp1-speed-report-2026-12-19.md）。エンジンの挙動は変えない。
// 自己対戦と同じ試合の作り方（tools/selfplay/run.mjs の buildJobs と同じ並び、playMatch、既定の方針）で、
// 1プロセス・1スレッドで試合を回し、判断の回数（counters.js）と試合ごとの時間を記録する。
// 使い方: node tools/wp1-measure/measure.mjs --a basicbox-v3 --b dragapult-fire-v2 --pairs 25 --seed-start 9000 \
//          --lookahead on --counters on --out <file.json>
// --counters off なら計測用の包みを入れない（速度だけを見るとき）。
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { loadSources, createEngine, runIn, repoRoot, gitInfo, sha256 } from "../selfplay/engine-host.mjs";
import { playMatch, DEFAULT_LIMITS } from "../selfplay/match.mjs";
import { resolvePolicy } from "../selfplay/policy.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, arr) => (x.startsWith("--") ? a.concat([[x.slice(2), arr[i + 1]]]) : a), []));
const root = repoRoot();
const HERE = path.dirname(new URL(import.meta.url).pathname);
const deck = (id) => { const t = fs.readFileSync(path.join(root, "tools/selfplay/decks", id + ".json"), "utf8"); return { ...JSON.parse(t), fileHash: sha256(t) }; };
const A = deck(args.a), B = deck(args.b);
const pairs = +args.pairs, seedStart = +args["seed-start"];
const look = args.lookahead !== "off";
const withCounters = args.counters !== "off";
const tLoad0 = performance.now();
const loaded = loadSources(root);
const tLoad = performance.now() - tLoad0;
const counterCode = fs.readFileSync(path.join(HERE, "counters.js"), "utf8");
// catalog-engine.js は即時関数の中にあり、中の関数は外から包めない。計測のときだけ、読み込んだ文字列の上で
// 関数の名前を変え、同じ名前の包み（回数を数えて元を呼ぶだけ）を即時関数の末尾に足す。ファイルは変えない。
const CLOSURE_FNS = ["requestSelection", "cpuChooseCardsAuto", "cpuSearchAuto", "cpuChoosePokemonAuto", "cpuLookAutoPick", "cpuChooseOptionAuto", "cpuDeclineOptional", "chooseEnergyUnits", "processOneBenchOverflow", "processOneBenchKO", "processMightyChangeQueue", "execCatalogAbility"];
function instrumentedScripts() {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const sources = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m, i) => ({ filename: `index.html#script${i}`, code: m[1] }));
  for (const f of ["js/catalog-snapshot.js", "js/catalog-engine.js", "js/cpu-lookahead.js", "js/cpu-policy.js"]) sources.push({ filename: f, code: fs.readFileSync(path.join(root, f), "utf8") });
  const ce = sources.find((s) => s.filename === "js/catalog-engine.js");
  let code = ce.code;
  const wrappers = [];
  for (const n of CLOSURE_FNS) {
    const re = new RegExp("\\nfunction " + n + "\\(", "g");
    const hits = code.match(re) || [];
    if (hits.length !== 1) throw new Error(`instrument: ${n} の定義が ${hits.length} 個`);
    code = code.replace(re, "\nfunction __wp1_" + n + "(");
    wrappers.push(`function ${n}(){ var r=__wp1_${n}.apply(this, arguments); if(window.__wp1Hook)window.__wp1Hook('${n}', arguments, r); return r; }`);
  }
  const end = code.lastIndexOf("})();");
  code = code.slice(0, end) + "/* WP-1 計測専用の包み */\n" + wrappers.join("\n") + "\n" + code.slice(end);
  ce.code = code;
  return sources.map((s) => new vm.Script(s.code, { filename: s.filename })).concat([new vm.Script(counterCode, { filename: "wp1-counters.js" })]);
}
const loadedRun = withCounters ? { ...loaded, scripts: instrumentedScripts() } : loaded;
const base = (() => { const { win } = createEngine(loaded); return JSON.parse(runIn(win, "JSON.stringify(window.CPU_POLICY_BASELINE)")); })();
const deckDefaultFor = (d) => { const { win } = createEngine(loaded); return JSON.parse(runIn(win, "JSON.stringify(window.cpuDeckDefaultEntry?window.cpuDeckDefaultEntry(" + JSON.stringify(d.cards) + "):null)")); }; // デッキ別の既定（自己対戦 CLI と同じ）
const pA = resolvePolicy("baseline", base, { deck: A.id, vsDeck: B.id, deckDefault: deckDefaultFor(A) }), pB = resolvePolicy("baseline", base, { deck: B.id, vsDeck: A.id, deckDefault: deckDefaultFor(B) });
const lookCfg = JSON.parse(fs.readFileSync(path.join(root, "tools/selfplay/policies/lookahead-default.json"), "utf8"));
const variants = [["you", "you"], ["you", "cpu"], ["cpu", "you"], ["cpu", "cpu"]];
const games = [];
const sum = { real: {}, look: {}, hist: {}, names: {} };
const add = (o, src) => { for (const [k, v] of Object.entries(src || {})) { if (typeof v === "number") o[k] = (o[k] || 0) + v; else { o[k] = o[k] || {}; add(o[k], v); } } };
const t0 = performance.now();
for (let i = 0; i < pairs; i++) {
  for (const [aSide, first] of variants) {
    const aIsYou = aSide === "you";
    const g0 = performance.now();
    let win = null;
    const out = playMatch({
      matchId: `m${i}-${aSide}-${first}`, seed: seedStart + i, first, limits: { ...DEFAULT_LIMITS },
      loaded: loadedRun,
      decks: { you: aIsYou ? A : B, cpu: aIsYou ? B : A },
      lookahead: { you: look, cpu: look }, lookaheadConfig: lookCfg,
      policies: { you: aIsYou ? pA.resolved : pB.resolved, cpu: aIsYou ? pB.resolved : pA.resolved },
      onProgress: null,
    });
    const ms = performance.now() - g0;
    games.push({ seed: seedStart + i, aSide, first, status: out.status, turns: out.turns, actions: out.actions, timerCalls: out.timerCalls, ms, logHashNorm: out.logHashNorm, wp1: out.legacyTrainer && out.legacyTrainer.__wp1 ? JSON.parse(JSON.stringify(out.legacyTrainer.__wp1)) : null, legacy: Object.fromEntries(Object.entries(out.legacyTrainer || {}).filter(([k]) => k !== '__wp1')) });
  }
}
const wall = performance.now() - t0;
const git = gitInfo(root);
const res = {
  tool: "wp1-measure", note: "計測専用。エンジンの挙動は変えない", argv: process.argv.slice(2), counters: withCounters,
  commit: git.commit, dirty: git.dirty, sourceHash: loaded.sourceHash, catalogHash: loaded.catalogHash, contentHash: loaded.contentHash,
  decks: { A: { id: A.id, fileHash: A.fileHash }, B: { id: B.id, fileHash: B.fileHash } }, policies: { A: pA.resolvedHash, B: pB.resolvedHash },
  lookahead: look, pairs, seedStart, loadSourcesMs: tLoad, wallMs: wall, rssPeak: process.resourceUsage().maxRSS * 1024, node: process.version,
  games,
};
fs.writeFileSync(args.out, JSON.stringify(res));
const ok = games.filter((g) => g.status === "ok").length;
console.log(`${A.id} vs ${B.id} look=${look} counters=${withCounters} games=${games.length} ok=${ok} wall=${(wall / 1000).toFixed(1)}s ${(games.length / wall * 1000).toFixed(2)} games/s`);
