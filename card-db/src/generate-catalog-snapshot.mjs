// ============================================================
// カタログスナップショット生成スクリプト（第3層・残課題5「第2層エンジンとの接続」）
// 使い方: node card-db/src/generate-catalog-snapshot.mjs [seedPath] [outputPath]
//   既定: seedPath  = card-db/seed/decks-3-seed.json
//         outputPath = js/catalog-snapshot.js
// 処理内容:
//   1. seed を読み、試作バリデータ（validateCardSeedFile）を通す。
//      検証を通過した分だけを埋め込む（1件でもエラーがあれば生成しない）。
//   2. Supabase の release は未公開（ドラフト）のため、接続の入力は
//      「release 2026.12.1 のスナップショットとして seed を埋め込む」形を正とする。
//      catalog_hash は generate-catalog-sql.mjs と同一の正規化
//      （キー順ソート済みJSON＋SHA-256）と同一の対応表マニフェストで計算し、
//      投入SQL側の catalog_hash と一致することを保証する。
//   3. 出力は決定的（タイムスタンプを含まない）。再生成でバイト単位に一致する。
// ============================================================

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { identityName, validateCardSeedFile } from "./validator.mjs";
import { computeContentHash } from "./content-hash.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..", "..");
const seedPath = resolve(process.argv[2] ?? resolve(projectRoot, "card-db/seed/decks-3-seed.json"));
const outputPath = resolve(process.argv[3] ?? resolve(projectRoot, "js/catalog-snapshot.js"));

export const RELEASE_ID = "2026.12.1";

// ---------- 正規化とハッシュ（generate-catalog-sql.mjs と同一方式） ----------
export function canonicalize(value) {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const v = canonicalize(value[key]);
      if (v !== undefined) out[key] = v;
    }
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

export function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// ---------- seed の読み込みと検証 ----------
const seed = JSON.parse(readFileSync(seedPath, "utf8"));
const validation = validateCardSeedFile(seed);
if (!validation.ok) {
  console.error("seed の検証に失敗したため、スナップショットを生成しません:");
  for (const e of validation.errors) console.error(`  - ${e.path ?? ""} ${e.message ?? e}`);
  process.exit(1);
}

const definitions = [...seed.definitions].sort((a, b) => a.definitionId.localeCompare(b.definitionId));
const actions = [...seed.actions].sort((a, b) => a.id.localeCompare(b.id));
const actionsByDefinition = new Map();
for (const action of actions) {
  if (!actionsByDefinition.has(action.definitionId)) actionsByDefinition.set(action.definitionId, []);
  actionsByDefinition.get(action.definitionId).push(action);
}

// ---------- 収録版（printings）の抽出（generate-catalog-sql.mjs と同一規則） ----------
const printings = new Map();
const printingByDefinition = new Map();
for (const def of definitions) {
  for (const source of def.verificationSources ?? []) {
    if (!source?.set || !source?.localId) continue;
    const printingId = `${source.set}-${source.localId}`;
    const existing = printings.get(printingId);
    if (existing && existing.definitionId !== def.definitionId) {
      throw new Error(`printing ${printingId} が複数の定義を指しています: ${existing.definitionId} / ${def.definitionId}`);
    }
    printings.set(printingId, { id: printingId, setCode: source.set, collectorNumber: source.localId, definitionId: def.definitionId, regulationMark: source.regulationMark ?? existing?.regulationMark ?? null });
    printingByDefinition.set(def.definitionId, printingId);
  }
}

// ---------- catalog_hash（リリース対応表マニフェスト。SQL生成と同一） ----------
const releaseItems = definitions.map((def) => {
  const defActions = actionsByDefinition.get(def.definitionId) ?? [];
  return {
    release_id: RELEASE_ID,
    printing_id: printingByDefinition.get(def.definitionId) ?? null,
    definition_id: def.definitionId,
    definition_revision: def.revision,
    action_revisions: defActions.map((a) => ({ action_id: a.id, revision: a.revision })),
  };
});
const catalogHash = sha256Hex(canonicalJson(
  [...releaseItems].sort((a, b) =>
    `${a.printing_id ?? ""}${a.definition_id}`.localeCompare(`${b.printing_id ?? ""}${b.definition_id}`)),
));

// ---------- カード中身のハッシュ（宣言内容の特定用。catalog_hash とは別） ----------
const contentHash = computeContentHash({ definitions, actions });

// 同じ名前で中身が違うカード（variant あり）は、アプリの中で見分ける名前（識別名）を name に、公式の名前を officialName に入れる。
// アプリはカードを name で引くため、識別名が重ならなければ互いに上書きしない（docs/same-name-cards-plan-2026-12-18.md）。
const snapshotDefinitions = definitions.map((def) => (def.variant ? { ...def, name: identityName(def), officialName: def.name } : def));

// ---------- スナップショット本体 ----------
const snapshot = {
  releaseId: RELEASE_ID,
  releaseStatus: "draft-snapshot", // Supabase 側 release は未公開。seed を release のスナップショットとして埋め込む
  catalogHash,
  contentHash,
  seedId: seed.seedId,
  schemaVersion: seed.schemaVersion,
  printings: Object.fromEntries(definitions.map((def) => [def.definitionId, printingByDefinition.get(def.definitionId) ?? null])),
  definitions: snapshotDefinitions,
  actions,
};

const out = [
  "// ============================================================",
  "// カードカタログ スナップショット（自動生成：編集禁止）",
  "// 生成元: card-db/src/generate-catalog-snapshot.mjs",
  `// release: ${RELEASE_ID}（Supabase 側はドラフト未公開のため、seed を release のスナップショットとして埋め込む）`,
  `// catalog_hash: ${catalogHash}`,
  `// content_hash: ${contentHash}`,
  `// seed: ${seed.seedId} / definitions ${definitions.length} / actions ${actions.length} / printings ${printings.size}`,
  "// ============================================================",
  `window.CATALOG_SNAPSHOT = ${JSON.stringify(snapshot)};`,
  "",
].join("\n");

writeFileSync(outputPath, out, "utf8");
console.log(`生成完了: ${outputPath}`);
console.log(`  release_id     : ${RELEASE_ID} (draft-snapshot)`);
console.log(`  catalog_hash   : ${catalogHash}`);
console.log(`  content_hash   : ${contentHash}`);
console.log(`  definitions    : ${definitions.length}`);
console.log(`  actions        : ${actions.length}`);
console.log(`  printings      : ${printings.size}`);
