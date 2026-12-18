// WP-1 計測専用。node --cpu-prof の .cpuprofile を、区分ごとの時間に分ける。
// 各サンプルを1つの区分にだけ入れる（包含時間の二重計上をしない）。規則:
//  1. 呼び出しの列のどこかに先読み（js/cpu-lookahead.js）があれば「先読み」
//  2. それ以外は、葉から根へたどって最初に当てはまる区分（観測生成、合法手列挙、ログ・描画、方策、試合準備、VM生成、記録）
//  3. どれにも当たらなければ、エンジンのファイルなら「エンジン進行」、GC・(program) はそれぞれの区分
// 使い方: node tools/wp1-measure/profile-breakdown.mjs <file.cpuprofile>
import fs from "node:fs";
const p = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const byId = new Map(p.nodes.map((n) => [n.id, n]));
const parent = new Map();
for (const n of p.nodes) for (const c of n.children || []) parent.set(c, n.id);
const PHASES = new Set(["playBasic", "handAbility", "evolve", "ability", "stadium", "tool", "item", "supporter", "attachEnergy", "gust", "energySwitch", "grantedAction", "switch", "attack"]);
const OBS = new Set(["projectView", "projectSideForViewer", "projectPrizeInfo"]);
const LEGAL = new Set(["legalMoves", "findLegalMove"]);
const LOG = new Set(["addLog", "clog", "clogPrivate", "snapshotBoard", "renderAll", "renderLog", "updateStuck", "toast", "updateCpuAct", "showTurnBanner", "fitBattle", "pushUndo", "saveMatchRecord", "renderSetupDialog"]);
const SETUP = new Set(["newGame", "runSetup", "doCoinFlip", "chooseFirst", "dealOpeningHands", "checkMulliganStep", "finishPlacement", "finalizeSetup", "startSegment", "setNewGameSeed"]);
const VMGEN = new Set(["createEngine", "loadSources", "runInContext", "installSetupHelpers"]);
function cat(nodeId) {
  const stack = [];
  for (let id = nodeId; id != null; id = parent.get(id)) stack.push(byId.get(id).callFrame);
  if (stack.some((f) => /cpu-lookahead\.js$/.test(f.url))) return "先読み";
  for (const f of stack) {
    const fn = f.functionName, url = f.url || "";
    if (OBS.has(fn)) return "観測生成";
    if (LEGAL.has(fn)) return "合法手列挙";
    if (LOG.has(fn) || /^render/.test(fn)) return "ログ・描画";
    if (/^cpu/.test(fn) || /cpu-policy\.js$/.test(url) || (PHASES.has(fn) && /index\.html/.test(url))) return "方策";
    if (SETUP.has(fn)) return "試合準備";
    if (VMGEN.has(fn) || (/engine-host\.mjs$/.test(url) && fn !== "runIn")) return "VM生成";
    if (/match\.mjs$|measure\.mjs$/.test(url) && /stringify|parse|createHash|update|digest|normalizeLog|map/.test(fn)) return "記録";
  }
  const leaf = stack[0];
  if (leaf.functionName === "(garbage collector)") return "GC";
  if (leaf.functionName === "(program)" || leaf.functionName === "(idle)") return "V8その他";
  if (stack.some((f) => /index\.html|catalog-engine\.js|catalog-snapshot\.js/.test(f.url))) return "エンジン進行";
  return "その他";
}
const tot = {};
let all = 0;
p.samples.forEach((id, i) => { const dt = p.timeDeltas[i] || 0; const c = cat(id); tot[c] = (tot[c] || 0) + dt; all += dt; });
const rows = Object.entries(tot).sort((a, b) => b[1] - a[1]).map(([k, v]) => ({ 区分: k, ms: Math.round(v / 1000), 割合: +(v / all * 100).toFixed(1) }));
// 自己時間の上位の関数（参考）
const self = {};
p.samples.forEach((id, i) => { const f = byId.get(id).callFrame; const k = f.functionName + " " + (f.url || "").split("/").pop() + ":" + f.lineNumber; self[k] = (self[k] || 0) + (p.timeDeltas[i] || 0); });
const top = Object.entries(self).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, v]) => ({ fn: k, ms: Math.round(v / 1000), 割合: +(v / all * 100).toFixed(1) }));
console.log(JSON.stringify({ totalMs: Math.round(all / 1000), rows, topSelf: top }, null, 1));
