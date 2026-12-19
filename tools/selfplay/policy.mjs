// CPU方針ファイルの読み込みと重ねがけ（設計: docs/cpu-policy-design-2026-12-13.md 第1節・第3節・第9節）。
//
// - 既定の方針はエンジンの js/cpu-policy.js にある CPU_POLICY_BASELINE（今のCPUの値そのもの）。
// - 方針ファイル（tools/selfplay/policies/<id>.json）は、既定値との差分を rules で書く。
//   extends で別の方針を継承できる（継承元の rules を先に当てる）。"baseline" が根。
// - 重ねた結果（解決後の方針）を正規化したJSONのハッシュ（resolvedHash）で、方針の同一性を記録する。
import fs from "node:fs";
import path from "node:path";
import { sha256 } from "./engine-host.mjs";

const HERE = path.dirname(new URL(import.meta.url).pathname);
export const POLICY_DIR = path.join(HERE, "policies");
const RULE_KINDS = new Set(["guard", "order", "param"]);
const LEVELS = new Set(["basic", "deck", "matchup"]);

export function canonicalJson(v) {
  const canon = (x) => {
    if (Array.isArray(x)) return x.map(canon);
    if (x && typeof x === "object") { const o = {}; for (const k of Object.keys(x).sort()) o[k] = canon(x[k]); return o; }
    return x;
  };
  return JSON.stringify(canon(v));
}

function readPolicyFile(id) {
  const file = path.join(POLICY_DIR, id + ".json");
  if (!fs.existsSync(file)) throw new Error(`方針が見つからない: ${id}（tools/selfplay/policies/ を確認）`);
  const text = fs.readFileSync(file, "utf8");
  return { data: JSON.parse(text), fileHash: sha256(text), file };
}

/** id から extends をたどり、根（baseline）から順の方針ファイルの列を返す */
export function loadPolicyChain(id) {
  const chain = [];
  const seen = new Set();
  let cur = id;
  while (cur) {
    if (seen.has(cur)) throw new Error("方針の extends が循環している: " + [...seen, cur].join(" → "));
    seen.add(cur);
    const f = readPolicyFile(cur);
    if (f.data.id !== cur) throw new Error(`方針ファイルの id がファイル名と違う: ${f.file}`);
    chain.unshift(f);
    cur = f.data.extends || null;
    if (cur === null && f.data.id !== "baseline") throw new Error(`方針 ${f.data.id} の継承の根が baseline でない（extends を書く）`);
  }
  return chain;
}

function setPath(obj, target, value, ruleId) {
  const keys = target.split(".");
  if (!(keys[0] in obj)) throw new Error(`規則 ${ruleId}: 既定の方針に無い項目 ${keys[0]}`);
  let o = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    if (o[keys[i]] == null || typeof o[keys[i]] !== "object") o[keys[i]] = {};
    o = o[keys[i]];
  }
  o[keys[keys.length - 1]] = value;
}

function validateRule(r, file) {
  const where = `${file} の規則 ${r && r.id}`;
  if (!r || typeof r.id !== "string") throw new Error(`${file}: 規則に id が無い`);
  if (!RULE_KINDS.has(r.kind)) throw new Error(`${where}: kind は guard / order / param のどれか`);
  if (!r.source) throw new Error(`${where}: source（出典ID）が無い`);
  if (r.level && !LEVELS.has(r.level)) throw new Error(`${where}: level は basic / deck / matchup のどれか`);
  if (r.kind === "guard") {
    if (r.target === "attackGate") { if (!r.value || !("condition" in r.value)) throw new Error(`${where}: attackGate には value.condition が要る`); }
    else if (!r.forbid || typeof r.forbid.type !== "string") throw new Error(`${where}: guard には forbid.type が要る（または target: "attackGate"）`);
  } else if (typeof r.target !== "string") throw new Error(`${where}: target が無い`);
}

/**
 * 方針を解決する。baseline: エンジンの CPU_POLICY_BASELINE（素のオブジェクト）。
 * ctx: { deck, vsDeck }（scope の照合に使う）
 */
export function resolvePolicy(id, baseline, ctx = {}) {
  const chain = loadPolicyChain(id);
  const resolved = JSON.parse(JSON.stringify(baseline));
  const rulesApplied = [];
  // デッキ別の既定（ctx.deckDefault: エンジンの CPU_DECK_DEFAULTS のうち、このデッキに一致した項目）。
  // 既定の次、方針ファイルの規則の前に重ねる。方針ファイルの規則で上書きできる
  if (ctx.deckDefault) {
    for (const r of ctx.deckDefault.rules || []) { setPath(resolved, r.target, JSON.parse(JSON.stringify(r.value)), r.id); rulesApplied.push(`${ctx.deckDefault.id}:${r.id}`); }
  }
  for (const f of chain) {
    const sc = f.data.scope || {};
    if (sc.deck && ctx.deck && sc.deck !== ctx.deck) throw new Error(`方針 ${f.data.id} はデッキ ${sc.deck} 用だが、${ctx.deck} に指定された`);
    if (sc.vsDeck && ctx.vsDeck && sc.vsDeck !== ctx.vsDeck) throw new Error(`方針 ${f.data.id} は相手 ${sc.vsDeck} 用だが、相手は ${ctx.vsDeck}`);
    for (const r of f.data.rules || []) {
      validateRule(r, path.basename(f.file));
      if (r.kind === "guard" && r.target !== "attackGate") {
        resolved.guards.push({ id: r.id, source: r.source, forbid: r.forbid, condition: r.condition ?? null });
      } else if (r.kind === "guard") {
        resolved.attackGate = { id: r.id, source: r.source, condition: r.value.condition };
      } else {
        setPath(resolved, r.target, r.value, r.id);
      }
      rulesApplied.push(r.id);
    }
  }
  resolved.id = id;
  return {
    id,
    resolved,
    resolvedHash: sha256(canonicalJson(resolved)),
    rulesApplied,
    files: chain.map((f) => ({ id: f.data.id, fileHash: f.fileHash })),
  };
}
