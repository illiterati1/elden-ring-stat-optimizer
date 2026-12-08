/**
 * The engine's calculations for the in-game tests (test/in-game.test.ts) and scripts/predict.ts:
 * the old TS helpers' signatures without their game data arguments (movesets, ashes), backed by
 * the Rust engine through the WASM, which reads its own game data. The engine must have started
 * with the game data first (test/setupEngine.ts: vitest's setup file; scripts import it first).
 *
 * Weapons are passed as getWeapon, withAmmo and findWeapon give them, or changed copies; buffs,
 * ammunition and enemies as the page data has them (gameBuffs, gameAmmo, gameEnemyAreas).
 */
import { readFileSync } from "node:fs";
import * as wasm from "../crates/er-calc-wasm/pkg/er_calc_wasm.js";
import type { Attributes, Weapon, WeaponAttackResult } from "../src/calculator/calculator.ts";
import type { Attribute } from "../src/calculator/attributes.ts";
import type { AttackPowerType } from "../src/calculator/attackPowerTypes.ts";
import type {
  AttackData,
  BuffEffect,
  BuildRequest,
  BuildResult,
  HpDamage,
  SkillUpkeep,
} from "../src/optimizer/build.ts";
import type { OptimizationCurve, OptimizeOptions } from "../src/optimizer/optimizer.ts";
import type { Defense } from "../src/optimizer/defense.ts";
import type { AttackChoice, ChainLimit } from "../src/app/useMovesets.ts";
import type { AshAttack, SkillVariant } from "../src/app/useAshes.ts";
import type { AmmoGroup } from "../src/app/useAmmo.ts";
import type { Buff } from "../src/app/useBuffs.ts";
import type { Enemy } from "../src/app/useEnemies.ts";
import { canTwoHand as canTwoHandByName, findWeapon } from "../src/engine/engine.ts";
import { constants } from "../src/engine/constants.ts";
import { getPageData, type EnemyAreaItem } from "../src/engine/pageData.ts";

export { AttackPowerType } from "../src/calculator/attackPowerTypes.ts";
export { getAllocation } from "../src/optimizer/allocations.ts";
export { getAshChoices, parseAshChoice } from "../src/engine/engine.ts";
export { attackTimingNotes, scadutreeBlessingRates } from "../src/engine/constants.ts";

export const allAttributes = constants.enums.attributes;
export const allDamageTypes = constants.enums.damageTypes;
export const allPhysicalTypes = constants.enums.physicalTypes;

/** Every buff, as buffs.json has them (with the page data's extras) */
export const gameBuffs = () => getPageData(false).buffs;
/** Every ammunition group, as ammo.json has them (with the page data's extras) */
export const gameAmmo = () => getPageData(false).ammo;
/** Every enemy area, as enemies.json has them (with the page data's extras) */
export const gameEnemyAreas = () => getPageData(false).enemyAreas;

/** A game data JSON file as it is, for checking the data itself (e.g. "ashes.json") */
export function readGameData<T = unknown>(file: string): T {
  return JSON.parse(readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8")) as T;
}

/** The weapons getWeapon gave, by object, with their names */
const weaponNames = new WeakMap<Weapon, string>();
const weaponsByName = new Map<string, Weapon>();

/** The weapon with this full name (e.g. "Heavy Longsword"); the same object each time */
export function getWeapon(name: string): Weapon {
  let weapon = weaponsByName.get(name);
  if (!weapon) {
    weapon = findWeapon(name);
    if (!weapon) throw new Error(`No weapon named ${name}`);
    weaponsByName.set(name, weapon);
    weaponNames.set(weapon, name);
  }
  return weapon;
}

/** A weapon for the WASM: its name if it's getWeapon's (so it needn't be converted), or itself */
const weaponArg = (weapon: Weapon): string | Weapon => weaponNames.get(weapon) ?? weapon;

const orUndefined = <T>(value: T | null | undefined): T | undefined => value ?? undefined;

/** A ranged weapon firing this ammunition */
export const withAmmo = (weapon: Weapon, group: AmmoGroup): Weapon =>
  wasm.withAmmo(weapon, group) as Weapon;

/** Ammunition's names, any words they all end with once */
export const getAmmoLabel = (group: AmmoGroup): string => wasm.getAmmoLabel(group);

/** An attack's data, or undefined if the weapon doesn't have it */
export const getAttackData = (
  weapon: Weapon,
  attack: AttackChoice,
  twoHanding: boolean,
  chainWeight: number,
  sumChains = false,
  limit?: ChainLimit,
): AttackData | undefined =>
  orUndefined(
    wasm.getAttackData(weaponArg(weapon), attack, twoHanding, chainWeight, sumChains, limit),
  ) as AttackData | undefined;

/** An Ash of War picker choice's attack on a weapon, or why it's unavailable */
export const getAshAttack = (
  weapon: Weapon,
  choice: string,
  twoHanding: boolean,
  chainWeight = 0.5,
  sumChains = false,
  limit?: ChainLimit,
  offhandName?: string,
): AshAttack =>
  wasm.getAshAttack(
    weaponArg(weapon),
    choice,
    twoHanding,
    chainWeight,
    sumChains,
    limit,
    offhandName,
  ) as AshAttack;

/** Each version of an Ash of War picker choice's attack on a weapon */
export const getAshAttacks = (
  weapon: Weapon,
  choice: string,
  twoHanding: boolean,
  chainWeight = 0.5,
  sumChains = false,
  limit?: ChainLimit,
): { ash: AshAttack; variant?: SkillVariant }[] =>
  wasm.getAshAttacks(weaponArg(weapon), choice, twoHanding, chainWeight, sumChains, limit) as {
    ash: AshAttack;
    variant?: SkillVariant;
  }[];

/** A weapon's own skill's buff cast again when it runs out, if it has to be */
export const getSkillUpkeep = (weaponName: string, skill: string): SkillUpkeep | undefined =>
  orUndefined(wasm.getSkillUpkeep(weaponName, skill)) as SkillUpkeep | undefined;

/** An Ash of War picker value for a skill's follow-up */
export const withFollowUp = (ash: string, followUp: string): string =>
  wasm.withFollowUp(ash, followUp);

/** Why an attack too slow to roll in time can't be used */
export const tooSlowReason: string = wasm.tooSlowReason();

/** The weapon's base stance damage: its ammunition's if it fires any, or its affinity's */
export const getStanceBase = (weapon: Weapon): number => wasm.getStanceBase(weapon);

/** A powerstance attack with its left hand hits' attack rows for the off hand weapon */
export const withOffhandRows = (
  attack: AttackData,
  mainWeaponName: string,
  offhandWeaponName: string,
): AttackData => wasm.withOffhandRows(attack, mainWeaponName, offhandWeaponName) as AttackData;

/** Whether the weapon can be two handed, for the attack */
export const canTwoHand = (weapon: Weapon, attack?: string): boolean =>
  canTwoHandByName(weapon.name, attack);

/** Whether the off hand weapon powerstances with the main one */
export const powerstancesWith = (main: Weapon, offhand: Weapon): boolean =>
  wasm.powerstancesWith(main, offhand);

/** The ammunition's bonuses from the off hand weapon with this name */
export const getAmmoOffhandEffects = (weapon: Weapon, offhandName?: string): BuffEffect[] =>
  wasm.getAmmoOffhandEffects(weapon, offhandName) as BuffEffect[];

/** The buffs' effects combined as the app combines them */
export const getBuffEffects = (
  buffs: readonly Buff[],
  stackTier: number,
  health = 100,
): BuffEffect[] => wasm.getBuffEffects(buffs, stackTier, health) as BuffEffect[];

/** The page data's entry for a buff, which must be one of gameBuffs() */
function pageBuff(buff: Buff) {
  const found = gameBuffs().find((candidate) => candidate === buff);
  if (!found) throw new Error(`${buff.name} isn't one of gameBuffs()`);
  return found;
}

/** The HP percentages where the buffs (from gameBuffs()) start or stop applying */
export const getHpStops = (buffs: readonly Buff[]): number[] =>
  Array.from(wasm.getHpStops(buffs.map((buff) => pageBuff(buff).key)));

/** What a buff (from gameBuffs()) does, e.g. "×1.15 damage (skills)" */
export const describeBuff = (buff: Buff): string => pageBuff(buff).description;

/** Whether only some weapons get a buff (from gameBuffs()), from their own skill or passive */
export const isWeaponOnlyBuff = (buff: Buff): boolean => pageBuff(buff).weaponOnly;

/** The area names of the page data's enemies (debug Training Dummy included), by object */
let enemyAreaNames: WeakMap<Enemy, string> | undefined;

/**
 * An enemy's HP and defenses at an NG+ level (0 for NG); the enemy must be from gameEnemyAreas()
 * or the debug page data's
 */
export function getEnemyStats(
  enemy: Enemy,
  ngPlus: number,
  radahnBeaten: boolean,
): { hp: number; defense: number[] } {
  if (!enemyAreaNames) {
    enemyAreaNames = new WeakMap();
    for (const debug of [false, true]) {
      for (const area of getPageData(debug).enemyAreas as EnemyAreaItem[]) {
        for (const item of area.enemies) enemyAreaNames.set(item, area.name);
      }
    }
  }
  const areaName = enemyAreaNames.get(enemy);
  if (areaName == null) throw new Error(`${enemy.name} isn't one of the page data's enemies`);
  return wasm.getEnemyStats(
    areaName,
    (enemy as { key?: string }).key ?? "",
    ngPlus,
    radahnBeaten,
  ) as { hp: number; defense: number[] };
}

/** The Blue Dancer Charm's damage multiplier at an equip weight */
export const getEquipWeightRate = (weight: number): number => wasm.getEquipWeightRate(weight);

/** Percentage of max HP damage over all its ticks, each rounded down */
export const getHpDamage = (hpDamage: HpDamage, enemyHp: number, hpBurnDamageRate = 1): number =>
  wasm.getHpDamage(hpDamage, enemyHp, hpBurnDamageRate);

/** A buff's upkeep with its cast time at a Dexterity */
export const getUpkeepAtDex = (upkeep: SkillUpkeep, dex: number): SkillUpkeep =>
  wasm.getUpkeepAtDex(upkeep, dex) as SkillUpkeep;

/** A weapon's attack at an upgrade level, by attack power type */
export const getLevelAttack = (
  weapon: Weapon,
  upgradeLevel: number,
): Partial<Record<AttackPowerType, number>> =>
  wasm.getLevelAttack(weapon, upgradeLevel) as Partial<Record<AttackPowerType, number>>;

/** A weapon's scaling with a stat at an upgrade level, if it has any */
export const getLevelScaling = (
  weapon: Weapon,
  upgradeLevel: number,
  attribute: Attribute,
): number | undefined => orUndefined(wasm.getLevelScaling(weapon, upgradeLevel, attribute));

/** A weapon's attack power and spell scaling with these stats */
export const getWeaponAttack = (options: {
  weapon: Weapon;
  attributes: Attributes;
  twoHanding?: boolean;
  upgradeLevel: number;
}): WeaponAttackResult =>
  (wasm.getWeaponAttacks(options.weapon, [options]) as WeaponAttackResult[])[0];

/** One damage type's damage after defense and negation */
export const getDamageAfterDefense = (
  attackPower: number,
  defense: Defense,
  motionValue = 100,
): number => wasm.getDamageAfterDefense(attackPower, defense, motionValue);

/** One damage type's damage with the options' hits or motion value */
export const getDamage = (
  damageType: AttackPowerType,
  attackPower: number,
  defense: Defense | undefined,
  damageOptions: Pick<
    OptimizeOptions,
    "motionValue" | "hits" | "physicalNegation" | "damageMultipliers"
  >,
): number => wasm.getDamage(damageType, attackPower, defense, damageOptions);

/** The objective's value at these leveled attributes, or undefined if it doesn't apply */
export const evaluateObjective = (
  options: OptimizeOptions,
  leveled: Attributes,
): number | undefined => orUndefined(wasm.evaluateObjective(options, leveled));

/** The best attributes at every level, or undefined if the objective doesn't apply */
export const optimizeAttributes = (options: OptimizeOptions): OptimizationCurve | undefined =>
  orUndefined(wasm.optimizeAttributes(options)) as OptimizationCurve | undefined;

/**
 * One weapon's build; onCurveOptions, if given, is called with the options of each curve the build
 * finds (with optimizeAttributes), and what it throws is thrown on
 */
export const optimizeBuild = (
  request: BuildRequest,
  onCurveOptions?: (options: OptimizeOptions) => unknown,
): BuildResult => wasm.optimizeBuild(request, onCurveOptions) as BuildResult;
