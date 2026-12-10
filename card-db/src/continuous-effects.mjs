// 継続効果レジストリ（試作、設計書 7.1 / v1.2.6）。
//
// 盤面にあるカードの continuousEffects 宣言を集約し、判定点
// （にげるコスト、ベンチ上限、付与アクション）で参照するための小さなヘルパー。
// アプリ本体のエンジンには組み込まない。ここでの評価規則は設計書 7.1 の
// 「適用規則」に従う:
//
// - retreatCost への add はすべて合算し、setToZero が1つでもあれば最終値は0。
//   実効値は0未満にならない。
// - benchLimit への set は、condition を「評価対象プレイヤー」ごとに判定し、
//   成立したもののうち最後のものを採用する（スタジアムは常に1枚だけが
//   場にあるため、通常は競合しない）。
// - ContinuousEffect.condition の TargetSpec.owner は、効果を受ける側を
//   基準にした相対指定とする（"self" = 評価対象プレイヤー）。
//
// 盤面ポケモンの形（試作用の最小形）:
//   { id, owner: "self" | "opponent", stage: "basic" | "stage1" | "stage2",
//     types: string[], isPokemonEx?: boolean, isTerastal?: boolean,
//     retreatCost: number, zone: "active" | "bench",
//     conditions?: string[]（特殊状態名。例: "poisoned"） }
// 在場エントリの形:
//   { actionId, controller: "self" | "opponent", hostId?: string }
//   hostId は "$host"（どうぐ・特殊エネルギー）では付着先、
//   "$self"（特性）では発生源ポケモン自身の id を指す。

export function buildRegistry(seed, inPlay) {
  const byId = new Map(seed.actions.map((a) => [a.id, a]));
  const entries = [];
  for (const entry of inPlay) {
    const action = byId.get(entry.actionId);
    if (!action || !Array.isArray(action.continuousEffects)) continue;
    for (const effect of action.continuousEffects) {
      entries.push({
        effect,
        actionId: entry.actionId,
        controller: entry.controller,
        hostId: entry.hostId ?? null,
        // 発生源ポケモンの id（sourceZone の判定に使う）。
        // "$self"（特性）では hostId が発生源自身を指すため、それを既定にする。
        sourceId: entry.sourceId ?? entry.hostId ?? null,
      });
    }
  }
  return entries;
}

export function matchesFilter(pokemon, filter) {
  if (!filter) return true;
  for (const [key, value] of Object.entries(filter)) {
    switch (key) {
      case "types":
        if (!value.some((t) => (pokemon.types ?? []).includes(t))) return false;
        break;
      case "stage":
        if (pokemon.stage !== value) return false;
        break;
      case "isPokemonEx":
        if (Boolean(pokemon.isPokemonEx) !== value) return false;
        break;
      case "isBasicPokemon":
        if ((pokemon.stage === "basic") !== value) return false;
        break;
      case "isTerastal":
        if (Boolean(pokemon.isTerastal) !== value) return false;
        break;
      case "hasCondition": {
        // その特殊状態になっているか（v1.2.7で追加）。名前1つ、または
        // 名前の配列（いずれか1つでもなっていれば一致）。
        const wanted = Array.isArray(value) ? value : [value];
        const owned = pokemon.conditions ?? [];
        if (!wanted.some((c) => owned.includes(c))) return false;
        break;
      }
      case "name":
        if (pokemon.name !== value) return false;
        break;
      case "and":
        if (!value.every((f) => matchesFilter(pokemon, f))) return false;
        break;
      case "or":
        if (!value.some((f) => matchesFilter(pokemon, f))) return false;
        break;
      case "not":
        if (matchesFilter(pokemon, value)) return false;
        break;
      default:
        break;
    }
  }
  return true;
}

function relativeOwner(ownerSpec, controller) {
  // TargetSpec.owner（発生源コントローラ基準）を絶対の所有者へ変換する。
  if (ownerSpec === "self") return controller;
  if (ownerSpec === "opponent") return controller === "self" ? "opponent" : "self";
  return ownerSpec; // "both" / "either" はそのまま
}

function ownerCovers(ownerSpec, controller, pokemonOwner) {
  const rel = relativeOwner(ownerSpec, controller);
  return rel === "both" || rel === "either" || rel === pokemonOwner;
}

function targetMatches(entry, pokemon) {
  const { appliesTo } = entry.effect;
  if (appliesTo === "$host" || appliesTo === "$self") {
    return entry.hostId !== null && entry.hostId === pokemon.id;
  }
  if (!ownerCovers(appliesTo.owner, entry.controller, pokemon.owner)) return false;
  if (appliesTo.zone === "active" && pokemon.zone !== "active") return false;
  if (appliesTo.zone === "bench" && pokemon.zone !== "bench") return false;
  // zone: "field" は active / bench の両方を含む。
  return matchesFilter(pokemon, appliesTo.filter);
}

// condition（ConditionExpr）のうち、レジストリ評価で使う "exists" を評価する。
// owner は評価対象プレイヤー。condition.target.owner はそのプレイヤー基準の相対指定。
export function evaluateExistsCondition(condition, owner, pokemons) {
  if (!condition || condition.kind !== "exists") return true;
  const target = condition.target;
  const wanted = target.owner === "self" ? owner
    : target.owner === "opponent" ? (owner === "self" ? "opponent" : "self")
    : target.owner;
  return pokemons.some((p) => {
    if (wanted !== "both" && wanted !== "either" && p.owner !== wanted) return false;
    if (target.zone === "active" && p.zone !== "active") return false;
    if (target.zone === "bench" && p.zone !== "bench") return false;
    return matchesFilter(p, target.filter);
  });
}

function conditionPasses(entry, owner, pokemons) {
  if (!entry.effect.condition) return true;
  return evaluateExistsCondition(entry.effect.condition, owner, pokemons);
}

// 発生源の位置条件（sourceZone、v1.2.7で追加）。
// 省略時と "field" は位置を問わない。"active" / "bench" は、発生源ポケモンが
// そのゾーンにいる間だけ成立する。発生源が盤面に見つからなければ不成立。
function sourceZonePasses(entry, pokemons) {
  const zone = entry.effect.sourceZone;
  if (!zone || zone === "field") return true;
  const source = pokemons.find((p) => p.id === entry.sourceId);
  if (!source) return false;
  return source.zone === zone;
}

// ポケモンチェックで特殊状態がのせるダメカンの規定数（公式ルール）。
export const CHECKUP_BASE_COUNTERS = { poisoned: 1, burned: 2 };

// ポケモンチェックで pokemon が condition によって受けるダメカン数。
// その特殊状態になっていなければ0。規定数に、成立した継続効果
// （modify.field: "checkupDamageCounters"、operation: "add"、
// value.condition が一致するもの）の amount をすべて合算する。
export function checkupDamageCounters(pokemon, condition, registry, pokemons = [pokemon]) {
  if (!(pokemon.conditions ?? []).includes(condition)) return 0;
  let total = CHECKUP_BASE_COUNTERS[condition] ?? 0;
  for (const entry of registry) {
    const { modify } = entry.effect;
    if (!modify || modify.field !== "checkupDamageCounters" || modify.operation !== "add") continue;
    if (!modify.value || modify.value.condition !== condition) continue;
    if (!targetMatches(entry, pokemon)) continue;
    if (!conditionPasses(entry, pokemon.owner, pokemons)) continue;
    if (!sourceZonePasses(entry, pokemons)) continue;
    total += modify.value.amount;
  }
  return total;
}

// 実効にげるコスト。registry は buildRegistry の戻り値、pokemons は盤面全体
// （condition 評価に使う）。
export function effectiveRetreatCost(pokemon, registry, pokemons = [pokemon]) {
  let total = pokemon.retreatCost ?? 0;
  let toZero = false;
  for (const entry of registry) {
    const { modify } = entry.effect;
    if (!modify || modify.field !== "retreatCost") continue;
    if (!targetMatches(entry, pokemon)) continue;
    if (!conditionPasses(entry, pokemon.owner, pokemons)) continue;
    if (modify.operation === "setToZero") toZero = true;
    else if (modify.operation === "add") total += modify.value;
    else if (modify.operation === "set") total = modify.value;
  }
  if (toZero) return 0;
  return Math.max(0, total);
}

// 実効ベンチ上限。owner は評価対象プレイヤー。
export function effectiveBenchLimit(owner, registry, pokemons) {
  let limit = 5;
  for (const entry of registry) {
    const { modify, appliesTo } = entry.effect;
    if (!modify || modify.field !== "benchLimit") continue;
    if (typeof appliesTo === "object" && !ownerCovers(appliesTo.owner, entry.controller, owner)) continue;
    if (!conditionPasses(entry, owner, pokemons)) continue;
    if (modify.operation === "set") limit = modify.value;
    else if (modify.operation === "add") limit += modify.value;
  }
  return limit;
}

// 対象ポケモンに付与されているアクション（grantedAction）の一覧。
export function grantedActions(pokemon, registry, pokemons = [pokemon]) {
  const granted = [];
  for (const entry of registry) {
    const { modify } = entry.effect;
    if (!modify || modify.field !== "grantedAction" || modify.operation !== "add") continue;
    if (!targetMatches(entry, pokemon)) continue;
    if (!conditionPasses(entry, pokemon.owner, pokemons)) continue;
    granted.push({ ...modify.value, fromActionId: entry.actionId });
  }
  return granted;
}

// なみのりビーチの付与アクション（switchActiveWithBench）の試作用評価。
// sides: { self: { active, bench: [] }, opponent: { active, bench: [] } }
// usedPlayers: その番にすでに使ったプレイヤーの Set（scope: "player", period: "turn"）。
export function canUseGrantedSwitch(registry, sides, player, usedPlayers) {
  const side = sides[player];
  if (!side || !side.active) return { available: false, reason: "no-active" };
  const all = Object.values(sides).flatMap((s) => [s.active, ...s.bench]).filter(Boolean);
  const grants = grantedActions(side.active, registry, all)
    .filter((g) => g.action === "switchActiveWithBench");
  if (grants.length === 0) return { available: false, reason: "not-granted" };
  const grant = grants[0];
  if (grant.usageLimit && usedPlayers.has(player)) {
    return { available: false, reason: "already-used-this-turn" };
  }
  const benchFilter = grant.benchTarget?.filter;
  if (!side.bench.some((p) => matchesFilter(p, benchFilter))) {
    return { available: false, reason: "no-bench-target" };
  }
  return { available: true, grant };
}

export function useGrantedSwitch(registry, sides, player, benchPokemonId, usedPlayers) {
  const check = canUseGrantedSwitch(registry, sides, player, usedPlayers);
  if (!check.available) return { switched: false, reason: check.reason };
  const side = sides[player];
  const idx = side.bench.findIndex((p) => p.id === benchPokemonId);
  if (idx < 0) return { switched: false, reason: "bench-not-found" };
  const benchPokemon = side.bench[idx];
  if (!matchesFilter(benchPokemon, check.grant.benchTarget?.filter)) {
    return { switched: false, reason: "bench-type-mismatch" };
  }
  side.bench[idx] = side.active;
  side.bench[idx].zone = "bench";
  side.active = benchPokemon;
  side.active.zone = "active";
  if (check.grant.usageLimit) usedPlayers.add(player);
  return { switched: true, active: side.active, benched: side.bench[idx] };
}
