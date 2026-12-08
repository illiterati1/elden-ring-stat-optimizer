/**
 * The page's lists from the Rust engine (er_calc `PageData`): weapon summaries, buffs, ammunition,
 * Ash of War choices and enemy areas, with the keys saved states and share links name them by, and
 * their labels and descriptions. Items are the old TS types with these extras, so code written for
 * those still type-checks.
 */
import type { Weapon } from "../calculator/weapon.ts";
import type { AmmoGroup } from "../app/useAmmo.ts";
import type { Buff } from "../app/useBuffs.ts";
import type { Enemy, EnemyArea } from "../app/useEnemies.ts";
import { getPageDataJs } from "./engine.ts";

/** What the page reads of a weapon */
export type WeaponSummary = Pick<
  Weapon,
  | "name"
  | "weaponName"
  | "affinityId"
  | "weaponType"
  | "maxUpgradeLevel"
  | "requirements"
  | "weight"
  | "dlc"
  | "paired"
  | "sorceryTool"
  | "incantationTool"
>;

/** A buff as buffs.json has it, with its extras */
export interface BuffItem extends Buff {
  /** Identifies it in the app state (`${kind}:${name}`) */
  key: string;
  /** Only some weapons get it, from their own skill or passive (e.g. Golden Tempering) */
  weaponOnly: boolean;
  /** It stacks with successive attacks */
  hasStackTiers: boolean;
  /** What it does, e.g. "×1.15 damage (skills)" */
  description: string;
}

/** An ammunition group as ammo.json has it, with its extras */
export interface AmmoItem extends AmmoGroup {
  /** Identifies it in the app state, e.g. "arrow:Arrow/Fire Arrow" */
  key: string;
  /** Its ammunition's names, any words they all end with once */
  label: string;
}

/** An enemy as enemies.json has it, with its extras */
export interface EnemyItem extends Enemy {
  /** Identifies it within its area */
  key: string;
  /** The group it's listed in: "Bosses", "Enemies", "Neutral" or "Friendly" */
  category: string;
  /** What its critical effects do, if it has any */
  criticalEffectsText?: string;
}

/** An enemy area as enemies.json has it, its enemies with their extras */
export interface EnemyAreaItem extends Omit<EnemyArea, "enemies"> {
  enemies: EnemyItem[];
}

export interface PageData {
  /** Every weapon, in the game data's order */
  weapons: WeaponSummary[];
  buffs: BuffItem[];
  ammo: AmmoItem[];
  /** The Ash of War picker's choices */
  ashChoices: { value: string; label: string }[];
  /** Each weapon's skill, and whether it can take an Ash of War instead, by weapon name */
  weaponSkills: Record<string, { skill: string; canChange: boolean }>;
  /** With debug, the Training Dummy area last */
  enemyAreas: EnemyAreaItem[];
  /** Weapon names in the game's order */
  weaponOrder: string[];
  /** Weapon names (each once, in the game data's order) that can be powerstanced in the off hand */
  powerstanceWeapons: string[];
  /** The catalysts' names, one of each weapon that casts spells */
  catalysts: string[];
}

const byDebug = new Map<boolean, PageData>();

/**
 * The page's lists, made once for each debug flag
 * @param debug with the debug Training Dummy area
 * @throws before the engine has the game data
 */
export function getPageData(debug: boolean): PageData {
  let data = byDebug.get(debug);
  if (!data) {
    data = getPageDataJs(debug);
    byDebug.set(debug, data);
  }
  return data;
}
