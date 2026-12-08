/**
 * The game constants, from the Rust engine (er_calc `GameConstants`), read once when this module
 * loads: the engine must have started first (initEngine / initEngineSync; src/index.tsx starts it
 * before importing the app)
 */
import type { AttackPowerType } from "../calculator/attackPowerTypes.ts";
import type { Attribute } from "../calculator/attributes.ts";
import type { EnemyType } from "../calculator/weapon.ts";
import type { WeaponType } from "../calculator/weaponTypes.ts";
import type { PhysicalType } from "../optimizer/defense.ts";
import type { StartingClassName, Stat, Stats } from "../optimizer/startingClasses.ts";
import type { AmmoClass } from "../app/useAmmo.ts";
import type { StackTier } from "../app/useBuffs.ts";
import type { AttackName } from "../app/useMovesets.ts";
import { getConstants } from "./engine.ts";

/** The constants as the engine gives them (sets as arrays, maps as pairs) */
export interface GameConstants {
  startingClasses: Record<StartingClassName, Stats>;
  maxCharacterLevel: number;
  maxRegularUpgradeLevel: number;
  maxSpecialUpgradeLevel: number;
  /**
   * The Scadutree Blessing's damage multiplier against enemies by level (SpEffectParam
   * 20000100-20000120 atkEnemyDmgCorrectRate), applied in the Realm of Shadow
   */
  scadutreeBlessingRates: readonly number[];
  maxNgPlus: number;
  /** A row's attack when it's a skill (Ash of War picker choices) rather than an attack */
  ashAttack: "ash";
  /** The Ash of War picker's choice for weapons' fixed skills (ones that can't take an Ash of War) */
  fixedSkillsChoice: "fixed";
  /** Between a row's weapon and its attack in its name (non-breaking; RowName lets it wrap) */
  labelSeparator: string;
  /** Successive attack stack tiers (0 for inactive: no successive attack bonus) */
  stackTiers: readonly StackTier[];
  /** Every attack choice, in the app's order */
  allAttacks: readonly AttackName[];
  /** Attacks that are chains of several steps, weighted towards the first */
  chainAttacks: readonly AttackName[];
  /** Mounted attacks, whose L1 and L2 are their R1 and R2 on the left side */
  mountedAttacks: readonly AttackName[];
  /** Attacks done once from a block or a critical hit */
  oneOffAttacks: readonly AttackName[];
  /** Notes on attacks' timing, shown in the hits table */
  attackTimingNotes: Partial<Record<string, string>>;
  ammoClassLabels: Record<AmmoClass, string>;
  /** The ammunition each ranged weapon type uses */
  weaponTypeAmmoClasses: readonly [WeaponType, AmmoClass][];
  /** The enum lists the TS writes the engine's keys with */
  enums: {
    attributes: readonly Attribute[];
    damageTypes: readonly AttackPowerType[];
    statusTypes: readonly AttackPowerType[];
    physicalTypes: readonly PhysicalType[];
    enemyTypes: readonly EnemyType[];
    stats: readonly Stat[];
  };
}

/** The game constants, as the engine gives them */
export const constants: GameConstants = getConstants();

export const {
  startingClasses,
  maxCharacterLevel,
  maxRegularUpgradeLevel,
  maxSpecialUpgradeLevel,
  scadutreeBlessingRates,
  maxNgPlus,
  ashAttack,
  fixedSkillsChoice,
  labelSeparator,
  stackTiers,
  allAttacks,
  attackTimingNotes,
  ammoClassLabels,
} = constants;

/** Attacks that are chains of several steps, weighted towards the first */
export const chainAttacks: ReadonlySet<string> = new Set(constants.chainAttacks);
/** Mounted attacks, whose L1 and L2 are their R1 and R2 on the left side */
export const mountedAttacks: ReadonlySet<string> = new Set(constants.mountedAttacks);
/**
 * Attacks done once from a block or a critical hit: the hits tooltip leaves out when the same
 * attack could start again, and their values per second last until the earliest attack, roll,
 * block, or movement can start
 */
export const oneOffAttacks: ReadonlySet<string> = new Set(constants.oneOffAttacks);
/** The ammunition each ranged weapon type uses */
export const weaponTypeAmmoClasses: ReadonlyMap<WeaponType, AmmoClass> = new Map(
  constants.weaponTypeAmmoClasses,
);
