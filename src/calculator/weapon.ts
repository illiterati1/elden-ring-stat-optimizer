import type { Attribute } from "./attributes.ts";
import type { AttackPowerType } from "./attackPowerTypes.ts";
import type { WeaponType } from "./weaponTypes.ts";

export type AttackElementCorrect = Partial<
  Record<AttackPowerType, Partial<Record<Attribute, number | true>>>
>;

export type AttackElementInfluence = Partial<
  Record<AttackPowerType, Partial<Record<Attribute, number>>>
>;

export interface AmmoShots {
  count: number;
  motionValue: number;
  statusMotionValue: number;
  stanceMotionValue: number;
  /** The shot's stamina cost, for all its bolts (before the weapon's stamina rate) */
  stamina?: number;
}

/**
 * Enemy types some weapons and buffs do more damage to (NpcParam isWeakA-D): Fallingstar Beasts,
 * Astel, and Onyx Lords ("star"), those who live in death, ancient dragons, and other dragons
 */
export const allEnemyTypes = ["star", "death", "ancientDragon", "dragon"] as const;
export type EnemyType = typeof allEnemyTypes[number];
export type EnemyTypeRates = Partial<Record<EnemyType, number>>;

/** @returns the product of the rates against any of the enemy's types */
export function getEnemyTypeRate(
  rates: EnemyTypeRates | undefined,
  enemyTypes: readonly EnemyType[],
) {
  return enemyTypes.reduce((rate, enemyType) => rate * (rates?.[enemyType] ?? 1), 1);
}

/** Number of attack power types (AttackPowerType values are 0 to this - 1) */
export const attackPowerTypeCount = 12;

/**
 * How weapons of one reinforce type (ReinforceParamWeapon) grow with upgrades, shared by all of them
 */
export interface WeaponReinforce {
  /**
   * The multiplier to each attack power type's unupgraded attack at each upgrade level, at
   * level * 12 + type (0 where the param has none)
   */
  attackRates: Float64Array;

  /**
   * The multiplier to each attribute's scaling at each upgrade level, which also applies to
   * overwritten scaling rates, e.g. a skill's 25% Faith scaling
   */
  scalingRates: readonly Partial<Record<Attribute, number>>[];
}

/** A weapon's attack and scaling at one upgrade level, replacing its own (Weapon levelOverrides) */
export interface WeaponLevelOverride {
  attack?: Partial<Record<AttackPowerType, number>>;
  attributeScaling?: Partial<Record<Attribute, number>>;
  attributeScalingRates?: Partial<Record<Attribute, number>>;
}

/** @returns the upgrade level of the weapon's reinforce tables that applies at an upgrade level */
const tableLevel = (weapon: Weapon, upgradeLevel: number) =>
  Math.min(upgradeLevel, weapon.reinforce.scalingRates.length - 1);

/**
 * @returns the weapon's base attack power for each damage type, status effect, and spell scaling at
 * an upgrade level (a new object, unless an override's)
 */
export function getLevelAttack(
  weapon: Weapon,
  upgradeLevel: number,
): Partial<Record<AttackPowerType, number>> {
  const override = weapon.levelOverrides?.[upgradeLevel]?.attack;
  if (override) return override;
  const level = tableLevel(weapon, upgradeLevel);
  // e.g. a weapon sent to a worker with only the levels used (withUsedLevelsOnly)
  if (level < 0) throw new Error(`${weapon.name} has no attack at +${upgradeLevel}`);
  const rates = weapon.reinforce.attackRates;
  const attack: Partial<Record<AttackPowerType, number>> = {};
  for (const [type, unupgraded] of weapon.unupgradedAttack) {
    attack[type] = unupgraded * rates[level * attackPowerTypeCount + type];
  }
  if (weapon.statusAttack) Object.assign(attack, weapon.statusAttack[level]);
  for (const additions of weapon.attackAdditions ?? []) {
    for (const [type, value] of Object.entries(additions)) {
      const attackPowerType = +type as AttackPowerType;
      attack[attackPowerType] = (attack[attackPowerType] ?? 0) + value!;
    }
  }
  return attack;
}

/** @returns the weapon's scaling for one attribute at an upgrade level, if it scales with it */
export function getLevelScaling(
  weapon: Weapon,
  upgradeLevel: number,
  attribute: Attribute,
): number | undefined {
  const override = weapon.levelOverrides?.[upgradeLevel]?.attributeScaling;
  if (override) return override[attribute];
  if (weapon.fixedScaling) return weapon.fixedScaling[attribute];
  const unupgraded = weapon.unupgradedScaling[attribute];
  return unupgraded === undefined
    ? undefined
    : unupgraded * weapon.reinforce.scalingRates[tableLevel(weapon, upgradeLevel)][attribute]!;
}

/** @returns the weapon's scaling for each attribute it scales with at an upgrade level */
export function getLevelScalings(
  weapon: Weapon,
  upgradeLevel: number,
): Partial<Record<Attribute, number>> {
  const override = weapon.levelOverrides?.[upgradeLevel]?.attributeScaling;
  if (override) return override;
  if (weapon.fixedScaling) return weapon.fixedScaling;
  const rates = weapon.reinforce.scalingRates[tableLevel(weapon, upgradeLevel)];
  const scaling: Partial<Record<Attribute, number>> = {};
  for (const attribute in weapon.unupgradedScaling) {
    const key = attribute as Attribute;
    scaling[key] = weapon.unupgradedScaling[key]! * rates[key]!;
  }
  return scaling;
}

/**
 * @returns the upgrade multiplier for one attribute's scaling at an upgrade level, or undefined if
 * the weapon has no upgrade rates (fixedScaling)
 */
export function getLevelScalingRate(
  weapon: Weapon,
  upgradeLevel: number,
  attribute: Attribute,
): number | undefined {
  return getLevelScalingRates(weapon, upgradeLevel)?.[attribute];
}

/** @returns the upgrade multipliers to each attribute's scaling at an upgrade level, if any */
export function getLevelScalingRates(
  weapon: Weapon,
  upgradeLevel: number,
): Partial<Record<Attribute, number>> | undefined {
  const override = weapon.levelOverrides?.[upgradeLevel];
  if (override && "attributeScalingRates" in override) return override.attributeScalingRates;
  if (weapon.fixedScaling) return undefined;
  return weapon.reinforce.scalingRates[tableLevel(weapon, upgradeLevel)];
}

export interface Weapon {
  /**
   * The full unique name of the weapon, e.g. "Heavy Nightrider Glaive"
   */
  name: string;

  /**
   * The base weapon name without an affinity specified, e.g. "Nightrider Glaive"
   */
  weaponName: string;

  /**
   * The weapon's wiki link, if it isn't the one derived from `weaponName` (see `wikiUrl`)
   */
  url?: string;

  /**
   * The affinity of the weapon for filtering, see uiUtils.tsx for a full list of vanilla affinities
   */
  affinityId: number;

  /**
   * The category of the weapon for filtering
   */
  weaponType: WeaponType;

  /**
   * Player attribute requirements to use the weapon effectively (without an attack rating penalty)
   */
  requirements: Partial<Record<Attribute, number>>;

  /** The highest upgrade level: 25, 10 for a somber weapon, or 0 for one that can't be upgraded */
  maxUpgradeLevel: number;

  /**
   * Attack power of each damage type before upgrades, which the reinforce type's rates multiply
   * (read the attack at an upgrade level with getLevelAttack)
   */
  unupgradedAttack: readonly (readonly [AttackPowerType, number])[];

  /**
   * Scaling amount for each player attribute before upgrades, which the reinforce type's rates
   * multiply (read the scaling at an upgrade level with getLevelScaling)
   */
  unupgradedScaling: Partial<Record<Attribute, number>>;

  /** How the weapon's attack and scaling grow with upgrades, shared by its reinforce type */
  reinforce: WeaponReinforce;

  /**
   * Status buildup at each upgrade level from the weapon's status SpEffects, which replaces any of
   * the same type in its attack; shared by weapons with the same reinforce type and SpEffects
   */
  statusAttack?: readonly Partial<Record<AttackPowerType, number>>[];

  /** Flat attack added at every upgrade level in turn, e.g. the ammunition's for a ranged weapon */
  attackAdditions?: readonly Partial<Record<AttackPowerType, number>>[];

  /**
   * Attack, scaling, and scaling rates that replace the weapon's own at some upgrade levels, for a
   * weapon changed for one build (e.g. with a buff's status buildup at its upgrade level)
   */
  levelOverrides?: Readonly<Partial<Record<number, WeaponLevelOverride>>>;

  /** Scaling at every upgrade level, with no upgrade rates, e.g. a spell buff's (getSpellBuffWeapon) */
  fixedScaling?: Partial<Record<Attribute, number>>;

  /**
   * Map indicating which damage types scale with which player attributes
   */
  attackElementCorrect: AttackElementCorrect;

  /**
   * AttackElementCorrectParam Influence*CorrectRate (as fractions) of the attributes each damage
   * type scales with, where not 1, e.g. Lifesteal Fist's 0.7 on physical Str and Dex (see
   * getWeaponAttack)
   */
  attackElementInfluence?: AttackElementInfluence;

  /**
   * Map indicating which scaling curve is used for each damage type, status effect, or spell scaling
   */
  calcCorrectGraphs: Record<AttackPowerType, number[]>;

  /**
   * True if the weapon doesn't get a strength bonus when two-handing
   */
  paired?: boolean;

  /**
   * Multipliers to damage dealt, by damage type, applied after enemy defenses, e.g. the Lion
   * Greatbow's ×1.2 physical for Radahn's Spears
   */
  damageMultipliers?: Partial<Record<AttackPowerType, number>>;

  /**
   * The ammunition's damage multipliers from a weapon held in the other hand, by its name: its
   * passive applies to this ammunition too, on top of the firing weapon's own, e.g. a second Lion
   * Greatbow's ×1.2 physical for Radahn's Spears (tested in game: 274 instead of 228)
   */
  ammoOffhandMultipliers?: Record<string, Partial<Record<AttackPowerType, number>>>;

  /**
   * Damage multipliers against enemy types, e.g. the Golden Epitaph's ×1.3 against those who live in
   * death
   */
  enemyTypeRates?: EnemyTypeRates;

  /** The weapon's weight, which counts towards equip weight (e.g. for the Blue Dancer Charm) */
  weight?: number;

  /** Stance damage of the ammunition a ranged weapon is firing, which replaces the weapon's own */
  ammoStance?: number;

  /** Each shot's stamina cost with the ammunition a ranged weapon is firing (before its rate) */
  ammoStamina?: number;

  /** Names of the ammunition a ranged weapon is firing, for skills that fire some differently */
  ammoNames?: readonly string[];

  /**
   * For a weapon firing several bolts per shot, e.g. the Spread Crossbow's spread or the Pulley
   * Crossbow's three in quick succession, how many and their motion values
   */
  ammoShots?: AmmoShots;

  /** Physical damage type of the ammunition a ranged weapon is firing, e.g. "pierce" */
  ammoPhysicalType?: "standard" | "slash" | "strike" | "pierce";

  /**
   * True if this weapon can cast glintstone sorceries
   */
  sorceryTool?: boolean;

  /**
   * True if this weapon can cast incantations
   */
  incantationTool?: boolean;

  /**
   * Thresholds and labels for each scaling grade (S, A, B, etc.) for this weapon. This isn't
   * hardcoded for all weapons because it can be changed by mods.
   */
  scalingTiers: [number, string][];

  /**
   * If true, this weapon is from the Shadow of the Erdtree expansion
   */
  dlc: boolean;
}

/**
 * @returns the weapon's wiki link: its `url`, or the page named after its base weapon
 */
export function wikiUrl(weapon: Pick<Weapon, "url" | "weaponName">): string {
  return weapon.url ?? `https://eldenring.wiki.gg/wiki/${weapon.weaponName.replaceAll(" ", "_")}`;
}
