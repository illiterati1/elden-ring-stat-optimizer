import { useEffect, useState } from "react";
import type { EnemyType } from "../calculator/weapon.ts";
import { AttackPowerType } from "../calculator/attackPowerTypes.ts";
import type { CriticalEffects } from "../optimizer/build.ts";
import type { AppState } from "./useAppState.ts";
import { debug } from "./uiUtils.ts";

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

/** Uniquely identifies an enemy within its area */
export function getEnemyKey(enemy: Enemy) {
  return `${enemy.name}|${enemy.npcParamIds[0]}${enemy.friendly ? "|friendly" : ""}`;
}

export const maxNgPlus = 7;

/**
 * Multipliers on NG+ HP and defenses, and on the stance damage every enemy takes, for each later
 * journey, by NG+ level (ClearCountCorrectParam rows 1-7: the same for every defense;
 * SuperArmorDamageRate for stance, which the user confirmed in game)
 */
const ngPlusRates = [
  { hp: 1, defense: 1, stance: 1 },
  { hp: 1, defense: 1, stance: 1 },
  { hp: 1.1, defense: 1.025, stance: 0.95 },
  { hp: 1.15, defense: 1.05, stance: 0.9 },
  { hp: 1.2, defense: 1.1, stance: 0.85 },
  { hp: 1.3, defense: 1.15, stance: 0.8 },
  { hp: 1.35, defense: 1.2, stance: 0.7 },
  { hp: 1.4, defense: 1.3, stance: 0.6 },
] as const;

/** @returns the multiplier on the stance damage every enemy takes at an NG+ level (0 for NG) */
export function getNgPlusStanceRate(ngPlus: number) {
  return ngPlusRates[ngPlus]?.stance ?? 1;
}

/** @returns "NG", "NG+", "NG+2", etc. */
export function getNgPlusLabel(ngPlus: number) {
  return ngPlus === 0 ? "NG" : ngPlus === 1 ? "NG+" : `NG+${ngPlus}`;
}

/**
 * @returns what an enemy's critical effects do, the attacks with the same effect together, e.g.
 * "Riposte, Backstab and Lifesteal Fist's and Golden Crux's grabs: ×0.7 damage" or "Large Riposte: loses 6% of its max HP"
 */
export function describeCriticalEffects(effects: CriticalEffects) {
  const byDescription = new Map<string, string[]>();
  // (grabs last)
  const entries = Object.entries(effects).sort(([a], [b]) => +(a === "Grab") - +(b === "Grab"));
  for (const [attack, effect] of entries) {
    if (!effect) continue;
    const description = [
      effect.damageRate &&
        `×${effect.damageRate} damage${effect.from != null ? " on its big hit" : ""}`,
      effect.hpRate && `loses ${Math.round(effect.hpRate * 1000) / 10}% of its max HP`,
    ]
      .filter(Boolean)
      .join(", and ");
    const name = attack === "Grab" ? "Lifesteal Fist's and Golden Crux's grabs" : attack;
    byDescription.set(description, [...(byDescription.get(description) ?? []), name]);
  }
  return [...byDescription]
    .map(([description, attacks]) => {
      const names =
        attacks.length > 1
          ? `${attacks.slice(0, -1).join(", ")} and ${attacks[attacks.length - 1]}`
          : attacks[0];
      return `${names}: ${description}`;
    })
    .join(". ");
}

/**
 * @returns an enemy's HP and defenses at an NG+ level (0 for NG). Enemies with no NG+ scaling
 * effect (mostly wildlife) start from their NG stats, but later journeys still scale them.
 */
export function getEnemyStats(enemy: Enemy, ngPlus: number, radahnBeaten: boolean) {
  if (ngPlus === 0) return { hp: enemy.hp, defense: enemy.defense };
  const {
    hp,
    defense,
    radahnHpRate = 1,
  } = enemy.ngPlus ?? { hp: enemy.hp, defense: enemy.defense };
  const rates = ngPlusRates[ngPlus];
  return {
    // (NG+ HP is unrounded: the game rounds down after every multiplier)
    hp: Math.floor(hp * (radahnBeaten ? radahnHpRate : 1) * rates.hp),
    defense: defense.map((value) => value * rates.defense),
  };
}

/** @returns the defenses most of an area's enemies have at an NG+ level (0 for NG) */
export function getAreaDefense(area: EnemyArea, ngPlus: number) {
  if (ngPlus === 0) return area.defense;
  return area.ngPlusDefense.map((defense) => defense * ngPlusRates[ngPlus].defense);
}

/**
 * The Boss Arena mod's training dummy (NpcParam 36600015, the only row the mod adds), used for in-game tests:
 * 9999 HP and 100 defenses × SpEffect 7200's 7.422 and 1.232. Its negations were 0 until 2026-11-26 (tests
 * before then had none); now they're set in the mod to a different negative value per type, so each damage
 * type's share of a hit shows: damage cut rates standard 1.0, slash 1.1, strike 1.2, pierce 1.3, magic 1.05,
 * fire 1.15, lightning 1.25, holy 1.35. In NG+ its GameClearSpEffectID,
 * 7400, multiplies its defenses by 1.172 (tested in game in NG+1). Its NG+1 HP is 254846, as logged at full HP
 * since 2026-11-25 (about vanilla 7400's ×3.434; until 2026-11-24 the mod's ×7.0, 519488): Poison Moth Flight's
 * poisoned bonus (5% + 250) did 12992 and its poison (0.14% + 14) 370 a tick. It's on the Commoner model, which takes the normal riposte. Only offered with ?debug.
 */
export const trainingDummyArea: EnemyArea = {
  name: "Training Dummy",
  region: "Boss Arena (mod)",
  defense: [123.2, 123.2, 123.2, 123.2, 123.2],
  ngPlusDefense: [144.4, 144.4, 144.4, 144.4, 144.4],
  enemies: [
    {
      name: "Training Dummy",
      npcParamIds: [36600015],
      hp: 74212,
      stance: 100,
      defense: [123.2, 123.2, 123.2, 123.2, 123.2],
      negation: [0, -10, -20, -30, -5, -15, -25, -35],
      ngPlus: { hp: 254846, defense: [144.4, 144.4, 144.4, 144.4, 144.4] },
      ripostes: ["Riposte"],
    },
  ],
};

let enemyAreasPromise: Promise<EnemyArea[]> | undefined;

/**
 * Loads the enemy defense data generated by scripts/build_enemy_data.py
 */
/** @returns the label of the group an enemy is listed in */
export function getEnemyCategory(enemy: Enemy) {
  if (enemy.friendly) return "Friendly";
  if (enemy.boss) return "Bosses";
  if (enemy.neutral) return "Neutral";
  return "Enemies";
}

let enemiesTextPromise: Promise<string> | undefined;

/** The enemy data file's text (fetched once: the Rust engine reads it too) */
export function loadEnemiesText() {
  enemiesTextPromise ??= fetch("/enemies.json").then((res) => res.text());
  return enemiesTextPromise;
}

export function loadEnemyAreas() {
  enemyAreasPromise ??= loadEnemiesText()
    .then((text) => JSON.parse(text))
    .then((data: { areas: EnemyArea[] }) =>
      debug ? [...data.areas, trainingDummyArea] : data.areas,
    );
  return enemyAreasPromise;
}

export default function useEnemies() {
  const [areas, setAreas] = useState<EnemyArea[]>([]);
  const [error, setError] = useState<Error>();

  useEffect(() => {
    loadEnemyAreas().then(setAreas).catch(setError);
  }, []);

  return { areas, error };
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

/** @returns the settings for an area without an enemy: the defenses most of its enemies have, without negation */
export function getAreaSettings(area: EnemyArea, ngPlus: number): EnemySettings {
  const [phys, mag, fire, lightning, holy] = getAreaDefense(area, ngPlus).map(Math.round);
  return {
    enemyArea: area.name,
    enemyKey: null,
    enemyInRealmOfShadow: null,
    enemyHp: 0,
    enemyStance: 0,
    criticalEffects: {},
    stanceDamageRate: 1,
    hpBurnDamageRate: 1,
    enemyRipostes: null,
    enemyTypes: [],
    defenses: {
      [AttackPowerType.PHYSICAL]: { defense: phys, negation: 0 },
      [AttackPowerType.MAGIC]: { defense: mag, negation: 0 },
      [AttackPowerType.FIRE]: { defense: fire, negation: 0 },
      [AttackPowerType.LIGHTNING]: { defense: lightning, negation: 0 },
      [AttackPowerType.HOLY]: { defense: holy, negation: 0 },
    },
    physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
  };
}

/** @returns the settings for an enemy in an area, at an NG+ level */
export function getEnemySettings(
  area: EnemyArea,
  enemy: Enemy,
  ngPlus: number,
  radahnBeaten: boolean,
): EnemySettings {
  const stats = getEnemyStats(enemy, ngPlus, radahnBeaten);
  const [phys, mag, fire, lightning, holy] = stats.defense.map(Math.round);
  const [standard, slash, strike, pierce, magN, fireN, lightningN, holyN] = enemy.negation.map(
    Math.round,
  );
  return {
    enemyArea: area.name,
    enemyKey: getEnemyKey(enemy),
    enemyInRealmOfShadow: !!area.dlc,
    enemyHp: stats.hp,
    enemyStance: Math.max(enemy.stance, 0),
    criticalEffects: enemy.criticalEffects ?? {},
    stanceDamageRate: enemy.stanceDamageRate ?? 1,
    hpBurnDamageRate: enemy.hpBurnDamageRate ?? 1,
    enemyRipostes: enemy.ripostes,
    enemyTypes: enemy.types ?? [],
    defenses: {
      [AttackPowerType.PHYSICAL]: { defense: phys, negation: 0 },
      [AttackPowerType.MAGIC]: { defense: mag, negation: magN },
      [AttackPowerType.FIRE]: { defense: fire, negation: fireN },
      [AttackPowerType.LIGHTNING]: { defense: lightning, negation: lightningN },
      [AttackPowerType.HOLY]: { defense: holy, negation: holyN },
    },
    physicalNegation: { standard, slash, strike, pierce },
  };
}
