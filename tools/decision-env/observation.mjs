import crypto from "node:crypto";
export * from "./observation-core.mjs";

function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v).sort()) if (v[k] !== undefined) o[k] = canon(v[k]); return o; }
  return v;
}
export function hashOf(v) { return crypto.createHash("sha256").update(JSON.stringify(canon(v))).digest("hex"); }
