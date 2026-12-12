/**
 * The page's settings worked out step by step for its pickers, which App memoizes so each only
 * changes when its settings do (the requests themselves are built in Rust, see rustRequests.ts)
 */
import { getChosenAttacks as getChosenAttacksJs, getPlannedStats } from "../engine/engine.ts";
import { fixedSkillsChoice, maxRegularUpgradeLevel, startingClasses } from "../engine/constants.ts";
import type { WeaponSummary } from "../engine/pageData.ts";
import { allAttributes, WeaponType, type Attributes, type Stats } from "../engine/types.ts";
import type { AppState } from "./useAppState.ts";

/** Whether the Scadutree Blessing applies: a picked enemy decides (only in the Realm of Shadow) */
export const getScadutreeBlessing = ({
  enemyKey,
  enemyInRealmOfShadow,
  scadutreeBlessing,
}: Pick<AppState, "enemyKey" | "enemyInRealmOfShadow" | "scadutreeBlessing">) =>
  enemyKey != null && enemyInRealmOfShadow != null ? enemyInRealmOfShadow : scadutreeBlessing;

/** @returns the damage stats of the stats */
export function getAttributes(stats: Stats) {
  const attributes = {} as Attributes;
  for (const attribute of allAttributes) attributes[attribute] = stats[attribute];
  return attributes;
}

/** The picked weapon names that exist (saved ones that aren't are ignored) */
export function getValidSelectedWeapons(
  weapons: readonly Pick<WeaponSummary, "weaponName">[],
  selected: readonly string[],
) {
  const weaponNames = new Set(weapons.map((weapon) => weapon.weaponName));
  return selected.filter((name) => weaponNames.has(name));
}

/**
 * Weapons picked by name or type, for buffs only some weapons get (their own skills'). Weapons that
 * can cast count as staves or seals, like in the weapon selection.
 */
export function getPickedWeapons(
  weapons: readonly Pick<
    WeaponSummary,
    "weaponName" | "weaponType" | "sorceryTool" | "incantationTool"
  >[],
  validSelectedWeapons: readonly string[],
  weaponTypes: readonly WeaponType[],
) {
  const types = new Set(weaponTypes);
  return new Set([
    ...validSelectedWeapons,
    ...weapons
      .filter(
        (weapon) =>
          types.has(weapon.weaponType) ||
          (weapon.sorceryTool && types.has(WeaponType.GLINTSTONE_STAFF)) ||
          (weapon.incantationTool && types.has(WeaponType.SACRED_SEAL)),
      )
      .map((weapon) => weapon.weaponName),
  ]);
}

/** The picked attacks that are choices: a riposte the picked enemy can't take becomes one it can */
export const getChosenAttacks = (
  savedAttacks: AppState["attacks"],
  attackChoices: readonly AppState["attacks"][number][],
): AppState["attacks"] => getChosenAttacksJs(savedAttacks, attackChoices);

/** The picked upgrade levels, each once, lowest first */
export const getUpgradeLevels = (savedUpgradeLevels: readonly number[]) =>
  [...new Set(savedUpgradeLevels)]
    .filter((level) => level >= 0 && level <= maxRegularUpgradeLevel)
    .sort((a, b) => a - b);

/** The picked skills that are choices */
export const getChosenAshes = (
  savedAshesOfWar: readonly string[],
  ashChoices: readonly { value: string; label: string }[],
) =>
  savedAshesOfWar.filter(
    (choice) => choice === fixedSkillsChoice || ashChoices.some(({ value }) => value === choice),
  );

/**
 * The stats the optimizer starts from: the planned ones, which may be above the current level
 * (levels to gain first) or below it (a respec, freeing levels that cost no runes)
 */
export const getPlan = ({
  stats,
  plannedStats,
  startingClass,
}: Pick<AppState, "stats" | "plannedStats" | "startingClass">) =>
  getPlannedStats(stats, plannedStats, startingClasses[startingClass]);

/** The powerstance off hand weapon picked, in its affinity (or another if it has none) */
export function getOffhandWeaponData<W extends Pick<WeaponSummary, "weaponName" | "affinityId">>(
  weapons: readonly W[],
  offhandWeaponName: string | null,
  offhandAffinityId: number | null,
) {
  const versions = weapons.filter((weapon) => weapon.weaponName === offhandWeaponName);
  return (
    versions.find((weapon) => weapon.affinityId === offhandAffinityId) ??
    versions.find((weapon) => weapon.affinityId === 0) ??
    versions[0]
  );
}
