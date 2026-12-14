import {
  allAttributes,
  type AttackPowerType,
  type Attribute,
  type Attributes,
  type BuildResult,
  type StepTimes,
  type ValueCurve,
} from "../engine/types.ts";
import { getAllocation, getAllocationCount } from "../engine/allocations.ts";
import type { BuildRequest } from "../engine/types.ts";
import type { AppState, SortBy } from "./useAppState.ts";
import { weaponSortName } from "./rowColumns.ts";
import { affinityOptions } from "./uiUtils.ts";
import type { TopN } from "./workerPool.ts";

/**
 * Identifies a request's result: its row (the weapon, which version of its fixed skill, the attack,
 * and the upgrade level)
 */
export const getRequestKey = (request: BuildRequest) => request.row?.id ?? request.weapon;
export const getResultKey = (result: BuildResult) => result.row?.id ?? result.weaponName;

/**
 * @returns the best value achievable at the given character level, or null if the weapon's
 * requirements can't be met by then
 */
export function getValueAtLevel({ startLevel, values }: ValueCurve, level: number) {
  const index = level - startLevel;
  if (index < 0 || values.length === 0) {
    return null;
  }
  return values[Math.min(index, values.length - 1)];
}

/**
 * @returns the curve's no-respec path as a curve of its own (so the level helpers read it), or null
 * if it has none
 */
export function getPathCurve(curve: ValueCurve): ValueCurve | null {
  const { path } = curve;
  return path
    ? { startLevel: curve.startLevel, values: path.values, allocations: path.allocations }
    : null;
}

/**
 * @returns what the no-respec path loses against the best value at a level, as "−x.x%" of it, or
 * null if it loses nothing or under 0.05%. On a local-search (inexact) curve the path can come out
 * above the curve; that's null too.
 */
export function formatNoRespecGap(pathValue: number, value: number) {
  const percent = ((value - pathValue) / value) * 100;
  return percent > 0 && percent.toFixed(1) !== "0.0" ? `−${percent.toFixed(1)}%` : null;
}

/**
 * @returns the leveled attributes that achieve the best value at the given character level, or null
 * if the weapon's requirements can't be met by then
 */
export function getAllocationAtLevel({ startLevel, allocations }: ValueCurve, level: number) {
  const index = level - startLevel;
  const count = allocations ? getAllocationCount(allocations) : 0;
  if (index < 0 || !count) {
    return null;
  }
  return getAllocation(allocations!, Math.min(index, count - 1));
}

/**
 * Status buildup of the chosen attack, or the weapon's own buildup, or per second (with DPS shown),
 * none if the attack's timing isn't known
 */
export function getResultStatus(result: BuildResult, perSecond = false) {
  if (perSecond) return result.attackStatusPerSecond ?? {};
  return result.attackStatus ?? result.statusBuildup;
}

/** @returns the status types that any applicable result builds up (the table has a column for each) */
export function getStatusTypesBuiltUp(results: Iterable<BuildResult>) {
  const builtUp = new Set<AttackPowerType>();
  for (const result of results) {
    if (!result.applicable) continue;
    for (const [type, value] of Object.entries(getResultStatus(result))) {
      if (value) builtUp.add(+type as AttackPowerType);
    }
  }
  return builtUp;
}

/**
 * Damage per point of stamina the chosen attack costs, or DPS per point of
 * stamina (with DPS shown), if its stamina cost is known
 */
export function getDamagePerStamina(result: BuildResult, perSecond = false) {
  const damage = perSecond ? result.attackDps : result.finalValue;
  return damage != null && result.attackStamina ? damage / result.attackStamina : undefined;
}

/**
 * @returns how many of an attack break a stance, counting the one it breaks during (Infinity if the
 * attack does no stance damage), or undefined if the stance (0 if unknown) or the attack's stance
 * damage isn't known
 */
export function getAttacksToBreak(stance: number, attackStance: number | undefined) {
  if (!(stance > 0) || attackStance == null) return undefined;
  // (with a little slack for stance damage that adds up to exactly the stance)
  return attackStance > 0 ? Math.ceil(stance / attackStance - 1e-9) : Infinity;
}

/**
 * Stance damage per point of stamina the chosen attack costs, or stance damage per second per point
 * of stamina (with DPS shown), if both are known
 */
export function getStancePerStamina(result: BuildResult, perSecond = false) {
  const stance = perSecond ? result.attackStancePerSecond : result.attackStance;
  return stance != null && result.attackStamina ? stance / result.attackStamina : undefined;
}

/**
 * When the attack can start again: the end of its chain (from the press, after a loop's opening), or
 * sooner if its last step can be recast before its cycle ends (its effects don't stack). Undefined if
 * a step's length isn't known.
 */
export function getChainTimes(stepTimes: readonly StepTimes[]) {
  let chainTime: number | undefined = stepTimes[0]?.opening ?? 0;
  for (const times of stepTimes) {
    chainTime = chainTime != null && times.cycle != null ? chainTime + times.cycle : undefined;
  }
  const lastTimes = stepTimes[stepTimes.length - 1];
  const recastTime =
    chainTime != null && lastTimes?.recast != null && lastTimes.cycle != null
      ? chainTime - lastTimes.cycle + lastTimes.recast
      : undefined;
  return { chainTime, recastTime };
}

/**
 * Sort keys where a higher number comes first by default
 */
function getSortKey(result: BuildResult, sortBy: SortBy, perSecond: boolean) {
  switch (sortBy) {
    // Per second, the attack's damage, stance, and stamina repeated as fast as possible
    case "total":
      return perSecond ? result.attackDps ?? -Infinity : result.finalValue;
    // Names are compared separately (sortResults)
    case "name":
      return result.finalValue;
    case "level":
      return -result.finalLevel;
    case "stance":
      return (perSecond ? result.attackStancePerSecond : result.attackStance) ?? -Infinity;
    // The lowest stamina cost first
    case "stamina": {
      const stamina = perSecond ? result.attackStaminaPerSecond : result.attackStamina;
      return stamina != null ? -stamina : -Infinity;
    }
    case "damagePerStamina":
      return getDamagePerStamina(result, perSecond) ?? -Infinity;
    case "stancePerStamina":
      return getStancePerStamina(result, perSecond) ?? -Infinity;
    case "potential":
      return result.potential ?? -Infinity;
    // The soonest the attack repeats (or its chain ends) first
    case "repeatTime": {
      if (!result.attackStepTimes) return -Infinity;
      const { chainTime, recastTime } = getChainTimes(result.attackStepTimes);
      const time = recastTime ?? chainTime;
      return time != null ? -time : -Infinity;
    }
    default:
      if (sortBy.startsWith("scaling:")) {
        return result.scaling[sortBy.slice("scaling:".length) as Attribute] ?? 0;
      }
      // The lowest requirement first
      if (sortBy.startsWith("requirement:")) {
        return -(result.requirements[sortBy.slice("requirement:".length) as Attribute] ?? 0);
      }
      return (
        getResultStatus(result, perSecond)[+sortBy.slice("status:".length) as AttackPowerType] ?? 0
      );
  }
}

// (the label separator, which can't be read from the engine's constants before they've loaded)
const affinityTexts = [...affinityOptions.values()].map(({ text }) => text);
const weaponSortByFirstWord = (name: string) => weaponSortName(name, " · ", affinityTexts);

/** One collator for every comparison: localeCompare with options builds one each time (26x slower) */
const nameCollator = new Intl.Collator(undefined, { numeric: true });

/**
 * @param perSecond true to sort by per second values (damage, stance, stamina, and status)
 * @param baseWeaponName the weapon's name without its affinity, as the Weapon column shows it,
 * from the game data; without it, the affinity is read from the name's first word, which sorts a
 * weapon whose own name starts with an affinity's (the Heavy Crossbow) under its second word
 */
export function sortResults(
  results: BuildResult[],
  sortBy: SortBy,
  reverse: boolean,
  perSecond = false,
  baseWeaponName?: (weaponName: string) => string | undefined,
) {
  const weaponSort = (result: BuildResult, name: string) => {
    const base = baseWeaponName?.(result.weaponName);
    return base ?? weaponSortByFirstWord(name);
  };
  return [...results].sort((a, b) => {
    if (a.applicable !== b.applicable) return +b.applicable - +a.applicable;
    // Alphabetically, A to Z first
    if (sortBy === "name") {
      // (by the weapon column, then the row's whole name with its upgrade level: +9 before +10)
      const nameA = a.row?.name ?? a.weaponName;
      const nameB = b.row?.name ?? b.weaponName;
      const order =
        nameCollator.compare(weaponSort(a, nameA), weaponSort(b, nameB)) ||
        nameCollator.compare(nameA, nameB);
      if (order) return reverse ? -order : order;
      return b.finalValue - a.finalValue;
    }
    const keyA = getSortKey(a, sortBy, perSecond);
    const keyB = getSortKey(b, sortBy, perSecond);
    if (keyA !== keyB) return reverse ? keyA - keyB : keyB - keyA;
    return b.finalValue - a.finalValue;
  });
}

/** The columns whose being hidden decides how results are sorted */
type SortColumns = Pick<
  AppState,
  | "sortBy"
  | "showStance"
  | "showStamina"
  | "showDamagePerStamina"
  | "showStancePerStamina"
  | "showPotential"
>;

/**
 * Whether the sort column is hidden: then results are sorted by the highest total first
 * @param statusShown whether a status column (by its sortBy) is shown
 */
export function isSortHidden(
  { sortBy, ...shown }: SortColumns,
  statusShown: (sortBy: SortBy) => boolean,
) {
  return (
    (sortBy === "stance" && !shown.showStance) ||
    (sortBy === "stamina" && !shown.showStamina) ||
    (sortBy === "damagePerStamina" && !shown.showDamagePerStamina) ||
    (sortBy === "stancePerStamina" && !shown.showStancePerStamina) ||
    (sortBy === "potential" && !shown.showPotential) ||
    (sortBy.startsWith("status:") && !statusShown(sortBy))
  );
}

/** The table's sort: by the sort column, unless it's hidden */
export const getTableSort = (
  { sortBy, reverse }: Pick<AppState, "sortBy" | "reverse">,
  hidden: boolean,
  showDps: boolean,
): Omit<TopN, "count"> =>
  hidden
    ? { sortBy: "total", reverse: false, perSecond: false }
    : { sortBy, reverse, perSecond: showDps };

/** @returns the results as the table has them: sorted, and with top N, only the first applicable */
export function getTableResults(
  results: BuildResult[],
  { sortBy, reverse, perSecond }: Omit<TopN, "count">,
  topN: AppState["weaponFilters"]["topN"],
) {
  const sorted = sortResults(results, sortBy, reverse, perSecond);
  return topN.enabled
    ? sorted.filter((result) => result.applicable).slice(0, Math.max(topN.value, 1))
    : sorted;
}

/** What the rows have in common about how far they level: each field is undefined if they differ */
export interface SharedOutcome {
  finalLevel?: number;
  levels?: number;
  reason?: BuildResult["reason"];
}

/**
 * The final stats' columns: the stats some applicable row changes from its start or has
 * different from the table's (a pinned row's start can differ), or whose requirement it doesn't
 * meet. A stat no row touches reads the same as the planned stats on every
 * row, so it gets no column. Every stat if none qualifies, so a table that levels nothing still
 * shows its stats.
 */
export function getStatColumns(
  pinned: readonly { result: BuildResult; startAttributes: Attributes }[],
  rows: readonly BuildResult[],
  startAttributes: Attributes,
): readonly Attribute[] {
  const used = new Set<Attribute>();
  const check = (result: BuildResult, start: Attributes) => {
    if (!result.applicable) return;
    for (const attribute of allAttributes) {
      if (
        result.attributes[attribute] !== start[attribute] ||
        result.attributes[attribute] !== startAttributes[attribute] ||
        result.ineffectiveAttributes.includes(attribute)
      ) {
        used.add(attribute);
      }
    }
  };
  for (const row of pinned) check(row.result, row.startAttributes);
  for (const result of rows) check(result, startAttributes);
  return used.size === 0 ? allAttributes : allAttributes.filter((attribute) => used.has(attribute));
}

/**
 * The scaling or requirement columns: the stats in which some applicable row has a value (not
 * zero). None if no row has any, so the group gets no columns.
 */
export function getValueColumns(
  results: readonly BuildResult[],
  values: (result: BuildResult) => Partial<Record<Attribute, number>>,
): readonly Attribute[] {
  const used = new Set<Attribute>();
  for (const result of results) {
    if (!result.applicable) continue;
    const row = values(result);
    for (const attribute of allAttributes) if (row[attribute]) used.add(attribute);
  }
  return allAttributes.filter((attribute) => used.has(attribute));
}

/**
 * The final level, levels gained, and reason for stopping that every applicable row shares (rows
 * without a result don't count). A field is undefined where the rows differ, or if there are no
 * applicable rows.
 */
export function sharedOutcome(
  rows: readonly Pick<BuildResult, "applicable" | "finalLevel" | "levels" | "reason">[],
): SharedOutcome {
  let first: typeof rows[number] | undefined;
  let sameLevel = true;
  let sameReason = true;
  for (const row of rows) {
    if (!row.applicable) continue;
    if (!first) {
      first = row;
      continue;
    }
    if (row.finalLevel !== first.finalLevel || row.levels !== first.levels) sameLevel = false;
    if (row.reason !== first.reason) sameReason = false;
  }
  if (!first) return {};
  return {
    ...(sameLevel && { finalLevel: first.finalLevel, levels: first.levels }),
    ...(sameReason && { reason: first.reason }),
  };
}
