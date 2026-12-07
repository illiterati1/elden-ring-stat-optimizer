import getWeaponAttack, {
  adjustAttributesForTwoHanding,
  allAttributes,
  allDamageTypes,
  allStatusTypes,
  AttackPowerType,
  type Attribute,
  type Attributes,
  type EnemyType,
  type EnemyTypeRates,
  getAttributeScaling,
  getEnemyTypeRate,
  getLevelAttack,
  getLevelScalingRates,
  getLevelScalings,
  type Weapon,
  type WeaponLevelOverride,
  type WeaponReinforce,
  WeaponType,
} from "../calculator/calculator.ts";
import { wikiUrl } from "../calculator/weapon.ts";
import type { Defenses, PhysicalType } from "./defense.ts";
import {
  getAllocation,
  getAllocationCount,
  packAllocations,
  sliceAllocations,
  type PackedAllocations,
} from "./allocations.ts";
import { applyLimits, type LimitReason, type Limits } from "./limits.ts";
import { getCumulativeLevelUpCosts, maxCharacterLevel } from "./runes.ts";
import {
  evaluateObjective,
  getAttackScaling,
  getBreakdown,
  getEffectiveAttributes,
  getHitDamage,
  maxAttributeValue,
  optimizeAttributes,
  type AttackHit,
  type BreakdownRow,
  type Objective,
  type OptimizeOptions,
  type ScalingSource,
} from "./optimizer.ts";

/** Finds the best attributes at every level, e.g. optimizeAttributes or a cached version of it */
export type CurveFinder = typeof optimizeAttributes;

export const maxRegularUpgradeLevel = 25;
export const maxSpecialUpgradeLevel = 10;

/**
 * The Scadutree Blessing's damage multiplier against enemies by level (SpEffectParam
 * 20000100-20000120 atkEnemyDmgCorrectRate), applied in the Realm of Shadow
 */
export const scadutreeBlessingRates = [
  1, 1.1, 1.2, 1.25, 1.3, 1.35, 1.425, 1.5, 1.55, 1.6, 1.65, 1.75, 1.85, 1.875, 1.9, 1.925, 1.95,
  1.975, 2, 2.025, 2.05,
] as const;

/**
 * @param regularUpgradeLevel the upgrade level of a regular weapon
 * @returns the corresponding upgrade level for a somber weapon
 */
export function toSpecialUpgradeLevel(regularUpgradeLevel: number) {
  // For in between levels with no exact equivalent, round down
  return Math.floor(
    (regularUpgradeLevel + 0.5) * (maxSpecialUpgradeLevel / maxRegularUpgradeLevel),
  );
}

export function getWeaponUpgradeLevel(weapon: Weapon, regularUpgradeLevel: number) {
  const { maxUpgradeLevel } = weapon;
  if (maxUpgradeLevel === maxSpecialUpgradeLevel) {
    return toSpecialUpgradeLevel(regularUpgradeLevel);
  }
  return Math.min(regularUpgradeLevel, maxUpgradeLevel);
}

/** No reinforce tables, for a weapon whose upgrade levels used are all in its levelOverrides */
const noReinforce: WeaponReinforce = { attackRates: new Float64Array(0), scalingRates: [] };

/** Each weapon with only some upgrade levels (withOnlyLevel), by the level kept */
const weaponsWithOnlyLevels = new WeakMap<Weapon, Map<number, Weapon>>();

/**
 * @returns the weapon with its attack and scaling only at the upgrade level and at +0 (whose scaling
 * getAttributeScaling divides by), as levelOverrides, instead of its reinforce type's tables for
 * every level. The same object for the same weapon and level.
 */
function withOnlyLevel(weapon: Weapon, upgradeLevel: number): Weapon {
  let byLevel = weaponsWithOnlyLevels.get(weapon);
  if (!byLevel) weaponsWithOnlyLevels.set(weapon, (byLevel = new Map()));
  let trimmed = byLevel.get(upgradeLevel);
  if (!trimmed) {
    const atLevel = (level: number): WeaponLevelOverride => ({
      attack: getLevelAttack(weapon, level),
      attributeScaling: getLevelScalings(weapon, level),
      attributeScalingRates: getLevelScalingRates(weapon, level),
    });
    const { statusAttack: _statusAttack, attackAdditions: _attackAdditions, ...rest } = weapon;
    trimmed = {
      ...rest,
      reinforce: noReinforce,
      levelOverrides: { 0: atLevel(0), [upgradeLevel]: atLevel(upgradeLevel) },
    };
    byLevel.set(upgradeLevel, trimmed);
  }
  return trimmed;
}

/**
 * @returns the request with its weapons (main, off hand, catalyst) holding only the upgrade levels
 * optimizeBuild reads, so it's about a quarter smaller to send to a worker than with the reinforce
 * tables for every level
 */
export function withUsedLevelsOnly(request: BuildRequest): BuildRequest {
  const { weapon, regularUpgradeLevel, offhand, catalyst, catalystUpgradeLevel } = request;
  return {
    ...request,
    weapon: withOnlyLevel(weapon, getWeaponUpgradeLevel(weapon, regularUpgradeLevel)),
    ...(offhand && {
      offhand: {
        ...offhand,
        weapon: withOnlyLevel(
          offhand.weapon,
          getWeaponUpgradeLevel(offhand.weapon, offhand.regularUpgradeLevel),
        ),
      },
    }),
    ...(catalyst && {
      catalyst: withOnlyLevel(
        catalyst,
        getCatalystUpgradeLevel(catalyst, catalystUpgradeLevel ?? maxRegularUpgradeLevel),
      ),
    }),
  };
}

/**
 * The multiplier to flat attack added to a weapon's base attack (ReinforceParamWeapon baseAtkRate):
 * 1 at +0 up to 4 when fully upgraded, for both regular and somber weapons
 */
export function getBaseAttackRate(weapon: Weapon, upgradeLevel: number) {
  const { maxUpgradeLevel } = weapon;
  return maxUpgradeLevel > 0 ? 1 + (3 * upgradeLevel) / maxUpgradeLevel : 1;
}

/** A catalyst's own upgrade level is at most its highest (e.g. 10 for a somber one) */
const getCatalystUpgradeLevel = (catalyst: Weapon, catalystUpgradeLevel: number) =>
  Math.min(catalystUpgradeLevel, catalyst.maxUpgradeLevel);

/**
 * @returns a weapon that scales every damage type like the catalyst's spell scaling, counting only
 * one stat's part of it (e.g. a seal's Faith for Electrify Armament), for a weapon buff's flat
 * attack. Its scaling is the catalyst's at its upgrade level, at every upgrade level of the weapon,
 * so it can be used as a term's weapon.
 */
export function getSpellBuffWeapon(
  weapon: Weapon,
  catalyst: Weapon,
  catalystUpgradeLevel: number,
  attribute: Attribute,
): Weapon {
  const upgradeLevel = getCatalystUpgradeLevel(catalyst, catalystUpgradeLevel);
  const spellType = catalyst.sorceryTool ? AttackPowerType.MAGIC : AttackPowerType.HOLY;
  const scaling = getAttributeScaling(catalyst, upgradeLevel, spellType, attribute);
  return {
    ...weapon,
    name: `${catalyst.name} ${attribute} +${upgradeLevel}`,
    requirements: {},
    attackElementCorrect: Object.fromEntries(
      allDamageTypes.map((damageType) => [damageType, { [attribute]: true }]),
    ),
    calcCorrectGraphs: Object.fromEntries(
      allDamageTypes.map((damageType) => [damageType, catalyst.calcCorrectGraphs[spellType]]),
    ) as Weapon["calcCorrectGraphs"],
    fixedScaling: { [attribute]: scaling },
    // Only overridden attack is kept: the scaling is the catalyst's at every level
    levelOverrides:
      weapon.levelOverrides &&
      Object.fromEntries(
        Object.entries(weapon.levelOverrides).map(([level, override]) => [
          level,
          override?.attack && { attack: override.attack },
        ]),
      ),
  };
}

/** @returns the weapon with its attack or scaling at an upgrade level replaced (levelOverrides) */
function withLevelOverride(
  weapon: Weapon,
  upgradeLevel: number,
  override: WeaponLevelOverride,
): Weapon {
  return {
    ...weapon,
    levelOverrides: {
      ...weapon.levelOverrides,
      [upgradeLevel]: { ...weapon.levelOverrides?.[upgradeLevel], ...override },
    },
  };
}

export interface BuildRequest {
  weapon: Weapon;
  regularUpgradeLevel: number;
  twoHanding: boolean;
  /**
   * The level of the planned stats the optimizer starts from. Limits on levels are relative to
   * this level.
   */
  startLevel: number;
  /**
   * The character's actual level. Levels below it are already owned (e.g. when respeccing into
   * a plan with a lower level), so they cost no runes. Defaults to startLevel.
   */
  currentLevel?: number;
  /** Planned damage attributes to start from */
  attributes: Attributes;
  /**
   * The starting class's damage attributes, the lowest they can be, for the value at the weapon's
   * requirements (BuildResult potential). Defaults to 1 each.
   */
  classAttributes?: Attributes;
  bonusAttributes: Attributes;
  objective: Objective;
  defenses?: Defenses;
  motionValue?: number;
  limits: Limits;
  /** Level up to the weapon's requirements before optimizing */
  meetRequirements?: boolean;
  /** A chosen attack, whose hits' damage is optimized instead of attack power */
  attack?: AttackData;
  /** Enemy negation for each physical type, used with an attack */
  physicalNegation?: Record<PhysicalType, number>;
  /** The enemy's max HP, for hits that do a percentage of it (e.g. black flame), if known */
  enemyHp?: number;
  /**
   * What the enemy's own animations do to it when critical hits play them, e.g. Crucible Knights'
   * ×0.7 or flying dragons' 6% of max HP on a large riposte
   */
  criticalEffects?: CriticalEffects;
  /** The enemy's stance damage multiplier, e.g. 0.2 for ancient dragons */
  stanceDamageRate?: number;
  /** The enemy's multiplier for burns (HpDamage burn), e.g. 0.5 for Rellana (NpcParam hpBurnDamageRate) */
  hpBurnDamageRate?: number;
  /** The enemy's types, for weapons and buffs that do more damage to them (e.g. dragons) */
  enemyTypes?: readonly EnemyType[];
  /** The Scadutree Blessing's damage multiplier (scadutreeBlessingRates), if it applies */
  scadutreeBlessingRate?: number;
  /**
   * The off hand weapon for a powerstance attack's hits with the left hand (AttackDataHit leftHand),
   * if not the same weapon: its upgrade level (on the regular scale, like regularUpgradeLevel) and
   * base stance
   */
  offhand?: {
    weapon: Weapon;
    regularUpgradeLevel: number;
    stanceBase: number;
  };
  /** Effects of the player's buffs (talismans, tears, etc.), applied to the hits they apply to */
  buffs?: readonly BuffEffect[];
  /**
   * Only optimize the level the level and rune limits stop at, rather than every level (faster, but
   * there's no curve, and the minimum gain and target value limits don't apply)
   */
  fast?: boolean;
  /**
   * Only work out the value with the given attributes, without the optimizer: no levels are gained
   * (not even to meet requirements), and the curve is that one value. For a table row's assumed
   * stats.
   */
  fixedAttributes?: boolean;
  /** Also give the chosen attack's damage per second at every level (ValueCurve dps), for the chart */
  dpsCurve?: boolean;
  /** If set, the weapon isn't calculated, and this is shown instead (e.g. a bow with no arrows) */
  unavailableReason?: string;
  /** A note about the buffs applied, shown with the result */
  buffNote?: string;
  /** Which version of the weapon's fixed skill this is, if it has several */
  skillVariant?: { label: string; short: string };
  /** Which table row this is for (its key, and the name it's shown with), given back with the result */
  row?: { id: string; name: string };
  /**
   * Equip weight besides the weapon's (and the off hand weapon's when powerstancing), for buffs that
   * shrink with it (the Blue Dancer Charm)
   */
  equipWeight?: number;
  /**
   * The catalyst a weapon buff spell is cast with, whose spell scaling multiplies the buff's flat
   * attack (effects with spellScaling)
   */
  catalyst?: Weapon;
  /** The catalyst's own upgrade level (e.g. at most 10 for a somber one) */
  catalystUpgradeLevel?: number;
  /**
   * Stats needed to cast the buff spell (the catalyst's and spell's requirements). No levels are
   * spent meeting them, and the buff applies anyway, noted if the final stats don't meet them. The
   * catalyst is held one handed.
   */
  castingRequirements?: Partial<Record<Attribute, number>>;
}

/** The limits for fixed attributes (BuildRequest fixedAttributes): no levels gained */
const fixedLimits: Limits = {
  maxLevels: 0,
  minGainPerLevel: null,
  minRelativeGainPerLevel: null,
  runeBudget: null,
  targetValue: null,
  targetPotential: null,
  minPotentialPerRemainingLevel: null,
};

/** A curve of just the value with the attributes given, for fixed attributes */
function evaluateCurve(options: OptimizeOptions): ReturnType<CurveFinder> {
  const value = evaluateObjective(options, options.attributes);
  return value === undefined
    ? null
    : { values: [value], allocations: packAllocations([options.attributes]), exact: true };
}

/**
 * The best value achievable at each character level, so weapons can be compared at any level
 * without recalculating
 */
export interface ValueCurve {
  /** The character level of values[0], i.e. after any levels spent meeting requirements */
  startLevel: number;
  /** (typed, so it moves from the worker without a copy and takes a third of the memory) */
  values: Float64Array;
  /**
   * Allocation n (see getAllocation) is the leveled attributes (not including bonuses) that achieve
   * values[n]
   */
  allocations?: PackedAllocations;
  /**
   * dps[n] is the chosen attack's damage per second with allocations[n] (like
   * BuildResult.attackDps), if its timing is known
   */
  dps?: Float64Array;
}

/** The stamina of a movement an attack starts with (a jump, roll, or backstep) */
export interface MoveStamina {
  action: "jump" | "roll" | "backstep";
  stamina: number;
}

export interface AttackDataHit {
  /** The highest motion value of any damage type */
  motionValue: number;
  /** Motion values for each damage type (by AttackPowerType), if they differ */
  motionValues?: readonly number[];
  /**
   * Flat attack for each damage type (by AttackPowerType) added to the weapon's base attack, e.g.
   * the fire in Bloodfiend's Arm's R2 area attack. It's scaled by the weapon's base attack rate for
   * its upgrade level, and by stats like base attack.
   */
  flatAttack?: readonly number[];
  /** What kind of hit this is, if it isn't the weapon itself, e.g. "Projectile" or "AoE" */
  kind?: string;
  /** True if this hit doesn't get two handing's Strength bonus */
  noTwoHandBonus?: boolean;
  /** Which stats scale this hit's flat attack, if not the weapon's own */
  attackElementCorrect?: Weapon["attackElementCorrect"];
  /** Its overwritten scaling's Influence*CorrectRate, if any (see getWeaponAttack) */
  attackElementInfluence?: Weapon["attackElementInfluence"];
  /** True for flat attack not added to the weapon's base attack, assumed not to scale */
  fixedFlatAttack?: boolean;
  /** For damage over time, the seconds between ticks (0 if unknown) */
  tickInterval?: number;
  /** For damage over time, how long it lasts in seconds, if known (e.g. a lingering cloud's) */
  tickDuration?: number;
  /** For damage over time, the seconds before its first tick, if not right away */
  tickDelay?: number;
  /** True for a hit shown but not counted, e.g. one that only hits in some situations */
  notCounted?: boolean;
  /**
   * True for a skill's critical hit (AtkParam throwFlag 2, e.g. a throw's), which gets critical-hit
   * buffs like the Dagger Talisman's and enemies' critical damage rates (tested on Lifesteal Fist,
   * 2026-11-25)
   */
  critical?: boolean;
  /** Flat stance damage, added to the stance motion value's */
  flatStance?: number;
  /** A weapon buff's flat attack by damage type (times its motion value), which doesn't scale */
  buffAttack?: readonly number[];
  /**
   * How much of weapon buffs' flat attack the hit gets, in percent (AtkParam
   * spEffectAtkPowerCorrectRate_byPoint), if not 100: e.g. 90 for the Backhand Blade's two handed
   * R1s, 0 for Blood Blade's slash (both tested in game)
   */
  buffMotionValue?: number;
  /**
   * The hit's own damage multipliers by damage type, from an effect its skill puts on the player,
   * e.g. the Sword of Light's ×1.2 holy
   */
  damageRates?: readonly number[];
  /** Attack subcategories (AtkParam subCategory1-4), which some buffs only apply to */
  categories?: readonly number[];
  /**
   * Status buildup the hit applies through its own effects (e.g. Blood Blade's projectile's 60 blood
   * loss), by status type, not scaled by its status motion value
   */
  status?: Partial<Record<AttackPowerType, number>>;
  /** Like status, but with the weapon's status correction (e.g. Blood Blade's slash's 55) */
  scaledStatus?: Partial<Record<AttackPowerType, number>>;
  /**
   * Damage over time of a percentage of the enemy's max HP, e.g. black flame: rate (of max HP, plus
   * any flat damage, rounded down) for each of its ticks
   */
  hpDamage?: HpDamage;
  statusMotionValue: number;
  stanceMotionValue: number;
  physicalType: PhysicalType;
  /** True for a powerstance hit with the left hand's weapon */
  leftHand?: boolean;
  /** For a left hand hit, its behavior judge ID (useMovesets.ts's withOffhandRows) */
  judge?: number;
  /** For a hit with an off hand weapon, its base stance damage, instead of the attack's */
  stanceBase?: number;
  /** For a hit with an off hand weapon, its status attack power, instead of the weapon's */
  statusAttackPower?: Partial<Record<AttackPowerType, number>>;
  /**
   * True for a hit of the attack's first step with hits, for buffs on the first attack only
   * (firstAttackOnly). Set by optimizeBuild, not in the data; on the hit so copies of it keep it.
   */
  firstStep?: boolean;
}

/**
 * One effect of a buff (e.g. a talisman), by damage type (AttackPowerType). Multipliers multiply
 * with each other's.
 */
export interface BuffEffect {
  /** The names of the buffs it's from (several for armor pieces' merged bonuses), shown on hits */
  sources?: readonly string[];
  /** Attack power multipliers, before defenses */
  attackPowerRates?: readonly number[];
  /**
   * Damage multipliers, after defenses, that the game multiplies together for each hit and keeps as a
   * whole percent, rounded down (SpEffectParam *AttackRate; see getAttackRates)
   */
  attackRates?: readonly number[];
  /** Damage multipliers, after defenses, kept exactly (e.g. atkEnemyDmgCorrectRate_*) */
  damageRates?: readonly number[];
  /** Flat attack added to the weapon (a weapon buff, e.g. a grease), which doesn't scale */
  flat?: readonly number[];
  /**
   * If set, flat is multiplied by the catalyst's spell scaling (as a percentage), counting only this
   * stat's part of it, e.g. Electrify Armament's Faith
   */
  spellScaling?: "int" | "fai";
  /** Status buildup added to the weapon (e.g. Poison Grease), by status type */
  status?: Partial<Record<AttackPowerType, number>>;
  /**
   * Status buildup each weapon hit adds without scaling, by status type (e.g. Bloodflame Blade's
   * 40 blood loss)
   */
  hitStatus?: Partial<Record<AttackPowerType, number>>;
  /**
   * Damage over time of a percentage of the enemy's max HP that each weapon hit applies, e.g. Black
   * Flame Blade's black flame (unless the hit applies its own)
   */
  hpDamage?: HpDamage;
  /** Stance damage multiplier */
  stanceRate?: number;
  /** Damage multipliers against enemy types, e.g. Sacred Blade's ×2 against those who live in death */
  enemyTypeRates?: EnemyTypeRates;
  /**
   * For a weapon buff with an off hand weapon (BuildRequest offhand), which hand's weapon it's on:
   * it only applies to that weapon's hits
   */
  hand?: "main" | "off";
  /** Added to the weapon's stat scaling, as fractions (e.g. War Cry's +5 Strength scaling) */
  scalingBonus?: Partial<Record<Attribute, number>>;
  /** The attack subcategories it only applies to, if any (e.g. 100 Charged Heavy Attack) */
  categories?: readonly number[];
  /** True if it only applies to critical hits */
  critical?: boolean;
  /** True if it only applies to the attack's first step, all its hits (e.g. Royal Knight's Resolve) */
  firstAttackOnly?: boolean;
  /** The physical damage types of the hits it only applies to, if limited (e.g. pierce counters) */
  physicalTypes?: readonly PhysicalType[];
  /**
   * True if its multipliers shrink with equip weight (the Blue Dancer Charm): see
   * getEquipWeightRate
   */
  byEquipWeight?: boolean;
}

/** The Blue Dancer Charm's full multiplier, which getEquipWeightRate gives at no equip weight */
const fullEquipWeightRate = 1.15;

/**
 * @returns the Blue Dancer Charm's attack power multiplier at an equip weight (from the game's
 * code, not the data): 1.15 at none, falling faster from 8 to 20, and none from 30. Matches a test
 * in game: ×1.137 with the Golem Fist (6) and the charm (0.9).
 */
export function getEquipWeightRate(weight: number) {
  if (weight < 8) return weight * -0.001875 + 1.15;
  if (weight < 16) return (weight - 8) * -0.005625 + 1.135;
  if (weight < 20) return (weight - 16) * -0.013125 + 1.09;
  if (weight < 30) return (weight - 20) * -0.00375 + 1.0375;
  return 1;
}

/** @returns the effects with equip weight scaled multipliers (byEquipWeight) at the equip weight */
function applyEquipWeight(buffs: readonly BuffEffect[], weight: number): readonly BuffEffect[] {
  if (!buffs.some((effect) => effect.byEquipWeight)) return buffs;
  const scale = (getEquipWeightRate(weight) - 1) / (fullEquipWeightRate - 1);
  const scaleRates = (rates?: readonly number[]) => rates?.map((rate) => 1 + (rate - 1) * scale);
  return buffs.map((effect) =>
    effect.byEquipWeight
      ? {
          ...effect,
          ...(effect.attackPowerRates && {
            attackPowerRates: scaleRates(effect.attackPowerRates),
          }),
          ...(effect.attackRates && { attackRates: scaleRates(effect.attackRates) }),
          ...(effect.damageRates && { damageRates: scaleRates(effect.damageRates) }),
        }
      : effect,
  );
}

/**
 * @returns the effects with their multipliers against the enemy's types added to their damage
 * multipliers (after defenses, like other damage multipliers)
 */
function applyEnemyTypes(
  buffs: readonly BuffEffect[],
  enemyTypes: readonly EnemyType[],
): readonly BuffEffect[] {
  return buffs.map((effect) => {
    const rate = getEnemyTypeRate(effect.enemyTypeRates, enemyTypes);
    if (rate === 1) return effect;
    return {
      ...effect,
      damageRates: allDamageTypes.map(
        (damageType) => (effect.damageRates?.[damageType] ?? 1) * rate,
      ),
    };
  });
}

/**
 * @returns the effects' attackRates multiplied together by damage type as the game does: in single
 * precision, then kept as a whole percent, rounded down. Found with tools/ce/damage_rates.lua (the
 * final damage calculation's rates are whole percents in the hit): the Highland Axe's ×1.1 with the
 * Roar Medallion's ×1.15 is ×1.26, the Dagger Talisman's ×1.17 alone ×1.16 (116.99999)
 */
export function getAttackRates(effects: readonly BuffEffect[]): number[] {
  return allDamageTypes.map((damageType) => {
    const rate = effects.reduce(
      (product, effect) =>
        Math.fround(product * Math.fround(effect.attackRates?.[damageType] ?? 1)),
      1,
    );
    return Math.floor(Math.fround(rate * 100)) / 100;
  });
}

/**
 * @returns the attack with its first step with hits marked (AttackDataHit firstStep): a stance step
 * without any, e.g. Stamp's stamp, comes first
 */
function withFirstStepMarked(attack: AttackData): AttackData {
  const first = attack.steps.findIndex((step) => step.length);
  if (first < 0) return attack;
  return {
    ...attack,
    steps: attack.steps.map((step, i) =>
      i === first ? step.map((hit) => ({ ...hit, firstStep: true })) : step,
    ),
  };
}

/** @returns true if a buff effect applies to a hit of an attack */
function buffAppliesTo(effect: BuffEffect, hit: AttackDataHit, attack: AttackData | undefined) {
  return (
    (!effect.hand || (effect.hand === "off") === !!hit.leftHand) &&
    (!effect.categories ||
      effect.categories.some((category) => hit.categories?.includes(category))) &&
    (!effect.critical || !!attack?.critical || !!hit.critical) &&
    (!effect.firstAttackOnly || !attack || !!hit.firstStep) &&
    (!effect.physicalTypes || effect.physicalTypes.includes(hit.physicalType))
  );
}

/**
 * @returns the names of the buffs with an effect active on any of the attack's hits: one that
 * applies to the hit with a multiplier, or with weapon buffs' status, HP damage, or flat attack on a
 * hit with the weapon (not e.g. a skill's projectile), the flat attack only if the hit gets some
 * (buffMotionValue)
 */
function getActiveBuffNames(buffs: readonly BuffEffect[], attack: AttackData): string[] {
  const hits = attack.steps.flat();
  const names = buffs
    .filter((effect) =>
      hits.some(
        (hit) =>
          buffAppliesTo(effect, hit, attack) &&
          (!!(
            effect.attackPowerRates ||
            effect.attackRates ||
            effect.damageRates ||
            effect.stanceRate ||
            effect.scalingBonus
          ) ||
            (hit.motionValue > 0 &&
              !!(
                effect.status ||
                effect.hitStatus ||
                effect.hpDamage ||
                (effect.flat && (hit.buffMotionValue ?? 100) > 0)
              ))),
      ),
    )
    .flatMap((effect) => effect.sources ?? []);
  return [...new Set(names)];
}

/**
 * @returns the attack with buffs' max HP damage over time on its weapon hits, those without their
 * own
 */
function applyHpDamageBuffs(attack: AttackData, buffs: readonly BuffEffect[]): AttackData {
  if (!buffs.some((effect) => effect.hpDamage)) return attack;
  return {
    ...attack,
    steps: attack.steps.map((step) =>
      step.map((hit) => {
        if (hit.hpDamage || !(hit.motionValue > 0)) return hit;
        const effect = buffs.find(
          (effect) => effect.hpDamage && buffAppliesTo(effect, hit, attack),
        );
        return effect ? { ...hit, hpDamage: effect.hpDamage } : hit;
      }),
    ),
  };
}

/** @returns the attack with buffs' stance damage multipliers applied to its hits */
function applyStanceBuffs(attack: AttackData, buffs: readonly BuffEffect[]): AttackData {
  if (!buffs.some((effect) => effect.stanceRate)) return attack;
  return {
    ...attack,
    steps: attack.steps.map((step) =>
      step.map((hit) => {
        const rate = buffs
          .filter((effect) => effect.stanceRate && buffAppliesTo(effect, hit, attack))
          .reduce((product, effect) => product * effect.stanceRate!, 1);
        return rate === 1
          ? hit
          : {
              ...hit,
              stanceMotionValue: hit.stanceMotionValue * rate,
              ...(hit.flatStance != null && { flatStance: hit.flatStance * rate }),
            };
      }),
    ),
  };
}

/**
 * What an enemy's own animation does to it when a critical hit plays it (scripts/critical_effects.py),
 * in frames at 60 fps from the animation's start, which the player's critical animation shares
 */
export interface CriticalEffect {
  /** A damage multiplier after defenses, for hits from `from` (the start if unset) to `to` (the end) */
  damageRate?: number;
  from?: number;
  to?: number;
  /** A fraction of the enemy's max HP it loses at hpAt, e.g. 0.06 for flying dragons */
  hpRate?: number;
  hpAt?: number;
}

/**
 * Enemies' critical effects by critical attack (AttackData critical), and "Grab" for the skills that
 * grab: Lifesteal Fist and Golden Crux (their AttackDataHit critical hits)
 * (AttackDataHit critical, e.g. Lifesteal Fist's: Crucible Knights' ×0.7 tested on it, 2026-11-25)
 */
export type CriticalEffects = Partial<Record<string, CriticalEffect>>;

/**
 * @returns the attack with the enemy's critical effects: damage multipliers on its critical hits that
 * land in their windows (from the hit's time in its step's animation; a hit with no known time only
 * gets a multiplier without a window, and a grab's hits get theirs whenever they land), and
 * a hit taking the max HP percentage, at its time
 */
function applyCriticalEffects(
  attack: AttackData,
  effects: CriticalEffects | undefined,
): AttackData {
  if (!effects) return attack;
  // Copied only when a step's times change, so the worker can tell at once they're the request's
  // own and not send them back (withoutRequestStepTimes)
  let stepTimes: typeof attack.stepTimes;
  const steps = attack.steps.map((step, stepIndex) => {
    const times = attack.stepTimes?.[stepIndex];
    const hitTimes = getStepHitTimes(step, times);
    const hits = step.map((hit, hitIndex) => {
      const effect = effects[attack.critical ?? (hit.critical ? "Grab" : "")];
      if (!effect?.damageRate) return hit;
      const time = hitTimes?.[hitIndex];
      // (step times are in seconds)
      const frame = time != null && times ? (time - times.lead) * 60 : undefined;
      // A skill's grab doesn't start with its step, so all its hits count (e.g. Lifesteal Fist's
      // on Crucible Knights: ×0.7 in game)
      const inWindow =
        !attack.critical ||
        (frame == null
          ? effect.from == null && effect.to == null
          : frame >= (effect.from ?? 0) && frame <= (effect.to ?? Infinity));
      if (!inWindow) return hit;
      return {
        ...hit,
        damageRates: allDamageTypes.map(
          (damageType) => (hit.damageRates?.[damageType] ?? 1) * effect.damageRate!,
        ),
      };
    });
    const effect = attack.critical ? effects[attack.critical] : undefined;
    if (!effect?.hpRate || !step.length) return hits;
    const hpHit: AttackDataHit = {
      motionValue: 0,
      statusMotionValue: 0,
      stanceMotionValue: 0,
      physicalType: step[0].physicalType,
      hpDamage: {
        label: `${attack.critical} (${Math.round(effect.hpRate * 1000) / 10}% of max HP)`,
        rate: effect.hpRate,
        ticks: 1,
      },
    };
    // At its time among the step's hits, if they're timed
    const at = times && effect.hpAt != null ? times.lead + effect.hpAt / 60 : undefined;
    const index =
      at != null && hitTimes
        ? hitTimes.filter((time) => time != null && time <= at).length
        : hits.length;
    if (times) {
      stepTimes ??= attack.stepTimes!.slice();
      const insert = <T>(list: T[] | undefined, value: T) =>
        list && [...list.slice(0, index), value, ...list.slice(index)];
      stepTimes[stepIndex] = {
        ...times,
        hits: insert(times.hits, at ?? NaN)!,
        ...(times.hitTimes && { hitTimes: insert(times.hitTimes, at) }),
        ...(times.approximate && { approximate: insert(times.approximate, false) }),
      };
    }
    return [...hits.slice(0, index), hpHit, ...hits.slice(index)];
  });
  return { ...attack, steps, ...(stepTimes && { stepTimes }) };
}

export interface HpDamage {
  label: string;
  rate: number;
  ticks: number;
  /** Flat damage each tick also does, e.g. Poison Moth Flight's poisoned bonus's 250 */
  flat?: number;
  /** Seconds between ticks, if known: overlapping effects' ticks then land together */
  interval?: number;
  /**
   * A burn (SpEffect isHpBurnEffect: black flame, Destined Death): its percentage and flat damage
   * are scaled by the enemy's hpBurnDamageRate
   */
  burn?: boolean;
  /**
   * Applied again, it restarts rather than adding up (SpEffect spCategory 20): the new one's ticks
   * replace what's left of the old one's (tested in game: The Queen's Black Flame)
   */
  restarts?: boolean;
}

/**
 * @returns a tick of a percentage of max HP damage plus its flat damage, unrounded. A burn's is
 * scaled by the enemy's hpBurnDamageRate (eldenring.exe +4fc7d0 scales both parts). Tested in game
 * (2026-11-24): The Queen's Black Flame's 0.1% + 1 ticked 22 on Rellana (43,743 HP, 50%), 17 on
 * Chief Bloodfiend (34,652 HP, 50%) and 17 on Promised Consort Radahn (50,019 HP, 35%)
 */
function getTickDamage(
  { rate, flat = 0, burn }: HpDamage,
  enemyHp: number,
  hpBurnDamageRate: number,
) {
  return (rate * enemyHp + flat) * (burn ? hpBurnDamageRate : 1);
}

/**
 * @returns the total damage of a percentage of max HP damage over time, plus any flat damage, each
 * tick rounded down (tested in game on the training dummy's 74212 HP: black flame's 0.1% + 1 is 75
 * a tick, Poison Moth Flight's poisoned bonus's 5% + 250 is 3960)
 */
export function getHpDamage(hpDamage: HpDamage, enemyHp: number, hpBurnDamageRate = 1) {
  return hpDamage.ticks * Math.floor(getTickDamage(hpDamage, enemyHp, hpBurnDamageRate));
}

/**
 * @returns each of a step's hits' percentage of max HP damage (0 for hits without any), where the
 * same effect applied by several hits overlaps: ticks that land together are added up before
 * rounding down, the hits' ticks assumed to line up (their times rounded to the tick interval).
 * Tested in game: Black Flame Tornado fully charged on a 7,813 HP Omenkiller, its black flame's
 * 8.813 a tick doing 8 alone, 17 for two at once, 26 for three; 1,059 in all for its 6 burns, vs.
 * 1,008 rounding each tick down, 1,083 with every tick lined up (some land a frame apart in game).
 * A hit's damage is what it adds to the step's hits before it, so they add up to the total.
 * tickLimits caps hits' ticks, e.g. a restarting effect's applied again (getRestartTickLimits).
 */
function getStepHpDamages(
  step: AttackDataHit[],
  times: StepTimes | undefined,
  enemyHp: number,
  hpBurnDamageRate = 1,
  tickLimits?: (number | undefined)[],
): number[] {
  const hitTimes = getStepHitTimes(step, times);
  // Ticks by effect, then by tick (its time over the interval)
  const ticksByEffect = new Map<string, Map<number, number>>();
  return step.map((hit, i) => {
    const { hpDamage } = hit;
    if (!hpDamage) return 0;
    const time = hitTimes?.[i];
    const { interval } = hpDamage;
    const ticks = Math.min(hpDamage.ticks, tickLimits?.[i] ?? Infinity);
    if (time == null || !interval) {
      return getHpDamage({ ...hpDamage, ticks }, enemyHp, hpBurnDamageRate);
    }
    const key = getHpDamageKey(hpDamage);
    let counts = ticksByEffect.get(key);
    if (!counts) ticksByEffect.set(key, (counts = new Map()));
    const tickDamage = getTickDamage(hpDamage, enemyHp, hpBurnDamageRate);
    const first = Math.round(time / interval);
    let added = 0;
    for (let tick = first; tick < first + ticks; tick++) {
      const count = counts.get(tick) ?? 0;
      // (with a little leeway for floating point, e.g. 2 × 8.813)
      added += Math.floor((count + 1) * tickDamage + 1e-9) - Math.floor(count * tickDamage + 1e-9);
      counts.set(tick, count + 1);
    }
    return added;
  });
}

/** @returns each of a step's hits' times, from its press, if known for every hit */
function getStepHitTimes(step: AttackDataHit[], times: StepTimes | undefined) {
  return times?.hitTimes?.length === step.length
    ? times.hitTimes
    : times?.hits.length === step.length
    ? times.hits
    : undefined;
}

/** @returns what tells hits applying the same HP damage effect apart from others */
function getHpDamageKey({ label, rate, ticks, flat = 0, interval, burn }: HpDamage) {
  return [label, rate, ticks, flat, interval, !!burn].join();
}

/**
 * @returns how many ticks each hit's restarting HP damage effect (HpDamage restarts) gets before
 * the next hit of the chain applies it again, by step and hit (undefined: all of them). Only later
 * hits of the chain count, not the next time round when it's repeated. Tested in game (er-logger,
 * 2026-11-28 21-06-44): The Queen's Black Flame's #2 100 frames after #1's black flame swing cut
 * its burn to 16 ticks (0.1s each), the time between them over the interval rounded down.
 */
function getRestartTickLimits(attack: AttackData): (number | undefined)[][] {
  // Each restarting hit's time from the chain's start
  let start = 0;
  const applied = attack.steps.flatMap((step, stepIndex) => {
    const hitTimes = getStepHitTimes(step, attack.stepTimes?.[stepIndex]);
    const stepStart = start;
    start += attack.cycleTimes?.[stepIndex] ?? NaN;
    return step.flatMap((hit, hitIndex) =>
      hit.hpDamage?.restarts && hitTimes?.[hitIndex] != null && !Number.isNaN(stepStart)
        ? [
            {
              stepIndex,
              hitIndex,
              key: getHpDamageKey(hit.hpDamage),
              time: stepStart + hitTimes[hitIndex]!,
            },
          ]
        : [],
    );
  });
  const limits: (number | undefined)[][] = attack.steps.map((step) => step.map(() => undefined));
  for (const hit of applied) {
    const next = applied
      .filter((other) => other.key === hit.key && other.time > hit.time)
      .reduce((earliest, other) => Math.min(earliest, other.time), Infinity);
    const { interval } = attack.steps[hit.stepIndex][hit.hitIndex].hpDamage!;
    if (next < Infinity && interval) {
      limits[hit.stepIndex][hit.hitIndex] = Math.floor((next - hit.time) / interval + 1e-9);
    }
  }
  return limits;
}

/** @returns each step's hits' percentage of max HP damage (getStepHpDamages), across the chain */
function getAttackStepHpDamages(attack: AttackData, enemyHp: number, hpBurnDamageRate: number) {
  const limits = getRestartTickLimits(attack);
  return attack.steps.map((step, i) =>
    getStepHpDamages(step, attack.stepTimes?.[i], enemyHp, hpBurnDamageRate, limits[i]),
  );
}

/**
 * A step's timing, in seconds from when its button is pressed (in a chain, when the cancel into it
 * opens): when its hits land, and when it can be cancelled into other actions
 */
/**
 * @returns the earliest attack a step can be cancelled into and when (lead plus the cancel's time),
 * from its R1, R2, and L1 cancels and its right and left hand attack cancels (R1 or R2, and L1);
 * buttons whose cancels open together are joined, e.g. "R1/L1". A mounted attack's buttons are
 * pairs (R1/L1, R2/L2), going on with an attack on the same side: its R1 and R2 cancels, joined
 * with ", " if together, since switching sides takes longer.
 */
export function getEarliestAttack(
  lead: number,
  cancels: Partial<Record<"R1" | "R2" | "L1", number>> | undefined,
  rightHandAttack: number | undefined,
  leftHandAttack?: number,
  mounted = false,
  catalyst = false,
): StepTimes["earliest"] {
  const min = (...times: (number | undefined)[]) => {
    const known = times.filter((time): time is number => time != null);
    return known.length ? Math.min(...known) : undefined;
  };
  // A catalyst's melee strikes are its moveset's R1s, played with R2 (its R1 casts, on the magic
  // cancel, flag 29, not modeled), so its R1 cancel is when R2 can go on
  const buttons: [string, number | undefined][] = catalyst
    ? mounted
      ? [["R2/L2", min(cancels?.R1, rightHandAttack)]]
      : [
          ["R2", min(cancels?.R1, rightHandAttack)],
          ["L1", min(cancels?.L1, leftHandAttack)],
        ]
    : mounted
    ? [
        ["R1/L1", min(cancels?.R1, rightHandAttack)],
        ["R2/L2", min(cancels?.R2, rightHandAttack)],
      ]
    : [
        ["R1", min(cancels?.R1, rightHandAttack)],
        ["R2", min(cancels?.R2, rightHandAttack)],
        ["L1", min(cancels?.L1, leftHandAttack)],
      ];
  const time = min(...buttons.map(([, time]) => time));
  if (time == null) return undefined;
  const attack = buttons
    .filter(([, buttonTime]) => buttonTime != null && buttonTime - time < 1e-6)
    .map(([button]) => button)
    .join(mounted ? ", " : "/");
  return { attack, time: lead + time };
}

export interface StepTimes {
  /**
   * Until its animation starts: a tapped R2's start, or else the step start delay; for a jumping,
   * rolling or crouching attack, from the jump, roll or crouch press
   */
  lead: number;
  hits: number[];
  /**
   * For a loop (its hits and cycle being one pass of it), when it starts after the press, e.g. Wild
   * Strikes' opening swing's; or for a stance's chain that doesn't go back through the stance, when
   * its first step is pressed, after the stance (e.g. Muleta's R2s)
   */
  opening?: number;
  /** True for a loop's pass */
  loop?: boolean;
  /**
   * Each of the step's hits' own time, where known separately from its animation's hits (e.g. a
   * projectile's repeated hits), and which are approximate
   */
  hitTimes?: (number | undefined)[];
  approximate?: boolean[];
  /**
   * The earliest attack it can be cancelled into, and when: the buttons whose cancels open first,
   * joined if they open together (e.g. "R1/R2" for a right hand attack cancel, or "R1/L1")
   */
  earliest?: { attack: string; time: number };
  /**
   * When any right hand attack (R1 or R2) can start: the animations' "cancel - RH attack" flag (4),
   * named rightHandAttack in the data
   */
  rightHandAttack?: number;
  /**
   * For a weapon attack, when a quick skill (SwordArtsParam artsSpeedType 1) can start (the
   * animations' flag 103), and any other skill (104)
   */
  quickL2?: number;
  L2?: number;
  roll?: number;
  /**
   * When it can be rolled out of before its last hit, skipping the hits after (some skills, e.g.
   * Black Flame Tornado's release before its finisher: tested in game)
   */
  earlyRolls?: number[];
  /**
   * True if the last early roll's window stays open past the last hit, so the roll after it is the
   * same one (e.g. Euporia Vortex Luster Tier 2's, open to its end): only the early one is shown
   */
  earlyRollStaysOpen?: true;
  block?: number;
  /** When moving can end it: the animations' "cancel - LS movement" flag (11) */
  move?: number;
  /** When a jump (or crouch) can start: the animations' flag 32 */
  jump?: number;
  /**
   * How long the step lasts when the attack is repeated as fast as possible, if known: until the
   * same button's next attack can start (or an R1/R2, after a chain's last step or for attacks that
   * can't be repeated back to back, or else the animation's end). For one-off attacks (guard
   * counters, critical hits, and skill versions that can't follow themselves, e.g.
   * Euporia Vortex's Luster Tiers), until the earliest attack, roll, block, movement, or jump.
   * For the last step of a chain cut short (cutShort), until the chain is over instead.
   */
  cycle?: number;
  /**
   * For a last step whose effects don't stack (e.g. Deadly Poison Spray's cloud), when it can
   * actually be used again, sooner than its cycle, which waits until using it again adds to it
   */
  recast?: number;
  /** The last step of a chain cut short, which doesn't start again: its cycle is when it's over */
  cutShort?: true;
  /**
   * For a stance's attack, how much later it can start with a buff that only starts in the
   * stance's hold (Rellana's Cameo): from its earliest press out of the stance until the hold's
   * bonus is on. For a chain that doesn't go back through the stance, its opening's
   */
  holdWait?: number;
}

/** @returns a step's times, all later by some time (e.g. after a skill's cast) */
export function shiftStepTimes(step: StepTimes, by: number): StepTimes {
  const later = (time: number | undefined) => (time != null ? time + by : undefined);
  return {
    ...step,
    lead: step.lead + by,
    hits: step.hits.map((time) => time + by),
    ...(step.hitTimes && { hitTimes: step.hitTimes.map(later) }),
    ...(step.earliest && { earliest: { ...step.earliest, time: step.earliest.time + by } }),
    ...(step.rightHandAttack != null && { rightHandAttack: step.rightHandAttack + by }),
    ...(step.quickL2 != null && { quickL2: step.quickL2 + by }),
    ...(step.L2 != null && { L2: step.L2 + by }),
    ...(step.roll != null && { roll: step.roll + by }),
    ...(step.earlyRolls && { earlyRolls: step.earlyRolls.map((time) => time + by) }),
    ...(step.block != null && { block: step.block + by }),
    ...(step.move != null && { move: step.move + by }),
    ...(step.jump != null && { jump: step.jump + by }),
    ...(step.cycle != null && { cycle: step.cycle + by }),
    ...(step.recast != null && { recast: step.recast + by }),
  };
}

export interface AttackData {
  /** Each step of a chain (one for attacks that aren't chains), each with one or more hits */
  steps: AttackDataHit[][];
  /**
   * True for a skill, which can't be used at all without the weapon's requirements (its damage is
   * 0 while any is unmet)
   */
  needsRequirements?: boolean;
  /**
   * For critical hits, which one it is (e.g. "Large Riposte" or "Backstab"): critical-hit buffs apply
   * to them, and enemies' criticalEffects
   */
  critical?: string;
  /** How much each step counts towards the objective, adding up to 1 (0 for a skill's follow-ups) */
  weights: number[];
  /** Labels for each step, e.g. a skill's name and its follow-ups ("R1", "Charged") */
  stepLabels?: string[];
  /**
   * Scaling added to the weapon's for this attack, e.g. War Cry's buff gives its R2s +0.05 Strength
   * scaling (not growing with upgrades)
   */
  scalingBonus?: Partial<Record<Attribute, number>>;
  /**
   * A skill's own weapon buff's flat attack by damage type (e.g. Sacred Blade's 90 holy), already
   * in its hits' buffAttack, for the breakdown
   */
  skillBuff?: readonly number[];
  /**
   * True if the attack is a skill that puts its own weapon buff on the weapon (e.g. Sacred Blade),
   * which replaces any other weapon buff
   */
  ownWeaponBuff?: boolean;
  /**
   * A note shown with the attack's results, e.g. that it can hit more than counted. "{damage}" in it
   * is notedHit's damage.
   */
  note?: string;
  /** A hit left out of the steps, whose damage the note shows (e.g. a projectile that may miss) */
  notedHit?: AttackDataHit;
  /** The skill the weapon always uses whatever Ash of War is chosen, e.g. Moonveil's */
  fixedSkill?: string;
  /** True for a chain, whose steps are weighted by the chain weighting (or added up) */
  chain?: boolean;
  /** The weapon's base stance damage, which stance motion values multiply */
  stanceBase: number;
  /** The stamina each step costs, if known */
  stamina?: (number | undefined)[];
  /** How much of each step's stamina its left hand hits cost (powerstance attacks), if known */
  leftStamina?: number[];
  /** What each hit of each step costs (its attack windows'), for steps of more than one hit, if known */
  hitStamina?: (number[] | undefined)[];
  /** The stamina of a jump, roll, or backstep the attack starts with, included in its first step's (and hit's) */
  moveStamina?: MoveStamina;
  /** How long each step takes when the attack is repeated as fast as possible, if known */
  cycleTimes?: number[];
  /** Each step's timing (when its hits land and it can be cancelled), if known */
  stepTimes?: StepTimes[];
  /**
   * The step a chain goes back to after its last (its index), if not the first: the steps before it
   * are only done once (e.g. Storm Blade's first)
   */
  repeatFrom?: number;
  /**
   * A buff the attack needs cast again when it runs out (e.g. Flare, O Serpent's): how long casting it
   * takes and how long it lasts, in seconds. Repeated, part of the time goes to casting it.
   */
  upkeep?: SkillUpkeep;
  /** A weapon buff spell cast again when it runs out (e.g. Black Flame Blade), like upkeep */
  buffUpkeep?: SkillUpkeep;
  /**
   * For a stance's chain that doesn't go back through the stance, with Rellana's Cameo: going back
   * through it when the bonus runs out, like upkeep (see withStanceHold)
   */
  stanceUpkeep?: SkillUpkeep;
}

export interface SkillUpkeep {
  /** From the press until any attack can follow (for a spell, at its slowest casting speed) */
  cast: number;
  /**
   * For a spell whose casting speed scales with Dex, the cast at full speed and the Dex range it
   * speeds up over (from cast at the first to fastCast at the second, linear; tested at 40 Dex)
   */
  fastCast?: number;
  castDex?: [number, number];
  /** How long the buff lasts */
  duration: number;
  /** True for a quick skill, used again after an attack at its quick L2 cancel (StepTimes quickL2) */
  quickL2?: boolean;
}

/** One hit of an attack with the final stats */
export interface AttackResultHit {
  damage: number;
  stance: number;
  status: Partial<Record<AttackPowerType, number>>;
  /** Unset for hits with no physical damage, e.g. a magic projectile */
  physicalType?: PhysicalType;
  kind?: string;
  tick?: boolean;
  /** True for a hit shown but not counted in the totals */
  notCounted?: boolean;
  /** For damage over time, the seconds between ticks and how long it lasts, if known */
  tickInterval?: number;
  tickDuration?: number;
  /** How many times it ticks, if known (shown even for a tick that isn't counted) */
  tickCount?: number;
  /** Damage of a percentage of the enemy's max HP (e.g. black flame), if the enemy is known */
  hpDamage?: { label: string; damage: number };
  /** The stamina the hit's step costs, on its first hit */
  stamina?: number;
  /** How much of stamina is the jump's, roll's, or backstep's the attack starts with */
  moveStamina?: MoveStamina;
}

export interface BuildResult {
  weaponName: string;
  /** Wiki page for the weapon, if there is one */
  url: string | null;
  applicable: boolean;
  /** Why the weapon wasn't calculated, if it wasn't for a reason other than the objective */
  unavailableReason?: string;
  /** A note about the buffs applied */
  buffNote?: string;
  exact: boolean;
  startValue: number;
  finalValue: number;
  curve: ValueCurve;
  /** Levels gained relative to the current level */
  levels: number;
  finalLevel: number;
  runes: number;
  reason: LimitReason;
  /** Final leveled attributes, not including bonuses */
  attributes: Attributes;
  /**
   * Final attributes as the game uses them for scaling and requirements: including bonuses (capped
   * at 99) and the two handing Strength bonus
   */
  effectiveAttributes: Attributes;
  /** Attributes that don't meet the weapon's requirements with the final allocation */
  ineffectiveAttributes: Attribute[];
  /** The weapon's attribute requirements */
  requirements: Partial<Record<Attribute, number>>;
  /** Where the final value comes from, by damage type and attribute */
  breakdown: BreakdownRow[];
  /** Status effect buildup with the final attributes, for statuses the weapon has */
  statusBuildup: Partial<Record<AttackPowerType, number>>;
  /**
   * Each step and hit of the chosen attack with the final stats. The workers leave it out (each hit
   * is an object, and only an open hits tooltip needs them) and send attackStepsText and
   * attackHitCount instead; the page works out a row's again when it needs them (getAttackSteps).
   */
  attackSteps?: AttackResultHit[][];
  /** The hits cell's text of attackSteps (formatAttackSteps), from the workers */
  attackStepsText?: string;
  /** How many hits attackSteps has in all, from the workers */
  attackHitCount?: number;
  /** The names of the buffs active on any of the chosen attack's hits */
  activeBuffs?: string[];
  /** Stance damage of the chosen attack, weighted across a chain the same way as damage */
  attackStance?: number;
  /** Stamina cost of the chosen attack, weighted across a chain the same way, if known */
  attackStamina?: number;
  /**
   * Damage (or attack power) per second of the chosen attack repeated as fast as possible: the whole
   * chain's, over the time it takes, if known
   */
  attackDps?: number;
  /** Stance damage per second of the chosen attack, repeated the same way as attackDps, if known */
  attackStancePerSecond?: number;
  /** Stamina spent per second of the chosen attack, repeated the same way as attackDps, if known */
  attackStaminaPerSecond?: number;
  /** Each step's timing of the chosen attack, if known */
  attackStepTimes?: StepTimes[];
  /** The step the chosen attack's chain goes back to, if not the first (AttackData repeatFrom) */
  attackRepeatFrom?: number;
  /** Status buildup per second of the chosen attack, repeated the same way as attackDps, if known */
  attackStatusPerSecond?: Partial<Record<AttackPowerType, number>>;
  /**
   * Damage over time of a percentage of the enemy's max HP (e.g. "Black flame"), not counted since
   * the enemy isn't known
   */
  uncountedHpDamage?: HpDamage;
  /** A note about the chosen attack, e.g. that it can hit more than counted */
  attackNote?: string;
  /** The skill the weapon used, if it can't take the chosen Ash of War's, e.g. Moonveil's */
  fixedSkill?: string;
  /** Which version of its fixed skill, if it has several (each is its own result) */
  /** True for a skill that can't be used because the weapon's requirements aren't met */
  skillRequirementsUnmet?: boolean;
  skillVariant?: { label: string; short: string };
  /** The request's row, if it has one */
  row?: { id: string; name: string };
  /** Damage of a percentage of the enemy's max HP included in the value, e.g. "Black flame" */
  hpDamage?: { label: string; damage: number };
  /**
   * True for a staff or seal whose physical (etc.) attack power uses its own scaling, as the game's
   * menu shows, though its melee hits use standard weapon scaling
   */
  menuAttackPower?: boolean;
  /** Status buildup of the chosen attack, weighted across a chain the same way as damage */
  attackStatus?: Partial<Record<AttackPowerType, number>>;
  /**
   * The shown status (attackStatus or statusBuildup, and attackStatusPerSecond) at the leveled
   * Arcane values where it bends, the other final attributes as they are, for the statuses that
   * change with Arcane: the class's Arcane or the requirement (below it the status is penalized),
   * the status curves' breakpoints (CalcCorrectGraph, usually 25, 45, and 60), and 99. Between them
   * it's linear.
   */
  statusByArcane?: {
    arcane: number[];
    buildup: Partial<Record<AttackPowerType, number[]>>;
    perSecond?: Partial<Record<AttackPowerType, number[]>>;
  };
  /**
   * Where the final value sits between the value with each damage stat at the higher of the
   * weapon's requirement and the class's base (0) and with 99 in each (1). If those are the
   * same, 1 once the final value reaches them, and below that the shortfall as a fraction of the
   * value at the requirements (-1 for 0 damage)
   */
  potential?: number;
  /** The weapon's scaling for each attribute at its upgrade level (1 = 100) */
  scaling: Partial<Record<Attribute, number>>;
  /**
   * For attributes the attack scales by more than one amount (scaling shows the highest), each
   * amount and what it applies to
   */
  mixedScaling?: Partial<Record<Attribute, ScalingSource[]>>;
}

/** Attribute values from 2 to 98 where a CalcCorrectGraph's slope changes */
function getGraphBreakpoints(graph: readonly number[]) {
  return Array.from({ length: maxAttributeValue - 3 }, (_, i) => i + 2).filter(
    (value) => Math.abs(graph[value + 1] - 2 * graph[value] + graph[value - 1]) > 1e-9,
  );
}

interface StatusAtArcane {
  buildup: StatusBuildup;
  /** The chosen attack's status buildup per second, if its timing is known */
  perSecond?: StatusBuildup;
}

/**
 * BuildResult statusByArcane
 *
 * @param weapons the weapons whose status is shown (an off hand weapon's hits use its own)
 * @param classArcane the lowest leveled Arcane
 * @param statusAt the shown status with a leveled Arcane
 */
function getStatusByArcane(
  weapons: readonly Weapon[],
  classArcane: number,
  bonusArcane: number,
  statusAt: (arc: number) => StatusAtArcane,
): BuildResult["statusByArcane"] {
  // Requirements and the curves count bonus Arcane
  const from = Math.max(
    classArcane,
    ...weapons.map((weapon) => (weapon.requirements.arc ?? 0) - bonusArcane),
  );
  if (from >= maxAttributeValue) return undefined;
  // Most weapons' status doesn't scale, so the ends are checked before working out the rest
  const [first, last] = [statusAt(from), statusAt(maxAttributeValue)];
  const changing = (key: keyof StatusAtArcane) =>
    allStatusTypes.filter((type) => (first[key]?.[type] ?? 0) !== (last[key]?.[type] ?? 0));
  const buildupTypes = changing("buildup");
  const perSecondTypes = changing("perSecond");
  if (!buildupTypes.length && !perSecondTypes.length) return undefined;
  const breakpoints = weapons.flatMap((weapon) =>
    [...buildupTypes, ...perSecondTypes].flatMap((type) =>
      getGraphBreakpoints(weapon.calcCorrectGraphs[type]).map((value) => value - bonusArcane),
    ),
  );
  const arcane = [
    ...new Set([
      from,
      ...breakpoints.filter((value) => value > from && value < maxAttributeValue),
      maxAttributeValue,
    ]),
  ].sort((a, b) => a - b);
  const statuses = arcane.map((arc) =>
    arc === from ? first : arc === maxAttributeValue ? last : statusAt(arc),
  );
  const values = (key: keyof StatusAtArcane, types: AttackPowerType[]) =>
    Object.fromEntries(
      types.map((type) => [type, statuses.map((status) => status[key]?.[type] ?? 0)]),
    );
  return {
    arcane,
    buildup: values("buildup", buildupTypes),
    ...(perSecondTypes.length && { perSecond: values("perSecond", perSecondTypes) }),
  };
}

/**
 * @returns the weapon with the buffs' status buildup (e.g. Poison Grease's) added to its base status
 * at the upgrade level. The game scales it with the weapon's status correction
 * (isUseStatusAilmentAtkPowerCorrect), e.g. Arcane for poison, blood loss, sleep, and madness on
 * weapons that scale with Arcane, and the hits' status motion values scale it the same way.
 */
function withBuffStatus(
  weapon: Weapon,
  upgradeLevel: number,
  buffs: readonly BuffEffect[],
): Weapon {
  if (!buffs.some((effect) => effect.status)) return weapon;
  const attack = { ...getLevelAttack(weapon, upgradeLevel) };
  for (const effect of buffs) {
    for (const [statusType, buildup] of Object.entries(effect.status ?? {})) {
      const type = +statusType as AttackPowerType;
      attack[type] = (attack[type] ?? 0) + buildup;
    }
  }
  return withLevelOverride(weapon, upgradeLevel, { attack });
}

/** The other hand */
function otherHand(hand: "main" | "off") {
  return hand === "main" ? "off" : "main";
}

/** @returns the weapon with a buff's scaling bonus added to its scaling at its upgrade level */
function withScalingBonus(
  weapon: Weapon,
  upgradeLevel: number,
  bonus: Partial<Record<Attribute, number>> | undefined,
): Weapon {
  if (!bonus) return weapon;
  const scaling = getLevelScalings(weapon, upgradeLevel);
  return withLevelOverride(weapon, upgradeLevel, {
    attributeScaling: Object.fromEntries(
      allAttributes.map((attribute) => [
        attribute,
        (scaling[attribute] ?? 0) + (bonus[attribute] ?? 0),
      ]),
    ),
  });
}

/**
 * @returns the weapon with its attack and scaling at one upgrade level moved to another, so an off
 * hand weapon can be scaled at the main weapon's upgrade level (OptimizeOptions offhandWeapon).
 * Other upgrade levels past its highest read its highest.
 */
function alignWeapon(weapon: Weapon, fromLevel: number, toLevel: number): Weapon {
  return {
    ...withLevelOverride(weapon, toLevel, {
      attack: getLevelAttack(weapon, fromLevel),
      attributeScaling: getLevelScalings(weapon, fromLevel),
      attributeScalingRates: getLevelScalingRates(weapon, fromLevel),
    }),
    maxUpgradeLevel: Math.max(weapon.maxUpgradeLevel, toLevel),
  };
}

/** Status buildup by status type */
type StatusBuildup = Partial<Record<AttackPowerType, number>>;

/**
 * One hit's status buildup: the status attack power times its status motion value, plus buffs'
 * unscaled buildup for the hit (hitStatusOf, e.g. Bloodflame Blade's 40 blood loss)
 */
function getHitStatus(
  hit: AttackDataHit,
  attackPower: StatusBuildup,
  hitStatusOf?: (hit: AttackDataHit) => StatusBuildup,
): StatusBuildup {
  const status: StatusBuildup = {};
  const hitStatus = hitStatusOf?.(hit) ?? {};
  const power = hit.statusAttackPower ?? attackPower;
  // The game multiplies in 32-bit floats by the rate as a fraction, then rounds down: 40% of 45 is
  // 45 × 0.39999998 = 17.999998, so 17 (tested in game: a Beast Claw +25's powerstance L1 #2 builds
  // up 17 blood loss a hit, and Savage Claws' 60% 26, not 27). The hit's own effects' buildup is
  // rounded down apart from it (getHitStatusOf): Corpse Piler's slashes with status motion value
  // 85 on a Rivers of Blood +10 with 99 Arcane build up 118 and 124 blood loss (67.74 the weapon's,
  // 51.83 and 57.58 the slashes' effects with its Arcane correction), not 119 and 125 (er-logger
  // 2026-11-28 21-37-34 and 21-38-29, every hit)
  const rate = Math.fround(hit.statusMotionValue * Math.fround(0.01));
  for (const statusType of allStatusTypes) {
    const buildup =
      Math.floor(Math.fround((power[statusType] ?? 0) * rate)) + (hitStatus[statusType] ?? 0);
    if (buildup) status[statusType] = buildup;
  }
  return status;
}

/**
 * @returns how many times a tick hits if the target stays in range: every interval for its duration
 * after its delay (e.g. 4 for Ghostflame Call's, every 0.4s for 1.46s, tested in game point blank;
 * 5 for the mists' clouds, every 0.7s for 4s after 0.7s, tested in game with Poisonous Mist), or 1 if
 * either isn't known
 */
function getTickCount(hit: AttackDataHit) {
  // A hit shown but not counted counts no times, in damage, stance, and status
  if (hit.notCounted) return 0;
  return getTicks(hit) ?? 1;
}

/** @returns how many times a tick hits (as getTickCount, counted or not), if known */
function getTicks(hit: AttackDataHit) {
  return hit.tickDuration && hit.tickInterval
    ? Math.max(1, Math.ceil((hit.tickDuration - (hit.tickDelay ?? 0)) / hit.tickInterval - 1e-9))
    : undefined;
}

/**
 * An attack's status buildup: each step's hits added up, weighted by step. A tick's counts every
 * time it hits.
 */
function getAttackStatus(
  attack: AttackData,
  attackPower: StatusBuildup,
  hitStatusOf?: (hit: AttackDataHit) => StatusBuildup,
): StatusBuildup {
  const status: StatusBuildup = {};
  attack.steps.forEach((step, i) => {
    for (const hit of step) {
      for (const [statusType, buildup] of Object.entries(
        getHitStatus(hit, attackPower, hitStatusOf),
      )) {
        const type = +statusType as AttackPowerType;
        status[type] = (status[type] ?? 0) + attack.weights[i] * buildup * getTickCount(hit);
      }
    }
  });
  return status;
}

/**
 * @returns the breakdown with weapon buffs' attack power added to each damage type's. A damage type
 * the weapon doesn't have gets a row of the buff's alone (e.g. Bloodflame Blade's fire on a
 * Longsword), with no damage if the attack's hits get none of it (e.g. Blood Blade's).
 */
function addBuffAttack(
  rows: BreakdownRow[],
  buffAttackPower: Partial<Record<AttackPowerType, number>>,
): BreakdownRow[] {
  const result = rows.map((row) => {
    const buff = buffAttackPower[row.damageType];
    return buff ? { ...row, buff, total: row.total + buff } : row;
  });
  for (const [type, buff] of Object.entries(buffAttackPower)) {
    const damageType = +type as AttackPowerType;
    if (buff && !result.some((row) => row.damageType === damageType)) {
      result.push({
        damageType,
        base: 0,
        attributes: {},
        penalized: false,
        buff,
        total: buff,
        maximized: false,
        flatOnly: true,
      });
    }
  }
  return result.sort((a, b) => a.damageType - b.damageType);
}

/** An attack's stance damage: each step's hits added up, weighted by step */
function getAttackStance(attack: AttackData, stanceDamageRate = 1) {
  return (
    stanceDamageRate *
    attack.steps.reduce(
      (total, step, i) =>
        total +
        attack.weights[i] *
          step.reduce(
            (sum, hit) =>
              sum +
              (((hit.stanceBase ?? attack.stanceBase) * hit.stanceMotionValue) / 100 +
                (hit.flatStance ?? 0)) *
                getTickCount(hit),
            0,
          ),
      0,
    )
  );
}

/**
 * @returns a spell's upkeep with its cast at the given Dex's casting speed (SkillUpkeep fastCast)
 */
export function getUpkeepAtDex(upkeep: SkillUpkeep, dex: number): SkillUpkeep {
  const { fastCast, castDex, ...rest } = upkeep;
  if (fastCast == null || !castDex) return upkeep;
  const [low, high] = castDex;
  const speed = Math.min(1, Math.max(0, (dex - low) / (high - low)));
  return { ...rest, cast: upkeep.cast + (fastCast - upkeep.cast) * speed };
}

/** The made-up attack subcategory of stance attacks (build_ash_data.py STANCE_ATTACK_CATEGORY) */
const STANCE_ATTACK_CATEGORY = 1000;

/**
 * How long Rellana's Cameo's bonus (SpEffect 20382204) lasts from a stance attack, in seconds. Tested
 * in game (er-logger 2026-12-01 20-45-29, Muleta's R2 chain on Leontiel's Greatsword): on 2 frames
 * after the first R2 started, off 10.05 s later; hits 9.9 s in got ×1.45, ones 12.1 s in didn't
 */
const STANCE_BONUS_DURATION = 10;

/**
 * @returns the attack timed with a buff for stance attacks only (Rellana's Cameo), whose bonus only
 * starts in the stance's hold: each stance attack waits for it (StepTimes holdWait)
 */
function withStanceHold(attack: AttackData, buffs: readonly BuffEffect[]): AttackData {
  if (
    !attack.stepTimes?.some((step) => step.holdWait) ||
    !buffs.some((effect) => effect.categories?.includes(STANCE_ATTACK_CATEGORY))
  ) {
    return attack;
  }
  const stepTimes = attack.stepTimes.map((step) =>
    !step.holdWait
      ? step
      : step.opening != null
      ? { ...step, opening: step.opening + step.holdWait }
      : shiftStepTimes(step, step.holdWait),
  );
  // A chain that doesn't go back through the stance (Muleta's R2s, Wing Stance's R1s) only keeps the
  // bonus for its duration, so it goes back through the stance then: its opening each time
  const opening = stepTimes[0].holdWait ? stepTimes[0].opening : undefined;
  return {
    ...attack,
    stepTimes,
    ...(opening != null && {
      stanceUpkeep: { cast: opening, duration: opening + STANCE_BONUS_DURATION },
    }),
    ...(attack.cycleTimes && { cycleTimes: stepTimes.map((step) => step.cycle!) }),
  };
}

/**
 * @returns the steps an attack repeats (from its repeatFrom step, or all of them) and how long they
 * take (with any time spent casting its buff again, AttackData upkeep, or going back through a
 * stance, stanceUpkeep), or undefined if the timing isn't known
 */
function getRepeatedSteps(attack: AttackData) {
  if (!attack.cycleTimes) return undefined;
  const from = attack.repeatFrom ?? 0;
  const steps = attack.cycleTimes.slice(from).reduce((sum, stepTime) => sum + stepTime, 0);
  // With a buff cast again whenever it runs out, the steps only take up the time it's on (with
  // two, each the part of the other's)
  const time = [attack.upkeep, attack.buffUpkeep, attack.stanceUpkeep].reduce(
    (total, upkeep) =>
      upkeep && upkeep.duration > upkeep.cast
        ? (total * upkeep.duration) / (upkeep.duration - upkeep.cast)
        : total,
    steps,
  );
  return time > 0 ? { from, time } : undefined;
}

/**
 * An attack's damage per second repeated as fast as possible (the steps it repeats, see
 * getRepeatedSteps), or undefined if the timing isn't known
 */
function getAttackDps(attack: AttackData, steps: AttackResultHit[][]) {
  const repeated = getRepeatedSteps(attack);
  if (!repeated) return undefined;
  const damage = steps
    .slice(repeated.from)
    .flat()
    .reduce((sum, hit) => sum + (hit.notCounted ? 0 : hit.damage), 0);
  return damage / repeated.time;
}

/**
 * An attack's status buildup per second repeated as fast as possible, like getAttackDps: every
 * step's (not weighted) over the time they take
 */
function getAttackStatusPerSecond(
  attack: AttackData,
  attackPower: StatusBuildup,
  hitStatusOf?: (hit: AttackDataHit) => StatusBuildup,
): StatusBuildup | undefined {
  const repeated = getRepeatedSteps(attack);
  if (!repeated) return undefined;
  const total = getAttackStatus(
    { ...attack, weights: attack.steps.map((_, i) => (i >= repeated.from ? 1 : 0)) },
    attackPower,
    hitStatusOf,
  );
  return Object.fromEntries(
    Object.entries(total).map(([statusType, buildup]) => [statusType, buildup / repeated.time]),
  );
}

/** An attack's stance damage per second repeated as fast as possible, like getAttackDps */
function getAttackStancePerSecond(attack: AttackData, stanceDamageRate = 1) {
  const repeated = getRepeatedSteps(attack);
  if (!repeated) return undefined;
  const stance = attack.steps
    .slice(repeated.from)
    .flat()
    .reduce(
      (sum, hit) =>
        sum +
        (((hit.stanceBase ?? attack.stanceBase) * hit.stanceMotionValue) / 100 +
          (hit.flatStance ?? 0)) *
          getTickCount(hit),
      0,
    );
  return (stanceDamageRate * stance) / repeated.time;
}

/**
 * @returns the stamina a hit shows: its own (hitStamina) if known, or else its step's on its first
 * hit, or for a powerstance attack whose left hand hits cost some of it (leftStamina), each hand's on
 * its first hit
 */
function getHitStamina(
  attack: AttackData,
  step: AttackDataHit[],
  stepIndex: number,
  hitIndex: number,
): { stamina?: number } {
  const total = attack.stamina?.[stepIndex];
  if (total == null) return {};
  // Each hit's own cost, where known
  const costs = attack.hitStamina?.[stepIndex];
  if (costs?.length === step.length) return { stamina: costs[hitIndex] };
  const left = attack.leftStamina?.[stepIndex] ?? 0;
  const hit = step[hitIndex];
  const firstOfHand = step.findIndex((other) => !!other.leftHand === !!hit.leftHand) === hitIndex;
  if (!left || !step.some((other) => other.leftHand))
    return hitIndex === 0 ? { stamina: total } : {};
  if (!firstOfHand) return {};
  return { stamina: hit.leftHand ? left : total - left };
}

/** An attack's stamina cost: each step's, weighted by step, or undefined if any isn't known */
function getAttackStamina(attack: AttackData) {
  const { stamina } = attack;
  if (!stamina || attack.steps.some((_, i) => stamina[i] == null)) return undefined;
  return attack.steps.reduce((total, _, i) => total + attack.weights[i] * stamina[i]!, 0);
}

/**
 * An attack's stamina cost per second repeated as fast as possible, like getAttackDps (what it
 * spends, not counting stamina recovery)
 */
function getAttackStaminaPerSecond(attack: AttackData) {
  const { stamina } = attack;
  const repeated = getRepeatedSteps(attack);
  if (!stamina || !repeated || attack.steps.some((_, i) => stamina[i] == null)) return undefined;
  const total = attack.steps
    .slice(repeated.from)
    .reduce((sum, _, i) => sum + stamina[i + repeated.from]!, 0);
  return total / repeated.time;
}

/**
 * Each hit of an attack's damage (unweighted, including flat attack), stance damage, and status
 * buildup with the given attack power, and each step's stamina cost on its first hit
 */
function getAttackSteps(
  attack: AttackData,
  attackPower: Partial<Record<AttackPowerType, number>>,
  getHitDamageFor: (hit: AttackDataHit) => number,
  enemyHp: number | undefined,
  hitStatusOf?: (hit: AttackDataHit) => StatusBuildup,
  stanceDamageRate = 1,
  hpBurnDamageRate = 1,
): AttackResultHit[][] {
  const stepHpDamages =
    enemyHp != null ? getAttackStepHpDamages(attack, enemyHp, hpBurnDamageRate) : undefined;
  return attack.steps.map((step, stepIndex) => {
    const hpDamages = stepHpDamages?.[stepIndex];
    return step.map((hit, hitIndex) => {
      const status = getHitStatus(hit, attackPower, hitStatusOf);
      const damage = getHitDamageFor(hit);
      return {
        damage,
        ...(hit.tickInterval != null && {
          tick: true,
          ...(hit.tickInterval > 0 && { tickInterval: hit.tickInterval }),
          ...(hit.tickDuration && { tickDuration: hit.tickDuration }),
          ...(getTicks(hit) != null && { tickCount: getTicks(hit) }),
        }),
        stance:
          (((hit.stanceBase ?? attack.stanceBase) * hit.stanceMotionValue) / 100 +
            (hit.flatStance ?? 0)) *
          stanceDamageRate,
        status,
        // Physical damage from the weapon's attack, flat attack (e.g. Beast's Roar's bullet), or a buff
        physicalType:
          (hit.motionValues?.[AttackPowerType.PHYSICAL] ?? hit.motionValue) > 0 ||
          (hit.flatAttack?.[AttackPowerType.PHYSICAL] ?? 0) > 0 ||
          (hit.buffAttack?.[AttackPowerType.PHYSICAL] ?? 0) > 0
            ? hit.physicalType
            : undefined,
        kind: hit.kind,
        ...(hit.notCounted && { notCounted: true }),
        ...(hit.hpDamage &&
          enemyHp != null && {
            hpDamage: { label: hit.hpDamage.label, damage: hpDamages![hitIndex] },
          }),
        ...getHitStamina(attack, step, stepIndex, hitIndex),
        // (the jump's, roll's, or backstep's on the first hit whose stamina includes it: the right hand's, for
        // powerstance)
        ...(attack.moveStamina &&
          stepIndex === 0 &&
          hitIndex === step.findIndex((other) => !other.leftHand || !attack.leftStamina?.[0]) && {
            moveStamina: attack.moveStamina,
          }),
      };
    });
  });
}

/**
 * @returns the damage of hits that do a percentage of the enemy's max HP, weighted across a chain
 * the same way as damage. It doesn't depend on stats, so it's added to the optimized value.
 */
function getAttackHpDamage(
  attack: AttackData | undefined,
  enemyHp: number | undefined,
  hpBurnDamageRate = 1,
) {
  if (!attack || enemyHp == null) return 0;
  return getAttackStepHpDamages(attack, enemyHp, hpBurnDamageRate).reduce(
    (total, damages, i) =>
      total + attack.weights[i] * damages.reduce((sum, damage) => sum + damage, 0),
    0,
  );
}

/** @returns the status buildup with others' added */
function addStatus(status: StatusBuildup, others: StatusBuildup[]): StatusBuildup {
  const result = { ...status };
  for (const other of others) {
    for (const [statusType, buildup] of Object.entries(other)) {
      const type = +statusType as AttackPowerType;
      result[type] = (result[type] ?? 0) + buildup;
    }
  }
  return result;
}

function getStatusBuildup(attackPower: Partial<Record<AttackPowerType, number>>) {
  const buildup: Partial<Record<AttackPowerType, number>> = {};
  for (const statusType of allStatusTypes) {
    if (attackPower[statusType]) buildup[statusType] = attackPower[statusType];
  }
  return buildup;
}

/**
 * @returns the lowest leveled attributes at or above the given ones that meet the weapon's
 * requirements, taking bonuses and two handing into account
 */
function getRequiredAttributes(
  weapon: Weapon,
  twoHanding: boolean,
  attributes: Attributes,
  bonusAttributes: Attributes,
): Attributes {
  const required = { ...attributes };
  for (const attribute of allAttributes) {
    const requirement = weapon.requirements[attribute] ?? 0;
    const meetsRequirement = () =>
      adjustAttributesForTwoHanding({
        twoHanding,
        weapon,
        attributes: getEffectiveAttributes(required, bonusAttributes),
      })[attribute] >= requirement;

    while (required[attribute] < 99 && !meetsRequirement()) {
      required[attribute]++;
    }
  }
  return required;
}

/**
 * A not applicable result for a request whose calculation threw, so one bad weapon doesn't stop the
 * rest. It calculates nothing that could throw again.
 */
export function getErrorResult(request: BuildRequest, error: unknown): BuildResult {
  const { weapon, regularUpgradeLevel } = request;
  return getNotApplicableResult(request, weapon, {
    unavailableReason: `Calculation error: ${error instanceof Error ? error.message : error}`,
    levels: 0,
    runes: 0,
    scaling: getLevelScalings(weapon, getWeaponUpgradeLevel(weapon, regularUpgradeLevel)),
    statusBuildup: {},
  });
}

/** A not applicable result with no curve, for the given weapon (which can differ from the request's) */
function getNotApplicableResult(
  { twoHanding, startLevel, attributes, bonusAttributes, skillVariant, row }: BuildRequest,
  weapon: Weapon,
  fields: Pick<BuildResult, "unavailableReason" | "levels" | "runes" | "scaling" | "statusBuildup">,
): BuildResult {
  return {
    ...fields,
    weaponName: weapon.name,
    ...(skillVariant && { skillVariant }),
    ...(row && { row }),
    url: wikiUrl(weapon.weaponName),
    applicable: false,
    exact: true,
    startValue: 0,
    finalValue: 0,
    curve: { startLevel, values: new Float64Array(0) },
    finalLevel: startLevel,
    reason: "maxedOut",
    attributes,
    effectiveAttributes: adjustAttributesForTwoHanding({
      twoHanding,
      weapon,
      attributes: getEffectiveAttributes(attributes, bonusAttributes),
    }),
    ineffectiveAttributes: [],
    requirements: weapon.requirements,
    breakdown: [],
  };
}

/**
 * Determine where to put levels for one weapon, subject to the given limits
 *
 * @param findCurve the expensive part of the calculation, which doesn't depend on the limits, so it
 * can be cached
 */
export function optimizeBuild(
  request: BuildRequest,
  requestedFindCurve: CurveFinder = optimizeAttributes,
): BuildResult {
  const {
    weapon: requestedWeapon,
    regularUpgradeLevel,
    twoHanding,
    startLevel,
    attributes,
    classAttributes,
    bonusAttributes,
    objective,
    defenses,
    motionValue,
    limits: requestedLimits,
    meetRequirements: requestedMeetRequirements = false,
    fast: requestedFast = false,
    fixedAttributes = false,
    dpsCurve = false,
    unavailableReason,
    buffNote,
    skillVariant,
    row,
    catalyst,
    catalystUpgradeLevel = maxRegularUpgradeLevel,
    castingRequirements,
    attack: requestedAttack,
    physicalNegation,
    enemyHp,
    criticalEffects,
    stanceDamageRate = 1,
    hpBurnDamageRate = 1,
    enemyTypes = [],
    scadutreeBlessingRate = 1,
    offhand,
    buffs: requestedBuffs = [],
    equipWeight = 0,
    currentLevel = startLevel,
  } = request;
  // Fixed attributes are just evaluated, with no levels gained
  const meetRequirements = requestedMeetRequirements && !fixedAttributes;
  const fast = requestedFast && !fixedAttributes;
  const limits: Limits = fixedAttributes ? fixedLimits : requestedLimits;
  const findCurve: CurveFinder = fixedAttributes ? evaluateCurve : requestedFindCurve;
  const upgradeLevel = getWeaponUpgradeLevel(requestedWeapon, regularUpgradeLevel);
  // The weapons held count towards equip weight
  const totalEquipWeight =
    equipWeight + (requestedWeapon.weight ?? 0) + (offhand?.weapon.weight ?? 0);
  const buffs = applyEnemyTypes(applyEquipWeight(requestedBuffs, totalEquipWeight), enemyTypes);
  // Whether two handing's Strength bonus applies is decided by each hit (isDisableBothHandsAtkBonus):
  // e.g. paired weapons' two handed R1s don't get it, but the Golem Fist's charged R2s do. Without a
  // chosen attack, paired weapons never get it.
  const pairedWeapon =
    requestedAttack && requestedWeapon.paired
      ? { ...requestedWeapon, paired: false }
      : requestedWeapon;
  // A buff's scaling bonus (the chosen attack's chain buff, or a chosen weapon buff's) is added to
  // the weapon's own at its upgrade level
  // A powerstance attack with an off hand weapon uses it for its left hand's hits
  const usesOffhand =
    !!offhand && !!requestedAttack?.steps.some((step) => step.some((hit) => hit.leftHand));
  const getScalingBonus = (hand: "main" | "off") =>
    [
      ...(hand === "main" ? [requestedAttack?.scalingBonus] : []),
      ...buffs
        .filter((effect) => effect.hand !== otherHand(hand))
        .map((effect) => effect.scalingBonus),
    ]
      .filter((bonus) => bonus != null)
      .reduce<Partial<Record<Attribute, number>> | undefined>(
        (total, bonus) =>
          Object.fromEntries(
            allAttributes.map((attribute) => [
              attribute,
              (total?.[attribute] ?? 0) + (bonus[attribute] ?? 0),
            ]),
          ),
        undefined,
      );
  // Both weapons need their requirements met: the optimizer's model has one set of requirements, so
  // they share the higher of each (which only matters if one isn't met)
  const requirements = usesOffhand
    ? Object.fromEntries(
        allAttributes
          .map((attribute) => [
            attribute,
            Math.max(
              pairedWeapon.requirements[attribute] ?? 0,
              offhand.weapon.requirements[attribute] ?? 0,
            ),
          ])
          .filter(([, value]) => value),
      )
    : pairedWeapon.requirements;
  const weapon: Weapon = {
    ...withScalingBonus(pairedWeapon, upgradeLevel, getScalingBonus("main")),
    requirements,
  };
  const offhandUpgradeLevel = usesOffhand
    ? getWeaponUpgradeLevel(offhand.weapon, offhand.regularUpgradeLevel)
    : 0;
  const offhandWeapon = usesOffhand
    ? alignWeapon(
        {
          ...withScalingBonus(offhand.weapon, offhandUpgradeLevel, getScalingBonus("off")),
          requirements,
        },
        offhandUpgradeLevel,
        upgradeLevel,
      )
    : undefined;
  const attack =
    requestedAttack &&
    applyHpDamageBuffs(
      applyStanceBuffs(
        withFirstStepMarked(applyCriticalEffects(requestedAttack, criticalEffects)),
        buffs,
      ),
      buffs,
    );
  const spellScaling = buffs.find((effect) => effect.flat && effect.spellScaling)?.spellScaling;
  const spellBuffWeapon =
    catalyst && spellScaling
      ? getSpellBuffWeapon(weapon, catalyst, catalystUpgradeLevel, spellScaling)
      : undefined;
  // Hits' flat attack is scaled by the weapon's base attack rate for its upgrade level
  const baseAttackRate = getBaseAttackRate(weapon, upgradeLevel);
  const offhandBaseAttackRate = usesOffhand
    ? getBaseAttackRate(offhand.weapon, offhandUpgradeLevel)
    : baseAttackRate;
  // The off hand weapon's own multiplier against the enemy's types, instead of the main weapon's
  const offhandEnemyRate = usesOffhand
    ? getEnemyTypeRate(offhand.weapon.enemyTypeRates, enemyTypes) /
      getEnemyTypeRate(weapon.enemyTypeRates, enemyTypes)
    : 1;
  const toHit = (hit: AttackDataHit, weight: number): AttackHit => {
    const offhandHit = usesOffhand && !!hit.leftHand;
    // Buffs that apply to this hit: multipliers multiply, and flat attack adds
    const applied = buffs.filter((effect) => buffAppliesTo(effect, hit, attack));
    const attackPowerRates = allDamageTypes.map((damageType) =>
      applied.reduce((rate, effect) => rate * (effect.attackPowerRates?.[damageType] ?? 1), 1),
    );
    const attackRates = getAttackRates(applied);
    const damageRates = allDamageTypes.map((damageType) =>
      applied.reduce(
        (rate, effect) => rate * (effect.damageRates?.[damageType] ?? 1),
        attackRates[damageType] *
          (hit.damageRates?.[damageType] ?? 1) *
          (offhandHit ? offhandEnemyRate : 1),
      ),
    );
    // Weapon buffs only apply to hits with the weapon, not e.g. a skill's projectiles. Spell buffs
    // scale with the catalyst (unscaled without one).
    const getBuffFlat = (scaled: boolean) =>
      allDamageTypes.map((damageType) =>
        hit.motionValue > 0
          ? (applied
              .filter((effect) => !!effect.spellScaling === scaled)
              .reduce((sum, effect) => sum + (effect.flat?.[damageType] ?? 0), 0) *
              (hit.buffMotionValue ?? 100)) /
            100
          : 0,
      );
    const buffFlat = getBuffFlat(false);
    const spellBuffFlat = getBuffFlat(true);
    const hasRates = attackPowerRates.some((rate) => rate !== 1);
    const buffAttack =
      hit.buffAttack || buffFlat.some(Boolean)
        ? allDamageTypes.map(
            (damageType) =>
              ((hit.buffAttack?.[damageType] ?? 0) + buffFlat[damageType]) *
              attackPowerRates[damageType],
          )
        : undefined;
    // Attack power multipliers are the same as multiplying motion values and flat attack
    const motionValues = hasRates
      ? allDamageTypes.map(
          (damageType) =>
            (hit.motionValues?.[damageType] ?? hit.motionValue) * attackPowerRates[damageType],
        )
      : hit.motionValues;
    return {
      motionValue: motionValues ? Math.max(...motionValues) : hit.motionValue,
      motionValues,
      physicalType: hit.physicalType,
      noTwoHandBonus: hit.noTwoHandBonus,
      flatAttack: hit.flatAttack?.map(
        (flat, damageType) =>
          (hit.fixedFlatAttack
            ? flat
            : flat * (offhandHit ? offhandBaseAttackRate : baseAttackRate)) *
          attackPowerRates[damageType],
      ),
      fixedFlatAttack: hit.fixedFlatAttack,
      buffAttack,
      ...(spellBuffFlat.some(Boolean) && {
        spellBuffAttack: spellBuffFlat.map(
          (flat, damageType) => flat * attackPowerRates[damageType],
        ),
      }),
      ...(damageRates.some((rate) => rate !== 1) && { damageRates }),
      attackElementCorrect: hit.attackElementCorrect,
      ...(hit.attackElementInfluence && { attackElementInfluence: hit.attackElementInfluence }),
      ...(offhandHit && { offhand: true }),
      weight,
    };
  };

  // Levels spent meeting requirements are always taken, and count towards the level and rune
  // limits (not the spell buff's: it applies anyway, with a note if they aren't met)
  const requiredAttributes = meetRequirements
    ? getRequiredAttributes(weapon, twoHanding, attributes, bonusAttributes)
    : attributes;
  const requiredLevels = allAttributes.reduce(
    (sum, attribute) => sum + requiredAttributes[attribute] - attributes[attribute],
    0,
  );
  const requiredRunes = getCumulativeLevelUpCosts(startLevel, requiredLevels, currentLevel)[
    requiredLevels
  ];

  // Runes for the planned stats beyond the current level count towards the budget too
  const plannedRunes = getCumulativeLevelUpCosts(
    currentLevel,
    Math.max(0, startLevel - currentLevel),
  ).at(-1)!;
  const levelLimits: Limits = {
    ...limits,
    maxLevels: limits.maxLevels == null ? null : Math.max(0, limits.maxLevels - requiredLevels),
    runeBudget:
      limits.runeBudget == null
        ? null
        : Math.max(0, limits.runeBudget - plannedRunes - requiredRunes),
  };
  // Fast mode only optimizes the level that the level and rune limits stop at
  const fastLimit = fast
    ? applyLimits(
        Array.from(
          { length: Math.max(1, maxCharacterLevel - startLevel - requiredLevels + 1) },
          (_, n) => n,
        ),
        startLevel + requiredLevels,
        {
          ...levelLimits,
          minGainPerLevel: null,
          minRelativeGainPerLevel: null,
          targetValue: null,
          targetPotential: null,
          minPotentialPerRemainingLevel: null,
        },
        currentLevel,
      )
    : null;

  const enemyRate = scadutreeBlessingRate * getEnemyTypeRate(weapon.enemyTypeRates, enemyTypes);
  const options = {
    ...(fastLimit && { onlyLevels: fastLimit.levels }),
    weapon,
    upgradeLevel,
    twoHanding,
    attributes: requiredAttributes,
    bonusAttributes,
    objective,
    defenses: objective === "spellScaling" ? undefined : defenses,
    motionValue,
    // Spell scaling isn't affected by a weapon's attacks
    hits:
      attack && objective !== "spellScaling"
        ? attack.steps.flatMap((step, i) =>
            // Steps that don't count (a skill's follow-ups) are left out
            // Ticks count every time they hit
            attack.weights[i] > 0
              ? step.map((hit) => toHit(hit, attack.weights[i] * getTickCount(hit)))
              : [],
          )
        : undefined,
    physicalNegation,
    ...(attack?.needsRequirements && objective !== "spellScaling" && { needsRequirements: true }),
    ...(spellBuffWeapon && { spellBuffWeapon }),
    ...(offhandWeapon && { offhandWeapon }),
    // Some weapons do more to some enemy types, and the Scadutree Blessing raises damage to enemies
    // (enemies' critical hit rates are per hit, in toHit)
    damageMultipliers:
      enemyRate !== 1
        ? Object.fromEntries(
            allDamageTypes.map((damageType) => [
              damageType,
              (weapon.damageMultipliers?.[damageType] ?? 1) * enemyRate,
            ]),
          )
        : weapon.damageMultipliers,
  };

  const curve = unavailableReason ? null : findCurve(options);
  if (!curve) {
    return getNotApplicableResult(request, weapon, {
      unavailableReason,
      levels: startLevel - currentLevel,
      runes: getCumulativeLevelUpCosts(currentLevel, Math.max(0, startLevel - currentLevel)).at(
        -1,
      )!,
      scaling: getLevelScalings(weapon, options.upgradeLevel),
      statusBuildup: getStatusBuildup(
        getWeaponAttack({
          weapon,
          attributes: getEffectiveAttributes(attributes, bonusAttributes),
          twoHanding,
          upgradeLevel: options.upgradeLevel,
        }).attackPower,
      ),
    });
  }

  // The stats at 0% potential (the class's base, raised just enough to meet the weapon's
  // requirements, counting two handing and bonus stats) and at 100% (99 in each)
  const minPotentialAttributes = getRequiredAttributes(
    weapon,
    twoHanding,
    classAttributes ??
      (Object.fromEntries(allAttributes.map((attribute) => [attribute, 1])) as Attributes),
    bonusAttributes,
  );
  const maxPotentialAttributes = Object.fromEntries(
    allAttributes.map((attribute) => [attribute, 99]),
  ) as Attributes;
  // Unrounded like the curve, for the potential limits
  const potentialRange =
    !fastLimit &&
    (levelLimits.targetPotential != null || levelLimits.minPotentialPerRemainingLevel != null)
      ? {
          min: evaluateObjective(options, minPotentialAttributes)!,
          max: evaluateObjective(options, maxPotentialAttributes)!,
        }
      : undefined;

  // In fast mode the curve is just the final level (fewer levels if every stat is maxed)
  const { levels, runes, reason } =
    fastLimit && curve.levels != null
      ? {
          levels: curve.levels,
          runes: getCumulativeLevelUpCosts(startLevel + requiredLevels, curve.levels, currentLevel)[
            curve.levels
          ],
          reason: curve.levels < fastLimit.levels ? ("maxedOut" as const) : fastLimit.reason,
        }
      : applyLimits(
          curve.values,
          startLevel + requiredLevels,
          levelLimits,
          currentLevel,
          potentialRange,
        );
  const curveIndex = curve.levels != null ? 0 : levels;
  const finalAttributes = getAllocation(curve.allocations, curveIndex);
  const hpDamage = getAttackHpDamage(attack, enemyHp, hpBurnDamageRate);

  const effectiveAttributes = adjustAttributesForTwoHanding({
    twoHanding,
    weapon,
    attributes: getEffectiveAttributes(finalAttributes, bonusAttributes),
  });
  // The catalyst is held one handed, so only bonuses count towards casting the buff spell
  const castingAttributes = getEffectiveAttributes(finalAttributes, bonusAttributes);
  const meetsCastingRequirements = allAttributes.every(
    (attribute) => castingAttributes[attribute] >= (castingRequirements?.[attribute] ?? 0),
  );
  const statusWeapon = withBuffStatus(
    weapon,
    options.upgradeLevel,
    buffs.filter((effect) => effect.hand !== "off"),
  );
  const { ineffectiveAttributes, attackPower: weaponAttackPower } = getWeaponAttack({
    weapon,
    attributes: getEffectiveAttributes(finalAttributes, bonusAttributes),
    twoHanding,
    upgradeLevel: options.upgradeLevel,
  });
  // Status buildup including the buffs'
  const { attackPower: statusAttackPower } = getWeaponAttack({
    weapon: statusWeapon,
    attributes: getEffectiveAttributes(finalAttributes, bonusAttributes),
    twoHanding,
    upgradeLevel: options.upgradeLevel,
  });
  const attackPower = {
    ...weaponAttackPower,
    ...Object.fromEntries(allStatusTypes.map((type) => [type, statusAttackPower[type]])),
  };
  /**
   * @returns a function for the status buildup each hit adds on its own with the leveled
   * attributes: its own effects' (scaledStatus with the weapon's status correction), and buffs'
   * unscaled buildup for each weapon hit they apply to
   */
  const getHitStatusOf = (leveled: Attributes) => {
    const statusCorrection = getWeaponAttack({
      weapon,
      baseAttack: Object.fromEntries(allStatusTypes.map((type) => [type, 1])),
      attributes: getEffectiveAttributes(leveled, bonusAttributes),
      twoHanding,
      upgradeLevel: options.upgradeLevel,
    }).attackPower;
    return (hit: AttackDataHit) =>
      addStatus(hit.status ?? {}, [
        Object.fromEntries(
          // Rounded down on its own, apart from the weapon's (getHitStatus)
          Object.entries(hit.scaledStatus ?? {}).map(([type, buildup]) => [
            type,
            Math.floor(buildup * (statusCorrection[+type as AttackPowerType] ?? 1)),
          ]),
        ),
        ...buffs
          .filter(
            (effect) =>
              effect.hitStatus && hit.motionValue > 0 && buffAppliesTo(effect, hit, attack),
          )
          .map((effect) => effect.hitStatus!),
      ]);
  };
  const hitStatusOf = getHitStatusOf(finalAttributes);
  // An off hand weapon's hits' status attack power and stance are its own
  const offhandStatusWeapon =
    offhandWeapon &&
    withBuffStatus(
      offhandWeapon,
      options.upgradeLevel,
      buffs.filter((effect) => effect.hand !== "main"),
    );
  const getOffhandStatusPower = (leveled: Attributes) =>
    offhandStatusWeapon &&
    getWeaponAttack({
      weapon: offhandStatusWeapon,
      attributes: getEffectiveAttributes(leveled, bonusAttributes),
      upgradeLevel: options.upgradeLevel,
    }).attackPower;
  const heldAttack = attack && withStanceHold(attack, buffs);
  const castAttack =
    heldAttack?.buffUpkeep?.fastCast != null
      ? {
          ...heldAttack,
          buffUpkeep: getUpkeepAtDex(heldAttack.buffUpkeep, castingAttributes.dex),
        }
      : heldAttack;
  const getResultAttack = (leveled: Attributes) => {
    if (!castAttack || !offhandWeapon) return castAttack;
    const offhandStatusPower = getOffhandStatusPower(leveled);
    return {
      ...castAttack,
      steps: castAttack.steps.map((step) =>
        step.map((hit) =>
          hit.leftHand
            ? { ...hit, stanceBase: offhand!.stanceBase, statusAttackPower: offhandStatusPower }
            : hit,
        ),
      ),
    };
  };
  const resultAttack = getResultAttack(finalAttributes);
  // Weapon buffs' attack power, as the game's menu shows it: the skill's own and the chosen ones' flat
  // attack, and spells' times the catalyst's spell scaling (hits get a percentage of it,
  // buffMotionValue)
  const buffAttackPower: Partial<Record<AttackPowerType, number>> = {};
  attack?.skillBuff?.forEach((flat, damageType) => {
    if (flat) buffAttackPower[damageType as AttackPowerType] = flat;
  });
  for (const effect of buffs) {
    effect.flat?.forEach((flat, damageType) => {
      if (!flat) return;
      const attackPower =
        effect.spellScaling && spellBuffWeapon
          ? getWeaponAttack({
              weapon: spellBuffWeapon,
              baseAttack: { [damageType]: flat },
              attributes: getEffectiveAttributes(finalAttributes, bonusAttributes),
              upgradeLevel: options.upgradeLevel,
            }).attackPower[damageType as AttackPowerType] ?? flat
          : flat;
      buffAttackPower[damageType as AttackPowerType] =
        (buffAttackPower[damageType as AttackPowerType] ?? 0) + attackPower;
    });
  }
  // Damage is rounded down for each hit, like the game. The optimizer works with unrounded damage
  // (less than 1 off per hit), so the curve isn't rounded; the start and final values are.
  const roundHits = !!options.defenses;
  // Each hit as the optimizer has it, and its damage at the final stats, which the value, the hits,
  // the noted hit and the DPS all use
  const unitHits = new Map<AttackDataHit, AttackHit>();
  const finalHitDamages = new Map<AttackDataHit, number>();
  const hitDamage = (hit: AttackDataHit, leveled: Attributes) => {
    const final = leveled === finalAttributes;
    const finalDamage = final ? finalHitDamages.get(hit) : undefined;
    if (finalDamage !== undefined) return finalDamage;
    let unitHit = unitHits.get(hit);
    if (!unitHit) unitHits.set(hit, (unitHit = toHit(hit, 1)));
    const damage = getHitDamage(options, unitHit, leveled);
    const rounded = roundHits ? Math.floor(damage) : damage;
    if (final) finalHitDamages.set(hit, rounded);
    return rounded;
  };
  /** The objective's value with each hit rounded down (the base attack is one hit) */
  const getRoundedValue = (leveled: Attributes) =>
    attack && options.hits
      ? attack.steps.reduce(
          (total, step, i) =>
            total +
            (attack.weights[i] > 0
              ? attack.weights[i] *
                step.reduce((sum, hit) => sum + hitDamage(hit, leveled) * getTickCount(hit), 0)
              : 0),
          0,
        )
      : Math.floor(evaluateObjective(options, leveled)!);
  const attackSteps =
    resultAttack && options.hits
      ? getAttackSteps(
          resultAttack,
          attackPower,
          (hit) => hitDamage(hit, finalAttributes),
          enemyHp,
          hitStatusOf,
          stanceDamageRate,
          hpBurnDamageRate,
        )
      : undefined;
  const activeBuffs =
    resultAttack && options.hits ? getActiveBuffNames(buffs, resultAttack) : undefined;
  /**
   * The chosen attack's damage per second with the leveled attributes (see getAttackDps): its buff's
   * cast time depends on Dex, and a skill whose weapon's requirements aren't met does none
   */
  const getDpsAt = (leveled: Attributes) => {
    if (!resultAttack || !options.hits) return undefined;
    if (
      attack?.needsRequirements &&
      objective !== "spellScaling" &&
      getWeaponAttack({
        weapon,
        attributes: getEffectiveAttributes(leveled, bonusAttributes),
        twoHanding,
        upgradeLevel: options.upgradeLevel,
      }).ineffectiveAttributes.length > 0
    ) {
      return 0;
    }
    const timedAttack =
      attack?.buffUpkeep?.fastCast != null
        ? {
            ...resultAttack,
            buffUpkeep: getUpkeepAtDex(
              attack.buffUpkeep,
              getEffectiveAttributes(leveled, bonusAttributes).dex,
            ),
          }
        : resultAttack;
    const repeated = getRepeatedSteps(timedAttack);
    if (!repeated) return undefined;
    const damage = timedAttack.steps
      .slice(repeated.from)
      .flat()
      .reduce((sum, hit) => sum + (hit.notCounted ? 0 : hitDamage(hit, leveled)), 0);
    return damage / repeated.time;
  };
  const notedHitDamage =
    attack?.notedHit && options.hits ? hitDamage(attack.notedHit, finalAttributes) : undefined;

  const getValueAt = (leveled: Attributes) =>
    roundHits ? getRoundedValue(leveled) : evaluateObjective(options, leveled)!;
  const requiredValue = getValueAt(minPotentialAttributes);
  const maxValue = getValueAt(maxPotentialAttributes);
  const finalValue =
    (roundHits ? getRoundedValue(finalAttributes) : curve.values[curveIndex]) + hpDamage;
  // If the stats can't raise the value past the requirements' (an attack that doesn't scale),
  // it's 100% once the requirements are met, and short of them measured against the
  // requirements' value instead (so 0 damage from unmet requirements is -100%)
  const potential =
    maxValue - requiredValue > 1e-9
      ? (finalValue - hpDamage - requiredValue) / (maxValue - requiredValue)
      : finalValue - hpDamage < requiredValue - 1e-9
      ? (finalValue - hpDamage - requiredValue) / requiredValue
      : 1;

  const curveAllocations = sliceAllocations(
    curve.allocations,
    0,
    Math.max(1, maxCharacterLevel - startLevel - requiredLevels + 1),
  );

  return {
    weaponName: weapon.name,
    ...(row && { row }),
    url: wikiUrl(weapon.weaponName),
    applicable: true,
    ...((buffNote || !meetsCastingRequirements) && {
      buffNote:
        buffNote ??
        "The weapon buff spell's or its catalyst's requirements to cast it aren't met with these stats",
    }),
    exact: curve.exact,
    startValue:
      (roundHits ? getRoundedValue(attributes) : evaluateObjective(options, attributes)!) +
      hpDamage,
    finalValue,
    curve: {
      startLevel: startLevel + requiredLevels + (curve.levels ?? 0),
      values: Float64Array.from(
        curve.values.slice(0, Math.max(1, maxCharacterLevel - startLevel - requiredLevels + 1)),
        (value) => Math.round((value + hpDamage) * 100) / 100,
      ),
      allocations: curveAllocations,
      ...(dpsCurve &&
        getDpsAt(finalAttributes) != null && {
          dps: Float64Array.from(
            { length: getAllocationCount(curveAllocations) },
            (_, n) => Math.round(getDpsAt(getAllocation(curveAllocations, n))! * 100) / 100,
          ),
        }),
    },
    levels: startLevel + requiredLevels + levels - currentLevel,
    finalLevel: startLevel + requiredLevels + levels,
    runes: plannedRunes + requiredRunes + runes,
    reason: fixedAttributes ? "assumed" : reason,
    attributes: finalAttributes,
    effectiveAttributes,
    ineffectiveAttributes,
    ...getAttackScaling(options),
    requirements: weapon.requirements,
    breakdown: addBuffAttack(getBreakdown(options, finalAttributes), buffAttackPower),
    // Only staves and seals: the Carian Sorcery Sword is a catalyst too, but its melee hits use its
    // own scaling
    menuAttackPower:
      (weapon.weaponType === WeaponType.GLINTSTONE_STAFF ||
        weapon.weaponType === WeaponType.SACRED_SEAL) &&
      objective !== "spellScaling" &&
      !options.hits?.some((hit) => hit.attackElementCorrect),
    // Buffs' unscaled buildup for each hit counts like the weapon's own
    statusBuildup: getStatusBuildup(
      addStatus(
        attackPower,
        buffs.map((effect) => effect.hitStatus ?? {}),
      ),
    ),
    attackSteps,
    ...(activeBuffs?.length && { activeBuffs }),
    // A skill whose weapon's requirements aren't met can't be used
    ...(attack?.needsRequirements &&
      objective !== "spellScaling" &&
      ineffectiveAttributes.length > 0 && { skillRequirementsUnmet: true }),
    ...(hpDamage > 0 && {
      hpDamage: {
        label: attack!.steps.flat().find((hit) => hit.hpDamage)!.hpDamage!.label,
        damage: hpDamage,
      },
    }),
    uncountedHpDamage:
      enemyHp == null ? attack?.steps.flat().find((hit) => hit.hpDamage)?.hpDamage : undefined,
    attackNote:
      notedHitDamage != null
        ? attack?.note?.replace("{damage}", String(Math.floor(notedHitDamage)))
        : attack?.note,
    fixedSkill: attack?.fixedSkill,
    skillVariant,
    attackStance: resultAttack ? getAttackStance(resultAttack, stanceDamageRate) : undefined,
    attackStamina: attack ? getAttackStamina(attack) : undefined,
    attackDps:
      attack?.needsRequirements && objective !== "spellScaling" && ineffectiveAttributes.length > 0
        ? 0
        : resultAttack && attackSteps
        ? getAttackDps(resultAttack, attackSteps)
        : undefined,
    attackStancePerSecond: resultAttack
      ? getAttackStancePerSecond(resultAttack, stanceDamageRate)
      : undefined,
    attackStaminaPerSecond: resultAttack ? getAttackStaminaPerSecond(resultAttack) : undefined,
    attackStepTimes: resultAttack?.stepTimes,
    ...(resultAttack?.repeatFrom && { attackRepeatFrom: resultAttack.repeatFrom }),
    attackStatusPerSecond: resultAttack
      ? getAttackStatusPerSecond(resultAttack, attackPower, hitStatusOf)
      : undefined,
    attackStatus: resultAttack
      ? getAttackStatus(resultAttack, attackPower, hitStatusOf)
      : undefined,
    statusByArcane: getStatusByArcane(
      offhandStatusWeapon ? [statusWeapon, offhandStatusWeapon] : [statusWeapon],
      classAttributes?.arc ?? 1,
      bonusAttributes.arc,
      (arc) => {
        const leveled = { ...finalAttributes, arc };
        const power = getWeaponAttack({
          weapon: statusWeapon,
          attributes: getEffectiveAttributes(leveled, bonusAttributes),
          twoHanding,
          upgradeLevel: options.upgradeLevel,
        }).attackPower;
        const leveledAttack = getResultAttack(leveled);
        if (!leveledAttack) {
          return {
            buildup: getStatusBuildup(
              addStatus(
                power,
                buffs.map((effect) => effect.hitStatus ?? {}),
              ),
            ),
          };
        }
        const hitStatus = getHitStatusOf(leveled);
        return {
          buildup: getAttackStatus(leveledAttack, power, hitStatus),
          perSecond: getAttackStatusPerSecond(leveledAttack, power, hitStatus),
        };
      },
    ),
    potential,
  };
}
