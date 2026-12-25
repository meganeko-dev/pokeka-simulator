// 本番用として使う効果AST／seed検証器。
//
// 設計書 v1.2.3 の 4.6（ASTの検証）と、レビュー指摘を実装する:
// - 選択を伴うステップは selectionRequirement と skipIfNoCandidates の明示が必須。
//   searchDeck にも既定値は設けず、明示がなければ拒否する。
// - TargetSpec は selection の明示が必須。
// - trigger は type と解決窓の対応表にない組み合わせを拒否する
//   （on_prize_taken + afterPrizeTaken を含む）。
//
// すべての validate* は { ok, errors } を返す。errors は
// { path, code, message } の配列で、path は入力オブジェクト内の位置を示す。

export const SUPPORTED_SCHEMA_VERSION = 1;

export const ALLOWED_OPS = new Set([
  // 選択
  "chooseCards",
  "choosePokemon",
  "chooseTarget",
  "chooseOption",
  "chooseNumber",
  // ドロー・山札
  "draw",
  "searchDeck",
  "lookAtDeck",
  "shuffleDeck",
  // 移動
  "moveCards",
  "discard",
  "returnToHand",
  "attachEnergy",
  "moveEnergy",
  "switchActive",
  "swapWithDeckCard",
  // 公開
  "revealCards",
  // ダメージ
  "damage",
  "placeDamageCounters",
  "heal",
  // 状態
  "applyCondition",
  "removeCondition",
  "preventCondition",
  // 乱数
  "coinFlip",
  // 変更
  "addModifier",
  "removeModifier",
  // その他
  "takePrizes",
  "setFlag",
  "clearFlag",
  // 制御ステップ
  "optional",
  "if",
  "repeat",
  "forEach",
  "branch",
  "doAll",
  // 山札を上から count 枚トラッシュする（2026-12-16 第3弾 3a。例：ほりくずす）。
  "discardDeckTop",
  // ポケモンをきぜつさせる（2026-12-16 第3弾 3c。例：カースドボム）。
  "knockOut",
  // 山札から選んだカードを、効果の発生源のポケモンにのせて進化させる（2026-12-20。例：イシズマイ「かくせい」）。
  "evolveSource",
]);

// 選択待ち（pendingSelection）を発生させ得る op。
// これらは selectionRequirement / skipIfNoCandidates の明示が必須。
export const SELECTION_OPS = new Set([
  "chooseCards",
  "choosePokemon",
  "chooseTarget",
  "chooseOption",
  "chooseNumber",
  "searchDeck",
  "lookAtDeck",
]);

export const SELECTION_REQUIREMENTS = new Set([
  "mandatoryIfCandidates",
  "optional",
  "mandatoryExact",
]);

export const TARGET_SELECTIONS = new Set(["auto", "byActor", "byOpponent", "random"]);
export const TARGET_OWNERS = new Set(["self", "opponent", "either", "both"]);

// 特殊状態の語彙（applyCondition の condition、フィルタの hasCondition、
// 継続効果 checkupDamageCounters の value.condition で共通に使う）。
export const SPECIAL_CONDITIONS = new Set(["poisoned", "burned", "asleep", "paralyzed", "confused"]);
export const ZONES = new Set([
  "hand",
  "deck",
  "discard",
  "active",
  "bench",
  "field",
  "prizes",
  "attached",
]);

const FILTER_KEYS = new Set([
  "category",
  "subCategory",
  "types",
  "stage",
  "isPokemonEx",
  "isPokemonV", // 2026-12-17 追加。カード定義の isPokemonV: true（例: スグリ「ポケモンex・V」）
  "isBasicPokemon",
  "isTerastal",
  "hasCondition",
  "name",
  "nameIncludes",
  "evolvesFrom",
  "evolvesFromSource", // 2026-12-20 追加。効果の発生源のポケモンから進化するカード（例: イシズマイ「かくせい」）
  "hasDamage",
  "notSelf",
  "excludeSourceCard",
  "hpAtMost",
  "hasAbility",
  "isMegaEvolutionEx",
  "isRuleBox",
  "minAttachedEnergy",
  "and",
  "or",
  "not",
]);
const FILTER_CATEGORIES = new Set(["pokemon", "trainer", "energy"]);

const CONDITION_KINDS = new Set([
  "zoneIs",
  "exists",
  "countAtLeast",
  "countEquals",
  "countCompare",
  "abilityUsedThisTurn",
  // 前の相手の番に、owner 側のポケモンがきぜつしたか（v1.2.11で追加。
  // 例：アンフェアスタンプの使用条件、きぜつでダメージが増えるワザ）。
  "pokemonKoedOnOpponentPrevTurn",
  "hasCardInZone",
  // この番に、手札から filter に合うサポートを使ったか（2026-12-16 第2弾 2c。例：ロケット団のファクトリー）。
  "supporterPlayedThisTurn",
  "attachedEnergy",
  "coinHeads",
  "variableAtLeast",
  // owner 側のサイドの残り枚数が value 枚以下か（2026-12-12 追加。例：メレシー「カウンタージュエル」）。
  "prizesRemainingAtMost",
  // owner 側のベンチの空き（実効上限 − ベンチの数）が value 以上か（2026-12-13 追加。例：なかよしポフィン）。
  "benchSpaceAtLeast",
  "and",
  "or",
  "not",
]);

// 2つの対象の件数を比べる条件（countCompare）の比較演算子。
export const COUNT_COMPARISONS = new Set(["gt", "gte", "lt", "lte", "eq"]);

const COST_KINDS = new Set([
  "energy",
  "discardCards",
  "discardEnergy",
  "placeDamageCountersOnSelf",
  "revealCards",
]);

export const USAGE_PERIODS = new Set(["turn", "game", "whileInPlay"]);
export const USAGE_SCOPES = new Set(["abilityName", "sourceInstance", "player", "cardName"]);

// trigger.type ごとに許可する解決窓。null は「window を持たない」ことを表す。
export const TRIGGER_WINDOWS = {
  activated: null,
  attack: null,
  continuous: null,
  played_from_hand: new Set(["immediate"]),
  on_play: new Set(["immediate"]),
  on_evolve: new Set(["immediate"]),
  turn_start: new Set(["phaseWindow"]),
  turn_end: new Set(["phaseWindow"]),
  pokemon_checkup: new Set(["phaseWindow"]),
  on_damaged: new Set(["afterAttackEffectsBeforeKnockOutCheck"]),
  on_knocked_out: new Set(["onKnockOutBeforeTrash"]),
  on_prize_taken: new Set(["afterPrizeTaken"]),
  // バトル場からベンチにもどったとき（v1.2.8で追加。例: マイティチェンジ）。
  on_return_to_bench: new Set(["immediate"]),
  // 特殊エネルギー（第3弾 3b）: 手札からつけたとき、つけているポケモンのワザの効果でトラッシュされたとき。
  on_attach: new Set(["immediate"]),
  on_discarded_by_attack: new Set(["afterAttack"]),
};

const MAX_NESTING_DEPTH = 5;
const BIND_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;
const VARIABLE_REF_PATTERN = /\$([A-Za-z][A-Za-z0-9_]*)/g;

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function makeResult(errors) {
  return { ok: errors.length === 0, errors };
}

function addError(errors, path, code, message) {
  errors.push({ path, code, message });
}

// 盤面から数える count（第2弾 2a。docs/engine-extension-2-design-2026-12-16.md）。エンジンの catalogCount と同じ種類。
// side は self / opponent / both、on は source（発生源）/ defender（相手のバトルポケモン）/ target（効果を受けている1匹）。
export const BOARD_COUNT_KINDS = new Set([
  "prizesTaken", "cardsInZone", "pokemonInZone", "damageCounters", "attachedEnergy", "attachedEnergyOnActive", "retreatCost",
]);
export const COUNT_KINDS = new Set(["fixed", "upTo", "all", "any", "variable", "perCount", "excess", ...BOARD_COUNT_KINDS]);

function validateBoardCount(count, path, errors) {
  const onAllowed = { damageCounters: ["source", "defender", "target"], attachedEnergy: ["source", "defender"], retreatCost: ["source", "defender"] }[count.kind];
  if (count.on !== undefined) {
    if (!onAllowed || !onAllowed.includes(count.on)) {
      addError(errors, `${path}.on`, "count-on", `${count.kind} の on は ${(onAllowed || ["なし"]).join(" / ")} のいずれかでなければならない（実際: ${String(count.on)}）`);
    }
    for (const key of ["side", "zone", "filter"]) {
      if (count[key] !== undefined) addError(errors, `${path}.${key}`, "count-on", `on と ${key} は同時に使えない`);
    }
  } else {
    if (count.kind === "retreatCost") addError(errors, `${path}.on`, "count-on", "retreatCost には on が必須");
    if (!["self", "opponent", "both"].includes(count.side)) {
      addError(errors, `${path}.side`, "damage-count-side", `count.side は self / opponent / both のいずれかでなければならない（実際: ${String(count.side)}）`);
    }
    if (["pokemonInZone", "damageCounters", "attachedEnergy"].includes(count.kind) && !["field", "bench", "active"].includes(count.zone)) {
      addError(errors, `${path}.zone`, "damage-count-zone", `${count.kind} の zone は field / bench / active のいずれかでなければならない（実際: ${String(count.zone)}）`);
    }
  }
  if (count.kind === "cardsInZone") {
    if (!["hand", "discard"].includes(count.zone)) addError(errors, `${path}.zone`, "damage-count-zone", `cardsInZone の zone は hand / discard のいずれかでなければならない（実際: ${String(count.zone)}）`);
    // 相手の手札は枚数だけが公開情報
    if (count.zone === "hand" && count.side !== "self" && count.filter !== undefined) addError(errors, `${path}.filter`, "count-hidden", "相手の手札の中身は数えられない");
    if (count.excludeThisCard !== undefined && typeof count.excludeThisCard !== "boolean") addError(errors, `${path}.excludeThisCard`, "count-exclude-this", "excludeThisCard は真偽値でなければならない");
  }
  if (count.types !== undefined && (count.kind !== "attachedEnergy" || !Array.isArray(count.types) || count.types.length === 0 || count.types.some((t) => typeof t !== "string"))) {
    addError(errors, `${path}.types`, "count-types", "types は attachedEnergy だけに使える、空でない文字列の配列");
  }
  if (count.filter !== undefined) errors.push(...validateFilterExpr(count.filter, `${path}.filter`).errors);
  const allowed = { prizesTaken: ["side"], cardsInZone: ["side", "zone", "filter", "excludeThisCard"], pokemonInZone: ["side", "zone", "filter"],
    damageCounters: ["on", "side", "zone", "filter"], attachedEnergy: ["on", "side", "zone", "filter", "types"], attachedEnergyOnActive: ["side"], retreatCost: ["on"] }[count.kind];
  for (const key of Object.keys(count)) {
    if (key !== "kind" && !allowed.includes(key)) addError(errors, `${path}.${key}`, "count-key", `${count.kind} の未知のキー: ${key}`);
  }
}

export function validateCountSpec(count, path = "count") {
  const errors = [];
  if (!isPlainObject(count)) {
    addError(errors, path, "count-not-object", "count はオブジェクトでなければならない");
    return makeResult(errors);
  }
  switch (count.kind) {
    case "fixed":
    case "upTo":
      if (!Number.isInteger(count.value) || count.value < 0) {
        addError(errors, `${path}.value`, "count-value", "count.value は0以上の整数でなければならない");
      }
      if (count.kind === "fixed" && count.value === 0) {
        addError(errors, `${path}.value`, "count-value", "fixed の count.value は1以上でなければならない");
      }
      break;
    case "all":
      break;
    case "any":
      // 「好きなだけ」。0枚以上何枚でも選べる（設計書 v1.2.5）。
      break;
    case "variable":
      if (typeof count.ref !== "string" || !BIND_NAME_PATTERN.test(count.ref)) {
        addError(errors, `${path}.ref`, "count-ref", "count.ref は変数名でなければならない");
      }
      break;
    case "perCount":
      // base + per × 盤面から数えた数（例: 手札の枚数×2個ぶんのダメカン）
      if (typeof count.per !== "number" || !(count.per > 0)) addError(errors, `${path}.per`, "count-per", "perCount の per は正の数でなければならない");
      if (count.base !== undefined && !(Number.isInteger(count.base) && count.base >= 0)) addError(errors, `${path}.base`, "count-base", "perCount の base は0以上の整数でなければならない");
      if (!isPlainObject(count.of) || !BOARD_COUNT_KINDS.has(count.of.kind)) {
        addError(errors, `${path}.of`, "count-of", `perCount の of は盤面から数える count（${[...BOARD_COUNT_KINDS].join(" / ")}）でなければならない`);
      } else validateBoardCount(count.of, `${path}.of`, errors);
      break;
    case "excess":
      // 盤面から数えた数が limit を超える分（0未満にはならない）。例: 手札が3枚になるようにトラッシュ（クセロシキのたくらみ）
      if (!Number.isInteger(count.limit) || count.limit < 0) addError(errors, `${path}.limit`, "count-limit", "excess の limit は0以上の整数でなければならない");
      if (!isPlainObject(count.of) || !BOARD_COUNT_KINDS.has(count.of.kind)) {
        addError(errors, `${path}.of`, "count-of", `excess の of は盤面から数える count（${[...BOARD_COUNT_KINDS].join(" / ")}）でなければならない`);
      } else validateBoardCount(count.of, `${path}.of`, errors);
      for (const key of Object.keys(count)) if (!["kind", "limit", "of"].includes(key)) addError(errors, `${path}.${key}`, "count-key", `excess の未知のキー: ${key}`);
      break;
    default:
      if (BOARD_COUNT_KINDS.has(count.kind)) validateBoardCount(count, path, errors);
      else addError(errors, `${path}.kind`, "count-kind", `未知の count.kind: ${String(count.kind)}`);
  }
  return makeResult(errors);
}

export function validateFilterExpr(filter, path = "filter") {
  const errors = [];
  if (!isPlainObject(filter)) {
    addError(errors, path, "filter-not-object", "filter はオブジェクトでなければならない");
    return makeResult(errors);
  }
  for (const key of Object.keys(filter)) {
    if (!FILTER_KEYS.has(key)) {
      addError(errors, `${path}.${key}`, "filter-key", `未知の filter キー: ${key}`);
    }
  }
  if (filter.category !== undefined && !FILTER_CATEGORIES.has(filter.category)) {
    addError(errors, `${path}.category`, "filter-category", `未知の category: ${String(filter.category)}`);
  }
  if (
    filter.types !== undefined &&
    (!Array.isArray(filter.types) || filter.types.some((t) => typeof t !== "string"))
  ) {
    addError(errors, `${path}.types`, "filter-types", "filter.types は文字列の配列でなければならない");
  }
  for (const key of ["isPokemonEx", "isPokemonV", "isBasicPokemon", "isTerastal", "hasDamage", "notSelf", "excludeSourceCard", "isMegaEvolutionEx", "isRuleBox", "evolvesFromSource"]) {
    if (filter[key] !== undefined && typeof filter[key] !== "boolean") {
      addError(errors, `${path}.${key}`, "filter-boolean", `filter.${key} は真偽値でなければならない`);
    }
  }
  // hpAtMost（2026-12-13 追加。修正依頼1）: 印刷されたHPがこの値以下のポケモンに絞る（例: なかよしポフィン「HPが70以下」）。
  if (filter.hpAtMost !== undefined && !(Number.isInteger(filter.hpAtMost) && filter.hpAtMost > 0)) {
    addError(errors, `${path}.hpAtMost`, "filter-hp-at-most", "filter.hpAtMost は正の整数でなければならない");
  }
  // 2026-12-16 第2弾 2b: hasAbility は真偽値か特性名、minAttachedEnergy はついているエネルギーの数。
  if (filter.hasAbility !== undefined && typeof filter.hasAbility !== "boolean" && !(typeof filter.hasAbility === "string" && filter.hasAbility.length > 0)) {
    addError(errors, `${path}.hasAbility`, "filter-has-ability", "filter.hasAbility は真偽値か特性名でなければならない");
  }
  if (filter.minAttachedEnergy !== undefined && !(Number.isInteger(filter.minAttachedEnergy) && filter.minAttachedEnergy > 0)) {
    addError(errors, `${path}.minAttachedEnergy`, "filter-min-attached-energy", "filter.minAttachedEnergy は正の整数でなければならない");
  }
  // evolvesFrom（2026-12-20 エンジンにつないだ）: その名前のポケモンから進化するカード。
  if (filter.evolvesFrom !== undefined && !(typeof filter.evolvesFrom === "string" && filter.evolvesFrom.length > 0 && !filter.evolvesFrom.startsWith("$"))) {
    addError(errors, `${path}.evolvesFrom`, "filter-evolves-from", "filter.evolvesFrom はポケモンの名前でなければならない（発生源から進化するカードは evolvesFromSource: true）");
  }
  // hasCondition（v1.2.7で追加）: その特殊状態になっているポケモンに絞る。
  // 特殊状態名1つ、または名前の配列（いずれか1つでもなっていれば一致）。
  if (filter.hasCondition !== undefined) {
    const values = Array.isArray(filter.hasCondition) ? filter.hasCondition : [filter.hasCondition];
    if (values.length === 0 || values.some((v) => !SPECIAL_CONDITIONS.has(v))) {
      addError(errors, `${path}.hasCondition`, "filter-has-condition", `filter.hasCondition は特殊状態名（${[...SPECIAL_CONDITIONS].join(" / ")}）か、その名前の配列でなければならない`);
    }
  }
  for (const key of ["and", "or"]) {
    if (filter[key] !== undefined) {
      if (!Array.isArray(filter[key])) {
        addError(errors, `${path}.${key}`, "filter-combinator", `filter.${key} は配列でなければならない`);
      } else {
        filter[key].forEach((item, i) => {
          errors.push(...validateFilterExpr(item, `${path}.${key}[${i}]`).errors);
        });
      }
    }
  }
  if (filter.not !== undefined) {
    errors.push(...validateFilterExpr(filter.not, `${path}.not`).errors);
  }
  return makeResult(errors);
}

// 選択の必須性まわりの共通検証。
// requirement / skip は「明示されている値」を渡すこと。undefined は欠落として拒否する。
function validateSelectionFields({ requirement, skip, min, max }, path, errors) {
  if (requirement === undefined) {
    addError(
      errors,
      `${path}.selectionRequirement`,
      "selection-requirement-missing",
      "selectionRequirement の明示が必須（既定値には頼らない）",
    );
  } else if (!SELECTION_REQUIREMENTS.has(requirement)) {
    addError(
      errors,
      `${path}.selectionRequirement`,
      "selection-requirement-value",
      `未知の selectionRequirement: ${String(requirement)}`,
    );
  }
  if (skip === undefined) {
    addError(
      errors,
      `${path}.skipIfNoCandidates`,
      "skip-if-no-candidates-missing",
      "skipIfNoCandidates の明示が必須（既定値には頼らない）",
    );
  } else if (typeof skip !== "boolean") {
    addError(errors, `${path}.skipIfNoCandidates`, "skip-if-no-candidates-value", "skipIfNoCandidates は真偽値でなければならない");
  }
  if (min !== undefined && (!Number.isInteger(min) || min < 0)) {
    addError(errors, `${path}.min`, "selection-min", "min は0以上の整数でなければならない");
  }
  if (max !== undefined && (!Number.isInteger(max) || max < 0)) {
    addError(errors, `${path}.max`, "selection-max", "max は0以上の整数でなければならない");
  }
  if (Number.isInteger(min) && Number.isInteger(max) && min > max) {
    addError(errors, path, "selection-range", "min は max 以下でなければならない");
  }
  if (requirement === "mandatoryIfCandidates" && min === 0) {
    addError(
      errors,
      `${path}.min`,
      "selection-range",
      "mandatoryIfCandidates では min は1以上（候補がいても断れる指定と混ぜない）",
    );
  }
  if (requirement === "optional" && min !== undefined && min !== 0) {
    addError(errors, `${path}.min`, "selection-range", "optional では min は0（候補があっても0件で確定できる）");
  }
  if (requirement === "mandatoryExact" && min !== undefined && max !== undefined && min !== max) {
    addError(errors, path, "selection-range", "mandatoryExact では min と max が一致しなければならない");
  }
}

export function validateTargetSpec(target, path = "target") {
  const errors = [];
  if (!isPlainObject(target)) {
    addError(errors, path, "target-not-object", "target はオブジェクトでなければならない");
    return makeResult(errors);
  }
  if (!TARGET_OWNERS.has(target.owner)) {
    addError(errors, `${path}.owner`, "target-owner", `未知の owner: ${String(target.owner)}`);
  }
  if (!ZONES.has(target.zone)) {
    addError(errors, `${path}.zone`, "target-zone", `未知の zone: ${String(target.zone)}`);
  }
  if (target.filter !== undefined) {
    errors.push(...validateFilterExpr(target.filter, `${path}.filter`).errors);
  }
  // zone: "attached" の対象を発生源自身に付いているカードへ限る指定（v1.2.5）。
  if (target.attachedTo !== undefined && target.attachedTo !== "source") {
    addError(errors, `${path}.attachedTo`, "target-attached-to", `attachedTo は "source" のみ許可する（実際: ${String(target.attachedTo)}）`);
  }
  // selection は必須。欠けたら拒否する（レビュー指摘）。
  if (target.selection === undefined) {
    addError(errors, `${path}.selection`, "target-selection-missing", "TargetSpec.selection の明示が必須");
    return makeResult(errors);
  }
  if (!TARGET_SELECTIONS.has(target.selection)) {
    addError(errors, `${path}.selection`, "target-selection-value", `未知の selection: ${String(target.selection)}`);
    return makeResult(errors);
  }
  if (target.selection !== "auto") {
    // 選択待ちを作る対象指定は、選択数と必須性の明示が必須。
    if (target.min === undefined) {
      addError(errors, `${path}.min`, "selection-min-missing", "選択を伴う TargetSpec では min の明示が必須");
    }
    if (target.max === undefined) {
      addError(errors, `${path}.max`, "selection-max-missing", "選択を伴う TargetSpec では max の明示が必須");
    }
    validateSelectionFields(
      {
        requirement: target.selectionRequirement,
        skip: target.skipIfNoCandidates,
        min: target.min,
        max: target.max,
      },
      path,
      errors,
    );
  }
  return makeResult(errors);
}

export function validateConditionExpr(condition, path = "when") {
  const errors = [];
  if (!isPlainObject(condition)) {
    addError(errors, path, "condition-not-object", "条件式はオブジェクトでなければならない");
    return makeResult(errors);
  }
  if (!CONDITION_KINDS.has(condition.kind)) {
    addError(errors, `${path}.kind`, "condition-kind", `未知の条件 kind: ${String(condition.kind)}`);
    return makeResult(errors);
  }
  switch (condition.kind) {
    case "exists":
    case "countAtLeast":
      errors.push(...validateTargetSpec(condition.target, `${path}.target`).errors);
      if (condition.kind === "countAtLeast" && (!Number.isInteger(condition.value) || condition.value < 0)) {
        addError(errors, `${path}.value`, "condition-value", "countAtLeast.value は0以上の整数でなければならない");
      }
      break;
    case "countEquals": // 数えた値がちょうど value（第3弾 3c。例：デスピリオド）
      errors.push(...validateCountSpec(condition.count, `${path}.count`).errors);
      if (!Number.isInteger(condition.value) || condition.value < 0) addError(errors, `${path}.value`, "condition-value", "countEquals.value は0以上の整数でなければならない");
      break;
    case "benchSpaceAtLeast":
      if (!Number.isInteger(condition.value) || condition.value < 1) {
        addError(errors, `${path}.value`, "condition-value", "benchSpaceAtLeast.value は1以上の整数でなければならない");
      }
      if (condition.owner != null && !["self", "opponent"].includes(condition.owner)) {
        addError(errors, `${path}.owner`, "condition-owner", "benchSpaceAtLeast.owner は self か opponent");
      }
      break;
    case "countCompare":
      // 2つの対象指定の件数を比べる（例: 自分の残りサイドが相手より多い）。
      errors.push(...validateTargetSpec(condition.left, `${path}.left`).errors);
      errors.push(...validateTargetSpec(condition.right, `${path}.right`).errors);
      if (!COUNT_COMPARISONS.has(condition.comparison)) {
        addError(errors, `${path}.comparison`, "condition-comparison", `countCompare.comparison は gt / gte / lt / lte / eq のいずれかでなければならない（実際: ${String(condition.comparison)}）`);
      }
      break;
    case "abilityUsedThisTurn":
      // この番に、名前が一致／を含む特性を使ったかどうか（例: 「おくのて」系の制限）。
      if (typeof condition.name !== "string" && typeof condition.nameIncludes !== "string") {
        addError(errors, path, "condition-ability-used", "abilityUsedThisTurn には name か nameIncludes のどちらかが必須");
      }
      break;
    case "pokemonKoedOnOpponentPrevTurn":
      // 前の相手の番に owner 側（省略時は self）のポケモンがきぜつしたか。
      // きぜつは公開情報のため、相手側を参照しても隠し情報にはならない。
      if (condition.owner !== undefined && condition.owner !== "self" && condition.owner !== "opponent") {
        addError(errors, `${path}.owner`, "condition-owner", `pokemonKoedOnOpponentPrevTurn.owner は self / opponent のいずれかでなければならない（実際: ${String(condition.owner)}）`);
      }
      // cause: "attackDamage" は「ワザのダメージで」きぜつした場合に限る（ひひいろのキバ等）。
      // 省略時は原因を問わない（アンフェアスタンプ／さかてにとる）。
      if (condition.cause !== undefined && condition.cause !== "attackDamage") {
        addError(errors, `${path}.cause`, "condition-cause", `pokemonKoedOnOpponentPrevTurn.cause は attackDamage のみ指定できる（実際: ${String(condition.cause)}）`);
      }
      // filter: きぜつしたポケモンを絞る（ロケット団のアポロ「自分の『ロケット団のポケモン』が」）
      if (condition.filter !== undefined) errors.push(...validateFilterExpr(condition.filter, `${path}.filter`).errors);
      break;
    case "prizesRemainingAtMost":
      if (condition.owner !== "self" && condition.owner !== "opponent") {
        addError(errors, `${path}.owner`, "condition-owner", `prizesRemainingAtMost.owner は self / opponent のいずれかでなければならない（実際: ${String(condition.owner)}）`);
      }
      if (!Number.isInteger(condition.value) || condition.value < 0) {
        addError(errors, `${path}.value`, "condition-value", "prizesRemainingAtMost.value は0以上の整数でなければならない");
      }
      break;
    case "supporterPlayedThisTurn":
      if (condition.filter !== undefined) errors.push(...validateFilterExpr(condition.filter, `${path}.filter`).errors);
      break;
    case "hasCardInZone":
      if (!TARGET_OWNERS.has(condition.owner)) {
        addError(errors, `${path}.owner`, "condition-owner", `未知の owner: ${String(condition.owner)}`);
      }
      if (!ZONES.has(condition.zone)) {
        addError(errors, `${path}.zone`, "condition-zone", `未知の zone: ${String(condition.zone)}`);
      }
      if (condition.filter !== undefined) {
        errors.push(...validateFilterExpr(condition.filter, `${path}.filter`).errors);
      }
      break;
    case "attachedEnergy":
      // atLeast（個数）か overAttackCost（使うワザのコストより何個以上多いか）の、どちらか一方。
      if ((condition.atLeast === undefined) === (condition.overAttackCost === undefined)) {
        addError(errors, path, "condition-value", "attachedEnergy には atLeast か overAttackCost のどちらか一方が必須");
      }
      if (condition.atLeast !== undefined && (!Number.isInteger(condition.atLeast) || condition.atLeast < 0)) {
        addError(errors, `${path}.atLeast`, "condition-value", "attachedEnergy.atLeast は0以上の整数でなければならない");
      }
      if (condition.overAttackCost !== undefined && (!Number.isInteger(condition.overAttackCost) || condition.overAttackCost < 1)) {
        addError(errors, `${path}.overAttackCost`, "condition-value", "attachedEnergy.overAttackCost は1以上の整数でなければならない");
      }
      if (condition.who !== undefined && condition.who !== "source") {
        addError(errors, `${path}.who`, "condition-who", `attachedEnergy.who は source のみ指定できる（実際: ${String(condition.who)}）`);
      }
      if (condition.overAttackCost !== undefined && condition.who !== "source") {
        addError(errors, `${path}.who`, "condition-who", "attachedEnergy.overAttackCost には who: \"source\" が必須");
      }
      if (condition.filter !== undefined) {
        errors.push(...validateFilterExpr(condition.filter, `${path}.filter`).errors);
      }
      break;
    case "coinHeads":
    case "variableAtLeast":
      if (typeof condition.ref !== "string" || !BIND_NAME_PATTERN.test(condition.ref)) {
        addError(errors, `${path}.ref`, "condition-ref", "ref は変数名でなければならない");
      }
      if (condition.kind === "variableAtLeast" && (!Number.isInteger(condition.value) || condition.value < 0)) {
        addError(errors, `${path}.value`, "condition-value", "variableAtLeast.value は0以上の整数でなければならない");
      }
      break;
    case "and":
    case "or":
      if (!Array.isArray(condition.items) || condition.items.length === 0) {
        addError(errors, `${path}.items`, "condition-items", `${condition.kind}.items は空でない配列でなければならない`);
      } else {
        condition.items.forEach((item, i) => {
          errors.push(...validateConditionExpr(item, `${path}.items[${i}]`).errors);
        });
      }
      break;
    case "not":
      errors.push(...validateConditionExpr(condition.item, `${path}.item`).errors);
      break;
    case "zoneIs":
      if (!["source", "selfActive"].includes(condition.who)) {
        addError(errors, `${path}.who`, "condition-who", `未知の who: ${String(condition.who)}`);
      }
      if (!["active", "bench", "field"].includes(condition.zone)) {
        addError(errors, `${path}.zone`, "condition-zone", `未知の zone: ${String(condition.zone)}`);
      }
      break;
  }
  return makeResult(errors);
}

export function validateUsageLimit(usageLimit, path = "usageLimit") {
  const errors = [];
  // 無制限は値全体が null。max: null のようなオブジェクト表現は禁止（設計書6.1）。
  if (usageLimit === null || usageLimit === undefined) {
    return makeResult(errors);
  }
  if (!isPlainObject(usageLimit)) {
    addError(errors, path, "usage-limit-not-object", "usageLimit はオブジェクトか null でなければならない");
    return makeResult(errors);
  }
  if (!Number.isInteger(usageLimit.max) || usageLimit.max < 1) {
    addError(errors, `${path}.max`, "usage-limit-max", "usageLimit.max は正の整数（無制限は usageLimit 自体を null にする）");
  }
  if (!USAGE_PERIODS.has(usageLimit.period)) {
    addError(errors, `${path}.period`, "usage-limit-period", `未知の period: ${String(usageLimit.period)}`);
  }
  if (!USAGE_SCOPES.has(usageLimit.scope)) {
    addError(errors, `${path}.scope`, "usage-limit-scope", `未知の scope: ${String(usageLimit.scope)}`);
  }
  for (const key of Object.keys(usageLimit)) {
    if (!["max", "period", "scope"].includes(key)) {
      addError(errors, `${path}.${key}`, "usage-limit-key", `未知の usageLimit キー: ${key}`);
    }
  }
  return makeResult(errors);
}

export function validateTrigger(trigger, path = "trigger") {
  const errors = [];
  if (!isPlainObject(trigger)) {
    addError(errors, path, "trigger-not-object", "trigger はオブジェクトでなければならない");
    return makeResult(errors);
  }
  if (!(trigger.type in TRIGGER_WINDOWS)) {
    addError(errors, `${path}.type`, "trigger-type", `未知の trigger.type: ${String(trigger.type)}`);
    return makeResult(errors);
  }
  const allowedWindows = TRIGGER_WINDOWS[trigger.type];
  if (allowedWindows === null) {
    if (trigger.window !== undefined) {
      addError(errors, `${path}.window`, "trigger-window", `${trigger.type} は window を持たない`);
    }
  } else if (trigger.window === undefined) {
    addError(errors, `${path}.window`, "trigger-window-missing", `${trigger.type} には window の明示が必須`);
  } else if (!allowedWindows.has(trigger.window)) {
    addError(
      errors,
      `${path}.window`,
      "trigger-window-combination",
      `${trigger.type} と window "${String(trigger.window)}" の組み合わせは許可されない（許可: ${[...allowedWindows].join(", ")}）`,
    );
  }
  // イベント主体が発動源と異なる効果（スタジアムの誘発効果等）では、
  // subject に対象指定を付け、主体は $eventTarget として参照する（v1.2.5）。
  // つけているポケモンの条件（「超ポケモンにつけたとき」）と場所（「バトル場で…受けたとき」）。
  if (trigger.hostFilter !== undefined) {
    if (trigger.type !== "on_attach") addError(errors, `${path}.hostFilter`, "trigger-host-filter", "trigger.hostFilter は on_attach だけに使える");
    errors.push(...validateFilterExpr(trigger.hostFilter, `${path}.hostFilter`).errors);
  }
  if (trigger.hostZone !== undefined && (trigger.type !== "on_damaged" || !["active", "bench"].includes(trigger.hostZone))) {
    addError(errors, `${path}.hostZone`, "trigger-host-zone", "trigger.hostZone は on_damaged だけに使い、active / bench のいずれかでなければならない");
  }
  if (trigger.subject !== undefined) {
    errors.push(...validateTargetSpec(trigger.subject, `${path}.subject`).errors);
  }
  return makeResult(errors);
}

export function validateCostSpec(cost, path = "cost") {
  const errors = [];
  if (!isPlainObject(cost)) {
    addError(errors, path, "cost-not-object", "cost はオブジェクトでなければならない");
    return makeResult(errors);
  }
  if (!COST_KINDS.has(cost.kind)) {
    addError(errors, `${path}.kind`, "cost-kind", `未知の cost.kind: ${String(cost.kind)}`);
    return makeResult(errors);
  }
  switch (cost.kind) {
    case "energy": {
      const energy = cost.energy;
      if (!isPlainObject(energy)) {
        addError(errors, `${path}.energy`, "cost-energy", "energy コストには energy オブジェクトが必須");
      } else {
        if (!Array.isArray(energy.types) || energy.types.some((t) => typeof t !== "string")) {
          addError(errors, `${path}.energy.types`, "cost-energy-types", "energy.types は文字列の配列でなければならない");
        }
        if (!Number.isInteger(energy.count) || energy.count < 1) {
          addError(errors, `${path}.energy.count`, "cost-energy-count", "energy.count は正の整数でなければならない");
        }
        // types はコスト1個ごとのタイプ列（無色も1要素）。count と長さが食い違うと
        // ブリッジ（types をそのままコスト列にする）と食い違い、不足分が黙って消える。
        if (Array.isArray(energy.types) && Number.isInteger(energy.count) && energy.count !== energy.types.length
          && !(energy.types.length === 1 && energy.types[0] === "any")) {
          addError(errors, `${path}.energy.count`, "cost-energy-count-types", "energy.count は energy.types の長さと一致しなければならない");
        }
      }
      break;
    }
    case "discardCards":
    case "revealCards":
      if (cost.from !== "hand") {
        addError(errors, `${path}.from`, "cost-from", `${cost.kind}.from は "hand" でなければならない`);
      }
      errors.push(...validateCountSpec(cost.count, `${path}.count`).errors);
      if (cost.filter !== undefined) {
        errors.push(...validateFilterExpr(cost.filter, `${path}.filter`).errors);
      }
      if (cost.excludeSourceCard !== undefined && typeof cost.excludeSourceCard !== "boolean") {
        addError(errors, `${path}.excludeSourceCard`, "cost-exclude-source", "excludeSourceCard は真偽値でなければならない");
      }
      break;
    case "discardEnergy":
      errors.push(...validateTargetSpec(cost.target, `${path}.target`).errors);
      errors.push(...validateCountSpec(cost.count, `${path}.count`).errors);
      if (cost.filter !== undefined) {
        errors.push(...validateFilterExpr(cost.filter, `${path}.filter`).errors);
      }
      break;
    case "placeDamageCountersOnSelf":
      if (!Number.isInteger(cost.value) || cost.value < 1) {
        addError(errors, `${path}.value`, "cost-value", "placeDamageCountersOnSelf.value は正の整数でなければならない");
      }
      break;
  }
  return makeResult(errors);
}

function collectVariableRefs(value, refs) {
  if (typeof value === "string") {
    for (const match of value.matchAll(VARIABLE_REF_PATTERN)) {
      refs.push(match[1]);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) collectVariableRefs(item, refs);
  } else if (isPlainObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      // bind 自体は束縛であって参照ではない。when の ref は別途確認する。
      // 入れ子ステップの参照は、再帰先でその時点の束縛を使って確認する。
      if (
        key === "bind" ||
        key === "steps" ||
        key === "elseSteps" ||
        key === "cases" ||
        key === "defaultSteps"
      ) continue;
      collectVariableRefs(item, refs);
    }
  }
}

function collectVariableAtLeastRefs(condition, refs) {
  if (!isPlainObject(condition)) return;
  if (condition.kind === "variableAtLeast" && typeof condition.ref === "string") {
    refs.push(condition.ref);
  }
  if (Array.isArray(condition.items)) {
    condition.items.forEach((item) => collectVariableAtLeastRefs(item, refs));
  }
  if (condition.item !== undefined) {
    collectVariableAtLeastRefs(condition.item, refs);
  }
}

function bindKindForStep(step) {
  if (step.op === "chooseNumber") return "number";
  if (step.op === "chooseOption") return "option";
  if (SELECTION_OPS.has(step.op)) return "list";
  if (step.op === "coinFlip") return "list";
  if (step.op === "forEach") return "item";
  return "value";
}

function validateStep(step, path, context, errors) {
  if (!isPlainObject(step)) {
    addError(errors, path, "step-not-object", "step はオブジェクトでなければならない");
    return;
  }
  if (typeof step.op !== "string" || !ALLOWED_OPS.has(step.op)) {
    addError(errors, `${path}.op`, "unknown-op", `未知の op: ${String(step.op)}`);
    return;
  }

  // $変数参照は、それより前に bind されていること。
  const refs = [];
  collectVariableRefs(step, refs);
  if (isPlainObject(step.when) && typeof step.when.ref === "string") {
    refs.push(step.when.ref);
  }
  if (isPlainObject(step.count) && step.count.kind === "variable" && typeof step.count.ref === "string") {
    refs.push(step.count.ref);
  }
  // damage ステップの amount.ref（数値変数名、$なし）も束縛済みであること。
  if (isPlainObject(step.amount) && step.amount.kind === "perBoundVariable" && typeof step.amount.ref === "string") {
    refs.push(step.amount.ref);
  }
  for (const ref of refs) {
    if (!context.bound.has(ref)) {
      addError(errors, path, "unbound-variable", `$${ref} は bind される前に参照されている`);
    }
  }
  // variableAtLeast は数値変数専用。選択結果リストや対象IDには使えない。
  const variableAtLeastRefs = [];
  collectVariableAtLeastRefs(step.when, variableAtLeastRefs);
  for (const ref of variableAtLeastRefs) {
    const kind = context.bound.get(ref);
    if (kind !== undefined && kind !== "number") {
      addError(
        errors,
        `${path}.when`,
        "variable-at-least-kind",
        `variableAtLeast は数値変数専用であり、${kind} 変数 $${ref} には使えない`,
      );
    }
  }
  // damage ステップの amount（v1.2.5）。perBoundVariable の ref は数値変数専用。
  if (step.op === "damage" && step.ignoreWeaknessResistance !== undefined && typeof step.ignoreWeaknessResistance !== "boolean") {
    addError(errors, `${path}.ignoreWeaknessResistance`, "damage-ignore-wr", "damage の ignoreWeaknessResistance は真偽値でなければならない");
  }
  // perTargetHits（2026-12-16 第2弾 2b）: くり返し選んだポケモンごとに「選ばれた回数×n」を1回のダメージで与える
  if (step.perTargetHits !== undefined && (step.op !== "damage" || !Number.isInteger(step.perTargetHits) || step.perTargetHits < 1 || step.amount !== undefined || typeof step.toPokemon !== "string")) {
    addError(errors, `${path}.perTargetHits`, "damage-per-target-hits", "perTargetHits は正の整数で、toPokemon を指定した damage だけに使い、amount とは併用できない");
  }
  if (step.accumulate !== undefined && (!["choosePokemon", "chooseTarget"].includes(step.op) || step.accumulate !== true || typeof step.bind !== "string")) {
    addError(errors, `${path}.accumulate`, "choose-accumulate", "accumulate は bind のある choosePokemon／chooseTarget に true で書く");
  }
  if (step.op === "damage" && step.amount !== undefined) {
    const amount = step.amount;
    if (!isPlainObject(amount)) {
      addError(errors, `${path}.amount`, "damage-amount", "damage.amount はオブジェクトでなければならない");
    } else if (!["fixed", "perBoundVariable", "perDamageCounters", "perCount"].includes(amount.kind)) {
      addError(errors, `${path}.amount.kind`, "damage-amount-kind", `未知の damage.amount.kind: ${String(amount.kind)}`);
    } else {
      if (amount.kind === "fixed" && (typeof amount.value !== "number" || !(amount.value >= 0))) {
        addError(errors, `${path}.amount.value`, "damage-amount-value", "fixed の amount.value は0以上の数でなければならない");
      }
      if (amount.kind === "perCount") {
        errors.push(...validateCountSpec(amount, `${path}.amount`).errors);
      } else if (amount.kind !== "fixed") {
        if (typeof amount.per !== "number" || !(amount.per > 0)) {
          addError(errors, `${path}.amount.per`, "damage-amount-per", `${amount.kind} の amount.per は正の数でなければならない`);
        }
      }
      if (amount.kind === "perBoundVariable") {
        if (typeof amount.ref !== "string" || !BIND_NAME_PATTERN.test(amount.ref)) {
          addError(errors, `${path}.amount.ref`, "damage-amount-ref", "perBoundVariable の amount.ref は変数名でなければならない");
        } else {
          const kind = context.bound.get(amount.ref);
          if (kind !== undefined && kind !== "number") {
            addError(
              errors,
              `${path}.amount.ref`,
              "damage-amount-ref-kind",
              `perBoundVariable は数値変数専用であり、${kind} 変数 $${amount.ref} には使えない`,
            );
          }
        }
      }
    }
  }
  // applyCondition / removeCondition の condition は特殊状態名でなければならない。
  if (step.op === "applyCondition" || step.op === "removeCondition") {
    if (!SPECIAL_CONDITIONS.has(step.condition)) {
      addError(errors, `${path}.condition`, "step-condition-name", `${step.op} の condition は特殊状態名（${[...SPECIAL_CONDITIONS].join(" / ")}）でなければならない（実際: ${String(step.condition)}）`);
    }
  }
  // addModifier は、登録する継続効果の宣言（effect）を必須とする（v1.2.5）。
  if (step.op === "addModifier") {
    if (step.effect === undefined) {
      addError(errors, `${path}.effect`, "add-modifier-effect-missing", "addModifier には effect（継続効果の宣言）が必須");
    } else {
      errors.push(...validateContinuousEffect(step.effect, `${path}.effect`).errors);
    }
  }
  // lookAtDeck の行き先指定（pick）があれば、その形を確認する（v1.2.5）。
  if (step.op === "lookAtDeck" && step.pick !== undefined) {
    if (!isPlainObject(step.pick)) {
      addError(errors, `${path}.pick`, "look-at-deck-pick", "lookAtDeck.pick はオブジェクトでなければならない");
    } else {
      if (step.pick.count !== undefined) {
        errors.push(...validateCountSpec(step.pick.count, `${path}.pick.count`).errors);
      }
      if (step.pick.to !== undefined && !ZONES.has(step.pick.to)) {
        addError(errors, `${path}.pick.to`, "look-at-deck-pick-to", `lookAtDeck.pick.to は有効なゾーンでなければならない（実際: ${String(step.pick.to)}）`);
      }
      // エンジンが選んだカードを動かせる行き先は手札だけ。ほかは bind して続く手順で動かす（第2弾 2a）
      if (ZONES.has(step.pick.to) && step.pick.to !== "hand") {
        addError(errors, `${path}.pick.to`, "look-at-deck-pick-to", "lookAtDeck.pick.to は hand だけに対応している（ほかは pick.bind で束縛する）");
      }
      if (step.pick.to === undefined && step.pick.bind === undefined) {
        addError(errors, `${path}.pick`, "look-at-deck-pick", "lookAtDeck.pick には to か bind が必須");
      }
      if (step.pick.filter !== undefined) errors.push(...validateFilterExpr(step.pick.filter, `${path}.pick.filter`).errors);
      if (step.pick.reveal !== undefined && typeof step.pick.reveal !== "boolean") {
        addError(errors, `${path}.pick.reveal`, "look-at-deck-pick", "lookAtDeck.pick.reveal は真偽値でなければならない");
      }
      // min: 「3枚まで選ぶ。0枚は選べない」（ハッサク。公式Q&A）のような下限
      if (step.pick.min !== undefined && !(Number.isInteger(step.pick.min) && step.pick.min >= 1)) {
        addError(errors, `${path}.pick.min`, "look-at-deck-pick", "lookAtDeck.pick.min は1以上の整数でなければならない");
      }
      for (const key of Object.keys(step.pick)) {
        if (!["count", "to", "filter", "reveal", "bind", "min"].includes(key)) addError(errors, `${path}.pick.${key}`, "look-at-deck-pick", `lookAtDeck.pick の未知のキー: ${key}`);
      }
      if (step.pick.bind !== undefined) {
        if (typeof step.pick.bind !== "string" || !BIND_NAME_PATTERN.test(step.pick.bind)) {
          addError(errors, `${path}.pick.bind`, "bind-name", "pick.bind は変数名でなければならない");
        } else if (context.bound.has(step.pick.bind)) {
          addError(errors, `${path}.pick.bind`, "bind-duplicate", `変数 ${step.pick.bind} が二重に bind されている`);
        } else context.bound.set(step.pick.bind, "list");
      }
    }
    if (step.remainder !== undefined && !["deckTop", "deckBottom", "shuffleIn", "shuffleToBottom", "discard"].includes(step.remainder)) {
      addError(errors, `${path}.remainder`, "look-at-deck-remainder", `lookAtDeck.remainder は deckTop / deckBottom / shuffleIn / shuffleToBottom / discard のいずれかでなければならない（実際: ${String(step.remainder)}）`);
    }
  }

  if (step.count !== undefined) {
    errors.push(...validateCountSpec(step.count, `${path}.count`).errors);
  }
  if (step.filter !== undefined) {
    errors.push(...validateFilterExpr(step.filter, `${path}.filter`).errors);
  }
  if (step.when !== undefined) {
    errors.push(...validateConditionExpr(step.when, `${path}.when`).errors);
  }
  if (step.optional !== undefined && typeof step.optional !== "boolean") {
    addError(errors, `${path}.optional`, "step-optional", "optional は真偽値でなければならない");
  }
  if (step.phase !== undefined && !["beforeDamage", "insteadOfDamage"].includes(step.phase)) {
    addError(errors, `${path}.phase`, "step-phase", `未知の phase: ${String(step.phase)}`);
  }
  if (step.target !== undefined) {
    errors.push(...validateTargetSpec(step.target, `${path}.target`).errors);
  }
  // moveCards の cards がゾーン指定オブジェクトの場合、selection: "auto" は
  // 選択待ちを作らない。selection があれば語彙だけ確認する。
  if (isPlainObject(step.cards) && step.cards.selection !== undefined) {
    if (!TARGET_SELECTIONS.has(step.cards.selection)) {
      addError(errors, `${path}.cards.selection`, "cards-selection", `未知の selection: ${String(step.cards.selection)}`);
    }
  }

  // op ごとの必須引数と選択指定。
  // draw の until: 手札がその枚数になるように引く。count とどちらか一方だけを書く。
  if (step.until !== undefined) {
    if (step.op !== "draw") addError(errors, `${path}.until`, "draw-until", "until は draw だけに使える");
    else if (isPlainObject(step.until)) {
      // 盤面から数える枚数（ミステリーガーデン「自分の場の超ポケモンの数と同じ枚数になるように」）
      if (!BOARD_COUNT_KINDS.has(step.until.kind) || step.until.on !== undefined) addError(errors, `${path}.until`, "draw-until", "draw の until のオブジェクトは、場から数える count（on は使えない）でなければならない");
      else errors.push(...validateCountSpec(step.until, `${path}.until`).errors);
      if (step.count !== undefined) addError(errors, `${path}.until`, "draw-until", "draw の count と until は同時に使えない");
    } else if (!Number.isInteger(step.until) || step.until < 1) addError(errors, `${path}.until`, "draw-until", "draw の until は正の整数でなければならない");
    else if (step.count !== undefined) addError(errors, `${path}.until`, "draw-until", "draw の count と until は同時に使えない");
  }
  if (["draw", "chooseCards", "searchDeck", "coinFlip"].includes(step.op) && step.count === undefined && !(step.op === "draw" && step.until !== undefined)) {
    addError(errors, `${path}.count`, "count-missing", `${step.op} には count が必須`);
  }
  if (SELECTION_OPS.has(step.op)) {
    const target = isPlainObject(step.target) ? step.target : undefined;
    const requirement = step.selectionRequirement ?? target?.selectionRequirement;
    const skip = step.skipIfNoCandidates ?? target?.skipIfNoCandidates;
    if (
      step.selectionRequirement !== undefined &&
      target?.selectionRequirement !== undefined &&
      step.selectionRequirement !== target.selectionRequirement
    ) {
      addError(errors, path, "selection-requirement-conflict", "step と target の selectionRequirement が食い違う");
    }
    if (
      step.skipIfNoCandidates !== undefined &&
      target?.skipIfNoCandidates !== undefined &&
      step.skipIfNoCandidates !== target.skipIfNoCandidates
    ) {
      addError(errors, path, "skip-if-no-candidates-conflict", "step と target の skipIfNoCandidates が食い違う");
    }
    // min/max は target 側にある場合だけここで整合を見る（target 側でも検証済み）。
    // step 直下に書く形式では、count から導けるため min/max 自体は任意。
    validateSelectionFields(
      {
        requirement,
        skip,
        // chooseNumber の min/max は選択件数ではなく数値の範囲。
        min: step.op === "chooseNumber" || step.op === "chooseOption" ? undefined : step.min,
        max: step.op === "chooseNumber" || step.op === "chooseOption" ? undefined : step.max,
      },
      path,
      errors,
    );

    if (step.op === "searchDeck") {
      // 山札確認を伴うサーチは候補0件でも省略しない。既定値に頼らず明示必須。
      if (skip !== undefined && skip !== false) {
        addError(
          errors,
          `${path}.skipIfNoCandidates`,
          "search-deck-skip",
          "searchDeck は skipIfNoCandidates: false でなければならない（候補0件でも山札確認を省略しない）",
        );
      }
      if (isPlainObject(step.count) && step.count.kind === "upTo" && requirement !== undefined && requirement !== "optional") {
        addError(
          errors,
          `${path}.selectionRequirement`,
          "search-deck-requirement",
          "count が upTo の searchDeck は selectionRequirement: \"optional\" でなければならない",
        );
      }
      // limitToBenchSpace（2026-12-13 追加。修正依頼1）: 選べる上限を自分のベンチの空きの数までにする
      // （山札からベンチに出すサーチ。例: なかよしポフィン）。
      if (step.limitToBenchSpace !== undefined && typeof step.limitToBenchSpace !== "boolean") {
        addError(errors, `${path}.limitToBenchSpace`, "search-deck-limit-bench", "searchDeck.limitToBenchSpace は真偽値でなければならない");
      }
      // excludeTypesOf（v1.2.9）: 先行ステップで束縛したカードIDリストへの参照。
      // そのリストのカードとタイプが重なる候補を探索候補から除外する（例: アカマツ）。
      if (step.excludeTypesOf !== undefined) {
        if (typeof step.excludeTypesOf !== "string" || !/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(step.excludeTypesOf)) {
          addError(errors, `${path}.excludeTypesOf`, "search-deck-exclude-types-of", "searchDeck.excludeTypesOf は $カードIDリスト変数でなければならない");
        } else {
          const ref = step.excludeTypesOf.slice(1);
          const kind = context.bound.get(ref);
          if (kind !== undefined && kind !== "list") {
            addError(
              errors,
              `${path}.excludeTypesOf`,
              "search-deck-exclude-types-of-kind",
              `searchDeck.excludeTypesOf はカードIDリスト変数でなければならず、${kind} 変数 $${ref} は渡せない`,
            );
          }
        }
      }
    }
    // minGroup: 「それぞれN枚まで」を分けて選ぶ手順どうしで、合わせて1枚以上にする（例: 大漁ネット）。
    if (step.minGroup !== undefined && (step.op !== "chooseCards" || typeof step.minGroup !== "string" || !step.minGroup || !isPlainObject(step.count) || step.count.kind !== "upTo")) {
      addError(errors, `${path}.minGroup`, "choose-cards-min-group", "minGroup は、count が upTo の chooseCards に付ける空でない名前でなければならない");
    }
    // attachedZone: 付着カードの選択を、ベンチポケモンについているものに限る（例: イレイザーボール）。
    if (isPlainObject(step.from) && step.from.attachedZone !== undefined
      && (step.op !== "chooseCards" || step.from.attachedZone !== "bench" || step.from.zone !== "attached" || step.from.owner !== "self" || step.from.attachedTo !== undefined)) {
      addError(errors, `${path}.from.attachedZone`, "choose-cards-attached-zone", "from.attachedZone は、chooseCards で自分のついているカードを選ぶときの \"bench\" だけを許可する（attachedTo とは併用できない）");
    }
    // chooser: 選ぶのは誰か（既定は効果の持ち主）。"opponent" は「相手は相手自身の手札を…」のように、相手が自分のカードから選ぶとき
    if (step.chooser !== undefined && (step.op !== "chooseCards" || step.chooser !== "opponent" || !isPlainObject(step.from) || step.from.owner !== "opponent")) {
      addError(errors, `${path}.chooser`, "choose-cards-chooser", "chooser は、相手のカードから選ぶ chooseCards に付ける \"opponent\" だけを許可する");
    }
    if (step.op === "chooseCards" && isPlainObject(step.count)) {
      if (step.count.kind === "upTo" && requirement !== undefined && requirement !== "optional") {
        addError(errors, `${path}.selectionRequirement`, "choose-cards-requirement", "count が upTo の chooseCards は optional でなければならない");
      }
      if (
        step.count.kind === "fixed" &&
        requirement !== undefined &&
        requirement !== "mandatoryIfCandidates" &&
        requirement !== "mandatoryExact"
      ) {
        addError(
          errors,
          `${path}.selectionRequirement`,
          "choose-cards-requirement",
          "count が fixed の chooseCards は mandatoryIfCandidates か mandatoryExact でなければならない",
        );
      }
    }
    if ((step.op === "choosePokemon" || step.op === "chooseTarget") && step.target === undefined) {
      addError(errors, `${path}.target`, "target-missing", `${step.op} には target が必須`);
    }
  }

  // moveCards の行き先（v1.2.9で deckBottom を追加し、語彙を明示した）。
  if (step.op === "moveCards" && step.to !== undefined) {
    if (!["hand", "deck", "deckTop", "deckBottom", "discard", "bench"].includes(step.to)) {
      addError(errors, `${path}.to`, "move-cards-to", `未知の moveCards.to: ${String(step.to)}`);
    }
  }

  // 単一対象を取る引数には、選択結果リストを直接渡せない。
  // forEach で取り出した個別の対象ID（item）か、対象IDそのものを渡す。
  // damage は target（TargetSpec）と toPokemon（単一対象ID）のどちらかで対象を指定する。
  if (
    ["attachEnergy", "placeDamageCounters", "heal"].includes(step.op) ||
    (step.op === "damage" && step.toPokemon !== undefined)
  ) {
    if (typeof step.toPokemon !== "string" || step.toPokemon.length === 0) {
      addError(errors, `${path}.toPokemon`, "single-target-missing", `${step.op}.toPokemon は単一の対象IDでなければならない`);
    } else if (step.toPokemon.startsWith("$")) {
      const ref = step.toPokemon.slice(1);
      const kind = context.bound.get(ref);
      // perTargetHits だけは、くり返し選んだポケモンのリストを受け取る
      if (step.perTargetHits !== undefined ? kind !== undefined && kind !== "list" : kind !== undefined && kind !== "item" && kind !== "value") {
        addError(
          errors,
          `${path}.toPokemon`,
          "single-target-kind",
          `${step.op}.toPokemon は単一の対象IDでなければならず、${kind} 変数 $${ref} は渡せない`,
        );
      }
    }
  }

  // swapWithDeckCard（v1.2.8）: pokemon は単一の対象ID、card は選択結果リストへの参照。
  if (step.op === "swapWithDeckCard") {
    if (typeof step.pokemon !== "string" || step.pokemon.length === 0) {
      addError(errors, `${path}.pokemon`, "swap-pokemon-missing", "swapWithDeckCard.pokemon は単一の対象IDでなければならない");
    } else if (step.pokemon.startsWith("$")) {
      const ref = step.pokemon.slice(1);
      const kind = context.bound.get(ref);
      if (kind !== undefined && kind !== "item" && kind !== "value") {
        addError(
          errors,
          `${path}.pokemon`,
          "swap-pokemon-kind",
          `swapWithDeckCard.pokemon は単一の対象IDでなければならず、${kind} 変数 $${ref} は渡せない`,
        );
      }
    }
    if (typeof step.card !== "string" || !/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(step.card)) {
      addError(errors, `${path}.card`, "swap-card-ref", "swapWithDeckCard.card は $カードIDリスト変数でなければならない");
    } else {
      const ref = step.card.slice(1);
      const kind = context.bound.get(ref);
      if (kind !== undefined && kind !== "list") {
        addError(
          errors,
          `${path}.card`,
          "swap-card-kind",
          `swapWithDeckCard.card はカードIDリスト変数でなければならず、${kind} 変数 $${ref} は渡せない`,
        );
      }
    }
  }

  if (step.op === "chooseNumber") {
    // 戻り値は数値。0も回答済みの値として扱う。
    if (!Number.isInteger(step.min) || !Number.isInteger(step.max) || step.min > step.max) {
      addError(errors, path, "choose-number-range", "chooseNumber には min <= max の整数範囲が必須");
    }
    if (step.selectionRequirement !== "mandatoryExact" || step.skipIfNoCandidates !== false) {
      addError(
        errors,
        path,
        "choose-number-selection",
        "chooseNumber は selectionRequirement: \"mandatoryExact\", skipIfNoCandidates: false でなければならない",
      );
    }
  }
  if (step.op === "chooseOption") {
    // 戻り値は選択肢ID（文字列）。
    if (
      !Array.isArray(step.options) ||
      step.options.length === 0 ||
      step.options.some((option) => typeof option !== "string" || option.length === 0) ||
      new Set(step.options).size !== step.options.length
    ) {
      addError(errors, `${path}.options`, "choose-option-options", "chooseOption.options は重複のない空でない文字列配列でなければならない");
    }
    // labels: 画面に出す文。requires: その選択肢を選べる条件（第3弾 3a）。どちらも options にあるIDだけを書ける。
    for (const key of ["labels", "requires"]) {
      if (step[key] === undefined) continue;
      if (!isPlainObject(step[key]) || Object.keys(step[key]).some((id) => !(step.options || []).includes(id))) {
        addError(errors, `${path}.${key}`, `choose-option-${key}`, `chooseOption.${key} は options にあるIDをキーとするオブジェクトでなければならない`);
      } else if (key === "requires") {
        for (const [id, cond] of Object.entries(step.requires)) errors.push(...validateConditionExpr(cond, `${path}.requires.${id}`).errors);
      } else if (Object.values(step.labels).some((l) => typeof l !== "string" || l.length === 0)) {
        addError(errors, `${path}.labels`, "choose-option-labels", "chooseOption.labels の値は空でない文字列でなければならない");
      }
    }
    if (step.selectionRequirement !== "mandatoryExact" || step.skipIfNoCandidates !== false) {
      addError(
        errors,
        path,
        "choose-option-selection",
        "chooseOption は selectionRequirement: \"mandatoryExact\", skipIfNoCandidates: false でなければならない",
      );
    }
  }
  if (step.op === "evolveSource") {
    if (typeof step.cards !== "string" || !/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(step.cards)) addError(errors, `${path}.cards`, "evolve-source-cards", "evolveSource.cards は束縛した変数（$名前）でなければならない");
  }
  if (step.op === "knockOut") {
    const t = step.target;
    if ((step.toPokemon === undefined) === (t === undefined)) addError(errors, path, "knock-out-target", "knockOut には toPokemon か target のどちらか1つが必須");
    else if (t !== undefined && !(isPlainObject(t) && ["self", "opponent"].includes(t.owner) && t.zone === "active")) addError(errors, `${path}.target`, "knock-out-target", "knockOut.target はバトル場（zone: active）の指定でなければならない");
  }
  if (step.op === "discardDeckTop") {
    if (!["self", "opponent"].includes(step.owner)) addError(errors, `${path}.owner`, "discard-deck-top-owner", "discardDeckTop の owner は self か opponent でなければならない");
    if (!isPlainObject(step.count) || step.count.kind !== "fixed") addError(errors, `${path}.count`, "discard-deck-top-count", "discardDeckTop には固定枚数（fixed）の count が必須");
  }
  if (step.op === "branch") {
    if (typeof step.on !== "string" || !/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(step.on)) {
      addError(errors, `${path}.on`, "branch-on", "branch.on は $選択肢ID変数でなければならない");
    } else {
      const ref = step.on.slice(1);
      const kind = context.bound.get(ref);
      if (kind !== undefined && kind !== "option") {
        addError(
          errors,
          `${path}.on`,
          "branch-on-kind",
          `branch.on は chooseOption の選択肢ID変数でなければならず、${kind} 変数 $${ref} は渡せない`,
        );
      }
    }
    if (!isPlainObject(step.cases) || Object.keys(step.cases).length === 0) {
      addError(errors, `${path}.cases`, "branch-cases", "branch.cases は空でないオブジェクトでなければならない");
    }
  }

  if (step.op === "forEach") {
    // forEach は、選択結果などのリスト変数を items に取り、要素を bind して
    // steps を要素ごとに実行する。空リストなら steps は0回実行される。
    if (typeof step.items !== "string" || !/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(step.items)) {
      addError(errors, `${path}.items`, "for-each-items", "forEach.items は $リスト変数でなければならない");
    } else {
      const itemsRef = step.items.slice(1);
      const itemsKind = context.bound.get(itemsRef);
      if (itemsKind !== undefined && itemsKind !== "list") {
        addError(
          errors,
          `${path}.items`,
          "for-each-items-kind",
          `forEach.items はリスト変数でなければならない（$${itemsRef} は ${itemsKind}）`,
        );
      }
    }
    if (step.bind === undefined) {
      addError(errors, `${path}.bind`, "for-each-bind", "forEach には要素変数の bind が必須");
    }
    if (!Array.isArray(step.steps) || step.steps.length === 0) {
      addError(errors, `${path}.steps`, "for-each-steps", "forEach には空でない steps が必須");
    }
  }

  // 制御ステップの入れ子。forEach の要素変数は入れ子の中だけで有効とし、
  // 外側へ漏らさない。その他の入れ子で束縛された変数は外側へ引き継ぐ。
  for (const key of ["steps", "elseSteps"]) {
    if (step[key] !== undefined) {
      if (!Array.isArray(step[key])) {
        addError(errors, `${path}.${key}`, "nested-steps", `${key} は配列でなければならない`);
      } else if (context.depth >= MAX_NESTING_DEPTH) {
        addError(errors, `${path}.${key}`, "nesting-depth", `制御ステップの入れ子は${MAX_NESTING_DEPTH}段まで`);
      } else {
        const childContext = {
          bound: new Map(context.bound),
          depth: context.depth + 1,
        };
        if (
          step.op === "forEach" &&
          typeof step.bind === "string" &&
          BIND_NAME_PATTERN.test(step.bind) &&
          !childContext.bound.has(step.bind)
        ) {
          childContext.bound.set(step.bind, "item");
        }
        step[key].forEach((child, i) => {
          validateStep(child, `${path}.${key}[${i}]`, childContext, errors);
        });
        for (const [name, kind] of childContext.bound) {
          if (step.op === "forEach" && name === step.bind) continue;
          if (!context.bound.has(name)) context.bound.set(name, kind);
        }
      }
    }
  }
  if (step.op === "branch" && isPlainObject(step.cases)) {
    // 選ばれた分岐だけが実行されるため、分岐内の束縛は外側へ漏らさない。
    for (const [optionId, caseSteps] of Object.entries(step.cases)) {
      if (!Array.isArray(caseSteps)) {
        addError(errors, `${path}.cases.${optionId}`, "branch-case-steps", "branch の各分岐はステップ配列でなければならない");
      } else if (context.depth >= MAX_NESTING_DEPTH) {
        addError(errors, `${path}.cases.${optionId}`, "nesting-depth", `制御ステップの入れ子は${MAX_NESTING_DEPTH}段まで`);
      } else {
        const childContext = { bound: new Map(context.bound), depth: context.depth + 1 };
        caseSteps.forEach((child, i) => {
          validateStep(child, `${path}.cases.${optionId}[${i}]`, childContext, errors);
        });
      }
    }
    if (step.defaultSteps !== undefined) {
      if (!Array.isArray(step.defaultSteps)) {
        addError(errors, `${path}.defaultSteps`, "branch-default-steps", "branch.defaultSteps はステップ配列でなければならない");
      } else if (context.depth >= MAX_NESTING_DEPTH) {
        addError(errors, `${path}.defaultSteps`, "nesting-depth", `制御ステップの入れ子は${MAX_NESTING_DEPTH}段まで`);
      } else {
        const childContext = { bound: new Map(context.bound), depth: context.depth + 1 };
        step.defaultSteps.forEach((child, i) => {
          validateStep(child, `${path}.defaultSteps[${i}]`, childContext, errors);
        });
      }
    }
  }
  if (step.op === "repeat") {
    const bounded =
      (isPlainObject(step.count) && step.count.kind === "fixed") ||
      (Number.isInteger(step.times) && step.times >= 1);
    if (!bounded) {
      addError(errors, path, "repeat-unbounded", "repeat には上限（count: fixed か times）が必須");
    }
  }

  // bind は参照チェックの後に登録する（自己参照を許さない）。再束縛は拒否。
  // forEach の bind は要素変数として入れ子内でのみ登録済みなので、外側には残さない。
  if (step.bind !== undefined && step.op !== "forEach") {
    if (typeof step.bind !== "string" || !BIND_NAME_PATTERN.test(step.bind)) {
      addError(errors, `${path}.bind`, "bind-name", "bind は変数名でなければならない");
    } else if (context.bound.has(step.bind)) {
      addError(errors, `${path}.bind`, "bind-duplicate", `変数 ${step.bind} が二重に bind されている`);
    } else {
      context.bound.set(step.bind, bindKindForStep(step));
    }
  } else if (step.op === "forEach" && step.bind !== undefined) {
    if (typeof step.bind !== "string" || !BIND_NAME_PATTERN.test(step.bind)) {
      addError(errors, `${path}.bind`, "bind-name", "bind は変数名でなければならない");
    } else if (context.bound.has(step.bind)) {
      addError(errors, `${path}.bind`, "bind-duplicate", `変数 ${step.bind} が二重に bind されている`);
    }
  }

  // bindCount は、選択した件数を数値変数として束縛する（v1.2.5）。
  // 例: トラッシュした基本エネルギーの枚数でダメージが決まるワザ。
  if (step.bindCount !== undefined && step.op !== "forEach") {
    if (typeof step.bindCount !== "string" || !BIND_NAME_PATTERN.test(step.bindCount)) {
      addError(errors, `${path}.bindCount`, "bind-name", "bindCount は変数名でなければならない");
    } else if (context.bound.has(step.bindCount)) {
      addError(errors, `${path}.bindCount`, "bind-duplicate", `変数 ${step.bindCount} が二重に bind されている`);
    } else {
      context.bound.set(step.bindCount, "number");
    }
  }
}

export function validateEffectProgram(program, path = "effectProgram", options = {}) {
  const errors = [];
  if (!isPlainObject(program)) {
    addError(errors, path, "program-not-object", "effectProgram はオブジェクトでなければならない");
    return makeResult(errors);
  }
  if (program.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    addError(
      errors,
      `${path}.schemaVersion`,
      "schema-version",
      `schemaVersion は ${SUPPORTED_SCHEMA_VERSION} でなければならない（実際: ${String(program.schemaVersion)}）`,
    );
  }
  if (!Array.isArray(program.steps)) {
    addError(errors, `${path}.steps`, "steps-not-array", "steps は配列でなければならない");
    return makeResult(errors);
  }
  const context = { bound: new Map(), depth: 0 };
  // "$self" は効果の発生源ポケモン自身を指す予約参照として、常に束縛済みとする。
  context.bound.set("self", "item");
  // 呼び出し側が予約参照を追加できる（例: trigger.subject がある場合の "$eventTarget"）。
  if (Array.isArray(options.reservedBindings)) {
    for (const name of options.reservedBindings) {
      context.bound.set(name, "item");
    }
  }
  program.steps.forEach((step, i) => {
    validateStep(step, `${path}.steps[${i}]`, context, errors);
  });
  return makeResult(errors);
}

// 継続効果・置換効果の宣言（設計書 7.1）の検証。
// appliesTo は TargetSpec のほか、発生源自身を指す "$self"、
// 付着先のポケモンを指す "$host"（特殊エネルギー・どうぐ）を許可する。
export const CONTINUOUS_EFFECT_KINDS = new Set(["modifier", "replacement", "prohibition"]);
// 発生源ポケモンの位置条件（v1.2.7で追加）。省略時は位置を問わない。
export const CONTINUOUS_SOURCE_ZONES = new Set(["active", "bench", "field"]);
export const CONTINUOUS_DURATIONS = new Set([
  "whileSourceInPlay",
  "untilEndOfTurn",
  "untilEndOfOpponentTurn",
  "untilEndOfNextTurn",
  "permanent",
]);

// 置換効果の事象（replaces.event）の語彙（2026-12-12 で一般化）。
// attackDamageOrEffect: ワザのダメージと効果、attackDamage: ワザのダメージだけ、
// attackEffect: ワザのダメージ以外の効果だけ、をそれぞれ受けない（handlerProgram が空のとき）。
export const REPLACEMENT_EVENTS = new Set(["attackDamageOrEffect", "attackDamage", "attackEffect"]);

export const ATTACK_COST_OPERATIONS = new Set(["set", "add", "reduce"]);

export function validateContinuousEffect(effect, path = "continuousEffect") {
  const errors = [];
  if (!isPlainObject(effect)) {
    addError(errors, path, "continuous-effect-not-object", "継続効果はオブジェクトでなければならない");
    return makeResult(errors);
  }
  if (!CONTINUOUS_EFFECT_KINDS.has(effect.kind)) {
    addError(errors, `${path}.kind`, "continuous-effect-kind", `kind は modifier / replacement / prohibition のいずれかでなければならない（実際: ${String(effect.kind)}）`);
  }
  if (effect.appliesTo === "$self" || effect.appliesTo === "$host") {
    // 予約参照による対象指定。
  } else if (isPlainObject(effect.appliesTo)) {
    errors.push(...validateTargetSpec(effect.appliesTo, `${path}.appliesTo`).errors);
  } else {
    addError(errors, `${path}.appliesTo`, "continuous-effect-applies-to", "appliesTo は TargetSpec か \"$self\" / \"$host\" でなければならない");
  }
  if (!CONTINUOUS_DURATIONS.has(effect.duration)) {
    addError(errors, `${path}.duration`, "continuous-effect-duration", `duration が許可語彙にない（実際: ${String(effect.duration)}）`);
  }
  // 任意の発動条件（v1.2.6で追加。例: ゼロの大空洞の「自分の場にテラスタルがいる」）。
  // 条件は ConditionExpr として検証する。評価はレジストリ側が対象プレイヤーごとに行う。
  if (effect.condition !== undefined) {
    errors.push(...validateConditionExpr(effect.condition, `${path}.condition`).errors);
  }
  // 発生源の位置条件（v1.2.7で追加。例: もうどくしはいの「バトル場にいるかぎり」）。
  if (effect.sourceZone !== undefined && !CONTINUOUS_SOURCE_ZONES.has(effect.sourceZone)) {
    addError(errors, `${path}.sourceZone`, "continuous-effect-source-zone", `sourceZone は active / bench / field のいずれかでなければならない（実際: ${String(effect.sourceZone)}）`);
  }
  if (effect.damageStage !== undefined && !["attackerPreWeakness", "defenderPostWeaknessResistance"].includes(effect.damageStage)) {
    addError(errors, `${path}.damageStage`, "continuous-effect-damage-stage", `未知の damageStage: ${String(effect.damageStage)}`);
  }
  if (effect.sourceSide !== undefined && !["attacker", "defender"].includes(effect.sourceSide)) {
    addError(errors, `${path}.sourceSide`, "continuous-effect-source-side", `未知の sourceSide: ${String(effect.sourceSide)}`);
  }
  if (effect.modify !== undefined) {
    if (!isPlainObject(effect.modify)) {
      addError(errors, `${path}.modify`, "continuous-effect-modify", "modify はオブジェクトでなければならない");
    } else {
      if (typeof effect.modify.field !== "string" || effect.modify.field.length === 0) {
        addError(errors, `${path}.modify.field`, "continuous-effect-modify-field", "modify.field が必須");
      }
      if (typeof effect.modify.operation !== "string" || effect.modify.operation.length === 0) {
        addError(errors, `${path}.modify.operation`, "continuous-effect-modify-operation", "modify.operation が必須");
      }
      // attackCost（2026-12-16 追加）: ワザを使うためのコストの修正。set / add / reduce だけを許す。
      // grantedAction: スタジアムが両プレイヤーに付与する行動。runProgram（2026-12-16 第2弾 2c）は条件と手順を宣言する。
      if (effect.modify.field === "grantedAction") {
        const v = effect.modify.value;
        const vp = `${path}.modify.value`;
        if (!isPlainObject(v) || !["switchActiveWithBench", "runProgram"].includes(v.action)) {
          addError(errors, vp, "granted-action-kind", "grantedAction の value.action は switchActiveWithBench / runProgram のいずれかでなければならない");
        } else if (v.action === "runProgram") {
          for (const key of Object.keys(v)) {
            if (!["action", "declaration", "program", "endsTurn", "usageLimit"].includes(key)) addError(errors, `${vp}.${key}`, "granted-action-key", `runProgram の未知のキー: ${key}`);
          }
          if (v.declaration !== undefined) errors.push(...validateConditionExpr(v.declaration, `${vp}.declaration`).errors);
          errors.push(...validateEffectProgram(v.program, `${vp}.program`).errors);
          // スタジアムの効果には発生源のポケモンがいない
          if (/"\$self"|"source"/.test(JSON.stringify(v.program ?? null))) addError(errors, `${vp}.program`, "granted-action-source", "runProgram の手順では $self / source を使えない");
          if (typeof v.endsTurn !== "boolean") addError(errors, `${vp}.endsTurn`, "granted-action-ends-turn", "runProgram の endsTurn は真偽値でなければならない");
          const u = v.usageLimit;
          if (!isPlainObject(u) || u.max !== 1 || u.period !== "turn" || u.scope !== "player") addError(errors, `${vp}.usageLimit`, "granted-action-limit", "runProgram の usageLimit は {max: 1, period: turn, scope: player} でなければならない");
        }
      }
      if (effect.modify.field === "attackCost") {
        const op = effect.modify.operation;
        const v = effect.modify.value;
        const typesOk = (t) => Array.isArray(t) && t.length > 0 && t.every((x) => typeof x === "string");
        if (!ATTACK_COST_OPERATIONS.has(op)) {
          addError(errors, `${path}.modify.operation`, "continuous-effect-attack-cost-operation", `attackCost の operation は set / add / reduce のいずれかでなければならない（実際: ${String(op)}）`);
        } else if (!isPlainObject(v)) {
          addError(errors, `${path}.modify.value`, "continuous-effect-attack-cost-value", "attackCost の value はオブジェクトでなければならない");
        } else {
          if (v.attackName !== undefined && (typeof v.attackName !== "string" || v.attackName.length === 0)) {
            addError(errors, `${path}.modify.value.attackName`, "continuous-effect-attack-cost-name", "value.attackName は空でない文字列でなければならない");
          }
          if (op !== "reduce" && !typesOk(v.energyTypes)) {
            addError(errors, `${path}.modify.value.energyTypes`, "continuous-effect-attack-cost-types", `attackCost の ${op} には value.energyTypes（タイプ名の空でない配列）が必須`);
          }
          if (op === "reduce") {
            if (typeof v.energyType !== "string") {
              addError(errors, `${path}.modify.value.energyType`, "continuous-effect-attack-cost-type", "attackCost の reduce には value.energyType が必須");
            }
            const c = v.count;
            const fixedOk = isPlainObject(c) && c.kind === "fixed" && Number.isInteger(c.value) && c.value > 0;
            const prizesOk = isPlainObject(c) && c.kind === "prizesTaken" && (c.side === "self" || c.side === "opponent");
            if (!fixedOk && !prizesOk) {
              addError(errors, `${path}.modify.value.count`, "continuous-effect-attack-cost-count", "attackCost の reduce の count は {kind: fixed, value: 正の整数} か {kind: prizesTaken, side: self / opponent} でなければならない");
            }
          }
        }
      }
      // 特殊エネルギー（2026-12-16 第3弾 3b）。hostFilter は、つけているポケモンの条件。
      if (["energyProvision", "energyAttachment", "maxHp", "prizesTakenOnKnockOut"].includes(effect.modify.field)) {
        const { field, operation, value } = effect.modify;
        const v = isPlainObject(value) ? value : {};
        const bad = (key, message) => addError(errors, `${path}.modify.${key}`, "continuous-effect-energy", `${field}: ${message}`);
        if (v.hostFilter !== undefined) {
          if (effect.appliesTo !== "$host") bad("value.hostFilter", "hostFilter は appliesTo: $host のときだけ使える");
          errors.push(...validateFilterExpr(v.hostFilter, `${path}.modify.value.hostFilter`).errors);
        }
        if (field === "energyProvision") {
          if (operation === "countsAs") {
            if (effect.appliesTo !== "$host") bad("operation", "countsAs は appliesTo: $host でなければならない");
            if (!Array.isArray(v.types) || !v.types.length || v.types.some((t) => typeof t !== "string")) bad("value.types", "types（タイプ名の空でない配列）が必須");
            if (!Number.isInteger(v.count) || v.count < 1) bad("value.count", "count は正の整数でなければならない");
          } else if (operation === "multiply") {
            if (typeof v.energyName !== "string" || !v.energyName) bad("value.energyName", "energyName（カード名）が必須");
            if (!Number.isInteger(v.factor) || v.factor < 2) bad("value.factor", "factor は2以上の整数でなければならない");
          } else bad("operation", "operation は countsAs / multiply のいずれかでなければならない");
        }
        if (field === "energyAttachment") {
          if (operation !== "restrict" || effect.appliesTo !== "$host") bad("operation", "operation は restrict、appliesTo は $host でなければならない");
          if (!isPlainObject(v.allowedHost)) bad("value.allowedHost", "allowedHost（つけられるポケモンの条件）が必須");
          else errors.push(...validateFilterExpr(v.allowedHost, `${path}.modify.value.allowedHost`).errors);
        }
        if (v.oncePerGame !== undefined && (field !== "prizesTakenOnKnockOut" || v.oncePerGame !== true)) bad("value.oncePerGame", "oncePerGame は prizesTakenOnKnockOut だけに true で使える");
      }
      // damage / damageTaken（2026-12-16 第2弾 2b）: ワザのダメージの加算と軽減。
      if (effect.modify.field === "damage" || effect.modify.field === "damageTaken") {
        const taken = effect.modify.field === "damageTaken";
        const v = effect.modify.value;
        const vp = `${path}.modify.value`;
        if (effect.modify.operation !== (taken ? "reduce" : "add")) {
          addError(errors, `${path}.modify.operation`, "continuous-effect-damage-operation", `${effect.modify.field} の operation は ${taken ? "reduce" : "add"} でなければならない`);
        }
        if (!isPlainObject(v)) {
          addError(errors, vp, "continuous-effect-damage-value", `${effect.modify.field} の value は { amount, … } のオブジェクトでなければならない`);
        } else {
          // damage は負の値（なきごえの −30）も書ける。damageTaken は減らす量を正の数で書く
          if (!Number.isInteger(v.amount) || v.amount === 0 || (taken && v.amount < 0)) {
            addError(errors, `${vp}.amount`, "continuous-effect-damage-amount", `value.amount は${taken ? "正の" : "0でない"}整数でなければならない`);
          }
          const keys = taken ? ["amount", "count", "hostFilter", "attackerFilter"] : ["amount", "count", "target", "hostFilter", "defenderFilter"];
          for (const key of Object.keys(v)) {
            if (!keys.includes(key)) addError(errors, `${vp}.${key}`, "continuous-effect-damage-key", `${effect.modify.field} の未知のキー: ${key}`);
            else if (key.endsWith("Filter")) errors.push(...validateFilterExpr(v[key], `${vp}.${key}`).errors);
          }
          if (v.hostFilter !== undefined && effect.appliesTo !== "$host") addError(errors, `${vp}.hostFilter`, "continuous-effect-damage-host", "hostFilter は appliesTo: $host のときだけ使える");
          if (!taken && v.target !== "opponentActive") addError(errors, `${vp}.target`, "continuous-effect-damage-target", "damage の value.target は opponentActive でなければならない");
          if (v.count !== undefined) {
            if (!isPlainObject(v.count) || !BOARD_COUNT_KINDS.has(v.count.kind)) addError(errors, `${vp}.count`, "continuous-effect-damage-count", "value.count は盤面から数える count でなければならない");
            else errors.push(...validateCountSpec(v.count, `${vp}.count`).errors);
          }
        }
      }
      // checkupDamageCounters（v1.2.7で追加）: ポケモンチェックで特殊状態が
      // のせるダメカン数への加算。value は { condition, amount } の形を必須とする。
      if (effect.modify.field === "checkupDamageCounters") {
        if (effect.modify.operation !== "add") {
          addError(errors, `${path}.modify.operation`, "continuous-effect-checkup-operation", "checkupDamageCounters の operation は add でなければならない");
        }
        const v = effect.modify.value;
        if (!isPlainObject(v)) {
          addError(errors, `${path}.modify.value`, "continuous-effect-checkup-value", "checkupDamageCounters の value は { condition, amount } のオブジェクトでなければならない");
        } else {
          if (!SPECIAL_CONDITIONS.has(v.condition)) {
            addError(errors, `${path}.modify.value.condition`, "continuous-effect-checkup-condition", `value.condition は特殊状態名（${[...SPECIAL_CONDITIONS].join(" / ")}）でなければならない（実際: ${String(v.condition)}）`);
          }
          if (!Number.isInteger(v.amount) || v.amount <= 0) {
            addError(errors, `${path}.modify.value.amount`, "continuous-effect-checkup-amount", "value.amount は正の整数でなければならない");
          }
        }
      }
    }
  }
  if (effect.replaces !== undefined) {
    if (!isPlainObject(effect.replaces)) {
      addError(errors, `${path}.replaces`, "continuous-effect-replaces", "replaces はオブジェクトでなければならない");
    } else {
      if (typeof effect.replaces.event !== "string" || effect.replaces.event.length === 0) {
        addError(errors, `${path}.replaces.event`, "continuous-effect-replaces-event", "replaces.event が必須");
      } else if (!REPLACEMENT_EVENTS.has(effect.replaces.event)) {
        addError(errors, `${path}.replaces.event`, "continuous-effect-replaces-event", `未知の replaces.event: ${effect.replaces.event}（${[...REPLACEMENT_EVENTS].join(" / ")}）`);
      }
      if (effect.replaces.attackerFilter !== undefined) {
        // 攻撃してくるポケモンの絞り込み（例:「ポケモンex からワザのダメージを受けない」）
        errors.push(...validateFilterExpr(effect.replaces.attackerFilter, `${path}.replaces.attackerFilter`).errors);
      }
      if (effect.replaces.hostFilter !== undefined) {
        // つけているポケモンの条件（「このカードをつけている闘ポケモンは」）
        if (effect.appliesTo !== "$host") addError(errors, `${path}.replaces.hostFilter`, "continuous-effect-replaces-host", "replaces.hostFilter は appliesTo: $host のときだけ使える");
        errors.push(...validateFilterExpr(effect.replaces.hostFilter, `${path}.replaces.hostFilter`).errors);
      }
      if (effect.replaces.handlerProgram !== undefined) {
        errors.push(...validateEffectProgram(effect.replaces.handlerProgram, `${path}.replaces.handlerProgram`).errors);
      }
    }
  }
  return makeResult(errors);
}

// ダメージ変動式（設計書 v1.2.4、ユーザー決定 D1 で追加した語彙）。
// 式で表せるダメージ変動は customHandler ではなくデータ側の formula で持つ。
// addIfCondition は v1.2.5 で追加（条件を満たす場合のみ固定値を加える）。
// setIfCondition は 2026-12-16 に追加（条件を満たす場合、ダメージを value にする。例：ビッグバイト）。
export const DAMAGE_FORMULA_OPS = new Set(["addPerCount", "coinFlipUntilTails", "coinFlipTimes", "addIfCondition", "setIfCondition"]);
// variable は、phase: "beforeDamage" の手順で選んだ枚数（bindCount）。
export const DAMAGE_COUNT_KINDS = new Set([...BOARD_COUNT_KINDS, "variable"]);

export function validateDamageFormula(formula, path = "damage.formula") {
  const errors = [];
  if (formula === null || formula === undefined) return makeResult(errors);
  if (!isPlainObject(formula)) {
    addError(errors, path, "damage-formula-not-object", "damage.formula は null かオブジェクトでなければならない");
    return makeResult(errors);
  }
  if (!DAMAGE_FORMULA_OPS.has(formula.op)) {
    addError(errors, `${path}.op`, "damage-formula-op", `damage.formula.op は ${[...DAMAGE_FORMULA_OPS].join(" / ")} のいずれかでなければならない（実際: ${String(formula.op)}）`);
    return makeResult(errors);
  }
  if (formula.op === "addPerCount") {
    if (typeof formula.per !== "number" || !(formula.per > 0)) {
      addError(errors, `${path}.per`, "damage-formula-per", "addPerCount の per は正の数でなければならない");
    }
    const count = formula.count;
    if (!isPlainObject(count)) {
      addError(errors, `${path}.count`, "damage-count-not-object", "addPerCount には count が必須");
    } else {
      if (!DAMAGE_COUNT_KINDS.has(count.kind)) {
        addError(errors, `${path}.count.kind`, "damage-count-kind", `count.kind は ${[...DAMAGE_COUNT_KINDS].join(" / ")} のいずれかでなければならない（実際: ${String(count.kind)}）`);
      }
      else if (count.on === "target") addError(errors, `${path}.count.on`, "count-on", "ダメージ式では on: target を使えない（defender を使う）");
      else errors.push(...validateCountSpec(count, `${path}.count`).errors);
    }
  }
  if (formula.op === "coinFlipUntilTails") {
    if (typeof formula.perHeads !== "number" || !(formula.perHeads > 0)) {
      addError(errors, `${path}.perHeads`, "damage-formula-per-heads", "coinFlipUntilTails の perHeads は正の数でなければならない");
    }
  }
  if (formula.op === "coinFlipTimes") {
    if (!Number.isInteger(formula.flips) || !(formula.flips > 0)) {
      addError(errors, `${path}.flips`, "damage-formula-flips", "coinFlipTimes の flips は正の整数でなければならない");
    }
    if (typeof formula.perHeads !== "number" || !(formula.perHeads > 0)) {
      addError(errors, `${path}.perHeads`, "damage-formula-per-heads", "coinFlipTimes の perHeads は正の数でなければならない");
    }
  }
  if (formula.op === "addIfCondition" || formula.op === "setIfCondition") {
    if (formula.op === "addIfCondition" && (typeof formula.amount !== "number" || !(formula.amount > 0))) {
      addError(errors, `${path}.amount`, "damage-formula-amount", "addIfCondition の amount は正の数でなければならない");
    }
    if (formula.op === "setIfCondition" && (typeof formula.value !== "number" || !(formula.value >= 0))) {
      addError(errors, `${path}.value`, "damage-formula-value", "setIfCondition の value は0以上の数でなければならない");
    }
    if (formula.condition === undefined) {
      addError(errors, `${path}.condition`, "damage-formula-condition-missing", `${formula.op} には condition が必須`);
    } else {
      errors.push(...validateConditionExpr(formula.condition, `${path}.condition`).errors);
    }
  }
  return makeResult(errors);
}

// seed の行動定義1件（8章の例の形）を検証する。
export function validateSeedExample(example, path = "example") {
  const errors = [];
  if (!isPlainObject(example)) {
    addError(errors, path, "example-not-object", "seed例はオブジェクトでなければならない");
    return makeResult(errors);
  }
  if (typeof example.id !== "string" || example.id.length === 0) {
    addError(errors, `${path}.id`, "example-id", "id が必須");
  }
  if (example.effectProgram === undefined) {
    addError(errors, `${path}.effectProgram`, "effect-program-missing", "effectProgram が必須");
  } else if (example.effectProgram !== null) {
    // trigger.subject がある行動では、イベント主体を $eventTarget として参照できる。
    const reservedBindings =
      isPlainObject(example.trigger) && example.trigger.subject !== undefined ? ["eventTarget"] : [];
    // 特殊エネルギーのきっかけ: そのカード自身（$thisCard）と、ワザを使ったポケモン（$attacker）。
    if (["turn_end", "on_discarded_by_attack"].includes(example.trigger?.type)) reservedBindings.push("thisCard");
    if (example.trigger?.type === "on_damaged") reservedBindings.push("attacker");
    errors.push(...validateEffectProgram(example.effectProgram, `${path}.effectProgram`, { reservedBindings }).errors);
  }
  if (example.continuousEffects !== undefined && example.continuousEffects !== null) {
    if (!Array.isArray(example.continuousEffects)) {
      addError(errors, `${path}.continuousEffects`, "continuous-effects-not-array", "continuousEffects は配列でなければならない");
    } else {
      example.continuousEffects.forEach((effect, i) => {
        errors.push(...validateContinuousEffect(effect, `${path}.continuousEffects[${i}]`).errors);
      });
    }
  }
  if (example.costs !== undefined) {
    if (!Array.isArray(example.costs)) {
      addError(errors, `${path}.costs`, "costs-not-array", "costs は配列でなければならない");
    } else {
      example.costs.forEach((cost, i) => {
        errors.push(...validateCostSpec(cost, `${path}.costs[${i}]`).errors);
      });
    }
  }
  if (example.trigger !== undefined) {
    errors.push(...validateTrigger(example.trigger, `${path}.trigger`).errors);
  }
  if ("usageLimit" in example) {
    errors.push(...validateUsageLimit(example.usageLimit, `${path}.usageLimit`).errors);
  }
  if (example.declaration !== undefined) {
    errors.push(...validateConditionExpr(example.declaration, `${path}.declaration`).errors);
  }
  if (example.damage !== undefined) {
    if (!isPlainObject(example.damage) || typeof example.damage.base !== "number" || example.damage.base < 0) {
      addError(errors, `${path}.damage.base`, "damage-base", "damage.base は0以上の数でなければならない");
    } else {
      errors.push(...validateDamageFormula(example.damage.formula, `${path}.damage.formula`).errors);
    }
  }
  return makeResult(errors);
}

export function validateSeedFile(seed, path = "seed") {
  const errors = [];
  if (!isPlainObject(seed)) {
    addError(errors, path, "seed-not-object", "seed はオブジェクトでなければならない");
    return makeResult(errors);
  }
  if (seed.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    addError(errors, `${path}.schemaVersion`, "schema-version", `schemaVersion は ${SUPPORTED_SCHEMA_VERSION} でなければならない`);
  }
  if (!Array.isArray(seed.examples) || seed.examples.length === 0) {
    addError(errors, `${path}.examples`, "examples-missing", "examples は空でない配列でなければならない");
    return makeResult(errors);
  }
  const seenIds = new Set();
  seed.examples.forEach((example, i) => {
    errors.push(...validateSeedExample(example, `${path}.examples[${i}]`).errors);
    if (isPlainObject(example) && typeof example.id === "string") {
      if (seenIds.has(example.id)) {
        addError(errors, `${path}.examples[${i}].id`, "example-id-duplicate", `id が重複している: ${example.id}`);
      }
      seenIds.add(example.id);
    }
  });
  return makeResult(errors);
}

// カードseed全体（性能定義＋行動定義）の検証。
// decks-3-seed.json の形式: { schemaVersion, definitions: [...], actions: [...] }。
// 行動定義は validateSeedExample と同じ規則で検証するが、effectProgram が null の
// 行動は effectStatus が "implemented" 系でない（=未作成であることが明示されている）場合に限り許す。
export const DEFINITION_CATEGORIES = new Set(["pokemon", "trainer", "energy"]);
export const ACTION_KINDS = new Set(["ability", "attack", "trainer_effect", "stadium_effect", "tool_effect", "energy_effect"]);

function normalizeSubCategoryForCheck(sub) { return sub === "stadium" ? "スタジアム" : sub; }
/** アプリの中でカードを見分ける名前。variant が無ければ公式の名前のまま（docs/same-name-cards-plan-2026-12-18.md） */
export const identityName = (def) => (def.variant ? `${def.name}（${def.variant}）` : def.name);

export function validateCardSeedFile(seed, path = "cardSeed") {
  const errors = [];
  if (!isPlainObject(seed)) {
    addError(errors, path, "card-seed-not-object", "カードseedはオブジェクトでなければならない");
    return makeResult(errors);
  }
  if (seed.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    addError(errors, `${path}.schemaVersion`, "schema-version", `schemaVersion は ${SUPPORTED_SCHEMA_VERSION} でなければならない`);
  }
  if (!Array.isArray(seed.definitions) || seed.definitions.length === 0) {
    addError(errors, `${path}.definitions`, "definitions-missing", "definitions は空でない配列でなければならない");
    return makeResult(errors);
  }
  if (!Array.isArray(seed.actions)) {
    addError(errors, `${path}.actions`, "actions-missing", "actions は配列でなければならない");
    return makeResult(errors);
  }
  const defIds = new Set(), identityNames = new Set();
  const baseNames = new Set(seed.definitions.filter((d) => isPlainObject(d) && d.variant === undefined).map((d) => d.name));
  seed.definitions.forEach((def, i) => {
    const p = `${path}.definitions[${i}]`;
    if (!isPlainObject(def)) { addError(errors, p, "definition-not-object", "性能定義はオブジェクトでなければならない"); return; }
    if (typeof def.definitionId !== "string" || def.definitionId.length === 0) {
      addError(errors, `${p}.definitionId`, "definition-id", "definitionId が必須");
    } else if (defIds.has(def.definitionId)) {
      addError(errors, `${p}.definitionId`, "definition-id-duplicate", `definitionId が重複している: ${def.definitionId}`);
    } else defIds.add(def.definitionId);
    if (typeof def.name !== "string" || def.name.length === 0) addError(errors, `${p}.name`, "definition-name", "name が必須");
    if (!DEFINITION_CATEGORIES.has(def.category)) addError(errors, `${p}.category`, "definition-category", "category は pokemon / trainer / energy のいずれかでなければならない");
    if (def.category === "pokemon") {
      if (!Number.isInteger(def.hp) || def.hp <= 0) addError(errors, `${p}.hp`, "definition-hp", "ポケモンの hp は正の整数でなければならない");
      if (!Array.isArray(def.types) || def.types.length === 0) addError(errors, `${p}.types`, "definition-types", "ポケモンの types は空でない配列でなければならない");
      if (!Number.isInteger(def.retreatCost) || def.retreatCost < 0) addError(errors, `${p}.retreatCost`, "definition-retreat", "ポケモンの retreatCost は0以上の整数でなければならない（D2: 未記録は0）");
      if (!Number.isInteger(def.prizeValue) || def.prizeValue < 1) addError(errors, `${p}.prizeValue`, "definition-prize", "ポケモンの prizeValue は1以上の整数でなければならない");
      if (def.stage === "stage1" || def.stage === "stage2") {
        if (typeof def.evolvesFrom !== "string" || def.evolvesFrom.length === 0) addError(errors, `${p}.evolvesFrom`, "definition-evolves-from", "進化ポケモンには evolvesFrom が必須");
        if (def.isBasicPokemon) addError(errors, `${p}.isBasicPokemon`, "definition-basic-flag", "進化ポケモンは isBasicPokemon であってはならない");
      }
    }
    if (!isPlainObject(def.fieldStatus)) addError(errors, `${p}.fieldStatus`, "definition-field-status", "fieldStatus（項目単位の確定状態）が必須");
    // レギュレーションマーク（2026-12-12 追加）: 同一カードとして扱う収録版のマークの和集合。
    // 基本エネルギーはマークを持たない（常に使用可）。未確認は空配列とし、理由を regulationMarksNote に書く。
    if (def.regulationMarks !== undefined) {
      if (!Array.isArray(def.regulationMarks) || !def.regulationMarks.every((m) => typeof m === "string" && /^[A-Z]$/.test(m))) {
        addError(errors, `${p}.regulationMarks`, "definition-regulation-marks", "regulationMarks は英大文字1字の配列でなければならない");
      } else if (def.regulationMarks.length === 0 && !(typeof def.regulationMarksNote === "string" && def.regulationMarksNote.length > 0)) {
        addError(errors, `${p}.regulationMarksNote`, "definition-regulation-unknown", "regulationMarks が空（未確認）の場合は regulationMarksNote に理由が必須");
      }
    }
    // 同じ名前で中身が違うカード: variant（例 "SVM-064"）で見分ける。番号なしの定義を1つ残し、識別名は重ねない
    if (def.variant !== undefined && !(typeof def.variant === "string" && /^[0-9A-Za-z-]+$/.test(def.variant))) {
      addError(errors, `${p}.variant`, "definition-variant", "variant は英数字とハイフンの文字列でなければならない");
    } else {
      const identity = identityName(def);
      if (identityNames.has(identity)) addError(errors, `${p}.name`, "definition-name-duplicate", `識別名が重複している（variant で分ける）: ${identity}`);
      identityNames.add(identity);
      if (def.variant !== undefined && !baseNames.has(def.name)) addError(errors, `${p}.variant`, "definition-variant-base", `variant のない定義「${def.name}」が必要`);
    }
    for (const [j, src] of (def.verificationSources ?? []).entries()) {
      if (src && src.regulationMark !== undefined && !(typeof src.regulationMark === "string" && /^[A-Z]$/.test(src.regulationMark))) {
        addError(errors, `${p}.verificationSources[${j}].regulationMark`, "printing-regulation-mark", "収録版の regulationMark は英大文字1字でなければならない");
      }
    }
    if (!Array.isArray(def.actions)) addError(errors, `${p}.actions`, "definition-actions", "actions は行動IDの配列でなければならない");
  });
  const actionIds = new Set();
  seed.actions.forEach((action, i) => {
    const p = `${path}.actions[${i}]`;
    if (!isPlainObject(action)) { addError(errors, p, "action-not-object", "行動定義はオブジェクトでなければならない"); return; }
    if (typeof action.id !== "string" || action.id.length === 0) addError(errors, `${p}.id`, "action-id", "id が必須");
    else if (actionIds.has(action.id)) addError(errors, `${p}.id`, "action-id-duplicate", `id が重複している: ${action.id}`);
    else actionIds.add(action.id);
    if (!defIds.has(action.definitionId)) addError(errors, `${p}.definitionId`, "action-definition-ref", `definitionId が性能定義に存在しない: ${String(action.definitionId)}`);
    if (!ACTION_KINDS.has(action.kind)) addError(errors, `${p}.kind`, "action-kind", "kind が許可語彙にない");
    if (action.effectProgram === null || action.effectProgram === undefined) {
      if (typeof action.effectStatus !== "string" || action.effectStatus.length === 0 || action.effectStatus === "implemented") {
        addError(errors, `${p}.effectProgram`, "effect-program-null-unexplained", "effectProgram が null の行動は、未作成であることを effectStatus で明示しなければならない");
      }
      // プログラムを持たない継続効果の宣言は、こちらでも検証する。
      if (Array.isArray(action.continuousEffects)) {
        action.continuousEffects.forEach((effect, j) => {
          errors.push(...validateContinuousEffect(effect, `${p}.continuousEffects[${j}]`).errors);
        });
      } else if (action.continuousEffects !== undefined && action.continuousEffects !== null) {
        addError(errors, `${p}.continuousEffects`, "continuous-effects-not-array", "continuousEffects は配列でなければならない");
      }
    } else {
      errors.push(...validateSeedExample({ ...action, effectProgram: action.effectProgram }, p).errors);
    }
    if (action.damage !== undefined && action.damage !== null) {
      if (!isPlainObject(action.damage) || typeof action.damage.base !== "number" || action.damage.base < 0) {
        addError(errors, `${p}.damage.base`, "damage-base", "damage.base は0以上の数でなければならない");
      } else {
        errors.push(...validateDamageFormula(action.damage.formula, `${p}.damage.formula`).errors);
        // 弱点・抵抗力を計算しないワザ（2026-12-12 追加。例：ソルロック「コスモビーム」）。
        // 片方だけ（いわとばし）と、相手のバトルポケモンにかかっている効果（グレートシザー）は 2026-12-16 追加。
        for (const key of ["ignoreWeaknessResistance", "ignoreWeakness", "ignoreResistance", "ignoreEffectsOnDefender"]) {
          if (action.damage[key] !== undefined && typeof action.damage[key] !== "boolean") {
            addError(errors, `${p}.damage.${key}`, "damage-ignore-wr", `damage.${key} は真偽値でなければならない`);
          }
        }
      }
    }
    // 条件を満たさなければ「このワザは失敗」（2026-12-12 追加）。ワザにだけ置ける。
    if (action.attackFailsUnless !== undefined) {
      if (action.kind !== "attack") {
        addError(errors, `${p}.attackFailsUnless`, "attack-fails-unless-kind", "attackFailsUnless はワザ（kind: attack）にだけ置ける");
      }
      errors.push(...validateConditionExpr(action.attackFailsUnless, `${p}.attackFailsUnless`).errors);
    }
    if (action.customHandler !== undefined && action.customHandler !== null) {
      addError(errors, `${p}.customHandler`, "custom-handler-forbidden-in-seed", "このseedでは customHandler を使わない（D1: 式で表せるものは formula で持つ）");
    }
  });
  // 2枚1組のスタジアム（2026-12-12 追加。例：伝説の溶岩洞）。相方の定義が実在し、相互に指し合うこと。
  seed.definitions.forEach((def, i) => {
    if (!isPlainObject(def) || def.combinedStadium === undefined) return;
    const cs = def.combinedStadium;
    const p = `${path}.definitions[${i}].combinedStadium`;
    if (!isPlainObject(cs) || typeof cs.name !== "string" || typeof cs.partner !== "string") {
      addError(errors, p, "combined-stadium-shape", "combinedStadium は { name, partner } でなければならない");
      return;
    }
    const partner = seed.definitions.find((d) => isPlainObject(d) && d.name === cs.partner);
    if (!partner || normalizeSubCategoryForCheck(def.subCategory) !== "スタジアム" || !partner.combinedStadium || partner.combinedStadium.partner !== def.name || partner.combinedStadium.name !== cs.name) {
      addError(errors, p, "combined-stadium-partner", `combinedStadium の相方（${cs.partner}）が、同じ name で相互に指し合うスタジアムとして存在しない`);
    }
  });
  // 定義側の actions 参照が実在するか
  seed.definitions.forEach((def, i) => {
    if (isPlainObject(def) && Array.isArray(def.actions)) {
      def.actions.forEach((aid, j) => {
        if (!actionIds.has(aid)) addError(errors, `${path}.definitions[${i}].actions[${j}]`, "definition-action-ref", `行動IDが存在しない: ${String(aid)}`);
      });
    }
  });
  return makeResult(errors);
}
