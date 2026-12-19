/**
 * Types of what crosses the boundary with the Rust engine (crates/er-calc through the WASM), written
 * by hand: the game data's items, requests, results and the settings they're built from. The enum
 * lists are the boundary's key encoding (types.test.ts checks them against the engine's).
 */
import type { PackedAllocations } from "./allocations.ts";
import type { AppState } from "../app/useAppState.ts";

export const AttackPowerType = {
  PHYSICAL: 0,
  MAGIC: 1,
  FIRE: 2,
  LIGHTNING: 3,
  HOLY: 4,
  POISON: 5,
  SCARLET_ROT: 6,
  BLEED: 7,
  FROST: 8,
  SLEEP: 9,
  MADNESS: 10,
  DEATH_BLIGHT: 11,
} as const;

export type AttackPowerType = typeof AttackPowerType[keyof typeof AttackPowerType];

export const allDamageTypes: AttackPowerType[] = [
  AttackPowerType.PHYSICAL,
  AttackPowerType.MAGIC,
  AttackPowerType.FIRE,
  AttackPowerType.LIGHTNING,
  AttackPowerType.HOLY,
];

export const allStatusTypes: AttackPowerType[] = [
  AttackPowerType.POISON,
  AttackPowerType.SCARLET_ROT,
  AttackPowerType.BLEED,
  AttackPowerType.FROST,
  AttackPowerType.SLEEP,
  AttackPowerType.MADNESS,
  AttackPowerType.DEATH_BLIGHT,
];

export const WeaponType = {
  DAGGER: 1,
  STRAIGHT_SWORD: 3,
  GREATSWORD: 5,
  COLOSSAL_SWORD: 7,
  CURVED_SWORD: 9,
  CURVED_GREATSWORD: 11,
  KATANA: 13,
  TWINBLADE: 14,
  THRUSTING_SWORD: 15,
  HEAVY_THRUSTING_SWORD: 16,
  AXE: 17,
  GREATAXE: 19,
  HAMMER: 21,
  GREAT_HAMMER: 23,
  FLAIL: 24,
  SPEAR: 25,
  GREAT_SPEAR: 28,
  HALBERD: 29,
  REAPER: 31,
  FIST: 35,
  CLAW: 37,
  WHIP: 39,
  COLOSSAL_WEAPON: 41,
  LIGHT_BOW: 50,
  BOW: 51,
  GREATBOW: 53,
  CROSSBOW: 55,
  BALLISTA: 56,
  GLINTSTONE_STAFF: 57,
  DUAL_CATALYST: 59,
  SACRED_SEAL: 61,
  SMALL_SHIELD: 65,
  MEDIUM_SHIELD: 67,
  GREATSHIELD: 69,
  TORCH: 87,
  HAND_TO_HAND: 88,
  PERFUME_BOTTLE: 89,
  THRUSTING_SHIELD: 90,
  THROWING_BLADE: 91,
  BACKHAND_BLADE: 92,
  LIGHT_GREATSWORD: 93,
  GREAT_KATANA: 94,
  BEAST_CLAW: 95,
} as const;

export type WeaponType = typeof WeaponType[keyof typeof WeaponType];

export const allAttributes = ["str", "dex", "int", "fai", "arc"] as const;

export type Attribute = typeof allAttributes[number];

export type Attributes = Record<Attribute, number>;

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
  weight: number;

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

export interface WeaponAttackResult {
  upgradeLevel: number;
  attackPower: Partial<Record<AttackPowerType, number>>;
  spellScaling: Partial<Record<AttackPowerType, number>>;
  ineffectiveAttributes: Attribute[];
  ineffectiveAttackPowerTypes: AttackPowerType[];
}

/**
 * An enemy's defense and damage negation against one damage type
 */
export interface Defense {
  /** Flat defense, compared against attack power to determine the defense multiplier */
  defense: number;

  /** Damage negation in percent. Negative values are weaknesses that increase damage taken */
  negation: number;
}

export type Defenses = Partial<Record<AttackPowerType, Defense>>;

/** Physical damage is split into these types, each with its own enemy negation */
export const allPhysicalTypes = ["standard", "slash", "strike", "pierce"] as const;

export type PhysicalType = typeof allPhysicalTypes[number];

export const allStats = ["vig", "min", "end", "str", "dex", "int", "fai", "arc"] as const;

export type Stat = typeof allStats[number];

export type Stats = Record<Stat, number>;

export type StartingClassName =
  | "Vagabond"
  | "Warrior"
  | "Hero"
  | "Bandit"
  | "Astrologer"
  | "Prophet"
  | "Samurai"
  | "Prisoner"
  | "Confessor"
  | "Wretch"
  | "Idus Knight"
  | "Heavy Knight";

/**
 * Conditions for when to stop leveling. Each is optional (null = disabled), and the most
 * restrictive enabled condition wins.
 */
export interface Limits {
  /** Maximum number of levels to gain */
  maxLevels: number | null;

  /** Minimum objective points (AR, damage, or spell scaling) gained per level */
  minGainPerLevel: number | null;

  /** Minimum gain per level as a percentage of the current objective value */
  minRelativeGainPerLevel: number | null;

  /** Maximum total runes to spend */
  runeBudget: number | null;

  /** Stop once the objective reaches this value */
  targetValue: number | null;

  /**
   * Stop once the potential reaches this percentage: 0% is the value at the weapon's requirements
   * (or the class's base), 100% the value with 99 in each damage stat
   */
  targetPotential: number | null;

  /**
   * Stop once the potential left to gain, divided by the levels it takes to gain it, falls below
   * this percentage per level
   */
  minPotentialPerRemainingLevel: number | null;
}

/** Why leveling stopped ("assumed": stats assumed, see BuildRequest fixedAttributes) */
export type LimitReason = keyof Limits | "maxedOut" | "assumed";

/**
 * What to optimize for one weapon, with its weapons themselves (er_calc `BuildRequest<Weapon>`): what
 * the engine's optimizeBuild takes. The page and workers send BuildRequest instead, with the weapons by
 * name.
 */
export interface WeaponRequest {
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
  /** Also give each hit's damage by type (AttackResultHit damageByType) */
  damageByType?: boolean;
  /** Also give the chosen attack's damage per second at every level (ValueCurve dps), for the chart */
  dpsCurve?: boolean;
  /** The result's stats and value are the no-respec path's end (curve.path), if it has one */
  noRespec?: boolean;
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

/**
 * The best value achievable at each character level, so weapons can be compared at any level
 * without recalculating
 */
export interface ValueCurvePath {
  /** The path's value at each level, from the curve's startLevel (typed, like ValueCurve.values) */
  values: Float64Array;
  /** The path's leveled attributes at each level (like ValueCurve.allocations) */
  allocations: PackedAllocations;
}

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
  /**
   * The best path that never lowers a stat (no respec), from the same start level; absent in fast
   * mode and for fixed attributes
   */
  path?: ValueCurvePath;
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
  /** True for a not counted hit that hits instead of the counted ones (e.g. Golden Slam's shockwave) */
  instead?: boolean;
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
  /** For a left hand hit, its behavior judge ID (the engine's withOffhandRows) */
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
  /** Unrounded damage of each damage type that has any; only if the request set damageByType */
  damageByType?: Partial<Record<AttackPowerType, number>>;
  stance: number;
  status: Partial<Record<AttackPowerType, number>>;
  /** Unset for hits with no physical damage, e.g. a magic projectile */
  physicalType?: PhysicalType;
  kind?: string;
  tick?: boolean;
  /** True for a hit shown but not counted in the totals */
  notCounted?: boolean;
  /** True for a not counted hit that hits instead of the counted ones (e.g. Golden Slam's shockwave) */
  instead?: boolean;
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
  /** The value at the end of the no-respec path (curve.path), if it has one */
  pathFinalValue?: number;
  /** With noRespec, finalValue and attributes for the best stats at the same levels */
  bestValue?: number;
  bestAttributes?: Attributes;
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
  /**
   * The values at 0% and 100% potential, on the curve values' footing (HP damage included), so the
   * potential at each level can be charted
   */
  potentialRange?: { min: number; max: number };
  /** The weapon's scaling for each attribute at its upgrade level (1 = 100) */
  scaling: Partial<Record<Attribute, number>>;
  /**
   * For attributes the attack scales by more than one amount (scaling shows the highest), each
   * amount and what it applies to
   */
  mixedScaling?: Partial<Record<Attribute, ScalingSource[]>>;
}

/**
 * What to maximize: total AR, AR of a single damage type, or spell scaling
 */
export type Objective = "totalAttack" | "spellScaling" | AttackPowerType;

export interface OptimizeOptions {
  weapon: Weapon;

  /** The actual upgrade level of this weapon (i.e. already converted for somber weapons) */
  upgradeLevel: number;

  twoHanding: boolean;

  /** The character's current leveled attributes */
  attributes: Attributes;

  /** Extra attribute points that don't count towards level, e.g. from talismans */
  bonusAttributes: Attributes;

  objective: Objective;

  /** Enemy defenses. Only applies to AR objectives, not spell scaling */
  defenses?: Defenses;

  /** Motion value of the attack in percent, used along with defenses. Defaults to 100 */
  motionValue?: number;

  /**
   * The hits of a chosen attack. If set, the objective is the weighted sum of each hit's damage,
   * each with its own motion value, rather than attack power (or damage with motionValue).
   */
  hits?: AttackHit[];

  /** Multipliers to damage dealt by damage type, after defenses */
  damageMultipliers?: Weapon["damageMultipliers"];

  /**
   * If set, only find the best allocation for (at most) this many levels, rather than for every
   * number of levels, which is much faster (e.g. for a respec at a fixed level)
   */
  onlyLevels?: number;

  /** Enemy negation for each physical type, used for each hit's physical damage */
  physicalNegation?: Record<PhysicalType, number>;

  /**
   * True for an attack that can't be done at all without the weapon's requirements (a skill): it
   * does nothing while any is unmet, rather than having its scaling penalized
   */
  needsRequirements?: boolean;

  /**
   * The weapon whose scaling hits' spellBuffAttack uses: the catalyst's spell scaling for one stat,
   * for every damage type (see getSpellBuffWeapon)
   */
  spellBuffWeapon?: Weapon;

  /**
   * The off hand weapon that powerstance hits with the left hand (offhand) use, with its attack and
   * scaling at its own upgrade level placed at upgradeLevel (see alignWeapon)
   */
  offhandWeapon?: Weapon;
}

export interface AttackHit {
  motionValue: number;
  /**
   * Motion values for each damage type (by AttackPowerType) if they differ, e.g. a magic-only
   * projectile. Otherwise motionValue applies to every damage type.
   */
  motionValues?: readonly number[];
  /** How much this hit counts, e.g. less for later hits of a chain */
  weight: number;
  /** True if this hit doesn't get two handing's Strength bonus, e.g. the Lizard Greatsword's R2 projectile */
  noTwoHandBonus?: boolean;
  physicalType: PhysicalType;
  /**
   * Flat attack for each damage type (by AttackPowerType), already multiplied by the weapon's base
   * attack rate, that scales with stats like base attack, e.g. Bloodfiend's Arm's R2 area attack
   */
  flatAttack?: readonly number[];
  /** True for flat attack not added to the weapon's base attack, which doesn't scale */
  fixedFlatAttack?: boolean;
  /**
   * A weapon buff's flat attack for each damage type (by AttackPowerType), already multiplied by its
   * motion value, which doesn't scale, e.g. Sacred Blade's 90 holy
   */
  buffAttack?: readonly number[];
  /**
   * A weapon buff's flat attack for each damage type, which scales like options.spellBuffWeapon,
   * e.g. Electrify Armament's 75 lightning times the seal's Faith spell scaling
   */
  spellBuffAttack?: readonly number[];
  /** Damage multipliers for this hit by damage type, after defenses, e.g. from talismans */
  damageRates?: readonly number[];
  /** For a term's copy of a hit (e.g. for its flat attack), the hit it's part of */
  source?: AttackHit;
  /**
   * Which stats scale this hit (its motion values' attack power and its flat attack), if not the
   * weapon's own (overwriteAttackElementCorrectId), e.g. staves' melee hits use standard scaling
   */
  attackElementCorrect?: Weapon["attackElementCorrect"];
  /** attackElementCorrect's Influence*CorrectRate, if any (see getWeaponAttack) */
  attackElementInfluence?: Weapon["attackElementInfluence"];
  /** True for a powerstance hit with the off hand weapon (options.offhandWeapon), if there is one */
  offhand?: boolean;
}

export interface OptimizationCurve {
  /**
   * values[n] is the best objective value achievable by gaining at most n levels. With onlyLevels,
   * values[0] is the value for `levels` levels instead.
   */
  values: number[];

  /** Allocation n (see getAllocation) is the leveled attributes that achieve values[n] */
  allocations: PackedAllocations;

  /** False if a heuristic search was used, so the values may be slightly below optimal */
  exact: boolean;

  /** With onlyLevels, the number of levels values[0] is for (fewer if every stat is maxed) */
  levels?: number;
}

/** One of the scaling values an attack uses for an attribute, and what it applies to */
export interface ScalingSource {
  value: number;
  damageType: AttackPowerType;
  /**
   * What the scaled attack is, if not the weapon's own: the off hand weapon's attack (powerstance),
   * a hit's flat attack (e.g. a skill's), or a weapon buff's attack scaled by the catalyst
   */
  kind?: "offhand" | "flat" | "spellBuff";
}

/**
 * One damage type's contribution to the objective, split into base attack and the bonus from
 * each attribute
 */
export interface BreakdownRow {
  damageType: AttackPowerType;

  /** Base attack (or 100 for spell scaling), after the penalty if requirements aren't met */
  base: number;

  /** Attack power added by each attribute */
  attributes: Partial<Record<Attribute, number>>;

  /** True if requirements aren't met, so the base is reduced and attributes add nothing */
  penalized: boolean;

  /** Attack power added by weapon buffs (e.g. a grease, or Bloodflame Blade scaled by the catalyst) */
  buff?: number;

  /** Attack power (or spell scaling) for this damage type, including buffs' */
  total: number;

  /** Damage after enemy defenses, if enabled */
  damage?: number;

  /** True if this is the single damage type being maximized */
  maximized: boolean;

  /**
   * True if the weapon has no attack power of this type, and only a chosen attack's flat attack
   * deals it (so only damage applies, and any buff's attack power)
   */
  flatOnly?: boolean;
}

/** An attack's name, one of the engine's attacks (constants allAttacks), e.g. "R1" */
export type AttackName = string;

export type AttackChoice = AttackName;

/** Chains cut short: to a number of steps, or the steps that fit a time budget */
export type ChainLimit = { steps: number } | { seconds: number };

/**
 * [motion value, status motion value, stance motion value, physical type, details?], like a moveset
 * hit, except physical type 4 and 5 are the weapon's own first and second types
 */
type AshHit = [
  number | number[],
  number,
  number,
  number,
  {
    flat?: number[];
    /** True for flat attack not added to the weapon's base attack, assumed not to scale */
    fixed?: boolean;
    correct?: Weapon["attackElementCorrect"];
    /** Its overwritten scaling's Influence*CorrectRate, e.g. Lifesteal Fist's grab's */
    influence?: Weapon["attackElementInfluence"];
    noTwoHandBonus?: boolean;
    kind?: string;
    tick?: boolean;
    /** Seconds between a projectile tick's hits */
    tickInterval?: number;
    /** How long ticks last, in seconds, if known (e.g. a lingering cloud's) */
    tickDuration?: number;
    /** Seconds before the first tick, if not right away */
    tickDelay?: number;
    /** Flat stance damage */
    stance?: number;
    /** The skill's own weapon buff's flat attack by damage type */
    buff?: number[];
    /** How much of a weapon buff's flat attack the hit gets, in percent, if not 100 */
    buffMotionValue?: number;
    /** The hit's own damage multipliers by damage type, from an effect its skill applies */
    damageRates?: number[];
    /** True for a critical hit (AtkParam throwFlag 2, e.g. a throw's), which gets criticalRate */
    critical?: boolean;
    /** Damage over time of a percentage of the enemy's max HP, e.g. black flame */
    hpDamage?: HpDamage;
    /** True for a hit left out of the total, whose damage the skill's note shows instead */
    uncounted?: boolean;
    /** True for a hit shown with the others but not counted in the total */
    notCounted?: boolean;
    /** True for a not counted hit that hits instead of the counted ones */
    instead?: boolean;
    /** Attack subcategories, which some buffs only apply to (e.g. 112 Skill Attack) */
    categories?: number[];
    /**
     * Status buildup the hit applies through its own effects, by AttackPowerType: as is, or with
     * the weapon's status correction (e.g. Blood Blade's projectile 60 and slash 55 blood loss)
     */
    status?: Partial<Record<AttackPowerType, number>>;
    scaledStatus?: Partial<Record<AttackPowerType, number>>;
  }?,
];

interface SkillHits {
  /** Empty for skills that only do damage with follow-ups, e.g. stances like Unsheathe */
  main: AshHit[];
  /** A bow's skill's main attack with ammunition that fires it differently, by its name */
  ammo?: Record<string, AshHit[]>;
  /** A follow-up's note is shown with its results, e.g. that it can hit more than counted */
  followUps: {
    label: string;
    hands?: "1h" | "2h";
    hits: AshHit[];
    note?: string;
    /** The button a chain's step is done with, if not its label's, e.g. Flame Skewer's #2 (R2) */
    button?: "R1" | "R2";
  }[];
  /** True if this version puts its own weapon buff on the weapon, e.g. the Dragon Halberd's */
  weaponBuff?: boolean;
  /** For a buff that changes the weapon's own attacks, casting it again (see AttackData upkeep) */
  upkeep?: SkillUpkeep;
  /**
   * For a buff that changes the weapon's own attacks (weaponAttackSkills), the hits it adds to them,
   * by attack and hands ("R2|1h"): each step's (until the last that has one), the version whose hit
   * it is, when it hits after the step's start, and whether it's the left hand
   * weapon's
   */
  extraHits?: Record<string, { hit: string; time: number; left?: boolean }[][]>;
  /** A note shown with this version's results, e.g. the Wing of Astel's Nebula's */
  note?: string;
  /**
   * Each part's timing (the main attack's is ""), by the weapon animation range it's for
   * (Ashes["weapons"] skillRange; "0" is the default), from the skill's animations
   */
  timing?: Record<string, Record<string, SkillPartTiming>>;
}

/** A skill part's timing, in seconds from when its animation starts (see build_ash_data.py) */
interface SkillPartTiming {
  /**
   * For an uncharged version, how long after the press its animation starts: once the charged
   * one's charging window opens (like tapped R2s)
   */
  start?: number;
  hits: number[];
  /**
   * Each of the part's hits' own time, in order (null if unknown), where they aren't just its
   * animation's hits
   */
  hitTimes?: (number | null)[];
  /** Which of the part's hits' times are approximate (projectiles': when they're created) */
  approximate?: number[];
  /** When it can be cancelled into another skill (or its chain's next step) */
  L2?: number;
  /**
   * Until when using it again doesn't add to it (its effects don't stack, e.g. Deadly Poison
   * Spray's cloud), so it's repeated from then for its cycle, though it can be used again sooner
   */
  noStack?: number;
  R1?: number;
  R2?: number;
  rightHandAttack?: number;
  /** When it can be rolled out of after its last hit */
  roll?: number;
  /** When it can be rolled out of before its last hit, skipping the hits after (e.g. Flame Dance) */
  earlyRolls?: number[];
  /** True if the last early roll's window stays open past the last hit (so it's the same roll) */
  earlyRollStaysOpen?: boolean;
  block?: number;
  /** When moving can end it */
  move?: number;
  /**
   * Its stamina costs (for a loop, each pass's), each window's, before the weapon's staminaRate (each
   * is rounded down after it, see chargedStamina)
   */
  stamina?: number[];
  /** For a loop, how long each pass takes */
  loop?: number;
  /**
   * For a loop, how long until it starts; for a stance's chain that doesn't go back through the
   * stance, how long from the press until its first step's (e.g. Muleta's R2)
   */
  opening?: number;
  /**
   * For a loop with hits before its first pass (e.g. Spinning Wheel's), when they land in its
   * animation, and how many of its hits they are: the opening is a step of its own, done once
   */
  openingHits?: number[];
  loopFrom?: number;
  /** For a loop with hits before its first pass, its opening's stamina costs, if measured */
  openingStamina?: number[];
  /** For a stance's attack, how much later it starts with Rellana's Cameo (StepTimes holdWait) */
  holdWait?: number;
}

/** Ashes of War and skills, generated by scripts/build_ash_data.py */
export interface Ashes {
  ashes: { name: string; mounts: number[]; affinities: number[] }[];
  weapons: Record<
    string,
    {
      skill: string;
      canChange: boolean;
      types: number[];
      /** Which of a skill's animations it uses (see SkillHits timing) */
      skillRange?: number;
      /**
       * Its skills' stamina costs are multiplied by this (its staminaConsumptionRate), if not 1, like
       * its attacks' (tested in game: Lion's Claw on a Greatsword and a Short Sword)
       */
      staminaRate?: number;
      /**
       * Its critical hits' damage multiplier (its Critical stat over 100), if not 1, after defenses
       * (tested in game: Lifesteal Fist on the Hookclaws, Critical 110)
       */
      criticalRate?: number;
    }
  >;
  skills: Record<
    string,
    {
      generic?: SkillHits;
      classes?: Record<string, SkillHits>;
      unique?: Record<string, SkillHits>;
      /** True if the skill puts its own weapon buff on the weapon, replacing any other */
      weaponBuff?: boolean;
      /** A note shown with the skill's results, e.g. that it can hit more than counted */
      note?: string;
      /** A label shown with a fixed skill with one version, e.g. Dynast's Finesse's "Follow-up R2" */
      label?: string;
    }
  >;
}

/**
 * A skill's attack, or why there isn't one. A weapon whose skill does no damage is shown with the
 * reason (shown), rather than left out like one that can't use the skill.
 */
export type AshAttack =
  | { skill: string; attack: AttackData }
  | { unavailableReason: string; shown?: boolean };

/** A version of a weapon's fixed skill, e.g. Moonveil's Transient Moonlight R2 */
export interface SkillVariant {
  /** The picker's label for it, e.g. "Transient Moonlight (R2)" */
  label: string;
  /** What sets it apart, e.g. "R2" */
  short: string;
}

export type BuffKind =
  | "talisman"
  | "armor"
  | "tear"
  | "consumable"
  | "spell"
  | "skill"
  | "spirit"
  | "rune"
  | "offhand"
  | "weaponEffect"
  | "counter"
  | "wet"
  | "debuff";

export type ArmorSlot = "head" | "body" | "arms" | "legs";

/**
 * Consumables', spells', skills', and spirit ashes' in-game stacking groups: only one weapon, body,
 * and aura buff is active at a time, and unique buffs stack with everything
 */
export type BuffType = "weapon" | "body" | "aura" | "unique";

export interface HpRange {
  min?: number;
  max?: number;
}

export interface Buff {
  kind: BuffKind;
  name: string;
  effects: (BuffEffect & {
    /** Points added to stats */
    stats?: Partial<Attributes>;
    /** Effects of the same group replace each other, e.g. 162 for weapon buffs */
    group?: number;
    /** True if it only applies to counterattacks (the Spear Talisman) */
    counter?: boolean;
    /**
     * For successive attack stacks, the damage multiplier at each tier (attackRates or damageRates
     * is the last tier's)
     */
    tierRates?: number[];
    /** The HP percentages it applies at: at least min, below max (e.g. Shriek of Sorrow's levels) */
    hp?: HpRange;
  })[];
  /** For talismans, armor, and off-hand weapons, their weight (for the Blue Dancer Charm) */
  weight?: number;
  /** For armor, which slot it goes in */
  slot?: ArmorSlot;
  /** For consumables, spells, skills, and spirit ashes, which stacking group it's in */
  type?: BuffType;
  /**
   * For a weapon's own skill or passive (e.g. the Ornamental Straight Sword's Golden Tempering, or
   * the Inseparable Sword's Sacred Blade, also an Ash of War's), its weapon buff effects on the weapons
   * that have it, by weapon name
   */
  weapons?: Record<string, Buff["effects"]>;
  /**
   * True if weapons can only be one handed with it, e.g. a shield's skill (other than skillOf,
   * which can still be two handed)
   */
  oneHanded?: boolean;
  /** For a skill that only one weapon has, its name */
  skillOf?: string;
  /** For spells, the stats needed to cast them */
  requirements?: Partial<Attributes>;
  /**
   * For a weapon buff spell short enough to count casting it again (e.g. Black Flame Blade's 7
   * seconds), how long casting it takes and how long it lasts (AttackData buffUpkeep)
   */
  upkeep?: SkillUpkeep;
  /** When it applies, if the data doesn't say, e.g. "Below 20% HP" */
  note?: string;
  /**
   * Keys it can't be used with another buff with, e.g. talismans of the same group, or conditions as
   * "condition:state", which conflict with other states of the same condition ("hp:full" and
   * "hp:low"); see buffsConflict
   */
  exclusive?: string[];
}

/** A successive attack stack tier (0 for inactive: no successive attack bonus; constants stackTiers) */
export type StackTier = 0 | 1 | 2 | 3;

export type AmmoClass = "arrow" | "greatarrow" | "bolt" | "ballistaBolt";

/**
 * One or more kinds of ammunition of the same class with identical damage, generated by
 * scripts/build_ammo_data.py
 */
export interface AmmoGroup {
  class: AmmoClass;
  names: string[];
  /** Base attack added to the weapon's, by damage type */
  attack: Partial<Record<AttackPowerType, number>>;
  /** Status buildup added to the weapon's */
  status: Partial<Record<AttackPowerType, number>>;
  /** Stance damage, which replaces the weapon's */
  stance?: number;
  /** Each shot's stamina cost, before the weapon's stamina rate */
  stamina?: number;
  /** Physical damage type, which replaces the weapon's */
  physicalType?: Weapon["ammoPhysicalType"];
  /** Damage multipliers against enemy types, e.g. Igon's Harpoon's ×1.3 against dragons */
  enemyTypeRates?: EnemyTypeRates;
  /** Bonuses for some weapons firing this, by weapon name */
  weaponBonuses?: Record<
    string,
    {
      /** Damage multipliers, e.g. the Lion Greatbow's ×1.2 physical for Radahn's Spears */
      damageMultipliers?: Partial<Record<AttackPowerType, number>>;
      /** More status buildup, e.g. the Serpent Bow's 15 poison for every arrow */
      status?: Partial<Record<AttackPowerType, number>>;
      /** Several bolts fired per shot, e.g. the Spread Crossbow's and Pulley Crossbow's three */
      shots?: AmmoShots;
    }
  >;
}

export interface Enemy {
  name: string;
  npcParamIds: number[];
  hp: number;
  /** How much stance damage breaks its stance (the same in NG+), or -1 if it has none (e.g. wildlife) */
  stance: number;
  /** Physical, magic, fire, lightning, holy */
  defense: number[];
  /**
   * Its HP (unrounded) and defenses in NG+ (journey 2), if it has an NG+ scaling effect, and its HP multiplier in
   * NG+ once Promised Consort Radahn has been beaten in an earlier journey, if any
   */
  ngPlus?: { hp: number; defense: number[]; radahnHpRate?: number };
  /** Standard, slash, strike, pierce, magic, fire, lightning, holy (percent) */
  negation: number[];
  /** Types some weapons and buffs do more damage to, e.g. "dragon" */
  types?: EnemyType[];
  /** True for allies, summonable helpers, and friendly or story state copies of NPCs */
  friendly?: boolean;
  boss?: boolean;
  /** True for wildlife, e.g. deer and eagles */
  neutral?: boolean;
  /**
   * What its own animations do to it when critical hits play them, if anything (e.g. Crucible
   * Knights' ×0.7, flying dragons' 6% of max HP on a large riposte)
   */
  criticalEffects?: CriticalEffects;
  /** Stance damage multiplier, if not 1 (e.g. 0.2 for ancient dragons), from its permanent SpEffects */
  stanceDamageRate?: number;
  /** How its stance differs otherwise, e.g. only on some body parts */
  stanceNote?: string;
  /** Damage multiplier on its weak spot from every attack, if noted (e.g. 3 for Smith Golems) */
  weakPartDamageRate?: number;
  /** Multiplier for max-HP burns (black flame, Destined Death), if not 1 (NpcParam hpBurnDamageRate) */
  hpBurnDamageRate?: number;
  /** The ripostes the player can do to it (e.g. ["Large Riposte"]), none if it can't be riposted */
  ripostes: string[];
  /** When some of its ripostes apply, e.g. { "Small Riposte": "when they fall from their mount" } */
  riposteNotes?: Record<string, string>;
}

export interface EnemyArea {
  name: string;
  region: string;
  /** The defenses most of the area's enemies have (physical, magic, fire, lightning, holy) */
  defense: number[];
  /** The same in NG+ (journey 2) */
  ngPlusDefense: number[];
  /** True for areas in the Realm of Shadow, where the Scadutree Blessing applies */
  dlc?: boolean;
  enemies: Enemy[];
}

/** The settings an area's enemies fill in */
export type EnemySettings = Pick<
  AppState,
  | "enemyArea"
  | "enemyKey"
  | "enemyInRealmOfShadow"
  | "enemyHp"
  | "enemyStance"
  | "criticalEffects"
  | "stanceDamageRate"
  | "hpBurnDamageRate"
  | "enemyRipostes"
  | "enemyTypes"
  | "defenses"
  | "physicalNegation"
>;

/**
 * A request to optimize, as Rust builds it and the workers take it: its weapon, off hand weapon and
 * catalyst by name (a ranged weapon's with its ammunition's label, e.g. "Longbow (Arrow)"), which
 * the engine looks up in its own game data
 */
export type BuildRequest = Omit<WeaponRequest, "weapon" | "offhand" | "catalyst"> & {
  weapon: string;
  offhand?: Omit<NonNullable<WeaponRequest["offhand"]>, "weapon"> & { weapon: string };
  catalyst?: string;
};
