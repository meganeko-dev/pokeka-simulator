// ============================================================
// カードマスタ投入用 SQL の生成スクリプト（第3層）
// 使い方: node card-db/src/generate-catalog-sql.mjs [seedPath] [outputPath]
//   既定: seedPath  = card-db/seed/decks-3-seed.json
//         outputPath = supabase/catalog-seed-v1.sql
// 処理内容:
//   1. seed を読み、試作バリデータ（validateCardSeedFile）を通す。
//      検証を通過した分だけを投入対象とする（1件でもエラーがあれば生成しない）。
//   2. 収録版（printings）は seed の verificationSources に set / localId が
//      ある分だけ作る。無い定義は printing_id = null の対応表行で投入する。
//   3. fingerprint / content_hash / catalog_hash は、正規化JSON
//      （キー順を再帰的にソートした JSON 文字列）に対する SHA-256 で計算する。
//      設計書 2.3 の定義どおり、catalog_hash はリリース対応表全件の
//      マニフェストに対するハッシュとする。
//   4. リリースは status='draft' / is_current=false で1件だけ作る。
//      公開は SQL 側の publish_catalog_release() で別途行う。
// ============================================================

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateCardSeedFile } from "./validator.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..", "..");
const seedPath = resolve(process.argv[2] ?? resolve(projectRoot, "card-db/seed/decks-3-seed.json"));
const outputPath = resolve(process.argv[3] ?? resolve(projectRoot, "supabase/catalog-seed-v1.sql"));

export const RELEASE_ID = "2026.12.1";

// ---------- 正規化とハッシュ ----------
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

// ---------- SQL リテラル ----------
function sqlStr(value) {
  if (value === null || value === undefined) return "null";
  return `'${String(value).replaceAll("'", "''")}'`;
}

function sqlInt(value) {
  if (value === null || value === undefined) return "null";
  if (!Number.isInteger(value)) throw new Error(`integer でない値: ${value}`);
  return String(value);
}

function sqlBool(value) {
  return value ? "true" : "false";
}

function sqlJson(value) {
  if (value === null || value === undefined) return "null";
  return `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;
}

function sqlTextArray(values) {
  if (!Array.isArray(values) || values.length === 0) return "'{}'::text[]";
  return `array[${values.map(sqlStr).join(", ")}]::text[]`;
}

// ---------- seed の読み込みと検証 ----------
const seed = JSON.parse(readFileSync(seedPath, "utf8"));
const validation = validateCardSeedFile(seed);
if (!validation.ok) {
  console.error("seed の検証に失敗したため、投入SQLを生成しません:");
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

// ---------- ハッシュ計算 ----------
// fingerprint: 設計書 3.3 の項目（性能値＋判定属性＋行動の意味内容）を正規化したハッシュ
function fingerprintOf(def, defActions) {
  return sha256Hex(canonicalJson({
    name: def.name,
    category: def.category,
    subCategory: def.subCategory ?? null,
    stage: def.stage ?? null,
    hp: def.hp ?? null,
    types: def.types ?? [],
    evolvesFrom: def.evolvesFrom ?? null,
    retreatCost: def.retreatCost ?? null,
    prizeValue: def.prizeValue ?? null,
    weakness: def.weakness ?? null,
    resistance: def.resistance ?? null,
    isPokemonEx: !!def.isPokemonEx,
    isBasicPokemon: !!def.isBasicPokemon,
    isAceSpec: !!def.isAceSpec,
    deckLimit: def.deckLimit ?? null,
    actions: defActions.map((a) => ({
      id: a.id,
      kind: a.kind,
      name: a.name ?? null,
      trigger: a.trigger ?? null,
      usageLimit: a.usageLimit ?? null,
      declaration: a.declaration ?? null,
      costs: a.costs ?? null,
      damage: a.damage ?? null,
      effectProgram: a.effectProgram ?? null,
      continuousEffects: a.continuousEffects ?? null,
      endsTurn: !!a.endsTurn,
    })),
  }));
}

// content_hash: 定義リビジョン本体＋行動リビジョン群（出典管理フィールドを除く）を正規化したハッシュ
function contentHashOf(def, defActions) {
  const { fieldStatus, verificationSources, sourceNote, ...defBody } = def;
  return sha256Hex(canonicalJson({ definition: defBody, actions: defActions }));
}

// ---------- 収録版（printings）の抽出 ----------
// verificationSources の set / localId から printing を作る。同一 printing を
// 複数の出典（公式DB / TCGdex 等）が指す場合は1件に統合する。
const printings = new Map(); // printingId -> { id, setCode, collectorNumber, definitionId }
const printingByDefinition = new Map(); // definitionId -> printingId
for (const def of definitions) {
  for (const source of def.verificationSources ?? []) {
    if (!source?.set || !source?.localId) continue;
    const printingId = `${source.set}-${source.localId}`;
    const existing = printings.get(printingId);
    if (existing && existing.definitionId !== def.definitionId) {
      throw new Error(`printing ${printingId} が複数の定義を指しています: ${existing.definitionId} / ${def.definitionId}`);
    }
    printings.set(printingId, {
      id: printingId,
      setCode: source.set,
      collectorNumber: source.localId,
      definitionId: def.definitionId,
      regulationMark: source.regulationMark ?? existing?.regulationMark ?? null,
    });
    printingByDefinition.set(def.definitionId, printingId);
  }
}

// ---------- リリース対応表と catalog_hash ----------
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

// ---------- SQL の生成 ----------
const lines = [];
lines.push("-- ============================================================");
lines.push("-- ポケカ 1人回しシミュレーター: カードマスタ投入データ v1（第3層）");
lines.push(`-- 生成元: card-db/src/generate-catalog-sql.mjs（seed: ${seed.seedId}）`);
lines.push("-- 使い方: card-master-schema.sql を実行した後に、このファイル全体を");
lines.push("--         SQL Editor に貼り付けて Run してください（再実行しても安全な冪等構成）。");
lines.push(`-- リリース: ${RELEASE_ID}（status='draft' のまま投入します。公開は`);
lines.push("--         select public.publish_catalog_release('" + RELEASE_ID + "'); を別途実行してください）");
lines.push(`-- catalog_hash: ${catalogHash}`);
lines.push(`-- 件数: printings ${printings.size} / definitions ${definitions.length} / definition_revisions ${definitions.length} / action_revisions ${actions.length} / release_items ${releaseItems.length}`);
lines.push("-- ============================================================");
lines.push("");
lines.push("begin;");
lines.push("");

// 収録版
lines.push("-- ---------- card_printings ----------");
for (const p of [...printings.values()].sort((a, b) => a.id.localeCompare(b.id))) {
  lines.push(
    "insert into public.card_printings (id, set_code, collector_number, regulation_mark) values " +
    `(${sqlStr(p.id)}, ${sqlStr(p.setCode)}, ${sqlStr(p.collectorNumber)}, ${p.regulationMark ? sqlStr(p.regulationMark) : "null"}) on conflict (id) do nothing;`,
  );
}
lines.push("");

// 論理ID
lines.push("-- ---------- card_definitions ----------");
for (const def of definitions) {
  lines.push(`insert into public.card_definitions (id) values (${sqlStr(def.definitionId)}) on conflict (id) do nothing;`);
}
lines.push("");

// 性能定義リビジョン
lines.push("-- ---------- card_definition_revisions ----------");
for (const def of definitions) {
  const defActions = actionsByDefinition.get(def.definitionId) ?? [];
  lines.push(
    "insert into public.card_definition_revisions (" +
    "definition_id, revision, name, category, sub_category, stage, hp, types, evolves_from, " +
    "retreat_cost, prize_value, weakness, resistance, is_pokemon_ex, is_basic_pokemon, is_ace_spec, " +
    "deck_limit, fingerprint, implementation_status, source_note, content_hash, field_status, verification_sources" +
    ") values (" +
    [
      sqlStr(def.definitionId),
      sqlInt(def.revision),
      sqlStr(def.name),
      sqlStr(def.category),
      sqlStr(def.subCategory ?? null),
      sqlStr(def.stage ?? null),
      sqlInt(def.hp ?? null),
      sqlTextArray(def.types ?? []),
      sqlStr(def.evolvesFrom ?? null),
      sqlInt(def.retreatCost ?? null),
      sqlInt(def.prizeValue ?? null),
      sqlJson(def.weakness ?? null),
      sqlJson(def.resistance ?? null),
      sqlBool(def.isPokemonEx),
      sqlBool(def.isBasicPokemon),
      sqlBool(def.isAceSpec),
      sqlInt(def.deckLimit ?? null),
      sqlStr(fingerprintOf(def, defActions)),
      sqlStr(def.implementationStatus),
      sqlStr(def.sourceNote ?? null),
      sqlStr(contentHashOf(def, defActions)),
      sqlJson(def.fieldStatus ?? null),
      sqlJson(def.verificationSources ?? null),
    ].join(", ") +
    ") on conflict (definition_id, revision) do nothing;",
  );
}
lines.push("");

// 行動リビジョン
lines.push("-- ---------- card_action_revisions ----------");
for (const a of actions) {
  lines.push(
    "insert into public.card_action_revisions (" +
    "id, revision, definition_id, kind, name, official_text, trigger, usage_limit, declaration, " +
    "costs, damage, effect_program, continuous_effects, custom_handler, custom_handler_version, " +
    "ends_turn, sort_order, effect_status, source_note" +
    ") values (" +
    [
      sqlStr(a.id),
      sqlInt(a.revision),
      sqlStr(a.definitionId),
      sqlStr(a.kind),
      sqlStr(a.name ?? null),
      sqlStr(a.officialText ?? null),
      sqlJson(a.trigger ?? null),
      sqlJson(a.usageLimit ?? null),
      sqlJson(a.declaration ?? null),
      sqlJson(a.costs ?? null),
      sqlJson(a.damage ?? null),
      sqlJson(a.effectProgram ?? null),
      sqlJson(a.continuousEffects ?? null),
      sqlStr(a.customHandler ?? null),
      sqlStr(a.customHandlerVersion ?? null),
      sqlBool(a.endsTurn),
      sqlInt(a.sortOrder ?? null),
      sqlStr(a.effectStatus ?? null),
      sqlStr(a.sourceNote ?? null),
    ].join(", ") +
    ") on conflict (id, revision) do nothing;",
  );
}
lines.push("");

// リリース（ドラフト）
lines.push("-- ---------- card_catalog_releases ----------");
lines.push(
  "insert into public.card_catalog_releases (id, catalog_hash, definition_count, status, is_current, note) values (" +
  `${sqlStr(RELEASE_ID)}, ${sqlStr(catalogHash)}, ${definitions.length}, 'draft', false, ` +
  sqlStr(`3デッキ61種＋進化連鎖2種（ヤヤコマ／ヒノヤコマ、課題9で追加）seed（${seed.seedId}）の初回投入。公開は publish_catalog_release() で別途行う`) +
  ") on conflict (id) do nothing;",
);
lines.push("");

// リリース対応表（再実行で重複しないよう not exists ガード付き）
lines.push("-- ---------- card_catalog_release_items ----------");
for (const item of releaseItems) {
  const printingLiteral = item.printing_id === null ? "null" : sqlStr(item.printing_id);
  lines.push(
    "insert into public.card_catalog_release_items (release_id, printing_id, definition_id, definition_revision, action_revisions) " +
    `select ${sqlStr(item.release_id)}, ${printingLiteral}, ${sqlStr(item.definition_id)}, ${item.definition_revision}, ${sqlJson(item.action_revisions)} ` +
    "where not exists (select 1 from public.card_catalog_release_items i " +
    `where i.release_id = ${sqlStr(item.release_id)} and i.definition_id = ${sqlStr(item.definition_id)} ` +
    `and coalesce(i.printing_id, '') = coalesce(${printingLiteral}, ''));`,
  );
}
lines.push("");
lines.push("commit;");
lines.push("");

writeFileSync(outputPath, lines.join("\n"), "utf8");
console.log(`生成完了: ${outputPath}`);
console.log(`  release_id     : ${RELEASE_ID} (draft)`);
console.log(`  catalog_hash   : ${catalogHash}`);
console.log(`  printings      : ${printings.size}`);
console.log(`  definitions    : ${definitions.length}`);
console.log(`  actions        : ${actions.length}`);
console.log(`  release_items  : ${releaseItems.length}（うち printing_id あり ${releaseItems.filter((i) => i.printing_id !== null).length} / なし ${releaseItems.filter((i) => i.printing_id === null).length}）`);
