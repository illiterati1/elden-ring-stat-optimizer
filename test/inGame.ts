/**
 * Harness for the in-game tests (test/in-game.test.ts): a case is a plain object (a weapon, an
 * attack, an enemy, and the damage seen in game), and `inGameCases` makes one test of each. Most
 * of a case's fields have the defaults the tests were done with: +25, 99 in every stat, the
 * training dummy.
 */
import { expect, it } from "vitest";
import type {
  AttackChoice,
  Attributes,
  CriticalEffects,
  Weapon,
  Enemy as GameEnemy,
} from "../src/engine/types.ts";
import {
  AttackPowerType,
  allDamageTypes,
  gameBuffs,
  gameEnemyAreas,
  getAttackData,
  getBuffEffects,
  getEnemyStats,
  getWeapon,
  optimizeBuild,
  readGameData,
  withOffhandRows,
} from "./engineApi.ts";

/** Each weapon's stance, as movesets.json has it (what an off hand weapon's hits use) */
const movesetStances = readGameData<{ weapons: Record<string, { stance: number }> }>(
  "movesets.json",
).weapons;

/** What an enemy takes: defense and negation per damage type, and the physical types' negation */
export interface Enemy {
  /** One for every damage type, or one per damage type (physical, magic, fire, lightning, holy) */
  defense: number | number[];
  /** Negation in percent by damage type index (physical, magic, fire, lightning, holy) */
  negation?: number[];
  physicalNegation?: { standard?: number; slash?: number; strike?: number; pierce?: number };
  /** Its HP, for attacks that take a percentage of it (e.g. black flame) */
  hp?: number;
  stanceDamageRate?: number;
  criticalEffects?: CriticalEffects;
}

/**
 * An enemy of the game data (the one with this NpcParam, and this name if several share it) at an
 * NG+ level, with the defenses, negation, HP, stance rate, and critical effects the enemy picker gives
 */
export function gameEnemy(
  npcParamId: number,
  { name, ngPlus = 0 }: { name?: string; ngPlus?: number } = {},
): Enemy {
  const enemy = gameEnemyAreas()
    .flatMap((area) => area.enemies)
    .find(
      (candidate) =>
        candidate.npcParamIds.includes(npcParamId) && (!name || candidate.name === name),
    ) as GameEnemy | undefined;
  if (!enemy)
    throw new Error(`No enemy with NpcParam ${npcParamId}${name ? ` named ${name}` : ""}`);
  const { hp, defense } = getEnemyStats(enemy, ngPlus, false);
  const [standard, slash, strike, pierce, ...elemental] = enemy.negation;
  return {
    defense,
    negation: [0, ...elemental],
    physicalNegation: { standard, slash, strike, pierce },
    hp,
    stanceDamageRate: enemy.stanceDamageRate,
    criticalEffects: enemy.criticalEffects,
  };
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
  /** Whether the attack's chains are summed (getAttackData's argument); default false */
  sumChains?: boolean;
  /** Default the dummy */
  enemy?: Enemy;
  /** Default 99 in every attribute */
  attributes?: Partial<Attributes>;
  /** The names of the buffs on (the first of each name), at this stack tier (default 3) */
  buffs?: string[];
  buffTier?: number;
  /** The weapon in the off hand (default upgrade 25), and whether its own attack rows are used */
  offhand?: { weapon: string; upgrade?: number; rows?: boolean };
  scadutreeBlessingRate?: number;
  /** Which step the hits, total and stance are of (default the first) */
  step?: number;
  /** Only the first this many steps are looked at (default all) */
  stepLimit?: number;
  /** Each hit of the step, rounded down; null for a hit that isn't checked */
  hits?: (number | null)[];
  /** All hits of the step, added up */
  total?: number;
  /** Each hit of the step's stance damage */
  stance?: number[];
  /** Whether stance damage is rounded to 0.1 before it's compared */
  roundStance?: boolean;
  /** Each step's hits, rounded down */
  steps?: number[][];
  /** Each step's hits' stance damage */
  stances?: number[][];
  /** Each step's hits' stamina */
  staminas?: (number | undefined)[][];
  /** Each step's hits' blood loss buildup, rounded down */
  bleeds?: number[][];
  /** The first hit of each step, rounded down */
  firstHits?: number[];
  /** Every hit of every step, added up */
  allTotal?: number;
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

type Request = Omit<
  InGameCase,
  | "name"
  | "note"
  | "step"
  | "stepLimit"
  | "hits"
  | "total"
  | "stance"
  | "roundStance"
  | "steps"
  | "stances"
  | "staminas"
  | "bleeds"
  | "firstHits"
  | "allTotal"
>;

/** What each hit of each step does, as the engine has it (damage includes any percentage of max HP) */
function stepsOf(c: Request) {
  const weapon: Weapon = getWeapon(c.weapon);
  const twoHanding = c.twoHanding ?? false;
  const enemy = c.enemy ?? DUMMY;
  let attack = getAttackData(
    weapon,
    c.attack,
    twoHanding,
    c.chainWeight ?? 0,
    c.sumChains ?? false,
  );
  if (!attack)
    throw new Error(`${c.weapon} has no ${c.attack}${twoHanding ? " (two handed)" : ""}`);
  let offhand;
  if (c.offhand) {
    const offhandWeapon = getWeapon(c.offhand.weapon);
    if (c.offhand.rows) attack = withOffhandRows(attack, c.weapon, c.offhand.weapon);
    offhand = {
      weapon: offhandWeapon,
      regularUpgradeLevel: c.offhand.upgrade ?? 25,
      stanceBase: movesetStances[offhandWeapon.weaponName].stance,
    };
  }
  const buffs = c.buffs?.length
    ? getBuffEffects(
        c.buffs.map((name) => gameBuffs().find((buff) => buff.name === name)!),
        c.buffTier ?? 3,
      )
    : undefined;
  const defense = (i: number) => (Array.isArray(enemy.defense) ? enemy.defense[i] : enemy.defense);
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
        { defense: defense(i), negation: enemy.negation?.[i] ?? 0 },
      ]),
    ),
    physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0, ...enemy.physicalNegation },
    enemyHp: enemy.hp,
    stanceDamageRate: enemy.stanceDamageRate,
    criticalEffects: enemy.criticalEffects,
    scadutreeBlessingRate: c.scadutreeBlessingRate,
    buffs,
    offhand,
    limits: noLimits,
    attack,
  } as Parameters<typeof optimizeBuild>[0]);
  return result.attackSteps!.map((step) =>
    step.map((hit) => ({
      damage: Math.floor(hit.damage + (hit.hpDamage?.damage ?? 0)),
      stance: hit.stance,
      stamina: hit.stamina,
      bleed: Math.floor(hit.status[AttackPowerType.BLEED] ?? 0),
    })),
  );
}

/** The first step's hits' damage, each rounded down */
export function hitsOf(c: Request): number[] {
  return stepsOf(c)[0].map((hit) => hit.damage);
}

/** One test per case: "matches <name> in game" */
export function inGameCases(cases: InGameCase[]) {
  for (const c of cases) {
    const { name, note: _note, step = 0, stepLimit, roundStance, ...rest } = c;
    it(`matches ${name} in game`, () => {
      const {
        hits,
        total,
        stance,
        steps,
        stances,
        staminas,
        bleeds,
        firstHits,
        allTotal,
        ...request
      } = rest;
      const all = stepsOf(request).slice(0, stepLimit);
      const hitsOfStep = all[step];
      const round = (value: number) => (roundStance ? Math.round(value * 10) / 10 : value);
      if (hits) {
        expect(
          hitsOfStep
            .map((hit) => hit.damage)
            .map((damage, i) => (hits[i] === null ? null : damage)),
        ).toEqual(hits);
      }
      if (total !== undefined) {
        expect(hitsOfStep.reduce((sum, hit) => sum + hit.damage, 0)).toBe(total);
      }
      if (stance) expect(hitsOfStep.map((hit) => round(hit.stance))).toEqual(stance);
      if (steps) expect(all.map((hits) => hits.map((hit) => hit.damage))).toEqual(steps);
      if (stances) expect(all.map((hits) => hits.map((hit) => round(hit.stance)))).toEqual(stances);
      if (staminas) expect(all.map((hits) => hits.map((hit) => hit.stamina))).toEqual(staminas);
      if (bleeds) expect(all.map((hits) => hits.map((hit) => hit.bleed))).toEqual(bleeds);
      if (firstHits) expect(all.map((hits) => hits[0].damage)).toEqual(firstHits);
      if (allTotal !== undefined) {
        expect(all.flat().reduce((sum, hit) => sum + hit.damage, 0)).toBe(allTotal);
      }
      const checks = [hits, total, stance, steps, stances, staminas, bleeds, firstHits, allTotal];
      if (checks.every((check) => check === undefined)) {
        throw new Error("A case needs something to check");
      }
    });
  }
}
