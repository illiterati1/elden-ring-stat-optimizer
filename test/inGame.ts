/**
 * Harness for the in-game tests (test/in-game.test.ts): a case is a plain object (a weapon, an
 * attack, an enemy, and the damage seen in game), and `inGameCases` makes one test of each. Most
 * of a case's fields have the defaults the tests were done with: +25, 99 in every stat, the
 * training dummy.
 */
import { expect, it } from "vitest";
import type { AttackChoice, Attributes, Weapon } from "../src/engine/types.ts";
import { allDamageTypes, getAttackData, getWeapon, optimizeBuild } from "./engineApi.ts";

/** What an enemy takes: defense and negation per damage type, and the physical types' negation */
export interface Enemy {
  defense: number;
  /** Negation in percent by damage type index (physical, magic, fire, lightning, holy) */
  negation?: number[];
  physicalNegation?: { standard?: number; slash?: number; strike?: number; pierce?: number };
}

/** The Boss Arena mod's training dummy (123.2 defense, no negation) */
export const DUMMY: Enemy = { defense: 123.2 };
/** Margit: 103.9 defense, -10% slash and 40% holy negation */
export const MARGIT: Enemy = {
  defense: 103.9,
  negation: [0, 0, 0, 0, 40],
  physicalNegation: { slash: -10 },
};

export interface InGameCase {
  /** The test's name, after "matches ... in game" */
  name: string;
  /** What was done in game, and why the numbers are what they are */
  note?: string;
  weapon: string;
  /** Default 25 */
  upgrade?: number;
  /** Default false */
  twoHanding?: boolean;
  attack: AttackChoice;
  /** How much the attack's chain is weighted towards the first hit (getAttackData's argument); default 0 */
  chainWeight?: number;
  /** Default the dummy */
  enemy?: Enemy;
  /** Default 99 in every attribute */
  attributes?: Partial<Attributes>;
  /** Each hit of the attack's first step, rounded down */
  hits?: number[];
  /** All hits of the first step, added up */
  total?: number;
}

const noLimits = {
  maxLevels: 0,
  minGainPerLevel: null,
  minRelativeGainPerLevel: null,
  runeBudget: null,
  targetValue: null,
  targetPotential: null,
  minPotentialPerRemainingLevel: null,
};

/** The first step's hits' damage, each rounded down */
export function hitsOf(c: Omit<InGameCase, "name" | "note" | "hits" | "total">): number[] {
  const weapon: Weapon = getWeapon(c.weapon);
  const twoHanding = c.twoHanding ?? false;
  const enemy = c.enemy ?? DUMMY;
  const attack = getAttackData(weapon, c.attack, twoHanding, c.chainWeight ?? 0);
  if (!attack) throw new Error(`${c.weapon} has no ${c.attack}${twoHanding ? " (two handed)" : ""}`);
  const result = optimizeBuild({
    weapon,
    regularUpgradeLevel: c.upgrade ?? 25,
    twoHanding,
    startLevel: 9,
    currentLevel: 9,
    attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99, ...c.attributes },
    bonusAttributes: { str: 0, dex: 0, int: 0, fai: 0, arc: 0 },
    objective: "totalAttack",
    defenses: Object.fromEntries(
      allDamageTypes.map((damageType, i) => [
        damageType,
        { defense: enemy.defense, negation: enemy.negation?.[i] ?? 0 },
      ]),
    ),
    physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0, ...enemy.physicalNegation },
    limits: noLimits,
    attack,
  } as Parameters<typeof optimizeBuild>[0]);
  return result.attackSteps![0].map((hit) => Math.floor(hit.damage));
}

/** One test per case: "matches <name> in game" */
export function inGameCases(cases: InGameCase[]) {
  for (const { name, note: _note, hits, total, ...rest } of cases) {
    it(`matches ${name} in game`, () => {
      const actual = hitsOf(rest);
      if (hits) expect(actual).toEqual(hits);
      if (total !== undefined) expect(actual.reduce((sum, damage) => sum + damage, 0)).toBe(total);
      if (!hits && total === undefined) throw new Error("A case needs hits or total");
    });
  }
}
