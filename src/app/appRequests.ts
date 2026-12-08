/**
 * The optimizer's requests for the app's settings, worked out from the settings and the game data
 * step by step: App memoizes each step (so requests only change when their settings do), and
 * getAppRequests does them all at once (for the MCP server, which has no page)
 */
import {
  allAttributes,
  AttackPowerType,
  WeaponType,
  type Attribute,
  type Attributes,
} from "../calculator/calculator.ts";
import type { Weapon } from "../calculator/weapon.ts";
import { maxRegularUpgradeLevel, scadutreeBlessingRates } from "../optimizer/build.ts";
import {
  getCharacterLevel,
  getPlannedStats,
  startingClasses,
  type Stats,
} from "../optimizer/startingClasses.ts";
import { passesFilters } from "./filters.ts";
import type { AmmoGroup } from "./useAmmo.ts";
import type { EnemyArea } from "./useEnemies.ts";
import type { AppState } from "./useAppState.ts";
import { fixedSkillsChoice, getAshChoices, parseAshChoice, type Ashes } from "./useAshes.ts";
import { isBuffable, type Buffable } from "./useBuffable.ts";
import { getNgPlusStanceRate } from "./useEnemies.ts";
import {
  getBuffEffects,
  getBuffKey,
  getBuffStats,
  getSpellScalingAttribute,
  isWeaponOnlyBuff,
  type Buff,
} from "./useBuffs.ts";
import {
  allAttacks,
  getAttackData,
  riposteAttacks,
  type ChainLimit,
  type Movesets,
} from "./useMovesets.ts";
import { getBuffSelection, getTableRequests, getWeaponRequestBuilder } from "./weaponRequests.ts";

/** All the game data requests are built from */
export interface GameData {
  weapons: readonly Weapon[];
  buffs: readonly Buff[];
  ammo: readonly AmmoGroup[];
  ashes: Ashes;
  enemyAreas: readonly EnemyArea[];
  movesets: Movesets;
  buffable: Buffable;
}

/** Whether the Scadutree Blessing applies: a picked enemy decides (only in the Realm of Shadow) */
export const getScadutreeBlessing = ({
  enemyKey,
  enemyInRealmOfShadow,
  scadutreeBlessing,
}: Pick<AppState, "enemyKey" | "enemyInRealmOfShadow" | "scadutreeBlessing">) =>
  enemyKey != null && enemyInRealmOfShadow != null ? enemyInRealmOfShadow : scadutreeBlessing;

export const getScadutreeBlessingRate = (applies: boolean, level: number) =>
  applies ? scadutreeBlessingRates[level] ?? 1 : 1;

export const getSelectedBuffs = (buffs: readonly Buff[], keys: readonly string[]) =>
  buffs.filter((buff) => keys.includes(getBuffKey(buff)));

/**
 * Weapons' passives, by weapon name. A weapon's passive (e.g. Freyja's Greatsword's for Redmane
 * skills) applies in either hand, so to the weapon itself too, but not twice when the off-hand
 * weapon is the same one. Ones with a condition (e.g. the Madding Hand's, after madness nearby) are
 * active weapon effects, picked separately like other buffs.
 */
export const getPassives = (buffs: readonly Buff[]) =>
  new Map(buffs.filter((buff) => buff.kind === "offhand").map((buff) => [buff.name, buff]));

/** Staves and seals for weapon buff spells that scale with them (one of each) */
export const getCatalysts = (weapons: readonly Weapon[]) =>
  weapons.filter(
    (weapon, index) =>
      (weapon.sorceryTool || weapon.incantationTool) &&
      weapons.findIndex((other) => other.weaponName === weapon.weaponName) === index,
  );

/**
 * @returns the chosen catalyst if it can cast the weapon buff, and the requirements for casting it:
 * the catalyst's and spell's, whichever is higher
 */
export function getCasting(
  catalysts: readonly Weapon[],
  catalystName: string,
  weaponBuff: Buff | undefined,
): { catalyst?: Weapon; castingRequirements?: Partial<Record<Attribute, number>> } {
  const spellScaling = weaponBuff && getSpellScalingAttribute([weaponBuff]);
  if (!spellScaling) return {};
  const catalyst = catalysts.find(
    (weapon) =>
      weapon.weaponName === catalystName &&
      (spellScaling === "int" ? weapon.sorceryTool : weapon.incantationTool),
  );
  const castingRequirements: Partial<Record<Attribute, number>> = {};
  for (const requirements of [catalyst?.requirements ?? {}, weaponBuff.requirements ?? {}]) {
    for (const [attribute, value] of Object.entries(requirements) as [Attribute, number][]) {
      castingRequirements[attribute] = Math.max(castingRequirements[attribute] ?? 0, value);
    }
  }
  return { catalyst, castingRequirements };
}

/** @returns the damage stats of the stats */
export function getAttributes(stats: Stats) {
  const attributes = {} as Attributes;
  for (const attribute of allAttributes) attributes[attribute] = stats[attribute];
  return attributes;
}

/** The picked weapon names that exist (saved ones that aren't are ignored) */
export function getValidSelectedWeapons(
  weapons: readonly Pick<Weapon, "weaponName">[],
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
  weapons: readonly Pick<Weapon, "weaponName" | "weaponType" | "sorceryTool" | "incantationTool">[],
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

/** One version of each picked weapon, for which attacks and skills they can use */
export function getPickedWeaponList(
  weapons: readonly Weapon[],
  pickedWeapons: ReadonlySet<string>,
) {
  const byName = new Map<string, Weapon>();
  for (const weapon of weapons) {
    if (pickedWeapons.has(weapon.weaponName) && !byName.has(weapon.weaponName)) {
      byName.set(weapon.weaponName, weapon);
    }
  }
  return [...byName.values()];
}

/**
 * Attacks some picked weapon has (all of them with none picked). With an enemy picked, only the
 * ripostes it can take are offered.
 */
export const getAttackChoices = (
  enemyRipostes: AppState["enemyRipostes"],
  pickedWeaponList: readonly Weapon[],
  movesets: Movesets,
) =>
  allAttacks.filter(
    (attackName) =>
      (!enemyRipostes || !riposteAttacks.has(attackName) || enemyRipostes.includes(attackName)) &&
      (!pickedWeaponList.length ||
        pickedWeaponList.some(
          (weapon) =>
            !!getAttackData(movesets, weapon, attackName, false, 0.5) ||
            !!getAttackData(movesets, weapon, attackName, true, 0.5),
        )),
  );

/** The picked attacks that are choices: a riposte the picked enemy can't take becomes one it can */
export const getChosenAttacks = (
  savedAttacks: AppState["attacks"],
  attackChoices: readonly AppState["attacks"][number][],
): AppState["attacks"] => [
  ...new Set(
    savedAttacks.flatMap((attackName): AppState["attacks"][number][] =>
      attackChoices.includes(attackName)
        ? [attackName]
        : riposteAttacks.has(attackName)
        ? attackChoices.filter((choice) => riposteAttacks.has(choice)).slice(0, 1)
        : [],
    ),
  ),
];

/** The picked upgrade levels, each once, lowest first */
export const getUpgradeLevels = (savedUpgradeLevels: readonly number[]) =>
  [...new Set(savedUpgradeLevels)]
    .filter((level) => level >= 0 && level <= maxRegularUpgradeLevel)
    .sort((a, b) => a - b);

/**
 * Skills some picked weapon can use: an Ash of War it can take, or its own built-in skill (all of
 * them with none picked). Weapons with a fixed skill use it whichever is picked.
 */
export function getUsableAshChoices(
  allAshChoices: ReturnType<typeof getAshChoices>,
  pickedWeaponList: readonly Weapon[],
  ashes: Ashes,
) {
  if (!pickedWeaponList.length) return allAshChoices;
  const usable = new Set<string>();
  for (const weapon of pickedWeaponList) {
    const info = ashes.weapons[weapon.weaponName];
    if (!info?.canChange) continue;
    usable.add(info.skill);
    for (const ash of ashes.ashes) {
      if (ash.mounts.includes(weapon.weaponType)) usable.add(ash.name);
    }
  }
  return allAshChoices.filter(({ value }) => usable.has(parseAshChoice(value)[0]));
}

/** The picked skills that are choices */
export const getChosenAshes = (
  savedAshesOfWar: readonly string[],
  ashChoices: ReturnType<typeof getAshChoices>,
) =>
  savedAshesOfWar.filter(
    (choice) => choice === fixedSkillsChoice || ashChoices.some(({ value }) => value === choice),
  );

/**
 * The enemy's defenses for the requests: each hit's physical damage type picks which physical
 * negation applies, and standard is only used for a weapon without attack data
 */
export const getEnemyDefenses = ({
  defenses,
  physicalNegation,
}: Pick<AppState, "defenses" | "physicalNegation">) => ({
  ...defenses,
  [AttackPowerType.PHYSICAL]: {
    defense: defenses[AttackPowerType.PHYSICAL].defense,
    negation: physicalNegation.standard,
  },
});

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
export function getOffhandWeaponData<W extends Pick<Weapon, "weaponName" | "affinityId">>(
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

/**
 * Weapon buffs the off hand weapon can take: greases and spells if it can be buffed, Ashes of War's
 * if it can take the Ash of War
 */
export function getOffhandBuffChoices(
  offhandWeaponData: Weapon | undefined,
  { buffs, buffable, ashes }: Pick<GameData, "buffs" | "buffable" | "ashes">,
) {
  if (!offhandWeaponData) return [];
  return buffs.filter((buff) => {
    if (buff.type !== "weapon" || isWeaponOnlyBuff(buff)) return false;
    if (buff.kind !== "skill") return isBuffable(buffable, offhandWeaponData);
    const ash = ashes.ashes.find((candidate) => candidate.name === buff.name);
    return (
      !!ashes.weapons[offhandWeaponData.weaponName]?.canChange &&
      !!ash &&
      ash.mounts.includes(offhandWeaponData.weaponType) &&
      ash.affinities.includes(offhandWeaponData.affinityId)
    );
  });
}

/** The off hand weapon's buff's effects, if it has one it can take */
export function getOffhandBuffEffects(
  offhandBuffChoices: readonly Buff[],
  { offhandBuff, stackTier, health }: Pick<AppState, "offhandBuff" | "stackTier" | "health">,
) {
  const buff = offhandBuffChoices.find((choice) => getBuffKey(choice) === offhandBuff);
  return buff
    ? getBuffEffects([buff], stackTier, health).map((effect) => ({
        ...effect,
        hand: "off" as const,
      }))
    : [];
}

/** Chains cut short, if set */
export const getChainLimit = ({
  chainLimit,
}: Pick<AppState, "chainLimit">): ChainLimit | undefined =>
  chainLimit.mode === "steps"
    ? { steps: chainLimit.steps }
    : chainLimit.mode === "seconds"
    ? { seconds: chainLimit.seconds }
    : undefined;

const pick = <K extends keyof AppState>(state: AppState, keys: readonly K[]) =>
  Object.fromEntries(keys.map((key) => [key, state[key]])) as Pick<AppState, K>;

/** The settings weapons' requests take as they are */
const weaponRequestSettings = [
  "chainWeight",
  "sumChains",
  "physicalNegation",
  "criticalEffects",
  "hpBurnDamageRate",
  "enemyTypes",
  "offhandUpgradeLevel",
  "catalystUpgradeLevel",
  "equipWeight",
  "stackTier",
  "health",
  "objective",
  "limits",
  "fastMode",
  "meetRequirements",
] as const;

/**
 * @returns the table's requests for the settings (before top N), the request builder for one
 * weapon (e.g. a pinned row's), and whether a weapon was left out because it has none of the chosen
 * attacks or skills
 */
export function getAppRequests(state: AppState, data: GameData) {
  const { weapons, buffs, ammo, ashes, movesets, buffable } = data;
  const selectedBuffs = getSelectedBuffs(buffs, state.buffs);
  const buffSelection = getBuffSelection(selectedBuffs, state.stackTier, state.health);
  const validSelectedWeapons = getValidSelectedWeapons(weapons, state.selectedWeapons);
  const pickedWeaponList = getPickedWeaponList(
    weapons,
    getPickedWeapons(weapons, validSelectedWeapons, state.weaponTypes),
  );
  const attackChoices = getAttackChoices(state.enemyRipostes, pickedWeaponList, movesets);
  const ashChoices = getUsableAshChoices(getAshChoices(ashes), pickedWeaponList, ashes);
  const attacks = getChosenAttacks(state.attacks, attackChoices);
  const ashesOfWar = getChosenAshes(state.ashesOfWar, ashChoices);
  const attackActive = state.objective !== "spellScaling";
  const plan = getPlan(state);
  const offhandWeaponData = getOffhandWeaponData(
    weapons,
    state.offhandWeapon,
    state.offhandAffinityId,
  );
  const { catalyst, castingRequirements } = getCasting(
    getCatalysts(weapons),
    state.catalyst,
    buffSelection.weaponBuff,
  );
  const getWeaponRequests = getWeaponRequestBuilder({
    ...pick(state, weaponRequestSettings),
    ...buffSelection,
    catalyst,
    castingRequirements,
    movesets,
    buffable,
    ashes,
    limit: getChainLimit(state),
    countedEnemyHp: state.enemyHp > 0 ? state.enemyHp : undefined,
    stanceDamageRate: state.stanceDamageRate * getNgPlusStanceRate(state.ngPlus),
    scadutreeBlessingRate: getScadutreeBlessingRate(
      getScadutreeBlessing(state),
      state.scadutreeBlessingLevel,
    ),
    offhandWeaponData,
    offhandBuffEffects: getOffhandBuffEffects(
      getOffhandBuffChoices(offhandWeaponData, data),
      state,
    ),
    showRowLabels: attackActive && attacks.length + ashesOfWar.length > 0,
    ashLabels: new Map(ashChoices.map(({ value, label }) => [value, label])),
    bonusAttributes: getBuffStats(selectedBuffs),
    classAttributes: getAttributes(startingClasses[state.startingClass]),
    selectedBuffs,
    passives: getPassives(buffs),
    attackActive,
    enemyDefenses: getEnemyDefenses(state),
    planLevel: getCharacterLevel(plan),
    planAttributes: getAttributes(plan),
    startLevel: getCharacterLevel(state.stats),
  });
  const { unfilteredRequests, movesetsMissing } = getTableRequests({
    ...pick(state, ["affinityIds", "selectedAmmo", "onlyBuffable", "weaponTypes", "grips"]),
    weapons,
    validSelectedWeapons,
    ammo,
    buffable,
    ashes,
    getWeaponRequests,
    attackActive,
    attacks,
    ashesOfWar,
    upgradeLevels: getUpgradeLevels(state.upgradeLevels),
  });
  // Filtered before optimizing, so weapons filtered out aren't calculated at all
  const requests = unfilteredRequests.filter((request) =>
    passesFilters(request, state.weaponFilters, movesets),
  );
  return { requests, getWeaponRequests, movesetsMissing, plan };
}
