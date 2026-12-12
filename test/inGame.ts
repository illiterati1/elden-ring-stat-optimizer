/**
 * Harness for the in-game tests (test/in-game.test.ts): a case is a plain object (a weapon, an
 * attack, an enemy, and the damage seen in game), and `inGameCases` makes one test of each. Most
 * of a case's fields have the defaults the tests were done with: +25, 99 in every stat, the
 * training dummy.
 */
import { expect, it } from "vitest";
import type {
  AttackChoice,
  AttackData,
  Attributes,
  Buff,
  CriticalEffects,
  Weapon,
  Enemy as GameEnemy,
} from "../src/engine/types.ts";
import {
  AttackPowerType,
  allDamageTypes,
  gameBuffs,
  gameAmmo,
  gameEnemyAreas,
  getAshAttack,
  getAttackData,
  getBuffEffects,
  getEnemyStats,
  getStanceBase,
  getWeapon,
  optimizeBuild,
  readGameData,
  withAmmo,
  withFollowUp,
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
/** The NG+1 training dummy once its negations were set in the mod (2026-11-26): 144.4 defense, slash -10, strike -20, pierce -30, magic -5, fire -15, lightning -25, holy -35 */
export const NG1_DUMMY: Enemy = {
  defense: 144.4,
  negation: [0, -5, -15, -25, -35],
  physicalNegation: { slash: -10, strike: -20, pierce: -30 },
};
/** Margit: 103.9 defense, -10% slash and 40% holy negation */
export const MARGIT: Enemy = {
  defense: 103.9,
  negation: [0, 0, 0, 0, 40],
  physicalNegation: { slash: -10 },
};

/** An Ash of War's attack by name, or one of its follow-ups or chains (`withFollowUp`) */
function ashAttackOf(
  weapon: Weapon,
  ash: string | { ash: string; followUp: string },
  twoHanding: boolean,
  chainWeight?: number,
  sumChains = false,
): AttackData {
  const result = getAshAttack(
    weapon,
    typeof ash === "string" ? ash : withFollowUp(ash.ash, ash.followUp),
    twoHanding,
    chainWeight,
    sumChains,
  );
  if (!("attack" in result)) throw new Error(result.unavailableReason);
  return result.attack;
}

export interface InGameCase {
  /** The test's name, after "matches ... in game" */
  name: string;
  /** What was done in game, and why the numbers are what they are */
  note?: string;
  weapon: string;
  /** For a bow or crossbow: the name of the ammunition it fires (any in its group) */
  ammo?: string;
  /** Default 25 */
  upgrade?: number;
  /** Default false */
  twoHanding?: boolean;
  attack?: AttackChoice;
  /** An Ash of War by name, or one of its follow-ups or chains, instead of `attack` (`withFollowUp`) */
  ash?: string | { ash: string; followUp: string };
  /** How much the attack's chain is weighted towards the first hit (getAttackData's argument); default 0 (0.5 for an Ash of War) */
  chainWeight?: number;
  /** Whether the attack's chains are summed (getAttackData's argument); default false */
  sumChains?: boolean;
  /** Default the dummy */
  enemy?: Enemy;
  /** Default 99 in every attribute */
  attributes?: Partial<Attributes>;
  /** The names of the buffs on (the first of each name, or the one of the kind given), at this stack tier (default 3) */
  buffs?: (string | { name: string; kind: string })[];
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
  /** The step's hits' stance damage, added up */
  stanceTotal?: number;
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
  /** Each step's hits, rounded down, added up */
  stepTotals?: number[];
  /** The first hit of each step, rounded down */
  firstHits?: number[];
  /** Every hit of every step, added up */
  allTotal?: number;
  /** What each hit's object has beyond its damage (its kind, physical type, status), as a subset, in each step */
  hitProps?: Record<string, unknown>[][];
  /** How many steps the attack has */
  stepCount?: number;
  /** The build's final value, that of the whole attack (not rounded) */
  finalValue?: number;
  /** The build's buildup of each status (e.g. [AttackPowerType.FROST]: 140), as a subset */
  attackStatus?: Record<number, number>;
  /** The build's note (e.g. that only one explosion is counted), or false for none */
  attackNote?: RegExp | false;
  /** Each step's hits' buildup of a status, rounded down (by AttackPowerType) */
  statuses?: Record<number, number[][]>;
  /** As statuses, but each hit's buildup exactly as the engine has it (not rounded; undefined where it has none) */
  exactStatuses?: Record<number, (number | undefined)[][]>;
  /** Every hit of every step's stance damage, added up */
  allStance?: number;
  /** The first step's hits' own damage, rounded down, without any percentage-of-HP damage */
  plainHits?: number[];
  /** The build's percentage-of-HP damage (e.g. Destined Death's) */
  hpDamage?: { label: string; damage: number };
  /** Every hit of every step's buildup of a status, added up (by AttackPowerType) */
  statusTotals?: Record<number, number>;
  /** Each step's hits' buildup of a status added up (by AttackPowerType), exactly */
  stepStatusTotals?: Record<number, number[]>;
  /** Whether no hit is a damage-over-time tick (the lava hits of a skill are hits) */
  noTicks?: boolean;
  /** The build's attack stance damage (all hits' added up) */
  attackStance?: number;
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
  | "stanceTotal"
  | "roundStance"
  | "steps"
  | "stances"
  | "staminas"
  | "bleeds"
  | "firstHits"
  | "stepTotals"
  | "allTotal"
  | "hitProps"
  | "stepCount"
  | "finalValue"
  | "attackStance"
  | "attackStatus"
  | "attackNote"
  | "statuses"
  | "exactStatuses"
  | "hpDamage"
  | "plainHits"
  | "allStance"
  | "noTicks"
  | "statusTotals"
  | "stepStatusTotals"
>;

/** What each hit of each step does, as the engine has it (damage includes any percentage of max HP) */
function stepsOf(c: Request) {
  let weapon: Weapon = getWeapon(c.weapon);
  if (c.ammo !== undefined) {
    const group = gameAmmo().find((candidate) => candidate.names.includes(c.ammo!));
    if (!group) throw new Error(`No ammunition named ${c.ammo}`);
    weapon = withAmmo(weapon, group);
  }
  const twoHanding = c.twoHanding ?? false;
  const enemy = c.enemy ?? DUMMY;
  let attack: AttackData | undefined;
  if (c.ash !== undefined)
    attack = ashAttackOf(weapon, c.ash, twoHanding, c.chainWeight, c.sumChains);
  else if (c.attack !== undefined) {
    attack = getAttackData(weapon, c.attack, twoHanding, c.chainWeight ?? 0, c.sumChains ?? false);
  }
  if (!attack) {
    throw new Error(`${c.weapon} has no ${c.attack}${twoHanding ? " (two handed)" : ""}`);
  }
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
        c.buffs.map(
          (spec) =>
            gameBuffs().find((buff) =>
              typeof spec === "string"
                ? buff.name === spec
                : buff.name === spec.name && buff.kind === spec.kind,
            )!,
        ),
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
  const steps = result.attackSteps!.map((step) =>
    step.map((hit) => ({
      damage: Math.floor(hit.damage + (hit.hpDamage?.damage ?? 0)),
      stance: hit.stance,
      stamina: hit.stamina,
      bleed: Math.floor(hit.status[AttackPowerType.BLEED] ?? 0),
      hit,
    })),
  );
  return { steps, build: result };
}

/** The first step's hits' damage, each rounded down */
export function hitsOf(c: Request): number[] {
  return stepsOf(c).steps[0].map((hit) => hit.damage);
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
        stanceTotal,
        steps,
        stances,
        staminas,
        bleeds,
        firstHits,
        stepTotals,
        allTotal,
        hitProps,
        stepCount,
        finalValue,
        attackStance,
        attackStatus,
        attackNote,
        statuses,
        exactStatuses,
        hpDamage,
        plainHits,
        allStance,
        noTicks,
        statusTotals,
        stepStatusTotals,
        ...request
      } = rest;
      const { steps: allSteps, build } = stepsOf(request);
      const all = allSteps.slice(0, stepLimit);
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
      if (stanceTotal !== undefined) {
        expect(round(hitsOfStep.reduce((sum, hit) => sum + hit.stance, 0))).toBe(stanceTotal);
      }
      if (stance) expect(hitsOfStep.map((hit) => round(hit.stance))).toEqual(stance);
      if (steps) expect(all.map((hits) => hits.map((hit) => hit.damage))).toEqual(steps);
      if (stances) expect(all.map((hits) => hits.map((hit) => round(hit.stance)))).toEqual(stances);
      if (staminas) expect(all.map((hits) => hits.map((hit) => hit.stamina))).toEqual(staminas);
      if (bleeds) expect(all.map((hits) => hits.map((hit) => hit.bleed))).toEqual(bleeds);
      if (firstHits) expect(all.map((hits) => hits[0].damage)).toEqual(firstHits);
      if (stepTotals) {
        expect(all.map((hits) => hits.reduce((sum, hit) => sum + hit.damage, 0))).toEqual(
          stepTotals,
        );
      }
      if (allTotal !== undefined) {
        expect(all.flat().reduce((sum, hit) => sum + hit.damage, 0)).toBe(allTotal);
      }
      if (hitProps) {
        // notCounted is false for a hit that counts (it's missing in the data)
        const shown = all.map((hits) =>
          hits.map((hit) => ({ ...hit.hit, notCounted: !!hit.hit.notCounted })),
        );
        expect(shown).toMatchObject(hitProps);
      }
      if (stepCount !== undefined) expect(allSteps).toHaveLength(stepCount);
      if (finalValue !== undefined) expect(build.finalValue).toBe(finalValue);
      if (attackStance !== undefined) expect(round(build.attackStance!)).toBe(attackStance);
      if (attackStatus) expect(build.attackStatus).toMatchObject(attackStatus);
      if (allStance !== undefined) {
        expect(round(all.flat().reduce((sum, hit) => sum + hit.stance, 0))).toBe(allStance);
      }
      if (plainHits) {
        expect(hitsOfStep.map((hit) => Math.floor(hit.hit.damage))).toEqual(plainHits);
      }
      if (hpDamage) expect(build.hpDamage).toEqual(hpDamage);
      for (const [type, expected] of Object.entries(statusTotals ?? {})) {
        expect(
          all
            .flat()
            .reduce((sum, hit) => sum + (hit.hit.status[Number(type) as AttackPowerType] ?? 0), 0),
        ).toBe(expected);
      }
      for (const [type, expected] of Object.entries(stepStatusTotals ?? {})) {
        expect(
          all.map((hits) =>
            hits.reduce(
              (sum, hit) => sum + (hit.hit.status[Number(type) as AttackPowerType] ?? 0),
              0,
            ),
          ),
        ).toEqual(expected);
      }
      if (noTicks) expect(all.flat().some((hit) => hit.hit.tick)).toBe(false);
      if (attackNote) expect(build.attackNote).toMatch(attackNote);
      if (attackNote === false) expect(build.attackNote).toBeUndefined();
      for (const [type, expected] of Object.entries(statuses ?? {})) {
        expect(
          all.map((hits) =>
            hits.map((hit) => Math.floor(hit.hit.status[Number(type) as AttackPowerType] ?? 0)),
          ),
        ).toEqual(expected);
      }
      for (const [type, expected] of Object.entries(exactStatuses ?? {})) {
        expect(
          all.map((hits) => hits.map((hit) => hit.hit.status[Number(type) as AttackPowerType])),
        ).toEqual(expected);
      }
      const checks = [
        hits,
        total,
        stanceTotal,
        stance,
        steps,
        stances,
        staminas,
        bleeds,
        firstHits,
        stepTotals,
        allTotal,
        hitProps,
        stepCount,
        finalValue,
        attackStance,
        attackStatus,
        attackNote,
        statuses,
        exactStatuses,
        hpDamage,
        plainHits,
        allStance,
        noTicks,
        statusTotals,
        stepStatusTotals,
      ];
      if (checks.every((check) => check === undefined)) {
        throw new Error("A case needs something to check");
      }
    });
  }
}

/**
 * The attack of an NG+1 dummy case: an Ash of War by name, one of its follow-ups or chains
 * (`withFollowUp`), or one of the weapon's own attacks (e.g. R1, Charged R2, Powerstance L1; with
 * `offhandRows`, the left hand weapon's rows are added, as in a powerstance chain)
 */
export type Ng1DummyAsh =
  | string
  | { ash: string; followUp: string }
  | { attack: AttackChoice; chainWeight?: number; offhandRows?: boolean };

/** What a case on the NG+1 dummy checks, and what it's done with */
export interface Ng1DummySpec {
  weapon: string;
  ash: Ng1DummyAsh;
  /** The dummy's negations, set in the mod on 2026-11-26 (default true); false for logs before */
  negations?: boolean;
  /** The buffs on, by name, combined as the app does (at stack tier 3) */
  buffs?: string[];
  /** The weapon-only buffs on, by name, with the effects they have for this weapon (a weapon's own skill's buff) */
  weaponBuffs?: string[];
  /** Default false */
  twoHanding?: boolean;
  /** Default 25 */
  upgrade?: number;
  /** The left hand weapon of a powerstance attack (default upgrade 25) */
  offhand?: { weapon: string; upgrade?: number };
  /** What the hits are of: their step only (the hits are then one list) rather than every step's */
  step?: number;
  /** Which of the hit's statuses follow its stance (e.g. [AttackPowerType.BLEED]), or all of them as an object */
  status?: AttackPowerType[] | "all";
  /** Whether the hits that do no damage (e.g. a roar's) are left out of the hits */
  skipNoDamage?: boolean;
  /** Whether each hit's damage is rounded down before it's compared (as the game does) */
  floorDamage?: boolean;
  /** Each hit as [damage, stance, ...status], in each step */
  hits?: unknown[][] | unknown[];
  /** What each hit's object has beyond its damage (e.g. its kind), as a subset, in each step */
  hitProps?: Record<string, unknown>[][] | Record<string, unknown>[];
  /** Each hit's damage alone (not rounded), in each step */
  damages?: number[][];
  /** Each hit's whole status object (all its buildups, exactly), in each step */
  statusObjects?: Record<number, number>[][];
  /** Whether the statuses are rounded down before they're compared */
  floorStatus?: boolean;
  /** Each hit's buildup of a status (by AttackPowerType; undefined where it has none), in each step */
  statuses?: Record<number, (number | undefined)[][]>;
  /** Each hit's damage as a percentage of max HP (undefined for hits with none), in each step */
  hpDamages?: (number | undefined)[][];
  /** Each hit's frames from the press, in each step (hitTimes, or the hits' times where there are none) */
  hitFrames?: (number | undefined)[][] | (number | undefined)[];
  /** Each step's stamina */
  stamina?: (number | undefined)[];
  /** Each step's cycle (how soon the next cast can start), in frames */
  cycles?: number[];
  /** Each step's earliest cancel: the attack and its time in frames */
  earliest?: ({ attack: string; time: number } | undefined)[];
  /** Each step's roll-out time in frames */
  rolls?: (number | undefined)[];
  /** Each step's early roll-out times in frames */
  earlyRolls?: (number[] | undefined)[];
  /** Each step's lead (frames from the press to the start of its animation) */
  leads?: (number | undefined)[];
  /** The build's final value, that of the whole attack */
  finalValue?: number;
  hpDamage?: unknown;
  /**
   * The names of the lists above that only list the first steps (and the first hits of them) the
   * original check looked at
   */
  prefix?: ("hits" | "hitFrames" | "stamina" | "cycles" | "earliest" | "rolls" | "leads")[];
  /** What was seen in game, and why the numbers are what they are, for this part of the test */
  note?: string;
}

export interface Ng1DummyCase extends Ng1DummySpec {
  /** The test's name, after "matches ... in game" */
  name: string;
  /** More checks of the same test (of other weapons, versions or buffs) */
  and?: Ng1DummySpec[];
}

const frames = (seconds: number | undefined) =>
  seconds == null ? undefined : Math.round(seconds * 60);

/**
 * A weapon's attack (or a skill's) on a weapon +25 with 99 in every stat, one handed (or as the spec
 * says), with the weapon's own passive as the app applies it (e.g. Freyja's Greatsword's ×1.1 for
 * Flame of the Redmanes), and its hits on the NG+1 training dummy as logged with er-logger:
 * defense 144.4 and 254846 HP, and, once its negations were set in the mod on 2026-11-26
 * (`negations` false before), slash -10, strike -20, pierce -30, magic -5, fire -15, lightning -25,
 * holy -35.
 */
export function onNg1Dummy(spec: Ng1DummySpec) {
  const twoHanding = spec.twoHanding ?? false;
  const negations = spec.negations ?? true;
  const weapon = getWeapon(spec.weapon);
  const offhandWeapon = spec.offhand ? getWeapon(spec.offhand.weapon) : undefined;
  let attack: AttackData;
  const ash = spec.ash;
  if (typeof ash === "object" && "attack" in ash) {
    const data = getAttackData(weapon, ash.attack, twoHanding, ash.chainWeight ?? 0);
    if (!data) throw new Error(`${spec.weapon} has no ${ash.attack}`);
    attack = ash.offhandRows
      ? withOffhandRows(data, weapon.weaponName, getWeapon(spec.offhand!.weapon).weaponName)
      : data;
  } else {
    attack = ashAttackOf(weapon, ash, twoHanding);
  }
  const passive = (gameBuffs() as Buff[]).find(
    (buff) => buff.kind === "offhand" && buff.name === weapon.weaponName,
  );
  const negation: Partial<Record<AttackPowerType, number>> = negations
    ? {
        [AttackPowerType.MAGIC]: -5,
        [AttackPowerType.FIRE]: -15,
        [AttackPowerType.LIGHTNING]: -25,
        [AttackPowerType.HOLY]: -35,
      }
    : {};
  const buffs = spec.buffs
    ? (gameBuffs() as Buff[]).filter((buff) => spec.buffs!.includes(buff.name))
    : [];
  if (buffs.length !== (spec.buffs?.length ?? 0)) {
    throw new Error(`Buffs not found or ambiguous: ${spec.buffs}`);
  }
  const weaponBuffs = (spec.weaponBuffs ?? []).map((name) => {
    const found = (gameBuffs() as Buff[]).filter((buff) => buff.name === name);
    if (found.length !== 1 || !found[0].weapons?.[weapon.weaponName]) {
      throw new Error(`Weapon buff not found or ambiguous: ${name}`);
    }
    return { ...found[0], effects: found[0].weapons[weapon.weaponName] };
  });
  const build = optimizeBuild({
    weapon,
    regularUpgradeLevel: spec.upgrade ?? 25,
    twoHanding,
    startLevel: 9,
    currentLevel: 9,
    attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
    bonusAttributes: { str: 0, dex: 0, int: 0, fai: 0, arc: 0 },
    objective: "totalAttack",
    defenses: Object.fromEntries(
      allDamageTypes.map((damageType) => [
        damageType,
        { defense: 144.4, negation: negation[damageType] ?? 0 },
      ]),
    ),
    physicalNegation: negations
      ? { standard: 0, slash: -10, strike: -20, pierce: -30 }
      : { standard: 0, slash: 0, strike: 0, pierce: 0 },
    limits: noLimits,
    attack,
    buffs: [...(passive?.effects ?? []), ...getBuffEffects([...buffs, ...weaponBuffs], 3)],
    enemyHp: 254846,
    // The left hand weapon, +25 (+10 somber), for a powerstance attack's left hand hits
    ...(offhandWeapon && {
      offhand: {
        weapon: offhandWeapon,
        regularUpgradeLevel: spec.offhand!.upgrade ?? 25,
        stanceBase: getStanceBase(offhandWeapon),
      },
    }),
  } as Parameters<typeof optimizeBuild>[0]);
  return { attack, build };
}

/** The first of a list's entries that an expected list has (recursively), for a check of only those */
function truncate(actual: unknown, expected: unknown): unknown {
  if (!Array.isArray(actual) || !Array.isArray(expected)) return actual;
  return actual.slice(0, expected.length).map((entry, i) => truncate(entry, expected[i]));
}

function checkNg1Dummy(spec: Ng1DummySpec) {
  const { attack, build } = onNg1Dummy(spec);
  const steps = build.attackSteps!;
  const times = attack.stepTimes!;
  const step = spec.step;
  const oneStep = <T>(lists: T[]) => (step === undefined ? lists : lists[step]);
  const compare = (field: NonNullable<Ng1DummySpec["prefix"]>[number], actual: unknown) => {
    const expected = spec[field];
    if (expected === undefined) return;
    expect(spec.prefix?.includes(field) ? truncate(actual, expected) : actual).toEqual(expected);
  };
  compare(
    "hits",
    oneStep(
      steps.map((hits) =>
        hits
          .filter((hit) => !spec.skipNoDamage || hit.damage > 0)
          .map((hit) => [
            spec.floorDamage ? Math.floor(hit.damage) : hit.damage,
            hit.stance,
            ...(spec.status === "all"
              ? [hit.status]
              : (spec.status ?? []).map((type) => hit.status[type])),
          ]),
      ),
    ),
  );
  compare(
    "hitFrames",
    oneStep(
      times.map((time) =>
        (time.hitTimes ?? time.hits).map((seconds, i) => frames(seconds ?? time.hits[i])),
      ),
    ),
  );
  compare("stamina", attack.stamina);
  compare("cycles", attack.cycleTimes?.map(frames));
  compare(
    "earliest",
    times.map((time) => time.earliest && { ...time.earliest, time: frames(time.earliest.time)! }),
  );
  compare(
    "rolls",
    times.map((time) => frames(time.roll)),
  );
  if (spec.earlyRolls) {
    expect(times.map((time) => time.earlyRolls?.map(frames))).toEqual(spec.earlyRolls);
  }
  compare(
    "leads",
    times.map((time) => frames(time.lead)),
  );
  if (spec.hitProps) expect(oneStep(steps)).toMatchObject(spec.hitProps);
  if (spec.damages)
    expect(steps.map((hits) => hits.map((hit) => hit.damage))).toEqual(spec.damages);
  for (const [type, expected] of Object.entries(spec.statuses ?? {})) {
    expect(
      steps.map((hits) =>
        hits.map((hit) => {
          const buildup = hit.status[Number(type) as AttackPowerType];
          return spec.floorStatus && buildup !== undefined ? Math.floor(buildup) : buildup;
        }),
      ),
    ).toEqual(expected);
  }
  if (spec.statusObjects) {
    expect(steps.map((hits) => hits.map((hit) => hit.status))).toEqual(spec.statusObjects);
  }
  if (spec.hpDamages) {
    expect(steps.map((hits) => hits.map((hit) => hit.hpDamage?.damage))).toEqual(spec.hpDamages);
  }
  if (spec.finalValue !== undefined) expect(build.finalValue).toBe(spec.finalValue);
  if (spec.hpDamage !== undefined) expect(build.hpDamage).toEqual(spec.hpDamage);
  const checks = [
    spec.hits,
    spec.hitProps,
    spec.damages,
    spec.statuses,
    spec.statusObjects,
    spec.hpDamages,
    spec.hitFrames,
    spec.stamina,
    spec.cycles,
    spec.earliest,
    spec.rolls,
    spec.leads,
    spec.earlyRolls,
    spec.finalValue,
    spec.hpDamage,
  ];
  if (checks.every((check) => check === undefined)) {
    throw new Error("A case needs something to check");
  }
}

/** One test per case on the NG+1 training dummy: "matches <name> in game" */
export function ng1DummyCases(cases: Ng1DummyCase[]) {
  for (const { name, and = [], ...first } of cases) {
    it(`matches ${name} in game`, () => {
      for (const spec of [first, ...and]) checkNg1Dummy(spec);
    });
  }
}
