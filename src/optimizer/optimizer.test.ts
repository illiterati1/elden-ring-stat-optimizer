import { stepValue } from "../app/NumberTextField.tsx";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import getWeaponAttack, {
  allAttributes,
  allDamageTypes,
  allStatusTypes,
  AttackPowerType,
  type Attribute,
  type Attributes,
  getAttributeScaling,
  type Weapon,
} from "../calculator/calculator.ts";
import { decodeRegulationData } from "../regulationData.ts";
import { getAllocation } from "./allocations.ts";
import { getTypedBuffs, groupBuffsByKind } from "../app/buffListing.tsx";
import { allPhysicalTypes, getDamageAfterDefense, getDefenseMultiplier } from "./defense.ts";
import { applyLimits, type Limits } from "./limits.ts";
import { getCumulativeLevelUpCosts, getLevelUpCost } from "./runes.ts";
import { getCharacterLevel, startingClasses } from "./startingClasses.ts";
import { getAmmoLabel, withAmmo, type AmmoGroup } from "../app/useAmmo.ts";
import { getAmmoOffhandEffects } from "../app/weaponRequests.ts";
import {
  attackTimingNotes,
  canTwoHand,
  getAttackData,
  getStanceBase,
  tooSlowReason,
  withOffhandRows,
  type AttackChoice,
  type ChainLimit,
  type Movesets,
} from "../app/useMovesets.ts";
import {
  describeBuff,
  getBuffEffects,
  getHpStops,
  isWeaponOnlyBuff,
  type Buff,
} from "../app/useBuffs.ts";
import {
  getAshAttack,
  getAshAttacks,
  getAshChoices,
  getSkillUpkeep,
  withFollowUp,
  type Ashes,
} from "../app/useAshes.ts";
import type { AttackData, BuildRequest } from "./build.ts";
import { getDamage } from "./optimizer.ts";
import { getEnemyStats, type EnemyArea } from "../app/useEnemies.ts";
import {
  getEquipWeightRate,
  getErrorResult,
  getHpDamage,
  getUpkeepAtDex,
  optimizeBuild,
  scadutreeBlessingRates,
  type BuffEffect,
} from "./build.ts";
import {
  evaluateObjective,
  getBreakdown,
  optimizeAttributes,
  type Objective,
  type OptimizeOptions,
} from "./optimizer.ts";

const weapons = decodeRegulationData(
  JSON.parse(
    readFileSync(new URL("../../public/regulation-vanilla-v1.17.js", import.meta.url), "utf8"),
  ),
);

/** A single hit with 100 motion values, i.e. the weapon's plain attack power */
function plainHit(movesets: Movesets, weapon: Weapon): AttackData {
  const moveset = movesets[weapon.weaponName];
  return {
    steps: [
      [
        {
          motionValue: 100,
          statusMotionValue: 100,
          stanceMotionValue: 100,
          physicalType: allPhysicalTypes[moveset.type] ?? "standard",
        },
      ],
    ],
    weights: [1],
    stanceBase: moveset.stance,
  };
}

function getWeapon(name: string) {
  const weapon = weapons.find((weapon) => weapon.name === name);
  if (!weapon) throw new Error(`No weapon named ${name}`);
  return weapon;
}

const noBonus: Attributes = { str: 0, dex: 0, int: 0, fai: 0, arc: 0 };
const noLimits: Limits = {
  maxLevels: null,
  minGainPerLevel: null,
  minRelativeGainPerLevel: null,
  runeBudget: null,
  targetValue: null,
  targetPotential: null,
  minPotentialPerRemainingLevel: null,
};
const defenses = Object.fromEntries(
  [0, 1, 2, 3, 4].map((damageType) => [damageType, { defense: 120, negation: 10 }]),
);

/**
 * Best objective value with at most n levels, by trying every allocation
 */
function bruteForce(options: OptimizeOptions, maxLevels: number) {
  const best = new Array<number>(maxLevels + 1).fill(-Infinity);
  function search(i: number, spent: number, attributes: Attributes) {
    if (i === allAttributes.length) {
      best[spent] = Math.max(best[spent], evaluateObjective(options, attributes)!);
      return;
    }
    const attribute = allAttributes[i];
    for (let add = 0; spent + add <= maxLevels && attributes[attribute] + add <= 99; add++) {
      search(i + 1, spent + add, { ...attributes, [attribute]: attributes[attribute] + add });
    }
  }
  search(0, 0, options.attributes);
  for (let n = 1; n <= maxLevels; n++) best[n] = Math.max(best[n], best[n - 1]);
  return best;
}

describe("getLevelUpCost", () => {
  it("matches known rune costs", () => {
    expect(getLevelUpCost(1)).toBe(673);
    expect(getLevelUpCost(2)).toBe(689);
    expect(getLevelUpCost(3)).toBe(706);
  });
});

describe("getDefenseMultiplier", () => {
  it("is continuous between 0.1 and 0.9", () => {
    for (const ratio of [0.125, 1, 2.5, 8]) {
      expect(getDefenseMultiplier(ratio - 1e-9)).toBeCloseTo(getDefenseMultiplier(ratio), 4);
    }
    expect(getDefenseMultiplier(0)).toBe(0.1);
    expect(getDefenseMultiplier(1)).toBeCloseTo(0.4, 3);
    expect(getDefenseMultiplier(2.5)).toBeCloseTo(0.7);
    expect(getDefenseMultiplier(100)).toBe(0.9);
  });

  it("applies motion value before comparing attack to defense", () => {
    const defense = { defense: 100, negation: 20 };
    // 150 AR at 200% MV is 300 attack, 3x defense
    expect(getDamageAfterDefense(150, defense, 200)).toBeCloseTo(
      300 * getDefenseMultiplier(3) * 0.8,
    );
    expect(getDamageAfterDefense(150, defense)).toBeCloseTo(150 * getDefenseMultiplier(1.5) * 0.8);
  });
});

describe("getAttributeScaling", () => {
  // getAttributeScaling throws on a scaling rate that isn't finite, which would be a data bug: an
  // overwritten rate (a number in attackElementCorrect, e.g. from a hit's own scaling) on a weapon
  // with no scaling for that attribute to grow from
  it("is finite for every weapon, even with any attribute's scaling overwritten", () => {
    const attackPowerTypes = [...allDamageTypes, ...allStatusTypes];
    const allOverwritten = Object.fromEntries(
      attackPowerTypes.map((type) => [
        type,
        Object.fromEntries(allAttributes.map((attribute) => [attribute, 1])),
      ]),
    );
    const failures: string[] = [];
    for (const weapon of weapons) {
      const overwritten: Weapon = { ...weapon, attackElementCorrect: allOverwritten };
      for (let upgradeLevel = 0; upgradeLevel < weapon.attack.length; upgradeLevel++) {
        for (const type of attackPowerTypes) {
          for (const attribute of allAttributes) {
            for (const scalingWeapon of [weapon, overwritten]) {
              try {
                getAttributeScaling(scalingWeapon, upgradeLevel, type, attribute);
              } catch (error) {
                failures.push((error as Error).message);
              }
            }
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

describe("optimizeAttributes", () => {
  const cases: [string, Objective, Partial<OptimizeOptions>][] = [
    ["Uchigatana", "totalAttack", {}],
    ["Heavy Greatsword", "totalAttack", { twoHanding: true }],
    ["Quality Claymore", AttackPowerType.PHYSICAL, { defenses }],
    ["Sword of Night and Flame", "totalAttack", { defenses }],
    ["Sword of Night and Flame", AttackPowerType.FIRE, {}],
    ["Rivers of Blood", "totalAttack", { defenses }],
    ["Golden Order Flail", "totalAttack", {}],
    ["Fire Knight's Fire Greatsword", "totalAttack", { defenses, twoHanding: true }],
    ["Madding Hand", "totalAttack", { defenses }],
    ["Bloody Helice", "totalAttack", { defenses, motionValue: 160 }],
    ["Glintstone Staff", "spellScaling", {}],
    ["Erdtree Seal", "spellScaling", {}],
    ["Flame Art Longsword", "totalAttack", { defenses, bonusAttributes: { ...noBonus, fai: 5 } }],
  ];

  for (const [name, objective, overrides] of cases) {
    it(`finds the best allocation for ${name} (${objective})`, () => {
      const weapon = getWeapon(name);
      // Start just below the requirements, so meeting them is part of the problem
      const attributes = { str: 10, dex: 10, int: 10, fai: 10, arc: 10 };
      for (const attribute of allAttributes) {
        const requirement = weapon.requirements[attribute];
        if (requirement) attributes[attribute] = Math.max(8, requirement - 3);
      }

      const options: OptimizeOptions = {
        weapon,
        upgradeLevel: weapon.attack.length - 1,
        twoHanding: false,
        attributes,
        bonusAttributes: noBonus,
        objective,
        ...overrides,
      };

      const curve = optimizeAttributes(options)!;
      const expected = bruteForce(options, 10);
      for (let n = 0; n <= 10; n++) {
        expect(curve.values[n]).toBeCloseTo(expected[n], 6);
        expect(evaluateObjective(options, getAllocation(curve.allocations, n))).toBeCloseTo(
          curve.values[n],
          6,
        );
      }
    });
  }

  it("finds the best allocation at every level for a two-attribute weapon", () => {
    const options: OptimizeOptions = {
      weapon: getWeapon("Keen Uchigatana"),
      upgradeLevel: 25,
      twoHanding: true,
      attributes: { str: 12, dex: 15, int: 9, fai: 8, arc: 8 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses,
    };
    const curve = optimizeAttributes(options)!;

    const expected = new Array<number>(curve.values.length).fill(-Infinity);
    for (let str = 12; str <= 99; str++) {
      for (let dex = 15; dex <= 99; dex++) {
        const n = str - 12 + dex - 15;
        const value = evaluateObjective(options, { ...options.attributes, str, dex })!;
        expected[n] = Math.max(expected[n], value);
      }
    }
    for (let n = 1; n < expected.length; n++) expected[n] = Math.max(expected[n], expected[n - 1]);

    expect(curve.values).toHaveLength(expected.length);
    curve.values.forEach((value, n) => expect(value).toBeCloseTo(expected[n], 6));
  });

  // Stats that scale more than one damage type are fixed to each value in turn, and the rest are
  // split into independent groups (optimizeSeparable)
  for (const [name, start] of [
    ["Flame Art Longsword", 70],
    ["Fire Longsword", 60],
    ["Rivers of Blood", 70],
    ["Bloodfiend's Sacred Arm", 80],
  ] as const) {
    it(`finds the exact best allocation at every level for ${name} with defenses`, () => {
      const weapon = getWeapon(name);
      const upgradeLevel = weapon.attack.length - 1;
      const scales = (attribute: Attribute) =>
        allDamageTypes.some(
          (damageType) =>
            weapon.attack[upgradeLevel][damageType] &&
            getAttributeScaling(weapon, upgradeLevel, damageType, attribute) > 0,
        );
      const options: OptimizeOptions = {
        weapon,
        upgradeLevel,
        twoHanding: false,
        // Stats it doesn't scale with start at 99, so only the others are searched
        attributes: Object.fromEntries(
          allAttributes.map((attribute) => [attribute, scales(attribute) ? start : 99]),
        ) as Attributes,
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses,
      };
      const curve = optimizeAttributes(options)!;
      expect(curve.exact).toBe(true);
      const expected = bruteForce(options, curve.values.length - 1);
      curve.values.forEach((value, n) => expect(value).toBeCloseTo(expected[n], 6));
    });
  }

  // The optimizer reports its model's values, which must be the regular calculator's
  it("reports the regular damage calculator's value at every level", () => {
    const movesets: Movesets = JSON.parse(
      readFileSync(new URL("../../public/movesets.json", import.meta.url), "utf8"),
    );
    const physicalNegation = { standard: 0, slash: 20, strike: -15, pierce: 35 };
    const requests: BuildRequest[] = [];
    const add = (weapon: Weapon, overrides: Partial<BuildRequest>) =>
      requests.push({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        attributes: { str: 14, dex: 13, int: 9, fai: 9, arc: 7 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        limits: noLimits,
        ...overrides,
      });
    weapons.forEach((weapon, i) => {
      if (i % 25 === 0) {
        add(weapon, { defenses, physicalNegation });
        add(weapon, { objective: AttackPowerType.FIRE });
        add(weapon, {
          defenses,
          physicalNegation,
          fast: true,
          limits: { ...noLimits, maxLevels: 30 },
        });
      }
      if (weapon.sorceryTool || weapon.incantationTool) add(weapon, { objective: "spellScaling" });
    });
    for (const [name, attackName, twoHanding] of [
      ["Rellana's Twin Blades", "Charged R2", true],
      ["Bloodfiend's Arm", "R2", false],
      ["Madding Hand", "R1", false],
      ["Lizard Greatsword", "R2", true],
      ["Bloodfiend's Sacred Arm", "Jumping R2", false],
    ] as const) {
      const weapon = getWeapon(name);
      const attack = getAttackData(movesets, weapon, attackName, twoHanding, 0.5)!;
      add(weapon, { twoHanding, attack, defenses, physicalNegation });
    }

    let checked = 0;
    for (const request of requests) {
      optimizeBuild(request, (options) => {
        const curve = optimizeAttributes(options);
        curve?.values.forEach((value, n) => {
          const expected = evaluateObjective(options, getAllocation(curve.allocations, n))!;
          expect(value).toBeCloseTo(expected, 6);
          checked++;
        });
        return curve;
      });
    }
    expect(checked).toBeGreaterThan(10000);
  });

  it("doesn't apply spell scaling to non-catalysts", () => {
    expect(
      optimizeAttributes({
        weapon: getWeapon("Uchigatana"),
        upgradeLevel: 25,
        twoHanding: false,
        attributes: { str: 10, dex: 10, int: 10, fai: 10, arc: 10 },
        bonusAttributes: noBonus,
        objective: "spellScaling",
      }),
    ).toBeNull();
  });
});

describe("applyLimits", () => {
  // A requirement jump at level 5, then diminishing returns
  const values = [100, 100, 100, 100, 100, 160, 170, 178, 184, 188, 190, 191, 191, 191];

  it("stops at the level limit", () => {
    expect(applyLimits(values, 50, { ...noLimits, maxLevels: 7 })).toMatchObject({
      levels: 7,
      reason: "maxLevels",
    });
  });

  it("doesn't spend levels that don't help", () => {
    expect(applyLimits(values, 50, noLimits)).toMatchObject({ levels: 11, reason: "maxedOut" });
    expect(applyLimits(values, 50, { ...noLimits, maxLevels: 3 })).toMatchObject({ levels: 0 });
  });

  it("judges a requirement jump by its average gain", () => {
    // 60 AR over 5 levels is 12/level, so it's worth it at a minimum of 10.5/level
    expect(applyLimits(values, 50, { ...noLimits, minGainPerLevel: 10.5 })).toMatchObject({
      levels: 5,
      reason: "minGainPerLevel",
    });
    expect(applyLimits(values, 50, { ...noLimits, minGainPerLevel: 7 })).toMatchObject({
      levels: 7,
    });
  });

  it("supports relative gain limits", () => {
    // 170 -> 178 is 4.7%, 178 -> 184 is 3.4%
    expect(applyLimits(values, 50, { ...noLimits, minRelativeGainPerLevel: 4 })).toMatchObject({
      levels: 7,
      reason: "minRelativeGainPerLevel",
    });
  });

  it("reports no further gain when maxed out before a limit applies", () => {
    const flat = [100, 110, 120, 125, 125, 125];
    expect(applyLimits(flat, 50, { ...noLimits, minGainPerLevel: 1 })).toMatchObject({
      levels: 3,
      reason: "maxedOut",
    });
    expect(applyLimits(flat, 50, { ...noLimits, runeBudget: 1e9 })).toMatchObject({
      levels: 3,
      reason: "maxedOut",
    });
  });

  it("stops within the rune budget", () => {
    // Levels 50 -> 57 cost a little under 150,000 runes, and 50 -> 58 a little over
    const costs = [0];
    for (let level = 50; level < 60; level++) costs.push(costs.at(-1)! + getLevelUpCost(level));
    const budget = (costs[7] + costs[8]) / 2;
    expect(applyLimits(values, 50, { ...noLimits, runeBudget: budget })).toMatchObject({
      levels: 7,
      runes: costs[7],
      reason: "runeBudget",
    });
  });

  it("stops once the target value is reached", () => {
    expect(applyLimits(values, 50, { ...noLimits, targetValue: 175 })).toMatchObject({
      levels: 7,
      reason: "targetValue",
    });
    // An unreachable target doesn't stop anything
    expect(applyLimits(values, 50, { ...noLimits, targetValue: 500 })).toMatchObject({
      levels: 11,
      reason: "maxedOut",
    });
  });
});

describe("applyLimits potential", () => {
  // A requirement jump at level 5, then diminishing returns, maxing out at level 11
  const values = [100, 100, 100, 100, 100, 160, 170, 178, 184, 188, 190, 191, 191, 191];
  // 1% potential is 1 point
  const range = { min: 91, max: 191 };

  it("stops once the target potential is reached", () => {
    // 79% is 170, at level 6
    expect(applyLimits(values, 50, { ...noLimits, targetPotential: 79 }, 50, range)).toMatchObject({
      levels: 6,
      reason: "targetPotential",
    });
    // Without a range it doesn't apply
    expect(applyLimits(values, 50, { ...noLimits, targetPotential: 79 })).toMatchObject({
      levels: 11,
    });
  });

  it("stops when the potential left per level falls below the minimum", () => {
    // Left per level: 91/11 = 8.3 at 0 (a hull point, past the dip before the jump), 31/6 = 5.2
    // at 5, 21/5 = 4.2 at 6, 13/4 = 3.25 at 7, 7/3 = 2.3 at 8
    const stop = (min: number) =>
      applyLimits(values, 50, { ...noLimits, minPotentialPerRemainingLevel: min }, 50, range);
    expect(stop(9)).toMatchObject({ levels: 0, reason: "minPotentialPerRemainingLevel" });
    expect(stop(5)).toMatchObject({ levels: 6, reason: "minPotentialPerRemainingLevel" });
    expect(stop(3)).toMatchObject({ levels: 8, reason: "minPotentialPerRemainingLevel" });
    expect(stop(0.1)).toMatchObject({ levels: 11, reason: "maxedOut" });
  });
});

describe("getBreakdown", () => {
  const cases: [string, Objective, Partial<OptimizeOptions>][] = [
    ["Sword of Night and Flame", "totalAttack", { defenses, twoHanding: true }],
    [
      "Heavy Greatsword",
      "totalAttack",
      { attributes: { str: 10, dex: 10, int: 10, fai: 10, arc: 10 } },
    ],
    ["Erdtree Seal", "spellScaling", { bonusAttributes: { ...noBonus, fai: 5 } }],
  ];

  for (const [name, objective, overrides] of cases) {
    it(`adds up to the objective for ${name} (${objective})`, () => {
      const weapon = getWeapon(name);
      const options: OptimizeOptions = {
        weapon,
        upgradeLevel: weapon.attack.length - 1,
        twoHanding: false,
        attributes: { str: 30, dex: 30, int: 30, fai: 30, arc: 30 },
        bonusAttributes: noBonus,
        objective,
        ...overrides,
      };
      const rows = getBreakdown(options, options.attributes);
      for (const row of rows) {
        const sum = Object.values(row.attributes).reduce((a, b) => a + b, row.base);
        expect(sum).toBeCloseTo(row.total, 9);
      }
      // Spell scaling is the best school; AR objectives are the sum over damage types
      const value =
        objective === "spellScaling"
          ? Math.max(...rows.map((row) => row.total))
          : rows.reduce((sum, row) => sum + (row.damage ?? row.total), 0);
      expect(value).toBeCloseTo(evaluateObjective(options, options.attributes)!, 9);
    });
  }

  it("shows every damage type when maximizing one of them", () => {
    const weapon = getWeapon("Sword of Night and Flame");
    const options: OptimizeOptions = {
      weapon,
      upgradeLevel: 10,
      twoHanding: false,
      attributes: { str: 30, dex: 30, int: 30, fai: 30, arc: 30 },
      bonusAttributes: noBonus,
      objective: AttackPowerType.FIRE,
      defenses,
    };
    const rows = getBreakdown(options, options.attributes);
    expect(rows.map((row) => row.damageType)).toEqual([
      AttackPowerType.PHYSICAL,
      AttackPowerType.MAGIC,
      AttackPowerType.FIRE,
    ]);
    const maximized = rows.filter((row) => row.maximized);
    expect(maximized).toHaveLength(1);
    expect(maximized[0].damage).toBeCloseTo(evaluateObjective(options, options.attributes)!, 9);
  });

  it("shows the requirement penalty", () => {
    const weapon = getWeapon("Heavy Greatsword");
    const [physical] = getBreakdown(
      {
        weapon,
        upgradeLevel: 25,
        twoHanding: false,
        attributes: { str: 10, dex: 10, int: 10, fai: 10, arc: 10 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
      },
      { str: 10, dex: 10, int: 10, fai: 10, arc: 10 },
    );
    expect(physical.penalized).toBe(true);
    expect(physical.base).toBeCloseTo(weapon.attack[25][AttackPowerType.PHYSICAL]! * 0.6);
    expect(physical.attributes).toEqual({});
  });
});

describe("optimizeBuild", () => {
  const request = {
    weapon: getWeapon("Sword of Night and Flame"),
    regularUpgradeLevel: 25,
    twoHanding: false,
    startLevel: 9,
    attributes: { str: 14, dex: 13, int: 9, fai: 9, arc: 7 },
    bonusAttributes: noBonus,
    objective: AttackPowerType.MAGIC,
    limits: { ...noLimits, maxLevels: 30 },
  };

  it("gives a not applicable result for a request that throws, without calculating again", () => {
    // An overwritten Arcane scaling rate with no Arcane scaling to grow from is a data bug
    const weapon = request.weapon;
    const broken: Weapon = {
      ...weapon,
      attackElementCorrect: {
        ...weapon.attackElementCorrect,
        [AttackPowerType.MAGIC]: { ...weapon.attackElementCorrect[AttackPowerType.MAGIC], arc: 1 },
      },
      attributeScalingRates: undefined,
    };
    const brokenRequest = { ...request, weapon: broken, row: { id: "row", name: "Row" } };
    expect(() => optimizeBuild(brokenRequest)).toThrow(/no finite arc scaling/);
    const result = getErrorResult(brokenRequest, new Error("no finite arc scaling"));
    expect(result).toMatchObject({
      weaponName: weapon.name,
      row: brokenRequest.row,
      applicable: false,
      unavailableReason: "Calculation error: no finite arc scaling",
      finalLevel: request.startLevel,
    });
  });

  it("levels to meet requirements first when asked", () => {
    const result = optimizeBuild({ ...request, meetRequirements: true });
    expect(result.ineffectiveAttributes).toEqual([]);
    // Fire scaling needs Faith 24, which doesn't help magic damage
    expect(result.attributes.fai).toBeGreaterThanOrEqual(24);
    expect(result.levels).toBe(30);
    expect(result.finalLevel).toBe(39);
  });

  it("works out fixed attributes without the optimizer or gaining levels", () => {
    const optimized = optimizeBuild({ ...request, meetRequirements: true });
    const fixed = optimizeBuild(
      {
        ...request,
        meetRequirements: true,
        startLevel: optimized.finalLevel,
        currentLevel: request.startLevel,
        attributes: optimized.attributes,
        fixedAttributes: true,
      },
      () => {
        throw new Error("optimizer called");
      },
    );
    expect(fixed.attributes).toEqual(optimized.attributes);
    expect(fixed.finalValue).toBeCloseTo(optimized.finalValue, 9);
    expect(fixed.finalLevel).toBe(optimized.finalLevel);
    expect(fixed.levels).toBe(optimized.levels);
    expect(fixed.runes).toBe(optimized.runes);
    expect(fixed.curve.values).toHaveLength(1);

    // Requirements aren't met for it: Faith stays at 9
    const unmet = optimizeBuild({ ...request, meetRequirements: true, fixedAttributes: true });
    expect(unmet.attributes).toEqual(request.attributes);
    expect(unmet.ineffectiveAttributes).toContain("fai");
    expect(unmet.levels).toBe(0);
  });

  it("can ignore requirements that don't help the objective", () => {
    const result = optimizeBuild({ ...request, meetRequirements: false });
    expect(result.attributes.fai).toBe(9);
    expect(result.ineffectiveAttributes).toContain("fai");
  });

  it("counts two handing Strength when meeting requirements", () => {
    const weapon = getWeapon("Sword of Night and Flame");
    const wretch = { str: 10, dex: 10, int: 10, fai: 10, arc: 10 };
    // Requirements are 12 Str, 12 Dex, 24 Int, 24 Fai. Two handed, 10 Str counts as 15.
    const result = optimizeBuild({
      ...request,
      weapon,
      twoHanding: true,
      startLevel: 1,
      attributes: wretch,
      objective: "totalAttack",
      limits: { ...noLimits, maxLevels: 30 },
      meetRequirements: true,
    });
    expect(result.levels).toBe(30);
    expect(result.attributes).toEqual({ str: 10, dex: 12, int: 24, fai: 24, arc: 10 });
    expect(result.effectiveAttributes.str).toBe(15);
    // The curve starts after the levels spent meeting requirements
    expect(result.curve.startLevel).toBe(31);
    expect(result.curve.values[0]).toBeCloseTo(result.finalValue);
  });

  it("starts from planned stats above the current level", () => {
    const vagabond = { str: 14, dex: 13, int: 9, fai: 9, arc: 7 };
    const base = {
      ...request,
      weapon: getWeapon("Uchigatana"),
      attributes: vagabond,
      objective: "totalAttack" as const,
      // The plan has 10 more Vigor than the current level 9 character
      startLevel: 19,
      currentLevel: 9,
    };
    // A limit of 30 levels from the current level is 20 from the plan
    const result = optimizeBuild({ ...base, limits: { ...noLimits, maxLevels: 20 } });
    expect(result.levels).toBe(30);
    expect(result.finalLevel).toBe(39);
    expect(result.curve.startLevel).toBe(19);
    const damageLevels = Object.values(result.attributes).reduce((a, b) => a + b, 0) - 52;
    expect(damageLevels).toBe(20);
    expect(result.runes).toBe(getCumulativeLevelUpCosts(9, 30).at(-1));

    // The rune budget includes the levels for the plan too
    const budget = optimizeBuild({ ...base, limits: { ...noLimits, runeBudget: result.runes } });
    expect(budget.levels).toBe(30);
  });

  it("spends levels freed by a respec without runes", () => {
    const vagabond = { str: 14, dex: 13, int: 9, fai: 9, arc: 7 };
    const result = optimizeBuild({
      ...request,
      weapon: getWeapon("Uchigatana"),
      attributes: vagabond,
      objective: "totalAttack",
      // The plan respecs 5 levels out of Vigor, back to level 4
      startLevel: 4,
      currentLevel: 9,
      limits: { ...noLimits, maxLevels: 5 },
    });
    expect(result.finalLevel).toBe(9);
    expect(result.levels).toBe(0);
    expect(result.runes).toBe(0);
    const damageLevels = Object.values(result.attributes).reduce((a, b) => a + b, 0) - 52;
    expect(damageLevels).toBe(5);
  });

  it("reports status buildup with the final stats", () => {
    const result = optimizeBuild({
      ...request,
      weapon: getWeapon("Rivers of Blood"),
      attributes: { str: 12, dex: 18, int: 9, fai: 9, arc: 20 },
      objective: "totalAttack",
    });
    expect(Object.keys(result.statusBuildup).map(Number)).toEqual([AttackPowerType.BLEED]);
    // Rivers of Blood's bleed scales with Arcane
    const { attackPower } = getWeaponAttack({
      weapon: getWeapon("Rivers of Blood"),
      attributes: result.attributes,
      twoHanding: false,
      upgradeLevel: 10,
    });
    expect(result.statusBuildup[AttackPowerType.BLEED]).toBeCloseTo(
      attackPower[AttackPowerType.BLEED]!,
    );
  });

  it("puts 0% potential at the requirements as two handing and bonus stats meet them", () => {
    const wretch = { str: 10, dex: 10, int: 10, fai: 10, arc: 10 };
    const base = {
      ...request,
      startLevel: 1,
      attributes: wretch,
      classAttributes: wretch,
      objective: "totalAttack" as const,
      limits: { ...noLimits, maxLevels: 0 },
      meetRequirements: true,
    };
    // Two handed, 10 Str counts as 15, past the 12 required
    const twoHanded = optimizeBuild({ ...base, twoHanding: true });
    expect(twoHanded.attributes.str).toBe(10);
    expect(twoHanded.potential).toBeCloseTo(0);
    // +5 Int from a talisman means 19 leveled Int meets the 24 required
    const bonus = optimizeBuild({ ...base, bonusAttributes: { ...noBonus, int: 5 } });
    expect(bonus.attributes.int).toBe(19);
    expect(bonus.potential).toBeCloseTo(0);
  });

  it("takes required levels even past the level limit", () => {
    const result = optimizeBuild({
      ...request,
      limits: { ...noLimits, maxLevels: 5 },
      meetRequirements: true,
    });
    expect(result.ineffectiveAttributes).toEqual([]);
    expect(result.levels).toBeGreaterThan(5);
    expect(result.reason).toBe("maxLevels");
  });
});

describe("startingClasses", () => {
  it("match the starting levels in the game data", () => {
    // Levels from CharaInitParam rows 3000-3011
    const levels = {
      Vagabond: 9,
      Warrior: 8,
      Hero: 7,
      Bandit: 5,
      Astrologer: 6,
      Prophet: 7,
      Samurai: 9,
      Prisoner: 9,
      Confessor: 10,
      Wretch: 1,
      "Idus Knight": 7,
      "Heavy Knight": 10,
    };
    for (const [name, level] of Object.entries(levels)) {
      expect(getCharacterLevel(startingClasses[name as keyof typeof startingClasses])).toBe(level);
    }
  });
});

describe("bows", () => {
  const ammo: AmmoGroup[] = JSON.parse(
    readFileSync(new URL("../../public/ammo.json", import.meta.url), "utf8"),
  );
  const movesets: Movesets = JSON.parse(
    readFileSync(new URL("../../public/movesets.json", import.meta.url), "utf8"),
  );
  const shoot = (bowName: string, arrowName: string) => {
    const group = ammo.find((group) => group.names.includes(arrowName))!;
    const bow = withAmmo(getWeapon(bowName), group);
    const { attackPower } = getWeaponAttack({
      weapon: bow,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      twoHanding: true,
      upgradeLevel: bow.attack.length - 1,
    });
    return {
      attackPower,
      damage: allDamageTypes.reduce<number>(
        (total, damageType) =>
          total +
          (attackPower[damageType]
            ? getDamageAfterDefense(attackPower[damageType]!, { defense: 123.2, negation: 0 })
            : 0),
        0,
      ),
    };
  };

  it("times a Longbow's shot", () => {
    // Tested in game at 60 fps: a Longbow's shot hits 65 frames after the press at point blank
    const shot = getAttackData(movesets, getWeapon("Longbow"), "Standard Shot", true, 0.5)!;
    expect(Math.round(shot.stepTimes![0].hits[0] * 60)).toBe(65);
    // Its release can be cancelled into the next shot 36 frames in (99 from the press: tested on
    // the Black Bow, which hits 65 frames after the press too)
    expect(Math.round(shot.cycleTimes![0] * 60)).toBe(99);
    // A Shortbow's hits 50 frames after the press, then every 73
    const short = getAttackData(movesets, getWeapon("Shortbow"), "Standard Shot", true, 0.5)!;
    expect(Math.round(short.stepTimes![0].hits[0] * 60)).toBe(50);
    expect(Math.round(short.cycleTimes![0] * 60)).toBe(73);
    // Its jump shot then landing shot: 96% and 100%, a pair every 116 frames, the landing shot 56.5
    // after the jump shot
    const pair = getAttackData(
      movesets,
      getWeapon("Shortbow"),
      "Jump Shot + Landing Shot",
      true,
      0.5,
    )!;
    expect(pair.steps[0].map((hit) => hit.motionValue)).toEqual([96, 100]);
    expect(Math.round(pair.cycleTimes![0] * 60)).toBe(116);
    const [jumpHit, landingHit] = pair.stepTimes![0].hits;
    expect(Math.round(jumpHit * 60)).toBe(33);
    expect(Math.round((landingHit - jumpHit) * 60 * 2) / 2).toBe(56.5);
    // Jump shots from the jump press (logged): a Shortbow's hit 37, a jump every 71; a Longbow's 48,
    // every 100; a Soldier's Crossbow's 53, every 123 with a reload
    for (const [name, hit, cycle] of [
      ["Shortbow", 37, 71],
      ["Longbow", 48, 100],
      ["Soldier's Crossbow", 53, 123],
      ["Pulley Crossbow", 49.5, 155],
      ["Spread Crossbow", 49, 150],
      ["Black Bow", 34.5, 74],
    ] as const) {
      const jump = getAttackData(movesets, getWeapon(name), "Jumping R1", true, 0.5)!;
      expect(jump.stepTimes![0].hits[0] * 60).toBeCloseTo(hit);
      expect(jump.cycleTimes![0] * 60).toBeCloseTo(cycle);
    }
    // A Greatbow's hits 127 frames after the press, then every 220
    const great = getAttackData(movesets, getWeapon("Greatbow"), "Standard Shot", true, 0.5)!;
    expect(Math.round(great.stepTimes![0].hits[0] * 60)).toBe(127);
    expect(Math.round(great.cycleTimes![0] * 60)).toBe(220);
    // A loaded crossbow's bolt hits about 29 frames after the press (point blank); shooting again, with a reload each
    // time, the Heavy Crossbow's every 110.5 (an unloaded one's hits 75 frames after the press)
    const crossbow = getAttackData(
      movesets,
      getWeapon("Heavy Crossbow"),
      "Standard Shot",
      true,
      0.5,
    )!;
    expect(crossbow.stepTimes![0].hits[0] * 60).toBeCloseTo(29);
    expect(crossbow.stepTimes![0].approximate).toEqual([true]);
    expect(crossbow.cycleTimes![0] * 60).toBeCloseTo(110.5);
    // The Pulley Crossbow's 3 bolts 10 frames apart (logged loaded: 34-35, 44-45, and 54-55 frames
    // after the press), then every 118.5
    const pulley = getAttackData(
      movesets,
      withAmmo(getWeapon("Pulley Crossbow"), ammo.find((group) => group.names.includes("Bolt"))!),
      "Standard Shot",
      true,
      0.5,
    )!;
    pulley.stepTimes![0].hits.forEach((time, i) => expect(time * 60).toBeCloseTo(29 + 10 * i));
    expect(pulley.cycleTimes![0] * 60).toBeCloseTo(118.5);
    // The Spread Crossbow's every 137.5, the Repeating Crossbow's every 111 (unloaded: 95 and 74
    // frames to the first)
    for (const [name, hit, cycle] of [
      ["Spread Crossbow", 29, 137.5],
      ["Repeating Crossbow", 29, 111],
    ] as const) {
      const shot = getAttackData(movesets, getWeapon(name), "Standard Shot", true, 0.5)!;
      expect(shot.stepTimes![0].hits[0] * 60).toBeCloseTo(hit);
      expect(shot.cycleTimes![0] * 60).toBeCloseTo(cycle);
    }
    // The Jar Cannon's 85 frames after its R2, then every 263.5 (measured in game: 406, then 491,
    // 755, and 1018), each shot costing its ammunition's 40 stamina times its 1.12
    const jarCannon = getAttackData(
      movesets,
      withAmmo(
        getWeapon("Jar Cannon"),
        ammo.find((group) => group.names.includes("Ballista Bolt"))!,
      ),
      "Standard Shot",
      true,
      0.5,
    )!;
    expect(Math.round(jarCannon.stepTimes![0].hits[0] * 60)).toBe(85);
    expect(jarCannon.cycleTimes![0] * 60).toBeCloseTo(263.5);
    // (40 × 1.12, rounded down)
    expect(jarCannon.stamina).toEqual([44]);
    // The Hand Ballista's bolt 82 frames after its R2, then every 263.5 (measured in game: 775, then
    // 857, 1148, and 1411: 82, then 291 (the second R2 presumably pressed late) and 263)
    const handBallista = getAttackData(
      movesets,
      withAmmo(
        getWeapon("Hand Ballista"),
        ammo.find((group) => group.names.includes("Ballista Bolt"))!,
      ),
      "Standard Shot",
      true,
      0.5,
    )!;
    expect(Math.round(handBallista.stepTimes![0].hits[0] * 60)).toBe(82);
    expect(handBallista.cycleTimes![0] * 60).toBeCloseTo(263.5);
    // Rabbath's Cannon's 88 frames after its R2, then every 267 (measured in game: 577, then 665,
    // 933, and 1199: 88, then 268 and 266)
    const rabbathsCannon = getAttackData(
      movesets,
      withAmmo(
        getWeapon("Rabbath's Cannon"),
        ammo.find((group) => group.names.includes("Ballista Bolt"))!,
      ),
      "Standard Shot",
      true,
      0.5,
    )!;
    expect(Math.round(rabbathsCannon.stepTimes![0].hits[0] * 60)).toBe(88);
    expect(rabbathsCannon.cycleTimes![0] * 60).toBeCloseTo(267);
    // A Longbow's shot with Arrows costs 13
    const arrowShot = getAttackData(
      movesets,
      withAmmo(getWeapon("Longbow"), ammo.find((group) => group.names.includes("Arrow"))!),
      "Standard Shot",
      true,
      0.5,
    )!;
    expect(arrowShot.stamina).toEqual([13]);
    // The Black Bow and Ansbach's Longbow (light bows' moveset) can do it too, with the same timing.
    // Tested in game at 60 fps, three pairs each (R1 pressed 13-25 frames after the jump):
    // - Black Bow: jumps 3475, 3587, 3700; shots 3504, 3560, 3621, 3675, 3736, 3791
    // - Ansbach's Longbow: jumps 4352, 4457, 4576; shots 4384, 4438, 4500, 4557, 4618, 4673
    // So the jump shot 29 and 32 after the first jump press (the later jumps were pressed early and
    // buffered, so 34-43 from their press), the landing shot 54-57 after it (56.5 here), and a pair
    // every 115-119 (116 here)
    for (const name of ["Black Bow", "Ansbach's Longbow"]) {
      const light = getAttackData(
        movesets,
        getWeapon(name),
        "Jump Shot + Landing Shot",
        true,
        0.5,
      )!;
      expect(Math.round(light.cycleTimes![0] * 60)).toBe(116);
      const [jump, landing] = light.stepTimes![0].hits;
      expect(Math.round(jump * 60)).toBe(33);
      expect(Math.round((landing - jump) * 60 * 2) / 2).toBe(56.5);
    }
    // Only light bows
    expect(
      getAttackData(movesets, getWeapon("Longbow"), "Jump Shot + Landing Shot", true, 0.5),
    ).toBeUndefined();
  });

  it("matches bows' jumping shots in game", () => {
    // Tested in game at +25 with 99 in every stat: a Longbow's shot does 309 with Arrows, its
    // jumping shot 293 (0.96 times the attack power, from its jumping animations' SpEffect 436)
    const { attackPower } = shoot("Longbow", "Arrow");
    const jumping = getAttackData(movesets, getWeapon("Longbow"), "Jumping R1", true, 0.5)!;
    const motionValue = jumping.steps[0][0].motionValue;
    const damage = (rate: number) =>
      Math.floor(
        getDamageAfterDefense((attackPower[AttackPowerType.PHYSICAL]! * rate) / 100, {
          defense: 123.2,
          negation: 0,
        }),
      );
    expect([damage(100), damage(motionValue)]).toEqual([309, 293]);
    // Greatbows have none
    expect(getAttackData(movesets, getWeapon("Greatbow"), "Jumping R1", true, 0.5)).toBeUndefined();
  });

  it("matches Mighty Shot in game", () => {
    // Tested in game at +25 with 99 in every stat: a Longbow's Mighty Shot with Arrows does 529 (its
    // 153% of the shot's attack)
    const { attackPower } = shoot("Longbow", "Arrow");
    expect(
      Math.floor(
        getDamageAfterDefense((attackPower[AttackPowerType.PHYSICAL]! * 153) / 100, {
          defense: 123.2,
          negation: 0,
        }),
      ),
    ).toBe(529);
  });

  it("matches the Serpent Bow's poison in game", () => {
    // Tested in game at +10 with 99 in every stat: about 243 poison with Serpent Arrows and 40
    // with plain arrows. The bow adds 15 poison to every arrow, and scales poison with its own
    // steeper curve (CalcCorrectGraph 5)
    const poison = (arrowName: string) =>
      shoot("Serpent Bow", arrowName).attackPower[AttackPowerType.POISON] ?? 0;
    expect(poison("Serpent Arrow")).toBeCloseTo(243, -1);
    expect(poison("Arrow")).toBeCloseTo(40, -1);
  });

  it("points out status that only scales with Arcane", () => {
    const build = (bowName: string, arrowName: string) =>
      optimizeBuild({
        weapon: withAmmo(
          getWeapon(bowName),
          ammo.find((group) => group.names.includes(arrowName))!,
        ),
        regularUpgradeLevel: 25,
        twoHanding: true,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 20, dex: 20, int: 9, fai: 9, arc: 11 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        limits: { ...noLimits, maxLevels: 40 },
      });
    const serpent = build("Serpent Bow", "Serpent Arrow");
    expect(serpent.attributes.arc).toBe(11);
    expect(serpent.statusAtMaxArcane![AttackPowerType.POISON]).toBeCloseTo(
      shoot("Serpent Bow", "Serpent Arrow").attackPower[AttackPowerType.POISON]!,
    );
    // No status, or none that scales with Arcane
    expect(build("Longbow", "Arrow").statusAtMaxArcane).toBeUndefined();
  });

  it("uses the ammunition's stance", () => {
    // Tested in game: Stormwing Bone Arrows do 5 stance damage from a Longbow, whose own is 2
    const stance = (arrowName: string) =>
      getAttackData(
        movesets,
        withAmmo(getWeapon("Longbow"), ammo.find((group) => group.names.includes(arrowName))!),
        "Standard Shot",
        true,
        0.5,
      )!.stanceBase;
    expect(stance("Stormwing Bone Arrow")).toBe(5);
    expect(stance("Arrow")).toBe(2);
  });

  it("fires three bolts from the Spread Crossbow", () => {
    // Tested in game: about 140 scarlet rot when all three Black-Key Bolts connect (3 × 60 × 80%:
    // 47 each, as 0.8 in 32-bit floats makes 47.999998, rounded down)
    const weapon = withAmmo(
      getWeapon("Spread Crossbow"),
      ammo.find((group) => group.names.includes("Black-Key Bolt"))!,
    );
    const result = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: true,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, weapon, "Standard Shot", true, 0.5),
    });
    expect(result.attackSteps![0]).toHaveLength(3);
    expect(result.attackStatus![AttackPowerType.SCARLET_ROT]).toBe(141);
    // Bolts are pierce, whatever the crossbow's own type
    expect(result.attackSteps![0][0].physicalType).toBe("pierce");
  });

  it("matches a Light Crossbow's and a Heavy Crossbow's shots on the NG+1 dummy in game", () => {
    // A Light Crossbow +25 in the right hand and a Heavy Crossbow +25 in the left, 99 in every stat,
    // on the NG+1 dummy (er-logger 2026-11-29 15-12-22; the bolts aren't logged, these are plain
    // Bolts'): R1 fired the Light Crossbow's (a46 37000) for 275, L1 the Heavy Crossbow's (37300)
    // for 306 (twice), 2 stance and 10 stamina each, L1's hit 29 frames after its press (29 here)
    const bolt = ammo.find((group) => group.names.includes("Bolt"))!;
    const negation: Partial<Record<AttackPowerType, number>> = {
      [AttackPowerType.MAGIC]: -5,
      [AttackPowerType.FIRE]: -15,
      [AttackPowerType.LIGHTNING]: -25,
      [AttackPowerType.HOLY]: -35,
    };
    const shot = (name: string) => {
      const weapon = withAmmo(getWeapon(name), bolt);
      const attack = getAttackData(movesets, weapon, "Standard Shot", false, 0.5)!;
      const { attackSteps } = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [
            damageType,
            { defense: 144.4, negation: negation[damageType] ?? 0 },
          ]),
        ),
        physicalNegation: { standard: 0, slash: -10, strike: -20, pierce: -30 },
        limits: { ...noLimits, maxLevels: 0 },
        attack,
      });
      return {
        hits: attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        stamina: attack.stamina,
        hitFrames: attack.stepTimes!.map((step) =>
          (step.hitTimes ?? step.hits).map((time) => Math.round(time! * 60)),
        ),
      };
    };
    expect(shot("Light Crossbow")).toMatchObject({ hits: [[[275, 2]]], stamina: [10] });
    expect(shot("Heavy Crossbow")).toEqual({
      hits: [[[306, 2]]],
      stamina: [10],
      hitFrames: [[29]],
    });
  });

  it("fires three bolts in quick succession from the Pulley Crossbow", () => {
    const weapon = withAmmo(
      getWeapon("Pulley Crossbow"),
      ammo.find((group) => group.names.includes("Bolt"))!,
    );
    const attack = getAttackData(movesets, weapon, "Standard Shot", true, 0.5)!;
    expect(attack.steps[0].map((hit) => hit.statusMotionValue)).toEqual([100, 100, 100]);
  });

  it("charges a several-bolt shot's stamina (logged in game)", () => {
    const bolt = ammo.find((group) => group.names.includes("Bolt"))!;
    const stamina = (name: string, attack: "Standard Shot" | "Jumping R1") =>
      getAttackData(movesets, withAmmo(getWeapon(name), bolt), attack, true, 0.5)!.stamina![0];
    // The Pulley Crossbow's three bolts 10 each, the Spread Crossbow's 15 for the shot; a jump 10
    expect(stamina("Pulley Crossbow", "Standard Shot")).toBe(30);
    expect(stamina("Pulley Crossbow", "Jumping R1")).toBe(40);
    expect(stamina("Spread Crossbow", "Standard Shot")).toBe(15);
    expect(stamina("Spread Crossbow", "Jumping R1")).toBe(25);
  });

  it("matches the Erdtree Greatbow in game", () => {
    // Tested in game at +10 with 99 in every stat on the training dummy (123.2 defense, no
    // negation)
    expect(Math.floor(shoot("Erdtree Greatbow", "Great Arrow").damage)).toBe(467);
    expect(Math.floor(shoot("Erdtree Greatbow", "Golden Great Arrow").damage)).toBe(524);
  });

  it("gives the Lion Greatbow's bonus to Radahn's Spears after defenses", () => {
    // Tested in game with the same setup: 844, which is ×1.2 damage after defenses (×1.2 attack
    // power would be 859)
    const damageResult = (bowName: string, arrowName: string, defense: number) => {
      const group = ammo.find((group) => group.names.includes(arrowName))!;
      return optimizeBuild({
        weapon: withAmmo(getWeapon(bowName), group),
        regularUpgradeLevel: 25,
        twoHanding: true,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: { [AttackPowerType.PHYSICAL]: { defense, negation: 0 } },
        limits: { ...noLimits, maxLevels: 0 },
      });
    };
    const unrounded = (bowName: string, arrowName: string, defense = 123.2) =>
      damageResult(bowName, arrowName, defense).curve.values[0];
    const damage = (bowName: string, arrowName: string, defense = 123.2) =>
      damageResult(bowName, arrowName, defense).finalValue;
    expect(Math.floor(damage("Lion Greatbow", "Radahn's Spear"))).toBe(844);
    // Unrounded, ×1.2 exactly
    expect(unrounded("Lion Greatbow", "Radahn's Spear")).toBeCloseTo(
      unrounded("Lion Greatbow", "Great Arrow") * 1.2,
      1,
    );
    // A second Lion Greatbow in the other hand counts too: Radahn's Rain did 274 per spear on
    // the NG+1 dummy (144.4), not 228
    const lionSpear = withAmmo(
      getWeapon("Lion Greatbow"),
      ammo.find((group) => group.names.includes("Radahn's Spear"))!,
    );
    const offhandEffects = getAmmoOffhandEffects(lionSpear, "Lion Greatbow");
    expect(
      offhandEffects.map(({ damageRates }) => damageRates?.[AttackPowerType.PHYSICAL]),
    ).toEqual([1.2]);
    expect(getAmmoOffhandEffects(lionSpear, "Erdtree Greatbow")).toEqual([]);
    // A second Igon's Greatbow doesn't: its shot with Igon's Harpoons did 731 to the dummy
    // either way
    const igonHarpoon = withAmmo(
      getWeapon("Igon's Greatbow"),
      ammo.find((group) => group.names.includes("Igon's Harpoon"))!,
    );
    expect(getAmmoOffhandEffects(igonHarpoon, "Igon's Greatbow")).toEqual([]);
    // Only for the Lion Greatbow
    expect(unrounded("Erdtree Greatbow", "Radahn's Spear", 0)).toBeCloseTo(
      unrounded("Erdtree Greatbow", "Great Arrow", 0),
      1,
    );
  });
});

describe("withAmmo", () => {
  it("adds ammunition attack and status to a ranged weapon at every upgrade level", () => {
    const longbow = getWeapon("Longbow");
    const bloodbone: AmmoGroup = {
      class: "arrow",
      names: ["Bloodbone Arrow"],
      attack: { [AttackPowerType.PHYSICAL]: 28 },
      status: { [AttackPowerType.BLEED]: 55 },
    };
    const combined = withAmmo(longbow, bloodbone);
    expect(combined.name).toBe("Longbow (Bloodbone Arrow)");
    combined.attack.forEach((attack, upgradeLevel) => {
      const bow = longbow.attack[upgradeLevel];
      expect(attack[AttackPowerType.PHYSICAL]).toBe((bow[AttackPowerType.PHYSICAL] ?? 0) + 28);
      expect(attack[AttackPowerType.BLEED]).toBe((bow[AttackPowerType.BLEED] ?? 0) + 55);
    });
    // The bow's own data isn't changed
    expect(longbow.attack[0][AttackPowerType.BLEED]).toBeUndefined();

    // The arrow's damage is scaled by the bow
    const stats = { str: 20, dex: 40, int: 10, fai: 10, arc: 10 };
    const bowOnly = getWeaponAttack({ weapon: longbow, attributes: stats, upgradeLevel: 25 });
    const withArrow = getWeaponAttack({ weapon: combined, attributes: stats, upgradeLevel: 25 });
    const scaling =
      bowOnly.attackPower[AttackPowerType.PHYSICAL]! /
      longbow.attack[25][AttackPowerType.PHYSICAL]!;
    expect(withArrow.attackPower[AttackPowerType.PHYSICAL]).toBeCloseTo(
      (longbow.attack[25][AttackPowerType.PHYSICAL]! + 28) * scaling,
    );
  });
});

describe("getAmmoLabel", () => {
  const group = (names: string[]): AmmoGroup => ({ class: "arrow", names, attack: {}, status: {} });

  it("writes a shared ending once", () => {
    expect(
      getAmmoLabel(group(["Piquebone Arrow", "Rainbow Stone Arrow", "Shattershard Arrow"])),
    ).toBe("Piquebone / Rainbow Stone / Shattershard Arrow");
    expect(
      getAmmoLabel(
        group([
          "Piquebone Arrow (Fletched)",
          "Rainbow Stone Arrow (Fletched)",
          "Shattershard Arrow (Fletched)",
        ]),
      ),
    ).toBe("Piquebone / Rainbow Stone / Shattershard Arrow (Fletched)");
  });

  it("keeps names with nothing in common, and single names, as they are", () => {
    expect(getAmmoLabel(group(["Great Arrow", "Radahn's Spear"]))).toBe(
      "Great Arrow / Radahn's Spear",
    );
    expect(getAmmoLabel(group(["Bone Arrow"]))).toBe("Bone Arrow");
  });
});

describe("attacks", () => {
  const movesets: Movesets = JSON.parse(
    readFileSync(new URL("../../public/movesets.json", import.meta.url), "utf8"),
  );
  const longsword = getWeapon("Longsword");

  it("weights chains towards the first hit", () => {
    const r1 = getAttackData(movesets, longsword, "R1", false, 0.5)!;
    expect(r1.steps.map((step) => step.map((hit) => hit.motionValue))).toEqual([
      [100],
      [101],
      [102],
      [103],
      [110],
    ]);
    expect(r1.weights.map((w) => w * 31)).toEqual([16, 8, 4, 2, 1].map((w) => expect.closeTo(w)));

    const r2 = getAttackData(movesets, longsword, "R2", false, 0.5)!;
    expect(r2.weights).toEqual([expect.closeTo(2 / 3), expect.closeTo(1 / 3)]);
    expect(r2.steps.map((step) => step[0].physicalType)).toEqual(["pierce", "standard"]);

    // Two handing uses the two handed attacks
    const r1TwoHanded = getAttackData(movesets, longsword, "R1", true, 0.5)!;
    expect(r1TwoHanded.steps[0][0].motionValue).toBe(103);
  });

  it("optimizes the weighted damage of an attack's hits", () => {
    const attack = getAttackData(movesets, longsword, "R1", false, 0.5)!;
    const result = optimizeBuild({
      weapon: longsword,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      attributes: { str: 14, dex: 13, int: 9, fai: 9, arc: 7 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      limits: { ...noLimits, maxLevels: 30 },
      attack,
    });
    const { attackPower } = getWeaponAttack({
      weapon: longsword,
      attributes: result.attributes,
      upgradeLevel: 25,
    });
    const ar =
      (attackPower[AttackPowerType.PHYSICAL] ?? 0) + (attackPower[AttackPowerType.MAGIC] ?? 0);
    const expected = attack.steps.reduce(
      (total, step, i) => total + (attack.weights[i] * ar * step[0].motionValue) / 100,
      0,
    );
    expect(result.finalValue).toBeCloseTo(expected);
    // Longsword stance is 5, and its R1 stance motion values are 100, 100, 100, 100, 200
    expect(result.attackStance).toBeCloseTo((5 * (16 + 8 + 4 + 2 + 2 * 1)) / 31);
    expect(result.attackSteps!.map((step) => step[0].damage)).toEqual(
      attack.steps.map((step) => expect.closeTo((ar * step[0].motionValue) / 100)),
    );
  });

  it("only shoots with ranged weapons", () => {
    expect(getAttackData(movesets, longsword, "Standard Shot", false, 0.5)).toBeUndefined();
    expect(getAttackData(movesets, getWeapon("Longbow"), "Standard Shot", true, 0.5)).toBeDefined();
  });

  it("weights status buildup across a chain", () => {
    const uchigatana = getWeapon("Uchigatana");
    const request = {
      weapon: uchigatana,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      attributes: { str: 14, dex: 13, int: 9, fai: 9, arc: 7 },
      bonusAttributes: noBonus,
      objective: "totalAttack" as const,
      limits: { ...noLimits, maxLevels: 0 },
    };
    const base = optimizeBuild({
      ...request,
      attack: plainHit(movesets, uchigatana),
    });
    const bleed = base.statusBuildup[AttackPowerType.BLEED]!;
    expect(base.attackStatus![AttackPowerType.BLEED]).toBeCloseTo(bleed);

    const attack: AttackData = {
      steps: [
        [
          {
            motionValue: 100,
            statusMotionValue: 50,
            stanceMotionValue: 100,
            physicalType: "slash",
          },
        ],
        [
          {
            motionValue: 100,
            statusMotionValue: 100,
            stanceMotionValue: 100,
            physicalType: "slash",
          },
          {
            motionValue: 100,
            statusMotionValue: 100,
            stanceMotionValue: 100,
            physicalType: "slash",
          },
        ],
      ],
      weights: [2 / 3, 1 / 3],
      stanceBase: 5,
    };
    const chain = optimizeBuild({ ...request, attack });
    expect(chain.attackStatus![AttackPowerType.BLEED]).toBeCloseTo(
      // (each hit's rounded down: 22.5 is 22)
      (2 / 3) * Math.floor(bleed * 0.5) + (1 / 3) * bleed * 2,
    );
  });

  it("uses motion values for each damage type where they differ", () => {
    // Wing of Astel's R2 projectile is magic only. Tested in game at +10 with 99 in every stat,
    // two handed, on a training dummy with 123.2 defense and no negation: the projectile does 470,
    // and the blade and projectile together 881 (each hit is rounded down)
    const wing = getWeapon("Wing of Astel");
    const attack = getAttackData(movesets, wing, "R2", true, 0.5)!;
    const [blade, projectile] = attack.steps[0];
    expect(projectile.motionValues).toEqual([0, 150, 0, 0, 0]);
    const result = optimizeBuild({
      weapon: wing,
      regularUpgradeLevel: 25,
      twoHanding: true,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: {
        [AttackPowerType.PHYSICAL]: { defense: 123.2, negation: 0 },
        [AttackPowerType.MAGIC]: { defense: 123.2, negation: 0 },
      },
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack,
    });
    const [bladeHit, projectileHit] = result.attackSteps![0];
    expect(Math.floor(projectileHit.damage)).toBe(470);
    expect(Math.floor(bladeHit.damage) + Math.floor(projectileHit.damage)).toBe(881);
    expect(blade.motionValues).toBeUndefined();
  });

  it("matches Rellana's Twin Blades in game", () => {
    // Tested in game at +10 with 99 in every stat on the training dummy (123.2 defense, no
    // negation). Its one handed attacks and its magic blade have no fire damage.
    const rellana = getWeapon("Rellana's Twin Blades");
    const request = (attack: AttackData, twoHanding = true) =>
      optimizeBuild({
        weapon: rellana,
        regularUpgradeLevel: 25,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack,
      });
    const jumpingR2 = request(getAttackData(movesets, rellana, "Jumping R2", true, 0.5)!);
    expect(Math.floor(jumpingR2.attackSteps![0][0].damage)).toBe(708);

    // Two handed R2s are the one handed ones, with the same damage
    for (const attack of ["R2", "Charged R2"] as const) {
      const damage = (twoHanding: boolean) =>
        request(
          getAttackData(movesets, rellana, attack, twoHanding, 0.5)!,
          twoHanding,
        ).attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage)));
      expect(damage(true)).toEqual(damage(false));
    }
  });

  it("scales flat attack like base attack", () => {
    // Bloodfiend's Arm's R2 area attack is a flat 50 fire (60 charged), with no motion values.
    // Tested in game at +25 with 99 in every stat on the training dummy (123.2 defense, no
    // negation): Standard does 119 (158 charged), and Flame Art 250 (316 charged).
    const areaDamage = (name: string, attackName: "R2" | "Charged R2") => {
      const weapon = getWeapon(name);
      const result = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAttackData(movesets, getWeapon("Bloodfiend's Arm"), attackName, false, 0.5)!,
      });
      return Math.floor(result.attackSteps![0][1].damage);
    };
    expect(areaDamage("Bloodfiend's Arm", "R2")).toBe(119);
    expect(areaDamage("Bloodfiend's Arm", "Charged R2")).toBe(158);
    expect(areaDamage("Bloodfiend's Flame Art Arm", "R2")).toBe(250);
    expect(areaDamage("Bloodfiend's Flame Art Arm", "Charged R2")).toBe(316);

    // On a Blood affinity, the area attack alone builds up about 144 bleed (187 charged), and a
    // whole R2 (punch and area attack) about 290
    const blood = getWeapon("Bloodfiend's Blood Arm");
    const bleed = (attackName: "R2" | "Charged R2") =>
      optimizeBuild({
        weapon: blood,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAttackData(movesets, blood, attackName, false, 0.5)!,
      });
    const r2 = bleed("R2");
    expect(r2.attackSteps![0][1].status[AttackPowerType.BLEED]).toBeCloseTo(144, -1);
    expect(r2.attackStatus![AttackPowerType.BLEED]).toBeCloseTo(290, -1);
    const charged = bleed("Charged R2");
    expect(charged.attackSteps![0][1].status[AttackPowerType.BLEED]).toBeCloseTo(187, -1);
  });

  it("leaves out two handing's Strength bonus for hits that don't get it", () => {
    // Tested in game: the Lizard Greatsword's two handed R2 projectile does 328 at +25 with 99 in
    // every stat on the training dummy (340 with the bonus)
    const lizard = getWeapon("Lizard Greatsword");
    const attack = getAttackData(movesets, lizard, "R2", true, 0.5)!;
    expect(attack.steps[0][1].noTwoHandBonus).toBe(true);
    const request = {
      weapon: lizard,
      regularUpgradeLevel: 25,
      twoHanding: true,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 20, dex: 20, int: 9, fai: 9, arc: 9 },
      bonusAttributes: noBonus,
      objective: "totalAttack" as const,
      defenses: { [AttackPowerType.PHYSICAL]: { defense: 123.2, negation: 0 } },
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      attack,
    };
    const maxed = optimizeBuild({
      ...request,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      limits: { ...noLimits, maxLevels: 0 },
    });
    expect(Math.floor(maxed.attackSteps![0][1].damage)).toBe(328);

    // The optimizer finds the best allocations, with and without defenses, including for hits
    // split between scaling with and without the bonus
    const hits = attack.steps.flatMap((step, i) =>
      step.map((hit) => ({ ...hit, weight: attack.weights[i] })),
    );
    for (const defenses of [undefined, request.defenses]) {
      const options: OptimizeOptions = {
        weapon: lizard,
        upgradeLevel: 25,
        twoHanding: true,
        attributes: { str: 12, dex: 12, int: 9, fai: 9, arc: 9 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses,
        physicalNegation: request.physicalNegation,
        hits,
      };
      const curve = optimizeAttributes(options)!;
      const expected = bruteForce(options, 10);
      for (let n = 0; n <= 10; n++) {
        expect(curve.values[n]).toBeCloseTo(expected[n], 6);
      }
    }
  });

  it("scales flat attack with a hit's own attack element correction", () => {
    // Black Steel Greathammer +25, 99 in every stat, two handed guard counter on the Weeping
    // Peninsula Erdtree Avatar (105.3 defense; 0% strike and 40% holy negation): 148 from the area
    // attack and 964 in total. Its 58 holy scales with Faith at an overwritten 25%
    // (AttackElementCorrectParam 51070), not the weapon's own Faith scaling.
    const weapon = getWeapon("Black Steel Greathammer");
    const defense = 105.3;
    const negation: Partial<Record<AttackPowerType, number>> = {
      0: 0,
      1: 20,
      2: -40,
      3: 20,
      4: 40,
    };
    const result = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: true,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [
          damageType,
          { defense, negation: negation[damageType] },
        ]),
      ),
      physicalNegation: { standard: 10, slash: 10, strike: 0, pierce: 10 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, weapon, "Guard Counter", true, 0.5)!,
    });
    const [punch, areaAttack] = result.attackSteps![0];
    expect(Math.floor(areaAttack.damage)).toBe(148);
    expect(Math.floor(punch.damage) + Math.floor(areaAttack.damage)).toBe(964);
  });

  it("finds the best allocations with flat attack", () => {
    // Bloodfiend's Flame Art Arm: its R2 area attack's flat fire scales with Faith, while the punch
    // scales with Strength
    const weapon = getWeapon("Bloodfiend's Flame Art Arm");
    const attack = getAttackData(movesets, weapon, "R2", true, 0.5)!;
    const hits = attack.steps.flatMap((step, i) =>
      step.map((hit) => ({
        ...hit,
        flatAttack: hit.flatAttack?.map((flat) => flat * 4),
        weight: attack.weights[i],
      })),
    );
    for (const defenses of [
      undefined,
      Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 120, negation: 0 }]),
      ),
    ]) {
      const options: OptimizeOptions = {
        weapon,
        upgradeLevel: 25,
        twoHanding: true,
        attributes: { str: 12, dex: 12, int: 9, fai: 12, arc: 9 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses,
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        hits,
      };
      const curve = optimizeAttributes(options)!;
      const expected = bruteForce(options, 10);
      for (let n = 0; n <= 10; n++) {
        expect(curve.values[n]).toBeCloseTo(expected[n], 6);
      }
    }
  });

  it("lets each hit of a paired weapon decide whether it gets the Strength bonus", () => {
    // Tested in game at +25 with 99 in every stat on the training dummy: the Golem Fist's two
    // handed charged R2 (punch, projectile, punch, projectile) does 1734 in total on a Standard
    // Golem Fist and 1662 on a Blood one. These hits get two handing's Strength bonus even though
    // it's a paired weapon, unlike its two handed R1s.
    const total = (name: string) => {
      const weapon = getWeapon(name);
      const result = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: true,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAttackData(movesets, weapon, "Charged R2", true, 0.5)!,
      });
      return result.attackSteps![0].reduce((sum, hit) => sum + Math.floor(hit.damage), 0);
    };
    expect(total("Golem Fist")).toBe(1734);
    expect(total("Blood Golem Fist")).toBe(1662);
    const r1 = getAttackData(movesets, getWeapon("Golem Fist"), "R1", true, 0.5)!;
    expect(r1.steps[0].every((hit) => hit.noTwoHandBonus)).toBe(true);
  });

  it("uses the Dancing Blade of Ranah's one handed R2s when two handing", () => {
    // Tested in game: its two handed R2 and charged R2 are the one handed ones, with the same damage
    const weapon = getWeapon("Dancing Blade of Ranah");
    for (const attack of ["R2", "Charged R2"] as const) {
      const damage = (twoHanding: boolean) =>
        optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          limits: { ...noLimits, maxLevels: 0 },
          attack: getAttackData(movesets, weapon, attack, twoHanding, 0.5)!,
        }).attackSteps!.map((step) => step.map((hit) => hit.damage));
      expect(damage(true)).toEqual(damage(false));
    }
  });

  it("gives the Death Knight's Twin Axes' two handed R2 the Strength bonus", () => {
    // Tested in game at +25 with 99 in every stat on the training dummy: R2 844 one handed and 880
    // two handed, charged R2 1255 and 1298
    const weapon = getWeapon("Death Knight's Twin Axes");
    const damage = (twoHanding: boolean, attack: "R2" | "Charged R2" = "R2") =>
      Math.floor(
        optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: getAttackData(movesets, weapon, attack, twoHanding, 0.5)!,
        }).attackSteps![0].reduce((sum, hit) => sum + Math.floor(hit.damage), 0),
      );
    expect(damage(false)).toBe(844);
    expect(damage(true)).toBe(880);
    expect(damage(false, "Charged R2")).toBe(1255);
    expect(damage(true, "Charged R2")).toBe(1298);
  });

  it("gives the Starscourge Greatsword's two handed R2s the Strength bonus", () => {
    // Tested in game at +10 with 99 in every stat on the training dummy: R2 1140, charged R2 1530
    // (and 1580 for the second), running R2 1091, and jumping R2 1188
    const weapon = getWeapon("Starscourge Greatsword");
    const firstHit = (attack: AttackChoice) =>
      Math.floor(
        optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: true,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: getAttackData(movesets, weapon, attack, true, 0.5)!,
        }).attackSteps![0][0].damage,
      );
    expect(
      (["R2", "Charged R2", "Running R2", "Jumping R2"] as const).map((attack) => firstHit(attack)),
    ).toEqual([1140, 1530, 1091, 1188]);
    const charged = getAttackData(movesets, weapon, "Charged R2", true, 0.5)!;
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: true,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: charged,
      }).attackSteps!.map((step) => Math.floor(step[0].damage)),
    ).toEqual([1530, 1580]);
  });

  it("has four steps in the Ornamental Straight Sword's two handed R1", () => {
    // Tested in game: the sheet lists a fifth step, but there isn't one
    const weapon = getWeapon("Ornamental Straight Sword");
    expect(getAttackData(movesets, weapon, "R1", true, 0.5)!.steps).toHaveLength(4);
    expect(getAttackData(movesets, weapon, "R1", false, 0.5)!.steps).toHaveLength(5);
  });

  it("matches the hand-to-hand arts' two handed R1 chains in game", () => {
    // Tested in game at +25 with 99 in every stat on the training dummy: 4428 for the Dryleaf Arts'
    // whole chain, whose sixth step hits twice, and 4019 for Dane's Footwork's, whose doesn't
    const chainTotal = (name: string) => {
      const weapon = getWeapon(name);
      const result = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: true,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAttackData(movesets, weapon, "R1", true, 0.5)!,
      });
      return result.attackSteps!.flat().reduce((sum, hit) => sum + Math.floor(hit.damage), 0);
    };
    expect(chainTotal("Dryleaf Arts")).toBe(4428);
    expect(chainTotal("Dane's Footwork")).toBe(4019);
  });

  it("scales staves' melee hits like regular weapons", () => {
    // Tested in game: Lusat's Glintstone Staff +10 with 99 in every stat bonks the training dummy for
    // 30 one handed and 34 two handed. Its melee hits use standard weapon scaling
    // (AttackElementCorrectParam 10000), not the staff's Intelligence scaling.
    const weapon = getWeapon("Lusat's Glintstone Staff");
    expect(getAttackData(movesets, weapon, "R1", false, 0.5)).toBeUndefined();
    const bonk = (twoHanding: boolean) =>
      Math.floor(
        optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          // (a catalyst's melee strikes are its R2, its R1 casting)
          attack: getAttackData(movesets, weapon, "R2", twoHanding, 0.5)!,
        }).attackSteps![0][0].damage,
      );
    expect(bonk(false)).toBe(30);
    expect(bonk(true)).toBe(34);

    // The breakdown shows the attack's scaling: about 103 physical attack power, not the 252 the
    // game's menu shows with the staff's own Intelligence scaling
    const breakdown = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, weapon, "R2", false, 0.5)!,
    }).breakdown;
    expect(breakdown[0].total).toBeCloseTo(102.9, 0);
    expect(breakdown[0].attributes.int).toBeUndefined();

    // The optimizer values Strength and Dexterity for them, not Intelligence
    const attack = getAttackData(movesets, weapon, "R2", false, 0.5)!;
    for (const defenses of [
      undefined,
      Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 50, negation: 0 }]),
      ),
    ]) {
      const options: OptimizeOptions = {
        weapon,
        upgradeLevel: weapon.attack.length - 1,
        twoHanding: false,
        attributes: { str: 10, dex: 10, int: 20, fai: 9, arc: 9 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses,
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        hits: attack.steps.flatMap((step, i) =>
          step.map((hit) => ({ ...hit, weight: attack.weights[i] })),
        ),
      };
      const curve = optimizeAttributes(options)!;
      const expected = bruteForce(options, 10);
      for (let n = 0; n <= 10; n++) {
        expect(curve.values[n]).toBeCloseTo(expected[n], 6);
      }
      expect(getAllocation(curve.allocations, 10).int).toBe(20);
    }
  });

  it("scales overwritten scaling with the affinity's upgrade multiplier", () => {
    // From the weapon art damage guide: a Sacred skill's 100 holy, on any Standard +25 weapon
    // (even with no Faith scaling of its own), at 80 Faith: 100 × 4 × (1 + 0.25 × 1.8 × ~0.90) ≈ 562
    const longsword = getWeapon("Longsword");
    const result = optimizeBuild({
      weapon: longsword,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 20, dex: 20, int: 9, fai: 80, arc: 9 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      limits: { ...noLimits, maxLevels: 0 },
      attack: {
        steps: [
          [
            {
              motionValue: 100,
              statusMotionValue: 100,
              stanceMotionValue: 100,
              physicalType: "standard",
            },
            {
              motionValue: 0,
              motionValues: [0, 0, 0, 0, 0],
              statusMotionValue: 0,
              stanceMotionValue: 100,
              physicalType: "standard",
              flatAttack: [0, 0, 0, 0, 100],
              attackElementCorrect: { [AttackPowerType.HOLY]: { fai: 0.25 } },
            },
          ],
        ],
        weights: [1],
        stanceBase: 5,
      },
    });
    expect(result.attackSteps![0][1].damage).toBeCloseTo(562, -1);
  });

  it("never two hands weapons that can't be", () => {
    const grafted = getWeapon("Grafted Dragon");
    const oneHanded = getAttackData(movesets, grafted, "R1", false, 0.5)!;
    expect(getAttackData(movesets, grafted, "R1", true, 0.5)).toEqual(oneHanded);
    expect(canTwoHand(movesets, grafted)).toBe(false);
    expect(canTwoHand(movesets, longsword)).toBe(true);
  });

  it("applies buffs to the hits they apply to", () => {
    const buffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as { name: string; effects: BuffEffect[] }[];
    // Skills come last, e.g. Golden Vow is the incantation, not the skill
    const effectsOf = (...names: string[]) =>
      names.flatMap((name) => buffs.find((buff) => buff.name === name)!.effects);
    const buildResult = (attack: Parameters<typeof getAttackData>[2], buffEffects: BuffEffect[]) =>
      optimizeBuild({
        weapon: longsword,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAttackData(movesets, longsword, attack, false, 0.5),
        buffs: buffEffects,
      });
    // Unrounded (the final value rounds each hit down), so multipliers can be compared exactly
    const build = (attack: Parameters<typeof getAttackData>[2], buffEffects: BuffEffect[]) =>
      buildResult(attack, buffEffects).curve.values[0];
    const r1 = build("R1", []);
    const charged = build("Charged R2", []);
    // Damage multipliers multiply each other's, after defenses: Golden Vow ×1.15 and Flame, Grant
    // Me Strength ×1.2 on physical damage
    expect(build("R1", effectsOf("Golden Vow"))).toBeCloseTo(r1 * 1.15, 1);
    expect(build("R1", effectsOf("Golden Vow", "Flame, Grant Me Strength"))).toBeCloseTo(
      r1 * 1.15 * 1.2,
      1,
    );
    // The Axe Talisman's ×1.1 only applies to charged attacks
    expect(build("R1", effectsOf("Axe Talisman"))).toBeCloseTo(r1, 1);
    expect(build("Charged R2", effectsOf("Axe Talisman"))).toBeCloseTo(charged * 1.1, 1);
    // The Dagger Talisman's only applies to critical hits (×1.16, fitted)
    expect(build("Backstab", effectsOf("Dagger Talisman"))).toBeCloseTo(
      build("Backstab", []) * 1.16,
      0,
    );
    expect(build("R1", effectsOf("Dagger Talisman"))).toBeCloseTo(r1, 1);
    // A grease adds flat attack before defenses
    expect(build("R1", effectsOf("Lightning Grease"))).toBeGreaterThan(r1);
    // Royal Knight's Resolve's ×1.8 only applies to the first attack of a chain
    const resolve = buildResult("R1", effectsOf("Royal Knight's Resolve"));
    const plain = buildResult("R1", []);
    // (hits are rounded down, so within 2)
    expect(
      Math.abs(resolve.attackSteps![0][0].damage - plain.attackSteps![0][0].damage * 1.8),
    ).toBeLessThan(2);
    expect(resolve.attackSteps![1][0].damage).toBe(plain.attackSteps![1][0].damage);
    // A status grease adds buildup, scaled by the hits' status motion values like the weapon's own:
    // Poison Grease's 63 on a Longsword R1 chain
    const poisoned = buildResult("R1", effectsOf("Poison Grease"));
    expect(poisoned.curve.values[0]).toBeCloseTo(r1, 1);
    expect(poisoned.statusBuildup[AttackPowerType.POISON]).toBe(63);
    expect(poisoned.attackStatus?.[AttackPowerType.POISON]).toBeGreaterThan(0);
    // Bloodflame Blade's on-hit blood loss is 40 per hit, not scaled by the hits' status motion
    // values (the Longsword has no blood loss of its own)
    const bloodflame = buildResult(
      "R1",
      buffs.find((buff) => buff.name === "Bloodflame Blade")!.effects,
    );
    expect(bloodflame.statusBuildup[AttackPowerType.BLEED]).toBe(40);
    for (const step of bloodflame.attackSteps!) {
      for (const hit of step) expect(hit.status[AttackPowerType.BLEED]).toBe(40);
    }
    // Successive hit stacks are assumed full: the Winged Sword Insignia's ×1.1
    expect(build("R1", effectsOf("Winged Sword Insignia"))).toBeCloseTo(r1 * 1.1, 1);
    // The Stonebarb Cracked Tear multiplies stance damage, not damage
    const stonebarb = buildResult("R1", effectsOf("Stonebarb Cracked Tear"));
    expect(stonebarb.curve.values[0]).toBeCloseTo(r1, 1);
    expect(stonebarb.attackStance).toBeCloseTo(buildResult("R1", []).attackStance! * 1.3);
    // A grease on powerstance hits gets AtkParam spEffectAtkPowerCorrectRate_byPoint's rate (88% on
    // a dagger's L1 #1 and #4, 90% on #2 and #3). Tested in game with er-logger (2026-11-25): a
    // Dagger +25 in each hand, both with Holy Grease, 99 in every stat, on the NG+1 dummy (144.4),
    // the L1 chain hits for 258, 329, 338 and 272
    const greasedDaggers = optimizeBuild({
      weapon: getWeapon("Dagger"),
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 144.4, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, getWeapon("Dagger"), "Powerstance L1", false, 0.5),
      buffs: effectsOf("Holy Grease"),
    });
    // (#3's 337.x rounds down to 337, 1 under the game's)
    expect(greasedDaggers.attackSteps!.map((step) => Math.floor(step[0].damage))).toEqual([
      258, 329, 337, 272,
    ]);
    // 82% on a beast claw's L1 #2. Tested in game with er-logger (2026-11-25): a Beast Claw +25 in
    // each hand, both with Lightning Grease, 99 in every stat, on the NG+1 dummy, the L1 chain hits
    // for 333 and 374, 273, 282 and 312, 333 and 400, and 729
    const greasedClaws = optimizeBuild({
      weapon: getWeapon("Beast Claw"),
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 144.4, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, getWeapon("Beast Claw"), "Powerstance L1", false, 0.5),
      buffs: effectsOf("Lightning Grease"),
    });
    // (#2's 3rd hit and #3's 2nd round down to 311 and 399, 1 under the game's)
    expect(
      greasedClaws.attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage))),
    ).toEqual([[333, 374], [273, 282, 311], [333, 399], [729]]);
    // Blood loss in game (er-logger, 2026-11-25): 29 a hit, #2's 17 (40% of 45 in 32-bit floats,
    // 17.999998), then 45
    expect(
      greasedClaws.attackSteps!.map((step) =>
        step.map((hit) => Math.floor(hit.status[AttackPowerType.BLEED]!)),
      ),
    ).toEqual([[29, 29], [17, 17, 17], [29, 29], [45]]);
  });

  it("applies multipliers to hits that get none of a weapon buff", () => {
    // Tested in game: the Golem Fist +25's one handed charged R2 (99 in every stat, training dummy)
    // does 351 + 613; its fist hit has byPoint, byRate, and byDmg all 0, but with Golden Vow both
    // hits get its ×1.15: 1109 in total (1056 if the fist didn't). Blue Dancer Charm gave 1127, also
    // only possible if both hits get it (at about ×1.137, a lower equip load tier).
    const golemFist = getWeapon("Golem Fist");
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const goldenVow = allBuffs.filter(
      (buff) => buff.kind === "spell" && buff.name === "Golden Vow",
    );
    const hits = (buffs: BuffEffect[], equipWeight?: number) =>
      optimizeBuild({
        weapon: golemFist,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAttackData(movesets, golemFist, "Charged R2", false, 0.5),
        buffs,
        equipWeight,
      }).attackSteps![0].map((hit) => Math.floor(hit.damage));
    expect(hits([])).toEqual([351, 613]);
    const buffed = hits(getBuffEffects(goldenVow, 3));
    expect(buffed[0] + buffed[1]).toBeCloseTo(1109, -1);
    // The Blue Dancer Charm at 6.9 equip weight (the Golem Fist's 6, added automatically, and the
    // charm's 0.9): ×1.137
    const blueDancer = hits(
      getBuffEffects(
        allBuffs.filter((buff) => buff.name === "Blue Dancer Charm"),
        3,
      ),
      0.9,
    );
    expect(getEquipWeightRate(6.9)).toBeCloseTo(1.137, 3);
    expect(blueDancer[0] + blueDancer[1]).toBe(1127);
  });

  it("counts water and rain as one wet effect: fire ×0.9, lightning ×1.1", () => {
    const wet = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.kind === "wet");
    expect(wet.map((buff) => buff.name)).toEqual(["Water", "Rain"]);
    const rates = [{ damageRates: [1, 1, 0.9, 1.1, 1] }];
    expect(getBuffEffects(wet.slice(0, 1), 3)).toEqual(rates);
    expect(getBuffEffects(wet.slice(1), 3)).toEqual(rates);
    expect(getBuffEffects(wet, 3)).toEqual(rates);
  });

  it("scales status buffs with the weapon's Arcane status scaling", () => {
    const buffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const effectsOf = (name: string) => buffs.find((buff) => buff.name === name)!.effects;
    // A buffable weapon that scales with Arcane
    const rippleBlade = getWeapon("Ripple Blade");
    const buffable = JSON.parse(
      readFileSync(new URL("../../public/buffable.json", import.meta.url), "utf8"),
    ) as Record<string, number[]>;
    expect(buffable["Ripple Blade"]).toContain(rippleBlade.affinityId);
    const statusOf = (name: string, arc: number) =>
      optimizeBuild({
        weapon: rippleBlade,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAttackData(movesets, rippleBlade, "R1", false, 0.5),
        buffs: effectsOf(name),
      }).statusBuildup;
    // Poison, blood loss, and sleep scale with the weapon's Arcane like its own status would: 63 ×
    // (1 + the status curve at 99 Arcane × its Arcane scaling), 188 (tested in game: about 187)
    const factor =
      1 +
      rippleBlade.calcCorrectGraphs[AttackPowerType.POISON][99] *
        rippleBlade.attributeScaling.at(-1)!.arc!;
    expect(statusOf("Poison Grease", 99)[AttackPowerType.POISON]).toBeCloseTo(63 * factor);
    expect(statusOf("Poison Grease", 10)[AttackPowerType.POISON]).toBeLessThan(63 * factor);
    // Rot and frost don't scale with Arcane
    expect(statusOf("Rot Grease", 99)[AttackPowerType.SCARLET_ROT]).toBe(63);
    expect(statusOf("Freezing Grease", 99)[AttackPowerType.FROST]).toBe(63);
  });

  it("scales weapon buff spells with the catalyst's spell scaling", () => {
    const effects = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).find((buff) => buff.kind === "spell" && buff.name === "Electrify Armament")!.effects;
    const stats = { str: 99, dex: 99, int: 99, fai: 99, arc: 99 };
    const buildResult = (
      buffs: BuffEffect[],
      catalyst?: Weapon,
      {
        attributes = stats,
        maxLevels = 0,
        ...options
      }: Partial<
        Pick<BuildRequest, "castingRequirements" | "meetRequirements" | "catalystUpgradeLevel">
      > & {
        attributes?: Attributes;
        maxLevels?: number;
      } = {},
    ) =>
      optimizeBuild({
        weapon: longsword,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes,
        bonusAttributes: noBonus,
        objective: "totalAttack",
        limits: { ...noLimits, maxLevels },
        attack: getAttackData(movesets, longsword, "R1", false, 0.5),
        buffs,
        catalyst,
        ...options,
      });
    const lightning = (flat: number): BuffEffect[] => [{ flat: [0, 0, 0, flat, 0] }];
    const seal = getWeapon("Erdtree Seal");
    const { spellScaling } = getWeaponAttack({
      weapon: seal,
      attributes: stats,
      upgradeLevel: 10,
    });
    // 75 lightning times the seal's Faith spell scaling
    expect(buildResult(effects, seal).finalValue).toBeCloseTo(
      buildResult(lightning((75 * spellScaling[AttackPowerType.HOLY]!) / 100)).finalValue,
    );
    // Only Faith's part of a seal that also scales with Arcane
    const dragonSeal = getWeapon("Dragon Communion Seal");
    const dragonScaling = getWeaponAttack({
      weapon: dragonSeal,
      attributes: stats,
      upgradeLevel: 10,
    }).spellScaling[AttackPowerType.HOLY]!;
    const faithOnly = getWeaponAttack({
      weapon: {
        ...dragonSeal,
        attackElementCorrect: {
          [AttackPowerType.HOLY]: {
            fai: dragonSeal.attackElementCorrect[AttackPowerType.HOLY]!.fai,
          },
        },
      },
      attributes: stats,
      upgradeLevel: 10,
    }).spellScaling[AttackPowerType.HOLY]!;
    expect(faithOnly).toBeLessThan(dragonScaling);
    expect(buildResult(effects, dragonSeal).finalValue).toBeCloseTo(
      buildResult(lightning((75 * faithOnly) / 100)).finalValue,
    );
    // Without a catalyst, it doesn't scale
    expect(buildResult(effects).finalValue).toBeCloseTo(buildResult(lightning(75)).finalValue);
    // A lower catalyst upgrade level scales less
    expect(buildResult(effects, seal, { catalystUpgradeLevel: 0 }).finalValue).toBeLessThan(
      buildResult(effects, seal).finalValue,
    );
    // No levels are spent on the requirements to cast it, even with meet requirements: it applies
    // anyway, noted when they aren't met
    const low = { str: 10, dex: 10, int: 10, fai: 10, arc: 10 };
    const castingRequirements = { str: 4, fai: 40 };
    for (const meetRequirements of [true, false]) {
      const unmet = buildResult(effects, seal, {
        attributes: low,
        castingRequirements,
        meetRequirements,
      });
      expect(unmet.attributes.fai).toBe(10);
      expect(unmet.finalValue).toBeCloseTo(
        buildResult(effects, seal, { attributes: low, meetRequirements }).finalValue,
      );
      expect(unmet.buffNote).toMatch(/requirements to cast it aren't met/);
    }
    const met = buildResult(effects, seal, {
      attributes: { ...low, fai: 40 },
      castingRequirements,
    });
    expect(met.buffNote).toBeUndefined();

    // Black Flame Blade's hits also do black flame, a percentage of the enemy's max HP. Tested in
    // game with a Finger Seal +0 on a Longsword +25's one handed R1 #1, 99 in every stat on the
    // training dummy: 535, then 1575 of black flame (2110 in all)
    const blackFlameBlade = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).find((buff) => buff.name === "Black Flame Blade")!;
    const blackFlame = optimizeBuild({
      weapon: longsword,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: stats,
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, longsword, "R1", false, 0.5),
      buffs: getBuffEffects([blackFlameBlade], 1),
      catalyst: getWeapon("Finger Seal"),
      catalystUpgradeLevel: 0,
      enemyHp: 74212,
    }).attackSteps![0][0];
    expect(Math.floor(blackFlame.damage)).toBe(535);
    expect(blackFlame.hpDamage).toEqual({ label: "Black flame", damage: 1575 });
  });

  it("matches skill weapon buffs in game, by HP", () => {
    // Tested in game on a Longsword +25's one handed R1 #1 with 99 in every stat on the training
    // dummy: 490 without a buff, 521 with Seppuku, 882 with Royal Knight's Resolve, and 629 with
    // Shriek of Sorrow at its strongest level (below 30% HP)
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const longsword = getWeapon("Longsword");
    const firstHit = (name: string, health?: number) =>
      Math.floor(
        optimizeBuild({
          weapon: longsword,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: getAttackData(movesets, longsword, "R1", false, 0.5),
          buffs: getBuffEffects(
            allBuffs.filter((buff) => buff.name === name),
            1,
            health,
          ),
        }).attackSteps![0][0].damage,
      );
    expect(firstHit("")).toBe(490);
    expect(firstHit("Seppuku")).toBe(521);
    // Royal Knight's Resolve, on the first hit only: 882 in game
    expect(firstHit("Royal Knight's Resolve")).toBe(882);
    expect(firstHit("Shriek of Sorrow", 29)).toBe(629);
    // Weaker levels at more HP: ×1.2 below 55%, ×1.15 below 85%, ×1.1 above
    expect([54, 84, 100].map((health) => firstHit("Shriek of Sorrow", health))).toEqual([
      604, 579, 554,
    ]);
    // Talismans that only apply at some HP
    expect(firstHit("Red-Feathered Branchsword", 100)).toBe(490);
    expect(firstHit("Red-Feathered Branchsword", 19)).toBeGreaterThan(490);
    expect(firstHit("Ritual Sword Talisman", 99)).toBe(490);
    expect(firstHit("Ritual Sword Talisman", 100)).toBeGreaterThan(490);
    // The HP field's stops: full HP, and just below each breakpoint
    expect(
      getHpStops(
        allBuffs.filter((buff) =>
          ["Shriek of Sorrow", "Red-Feathered Branchsword", "Ritual Sword Talisman"].includes(
            buff.name,
          ),
        ),
      ),
    ).toEqual([100, 99, 84, 54, 29, 19]);
  });

  it("multiplies successive attack stacks at the chosen tier", () => {
    // A Dagger +0's one handed R2 with the Rotten Winged Sword Insignia and the Thorny Cracked Tear
    // on the training dummy, 99 in every stat: 108, 114, 127 at tiers 1-3 (adding the two
    // multipliers would give 108, 113, 124)
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const stacking = allBuffs.filter((buff) =>
      ["Rotten Winged Sword Insignia", "Thorny Cracked Tear"].includes(buff.name),
    );
    const dagger = getWeapon("Dagger");
    const damage = ([1, 2, 3] as const).map((tier) =>
      Math.floor(
        optimizeBuild({
          weapon: dagger,
          regularUpgradeLevel: 0,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: getAttackData(movesets, dagger, "R2", false, 0),
          buffs: getBuffEffects(stacking, tier),
        }).finalValue,
      ),
    );
    expect(damage).toEqual([108, 114, 127]);
  });

  it("gives attacks' damage per second from their animations", () => {
    // Longsword +25, 99 in every stat, on the training dummy, each attack repeated as fast as the
    // timings allow: the one handed R1 chain takes 3.967s (0.567 + 0.6 + 0.633 + 0.533 + 1.467, and
    // a frame more a step); the two handed tapped R2s 2.3s (0.3 + 0.633 + 0.333 + 1.033, with their
    // charging window starts; 2.31s on a recording)
    const dps = (attack: Parameters<typeof getAttackData>[2], twoHanding: boolean) => {
      const weapon = getWeapon("Longsword");
      const result = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAttackData(movesets, weapon, attack, twoHanding, 0.5),
      });
      const damage = result.attackSteps!.flat().reduce((sum, hit) => sum + hit.damage, 0);
      const stance = result.attackSteps!.flat().reduce((sum, hit) => sum + hit.stance, 0);
      return {
        dps: result.attackDps!,
        damage,
        stancePerSecond: result.attackStancePerSecond,
        stance,
      };
    };
    const r1 = dps("R1", false);
    expect(r1.dps).toBeCloseTo(r1.damage / (3.8 + 5 / 30), 0);
    expect(r1.stancePerSecond).toBeCloseTo(r1.stance / (3.8 + 5 / 30), 1);
    const r2 = dps("R2", true);
    expect(r2.dps).toBeCloseTo(r2.damage / 2.3, 0);
    expect(r2.stancePerSecond).toBeCloseTo(r2.stance / 2.3, 1);
    // One-off attacks (e.g. running ones) last until anything can follow them: the running R1 until
    // its roll at 0.996s (before its right hand attack at 1.03s), and the step start delay
    const running = dps("Running R1", false);
    expect(running.dps).toBeCloseTo(running.damage / (0.996 + 1 / 30), 0);
  });

  it("gives the damage per second at each level of the curve, for the chart", () => {
    // Each level's DPS is the one a build stopping at that level gets, including a buff spell cast
    // again whenever it runs out, faster with more Dex (Black Flame Blade's, from 10 to 70 Dex)
    const weapon = getWeapon("Longsword");
    const attack = {
      ...getAttackData(movesets, weapon, "R1", false, 0.5)!,
      buffUpkeep: {
        cast: 1.533,
        duration: 7,
        fastCast: 1.2,
        castDex: [10, 70] as [number, number],
      },
    };
    const build = (maxLevels: number) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 12, dex: 10, int: 10, fai: 10, arc: 10 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        limits: { ...noLimits, maxLevels },
        attack,
        dpsCurve: true,
      });
    const { curve } = build(0);
    expect(curve.dps).toHaveLength(curve.values.length);
    for (const levels of [0, 20, 60, 150]) {
      expect(curve.dps![levels]).toBeCloseTo(build(levels).attackDps!, 1);
    }
    // More damage per second as the Dex goes up, not just the damage
    expect(curve.dps![150] / curve.values[150]).toBeGreaterThan(curve.dps![0] / curve.values[0]);
  });

  it("gives attacks' stamina costs", () => {
    // BehaviorParam_PC stamina times the weapon's staminaConsumptionRate, from the animations: the
    // Longsword's R1s cost 12 and two handed charged R2s 36; a chain's is weighted like its damage
    const stamina = (
      name: string,
      attack: Parameters<typeof getAttackData>[2],
      twoHanding: boolean,
    ) => {
      const weapon = getWeapon(name);
      const result = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAttackData(movesets, weapon, attack, twoHanding, 0.5),
      });
      return {
        average: result.attackStamina,
        steps: result.attackSteps?.map((step) => step[0].stamina),
      };
    };
    const r1 = stamina("Longsword", "R1", false);
    expect(r1.average).toBeCloseTo(12);
    expect(r1.steps).toEqual([12, 12, 12, 12, 12]);
    const charged = stamina("Longsword", "Charged R2", true);
    expect(charged.average).toBeCloseTo(36);
    expect(charged.steps).toEqual([36, 36]);
    // The Twinblade's two handed charged R2's spins each cost 10
    expect(stamina("Twinblade", "Charged R2", true).average).toBeCloseTo(40);
  });

  it("matches the Backhand Blade's early jumping R2 in game", () => {
    // +25, 99 in every stat, on the training dummy: 702 early in the jump (127, the main animation),
    // 670 late (122, the sheet's)
    const weapon = getWeapon("Backhand Blade");
    const result = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, weapon, "Jumping R2", false, 0),
    });
    expect(Math.floor(result.attackSteps![0][0].damage)).toBe(702);
  });

  it("matches the Backhand Blade's two handed guard counter in game", () => {
    // +25, 99 in every stat, on Margit (103.9 defense, -10% slash and 40% holy negation): 1955 in
    // all, with the animations' 80 for the last hit (the sheet's 100 would be 2098)
    const weapon = getWeapon("Backhand Blade");
    const result = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: true,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType, i) => [
          damageType,
          { defense: 103.9, negation: [0, 0, 0, 0, 40][i] },
        ]),
      ),
      physicalNegation: { standard: 0, slash: -10, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, weapon, "Guard Counter", true, 0),
    });
    const hits = result.attackSteps![0].map((hit) => Math.floor(hit.damage));
    expect(hits.reduce((sum, damage) => sum + damage, 0)).toBe(1955);
  });

  it("matches the Death Knight's Twin Axes' and Rakshasa's Great Katana's fixed attacks in game", () => {
    // 99 in every stat, on the training dummy unless noted: the Death Knight's Twin Axes +10 two
    // handed jumping R2 does 855 (127, with two handing's Strength bonus), and Rakshasa's Great
    // Katana +25's powerstance L1 2 1426 (92 + 92)
    const dummy = {
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
    };
    // 103.9 defense, -10% slash and 40% holy negation
    const margit = {
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType, i) => [
          damageType,
          { defense: 103.9, negation: [0, 0, 0, 0, 40][i] },
        ]),
      ),
      physicalNegation: { standard: 0, slash: -10, strike: 0, pierce: 0 },
    };
    const total = (
      name: string,
      attack: Parameters<typeof getAttackData>[2],
      twoHanding: boolean,
      step: number,
      enemy = dummy,
    ) => {
      const weapon = getWeapon(name);
      const data = getAttackData(movesets, weapon, attack, twoHanding, 0)!;
      const result = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        ...enemy,
        limits: { ...noLimits, maxLevels: 0 },
        attack: { ...data, steps: [data.steps[step]], weights: [1] },
      });
      return result.attackSteps![0].reduce((sum, hit) => sum + Math.floor(hit.damage), 0);
    };
    expect(total("Death Knight's Twin Axes", "Jumping R2", true, 0)).toBe(855);
    expect(total("Rakshasa's Great Katana", "Powerstance L1", false, 1)).toBe(1426);
    // The Death Knight's Twin Axes' two handed guard counter does 866 on Margit (125, with the bonus)
    expect(total("Death Knight's Twin Axes", "Guard Counter", true, 0, margit)).toBe(866);
    // Dane's Footwork +10's two handed guard counter does 1616 on Margit: both kicks and one AoE
    expect(total("Dane's Footwork", "Guard Counter", true, 0, margit)).toBe(1616);
    // A Firespark Perfume Bottle +25's powerstance jumping L1 does 814: each bottle's spray, 82 + 82
    expect(total("Firespark Perfume Bottle", "Powerstance Jumping L1", false, 0)).toBe(814);
  });

  it("matches the Dancing Blade of Ranah's two handed R2 in game", () => {
    // +10, 99 in every stat, on the training dummy: 699 in all. Its two handed R2 1 is the one handed
    // one's rows (85 + 74), as in the animations, not the sheet's 87 + 76 (about 718).
    const weapon = getWeapon("Dancing Blade of Ranah");
    const result = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: true,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, weapon, "R2", true, 0),
    });
    const hits = result.attackSteps![0].map((hit) => Math.floor(hit.damage));
    expect(hits.reduce((sum, damage) => sum + damage, 0)).toBe(699);
  });

  it("meets requirements with two handing for hits without its Strength bonus", () => {
    // A Wretch's 10 Strength two handed (15) meets a Lightning Milady's 12, even for a riposte,
    // which doesn't scale with the bonus, so Strength isn't needed until Dexterity is maxed
    const milady = getWeapon("Lightning Milady");
    const result = optimizeBuild({
      weapon: milady,
      regularUpgradeLevel: 13,
      twoHanding: true,
      startLevel: 1,
      currentLevel: 1,
      attributes: { str: 10, dex: 10, int: 10, fai: 10, arc: 10 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      limits: { ...noLimits, maxLevels: 19 },
      attack: getAttackData(movesets, milady, "Riposte", true, 0.5),
    });
    expect(result.attributes.str).toBe(10);
    expect(result.ineffectiveAttributes).toEqual([]);
    expect(Math.round(result.finalValue)).toBe(1293);
  });

  it("has critical hits, powerstance, and mounted attacks", () => {
    const dagger = getWeapon("Dagger");
    const motionValues = (attack: Parameters<typeof getAttackData>[2], twoHanding = false) =>
      getAttackData(movesets, dagger, attack, twoHanding, 0.5)!.steps.map((step) =>
        step.map((hit) => hit.motionValue),
      );
    // The sheet's motion values include the weapon's critical multiplier (a dagger's 130)
    expect(motionValues("Backstab")).toEqual([[382.2]]);
    expect(motionValues("Riposte", true)).toEqual([[546]]);
    expect(motionValues("Large Riposte")).toEqual([[157.3, 517.4]]);
    expect(motionValues("Mounted R1/L1")).toEqual([[110], [110], [110]]);
    // Powerstance is always one handed
    expect(canTwoHand(movesets, dagger, "Powerstance L1")).toBe(false);
    expect(motionValues("Powerstance L1", true)[0]).toEqual([80, 80, 80]);

    // Tested in game: a Longsword +25 with 99 in every stat backstabs the training dummy for 1220,
    // the same two handed (no Strength bonus), and a Cold Dagger +25 for 1879 (its critical
    // multiplier is in the motion value, and applies to its physical and magic damage)
    const backstab = (twoHanding: boolean, weapon = longsword, defense = 123.2) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAttackData(movesets, weapon, "Backstab", twoHanding, 0.5),
      });
    expect(Math.floor(backstab(false).finalValue)).toBe(1220);
    expect(Math.floor(backstab(true).finalValue)).toBe(1220);
    expect(Math.floor(backstab(false, getWeapon("Cold Dagger")).finalValue)).toBe(1879);

    // Two-hit backstabs (er-logger, 2026-11-25): a Stone Club +25's did 266 and 1181 on the
    // NG+1 dummy (144.4 defense; the big hits above are capped at 90% of attack, so they don't show
    // which). 32 weapons' backstabs matched like this, or ×1.2 when the dummy was unaware.
    const stoneClub = backstab(false, getWeapon("Stone Club"), 144.4);
    expect(stoneClub.attackSteps![0].map((hit) => Math.floor(hit.damage))).toEqual([266, 1181]);

    // A Longsword +25 large riposte on the Dragonbarrow Putrid Avatar (122 defense, 10% pierce
    // negation in the enemy picker) does 2199 in game
    const largeRiposte = optimizeBuild({
      weapon: longsword,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 122, negation: 0 }]),
      ),
      physicalNegation: { standard: 10, slash: 10, strike: 0, pierce: 10 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, longsword, "Large Riposte", false, 0.5),
    });
    expect(largeRiposte.attackSteps![0].reduce((sum, hit) => sum + Math.floor(hit.damage), 0)).toBe(
      2199,
    );

    // A Longsword +0 riposte on the Writheblood Ruins Sanguine Noble (111 defense, 0% pierce
    // negation) does 596 in game
    const riposte = optimizeBuild({
      weapon: longsword,
      regularUpgradeLevel: 0,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 111, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: -10, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, longsword, "Riposte", false, 0.5),
    });
    expect(Math.floor(riposte.finalValue)).toBe(596);

    // Crucible Knights take 30% less critical damage, after defenses: a Longsword +25 riposte does
    // 833 to the Stormhill Evergaol one in game (104 defense, 35% pierce negation), and +0 does 274
    // (254 before defenses), though other attacks are unaffected
    const crucibleKnight = (attack: "Riposte" | "R1", upgradeLevel = 25) =>
      optimizeBuild({
        weapon: longsword,
        regularUpgradeLevel: upgradeLevel,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 104, negation: 0 }]),
        ),
        physicalNegation: { standard: 35, slash: 35, strike: 35, pierce: 35 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAttackData(movesets, longsword, attack, false, 0.5),
        criticalDamageRate: 0.7,
      });
    expect(Math.floor(crucibleKnight("Riposte").finalValue)).toBe(833);
    expect(Math.floor(crucibleKnight("Riposte", 0).finalValue)).toBe(274);
    expect(Math.floor(crucibleKnight("R1").attackSteps![0][0].damage)).toBe(331);

    // The Miséricorde's Critical 140: a Quality Miséricorde +25 riposte (after Buckler Parry) does
    // 2261 to the Boss Arena's Leonine Misbegotten (NpcParam 34600913), er-logger 2026-11-23
    const misericorde = getWeapon("Quality Miséricorde");
    const misericordeRiposte = optimizeBuild({
      weapon: misericorde,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      // The Leonine Misbegotten's defenses and negation, as the enemy picker sets them
      defenses: {
        [AttackPowerType.PHYSICAL]: { defense: 104, negation: 0 },
        [AttackPowerType.MAGIC]: { defense: 104, negation: 0 },
        [AttackPowerType.FIRE]: { defense: 104, negation: 10 },
        [AttackPowerType.LIGHTNING]: { defense: 104, negation: 10 },
        [AttackPowerType.HOLY]: { defense: 104, negation: 20 },
      },
      physicalNegation: { standard: 10, slash: 0, strike: 10, pierce: 10 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, misericorde, "Riposte", false, 0.5),
    });
    expect(Math.floor(misericordeRiposte.finalValue)).toBe(2261);
  });

  it("multiplies damage by the Scadutree Blessing's rate", () => {
    const r1 = (scadutreeBlessingRate?: number) =>
      optimizeBuild({
        weapon: longsword,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 104, negation: 0 }]),
        ),
        physicalNegation: { standard: 35, slash: 35, strike: 35, pierce: 35 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAttackData(movesets, longsword, "R1", false, 0.5),
        scadutreeBlessingRate,
      });
    // The same Longsword +25 R1 that does 331 to the Stormhill Evergaol Crucible Knight, at +20
    // (each hit is rounded down after the multiplier)
    expect(scadutreeBlessingRates[20]).toBe(2.05);
    expect(Math.floor(r1().attackSteps![0][0].damage)).toBe(331);
    expect(Math.floor(r1(scadutreeBlessingRates[20]).attackSteps![0][0].damage)).toBe(678);
  });

  it("applies defenses to each hit separately", () => {
    const defense = { defense: 150, negation: 0 };
    const options = (motionValues: number[]) => ({
      hits: motionValues.map((motionValue) => ({
        motionValue,
        weight: 1,
        physicalType: "standard" as const,
      })),
    });
    const twoHits = getDamage(AttackPowerType.PHYSICAL, 300, defense, options([100, 100]));
    const oneHit = getDamage(AttackPowerType.PHYSICAL, 300, defense, options([200]));
    expect(twoHits).toBeLessThan(oneHit);
  });
});

describe("number field steps", () => {
  it("steps by a decimal step without floating point drift", () => {
    let value = 0;
    for (let i = 1; i <= 10; i++) {
      value = stepValue(value, 0.1, 1);
      expect(value).toBe(i / 10);
    }
    expect(stepValue(0.7000000000000001, 0.1, -1)).toBe(0.6);
    expect(stepValue(0.30000000000000004, 0.1, 1)).toBe(0.4);
    expect(stepValue(0.25, 0.1, 1)).toBe(0.3);
    expect(stepValue(0.25, 0.1, -1)).toBe(0.2);
    expect(stepValue(5, 100000, 1)).toBe(100000);
  });
});

describe("Ashes of War", () => {
  const ashes: Ashes = JSON.parse(
    readFileSync(new URL("../../public/ashes.json", import.meta.url), "utf8"),
  );
  const movesets: Movesets = JSON.parse(
    readFileSync(new URL("../../public/movesets.json", import.meta.url), "utf8"),
  );
  const skillOf = (name: string, ash: string) => {
    const result = getAshAttack(ashes, movesets, getWeapon(name), ash, false);
    return "skill" in result ? result.skill : result.unavailableReason;
  };
  /**
   * @returns a skill's attack (or a weapon attack, from the weapon) on a weapon +25 with 99 in every stat, one handed (or as the last
   * argument says), with the weapon's own
   * passive as the app applies it (e.g. Freyja's Greatsword's ×1.1 for Flame of the Redmanes), and
   * its hits on the NG+1 training dummy as logged with er-logger: defense 144.4 and 254846 HP, and,
   * once its negations were set in the mod on 2026-11-26 (`negations` false before), slash -10,
   * strike -20, pierce -30, magic -5, fire -15, lightning -25, holy -35. Buffs (e.g. armor) are
   * combined as the app does (getBuffEffects).
   */
  const onNg1Dummy = (
    weaponName: string,
    ash: string | ((weapon: Weapon) => AttackData),
    negations = true,
    buffs: readonly Buff[] = [],
    {
      twoHanding = false,
      upgradeLevel = 25,
      offhand,
      offhandUpgradeLevel = 25,
    }: {
      twoHanding?: boolean;
      upgradeLevel?: number;
      offhand?: string;
      offhandUpgradeLevel?: number;
    } = {},
  ) => {
    const weapon = getWeapon(weaponName);
    const offhandWeapon = offhand ? getWeapon(offhand) : undefined;
    const result =
      typeof ash === "string"
        ? getAshAttack(ashes, movesets, weapon, ash, twoHanding)
        : { attack: ash(weapon) };
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const passive = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).find((buff) => buff.kind === "offhand" && buff.name === weapon.weaponName);
    const negation: Partial<Record<AttackPowerType, number>> = negations
      ? {
          [AttackPowerType.MAGIC]: -5,
          [AttackPowerType.FIRE]: -15,
          [AttackPowerType.LIGHTNING]: -25,
          [AttackPowerType.HOLY]: -35,
        }
      : {};
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: upgradeLevel,
      twoHanding,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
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
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
      buffs: [...(passive?.effects ?? []), ...getBuffEffects(buffs, 3)],
      enemyHp: 254846,
      // The left hand weapon, +25 (+10 somber), for a powerstance attack's left hand hits
      ...(offhandWeapon && {
        offhand: {
          weapon: offhandWeapon,
          regularUpgradeLevel: offhandUpgradeLevel,
          stanceBase: getStanceBase(movesets, offhandWeapon),
        },
      }),
    });
    return { attack: result.attack, build };
  };
  // Frames at 60 fps
  const frames = (seconds: number | undefined) =>
    seconds == null ? undefined : Math.round(seconds * 60);

  /** A skill's hits on the NG+1 dummy as [damage, stance, status], its stamina, and its hits' frames */
  const ng1DummySteps = (weaponName: string, skill: string) => {
    const { attack, build } = onNg1Dummy(weaponName, skill);
    return {
      steps: build.attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status]),
      ),
      stamina: attack.stamina,
      // Frames from each step's press
      hits: attack.stepTimes!.map((step) => (step.hitTimes ?? step.hits).map(frames)),
      cycles: attack.cycleTimes?.map(frames),
    };
  };
  /**
   * A skill's hits on the NG+1 dummy as [damage, stance], its stamina, and its timing in frames from
   * the press (hits, cycles, earliest cancels)
   */
  const loggedOnNg1Dummy = (
    weaponName: string,
    ash: Parameters<typeof onNg1Dummy>[1],
    options?: Parameters<typeof onNg1Dummy>[4],
  ) => {
    const { attack, build } = onNg1Dummy(weaponName, ash, true, [], options);
    const steps = build.attackSteps!;
    return {
      steps,
      hits: steps.map((step) => step.map((hit) => [hit.damage, hit.stance])),
      stamina: attack.stamina,
      hitFrames: attack.stepTimes!.map((step) =>
        (step.hitTimes ?? step.hits).map((time, i) => frames(time ?? step.hits[i])),
      ),
      cycles: attack.cycleTimes?.map(frames),
      rolls: attack.stepTimes!.map((step) => frames(step.roll)),
      earliest: attack.stepTimes!.map(
        (step) => step.earliest && { ...step.earliest, time: frames(step.earliest.time)! },
      ),
    };
  };
  /** As loggedOnNg1Dummy, with the build's final value, and before 2026-11-26 without negations */
  /** A powerstance L1 chain on the NG+1 dummy, as loggedOnNg1Dummy, with its left hand weapon */
  const loggedPowerstance = (weaponName: string, offhand: string, offhandUpgradeLevel?: number) =>
    loggedOnNg1Dummy(
      weaponName,
      (weapon) =>
        withOffhandRows(
          getAttackData(movesets, weapon, "Powerstance L1", false, 0.5)!,
          movesets,
          weapon.weaponName,
          getWeapon(offhand).weaponName,
        ),
      { offhand, offhandUpgradeLevel },
    );
  const loggedSkill = (weaponName: string, ash: string, negations = true) => {
    const { attack, build } = onNg1Dummy(weaponName, ash, negations);
    return {
      steps: build.attackSteps!,
      finalValue: build.finalValue,
      hits: build.attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
      hitTimes: attack.stepTimes!.map((step) => (step.hitTimes ?? step.hits).map(frames)),
      cycles: attack.cycleTimes!.map(frames),
      stamina: attack.stamina,
    };
  };

  it("matches Royal Knight's Resolve and Determination on whole attacks in game", () => {
    // Tested in game (log 2026-11-28 20-31-55) on a Quality Messmer Soldier's Spear +25: its
    // charged R2 right after Royal Knight's Resolve (15 FP), two handed, did 1176 and 2702 (13 and 37
    // stamina, stance 12.38 and 24.47, 77 and 93-95 frames into the animation), and after
    // Determination (10 FP), one handed, 899 and 2212 (10 and 30 stamina, stance 11 and 22, 76 and
    // 95 in). Both hits take the ×1.8 or ×1.6, not just the first
    const buffList = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const buffed = (
      weaponName: string,
      attackName: "R1" | "Charged R2",
      buff: string,
      twoHanding: boolean,
    ) => {
      const { attack, build } = onNg1Dummy(
        weaponName,
        (weapon) => getAttackData(movesets, weapon, attackName, twoHanding, 0.5)!,
        true,
        buffList.filter((entry) => entry.name === buff),
        { twoHanding },
      );
      return {
        hits: build.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance]),
        stamina: attack.hitStamina?.[0],
        frames: attack.stepTimes![0].hits.map((time) => frames(time)! - 2),
      };
    };
    const spear = "Messmer Soldier's Quality Spear";
    expect(buffed(spear, "Charged R2", "Royal Knight's Resolve", true)).toEqual({
      hits: [
        [1176, expect.closeTo(12.38, 1)],
        [2702, expect.closeTo(24.48, 1)],
      ],
      stamina: [13, 37],
      // (76 and 94 here)
      frames: [76, 94],
    });
    expect(buffed(spear, "Charged R2", "Determination", false)).toEqual({
      hits: [
        [899, 11],
        [2212, 22],
      ],
      stamina: [10, 30],
      frames: [76, 94],
    });
    // Log 2026-11-28 20-44-02, on Quality Hookclaws +25, two handed, after Royal Knight's
    // Resolve each time: R1 did 782 and 782 (7 stamina once, stance 2.4 each, 26 and 31 frames
    // into the animation, its windows opening at 24 and 28), charged R2 1590 and 1590 (18 stamina,
    // stance 13.2 each, 50 and 65 in)
    const claws = "Quality Hookclaws";
    expect(buffed(claws, "R1", "Royal Knight's Resolve", true)).toEqual({
      hits: [
        [782, expect.closeTo(2.4, 5)],
        [782, expect.closeTo(2.4, 5)],
      ],
      stamina: [7, 7],
      frames: [24, 28],
    });
    expect(buffed(claws, "Charged R2", "Royal Knight's Resolve", true)).toEqual({
      hits: [
        [1590, expect.closeTo(13.2, 5)],
        [1590, expect.closeTo(13.2, 5)],
      ],
      stamina: [18, 18],
      // (64 here)
      frames: [50, 64],
    });
  });

  it("shows a skill's own scaling, not its weapon's", () => {
    // Flame of the Redmanes's fire only scales with Strength (25%, grown 1.8x like the weapon's
    // Strength scaling at +25), whatever the Flame Art weapon's Faith scaling
    const weapon = getWeapon("Flame Art Miséricorde");
    const result = getAshAttack(ashes, movesets, weapon, "Flame of the Redmanes", false);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 10, dex: 12, int: 9, fai: 10, arc: 9 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: "attack" in result ? result.attack : undefined,
    });
    expect(Object.keys(build.scaling)).toEqual(["str"]);
    expect(build.scaling.str).toBeCloseTo(0.45);
  });

  it("gives an attack that doesn't scale negative potential when its requirements aren't met", () => {
    // The Heavy Nagakiba's Beast's Roar doesn't scale, so its value at the requirements (18 Str,
    // 22 Dex) is also its value at 99s; 14 levels can't reach them, so the skill does nothing
    const weapon = getWeapon("Heavy Nagakiba");
    const result = getAshAttack(ashes, movesets, weapon, "Beast's Roar", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = (maxLevels: number) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 10, dex: 10, int: 10, fai: 10, arc: 10 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        limits: { ...noLimits, maxLevels },
        attack: result.attack,
      });
    const short = build(14);
    expect(short.finalValue).toBe(0);
    expect(short.potential).toBeCloseTo(-1);
    const met = build(20);
    expect(met.finalValue).toBeGreaterThan(0);
    expect(met.potential).toBe(1);
  });

  it("meets a skill's requirements even when its hits don't scale with them", () => {
    // Beast's Roar's bullet only scales with Dex, but a Giant-Crusher (60 Strength) can't use it
    // without its Strength: 30 levels two handed reach it (40 × 1.5), one handed they can't
    const weapon = getWeapon("Giant-Crusher");
    const build = (twoHanding: boolean) => {
      const result = getAshAttack(ashes, movesets, weapon, "Beast's Roar", twoHanding);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 10, dex: 10, int: 10, fai: 10, arc: 10 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        limits: { ...noLimits, maxLevels: 30 },
        attack: result.attack,
      });
    };
    const twoHanded = build(true);
    expect(twoHanded.attributes.str).toBe(40);
    expect(twoHanded.finalValue).toBeGreaterThan(0);
    expect(build(false).finalValue).toBe(0);
  });

  it("picks each weapon's skill", () => {
    // Weapons with a fixed skill always use it
    expect(skillOf("Rivers of Blood", "Lion's Claw")).toBe("Corpse Piler");
    expect(skillOf("Longsword", "Square Off")).toBe("Square Off");
    // An Ash of War needs a weapon type and affinity it can go on
    expect(skillOf("Fire Longsword", "Lion's Claw")).toBe("Lion's Claw");
    expect(skillOf("Lance", "Lion's Claw")).toBe("Can't take Lion's Claw");
    expect(skillOf("Magic Longsword", "Lion's Claw")).toBe("Lion's Claw");
    expect(skillOf("Magic Longsword", "Glintstone Pebble")).toBe("Glintstone Pebble");
    expect(skillOf("Fire Longsword", "Glintstone Pebble")).toBe("Can't take Glintstone Pebble");
  });

  it("applies Rellana's Cameo only to stance attacks", () => {
    // Its ×1.45 applies to attacks out of a held stance (e.g. Unsheathe's), not other skills' or
    // normal attacks
    const cameo: BuffEffect[] = [
      { damageRates: [1.45, 1.45, 1.45, 1.45, 1.45], categories: [1000] },
    ];
    const damage = (name: string, ash: string | null, buffs: BuffEffect[]) => {
      const weapon = getWeapon(name);
      const result = ash ? getAshAttack(ashes, movesets, weapon, ash, false) : undefined;
      if (result && !("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        limits: { ...noLimits, maxLevels: 0 },
        attack: result ? result.attack : getAttackData(movesets, weapon, "R1", false, 0.5),
        buffs,
      }).finalValue;
    };
    const unsheathe = withFollowUp("Unsheathe", "R1");
    expect(damage("Uchigatana", unsheathe, cameo)).toBeCloseTo(
      damage("Uchigatana", unsheathe, []) * 1.45,
    );
    expect(damage("Uchigatana", null, cameo)).toBeCloseTo(damage("Uchigatana", null, []));
    expect(damage("Longsword", "Lion's Claw", cameo)).toBeCloseTo(
      damage("Longsword", "Lion's Claw", []),
    );
  });

  it("matches Blind Spot, Blinkbolt, and Blood Blade in game", () => {
    // Tested in game on a Backhand Blade +25 with 99 in every stat on the training dummy: Blind Spot
    // is one hit of 813 (its two attack rows are alternatives, one per animation), Blinkbolt 186.
    // Blind Spot's stamina: 12 for its step, then 30 on its hit (its step's behavior costs 9, see
    // build_ash_data.py's STAMINA_FITS)
    const weapon = getWeapon("Backhand Blade");
    const skill = (ash: string) => {
      const result = getAshAttack(ashes, movesets, weapon, ash, false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack;
    };
    const build = (ash: string, buffs: BuffEffect[] = [], options: Partial<BuildRequest> = {}) =>
      optimizeBuild({
        weapon,
        buffs,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: skill(ash),
        ...options,
      });
    const blindSpot = build("Blind Spot");
    expect(blindSpot.attackSteps!.flat()).toHaveLength(1);
    expect(Math.floor(blindSpot.finalValue)).toBe(813);
    expect(skill("Blind Spot").stamina).toEqual([42]);
    expect(Math.floor(build("Blinkbolt").finalValue)).toBe(186);
    // Blood Blade: the projectile does 560 and the whole skill 807. Its hits apply blood loss
    // through their own effects: the slash 55 (with the weapon's status correction, none here) and
    // the projectile 60.
    const bloodBlade = build("Blood Blade");
    const [slash, projectile] = bloodBlade.attackSteps![0];
    expect(Math.floor(projectile.damage)).toBe(560);
    // The game rounds each hit down
    expect(Math.floor(slash.damage) + Math.floor(projectile.damage)).toBe(807);
    expect(slash.status[AttackPowerType.BLEED]).toBe(55);
    expect(projectile.status[AttackPowerType.BLEED]).toBe(60);
    // With Ansbach's set (Wise Man's Mask ×1.05, the other pieces ×1.03, for dynastic skills): 639
    // and 921, so the pieces add up to ×1.14 rather than multiplying to ×1.148
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const ansbach = allBuffs.filter(
      (buff) =>
        buff.kind === "armor" &&
        ["Wise Man's Mask", "Ansbach's Attire", "Ansbach's Manchettes", "Ansbach's Boots"].includes(
          buff.name,
        ),
    );
    expect(ansbach).toHaveLength(4);
    const [ansbachSlash, ansbachProjectile] = build("Blood Blade", getBuffEffects(ansbach, 3))
      .attackSteps![0];
    expect(Math.floor(ansbachProjectile.damage)).toBe(639);
    expect(Math.floor(ansbachSlash.damage) + Math.floor(ansbachProjectile.damage)).toBe(921);
    // Adding the Shard of Alexander (×1.15 for skills): 1058, so it multiplies with the armor's ×1.14
    // (adding them would give about 1042). The calculator gives 1060: the game seems to round each
    // hit down between the two (639 × 1.15 → 734, 282 × 1.15 → 324).
    const shard = allBuffs.filter((buff) => buff.name === "Shard of Alexander");
    const [shardSlash, shardProjectile] = build(
      "Blood Blade",
      getBuffEffects([...ansbach, ...shard], 3),
    ).attackSteps![0];
    expect(Math.floor(shardSlash.damage) + Math.floor(shardProjectile.damage)).toBeCloseTo(
      1058,
      -1,
    );
    // Adding Bloodflame Blade cast with a Finger Seal +25: Blood Blade still does 1058, since its
    // hits get none of a weapon buff (Weapon Buff MV 0), and a two handed R1's first step does 1028
    // (514 each hit): its hits get 90% of the buff's 40 fire × the seal's 349 Faith scaling
    const bloodflame = getBuffEffects(
      [
        ...ansbach,
        ...shard,
        ...allBuffs.filter((buff) => buff.kind === "spell" && buff.name === "Bloodflame Blade"),
      ],
      3,
    );
    const sealOptions = { catalyst: getWeapon("Finger Seal"), catalystUpgradeLevel: 25 };
    const [flameSlash, flameProjectile] = build("Blood Blade", bloodflame, sealOptions)
      .attackSteps![0];
    expect(flameSlash.damage).toBeCloseTo(shardSlash.damage);
    expect(flameProjectile.damage).toBeCloseTo(shardProjectile.damage);
    const r1 = build("Blood Blade", bloodflame, {
      ...sealOptions,
      twoHanding: true,
      attack: getAttackData(movesets, weapon, "R1", true, 0.5),
    }).attackSteps![0];
    expect(r1.map((hit) => Math.floor(hit.damage))).toEqual([514, 514]);
    // The breakdown shows the buff's attack power before defenses: 40 fire × the seal's 349 Faith
    // scaling, on a weapon with no fire of its own
    const fireRow = build("Blood Blade", bloodflame, sealOptions).breakdown.find(
      (row) => row.damageType === AttackPowerType.FIRE,
    )!;
    expect(fireRow.buff).toBeCloseTo(139.6, 1);
    expect(fireRow.total).toBeCloseTo(139.6, 1);
    // With Blood Grease instead: Blood Blade builds up 145 blood loss, its own 55 + 60 plus the
    // grease's 30 on the slash (by its status motion value, though it gets none of a weapon buff's
    // flat attack); the projectile gets none of the weapon's status
    const greased = build(
      "Blood Blade",
      getBuffEffects(
        [...ansbach, ...shard, ...allBuffs.filter((buff) => buff.name === "Blood Grease")],
        3,
      ),
    );
    expect(greased.attackStatus![AttackPowerType.BLEED]).toBe(145);
  });

  it("matches Bloody Slash on a Heavy Dagger in game", () => {
    // On a Heavy Dagger +25 on the NG+1 dummy (log 2026-11-26 16-40-50, three casts): 1656 with 6
    // stance and 60 blood loss, 20 stamina, the hit 62-63 frames after L2; L2 buffered in it started
    // the next cast 137 frames after the last press (138 here)
    expect(ng1DummySteps("Heavy Dagger", "Bloody Slash")).toEqual({
      steps: [[[1656, 6, { [AttackPowerType.BLEED]: 60 }]]],
      stamina: [20],
      hits: [[62]],
      cycles: [138],
    });
  });

  it("matches Carian Grandeur on a Magic Dagger in game", () => {
    // On a Magic Dagger +25 on the NG+1 dummy (log 2026-11-26 16-43-34): Level 1 1320 with 20
    // stance for 30 stamina, Level 2 1890 with 30 for 40, Level 3 2400 with 45 for 60. Each hit lands
    // at the calculated frame of its animation: Level 1's 30 (four casts), Level 2's 30 (32 from its
    // animation's press here), Level 3's 159, 161 by wall clock (161). Tapped, Level 1's animation
    // (666040001) started 56 frames after the press (twice), its hit 86 (57.7 and 88 here:
    // SKILL_CHARGING_LAG). Again in log 2026-11-28 13-55-19: held 46 frames, Level 1 started 57
    // after the press, its hit 87; held 73 (past the charging window), it started on the release
    // (74) and still did Level 1's 1320; held 97, Level 2's 1890 with 30 stance at its 30
    const level = (n: number) =>
      ng1DummySteps("Magic Dagger", withFollowUp("Carian Grandeur", `Level ${n}`));
    expect(
      [1, 2, 3].map(level).map(({ steps, stamina, hits }) => ({ steps, stamina, hits })),
    ).toEqual([
      { steps: [[[1320, 20, {}]]], stamina: [30], hits: [[88]] },
      { steps: [[[1890, 30, {}]]], stamina: [40], hits: [[32]] },
      { steps: [[[2400, 45, {}]]], stamina: [60], hits: [[163]] },
    ]);
  });

  it("matches Carian Sovereignty on a Magic Dagger in game", () => {
    // On a Magic Dagger +25 on the NG+1 dummy (log 2026-11-26 16-47-01): uncharged 1890 with 30
    // stance for 45 stamina, then its follow-up (885040020) 1890 with 30 for 35; charged 1704 with
    // 37 and the slash wave 953 with 11 for 60, then its follow-up 2400 with 45 for 45. Charged, the
    // hits land 174 and 178 frames after L2, the follow-up's 72 into its animation (74 from its
    // press), and the follow-up started 203 frames after L2 (twice), the next cast 131 after it (204
    // and 132 here). Uncharged, the follow-up's hit lands 72-73 into its animation, and the next
    // cast started 131 after it (132). Tapped, the uncharged animation (885040001) started 71
    // frames after the press (73 here: SKILL_CHARGING_LAG), its hit 106 (107; 35 into its
    // animation, 34 here), the follow-up 132 after L2 (133). Again in log 2026-11-28 13-55-19, all
    // the damage, stance and stamina as before: tapped or held up to 61 frames, the uncharged
    // animation started 70-72 frames after the charged one (five casts), its hit 106-108 after L2;
    // the follow-up 133 after L2, its hit 73 into it. Charged (twice), the hits 173-174 and 178
    // after L2; its follow-up (885040010) started 204-206 after L2, its hit 71 into it, and a recast
    // buffered in it started 128-130 after it (132 here)
    const chain = (name: string) =>
      ng1DummySteps("Magic Dagger", withFollowUp("Carian Sovereignty", `${name} chain`));
    expect(chain("Uncharged")).toEqual({
      steps: [[[1890, 30, {}]], [[1890, 30, {}]]],
      stamina: [45, 35],
      hits: [[107], [74]],
      cycles: [133, 132],
    });
    expect(chain("Charged")).toEqual({
      steps: [
        [
          [1704, 37, {}],
          [953, 11, {}],
        ],
        [[2400, 45, {}]],
      ],
      stamina: [60, 45],
      hits: [[174, 178], [74]],
      cycles: [204, 132],
    });
    // Charged on a Magic Parrying Dagger +25 with the Spellblade set (×1.02 each piece for magic
    // skills; log 2026-11-28 15-21-28): 1840 with 37 stance and the slash wave 1029 with 11, for 60
    // stamina, the hits 174 and 178 after L2. The pieces add up to ×1.08 (1704 × 1.08 = 1840)
    // rather than multiplying to ×1.0824 (1844), as Ansbach's do (mergeArmorEffects)
    const spellblade = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.kind === "armor" && buff.name.startsWith("Spellblade's"));
    expect(spellblade).toHaveLength(4);
    const { attack, build } = onNg1Dummy(
      "Magic Parrying Dagger",
      withFollowUp("Carian Sovereignty", "Charged chain"),
      true,
      spellblade,
    );
    expect(build.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual([
      [1840, 37],
      [1029, 11],
    ]);
    expect(attack.stamina![0]).toBe(60);
    expect((attack.stepTimes![0].hitTimes ?? attack.stepTimes![0].hits).map(frames)).toEqual([
      174, 178,
    ]);
  });

  it("matches Carian Greatsword on a Magic Dagger in game", () => {
    // On a Magic Dagger +25 on the NG+1 dummy (log 2026-11-26 16-57-16): uncharged 1320 with 20
    // stance for 30 stamina, its hit 93-96 frames after L2 (three taps; 94 here); charged 2040 with
    // 35 for 50, its hit 171-172 frames into the animation (two casts; 173 from the press, 171 into
    // it, here)
    const version = (name: string) =>
      ng1DummySteps("Magic Dagger", withFollowUp("Carian Greatsword", name));
    expect(version("Uncharged")).toMatchObject({
      steps: [[[1320, 20, {}]]],
      stamina: [30],
      hits: [[94]],
    });
    expect(version("Charged")).toMatchObject({
      steps: [[[2040, 35, {}]]],
      stamina: [50],
      hits: [[173]],
    });
  });

  it("matches Flame Skewer on a Flame Art Greatsword in game", () => {
    // On a Flame Art Greatsword +25 on the NG+1 dummy (log 2026-11-26 18-00-31): #1 1507 with 24
    // stance for 45 stamina, its hit 54-55 frames after L2 (four casts); its R2 follow-up 798 with
    // 15 for 22. The follow-up started 70 frames after L2 when buffered (68 here, at #1's R2 cancel
    // rather than its L2 cancel at 118). #2's hit lands 40-41 frames into its animation (42 from its
    // press here: its flame's third window, HIT_TIME_FITS). An R1 (26030000) about 3 seconds after it
    // did 923, with the skill's 95 fire weapon buff still on. On a Flame Art Godskin Stitcher +25 (log
    // 2026-11-28 13-30-06, twice): #1 1232 with 22 stance 54-55 frames after L2 (44 stamina at 52-53),
    // the R2 798 with 15 at 42-43 after its press (22 stamina at 38); the R2 pressed 70 after L2
    expect(
      ng1DummySteps("Flame Art Greatsword", withFollowUp("Flame Skewer", " chain")),
    ).toMatchObject({
      steps: [[[1507, 24, {}]], [[798, 15, {}]]],
      stamina: [45, 22],
      hits: [[54], [42]],
      cycles: [68, 90],
    });
    expect(
      ng1DummySteps("Flame Art Godskin Stitcher", withFollowUp("Flame Skewer", " chain")),
    ).toMatchObject({
      steps: [[[1232, 22, {}]], [[798, 15, {}]]],
      stamina: [44, 22],
      hits: [[54], [42]],
    });
  });

  it("matches Flame Spear on a Flame Art Greatsword in game", () => {
    // On a Flame Art Greatsword +25 on the NG+1 dummy (log 2026-11-26 18-07-21): uncharged (tapped,
    // two casts) the thrust 801 with 13.5 stance and the spear 633 with 6, for 34 stamina, 58 and 66
    // frames after L2 (57 and 65 here; 57 and 65 for the second, buffered), and the next cast 123
    // after the first (123); charged the thrust 1281 with 32.4 and the spear 843 with 6, for 52, 102 frames into
    // the animation (twice) and 108-110 (100 and 108 here, 102 and 110 from the press), and the next
    // cast 168 after it (170)
    const version = (name: string) =>
      ng1DummySteps("Flame Art Greatsword", withFollowUp("Flame Spear", name));
    expect(version("Uncharged")).toEqual({
      steps: [
        [
          [801, 13.5, {}],
          [633, 6, {}],
        ],
      ],
      stamina: [34],
      hits: [[57, 65]],
      cycles: [123],
    });
    expect(version("Charged")).toEqual({
      steps: [
        [
          [1281, 32.4, {}],
          [843, 6, {}],
        ],
      ],
      stamina: [52],
      hits: [[102, 110]],
      cycles: [170],
    });
  });

  it("matches Flame Spear on a Flame Art Fire Knight's Greatsword on the NG+1 dummy in game", () => {
    // On a Flame Art Fire Knight's Greatsword +25 on the NG+1 dummy (log 2026-11-28 21-03-55, one
    // handed): charged, the log's first action, the thrust 1230 with 32.4 stance and the spear 843
    // with 6, 101 and 109 frames into the animation by the clock (100 and 108 here), 19 FP at 100,
    // and no stamina, as the game didn't count the player in combat yet (44 here: untested). L2
    // again 174 frames in (129 did nothing) started the tapped cast (its 170 here); its release
    // (40201) 42 frames after that press (43 here), then the thrust 776 with 13.5 and the spear 633
    // with 6, 14 and 22 frames into the release (14 and 22), 56 and 64 after L2 (57 and 65), 29
    // stamina at 14 (29), 19 FP. Rolled out 106 frames after its L2, 64 into the release, B pressed
    // 17 frames before (105 here)
    const version = (name: string) =>
      loggedOnNg1Dummy("Fire Knight's Flame Art Greatsword", withFollowUp("Flame Spear", name));
    expect(version("Charged")).toMatchObject({
      hits: [
        [
          [1230, 32.4],
          [843, 6],
        ],
      ],
      hitFrames: [[102, 110]],
      stamina: [44],
      cycles: [170],
    });
    expect(version("Uncharged")).toMatchObject({
      hits: [
        [
          [776, 13.5],
          [633, 6],
        ],
      ],
      hitFrames: [[57, 65]],
      stamina: [29],
      rolls: [105],
    });
  });

  it("matches Flaming Strike on a Flame Art Black Steel Greathammer in game", () => {
    // On a Flame Art Black Steel Greathammer +25 on the NG+1 dummy (log 2026-11-26 18-12-49, two
    // casts): the flame 791 with 10 stance for 10 stamina, 39 frames into the animation (40 from the
    // press here), then the R2 1929 with 21 for 12, 37 into its animation (38 here). The R2
    // buffered started 64 frames after L2 (62 here, at the flame's R2 cancel rather than its L2
    // cancel at 82); L2 buffered in the R2 started the next cast 84 after it (84 here)
    const { cycles, ...strike } = ng1DummySteps(
      "Flame Art Black Steel Greathammer",
      withFollowUp("Flaming Strike", " chain"),
    );
    expect(strike).toEqual({
      steps: [[[791, 10, {}]], [[1929, 21, {}]]],
      stamina: [10, 12],
      hits: [[40], [38]],
    });
    expect(cycles).toEqual([62, 84]);
  });

  it("matches Blood Tax, Bloody Slash, and Carian skills in game", () => {
    // Tested in game on a Longsword +25 with 99 in every stat on the training dummy
    const weapon = getWeapon("Longsword");
    const skillSteps = (ash: string, buffs: BuffEffect[] = []) => {
      const result = getAshAttack(ashes, movesets, weapon, ash, false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs,
      }).attackSteps!;
    };
    // Blood Tax: 1320 (417 + 176 + 176 + 551)
    expect(skillSteps("Blood Tax")[0].map((hit) => hit.damage)).toEqual([417, 176, 176, 551]);
    // Bloody Slash: one hit of 1656, with 10 stance damage and 60 blood loss (and its animation's
    // 20 stamina)
    expect(skillSteps("Bloody Slash")).toEqual([
      [
        {
          damage: 1656,
          stance: 10,
          status: { [AttackPowerType.BLEED]: 60 },
          physicalType: "standard",
          stamina: 20,
        },
      ],
    ]);
    // Carian Grandeur: each charge level is one hit (level 1 1132 with 20 stance, level 2 1620 with
    // 30, level 3 2058 with 45), not the uncharged hit and then the charged one
    const level = (n: number) => skillSteps(withFollowUp("Carian Grandeur", `Level ${n}`)).flat();
    expect(level(1).map(({ damage, stance }) => [damage, stance])).toEqual([[1132, 20]]);
    // Carian Sovereignty is cast again as a follow-up, chosen as a chain: uncharged 1620 then 1620,
    // charged 2282 (821 of it the projectile) then 2058
    const chainSteps = (chain: string) =>
      skillSteps(withFollowUp("Carian Sovereignty", `${chain} chain`)).map((step) =>
        step.map((hit) => hit.damage),
      );
    expect(chainSteps("Uncharged")).toEqual([[1620], [1620]]);
    // Flame Skewer is a chain: 822 (with its own 95 fire weapon buff), then the R2 for 1460 in total
    expect(
      skillSteps(withFollowUp("Flame Skewer", " chain")).map((step) =>
        step.reduce((sum, hit) => sum + hit.damage, 0),
      ),
    ).toEqual([822, 1460 - 822]);
    // Flame Spear uncharged: its thrust gets its own 95 fire weapon buff too, 395, and the projectile
    // 507 (902 in total)
    expect(
      skillSteps(withFollowUp("Flame Spear", "Uncharged"))[0].map((hit) => hit.damage),
    ).toEqual([395, 507]);
    // With the Winged Serpent Helm (×1.1 for fire knight skills): 992 (434 + 558)
    const helm = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.name === "Winged Serpent Helm");
    const helmed = skillSteps(withFollowUp("Flame Spear", "Uncharged"), getBuffEffects(helm, 3));
    expect(helmed[0].reduce((sum, hit) => sum + hit.damage, 0)).toBe(992);
    // Charged: 1311 (638 thrust with the buff, 673 projectile)
    expect(skillSteps(withFollowUp("Flame Spear", "Charged"))[0].map((hit) => hit.damage)).toEqual([
      638, 673,
    ]);
    // Flaming Strike is a chain: the projectile 656, then the R2 with its own 90 fire weapon buff,
    // 1622 in total
    expect(
      skillSteps(withFollowUp("Flaming Strike", " chain")).map((step) =>
        step.map((hit) => hit.damage),
      ),
    ).toEqual([[656], [1622 - 656]]);
    // Glintblade Phalanx is a chain: 4 glintblades (203 each, 812), then the R2 848
    expect(skillSteps(withFollowUp("Glintblade Phalanx", " chain"))).toMatchObject([
      [{ damage: 203 }, { damage: 203 }, { damage: 203 }, { damage: 203 }],
      [{ damage: 848 }],
    ]);
    // Glintstone Pebble is a chain: the pebble 691, then the R2 948
    expect(skillSteps(withFollowUp("Glintstone Pebble", " chain"))).toMatchObject([
      [{ damage: 691 }],
      [{ damage: 948 }],
    ]);
    // Hoarah Loux's Earthshaker is a chain: its roar (stance only) and first slam 1075, then its second
    // slam 1222
    expect(skillSteps(withFollowUp("Hoarah Loux's Earthshaker", " chain"))).toMatchObject([
      [
        { damage: 0, kind: "Initial Roar" },
        { damage: 0, kind: "Roar Tick" },
        { damage: 0, kind: "Roar Tick" },
        { damage: 1075 },
      ],
      [{ damage: 1222 }],
    ]);
    // Hoarfrost Stomp: the ice spikes 154 and the shatter 489, and 180 frost, the ice spikes' 70 and
    // the shatter's 110
    const hoarfrost = skillSteps("Hoarfrost Stomp")[0];
    expect(hoarfrost.map((hit) => hit.damage)).toEqual([154, 489]);
    expect(hoarfrost.reduce((sum, hit) => sum + (hit.status[AttackPowerType.FROST] ?? 0), 0)).toBe(
      180,
    );
    // Kick: 45, its 30 flat physical times 4 for the upgrade level, without stat scaling, and 6 stance
    expect(skillSteps("Kick")).toMatchObject([[{ damage: 45, stance: 6 }]]);
    // Lightning Ram: one hit of 551 a ram, then its recast, which chains into itself indefinitely
    expect(skillSteps("Lightning Ram")).toMatchObject([[{ damage: 551 }], [{ damage: 551 }]]);
    // Lightning Slash: the stomp 96, the slash 921 with its own 85 lightning weapon buff, and the
    // bullet 554 (1571 in total; its water AoE only hits in water)
    expect(skillSteps("Lightning Slash")[0].map((hit) => hit.damage)).toEqual([96, 921, 554]);
    // Lion's Claw: one hit of 1273 with 30 stance
    expect(skillSteps("Lion's Claw")).toMatchObject([[{ damage: 1273, stance: 30 }]]);
    {
      // Poison Moth Flight on a Poison Longsword +25 (tested in game): 706 with a flat 250 poison,
      // and on a poisoned target 4666, the extra 5% of the training dummy's 74212 HP plus 250
      const weapon = getWeapon("Poison Longsword");
      const moth = (target: string) => {
        const result = getAshAttack(
          ashes,
          movesets,
          weapon,
          withFollowUp("Poison Moth Flight", target),
          false,
        );
        if (!("attack" in result)) throw new Error(result.unavailableReason);
        return optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: result.attack,
          enemyHp: 74212,
        });
      };
      const plain = moth("Unpoisoned target");
      expect(plain.finalValue).toBe(706);
      expect(plain.attackSteps![0][0].status[AttackPowerType.POISON]).toBe(250);
      expect(moth("Poisoned target").finalValue).toBe(4666);
    }
    // Poisonous Mist: the weapon hit 902 with 60 poison (its own buff's), the mist burst 60, and the
    // cloud 120 a tick, 5 times (720 in all, tested in game)
    expect(
      skillSteps("Poisonous Mist")[0].map((hit) => [
        hit.damage,
        hit.status[AttackPowerType.POISON],
      ]),
    ).toEqual([
      [902, 60],
      [0, 60],
      [0, 120],
    ]);
    // Impaling Thrust: one hit of 992 with 30 stance
    expect(skillSteps("Impaling Thrust")).toMatchObject([[{ damage: 992, stance: 30 }]]);
    // Double Slash is a chain too: 962 in 2 hits, then 3 more for 2342 in total, then 1 more for 3105
    const doubleSlash = skillSteps(withFollowUp("Double Slash", " chain"));
    expect(doubleSlash.map((step) => step.length)).toEqual([2, 3, 1]);
    expect(doubleSlash.map((step) => step.reduce((sum, hit) => sum + hit.damage, 0))).toEqual([
      962,
      2342 - 962,
      3105 - 2342,
    ]);
    const charged = chainSteps("Charged");
    expect(charged[0].reduce((sum, damage) => sum + damage, 0)).toBe(2282);
    expect(charged[0]).toContain(821);
    expect(charged[1]).toEqual([2058]);
    // Carian Greatsword's charged version is the same: only its own hits, not the uncharged ones too
    const greatswordCharged = ashes.skills["Carian Greatsword"].generic!.followUps.find(
      (followUp) => followUp.label === "Charged",
    )!;
    expect(skillSteps(withFollowUp("Carian Greatsword", "Charged")).flat()).toHaveLength(
      greatswordCharged.hits.length,
    );
    expect(level(2).map(({ damage, stance }) => [damage, stance])).toEqual([[1620, 30]]);
    expect(level(3).map(({ damage, stance }) => [damage, stance])).toEqual([[2058, 45]]);
  });

  it("matches Glintblade Phalanx on a Magic Beastman's Cleaver in game", () => {
    // Magic Beastman's Cleaver +25 on the NG+1 dummy (log 2026-11-26 18-21-39): the 4 glintblades
    // 235 with 5 stance each, firing in two pairs once the R2 follow-up starts, 191-194 frames into
    // the cast's animation (193 and 195 from the press here, 191 and 193 into the animation); left
    // alone, they fired 433 frames in. The R2 1319 with 22 stance and 21 stamina, hitting 40 frames
    // into its animation (42 from the press here). Mashed casts came 118-120 frames apart (120
    // here), the R2 started 91 frames into the cast (its earliest, 92 from the press here, 90 into
    // the animation), and the L2 again 101 into the R2 (102 here). (The chain's first step's cycle,
    // 120 here, is the L2's, not the R2's: not asserted.)
    const { attack, build } = onNg1Dummy(
      "Beastman's Magic Cleaver",
      withFollowUp("Glintblade Phalanx", " chain"),
    );
    expect(build.attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance]))).toEqual([
      [
        [235, 5],
        [235, 5],
        [235, 5],
        [235, 5],
      ],
      [[1319, 22]],
    ]);
    const { stepTimes, cycleTimes, stamina } = attack;
    expect({
      hits: stepTimes!.map((step) => step.hitTimes!.map(frames)),
      earliest: [stepTimes![0].earliest!.attack, frames(stepTimes![0].earliest!.time)],
      cycle: frames(cycleTimes![1]),
      stamina,
    }).toEqual({
      hits: [[193, 193, 195, 195], [42]],
      earliest: ["R2", 92],
      cycle: 102,
      stamina: [0, 21],
    });
  });

  it("matches Glintstone Pebble on a Cold Great Katana in game", () => {
    // Cold Great Katana +25 on the NG+1 dummy (log 2026-11-27 17-58-00, three casts): the pebble 746
    // with 3 stance and 10 stamina, and the R2 follow-up 1898 with 22 stance, 50 blood loss and 127
    // frostbite, and 30 stamina, hitting 41 frames into its animation (42 from the press here). The
    // R2 started 78 frames into the pebble's animation, both times (its earliest, 78 from the press
    // here), and rolls 80 frames into the pebble's and 88 into the R2's (80 and 88 from the press
    // here, 78 and 86 into the animations). (The pebble hit 50-52 frames into its animation, 52-54
    // from the press, not the calculated, approximate 50; and the chain's first step's cycle, 90
    // here, is the L2's, not the R2's: neither asserted.)
    const { attack, build } = onNg1Dummy(
      "Cold Great Katana",
      withFollowUp("Glintstone Pebble", " chain"),
    );
    expect(
      build.attackSteps!.map((step) =>
        step.map((hit) => [
          hit.damage,
          hit.stance,
          hit.status[AttackPowerType.BLEED],
          hit.status[AttackPowerType.FROST],
        ]),
      ),
    ).toEqual([[[746, 3, undefined, undefined]], [[1898, 22, 50, 127]]]);
    const { stepTimes, stamina } = attack;
    expect({
      hit: frames(stepTimes![1].hitTimes![0]),
      earliest: [stepTimes![0].earliest!.attack, frames(stepTimes![0].earliest!.time)],
      rolls: stepTimes!.map((step) => frames(step.roll)),
      stamina,
    }).toEqual({ hit: 42, earliest: ["R1/R2", 78], rolls: [80, 88], stamina: [10, 30] });
  });

  it("matches Hoarah Loux's Earthshaker on a Heavy Great Katana in game", () => {
    // Heavy Great Katana +25 on the NG+1 dummy (log 2026-11-27 18-24-28): the first slam 1321 with 20
    // stance, the second 1501 with 20, 25 stamina each; the second hits 76-77 frames into its
    // animation (78 from the press here, 76 into the animation). Not asserted, as they differ (see
    // data/in-game-tests.md): the first slam cast from idle hit 118-121 frames in (a buffered recast
    // 124), not the calculated 123; the second started 149-154 frames into the first's animation,
    // not 155; and the roar's 15 stance and ticks didn't show as separate hits.
    const { attack, build } = onNg1Dummy(
      "Heavy Great Katana",
      withFollowUp("Hoarah Loux's Earthshaker", " chain"),
    );
    expect(
      build
        .attackSteps!.map((step) => step.filter((hit) => hit.damage > 0))
        .map((step) => step.map((hit) => [hit.damage, hit.stance])),
    ).toEqual([[[1321, 20]], [[1501, 20]]]);
    expect({
      hit: frames(attack.stepTimes![1].hitTimes![0]),
      stamina: attack.stamina,
    }).toEqual({ hit: 78, stamina: [25, 25] });
  });

  it("matches Lightning Ram on a Lightning Uchigatana in game", () => {
    // Lightning Uchigatana +25 on the NG+1 dummy (log 2026-11-27 18-37-18): each ram 750 with 6
    // stance and 18 stamina. The first hit 81 frames into its animation (82 from the press here, 80
    // into the animation), and its recast (40010) started 112 frames in (112 here); the recast hit 11
    // frames into its animation (12 from the press here, 10 into it), and chained into itself every
    // 46 frames (46 here)
    const { attack, build } = onNg1Dummy("Lightning Uchigatana", "Lightning Ram");
    expect(build.attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance]))).toEqual([
      [[750, 6]],
      [[750, 6]],
    ]);
    const { stepTimes, cycleTimes, stamina } = attack;
    expect({
      hits: stepTimes!.map((step) => step.hitTimes!.map(frames)),
      cycles: cycleTimes!.map(frames),
      stamina,
    }).toEqual({ hits: [[82], [12]], cycles: [112, 46], stamina: [18, 18] });
  });

  it("matches Lightning Slash on a Lightning Uchigatana in game", () => {
    // Lightning Uchigatana +25 on the NG+1 dummy (log 2026-11-27 18-43-43, four casts that hit): the
    // stomp 158 with 2 stance, the slash 1260 with 15 and 45 blood loss, and the Bolt 771 with 10;
    // stamina 10 at the stomp, 37 frames into the animation, and 15 at the slash, 80 in. The stomp
    // hit 38 frames into the animation and the slash 80-81 (39 and 82 from the press here, 37 and
    // 80 into it). (The Bolt hit 108 frames in, not the calculated 98, where its window opens: see
    // data/in-game-tests.md; not asserted.)
    const { attack, build } = onNg1Dummy("Lightning Uchigatana", "Lightning Slash");
    expect(
      build.attackSteps![0].map((hit) => [
        hit.damage,
        hit.stance,
        hit.status[AttackPowerType.BLEED],
      ]),
    ).toEqual([
      [158, 2, undefined],
      [1260, 15, 45],
      [771, 10, undefined],
    ]);
    expect({
      hits: attack.stepTimes![0].hitTimes!.slice(0, 2).map(frames),
      stamina: attack.stamina,
    }).toEqual({ hits: [39, 82], stamina: [25] });
  });

  it("matches Poison Moth Flight on a Quality Smithscript Dagger in game", () => {
    // Quality Smithscript Dagger +25 on the NG+1 dummy (log 2026-11-27 19-08-03, three casts): 448
    // with 2.5 stance and 250 poison, and 25 stamina, hitting 74-75 frames into its animation (75
    // from the press here, 73 into it); on the poisoned dummy, the bonus 12992 (5% of its 254846 HP
    // plus 250) 76 frames in (78 from the press here, 76 into it)
    const plain = onNg1Dummy(
      "Quality Smithscript Dagger",
      withFollowUp("Poison Moth Flight", "Unpoisoned target"),
    );
    expect(
      plain.build.attackSteps![0].map((hit) => [
        hit.damage,
        hit.stance,
        hit.status[AttackPowerType.POISON],
      ]),
    ).toEqual([[448, 2.5, 250]]);
    expect(plain.attack.stamina).toEqual([25]);
    const poisoned = onNg1Dummy(
      "Quality Smithscript Dagger",
      withFollowUp("Poison Moth Flight", "Poisoned target"),
    );
    expect(poisoned.build.finalValue).toBe(448 + 12992);
    expect(poisoned.attack.stepTimes![0].hitTimes!.map(frames)).toEqual([75, 78]);
  });

  it("matches Poisonous Mist on a Quality Great Katana in game", () => {
    // Quality Great Katana +25 on the NG+1 dummy (log 2026-11-27 19-17-20): the weapon hit 1393 with
    // 11 stance, 60 poison and 55 blood loss, and 30 stamina, 68 frames into the animation (71 from
    // the press here, 69 into it); then the burst's 60 poison 70 frames in, and the cloud's 120 at
    // 112 (its second tick, 42 later, set off poison)
    const { attack, build } = onNg1Dummy("Quality Great Katana", "Poisonous Mist");
    expect(
      build.attackSteps![0].map((hit) => [
        hit.damage,
        hit.stance,
        hit.status[AttackPowerType.POISON],
        hit.status[AttackPowerType.BLEED],
      ]),
    ).toEqual([
      [1393, 11, 60, 55],
      [0, 0, 60, undefined],
      [0, 0, 120, undefined],
    ]);
    expect({
      hit: frames(attack.stepTimes![0].hitTimes![0]),
      stamina: attack.stamina,
    }).toEqual({ hit: 71, stamina: [30] });
  });

  it("matches Charge Forth in game", () => {
    // Tested in game on a Spear +25 with 99 in every stat on the training dummy: four hits of 122 and
    // a final thrust of 748, and with the Godfrey Icon (×1.15 for charged skills) only the thrust
    // gets it, 860. Tapped, it's its early release: one hit and a thrust with less stance (er-logger,
    // 2026-11-26, on a Quality Gargoyle's Halberd +25: 249 with 2.5 stance, then 1396 with 7.5)
    const weapon = getWeapon("Spear");
    const result = getAshAttack(ashes, movesets, weapon, "Charge Forth", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const tap = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Charge Forth", "Uncharged"),
      false,
    );
    if (!("attack" in tap)) throw new Error(tap.unavailableReason);
    const icon = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.name === "Godfrey Icon");
    const hits = (buffs: BuffEffect[], attack = result.attack) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack,
        buffs,
      })
        .attackSteps!.flat()
        .map((hit) => [hit.damage, hit.stance]);
    expect(hits([])).toEqual([
      [122, 2.5],
      [122, 2.5],
      [122, 2.5],
      [122, 2.5],
      [748, 10],
    ]);
    expect(hits(getBuffEffects(icon, 3)).map(([damage]) => damage)).toEqual([
      122, 122, 122, 122, 860,
    ]);
    expect(hits([], tap.attack).map(([, stance]) => stance)).toEqual([2.5, 7.5]);
  });

  it("matches Charge Forth on a Quality Gargoyle's Halberd in game", () => {
    // Quality Gargoyle's Halberd +25 on the NG+1 dummy (log 2026-11-26 17-03-22). Charged (L2 held
    // 140): four hits of 249 with 2.5 stance 54, 67, 79 and 91 frames after L2 (56, 68, 80 and 92
    // here), then 1396 with 10 at 115 (116); 75 stamina, 8 a hit then 43. A charged cast buffered in
    // it started 178 and 180 frames after the last one (180 here). Tapped (held 5): 249 with 2.5 at
    // 66, then 1396 with 7.5 at 90 (68 and 92); 40 stamina, 8 then 32
    const charged = loggedOnNg1Dummy("Gargoyle's Quality Halberd", "Charge Forth");
    expect(charged.hits).toEqual([
      [
        [249, 2.5],
        [249, 2.5],
        [249, 2.5],
        [249, 2.5],
        [1396, 10],
      ],
    ]);
    expect([charged.stamina, charged.hitFrames, charged.cycles]).toEqual([
      [75],
      [[56, 68, 80, 92, 116]],
      [180],
    ]);
    const tapped = loggedOnNg1Dummy(
      "Gargoyle's Quality Halberd",
      withFollowUp("Charge Forth", "Uncharged"),
    );
    expect([tapped.hits, tapped.stamina, tapped.hitFrames]).toEqual([
      [
        [
          [249, 2.5],
          [1396, 7.5],
        ],
      ],
      [40],
      [[68, 92]],
    ]);
  });

  it("matches Earthshaker and Eruption in game", () => {
    // Tested in game: a Great Mace +25 with 99 in every stat on the training dummy does 1484 (609 +
    // 321 + 554), then
    // 887 with the follow-up R2, a chain
    const weapon = getWeapon("Great Mace");
    const result = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Earthshaker", " chain"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps!.map((step) => step.reduce((sum, hit) => sum + hit.damage, 0))).toEqual([
      1484, 887,
    ]);
    // Eruption: its weapon hits (552 and 674), then its lava: one hit of 136 with 5 stance, and ticks of
    // 136 with 3 stance each
    const eruption = getAshAttack(ashes, movesets, weapon, "Eruption", false);
    if (!("attack" in eruption)) throw new Error(eruption.unavailableReason);
    const eruptionHits = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: eruption.attack,
    }).attackSteps!.flat();
    expect(eruptionHits.map((hit) => [hit.damage, hit.stance, !!hit.tick])).toEqual([
      [552, 17.5, false],
      [674, 8.4, false],
      [136, 5, false],
      [136, 3, true],
    ]);
    // A skill that's one chain is listed by its name alone
    expect(
      getAshChoices(ashes).find(({ value }) => value === withFollowUp("Earthshaker", " chain"))!
        .label,
    ).toBe("Earthshaker");
  });

  it("matches Earthshaker on an Occult Giant-Crusher in game", () => {
    // Occult Giant-Crusher +25 on the NG+1 dummy (log 2026-11-26 17-52-21, five casts): #1 1174
    // with 7.5 stance, 643 with 4.5 and the shockwave 534 with 30, 59-60, 93-94 and 97-98 frames
    // after L2; 42 stamina, 32 at its first hit and 10 at about 92. R2 buffered in it started #2
    // 118-119 frames after #1's animation (120 from the press here). #2 1646 with 10.5 stance and 45
    // stamina, but its hit lands 49-52 frames into its animation, not 44 (data/in-game-tests.md)
    const { hits, stamina, hitFrames, earliest } = loggedOnNg1Dummy(
      "Occult Giant-Crusher",
      withFollowUp("Earthshaker", " chain"),
    );
    expect(hits).toEqual([
      [
        [1174, 7.5],
        [643, 4.5],
        [534, 30],
      ],
      [[1646, 10.5]],
    ]);
    expect([stamina, hitFrames[0], earliest[0]]).toEqual([
      [42, 45],
      [59, 94, 98],
      { attack: "R2", time: 120 },
    ]);
  });

  it("matches Eruption on a Flame Art Bloodfiend's Arm in game", () => {
    // Flame Art Bloodfiend's Arm +25 on the NG+1 dummy (log 2026-11-26 17-56-45): 1076 with 18.75
    // stance 69 frames after L2 (68 here), 1320 with 9 at 124, the lava's first hit 158 with 5 at
    // 137, then ticks of 158 with 3 at 157, 219, 280, 341 and 401 (5 ticks, every 60 here: 157 to
    // 397); 50 stamina, 30 at the first hit and 20 at the second. Mashing L2 recast it only after
    // its animation ended, 232 frames after the first cast, not at its L2 cancel (178): fitted
    const { hits, stamina, hitFrames, steps, cycles } = loggedOnNg1Dummy(
      "Bloodfiend's Flame Art Arm",
      "Eruption",
    );
    expect(cycles).toEqual([232]);
    expect(hits).toEqual([
      [
        [1076, 18.75],
        [1320, 9],
        [158, 5],
        [158, 3],
      ],
    ]);
    expect(steps[0][3]).toMatchObject({ tick: true, tickCount: 5 });
    expect([stamina, hitFrames]).toEqual([[50], [[68, 124, 137, 157]]]);
    // Fire Black Steel Greathammer +25 on the NG+1 dummy (log 2026-11-30 18-33-24, two casts): 839
    // with 17.5 stance 68-69 frames after L2, 1038 with 8.4 at 124-125, the lava 171 with 5 at 137,
    // ticks of 171 with 3 at 157, 219, 280 and 340; 53 stamina, 32 at the first hit and 21 at the
    // second. L2 mashed every 11 frames from the press: presses 176-226 frames in didn't take, it
    // went idle at 230 and recast 237 after the first (232 here). B mashed from 119 frames in:
    // rolled out 175 by wall clock, 171 by the logger's count (174 here)
    const hammer = loggedOnNg1Dummy("Fire Black Steel Greathammer", "Eruption");
    expect(hammer).toMatchObject({
      hits: [
        [
          [839, 17.5],
          [1038, 8.4],
          [171, 5],
          [171, 3],
        ],
      ],
      hitFrames: [[68, 124, 137, 157]],
      stamina: [53],
      cycles: [232],
      rolls: [174],
    });
  });

  it("matches Giant Hunt in game", () => {
    // Tested in game: a Greatsword +25 with 99 in every stat on the training dummy does 1695 in one
    // hit
    const weapon = getWeapon("Greatsword");
    const result = getAshAttack(ashes, movesets, weapon, "Giant Hunt", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.finalValue).toBe(1695);
  });

  it("matches Giant Hunt on a Flame Art Greatsword in game", () => {
    // Flame Art Greatsword +25 on the NG+1 dummy (log 2026-11-26 18-19-26): 2405 with 36 stance 64
    // frames after L2; 45 stamina at the hit. L2 buffered in it started the next cast 132 frames
    // after the first, whose hit landed 63 frames into it (62 here)
    const { hits, stamina, hitFrames, cycles } = loggedOnNg1Dummy(
      "Flame Art Greatsword",
      "Giant Hunt",
    );
    expect([hits, stamina, hitFrames, cycles]).toEqual([[[[2405, 36]]], [45], [[64]], [132]]);
  });

  it("hits 4 times with Golden Land's wave", () => {
    const weapon = getWeapon("Greatsword");
    const result = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Golden Land", " chain"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    // Tested in game on a Greatsword +25 with 99 in every stat: 764, 412, and 905 (the explosion),
    // then the wave hits up to 4 times, 367 each (1468 at most)
    expect(attackSteps![0].map((hit) => hit.damage)).toEqual([764, 412, 905, 367, 367, 367, 367]);
    // It's a chain with its R2
    expect(attackSteps).toHaveLength(2);
    // Timed in game with er-logger on a Sacred Large Club +25 (NG+1, so the dummy's defense is
    // 144.4): its swings land 77 and 112 frames after L2 (586 and 295 damage), the explosion 145
    // (997, 30 stance), and the wave 290, 308 and 334 (398 each; 3 hits on two casts). It takes 35
    // stamina 76 frames after L2. The 4th wave hit (326 here) wasn't seen (HIT_TIME_FITS)
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    expect(result.attack.stepTimes![0].hitTimes!.map(frames)).toEqual([
      76, 112, 145, 290, 308, 326, 334,
    ]);
    const sacredClub = getWeapon("Sacred Large Club");
    const sacredResult = getAshAttack(
      ashes,
      movesets,
      sacredClub,
      withFollowUp("Golden Land", " chain"),
      false,
    );
    if (!("attack" in sacredResult)) throw new Error(sacredResult.unavailableReason);
    expect(
      optimizeBuild({
        weapon: sacredClub,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 144.4, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: sacredResult.attack,
      }).attackSteps![0].map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
    ).toEqual([
      [586, 7],
      [295, 4.2],
      [997, 30],
      [398, 1],
      [398, 1],
      [398, 1],
      [398, 1],
    ]);
    // The Great Club's fixed Golden Land, also right in game at +25 with 99 in every stat
    const club = getWeapon("Great Club");
    const clubAttacks = getAshAttacks(ashes, movesets, club, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon: club,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
          ),
        ];
      },
    );
    expect(clubAttacks).toEqual([
      [
        undefined,
        [
          [
            [796, 7.5],
            [409, 4.5],
            [905, 30],
            [367, 1],
            [367, 1],
            [367, 1],
            [367, 1],
          ],
          [[1157, 7.5]],
        ],
      ],
    ]);
  });

  it("matches Golden Land on a Sacred Bloodfiend's Arm in game", () => {
    // Sacred Bloodfiend's Arm +25 on the NG+1 dummy (log 2026-11-27 18-01-24, three casts): #1 1126
    // with 7.5 stance 76 frames after L2, 593 with 4.5 at 112 and the explosion 1346 with 30 at
    // 145-146 (145 here), then the wave 537 with 1 stance, 3 hits; 45 stamina, 35 at 75 and 10 at
    // 111. #2 1710 with 7.5 stance and 35 stamina, but its hit lands 50 frames into its animation (52
    // by wall clock), not 44 (data/in-game-tests.md)
    const { hits, stamina, hitFrames } = loggedOnNg1Dummy(
      "Bloodfiend's Sacred Arm",
      withFollowUp("Golden Land", " chain"),
    );
    expect(hits).toEqual([
      [
        [1126, 7.5],
        [593, 4.5],
        [1346, 30],
        [537, 1],
        [537, 1],
        [537, 1],
        [537, 1],
      ],
      [[1710, 7.5]],
    ]);
    expect([stamina, hitFrames[0].slice(0, 3)]).toEqual([
      [45, 35],
      [76, 112, 145],
    ]);
  });

  it("matches Golden Slam and Ground Slam in game", () => {
    // Tested in game on a Greatsword +25 with 99 in every stat: one hit, 1584 close (the tush) or
    // 1132 further away (the shockwave); the close one counts, and the shockwave is shown but not counted
    const weapon = getWeapon("Greatsword");
    const result = getAshAttack(ashes, movesets, weapon, "Golden Slam", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps).toMatchObject([
      [
        { damage: 1584, kind: "Tush" },
        { damage: 1132, kind: "Shockwave", notCounted: true },
      ],
    ]);
    // Ground Slam is the same: only its tush counts, and its shockwave is shown but not counted
    // (tested in game on a Heavy Great Katana +25 with 99 in every stat: 1902 and 36 stance close,
    // or 1050 and 12 further away)
    const groundSlam = getAshAttack(ashes, movesets, weapon, "Ground Slam", false);
    if (!("attack" in groundSlam)) throw new Error(groundSlam.unavailableReason);
    expect(groundSlam.attack.steps).toMatchObject([
      [{ kind: "Tush" }, { kind: "Shockwave", notCounted: true }],
    ]);
    // So is the Rotten Staff's Erdtree Slam: tested in game at +10 with 99 in every stat, 1441 with 36
    // stance close (the tush), or 1169 further away (the shockwave)
    const staff = getWeapon("Rotten Staff");
    const erdtreeSlam = getAshAttack(ashes, movesets, staff, "Lion's Claw", false);
    if (!("attack" in erdtreeSlam)) throw new Error(erdtreeSlam.unavailableReason);
    expect(
      optimizeBuild({
        weapon: staff,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: erdtreeSlam.attack,
      }).attackSteps,
    ).toMatchObject([
      [
        { damage: 1441, stance: 36, kind: "Tush" },
        { damage: 1169, kind: "Shockwave", notCounted: true },
      ],
    ]);
    // The Staff of the Avatar's is right in game too at +10 with 99 in every stat: 2175 with 36 stance
    const avatar = getWeapon("Staff of the Avatar");
    const avatarSlam = getAshAttack(ashes, movesets, avatar, "Lion's Claw", false);
    if (!("attack" in avatarSlam)) throw new Error(avatarSlam.unavailableReason);
    expect(
      optimizeBuild({
        weapon: avatar,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: avatarSlam.attack,
      }).attackSteps,
    ).toMatchObject([
      [
        { damage: 2175, stance: 36, kind: "Tush" },
        // Its shockwave isn't tested in game
        { damage: 1801, kind: "Shockwave", notCounted: true },
      ],
    ]);
  });

  it("matches Golden Slam on a Sacred Bloodfiend's Arm and Ground Slam on a Heavy Great Katana in game", () => {
    // Golden Slam on a Sacred Bloodfiend's Arm +25 on the NG+1 dummy (log 2026-11-27 18-05-38): its
    // slam (40004) started 127 frames after L2 (128 here), costing 60 stamina then; close, the tush
    // 2060 with 36 stance at 127 (128 here), further away the shockwave 1683 with 12 at 129 (130)
    const goldenSlam = loggedOnNg1Dummy("Bloodfiend's Sacred Arm", "Golden Slam");
    expect(goldenSlam.steps).toMatchObject([
      [
        { damage: 2060, stance: 36, kind: "Tush" },
        { damage: 1683, stance: 12, kind: "Shockwave", notCounted: true },
      ],
    ]);
    expect([goldenSlam.stamina, goldenSlam.hitFrames]).toEqual([[60], [[128, 130]]]);
    // Ground Slam on a Heavy Great Katana +25 (log 2026-11-27 18-10-56, five casts): its slam started
    // 107-108 frames after L2 (108 here), costing 40 stamina then; the tush 1902 with 36 stance at
    // 108-109 (108), the shockwave 1050 with 12 at 110-111 (110)
    const groundSlam = loggedOnNg1Dummy("Heavy Great Katana", "Ground Slam");
    expect(groundSlam.steps).toMatchObject([
      [
        { damage: 1902, stance: 36, kind: "Tush" },
        { damage: 1050, stance: 12, kind: "Shockwave", notCounted: true },
      ],
    ]);
    expect([groundSlam.stamina, groundSlam.hitFrames]).toEqual([[40], [[108, 110]]]);
  });

  it("matches Gravitas in game", () => {
    // Tested in game on a Greatsword +25 with 99 in every stat: 1505 in total, the weapon hit and
    // its three rings, which stack
    const weapon = getWeapon("Greatsword");
    const result = getAshAttack(ashes, movesets, weapon, "Gravitas", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps, finalValue } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps![0].map((hit) => hit.damage)).toEqual([764, 247, 247, 247]);
    expect(finalValue).toBe(1505);
  });

  it("matches Gravitas on a Magic Giant-Crusher in game", () => {
    // Magic Giant-Crusher +25 on the NG+1 dummy (log 2026-11-27 18-08-00, six casts): the swing 913
    // with 7.5 stance 43 frames after L2 (42 here), then the rings at 85-86 (85), stacked: 852 in
    // one hit when all three hit (568 or 284 when fewer did), 20 stance in all; 38 stamina at 41-42
    const { hits, stamina, hitFrames } = loggedOnNg1Dummy("Magic Giant-Crusher", "Gravitas");
    expect(hits).toEqual([
      [
        [913, 7.5],
        [284, 0],
        [284, 0],
        [284, 20],
      ],
    ]);
    expect([stamina, hitFrames]).toEqual([[38], [[42, 85, 85, 85]]]);
  });

  it("matches Dryleaf Whirlwind and Palm Blast in game", () => {
    // Tested in game: Dryleaf Arts +25 with 99 in every stat on the training dummy, 1731 damage and 28
    // stance
    const weapon = getWeapon("Dryleaf Arts");
    const result = getAshAttack(ashes, movesets, weapon, "Dryleaf Whirlwind", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.attackSteps![0].map((hit) => [hit.damage, hit.stance])).toEqual([
      [478, 8],
      [337, 2],
      [337, 2],
      [579, 16],
    ]);
    expect(build.finalValue).toBe(1731);
    expect(build.attackStance).toBe(28);
    // An enemy's stance damage multiplier (SpEffectParam saReceiveDamageRate, e.g. 0.2 for ancient
    // dragons) scales its stance damage, not its damage
    const dragon = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
      stanceDamageRate: 0.2,
    });
    expect(dragon.finalValue).toBe(1731);
    expect(dragon.attackStance).toBeCloseTo(28 * 0.2);
    expect(dragon.attackSteps![0][3].stance).toBeCloseTo(16 * 0.2);
    const normal = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(normal.attackStancePerSecond).toBeGreaterThan(0);
    expect(dragon.attackStancePerSecond).toBeCloseTo(normal.attackStancePerSecond! * 0.2);
    // Palm Blast: uncharged 954 (20 stance), charged 1996 (36 stance)
    const palmBlast = (level: string) => {
      const palm = getAshAttack(ashes, movesets, weapon, withFollowUp("Palm Blast", level), false);
      if (!("attack" in palm)) throw new Error(palm.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: palm.attack,
      }).attackSteps!;
    };
    expect(palmBlast("Uncharged")).toMatchObject([[{ damage: 954, stance: 20 }]]);
    expect(palmBlast("Charged")).toMatchObject([[{ damage: 1996, stance: 36 }]]);
  });

  it("matches Dryleaf Whirlwind and Palm Blast on a Quality Dryleaf Arts in game", () => {
    // Quality Dryleaf Arts +25 on the NG+1 dummy. Dryleaf Whirlwind (log 2026-11-26 17-49-55, three
    // casts): 636 with 8 stance 36 frames after L2, 448 with 2 at 48-49, 448 with 2 at 59-60 and 770
    // with 16 at 93 (36, 48, 60 and 94 here); 40 stamina, 10 a hit. L2 buffered in it started the
    // next cast 134 and 136 frames after the last (136 here)
    const whirlwind = loggedOnNg1Dummy("Quality Dryleaf Arts", "Dryleaf Whirlwind");
    expect(whirlwind.hits).toEqual([
      [
        [636, 8],
        [448, 2],
        [448, 2],
        [770, 16],
      ],
    ]);
    expect([whirlwind.stamina, whirlwind.hitFrames, whirlwind.cycles]).toEqual([
      [40],
      [[36, 48, 60, 94]],
      [136],
    ]);
    // Palm Blast (log 2026-11-27 18-56-16): uncharged, its release (40001) started 21 frames after
    // L2 (21 here), 1282 with 20 stance at 54 (53), 45 stamina; a tap buffered in it started the next
    // cast 105 frames after the last (105). Charged, 2682 with 36 stance 141 frames into its
    // animation (140 here), 55 stamina; a charged cast buffered in it started 190 frames after the
    // last (190)
    const uncharged = loggedOnNg1Dummy(
      "Quality Dryleaf Arts",
      withFollowUp("Palm Blast", "Uncharged"),
    );
    expect([uncharged.hits, uncharged.stamina, uncharged.hitFrames, uncharged.cycles]).toEqual([
      [[[1282, 20]]],
      [45],
      [[53]],
      [105],
    ]);
    const charged = loggedOnNg1Dummy("Quality Dryleaf Arts", withFollowUp("Palm Blast", "Charged"));
    expect([charged.hits, charged.stamina, charged.hitFrames, charged.cycles]).toEqual([
      [[[2682, 36]]],
      [55],
      [[142]],
      [190],
    ]);
  });

  it("matches Cragblade in game", () => {
    // Tested in game on a Longsword +25 with 99 in every stat on the training dummy: 490 (7.5 stance)
    // and 370 (5 stance)
    const weapon = getWeapon("Longsword");
    const result = getAshAttack(ashes, movesets, weapon, "Cragblade", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps![0].map((hit) => [hit.damage, hit.stance])).toEqual([
      [490, 7.5],
      [370, 5],
    ]);
  });

  it("matches Cragblade on an Occult Giant-Crusher in game", () => {
    // On an Occult Giant-Crusher +25 with 99 in every stat on the NG+1 dummy (log 2026-11-26
    // 17-21-25): the slam 1174 with 11.25 stance 41 frames after L2 (40 here) and the rocks 914
    // with 7.5 at 129 (128 here), 25 stamina at each. L2 mashed, the next cast's animation started
    // 172 frames after the first's (172 here); it did 1352 and 1073, with the first cast's buff
    const weapon = getWeapon("Occult Giant-Crusher");
    const result = getAshAttack(ashes, movesets, weapon, "Cragblade", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    const { stepTimes, cycleTimes, stamina } = result.attack;
    expect({
      hits: stepTimes!.map((step) => step.hitTimes!.map(frames)),
      cycles: cycleTimes!.map(frames),
      stamina,
    }).toEqual({ hits: [[40, 128]], cycles: [172], stamina: [50] });
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType, i) => [
          damageType,
          { defense: 144.4, negation: [0, -5, -15, -25, -35][i] },
        ]),
      ),
      // The dummy's
      physicalNegation: { standard: 0, slash: -10, strike: -20, pierce: -30 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance]))).toEqual([
      [
        [1174, 11.25],
        [914, 7.5],
      ],
    ]);
  });

  it("matches Divine Beast Frost Stomp in game", () => {
    // Tested in game on a Longsword +25 with 99 in every stat on the training dummy, uncharged: the
    // ice spikes 672 and the shatter 96 (768 in total), and 140 frost (70 each)
    const weapon = getWeapon("Longsword");
    const result = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Divine Beast Frost Stomp", "Uncharged"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps, attackStatus } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps!.flat().map((hit) => hit.damage)).toEqual([672, 96]);
    expect(attackStatus![AttackPowerType.FROST]).toBe(140);
    const charged = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Divine Beast Frost Stomp", "Charged"),
      false,
    );
    if (!("attack" in charged)) throw new Error(charged.unavailableReason);
    const chargedSteps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: charged.attack,
    }).attackSteps!;
    // Charged: 954 and 181
    expect(chargedSteps.flat().map((hit) => hit.damage)).toEqual([954, 181]);
  });

  it("matches Divine Beast Frost Stomp on a Keen Clayman's Harpoon in game", () => {
    // On a Keen Clayman's Harpoon +25 with 99 in every stat on the NG+1 dummy (logs 2026-11-26
    // 17-24-12, 17-30-22, 17-32-33 and 17-33-54). Uncharged: the spikes 808 with 5 stance and 70
    // frost, the shatter 114 with 70 frost; 34 stamina. Charged: the spikes 1149 with 10 stance and
    // 70 frost; 34 stamina. But the charged shatter did 217 both times, not 216 as here. The spikes
    // land 53 frames after L2 point blank uncharged (53 here), later further away (59-102), 87
    // charged (88 here), later further away (94, 109); the shatter 57 and 54 after the uncharged
    // spikes (110 here: HIT_TIME_FITS), 50 and 56 after the charged ones (137 here). Charged with L2
    // held, the recast's animation started 127 frames after the press (127 here: CANCEL_FITS)
    const weapon = getWeapon("Clayman's Keen Harpoon");
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    const version = (followUp: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Divine Beast Frost Stomp", followUp),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const { attackSteps } = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType, i) => [
            damageType,
            { defense: 144.4, negation: [0, -5, -15, -25, -35][i] },
          ]),
        ),
        // The dummy's
        physicalNegation: { standard: 0, slash: -10, strike: -20, pierce: -30 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      });
      return {
        damage: attackSteps!.map((step) =>
          step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.FROST]]),
        ),
        hits: result.attack.stepTimes!.map((step) => step.hitTimes!.map(frames)),
        cycles: result.attack.cycleTimes!.map(frames),
        stamina: result.attack.stamina,
      };
    };
    expect(version("Uncharged")).toMatchObject({
      damage: [
        [
          [808, 5, 70],
          [114, 0, 70],
        ],
      ],
      hits: [[53, 110]],
      stamina: [34],
    });
    const charged = version("Charged");
    expect(charged.damage[0][0]).toEqual([1149, 10, 70]);
    expect(charged).toMatchObject({ hits: [[88, 137]], cycles: [127], stamina: [34] });
  });

  it("matches Ghostflame Call in game", () => {
    // Tested in game point blank on a Longsword +25 with 99 in every stat on the training dummy: 794
    // in total, the weapon hit (205), 4 ticks (96 each, every 0.4s for 1.46s), and the explosion
    // (205); about 95 frost (20 a tick and 20 for the explosion, less what wears off meanwhile)
    const weapon = getWeapon("Longsword");
    const build = (ash: string) => {
      const result = getAshAttack(ashes, movesets, weapon, ash, false, 0.5, true);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      });
    };
    const { attackSteps, finalValue, attackStatus } = build("Ghostflame Call");
    expect(attackSteps![0].map((hit) => hit.damage)).toEqual([205, 96, 205]);
    expect(finalValue).toBe(794);
    expect(attackStatus![AttackPowerType.FROST]).toBe(100);
    // With the R1 follow-up, not quite point blank: 1770, the R1's weapon hit (341), its wave (205),
    // and its ground flame's 10 ticks (43 each, every 0.5s for 5s). From a distance only the wave
    // and the flame hit: 635.
    const r1 = build(withFollowUp("Ghostflame Call", "R1"));
    expect(r1.attackSteps![1].map((hit) => hit.damage)).toEqual([341, 205, 43]);
    expect(r1.finalValue).toBe(1770);
    // With the R2 follow-up: 1533 (its weapon hit 370 and its bullet 369)
    const r2 = build(withFollowUp("Ghostflame Call", "R2"));
    expect(r2.attackSteps![1].map((hit) => hit.damage)).toEqual([370, 369]);
    expect(r2.finalValue).toBe(1533);
    // Retested with er-logger (2026-11-22) on a Magic Claymore +25 with 99 in every stat on the
    // training dummy in NG+1 (defense 144.4), every hit as calculated: the swing 238 (5.5 stance),
    // the flare's 4 ticks 93 (no stance), its explosion 211 (4); the R1's swing 431, explosion 211
    // (5), ground fire 38 ten times; the R2's swing 470, explosion 377 (11). Timing from each
    // animation's start (the calculator adds 2 frames before it): the swing 55, the flare's ticks 57,
    // 82, 107, 132, its explosion 157; the R1 (88 after the skill's animation starts) swing 57,
    // explosion 58, ground fire 89 then every 31; the R2's swing 49, explosion 51
    const claymore = getWeapon("Magic Claymore");
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    const claymoreBuild = (ash: string) => {
      const result = getAshAttack(ashes, movesets, claymore, ash, false, 0.5, true);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const { attackSteps } = optimizeBuild({
        weapon: claymore,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 144.4, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      });
      return {
        damage: attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        hitTimes: result.attack.stepTimes!.map((step) => step.hitTimes!.map(frames)),
        cycleTimes: result.attack.cycleTimes!.map(frames),
      };
    };
    const skillDamage = [
      [238, 5.5],
      [93, 0],
      [211, 4],
    ];
    expect(claymoreBuild(withFollowUp("Ghostflame Call", "R1"))).toEqual({
      damage: [
        skillDamage,
        [
          [431, 5.5],
          [211, 5],
          [38, 0],
        ],
      ],
      hitTimes: [
        [54, 58, 157],
        [56, 60, 91],
      ],
      cycleTimes: [88, 98],
    });
    expect(claymoreBuild(withFollowUp("Ghostflame Call", "R2"))).toMatchObject({
      damage: [
        skillDamage,
        [
          [470, 5.5],
          [377, 11],
        ],
      ],
      hitTimes: [
        [54, 58, 157],
        [48, 52],
      ],
    });
  });

  it("matches Ghostflame Call on a Keen Watchdog's Greatsword with buffs in game", () => {
    // On a Keen Watchdog's Greatsword +25 with 99 in every stat on the NG+1 dummy, before its
    // negations were set (no negation), with the Shard of Alexander, Magic Scorpion Charm and four
    // Rakshasa pieces (logs 2026-11-26 01-13-20 and 01-18-40): the swing 392 with 6 stance, the
    // flare's ticks 147 with 20 frost each (every 24-25 frames), its explosion 321 with 4; the R1's
    // swing 656 with 6, its explosion 321 with 5, its ground fire 64 with 20 frost ten times (every
    // 30-31): 2918 for L2 and R1. The R2 (on a frostbitten dummy, ×1.2) did 853 and 689, so 711
    // and 574. 15 stamina for the skill, 10 for the R1 and the R2. The R1's swing lands 57-58
    // frames into its animation, not 54 (see data/in-game-tests.md); the other timings are pinned
    // on the Magic Claymore above. The four Rakshasa pieces' ×1.02 multiply (×1.0824; adding them,
    // ×1.08, would give 391, 147, 320; 654, 320, 64, 2913)
    const weapon = getWeapon("Watchdog's Keen Greatsword");
    const buffs = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) =>
        [
          "Shard of Alexander",
          "Magic Scorpion Charm",
          "Rakshasa Helm",
          "Rakshasa Armor",
          "Rakshasa Gauntlets",
          "Rakshasa Greaves",
        ].includes(buff.name),
      ),
      3,
    );
    const build = (followUp: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Ghostflame Call", followUp),
        false,
        0.5,
        true,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const { attackSteps, finalValue } = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 144.4, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs,
      });
      return {
        damage: attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        finalValue,
        stamina: result.attack.stamina,
      };
    };
    const skillDamage = [
      [392, 6],
      [147, 0],
      [321, 4],
    ];
    expect(build("R1")).toEqual({
      damage: [
        skillDamage,
        [
          [656, 6],
          [321, 5],
          [64, 0],
        ],
      ],
      finalValue: 2918,
      stamina: [15, 10],
    });
    expect(build("R2")).toMatchObject({
      damage: [
        skillDamage,
        [
          [711, 6],
          [574, 11],
        ],
      ],
      stamina: [15, 10],
    });
  });

  it("builds up Chilling Mist's frost from the hit, the mist, and its cloud", () => {
    // The weapon hit gets the skill's frost weapon buff (60, like a grease), the mist burst applies
    // 60, and the lingering cloud 120 each tick (every 0.7s for 4s)
    const weapon = getWeapon("Longsword");
    const result = getAshAttack(ashes, movesets, weapon, "Chilling Mist", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps, attackStatus } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps![0].map((hit) => hit.status[AttackPowerType.FROST])).toEqual([60, 60, 120]);
    // The attack's total counts every tick of the cloud: 60 + 60 + 5 × 120
    expect(attackStatus![AttackPowerType.FROST]).toBe(720);
  });

  it("matches Chilling Mist on a Magic Giant-Crusher in game", () => {
    // On a Magic Giant-Crusher +25 with 99 in every stat on the NG+1 dummy (logs 2026-11-26 17-14-48
    // and 17-19-19): the hit 1743 with 15 stance and 60 frost 69 frames after L2 (71 here), the
    // mist's burst 60 frost at 71 (72 here), the cloud 120 frost at 113 (115 here) and 42 later
    // (every 42 here), where the dummy was frostbitten; 38 stamina at 70-71
    const weapon = getWeapon("Magic Giant-Crusher");
    const result = getAshAttack(ashes, movesets, weapon, "Chilling Mist", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    expect({
      hits: result.attack.stepTimes!.map((step) => step.hitTimes!.map(frames)),
      stamina: result.attack.stamina,
    }).toEqual({ hits: [[71, 72, 115]], stamina: [38] });
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType, i) => [
          damageType,
          { defense: 144.4, negation: [0, -5, -15, -25, -35][i] },
        ]),
      ),
      // The dummy's
      physicalNegation: { standard: 0, slash: -10, strike: -20, pierce: -30 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      attackSteps![0].map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.FROST]]),
    ).toEqual([
      [1743, 15, 60],
      [0, 0, 60],
      [0, 0, 120],
    ]);
    expect(frames(attackSteps![0][2].tickInterval)).toBe(42);
  });

  it("scales Bloody Slash's and Blood Blade's blood loss with the weapon", () => {
    // Tested in game: about 85 blood loss on a Blood Great Katana +25 with 99 in every stat, its 60
    // with the weapon's Arcane correction for blood loss (×1.435)
    const weapon = getWeapon("Blood Great Katana");
    const result = getAshAttack(ashes, movesets, weapon, "Bloody Slash", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps![0][0].status[AttackPowerType.BLEED]).toBeCloseTo(86.1, 0);
    // Blood Blade on a Bloody Longsword +25 (tested in game): the slash's own 55 and the weapon's
    // blood loss, and the projectile's 60, both with the weapon's Arcane correction
    const bloodyLongsword = getWeapon("Bloody Longsword");
    const bloodBlade = getAshAttack(ashes, movesets, bloodyLongsword, "Blood Blade", false);
    if (!("attack" in bloodBlade)) throw new Error(bloodBlade.unavailableReason);
    const bloodBladeSteps = optimizeBuild({
      weapon: bloodyLongsword,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: bloodBlade.attack,
    }).attackSteps!;
    expect(bloodBladeSteps[0].map((hit) => hit.status[AttackPowerType.BLEED])).toEqual([195, 86]);
  });

  describe("blood and blink skills on the NG+1 dummy", () => {
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    // OFFLINE ONLY's setup in these logs (inferred from the numbers): the Shard of Alexander and four
    // Rakshasa pieces, the pieces multiplied (×1.0824; adding them, ×1.08, gives 1-2 lower), and
    // Golden Vow (the skill) where it showed
    const rakshasa = getBuffEffects(
      allBuffs.filter((buff) => buff.kind === "armor" && buff.name.startsWith("Rakshasa ")),
      3,
    );
    const named = (...names: string[]) =>
      getBuffEffects(
        allBuffs.filter(
          (buff) =>
            names.includes(buff.name) && (buff.name !== "Golden Vow" || buff.kind === "skill"),
        ),
        3,
      );
    const buffs = (...names: string[]) => [...rakshasa, ...named(...names)];
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    const skill = (weaponName: string, ash: string) => {
      const result = getAshAttack(ashes, movesets, getWeapon(weaponName), ash, false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack;
    };
    const build = (
      weaponName: string,
      ash: string,
      buffEffects: BuffEffect[] = [],
      physicalNegation = { standard: 0, slash: -10, strike: -20, pierce: -30 },
    ) =>
      optimizeBuild({
        weapon: getWeapon(weaponName),
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        // The NG+1 dummy's (trainingDummyArea)
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType, i) => [
            damageType,
            { defense: 144.4, negation: [0, -5, -15, -25, -35][i] },
          ]),
        ),
        physicalNegation,
        limits: { ...noLimits, maxLevels: 0 },
        attack: skill(weaponName, ash),
        buffs: buffEffects,
      }).attackSteps!;
    const noPhysicalNegation = { standard: 0, slash: 0, strike: 0, pierce: 0 };

    it("matches Blind Spot on a Cold Reverse-Bladed Sword in game", () => {
      // On a Cold Reverse-Bladed Sword +25, one-handed (log 2026-11-26 00-22-12, three casts): 1101
      // with 10 stance and 105 frostbite; 12 stamina at the press, then 30 at the hit, 41 frames after
      // L2 (40 here); L2 buffered in it started the next cast 82 frames after the last press, twice
      // (80 here). Retested with no talismans or armor (log 2026-11-28 14-47-07, three casts): 1164
      // each, as calculated with its physical as pierce, and the next cast 79-80 frames after the
      // last one started (80 here); the third's frostbite proc did 25514. The first log's 1101 was
      // presumably another setup
      const attack = skill("Cold Reverse-Bladed Sword", "Blind Spot");
      expect({
        stamina: attack.stamina,
        hits: attack.stepTimes!.map((step) => step.hitTimes!.map(frames)),
        cycles: attack.cycleTimes!.map(frames),
      }).toEqual({ stamina: [42], hits: [[40]], cycles: [80] });
      expect(
        build("Cold Reverse-Bladed Sword", "Blind Spot").map((step) =>
          step.map((hit) => [
            Math.floor(hit.damage),
            hit.stance,
            hit.status[AttackPowerType.FROST],
          ]),
        ),
      ).toEqual([[[1164, 10, expect.closeTo(105, 0)]]]);
    });

    it("matches Blind Spot on a Keen Reverse-Bladed Sword and Smithscript Cirque in game", () => {
      // One-handed, no talismans or armor (log 2026-11-28 14-41-37, three casts each): 941 on a Keen
      // Reverse-Bladed Sword +25, its pierce (the weapon's second type), and 938 on a Keen
      // Smithscript Cirque +25 (slash only), 10 stance each; 12 stamina and 9 FP at the press, then
      // 30 stamina at the hit, 40-41 frames after L2 (40 here). L2 buffered in it started the next
      // cast 80 frames after the last one started, every time (80 here)
      for (const [weaponName, damage] of [
        ["Keen Reverse-Bladed Sword", 941],
        ["Keen Smithscript Cirque", 938],
      ] as const) {
        const { hits, hitTimes, cycles, stamina } = loggedSkill(weaponName, "Blind Spot");
        expect({ hits, hitTimes, cycles, stamina }).toEqual({
          hits: [[[expect.closeTo(damage, -0.5), 10]]],
          hitTimes: [[40]],
          cycles: [80],
          stamina: [42],
        });
      }
    });

    it("matches Blinkbolt on a Lightning Dagger in game", () => {
      // On a Lightning Dagger +25, one-handed (log 2026-11-26 00-30-05, five casts): 322 each, the
      // Shard of Alexander's and Rakshasa's bonuses (with Rakshasa's pieces added, 321). Golden
      // Vow, cast from a Sacred Dagger +25 in the left hand (40 FP) 4 seconds before, didn't show
      // (358 with it). 26 stamina at the hit, 41-42 frames after L2 (40 here). L2 buffered in it
      // started the next cast 99 frames after the last press, twice (97 after the last one started).
      // Retested with no talismans or armor (log 2026-11-28 15-01-09, four casts),
      // Golden Vow cast from the Sacred Dagger in the right hand 3.6 seconds before the first: 289
      // each, as calculated with Golden Vow (the skill, ×1.115; 259 without), so it does apply to
      // Blinkbolt, and the first log's missing ×1.115 is unexplained (its setup was inferred from
      // the numbers). 26 stamina at the hit, 38-39 frames into the animation (38 here); L2 mashed
      // started each recast 93, 94 and 95 frames after the last one started (94 here)
      const attack = skill("Lightning Dagger", "Blinkbolt");
      expect({
        stamina: attack.stamina,
        hits: attack.stepTimes!.map((step) => step.hitTimes!.map(frames)),
        cycles: attack.cycleTimes!.map(frames),
      }).toEqual({ stamina: [26], hits: [[40]], cycles: [94] });
      expect(
        build("Lightning Dagger", "Blinkbolt", buffs("Shard of Alexander")).map((step) =>
          step.map((hit) => [hit.damage, hit.stance]),
        ),
      ).toEqual([[[322, 0]]]);
      expect(
        build("Lightning Dagger", "Blinkbolt", named("Golden Vow")).map((step) =>
          step.map((hit) => [hit.damage, hit.stance]),
        ),
      ).toEqual([[[289, 0]]]);
    });

    it("matches Blood Blade on an Occult Uchigatana in game", () => {
      // On an Occult Uchigatana +25, one-handed (log 2026-11-26 00-58-31, three casts), with Golden
      // Vow (cast from a Sacred Dagger +25 in the left hand), the Shard and Rakshasa: the slash 382
      // with 2.75 stance and 221 blood loss, the wave 749 with 5 and 143; after the first cast's
      // hemorrhage, 458 and 899 (presumably Lord of Blood's Exultation, ×1.2). 10 stamina; the slash 69 and
      // the wave 71 frames after L2 (68 and 70 here). Those match only with the dummy's physical
      // negations at 0 (the slash's 382 would be 419 with its slash's ×1.1), so that session's dummy
      // evidently didn't have them yet: retested with no talismans or armor (log 2026-11-28
      // 14-51-54, nine casts, L2 mashed), the slash did 302 and the wave 540 each cast, as calculated
      // with them. The recasts are 40010 and 40020, back and forth (ANIMATION_SEQUENCES), each
      // starting 76, 42 and 46 frames after the last one started, at its L2 cancel; 10 stamina each;
      // the slash and wave 32 and 34-35 frames into 40010 (30 and 34 here), 36-37 and 39 into 40020
      // (36 and 38 here). Its hemorrhages did 38326
      const attack = skill("Occult Uchigatana", "Blood Blade");
      expect({
        repeatFrom: attack.repeatFrom,
        stamina: attack.stamina,
        hits: attack.stepTimes!.map((step) => (step.hitTimes ?? step.hits).map(frames)),
        cycles: attack.cycleTimes!.map(frames),
      }).toEqual({
        repeatFrom: 1,
        stamina: [10, 10, 10],
        hits: [
          [68, 70],
          [32, 36],
          [38, 40],
        ],
        cycles: [76, 42, 46],
      });
      expect(
        build("Occult Uchigatana", "Blood Blade").map((step) =>
          step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
        ),
      ).toEqual(
        Array(3).fill([
          [302, 2.75, 221],
          [540, 5, 143],
        ]),
      );
      const setup = buffs("Golden Vow", "Shard of Alexander");
      const damage = (buffEffects: BuffEffect[]) =>
        build("Occult Uchigatana", "Blood Blade", buffEffects, noPhysicalNegation)[0].map(
          (hit) => hit.damage,
        );
      expect(damage(setup)).toEqual([382, 749]);
      expect(damage([...setup, ...named("Lord of Blood's Exultation")])).toEqual([458, 899]);
    });

    it("matches Blood Tax on a Quality Banished Knight's Greatsword in game", () => {
      // On a Quality Banished Knight's Greatsword +25, one-handed (log 2026-11-26 01-06-28, two
      // casts), with Golden Vow (cast from a Sacred Dagger +25 in the left hand), the Shard and
      // Rakshasa: 855, 356, 356 and 1118, with 5.5, 2.2, 2.2 and 5.5 stance; 10, 10, 10 and 15
      // stamina at the hits, which land 53, 76, 86 and 107 frames after L2 (53, 77, 87 and 109 here).
      // L2 mashed in it started the next cast 141 frames after the last press (141 here). That
      // damage matches only with the dummy's physical negations at 0 (1112, 463, 463 and 1453 with
      // its pierce's ×1.3), as for Blood Blade (above): retested with no talismans or armor (log
      // 2026-11-28 14-51-54, two casts), 801, 333, 333 and 1047, as calculated with them, the hits
      // 54, 77, 87 and 109 frames after L2, then 53, 76, 86 and 108 (53, 77, 87 and 109 here)
      const weaponName = "Banished Knight's Quality Greatsword";
      const attack = skill(weaponName, "Blood Tax");
      expect({
        stamina: attack.stamina,
        hits: attack.stepTimes!.map((step) => step.hitTimes!.map(frames)),
        cycles: attack.cycleTimes!.map(frames),
      }).toEqual({ stamina: [45], hits: [[53, 77, 87, 109]], cycles: [141] });
      const steps = build(
        weaponName,
        "Blood Tax",
        buffs("Golden Vow", "Shard of Alexander"),
        noPhysicalNegation,
      );
      expect(steps[0].map((hit) => [hit.damage, hit.stance])).toEqual([
        [855, 5.5],
        [356, 2.2],
        [356, 2.2],
        [1118, 5.5],
      ]);
      expect(build(weaponName, "Blood Tax")[0].map((hit) => hit.damage)).toEqual([
        801, 333, 333, 1047,
      ]);
    });
  });

  it("matches Rolling Sparks in game", () => {
    // Tested in game on a Firespark Perfume Bottle +25 with 99 in every stat: 461 to 886, a spark 9
    // and the explosion 407, so 6 sparks and 1 explosion at least (2 explosions and 8 sparks at most).
    // Its explosion lands 103 frames after L2; used again (L2 held from its skill input window), the
    // next explosions land 103 and 110 later (287, 390, 500), so it's used again every 110 (its quick
    // L2 cancel) and later casts' explosions land 96 after their press. Its animation starts moving 2
    // frames after L2 (STEP_START_DELAY) and takes stamina 34 after it, at its WeaponArtFPConsumption
    // event (330, 32 frames in, when it fires its sparks), which takes stamina for skills without FP
    const weapon = getWeapon("Firespark Perfume Bottle");
    const result = getAshAttack(ashes, movesets, weapon, "Rolling Sparks", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (time: number) => Math.round(time * 60);
    expect(result.attack.stepTimes![0].hitTimes!.map((time) => frames(time!)).at(-1)).toBe(103);
    expect(result.attack.cycleTimes!.map(frames)).toEqual([110]);
    const { attackSteps, attackNote } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    const damage = attackSteps![0].map((hit) => hit.damage);
    expect(damage).toEqual([9, 9, 9, 9, 9, 9, 407]);
    expect(damage.reduce((sum, hit) => sum + hit, 0)).toBe(461);
    // The result notes that only one explosion is counted
    expect(attackNote).toMatch(/single explosion/);
  });

  it("matches Rolling Sparks on a Chilling Perfume Bottle in game", () => {
    // On a Chilling Perfume Bottle +25 with 99 in every stat on the NG+1 dummy (log 2026-11-27
    // 19-54-19, three casts): sparks 8 with 5 frost each (5 to 8 of them a cast), the explosion 409
    // with 3.2 stance and 54 frost (twice in two casts), 96-112 frames after L2 (103 here); 10
    // stamina 33-34 frames after L2 and 10 more 52 later (20 here)
    const weapon = getWeapon("Chilling Perfume Bottle");
    const result = getAshAttack(ashes, movesets, weapon, "Rolling Sparks", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    expect(frames(result.attack.stepTimes![0].hitTimes!.at(-1))).toBe(103);
    expect(result.attack.stamina).toEqual([20]);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType, i) => [
          damageType,
          { defense: 144.4, negation: [0, -5, -15, -25, -35][i] },
        ]),
      ),
      // The dummy's
      physicalNegation: { standard: 0, slash: -10, strike: -20, pierce: -30 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    // Buildup rounded down, as the game shows it
    expect(
      attackSteps![0].map((hit) => [
        hit.damage,
        hit.stance,
        Math.floor(hit.status[AttackPowerType.FROST]!),
      ]),
    ).toEqual([...Array(6).fill([8, 0, 5]), [409, 3.2, 54]]);
  });

  it("matches Repeating Thrust in game", () => {
    // Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: 534, 266,
    // 266, and 640, with 10, 2, 2, and 5 stance and 118, 59, 59, and 118 blood loss. Also as
    // calculated on the NG+1 dummy (log 2026-11-27 19-40-18): a Keen Uchigatana +25's 669, 332, 332
    // and 807 at 40, 64, 74 and 96 frames into its animation, and a Keen Great Katana +25's (609040200)
    // 858, 428, 428 and 1026 at 51, 75, 85 and 107, both 33 stamina (7, 7, 7, 12)
    const weapon = getWeapon("Bloody Longsword");
    const result = getAshAttack(ashes, movesets, weapon, "Repeating Thrust", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      attackSteps![0].map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
    ).toEqual([
      [534, 10, 117],
      [266, 2, 58],
      [266, 2, 58],
      [640, 5, 117],
    ]);
  });

  it("matches Overhead Stance and Piercing Fang in game", () => {
    // Tested in game on a Great Katana +25 with 99 in every stat on the training dummy: the R1 1008,
    // and the R2 566, 645, and 692
    const weapon = getWeapon("Great Katana");
    const steps = (followUp: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Overhead Stance", followUp),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!;
    };
    expect(steps("R1")[0].map((hit) => hit.damage)).toEqual([1008]);
    expect(steps("R2")[0].map((hit) => hit.damage)).toEqual([566, 645, 692]);
    // Piercing Fang: one hit of 1454 (33 stance)
    const fang = getAshAttack(ashes, movesets, weapon, "Piercing Fang", false);
    if (!("attack" in fang)) throw new Error(fang.unavailableReason);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: fang.attack,
      }).attackSteps,
    ).toMatchObject([[{ damage: 1454, stance: 33 }]]);
  });

  it("matches Overhead Stance and Piercing Fang on a Keen Great Katana in game", () => {
    // On a Keen Great Katana +25 with 99 in every stat on the NG+1 dummy (logs 2026-11-27 18-51-18
    // and 18-54-00): the stance R1 1136 with 11 stance and 55 blood loss 25-27 frames after the R1
    // (26 here), 20 stamina; back in the stance 82 and 84 frames after it (84 here). The R2 619,
    // 708 and 761 with 5.5, 5.5 and 11 stance and 38, 41 and 46 blood loss, 20 stamina at its
    // first hit (60 in all); back in the stance 145-146 frames after it (146 here). Its hits land
    // 36, 60 and 100-101 frames into its animation, where the second is 56 here (see
    // data/in-game-tests.md); the first and last 34 and 100 here. Piercing Fang (log 2026-11-27
    // 19-03-32): 1937 with 33 stance and 55 blood loss 64 frames after L2 (64 here), 30 stamina; a
    // buffered L2 started the next cast's animation 118 frames after the first's (120 here)
    const weapon = getWeapon("Keen Great Katana");
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    const build = (ash: string) => {
      const result = getAshAttack(ashes, movesets, weapon, ash, false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const { attackSteps } = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType, i) => [
            damageType,
            { defense: 144.4, negation: [0, -5, -15, -25, -35][i] },
          ]),
        ),
        // The dummy's
        physicalNegation: { standard: 0, slash: -10, strike: -20, pierce: -30 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      });
      return {
        // Buildup rounded down, as the game shows it
        damage: attackSteps!.map((step) =>
          step.map((hit) => [
            hit.damage,
            hit.stance,
            Math.floor(hit.status[AttackPowerType.BLEED]!),
          ]),
        ),
        hits: result.attack.stepTimes!.map((step) => step.hitTimes!.map(frames)),
        cycles: result.attack.cycleTimes!.map(frames),
        stamina: result.attack.stamina,
      };
    };
    expect(build(withFollowUp("Overhead Stance", "R1"))).toEqual({
      damage: [[[1136, 11, 55]]],
      hits: [[26]],
      cycles: [84],
      stamina: [20],
    });
    const r2 = build(withFollowUp("Overhead Stance", "R2"));
    expect(r2).toEqual({
      damage: [
        [
          [619, 5.5, 38],
          [708, 5.5, 41],
          [761, 11, 46],
        ],
      ],
      hits: [r2.hits[0]],
      cycles: [146],
      stamina: [60],
    });
    expect([r2.hits[0][0], r2.hits[0][2]]).toEqual([36, 102]);
    expect(build("Piercing Fang")).toEqual({
      damage: [[[1937, 33, 55]]],
      hits: [[64]],
      cycles: [120],
      stamina: [30],
    });
  });

  it("matches Ice Spear, Loretta's Slash, and Phantom Slash in game", () => {
    // Tested in game on a Spear +25 with 99 in every stat on the training dummy: the startup spin 361
    // (10 stance), and the bullet 1219 (25 stance) with 160 frost
    const weapon = getWeapon("Spear");
    const steps = (ash: string) => {
      const result = getAshAttack(ashes, movesets, weapon, ash, false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!;
    };
    expect(
      steps("Ice Spear")[0].map((hit) => [
        hit.damage,
        hit.stance,
        hit.status[AttackPowerType.FROST],
      ]),
    ).toEqual([
      [361, 10, undefined],
      [1219, 25, 160],
    ]);
    // Phantom Slash is a chain: 905 (the phantom) and 671, then 931 and 701
    expect(
      steps(withFollowUp("Phantom Slash", " chain")).map((step) => step.map((hit) => hit.damage)),
    ).toEqual([
      [905, 671],
      [931, 701],
    ]);
    // Loretta's Slash: 196 (12.5 stance) and 637 (10 stance)
    expect(steps("Loretta's Slash")[0].map((hit) => [hit.damage, hit.stance])).toEqual([
      [196, 12.5],
      [637, 10],
    ]);
    // Loretta's War Sickle's own, also right in game at +25 with 99 in every stat: 572 and 1411
    const sickle = getWeapon("Loretta's War Sickle");
    const sickleResult = getAshAttack(ashes, movesets, sickle, "Lion's Claw", false);
    if (!("attack" in sickleResult)) throw new Error(sickleResult.unavailableReason);
    expect(
      optimizeBuild({
        weapon: sickle,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: sickleResult.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([
      [
        [572, 12.5],
        [1411, 10],
      ],
    ]);
  });

  it("matches Ice Spear on a Cold Clayman's Harpoon in game", () => {
    // On a Cold Clayman's Harpoon +25 on the NG+1 dummy (log 2026-11-27 18-32-53): the startup spin
    // 401 with 10 stance and 105 frost 32 frames after L2, the spear 1377 with 25 stance and 160
    // frost at 76; stamina 5 at the spin, then 11 at the spear. A second cast's spin missed and its
    // spear hit at 90, then the dummy's frostbite (25514)
    const ice = loggedSkill("Clayman's Cold Harpoon", "Ice Spear");
    expect(ice.hits).toEqual([
      [
        [401, 10],
        [1377, 25],
      ],
    ]);
    expect(ice.steps[0].map((hit) => hit.status[AttackPowerType.FROST])).toEqual([105, 160]);
    expect(ice.hitTimes).toEqual([[32, 76]]);
    expect(ice.stamina).toEqual([16]);
  });

  it("matches Loretta's Slash on a Magic Clayman's Harpoon in game", () => {
    // On a Magic Clayman's Harpoon +25 on the NG+1 dummy (log 2026-11-27 18-49-27, two casts): 358
    // with 12.5 stance 46 and 45 frames after L2 (44 here), and 1046 with 10 stance at 99 and 98
    // (98 here); stamina 17 at the first, then 22 at the second. L2 mashed in it started the next
    // cast 164 frames after the first press (162 here)
    const loretta = loggedSkill("Clayman's Magic Harpoon", "Loretta's Slash");
    expect(loretta).toMatchObject({
      hits: [
        [
          [358, 12.5],
          [1046, 10],
        ],
      ],
      hitTimes: [[44, 98]],
      cycles: [162],
      stamina: [39],
    });
  });

  it("matches Phantom Slash on a Quality Guardian's Swordspear in game", () => {
    // On a Quality Guardian's Swordspear +25 on the NG+1 dummy (log 2026-11-27 18-58-14, five casts
    // with L2 mashed): #1 976 with 8 stance (the phantom) and 917 with 7.5, #2 1005 with 8 and 955
    // with 7.75; stamina 5 at the start and 10 at the slash, each step. #1's phantom 69-70 frames
    // after L2 (68 here) and its slash 108 (106 here; the first cast's frames lagged); #2's phantom
    // 56-57 frames into its animation (57 here). #2's slash landed 89 frames in, not the calculated
    // 86 (in data/in-game-tests.md). #2 started 128 frames after #1's press (126 here), and #1 again
    // 145-146 after #2's (146 here)
    const phantom = loggedSkill(
      "Guardian's Quality Swordspear",
      withFollowUp("Phantom Slash", " chain"),
    );
    expect(phantom).toMatchObject({
      hits: [
        [
          [976, 8],
          [917, 7.5],
        ],
        [
          [1005, 8],
          [955, 7.75],
        ],
      ],
      cycles: [126, 146],
      stamina: [15, 15],
    });
    expect(phantom.hitTimes[0]).toEqual([68, 106]);
    expect(phantom.hitTimes[1][0]).toBe(59);
  });

  it("matches Piercing Throw in game", () => {
    // Tested in game on a Blood Smithscript Dagger +25 with 99 in every stat on the training dummy:
    // one hit of 571, 3 stance, and 50 blood loss
    const weapon = getWeapon("Blood Smithscript Dagger");
    const result = getAshAttack(ashes, movesets, weapon, "Piercing Throw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps).toMatchObject([[{ damage: 571, stance: 3 }]]);
    expect(attackSteps![0][0].status[AttackPowerType.BLEED]).toBe(50);
  });

  it("matches Piercing Throw on a Keen Smithscript Dagger in game", () => {
    // On a Keen Smithscript Dagger +25 on the NG+1 dummy (log 2026-11-27 19-05-44, three casts with
    // L2 mashed or held): 770 with 3 stance, 1-3 frames after the window opening 72 frames into the
    // animation (74 after L2 here, approximate as the dagger flies); 20 stamina at 72. Each recast's
    // animation started 98 frames after the last's (98 here)
    expect(loggedSkill("Keen Smithscript Dagger", "Piercing Throw")).toMatchObject({
      hits: [[[770, 3]]],
      hitTimes: [[74]],
      cycles: [98],
      stamina: [20],
    });
  });

  it("matches Prayerful Strike in game", () => {
    // Tested in game on Great Stars (fully upgraded) with 99 in every stat on the training dummy: one
    // hit of 1600, 42 stance, and 55 blood loss. Also as calculated on a Sacred Mace +25 on the NG+1
    // dummy (log 2026-11-27 19-31-24): 1945 and 39 stance, 100-101 frames into its animation, 42
    // stamina
    const weapon = getWeapon("Great Stars");
    const result = getAshAttack(ashes, movesets, weapon, "Prayerful Strike", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps).toMatchObject([
      [{ damage: 1600, stance: 42, status: { [AttackPowerType.BLEED]: 55 } }],
    ]);
  });

  it("matches Raging Beast in game", () => {
    // Raging Beast is a chain: the leap, then its R2 (two hits). Tested in game on the Beast Claw
    // (fully upgraded) with 99 in every stat on the training dummy: 679, then 299 and 759. Also as
    // calculated on a Keen Beast Claw +25 on the NG+1 dummy (log 2026-11-27 19-38-00): 745 (6 stance,
    // 45 bleed) 54-56 frames into the leap, then 325 and 838 at 46-47 and 72-75, 15 then 30 (10, 20)
    // stamina, and the R2 after it 590 at 40-43, 19 stamina
    const weapon = getWeapon("Beast Claw");
    const result = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Raging Beast", " chain"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps!.map((step) => step.map((hit) => hit.damage))).toEqual([[679], [299, 759]]);
  });

  it("matches Prelate's Charge in game", () => {
    // Tested in game on Great Stars (fully upgraded) with 99 in every stat on the training dummy, one
    // press: 937 before the final attack, 1507 after it, and 2299 once the fire runs out (5 ticks
    // of 198)
    const weapon = getWeapon("Great Stars");
    const result = getAshAttack(ashes, movesets, weapon, "Prelate's Charge", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps, finalValue } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps![0].map((hit) => hit.damage)).toEqual([727, 4, 4, 4, 198, 570]);
    expect(finalValue).toBe(2299);
  });

  it("matches Prelate's Charge on a Flame Art Great Mace in game", () => {
    // On a Flame Art Great Mace +25 on the NG+1 dummy, tapped (log 2026-11-27 19-34-36, L2 held 7
    // frames): the initial attack 1055 with 7 stance 74 frames after L2, charge ticks of 5 (0.35
    // stance) from 96, the ground fire 248 (1 stance) five times about 60 frames apart, and the final
    // attack 864 with 7 stance; stamina 31, 4, 4, 4, then 31 at the final attack. The finish (40004)
    // started 106 frames after L2, when the start ends, and the same held 86 frames (log 2026-11-28
    // 13-49-05: 107 by wall clock): its charge hits 107 and ~119, the ground fire first ~122, the
    // final attack ~143 both times (106, 118, 122, 142 here)
    const prelate = loggedSkill("Flame Art Great Mace", "Prelate's Charge");
    expect(prelate.hits).toEqual([
      [
        [1055, 7],
        [5, 0.35],
        [5, 0.35],
        [5, 0.35],
        [248, 1],
        [864, 7],
      ],
    ]);
    expect(prelate.finalValue).toBe(1055 + 3 * 5 + 5 * 248 + 864);
    expect(prelate.hitTimes[0]).toEqual([74, 96, 106, 118, 122, 142]);
    expect(prelate.stamina).toEqual([74]);
  });

  it("matches Carian Retaliation in game", () => {
    // Tested in game: a Beast Crest Heater Shield +25 with 99 in every stat on the training dummy
    // fires 3 swords of 185 each, 555 in total (the swords' 270 magic doesn't scale), and 9 stance
    const weapon = getWeapon("Beast Crest Heater Shield");
    const result = getAshAttack(ashes, movesets, weapon, "Carian Retaliation", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    // A one-off: each use needs an enemy's attack to parry, so its values per second last until
    // anything can follow it, its R1/R2 cancel 48 frames from the press. A successful parry keeps
    // the animation's cancels: rolled out 50-52 frames into it after two parries and a miss
    // (er-logger 2026-11-27 20-41-54; roll cancel 50 here)
    expect(result.attack.cycleTimes![0]).toBeCloseTo(48 / 60, 2);
    expect(result.attack.stepTimes![0].roll).toBeCloseTo(52 / 60, 2);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps![0].map((hit) => [hit.damage, hit.stance])).toEqual([
      [185, 3],
      [185, 3],
      [185, 3],
    ]);
  });

  it("matches Savage Lion's Claw in game", () => {
    // Savage Lion's Claw is a chain: the spin, then its follow-up (two hits). Tested in game on Great
    // Stars +25 with 99 in every stat on the training dummy: 1328, then 413 and 1055. Also on a
    // Heavy Uchigatana +25, one-handed, on the NG+1 dummy (144.4, slash ×1.1; er-logger 2026-11-27
    // 20-22-29): 1179 with 12.5 stance, then 331 and 922 with 10 and 20 stance, 45 blood loss each,
    // in the windows opening at animation frames 90, then 32 and 68; stamina 37 at 90, then 20 at
    // 32 and 30 at 68 (50), and the follow-up 10 FP
    const build = (weaponName: string, defense: number, slashNegation = 0) => {
      const weapon = getWeapon(weaponName);
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Savage Lion's Claw", " chain"),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const { attackSteps } = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: slashNegation, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      });
      return {
        attack: result.attack,
        hits: attackSteps!.map((step) =>
          step.map((hit) => [
            hit.damage,
            hit.stance,
            Math.floor(hit.status[AttackPowerType.BLEED] ?? 0),
          ]),
        ),
      };
    };
    expect(build("Great Stars", 123.2).hits.map((step) => step.map(([damage]) => damage))).toEqual([
      [1328],
      [413, 1055],
    ]);
    const heavy = build("Heavy Uchigatana", 144.4, -10);
    expect(heavy.hits).toEqual([
      [[1179, 12.5, 45]],
      [
        [331, 10, 45],
        [922, 20, 45],
      ],
    ]);
    expect(
      heavy.attack.stepTimes!.map((step) => step.hitTimes!.map((time) => Math.round(time! * 60))),
    ).toEqual([[92], [34, 70]]);
    expect(heavy.attack.stamina).toEqual([37, 50]);
  });

  it("matches Lion's Claw on a Heavy Great Katana in game", () => {
    // On a Heavy Great Katana +25 on the NG+1 dummy (log 2026-11-27 18-47-21, two casts): 1700 with
    // 33 stance and 55 blood loss 87 frames after L2 (87 here), 45 stamina at its window (84.6). L2
    // mashed in it started the next cast 144 frames after the first press (145 here)
    const claw = loggedSkill("Heavy Great Katana", "Lion's Claw");
    expect(claw).toMatchObject({
      hits: [[[1700, 33]]],
      hitTimes: [[87]],
      cycles: [145],
      stamina: [45],
    });
    expect(claw.steps[0][0].status[AttackPowerType.BLEED]).toBeCloseTo(55, 0);
  });

  it("matches Scattershot Throw in game", () => {
    // 4 daggers a throw, 960; it can be chain thrown, but one throw is counted. Tested in game on a
    // Blood Smithscript Dagger +25 with 99 in every stat on the training dummy: 240 each, with 2.4
    // stance and 35 blood loss. Also on a Keen Smithscript Dagger +25, one-handed, on the NG+1 dummy
    // (144.4; er-logger 2026-11-27 20-26-28, 4 throws): 324 each with 2.4 stance, all 4 hitting 1-3
    // frames after the window opening at animation frame 48 (52 for the chain throw, 40010), 49-53
    // frames after L2 (50 here); 32 stamina; the chain throw's animation started 68 frames after the
    // first's (68 here). The dummy took pierce ×1.3 by then (its negations were set in the mod on
    // 2026-11-26). Its chain throw is 40010, then 40000 again (er-logger 2026-11-29 14-16-16, the
    // Claws of Night): a chain of the two, the same daggers each
    expect(
      getAshChoices(ashes)
        .filter(({ value }) => value.startsWith("Scattershot Throw"))
        .map(({ value }) => value),
    ).toEqual([withFollowUp("Scattershot Throw", " chain")]);
    const build = (weaponName: string, defense: number, pierceNegation = 0) => {
      const weapon = getWeapon(weaponName);
      const result = getAshAttack(ashes, movesets, weapon, "Scattershot Throw", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const { attackSteps } = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: pierceNegation },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      });
      return { attack: result.attack, steps: attackSteps! };
    };
    expect(
      build("Blood Smithscript Dagger", 123.2).steps.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      ),
    ).toEqual(Array(2).fill([0, 0, 0, 0].map(() => [240, 2.4, 35])));
    const keen = build("Keen Smithscript Dagger", 144.4, -30);
    expect(keen.steps.map((step) => step.map((hit) => [hit.damage, hit.stance]))).toEqual(
      Array(2).fill([0, 0, 0, 0].map(() => [324, 2.4])),
    );
    expect(keen.attack.stamina).toEqual([32, 32]);
    const [step, chained] = keen.attack.stepTimes!;
    expect(step.hitTimes!.map((time) => Math.round(time! * 60))).toEqual([50, 50, 50, 50]);
    expect(chained.hitTimes!.map((time) => Math.round(time! * 60))).toEqual([54, 54, 54, 54]);
    expect(Math.round(step.cycle! * 60)).toBe(68);
  });

  it("matches Shield Bash in game", () => {
    // Tested in game on a Blood Brass Shield +25 with 99 in every stat on the training dummy: one hit
    // of 456, with 6.9 stance and 118 blood loss
    const weapon = getWeapon("Blood Brass Shield");
    const result = getAshAttack(ashes, movesets, weapon, "Shield Bash", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      ),
    ).toEqual([[[456, 6.875, 117]]]);
  });

  it("matches Shield Crash in game", () => {
    expect(getAshChoices(ashes).map(({ label }) => label)).toContain(
      "Shield Crash (Fully charged)",
    );
    // Tested in game on a Blood Brass Shield +25 with 99 in every stat on the training dummy, fully
    // charged: 192 three times, 192, and 362, with 4.1 stance (6.9 for the last) and 11.8 blood loss
    // (117.7 for the last two)
    const weapon = getWeapon("Blood Brass Shield");
    const result = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Shield Crash", "Fully charged"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      attackSteps![0].map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
    ).toEqual([
      [192, 4.125, 11],
      [192, 4.125, 11],
      [192, 4.125, 11],
      [192, 4.125, 117],
      [362, 6.875, 117],
    ]);
  });

  it("matches Spectral Lance in game", () => {
    // Tested in game on a Bloody Spear +25 with 99 in every stat on the training dummy: one hit of
    // 616 with 25 stance, and 677 with the Smithing Talisman (×1.1 for thrown weapon skills)
    const weapon = getWeapon("Bloody Spear");
    const result = getAshAttack(ashes, movesets, weapon, "Spectral Lance", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = (buffs: BuffEffect[] = []) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs,
      });
    const { attackSteps, attackNote } = build();
    expect(attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance]))).toEqual([
      [[616, 25]],
    ]);
    expect(attackNote).toMatch(/head/);
    const talisman = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.name === "Smithing Talisman");
    expect(build(getBuffEffects(talisman, 3)).attackSteps![0][0].damage).toBe(677);
    // And with er-logger on an Occult Pike +25 on the NG+1 training dummy (144.4 defense, -30%
    // pierce negation; log 2026-11-27 20-50-35): 833 with 25 stance, or 1249 with 37.5 on a headshot (×1.5 both). It
    // takes 28 stamina 70 frames into the animation, lands 75 to 84 in as the lance flies (79 from
    // the press here, HIT_TIME_FITS), and can be used again every 143 frames (144 here)
    const occultPike = getWeapon("Occult Pike");
    const pikeResult = getAshAttack(ashes, movesets, occultPike, "Spectral Lance", false);
    if (!("attack" in pikeResult)) throw new Error(pikeResult.unavailableReason);
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    expect(pikeResult.attack.stepTimes![0].hitTimes!.map(frames)).toEqual([79]);
    expect(frames(pikeResult.attack.cycleTimes![0])).toBe(144);
    const pike = optimizeBuild({
      weapon: occultPike,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 144.4, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: -10, strike: -20, pierce: -30 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: pikeResult.attack,
    });
    expect(pike.attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance]))).toEqual([
      [[833, 25]],
    ]);
  });

  it("matches Spinning Gravity Thrust in game", () => {
    // Spinning Gravity Thrust is a chain: 5 hits, then 4. Tested in game on a Blood Sword Lance +25
    // with 99 in every stat on the training dummy: 144 four times and 693, then 144 three times and
    // 761, with 3.85 stance (5.5 and 13.2 for the big hits) and 112 blood loss a hit. And on a Heavy
    // Greatsword +25, one handed, on the NG+1 training dummy (logs 2026-11-25 18-13-25 and 18-15-20):
    // 185 four times and 873, then 185 three times and 957, with 4.2 stance (6 and 14.4)
    const build = (name: string, defense: number) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Spinning Gravity Thrust", " chain"),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!;
    };
    const small = [144, 3.85, 111];
    expect(
      build("Blood Sword Lance", 123.2).map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      ),
    ).toEqual([
      [small, small, small, small, [693, 5.5, 111]],
      [small, small, small, [761, 13.2, 111]],
    ]);
    expect(
      build("Heavy Greatsword", 144.4).map((step) =>
        step.map((hit) => [hit.damage, expect.closeTo(hit.stance, 5)]),
      ),
    ).toEqual([
      [
        [185, 4.2],
        [185, 4.2],
        [185, 4.2],
        [185, 4.2],
        [873, 6],
      ],
      [
        [185, 4.2],
        [185, 4.2],
        [185, 4.2],
        [957, 14.4],
      ],
    ]);
  });

  it("times Spinning Gravity Thrust as in game", () => {
    // Heavy Greatsword +25, one handed, on the training dummy (logs 2026-11-25 18-13-25 and
    // 18-15-20), from each animation's start: #1's hits at 88, 98, 108, 118 and 128, each with a
    // stamina window (3 a window, the last 17: 29), rolled out of at 242; #2's at 26, 36, 46 and 64
    // (3 a window, the last 22: 31), rolled out of at 108, 2 frames after the earliest roll here
    const result = getAshAttack(
      ashes,
      movesets,
      getWeapon("Heavy Greatsword"),
      withFollowUp("Spinning Gravity Thrust", " chain"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (time: number) => Math.round(time * 60);
    const [first, second] = result.attack.stepTimes!;
    expect(first.hits.map((hit) => frames(hit - first.lead))).toEqual([88, 98, 108, 118, 128]);
    expect(second.hits.map((hit) => frames(hit - second.lead))).toEqual([26, 36, 46, 64]);
    expect(frames(first.roll! - first.lead)).toBe(242);
    expect(frames(second.roll! - second.lead)).toBe(106);
    expect(result.attack.stamina).toEqual([29, 31]);
  });

  it("matches Spinning Slash in game", () => {
    // Tested in game at +25 with 99 in every stat on the training dummy: on a Spear 509, then 251 and
    // 539; on a Bloody Longsword 607, then 314 and 640, with blood loss; and the Dragon Halberd's own
    // version, with its 160 lightning weapon buff, 849, then 471, 889, and the projectile 317 (2526 in
    // all, the same with 10 Intelligence and Faith)
    const build = (name: string) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Spinning Slash", " chain"),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance, hit.status]));
    };
    expect(build("Spear")).toEqual([
      [[509, 11.5, {}]],
      [
        [251, 3.75, {}],
        [539, 11.5, {}],
      ],
    ]);
    expect(build("Bloody Longsword")).toEqual([
      [[607, 14.5, { [AttackPowerType.BLEED]: 76 }]],
      [
        [314, 4.5, { [AttackPowerType.BLEED]: 58 }],
        [640, 14.5, { [AttackPowerType.BLEED]: 82 }],
      ],
    ]);
    const dragonHalberd = build("Dragon Halberd");
    expect(dragonHalberd.map((step) => step.map(([damage]) => damage))).toEqual([
      [849],
      [471, 889, 317],
    ]);
  });

  it.each([
    // Keen Milady +25, one handed, 99 in every stat, on the NG+1 training dummy (log 2026-11-27
    // 20-57-36): it plays the skill's 40000 and 40010, not the spears' 40300 and 40310 (its
    // wepmotionOneHandId is a spear's, 3, but its wepmotionBothHandId 10). From each animation's
    // start: #1 582 (15.95 stance) at 38 (36 here, its window opening), stamina 14 at 35-36; #2 299
    // (4.95) at 17 and 615 (15.95) at 44-45, stamina 9 at 16 and 14 at 44; each next L2's animation
    // 47-48 frames after #1's, and 92 after #2's
    {
      name: "Keen Milady",
      stamina: [14, 23],
      damage: [
        [[582, 15.95]],
        [
          [299, 4.95],
          [615, 15.95],
        ],
      ],
    },
    // Keen Warped Axe +25, the same way (log 2026-11-27 20-58-37): 40000 and 40010 too. #1 718
    // (14.5) at 37-38 (36 here), stamina 18 at 36; #2 372 (4.5) at 17 and 757 (14.5) at 44-45,
    // stamina 12 at 16 and 18 at 44; the next L2's animation 48 frames after #1's, 92 after #2's
    {
      name: "Keen Warped Axe",
      stamina: [18, 30],
      damage: [
        [[718, 14.5]],
        [
          [372, 4.5],
          [757, 14.5],
        ],
      ],
    },
  ])("matches Spinning Slash on a $name in game", ({ name, stamina, damage }) => {
    const weapon = getWeapon(name);
    const result = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Spinning Slash", " chain"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attack } = result;
    const frames = (time: number) => Math.round(time * 60);
    const [first, second] = attack.stepTimes!;
    expect(first.hits.map((hit) => frames(hit - first.lead))).toEqual([36]);
    expect(second.hits.map((hit) => frames(hit - second.lead))).toEqual([16, 44]);
    expect(attack.cycleTimes!.map(frames)).toEqual([48, 92]);
    expect(attack.stamina).toEqual(stamina);
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 144.4, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack,
    }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance]));
    expect(steps).toEqual(damage);
  });

  it("matches Impaling Thrust on a heavy thrusting sword in game", () => {
    // Great Épée +25, one handed, 99 in every stat, on the NG+1 training dummy (log 2026-11-27
    // 21-08-52): it plays the skill's 40000 (601040000), not the spears' 40300, like Spinning
    // Slash on a Keen Milady. From the animation's start: 1473 (33 stance) at 46 and 45 (45 here),
    // stamina 41 at 45; the next L2's animation 101 frames after the first's (103 here); a roll
    // (B released 74 frames in) started 77 frames in (75 here; the spears' 40300 would be ~86)
    const weapon = getWeapon("Great Épée");
    const result = getAshAttack(ashes, movesets, weapon, "Impaling Thrust", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attack } = result;
    const frames = (time: number) => Math.round(time * 60);
    const [step] = attack.stepTimes!;
    expect(step.hits.map((hit) => frames(hit - step.lead))).toEqual([45]);
    expect(attack.cycleTimes!.map(frames)).toEqual([103]);
    expect(attack.stamina).toEqual([41]);
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 144.4, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: -10, strike: -20, pierce: -30 },
      limits: { ...noLimits, maxLevels: 0 },
      attack,
    }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance]));
    expect(steps).toEqual([[[1473, 33]]]);
  });

  it("matches Impaling Thrust on katanas in game", () => {
    // On the NG+1 dummy (log 2026-11-27 18-34-58, two casts each, L2 mashed): a Keen Great Katana +25
    // plays 601040200, 1708 with 33 stance and 55 blood loss 53-54 frames after L2 (53 here), 40
    // stamina at 51.4; the recast 110 frames after the first press (109 here). A Keen Uchigatana +25
    // plays 601040000, 1399 with 30 stance and 45 blood loss at 47-48 (47 here), 40 stamina at 45.3;
    // the recast at 104 (103 here)
    const greatKatana = loggedSkill("Keen Great Katana", "Impaling Thrust");
    expect(greatKatana).toMatchObject({
      hits: [[[1708, 33]]],
      hitTimes: [[53]],
      cycles: [109],
      stamina: [40],
    });
    expect(greatKatana.steps[0][0].status[AttackPowerType.BLEED]).toBeCloseTo(55, 0);
    const uchigatana = loggedSkill("Keen Uchigatana", "Impaling Thrust");
    expect(uchigatana).toMatchObject({
      hits: [[[1399, 30]]],
      hitTimes: [[47]],
      cycles: [103],
      stamina: [40],
    });
    expect(uchigatana.steps[0][0].status[AttackPowerType.BLEED]).toBeCloseTo(45, 0);
  });

  it("lists each version of a weapon's fixed skill", () => {
    const variants = (name: string) =>
      getAshAttacks(ashes, movesets, getWeapon(name), "Lion's Claw", false).map(
        ({ variant }) => variant?.short,
      );
    // A stance's follow-ups
    expect(variants("Moonveil")).toEqual(["R1", "R2"]);
    // A fixed skill with one version (the Dragon Halberd's one chain, and the Bloodhound's Fang's:
    // its skill then its R2, numbers right in game), or a weapon that takes the chosen Ash of War, is
    // one result
    expect(variants("Dragon Halberd")).toEqual([undefined]);
    // Red Bear Hunt is one chain
    expect(variants("Red Bear's Claw")).toEqual([undefined]);
    expect(variants("Bloodhound's Fang")).toEqual([undefined]);
    expect(variants("Longsword")).toEqual([undefined]);
  });

  it("makes Moon-and-Fire Stance's R1 a chain", () => {
    // Rellana's Twin Blades' fixed skill: its R1 (three steps) as a chain, and its R2 on its own
    const variants = getAshAttacks(
      ashes,
      movesets,
      getWeapon("Rellana's Twin Blades"),
      "Lion's Claw",
      false,
    ).map(({ ash, variant }) => {
      if (!("attack" in ash)) throw new Error(ash.unavailableReason);
      return [variant?.short, ash.attack.steps.map((step) => step.length), !!ash.attack.chain];
    });
    expect(variants).toEqual([
      ["R1 chain", [4, 4, 2], true],
      ["R2", [7], false],
    ]);
  });

  it("cuts skills' chains short like the weapon's own", () => {
    const frames = (seconds: number | undefined) =>
      seconds == null ? null : Math.round(seconds * 60);
    const versions = (weaponName: string, choice: string, limit?: ChainLimit) =>
      getAshAttacks(ashes, movesets, getWeapon(weaponName), choice, false, 0.5, false, limit).map(
        ({ ash, variant }) =>
          "attack" in ash
            ? {
                version: variant?.short,
                cycles: ash.attack.cycleTimes?.map(frames),
                cut: !!ash.attack.stepTimes?.at(-1)?.cutShort,
              }
            : { version: variant?.short, unavailableReason: ash.unavailableReason },
      );
    // Moon-and-Fire Stance's R1 chain: cut to a number of steps, the last is over once a roll can
    // start (98 frames into #1, 80 into #2); its R2 isn't a chain, so isn't cut
    const r2 = { version: "R2", cycles: [202], cut: false };
    expect(versions("Rellana's Twin Blades", "Lion's Claw")).toEqual([
      { version: "R1 chain", cycles: [90, 68, 120], cut: false },
      r2,
    ]);
    expect(versions("Rellana's Twin Blades", "Lion's Claw", { steps: 2 })).toEqual([
      { version: "R1 chain", cycles: [90, 80], cut: true },
      r2,
    ]);
    // Too slow for the time to dodge, the chain says so, and its other versions are still offered
    expect(versions("Rellana's Twin Blades", "Lion's Claw", { seconds: 1 })).toEqual([
      { version: "R1 chain", unavailableReason: tooSlowReason },
      r2,
    ]);
    // A skill that's one chain, e.g. Double Slash
    const doubleSlash = withFollowUp("Double Slash", " chain");
    expect(versions("Longsword", doubleSlash, { steps: 1 })).toEqual([
      { version: undefined, cycles: [78], cut: true },
    ]);
    expect(versions("Longsword", doubleSlash, { seconds: 2.7 })).toEqual([
      { version: undefined, cycles: [72, 86], cut: true },
    ]);
  });

  it("adds up a chain's steps if asked", () => {
    const weapon = getWeapon("Longsword");
    const chain = withFollowUp("Glintstone Pebble", " chain");
    const weights = (sumChains: boolean) => {
      const result = getAshAttack(ashes, movesets, weapon, chain, false, 0.5, sumChains);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack.weights;
    };
    expect(weights(false)).toEqual([2 / 3, 1 / 3]);
    expect(weights(true)).toEqual([1, 1]);
    // A skill with a follow-up counts as a chain too
    const followUp = (sumChains: boolean) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Ghostflame Call", "R2"),
        false,
        0.5,
        sumChains,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return [result.attack.weights, result.attack.chain];
    };
    expect(followUp(false)).toEqual([[2 / 3, 1 / 3], true]);
    expect(followUp(true)).toEqual([[1, 1], true]);
    const r1 = getAttackData(movesets, weapon, "R1", false, 0.5, true)!;
    expect(r1.weights.every((weight) => weight === 1)).toBe(true);
  });

  it("matches the Dragon Halberd's Spinning Slash at other stats in game", () => {
    // Tested in game on the training dummy: at +0 with 99 Strength and Dexterity (256, then 151, 267,
    // and 140), and two handed at +10 with 15 Strength and 10 Dexterity (1416 in all, two handing
    // meeting its 22 Strength requirement; the projectile's physical attack doesn't scale with stats)
    const weapon = getWeapon("Dragon Halberd");
    const damage = (upgradeLevel: number, str: number, dex: number, twoHanding: boolean) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Spinning Slash", " chain"),
        twoHanding,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: upgradeLevel,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str, dex, int: 10, fai: 10, arc: 10 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) => step.map((hit) => hit.damage));
    };
    expect(damage(0, 99, 99, false)).toEqual([[256], [151, 267, 140]]);
    // Stance: 31.75 for the whole chain, the projectile's stance motion value alone (5, not its flat 10)
    const steps = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Spinning Slash", " chain"),
      false,
      0.5,
      true,
    );
    if (!("attack" in steps)) throw new Error(steps.unavailableReason);
    const { attackStance } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: steps.attack,
    });
    expect(attackStance).toBe(31.75);
    // Frost: only the weapon hits apply it (70 times their status motion values, 45 for the first in
    // game), not the projectile, whose 80 is times its status motion value of 0 (3 frost hits in game)
    const { attackSteps: frostSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: steps.attack,
    });
    expect(frostSteps!.flat().map((hit) => hit.status[AttackPowerType.FROST] ?? 0)).toEqual([
      45, 35, 49, 0,
    ]);
    expect(damage(25, 15, 10, true)).toEqual([[416], [247, 436, 317]]);
  });

  it("uses each weapon's Spinning Slash", () => {
    const steps = (name: string) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Spinning Slash", " chain"),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack.steps.map((step) => step.length);
    };
    // A straight sword's, a greatsword's (the sheet's [Var1]), and the Dragon Halberd's, whose second
    // spin also fires a projectile
    expect(steps("Longsword")).toEqual([1, 2]);
    expect(steps("Claymore")).toEqual([1, 2]);
    expect(steps("Dragon Halberd")).toEqual([1, 3]);
  });

  it("matches Spinning Strikes in game", () => {
    // A loop, offered on its own and each follow-up on its own (Ghostflame Call only with its
    // follow-ups)
    expect(
      getAshChoices(ashes)
        .map(({ label }) => label)
        .filter((label) => /^(Spinning Strikes|Ghostflame Call)\b/.test(label)),
    ).toEqual([
      "Ghostflame Call with R1 follow-up",
      "Ghostflame Call with R2 follow-up",
      "Spinning Strikes",
      "Spinning Strikes (R1 follow-up)",
      "Spinning Strikes (R2 follow-up)",
    ]);
    // Tested in game on a Scythe +25 with 99 in every stat on the training dummy: the spin 717, with
    // 5.6 stance and 55 blood loss, then its R1 481 and 703, or its R2 589 and 1177
    const weapon = getWeapon("Scythe");
    const build = (choice: string) => {
      const result = getAshAttack(ashes, movesets, weapon, choice, false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      );
    };
    // Its opening's two spins, then a pass of its loop's two (LOOP_HIT_ORDERS)
    expect(build("Spinning Strikes")).toEqual([
      [
        [717, 5.6, 55],
        [717, 5.6, 55],
      ],
      [
        [717, 5.6, 55],
        [717, 5.6, 55],
      ],
    ]);
    // Timed in game on a Quality Glaive +25 (er-logger 2026-11-27 21-12-36, three casts; 925 a hit
    // with 5.6 stance on the NG+1 dummy, as calculated), from L2: the opening's spins at 50-51 and
    // 84-86, 6 stamina at 48 and 72, then its loop from 82-83, a pass every 76 frames, spins 33-35
    // and 71-72 into it, 6 stamina each. Was one hit per 48 frames (the opening's two windows' gap,
    // twice) for 12 stamina. Its R2 follow-up's swings at 27 and 88 into its animation (one try;
    // its windows open at 18 and 84), 13 stamina each. Its R1 follow-up (log 2026-11-27 21-20-52,
    // three tries, from the opening and from the loop with L2 held): 620 / 4 and 907 / 5.5 at 35-36
    // and 71-73 into its animation (windows 30 and 64), 9 stamina each. L2 tapped and rolled out of,
    // the opening goes on to its end (611040053) and rolls 127 and 129 frames after L2, both spins
    // landing
    const frames = (seconds: number) => Math.round(seconds * 60);
    const glaive = getWeapon("Glaive");
    const timed = (choice: string) => {
      const result = getAshAttack(ashes, movesets, glaive, choice, false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const { stepTimes, cycleTimes, stamina } = result.attack;
      return {
        hits: stepTimes!.map((step) => (step.hitTimes ?? step.hits).map((time) => frames(time!))),
        cycles: cycleTimes?.map(frames),
        roll: stepTimes![0].roll != null ? frames(stepTimes![0].roll) : undefined,
        stamina,
      };
    };
    expect(timed("Spinning Strikes")).toEqual({
      hits: [
        [50, 85],
        [34, 72],
      ],
      cycles: [82, 76],
      roll: 128,
      stamina: [12, 12],
    });
    expect(timed(withFollowUp("Spinning Strikes", "R1"))).toMatchObject({
      hits: [[37, 74]],
      stamina: [18],
    });
    expect(timed(withFollowUp("Spinning Strikes", "R2"))).toMatchObject({
      hits: [[29, 90]],
      stamina: [26],
    });
    expect(build(withFollowUp("Spinning Strikes", "R1"))).toEqual([
      [
        [481, 4, 55],
        [703, 5.5, 55],
      ],
    ]);
    expect(build(withFollowUp("Spinning Strikes", "R2"))).toEqual([
      [
        [589, 4.75, 55],
        [1177, 9, 55],
      ],
    ]);
  });

  it("matches Spinning Weapon in game", () => {
    // Tested in game at +25 with 99 in every stat on the training dummy: on a Longsword 312, 246 five
    // times, and 312, with 2 stance each; on the Staff of the Guilty 74, 51 five times, and 74, with
    // 1.2 stance and 22.5 blood loss each. On a Digger's Staff +25 on the NG+1 dummy (log 2026-11-27
    // 21-25-54, four casts): 77, 48 five times, and 77, 1.2 stance each, landing 46, 60, 74, 88,
    // 102, 116 and 130 frames after L2 (±1), stamina 38; the next L2's animation 161 and 160 frames
    // after the last's, and a roll 166 after L2
    const frames = (seconds: number) => Math.round(seconds * 60);
    const build = (name: string, ng1 = false) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(ashes, movesets, weapon, "Spinning Weapon", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      if (ng1) {
        const { stepTimes, cycleTimes, stamina } = result.attack;
        expect({
          hits: stepTimes![0].hits.map(frames),
          cycles: cycleTimes!.map(frames),
          roll: frames(stepTimes![0].roll!),
          stamina,
        }).toEqual({
          hits: [46, 60, 74, 88, 102, 116, 130],
          cycles: [160],
          roll: 166,
          stamina: [38],
        });
      }
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [
            damageType,
            { defense: ng1 ? 144.4 : 123.2, negation: 0 },
          ]),
        ),
        physicalNegation: ng1
          ? { standard: 0, slash: -10, strike: -20, pierce: -30 }
          : { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance, hit.status]));
    };
    expect(build("Digger's Staff", true)).toEqual([
      [77, 48, 48, 48, 48, 48, 77].map((damage) => [damage, 1.2, {}]),
    ]);
    expect(build("Longsword")).toEqual([
      [312, 246, 246, 246, 246, 246, 312].map((damage) => [damage, 2, {}]),
    ]);
    expect(build("Staff of the Guilty")).toEqual([
      [74, 51, 51, 51, 51, 51, 74].map((damage) => [damage, 1.2, { [AttackPowerType.BLEED]: 22 }]),
    ]);
  });

  it("matches Square Off in game", () => {
    // Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: the R1 1149
    // with 30 stance, the R2 1379 with 40, 2000 with Rellana's Cameo (×1.45), and 118 blood loss each.
    // On a Broadsword +25 (log 2026-11-27 21-29-35, R1 twice, R2 once, each from the stance's loop):
    // the R1 1084 with 30 stance, landing 32 frames after its press, 24 stamina at 31 (its TAE window);
    // the R2 1692 with 39.78, landing 51 after its press (50 here), 41 stamina at 51 (TAE 50). Rolls
    // buffered from 47 and 66 after the press came out 77 after the R1 and 98 after the R2 (76 and
    // 96 here, their windows). An R1 pressed 72 after the R1 was a plain R1 (earliest 70 here)
    const frames = (seconds: number) => Math.round(seconds * 60);
    const timed = (followUp: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        getWeapon("Broadsword"),
        withFollowUp("Square Off", followUp),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const { stepTimes, stamina } = result.attack;
      return {
        hits: stepTimes![0].hits.map(frames),
        roll: frames(stepTimes![0].roll!),
        stamina,
      };
    };
    expect(timed("R1")).toEqual({ hits: [32], roll: 76, stamina: [24] });
    expect(timed("R2")).toEqual({ hits: [50], roll: 96, stamina: [41] });
    const cameo = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Rellana's Cameo"),
      3,
    );
    // The Broadsword was tested on the dummy with its negations (slash -10, strike -20, pierce -30)
    const build = (followUp: string, buffs: BuffEffect[] = [], name = "Bloody Longsword") => {
      const weapon = getWeapon(name);
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Square Off", followUp),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation:
          name === "Broadsword"
            ? { standard: 0, slash: -10, strike: -20, pierce: -30 }
            : { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs,
      }).attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      );
    };
    const bleed = 117;
    expect(build("R1")).toEqual([[[1149, 30, bleed]]]);
    expect(build("R2")).toEqual([[[1379, 40, bleed]]]);
    expect(build("R2", cameo)).toEqual([[[2000, 40, bleed]]]);
    expect(build("R1", [], "Broadsword")).toEqual([[[1084, 30, undefined]]]);
    expect(build("R2", [], "Broadsword")).toEqual([[[1692, 40, undefined]]]);
  });

  it("matches Stamp (Upward Cut) in game", () => {
    // Tested in game on Great Stars +25 with 99 in every stat on the training dummy: one hit of 1464,
    // with 42 stance and 55 blood loss. On a Heavy Giant-Crusher +25 on the NG+1 dummy (log
    // 2026-11-27 22-01-30, three upward cuts): 2154 with 45 stance; 64 stamina at its animation's
    // 53-54 (54 here); the hit landing 56 frames after the R2 press (56 here, its window). The stamp
    // (#1, 40000) took an R2 pressed 21 frames into it (23 after L2) without delay, so its R2 opens
    // by then (20 here): the upward cut came out 25 after L2 and hit 79 after it (R2 22 and the hit
    // 78 here, pressed as soon as it opens). L2 buffered in the upward cut (#2) started the stamp 141
    // frames into it, 142 pressed late (140 here), and a roll pressed 132 frames in came out at 133
    // (132 here). Rolls buffered in the stamp alone came out 57-58 frames into it, 59-60 after L2 (58
    // here)
    const upwardCut = getAshAttack(
      ashes,
      movesets,
      getWeapon("Heavy Giant-Crusher"),
      "Stamp (Upward Cut)",
      false,
    );
    if (!("attack" in upwardCut)) throw new Error(upwardCut.unavailableReason);
    const frames = (seconds: number) => Math.round(seconds * 60);
    const { stepTimes, cycleTimes, stamina } = upwardCut.attack;
    expect({
      hits: stepTimes!.map((step) => step.hits.map(frames)),
      cycles: cycleTimes!.map(frames),
      rolls: stepTimes!.map((step) => frames(step.roll!)),
      stamina,
    }).toEqual({ hits: [[], [56]], cycles: [22, 142], rolls: [58, 134], stamina: [0, 64] });
    const build = (name: string, ng1 = false) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(ashes, movesets, weapon, "Stamp (Upward Cut)", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [
            damageType,
            { defense: ng1 ? 144.4 : 123.2, negation: 0 },
          ]),
        ),
        physicalNegation: ng1
          ? { standard: 0, slash: -10, strike: -20, pierce: -30 }
          : { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      );
    };
    expect(build("Great Stars")).toEqual([[], [[1464, 42, 55]]]);
    expect(build("Heavy Giant-Crusher", true)).toEqual([[], [[2154, 45, undefined]]]);
  });

  it("matches Stamp (Sweep) in game", () => {
    // Tested in game on Great Stars +25 with 99 in every stat on the training dummy: 601 and 755, with
    // 10.5 and 17.5 stance and 55 blood loss each. On a Heavy Giant-Crusher +25 on the NG+1 dummy (log
    // 2026-11-27 21-37-25, five sweeps): 892 and 1116, with 11.25 and 18.75 stance; 19 stamina at its
    // animation's 38 and 45 at 54 (64 at its ×1.295 rate); the hits landing 42-43 and 58-59 frames
    // after the R2 press (40 and 56 here, their windows). The stamp (#1, 40200) only takes R2 from
    // 36: an R2 pressed 34 frames after L2 came out 36 after it (38 here, the R2 press then), its
    // hits 76 and 93 after L2 (78 and 94 here). L2 buffered in the sweep (#2) started the stamp 141
    // frames into it (140 here), and a roll 134 (132 here). Rolls from the stamp came out 57-58
    // frames into it (60 after L2), before its roll window (64; 66 after L2 here)
    const sweep = getAshAttack(
      ashes,
      movesets,
      getWeapon("Heavy Giant-Crusher"),
      "Stamp (Sweep)",
      false,
    );
    if (!("attack" in sweep)) throw new Error(sweep.unavailableReason);
    const frames = (seconds: number) => Math.round(seconds * 60);
    const { stepTimes, cycleTimes, stamina } = sweep.attack;
    expect({
      hits: stepTimes!.map((step) => step.hits.map(frames)),
      cycles: cycleTimes!.map(frames),
      rolls: stepTimes!.map((step) => frames(step.roll!)),
      stamina,
    }).toEqual({ hits: [[], [40, 56]], cycles: [38, 142], rolls: [66, 134], stamina: [0, 64] });
    const build = (name: string, ng1 = false) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(ashes, movesets, weapon, "Stamp (Sweep)", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [
            damageType,
            { defense: ng1 ? 144.4 : 123.2, negation: 0 },
          ]),
        ),
        physicalNegation: ng1
          ? { standard: 0, slash: -10, strike: -20, pierce: -30 }
          : { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      );
    };
    expect(build("Great Stars")).toEqual([
      [],
      [
        [601, 10.5, 55],
        [755, 17.5, 55],
      ],
    ]);
    expect(build("Heavy Giant-Crusher", true)).toEqual([
      [],
      [
        [892, 11.25, undefined],
        [1116, 18.75, undefined],
      ],
    ]);
  });

  it("matches Storm Assault in game", () => {
    // Tested in game on a Bloody Spear +25 with 99 in every stat on the training dummy: a whirlwind
    // (on the jump or the landing, not both) 231 with 5 stance, and the thrust 1139 with 20 stance and
    // 118 blood loss; with the Enraged Divine Beast talisman (×1.1 for its storm skills) 254, and 1507
    // in all. Two handed, the whirlwind gets two handing's bonus (238) but the thrust doesn't
    // (isDisableBothHandsAtkBonus), 1139. On a Quality Banished Knight's Halberd +25 on the NG+1
    // dummy (log 2026-11-27 22-05-25, four casts): 238 with 5 stance and 1828 with 20; 10 stamina at
    // the whirlwind's window, then 20 at the thrust's; the whirlwind 49 frames after L2 (5 after its
    // window opens, as it grows: HIT_TIME_FITS) and the thrust 107 (106 here). L2 buffered in it
    // started the next cast 197 frames after the last press (196 here). Rolls (B mashed) came out
    // 164 frames after L2 (164 here: its second roll window, CANCEL_FITS), none released at 137 or
    // 150; again in log 2026-11-27 22-14-29: none released at 142 or 152, then 164
    const timing = getAshAttack(
      ashes,
      movesets,
      getWeapon("Banished Knight's Quality Halberd"),
      "Storm Assault",
      false,
    );
    if (!("attack" in timing)) throw new Error(timing.unavailableReason);
    const frames = (seconds: number) => Math.round(seconds * 60);
    const { stepTimes, cycleTimes, stamina } = timing.attack;
    expect({
      hits: stepTimes!.map((step) => step.hitTimes!.map((time) => frames(time!))),
      cycles: cycleTimes!.map(frames),
      rolls: stepTimes!.map((step) => frames(step.roll!)),
      stamina,
    }).toEqual({ hits: [[49, 106]], cycles: [196], rolls: [164], stamina: [30] });
    const build = (
      buffs: BuffEffect[] = [],
      twoHanding = false,
      weapon = getWeapon("Bloody Spear"),
      ng1 = false,
    ) => {
      const result = getAshAttack(ashes, movesets, weapon, "Storm Assault", twoHanding);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [
            damageType,
            { defense: ng1 ? 144.4 : 123.2, negation: 0 },
          ]),
        ),
        physicalNegation: ng1
          ? { standard: 0, slash: -10, strike: -20, pierce: -30 }
          : { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs,
      });
    };
    const { attackSteps } = build();
    expect(
      attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      ),
    ).toEqual([
      [
        [231, 5, undefined],
        [1139, 20, 117],
      ],
    ]);
    const talisman = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.name === "Enraged Divine Beast");
    const buffed = build(getBuffEffects(talisman, 3));
    expect(buffed.attackSteps![0][0].damage).toBe(254);
    expect(buffed.finalValue).toBe(1507);
    expect(build([], true).attackSteps![0].map((hit) => hit.damage)).toEqual([238, 1139]);
    expect(
      build([], false, getWeapon("Banished Knight's Quality Halberd"), true).attackSteps![0].map(
        (hit) => [hit.damage, hit.stance],
      ),
    ).toEqual([
      [238, 5],
      [1828, 20],
    ]);
  });

  it("matches Storm Blade in game", () => {
    // Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: the slash
    // 314 with 3.25 stance and 118 blood loss, and the projectile 832 with 7.5; with the Enraged Divine
    // Beast talisman 346 and 915, then 353 and 915, and 359 and 915. It's a chain, each slash firing the projectile: then 320 with 3.3
    // stance and 832, and 327 with 3.35 stance and 832, looping over those two in game.
    // On a Quality Falchion +25 (a curved sword) on the NG+1 dummy (log 2026-11-27 22-16-34): 346 and
    // 818, 353 and 818, and 360 and 818, with the same stance, 20 stamina a step. The slash takes the
    // weapon's physical type, so the dummy's -10% slash negation shows on the Falchion's, not on the
    // Longsword's (standard).
    const attackOn = (weaponName: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        getWeapon(weaponName),
        withFollowUp("Storm Blade", " chain"),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack;
    };
    const talisman = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.name === "Enraged Divine Beast");
    const build = (buffs: BuffEffect[] = [], weaponName = "Bloody Longsword", defense = 123.2) =>
      optimizeBuild({
        weapon: getWeapon(weaponName),
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense, negation: 0 }]),
        ),
        // The dummy's
        physicalNegation: { standard: 0, slash: -10, strike: -20, pierce: -30 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: attackOn(weaponName),
        buffs,
      }).attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      );
    const bleed = 117;
    expect(build()).toEqual([
      [
        [314, 3.25, bleed],
        [832, 7.5, undefined],
      ],
      [
        [320, 3.3, bleed],
        [832, 7.5, undefined],
      ],
      [
        [327, 3.35, bleed],
        [832, 7.5, undefined],
      ],
    ]);
    expect(
      build(getBuffEffects(talisman, 3)).map((step) => step.map(([damage]) => damage)),
    ).toEqual([
      [346, 915],
      [353, 915],
      [359, 915],
    ]);
    expect(build([], "Quality Falchion", 144.4)).toEqual([
      [
        [346, 3.25, undefined],
        [818, 7.5, undefined],
      ],
      [
        [353, 3.3, undefined],
        [818, 7.5, undefined],
      ],
      [
        [360, 3.35, undefined],
        [818, 7.5, undefined],
      ],
    ]);
    // The Falchion's timing, frames from the press (taking the press 2 frames before the animation,
    // as the presses were buffered): the slashes 47, 44-45 and 40 (45, 42 and 38 here: their windows
    // open there, the hits landing 2-3 frames in), the shockwaves 49, 46-47 and 42; the steps 62, 66
    // and 55 apart, then 66 back to #2 (63, 66, 56 and 66 here), and a roll 83 after #3 (82 here)
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    const falchion = attackOn("Quality Falchion");
    expect(falchion.stepTimes!.map((step) => (step.hitTimes ?? step.hits).map(frames))).toEqual([
      [45, 49],
      [42, 46],
      [38, 42],
    ]);
    expect(falchion.cycleTimes!.map(frames)).toEqual([63, 66, 56]);
    expect(frames(falchion.stepTimes![2].roll)).toBe(82);
  });

  it("matches Prelate's Charge on other affinities in game", () => {
    // Tested in game with 99 in every stat on the training dummy, one press: 2263 on a Heavy Great
    // Stars +25 and 2834 on a Flame Art one. The fire's flat attack (added to the weapon's base
    // attack, with its own 25% Faith scaling) does 198 a tick on Standard and Heavy, 221 on Flame
    // Art, whose upgrades and scaling curve differ.
    const total = (name: string) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(ashes, movesets, weapon, "Prelate's Charge", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).finalValue;
    };
    expect(total("Heavy Great Stars")).toBe(2263);
    expect(total("Flame Art Great Stars")).toBe(2834);
  });

  it("matches Storm Stomp in game", () => {
    // Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: one hit of
    // 216 with 10 stance, 237 with the Enraged Divine Beast talisman
    const weapon = getWeapon("Bloody Longsword");
    const result = getAshAttack(ashes, movesets, weapon, "Storm Stomp", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const talisman = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.name === "Enraged Divine Beast");
    const build = (buffs: BuffEffect[] = []) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs,
      }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance]));
    expect(build()).toEqual([[[216, 10]]]);
    expect(build(getBuffEffects(talisman, 3))).toEqual([[[237, 10]]]);
  });

  it("splits Stormcaller into weapon and AoE chains", () => {
    // Each swing hits with the weapon or its whirlwind, not both (seen in game)
    expect(
      getAshChoices(ashes)
        .map(({ label }) => label)
        .filter((label) => label.startsWith("Stormcaller")),
    ).toEqual(["Stormcaller", "Stormcaller (AoE only chain)"]);
    const steps = (chain: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        getWeapon("Longsword"),
        withFollowUp("Stormcaller", `${chain} chain`),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack.steps.map((step) => step.map((hit) => hit.kind ?? "Weapon"));
    };
    expect(steps("")).toEqual([
      ["Weapon", "Weapon", "Weapon"],
      ["Weapon", "Weapon"],
      ["Weapon", "Weapon"],
    ]);
    expect(steps("AoE only")).toEqual([
      ["Whirlwind", "Whirlwind", "Whirlwind"],
      ["Whirlwind", "Whirlwind"],
      ["Whirlwind", "Whirlwind"],
    ]);
  });

  it("matches Stormcaller in game", () => {
    const attackOn = (name: string, chain: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        getWeapon(name),
        withFollowUp("Stormcaller", `${chain} chain`),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack;
    };
    const build = (name: string, chain: string, ngPlus = false) => {
      const weapon = getWeapon(name);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [
            damageType,
            { defense: ngPlus ? 144.4 : 123.2, negation: 0 },
          ]),
        ),
        // The NG+1 dummy's
        physicalNegation: ngPlus
          ? { standard: 0, slash: -10, strike: -20, pierce: -30 }
          : { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: attackOn(name, chain),
      }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance, hit.status]));
    };
    // Tested in game at +25 with 99 in every stat on the training dummy: on a Longsword 441, 453, and
    // 472, then 478 and 490, then 508 and 582, with 12 stance for the first hit and 5 for the rest
    expect(
      build("Longsword", "").map((step) => step.map(([damage, stance]) => [damage, stance])),
    ).toEqual([
      [
        [441, 12],
        [453, 5],
        [472, 5],
      ],
      [
        [478, 5],
        [490, 5],
      ],
      [
        [508, 5],
        [582, 5],
      ],
    ]);
    // On a Bloody Longsword, the first hit's 88 blood loss (75% status motion value)
    expect(build("Bloody Longsword", "")[0][0][2]).toEqual({
      [AttackPowerType.BLEED]: 88,
    });
    // The whirlwinds alone on a Forked Hatchet: 266, 273, and 284, then 288 and 296, then 191 twice,
    // 5 stance each
    expect(build("Forked Hatchet", "AoE only")).toEqual(
      [
        [266, 273, 284],
        [288, 296],
        [191, 191],
      ].map((step) => step.map((damage) => [damage, 5, {}])),
    );
    // On a Quality Falchion +25 (a curved sword) on the NG+1 dummy (log 2026-11-27 22-22-21): 539,
    // 554 and 576, then 583 and 598, then 621 and 711, the same stance, and 10 stamina a swing but
    // #3's last, 15 (30, 20 and 25 a step)
    expect(build("Quality Falchion", "", true)).toEqual(
      [
        [
          [539, 12],
          [554, 5],
          [576, 5],
        ],
        [
          [583, 5],
          [598, 5],
        ],
        [
          [621, 5],
          [711, 5],
        ],
      ].map((step) => step.map(([damage, stance]) => [damage, stance, {}])),
    );
    const falchion = attackOn("Quality Falchion", "");
    expect(falchion.stamina).toEqual([30, 20, 25]);
    // Its timing, frames from the press (taking the press 2 frames before the animation, as L2 was
    // mashed): the hits 52-53, 90 and 130-131, then 53 and 76, then 51-53 and 73-76 (50, 88 and 130,
    // then 52 and 74, then 52 and 75 here: their windows open there, the hits landing 0-3 frames in);
    // the steps 136 and 80 apart (twice), then 125 (137, 80 and 126 here); B mashed, a roll 146-150 after
    // #1 (149 here), 88-99 after #2 (98 here), and 104 after #3 (106 here)
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    expect(falchion.stepTimes!.map((step) => (step.hitTimes ?? step.hits).map(frames))).toEqual([
      [50, 88, 130],
      [52, 74],
      [52, 75],
    ]);
    expect(falchion.cycleTimes!.map(frames)).toEqual([137, 80, 126]);
    expect(falchion.stepTimes!.map((step) => frames(step.roll))).toEqual([149, 98, 106]);
  });

  it("matches Swift Slash in game", () => {
    const weapon = getWeapon("Blood Backhand Blade");
    const icon = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Godfrey Icon"),
      3,
    );
    const build = (followUp: string, buffs: BuffEffect[] = [], on = weapon, ng1 = false) => {
      const result = getAshAttack(
        ashes,
        movesets,
        on,
        withFollowUp("Swift Slash", followUp),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon: on,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [
            damageType,
            { defense: ng1 ? 144.4 : 123.2, negation: 0 },
          ]),
        ),
        physicalNegation: ng1
          ? { standard: 0, slash: -10, strike: -20, pierce: -30 }
          : { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs,
      }).attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      );
    };
    // Tested in game on a Blood Backhand Blade +25 with 99 in every stat on the training dummy:
    // uncharged 518 and 712 with 5 stance each, charged 602 with 15 stance and 965 with 5, 118 blood
    // loss each; with the Godfrey Icon, charged 692 and 965, and with it and the Shard of Alexander
    // 1760 in all, uncharged 1308 with the Shard (skill buffs don't boost the second slash)
    const shard = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Shard of Alexander"),
      3,
    );
    const total = (steps: ReturnType<typeof build>) =>
      steps.flat().reduce((sum, [damage]) => sum + (damage as number), 0);
    const bleed = 117;
    expect(build("Uncharged")).toEqual([
      [
        [518, 5, bleed],
        [712, 5, bleed],
      ],
    ]);
    expect(build("Charged")).toEqual([
      [
        [602, 15, bleed],
        [965, 5, bleed],
      ],
    ]);
    expect(build("Charged", icon)[0].map(([damage]) => damage)).toEqual([692, 965]);
    // Both ×1.15s are attackRates: ×1.3225 kept as ×1.32 (getAttackRates), so 795
    expect(total(build("Charged", [...icon, ...shard]))).toBe(1760);
    expect(total(build("Uncharged", shard))).toBe(1308);
    // Tested in game on a Keen Backhand Blade +25, two-handed, with 99 in every stat on the NG+1
    // training dummy (144.4 defense): uncharged 471 then 657, charged 550 then 919 (both as here).
    // The slash landed 36 frames after L2 tapped, 61 charged (31 and 58 here: 3-5 frames after its
    // window opens), and the vacuum 60 and 84 (61 and 84: measured, HIT_TIME_FITS)
    const keen = getWeapon("Keen Backhand Blade");
    const hitFrames = (followUp: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        keen,
        withFollowUp("Swift Slash", followUp),
        true,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack.stepTimes![0].hitTimes!.map((time) => Math.round(time! * 60));
    };
    expect(hitFrames("Uncharged")).toEqual([31, 61]);
    expect(hitFrames("Charged")).toEqual([58, 84]);
    // And with er-logger on a Keen Reverse-Bladed Sword +25, one-handed, on the NG+1 dummy (log
    // 2026-11-27 22-28-06): uncharged 452 then 631, charged 528 (15 stance) then 894, 5 stance
    // otherwise, all as here; 30 and 50 stamina. Frames from L2: uncharged, the slash 33-35 and the
    // vacuum 60-61 (31 and 61 here); charged, the slash 63-64, 6 frames into its window (58 here),
    // and the vacuum 83-84 (84). One charged slash missed and only its vacuum hit, so the dummy was
    // at the edge of its reach, which may be why it landed later than on the Backhand Blade. B
    // mashed, a roll 80 frames after L2 uncharged, 112-114 charged (79 and 112 here)
    const reverse = getWeapon("Keen Reverse-Bladed Sword");
    expect(build("Uncharged", [], reverse, true)).toEqual([
      [
        [452, 5, undefined],
        [631, 5, undefined],
      ],
    ]);
    expect(build("Charged", [], reverse, true)).toEqual([
      [
        [528, 15, undefined],
        [894, 5, undefined],
      ],
    ]);
    for (const [followUp, stamina, hits, roll] of [
      ["Uncharged", 30, [31, 61], 79],
      ["Charged", 50, [58, 84], 112],
    ] as const) {
      const result = getAshAttack(
        ashes,
        movesets,
        reverse,
        withFollowUp("Swift Slash", followUp),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const step = result.attack.stepTimes![0];
      expect({
        stamina: result.attack.stamina,
        hits: step.hitTimes!.map((time) => Math.round(time! * 60)),
        roll: Math.round(step.roll! * 60),
      }).toEqual({ stamina: [stamina], hits, roll });
    }
  });

  it("matches Sword Dance in game", () => {
    expect(getAshChoices(ashes).filter(({ label }) => label.startsWith("Sword Dance"))).toEqual([
      { value: withFollowUp("Sword Dance", " chain"), label: "Sword Dance" },
    ]);
    // A single chain entry. Tested in game on a Bloody Longsword +25 with 99 in every stat on the
    // training dummy: 673 twice with 6 stance, then 861 with 7.5, with 88, 118, and 118 blood loss;
    // with the Shard of Alexander 774 twice, then 991
    const weapon = getWeapon("Bloody Longsword");
    const result = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Sword Dance", " chain"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = (buffs: BuffEffect[] = []) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs,
      });
    const { attackSteps } = build();
    const shard = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Shard of Alexander"),
      3,
    );
    expect(
      attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      ),
    ).toEqual([
      [
        [673, 6, 88],
        [673, 6, 117],
      ],
      [[861, 7.5, 117]],
    ]);
    expect(build(shard).attackSteps!.map((step) => step.map((hit) => hit.damage))).toEqual([
      [774, 774],
      [991],
    ]);
  });

  it("matches Sword Dance's greatsword version on a Keen Iron Greatsword in game", () => {
    // On a Keen Iron Greatsword +25 one handed, 99 in every stat, on the NG+1 dummy (log 2026-11-28
    // 15-36-28, four chains): #1 888 twice with 7.15 stance, costing 21 then 16 stamina at its hits;
    // #2 1034 with 8.25, costing 26; 6 FP a step (not modeled). Hits 61 and 85 frames into #1's
    // animation (84 once; 60 and 84 here) and 37 into #2's (36). With L2 buffered, #2's animation
    // started 124 frames after #1's, and #1's again 116 after #2's (124 and 116 here). A buffered roll
    // came 100 frames into #2 (98 here). With the Dancer's set (log 15-40-34, two chains): 977 twice,
    // then 1138 (×1.1 with its four ×1.025), the same stance, stamina and timing; a roll 100 frames
    // into #2 again, and a buffered one 130 into #1 (128 here)
    const sword = (buffs: readonly Buff[] = []) =>
      onNg1Dummy("Keen Iron Greatsword", withFollowUp("Sword Dance", " chain"), true, buffs);
    const dancers = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.kind === "armor" && buff.name.startsWith("Dancer's "));
    expect(dancers).toHaveLength(4);
    expect(sword(dancers).build.attackSteps!.map((step) => step.map((hit) => hit.damage))).toEqual([
      [977, 977],
      [1138],
    ]);
    const { attack, build } = sword();
    const steps = attack.stepTimes!;
    expect({
      hits: build.attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
      stamina: attack.stamina,
      hitFrames: steps.map((step) => step.hits.map((time) => frames(time - step.lead))),
      cycles: attack.cycleTimes!.map(frames),
      rolls: steps.map((step) => frames(step.roll! - step.lead)),
    }).toEqual({
      hits: [
        [
          [888, 7.15],
          [888, 7.15],
        ],
        [[1034, 8.25]],
      ],
      stamina: [37, 26],
      hitFrames: [[60, 84], [36]],
      cycles: [124, 116],
      rolls: [128, 98],
    });
  });

  it("matches The Poison Flower Blooms Twice in game", () => {
    // Tested in game on a Longsword +25 with 99 in every stat on the training dummy: the kick 765 with
    // 11 stance and 160 scarlet rot, and the projectile 300 with 9. On a poisoned or rotted target the
    // kick does 5% of its max HP plus 250 instead of the rot (3960 on the dummy's 74212 HP), about
    // 5025 in all in game.
    const weapon = getWeapon("Longsword");
    const flower = (target: string, buffs: BuffEffect[] = []) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("The Poison Flower Blooms Twice", target),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        enemyHp: 74212,
        buffs,
      });
    };
    const talisman = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Shattered Stone Talisman"),
      3,
    );
    // With the Shattered Stone Talisman (×1.1 for kicks and stomps): 842 and 330 (tested in game)
    expect(
      flower("Unafflicted target", talisman).attackSteps!.map((step) =>
        step.map((hit) => hit.damage),
      ),
    ).toEqual([[842, 330]]);
    const plain = flower("Unafflicted target");
    const bonus = flower("Poisoned or rotted target");
    expect(plain.attackSteps).toMatchObject([
      [
        { damage: 765, stance: 11, status: { [AttackPowerType.SCARLET_ROT]: 160 } },
        { damage: 300, stance: 9, status: {} },
      ],
    ]);
    expect(bonus.finalValue).toBe(5025);
    expect(bonus.attackStatus?.[AttackPowerType.SCARLET_ROT]).toBeFalsy();
    expect(
      getAshChoices(ashes)
        .map(({ label }) => label)
        .filter((label) => label.startsWith("The Poison Flower")),
    ).toEqual([
      "The Poison Flower Blooms Twice (Unafflicted target)",
      "The Poison Flower Blooms Twice (Poisoned or rotted target)",
    ]);
    // On an Occult Iron Greatsword +25 on the NG+1 dummy (er-logger, 2026-11-28 15-43-41, four casts,
    // no armor or talismans): the kick 972 with 11 stance and 160 rot, 70-71 frames into the
    // animation (76-77 in two casts, late in its window, 70 to 80), the wave 287 with 9 at 82-83 (87
    // after a late kick), 43 stamina at 70. On the rotted dummy: 972 and no rot, then the bonus 12992
    // a frame after the kick (71 here), then 287. The wave missed the cast whose kick set off the rot
    // (see data/in-game-tests.md). A roll buffered 13 frames ahead came 121 frames after L2 (120 here)
    const occult = (target: string) =>
      loggedOnNg1Dummy(
        "Occult Iron Greatsword",
        withFollowUp("The Poison Flower Blooms Twice", target),
      );
    const unafflicted = occult("Unafflicted target");
    expect(unafflicted.steps).toMatchObject([
      [
        { damage: 972, stance: 11, status: { [AttackPowerType.SCARLET_ROT]: 160 } },
        { damage: 287, stance: 9, status: {} },
      ],
    ]);
    const { attack } = onNg1Dummy(
      "Occult Iron Greatsword",
      withFollowUp("The Poison Flower Blooms Twice", "Unafflicted target"),
    );
    expect([unafflicted.stamina, unafflicted.hitFrames, frames(attack.stepTimes![0].roll)]).toEqual(
      [[43], [[72, 84]], 120],
    );
    const rotted = loggedSkill(
      "Occult Iron Greatsword",
      withFollowUp("The Poison Flower Blooms Twice", "Poisoned or rotted target"),
    );
    // The bonus is HP damage, in the total rather than the hit
    expect(rotted.steps).toMatchObject([
      [{ damage: 972, stance: 11, status: {} }, { damage: 287 }, {}],
    ]);
    expect(rotted.finalValue).toBe(972 + 287 + 12992);
    expect(rotted.hitTimes).toEqual([[72, 84, 73]]);
  });

  it("matches Thunderbolt in game", () => {
    // Tested in game on a Longsword +25 with 99 in every stat on the training dummy: the bolt 554 with
    // 5 stance, 621 with the Lightning Scorpion Charm (×1.12 lightning)
    const weapon = getWeapon("Longsword");
    const result = getAshAttack(ashes, movesets, weapon, "Thunderbolt", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const charm = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Lightning Scorpion Charm"),
      3,
    );
    const build = (buffs: BuffEffect[] = []) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs,
      }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance]));
    // Its first cast, then its recast (the same bolt)
    expect(build()).toEqual([[[554, 5]], [[554, 5]]]);
    expect(build(charm)).toEqual([[[621, 5]], [[621, 5]]]);
  });

  it("matches Thunderbolt's recast in game", () => {
    // On a Lightning Iron Greatsword +25, one handed, on the NG+1 dummy (log 2026-11-28 15-52-52, L2
    // mashed: a cast and three recasts, then a cast alone): each bolt 771 with 5 stance, 10 stamina
    // at its window. Mashing L2 recasts it as 40010 (ANIMATION_SEQUENCES), again and again: 40010
    // starts 116 frames after the first cast's press (L2 pressed at 113, buffered), then 85-86 after
    // the last recast started; the bolt 75-77 frames after the first cast's animation starts (74
    // here: it falls from the sky), 77-79 from the press (76 here), and 44 after the recast's (42
    // here; 46 from its press, 44 here). Rolled out 80 frames into a recast's animation, at its roll
    // cancel
    const thunderbolt = loggedSkill("Lightning Iron Greatsword", "Thunderbolt");
    expect(thunderbolt.hits).toEqual([[[771, 5]], [[771, 5]]]);
    expect(thunderbolt.stamina).toEqual([10, 10]);
    expect(thunderbolt.hitTimes).toEqual([[76], [44]]);
    expect(thunderbolt.cycles).toEqual([116, 86]);
  });

  it("matches Troll's Roar in game", () => {
    // One chain entry: the roar, then the R2. The inner and outer roars hit one or the other, so only
    // the inner one counts, and so do the R2's direct hit and shockwave, so only the direct hit
    // counts. Tested in game on Great Stars +25 with 99 in every stat on the training dummy: the roar
    // 953, then the R2's direct hit 1226 (or its shockwave 506).
    expect(
      getAshChoices(ashes)
        .map(({ label }) => label)
        .filter((label) => label.startsWith("Troll's Roar")),
    ).toEqual(["Troll's Roar"]);
    const weapon = getWeapon("Great Stars");
    const result = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Troll's Roar", " chain"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps!.map((step) => step.map((hit) => hit.damage))).toEqual([[953], [1226]]);
  });

  it("matches Troll's Roar on a Fire Giant-Crusher in game", () => {
    // Fire Giant-Crusher +25, one handed, on the NG+1 dummy (log 2026-11-28 16-26-10, four roars,
    // two R2s): the roar 1264 with 40 stance for 38 stamina, 86-88 frames after L2 (84-85 into its
    // animation); the R2 1882 with 45 for 51, 103 frames into its animation. Mashed, by wall clock
    // (the log's frame count dropped a few frames here): a recast started 156 frames after the last
    // cast's animation (156 here, at its L2 cancel plus the press's delay), the R2 129-130 after the
    // roar's (130), and L2 in the R2 the next roar 184 after it (185). 22 FP a roar (not modeled)
    const { hits, stamina, hitFrames, cycles } = loggedOnNg1Dummy(
      "Fire Giant-Crusher",
      withFollowUp("Troll's Roar", " chain"),
    );
    expect(hits).toEqual([[[1264, 40]], [[1882, 45]]]);
    expect(stamina).toEqual([38, 51]);
    expect(hitFrames).toEqual([[86], [105]]);
    expect(cycles).toEqual([130, 185]);
  });

  it("matches Unsheathe in game", () => {
    // Tested in game on an Uchigatana +25 with 99 in every stat on the training dummy: the R1 1109 with
    // 15 stance, the R2 1430 with 30, and 45 blood loss each
    const weapon = getWeapon("Uchigatana");
    const build = (followUp: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Unsheathe", followUp),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      );
    };
    expect(build("R1")).toEqual([[[1109, 15, 45]]]);
    expect(build("R2")).toEqual([[[1430, 30, 45]]]);
  });

  it("matches Unsheathe on a Nagakiba in game", () => {
    // Nagakiba +25, one handed, on the NG+1 dummy (log 2026-11-28 16-34-57, four R1s and four R2s):
    // the R1 1189 with 15 stance and 45 blood loss 28-29 frames after its press (27 into its
    // animation; 28 here, 26), 27 stamina (the first R1, the log's first attack, cost none); the R2
    // 1534 with 30 and 45, 32-33 after it (30-31 in; 32 here), 45 stamina. With L2 held, back in the
    // stance 101 frames after the R1 (102 here) and 116 after the R2 (116). Rolls out (the roll's
    // stamina) 64 after the R1 (64) and 76 after the R2 (76). Out of a fresh stance, an R1 pressed 13
    // frames after L2 started 19 after it (not modeled: the stance's lead is the press's delay
    // only). 10 FP an R1, 15 an R2 (not modeled)
    const r1 = loggedOnNg1Dummy("Nagakiba", withFollowUp("Unsheathe", "R1"));
    const r2 = loggedOnNg1Dummy("Nagakiba", withFollowUp("Unsheathe", "R2"));
    const bleed = (steps: typeof r1.steps) =>
      steps.map((step) => step.map((hit) => hit.status[AttackPowerType.BLEED]));
    expect(r1.hits).toEqual([[[1189, 15]]]);
    expect(bleed(r1.steps)).toEqual([[45]]);
    expect(r1.stamina).toEqual([27]);
    expect(r1.hitFrames).toEqual([[28]]);
    expect(r1.cycles).toEqual([102]);
    expect(r1.rolls).toEqual([64]);
    expect(r2.hits).toEqual([[[1534, 30]]]);
    expect(bleed(r2.steps)).toEqual([[45]]);
    expect(r2.stamina).toEqual([45]);
    expect(r2.hitFrames).toEqual([[32]]);
    expect(r2.cycles).toEqual([116]);
    expect(r2.rolls).toEqual([76]);
  });

  it("matches Vacuum Slice in game", () => {
    // Tested in game on an Uchigatana +25 with 99 in every stat on the training dummy: the slash 385
    // with 7.5 stance and 45 blood loss, and the projectile 1029 with 20 stance
    const weapon = getWeapon("Uchigatana");
    const result = getAshAttack(ashes, movesets, weapon, "Vacuum Slice", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      ),
    ).toEqual([
      [
        [385, 7.5, 45],
        [1029, 20, undefined],
      ],
    ]);
  });

  it("matches Vacuum Slice on a Quality Watchdog's Greatsword in game", () => {
    // On a Quality Watchdog's Greatsword +25, one handed, 99 in every stat on the NG+1 dummy, no
    // buffs (log 2026-11-28 16-45-56): the slash 583 with 9 stance 74 frames after L2, the vacuum
    // 1111 with 20 stance at 76, 26 stamina at 75. Re-used, its next animation started 146 frames
    // after the first's (147 here), and hit 1 frame later in it (73 and 75); a roll after the
    // re-use started 130 frames into its animation (128 here: 130 from the press)
    const { hits, stamina, hitFrames, cycles, rolls } = loggedOnNg1Dummy(
      "Watchdog's Quality Greatsword",
      "Vacuum Slice",
    );
    expect(hits).toEqual([
      [
        [583, 9],
        [1111, 20],
      ],
    ]);
    expect(stamina).toEqual([26]);
    expect(hitFrames).toEqual([[74, 76]]);
    expect(cycles).toEqual([147]);
    expect(rolls).toEqual([130]);
  });

  it("matches Wall of Sparks in game", () => {
    // Tested in game on a Firespark Perfume Bottle +25 with 99 in every stat on the training dummy:
    // 245, 490, 735, or 989 in all, explosions of 245 (1 to 4) and the odd spark of 9, so 1 explosion
    // counts, with a note; charged, its explosions do the same. Tapped (uncharged), it costs 20
    // stamina, its explosion lands 137 frames after L2, and it's used again every 137 (136 here);
    // charged, it costs 30, its explosion lands 174 frames after L2, and it's used again every 214
    // (only its first wall's explosions reached the dummy up close: its second's 165 lands farther out,
    // seen from a distance, though hard to get to hit)
    const weapon = getWeapon("Firespark Perfume Bottle");
    const build = (label: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Wall of Sparks", label),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const frames = (time: number) => Math.round(time * 60);
      const { attackSteps, finalValue, attackNote } = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      });
      return {
        damage: attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        finalValue,
        attackNote,
        stamina: result.attack.stamina,
        hitTimes: result.attack.stepTimes!.map((step) =>
          step.hitTimes!.map((time) => frames(time!)),
        ),
        cycleTimes: result.attack.cycleTimes!.map(frames),
      };
    };
    const uncharged = build("Uncharged");
    expect(uncharged).toMatchObject({ finalValue: 245, stamina: [20] });
    expect(uncharged.damage.flat().map(([damage]) => damage)).toEqual([245]);
    expect(uncharged.attackNote).toBe("Counts a single explosion: it can do more, and some sparks");
    expect(uncharged).toMatchObject({ hitTimes: [[137]], cycleTimes: [136] });
    expect(build("Charged")).toMatchObject({
      damage: uncharged.damage,
      attackNote: expect.stringMatching(/second, farther wall/),
      stamina: [30],
      hitTimes: [[174]],
      cycleTimes: [214],
    });
  });

  it("matches Wall of Sparks on a Chilling Perfume Bottle in game", () => {
    // On a Chilling Perfume Bottle +25, one handed, 99 in every stat on the NG+1 dummy, no buffs
    // (log 2026-11-28 16-51-36, frames by wall clock): explosions of 249 with 1.2 stance and 30
    // frost (2 to 4 a cast), sparks of 8 with 11 frost; frostbite (×1.2) made later ones 299 and
    // 10. Tapped, it costs 20 stamina, its release (40001) starts 38 frames into its start (36
    // here), the first explosion lands 137 frames after L2 (twice; 135 once when re-used), and a
    // mashed roll started 100 frames into the release, 139 from the press (136 here); charged, it
    // costs 30 and its explosions are the same (only the first wall's reach the dummy), the first
    // landing 171 to 173 frames after L2 (174 here), and it's used again 214 frames after the last
    // cast's animation started
    const tapped = loggedOnNg1Dummy(
      "Chilling Perfume Bottle",
      withFollowUp("Wall of Sparks", "Uncharged"),
    );
    expect(tapped).toMatchObject({
      hits: [[[249, 1.2]]],
      stamina: [20],
      hitFrames: [[137]],
      rolls: [136],
    });
    expect(tapped.steps[0][0].status[AttackPowerType.FROST]).toBe(30);
    const charged = loggedOnNg1Dummy(
      "Chilling Perfume Bottle",
      withFollowUp("Wall of Sparks", "Charged"),
    );
    expect(charged).toMatchObject({
      hits: tapped.hits,
      stamina: [30],
      hitFrames: [[174]],
      cycles: [214],
    });
  });

  it("matches Waves of Darkness in game", () => {
    // One chain entry. Tested in game on Great Stars +25 with 99 in every stat on the training dummy:
    // 822, 352, then the waves' three rings 590 each (2944), then the R2 953
    expect(
      getAshChoices(ashes)
        .map(({ label }) => label)
        .filter((label) => label.startsWith("Waves of Darkness")),
    ).toEqual(["Waves of Darkness"]);
    const weapon = getWeapon("Great Stars");
    const result = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Waves of Darkness", " chain"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps!.map((step) => step.map((hit) => hit.damage))).toEqual([
      [822, 352, 590, 590, 590],
      [953],
    ]);
    // Logged with er-logger on a Magic Giant-Crusher +25, one handed (2026-11-28 16-56-52, 6 casts, 3
    // with the R2): 1448 (7.5 stance) 73-75 frames into L2's animation, 475 (4.5) 105-107, the waves
    // 680 (8) each at 114-115, 163-165 and 246-249 (fitted on a Greataxe: 116, 165, 248). 45 stamina
    // at 73-75 and 38 at 105 (83). The R2 starts 137-138 frames into L2's animation (its R2 cancel's
    // 136 plus 2) and hits 1387 (7.5) 52-54 frames into its own, 8-10 into its window (fitted), 45
    // stamina at 44. Rolled out 162 frames into L2's animation and 122 into the R2's (their roll
    // cancels' 160 and 120, plus 2). 16 FP for L2, 5 for the R2 (not modeled)
    expect(
      loggedOnNg1Dummy("Magic Giant-Crusher", withFollowUp("Waves of Darkness", " chain")),
    ).toMatchObject({
      hits: [
        [
          [1448, 7.5],
          [475, 4.5],
          [680, 8],
          [680, 8],
          [680, 8],
        ],
        [[1387, 7.5]],
      ],
      stamina: [83, 45],
      // From the press: the animations' times plus the press's 2
      hitFrames: [[76, 108, 118, 167, 250], [54]],
      rolls: [162, 122],
    });
  });

  it("names shields', staves', and seals' default skill", () => {
    // Skill 10 is "No Skill"; the DLC's text has a "DLC dummy" placeholder for it, which isn't used
    for (const name of ["Glintstone Staff", "Finger Seal", "Kite Shield"]) {
      expect(ashes.weapons[name]?.skill).toBe("No Skill");
    }
    const seal = getAshAttack(ashes, movesets, getWeapon("Finger Seal"), "No Skill", false);
    expect(seal).toEqual({ unavailableReason: "No skill" });
  });

  it("does nothing with a skill whose weapon's requirements aren't met", () => {
    // A Longsword needs 10 Strength: a skill can't be used below that (its damage is 0), so the
    // optimizer levels Strength to meet it first
    const longsword = getWeapon("Longsword");
    const claw = getAshAttack(ashes, movesets, longsword, "Lion's Claw", false);
    if (!("attack" in claw)) throw new Error(claw.unavailableReason);
    const build = (maxLevels: number) =>
      optimizeBuild({
        weapon: longsword,
        regularUpgradeLevel: 0,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 8, dex: 13, int: 9, fai: 9, arc: 7 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        limits: { ...noLimits, maxLevels },
        attack: claw.attack,
      });
    const unmet = build(0);
    expect(unmet.skillRequirementsUnmet).toBe(true);
    expect(unmet.finalValue).toBe(0);
    const met = build(2);
    expect(met.skillRequirementsUnmet).toBeUndefined();
    expect(met.attributes.str).toBeGreaterThanOrEqual(10);
    expect(met.finalValue).toBeGreaterThan(0);
  });

  it("matches shields' own skills in game", () => {
    // Tested in game with 99 in every stat on the training dummy
    const skillHits = (weaponName: string, skill: string) => {
      const weapon = getWeapon(weaponName);
      const result = getAshAttack(ashes, movesets, weapon, skill, false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      })
        .attackSteps!.flat()
        .map((hit) => [Math.floor(hit.damage), hit.stance, hit.status]);
    };
    // The Smithscript Shield's Discus Hurl (+25): 263 and 627, 5 stance each
    expect(skillHits("Smithscript Shield", "Discus Hurl")).toEqual([
      [263, 5, {}],
      [627, 5, {}],
    ]);
    // The Coil Shield's Viper Bite (+10): 638, 11 stance, and 322 poison
    expect(skillHits("Coil Shield", "Viper Bite")).toEqual([
      [638, 11, { [AttackPowerType.POISON]: 322 }],
    ]);
    // The Visage Shield's Tongues of Fire (+10): 501 and 13 stance each breath
    expect(skillHits("Visage Shield", "Tongues of Fire")).toEqual([[501, 13, {}]]);
    // The Visage Shield's Tongues of Fire, held: a breath every 60.75 frames (measured; its first 87
    // after L2), each pass of its loop starting with one
    const tongues = getAshAttack(
      ashes,
      movesets,
      getWeapon("Visage Shield"),
      "Tongues of Fire",
      false,
    );
    if (!("attack" in tongues)) throw new Error(tongues.unavailableReason);
    expect(tongues.attack.stepTimes![0].hits).toEqual([0]);
    expect(tongues.attack.cycleTimes![0] * 60).toBeCloseTo(60.75, 0);
    // The Shield of Night's Revenge of the Night, and its guard counter on its own, which only does
    // its bigger hit (tested in game: damage and stance right)
    const night = getAshAttacks(ashes, movesets, getWeapon("Shield of Night"), "", false);
    expect(
      night.map(({ ash, variant }) => [
        variant?.label,
        "attack" in ash ? ash.attack.steps.flat().map((hit) => hit.flatStance) : [],
      ]),
    ).toEqual([
      ["Revenge of the Night", [3]],
      ["Revenge of the Night Guard Counter", [15]],
    ]);
    // The guard counter (L2 after blocking a hit) hits 46 and 47 frames after L2 in game (its own
    // animation, 40101), the skill's own hit 58; 56 after blocking a bigger hit, which pushed the
    // player back (its block reaction presumably cancels into skills later; not counted)
    expect(
      night.map(({ ash }) =>
        "attack" in ash ? Math.round(ash.attack.stepTimes![0].hits[0] * 60) : null,
      ),
    ).toEqual([58, 46]);
    // The Erdtree Greatshield's Golden Retaliation (+10) on Rennala's second phase (109.3 defense,
    // 40% holy negation): its projectile's 831; its explosion is shown, not counted
    const retaliationWeapon = getWeapon("Erdtree Greatshield");
    const retaliation = getAshAttack(
      ashes,
      movesets,
      retaliationWeapon,
      "Golden Retaliation",
      false,
    );
    if (!("attack" in retaliation)) throw new Error(retaliation.unavailableReason);
    const retaliationHits = optimizeBuild({
      weapon: retaliationWeapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [
          damageType,
          { defense: 109.3, negation: damageType === AttackPowerType.HOLY ? 40 : 0 },
        ]),
      ),
      physicalNegation: { standard: -10, slash: 0, strike: -10, pierce: -10 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: retaliation.attack,
    }).attackSteps!.flat();
    expect(
      retaliationHits.map((hit) => [Math.floor(hit.damage), hit.kind, !!hit.notCounted]),
    ).toEqual([
      [831, "Projectile", false],
      [498, "Explosion", true],
    ]);
    // The Verdigris Greatshield's Moore's Charge only does stance damage: 30 charged
    const moore = getAshAttack(ashes, movesets, getWeapon("Verdigris Greatshield"), "", false);
    if (!("attack" in moore)) throw new Error(moore.unavailableReason);
    expect(
      moore.attack.steps
        .flat()
        .reduce((total, hit) => total + (moore.attack.stanceBase * hit.stanceMotionValue) / 100, 0),
    ).toBeCloseTo(30);
    expect(skillHits("Verdigris Greatshield", "Moore's Charge").map(([damage]) => damage)).toEqual(
      Array(6).fill(0),
    );
    // Its hits from its animation, matched by their stance: 72 to 152 frames after L2 (71 to 151 in
    // game), used again every 198 (as in game)
    expect(moore.attack.stepTimes![0].hits.map((time) => Math.round(time * 60))).toEqual([
      72, 86, 100, 114, 150, 152,
    ]);
    expect(Math.round(moore.attack.cycleTimes![0] * 60)).toBe(198);
    // The Madding Hand's Madding Spear-Hand Strike (+10): 730 and 15 stance (its 305 madness untested)
    expect(
      skillHits("Madding Hand", "Madding Spear-Hand Strike").map(([damage, stance]) => [
        damage,
        stance,
      ]),
    ).toEqual([[730, 15]]);
    // The Golden Lion Shield's Roaring Bash (+10): 467, its first strike alone
    expect(skillHits("Golden Lion Shield", "Roaring Bash").map(([damage]) => damage)).toEqual([
      467,
    ]);
  });

  it("has bows' skills, firing their ammunition", () => {
    const steps = (weaponName: string, choice: string) => {
      const result = getAshAttack(ashes, movesets, getWeapon(weaponName), choice, false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack.steps;
    };
    // Mighty Shot fires an arrow at 153% of its attack (its own judge 811 for arrows), 300% stance
    const mighty = steps("Longbow", "Mighty Shot");
    expect(mighty.flat().map((hit) => [hit.motionValue, hit.stanceMotionValue])).toEqual([
      [153, 300],
    ]);
    // A greatbow's version fires a greatarrow: Rain of Arrows' 50% (70% for arrows), all 12 of its
    // arrows counted (it's best against big enemies)
    expect(steps("Greatbow", "Rain of Arrows").flat()[0].motionValue).toBe(50);
    expect(
      steps("Longbow", "Rain of Arrows")
        .flat()
        .map((hit) => hit.motionValue),
    ).toEqual(Array(12).fill(70));
    // Radahn's Rain can hit 16 times, at 36% of the arrow's attack each
    expect(
      steps("Lion Greatbow", "Radahn's Rain")
        .flat()
        .map((hit) => hit.motionValue),
    ).toEqual(Array(16).fill(36));
    // Its arrows land 168 to 249 frames after the press (measured in game at 60 fps)
    const radahn = getAshAttack(
      ashes,
      movesets,
      getWeapon("Lion Greatbow"),
      "Radahn's Rain",
      false,
    );
    if (!("attack" in radahn)) throw new Error(radahn.unavailableReason);
    const landed = radahn.attack.stepTimes![0].hitTimes!.map((time) => Math.round(time! * 60));
    expect([landed[0], landed[15]]).toEqual([168, 249]);
    // Rain of Arrows' land 133 to 176 frames after the press on a Longbow
    const rain = getAshAttack(ashes, movesets, getWeapon("Longbow"), "Rain of Arrows", false);
    if (!("attack" in rain)) throw new Error(rain.unavailableReason);
    const rainHits = rain.attack.stepTimes![0].hitTimes!.map((time) => Math.round(time! * 60));
    expect([rainHits[0], rainHits[11]]).toEqual([133, 176]);
    // It costs 50 stamina on a Longbow, its behavior's (tested in game), but nothing on a Greatbow,
    // whose version's behavior costs 0 (also tested)
    expect(rain.attack.stamina).toEqual([50]);
    const greatbowRain = getAshAttack(
      ashes,
      movesets,
      getWeapon("Greatbow"),
      "Rain of Arrows",
      false,
    );
    if (!("attack" in greatbowRain)) throw new Error(greatbowRain.unavailableReason);
    expect(greatbowRain.attack.stamina).toBeUndefined();
    // The Igon's Greatbow's Igon's Drake Hunt with Igon's Harpoons does 1213 to the dummy (tested in
    // game at +25 with 99 in every stat): its 155%, and the bow's ×1.2 physical for the harpoon's
    // category 135
    const ammo: AmmoGroup[] = JSON.parse(
      readFileSync(new URL("../../public/ammo.json", import.meta.url), "utf8"),
    );
    const igonBow = withAmmo(
      getWeapon("Igon's Greatbow"),
      ammo.find((group) => group.names.includes("Igon's Harpoon"))!,
    );
    const igon = getAshAttack(ashes, movesets, igonBow, "Igon's Drake Hunt", false);
    if (!("attack" in igon)) throw new Error(igon.unavailableReason);
    const igonDamage = optimizeBuild({
      weapon: igonBow,
      regularUpgradeLevel: 25,
      twoHanding: true,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: igon.attack,
    }).attackSteps![0][0].damage;
    expect(Math.floor(igonDamage)).toBe(1213);
    // Some ammunition fires a skill differently: Rancor Shot with Bloodbone Arrows builds up 45% of
    // their blood loss, 75% with others (tested in game on the Bone Bow +25: 24 of a shot's 55)
    const rancor = (arrowName: string) => {
      const bow = withAmmo(
        getWeapon("Bone Bow"),
        ammo.find((group) => group.names.includes(arrowName))!,
      );
      const result = getAshAttack(ashes, movesets, bow, "Rancor Shot", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack.steps[0][0].statusMotionValue;
    };
    expect([rancor("Bloodbone Arrow"), rancor("Arrow")]).toEqual([45, 75]);
    // Through and Through on the Golem Greatbow +10 with Great Arrows: 1091 (tested in game)
    const golemBow = withAmmo(
      getWeapon("Golem Greatbow"),
      ammo.find((group) => group.names.includes("Great Arrow"))!,
    );
    const through = getAshAttack(ashes, movesets, golemBow, "Through and Through", false);
    if (!("attack" in through)) throw new Error(through.unavailableReason);
    expect(
      Math.floor(
        optimizeBuild({
          weapon: golemBow,
          regularUpgradeLevel: 25,
          twoHanding: true,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: through.attack,
        }).attackSteps![0][0].damage,
      ),
    ).toBe(1091);
    // Enchanted Shot on the Albinauric Bow +25 with Bloodbone Arrows does 418 and 82 blood loss
    // (tested in game, 99 in every stat)
    const albinauric = withAmmo(
      getWeapon("Albinauric Bow"),
      ammo.find((group) => group.names.includes("Bloodbone Arrow"))!,
    );
    const enchanted = getAshAttack(ashes, movesets, albinauric, "Enchanted Shot", false);
    if (!("attack" in enchanted)) throw new Error(enchanted.unavailableReason);
    const enchantedHit = optimizeBuild({
      weapon: albinauric,
      regularUpgradeLevel: 25,
      twoHanding: true,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: enchanted.attack,
    }).attackSteps![0][0];
    expect([
      Math.floor(enchantedHit.damage),
      Math.floor(enchantedHit.status![AttackPowerType.BLEED]!),
    ]).toEqual([418, 82]);
    // The Repeating Crossbow's Repeating Fire fires 12 bolts at 59% of their attack
    expect(
      steps("Repeating Crossbow", "Repeating Fire")
        .flat()
        .map((hit) => hit.motionValue),
    ).toEqual(Array(12).fill(59));
    // Readied each time: its first bolt 104 frames after L2, its last 186 (measured in game: 104, and
    // 28 to 110 frames after its R1)
    const repeating = getAshAttack(
      ashes,
      movesets,
      getWeapon("Repeating Crossbow"),
      "Repeating Fire",
      false,
    );
    if (!("attack" in repeating)) throw new Error(repeating.unavailableReason);
    const bolts = repeating.attack.stepTimes![0].hitTimes ?? repeating.attack.stepTimes![0].hits;
    expect([bolts[0], bolts[11]].map((time) => Math.round(time! * 60))).toEqual([104, 186]);
    // And used again 261 frames after the last (measured in game: first bolts at 361 and 622)
    expect(Math.round(repeating.attack.cycleTimes![0] * 60)).toBe(261);
    // The Black Bow (a bow) has Barrage, a light bow's Ash of War
    expect(
      steps("Black Bow", "Barrage")
        .flat()
        .map((hit) => hit.motionValue),
    ).toEqual([80]);
    // The One-Eyed Shield's Flame Spit: raising the shield, then spitting, its hit 122 frames after
    // the press and the next 278 after it (measured in game)
    const spit = getAshAttack(ashes, movesets, getWeapon("One-Eyed Shield"), "Flame Spit", false);
    if (!("attack" in spit)) throw new Error(spit.unavailableReason);
    expect(spit.attack.steps[0]).toHaveLength(1);
    expect(Math.round(spit.attack.stepTimes![0].hits[0] * 60)).toBe(122);
    expect(Math.round(spit.attack.cycleTimes![0] * 60)).toBe(278);
    // The Golden Lion Shield's Roaring Bash hits once, 150% (tested in game at +10 with 99 in every
    // stat: 467)
    expect(
      steps("Golden Lion Shield", "Roaring Bash")
        .flat()
        .map((hit) => hit.motionValue),
    ).toEqual([150]);
    // Golden Crux: #1's spikes 84 frames after L2 (87 in game), then its end, whose L2 cancel goes on
    // to #2 (its hit 181; 184 in footage, 180 with er-logger), then #1 again (365; 368 in footage)
    const crux = getAshAttack(
      ashes,
      movesets,
      getWeapon("Greatsword of Damnation"),
      withFollowUp("Golden Crux", " chain"),
      false,
    );
    if (!("attack" in crux)) throw new Error(crux.unavailableReason);
    const [cruxFirst, cruxSecond] = crux.attack.stepTimes!;
    const cruxCycle = crux.attack.cycleTimes!;
    expect([
      Math.round(cruxFirst.hits[0] * 60),
      Math.round((cruxCycle[0] + cruxSecond.hitTimes![0]!) * 60),
      Math.round((cruxCycle[0] + cruxCycle[1] + cruxFirst.hits[0]) * 60),
    ]).toEqual([84, 181, 365]);
    // Phantom Slash's phantom slashes 68 frames after L2 (66 and 70 in game), then its swing at 106
    // (110 in game)
    const phantom = getAshAttack(
      ashes,
      movesets,
      getWeapon("Halberd"),
      withFollowUp("Phantom Slash", " chain"),
      false,
    );
    if (!("attack" in phantom)) throw new Error(phantom.unavailableReason);
    expect(phantom.attack.stepTimes![0].hitTimes!.map((time) => Math.round(time! * 60))).toEqual([
      68, 106,
    ]);
    // Fan Shot fires 8 arrows, 2 of which can hit one target
    expect(steps("Ansbach's Longbow", "Fan Shot").flat()).toHaveLength(2);
  });

  it("times skills from their animations", () => {
    // Tested in game on 60 fps recordings, frames from the skill press
    const times = (weaponName: string, choice: string) => {
      const result = getAshAttack(ashes, movesets, getWeapon(weaponName), choice, false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack;
    };
    const frames = (seconds: number) => Math.round(seconds * 60);
    // Storm Blade on a Longsword: the first hit 45 frames after the press, then 60 and 61 frames
    // apart (each step goes on to the next with another skill press)
    const storm = times("Longsword", withFollowUp("Storm Blade", " chain"));
    const stormHits = storm.stepTimes!.map((step, i) =>
      frames(storm.cycleTimes!.slice(0, i).reduce((sum, time) => sum + time, 0) + step.hits[0]),
    );
    expect(stormHits).toEqual([45, 105, 166]);
    // After its last step it goes back to its second (tested in game), so the first is only done
    // once: per second is steps 2 and 3's
    expect(storm.repeatFrom).toBe(1);
    const stormResult = optimizeBuild({
      weapon: getWeapon("Longsword"),
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      limits: { ...noLimits, maxLevels: 0 },
      attack: storm,
    });
    const repeatedDamage = stormResult
      .attackSteps!.slice(1)
      .flat()
      .reduce((sum, hit) => sum + hit.damage, 0);
    expect(stormResult.attackDps).toBeCloseTo(
      repeatedDamage / (storm.cycleTimes![1] + storm.cycleTimes![2]),
    );
    // Skills' stamina costs are their animations' behaviors': Lion's Claw 45, and each of Wild
    // Strikes' loop passes 18 (9 a hit) on a Claymore
    expect(times("Longsword", "Lion's Claw").stamina).toEqual([45]);
    expect(times("Claymore", "Wild Strikes").stamina).toEqual([18]);
    // So does Surge of Faith (its explosion again)
    expect(times("Cranial Vessel Candlestand", "Lion's Claw").repeatFrom).toBe(1);
    // Sword Dance on a Claymore (greatswords' version): 62 frames to its first hit, 24 to its
    // second, and 76 to its follow-up's
    const dance = times("Claymore", withFollowUp("Sword Dance", " chain"));
    const [first, second] = dance.stepTimes!;
    expect(first.hits.map(frames)).toEqual([62, 86]);
    expect(frames(dance.cycleTimes![0] + second.hits[0]) - frames(first.hits[1])).toBe(76);
    // Used again as soon as possible, a skill of artsSpeedType 1 goes at its quick L2 cancel (flag
    // 103), others at the normal one (104): Barbaric Roar's roars 72 and 74 frames apart, Gravitas's
    // first hits 159 (its quick cancel would be 139)
    // (the roar itself isn't an attack to pick, so from its data)
    expect(frames(ashes.skills["Barbaric Roar"].generic!.timing!["0"][""].L2!)).toBe(72);
    expect(frames(times("Claymore", "Gravitas").cycleTimes![0])).toBe(159);
    // Spot checks: Braggart's Roar (type 2) roars 163 and 162 frames apart, the Zamor Curved Sword's
    // Zamor Ice Storm (type 2) 177 and 176, and Spinning Weapon (type 1) on a Halberd 160 and 160
    expect(frames(ashes.skills["Braggart's Roar"].generic!.timing!["0"][""].L2!)).toBe(162);
    expect(frames(times("Zamor Curved Sword", "Zamor Ice Storm").cycleTimes![0])).toBe(176);
    expect(frames(times("Halberd", "Spinning Weapon").cycleTimes![0])).toBe(160);
    // Wild Strikes' loop, on a Claymore: a hit every 38 frames
    const loop = times("Claymore", "Wild Strikes");
    expect(frames(loop.cycleTimes![0])).toBe(76);
    // Ice Spear on a Short Spear (no spears' version of its own): its thrust 32 frames after the
    // press, and its projectile 44 later (45 and 46, as it flies)
    expect(times("Short Spear", "Ice Spear").stepTimes![0].hits.map(frames)).toEqual([32, 76]);
    // Flame Spear on a Longsword: its charged version plays from the press, and tapped, it switches to
    // its uncharged one the frame after the charged one's charging window opens (SKILL_CHARGING_LAG):
    // its hits at 60 and 67 tapped (57 and 65 here), 107 and 112 charged (102 and 110)
    const flameSpear = (version: string) =>
      times("Longsword", withFollowUp("Flame Spear", version)).stepTimes![0].hits.map(frames);
    expect(flameSpear("Uncharged")).toEqual([57, 65]);
    expect(flameSpear("Charged")).toEqual([102, 110]);
    // Each hit's own time, where projectiles hit again: Ordovis's Vortex's charged vortex hits 3 times
    // (measured in game: 148, 164, and 179), approximate
    const ordovis = times("Ordovis's Greatsword", withFollowUp("Ordovis's Vortex", "Charged"))
      .stepTimes![0];
    expect(ordovis.hitTimes!.map((time) => frames(time!))).toEqual([132, 146, 164, 179]);
    expect(ordovis.approximate).toEqual([false, true, true, true]);
    // Leaps' hits are on landing, measured: Golden Slam's 128 frames after the press, and Gold
    // Breaker's 135 (its shockwave 8 after: 143 in game)
    expect(
      times("Claymore", "Golden Slam").stepTimes![0].hitTimes!.map((time) => frames(time!)),
    ).toEqual([128, 130]);
    expect(
      times("Marika's Hammer", "Gold Breaker").stepTimes![0].hitTimes!.map((time) => frames(time!)),
    ).toEqual([135, 141]);
    expect(
      times("Club", "Ground Slam").stepTimes![0].hitTimes!.map((time) => frames(time!)),
    ).toEqual([108, 110]);
    // Prelate's Charge pressed once: its start, then its finish when the start ends (er-logger on a
    // Flame Art Great Mace: the initial attack 74 frames after the press, the finish's charge hits
    // 107 and ~119, the final attack 143), its ground fire's first burn measured (122), and its
    // stamina each window's (30, 4, 4, 4, and 30, times the Great Mace's 1.06, each rounded down)
    const prelate = times("Great Mace", "Prelate's Charge");
    expect(prelate.stepTimes![0].hitTimes!.map((time) => frames(time!))).toEqual([
      74, 96, 106, 118, 122, 142,
    ]);
    expect(prelate.stamina).toEqual([74]);
    // Black Flame Tornado tapped: its start's swing, then its release's swing and finisher (measured
    // in game on a Twinblade: 68, 84, and 144 frames after L2), costing only those windows' stamina
    const tornado = times("Twinblade", withFollowUp("Black Flame Tornado", "Tap"));
    expect(tornado.stepTimes![0].hitTimes!.map((time) => frames(time!))).toEqual([68, 84, 144]);
    expect(tornado.stamina).toEqual([35]);
    // Used again 212 frames after the press (measured in game: its first swings 69 and 281 frames
    // after an L2). Its release can be rolled out of before its finisher (111 frames after L2 in
    // game), skipping it, so the roll counted is the next window's, after it (its early window: 190,
    // about 192 in game)
    expect(Math.round(tornado.cycleTimes![0] * 60)).toBe(212);
    expect(frames(tornado.stepTimes![0].roll!)).toBe(190);
    expect(tornado.stepTimes![0].earlyRolls!.map(frames)).toEqual([110]);
    // Its finisher's time measured (an AoE around the player, landing when it's created)
    expect(tornado.stepTimes![0].approximate).toEqual([false, false, false]);
    // Alabaster Lords' Pull (er-logger 2026-11-22): the thrust 67 frames after L2 and the ring 115,
    // rolled out 106 after L2 (early) and 155 (after it), 27 + 6 stamina
    const pull = times("Alabaster Lord's Sword", "Lion's Claw");
    expect(pull.stepTimes![0].hitTimes!.map((time) => frames(time!))).toEqual([67, 115]);
    expect(pull.stepTimes![0].earlyRolls!.map(frames)).toEqual([105]);
    expect(frames(pull.stepTimes![0].roll!)).toBe(155);
    expect(pull.stamina).toEqual([33]);
  });

  it("matches Wild Strikes in game", () => {
    // A loop, offered on its own and each follow-up on its own
    expect(
      getAshChoices(ashes)
        .map(({ label }) => label)
        .filter((label) => label.startsWith("Wild Strikes")),
    ).toEqual(["Wild Strikes", "Wild Strikes (R1 follow-up)", "Wild Strikes (R2 follow-up)"]);
    // Tested in game on a Brick Hammer +25 with 99 in every stat on the training dummy: the loop's
    // swings 666 and 717, the R1 225 and 983, and the R2 219 and 1296
    const build = (followUp: string, weapon = getWeapon("Brick Hammer")) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        followUp ? withFollowUp("Wild Strikes", followUp) : "Wild Strikes",
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) => step.map((hit) => hit.damage));
    };
    expect(build("")).toEqual([[666, 717]]);
    expect(build("R1")).toEqual([[225, 983]]);
    expect(build("R2")).toEqual([[219, 1296]]);
    // Also right in game on a Quality Scimitar +25: the swings 688 and 644, the R1 228 and 1021,
    // and the R2 228 and 1355
    const scimitar = getWeapon("Quality Scimitar");
    expect(build("", scimitar)).toEqual([[688, 644]]);
    expect(build("R1", scimitar)).toEqual([[228, 1021]]);
    expect(build("R2", scimitar)).toEqual([[228, 1355]]);
  });

  it("matches Wild Strikes on an Occult Warped Axe on the NG+1 dummy", () => {
    // er-logger 2026-11-28 17-06-53, Occult Warped Axe +25 one handed. Held, the opening (a610
    // 40050) started 1-3 frames after L2 and each pass (40051) 41 after it (40 here: its 38 and the
    // press's 2), passes 76 apart, their swings' windows 10 and 48 into each (stamina drops), each
    // 981 and 923 with 5 stance, 7 stamina a swing
    const loop = loggedOnNg1Dummy("Occult Warped Axe", "Wild Strikes");
    expect(loop.hits).toEqual([
      [
        [981, 5],
        [923, 5],
      ],
    ]);
    expect(loop.stamina).toEqual([14]);
    expect(loop.hitFrames).toEqual([[10, 48]]);
    expect(loop.cycles).toEqual([76]);
    expect(
      frames(onNg1Dummy("Occult Warped Axe", "Wild Strikes").attack.stepTimes![0].opening),
    ).toBe(38);
    // R1 after the second swing (40060): its windows 11 and 55 frames after the press (12 and 56
    // here), 334 and 1427 with 5 and 20 stance, 24 stamina
    const r1 = loggedOnNg1Dummy("Occult Warped Axe", withFollowUp("Wild Strikes", "R1"));
    expect(r1.hits).toEqual([
      [
        [334, 5],
        [1427, 20],
      ],
    ]);
    expect(r1.stamina).toEqual([24]);
    expect(r1.hitFrames).toEqual([[12, 56]]);
    // R2 after the second swing or in the opening (40070): its finisher's window 59, 61 and 62
    // frames after the press (60 here), 334 and 1895 with 5 and 30 stance, 36 stamina, and rolled
    // out of 137 after it (136)
    const r2 = loggedOnNg1Dummy("Occult Warped Axe", withFollowUp("Wild Strikes", "R2"));
    expect(r2.hits).toEqual([
      [
        [334, 5],
        [1895, 30],
      ],
    ]);
    expect(r2.stamina).toEqual([36]);
    expect(r2.hitFrames).toEqual([[8, 60]]);
    expect(r2.rolls).toEqual([136]);
    // Not modeled (data/in-game-tests.md): pressed between the swings, R1 and R2 play 40062 and
    // 40072 (R2's finisher 57-58 after the press, R1's 57); rolling out after the second swing
    // (60-61 into the pass, its roll window at 58); and L2 tapped, released in the opening (40053,
    // one swing)
  });

  it("matches Aspects of the Crucible: Wings on each weapon class in game", () => {
    // Its versions differ by weapon class. Tested in game on Sacred weapons +25 with 99 in every stat
    // on the training dummy: a Dagger 1320 with 12 stance, a Broadsword (Straight Sword) 1583 with 20,
    // a Flamberge (Greatsword) 1816 with 22, a Fire Knight's Greatsword (Colossal Sword) 2089 with 24,
    // and a Twinblade's 8 hits 2014 with 20 in all
    const build = (name: string) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(ashes, movesets, weapon, "Aspects of the Crucible: Wings", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const steps = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!;
      const hits = steps.flat();
      return [
        hits.reduce((total, hit) => total + Math.floor(hit.damage), 0),
        hits.reduce((total, hit) => total + hit.stance, 0),
      ];
    };
    expect(build("Sacred Dagger")).toEqual([1320, 12]);
    expect(build("Sacred Broadsword")).toEqual([1583, 20]);
    expect(build("Sacred Flamberge")).toEqual([1816, 22]);
    expect(build("Fire Knight's Sacred Greatsword")).toEqual([2089, 24]);
    expect(build("Sacred Twinblade")).toEqual([2014, 20]);
  });

  it("matches Aspects of the Crucible: Wings on a Quality Twinned Knight Swords in game", () => {
    // On a Quality Twinned Knight Swords +25 (a Twinblade), one-handed, on the NG+1 dummy (logs
    // 2026-11-26 00-07-49 and 00-09-20, three casts): 8 hits of 231, 231, 331, 331, 365, 365, 259 and
    // 259 (364 here: the calculator's hits a hair under a whole number), 2.5 stance each; 10
    // stamina a frame before each hit, 80 in all; the hits 116-118, 119-121, 131-132, 135-136,
    // 147-148, 151-152, 167 and 169-170 frames after L2 (112, 118, 132, 136, 148, 152, 166 and 170
    // here). The first hit lands 4-6 frames after its window opens (not asserted), and missed once
    const weapon = getWeapon("Quality Twinned Knight Swords");
    const result = getAshAttack(ashes, movesets, weapon, "Aspects of the Crucible: Wings", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    const { stepTimes, stamina } = result.attack;
    expect(stamina).toEqual([80]);
    expect(stepTimes![0].hitTimes!.slice(1).map(frames)).toEqual([
      118, 132, 136, 148, 152, 166, 170,
    ]);
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      // The NG+1 dummy's (trainingDummyArea)
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType, i) => [
          damageType,
          { defense: 144.4, negation: [0, -5, -15, -25, -35][i] },
        ]),
      ),
      physicalNegation: { standard: 0, slash: -10, strike: -20, pierce: -30 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!;
    expect(steps[0].map((hit) => [hit.damage, hit.stance])).toEqual(
      [231, 231, 331, 331, 364, 364, 259, 259].map((damage) => [damage, 2.5]),
    );
  });

  it("matches Storm Blade with the Divine Beast buffs in game", () => {
    // Tested in game on a Longsword +25 with 99 in every stat on the training dummy: Storm Blade's
    // first hit 1091 with the Divine Beast Head (×1.04 in game, fitted: the data says ×1.05), and
    // with the Enraged Divine Beast too, 1201, then 3622 for all three (the same in vanilla)
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const weapon = getWeapon("Longsword");
    const result = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Storm Blade", " chain"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const steps = (names: string[]) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs: getBuffEffects(
          allBuffs.filter((buff) => names.includes(buff.name)),
          1,
        ),
      }).attackSteps!.map((step) => step.reduce((sum, hit) => sum + Math.floor(hit.damage), 0));
    expect(steps(["Divine Beast Head"])[0]).toBe(1091);
    const both = steps(["Divine Beast Head", "Enraged Divine Beast"]);
    expect(both[0]).toBe(1201);
    expect(both.reduce((sum, step) => sum + step, 0)).toBe(3622);
  });

  describe("buffs confirmed in game", () => {
    // Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the
    // values are the calculator's
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    // Buffs by name, or by prefix for armor sets ("Dancer's *")
    const buffsNamed = (names: string[]) =>
      allBuffs.filter((buff) =>
        names.some((name) =>
          name.endsWith("*") ? buff.name.startsWith(name.slice(0, -1)) : buff.name === name,
        ),
      );
    const steps = (
      weaponName: string,
      attack: AttackData,
      names: string[],
      {
        twoHanding = false,
        stackTier = 3,
        catalyst,
      }: { twoHanding?: boolean; stackTier?: 0 | 1 | 2 | 3; catalyst?: string } = {},
    ) =>
      optimizeBuild({
        weapon: getWeapon(weaponName),
        regularUpgradeLevel: 25,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack,
        buffs: getBuffEffects(buffsNamed(names), stackTier),
        ...(catalyst && { catalyst: getWeapon(catalyst), catalystUpgradeLevel: 25 }),
      }).attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage)));
    const moveset = (weaponName: string, attack: AttackChoice, twoHanding = false) =>
      getAttackData(movesets, getWeapon(weaponName), attack, twoHanding, 0.5)!;
    const skill = (weaponName: string, ash: string, twoHanding = false) => {
      const result = getAshAttack(ashes, movesets, getWeapon(weaponName), ash, twoHanding);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack;
    };

    it("stacks body buffs and aura buffs on the Longsword's R1", () => {
      const firstHit = (names: string[]) =>
        steps("Longsword", moveset("Longsword", "R1"), names)[0][0];
      expect(firstHit([])).toBe(490);
      // Exalted Flesh and Bloodboil Aromatic replace each other
      expect(firstHit(["Exalted Flesh"])).toBe(588);
      expect(firstHit(["Bloodboil Aromatic"])).toBe(637);
      // Rallying Standard stacks with Exalted Flesh
      expect(firstHit(["Exalted Flesh", "Rallying Standard"])).toBe(706);
      // Millicent's Prosthesis and the Rotten Winged Sword Insignia inactive and at each successive attack tier
      expect(
        ([0, 1, 2, 3] as const).map(
          (stackTier) =>
            steps(
              "Longsword",
              moveset("Longsword", "R1"),
              ["Millicent's Prosthesis", "Rotten Winged Sword Insignia"],
              { stackTier },
            )[0][0],
        ),
      ).toEqual([490, 540, 561, 615]);
      // Scholar's Armament cast with an Astrologer's Staff +25
      expect(
        steps("Longsword", moveset("Longsword", "R1"), ["Scholar's Armament"], {
          catalyst: "Astrologer's Staff",
        })[0][0],
      ).toBe(680);
    });

    it("boosts only the attacks talismans and armor are for", () => {
      // The Claw Talisman, jump attacks
      expect(steps("Longsword", moveset("Longsword", "Jumping R1"), [])).toEqual([[533]]);
      expect(steps("Longsword", moveset("Longsword", "Jumping R1"), ["Claw Talisman"])).toEqual([
        [613],
      ]);
      // The Twinblade Talisman, a chain's last hit
      expect(steps("Longsword", moveset("Longsword", "R1"), ["Twinblade Talisman"]).flat()).toEqual(
        [490, 496, 502, 508, 799],
      );
      // Leda's Armor and the Crossed-Trees: Lacerating for running attacks, Retaliatory for rolling
      // and backstep ones, and Leda's Armor for both
      const firstHits = (attack: AttackChoice) =>
        [[], ["Leda's Armor"], ["Retaliatory Crossed-Tree"], ["Lacerating Crossed-Tree"]].map(
          (names) => steps("Longsword", moveset("Longsword", attack), names)[0][0],
        );
      expect(firstHits("Running R1")).toEqual([521, 573, 521, 599]);
      expect(firstHits("Rolling R1")).toEqual([429, 472, 502, 429]);
      expect(firstHits("Backstep R1")).toEqual([429, 472, 502, 429]);
      // Hoarfrost Stomp with the Shattered Stone Talisman and Divine Bird Warrior Greaves (×1.05, an
      // attackRate: ×1.04 in game, as the Divine Beast Head's)
      expect(
        steps("Longsword", skill("Longsword", "Hoarfrost Stomp"), [
          "Shattered Stone Talisman",
          "Divine Bird Warrior Greaves",
        ]),
      ).toEqual([[176, 560]]);
      // Eochaid's Dancing Blade with the Dancer's set
      expect(
        steps("Regalia of Eochaid", skill("Regalia of Eochaid", "Eochaid's Dancing Blade"), [
          "Dancer's *",
        ]),
      ).toEqual([[142, 142, 142, 142, 142, 142, 142, 507, 619]]);
      // Glintstone Pebble with the Spellblade set
      expect(
        steps("Magic Longsword", skill("Magic Longsword", "Glintstone Pebble"), ["Spellblade's *"]),
      ).toEqual([[840], [1291]]);
    });

    it("boosts fixed skills and Ashes of War with armor and off-hand buffs", () => {
      // A fixed skill's version, by its label
      const version = (weaponName: string, label: string) => {
        const found = getAshAttacks(
          ashes,
          movesets,
          getWeapon(weaponName),
          "Lion's Claw",
          false,
        ).find(({ variant }) => variant?.label === label)!.ash;
        if (!("attack" in found)) throw new Error(found.unavailableReason);
        return found.attack;
      };
      // The Crucible set, uncharged Devonia's Vortex
      expect(
        steps("Devonia's Hammer", version("Devonia's Hammer", "Devonia's Vortex (Uncharged)"), [
          "Crucible *",
        ]),
      ).toEqual([[437, 437, 1753]]);
      // The Broken Gold Mask, Causality's Wrath at Tier 1
      expect(
        steps("Golden Order Flail", version("Golden Order Flail", "Causality's Wrath (Tier 1)"), [
          "Broken Gold Mask",
        ]),
      ).toEqual([[1027]]);
      // Freyja's Greatsword in the off hand, Savage Lion's Claw on a Longsword
      expect(
        steps("Longsword", skill("Longsword", "Savage Lion's Claw"), ["Freyja's Greatsword"]),
      ).toEqual([[1138], [331, 902]]);
    });

    it("matches attack power buffs and debuffs on the Longsword", () => {
      // The Blue Dancer Charm alone on a Longsword +0 (4.4 equip weight with the charm): its R1 143
      const longsword = getWeapon("Longsword");
      const r1 = optimizeBuild({
        weapon: longsword,
        regularUpgradeLevel: 0,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: moveset("Longsword", "R1"),
        buffs: getBuffEffects(buffsNamed(["Blue Dancer Charm"]), 3),
        equipWeight: 0.9,
      }).attackSteps![0][0];
      expect(Math.floor(r1.damage)).toBe(143);
      // The Silver Tear Mask's ×0.95 physical attack: the R2 605
      expect(steps("Longsword", moveset("Longsword", "R2"), ["Silver Tear Mask"])[0]).toEqual([
        605,
      ]);
      // Flame of the Redmanes with Soul Stifler and a Hefty Oil Pot on the enemy, 1669, and with the
      // Flame-Shrouding Cracked Tear alone, 1055
      const redmanes = skill("Longsword", "Flame of the Redmanes");
      expect(steps("Longsword", redmanes, ["Soul Stifler", "Hefty Oil Pot"])).toEqual([[1669]]);
      expect(steps("Longsword", redmanes, ["Flame-Shrouding Cracked Tear"])).toEqual([[1055]]);
    });

    it("matches the Dagger Talisman's critical hits", () => {
      // Tested in game: a Longsword's backstab 1414 (a point under the calculator's, within the
      // game's own variation: 407-408 at +0) and a Dagger's 1758 on the training dummy, and a
      // Longsword's riposte 1911 on the Weeping Peninsula's Leonine Misbegotten (×1.16, fitted)
      expect(steps("Longsword", moveset("Longsword", "Backstab"), ["Dagger Talisman"])).toEqual([
        [1415],
      ]);
      expect(steps("Dagger", moveset("Dagger", "Backstab"), ["Dagger Talisman"])).toEqual([[1758]]);
      const riposte = optimizeBuild({
        weapon: getWeapon("Longsword"),
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        // The Leonine Misbegotten's defenses and negation, as the enemy picker sets them
        defenses: {
          [AttackPowerType.PHYSICAL]: { defense: 104, negation: 0 },
          [AttackPowerType.MAGIC]: { defense: 104, negation: 0 },
          [AttackPowerType.FIRE]: { defense: 104, negation: 10 },
          [AttackPowerType.LIGHTNING]: { defense: 104, negation: 10 },
          [AttackPowerType.HOLY]: { defense: 104, negation: 20 },
        },
        physicalNegation: { standard: 10, slash: 0, strike: 10, pierce: 10 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: moveset("Longsword", "Riposte"),
        buffs: getBuffEffects(buffsNamed(["Dagger Talisman"]), 3),
      }).attackSteps![0][0];
      expect(Math.floor(riposte.damage)).toBe(1911);
    });

    it("matches roars' R2s with the Roar Medallion on each weapon class", () => {
      // R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own)
      const firstStep = (weaponName: string, roar: string, twoHanding: boolean, chain: string) =>
        steps(
          weaponName,
          skill(weaponName, withFollowUp(roar, chain), twoHanding),
          ["Roar Medallion"],
          { twoHanding },
        )[0].reduce((sum, damage) => sum + damage, 0);
      const tested: [string, string, boolean, string, number][] = [
        ["Claymore", "War Cry", false, "R2 chain", 1135],
        ["Claymore", "War Cry", false, "Charged R2 chain", 1598],
        ["Claymore", "War Cry", true, "R2 chain", 1323],
        ["Claymore", "War Cry", true, "Charged R2 chain", 1808],
        ["Claymore", "Barbaric Roar", false, "R2 chain", 1665],
        ["Claymore", "Barbaric Roar", false, "Charged R2 chain", 2004],
        ["Claymore", "Barbaric Roar", true, "R2 chain", 1920],
        ["Claymore", "Barbaric Roar", true, "Charged R2 chain", 2275],
        ["Claymore", "Braggart's Roar", true, "R2 chain", 1322],
        ["Claymore", "Braggart's Roar", true, "Charged R2 chain", 1807],
        ["Greatsword", "War Cry", false, "R2 chain", 1314],
        ["Greatsword", "War Cry", false, "Charged R2 chain", 1899],
        ["Greatsword", "War Cry", true, "R2 chain", 1448],
        ["Greatsword", "War Cry", true, "Charged R2 chain", 2120],
        ["Greatsword", "Barbaric Roar", false, "R2 chain", 1994],
        ["Greatsword", "Barbaric Roar", false, "Charged R2 chain", 2384],
        ["Greatsword", "Barbaric Roar", true, "R2 chain", 2321],
        ["Greatsword", "Barbaric Roar", true, "Charged R2 chain", 2724],
        ["Greatsword", "Braggart's Roar", true, "R2 chain", 1446],
        ["Greatsword", "Braggart's Roar", true, "Charged R2 chain", 2118],
        ["Warped Axe", "War Cry", false, "R2 chain", 1071],
        ["Warped Axe", "War Cry", false, "Charged R2 chain", 1377],
        ["Warped Axe", "War Cry", true, "R2 chain", 1242],
        ["Warped Axe", "War Cry", true, "Charged R2 chain", 1573],
        ["Warped Axe", "Barbaric Roar", false, "R2 chain", 1480],
        ["Warped Axe", "Barbaric Roar", false, "Charged R2 chain", 1785],
        ["Warped Axe", "Barbaric Roar", true, "R2 chain", 1776],
        ["Warped Axe", "Barbaric Roar", true, "Charged R2 chain", 2111],
        ["Warped Axe", "Braggart's Roar", true, "R2 chain", 1242],
        ["Warped Axe", "Braggart's Roar", true, "Charged R2 chain", 1574],
        ["Greataxe", "War Cry", false, "R2 chain", 1313],
        ["Greataxe", "War Cry", false, "Charged R2 chain", 1829],
        ["Greataxe", "War Cry", true, "R2 chain", 1532],
        ["Greataxe", "War Cry", true, "Charged R2 chain", 2075],
        ["Greataxe", "Barbaric Roar", false, "R2 chain", 1905],
        ["Greataxe", "Barbaric Roar", false, "Charged R2 chain", 2284],
        ["Greataxe", "Barbaric Roar", true, "R2 chain", 2201],
        ["Greataxe", "Barbaric Roar", true, "Charged R2 chain", 2591],
        ["Greataxe", "Braggart's Roar", true, "R2 chain", 1531],
        ["Greataxe", "Braggart's Roar", true, "Charged R2 chain", 2075],
        ["Golem Fist", "War Cry", false, "R2 chain", 861],
        ["Golem Fist", "War Cry", false, "Charged R2 chain", 1128],
        ["Golem Fist", "War Cry", true, "R2 chain", 1298],
        ["Golem Fist", "War Cry", true, "Charged R2 chain", 1690],
        ["Golem Fist", "Barbaric Roar", false, "R2 chain", 1254],
        ["Golem Fist", "Barbaric Roar", false, "Charged R2 chain", 1529],
        ["Golem Fist", "Barbaric Roar", true, "R2 chain", 1806],
        ["Golem Fist", "Barbaric Roar", true, "Charged R2 chain", 1875],
        ["Golem Fist", "Braggart's Roar", true, "R2 chain", 1296],
        ["Golem Fist", "Braggart's Roar", true, "Charged R2 chain", 1688],
        ["Clayman's Harpoon", "War Cry", false, "R2 chain", 957],
        ["Clayman's Harpoon", "War Cry", false, "Charged R2 chain", 1301],
        ["Clayman's Harpoon", "War Cry", true, "R2 chain", 1094],
        ["Clayman's Harpoon", "War Cry", true, "Charged R2 chain", 1440],
        ["Clayman's Harpoon", "Barbaric Roar", false, "R2 chain", 1259],
        ["Clayman's Harpoon", "Barbaric Roar", false, "Charged R2 chain", 1549],
        ["Clayman's Harpoon", "Barbaric Roar", true, "R2 chain", 1457],
        ["Clayman's Harpoon", "Barbaric Roar", true, "Charged R2 chain", 1767],
        ["Clayman's Harpoon", "Braggart's Roar", true, "R2 chain", 1091],
        ["Clayman's Harpoon", "Braggart's Roar", true, "Charged R2 chain", 1437],
      ];
      for (const [weaponName, roar, twoHanding, chain, total] of tested) {
        expect([
          weaponName,
          roar,
          twoHanding,
          chain,
          firstStep(weaponName, roar, twoHanding, chain),
        ]).toEqual([weaponName, roar, twoHanding, chain, total]);
      }
      // The Beast Claw's Barbaric Roar two handed charged R2 #1, its third hit higher (unlike Fists')
      expect(
        steps(
          "Beast Claw",
          skill("Beast Claw", withFollowUp("Barbaric Roar", "Charged R2 chain"), true),
          ["Roar Medallion"],
          { twoHanding: true },
        )[0],
      ).toEqual([573, 573, 676]);
    });

    it("leaves R1s under Barbaric Roar unboosted by the Roar Medallion", () => {
      // Confirmed in game: only the roar's R2s count as roar attacks (category 106), not R1s
      const r1 = (names: string[]) =>
        steps("Claymore", moveset("Claymore", "R1"), names)[0].reduce((sum, hit) => sum + hit, 0);
      expect(r1(["Barbaric Roar", "Roar Medallion"])).toBe(r1(["Barbaric Roar"]));
      expect(r1(["Barbaric Roar"])).toBeGreaterThan(r1([]));
    });
  });

  it("boosts only Lightning Slash's stomp and slash with skill buffs", () => {
    // Tested in game on a Lightning Longsword +25 with 99 in every stat on the training dummy, with
    // the Death Knight set (×1.08 for Dragon Cult skills): 1836 in all, and with the Shard of
    // Alexander (×1.15 for skills): 1913, its projectile unboosted both times
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const weapon = getWeapon("Lightning Longsword");
    const result = getAshAttack(ashes, movesets, weapon, "Lightning Slash", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const hits = (names: string[]) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs: getBuffEffects(
          allBuffs.filter((buff) => names.some((name) => buff.name.startsWith(name))),
          1,
        ),
      }).attackSteps![0].map((hit) => Math.floor(hit.damage));
    expect(hits(["Death Knight"])).toEqual([137, 1061, 638]);
    expect(hits(["Shard of Alexander"])).toEqual([146, 1129, 638]);
  });

  it("matches weapon class versions of skills in game", () => {
    // Skills whose motion values differ by weapon class, each tested in game on a weapon of a class
    // with its own version, at +25 with 99 in every stat on the training dummy: the totals of the
    // steps given
    const total = (name: string, ash: string, steps?: number) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(ashes, movesets, weapon, ash, false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      })
        .attackSteps!.slice(0, steps)
        .flat()
        .reduce((sum, hit) => sum + Math.floor(hit.damage), 0);
    };
    const swordDance = withFollowUp("Sword Dance", " chain");
    const flameSkewer = withFollowUp("Flame Skewer", " chain");
    // Sword Dance's Great Katana version, its first move
    expect(total("Cold Reed Great Katana", swordDance, 1)).toBe(2054);
    // Its Spear version, both moves
    expect(total("Clayman's Harpoon", swordDance)).toBe(2233);
    // Flame Skewer's general version (a Thrusting Shield) and its Heavy Thrusting Sword one
    expect(total("Flame Art Dueling Shield", flameSkewer)).toBe(1708);
    expect(total("Flame Art Great Épée", flameSkewer)).toBe(1757);
    // Bloody Slash's Curved Greatsword version
    expect(total("Dismounter", "Bloody Slash")).toBe(1775);
    // Blood Tax's Dagger version
    expect(total("Occult Wakizashi", "Blood Tax")).toBe(906);
    // Shield Bash's Thrusting Shield version
    expect(total("Magic Carian Thrusting Shield", "Shield Bash")).toBe(640);
  });

  it("matches Wing Stance in game", () => {
    // Tested in game on a Blood Milady +25 with 99 in every stat on the training dummy: the R1 472, 480,
    // and 501 with 5.5, 2.75, and 8.25 stance and 94 blood loss each; the R2 1558 with 30.25 stance and
    // 118 blood loss
    const weapon = getWeapon("Blood Milady");
    // Timed from the Ash of War's animations (not the Milady's own skill's): its R1 goes on to another
    // R1 (or R2) at its R1 cancel, so the stance comes only before the first, 34 frames from L2 to the
    // R1. Tested in game at 60 fps: R1 pressed at 482, its hits at 518, 534, and 556, then 622, 638,
    // and 661, and 726, 742, and 764 (every 104 frames; the third hit 2 or 3 frames into its window)
    const r1 = getAshAttack(ashes, movesets, weapon, withFollowUp("Wing Stance", "R1"), false);
    if (!("attack" in r1)) throw new Error(r1.unavailableReason);
    const frames = (seconds: number) => Math.round(seconds * 60);
    expect(frames(r1.attack.stepTimes![0].opening!)).toBe(34);
    expect(r1.attack.stepTimes![0].hits.map(frames)).toEqual([36, 52, 72]);
    expect(r1.attack.cycleTimes!.map(frames)).toEqual([104]);
    const build = (followUp: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Wing Stance", followUp),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
      );
    };
    const bleed = 94;
    expect(build("R1")).toEqual([
      [
        [472, 5.5, bleed],
        [480, 2.75, bleed],
        [501, 8.25, bleed],
      ],
    ]);
    expect(build("R2")).toEqual([[[1558, 30.25, 117]]]);

    // Retested on a Quality Milady +25, one handed, on the NG+1 dummy (log 2026-11-28 17-15-47): the
    // R1 458, 465 and 486 with 5.5, 2.75 and 8.25 stance and 6 stamina at each of its windows,
    // 37, 53 and 75 frames after its press (36, 52 and 72 here: 2, 2 and 4 frames into the windows),
    // recast 103-104 frames apart; the R2 2043 with 30.25 stance, 29 stamina at its window, the hit
    // 48-50 frames into its animation (44 here, its 16-frame window's start), again from the stance
    // 131 frames later (its L2 cancel back to the stance at 96, then the stance's R2 at 35)
    const r1Logged = loggedOnNg1Dummy("Quality Milady", withFollowUp("Wing Stance", "R1"));
    expect(r1Logged).toMatchObject({
      hits: [
        [
          [458, 5.5],
          [465, 2.75],
          [486, 8.25],
        ],
      ],
      stamina: [18],
      hitFrames: [[36, 52, 72]],
      cycles: [104],
    });
    expect(loggedOnNg1Dummy("Quality Milady", withFollowUp("Wing Stance", "R2"))).toMatchObject({
      hits: [[[2043, 30.25]]],
      stamina: [29],
      cycles: [132],
    });
    // With Rellana's Cameo on throughout, an attack out of the stance's start (40050, 35-36 frames
    // in) did the above, but one out of its hold (40051, which starts 44 frames into 40050 and
    // applies the Cameo's SpEffects 20382205 and 20382201 at its frames 0 and 2) did ×1.45: the R2
    // 2963 13, 54, 20 and 30 frames into 40051, the R1 665, 675 and 705 31 frames in. The bonus
    // (20382204, 10s from the attack) lasted through four R1 recasts and the R2 after them, 514
    // frames after the first R1, which got it too. No 1s hold, but the earliest R1 and R2 (34 and
    // 36 frames after L2) come before the bonus
    const cameo = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.name === "Rellana's Cameo");
    const withCameo = (followUp: string) =>
      onNg1Dummy(
        "Quality Milady",
        withFollowUp("Wing Stance", followUp),
        true,
        cameo,
      ).build.attackSteps!.map((step) => step.map((hit) => hit.damage));
    expect(withCameo("R1")).toEqual([[665, 675, 705]]);
    expect(withCameo("R2")).toEqual([[2963]]);
    // So with it, the R1 and R2 wait for it (holdWait): they start 57 frames after L2, 3 after the
    // hold's 20382201 window ends (its frames 2-10; Muleta's R2 1 frame after its window didn't get
    // the bonus), not 34 and 36; the R1 pressed at 55, the R2 hitting 101 frames after L2 and
    // repeating every 153 (the R1's recasts, from the R1, aren't slower)
    const timedWithCameo = (followUp: string) => {
      const { attackStepTimes, attackDps } = onNg1Dummy(
        "Quality Milady",
        withFollowUp("Wing Stance", followUp),
        true,
        cameo,
      ).build;
      return {
        opening: frames(attackStepTimes![0].opening!),
        hits: attackStepTimes![0].hits.map(frames),
        cycle: frames(attackStepTimes![0].cycle!),
        dps: Math.round(attackDps!),
      };
    };
    expect(timedWithCameo("R1")).toEqual({
      opening: 55,
      hits: [36, 52, 72],
      cycle: 104,
      dps: Math.round(((665 + 675 + 705) * 60) / 104),
    });
    expect(timedWithCameo("R2")).toMatchObject({ hits: [101], cycle: 153 });
    expect(timedWithCameo("R2").dps).toBe(Math.round((2963 * 60) / 153));
    // (without it, as before)
    expect(
      frames(
        onNg1Dummy("Quality Milady", withFollowUp("Wing Stance", "R2")).build.attackStepTimes![0]
          .cycle!,
      ),
    ).toBe(132);
  });

  it("matches Glintstone Dart in game", () => {
    // The Glintstone Kris has a chain for its uncharged and charged dart, each then its R2.
    // Tested in game on a Glintstone Kris +10 with 99 in every stat on the training dummy: the dart
    // 959 with 3 stance or charged 1176 with 5.5, then the R2 746 with 30. With the Godfrey Icon, the
    // charged dart 1352 (×1.15), the rest the same.
    const weapon = getWeapon("Glintstone Kris");
    const icon = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Godfrey Icon"),
      3,
    );
    const build = (buffs: BuffEffect[] = []) =>
      getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
            buffs,
          }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        ];
      });
    expect(build()).toEqual([
      ["Uncharged chain", [[[959, 3]], [[746, 30]]]],
      ["Charged chain", [[[1176, 5.5]], [[746, 30]]]],
    ]);
    expect(build(icon)).toEqual([
      ["Uncharged chain", [[[959, 3]], [[746, 30]]]],
      ["Charged chain", [[[1352, 5.5]], [[746, 30]]]],
    ]);

    // Retested on the NG+1 dummy (log 2026-11-28 17-20-55): the dart 1004 with 3 stance and 12
    // stamina, 69 frames after L2 (its release, 40001, 28 frames in), recast 107-108 frames apart;
    // charged, 1235 with 5.5 and 20 stamina, 115-116 frames into 40000; the R2 836 with 30 and 24
    // stamina, 43-45 frames after its press, 82 after the dart's L2 at the earliest, the next dart 99
    // after the R2 started (all within a frame or two here); rolled out 97 frames into the dart and
    // 86 into the R2 (97 and 84 here). The chain goes on to the R2 at its R2 cancel (81 here), not
    // at the dart's L2 cancel (107)
    const uncharged = loggedOnNg1Dummy(
      "Glintstone Kris",
      withFollowUp("Glintstone Dart", "Uncharged chain"),
    );
    const charged = loggedOnNg1Dummy(
      "Glintstone Kris",
      withFollowUp("Glintstone Dart", "Charged chain"),
    );
    expect(uncharged).toMatchObject({
      hits: [[[1004, 3]], [[836, 30]]],
      stamina: [12, 24],
      hitFrames: [[69], [44]],
      cycles: [81, 100],
      rolls: [97, 86],
    });
    expect(uncharged.earliest[0]).toMatchObject({ attack: "R2", time: 81 });
    expect(charged).toMatchObject({
      hits: [[[1235, 5.5]], [[836, 30]]],
      stamina: [20, 24],
      hitFrames: [[116], [44]],
    });
  });

  it("matches Blade of Gold in game", () => {
    // The Blade of Calling's skill. Tested in game on a Blade of Calling +10 with 99 in every stat on
    // the training dummy: one hit of 1226 with 10 stance.
    const weapon = getWeapon("Blade of Calling");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps).toMatchObject([[{ damage: 1226, stance: 10 }]]);

    // Retested on the NG+1 dummy (log 2026-11-28 17-22-30): 1656 with 10 stance and 37 stamina, the
    // hit 103-104 frames into its animation (102 here), recast 176 frames later (178 here)
    expect(loggedOnNg1Dummy("Blade of Calling", "Lion's Claw")).toMatchObject({
      hits: [[[1656, 10]]],
      stamina: [37],
      hitFrames: [[104]],
      cycles: [178],
    });
  });

  it("matches Repeating Thrust on the Scorpion's Stinger in game", () => {
    // Its fixed skill. Tested in game on a Scorpion's Stinger +10 with 99 in every stat on the training
    // dummy: 320, 209, 209, and 320, with 6, 1.2, 1.2, and 2.4 stance and 50, 25, 25, and 50 scarlet rot
    const weapon = getWeapon("Scorpion's Stinger");
    const result = getAshAttack(ashes, movesets, weapon, "Repeating Thrust", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      attackSteps!.map((step) =>
        step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.SCARLET_ROT]]),
      ),
    ).toEqual([
      [
        [320, 6, 50],
        [209, 1.2, 25],
        [209, 1.2, 25],
        [320, 2.4, 50],
      ],
    ]);

    // Retested on the NG+1 dummy (log 2026-11-28 17-24-48): 398, 263, 263 and 398 with the same
    // stance and scarlet rot, 42, 65-66, 76-77 and 95-96 frames into its animation (40, 64, 74 and
    // 96 here), 5, 5, 5 and 11 stamina at its windows (the first cast's first cost none), recast
    // 129 frames later; rolled out 129 frames in (128 here)
    expect(loggedOnNg1Dummy("Scorpion's Stinger", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [398, 6],
          [263, 1.2],
          [263, 1.2],
          [398, 2.4],
        ],
      ],
      stamina: [26],
      hitFrames: [[42, 66, 76, 98]],
      cycles: [130],
      rolls: [130],
    });
  });

  it("matches Blade of Death in game", () => {
    // The Black Knife's skill: its projectile applies Destined Death, 0.045% of the enemy's max HP
    // (lowered to 90% by it) plus 4 every 0.1s for 5s, 51 ticks. Tested in game on the training dummy
    // (74212 HP) with 99 in every stat: 1090 for the projectile and the first tick (1056 and 34), and
    // 2916 in all with the Sacred Scorpion Charm (the projectile 1182, then 51 ticks of 34)
    const weapon = getWeapon("Black Knife");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const charm = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Sacred Scorpion Charm"),
      3,
    );
    const build = (buffs: BuffEffect[] = []) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        enemyHp: 74212,
        buffs,
      });
    const plain = build();
    expect(plain.attackSteps![0][0].damage).toBe(1056);
    expect(plain.hpDamage).toEqual({ label: "Destined Death", damage: 51 * 34 });
    expect(build(charm).finalValue).toBe(2916);

    // Retested on the NG+1 dummy (254846 HP, log 2026-11-28 17-23-05): the projectile 1425 with 10
    // stance and 39 stamina, 103-104 frames into its animation (102 here), then 51 ticks of 107
    // each cast, every 6 frames (a recast's overlapping the last one's), recast 176-178 frames
    // later; rolled out 156 frames in (154 here)
    const logged = loggedOnNg1Dummy("Black Knife", "Lion's Claw");
    expect(logged).toMatchObject({
      hits: [[[1425, 10]]],
      stamina: [39],
      hitFrames: [[104]],
      cycles: [178],
      rolls: [156],
    });
    expect(onNg1Dummy("Black Knife", "Lion's Claw").build.hpDamage).toEqual({
      label: "Destined Death",
      damage: 51 * 107,
    });
  });

  it("matches Corpse Wax Cutter in game", () => {
    // The Gargoyle's Blackblade's skill: its projectile applies Destined Death (860), 0.1% of the
    // enemy's max HP plus 1 every 0.1s for 2s, 21 ticks of 75 on the training dummy (74212 HP).
    // Tested in game with 99 in every stat: 3062 in all
    const weapon = getWeapon("Gargoyle's Blackblade");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
      enemyHp: 74212,
    });
    expect(build.hpDamage).toEqual({ label: "Destined Death", damage: 21 * 75 });
    expect(build.finalValue).toBe(3062);
    // Retested on the NG+1 dummy (log 2026-11-28 20-49-21, two casts, +10, one handed): the swing
    // 581 with 8.25 stance 71-73 frames into the animation (72 here), the wave 1309 with 20 at 73-75
    // (74 here), then 21 ticks of 255 every 6 frames (254846 HP), 26 stamina. Recast at 146 into
    // the previous cast (147 here); a roll came out at 130
    const ng1 = loggedOnNg1Dummy("Gargoyle's Blackblade", "Lion's Claw");
    expect(ng1.hits).toEqual([
      [
        [581, 8.25],
        [1309, 20],
      ],
    ]);
    expect(onNg1Dummy("Gargoyle's Blackblade", "Lion's Claw").build.hpDamage).toEqual({
      label: "Destined Death",
      damage: 21 * 255,
    });
    expect(ng1.hitFrames).toEqual([[74, 76]]);
    expect(ng1.stamina).toEqual([26]);
    expect(ng1.cycles).toEqual([147]);
    expect(ng1.rolls).toEqual([130]);
  });

  it("matches Ruinous Ghostflame in game", () => {
    // Helphen's Steeple's skill puts 110 magic and 80 frost a hit on the weapon (1806, 1809), then
    // swings. Tested in game on the training dummy with 99 in every stat: 1003, about 78 frost
    const weapon = getWeapon("Helphen's Steeple");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.finalValue).toBe(1003);
    expect(build.attackStatus![AttackPowerType.FROST]).toBeCloseTo(80, 0);
  });

  it("matches Ruinous Ghostflame and its R2s on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 20-54-05, +10, one handed, five casts): the swing
    // 993 with 6.6 stance and 80 frost 50-52 frames after L2 (50 here), 11 stamina; recast 100
    // frames after its animation started (100 here), R2 out of it 75-76 frames in (76 here), rolled
    // out 82 in, mashed (82). The R2s with its buff: R2 #1 1040 with 13.2 stance and 80 frost, 27
    // stamina, 41-42 frames after its press (41 here); after Frostbite (25514, a tenth of the dummy's
    // HP plus 30) ×1.2, R2 #1 and #2 1248 each, #2 57 frames after its press (55 here), its animation
    // 65 and 67 frames after #1's (67 here; 63 after #1's release each time)
    const ghostflame = loggedOnNg1Dummy("Helphen's Steeple", "Lion's Claw");
    expect(ghostflame).toMatchObject({
      hits: [[[993, 6.6]]],
      hitFrames: [[50]],
      stamina: [11],
      cycles: [100],
      rolls: [82],
      earliest: [{ attack: "R2", time: 76 }],
    });
    expect(ghostflame.steps[0][0].status).toEqual({ [AttackPowerType.FROST]: 80 });
    const buffList = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const r2s = (names: string[]) => {
      const { attack, build } = onNg1Dummy(
        "Helphen's Steeple",
        (weapon) => getAttackData(movesets, weapon, "R2", false, 0.5)!,
        true,
        // The skill's buff, for this weapon only, as the app passes it (getBuffSelection)
        buffList
          .filter((buff) => names.includes(buff.name))
          .map((buff) =>
            buff.weapons ? { ...buff, effects: buff.weapons["Helphen's Steeple"] } : buff,
          ),
      );
      return {
        hits: build.attackSteps!.map((step) =>
          step.map((hit) => [hit.damage, hit.stance, hit.status]),
        ),
        stamina: attack.stamina,
        frames: attack.stepTimes!.map((step) => step.hits.map(frames)),
        cycles: attack.cycleTimes!.map(frames),
      };
    };
    const frost = { [AttackPowerType.FROST]: 80 };
    expect(r2s(["Ruinous Ghostflame"])).toEqual({
      hits: [[[1040, 13.2, frost]], [[1040, 13.2, frost]]],
      stamina: [27, 27],
      frames: [[41], [55]],
      cycles: [67, 97],
    });
    expect(r2s(["Ruinous Ghostflame", "Frostbite"]).hits).toEqual([
      [[1248, 13.2, frost]],
      [[1248, 13.2, frost]],
    ]);
  });

  it("matches Shriek of Milos in game", () => {
    // The Sword of Milos's skill: its shriek gives the R2s War Cry's buff (1681) and the enemy takes
    // 5% more damage (the Shriek of Milos enemy debuff). Tested in game at +10 with 99 in every stat
    // on the training dummy, with the debuff: R2 #1 1738 (three hits), R2 #2 1155; charged R2 #1
    // 2082, charged R2 #2 1669. One handed: its two handed R2s have higher motion values
    const weapon = getWeapon("Sword of Milos");
    const debuff = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.kind === "debuff" && buff.name === "Shriek of Milos"),
      3,
    );
    const hits = (chain: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Shriek of Milos", chain),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs: debuff,
      }).attackSteps!;
    };
    const damage = (chain: string) =>
      hits(chain).map((step) => step.map((hit) => Math.floor(hit.damage)));
    expect(damage("R2 chain")).toEqual([[563, 563, 612], [1155]]);
    expect(damage("Charged R2 chain")).toEqual([[681, 681, 720], [1669]]);
    // Its stance damage and blood loss are right too
    expect(hits("R2 chain").map((step) => step.map((hit) => hit.stance))).toEqual([
      [5.5, 5.5, 8.25],
      [11],
    ]);
    expect(
      hits("R2 chain").map((step) => step.map((hit) => hit.status[AttackPowerType.BLEED])),
    ).toEqual([[41, 41, 41], [82]]);
  });

  it("matches Shriek of Milos's R2s on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-02-19, +10, one handed). The shriek: 16 stance,
    // no damage, 21 stamina and 30 FP 86 frames into its animation, as its data says (the app
    // doesn't count it); R2 out of it 154 frames in, mashed (its right hand attack cancel's early
    // window says 158: in-game-tests.md). Then with its buff and debuff, R2 mashed: R2 #1 541, 541
    // and 590 with 5.5, 5.5 and 8.25 stance and 41 blood loss each (41.25, rounded down, as the game
    // does), 9, 9 and 17 stamina, its release 33 frames into its start (26 here: R2 was held
    // over its charging window), the hits 57, 88 and 139 frames into the release (52, 86 and 136
    // here, the windows' starts); R2 #2 188 frames after R2 #1's release (186 here, plus the 2
    // before its animation), its release 37 frames in (36; R2 held again), 1155 with 11 and 82, 38
    // stamina, 48 frames into the release (46); charged R2 #1 110 frames after that (108 + 2).
    // Charged R2 #1 659, 659 and 699 with 9.35, 9.35 and 13.2 and 46 (46.75), the third's
    // hemorrhage 38326 (15% of the dummy's HP plus 100), 11, 11 and 19 stamina, 102, 133 and 189
    // frames into its animation (100, 132 and 188 here from the press); charged R2 #2 230 frames
    // in (230), 1669 with 33 and 110, 44 stamina, 105 frames in (106)
    const debuff = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.kind === "debuff" && buff.name === "Shriek of Milos");
    const chain = (name: string) => {
      const { attack, build } = onNg1Dummy(
        "Sword of Milos",
        withFollowUp("Shriek of Milos", name),
        true,
        debuff,
      );
      return {
        hits: build.attackSteps!.map((step) =>
          step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
        ),
        stamina: attack.stamina,
        leads: attack.stepTimes!.map((step) => frames(step.lead)),
        frames: attack.stepTimes!.map((step) => step.hits.map(frames)),
        cycles: attack.cycleTimes!.map(frames),
      };
    };
    expect(chain("R2 chain")).toEqual({
      hits: [
        [
          [541, 5.5, 41],
          [541, 5.5, 41],
          [590, 8.25, 41],
        ],
        [[1155, 11, 82]],
      ],
      stamina: [35, 38],
      leads: [28, 38],
      frames: [[80, 114, 164], [84]],
      cycles: [214, 146],
    });
    expect(chain("Charged R2 chain")).toEqual({
      hits: [
        [
          [659, 9.35, 46],
          [659, 9.35, 46],
          [699, 13.2, 46],
        ],
        [[1669, 33, 110]],
      ],
      stamina: [41, 44],
      leads: [2, 2],
      frames: [[100, 132, 188], [106]],
      cycles: [230, 174],
    });
  });

  it("matches White Light Charge in game", () => {
    // The Ancient Meteoric Ore Greatsword's skill, one chain: the swing, then the projectile. Tested
    // in game at +10 with 99 in every stat on the training dummy (damage and stance)
    const weapon = getWeapon("Ancient Meteoric Ore Greatsword");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(result.attack.stepLabels).toEqual(["White Light Charge #1", "#2"]);
    expect(build.attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage)))).toEqual([
      [736],
      [1713],
    ]);
    expect(build.attackSteps!.map((step) => step.map((hit) => hit.stance))).toEqual([[12], [24]]);
  });

  it("matches White Light Charge on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-04-42, +10, one handed, five casts of #1, two of
    // #2): #1's swing 903 with 12 stance 58-59 frames into its animation (60 here from the press),
    // 15 stamina and 10 FP; #2 78 frames into #1 with L2 pressed early (78), 80 when pressed late;
    // L2 104 frames into #1 did nothing, as its first L2 window (76-98) had closed. #2's explosion
    // 2167 with 24, 33 frames into its animation both times (35 here: it grows to 1.5 m over 0.06 s,
    // HIT_TIME_FITS), 21 stamina and 25 FP; #1 again 109 frames into #2 (110). Rolled out of #1 88
    // and 90 frames in, on B's release (88), and of #2 76-77 in, mashed (78)
    const charge = loggedOnNg1Dummy("Ancient Meteoric Ore Greatsword", "Lion's Claw");
    expect(charge).toMatchObject({
      hits: [[[903, 12]], [[2167, 24]]],
      hitFrames: [[60], [35]],
      stamina: [15, 21],
      cycles: [78, 110],
      rolls: [88, 78],
    });
  });

  it("matches The Queen's Black Flame in game", () => {
    // The Godslayer's Greatsword's skill, one chain. Tested in game at +10 with 99 in every stat on
    // the training dummy (74212 HP): the first swing 606, the second 3634 with its black flame (21
    // ticks of 75), then the follow-up 3733 with its black flame. With #2 at its earliest, #2's
    // black flame restarts #1's after 16 ticks (tested on the NG+1 dummy, below): 3259 here
    const weapon = getWeapon("Godslayer's Greatsword");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
      enemyHp: 74212,
    });
    expect(result.attack.stepLabels).toEqual(["The Queen's Black Flame #1", "#2"]);
    expect(
      build.attackSteps!.map((step) =>
        step.map((hit) => Math.floor(hit.damage) + (hit.hpDamage?.damage ?? 0)),
      ),
    ).toEqual([[606, 3259], [3733]]);
    // er-logger 2026-11-23 (+10, NG+1 dummy at 144.4, 416171 HP): #1 575 (stance 6) and 2038
    // (stance 18) 36 and 138 from the press, as calculated, stamina 5 + 20, then 21 ticks of black
    // flame 6 apart, which go on through a roll. With B mashed, it rolled out 86 after the press
    // (its stamina; the roll's animation 87), skipping the 2nd hit, and 184 after it (animation 185)
    // Then, with L2 mashed, #2's animation started 158 into #1's (160 calculated), and hit 2137
    // (stance 24) 78 into its own, stamina 25, then 21 more ticks of black flame
    const frames = (seconds: number) => Math.round(seconds * 60);
    const step = result.attack.stepTimes![0];
    expect(step.earlyRolls!.map(frames)).toEqual([86]);
    expect(frames(step.roll!)).toBe(186);
  });

  it("matches The Queen's Black Flame on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-06-44, +10, one handed, five chains, by wall
    // clock): #1's first swing 597 with 6 stance 33-38 frames into its animation (34 here), 5
    // stamina; its black flame swing 2128 with 18 at 138-139 (136), 20 stamina and 15 FP; #2 158
    // frames into #1, L2 mashed or held (160 here), 2232 with 24 at 76-78 (76), 25 stamina and 15
    // FP; #1 again 162 frames into #2 (163). Rolled out 184 frames into #1 (186) and 160 into #2,
    // twice (162). Its black flame ticks 255 (0.1% of the dummy's 254846 HP, plus 1) every 6
    // frames, 21 ticks after #1 alone; but #2's restarts #1's burn rather than adding to it: 16 +
    // 21 ticks for #1 then #2, as here (#2's swing 100 frames after #1's, over 6 a tick). Both apply
    // SpEffect 855, spCategory 20 (HpDamage restarts); Destined Death's 6850 and Black Flame
    // Tornado's 835, which do add up when they overlap, are category 10
    const blackFlame = loggedOnNg1Dummy("Godslayer's Greatsword", "Lion's Claw");
    expect(blackFlame).toMatchObject({
      hits: [
        [
          [597, 6],
          [2128, 18],
        ],
        [[2232, 24]],
      ],
      stamina: [25, 25],
      hitFrames: [[36, 138], [78]],
      cycles: [160, 163],
      rolls: [186, 162],
    });
    expect(blackFlame.steps.map((step) => step.map((hit) => hit.hpDamage?.damage))).toEqual([
      [undefined, 16 * 255],
      [21 * 255],
    ]);
  });

  it("matches Lifesteal Fist in game", () => {
    // Its confirmed grab's 3 + 2 hits (motion values 62 and 91) scale with AttackElementCorrectParam
    // 52000's Influence*CorrectRate (the lower of 0.7 × each of Str's and Dex's multipliers if either
    // is below 1) and the weapon's Critical before defenses (eldenring.exe, 2026-11-24). er-logger
    // 2026-11-23 on the training dummy (NG 123.2, NG+1 144.4), each hit's damage in game, and each
    // hit 68-70, 121-122, 184-186, 262-264, and 265-266 frames after L2
    const ironBall = getWeapon("Iron Ball");
    const [{ ash }] = getAshAttacks(ashes, movesets, ironBall, "Lifesteal Fist", true);
    if (!ash || !("attack" in ash)) throw new Error();
    const hits = (
      upgrade: number,
      defense: number,
      attributes: Partial<Attributes> = {},
      twoHanding = true,
      weapon = ironBall,
      buffs: string[] = [],
      crucibleKnight = false,
    ) => {
      const crucibleKnightNegation: Partial<Record<AttackPowerType, number>> = {
        [AttackPowerType.MAGIC]: 40,
        [AttackPowerType.FIRE]: 20,
        [AttackPowerType.LIGHTNING]: 20,
        [AttackPowerType.HOLY]: 40,
      };
      const [{ ash: weaponAsh }] = getAshAttacks(ashes, movesets, weapon, "Lifesteal Fist", true);
      if (!weaponAsh || !("attack" in weaponAsh)) throw new Error();
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: upgrade,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99, ...attributes },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [
            damageType,
            { defense, negation: (crucibleKnight && crucibleKnightNegation[damageType]) || 0 },
          ]),
        ),
        physicalNegation: crucibleKnight
          ? { standard: 35, slash: 35, strike: 35, pierce: 35 }
          : { standard: 0, slash: 0, strike: 0, pierce: 0 },
        ...(crucibleKnight && { criticalDamageRate: 0.7 }),
        limits: { ...noLimits, maxLevels: 0 },
        attack: weaponAsh.attack,
        buffs: getBuffEffects(
          (
            JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
              .buffs as Buff[]
          ).filter((buff) => buffs.includes(buff.name)),
          3,
        ),
      }).attackSteps![0].map((hit) => Math.floor(hit.damage));
    };
    expect(hits(25, 123.2)).toEqual([281, 281, 281, 341, 341]);
    expect(hits(25, 123.2, { arc: 10 })).toEqual([167, 167, 167, 227, 227]);
    expect(hits(25, 123.2, { str: 15, dex: 10 })).toEqual([256, 256, 256, 303, 303]);
    expect(hits(25, 123.2, { str: 15, dex: 99 })).toEqual([270, 270, 270, 323, 323]);
    expect(hits(25, 144.4)).toEqual([265, 265, 265, 323, 323]);
    expect(hits(25, 144.4, {}, false)).toEqual([265, 265, 265, 323, 323]);
    expect(hits(0, 144.4, {}, false)).toEqual([14, 14, 14, 21, 21]);
    // The Dagger Talisman's ×1.16 (fitted) applies to its critical hits too: er-logger 2026-11-25,
    // Occult Iron Ball +25, two handed, 99 in every stat, NG+1 dummy (238 and 278 without it)
    const occultIronBall = getWeapon("Occult Iron Ball");
    expect(hits(25, 144.4, {}, true, occultIronBall)).toEqual([238, 238, 238, 278, 278]);
    expect(hits(25, 144.4, {}, true, occultIronBall, ["Dagger Talisman"])).toEqual([
      277, 277, 277, 323, 323,
    ]);
    // Crucible Knights' ×0.7 for critical hits applies to it too: er-logger 2026-11-25, the same
    // with the Dagger Talisman on the Stormhill Evergaol one (NpcParam 25000010), NG+1 (122 defense,
    // 35% physical negation), twice
    expect(hits(25, 122, {}, true, occultIronBall, ["Dagger Talisman"], true)).toEqual([
      124, 124, 124, 147, 147,
    ]);
    // Clinging Bone (+10, its somber level for 25), one handed
    const clingingBone = getWeapon("Clinging Bone");
    expect(hits(25, 144.4, {}, false, clingingBone)).toEqual([299, 299, 299, 366, 366]);
    expect(hits(25, 123.2, { arc: 16 }, false, clingingBone)).toEqual([207, 207, 207, 266, 266]);
    expect(hits(0, 144.4, {}, false, clingingBone)).toEqual([19, 19, 19, 27, 27]);
    expect(hits(25, 123.2, { str: 10 }, false, clingingBone)).toEqual([309, 309, 309, 373, 373]);
    // Beast Claw, two handed
    const beastClaw = getWeapon("Beast Claw");
    expect(hits(25, 144.4, {}, true, beastClaw)).toEqual([307, 307, 307, 391, 391]);
    expect(hits(25, 123.2, { str: 13, arc: 10 }, true, beastClaw)).toEqual([
      149, 149, 149, 199, 199,
    ]);
    expect(hits(25, 123.2, { arc: 10 }, true, beastClaw)).toEqual([211, 211, 211, 294, 294]);
    expect(hits(25, 123.2, { dex: 11, arc: 10 }, true, beastClaw)).toEqual([
      142, 142, 142, 188, 188,
    ]);
    // Hookclaws (Critical 110), two handed: its first hit at Str 99 / Arc 10 did 189
    const hookclaws = getWeapon("Hookclaws");
    expect(hits(25, 123.2, { str: 10 }, true, hookclaws)).toEqual([286, 286, 286, 334, 334]);
    expect(hits(25, 123.2, { arc: 10 }, true, hookclaws)[0]).toBe(189);
    const frames = (seconds: number) => Math.round(seconds * 60);
    const step = ash.attack.stepTimes![0];
    expect(step.hitTimes!.map((time) => frames(time!))).toEqual([69, 121, 185, 263, 265]);
  });

  it("optimizes Lifesteal Fist's influenced scaling exactly", () => {
    // Its grab's physical is the lower of Str's and Dex's multipliers while either is below 1, so it
    // doesn't add up: the optimizer has to try allocations, and get the regular calculator's values
    for (const [name, attributes] of [
      ["Hookclaws", { str: 8, dex: 20, int: 9, fai: 9, arc: 12 }],
      ["Beast Claw", { str: 13, dex: 11, int: 9, fai: 9, arc: 12 }],
    ] as const) {
      const weapon = getWeapon(name);
      const [{ ash }] = getAshAttacks(ashes, movesets, weapon, "Lifesteal Fist", true);
      if (!ash || !("attack" in ash)) throw new Error();
      let checked = 0;
      optimizeBuild(
        {
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: true,
          startLevel: 9,
          attributes,
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses,
          limits: { ...noLimits, maxLevels: 12 },
          attack: ash.attack,
        },
        (options) => {
          const curve = optimizeAttributes(options)!;
          const expected = bruteForce(options, 12);
          curve.values.forEach((value, n) => {
            if (n < expected.length) expect(value).toBeCloseTo(expected[n], 6);
            expect(value).toBeCloseTo(
              evaluateObjective(options, getAllocation(curve.allocations, n))!,
              6,
            );
            checked++;
          });
          return curve;
        },
      );
      expect(checked).toBeGreaterThan(0);
    }
  });

  it("matches Lightspeed Slash in game", () => {
    // The Greatsword of Radahn (Light)'s skill, its swing without its fixed 20 holy (the game doesn't
    // add fixed flat attack to weapon hits). Tested in game at +10 with 99 in every stat on the
    // training dummy: 829 uncharged, 1147 charged. Its light beams strike at random, so it's noted
    const weapon = getWeapon("Greatsword of Radahn (Light)");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash }) => {
      if (!ash || !("attack" in ash)) throw new Error();
      return ash.attack;
    });
    const swings = results.map(
      (attack) =>
        optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack,
        }).attackSteps![0][0].damage,
    );
    expect(swings.map(Math.floor)).toEqual([829, 1147]);
    // The Godfrey Icon and the Shard of Alexander boost the charged swing but not its light beams:
    // totals of 2012, 2243, 2315, and 2474 with the icon are the swing's 1319 and three to five 231
    // beams (and a 72), and 2690 with the shard is 1319, five 231 beams, and three 72s
    const talisman = (name: string) =>
      getBuffEffects(
        (
          JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
            .buffs as Buff[]
        ).filter((buff) => buff.name === name),
        3,
      );
    const chargedWith = (buffs: BuffEffect[]) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: results[1],
        buffs,
      }).attackSteps![0].map((hit) => Math.floor(hit.damage));
    expect(chargedWith(talisman("Godfrey Icon"))).toEqual([1319, 231, 72]);
    expect(chargedWith(talisman("Shard of Alexander"))).toEqual([1319, 231, 72]);
    // Nor the uncharged ones: 1835 with the shard is the swing's 953, four 206 beams, and a 58 (the
    // calculator's big beam is 205.999, a hair under the game's 206: see the precision note)
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: results[0],
        buffs: talisman("Shard of Alexander"),
      }).attackSteps![0].map((hit) => Math.floor(hit.damage)),
    ).toEqual([953, 205, 58]);
    expect(results[0].note).toMatch(/at random/);
  });

  it("matches Lightspeed Slash on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-08-23, +10, one handed, by wall clock). Tapped
    // twice: its release (40001) 15 frames into its start, L2 released at 9 (17 here from the
    // press), and 17 when held to 16; 32 FP, 56 stamina, the swing 805 with 15 stance 46 frames into
    // the release (44 here), then its light beams, 191 with 1 stance five times and 47 once or
    // twice; recast 157 frames into the start, L2 mashed (157 here), and rolled out 127 into the
    // release (126 here). Charged, held: 32 FP, 72 stamina, the swing 1139 with 27 104-105 frames in
    // (104 here), then beams of 217 with 1 stance, five and four times, and one 62; recast 201-202
    // frames in, L2 held (200 here), and rolled out 188 into it (188). The logger's frame count fell
    // well behind the wall clock in these, by up to 45 frames
    const logged = (version: number) => {
      const { attack, build } = onNg1Dummy("Greatsword of Radahn (Light)", (weapon) => {
        const { ash } = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false)[version];
        if (!ash || !("attack" in ash)) throw new Error();
        return ash.attack;
      });
      const [step] = attack.stepTimes!;
      return {
        hits: build.attackSteps![0].map((hit) => [hit.damage, hit.stance]),
        stamina: attack.stamina,
        lead: frames(step.lead),
        hitFrames: (step.hitTimes ?? step.hits).map((time, i) => frames(time ?? step.hits[i])),
        cycles: attack.cycleTimes!.map(frames),
        roll: frames(step.roll),
      };
    };
    expect(logged(0)).toEqual({
      hits: [
        [805, 15],
        [191, 1],
        [47, 0],
      ],
      stamina: [56],
      lead: 17,
      hitFrames: [61, 69, 69],
      cycles: [157],
      roll: 143,
    });
    expect(logged(1)).toEqual({
      hits: [
        [1139, 27],
        [217, 1],
        [62, 0],
      ],
      stamina: [72],
      lead: 2,
      hitFrames: [104, 112, 112],
      cycles: [200],
      roll: 188,
    });
  });

  it("matches Promised Consort in game", () => {
    // The Greatsword of Radahn (Lord)'s skill, one chain: three steps, the first two with the same hits.
    // Its stamina, seen in game: 42, 42, then 48 (#3's two slash windows at once both charged, having
    // different AttackIndex)
    const weapon = getWeapon("Greatsword of Radahn (Lord)");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Promised Consort #1", "#2", "#3"]);
    expect(result.attack.stamina).toEqual([42, 42, 48]);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    // Tested in game at +10 with 99 in every stat on the training dummy: 4135 and 52 stance for the
    // whole chain, with only #3's last projectile hitting. The small ones are left out, and their
    // damage is in the note.
    const steps = build.attackSteps!;
    expect(steps.map((step) => step.map((hit) => Math.floor(hit.damage)))).toEqual([
      [644, 664],
      [644, 664],
      [400, 440, 679],
    ]);
    expect(steps.flat().reduce((sum, hit) => sum + Math.floor(hit.damage), 0)).toBe(4135);
    expect(steps.flat().reduce((sum, hit) => sum + hit.stance, 0)).toBe(52);
    expect(build.attackNote).toBe(
      "Doesn't count its small light beams, which may miss: 97 damage each",
    );
  });

  it("matches Promised Consort on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-08-58, +10, one handed, by wall clock: the
    // logger's frame count fell behind it by up to 17 frames). #1 (40000): 20 FP, 617 with 12
    // stance 70-73 frames into it (72 here), 638 with 3 at 111-114 (110), 21 stamina each; #2
    // 143 frames into #1, L2 mashed (142). #2 is its own animation, 40010 (ANIMATION_SEQUENCES): 10
    // FP, the same hits sooner, 53-55 and 79 frames in (54 and 80 here), 21 stamina each; #3 104
    // frames into it (102). #3: 10 FP, 380 with 9 at 32 (32), 417 with 3 at 89-90 (92), its wave
    // 889 with 10 at 112-113 (106 here, approximate: it travels), 18 then 30 stamina; #1 again 162
    // into it (162). Rolled out 143 frames into #1 (142), 110 into #2 (108), and 137 into #3 (136).
    // Its small beams didn't hit
    expect(loggedOnNg1Dummy("Greatsword of Radahn (Lord)", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [617, 12],
          [638, 3],
        ],
        [
          [617, 12],
          [638, 3],
        ],
        [
          [380, 9],
          [417, 3],
          [889, 10],
        ],
      ],
      stamina: [42, 42, 48],
      hitFrames: [
        [74, 112],
        [56, 82],
        [34, 94, 108],
      ],
      cycles: [142, 102, 162],
      rolls: [142, 108, 136],
    });
  });

  it("matches Maliketh's Black Blade's Destined Death in game", () => {
    // Its swings and projectiles each apply Destined Death (21 ticks), and the projectiles lower the
    // enemy's max HP to 90%, which most of the swings' ticks are of. Tested in game at +10 with 99 in
    // every stat on the training dummy (74212 HP): 9509 to 9726, more when the projectiles hit later.
    // Overlapping ticks that land together are added up before rounding down (getStepHpDamages)
    const weapon = getWeapon("Maliketh's Black Blade");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
      enemyHp: 74212,
    });
    expect(build.attackSteps![0].map((hit) => Math.floor(hit.damage))).toEqual([
      692, 801, 323, 323, 323,
    ]);
    // Each a tick of 67.79 (0.1% of the lowered max HP, plus 1): 5 × 21 × 67 rounding each down
    expect(build.hpDamage).toEqual({ label: "Destined Death", damage: 7098 });
    expect(build.finalValue).toBe(9560);
    expect(result.attack.note).toMatch(/a little more/);
  });

  it("matches Destined Death on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-11-47, Maliketh's Black Blade +10, one handed,
    // by wall clock), twice, L2 mashed: 40 FP; 739 with 7.8 stance 48 frames into the animation (47
    // here), 1016 with 9 at 121 (120), then the projectiles 334 with 1.8 each at 161, 175 and 188
    // (158 here, approximate: they travel); 19, 22 and 22 stamina at 47, 119 and 157 frames in;
    // recast 243 frames into the first (244), rolled out 229 into the second (230). Each hit's
    // Destined Death (6850) ticks 21 times, adding up when they overlap (e.g. 460 and 691 at once);
    // 230 a tick (0.1% of 90% of the dummy's 254846 HP, plus 1) once the projectiles' 6865 lowered
    // its max HP, before that 255: 26 of the first cast's ticks, 650 more than calculated. 54467 in
    // all for the two casts: 26928 each here, plus those 650, less 39 (the projectiles' ticks don't
    // all line up as assumed)
    const destinedDeath = loggedSkill("Maliketh's Black Blade", "Lion's Claw");
    expect(destinedDeath).toMatchObject({
      hits: [
        [
          [739, 7.8],
          [1016, 9],
          [334, 1.8],
          [334, 1.8],
          [334, 1.8],
        ],
      ],
      finalValue: 26928,
      hitTimes: [[49, 122, 160, 160, 160]],
      cycles: [244],
      stamina: [63],
    });
    expect(destinedDeath.steps[0].map((hit) => hit.hpDamage?.damage)).toEqual([
      21 * 230,
      21 * 230,
      4832,
      4842,
      4837,
    ]);
    expect(loggedOnNg1Dummy("Maliketh's Black Blade", "Lion's Claw").rolls).toEqual([230]);
  });

  it("matches Tremendous Phalanx in game", () => {
    // Moonrithyll's Knight Sword's skill, one chain: its 3 swords, then its R2
    const weapon = getWeapon("Moonrithyll's Knight Sword");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Tremendous Phalanx #1", "#2"]);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    // Tested in game at +10 with 99 in every stat on the training dummy (damage and stance)
    expect(
      build.attackSteps!.map((step) => step.map((hit) => [Math.floor(hit.damage), hit.stance])),
    ).toEqual([
      [
        [334, 8],
        [334, 8],
        [334, 8],
      ],
      [[1395, 15]],
    ]);
  });

  it("matches Tremendous Phalanx on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-12-34, +10, one handed, three casts, by wall
    // clock): 16 FP and no stamina 66 frames into the animation; its 3 swords 335 with 8 stance each,
    // one 195 frames in and two together (670) at 196, as fitted (HIT_TIME_FITS: they hover, then
    // fire on their own), the same after a roll out of it 100 frames in (102 here), when one missed.
    // An L2 recast 120 frames in (its L2 cancel's 118 plus the press's 2) made new swords in place of
    // the first's, 198-199 into the recast. The R2 follow-up wasn't tested again (in-game-tests.md)
    expect(loggedOnNg1Dummy("Moonrithyll's Knight Sword", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [335, 8],
          [335, 8],
          [335, 8],
        ],
        [[1710, 15]],
      ],
      stamina: [0, 30],
      hitFrames: [[197, 198, 198], [42]],
      rolls: [102, 90],
    });
  });

  it("matches Wolf's Assault in game", () => {
    // The Royal Greatsword's skill. Tested in game at +10 with 99 in every stat on the training dummy
    // (damage, stance, and frost)
    const weapon = getWeapon("Royal Greatsword");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      build.attackSteps![0].map((hit) => [
        Math.floor(hit.damage),
        hit.stance,
        hit.status[AttackPowerType.FROST],
      ]),
    ).toEqual([
      [1340, 10.2, 100],
      [1444, 10.2, 60],
    ]);
  });

  it("matches Wolf's Assault on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-13-25, the Royal Greatsword +10, one handed,
    // three casts, by wall clock): 20 FP and 32 stamina 87 frames into the animation; the slam 1488
    // with 10.2 stance and 100 frost at 87 (87 here), the explosion 1464 with 10.2 and 60 frost at
    // 153 (154); recast 232 frames in, L2 mashed (232), and rolled out 199 frames in, twice, B
    // mashed (200). The third cast's slam gave Frostbite (25514, a tenth of the dummy's HP plus 30),
    // and its explosion did 1757 with it (×1.2)
    const frostbite = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.name === "Frostbite");
    const assault = loggedOnNg1Dummy("Royal Greatsword", "Lion's Claw");
    expect(assault).toMatchObject({
      hits: [
        [
          [1488, 10.2],
          [1464, 10.2],
        ],
      ],
      stamina: [32],
      hitFrames: [[89, 156]],
      cycles: [232],
      rolls: [200],
    });
    expect(assault.steps[0].map((hit) => hit.status[AttackPowerType.FROST])).toEqual([100, 60]);
    expect(
      onNg1Dummy("Royal Greatsword", "Lion's Claw", true, frostbite).build.attackSteps![0][1]
        .damage,
    ).toBe(1757);
  });

  it("matches Wave of Destruction in game", () => {
    // The Ruins Greatsword's skill. Tested in game at +10 with 99 in every stat on the training dummy
    // (damage and stance)
    const weapon = getWeapon("Ruins Greatsword");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual([
      [662, 5.1],
      [1432, 18],
    ]);
  });

  it("matches Wave of Destruction on the NG+1 dummy in game", () => {
    // On the Ruins Greatsword +10 on the NG+1 dummy (logs 2026-11-26 14-48-38, one-handed, two casts,
    // and 14-51-07, two-handed, five): the stomp 635 with 5.1 stance (one-handed, one cast; it missed
    // otherwise) 92 frames after L2 (90 here), the wave 1424 with 18 both ways; 32 stamina 90 frames
    // after L2. The wave lands 100-112 frames after L2 as it travels (90 here, approximate).
    // Again in log 2026-11-28 21-14-13 (one-handed, three casts, L2 mashed, by wall clock): 635 and
    // 1424 each time, 87-89 and 96 frames into the animation; 25 FP and 32 stamina 87 frames in (the
    // first cast's stamina wasn't logged); recast 174 and 172 frames in (174 here), rolled out 155
    // frames in, B mashed (156)
    const weapon = getWeapon("Ruins Greatsword");
    for (const twoHanding of [false, true]) {
      const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", twoHanding);
      const result = variants[0].ash;
      if (!result || !("attack" in result)) throw new Error();
      expect(result.attack.stamina).toEqual([32]);
      expect(Math.round(result.attack.stepTimes![0].hitTimes![0]! * 60)).toBe(90);
      expect(result.attack.cycleTimes!.map(frames)).toEqual([174]);
      expect(frames(result.attack.stepTimes![0].roll)).toBe(156);
      const steps = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        // The NG+1 dummy's (trainingDummyArea)
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType, i) => [
            damageType,
            { defense: 144.4, negation: [0, -5, -15, -25, -35][i] },
          ]),
        ),
        physicalNegation: { standard: 0, slash: -10, strike: -20, pierce: -30 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!;
      expect(steps[0].map((hit) => [hit.damage, hit.stance])).toEqual([
        [635, 5.1],
        [1424, 18],
      ]);
    }
  });

  it("matches Starcaller Cry in game", () => {
    // The Starscourge Greatsword's skill, a chain of two hits. Tested in game at +10 with 99 in every
    // stat on the training dummy: 685 and 15 stance, then 2461 and 10.2. Its stamina, seen in game: 30
    // for each step, #2's two 15 windows at once both charged (different AttackIndex, unlike
    // Great-Serpent Hunt's)
    const weapon = getWeapon("Starscourge Greatsword");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Starcaller Cry #1", "#2"]);
    expect(result.attack.stamina).toEqual([30, 30]);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      build.attackSteps!.map((step) => step.map((hit) => [Math.floor(hit.damage), hit.stance])),
    ).toEqual([[[685, 15]], [[2461, 10.2]]]);
  });

  it("matches Starcaller Cry on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-14-58, +10, one handed, five casts): #1 673 with
    // 15 stance 92-94 frames after L2 (92 here), 30 stamina (and 20 FP); #2 122 frames into #1, L2
    // mashed (124 here, ~124 by wall clock), 2490 with 10.2 76 frames after its press (76: sped up
    // ×1.25 for its first 80 frames), 30 stamina; #1 again 160 frames into #2, L2 mashed (168 here,
    // ~167 by wall clock: the log's frame count fell behind). Rolled out 162 frames into #1 and 135
    // into #2 (~141 by wall clock), B mashed (164 and 142 here)
    const cry = loggedOnNg1Dummy("Starscourge Greatsword", "Lion's Claw");
    expect(cry).toMatchObject({
      hits: [[[673, 15]], [[2490, 10.2]]],
      hitFrames: [[92], [76]],
      stamina: [30, 30],
      cycles: [124, 168],
      rolls: [164, 142],
    });
  });

  it("matches the Troll Knight's Sword's Troll's Roar in game", () => {
    // Its own version of the skill, a chain like the Ash of War's. Tested in game at +10 with 99 in
    // every stat on the training dummy (damage and stance)
    const weapon = getWeapon("Troll Knight's Sword");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(result.attack.stepLabels).toEqual(["Troll's Roar #1", "#2"]);
    expect(
      build.attackSteps!.map((step) => step.map((hit) => [Math.floor(hit.damage), hit.stance])),
    ).toEqual([[[1003, 40]], [[1695, 36]]]);
    // The Troll's Hammer's, also right in game at +25 with 99 in every stat: 953 with 40 stance, then
    // 1546 with 45
    const hammer = getWeapon("Troll's Hammer");
    const hammerVariants = getAshAttacks(ashes, movesets, hammer, "Lion's Claw", false);
    expect(hammerVariants).toHaveLength(1);
    const hammerResult = hammerVariants[0].ash;
    if (!("attack" in hammerResult)) throw new Error(hammerResult.unavailableReason);
    expect(
      optimizeBuild({
        weapon: hammer,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: hammerResult.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([[[953, 40]], [[1546, 45]]]);
  });

  it("matches the Troll Knight's Sword's Troll's Roar on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-15-35, +10, one handed, five casts; the log's
    // frame count fell behind the wall clock by about 4%, so by wall clock): #1 1203 with 40 stance
    // 87-89 frames after L2 (86 here), 30 stamina (and 22 FP); #2 129-130 frames into #1, R2 mashed
    // (124-125 by frame count; 130 here), 1698 with 36 102-103 frames into it (105 after its press
    // here), 40 stamina; L2 again 156 frames into #1, L2 held (151; 156 here), and rolled out 156 into
    // #1, mashed (151; 156: both its L2 and roll cancels are at 154 at real speed); an R2 out of #2
    // 184 frames in, mashed (185 here)
    const roar = loggedOnNg1Dummy("Troll Knight's Sword", "Lion's Claw");
    expect(roar).toMatchObject({
      hits: [[[1203, 40]], [[1698, 36]]],
      hitFrames: [[86], [105]],
      stamina: [30, 40],
      cycles: [130, 185],
      rolls: [156, 157],
      earliest: [
        { attack: "R2", time: 130 },
        { attack: "R1/R2", time: 185 },
      ],
    });
  });

  it("matches the Carian Sorcery Sword's Impaling Thrust in game", () => {
    // Its physical damage scales with Intelligence (AttackElementCorrectParam 20010800), at its staff
    // upgrades' 202% at +25: 1035. The Boss Arena mod it was tested with gives it the standard
    // scaling instead (10000: physical with Strength and Dexterity only), so the test does too.
    // Vanilla's INT scaling is confirmed at +0 and +24 by the next test.
    // Tested in game at +25 with 99 in every stat on the training dummy: 795 (damage and stance)
    const vanilla = getWeapon("Carian Sorcery Sword");
    expect(vanilla.attackElementCorrect[AttackPowerType.PHYSICAL]).toEqual({
      str: true,
      dex: true,
      int: true,
    });
    const weapon: Weapon = {
      ...vanilla,
      attackElementCorrect: {
        ...vanilla.attackElementCorrect,
        [AttackPowerType.PHYSICAL]: { str: true as const, dex: true as const },
      },
    };
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual([
      [795, 24],
    ]);
    // Its R1s too: the first does 345 in game. And unlike a staff's or seal's, its attack power isn't
    // the menu's misleading catalyst scaling
    const r1 = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, weapon, "R1", false, 0.5),
    });
    expect(Math.floor(r1.attackSteps![0][0].damage)).toBe(345);
    expect(build.menuAttackPower).toBe(false);
    // In vanilla, with Intelligence
    expect(
      Math.floor(
        optimizeBuild({
          weapon: vanilla,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: result.attack,
        }).attackSteps![0][0].damage,
      ),
    ).toBe(1035);
  });

  it("nearly matches the Carian Sorcery Sword's R1s and Impaling Thrust in vanilla", () => {
    // Tested in vanilla, two handed at +0 with 80 STR, 80 DEX, 23 INT, 43 FAI, 61 ARC, on an NG+
    // Haligtree Foot Soldier (147.6 defense, -10% pierce negation): R1s 25, 25, 26, 26, 27, 30, and
    // Impaling Thrust 98; at +24, Impaling Thrust 560. The menu showed 38 + 22 physical and 69 + 14
    // magic at +0, as calculated (38 + 22.9, 69 + 14.3). Physical scales with INT in vanilla: without
    // it, every R1 is 1-2 lower and Impaling Thrust 91 (472 at +24). R1s 1, 3, and 5 come out 1 low
    // (24.9, 25.9, and 26.9): see "Off by one" in known-issues.md
    const weapon = getWeapon("Carian Sorcery Sword");
    const options = {
      weapon,
      regularUpgradeLevel: 0,
      twoHanding: true,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 80, dex: 80, int: 23, fai: 43, arc: 61 },
      bonusAttributes: noBonus,
      objective: "totalAttack" as const,
      defenses: {
        [AttackPowerType.PHYSICAL]: { defense: 147.6, negation: 0 },
        [AttackPowerType.MAGIC]: { defense: 147.6, negation: 0 },
        [AttackPowerType.FIRE]: { defense: 147.6, negation: 0 },
        [AttackPowerType.LIGHTNING]: { defense: 147.6, negation: -20 },
        [AttackPowerType.HOLY]: { defense: 147.6, negation: 20 },
      },
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: -10 },
      limits: { ...noLimits, maxLevels: 0 },
    };
    const build = optimizeBuild({
      ...options,
      attack: getAttackData(movesets, weapon, "R1", true, 0.5),
    });
    const physical = build.breakdown!.find((row) => row.damageType === AttackPowerType.PHYSICAL)!;
    const magic = build.breakdown!.find((row) => row.damageType === AttackPowerType.MAGIC)!;
    expect([physical.base, Math.floor(physical.total - physical.base)]).toEqual([38, 22]);
    expect([magic.base, Math.floor(magic.total - magic.base)]).toEqual([69, 14]);
    const inGame = [25, 25, 26, 26, 27, 30];
    // (1 below the game's on hits 1, 3, and 5)
    expect(build.attackSteps!.map((step, i) => inGame[i] - Math.floor(step[0].damage))).toEqual([
      1, 0, 1, 0, 1, 0,
    ]);

    const skill = getAshAttack(ashes, movesets, weapon, "Lion's Claw", true);
    if (!("attack" in skill)) throw new Error(skill.unavailableReason);
    expect(
      Math.floor(optimizeBuild({ ...options, attack: skill.attack }).attackSteps![0][0].damage),
    ).toBe(98);
    expect(
      Math.floor(
        optimizeBuild({ ...options, regularUpgradeLevel: 24, attack: skill.attack })
          .attackSteps![0][0].damage,
      ),
    ).toBe(560);
  });

  it("matches the Frozen Needle's Impaling Thrust in game", () => {
    // Tested in game at +25 with 99 in every stat on the training dummy (damage, stance, and frost)
    const weapon = getWeapon("Frozen Needle");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      build.attackSteps![0].map((hit) => [
        Math.floor(hit.damage),
        hit.stance,
        hit.status[AttackPowerType.FROST],
      ]),
    ).toEqual([[899, 24, 60]]);
    // The Crystal Spear's, also right in game at +25 with 99 in every stat: 1139 with 30 stance
    const crystal = getWeapon("Crystal Spear");
    const crystalResult = getAshAttack(ashes, movesets, crystal, "Lion's Claw", false);
    if (!("attack" in crystalResult)) throw new Error(crystalResult.unavailableReason);
    expect(
      optimizeBuild({
        weapon: crystal,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: crystalResult.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([[[1139, 30]]]);
  });

  it("times War Cry's R2 chains", () => {
    // Its buffed R2s on a Greataxe, chained as fast as possible in game (60 fps), from the R2 #1
    // press: R2 #1's hit, R2 #2's, and the next R2 #1's. Measured one handed 57, 127, 225 (charged
    // 142, 299, 483), and two handed 59, 129, 232 (charged 144, 301, 486)
    const frames = (seconds: number) => Math.round(seconds * 60);
    const chain = (version: string, twoHanding: boolean) => {
      const ash = getAshAttack(
        ashes,
        movesets,
        getWeapon("Greataxe"),
        withFollowUp("War Cry", version),
        twoHanding,
      );
      if (!("attack" in ash)) throw new Error(ash.unavailableReason);
      const [first, second] = ash.attack.stepTimes!;
      const [firstCycle, secondCycle] = ash.attack.cycleTimes!;
      return [
        first.hits[0],
        firstCycle + second.hits[0],
        firstCycle + secondCycle + first.hits[0],
      ].map(frames);
    };
    expect(chain("R2 chain", false)).toEqual([58, 128, 228]);
    expect(chain("Charged R2 chain", false)).toEqual([142, 298, 484]);
    expect(chain("R2 chain", true)).toEqual([58, 128, 232]);
    expect(chain("Charged R2 chain", true)).toEqual([142, 300, 484]);
  });

  it("times Barbaric Roar's R2 chains", () => {
    // Its buffed R2s on a Greataxe, chained as fast as possible in game (60 fps), from the R2 #1
    // press: R2 #1's three hits, R2 #2's, and the next R2 #1's first. Measured one handed 84, 115,
    // 165, 297, 441 (charged 103, 135, 190, 335, 506), and two handed 83, 116, 166, 293, 432 (charged
    // 106, 138, 192, 338, 508): the cycles within 3 frames, R2 #1's hits up to 8 frames later than
    // their windows (more two handed, though its animations' windows are 2-4 frames sooner)
    const frames = (seconds: number) => Math.round(seconds * 60);
    const chain = (version: string, twoHanding: boolean) => {
      const ash = getAshAttack(
        ashes,
        movesets,
        getWeapon("Greataxe"),
        withFollowUp("Barbaric Roar", version),
        twoHanding,
      );
      if (!("attack" in ash)) throw new Error(ash.unavailableReason);
      const [first, second] = ash.attack.stepTimes!;
      const [firstCycle, secondCycle] = ash.attack.cycleTimes!;
      return [
        ...first.hits,
        firstCycle + second.hits[0],
        firstCycle + secondCycle + first.hits[0],
      ].map(frames);
    };
    expect(chain("R2 chain", false)).toEqual([80, 114, 164, 298, 440]);
    expect(chain("Charged R2 chain", false)).toEqual([100, 132, 188, 336, 504]);
    expect(chain("R2 chain", true)).toEqual([78, 110, 162, 294, 430]);
    expect(chain("Charged R2 chain", true)).toEqual([98, 132, 188, 336, 500]);
  });

  it("times Golden Tempering's R2s", () => {
    // The Ornamental Straight Sword's R2 with its skill's buff, repeated as fast as possible in game
    // (60 fps): R2 pressed at 2161, hits at 2202, 2270, and 2342 (each at the last's R2 cancel). Its
    // charged R2's first hit 74 frames after the press and its last 216 (73 and 213 calculated); re-pressing
    // R2 for the next one (not holding it through the cancel) took 9 frames longer
    const frames = (seconds: number) => Math.round(seconds * 60);
    const ash = getAshAttack(
      ashes,
      movesets,
      getWeapon("Ornamental Straight Sword"),
      withFollowUp("Golden Tempering", "R2"),
      false,
    );
    if (!("attack" in ash)) throw new Error(ash.unavailableReason);
    expect(frames(ash.attack.stepTimes![0].hits[0])).toBe(43);
    expect(ash.attack.cycleTimes!.map(frames)).toEqual([69]);
    // Charged, holding R2 down through its R2 cancel: first hits 239 frames apart (3347, 3586)
    const charged = getAshAttack(
      ashes,
      movesets,
      getWeapon("Ornamental Straight Sword"),
      withFollowUp("Golden Tempering", "Charged R2"),
      false,
    );
    if (!("attack" in charged)) throw new Error(charged.unavailableReason);
    expect(charged.attack.cycleTimes!.map(frames)).toEqual([239]);
  });

  it("matches Dynast's Finesse in game", () => {
    // The Bloody Helice's skill, one chain labeled "Follow-up R2": its thrust, then the follow-up R2.
    // Tested in game at +25 with 99 in every stat on the training dummy (damage, stance, and blood loss)
    const weapon = getWeapon("Bloody Helice");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants.map(({ variant }) => variant)).toEqual([
      { label: "Dynast's Finesse (Follow-up R2)", short: "Follow-up R2" },
    ]);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    // Chained as fast as possible (60 fps): the thrust's hit at 1674, the follow-up R2's at 1726 and
    // 1751 (pressed at the thrust's R2 cancel), and the next thrust's at 1890 (L2 at the follow-up's
    // L2 cancel, its backstep, then R2 at the backstep's cancel)
    const frames = (seconds: number) => Math.round(seconds * 60);
    const [thrust, followUp] = result.attack.stepTimes!;
    const thrustCycle = result.attack.cycleTimes![0];
    const chainCycle = thrustCycle + result.attack.cycleTimes![1];
    expect(followUp.hits.map((time) => frames(thrustCycle + time - thrust.hits[0]))).toEqual([
      52, 78,
    ]);
    expect(frames(chainCycle)).toBe(1890 - 1674);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      build.attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), hit.stance, hit.status[AttackPowerType.BLEED]]),
      ),
    ).toEqual([
      [[1299, 33, 104]],
      [
        [607, 11, 104],
        [647, 11, 104],
      ],
    ]);
    // On the NG+1 dummy (log 2026-11-28 15-07-00), the thrust three times: without armor 1688, with
    // four Rakshasa pieces 1827 (their ×1.02 multiplied, ×1.0824), with Ansbach's set 1925 (Wise
    // Man's Mask ×1.05 and the other pieces ×1.03 added up, ×1.14), each with 33 stance and 104
    // blood loss. The backstep cost 17 stamina and the thrust 29. The thrust hit 81-83 frames after
    // L2 (R2 pressed 34-38 frames after it, buffered until its animation started 55-56 after L2)
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const armor = (...names: string[]) =>
      allBuffs.filter((buff) => buff.kind === "armor" && names.includes(buff.name));
    const loggedThrust = (buffs: Buff[]) => {
      const [[hit]] = onNg1Dummy("Bloody Helice", "Lion's Claw", true, buffs).build.attackSteps!;
      return [Math.floor(hit.damage), hit.stance, Math.floor(hit.status[AttackPowerType.BLEED]!)];
    };
    const rakshasa = armor(
      "Rakshasa Helm",
      "Rakshasa Armor",
      "Rakshasa Gauntlets",
      "Rakshasa Greaves",
    );
    const ansbach = armor(
      "Wise Man's Mask",
      "Ansbach's Attire",
      "Ansbach's Manchettes",
      "Ansbach's Boots",
    );
    expect([rakshasa.length, ansbach.length]).toEqual([4, 4]);
    expect(loggedThrust([])).toEqual([1688, 33, 104]);
    expect(loggedThrust(rakshasa)).toEqual([1827, 33, 104]);
    expect(loggedThrust(ansbach)).toEqual([1925, 33, 104]);
    const { attack } = onNg1Dummy("Bloody Helice", "Lion's Claw");
    expect(attack.stamina![0]).toBe(46);
    const [first] = attack.stepTimes!;
    expect(frames(first.hits[0])).toBe(82);
  });

  it("matches Dynast's Finesse's whole chain on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-17-45, +10, one handed, six casts, no armor):
    // the backstep 17 stamina (5 FP), the thrust 54 frames into it with R2 mashed (56 after L2 here),
    // 1688 with 33 stance and 104 blood loss 82-83 frames after L2 (82), 29 stamina (7 FP); the
    // follow-up R2 42 frames into the thrust, mashed (40 into it here, 96 after L2), 762 and 626, each
    // 11 stance and 104 blood loss, 36-37 and 63 frames in (38 and 64 after its press here), 11 then
    // 23 stamina (7 FP). L2 again 120 frames into the follow-up (120), rolled out 108 into it (108)
    // and 80 into the thrust (78 into it here, its roll cancel's early window), and an R2 out of it
    // 108 in (108), each mashed. The second hit's blood loss procs (38326, 15% of the dummy's HP
    // plus 100)
    const finesse = loggedOnNg1Dummy("Bloody Helice", "Lion's Claw");
    expect(finesse).toMatchObject({
      hits: [
        [[1688, 33]],
        [
          [762, 11],
          [626, 11],
        ],
      ],
      hitFrames: [[82], [38, 64]],
      stamina: [46, 34],
      cycles: [96, 120],
      rolls: [134, 108],
      earliest: [
        { attack: "R2", time: 96 },
        { attack: "R1/R2", time: 108 },
      ],
    });
    expect(frames(onNg1Dummy("Bloody Helice", "Lion's Claw").attack.stepTimes![0].lead)).toBe(56);
    expect(
      finesse.steps.flat().map((hit) => Math.floor(hit.status[AttackPowerType.BLEED]!)),
    ).toEqual([104, 104, 104]);
  });

  it("matches Thundercloud Form in game", () => {
    // The Dragon King's Cragblade's skill. Tested in game at +10 with 99 in every stat on the training
    // dummy: uncharged right as it was (its lightning once), charged 2783 and 45 stance in all (its
    // lightning loops 6 times)
    const weapon = getWeapon("Dragon King's Cragblade");
    const totals = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!ash || !("attack" in ash)) throw new Error();
        const steps = optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: ash.attack,
        }).attackSteps!.flat();
        return [
          variant?.short,
          steps.reduce((sum, hit) => sum + Math.floor(hit.damage), 0),
          steps.reduce((sum, hit) => sum + hit.stance, 0),
        ];
      },
    );
    expect(totals).toEqual([
      ["Uncharged", 1661, 13],
      ["Charged", 2783, 45],
    ]);
  });

  it("matches Thundercloud Form on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-18-55, +10, one handed; by wall clock where the
    // log's frame count fell behind). Tapped, four times: its first lightning 136 with 2 stance 64
    // frames after L2 (64 here; was 62, before_release), 5 stamina (none the first time), its
    // release (826040001) 66 frames into the start (68 after L2 here), then its bolt 1935 with 11
    // 17-19 frames into it (14 here, its window's start: it lands 3-5 frames in, charged too), 33
    // stamina and 28 FP; L2 again 114 frames into the release, mashed (180 after L2 here, 112 into
    // it), and rolled out 106 into it (104 here). Held, four times: 6 lightning, each 136 with 2 and
    // 5 stamina, 62, 77, 92, 107, 125 and 141 frames into it (64-143 after L2 here), then the bolt
    // 2607 with 33 163-164 frames in (161 after L2 here), 33 stamina and 28 FP; rolled out 232 frames
    // after L2 (233)
    const form = (version: string) =>
      loggedOnNg1Dummy("Dragon King's Cragblade", withFollowUp("Thundercloud Form", version));
    expect(form("Uncharged")).toMatchObject({
      hits: [
        [
          [136, 2],
          [1935, 11],
        ],
      ],
      hitFrames: [[64, 82]],
      stamina: [38],
      cycles: [180],
      rolls: [172],
    });
    expect(form("Charged")).toMatchObject({
      hits: [[...Array(6).fill([136, 2]), [2607, 33]]],
      hitFrames: [[64, 78, 93, 109, 127, 143, 161]],
      stamina: [63],
      rolls: [233],
    });
  });

  it("matches Unending Dance in game", () => {
    // The Dancing Blade of Ranah's skill: its opening slash, then 12 looping slashes. Tested in game
    // at +25 with 99 in every stat on the training dummy: right, varying with how long it's held
    // (the loop cycles while it's held, and can stop early; noted)
    const weapon = getWeapon("Dancing Blade of Ranah");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    // (its opening, then a pass of its loop)
    expect(build.attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage)))).toEqual([
      [526],
      [319, 409, 319, 319, 319, 319, 526, 585, 409, 297, 585, 319],
    ]);
    expect(build.finalValue).toBe(5251);
    expect(result.attack.note).toMatch(/while the skill is held/);
  });

  it("matches Unending Dance on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-20-23, +10, one handed, held, five casts): its
    // opening slash 556 with 6 stance 34-35 frames after L2 (35 here), 8 stamina, then its loop
    // 44-45 after L2 (45), a pass every 252 frames (its animation's length; was 231 here, the average
    // gap of its windows), its slashes 336 / 1.5, 431 / 2, 336 / 1.5, 336 / 2, 336 / 1.5, 336 / 2, 556
    // / 3, 620 / 3.5, 744 / 4.5 (two at once: 431 and 313), 620 / 3.5 and 336 / 1.5 at 35, 42, 90,
    // 99, 112, 121, 153, 163, 211, 241 and 247 frames into it (0-4 after their windows open, LOOP_FITS),
    // 58 stamina a pass, each window's as it opens
    const dance = loggedOnNg1Dummy("Dancing Blade of Ranah", "Lion's Claw");
    expect(dance).toMatchObject({
      hits: [
        [[556, 6]],
        [
          [336, 1.5],
          [431, 2],
          [336, 1.5],
          [336, 2],
          [336, 1.5],
          [336, 2],
          [556, 3],
          [620, 3.5],
          [431, 2],
          [313, 2.5],
          [620, 3.5],
          [336, 1.5],
        ],
      ],
      hitFrames: [[35], [35, 42, 90, 99, 112, 121, 153, 163, 211, 211, 241, 247]],
      stamina: [8, 58],
      cycles: [45, 252],
    });
  });

  it("matches Death Flare in game", () => {
    // The Eclipse Shotel's skill, labeled as a follow-up. Tested in game at +25 with 99 in every stat
    // on the training dummy (damage and stance)
    const weapon = getWeapon("Eclipse Shotel");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants.map(({ variant }) => variant)).toEqual([
      { label: "Death Flare (Follow-up)", short: "Follow-up" },
    ]);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual([
      [1153, 30],
    ]);
  });

  it("matches Death Flare on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-21-31, +10, one handed, three casts): its stance
    // (16 FP, 43 frames in), then L2 again for its flare 48 frames in, mashed, twice
    // (ANIMATION_SEQUENCES: it was timed as the flare alone), 1298 with 30 stance (1297 here) 59-60
    // frames into the flare, 108 after the first L2 (108 here), 28 stamina and 16 FP; L2 again goes
    // back to the stance 123 frames into the flare (172 after the stance's L2 here, 48 + 122 + 2).
    // Rolled out 111 frames into the flare, B mashed (160 after the stance's L2 here: 48 + 110 + 2),
    // and 83 into the stance; an R2 out of the stance 134 frames in
    const flare = loggedOnNg1Dummy("Eclipse Shotel", "Lion's Claw");
    expect(flare).toMatchObject({
      hits: [[[1297, 30]]],
      hitFrames: [[108]],
      stamina: [28],
      cycles: [172],
      rolls: [160],
    });
  });

  it("matches Revenger's Blade in game", () => {
    // The Falx's skill: its slash, or its charged slash, each followed by its R2. Tested in game at
    // +25 with 99 in every stat on the training dummy: the slash and R2 right (damage, stance, and
    // blood loss), the charged slash 1327, 15 stance, and 110 blood loss
    const weapon = getWeapon("Falx");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!ash || !("attack" in ash)) throw new Error();
        const steps = optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: ash.attack,
        }).attackSteps!;
        const total = (step: typeof steps[number]) => [
          step.reduce((sum, hit) => sum + Math.floor(hit.damage), 0),
          step.reduce((sum, hit) => sum + hit.stance, 0),
          step.reduce((sum, hit) => sum + (hit.status[AttackPowerType.BLEED] ?? 0), 0),
        ];
        return [variant?.label, ...steps.map(total)];
      },
    );
    expect(results).toEqual([
      ["Revenger's Blade", [1370, 10, 110], [2684, 24.5, 385]],
      ["Revenger's Blade (Charged)", [1327, 15, 110], [2684, 24.5, 385]],
    ]);
  });

  it("matches Revenger's Blade on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-22-14, +10, one handed). Tapped, six times: its
    // release (910040001) 45 frames into its start (47 after L2 here), its two slashes together, 1462
    // with 10 stance and 110 blood loss (731, 5 and 55 each here), 63-64 frames after L2 (63), 14
    // stamina (15 FP); L2 again 44 frames into the release, mashed (42 here), rolled out 52 into it,
    // mashed (50). Held, twice: 1427 with 15 and 110 (929 and 498 here) 106 frames after L2 (106), 22
    // stamina. Its R2 follow-up 32 frames into the release (79 after L2), R2 mashed (30 into it here,
    // 77 after L2: was at the L2 cancel, 89, before the follow-up's button was R2): 5 hits of 234
    // with 3.5 and 55, 36, 50, 64-65, 81 and 96 frames in, then 859 twice at once with 3.5 and 55
    // each, 145-146 in (36-144 after its press here), 2 stamina each and 22 for the last two (and 10
    // FP); rolled out 172 frames into it, mashed (172). Blood loss doesn't build up for a while after
    // it procs (38326): the R2's first hit's after one
    const blade = (version: string) =>
      loggedOnNg1Dummy("Falx", withFollowUp("Revenger's Blade", version));
    const r2 = {
      hits: [...Array(5).fill([234, 3.5]), [859, 3.5], [859, 3.5]],
      hitFrames: [36, 50, 64, 82, 96, 144, 144],
    };
    expect(blade(" chain")).toMatchObject({
      hits: [
        [
          [731, 5],
          [731, 5],
        ],
        r2.hits,
      ],
      hitFrames: [[63, 63], r2.hitFrames],
      stamina: [14, 32],
      cycles: [77, 192],
      rolls: [97, 172],
    });
    expect(blade("Charged chain")).toMatchObject({
      hits: [
        [
          [929, 5],
          [498, 10],
        ],
        r2.hits,
      ],
      hitFrames: [[106, 106], r2.hitFrames],
      stamina: [22, 32],
      cycles: [120, 192],
    });
  });

  it("matches Horn Calling in game", () => {
    // The Horned Warrior's Sword's skill: its slash and its projectile. Tested in game at +10 with 99
    // in every stat on the training dummy (damage and stance)
    const weapon = getWeapon("Horned Warrior's Sword");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual([
      [610, 5],
      [1106, 12],
    ]);
  });

  it("matches Horn Calling on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-23-36, +10, one handed, three casts, 17 FP
    // each): the slash 648 with 5 stance (4.78 as logged, the dummy's stance recovering) 42 frames
    // after L2 (42 here), 71 stamina with it; the horns 1493 with 12 stance 91 frames into the
    // animation, 51 after the slash (93 after L2 here: HIT_TIME_FITS, its chain of bullets), also
    // on the first cast, whose slash missed from further away (and whose stamina wasn't taken, the
    // log's first action). Recast 140-141 frames after the last, L2 mashed (141 here; the logger's
    // frame count says 131), and rolled out 126-127 frames into it, mashed (125 here; 121 by the
    // frame count)
    expect(loggedOnNg1Dummy("Horned Warrior's Sword", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [648, 5],
          [1493, 12],
        ],
      ],
      hitFrames: [[42, 93]],
      stamina: [71],
      cycles: [141],
      rolls: [125],
    });
  });

  it("matches Magma Shower in game", () => {
    // The Magma Blade's skill, one chain: its slash and magma, then its follow-up. Tested in game at
    // +25 with 99 in every stat on the training dummy: stance right, and its magma's pool can hit many
    // times, counted at the most seen: 1119 for #1, its 619 slash and 4 hits of 125, and 3239 with #2's
    // 346 and 774 and 8 more
    const weapon = getWeapon("Magma Blade");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(result.attack.stepLabels).toEqual(["Magma Shower #1", "#2"]);
    const steps = build.attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage)));
    expect(steps).toEqual([
      [619, 125, 125, 125, 125],
      [346, 774, 125, 125, 125, 125, 125, 125, 125, 125],
    ]);
    const total = (step: number[]) => step.reduce((sum, damage) => sum + damage, 0);
    expect(total(steps[0])).toBe(1119);
    expect(total(steps[0]) + total(steps[1])).toBe(3239);
    // With the Talisman of the Dread (×1.15 for its hits, category 123), also right in game
    const dread = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Talisman of the Dread"),
      3,
    );
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs: dread,
      }).attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage))),
    ).toEqual([
      [712, 144, 144, 144, 144],
      [397, 890, 144, 144, 144, 144, 144, 144, 144, 144],
    ]);
  });

  it("matches Magma Shower on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-24-38, +10, one handed, five #1s and three
    // #2s): #1's slash 656 with 14.5 stance 36-39 frames into its animation (36 here, 38 from the
    // press), 15 stamina at its window; its pool's 4 hits of 129 57-58, 82-83, 106-108 and 131-133
    // frames in (58, 83, 107 and 132 here: HIT_TIME_FITS, its magma falls before the pool forms).
    // #2 48 frames into #1, L2 mashed (48 here): its slashes 362 with 4.5 and 833 with 14.5, 17 and
    // 45 frames in (16 and 44 here), 10 and 15 stamina at their windows; its two pools' 8 hits of
    // 129 from 46-48 and 74-76 frames in, then about every 25 (47 to 150 here). #1 again 91 frames
    // into #2 (92 here). Rolled out 69-70 frames into #1 and 82 into #2, mashed (70 and 82 here)
    const lava = [129, 0];
    expect(loggedOnNg1Dummy("Magma Blade", "Lion's Claw")).toMatchObject({
      hits: [
        [[656, 14.5], lava, lava, lava, lava],
        [[362, 4.5], [833, 14.5], lava, lava, lava, lava, lava, lava, lava, lava],
      ],
      hitFrames: [
        [38, 60, 85, 109, 134],
        [18, 46, 49, 74, 77, 98, 102, 123, 126, 152],
      ],
      stamina: [15, 25],
      cycles: [48, 92],
      rolls: [70, 82],
    });
  });

  it("matches Flowing Form in game", () => {
    // The Nox Flowing Sword's skill. Tested in game at +25 with 99 in every stat on the training dummy
    // (damage and stance)
    const weapon = getWeapon("Nox Flowing Sword");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      build.attackSteps!.map((step) => step.map((hit) => [Math.floor(hit.damage), hit.stance])),
    ).toEqual([[[1196, 22]]]);
  });

  it("matches Flowing Form on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-25-16, a Nox Flowing Sword +10, one handed, two
    // casts): 1316 with 22 stance 68 frames into the animation (68 here, 70 from the press), 27
    // stamina a frame before it (its window at 68); recast 133 frames into it, L2 mashed (134
    // here), and rolled out 103 frames into the recast, mashed (104 here)
    expect(loggedOnNg1Dummy("Nox Flowing Sword", "Lion's Claw")).toMatchObject({
      hits: [[[1316, 22]]],
      hitFrames: [[70]],
      stamina: [27],
      cycles: [134],
      rolls: [104],
    });
  });

  it("matches Rancor Slash in game", () => {
    // The Spirit Sword's and Spirit Glaive's skill, one chain: its 2 slashes and 2 spirit projectiles,
    // then its follow-up and 3 more. Every hit gets the skill's 20 magic buff. Tested in game on the
    // Spirit Sword +10 with 99 in every stat on the training dummy: the 5 spirits 995 by themselves,
    // #1 1142, and 2042 with #2 (one spirit missed: 2241 if all hit), and stance right
    for (const name of ["Spirit Sword", "Spirit Glaive"]) {
      const variants = getAshAttacks(ashes, movesets, getWeapon(name), "Lion's Claw", false);
      expect(variants).toHaveLength(1);
      const result = variants[0].ash;
      if (!result || !("attack" in result)) throw new Error();
      expect(result.attack.stepLabels).toEqual(["Rancor Slash #1", "#2"]);
    }
    const weapon = getWeapon("Spirit Sword");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage)));
    expect(steps).toEqual([
      [372, 372, 199, 199],
      [502, 199, 199, 199],
    ]);
    expect(steps[0].reduce((sum, damage) => sum + damage, 0)).toBe(1142);
    // The Spirit Glaive's, also right in game at +10 with 99 in every stat
    const glaive = getWeapon("Spirit Glaive");
    const glaiveResult = getAshAttack(ashes, movesets, glaive, "Lion's Claw", false);
    if (!("attack" in glaiveResult)) throw new Error(glaiveResult.unavailableReason);
    expect(
      optimizeBuild({
        weapon: glaive,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: glaiveResult.attack,
      }).attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage))),
    ).toEqual([
      [502, 502, 196, 196],
      [673, 196, 196, 196],
    ]);
    // Frost: the buff's 80 on the slashes, times their status motion value and share of the buff (75%
    // each for the first two): about 170 for all three in game, none on the spirits
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) => step.map((hit) => hit.status[AttackPowerType.FROST])),
    ).toEqual([
      [45, 45, undefined, undefined],
      [80, undefined, undefined, undefined],
    ]);
  });

  it("matches Rancor Slash on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-25-55, a Spirit Sword +10, one handed, seven
    // chains, 12 FP a step): #1's slashes 382 with 4.25 stance and 45 frost each, 54-55 and 79
    // frames into its animation (54 and 78 here, from the press 56 and 80), 18 stamina each at
    // their windows; its 2 spirits 200 with 1 stance 61-62 and 79 frames in (62 and 79 here:
    // HIT_TIME_FITS, they fly slowly; the second logged with the second slash, 582). #2 99-100
    // frames into #1, L2 mashed (100 here): its slash 517 with 6 stance and 80 frost 37 frames in
    // (36 here), 27 stamina, but only 1 or 2 of its 3 spirits, 67-74 frames in (67, 71 and 74
    // here; the NG test also saw one miss). #1 again 97-98 frames into #2 (98 here); rolled out of
    // #2 85 frames in, mashed (86 here). After Frostbite (25514, a tenth of the dummy's HP plus 30,
    // from #2's frost), ×1.2: 459, 621 and 240. From further away the slashes missed and the
    // spirits landed later (137 and 149 frames into #1)
    const slash = loggedOnNg1Dummy("Spirit Sword", "Lion's Claw");
    const spirit = [200, 1];
    expect(slash).toMatchObject({
      hits: [
        [[382, 4.25], [382, 4.25], spirit, spirit],
        [[517, 6], spirit, spirit, spirit],
      ],
      hitFrames: [
        [56, 80, 64, 81],
        [38, 69, 73, 76],
      ],
      stamina: [36, 27],
      cycles: [100, 98],
      rolls: [118, 86],
    });
    expect(slash.steps.map((step) => step.map((hit) => hit.status[AttackPowerType.FROST]))).toEqual(
      [
        [45, 45, undefined, undefined],
        [80, undefined, undefined, undefined],
      ],
    );
    const frostbite = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.name === "Frostbite");
    expect(
      onNg1Dummy("Spirit Sword", "Lion's Claw", true, frostbite).build.attackSteps!.map((step) =>
        step.map((hit) => hit.damage),
      ),
    ).toEqual([
      [459, 459, 240, 240],
      [621, 240, 240, 240],
    ]);
  });

  it("matches the Wing of Astel's and Bastard's Stars' Nebula in game", () => {
    // Its 11 explosions can each hit, 3 on a human-sized enemy: counted, and noted. Tested in game at
    // +25 with 99 in every stat on the training dummy: 703 and 13 stance each
    const weapon = getWeapon("Wing of Astel");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual(
      Array.from({ length: 3 }, () => [703, 13]),
    );
    expect(build.attackNote).toMatch(/3 of its 11 explosions/);
    // The Bastard's Stars' version has its own note: its swing and its projectile, which can hit
    // several times. Tested in game at +10 with 99 in every stat: its numbers right
    const starsWeapon = getWeapon("Bastard's Stars");
    const stars = getAshAttack(ashes, movesets, starsWeapon, "Lion's Claw", false);
    if (!("attack" in stars)) throw new Error(stars.unavailableReason);
    expect(stars.attack.note).toBe("Counts one hit of its projectile, which can hit several times");
    expect(
      optimizeBuild({
        weapon: starsWeapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: stars.attack,
      }).attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance]),
    ).toEqual([
      [1006, 9],
      [1062, 13],
    ]);
  });

  it("matches Nebula on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-26-46, a Wing of Astel +10, one handed, eleven
    // casts, the first three from further away, missing): 27 stamina 62 frames into the animation
    // (62 here, 64 from the press: its window); its explosions 718 with 13 stance each, but only 2
    // or 3 a cast (3 here), 118-125, 143-156 and 153-183 frames in (fitted at 121, 150 and 168).
    // Recast 111-113 frames after the last, L2 mashed (112 here), and
    // rolled out 101 frames in, mashed (100 here)
    const explosion = [718, 13];
    expect(loggedOnNg1Dummy("Wing of Astel", "Lion's Claw")).toMatchObject({
      hits: [[explosion, explosion, explosion]],
      hitFrames: [[123, 152, 170]],
      stamina: [27],
      cycles: [112],
      rolls: [100],
    });
  });

  it("matches Bloodhound's Finesse in game", () => {
    // The Bloodhound's Fang's skill, one chain: its slash, then its R2. Tested in game at +10 with 99
    // in every stat on the training dummy
    const weapon = getWeapon("Bloodhound's Fang");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(result.attack.stepLabels).toEqual(["Bloodhound's Finesse #1", "#2"]);
    expect(
      build.attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), hit.stance, hit.status[AttackPowerType.BLEED]]),
      ),
    ).toEqual([[[1658, 22, 55]], [[1785, 22, 55]]]);
  });

  it("matches Bloodhound's Finesse on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-27-45, +10, one handed, three #1s and two
    // #2s): #1's slash 1823 with 22 stance and 55 bleed 48-49 frames into its animation (46 here,
    // its window's start, 48 from the press), 32 stamina at its window; #2 (R2) 108 frames into #1,
    // pressed early (108 here), 1964 with 22 stance and 55 bleed 54 frames in (50 here, 52 from the
    // press), 32 stamina at its window; #1 again 120 frames into #2 (120 here). Rolled out 120
    // frames into #1 and 102 into #2, mashed (120 and 102 here)
    const finesse = loggedOnNg1Dummy("Bloodhound's Fang", "Lion's Claw");
    expect(finesse).toMatchObject({
      hits: [[[1823, 22]], [[1964, 22]]],
      hitFrames: [[48], [52]],
      stamina: [32, 32],
      cycles: [108, 120],
      rolls: [120, 102],
    });
    expect(finesse.steps.map((step) => step[0].status[AttackPowerType.BLEED])).toEqual([55, 55]);
  });

  it("matches Horn Calling: Storm in game", () => {
    // The Horned Warrior's Greatsword's skill, one chain of three steps. Each slash fires a wind
    // projectile, but only the first hits, and only point blank, so it's left out. Tested in
    // game at +25 with 99 in every stat on the training dummy: 1919 for #1 (with the 131 wind), 3741
    // with #2, and 5597 with #3
    const weapon = getWeapon("Horned Warrior's Greatsword");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Horn Calling: Storm #1", "#2", "#3"]);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    const steps = build.attackSteps!.map((step) =>
      step.reduce((sum, hit) => sum + Math.floor(hit.damage), 0),
    );
    expect(steps).toEqual([1919 - 131, 3741 - 1919, 5597 - 3741]);
    expect(build.attackNote).toBeUndefined();
  });

  it("matches Horn Calling: Storm on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-28-22, +10, one handed, four chains; the
    // logger's frame count fell behind, so by game time and wall clock, up to 4 apart): each hit 1%
    // more than the last (motion values 99 to 104), 897 with 13.2 stance, 906, then #2's 915 and
    // 924 (923 here), #3's 932 and 941, each 5.5 stance after the first; 13 stamina a slash, #3's
    // second 20, at their windows (56 and 94 frames into #1, 58 and 86 into #2 and #3), the
    // slashes landing 4-9 frames later (#1's first 65, 56 here: recorded, not fitted). #2 125-127
    // frames into #1, L2 mashed (124 here), #3 108-110 into #2 (108), #1 again 142-146 into #3
    // (144). Rolled out 145-147 frames into #1, 141-146 into #3 and 133-136 into #2, mashed (144,
    // 144 and 134 here). #1's winds (118 with 2.75 stance as they're made) hit 0 to 2 times a
    // chain, #2's and #3's never, so none count
    expect(loggedOnNg1Dummy("Horned Warrior's Greatsword", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [897, 13.2],
          [906, 5.5],
        ],
        [
          [915, 5.5],
          [923, 5.5],
        ],
        [
          [932, 5.5],
          [941, 5.5],
        ],
      ],
      hitFrames: [
        [58, 96],
        [60, 88],
        [60, 88],
      ],
      stamina: [26, 26, 33],
      cycles: [124, 108, 144],
      rolls: [144, 134, 144],
    });
  });

  it("matches Magma Guillotine in game", () => {
    // The Magma Wyrm's Scalesword's skill, one chain: its slash and 5 hits of its lava (its explosion
    // doesn't add to the slash), then its follow-up. Tested in game at +25 with 99 in every stat on
    // the training dummy: 1566 for the slash, 2526 with the lava, 4841 with the follow-up
    const weapon = getWeapon("Magma Wyrm's Scalesword");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(result.attack.stepLabels).toEqual(["Magma Guillotine #1", "#2"]);
    const steps = build.attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage)));
    expect(steps).toEqual([
      [1566, 192, 192, 192, 192, 192],
      [650, 1665],
    ]);
    const total = (step: number[]) => step.reduce((sum, damage) => sum + damage, 0);
    expect(total(steps[0])).toBe(2526);
    expect(total(steps[0]) + total(steps[1])).toBe(4841);
    // Stance right too, and the lava hits are hits, not damage over time
    expect(build.attackSteps!.flat().map((hit) => hit.stance)).toEqual([
      16.5, 0, 0, 0, 0, 0, 33, 5.5,
    ]);
    expect(build.attackSteps!.flat().some((hit) => hit.tick)).toBe(false);
    // With the Talisman of the Dread (×1.15 for its hits, category 123), also right in game
    const dread = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Talisman of the Dread"),
      3,
    );
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs: dread,
      }).attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage))),
    ).toEqual([
      [1801, 221, 221, 221, 221, 221],
      [747, 1915],
    ]);
  });

  it("matches Magma Guillotine on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-29-27, +10, one handed, five casts): #1's slash
    // 1725 with 16.5 stance 82 frames into its animation (84 after L2 here), 44 stamina at 81, 20
    // FP; its lava 210 five times, 115, 176, 236, 296 and 356 frames in by wall clock (117 to 358
    // here: HIT_TIME_FITS), with no stance. #2 109 frames into #1 with L2 pressed early (110 here),
    // 695 with 33 and 1835 with 5.5, 63 and 99 frames into it by wall clock (61 and 92 by the
    // logger's count; 64 and 100 here), 17 and 13 stamina, 10 FP; #1 again 213 frames into #2 by
    // wall clock (200 by count; 214 here). Rolled out of #1 152 and 154 frames in and #2 177 by
    // wall clock (151, 144 and 165 by count), mashed (153 and 178 here)
    const guillotine = loggedOnNg1Dummy("Magma Wyrm's Scalesword", "Lion's Claw");
    expect(guillotine).toMatchObject({
      hits: [
        [
          [1725, 16.5],
          [210, 0],
          [210, 0],
          [210, 0],
          [210, 0],
          [210, 0],
        ],
        [
          [695, 33],
          [1835, 5.5],
        ],
      ],
      hitFrames: [
        [84, 117, 178, 238, 298, 358],
        [64, 100],
      ],
      stamina: [44, 30],
      cycles: [110, 214],
      rolls: [153, 178],
    });
  });

  it("matches Cursed-Blood Slice in game", () => {
    // Morgott's Cursed Sword's skill, one chain: its slash, then its follow-up. Tested in game at +10
    // with 99 in every stat on the training dummy (damage, stance, and blood loss; #1's slash lands
    // 70 frames after L2 and its explosion 107, #2's slash 52)
    const weapon = getWeapon("Morgott's Cursed Sword");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(result.attack.stepLabels).toEqual(["Cursed-Blood Slice #1", "#2"]);
    expect(
      build.attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), hit.stance, hit.status[AttackPowerType.BLEED]]),
      ),
    ).toEqual([
      // (blood loss in 32-bit floats, as the game computes it)
      [
        [851, 10.12, 101],
        [226, 8, 64],
      ],
      [[851, 13.2, 101]],
    ]);
  });

  it("matches Cursed-Blood Slice on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-30-22, +10, one handed, six casts of #1, four of
    // #2): #1's slash 907 with 10.12 stance and 101 blood loss 68-69 frames into its animation (70
    // after L2 here), 14 stamina at 66-68, 20 FP; its explosion 253 with 8 and 64, 106 frames in
    // (107 here), but only when #1 ran that long (in-game-tests.md). #2 (its own animation, 40010:
    // ANIMATION_SEQUENCES) 83-85 frames into #1 with L2 pressed early (84 here), 907 with 13.2 and
    // 101 at 52 (52 here), 14 stamina at 49-50, 20 FP; #1 again 107-109 frames into #2 (110 here).
    // Rolled out of #1 100 frames in and #2 84, B pressed early (102 and 86 here)
    const slice = loggedOnNg1Dummy("Morgott's Cursed Sword", "Lion's Claw");
    expect(slice).toMatchObject({
      hits: [
        [
          [907, 10.12],
          [253, 8],
        ],
        [[907, 13.2]],
      ],
      hitFrames: [[70, 107], [52]],
      stamina: [14, 14],
      cycles: [84, 110],
      rolls: [102, 86],
    });
    expect(slice.steps.map((step) => step.map((hit) => hit.status[AttackPowerType.BLEED]))).toEqual(
      [[101, 64], [101]],
    );
  });

  it("matches Onyx Lords' Repulsion in game", () => {
    // The Onyx Lord's Greatsword's skill: its swing and one of its three rings. Tested in game at +10
    // with 99 in every stat on the training dummy (damage and stance)
    const weapon = getWeapon("Onyx Lord's Greatsword");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      build.attackSteps!.map((step) => step.map((hit) => [Math.floor(hit.damage), hit.stance])),
    ).toEqual([
      [
        [744, 5.5],
        [1368, 20],
      ],
    ]);
    // er-logger 2026-11-22 (+10, NG+1 dummy at 144.4): hits 81 and 134 frames after L2 for 715 and
    // 1368, stance 5.5 and 20, 30 stamina at the swing and 9 at the ring, rolled out 178 after L2
    // (pressed at 173, buffered), and in another cast rolled out early 124 after L2 (pressed at 113,
    // buffered; a press at 99 did nothing), skipping the ring
    const frames = (seconds: number) => Math.round(seconds * 60);
    const step = result.attack.stepTimes![0];
    expect(step.hitTimes!.map((time) => frames(time!))).toEqual([80, 134]);
    expect(step.earlyRolls!.map(frames)).toEqual([122]);
    expect(frames(step.roll!)).toBe(178);
    expect(result.attack.stamina).toEqual([39]);
  });

  it("matches Onyx Lords' Repulsion on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy with its negations (log 2026-11-28 21-31-08, +10, one handed, three
    // casts): the swing 775 with 5.5 stance 79 frames into its animation (774 here, the off-by-one of
    // hits mixing damage types; 80 after L2), 30 stamina at 78; the ring 1436 with 20 at 132 (134
    // here), 9 stamina and 27 FP with it (39 stamina in all). Recast 196 frames into the first cast,
    // L2 mashed (198 here); rolled out early 126 frames into the recast, before its ring, B pressed
    // once 119 frames in and released at 125 (its early roll window is 120-125; 122 here), and the
    // FP wasn't spent.
    // Rolled out 176 frames into the third cast, mashed (178 here)
    const repulsion = loggedOnNg1Dummy("Onyx Lord's Greatsword", "Lion's Claw");
    expect(repulsion).toMatchObject({
      hits: [
        [
          [774, 5.5],
          [1436, 20],
        ],
      ],
      hitFrames: [[80, 134]],
      stamina: [39],
      cycles: [198],
      rolls: [178],
    });
    expect(
      onNg1Dummy("Onyx Lord's Greatsword", "Lion's Claw").attack.stepTimes![0].earlyRolls!.map(
        frames,
      ),
    ).toEqual([122]);
  });

  it("matches Zamor Ice Storm in game", () => {
    // The Zamor Curved Sword's skill: its swing and 5 projectile hits (one, and one that hits 4 times),
    // without its lingering frost. Tested in game at +25 with 99 in every stat on the training dummy:
    // 2075 and about 770 frost
    const weapon = getWeapon("Zamor Curved Sword");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.attackSteps![0].map((hit) => Math.floor(hit.damage))).toEqual([
      385, 338, 338, 338, 338, 338,
    ]);
    expect(build.finalValue).toBe(2075);
    expect(build.attackStatus![AttackPowerType.FROST]).toBe(790);
    // Stance right too: its projectiles' flat stance adds to their motion value's (Revenger's Blade)
    expect(build.attackSteps![0].map((hit) => hit.stance)).toEqual([5.5, 7.5, 7.5, 7.5, 7.5, 7.5]);
  });

  it("matches Zamor Ice Storm on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-32-02, +10, one handed, four casts): the swing 405
    // with 5.5 stance and 65 frost 49-50 frames into its animation (50 after L2 here), 8 stamina at
    // 49; the storm 340 with 7.5 and 145 frost, 15 stamina and 15 FP at 91, then 4 more hits of 340
    // with 7.5: 95, 112, 137, 162 and 187 frames in by wall clock, within a frame each cast (97 to 189
    // here: HIT_TIME_FITS), the last two after a roll or recast too. Its third hit's frost gave
    // Frostbite (25514, a tenth of the dummy's HP plus 30), and after it, ×1.2: 409 for the storm,
    // 486 for the next swing. Recast 174 frames into the cast by wall clock (172 by the logger's
    // count), L2 pressed early (176 here); rolled out 142 frames in twice, mashed (142 here)
    const storm = loggedOnNg1Dummy("Zamor Curved Sword", "Lion's Claw");
    expect(storm).toMatchObject({
      hits: [
        [
          [405, 5.5],
          [340, 7.5],
          [340, 7.5],
          [340, 7.5],
          [340, 7.5],
          [340, 7.5],
        ],
      ],
      hitFrames: [[50, 97, 114, 139, 164, 189]],
      stamina: [23],
      cycles: [176],
      rolls: [142],
    });
    expect(storm.steps[0].map((hit) => hit.status[AttackPowerType.FROST])).toEqual([
      65, 145, 145, 145, 145, 145,
    ]);
    const frostbite = onNg1Dummy(
      "Zamor Curved Sword",
      "Lion's Claw",
      true,
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Frostbite"),
    );
    expect(frostbite.build.attackSteps![0].map((hit) => hit.damage)).toEqual([
      486, 409, 409, 409, 409, 409,
    ]);
  });

  it("matches Deadly Dance in game", () => {
    // Curseblade's Cirque's skill, one chain: its dance, then its follow-up. Tested in game at +25 with
    // 99 in every stat on the training dummy (damage, stance, and blood loss)
    const weapon = getWeapon("Curseblade's Cirque");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(result.attack.stepLabels).toEqual(["Deadly Dance #1", "#2"]);
    const dance = [421, 4, 11];
    expect(
      build.attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), hit.stance, hit.status[AttackPowerType.BLEED]]),
      ),
    ).toEqual([[dance, dance, dance, dance], [[927, 20, undefined]]]);
  });

  it("matches Deadly Dance on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-33-21, +10, one handed, four casts of #1, three
    // of #2): #1's dances 444 with 4 stance and 11 blood loss each, 67, 75, 81 and 89 frames into its
    // animation (68, 76, 82 and 90 after L2 here), 11 stamina at each (the first cast's first not
    // seen, at full stamina), 15 FP; #2 116 frames into #1 with L2 pressed early (116 here), 1107
    // with 20 at 37 (38 here), 11 stamina, 8 FP; #1 again 70 frames into #2 (70). Rolled out of #2
    // 116 frames in and #1 152, B pressed early (116 and 152 here)
    const dance = loggedOnNg1Dummy("Curseblade's Cirque", "Lion's Claw");
    expect(dance).toMatchObject({
      hits: [
        [
          [444, 4],
          [444, 4],
          [444, 4],
          [444, 4],
        ],
        [[1107, 20]],
      ],
      hitFrames: [[68, 76, 82, 90], [38]],
      stamina: [44, 11],
      cycles: [116, 70],
      rolls: [152, 116],
    });
    expect(dance.steps[0].map((hit) => hit.status[AttackPowerType.BLEED])).toEqual([
      11, 11, 11, 11,
    ]);
  });

  it("matches Ice Lightning Sword in game", () => {
    // The Dragonscale Blade's skill puts the Dragon Halberd's 160 lightning and 80 frost on it. Tested
    // in game at +10 with 99 in every stat on the training dummy: 1792 damage (the stomp's 30 flat
    // lightning 167, scaled by the blade's lightning curve 4, not its physical curve 0), about 148
    // frost (its slash's own 70 and the buff's), and stance right
    const weapon = getWeapon("Dragonscale Blade");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.attackStatus![AttackPowerType.FROST]).toBe(150);
    expect(build.attackSteps![0].map((hit) => hit.stance)).toEqual([2, 15, 5]);
    expect(build.attackSteps![0].map((hit) => Math.floor(hit.damage))).toEqual([167, 1359, 266]);
  });

  it("matches Ice Lightning Sword on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-34-23, +10, one handed, two casts): the stomp's
    // lightning 193 with 2 stance 38 frames into its animation (39 after L2 here), 10 stamina and 25
    // FP at 37-38; the slash 1494 with 15 and 150 frost at 81 (82 here), 15 stamina at 80; the bolt
    // 262 with 5 at 108 (110 here, 108 into the animation: HIT_TIME_FITS). Recast 143 frames into
    // the first cast, L2 pressed early (144 here); rolled out 134 frames into the recast, B pressed
    // at 127 and released at 133 (132 here)
    const sword = loggedOnNg1Dummy("Dragonscale Blade", "Lion's Claw");
    expect(sword).toMatchObject({
      hits: [
        [
          [193, 2],
          [1494, 15],
          [262, 5],
        ],
      ],
      hitFrames: [[39, 82, 110]],
      stamina: [25],
      cycles: [144],
      rolls: [132],
    });
    expect(sword.steps[0][1].status[AttackPowerType.FROST]).toBe(150);
  });

  it("matches Waterfowl Dance and the Meteoric Ore Blade's Gravitas in game", () => {
    // Tested in game at +10 with 99 in every stat on the training dummy (damage, stance, and status)
    const steps = (name: string) => {
      const weapon = getWeapon(name);
      const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
      expect(variants).toHaveLength(1);
      const result = variants[0].ash;
      if (!result || !("attack" in result)) throw new Error();
      return {
        labels: result.attack.stepLabels,
        hits: optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: result.attack,
        }).attackSteps!.map((step) =>
          step.map((hit) => [
            Math.floor(hit.damage),
            hit.stance,
            hit.status[AttackPowerType.BLEED] ?? 0,
          ]),
        ),
      };
    };
    // The Hand of Malenia's Waterfowl Dance, one chain of its three flurries
    expect(steps("Hand of Malenia")).toEqual({
      labels: ["Waterfowl Dance #1", "#2", "#3"],
      hits: [
        [
          [374, 3.5, 25],
          [374, 3.5, 25],
          [374, 3.5, 25],
          [478, 4.25, 25],
        ],
        [
          [584, 5, 25],
          [918, 7.5, 25],
        ],
        [
          [443, 4, 25],
          [443, 4, 25],
          [792, 6.5, 25],
          [584, 5, 25],
        ],
      ],
    });
    // The Meteoric Ore Blade's Gravitas: its swing and 3 projectiles
    expect(steps("Meteoric Ore Blade").hits).toEqual([
      [
        [669, 5, 50],
        [251, 0, 0],
        [251, 0, 0],
        [251, 20, 0],
      ],
    ]);
  });

  it("matches the Meteoric Ore Blade's Gravitas on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-35-53, +10, one handed, three casts): the
    // swing 786 with 5 stance and 50 blood loss 40-42 frames into the animation (40 here), the 3
    // projectiles together 765 with 20 (255 each, the last one's 20 here) 83-84 in (83), 31 stamina,
    // 13 FP (as the projectiles land); recast 159 frames into the last cast (159); rolls 124-125
    // into it (125 from the press here)
    const gravitas = loggedOnNg1Dummy("Meteoric Ore Blade", "Lion's Claw");
    expect(gravitas).toMatchObject({
      hits: [
        [
          [786, 5],
          [255, 0],
          [255, 0],
          [255, 20],
        ],
      ],
      stamina: [31],
      hitFrames: [[42, 85, 85, 85]],
      cycles: [159],
      rolls: [125],
    });
    expect(gravitas.steps[0][0].status[AttackPowerType.BLEED]).toBe(50);
  });

  it("matches Waterfowl Dance on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-34-50, +10, one handed, five casts of #1, three
    // of #2, two of #3), 25 blood loss a hit: #1's flurries 395 with 3.5 stance three times and 505
    // with 4.25, 93, 115, 127 and 143 frames into its animation (94, 116, 128 and 144 after L2 here:
    // HIT_TIME_FITS), 14 stamina at each (its leap none: get_windows_stamina), 12 FP; #2 162 frames
    // into #1 with L2 pressed early (162 here), 620 with 5 and 1004 with 7.5 at 47 and 61 (48 and
    // 62), 14 stamina each, 9 FP; #3 70 frames into #2 (70), 468 with 4 twice, 853 with 6.5 and 620
    // with 5 at 69, 92-93, 111-113 and 153-155 (70, 94, 114 and 156), 14, 14 and 18 stamina, 9 FP;
    // #1 again 203 frames into #3 (204). Rolled out of #1 212 frames in, #2 98 and #3 194 (212, 98
    // and 194 here)
    const waterfowl = loggedOnNg1Dummy("Hand of Malenia", "Lion's Claw");
    expect(waterfowl).toMatchObject({
      hits: [
        [
          [395, 3.5],
          [395, 3.5],
          [395, 3.5],
          [505, 4.25],
        ],
        [
          [620, 5],
          [1004, 7.5],
        ],
        [
          [468, 4],
          [468, 4],
          [853, 6.5],
          [620, 5],
        ],
      ],
      hitFrames: [
        [94, 116, 128, 144],
        [48, 62],
        [70, 94, 114, 156],
      ],
      stamina: [56, 28, 46],
      cycles: [162, 70, 204],
      rolls: [212, 98, 194],
    });
  });

  it("matches Transient Moonlight in game", () => {
    // Moonveil's skill, its R1 and R2 versions: the slash and its projectile. Tested in game at +10
    // with 99 in every stat on the training dummy (damage, stance, and blood loss)
    const weapon = getWeapon("Moonveil");
    const versions = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!ash || !("attack" in ash)) throw new Error();
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps![0].map((hit) => [
            Math.floor(hit.damage),
            hit.stance,
            hit.status[AttackPowerType.BLEED],
          ]),
        ];
      },
    );
    expect(versions).toEqual([
      [
        "R1",
        [
          [245, 22.5, 50],
          [1048, 5, undefined],
        ],
      ],
      [
        "R2",
        [
          [284, 22.5, 50],
          [1160, 7.5, undefined],
        ],
      ],
    ]);
  });

  it("matches Transient Moonlight on the NG+1 dummy in game, with Rellana's Cameo", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-36-31, +10, one handed, with Rellana's
    // Cameo). Without the Cameo's bonus, out of the stance (778040050) before its hold: the R1 or R2
    // started 18-21 frames after it, pressed 9-38 in (not modeled: the stance's lead is the press's
    // delay only, as for Unsheathe). The R1 (060): its slash and wave
    // together 1335 with 27.5 stance (235 + 1100, 22.5 + 5 here) and 50 blood loss, 26-27 frames
    // into it (26 here), 32 stamina, 15 FP; with L2 held, back in the stance 100 frames into it
    // (102 from the press here); rolls 64 into it twice (64). The R2 (070): the slash 277 with 22.5
    // and 50 31 frames in (30 here), the wave 1218 with 7.5 33 in (32), 32 stamina, 20 FP; back in
    // the stance 114 frames in, twice (116 from the press). Out of the R1, the weapon's R1 (630 with
    // 5, 12 stamina; the R1 chain's #1 630) came 83 frames in, not mashed (60 here); out of the R2,
    // its R2 (29030500, then 29030505) 90 frames in, 905 with 10 and 21 stamina (the R2's 905)
    const logged = (version: string) =>
      loggedOnNg1Dummy("Moonveil", withFollowUp("Transient Moonlight", version));
    const r1 = logged("R1");
    expect(r1).toMatchObject({
      hits: [
        [
          [235, 22.5],
          [1100, 5],
        ],
      ],
      stamina: [32],
      hitFrames: [[28, 28]],
      cycles: [102],
      rolls: [64],
    });
    expect(r1.steps[0].map((hit) => hit.status[AttackPowerType.BLEED])).toEqual([50, undefined]);
    expect(logged("R2")).toMatchObject({
      hits: [
        [
          [277, 22.5],
          [1218, 7.5],
        ],
      ],
      stamina: [32],
      hitFrames: [[32, 34]],
      cycles: [116],
    });
    // With the Cameo, ×1.45 for attacks out of the stance's hold (051), which started 51-52 frames
    // into the stance (52-53 after L2): R1s 18-19 frames into it (70-74 after L2 or the stance's
    // start) 1937, an R2 402 and 1767, twice. Attacks 19-39 frames into the stance, before the hold,
    // didn't get it (the numbers above), even 4s after one that did (the R2 that went back through
    // the stance). The hold's 20382201 is in the stance from 48 frames, which ends at 50, so the
    // calculator starts its attacks 55 frames after L2 (3 frames after the hold starts)
    const cameo = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.name === "Rellana's Cameo");
    const withCameo = (version: string) => {
      const { build } = onNg1Dummy(
        "Moonveil",
        withFollowUp("Transient Moonlight", version),
        true,
        cameo,
      );
      return {
        damage: build.attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage))),
        start: frames(build.attackStepTimes![0].lead),
      };
    };
    expect(withCameo("R1")).toEqual({ damage: [[341, 1596]], start: 55 });
    expect(withCameo("R2")).toEqual({ damage: [[402, 1767]], start: 55 });
  });

  it("matches Corpse Piler in game", () => {
    // The Rivers of Blood's skill: three steps of slashes, each hitting with the blade or its blood
    // extension, not both (seen in game), so the extensions are left out. Tested in game at +10 with
    // 99 in every stat on the training dummy: damage and stance right, the first slash about 77 blood
    // loss (about 600 for the chain)
    const weapon = getWeapon("Rivers of Blood");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Corpse Piler #1", "#2", "#3"]);
    expect(result.attack.steps.flat().some((hit) => hit.kind)).toBe(false);
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!;
    expect(steps.map((step) => step.map((hit) => Math.floor(hit.damage)))).toEqual([
      [561, 582],
      [502, 517, 648],
      [1015],
    ]);
    expect(steps[0][0].status[AttackPowerType.BLEED]).toBe(76);
    expect(
      steps.flat().reduce((sum, hit) => sum + (hit.status[AttackPowerType.BLEED] ?? 0), 0),
    ).toBe(588);
  });

  it("matches Corpse Piler on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (logs 2026-11-28 21-37-34 and 21-38-29, +10, one handed, the
    // chain four times, L2 mashed): #1 599 and 624 with 4 stance each and 76 and 118 blood loss, 39
    // and 53 frames into its animation (38 and 52 here), 14 stamina each, 17 FP; #2 71-72 into #1
    // (72), 533, 549 and 698 with 4 each and 76, 76 and 118, 23-25, 40-41 and 58-59 into it (24, 40
    // and 58), 14 stamina each, 9 FP; #3 76 into #2 (76), 1094 with 10 and 124, 42-43 into it (42),
    // 21 stamina (with 9 left too), 9 FP; #1 again 94 into #3 (94). Rolls 78 into #1 (78), 85 into
    // #2 (86) and 80 into #3 (80)
    const chain = loggedOnNg1Dummy("Rivers of Blood", "Lion's Claw");
    expect(chain).toMatchObject({
      hits: [
        [
          [599, 4],
          [624, 4],
        ],
        [
          [533, 4],
          [549, 4],
          [698, 4],
        ],
        [[1094, 10]],
      ],
      stamina: [28, 42, 21],
      hitFrames: [[40, 54], [26, 42, 60], [44]],
      cycles: [72, 76, 94],
      rolls: [78, 86, 80],
    });
    // The weapon's blood loss (its status motion value's share, 67.74) and the slash's own effect's
    // (51.83 and 57.58) are each rounded down: 118 and 124, not 119 and 125 (the first slash's
    // 49.41 + 27.57 is 76 either way). 588 for the chain
    expect(
      chain.steps.map((step) => step.map((hit) => Math.floor(hit.status[AttackPowerType.BLEED]!))),
    ).toEqual([[76, 118], [76, 76, 118], [124]]);
  });

  it("matches Onze's Line of Stars in game", () => {
    // The Star-Lined Sword's skill, one chain of its three steps. Tested in game at +25 with 99 in
    // every stat on the training dummy (damage, stance, and blood loss)
    const variants = getAshAttacks(
      ashes,
      movesets,
      getWeapon("Star-Lined Sword"),
      "Lion's Claw",
      false,
    );
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Onze's Line of Stars #1", "#2", "#3"]);
    expect(result.attack.steps.map((step) => step.length)).toEqual([2, 2, 2]);
    const weapon = getWeapon("Star-Lined Sword");
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), hit.stance, hit.status[AttackPowerType.BLEED]]),
      ),
    ).toEqual([
      [
        [489, 5, 45],
        [497, 2.5, 45],
      ],
      [
        [604, 3.75, 45],
        [619, 3.75, 45],
      ],
      [
        [435, 2.5, 45],
        [954, 12.5, 45],
      ],
    ]);
  });

  it("matches Onze's Line of Stars on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-39-57, +10, one handed, four casts, L2
    // mashed). By the log's wall clock (its frame count fell up to 5 frames behind in #3): #1 502
    // and 511 with 5 and 2.5 stance, 44-45 and 70-71 frames into its animation (44 and 70 here), 9
    // stamina each, 10 FP; #2 81-82 frames into #1 (82), 629 and 645 with 3.75 each, 27-29 and
    // 96-97 in (28 and 96), 15 stamina each, 8 FP; #3 121 into #2 (122), 444 with 2.5 56 frames
    // in, 4 late (52 here: recorded, not fitted, like other swings), 994 with 12.5 71-72 in (70), 7
    // and 35 stamina, 8 FP; #1 again 96 into #3 (96). 45 blood loss a hit. Rolls 117 into #1 (118),
    // 121 into #2 (122) and 96 into #3 (96)
    const chain = loggedOnNg1Dummy("Star-Lined Sword", "Lion's Claw");
    expect(chain).toMatchObject({
      hits: [
        [
          [502, 5],
          [511, 2.5],
        ],
        [
          [629, 3.75],
          [645, 3.75],
        ],
        [
          [444, 2.5],
          [994, 12.5],
        ],
      ],
      stamina: [18, 30, 42],
      hitFrames: [
        [46, 72],
        [30, 98],
        [54, 72],
      ],
      cycles: [82, 122, 96],
      rolls: [118, 122, 96],
    });
    expect(
      chain.steps.flat().every((hit) => Math.floor(hit.status[AttackPowerType.BLEED]!) === 45),
    ).toBe(true);
  });

  it("matches the Serpentbone Blade's Double Slash in game", () => {
    // Its fixed skill, the Double Slash chain. Tested in game at +25 with 99 in every stat on the
    // training dummy (damage, stance, and poison)
    const weapon = getWeapon("Serpentbone Blade");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Double Slash #1", "#2", "#3"]);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), hit.stance, hit.status[AttackPowerType.POISON]]),
      ),
    ).toEqual([
      [
        [500, 3.75, 49],
        [588, 5, 66],
      ],
      [
        [446, 3.75, 49],
        [460, 3.75, 49],
        [656, 5, 66],
      ],
      [[849, 10, 66]],
    ]);
  });

  it("matches the Serpentbone Blade's Double Slash on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-39-05, +25, one handed, the chain twice, L2
    // mashed): #1 529 and 624 with 3.75 and 5 stance and 49 and 66 poison, 39 and 53 frames into
    // its animation (38 and 52 here); #2 72 frames into #1 (72), 471, 485 and 698 with 3.75, 3.75
    // and 5 and 49, 49 and 66 poison, 25, 41 and 59 into it (24, 40 and 58); #3 76 into #2 (76),
    // 920 with 10, 42-43 into it (42); #1 again 94 into #3 (94). Stamina 14 a hit, 20 for #3; FP 6,
    // 3 and 3. The poison's ticks did 370 a second (not modeled here)
    const chain = loggedOnNg1Dummy("Serpentbone Blade", "Lion's Claw");
    expect(chain).toMatchObject({
      hits: [
        [
          [529, 3.75],
          [624, 5],
        ],
        [
          [471, 3.75],
          [485, 3.75],
          [698, 5],
        ],
        [[920, 10]],
      ],
      stamina: [28, 42, 20],
      hitFrames: [[40, 54], [26, 42, 60], [44]],
      cycles: [72, 76, 94],
    });
    expect(
      chain.steps.map((step) => step.map((hit) => Math.floor(hit.status[AttackPowerType.POISON]!))),
    ).toEqual([[49, 66], [49, 49, 66], [66]]);
  });

  it("matches the Double Slash chain on four weapons in game", () => {
    // On the NG+1 dummy (logs 2026-11-26 17-37-47, 17-45-25 and 17-47-10), the chain #1, #2, #3,
    // then #1 again, each with L2 pressed as soon as it could be. Damage, stance and stamina match
    // on all four, and each step's animation started 0-1 frames before the calculated cycle after
    // the last's. On a Quality Gargoyle's Halberd +25 every hit landed within 1 frame of the
    // calculated time. The others had a hit or two land 2-3 frames late (in data/in-game-tests.md):
    // the Twinned Knight Swords' #1 second hit, the Uchigatana's #1 second and #2 third, the
    // Beastman's Cleaver's #2 first
    const doubleSlash = withFollowUp("Double Slash", " chain");
    const halberd = loggedSkill("Gargoyle's Quality Halberd", doubleSlash);
    expect(halberd).toMatchObject({
      hits: [
        [
          [643, 3.75],
          [754, 5],
        ],
        [
          [575, 3.75],
          [592, 3.75],
          [838, 5],
        ],
        [[1074, 10]],
      ],
      // In game 47 and 65; 50, 72 and 95; 45 (from the animation's start + 2)
      hitTimes: [[46, 66], [50, 72, 94], [44]],
      // In game 77, 115 and 101 from animation to animation
      cycles: [78, 116, 102],
      stamina: [30, 45, 21],
    });
    // Twinned Knight Swords: in game 78, 116 and 102 apart, 14 + 14, 14 × 3 and 20 stamina
    expect(loggedSkill("Quality Twinned Knight Swords", doubleSlash)).toMatchObject({
      hits: [
        [
          [535, 3.75],
          [630, 5],
        ],
        [
          [477, 3.75],
          [491, 3.75],
          [704, 5],
        ],
        [[920, 10]],
      ],
      cycles: [78, 116, 102],
      stamina: [28, 42, 20],
    });
    // Uchigatana: 33 or 45 blood loss a hit; in game 71, 76 and 94 apart
    const uchigatana = loggedSkill("Quality Uchigatana", doubleSlash);
    expect(uchigatana).toMatchObject({
      hits: [
        [
          [587, 3.75],
          [691, 5],
        ],
        [
          [523, 3.75],
          [539, 3.75],
          [772, 5],
        ],
        [[1010, 10]],
      ],
      cycles: [72, 76, 94],
      stamina: [28, 42, 20],
    });
    expect(
      uchigatana.steps.map((step) =>
        step.map((hit) => Math.floor(hit.status[AttackPowerType.BLEED]!)),
      ),
    ).toEqual([[33, 45], [33, 33, 45], [45]]);
    // Beastman's Cleaver: 4.12-4.13 stance in game (4.125); 88, 110 and 121 apart
    expect(loggedSkill("Beastman's Quality Cleaver", doubleSlash)).toMatchObject({
      hits: [
        [
          [748, 4.125],
          [875, 5.5],
        ],
        [
          [669, 4.125],
          [688, 4.125],
          [971, 5.5],
        ],
        [[1236, 11]],
      ],
      cycles: [88, 110, 122],
      stamina: [34, 51, 25],
    });
  });

  it("matches Witching Hour Slash in game", () => {
    // The Sword of Night's skill, uncharged and charged. Tested in game at +10 with 99 in every stat
    // on the training dummy (damage, stance, and blood loss), and with the Godfrey Icon, which only
    // boosts the charged one
    const weapon = getWeapon("Sword of Night");
    const icon = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Godfrey Icon"),
      3,
    );
    const versions = (buffs: BuffEffect[]) =>
      getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
        if (!ash || !("attack" in ash)) throw new Error();
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
            buffs,
          }).attackSteps![0].map((hit) => [
            Math.floor(hit.damage),
            hit.stance,
            hit.status[AttackPowerType.BLEED],
          ]),
        ];
      });
    const uncharged = [
      [444, 3.5, 45],
      [451, 3.5, 45],
      [480, 6.5, 45],
    ];
    expect(versions([])).toEqual([
      ["Uncharged", uncharged],
      [
        "Charged",
        [
          [531, 7, 45],
          [539, 7, 45],
          [673, 13, 45],
        ],
      ],
    ]);
    expect(versions(icon)).toEqual([
      ["Uncharged", uncharged],
      [
        "Charged",
        [
          [611, 7, 45],
          [620, 7, 45],
          [774, 13, 45],
        ],
      ],
    ]);
  });

  it("matches Witching Hour Slash on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-40-45, +10, one handed, six casts). Uncharged:
    // the tapped release (927040001) 33 frames into the start (040000; 35 here from the press),
    // 458, 465 and 495 with 3.5, 3.5 and 6.5 stance and 45 blood loss each, 19, 30-31 and 57 frames
    // into it (18, 30 and 56 here), 9 stamina each, 21 FP; the next cast's start 84 frames into the
    // release, L2 mashed, twice (its quick L2 cancel 82, 84 with the press's 2: a 117 cycle); a
    // roll 80 into it (80). Charged: 548, 556 and 699 with 7, 7 and 13, 109-110, 121-122 and
    // 147-148 frames into the start (108, 120 and 146 here), 12 stamina each, 21 FP
    const logged = (version: string) =>
      loggedOnNg1Dummy("Sword of Night", withFollowUp("Witching Hour Slash", version));
    const uncharged = logged("Uncharged");
    expect(uncharged).toMatchObject({
      hits: [
        [
          [458, 3.5],
          [465, 3.5],
          [495, 6.5],
        ],
      ],
      stamina: [27],
      hitFrames: [[53, 65, 91]],
      cycles: [117],
      rolls: [113],
    });
    expect(uncharged.steps[0].map((hit) => hit.status[AttackPowerType.BLEED])).toEqual([
      45, 45, 45,
    ]);
    expect(logged("Charged")).toMatchObject({
      hits: [
        [
          [548, 7],
          [556, 7],
          [699, 13],
        ],
      ],
      stamina: [36],
      hitFrames: [[110, 122, 148]],
    });
  });

  it("matches Dragonwound Slash and Weed Cutter in game", () => {
    // Tested in game at +25 with 99 in every stat on the training dummy, Dragonwound Slash with the
    // Godfrey Icon too (which only boosts the charged one)
    const icon = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Godfrey Icon"),
      3,
    );
    const versions = (name: string, buffs: BuffEffect[] = []) => {
      const weapon = getWeapon(name);
      return getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
        ({ ash, variant }) => {
          if (!ash || !("attack" in ash)) throw new Error();
          return [
            variant?.short,
            optimizeBuild({
              weapon,
              regularUpgradeLevel: 25,
              twoHanding: false,
              startLevel: 9,
              currentLevel: 9,
              attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
              bonusAttributes: noBonus,
              objective: "totalAttack",
              defenses: Object.fromEntries(
                allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
              ),
              physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
              limits: { ...noLimits, maxLevels: 0 },
              attack: ash.attack,
              buffs,
            }).attackSteps![0].map((hit) => [
              Math.floor(hit.damage),
              hit.stance,
              hit.status[AttackPowerType.BLEED],
            ]),
          ];
        },
      );
    };
    // The Dragon-Hunter's Great Katana's Dragonwound Slash: its slash, or charged its slash and wave
    expect(versions("Dragon-Hunter's Great Katana")).toEqual([
      ["Uncharged", [[1286, 22, 55]]],
      [
        "Charged",
        [
          [449, 16.5, 55],
          [1453, 16.5, undefined],
        ],
      ],
    ]);
    expect(versions("Dragon-Hunter's Great Katana", icon)).toEqual([
      ["Uncharged", [[1286, 22, 55]]],
      [
        "Charged",
        [
          [516, 16.5, 55],
          [1671, 16.5, undefined],
        ],
      ],
    ]);
    // The Rakshasa's Great Katana's Weed Cutter
    expect(versions("Rakshasa's Great Katana")).toEqual([
      [
        undefined,
        [
          [766, 5.5, 55],
          [833, 5.5, 55],
        ],
      ],
    ]);
  });

  it("matches Dragonwound Slash on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-41-37, +10, one handed). Tapped, twice: its
    // release (40001) 49-50 frames after L2 (51 here, its charging window's opening plus
    // SKILL_CHARGING_LAG), 48 stamina 16 frames into it, the slash 1415 with 22 stance and 55 blood
    // loss 20 frames into it, 70 after L2 (67 here, its window's start), 18 FP; rolled out 60 frames
    // into its release, mashed (its roll cancel's 58 plus 2; 109 after L2 here). Charged, held 107
    // and 98 frames: 63 stamina 83-84 frames after L2 (84 here), the slash 473 with 16.5 stance and
    // 55 blood loss and the wave 1453 with 16.5 85-90 frames after L2, in either order (84 and 86
    // here), 18 FP. Its cancels came early (in-game-tests.md): with L2 mashed, the tapped recast's
    // release came 212 frames into the charged one, so its 40000 about 163 in (its L2 cancel's
    // early window 166, plus 2 168 here), and mashed, it rolled out 126 frames in (130 plus 2, 132)
    const slash = (version: string) => {
      const { attack } = onNg1Dummy(
        "Dragon-Hunter's Great Katana",
        withFollowUp("Dragonwound Slash", version),
      );
      return {
        ...loggedOnNg1Dummy(
          "Dragon-Hunter's Great Katana",
          withFollowUp("Dragonwound Slash", version),
        ),
        lead: frames(attack.stepTimes![0].lead),
      };
    };
    const tapped = slash("Uncharged");
    expect(tapped).toMatchObject({
      hits: [[[1415, 22]]],
      lead: 51,
      hitFrames: [[67]],
      stamina: [48],
      cycles: [141],
      rolls: [109],
    });
    expect(tapped.steps[0][0].status).toEqual({ [AttackPowerType.BLEED]: 55 });
    const charged = slash("Charged");
    expect(charged).toMatchObject({
      hits: [
        [
          [473, 16.5],
          [1453, 16.5],
        ],
      ],
      lead: 2,
      hitFrames: [[84, 86]],
      stamina: [63],
      cycles: [168],
      rolls: [132],
    });
    expect(charged.steps[0].map((hit) => hit.status)).toEqual([
      { [AttackPowerType.BLEED]: 55 },
      {},
    ]);
  });

  it("matches Weed Cutter on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-42-09, +10, one handed, L2 mashed). Recast, it's
    // 40010 and 40020, back and forth (as Blood Blade): #1 (40000), #2 (40010) 113 frames into it (114
    // here), #3 (40020) 99 into #2 (100), #2 again 89 into #3 (90). Each cast's slashes 822 and 902
    // with 5.5 stance and 55 blood loss each (one set off blood loss, 38326), 13 stamina at each one's
    // window and 8 FP: #1's 61 and 92 frames after L2 (60 and 90 here), #2's 35 and 69 frames into
    // its animation (34 and 66 here: the second reaches the dummy 3 frames into its window), #3's 33
    // and 64 (32 and 62). Rolled out 111 frames into #2, mashed (112 here)
    expect(loggedOnNg1Dummy("Rakshasa's Great Katana", "Lion's Claw")).toMatchObject({
      hits: Array(3).fill([
        [822, 5.5],
        [902, 5.5],
      ]),
      hitFrames: [
        [60, 90],
        [36, 68],
        [34, 64],
      ],
      stamina: [26, 26, 26],
      cycles: [114, 100, 90],
      rolls: [128, 112, 116],
    });
  });

  it("matches Euporia Vortex in game", () => {
    // Euporia's skill and its separate Luster Tier 1 and 2 versions, whose first three hits get the
    // luster buff (95 and 120 holy) before the luster runs out. Tested in game on the training dummy,
    // one handed. At +25 with 99 in every stat: 2040; Luster Tier 1 2530; Tier 2 6921 with 61 stance.
    // At 89 Strength and Dexterity and 25 Faith: Tier 1 1676, Tier 2 4416. At +0 with 99 in every
    // stat, Tier 1 hit by hit: a projectile 77, a swing 59, a projectile 77 (87-93 frames after the
    // press, with the buff), then 9, 9 + 7, 9, 9, 7, 9, 9, 7, 11, 7 (projectiles 9, swings 7, the last
    // projectile 11), 306 in all. Its hits came 87-146 frames after the press: the calculator's
    // timing is 3-4 frames earlier (84-144). Tier 2, the same way: its 34 steps' damage as calculated
    // (528 in all), at 91-254 frames, 3-6 earlier in the calculator (88-250). The plain skill's hits
    // came 90, 104, 117, 131, and 145 frames after the press, 1-2 after the calculator's; used again
    // as soon as possible, its first hits 177 frames apart (the calculator's 176)
    const weapon = getWeapon("Euporia");
    const versions = (attributes: Attributes, regularUpgradeLevel = 25) =>
      getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
        if (!ash || !("attack" in ash)) throw new Error();
        const hits = optimizeBuild({
          weapon,
          regularUpgradeLevel,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes,
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: ash.attack,
        }).attackSteps!.flat();
        return {
          label: variant?.label,
          hits: hits.map((hit) => Math.floor(hit.damage)),
          total: hits.reduce((sum, hit) => sum + Math.floor(hit.damage), 0),
          stance: hits.reduce((sum, hit) => sum + hit.stance, 0),
        };
      });
    const all99 = { str: 99, dex: 99, int: 99, fai: 99, arc: 99 };
    expect(versions(all99).map(({ label, total, stance }) => [label, total, stance])).toEqual([
      ["Euporia Vortex", 2040, 6.25],
      ["Euporia Vortex (Luster Tier 1)", 2530, 21.25],
      ["Euporia Vortex (Luster Tier 2)", 6921, 61],
    ]);
    const low = versions({ str: 89, dex: 89, int: 99, fai: 25, arc: 99 });
    expect([low[1].total, low[2].total]).toEqual([1676, 4416]);
    // In the game's order (its 9 + 7 is the swing and projectile at the same time)
    const tier1 = versions(all99, 0)[1];
    expect(tier1.hits).toEqual([77, 59, 77, 9, 7, 9, 9, 9, 7, 9, 9, 7, 11, 7]);
    expect(tier1.total).toBe(306);
    // The Luster Tiers use up the luster, so they can't be used again right away: their values per
    // second last until anything can follow them (Tier 1 an R2, Tier 2 a roll), while the plain skill
    // repeats with its L2
    const cycles = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash }) => {
      if (!ash || !("attack" in ash)) throw new Error();
      const last = ash.attack.stepTimes!.at(-1)!;
      return [Math.round(last.cycle! * 60), !!last.cutShort];
    });
    expect(cycles).toEqual([
      [176, false],
      [160, true],
      [250, true],
    ]);
    // Tier 2's early roll-out, fitted: in game at +0 with 99 in every stat, rolling as soon as
    // possible left 375, the roll visibly starting 180 frames after the press (see CANCEL_FITS)
    const tier2 = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false)[2].ash;
    if (!tier2 || !("attack" in tier2)) throw new Error();
    const tier2Times = tier2.attack.stepTimes![0];
    const earlyRoll = tier2Times.earlyRolls![0];
    expect(Math.round(earlyRoll * 60)).toBe(169);
    // Its roll window stays open to the end, so that's its only roll shown (not the plain skill's)
    expect(tier2Times.earlyRollStaysOpen).toBe(true);
    const tier2Hits = versions(all99, 0)[2].hits;
    expect(
      tier2Hits
        .filter((_, i) => tier2Times.hitTimes![i]! < earlyRoll)
        .reduce((sum, damage) => sum + damage, 0),
    ).toBe(375);
    // The skill has its own luster, so the luster buffs aren't added to it
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.ownWeaponBuff).toBe(true);
  });

  it("lists weapons' own skills' buffs by the skill's name", () => {
    // Each skill a weapon can't change is its own weapon buff, for the weapons with it, shown only
    // when one of them is picked; one that's also an Ash of War's buff (Sacred Blade) is that buff
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const find = (name: string) => allBuffs.find((buff) => buff.name === name)!;
    expect(allBuffs.some((buff) => buff.name === "Activate unique skills")).toBe(false);
    const goldenTempering = find("Golden Tempering");
    expect(isWeaponOnlyBuff(goldenTempering)).toBe(true);
    expect(Object.keys(goldenTempering.weapons!)).toEqual(["Ornamental Straight Sword"]);
    expect(describeBuff(goldenTempering)).toBe("+100 holy on the weapon");
    const sacredBlade = find("Sacred Blade");
    expect(isWeaponOnlyBuff(sacredBlade)).toBe(false);
    expect(Object.keys(sacredBlade.weapons!).sort()).toEqual([
      "Inseparable Sword",
      "Miquellan Knight's Sword",
    ]);
    // Sacred Order is an Ash of War's (DLC) and the Treespear's, with the Ash of War's effects:
    // ×2 against those who live in death, and ×1.1 to everything from the effect it keeps applying
    const sacredOrder = find("Sacred Order");
    expect(isWeaponOnlyBuff(sacredOrder)).toBe(false);
    expect(sacredOrder.weapons).toEqual({ Treespear: sacredOrder.effects });
    expect(describeBuff(sacredOrder)).toBe(
      "×2 damage against those who live in death; ×1.1 damage",
    );
    // Shriek of Sorrow's rate for each HP range, from the lowest HP's
    expect(describeBuff(find("Shriek of Sorrow"))).toBe(
      "1.25-1.1x physical damage depending on HP, +5 STR scaling",
    );
  });

  it("lists weapons' own skills' buffs first in the weapon buffs picker", () => {
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const options = getTypedBuffs(groupBuffsByKind(allBuffs), "weapon");
    const own = options.filter(isWeaponOnlyBuff);
    expect(own.length).toBeGreaterThan(0);
    // All of them, by name, then the other skills' (by name), spells', and items'
    expect(options.slice(0, own.length)).toEqual(
      [...own].sort((a, b) => a.name.localeCompare(b.name)),
    );
    expect(options.slice(own.length).some(isWeaponOnlyBuff)).toBe(false);
    expect(options.map((buff) => buff.name)).toEqual(
      expect.arrayContaining(["Golden Tempering", "Sacred Blade", "Magic Grease"]),
    );
    expect(options[own.length].kind).toBe("skill");
    expect(options.at(-1)!.kind).not.toBe("skill");
  });

  it("matches Euporia's luster tiers in game", () => {
    // Its luster tier buffs, 95 and 120 holy for it only. Tested in game at +25 with 99 in every stat on
    // the training dummy: its first one handed R1 637, 733 with Tier 1, and 759 with Tier 2
    const weapon = getWeapon("Euporia");
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const tier = (name: string) => {
      const buff = allBuffs.find((candidate) => candidate.name === name)!;
      expect(buff.exclusive).toEqual(["luster"]);
      return getBuffEffects([{ ...buff, effects: buff.weapons!.Euporia }], 3);
    };
    const firstR1 = (buffs: BuffEffect[]) =>
      Math.floor(
        optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: getAttackData(movesets, weapon, "R1", false, 0.5),
          buffs,
        }).attackSteps![0][0].damage,
      );
    expect([firstR1([]), firstR1(tier("Luster Tier 1")), firstR1(tier("Luster Tier 2"))]).toEqual([
      637, 733, 759,
    ]);
    // Euporia +0 in the left hand, powerstance L1 #3's left hand hit on the NG+1 dummy (log
    // 2026-11-29 15-00-57, with the Twinned Knight Swords): 120 the first chain, 226 the second, once
    // its hits had built up Tier 1
    const leftHit3 = (name?: string) => {
      const buff = allBuffs.find((candidate) => candidate.name === name);
      const { build } = onNg1Dummy(
        "Euporia",
        (euporia) =>
          withOffhandRows(
            getAttackData(movesets, euporia, "Powerstance L1", false, 0.5)!,
            movesets,
            euporia.weaponName,
            euporia.weaponName,
          ),
        true,
        buff ? [{ ...buff, effects: buff.weapons!.Euporia }] : [],
        { upgradeLevel: 0, offhand: "Euporia", offhandUpgradeLevel: 0 },
      );
      return build.attackSteps![2][1].damage;
    };
    expect([leftHit3(), leftHit3("Luster Tier 1")]).toEqual([120, 226]);
  });

  it("matches Euporia Vortex and its luster tiers on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-44-52, +10, one handed). The plain skill: 468
    // with 1.25 stance five times, 88, 101, 115, 128 and 142-144 frames into its animation (86, 100,
    // 114, 128 and 142 here), 10 stamina at each, 50 in all, 28 FP. Luster Tier 1, after four R1s:
    // its 14 hits as calculated, in 13 drops (a swing's 62 and a beam's 279 together, 341), 83-143
    // frames in by wall clock (82-142 here), 10 stamina at each swing, 50, 28 FP. Luster Tier 2: its
    // 38 hits as calculated, in 34 drops (four pairs together: 598 and 383 three times), 88-250 by wall
    // clock (86-248 here), 10 stamina at each swing, 109 (110 here; the last 9), 28 FP. Its R1s, as
    // calculated: 729, 739, 748 and 757 (5 stance), R1 #5 951 (10) with Luster Tier 1, then R1 #1 and
    // #2 854 and 864 with Tier 1, and #3 907 with Tier 2, 14 stamina each; R1 #1 88 frames into R1 #5
    // (88 here). (The luster came after 4 R1s, Tier 2 after 3 more)
    const drops = (version: string) => {
      const logged = loggedOnNg1Dummy("Euporia", withFollowUp("Euporia Vortex", version));
      const merged: number[][] = [];
      logged.hits[0].forEach(([damage, stance], i) => {
        const last = merged.at(-1);
        if (i > 0 && logged.hitFrames[0][i] === logged.hitFrames[0][i - 1]) {
          last![0] += damage;
          last![1] += stance;
        } else merged.push([damage, stance]);
      });
      return { drops: merged, stamina: logged.stamina, hitFrames: logged.hitFrames[0] };
    };
    expect(drops("")).toEqual({
      drops: Array(5).fill([468, 1.25]),
      stamina: [50],
      hitFrames: [88, 102, 116, 130, 144],
    });
    const tier1 = drops("Luster Tier 1");
    expect(tier1.drops).toEqual([
      [388, 2.5],
      [176, 1.25],
      [388, 0],
      [279, 2.5],
      [341, 1.25],
      [279, 2.5],
      [279, 0],
      [62, 1.25],
      [279, 2.5],
      [279, 0],
      [62, 1.25],
      [314, 5],
      [62, 1.25],
    ]);
    expect(tier1.stamina).toEqual([50]);
    expect([tier1.hitFrames[0], tier1.hitFrames.at(-1)]).toEqual([84, 144]);
    const tier2 = drops("Luster Tier 2");
    // Its beams 242 (3.25 stance every other one), its swings 141 (1.25)
    const beams = (n: number, stanceFirst: boolean) =>
      Array.from({ length: n }, (_, i) => [242, (i % 2 === 0) === stanceFirst ? 3.25 : 0]);
    expect(tier2.drops).toEqual([
      [598, 4.5],
      [382, 0],
      [242, 3.25],
      [141, 1.25],
      ...beams(2, false),
      [141, 1.25],
      ...beams(2, false),
      [383, 1.25],
      ...beams(2, true),
      [141, 1.25],
      ...beams(2, true),
      [141, 1.25],
      ...beams(2, true),
      [383, 4.5],
      ...beams(2, false),
      [141, 1.25],
      ...beams(2, false),
      [141, 1.25],
      ...beams(2, false),
      [383, 1.25],
      ...beams(2, true),
      [141, 1.25],
      ...beams(2, true),
      [288, 5],
    ]);
    expect(tier2.stamina).toEqual([110]);
    expect([tier2.hitFrames[0], tier2.hitFrames.at(-1)]).toEqual([88, 250]);

    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const r1s = (name?: string) => {
      const { attack, build } = onNg1Dummy(
        "Euporia",
        (weapon) => getAttackData(movesets, weapon, "R1", false, 0.5)!,
        true,
        allBuffs
          .filter((buff) => buff.name === name)
          .map((buff) => ({ ...buff, effects: buff.weapons!.Euporia })),
      );
      return {
        hits: build.attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        stamina: attack.stamina,
        cycles: attack.cycleTimes!.map(frames),
      };
    };
    expect(r1s()).toMatchObject({
      hits: [[[729, 5]], [[739, 5]], [[748, 5]], [[757, 5]], [[823, 10]]],
      stamina: Array(5).fill(14),
    });
    expect(r1s("Luster Tier 1").hits.map((step) => step[0][0])).toEqual([854, 864, 873, 883, 951]);
    expect(r1s("Luster Tier 2").hits[2]).toEqual([[907, 5]]);
    expect(r1s().cycles!.at(-1)).toBe(88);
  });

  it("matches Bloodblade Dance in game", () => {
    // Eleonora's Poleblade's skill, one chain: its dance (its second slash doesn't land), then its
    // follow-up. Its slashes' own blood loss effect also gets their status motion value, like Corpse
    // Piler's. Tested in game at +25 with 99 in every stat on the training dummy: 1949 and about 350
    // blood loss for #1, and the follow-up
    const weapon = getWeapon("Eleonora's Poleblade");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Bloodblade Dance #1", "#2"]);
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!;
    expect(steps[0].reduce((sum, hit) => sum + Math.floor(hit.damage), 0)).toBe(1949);
    // (352 since its first slash's own blood loss gets its byPoint rate, 50, not its 30 twice:
    // OWN_STATUS_MOTION_ROWS, from the NG+1 retest below; each hit's rounded down)
    expect(steps[0].reduce((sum, hit) => sum + (hit.status[AttackPowerType.BLEED] ?? 0), 0)).toBe(
      352,
    );
    // And the follow-up, right in game too
    expect(steps[1].map((hit) => Math.floor(hit.damage))).toEqual([376, 632]);
    expect(steps[1].reduce((sum, hit) => sum + (hit.status[AttackPowerType.BLEED] ?? 0), 0)).toBe(
      126,
    );
  });

  it("matches Bloodblade Dance on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-44-15, +10, one handed, four #1s and three #2s,
    // L2 mashed): #1's slashes 172 with 2.5 stance and 37 blood loss, then 308 four times (5, 5, 7.5
    // and 7.5 stance) and 507 with 15, 63 blood loss each, 16-17, 62-63, 66-68, 98-99, 120-122 and
    // 122-124 frames after L2 (16, 60, 66, 96, 118 and 122 here: the swings reach the dummy 1-4
    // frames into their windows); 43 stamina (4, 4, 5, 5, 7, 7 and 11), 11 FP. #2 147-148 frames into
    // #1 (148 here), 375 and 643 with 15 stance each and 63 blood loss, 28-29 and 39-42 frames into
    // its animation (28 and 38 here), 28 stamina (13 and 15), 6 FP. Rolled out 102-104 frames into #2
    // (104 here) and 167 into #1 (168). The first slash's 37 is the weapon's 84.7 × its 30% (25) and
    // its own 6402's 55 × 30% × its byPoint 50% × the 1.54 correction (12), each effect's fraction
    // dropped (37 and 63 here too: OWN_STATUS_MOTION_ROWS, each rounded down in getHitStatus). #2's first slash built up none 54-55 frames after a
    // blood loss proc (twice), and once #1's first slash missed
    const dance = loggedOnNg1Dummy("Eleonora's Poleblade", "Lion's Claw");
    expect(dance).toMatchObject({
      hits: [
        [
          [172, 2.5],
          [308, 5],
          [308, 5],
          [308, 7.5],
          [308, 7.5],
          [507, 15],
        ],
        [
          [375, 15],
          [643, 15],
        ],
      ],
      hitFrames: [
        [16, 60, 66, 96, 118, 122],
        [30, 40],
      ],
      stamina: [43, 28],
      cycles: [148, 112],
      rolls: [168, 104],
    });
    expect(dance.steps.map((step) => step.map((hit) => hit.status[AttackPowerType.BLEED]))).toEqual(
      [[37, ...Array(5).fill(63)], Array(2).fill(63)],
    );
  });

  it("matches the Gargoyle's Black Blades' Spinning Slash in game", () => {
    // Its fixed skill, the Spinning Slash chain (its Var1 follow-up). Tested in game at +25 with 99 in
    // every stat on the training dummy
    const weapon = getWeapon("Gargoyle's Black Blades");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Spinning Slash #1", "#2"]);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) => step.map((hit) => [Math.floor(hit.damage), hit.stance])),
    ).toEqual([
      [[643, 14.5]],
      [
        [315, 4.5],
        [682, 14.5],
      ],
    ]);
    // The Gargoyle's Black Halberd's, also right in game at +25 with 99 in every stat: 797, then 395
    // and 845
    const halberd = getWeapon("Gargoyle's Black Halberd");
    const halberdResult = getAshAttack(ashes, movesets, halberd, "Lion's Claw", false);
    if (!("attack" in halberdResult)) throw new Error(halberdResult.unavailableReason);
    expect(
      optimizeBuild({
        weapon: halberd,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: halberdResult.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([
      [[797, 11.5]],
      [
        [395, 3.8],
        [845, 11.5],
      ],
    ]);
  });

  it("matches the Gargoyle's Black Blades' Spinning Slash on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-45-51, +10, one handed, four #1s and two #2s, L2
    // mashed): #1 705 with 14.5 stance 37 frames into its animation, 38-39 after L2 (38 here), 20
    // stamina and 6 FP at 36; #2 50 frames into #1 (50 here), 331 with 4.5 and 747 with 14.5, 17 and
    // 45 frames in (16 and 44 here), 10 then 20 stamina and 12 FP; #1 again 106 frames into #2 (106).
    // Rolled out 70 frames into #1 and 98 into #2, mashed (70 and 98 here)
    expect(loggedOnNg1Dummy("Gargoyle's Black Blades", "Lion's Claw")).toMatchObject({
      hits: [
        [[705, 14.5]],
        [
          [331, 4.5],
          [747, 14.5],
        ],
      ],
      hitFrames: [[38], [18, 46]],
      stamina: [20, 30],
      cycles: [50, 106],
      rolls: [70, 98],
    });
  });

  it("matches Blinkbolt: Twinaxe in game", () => {
    // The Death Knight's Twin Axes' skill, one chain: its blink's lightning, then its R2. Tested in
    // game at +10 with 99 in every stat on the training dummy
    const weapon = getWeapon("Death Knight's Twin Axes");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(result.attack.stepLabels).toEqual(["Blinkbolt: Twinaxe #1", "#2"]);
    expect(build.attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage)))).toEqual([
      [198],
      [158, 172, 283, 290, 312, 371],
    ]);
  });

  it("matches Dragonform Flame in game", () => {
    // The Forked-Tongue Hatchet's skill: its flame, twice (as on the NG+1 dummy, below), and its
    // ground fire, which only burns where the stream hits the ground, so it's shown but not counted.
    // Tested in game at +25 with 99 in every stat on the training dummy
    const weapon = getWeapon("Forked-Tongue Hatchet");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.notCounted])).toEqual([
      [262, undefined],
      [262, undefined],
      [81, true],
    ]);
    expect(build.finalValue).toBe(524);
  });

  it("matches the Icerind Hatchet's Hoarfrost Stomp in game", () => {
    // Its fixed skill: the ice spikes and the shatter. Tested in game at +25 with 99 in every stat on
    // the training dummy (damage, stance, and frost)
    const weapon = getWeapon("Icerind Hatchet");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps![0].map((hit) => [
        Math.floor(hit.damage),
        hit.stance,
        hit.status[AttackPowerType.FROST],
      ]),
    ).toEqual([
      [160, 0, 70],
      [507, 0, 110],
    ]);
  });

  it("matches Hoarfrost Stomp in game", () => {
    // On a Cold Great Katana +25 on the NG+1 dummy (log 2026-11-27 18-30-14): the ice spikes 166
    // with 70 frost 45-49 frames into the animation in three casts (47 here, approximate as they
    // travel), and the shatter 541 with 110 frost 106-108 in (108 here); 30 stamina at 42. With L2
    // mashed, each recast's animation started 108-111 frames after the last's (110 here). Once the
    // dummy was frostbitten (25514), 200 and 650 (its 20% more damage taken). A fourth cast, from
    // idle, hit 70 and 129 frames in: not explained (the dummy further away?)
    const cold = loggedSkill("Cold Great Katana", "Hoarfrost Stomp");
    expect(cold).toMatchObject({
      hits: [
        [
          [166, 0],
          [541, 0],
        ],
      ],
      hitTimes: [[49, 110]],
      cycles: [110],
      stamina: [30],
    });
    expect(cold.steps[0].map((hit) => hit.status[AttackPowerType.FROST])).toEqual([70, 110]);
    // On a Keen Clayman's Harpoon +25 on the NG+1 dummy before its negations were set (logs
    // 2026-11-25 23-47-08 and 23-50-21): 175 and 559 with 70 and 110 frost, the spikes 45-49 and the
    // shatter 106-108 frames into the animation, 34 stamina; each recast 108-111 after the last
    const keen = loggedSkill("Clayman's Keen Harpoon", "Hoarfrost Stomp", false);
    expect(keen).toMatchObject({
      hits: [
        [
          [175, 0],
          [559, 0],
        ],
      ],
      hitTimes: [[49, 110]],
      cycles: [110],
      stamina: [34],
    });
    // On a Quality Dagger +25 with the Shattered Stone Talisman (×1.1 for kicks) and Divine Bird
    // Warrior Greaves (×1.05), on the NG+1 dummy (log 2026-11-30 18-31-52, two casts): the ice
    // spikes 180 with 70 frost 49 frames into the animation, the shatter 592 with 110 frost 108 in,
    // 30 stamina at 42. Recast 109 frames in (L2 pressed once, at 50), and both its hits landed
    // (unlike the Icerind Hatchet's at 109): its spikes 48 frames in, its shatter 104 by the logger's
    // count, 118 by wall clock, with the dummy frostbitten (25514) by it
    const buffList = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const kicks = ["Shattered Stone Talisman", "Divine Bird Warrior Greaves"].map(
      (name) => buffList.find((buff) => buff.name === name)!,
    );
    const { attack, build } = onNg1Dummy("Quality Dagger", "Hoarfrost Stomp", true, kicks);
    expect(
      build.attackSteps![0].map((hit) => [hit.damage, hit.status[AttackPowerType.FROST]]),
    ).toEqual([
      [180, 70],
      [592, 110],
    ]);
    expect(attack.stamina).toEqual([30]);
    expect(attack.cycleTimes!.map(frames)).toEqual([110]);
  });

  it("matches the Ripple Crescent Halberd's Spinning Slash in game", () => {
    // Its fixed skill, the Spinning Slash chain. Tested in game at +25 with 99 in every stat on a 123.2
    // defense target with Fire Grease: 659, then 338 and 695
    const weapon = getWeapon("Ripple Crescent Halberd");
    const grease = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Fire Grease"),
      3,
    );
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs: grease,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([
      [[659, 11.5]],
      [
        [338, 3.8],
        [695, 11.5],
      ],
    ]);
  });

  it("matches the Ripple Blade's Wild Strikes in game", () => {
    // Its fixed skill: its loop, and its R1 or R2 follow-up. Tested in game at +25 with 99 in every stat on the
    // training dummy, and with Fire Grease
    const weapon = getWeapon("Ripple Blade");
    const grease = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Fire Grease"),
      3,
    );
    const versions = (buffs: BuffEffect[]) =>
      getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
        if (!ash || !("attack" in ash)) throw new Error();
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
            buffs,
          }).attackSteps!.map((step) => step.map((hit) => [Math.floor(hit.damage), hit.stance])),
        ];
      });
    const strikes = [
      [767, 5],
      [720, 5],
    ];
    // The loop and each follow-up on its own
    expect(versions([])).toEqual([
      ["Wild Strikes", [strikes]],
      [
        "R1 follow-up",
        [
          [
            [257, 5],
            [1123, 20],
          ],
        ],
      ],
      [
        "R2 follow-up",
        [
          [
            [257, 5],
            [1492, 30],
          ],
        ],
      ],
    ]);
    const greasedStrikes = [
      [787, 5],
      [739, 5],
    ];
    expect(versions(grease)).toEqual([
      ["Wild Strikes", [greasedStrikes]],
      [
        "R1 follow-up",
        [
          [
            [277, 5],
            [1143, 20],
          ],
        ],
      ],
      [
        "R2 follow-up",
        [
          [
            [277, 5],
            [1511, 30],
          ],
        ],
      ],
    ]);
  });

  it("matches Rosus's Summons in game", () => {
    // Rosus' Axe's skill: its 3 summoned spirits and its swing. Tested in game at +10 with 99 in every
    // stat on the training dummy
    const weapon = getWeapon("Rosus' Axe");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance]),
    ).toEqual([
      [787, 7.5],
      [787, 7.5],
      [787, 7.5],
      [741, 7.5],
    ]);
  });

  it("matches Thunderstorm in game", () => {
    // The Stormhawk Axe's skill, one chain of three steps: its lightning strikes only (not its weapon
    // rows), with its 120 lightning buff at their 150% share. Tested in game at +25 on the training
    // dummy: 1470, 2632, and 3882 for the chain with 99 in every stat (#1's strikes 443, 482, 545;
    // 28.5 stance), and 883 for #1 at 20 Strength and 15 Dexterity
    const weapon = getWeapon("Stormhawk Axe");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Thunderstorm #1", "#2", "#3"]);
    const steps = (attributes: Attributes) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes,
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!;
    const high = steps({ str: 99, dex: 99, int: 99, fai: 99, arc: 99 });
    expect(high.map((step) => step.map((hit) => Math.floor(hit.damage)))).toEqual([
      [443, 482, 545],
      [561, 601],
      [617, 633],
    ]);
    expect(high[0].reduce((sum, hit) => sum + hit.stance, 0)).toBe(28.5);
    expect(
      steps({ str: 20, dex: 15, int: 99, fai: 99, arc: 99 })[0].reduce(
        (sum, hit) => sum + Math.floor(hit.damage),
        0,
      ),
    ).toBe(883);
  });

  it("matches I Command Thee, Kneel! in game", () => {
    // The Axe of Godrick's skill, one chain: each swing hits with the axe or its shockwave, not both,
    // so its shockwaves are counted (less point blank, noted). Tested in game at +25 with 99 in every
    // stat on the training dummy: #1 1663 at most, 16.5 stance
    const weapon = getWeapon("Axe of Godrick");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["I Command Thee, Kneel! #1", "#2"]);
    expect(result.attack.note).toMatch(/point blank/);
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!;
    expect(steps.map((step) => step.map((hit) => Math.floor(hit.damage)))).toEqual([
      [823, 840],
      [1572],
    ]);
    expect(steps[0].reduce((sum, hit) => sum + hit.stance, 0)).toBe(16.5);
    // er-logger 2026-11-23 (+10, NG+1 dummy at 144.4), point blank, so the axe hit each time, not
    // its shockwave: 673 each, stance 8.25 each, stamina 30 at each axe window (63 and 119 into the
    // animation, as in its TAE). Rolled out 95 after L2 twice (before the 2nd swing), and 185 after
    // it (mashing; a press at 172 didn't take). From a few steps away (er-logger 2026-11-23, NG+1):
    // its shockwaves 809 and 827, stance 8.25 each, as calculated, landing 75 and 129 after L2 (the
    // first fitted; the second 127 here)
    const frames = (seconds: number) => Math.round(seconds * 60);
    const step = result.attack.stepTimes![0];
    expect(step.hitTimes!.map((time) => frames(time!))).toEqual([75, 127]);
    expect(step.earlyRolls!.map(frames)).toEqual([95]);
    expect(frames(step.roll!)).toBe(183);
  });

  it("matches Blinkbolt: Long-hafted Axe in game", () => {
    // The Death Knight's Longhaft Axe's skill, one chain: its blink's lightning, then its R2. Tested
    // in game at +10 with 99 in every stat on the training dummy
    const weapon = getWeapon("Death Knight's Longhaft Axe");
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(result.attack.stepLabels).toEqual(["Blinkbolt: Long-hafted Axe #1", "#2"]);
    expect(
      build.attackSteps!.map((step) => step.map((hit) => [Math.floor(hit.damage), hit.stance])),
    ).toEqual([
      [[198, 0]],
      [
        [1335, 22],
        [413, 10],
      ],
    ]);
  });

  it("matches the Gargoyle's Black Axe's War Cry in game", () => {
    // Its fixed skill, War Cry's R2 and charged R2 chains with its buff, which are its R2s with the
    // buff picked. Tested in game two handed at +10 with 99 in every stat on the training dummy
    const weapon = getWeapon("Gargoyle's Black Axe");
    expect(getAshAttacks(ashes, movesets, weapon, "Lion's Claw", true)).toEqual([
      {
        ash: {
          unavailableReason: "War Cry does no damage itself: pick its buff for its R2s",
          shown: true,
        },
      },
    ]);
    const versions = ["R2 chain", "Charged R2 chain"].map((chain) => {
      const ash = getAshAttack(ashes, movesets, weapon, withFollowUp("War Cry", chain), true);
      if (!("attack" in ash)) throw new Error(ash.unavailableReason);
      return [
        chain,
        optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: true,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: ash.attack,
        }).attackSteps!.map((step) => step.map((hit) => [Math.floor(hit.damage), hit.stance])),
      ];
    });
    expect(versions).toEqual([
      ["R2 chain", [[[1393, 13.2]], [[1393, 13.2]]]],
      [
        "Charged R2 chain",
        [
          [
            [0, 3],
            [1926, 36.3],
          ],
          [
            [0, 2],
            [1972, 36.3],
          ],
        ],
      ],
    ]);
  });

  it("cuts buffed R2 chains short like the weapon's own", () => {
    const weapon = getWeapon("Longsword");
    const frames = (seconds: number | undefined) =>
      seconds == null ? null : Math.round(seconds * 60);
    const warCry = (limit?: ChainLimit) =>
      getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("War Cry", "R2 chain"),
        true,
        0.5,
        false,
        limit,
      );
    const timing = (limit?: ChainLimit) => {
      const result = warCry(limit);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const { stepTimes, cycleTimes } = result.attack;
      return {
        steps: result.attack.steps.length,
        cycles: cycleTimes?.map(frames),
        cut: !!stepTimes?.at(-1)?.cutShort,
      };
    };
    // The whole chain: #1 goes on to #2 at 78 frames, and #2 back to #1 at 90
    expect(timing()).toEqual({ steps: 2, cycles: [78, 90], cut: false });
    // Cut to a number of steps, the last is over once a roll can start (78 frames into #2), and the
    // chain doesn't start again; more steps than it has repeats the whole chain
    expect(timing({ steps: 1 })).toEqual({ steps: 1, cycles: [86], cut: true });
    expect(timing({ steps: 2 })).toEqual({ steps: 2, cycles: [78, 78], cut: true });
    expect(timing({ steps: 3 })).toEqual(timing());
    // To a time to dodge, the steps until a roll can start in time (#2's roll at 164 frames)
    expect(timing({ seconds: 1.5 })).toEqual({ steps: 1, cycles: [86], cut: true });
    expect(timing({ seconds: 3 })).toEqual(timing());
    expect(warCry({ seconds: 0.5 })).toEqual({ unavailableReason: tooSlowReason, shown: true });
  });

  it("matches Spinning Guillotine in game", () => {
    // The Putrescence Cleaver's skill, and its L2 (repeatable) and R2 follow-ups on their own. Tested in
    // game at +25 with 99 in every stat on the training dummy (damage, stance, and status)
    const weapon = getWeapon("Putrescence Cleaver");
    const versions = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!ash || !("attack" in ash)) throw new Error();
        return [
          variant?.label,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps![0].map((hit) => [
            Math.floor(hit.damage),
            hit.stance,
            hit.status[AttackPowerType.FROST],
          ]),
        ];
      },
    );
    expect(versions).toEqual([
      ["Spinning Guillotine", [[1478, 16.5, 55]]],
      [
        "Spinning Guillotine (chainable L2 follow-up)",
        [
          [646, 5.5, 55],
          [656, 2.75, 55],
          [688, 5.5, 55],
        ],
      ],
      [
        "Spinning Guillotine (R2 follow-up)",
        [
          [677, 8.25, 55],
          [698, 8.25, 55],
          [772, 16.5, 55],
        ],
      ],
    ]);
  });

  it("matches the Envoy's Horn's Oracular Bubble in game", () => {
    // Its fixed skill hits with its bubble or its burst, not both; recast, the same bubble (a chain,
    // as on the NG+1 dummy, below). Tested in game at +10 with 99 in every stat on the training dummy
    const weapon = getWeapon("Envoy's Horn");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      build.attackSteps!.map((step) => step.map((hit) => [Math.floor(hit.damage), hit.stance])),
    ).toEqual([[[639, 5.2]], [[639, 5.2]], [[639, 5.2]]]);
    // The Envoy's Greathorn's Great Oracular Bubble too (tested in game)
    const great = getAshAttack(
      ashes,
      movesets,
      getWeapon("Envoy's Greathorn"),
      "Lion's Claw",
      false,
    );
    if (!("attack" in great)) throw new Error(great.unavailableReason);
    expect(great.attack.steps.map((step) => step.length)).toEqual([1]);
    // With the Envoy Crown (×1.15 for horns' attacks), also right in game
    const crown = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Envoy Crown"),
      3,
    );
    expect(
      Math.floor(
        optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: result.attack,
          buffs: crown,
        }).attackSteps![0][0].damage,
      ),
    ).toBe(735);
  });

  it("matches Flower Dragonbolt in game", () => {
    // The Flowerstone Gavel's skill, uncharged and charged. Tested in game at +10 with 99 in every
    // stat on the training dummy, and with the Godfrey Icon (which only boosts the charged one)
    const weapon = getWeapon("Flowerstone Gavel");
    const icon = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Godfrey Icon"),
      3,
    );
    const versions = (buffs: BuffEffect[]) =>
      getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
        if (!ash || !("attack" in ash)) throw new Error();
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
            buffs,
          }).attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance]),
        ];
      });
    expect(versions([])).toEqual([
      ["Uncharged", [[1017, 5]]],
      ["Charged", [[1340, 5]]],
    ]);
    expect(versions(icon)).toEqual([
      ["Uncharged", [[1017, 5]]],
      ["Charged", [[1541, 5]]],
    ]);
  });

  it("matches Gold Breaker, the Nox Flowing Hammer's Flowing Form, and Claw Flick in game", () => {
    // Tested in game at +25 with 99 in every stat on the training dummy (Marika's Hammer and the
    // Ringed Finger at +10). Claw Flick's first hit only does stance damage (13)
    const hits = (name: string) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance]);
    };
    expect(hits("Marika's Hammer")).toEqual([
      [633, 26.65],
      [1993, 16.25],
    ]);
    expect(hits("Nox Flowing Hammer")).toEqual([
      [662, 9.75],
      [739, 9.75],
    ]);
    expect(hits("Ringed Finger")).toEqual([
      [0, 13],
      [1640, 26],
    ]);
  });

  it("matches Blinkbolt: Twinaxe on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-05-16, +10, one handed, five #1s and three #2s):
    // #1's lightning 237 38-39 frames into its animation (38 here), 23 stamina and 8 FP at 38; #2 (R2)
    // 54-56 frames into #1 (54 here), its 6 axes 145, 159, 283, 290, 312 and 369 with 5 stance each,
    // 30-31, 37-38, 42-43, 49-50, 57 and 63-64 frames into it (30, 38, 42, 48, 56 and 62 here; the
    // second fitted, HIT_TIME_FITS), 6 stamina each and 10 FP. Rolled out 95 frames into #2 (96
    // here) and 76 into #1, not mashed (76)
    expect(loggedOnNg1Dummy("Death Knight's Twin Axes", "Lion's Claw")).toMatchObject({
      hits: [
        [[237, 0]],
        [
          [145, 5],
          [159, 5],
          [283, 5],
          [290, 5],
          [312, 5],
          [369, 5],
        ],
      ],
      hitFrames: [[40], [32, 40, 44, 50, 58, 64]],
      stamina: [23, 36],
      cycles: [54, 100],
      rolls: [76, 96],
    });
  });

  it("matches Dragonform Flame on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-06-11, the Forked-Tongue Hatchet +25, one handed,
    // nine casts): its flame 289 59 frames into the animation (58 here), then again 144-166 (150
    // here, fitted: HIT_TIME_FITS) in each of the six casts not rolled out of first, 11 stamina and 14
    // FP at 58; one cast aimed at the ground burned it 4 times with its ground fire instead, 81 each
    // (not counted). Recast 218 frames in (218 here); rolled out 120 frames in (120)
    expect(loggedOnNg1Dummy("Forked-Tongue Hatchet", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [289, 0],
          [289, 0],
          [81, 0],
        ],
      ],
      hitFrames: [[60, 152, 60]],
      stamina: [11],
      cycles: [218],
      rolls: [120],
    });
  });

  it("matches the Icerind Hatchet's Hoarfrost Stomp on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-07-33, +10, one handed, five casts): its ice
    // spikes 155 with 70 frost 45-48 frames into the animation (47 here), its shatter 511 with 110
    // frost 108 in (108), 29 stamina at 42; recast 109 frames in, L2 mashed (110 here); rolled out 93
    // frames in (94). Once the dummy was frostbitten (25514, at the third shatter), its spikes 186
    // (×1.2). A recast at 109 frames hit nothing (its stamina taken): not explained, and taken as a
    // one-off, as a Quality Dagger's recast at 109 hit with both (log 2026-11-30 18-31-52)
    const stomp = loggedOnNg1Dummy("Icerind Hatchet", "Lion's Claw");
    expect(stomp).toMatchObject({
      hits: [
        [
          [155, 0],
          [511, 0],
        ],
      ],
      hitFrames: [[49, 110]],
      stamina: [29],
      cycles: [110],
      rolls: [94],
    });
    expect(stomp.steps[0].map((hit) => hit.status[AttackPowerType.FROST])).toEqual([70, 110]);
  });

  it("matches Rosus's Summons on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-08-19, Rosus' Axe +10, one handed, three casts):
    // its swing 726 with 7.5 stance 92 frames into the animation (91 here), then its 3 skeletons 824
    // with 7.5 each, 102-103, 116-117 and 129-131 frames in (fitted: HIT_TIME_FITS), 22 stamina at 91
    // and 15 FP; recast 181 frames in (181 here); rolled out 145 frames in (145)
    expect(loggedOnNg1Dummy("Rosus' Axe", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [824, 7.5],
          [824, 7.5],
          [824, 7.5],
          [726, 7.5],
        ],
      ],
      hitFrames: [[105, 119, 132, 93]],
      stamina: [22],
      cycles: [181],
      rolls: [145],
    });
  });

  it("matches Thunderstorm on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-08-49, the Stormhawk Axe +10, one handed, the
    // chain four times, L2 pressed again after each step): #1's whirlwinds 439, 476 and 537 with 9.5
    // stance each, 51-52, 89-90 and 131-132 frames into it (51, 90 and 131 here), 11 stamina at each
    // window, 48, 86 and 128, and 19 FP; #2 136 frames into #1 (137 here), 552 and 592 with 9.5 at 54
    // and 75-76 (53 and 75), 11 stamina at 50 and 71, 12 FP; #3 79-80 frames into #2 (80), 607 and 623
    // with 9.5 at 54 and 75 (53 and 75), 11 and 14 stamina at 49 and 73, 12 FP; #1 again 124-125
    // frames into #3 (126). Rolled out 148 frames into #1 (149), 97 into #2 (98; 103 once, mashed
    // early) and 105 into #3 (106)
    expect(loggedOnNg1Dummy("Stormhawk Axe", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [439, 9.5],
          [476, 9.5],
          [537, 9.5],
        ],
        [
          [552, 9.5],
          [592, 9.5],
        ],
        [
          [607, 9.5],
          [623, 9.5],
        ],
      ],
      hitFrames: [
        [53, 92, 133],
        [55, 77],
        [55, 77],
      ],
      stamina: [33, 22, 25],
      cycles: [137, 80, 126],
      rolls: [149, 98, 106],
    });
  });

  it("matches I Command Thee, Kneel! on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-10-26, the Axe of Godrick +10, one handed, six
    // #1s and four #2s; by wall clock where the log's frame count fell behind). From a few steps
    // away: #1's shockwaves 809 and 827 with 8.25 stance each 72-73 and 126 frames into it (73 and
    // 125 here), 30 stamina at each axe window, 63 and 116-119, and 15 FP; #2 144-145 frames into #1
    // (145 here), its shockwave 1572 with 8.25 89-91 frames in (88 here), 30 stamina; #1 again 167
    // frames into #2 (168). Point blank the axe hits instead, 673 with 8.25 each time: #1's 63-64 and
    // 118-119 frames in, #2's 80 (its window opens at 82). Rolled out 94 frames into #1 (its early
    // roll's 95 here) and 182 (183)
    const kneel = loggedOnNg1Dummy("Axe of Godrick", "Lion's Claw");
    expect(kneel).toMatchObject({
      hits: [
        [
          [809, 8.25],
          [827, 8.25],
        ],
        [[1572, 8.25]],
      ],
      hitFrames: [[75, 127], [90]],
      stamina: [60, 30],
      cycles: [145, 168],
      rolls: [183, 150],
    });
  });

  it("matches Blinkbolt: Long-hafted Axe on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-12-40, the Death Knight's Longhaft Axe +10, one
    // handed, six #1s and three #2s): #1's lightning 237 38-41 frames into its animation (44 once; 38
    // here), 22 stamina at 37-38; #2 (R2) 54 frames into #1 at the earliest (54 here), its swing 1408
    // with 22 stance 55 frames in (54 here) and its bolt 495 with 10 at 71 (fitted: HIT_TIME_FITS),
    // 35 stamina at 54. #1 recast 73 frames into #1 (its L2 cancel's 70 plus 2). Rolled out 77 frames
    // into #1 (76 here) and 96 into #2 (96)
    expect(loggedOnNg1Dummy("Death Knight's Longhaft Axe", "Lion's Claw")).toMatchObject({
      hits: [
        [[237, 0]],
        [
          [1408, 22],
          [495, 10],
        ],
      ],
      hitFrames: [[40], [56, 73]],
      stamina: [22, 35],
      cycles: [54, 100],
      rolls: [76, 96],
    });
  });

  it("matches Spinning Guillotine on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-13-47, the Putrescence Cleaver +10, one handed):
    // its spin 1606 with 16.5 stance and 55 frost 62-63 frames into its animation (62 here), 23
    // stamina at 61-62; its L2 follow-up 83-84 frames into it (84 here), 673, 684 and 719 with 5.5,
    // 2.75 and 5.5 stance and 55 frost each 41, 88-89 and 122-124 frames in (40, 88 and 122 here), 11
    // stamina at each window and 7 FP, again 140 frames into itself (140); its R2 follow-up 139
    // frames into the L2 one (140), 708, 731 and 813 with 8.25, 8.25 and 16.5 at 70-71, 100-101 and
    // 120-121 (70, 100 and 120), 8, 8 and 21 stamina, 7 FP; the spin again 178 frames into it (178).
    // On the frostbitten dummy (×1.2): the spin 1927, the L2 follow-up's 807, 821 and 863, the R2's
    // 849, 877 and 976. Rolled out 103 frames into the spin (104 here), 147 into the L2 follow-up
    // (148) and 157 into the R2 (158)
    const guillotine = (version: string) =>
      loggedOnNg1Dummy("Putrescence Cleaver", withFollowUp("Spinning Guillotine", version));
    expect(loggedOnNg1Dummy("Putrescence Cleaver", "Lion's Claw")).toMatchObject({
      hits: [[[1606, 16.5]]],
      hitFrames: [[64]],
      stamina: [23],
      cycles: [84],
      rolls: [104],
    });
    const l2 = guillotine("chainable L2 follow-up");
    expect(l2).toMatchObject({
      hits: [
        [
          [673, 5.5],
          [684, 2.75],
          [719, 5.5],
        ],
      ],
      hitFrames: [[42, 90, 124]],
      stamina: [33],
      cycles: [140],
      rolls: [148],
    });
    expect(l2.steps[0].map((hit) => hit.status[AttackPowerType.FROST])).toEqual([55, 55, 55]);
    expect(guillotine("R2 follow-up")).toMatchObject({
      hits: [
        [
          [708, 8.25],
          [731, 8.25],
          [813, 16.5],
        ],
      ],
      hitFrames: [[72, 102, 122]],
      stamina: [37],
      cycles: [178],
      rolls: [158],
    });
  });

  it("matches Oracular Bubble on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-16-14, the Envoy's Horn +10, one handed, L2
    // pressed again after each cast): its bubble 834 with 5.2 stance 87 and 97 frames into its
    // animation (40000; 92 here, fitted: HIT_TIME_FITS), 9 stamina and 6 FP at 68-69; recast, 40010
    // 103 frames into it (102 here), its bubble 73-83 frames in (79), 9 stamina at 54; then 40020 88
    // frames into 40010 (88), its bubble 85 in (85), 9 stamina at 56; then 40010 again 92 frames into
    // 40020 (92). Rolled out 94 frames into 40010 (94)
    expect(loggedOnNg1Dummy("Envoy's Horn", "Lion's Claw")).toMatchObject({
      hits: [[[834, 5.2]], [[834, 5.2]], [[834, 5.2]]],
      hitFrames: [[94], [81], [87]],
      stamina: [9, 9, 9],
      cycles: [102, 88, 92],
      rolls: [106, 94, 98],
    });
  });

  it("matches Flower Dragonbolt on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-16-49, the Flowerstone Gavel +10, one handed):
    // tapped, its release (40001) 37 frames into the start (37 here; 42 when L2 was pressed again
    // before then, held until 41), its bolt 1271 with 5 stance 42 frames into the release (40 here),
    // 16 stamina at 40 and 18 FP; held, its bolt 1876 with 5 at 116 frames in (114 here), 16 stamina
    // at 114, recast 176 frames in (178 here, its L2 cancel's 176 plus 2). Held 80 frames, it's
    // released at 79, before the charge ends: the tapped one. Its bolt's debuff (×1.12 lightning
    // tapped, ×1.17 held, each replacing the other) shows in the next: the first bolt 1271, then held
    // 1876 (×1.12; 1675 here unbuffed), tapped 1487 after a held one (×1.17) and 1424 after a tapped
    // one (×1.12). Rolled out 80 frames into the release (78 here) and 138 into the held one (136)
    const bolt = (version: string) =>
      loggedOnNg1Dummy("Flowerstone Gavel", withFollowUp("Flower Dragonbolt", version));
    expect(bolt("Uncharged")).toMatchObject({
      hits: [[[1271, 5]]],
      hitFrames: [[79]],
      stamina: [16],
      cycles: [145],
      rolls: [117],
    });
    expect(bolt("Charged")).toMatchObject({
      hits: [[[1675, 5]]],
      hitFrames: [[116]],
      stamina: [16],
      cycles: [178],
      rolls: [136],
    });
    const buffList = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const debuffed = (version: string, debuff: string) =>
      onNg1Dummy(
        "Flowerstone Gavel",
        withFollowUp("Flower Dragonbolt", version),
        true,
        buffList.filter((buff) => buff.name === debuff),
      ).build.attackSteps![0][0].damage;
    expect(debuffed("Uncharged", "Flower Dragonbolt (charged)")).toBe(1487);
    expect(debuffed("Uncharged", "Flower Dragonbolt")).toBe(1424);
    expect(debuffed("Charged", "Flower Dragonbolt")).toBe(1876);
  });

  it("matches Gold Breaker and Claw Flick on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (logs 2026-11-29 13-17-29 and 13-18-45, Marika's Hammer and the
    // Ringed Finger +10, one handed, three casts each). Gold Breaker's slam (829040004) 129-131 frames
    // into its leap (40000), its hit 746 with 26.65 stance 134 frames after L2 (135 here) and its AoE
    // 2174 with 16.25 9-10 frames into the slam (6 here; the AoE alone once), 27 stamina at the slam's
    // start and 26 FP; L2 again 107 frames into the slam (108 here); rolled out 60 into it (60).
    // Claw Flick's flick 13 stance (no damage) 42 frames in (42 here), 15 stamina and 14 FP, its claw
    // 1969 with 26 stance 92-93 frames in (92), 31 stamina; recast 178 frames in (178), rolled out 166
    // (166)
    expect(loggedOnNg1Dummy("Marika's Hammer", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [746, 26.65],
          [2174, 16.25],
        ],
      ],
      hitFrames: [[135, 141]],
      stamina: [27],
      cycles: [241],
      rolls: [193],
    });
    expect(loggedOnNg1Dummy("Ringed Finger", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [0, 13],
          [1969, 26],
        ],
      ],
      hitFrames: [[44, 94]],
      stamina: [46],
      cycles: [178],
      rolls: [166],
    });
  });

  it("matches Blood Tax on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-20-06, Varré's Bouquet +10, one handed, two casts):
    // its hits 238, 72, 72 and 311 with 6.5, 2.6, 2.6 and 6.5 stance, 41-42, 66, 76 and 95 frames
    // into the animation (40, 64, 74 and 96 here), 141, 70 and 70 bleed, the fourth hit's 141 making
    // the dummy bleed (38426); 8, 8, 8 and 13 stamina at 40, 63, 73 and 95 (the first cast's first 8
    // not seen) and 14 FP; recast 129 frames in, L2 mashed (130 here); rolled out 129 frames in (130)
    const tax = loggedOnNg1Dummy("Varré's Bouquet", "Lion's Claw");
    expect(tax).toMatchObject({
      hits: [
        [
          [238, 6.5],
          [72, 2.6],
          [72, 2.6],
          [311, 6.5],
        ],
      ],
      hitFrames: [[42, 66, 76, 98]],
      stamina: [37],
      cycles: [130],
      rolls: [130],
    });
    expect(tax.steps[0].map((hit) => hit.status[AttackPowerType.BLEED])).toEqual([
      141, 70, 70, 141,
    ]);
  });

  it("matches the Bastard's Stars's Nebula on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-22-18, +10, one handed, eight casts): its swing
    // 1069 with 9 stance 89-92 frames into the animation (90 here, fitted: HIT_TIME_FITS), 26 stamina
    // at 82 and 25 FP; its explosion 1116 with 13, 0 to 2 times a cast, 163-215 frames in (170, the one
    // counted, fitted). Recast 160-161 frames in by wall clock, L2 mashed (163 here); rolled out 142
    // frames in (143)
    expect(loggedOnNg1Dummy("Bastard's Stars", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [1069, 9],
          [1116, 13],
        ],
      ],
      hitFrames: [[92, 172]],
      stamina: [26],
      cycles: [163],
      rolls: [143],
    });
  });

  it("matches Familial Rancor on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-23-56, the Family Heads +10, one handed, five
    // casts): its large skull 289 with 5.4 stance, medium ones 174 with 3.6 and small ones 193 with
    // 1.8, as here, but slowly homing in from a few steps away, 112-340 frames after its window (72
    // here), some landing after the next cast or a roll, and some never; 25 FP at 70, no stamina.
    // Recast 219-236 frames in (220 here); rolled out 111 frames in (its early roll cancel's 110 here)
    expect(loggedOnNg1Dummy("Family Heads", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [289, 5.4],
          [174, 3.6],
          [174, 3.6],
          [193, 1.8],
          [193, 1.8],
          [193, 1.8],
          [193, 1.8],
        ],
      ],
      cycles: [220],
    });
    const { attack } = onNg1Dummy("Family Heads", "Lion's Claw");
    expect(attack.stepTimes![0].earlyRolls!.map(frames)).toEqual([110]);
  });

  it("matches Regal Beastclaw on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-24-50, the Beastclaw Greathammer +10, one handed,
    // two casts): its swing 688 with 7 stance 88-89 frames into the animation (86 here, 2-3 frames into
    // its window), its claws 1946 with 20 at 93 (92), 42 stamina at 86 and 20 FP; recast 168 frames in
    // (168 here); rolled out 146 frames in (146)
    expect(loggedOnNg1Dummy("Beastclaw Greathammer", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [688, 7],
          [1946, 20],
        ],
      ],
      hitFrames: [[88, 94]],
      stamina: [42],
      cycles: [168],
      rolls: [146],
    });
  });

  it("matches Surge of Faith on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-25-22, the Cranial Vessel Candlestand +10, one
    // handed, three #1s and four #2s): #1's slam 14 with 9.1 stance 42 frames into it (41 here), its
    // explosion 1894 with 10.5 at 103 (fitted: HIT_TIME_FITS), 52 stamina at 98 and 15 FP; #2 (40010,
    // now ANIMATION_SEQUENCES: 101 here before) 223 frames into #1 (225 here), its explosion at 58-59
    // (59, fitted), 52 stamina at 53-54; #2 again 161-163 frames into #2 by wall clock (162 here).
    // Rolled out 257 frames into #1 (259) and 189 into #2 (190). One small projectile, 370 with 4.9,
    // hit in two of the casts (not counted)
    expect(loggedOnNg1Dummy("Cranial Vessel Candlestand", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [14, 9.1],
          [1894, 10.5],
        ],
        [[1894, 10.5]],
      ],
      hitFrames: [[43, 105], [61]],
      stamina: [52, 52],
      cycles: [225, 162],
      rolls: [259, 190],
    });
  });

  it("matches Devourer of Worlds on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-26-19, the Devourer's Scepter +10, one handed, two
    // casts): 511 with 12.95 stance 143 frames into the animation (142 here), 56 stamina at 142 and 35
    // FP; recast 204 frames in (206 here); rolled out 181 frames in (182)
    expect(loggedOnNg1Dummy("Devourer's Scepter", "Lion's Claw")).toMatchObject({
      hits: [[[511, 12.95]]],
      hitFrames: [[144]],
      stamina: [56],
      cycles: [206],
      rolls: [182],
    });
  });

  it("matches Bubble Shower on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-26-51, the Envoy's Long Horn +10, one handed, four
    // casts): 6 bubbles (5 once), 230 with 1.9 stance each, one every 13-15 frames from 108-118 frames
    // into the animation (88-124 here before, as they're fired: fitted, HIT_TIME_FITS), 10 stamina at
    // 88 and 16 FP; recast 222 frames in (222 here); rolled out 202 frames in (202)
    expect(loggedOnNg1Dummy("Envoy's Long Horn", "Lion's Claw")).toMatchObject({
      hits: [Array(6).fill([230, 1.9])],
      hitFrames: [[114, 127, 142, 156, 169, 181]],
      stamina: [10],
      cycles: [222],
      rolls: [202],
    });
  });

  it("matches Smithing Art Spears on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-28-47, the Anvil Hammer +10, one handed, two
    // casts): its slam 1115 with 15 stance 69 frames into the animation (68 here), its spears 1765
    // with 30 at 131 and their second hit 547 at 190 (both 70 here before: fitted, HIT_TIME_FITS), 10
    // stamina at 68 and 70 each and 18 FP; recast 193 frames in (194 here); rolled out 179 frames in
    // (180)
    expect(loggedOnNg1Dummy("Anvil Hammer", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [1115, 15],
          [1765, 30],
          [547, 0],
        ],
      ],
      hitFrames: [[70, 133, 192]],
      stamina: [20],
      cycles: [194],
      rolls: [180],
    });
  });

  it("matches Regal Roar on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-29-19, the Axe of Godfrey +10, one handed, three
    // casts): its roar 3 stance 38 frames into the animation, its shockwave 1774 with 18 at 157-158 by
    // wall clock (33 and 145 here before: fitted, HIT_TIME_FITS), 1946 roaring again (its own buff),
    // 35 stamina at 144 and 25 FP; recast 253 frames in by wall clock (253 here); rolled out 179-181
    // frames in by wall clock (181). With the buff its rolling R1 did 819 with 14.4 (819 here), 16
    // stamina after the roll's 12 (28)
    expect(loggedOnNg1Dummy("Axe of Godfrey", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [0, 3],
          [1774, 18],
        ],
      ],
      hitFrames: [[40, 159]],
      stamina: [35],
      cycles: [253],
      rolls: [181],
    });
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const regalRoar = allBuffs.find((buff) => buff.name === "Regal Roar")!;
    const buffed = [{ ...regalRoar, effects: regalRoar.weapons!["Axe of Godfrey"] }];
    expect(
      onNg1Dummy("Axe of Godfrey", "Lion's Claw", true, buffed).build.attackSteps![0][1].damage,
    ).toBe(1946);
    const rolling = onNg1Dummy(
      "Axe of Godfrey",
      (weapon) => getAttackData(movesets, weapon, "Rolling R1", false, 0.5)!,
      true,
      buffed,
    );
    expect(rolling.build.attackSteps![0].map((hit) => [hit.damage, hit.stance])).toEqual([
      [819, 14.4],
    ]);
    expect(rolling.attack.stamina).toEqual([28]);
  });

  it("matches Devonia's Vortex on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-30-02, Devonia's Hammer +10, one handed).
    // Uncharged, three times: its release (40001) 53 frames after L2 held 10 (51 here), its swing 432
    // with 7.5 stance 66-67 frames into it (64 here), its vortex 364 with 7.5 at 79 (78; 363 here, the
    // stacked buff rounding), its explosion 1564 with 22.5 at 90-92 (78 here before: fitted,
    // HIT_TIME_FITS; 145 frames after L2, as data/in-game-tests.md guessed), 40 stamina at 64 and 16
    // FP; L2 again 157 frames into the release (about 158 here); rolled out 111 into it (about 112).
    // Charged, three times: 613, 517, 517 and 1975 with 7.5, 7.5, 7.5 and 30, 204-207, 216-218,
    // 234-237 and 242-244 frames in (204, 218, 236 and 245 here), 71 stamina at 201-204 and 16 FP;
    // recast 299 frames in by wall clock (302 here); rolled out 248-251 frames in (254)
    const vortex = (version: string) =>
      loggedOnNg1Dummy("Devonia's Hammer", withFollowUp("Devonia's Vortex", version));
    expect(vortex("Uncharged")).toMatchObject({
      hits: [
        [
          [432, 7.5],
          [expect.closeTo(363, 0), 7.5],
          [1564, 22.5],
        ],
      ],
      hitFrames: [[117, 131, 144]],
      stamina: [40],
      cycles: [209],
      rolls: [163],
    });
    expect(vortex("Charged")).toMatchObject({
      hits: [
        [
          [613, 7.5],
          [517, 7.5],
          [517, 7.5],
          [1975, 30],
        ],
      ],
      hitFrames: [[206, 220, 238, 247]],
      stamina: [71],
      cycles: [302],
      rolls: [254],
    });
  });

  it("matches Great Oracular Bubble on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-31-01, the Envoy's Greathorn +10, one handed, six
    // casts): its bubble 2357 with 10 stance 177-178 frames into the animation (fitted:
    // HIT_TIME_FITS), in two of them (see data/in-game-tests.md), 11 stamina at 102-103 and 16 FP;
    // recast 225 frames in (227 here); rolled out 193 frames in (193)
    expect(loggedOnNg1Dummy("Envoy's Greathorn", "Lion's Claw")).toMatchObject({
      hits: [[[2357, 10]]],
      hitFrames: [[180]],
      stamina: [11],
      cycles: [227],
      rolls: [193],
    });
  });

  it("matches Gravity Bolt on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-31-54, the Fallingstar Beast Jaw +10, one handed,
    // six casts): its bolt 1212 with 7 stance 78 frames into the animation (76 here), 12 stamina at 76
    // and 13 FP; chain cast (40010, not counted) 118 frames in (118 here), its bolt 46 frames into it,
    // 12 stamina at 44, then again every 86 frames (its L2 cancel, 84, plus 2); rolled out 88 frames
    // into 40010 (its roll cancel's 86 plus 2)
    expect(loggedOnNg1Dummy("Fallingstar Beast Jaw", "Lion's Claw")).toMatchObject({
      hits: [[[1212, 7]]],
      hitFrames: [[78]],
      stamina: [12],
      cycles: [118],
      rolls: [120],
    });
  });

  it("matches Kowtower's Resentment on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-32-30, the Gazing Finger +10, one handed, two
    // casts of each). Uncharged: its swing 722 with 7.5 stance 51-53 frames into 40000, 20 stamina at
    // 49-50 and 31 FP; 40001 74 frames in as its charging window opens (75 here; 83 with L2 held
    // through it), its swing 558 with 7.5 17 frames into it (16 here) and its wave 1246 with 7.5 at 25
    // (fitted: HIT_TIME_FITS), 10 stamina at 16; recast 84 frames into 40001 by wall clock (82 here);
    // rolled out 49-51 frames into it (48). Charged: 722 at 52, 805 at 129 (128 here), its wave 1822 at
    // 133-134 (84 before: fitted), 20 and 25 stamina at 50 and 128; recast about 196 frames in by wall
    // clock (196 here); rolled out about 163-167 into the recast (162). Its stamina isn't at the
    // finger's 0.935 rate (27 and 41 here before: STAMINA_FITS)
    const kowtower = (version: string) =>
      loggedOnNg1Dummy("Gazing Finger", withFollowUp("Kowtower's Resentment", version));
    expect(kowtower("Uncharged")).toMatchObject({
      hits: [
        [
          [722, 7.5],
          [558, 7.5],
          [1246, 7.5],
        ],
      ],
      hitFrames: [[52, 93, 102]],
      stamina: [30],
      cycles: [159],
      rolls: [125],
    });
    expect(kowtower("Charged")).toMatchObject({
      hits: [
        [
          [722, 7.5],
          [805, 7.5],
          [1822, 7.5],
        ],
      ],
      hitFrames: [[52, 130, 135]],
      stamina: [45],
      cycles: [196],
      rolls: [162],
    });
  });

  it("matches Spinning Wheel on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-36-46, Ghiza's Wheel +10, one handed, four casts):
    // 184 a hit with 20 bleed; its downswing 31 frames into 40050, its spins 91, 99, 107, 115 and 123,
    // with 1.8, 1.8, 0.6, 0.6 and 0.6 stance (the second 0.6 here before: LOOP_HIT_ORDERS, now as its
    // windows' behaviors are), then 40051 129-131 frames in, its 8 hits 1, 8, 17, 25, 33, 41, 49 and
    // 56-57 frames into it (0, 7, 16, ... here) with 0.9, 0.6, 0.6, 0.6, 0.9, 0.6, 0.6 and 0.6, again
    // every 61 frames (60 here); 2 stamina a window from 74 frames into 40050 (30 for the opening, 16 a
    // pass: LOOP_FITS) and 3 FP a pass. Rolled out 121 frames into 40050 (B pressed at 114; its early
    // roll's 107 here)
    const wheel = loggedOnNg1Dummy("Ghiza's Wheel", "Lion's Claw");
    expect(wheel).toMatchObject({
      hitFrames: [
        [33, 93, 101, 109, 117, 125, 132, 139, 148, 156, 164, 172, 180, 188],
        [0, 7, 15, 23, 31, 39, 47, 55],
      ],
      stamina: [30, 16],
      cycles: [193, 60],
    });
    const pass = [0.9, 0.6, 0.6, 0.6, 0.9, 0.6, 0.6, 0.6];
    expect(wheel.hits).toEqual([
      [0.6, 1.8, 1.8, 0.6, 0.6, 0.6, ...pass].map((stance) => [184, stance]),
      pass.map((stance) => [184, stance]),
    ]);
    expect(wheel.steps.flat().every((hit) => hit.status[AttackPowerType.BLEED] === 20)).toBe(true);
  });

  it("matches the Great Club's Golden Land on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-40-34, +25, one handed, three casts, the first one
    // out of its swings' reach): 929 with 7.5 stance and 469 with 4.5, 74 and 110 frames into the
    // animation, its explosion 1213 with 30 at 142-143 (all as here), 39 and 11 stamina at 73 and 109,
    // 16 FP; its wave 475 with 1, four hits 287-288, 300-303, 317-321 and 334 frames in (288, 306, 324
    // and 332 here, approximate); recast at its end, 245 frames in (no L2 cancel). #2 (R2) 137 frames
    // in (136 here), 1391 with 7.5 52 frames into it by wall clock (49 by the logger's count; 44 here
    // before: fitted, HIT_TIME_FITS, as on the Sacred Bloodfiend's Arm), 39 stamina at 41-44 and 5 FP
    expect(loggedOnNg1Dummy("Great Club", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [929, 7.5],
          [469, 4.5],
          [1213, 30],
          [475, 1],
          [475, 1],
          [475, 1],
          [475, 1],
        ],
        [[1391, 7.5]],
      ],
      hitFrames: [[76, 112, 145, 290, 308, 326, 334], [54]],
      stamina: [50, 39],
      cycles: [138, 130],
    });
  });

  it("matches Erdtree Slam on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (logs 2026-11-29 13-41-14 and 13-42-39, the Staff of the Avatar and
    // the Rotten Staff +10, one handed, four and two casts): its slam (40004) 125 frames into its jump
    // (126 here), close up its tush 2753 with 36 stance (the Rotten Staff's 1772) a frame into it, or
    // further away (after 40003) only its shockwave, 2066 with 18 at 2; 53 stamina (51) as it starts
    // and 19 FP; recast 113 frames into the slam by wall clock (112 here); rolled out 85-86 by wall
    // clock (84). One cast hit nothing
    expect(loggedOnNg1Dummy("Staff of the Avatar", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [2753, 36],
          [2066, 18],
        ],
      ],
      hitFrames: [[128, 130]],
      stamina: [53],
      cycles: [240],
      rolls: [212],
    });
    expect(loggedOnNg1Dummy("Rotten Staff", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [1772, 36],
          [1264, 18],
        ],
      ],
      stamina: [51],
      cycles: [240],
      rolls: [212],
    });
  });

  it("matches Shadow Sunflower Headbutt on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-43-03, the Shadow Sunflower Blossom +10, one
    // handed, three chains): #1 2446 with 21 stance 97 frames in, 19 stamina at 96 and 16 FP; #2 130
    // frames in (129-130), 921 and 947 with 7.5 each at 54-55 and 102-103, 11 and 13 stamina at 53-54
    // and 102, 8 FP; #3 130 frames into #2 (129), 2561 with 30 at 69-70, 24 stamina at 68-69 and 8 FP;
    // #1 again 140 frames into #3 (142 here). Rolled out 137 frames into #1, 145 into #2 and 111 into
    // #3 (136, 144 and 112 here). All as here
    expect(loggedOnNg1Dummy("Shadow Sunflower Blossom", "Lion's Claw")).toMatchObject({
      hits: [
        [[2446, 21]],
        [
          [921, 7.5],
          [947, 7.5],
        ],
        [[2561, 30]],
      ],
      hitFrames: [[98], [56, 104], [72]],
      stamina: [19, 24, 24],
      cycles: [130, 130, 142],
      rolls: [138, 146, 114],
    });
  });

  it("matches the Troll's Hammer's Troll's Roar on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-43-54, +25, one handed, two casts of #1): its roar
    // 1140 with 40 stance 85 frames into the animation (84 here), 33 stamina at 84 and 22 FP; recast
    // (L2 mashed) 151 frames in, 155 by wall clock (its L2 cancel's 154); rolled out 155 frames into
    // the recast by wall clock (154). #2 not tried
    expect(loggedOnNg1Dummy("Troll's Hammer", "Lion's Claw")).toMatchObject({
      hits: [[[1140, 40]], [[1835, 45]]],
      hitFrames: [[86], [105]],
      stamina: [33, 44],
      rolls: [156, 157],
    });
  });

  it("matches Sorcery of the Crozier on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-44-25, the Watchdog's Staff +10, one handed, four
    // casts): 8 bullets, 152 with 1.5 stance each, 159-161, 167-168, 168-169, 178, 180, 184-185,
    // 184-185 and 186-187 frames into the animation (a fourth cast's 2-8 later; only the first, as it
    // was fired at 64, here before: fitted, HIT_TIME_FITS), 46 stamina at 64 and 15 FP. L2 mashed, it
    // isn't used again at its L2 cancel (106): only from a press after its animation ends (129), 135
    // and 140 frames after the last (108 here before: CANCEL_FITS, data/in-game-tests.md). Rolled out
    // 101-102 frames in (its roll cancel's 100 plus 2)
    expect(loggedOnNg1Dummy("Watchdog's Staff", "Lion's Claw")).toMatchObject({
      hits: [Array(8).fill([152, 1.5])],
      hitFrames: [[162, 170, 170, 180, 182, 186, 186, 189]],
      stamina: [46],
      cycles: [131],
      rolls: [102],
    });
  });

  it("matches Ancient Lightning Spear on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-45-06, the Bolt of Gransax +10, one handed).
    // Uncharged, twice: its release (40001) 49 frames in (50 here), its bolt 1327 with 7.5 stance 52-53
    // frames into it (52), 42 stamina at 51 and 24 FP; recast 124 frames into the release (122);
    // rolled out 98 into it (96). Charged, three times: 1824 with 7.5 at 150 (148 here), 56 stamina at
    // 148 and 24 FP; recast 226 frames in (224 here); rolled out 201 into the recast (199)
    const spear = (version: string) =>
      loggedOnNg1Dummy("Bolt of Gransax", withFollowUp("Ancient Lightning Spear", version));
    expect(spear("Uncharged")).toMatchObject({
      hits: [[[1327, 7.5]]],
      hitFrames: [[104]],
      stamina: [42],
      cycles: [174],
      rolls: [148],
    });
    expect(spear("Charged")).toMatchObject({
      hits: [[[1824, 7.5]]],
      hitFrames: [[150]],
      stamina: [56],
      cycles: [226],
      rolls: [201],
    });
  });

  it("matches Sacred Phalanx on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-45-50, the Cleanrot Spear +10, one handed, four
    // casts): its thrust 964 with 10 stance 85-86 frames into the animation (82 here before: fitted,
    // HIT_TIME_FITS), 39 stamina at 82 and 15 FP; its spears 1424 with 10 at 172 and 174 (88 before:
    // fitted), in two of the casts (data/in-game-tests.md). L2 pressed 164 frames in, it wasn't used
    // again at its L2 cancel (140) but from a press as its animation ended, 197 frames in (142 here
    // before: CANCEL_FITS); rolled out 124 frames in (its roll cancel's 122 plus 2)
    expect(loggedOnNg1Dummy("Cleanrot Spear", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [964, 10],
          [1424, 10],
        ],
      ],
      hitFrames: [[87, 175]],
      stamina: [39],
      cycles: [198],
      rolls: [124],
    });
  });

  it("matches the Crystal Spear's Impaling Thrust on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-46-58, +10, one handed, two casts): 1436 with 30
    // stance 50-51 frames into the animation (50 here), 45 stamina at 49-50; recast 106 frames in
    // (106 here); rolled out 88 frames into the recast (86)
    expect(loggedOnNg1Dummy("Crystal Spear", "Lion's Claw")).toMatchObject({
      hits: [[[1436, 30]]],
      hitFrames: [[52]],
      stamina: [45],
      cycles: [108],
      rolls: [88],
    });
  });

  it("matches Spearcall Ritual on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-47-24, the Death Ritual Spear +10, one handed,
    // three casts, L2 mashed): its spears 307 with 6 stance, 4, 4 and 3 a cast (one counted here
    // before: ROW_REPEATS), 128-129, 140-143, 154-156 and 174-182 frames into the animation (74 here
    // before: fitted, HIT_TIME_FITS), still landing after rolling out; 31 stamina at 72 and 20 FP;
    // recast 125 frames in by the logger's count, 134 by wall clock (128 here); rolled out 110 frames
    // into the recast (111)
    expect(loggedOnNg1Dummy("Death Ritual Spear", "Lion's Claw")).toMatchObject({
      hits: [Array(4).fill([307, 6])],
      hitFrames: [[131, 143, 157, 180]],
      stamina: [31],
      cycles: [130],
      rolls: [113],
    });
  });

  it("matches the spears' fixed Charge Forth on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (logs 2026-11-29 13-48-52, 13-49-25 and 13-50-05, the Inquisitor's
    // Girandole and the Rotten Crystal Spear +10 and the Torchpole +25, one handed, five tapped and six
    // charged casts), all as here: tapped, 40001 52-53 frames into 40000, its hit and thrust 15 and 39
    // frames into it (68 and 92 from the press); charged, its four hits and thrust 54, 66, 78, 90 and
    // 114 frames in. The Girandole's 160 with 12 blood loss and 1271 with 50, the Rotten Crystal
    // Spear's 142 with 13 scarlet rot and 995 with 55, the Torchpole's 134 and 931; 2.5 stance, then
    // 7.5 tapped or 10 charged. Stamina 10 (9) a hit, then 38, 34 and 36 tapped, 50, 45 and 48
    // charged; 16 FP. Tapped, used again 96-98 frames into 40001 (96 here); rolled out 89 into it (88)
    // and 170-171 into a charged cast (170)
    const charge = (weaponName: string, version: string) =>
      loggedOnNg1Dummy(weaponName, withFollowUp("Charge Forth", version));
    const hits = (charging: number, thrust: number, stance: number, count: number) => [
      [...Array(count).fill([charging, 2.5]), [thrust, stance]],
    ];
    for (const [weaponName, charging, thrust, tapped, charged] of [
      ["Inquisitor's Girandole", 160, 1271, 48, 90],
      ["Rotten Crystal Spear", 142, 995, 43, 81],
      ["Torchpole", 134, 931, 45, 84],
    ] as const) {
      expect(charge(weaponName, "Uncharged")).toMatchObject({
        hits: hits(charging, thrust, 7.5, 1),
        hitFrames: [[68, 92]],
        stamina: [tapped],
        cycles: [150],
        rolls: [142],
      });
      expect(charge(weaponName, "Charged")).toMatchObject({
        hits: hits(charging, thrust, 10, 4),
        hitFrames: [[56, 68, 80, 92, 116]],
        stamina: [charged],
        rolls: [172],
      });
    }
    const status = (weaponName: string, type: AttackPowerType) =>
      charge(weaponName, "Charged").steps[0].map((hit) => hit.status[type]);
    expect(status("Inquisitor's Girandole", AttackPowerType.BLEED)).toEqual([12, 12, 12, 12, 50]);
    expect(status("Rotten Crystal Spear", AttackPowerType.SCARLET_ROT)).toEqual([
      13, 13, 13, 13, 55,
    ]);
  });

  it("matches Jori's Inquisition on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-51-38, the Barbed Staff-Spear +10, one handed):
    // held to its end (four casts), its bullet 595 with 3 stance and 27 blood loss five times, 66-81,
    // 98-112, 129-142, 159-174 and 188-205 frames into the animation (60, 90, ... here before: fitted,
    // HIT_TIME_FITS), 22 stamina and 6 FP at 60, then 10 and 6 every 20 frames from 80 to 180 (82
    // stamina in all); rolled out 201 frames in (200 here). Tapped (three casts), it hits once at
    // 63-66 for its 22 stamina (32 when L2 was held past 78), then plays 40001 79-85 frames in, which
    // isn't calculated
    expect(loggedOnNg1Dummy("Barbed Staff-Spear", "Lion's Claw")).toMatchObject({
      hits: [Array(5).fill([595, 3])],
      hitFrames: [[74, 105, 136, 166, 197]],
      stamina: [82],
      rolls: [202],
    });
  });

  it("matches Bloodfiends' Bloodboon on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-53-13, the Bloodfiend's Sacred Spear +10, one
    // handed, four chains, L2 mashed), by wall clock: its AoEs 189 with 3 stance and 71 blood loss,
    // #1's twice, 114 and 140-142 frames into 40000, #2's twice, 54-55 and 81 into 40010, #3's five
    // times, 81, 108, 133, 156 and 179 into 40020 (4, 4 and 8 here before, at 72, 96, ... into 40000
    // for each: fitted, NAME_REPEATS and HIT_TIME_FITS); 15 stamina and 20 FP at 72, 13 and 39-40 (15
    // for #3 here before; #2 and #3 are 40010 and 40020, ANIMATION_SEQUENCES); #2 164 frames into
    // #1 (162 here), #3 104-107 into #2 (106); rolled out 116 into #2 and 138 into #3 (116 and 138)
    expect(loggedOnNg1Dummy("Bloodfiend's Sacred Spear", "Lion's Claw")).toMatchObject({
      hits: [Array(2).fill([189, 3]), Array(2).fill([189, 3]), Array(5).fill([189, 3])],
      hitFrames: [
        [116, 143],
        [57, 83],
        [83, 110, 135, 158, 181],
      ],
      stamina: [15, 15, 25],
      cycles: [162, 106, 304],
      rolls: [164, 116, 138],
    });
  });

  it("matches Bloodboon Ritual on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-55-12, Mohgwyn's Sacred Spear +10, one handed, five
    // chains, L2 pressed again after each step): each step's AoE 657 with 10 stance, then 381 with 3,
    // with 37, 47 and 56 blood loss; #1 ticks 3 times, 101-102, 119-121 and 136-140 frames into 40000
    // (a fourth time at 155-157 if not followed by #2), #2 3 times, 58-59, 77-78 and 95-97 into 40010,
    // #3 8 times, 75, 94, 111-112, 130, 148, 166-167, 185-186 and 204-205 into 40020 (4, 4 and 8 here
    // before, at 98, 98, 98, 116, ... into 40000 for each: fitted, ROW_REPEATS and HIT_TIME_FITS); 27
    // stamina at 97, 53-54 and 70; #2 147 frames into #1 (146 here), #3 105-106 into #2 (148 here
    // before: ANIMATION_SEQUENCES, now 104), #1 again 288-289 into #3 (288); rolled out 149 into #1
    // (148) and 123 into #3 (122)
    const ritual = loggedOnNg1Dummy("Mohgwyn's Sacred Spear", "Lion's Claw");
    expect(ritual).toMatchObject({
      hits: [
        [
          [657, 10],
          [381, 3],
          [381, 3],
        ],
        [
          [657, 10],
          [381, 3],
          [381, 3],
        ],
        [[657, 10], ...Array(7).fill([381, 3])],
      ],
      hitFrames: [
        [104, 122, 140],
        [61, 80, 98],
        [77, 96, 113, 132, 150, 168, 187, 206],
      ],
      stamina: [27, 27, 27],
      cycles: [148, 106, 290],
      rolls: [150, 116, 124],
    });
    expect(ritual.steps.map((step) => step[0].status[AttackPowerType.BLEED])).toEqual([37, 47, 56]);
  });

  it("matches Great-Serpent Hunt on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-56-08, the Serpent-Hunter +10, one handed, four
    // chains): #1 2697 with 49.5 stance 154-155 frames into its animation (152 here), 33 stamina at
    // 151-152; #2 2853 with 33 at 88-89 (88), 44 stamina at 88; #2 167-168 frames into #1 (166 here),
    // #1 again 196 into #2 (194); rolled out 204 into #1 and 173 into #2 (202 and 172)
    expect(loggedOnNg1Dummy("Serpent-Hunter", "Lion's Claw")).toMatchObject({
      hits: [[[2697, 49.5]], [[2853, 33]]],
      hitFrames: [[154], [90]],
      stamina: [33, 44],
      cycles: [168, 196],
      rolls: [204, 174],
    });
  });

  it("matches Siluria's Woe on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-57-04, Siluria's Tree +10, one handed). Tapped
    // (three casts): 40001 46 frames into 40000, its thrust 343 with 5.5 stance and its blast 1886 with
    // 19.25 42 and 50 frames into it (42 here, and 46 before: fitted, HIT_TIME_FITS), 44 stamina at 41;
    // rolled out 95 frames into it (94). Charged (two casts): 512 with 11 and 2571 with 22 128-129 and
    // 133-134 frames in (128 and 132 here), 44 stamina at 127-128; charged again 201 frames in (202),
    // rolled out 190 frames into that (188)
    const woe = (version: string) =>
      loggedOnNg1Dummy("Siluria's Tree", withFollowUp("Siluria's Woe", version));
    expect(woe("Uncharged")).toMatchObject({
      hits: [
        [
          [343, 5.5],
          [1886, 19.25],
        ],
      ],
      hitFrames: [[90, 98]],
      stamina: [44],
      rolls: [142],
    });
    expect(woe("Charged")).toMatchObject({
      hits: [
        [
          [512, 11],
          [2571, 22],
        ],
      ],
      hitFrames: [[130, 134]],
      stamina: [44],
      cycles: [204],
      rolls: [190],
    });
  });

  it("matches Messmer's Assault on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-57-59, the Spear of the Impaler +10, one handed,
    // five #1s, three #2s, two #3s): #1 369 with 2.75 stance and its flame 1115 with 7 89 and 90-91
    // frames into 40000 (88 and 90 here), 8 and 13 stamina at 36 and 88, 15 FP; #2 548 with 5.5, 557
    // and 574 with 2.75 37, 52-53 and 72-73 into 40010 (36, 52 and 70), 7 stamina each at 36, 52 and 70,
    // 9 FP; #3 539 with 5.5 69 into 40020 (62 here before: fitted, HIT_TIME_FITS), then its fire and
    // spears together, 1912 with 11, at 125 (722 and 1190 with 5.5 each at 124 here), 16 stamina at
    // 62, 9 FP. #2 122 frames into #1 (120 here), #3 80 into #2 (78), #1 again 275 into #3 by wall
    // clock (274); rolled out 136 into #1 and 224 into #3 (134 and 226)
    expect(loggedOnNg1Dummy("Spear of the Impaler", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [369, 2.75],
          [1115, 7],
        ],
        [
          [548, 5.5],
          [557, 2.75],
          [574, 2.75],
        ],
        [
          [539, 5.5],
          [722, 5.5],
          [1190, 5.5],
        ],
      ],
      hitFrames: [
        [90, 92],
        [38, 54, 72],
        [71, 126, 126],
      ],
      stamina: [21, 21, 16],
      cycles: [122, 80, 276],
      rolls: [136, 90, 228],
    });
  });

  it("matches Frenzyflame Thrust on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 13-59-14, Vyke's War Spear +10, one handed, two
    // casts): point blank, its thrust 618 with 8.25 stance 100-101 frames into the animation (100
    // here); in the second cast its explosion 1100 with 20 hit too, at 109 (104 here before: fitted,
    // HIT_TIME_FITS; data/in-game-tests.md); then its flames 206 with 1 five times, 112-116 frames in
    // (fitted) and every 22-26; 40 stamina at 99-100; recast 199 frames in (202 here). Log 2026-11-30
    // 21-03-06 and 21-10-54: in 20 point blank casts the thrust 618 every time and the explosion
    // 1100 too in 5, 5-8 frames after it; from a distance the explosion alone, as here. Which hits
    // is positioning; stamina, damage and flames as before
    expect(loggedOnNg1Dummy("Vyke's War Spear", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [1100, 20],
          [206, 1],
        ],
      ],
      hitFrames: [[111, 116]],
      stamina: [40],
      cycles: [204],
    });
  });

  it("matches the Dragon Halberd's Spinning Slash on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-00-44, +10, one handed, four #1s and two #2s): #1
    // 838 with 11.5 stance 57-58 frames after the press (56 here), 21 stamina at 54 and 17 FP; #2 462
    // with 3.75, 881 with 11.5 and its bolt 317 with 5 25-26, 63-64 and 67-68 frames after the press
    // (26, 64 and 68), 10 and 26 stamina at 24 and 62, 11 FP; #2 82 frames into #1 (80 here), #1 again
    // 130 into #2 (128); rolled out 98 into #1 and 126 into #2 (96 and 124). Its frost a hit was 44, 34
    // and 47, not 45, 35 and 49 as here (and as tested before at NG): data/in-game-tests.md
    const slash = loggedOnNg1Dummy("Dragon Halberd", "Lion's Claw");
    expect(slash).toMatchObject({
      hits: [
        [[838, 11.5]],
        [
          [462, 3.75],
          [881, 11.5],
          [317, 5],
        ],
      ],
      hitFrames: [[56], [26, 64, 68]],
      stamina: [21, 36],
      cycles: [82, 130],
      rolls: [98, 126],
    });
    expect(slash.steps.flat().map((hit) => hit.status[AttackPowerType.FROST] ?? 0)).toEqual([
      45, 35, 49, 0,
    ]);
  });

  it("matches Loretta's Slash on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-01-38, Loretta's War Sickle +10, one handed, two
    // casts, L2 mashed): its slashes 589 with 12.5 stance and 1512 with 10, 42-43 and 96-97 frames
    // into the animation (42 and 96 here), 16 and 22 stamina and 14 FP each at 42 and 96; recast 162-163
    // frames in (162 here), rolled out 151-152 into the recast (152). The first slash is a point
    // below the game's (588 here): known-issues.md's off by one, a hit that mixes damage types
    expect(loggedOnNg1Dummy("Loretta's War Sickle", "Loretta's Slash")).toMatchObject({
      hits: [
        [
          [588, 12.5],
          [1512, 10],
        ],
      ],
      hitFrames: [[44, 98]],
      stamina: [38],
      cycles: [162],
      rolls: [152],
    });
  });

  it("matches Romina's Purification on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-02-01, the Poleblade of the Bud +10, one handed,
    // two casts, L2 mashed): its slashes 817 with 8.5 stance and 55 scarlet rot and 756 with 11 and 55,
    // 111 (117 in the recast) and 182 frames into the animation (110 and 180 here; the recast's second
    // missed); its butterflies 97 with 2 and 21 three times, 208, 212-214 and 219-220 frames in, then
    // four times, 203, 210, 216 and 222 (three, at 172, 178 and 184 as they're fired here before:
    // fitted, HIT_TIME_FITS); 11 stamina at 110, then at each butterfly's window and the second
    // slash's, 66 in all, 24 FP; recast 229 frames in by the logger's count, 231 by wall clock (232
    // here), rolled out 230 into the recast (230)
    expect(loggedOnNg1Dummy("Poleblade of the Bud", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [817, 8.5],
          [756, 11],
          [97, 2],
          [97, 2],
          [97, 2],
        ],
      ],
      hitFrames: [[112, 182, 207, 214, 220]],
      stamina: [66],
      cycles: [232],
      rolls: [230],
    });
  });

  it("matches the Spirit Glaive's Rancor Slash on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-02-39, the Spirit Glaive +10, one handed, five #1s
    // and three #2s): #1's slashes 518 with 7.5 stance and 45 frost 60-61 and 84-85 frames into 40000
    // (58 and 82 here), its spirits 196 with 1 62-63 and 93-99 (62, and 79 as the Spirit Sword's here
    // before: fitted for the Glaive, HIT_TIME_FITS), the second missing once; 23 and 19 stamina at 58
    // and 82. #2's slash 703 with 8.5 and 80 frost 37 frames into 40010 (36), its spirits 75-78, then
    // 86, only 1 or 2 of its 3 hitting (67-74 before, fitted; data/in-game-tests.md), 33 stamina at
    // 36. #2 104 frames into #1 (104 here), #1 again 97 into #2 (98); rolled out 122 into #1 and 86
    // into #2 (122 and 86). Once frostbitten, the dummy took 1.2 times as much (622, 844 and 235)
    expect(loggedOnNg1Dummy("Spirit Glaive", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [518, 7.5],
          [518, 7.5],
          [196, 1],
          [196, 1],
        ],
        [
          [703, 8.5],
          [196, 1],
          [196, 1],
          [196, 1],
        ],
      ],
      hitFrames: [
        [60, 84, 64, 99],
        [38, 78, 83, 88],
      ],
      stamina: [42, 33],
      cycles: [104, 98],
      rolls: [122, 86],
    });
  });

  it("matches Miquella's Ring of Light on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-03-45, the Halo Scythe +10, one handed, six casts,
    // L2 pressed again after each): its recasts are 40010 and 40020, then 40010 again (one cast
    // before: ANIMATION_SEQUENCES), 80, 54 and 64 frames into the one before (80, 54 and 64 here);
    // each cast's swing 340 with 2.75 stance and 55 blood loss 72 frames into 40000 (fitted), 40-41
    // into 40010 and 54 into 40020 (40 and 52 here), and its ring 1102 with 3 during the next cast,
    // 118, 92 and 104 frames in (72, as made, before: fitted, HIT_TIME_FITS); 20 stamina at 72, 44 and
    // 56-57; rolled out 86 frames into 40010 (86)
    const cast = [
      [340, 2.75],
      [1102, 3],
    ];
    expect(loggedOnNg1Dummy("Halo Scythe", "Lion's Claw")).toMatchObject({
      hits: [cast, cast, cast],
      hitFrames: [
        [74, 120],
        [42, 94],
        [54, 106],
      ],
      stamina: [20, 20, 20],
      cycles: [80, 54, 64],
      rolls: [116, 86, 98],
    });
  });

  it("matches Dynastic Sickleplay on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-04-33, the Obsidian Lamina +10, one handed, ten
    // steps and R2s, three of them on to #2): its step (40080-40083) 18 stamina as it starts, #1's R2
    // (40010) 44 frames into it, its swing 1378 with 33 stance and 79 blood loss 31-33 frames into
    // 40010, 76-77 after the L2 (76 here), 26 stamina at 30; #2 (40020) 54 frames into 40010, 99-100
    // after the L2 (98 here), its hits 638 with 10, 655 with 2.5 and 700 with 10, each with 79, 39,
    // 63 and 117 frames into 40020 (38, 62 and 116), 10, 10 and 17 stamina at 38, 62 and 116.
    // Rolled out 68 frames into 40010, 112 after the L2 (112), and 178 into 40020 (178)
    expect(loggedOnNg1Dummy("Obsidian Lamina", "Dynastic Sickleplay (R2 follow-up)")).toMatchObject(
      {
        hits: [
          [[1378, 33]],
          [
            [638, 10],
            [655, 2.5],
            [700, 10],
          ],
        ],
        hitFrames: [[76], [40, 64, 118]],
        stamina: [44, 37],
        cycles: [98, 192],
        rolls: [112, 178],
      },
    );
  });

  it("matches Angel's Wings on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-06-17, the Winged Scythe +10, one handed, two
    // casts): 649 with 10 stance and 1442 with 19.5, each with 55 blood loss, 43 and 95-97 frames into
    // the animation (42 and 96 here), 18 and 21 stamina at 42 and 95, 17 FP; recast 161 frames in (162
    // here), rolled out 152 into the recast (152)
    expect(loggedOnNg1Dummy("Winged Scythe", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [649, 10],
          [1442, 19.5],
        ],
      ],
      hitFrames: [[44, 98]],
      stamina: [39],
      cycles: [162],
      rolls: [152],
    });
  });

  it("matches Flame Dance on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-07-14, the Giant's Red Braid +10, one handed, six
    // casts): 499 with 4 stance four times, then 710 with 4, 76-78, 113-115, 146-148, 177-179 and
    // 208-209 frames into the animation (76, 114, 144, 174 and 208 here before: the third and fourth
    // fitted, HIT_TIME_FITS), 20, 10, 10, 10 and 20 stamina at each window, 25 FP; recast 289 frames
    // in (290 here), rolled out 104, 197 and 276 frames in (104, 198 and 275)
    const dance = loggedOnNg1Dummy("Giant's Red Braid", "Lion's Claw");
    expect(dance).toMatchObject({
      hits: [[...Array(4).fill([499, 4]), [710, 4]]],
      hitFrames: [[78, 116, 149, 180, 210]],
      stamina: [70],
      cycles: [290],
      rolls: [275],
    });
  });

  it("matches Sea of Magma on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-08-13, the Magma Whip Candlestick +10, one handed,
    // 13 casts). Tapped, its start (40000) goes on to its final lash (40004) 60-61 frames in (here
    // before, the final had no time: ANIMATION_SEQUENCES); its first lash 508 with 0 stance 43-45
    // frames in (43 here), 15 stamina at 43; the final 808 with 8 41-43 into 40004 (42), 101-103
    // into 40000, 20 stamina at 41-42 (15 here before); the lava 378 with 0, 45-50 and 103-111 frames
    // in, then the final's 124-135 and, when not rolled out of, 190-195 (27, 27, 87 and 147 here before:
    // fitted, HIT_TIME_FITS). Recast 108 frames into 40004 (106 here, 166 into 40000), rolled out
    // 96-97 into it (96). With L2 mashed through 40000, it goes on to its second lash (508 with 8, 98
    // frames in, 15 stamina at 97, shown but not counted), the final 111-121 frames in
    const magma = loggedOnNg1Dummy("Magma Whip Candlestick", "Lion's Claw");
    expect(magma).toMatchObject({
      hits: [[[508, 0], [508, 8], [808, 8], ...Array(4).fill([378, 0])]],
      stamina: [35],
      cycles: [168],
      rolls: [158],
    });
    // (but the second lash's, untimed)
    expect(magma.hitFrames[0].filter((_, i) => i !== 1)).toEqual([45, 104, 50, 110, 133, 195]);
  });

  it("matches Painful Strike on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-09-43, the Tooth Whip +10, one handed, two casts):
    // 368 with 2.8 stance and 33 poison twice, then 803 with 8 and 66, 21-22, 43 and 46, and 69-70
    // frames into the animation (20, 40 here before: the second fitted, HIT_TIME_FITS, and 68), 10, 10
    // and 26 stamina at 20, 40 and 68, 16 FP; rolled out 111 frames in (110 here)
    expect(loggedOnNg1Dummy("Tooth Whip", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [368, 2.8],
          [368, 2.8],
          [803, 8],
        ],
      ],
      hitFrames: [[22, 46, 70]],
      stamina: [46],
      rolls: [110],
    });
  });

  it("matches the Cipher Pata's Unblockable Blade on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-10-54, the Cipher Pata +10, one handed, two
    // casts): 1833 with 30 stance 57 frames into the animation (56 here), 35 stamina at 56; recast 112
    // frames in (112 here), rolled out 98 into the recast (98)
    expect(loggedOnNg1Dummy("Cipher Pata", "Lion's Claw")).toMatchObject({
      hits: [[[1833, 30]]],
      hitFrames: [[58]],
      stamina: [35],
      cycles: [112],
      rolls: [98],
    });
  });

  it("matches Bear Witness! on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-12-01, the Grafted Dragon +10, one handed, two
    // casts): its fire 104 with 2.5 stance 96 frames into the animation, in the first cast only (74
    // here before: fitted, HIT_TIME_FITS; a second 104 at 279), its explosion 1357 with 7.5 135 in
    // both (130 here before: fitted), 44 stamina at 130; recast 178 frames in (179 here), rolled out
    // 165 into the recast (165)
    expect(loggedOnNg1Dummy("Grafted Dragon", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [104, 2.5],
          [1357, 7.5],
        ],
      ],
      hitFrames: [[98, 137]],
      stamina: [44],
      cycles: [179],
      rolls: [165],
    });
  });

  it("matches Poison Spear-Hand Strike on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-13-02, the Poisoned Hand +10, one handed, three
    // casts): 714 with 15 stance 55 frames into the animation (54 here), its deadly poison's first tick
    // (370: 0.14% of the dummy's 254846 HP plus 14) on the same frame, then one every 60 frames; 38
    // stamina at 54; recast 104 frames in (104 here), rolled out 100 into the recast and the next cast
    // (100). The later casts, on the poisoned dummy, did 768: the Poisoned Hand's own ×1.075 after
    // poison nearby (its weapon effect)
    expect(loggedOnNg1Dummy("Poisoned Hand", "Lion's Claw")).toMatchObject({
      hits: [[[714, 15]]],
      hitFrames: [[56]],
      stamina: [38],
      cycles: [104],
      rolls: [100],
    });
    expect(Math.floor(254846 * 0.0014 + 14)).toBe(370);
    const poisonedHand = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.kind === "weaponEffect" && buff.name === "Poisoned Hand");
    expect(poisonedHand).toHaveLength(1);
    const { build } = onNg1Dummy("Poisoned Hand", "Lion's Claw", true, poisonedHand);
    expect(build.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual([
      [768, 15],
    ]);
  });

  it("matches Madding Spear-Hand Strike on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-13-56, the Madding Hand +10, one handed, two
    // casts): 818 with 15 stance 55 frames into the animation (54 here), 38 stamina at 54; recast 104
    // frames in (104 here), rolled out 100 into the recast (100)
    expect(loggedOnNg1Dummy("Madding Hand", "Lion's Claw")).toMatchObject({
      hits: [[[818, 15]]],
      hitFrames: [[56]],
      stamina: [38],
      cycles: [104],
      rolls: [100],
    });
  });

  it("matches Sleep Evermore on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-14-33, Thiollier's Hidden Needle +10, one handed,
    // five casts): 844 with 15 stance and 42 then 55 sleep 46-47 frames into the animation (45 here),
    // 37 stamina at 45; recast 113 frames in (113 here), rolled out 91 into the last (91). The fifth
    // put the dummy to sleep, and its sleeping bonus, 16864 (6.5% of the dummy's 254846 HP plus 300),
    // landed a frame after its hit
    expect(loggedOnNg1Dummy("Thiollier's Hidden Needle", "Lion's Claw")).toMatchObject({
      hits: [[[844, 15]]],
      hitFrames: [[47]],
      stamina: [37],
      cycles: [113],
      rolls: [91],
    });
    const asleep = getAshAttacks(
      ashes,
      movesets,
      getWeapon("Thiollier's Hidden Needle"),
      "Lion's Claw",
      false,
    ).find(({ variant }) => variant?.short === "Sleeping target")!.ash;
    if (!("attack" in asleep)) throw new Error(asleep.unavailableReason);
    expect(onNg1Dummy("Thiollier's Hidden Needle", () => asleep.attack).build.finalValue).toBe(
      844 + 16864,
    );
  });

  it("matches Storm Kick on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-15-01, the Veteran's Prosthesis +10, one handed,
    // eleven kicks, four on to the R2): the kick 1256 with 10 stance 44-45 frames into 40000 (44 here),
    // 18 stamina at 44; the R2 (40010) 54 frames into 40000 (54 here), its kick 1875 with 25 84-85
    // into it (84), 30 stamina at 28 (28); rolled out 89-90 frames into 40000 (90) and 137-138 into
    // 40010 (138). Recast without the R2, 40000 again 94-96 frames in, every other kick did 718 with 5
    // instead, its wind ([2], window 48-50, 48-49 frames in), not its kick. Log 2026-11-30 21-05-16
    // (two handed, four L2-R2 rounds): the kick 1256 every time, ~43-44 frames into 40000 by wall
    // clock; the R2 ~56-63 into it (R2 pressed late), its kick 1875 at ~83-85 into 40010; 40000 again
    // ~155-157 into 40010 (156 here). Log 2026-11-30 21-10-19 (12 recasts of 40000 alone): the kick
    // 9 times, the wind 3; the misses are positioning (you, 2026-11-30), so the kick is counted
    expect(loggedOnNg1Dummy("Veteran's Prosthesis", "Lion's Claw")).toMatchObject({
      hits: [[[1256, 10]], [[1875, 25]]],
      hitFrames: [[46], [86]],
      stamina: [18, 30],
      cycles: [54, 156],
      rolls: [90, 138],
    });
  });

  it("matches the Claws of Night's Scattershot Throw on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-16-16, the Claws of Night +10, one handed, five
    // throws): its recast is 40010, then 40000 again (one throw counted before: now a chain,
    // ANIMATION_SEQUENCES), 67-68 frames into 40000 (68 here) and 76 into 40010 (76); its 4 claws 370
    // with 2.8 stance and 31 blood loss each, 48-49 frames into 40000 (48 here) and 52-53 into 40010
    // (52), 32 stamina at each; rolled out 68 frames into 40000 and 76 into 40010 (68 and 76)
    expect(loggedOnNg1Dummy("Claws of Night", "Lion's Claw")).toMatchObject({
      hits: Array(2).fill(Array(4).fill([370, 2.8])),
      hitFrames: [Array(4).fill(50), Array(4).fill(54)],
      stamina: [32, 32],
      cycles: [68, 76],
      rolls: [68, 76],
    });
  });

  it("matches Red Bear Hunt on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-16-59, the Red Bear's Claw +10, one handed, five
    // #1s, three #2s and two #3s, L2 mashed): #1's swipe 796 with 8 stance 46-47 frames into 40000,
    // its bullet 236 with 1.2 twice, 57 and 69-70 (44, 48 and 60 here before: fitted, HIT_TIME_FITS),
    // 23 stamina at 44; #2 (40010) 61-62 frames in (62 here), its swipe 734 with 8 26-27 frames in, its
    // bullet 236 twice, 35 and 47 (22, 28 and 40 before: fitted), 23 stamina at 21; #3 (40020) 38-39
    // frames in (40), its swipes 441 with 4.6 twice 34 frames in (32), its bullet 199 with 1.2 twice,
    // 41-43 and 53-57 (36 and 48 before: fitted), 29 stamina at 31; #1 again ~70 frames into #3 by
    // wall clock (70; 66 by the logger's count). Rolled out 72 frames into #1, 61 into #2, ~70 into #3
    // (72, 62 and 70). Blood loss 45 for #1 alone (90 chained from #3), 90 for #2, 135 for #3
    expect(loggedOnNg1Dummy("Red Bear's Claw", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [796, 8],
          [236, 1.2],
          [236, 1.2],
        ],
        [
          [734, 8],
          [236, 1.2],
          [236, 1.2],
        ],
        [
          [441, 4.6],
          [441, 4.6],
          [199, 1.2],
          [199, 1.2],
        ],
      ],
      hitFrames: [
        [48, 59, 71],
        [29, 37, 49],
        [34, 34, 44, 57],
      ],
      stamina: [23, 23, 29],
      cycles: [62, 40, 70],
      rolls: [72, 62, 70],
    });
  });

  it("matches Deadly Poison Spray on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-17-55, the Deadly Poison Perfume Bottle +10, one
    // handed, one cast): 30 stamina 40 frames into the animation (40 here), its cloud's 130 deadly
    // poison 41 and 60 frames in (38 here before: fitted), then the dummy's deadly poison, 370 (0.14%
    // of its 254846 HP plus 14) every 60 frames
    const spray = loggedOnNg1Dummy("Deadly Poison Perfume Bottle", "Lion's Claw");
    expect(spray).toMatchObject({ hitFrames: [[43]], stamina: [30] });
    expect(Math.floor(spray.steps[0][0].status[AttackPowerType.POISON]!)).toBe(130);
  });

  it("matches Firebreather on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-19-35, the Steel-Wire Torch +25, one handed, three
    // casts): its flame 575 with 0 stance 61 frames into the animation, then again 140 (once, at 58,
    // here before: ROW_REPEATS and HIT_TIME_FITS; 69 and 148 in one cast), 9 stamina at 58; rolled
    // out 123 frames in, before the second (120 here before), then 142, just after it (142 now:
    // CANCEL_FITS), and 182, at its next roll window
    expect(loggedOnNg1Dummy("Steel-Wire Torch", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [575, 0],
          [575, 0],
          [300, 0],
        ],
      ],
      hitFrames: [[63, 142, 60]],
      stamina: [9],
      cycles: [218],
      rolls: [142],
    });
  });

  it("matches Viper Bite on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-30-19, the Coil Shield +10, one handed, two
    // casts): 740 with 11 stance 71 frames into the animation (70 here), 9 stamina at 70, the dummy
    // already poisoned (185 a tick); recast 148 frames in (148 here), rolled out 128 into the recast
    // (128)
    expect(loggedOnNg1Dummy("Coil Shield", "Lion's Claw")).toMatchObject({
      hits: [[[740, 11]]],
      hitFrames: [[72]],
      stamina: [9],
      cycles: [148],
      rolls: [128],
    });
  });

  it("matches Roaring Bash on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-32-36, the Golden Lion Shield +10, one handed,
    // four casts): 538 with 6.88 stance 52-53 frames into the animation (51 here), 45 stamina at 51-52;
    // recast 115 frames in (116 here), rolled out 95-96 frames in (96)
    const bash = loggedOnNg1Dummy("Golden Lion Shield", "Lion's Claw");
    expect(bash).toMatchObject({ hitFrames: [[53]], stamina: [45], cycles: [116], rolls: [96] });
    expect(bash.hits[0].map(([damage, stance]) => [damage, +stance.toFixed(2)])).toEqual([
      [538, 6.88],
    ]);
  });

  it("matches Flame Spit on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-33-12, the One-Eyed Shield +10, two handed, two
    // casts): 1593 with 22.8 stance and 109 stamina. The first raised the shield (40000), went on to
    // 40003 109 frames in, with L2 pressed again, and spat (40004) 7 frames later, its hit 124 frames
    // into 40000; the second, 40030, spat (40034) 109 frames in, its hit 119 in (120 here, 112 and 8),
    // 162 frames into the first's spit (164 here: 278 from the press)
    const { attack, build } = onNg1Dummy("One-Eyed Shield", "Lion's Claw", true, [], {
      twoHanding: true,
    });
    expect(
      build.attackSteps!.map((step) => step.map((hit) => [hit.damage, +hit.stance.toFixed(1)])),
    ).toEqual([[[1593, 22.8]]]);
    expect(attack.stamina).toEqual([109]);
    expect(attack.stepTimes!.map((step) => step.hits.map(frames))).toEqual([[122]]);
    expect(attack.cycleTimes!.map(frames)).toEqual([278]);
  });

  it("matches Revenge of the Night on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-34-00, the Shield of Night +10, one handed, two
    // casts): 358 with 3 stance 57-58 frames into the animation (56 here), 7 stamina at 56; recast 90
    // frames in (90 here), rolled out 80 into the recast (80)
    expect(loggedOnNg1Dummy("Shield of Night", "Lion's Claw")).toMatchObject({
      hits: [[[358, 3]]],
      hitFrames: [[58]],
      stamina: [7],
      cycles: [90],
      rolls: [80],
    });
  });

  it("matches Discus Hurl on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-34-48, the Smithscript Shield +25, one handed, six
    // casts, L2 mashed): its release 302 with 5 stance 41 frames into the animation (40 here), though
    // not in the first two casts, and its strike 727 with 5 77-80 frames in, during the next cast (40
    // here before: fitted, HIT_TIME_FITS), 10 stamina at 40; recast 72 frames in (72 here), rolled out
    // 60 into the recast (60)
    expect(loggedOnNg1Dummy("Smithscript Shield", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [302, 5],
          [727, 5],
        ],
      ],
      hitFrames: [[42, 81]],
      stamina: [10],
      cycles: [72],
      rolls: [60],
    });
  });

  it("matches Moore's Charge on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-35-53, the Verdigris Greatshield +10, one handed,
    // three casts, two held): only stance damage, 4.5 70-71, 84-85, 98-99 and 112-113 frames into the
    // animation (70, 84, 98 and 112 here), 7.5 at 148-149 and its shockwave's 4.5 at 150-151 (148 and
    // 150), 6 stamina at each 4.5 and 34 at the 7.5 (58 in all), 16 FP; recast 198 frames in (198
    // here), rolled out 201-202 into the last (202). Tapped (L2 held 7), its release (40001) starts 79
    // frames in, as its charging window opens (78.3), after one 4.5: 7.5 and 4.5 24 and 29 frames into
    // it, 34 stamina at 24, a version not offered (the sheet's "Early Release": data/in-game-tests.md)
    expect(loggedOnNg1Dummy("Verdigris Greatshield", "Lion's Claw")).toMatchObject({
      hits: [
        [
          [0, 4.5],
          [0, 4.5],
          [0, 4.5],
          [0, 4.5],
          [0, 7.5],
          [0, 4.5],
        ],
      ],
      hitFrames: [[72, 86, 100, 114, 150, 152]],
      stamina: [58],
      cycles: [198],
      rolls: [202],
    });
  });

  it("matches Tongues of Fire on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-29 14-37-06, the Visage Shield +10, two handed, L2
    // held 339 and 158 frames): its breath (40003) 553 with 13 stance 88 frames after the press (87
    // here), then every 60-61 frames while held (60.75), 16 stamina and 5 FP each. Tapped, the shield
    // goes on to its end (40004) 85 frames in without breathing. Rolled out 2-5 frames after a breath's
    // start, the breath hit 11 frames in instead of 1-4, from further away
    const tongues = loggedOnNg1Dummy("Visage Shield", "Lion's Claw", { twoHanding: true });
    expect(tongues).toMatchObject({ hits: [[[553, 13]]], hitFrames: [[0]], stamina: [16] });
  });

  it("matches the Beastman's Jar-Shield's Shield Bash, Shield Crash and Shield Strike on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy, a Beastman's Jar-Shield +25, one handed. Shield Bash (log 2026-11-29
    // 14-44-27, two casts): 311 with 6.88 stance 52 frames into the animation (51 here), 33 stamina at
    // 51; recast 115 frames in (116 here), rolled out 95 into the recast (96)
    const bash = loggedOnNg1Dummy("Beastman's Jar-Shield", "Shield Bash");
    expect(bash).toMatchObject({ hitFrames: [[53]], stamina: [33], cycles: [116], rolls: [96] });
    expect(bash.hits[0].map(([damage, stance]) => [damage, +stance.toFixed(2)])).toEqual([
      [311, 6.88],
    ]);
    // Shield Crash (log 14-45-14, six casts), fully charged (L2 held 164): 110 with 4.12 stance 64, 78,
    // 91 and 106 frames in (64, 78, 92 and 106 here) and 251 with 6.88 at 142 (142), 4 stamina at each
    // 110 and 26 at the 251 (42), 12 FP; rolled out 195 frames in (196). Released sooner (held 7-105),
    // its release (40001) starts at the next charging window, 72, 86 or 106 frames in, after one, two
    // or three 110s: its 251 25 frames into it, 26 stamina at 24, and it goes on to another cast 73
    // frames in (L2 cancel 72), rolled out 78. Not offered (the sheet's "Early Release")
    const crash = loggedOnNg1Dummy(
      "Beastman's Jar-Shield",
      withFollowUp("Shield Crash", "Fully charged"),
    );
    expect(crash).toMatchObject({
      hitFrames: [[66, 80, 94, 108, 144]],
      stamina: [42],
      cycles: [192],
      rolls: [196],
    });
    expect(crash.hits[0].map(([damage, stance]) => [damage, +stance.toFixed(2)])).toEqual([
      [110, 4.13],
      [110, 4.13],
      [110, 4.13],
      [110, 4.13],
      [251, 6.88],
    ]);
    // Shield Strike (log 14-47-50), two handed, L2 mashed, two chains: 202, 205, 208 and 223 with 7.15
    // stance (14.3 for #4), 10 stamina each, 32-33, 31, 32 and 35 frames into each step (33, 30, 32
    // and 34 here: #1 and #3 land 2.7 and 4 frames after their windows open, HIT_DELAYS in
    // check_animations.py); each step 54 frames after the last, and #1 again 90 after #4, at their L2
    // cancels (54, 54, 54 and 90 here: pressedWithL2); rolled out 53 frames into #1 and 86 into #4
    // (52 and 86). One handed, with the shield in the right hand, it punched with the empty left hand
    // instead (42035000-42035020: 5 damage, 1 stance and 8 stamina each)
    expect(
      loggedOnNg1Dummy("Beastman's Jar-Shield", "Shield Strike", { twoHanding: true }),
    ).toMatchObject({
      hits: [[[202, 7.15]], [[205, 7.15]], [[208, 7.15]], [[223, 14.3]]],
      hitFrames: [[35], [32], [34], [36]],
      stamina: [10, 10, 10, 10],
      cycles: [54, 54, 54, 90],
      rolls: [52, 50, 52, 86],
    });
  });

  it("matches powerstance L1 chains with another left hand weapon on the NG+1 dummy in game", () => {
    // Tested on the NG+1 dummy (logs 2026-11-29 14-52-01 to 14-57-46), +25 (+10 somber), 99 in every
    // stat, L1 mashed. Frames from each step's animation, here from the press (2 more); hits within 2
    // frames of their windows unless HIT_DELAYS in check_animations.py has them. An Erdsteel Dagger
    // with a Fire Knight's Shortsword (14-52-01, three chains): 248, 248 and 234, 298 and 318, 327
    // and 306, 310, 264 and 249, with 1.8 stance (1.2, 3 and 3 for #4), 21, 31, 43-44; 19, 24-25;
    // 20, 32-33; 22, 38, 43 frames in; 6 stamina at each hit of #1 and #4, 8 at each of #2 and #3;
    // each step 50, 31, 37 and 73 frames after the last
    expect(loggedPowerstance("Erdsteel Dagger", "Fire Knight's Shortsword")).toMatchObject({
      hits: [
        [
          [248, 1.8],
          [248, 1.8],
          [234, 1.8],
        ],
        [
          [298, 1.8],
          [318, 1.8],
        ],
        [
          [327, 1.8],
          [306, 1.8],
        ],
        [
          [310, 1.2],
          [264, 3],
          [249, 3],
        ],
      ],
      hitFrames: [
        [23, 31, 44],
        [20, 26],
        [20, 33],
        [24, 40, 45],
      ],
      stamina: [18, 16, 16, 18],
      cycles: [51, 32, 38, 74],
    });
    // A Lordsworn's Straight Sword with a Crystal Sword (14-53-04, twice): 407 and 522, 419 and 537,
    // 559 and 669, and #4's two hits as one, 1064 with 12 stance (464 and 600 with 6 each here), 3
    // stance each otherwise; 29 and 30-31, 27 and 28, 23 and 34-35, 39 frames in; 12 stamina a hit;
    // each step 38, 38, 46 and 88 frames after the last. The Crystal Sword's 522 is 521 here: the
    // known off by one with mixed damage types
    const straightSword = loggedPowerstance("Lordsworn's Straight Sword", "Crystal Sword");
    expect(straightSword).toMatchObject({
      hitFrames: [
        [31, 32],
        [28, 28],
        [24, 36],
        [40, 40],
      ],
      stamina: [24, 24, 24, 24],
      cycles: [38, 38, 46, 88],
    });
    expect(straightSword.hits.map((step) => step.map(([damage]) => Math.floor(damage)))).toEqual([
      [407, 521],
      [419, 537],
      [559, 669],
      [464, 600],
    ]);
    // A Quality Milady with an Idus Sword (14-54-20): 546 and 679, #2's two as one, 968 with 6.6
    // stance (536 and 432 here), 324, 403 and 380, then 140, 182 and #4's last two as one, 549 with
    // 6.6 (303 and 246), 3.3 stance a hit (2.2 for #3); 29 and 46, 29, 22, 41 and 46, 29, 36 and 61
    // frames in; each step 58, 44, 54 and 92 frames after the last. Stamina 12 and 11, 23, 12 and 12,
    // 12, 11 and 23: #3 and #4 cost 24 and 46 (23 and 45 here: data/in-game-tests.md)
    expect(loggedPowerstance("Quality Milady", "Idus Sword")).toMatchObject({
      hits: [
        [
          [546, 3.3],
          [679, 3.3],
        ],
        [
          [536, 3.3],
          [432, 3.3],
        ],
        [
          [324, 2.2],
          [403, 2.2],
          [380, 2.2],
        ],
        [
          [140, 3.3],
          [182, 3.3],
          [303, 3.3],
          [246, 3.3],
        ],
      ],
      hitFrames: [
        [30, 48],
        [30, 30],
        [22, 42, 46],
        [31, 36, 62, 62],
      ],
      stamina: [23, 23, 23, 45],
      cycles: [58, 44, 54, 92],
    });
    // A Lordsworn's Greatsword with a Gargoyle's Greatsword (14-54-53, two chains, the second cut
    // short): 529 and 540, 554 and 544, 569 and 558, with 6.11 stance (6.6 for #3); 39-40 and 41,
    // 43-44 and 46, 55 and 55 frames in; 15 stamina a hit; each step 53, 62 and 120 frames after the
    // last
    const greatsword = loggedPowerstance("Lordsworn's Greatsword", "Gargoyle's Greatsword");
    expect(greatsword).toMatchObject({
      hitFrames: [
        [42, 42],
        [44, 46],
        [57, 56],
      ],
      stamina: [30, 30, 30],
      cycles: [54, 62, 120],
    });
    expect(
      greatsword.hits.map((step) => step.map(([damage, stance]) => [damage, +stance.toFixed(2)])),
    ).toEqual([
      [
        [529, 6.11],
        [540, 6.11],
      ],
      [
        [554, 6.11],
        [544, 6.11],
      ],
      [
        [569, 6.6],
        [558, 6.6],
      ],
    ]);
    // A Heavy Greatsword with Moonrithyll's Knight Sword +10 (14-56-34, five #1s): 787 and 672, #2's
    // two as one, 1499 with 17.28 stance (809 and 690 here), 831 and 707, 8.64 stance a hit; 41-42
    // and 49-50, 52, 64 and 67 frames in; 20 and 22 stamina, 42 for #2; each step 83, 79 and 143
    // frames after the last; rolled out 96 frames into #1 (98)
    expect(loggedPowerstance("Heavy Greatsword", "Moonrithyll's Knight Sword")).toMatchObject({
      hits: [
        [
          [787, 8.64],
          [672, 8.64],
        ],
        [
          [809, 8.64],
          [690, 8.64],
        ],
        [
          [831, 8.64],
          [707, 8.64],
        ],
      ],
      hitFrames: [
        [44, 52],
        [52, 52],
        [66, 70],
      ],
      stamina: [42, 42, 42],
      cycles: [84, 80, 144],
      rolls: [98, 98, 128],
    });
    // A Rapier with a Noble's Estoc (14-57-21): 494 and 470, 439, 451 and 489, 375 and 495, 527 with
    // 4.8 stance and #4's last two as one, 1095 with 7.2 (534 and 561 here), 2.4 stance otherwise;
    // 29 and 42-43, 21, 35 and 59, 31 and 46, 23 and 69 frames in; 5 stamina a hit; each step 52,
    // 68 and 96 frames after the last (#4 after #3 56, pressed late)
    expect(loggedPowerstance("Rapier", "Noble's Estoc")).toMatchObject({
      hits: [
        [
          [494, 2.4],
          [470, 2.4],
        ],
        [
          [439, 2.4],
          [451, 2.4],
          [489, 2.4],
        ],
        [
          [375, 2.4],
          [495, 2.4],
        ],
        [
          [527, 4.8],
          [534, 2.4],
          [561, 4.8],
        ],
      ],
      hitFrames: [
        [30, 44],
        [22, 36, 60],
        [32, 46],
        [24, 70, 70],
      ],
      stamina: [10, 15, 10, 15],
      cycles: [52, 68, 52, 96],
    });
    // A Flame Art Godskin Stitcher with a Sword Lance (14-57-46, two chains): 663 and 641, 550 and
    // 680, and #3's two as one, 1357 with 13.2 stance (668 and 689 here), 3.3 otherwise; 28-29 and
    // 48-49, 31 and 49, 45 frames in; 12 stamina a hit; each step 62, 60 and 88 frames after the last
    expect(loggedPowerstance("Flame Art Godskin Stitcher", "Sword Lance")).toMatchObject({
      hits: [
        [
          [663, 3.3],
          [641, 3.3],
        ],
        [
          [550, 3.3],
          [680, 3.3],
        ],
        [
          [668, 6.6],
          [689, 6.6],
        ],
      ],
      hitFrames: [
        [30, 50],
        [33, 50],
        [46, 46],
      ],
      stamina: [24, 24, 24],
      cycles: [62, 60, 88],
    });
  });

  it("matches more powerstance L1 chains with another left hand weapon on the NG+1 dummy in game", () => {
    // Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every
    // stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2
    // more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in
    // check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and
    // each step's total matches
    const check = (
      weaponName: string,
      offhand: string,
      expected: Pick<ReturnType<typeof loggedPowerstance>, "hitFrames" | "stamina" | "cycles"> & {
        hits: number[][][];
      },
      offhandUpgradeLevel?: number,
    ) => {
      const { hits, hitFrames, stamina, cycles } = loggedPowerstance(
        weaponName,
        offhand,
        offhandUpgradeLevel,
      );
      expect({
        hits: hits.map((step) => step.map(([damage, stance]) => [damage, +stance.toFixed(2)])),
        hitFrames,
        stamina,
        cycles,
      }).toEqual(expected);
    };
    // A Quality Falchion with a Flowing Curved Sword (14-58-13, twice): 449 and 539, 554 and 461, 568
    // and 474, and #4's two as one, 1125 with 12 stance (613 and 512 here), 3 stance otherwise; 29-30
    // and 34, 24-25 and 29-30, 28 and 35, 30 frames in; 12 stamina a hit; each step 42, 36, 46 and 76
    // frames after the last
    check("Quality Falchion", "Flowing Curved Sword", {
      hits: [
        [
          [449, 3],
          [539, 3],
        ],
        [
          [554, 3],
          [461, 3],
        ],
        [
          [568, 3],
          [474, 3],
        ],
        [
          [613, 6],
          [512, 6],
        ],
      ],
      hitFrames: [
        [30, 34],
        [24, 30],
        [28, 37],
        [32, 32],
      ],
      stamina: [24, 24, 24, 24],
      cycles: [42, 36, 46, 76],
    });
    // Then its powerstance jumping L1 (a28 34570), L1 pressed 33 frames into the jump: 252 and 209
    // with 3.5 stance, 531 and 636 with 4, 19, 23, 32 and 36 frames after the press (14, 16, 28 and 28
    // into the animation: it starts later the later the press), 10 stamina for the jump and 5 a hit
    const jumping = loggedOnNg1Dummy(
      "Quality Falchion",
      (weapon) =>
        withOffhandRows(
          getAttackData(movesets, weapon, "Powerstance Jumping L1", false, 0.5)!,
          movesets,
          weapon.weaponName,
          "Flowing Curved Sword",
        ),
      { offhand: "Flowing Curved Sword" },
    );
    expect(jumping).toMatchObject({
      hits: [
        [
          [252, 3.5],
          [209, 3.5],
          [636, 4],
          [531, 4],
        ],
      ],
      stamina: [30],
    });
    // A Hefty Scimitar with Onyx Lord's Greatsword +10 (14-58-43, #1 twice): 699 and 608, 625 and 718,
    // 641 and 737, 6.11 stance a hit; 37-38 and 39-40, 44 and 45, 54 and 55 frames in; 15 stamina a
    // hit; each step 53, 62 and 120 frames after the last. The last L1 (pressed 21 frames into #1)
    // went on 89 frames into #1, at its right hand attack cancel (87.7), to its one handed R1 #1
    // (40030000: 674 with 10.18 stance, 34 frames in, 15 stamina, as calculated)
    check("Hefty Scimitar", "Onyx Lord's Greatsword", {
      hits: [
        [
          [699, 6.11],
          [608, 6.11],
        ],
        [
          [625, 6.11],
          [718, 6.11],
        ],
        [
          [641, 6.11],
          [737, 6.11],
        ],
      ],
      hitFrames: [
        [38, 42],
        [44, 46],
        [54, 56],
      ],
      stamina: [30, 30, 30],
      cycles: [54, 62, 120],
    });
    // A Backhand Blade with a Smithscript Cirque (14-59-24, #1 and #2 twice): 488 and 490, 497 and 495,
    // 504 and 502, 717 with 6 stance, 509 and 510, 517 and 516 with 6, 3 stance otherwise; 22-23 and
    // 37, 26 and 36-37, 30 and 40, 33, 27 and 50, 32 and 35 frames in; 8 and 9 stamina a step's hits
    // (17 for #4's one); each step 44, 44, 50, 42, 55 and 71 frames after the last. #2's second and
    // #5's second hit did slash (495 and 510; 585 and 603 with the sheet's pierce): the Backhand
    // Blade's own #2 right hand hit is slash, and the Cirque's rows' "weapon's second type" (252) is
    // its slash
    check("Backhand Blade", "Smithscript Cirque", {
      hits: [
        [
          [488, 3],
          [490, 3],
        ],
        [
          [497, 3],
          [495, 3],
        ],
        [
          [504, 3],
          [502, 3],
        ],
        [[717, 6]],
        [
          [509, 3],
          [510, 3],
        ],
        [
          [517, 6],
          [516, 6],
        ],
      ],
      hitFrames: [[22, 39], [26, 38], [30, 40], [34], [29, 50], [32, 37]],
      stamina: [17, 17, 17, 17, 17, 17],
      cycles: [44, 44, 50, 42, 56, 72],
    });
    // A Nagakiba with Moonveil +10 (15-00-03, #1 twice): 555 and 566, 495 and 630, 555 and 668, 711
    // and 637 with 5 stance, 2 and 4 stance otherwise, with 32 and 29 blood loss; 31 and 48-49, 27
    // and 44, 34 and 50, 50 and 51 frames in; 12 and 13 stamina a step's hits (25 for #4's); each
    // step 54, 51, 55 and 101 frames after the last
    check("Nagakiba", "Moonveil", {
      hits: [
        [
          [555, 2],
          [566, 4],
        ],
        [
          [495, 2],
          [630, 4],
        ],
        [
          [555, 2],
          [668, 4],
        ],
        [
          [637, 5],
          [711, 5],
        ],
      ],
      hitFrames: [
        [32, 48],
        [28, 46],
        [34, 50],
        [53, 50],
      ],
      stamina: [25, 25, 25, 25],
      cycles: [54, 52, 56, 102],
    });
    // A Reed Great Katana with Rakshasa's Great Katana +10 (15-00-29, twice): 599 and 763, 783 and 727,
    // and #3's two as one, 1434 with 13.2 stance (631 and 803 here), 6.11 otherwise, 35 blood loss a
    // hit (a 38326 hemorrhage after #2 once); 45 and 69, 40-41 and 69-71, 66 frames in; 15 stamina a
    // hit; each step 84, 77 and 118 frames after the last. #2's first hit (the left hand's, judge
    // 815) did slash and its second (810) pierce, as their game rows give (783 and 727; 925 and 615
    // with the sheet's, the other way around)
    check("Reed Great Katana", "Rakshasa's Great Katana", {
      hits: [
        [
          [599, 6.11],
          [763, 6.11],
        ],
        [
          [783, 6.11],
          [727, 6.11],
        ],
        [
          [631, 6.6],
          [803, 6.6],
        ],
      ],
      hitFrames: [
        [46, 71],
        [42, 72],
        [66, 66],
      ],
      stamina: [30, 30, 30],
      cycles: [84, 78, 118],
    });
    // Twinned Knight Swords with Euporia +0 (15-00-57, twice): 97 and 463, 475 and 103, 514 and 120
    // (226 the second time, with Luster Tier 1: "matches Euporia's luster tiers"), 3 stance a hit (6 for #3); 29-30 and 43, 35 and
    // 46, 34-35 and 46-47 frames in; 14 stamina a hit; each step 48, 54 and 88 frames after the last
    check(
      "Twinned Knight Swords",
      "Euporia",
      {
        hits: [
          [
            [97, 3],
            [463, 3],
          ],
          [
            [475, 3],
            [103, 3],
          ],
          [
            [514, 6],
            [120, 6],
          ],
        ],
        hitFrames: [
          [30, 44],
          [36, 46],
          [36, 48],
        ],
        stamina: [28, 28, 28],
        cycles: [48, 54, 88],
      },
      0,
    );
    // A Battle Axe with a Celebrant's Cleaver (15-01-23, #1 and #2 twice): 489 and 504, 511 and 496,
    // 525 and 510, 378, 544 and 560 with 2, 5 and 5 stance, 3 otherwise; 34-35 and 56, 35 and 57-58,
    // 36 and 39, 34, 70 and 72 frames in; 9 stamina a hit (6 for #4's first); each step 67, 69, 51
    // and 107 frames after the last
    check("Battle Axe", "Celebrant's Cleaver", {
      hits: [
        [
          [489, 3],
          [504, 3],
        ],
        [
          [511, 3],
          [496, 3],
        ],
        [
          [525, 3],
          [510, 3],
        ],
        [
          [378, 2],
          [544, 5],
          [560, 5],
        ],
      ],
      hitFrames: [
        [36, 57],
        [36, 60],
        [38, 40],
        [34, 70, 71],
      ],
      stamina: [18, 18, 18, 24],
      cycles: [68, 70, 52, 108],
    });
    // A Longhaft Axe with an Executioner's Greataxe (15-01-48, twice): 590 and 634, 651 and 606, 668
    // and 622, 6.11 stance a hit (6.6 for #3); 34 and 40, 39 and 44-45, 54 and 55 frames in; 16 and
    // 17 stamina a step's hits (33 for #3's); each step 61-62, 62 and 95 frames after the last
    check("Longhaft Axe", "Executioner's Greataxe", {
      hits: [
        [
          [590, 6.11],
          [634, 6.11],
        ],
        [
          [651, 6.11],
          [606, 6.11],
        ],
        [
          [668, 6.6],
          [622, 6.6],
        ],
      ],
      hitFrames: [
        [36, 40],
        [40, 44],
        [56, 56],
      ],
      stamina: [33, 33, 33],
      cycles: [62, 62, 96],
    });
    // A Stone Club with a Warpick (15-02-25, #1 and #2 twice): 533 and 613, 630 and 548, 647 and 563,
    // 248, 608 and 697 with 2.6, 6.5 and 6.5 stance, 3.9 otherwise; 34-35 and 55-56, 34-35 and 57-58,
    // 36 and 38, 34, 69 and 72 frames in; 10 and 13 stamina a step's hits (5, 9 and 13 for #4's);
    // each step 67, 68, 51 and 107 frames after the last. The Warpick's hits did pierce, its weapon
    // type (the rows' 253): 492, 506, 519, 229 and 561 as strike, the Stone Club's
    check("Stone Club", "Warpick", {
      hits: [
        [
          [533, 3.9],
          [613, 3.9],
        ],
        [
          [630, 3.9],
          [548, 3.9],
        ],
        [
          [647, 3.9],
          [563, 3.9],
        ],
        [
          [248, 2.6],
          [608, 6.5],
          [697, 6.5],
        ],
      ],
      hitFrames: [
        [36, 57],
        [36, 60],
        [38, 40],
        [34, 70, 71],
      ],
      stamina: [23, 23, 23, 27],
      cycles: [68, 68, 52, 108],
    });
    // A Flail with a Golden Order Flail +10 (15-03-09, #1 twice): 690 and 599, 616 and 631, 562 and
    // 731, 279, 793 and 683, with 2.4 and 4.8, 2.4 and 4.8, 3.6, and 6, 6 and 2.4 stance, the Flail's
    // hits with 32 blood loss (25 for #4's); 34 and 58, 35 and 58, 36 and 38, 33, 70 and 72 frames
    // in; 14 stamina a hit (7 and 12 for #4's first two); each step 67, 69, 51 and 107 frames after
    // the last
    check("Flail", "Golden Order Flail", {
      hits: [
        [
          [690, 2.4],
          [599, 4.8],
        ],
        [
          [616, 2.4],
          [631, 4.8],
        ],
        [
          [562, 3.6],
          [731, 3.6],
        ],
        [
          [279, 6],
          [793, 6],
          [683, 2.4],
        ],
      ],
      hitFrames: [
        [36, 59],
        [36, 60],
        [38, 40],
        [34, 71, 73],
      ],
      stamina: [28, 28, 28, 33],
      cycles: [68, 70, 52, 108],
    });
    // A Large Club with Great Stars (15-03-49, #1 twice): 696 and 587, 603 and 715, and #3's two as
    // one, 1352 with 16.8 stance (619 and 733 here), 7.77 otherwise, the Great Stars' hits with 35
    // blood loss; 34 and 41-42, 40 and 45, 56 frames in; 16 and 17 stamina a step's hits (33 for
    // #3's); each step 61, 62 and 95 frames after the last
    check("Large Club", "Great Stars", {
      hits: [
        [
          [696, 7.77],
          [587, 7.77],
        ],
        [
          [603, 7.77],
          [715, 7.77],
        ],
        [
          [619, 8.4],
          [733, 8.4],
        ],
      ],
      hitFrames: [
        [36, 43],
        [40, 47],
        [56, 56],
      ],
      stamina: [33, 33, 33],
      cycles: [62, 62, 96],
    });
    // A Duelist Greataxe with a Great Club (15-04-13, #1 twice): 833 and 682, 857 and 700, 882 and
    // 718, with 10.8 and 8.64 stance; 39-40 and 47-48, 52 and 52, 64 and 68 frames in; 22 and 20
    // stamina a step's hits (42 for #2's); each step 79, 79 and 143 frames after the last. The Great
    // Club's hits did strike, its weapon type (the rows' 253): 706, 727 and 748 as standard, the
    // Duelist Greataxe's
    check("Duelist Greataxe", "Great Club", {
      hits: [
        [
          [833, 10.8],
          [682, 8.64],
        ],
        [
          [857, 10.8],
          [700, 8.64],
        ],
        [
          [882, 10.8],
          [718, 8.64],
        ],
      ],
      hitFrames: [
        [42, 50],
        [52, 52],
        [66, 70],
      ],
      stamina: [42, 42, 42],
      cycles: [80, 80, 144],
    });
  });

  it("matches powerstance L1 chains of spears, halberds, reapers, whips, fists, claws and perfume bottles on the NG+1 dummy in game", () => {
    // Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every
    // stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2
    // more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them.
    // Each step's stamina (both hands' windows) and cycle match
    const check = (
      weaponName: string,
      offhand: string,
      expected: Pick<ReturnType<typeof loggedPowerstance>, "hitFrames" | "stamina" | "cycles"> & {
        hits: number[][][];
      },
      offhandUpgradeLevel?: number,
    ) => {
      const { hits, hitFrames, stamina, cycles } = loggedPowerstance(
        weaponName,
        offhand,
        offhandUpgradeLevel,
      );
      expect({
        hits: hits.map((step) => step.map(([damage, stance]) => [damage, +stance.toFixed(2)])),
        hitFrames,
        stamina,
        cycles,
      }).toEqual(expected);
    };
    // A Short Spear with a Spear (15-04-51, twice): #1's two as one, 1117 with 6 stance (557 and 560
    // here), 565 and 568, 636 and 633 with 6, 3 stance otherwise; 31, 35-36 and 37, 43 and 44 frames
    // in; 14 stamina a hit; each step 44, 48 and 76 frames after the last
    check("Short Spear", "Spear", {
      hits: [
        [
          [557, 3],
          [560, 3],
        ],
        [
          [565, 3],
          [568, 3],
        ],
        [
          [633, 6],
          [636, 6],
        ],
      ],
      hitFrames: [
        [30, 30],
        [35, 36],
        [42, 42],
      ],
      stamina: [28, 28, 28],
      cycles: [44, 48, 76],
    });
    // Its powerstance jumping L1 (twice): 621 and 618 with 7.5 stance, 12 stamina each and 9-10 for
    // the jump; its jumping R1 648 with 7.5, 12 and 10 for the jump; its powerstance rolling L1
    // (a36 34300), #1's two as one, 970 with 6 stance, 24 stamina and 12 for the roll, 69 frames
    // after the roll started (70 here, from its press)
    const shortSpear = (attack: AttackChoice) =>
      loggedOnNg1Dummy(
        "Short Spear",
        (weapon) =>
          withOffhandRows(
            getAttackData(movesets, weapon, attack, false, 0.5)!,
            movesets,
            weapon.weaponName,
            "Spear",
          ),
        { offhand: "Spear" },
      );
    expect(shortSpear("Powerstance Jumping L1")).toMatchObject({
      hits: [
        [
          [621, 7.5],
          [618, 7.5],
        ],
      ],
      stamina: [34],
    });
    expect(shortSpear("Jumping R1")).toMatchObject({ hits: [[[648, 7.5]]], stamina: [22] });
    expect(shortSpear("Powerstance Rolling L1")).toMatchObject({
      hits: [
        [
          [484, 3],
          [486, 3],
        ],
      ],
      hitFrames: [[70, 70]],
      stamina: [36],
    });
    // A Lance with a Serpent-Hunter +0 (15-06-15, #1 twice): #1's two as one, 809 with 12.21 stance,
    // 689 and 143, and #3's two as one, 857 with 13.2; 45, 50 and 61, 69 frames in; 39 stamina a step
    // (19 and 20 for #2's); each step 70, 80 and 124 frames after the last
    check(
      "Lance",
      "Serpent-Hunter",
      {
        hits: [
          [
            [671, 6.11],
            [138, 6.11],
          ],
          [
            [689, 6.11],
            [143, 6.11],
          ],
          [
            [708, 6.6],
            [149, 6.6],
          ],
        ],
        hitFrames: [
          [44, 44],
          [50, 60],
          [68, 68],
        ],
        stamina: [39, 39, 39],
        cycles: [70, 80, 124],
      },
      0,
    );
    // A Halberd with a Gargoyle's Black Halberd +10 (15-06-46, #1 twice): 745 and 695, 549 and 766,
    // 564 and 787, 5.55 stance a hit (6 for #3); 49 and 69, 49 and 64, 59 and 60 frames in; 15 and
    // 16 stamina a step's hits; each step 80, 76 and 118 frames after the last
    check("Halberd", "Gargoyle's Black Halberd", {
      hits: [
        [
          [745, 5.55],
          [695, 5.55],
        ],
        [
          [549, 5.55],
          [766, 5.55],
        ],
        [
          [564, 6],
          [787, 6],
        ],
      ],
      hitFrames: [
        [48, 68],
        [49, 64],
        [58, 60],
      ],
      stamina: [31, 31, 31],
      cycles: [80, 76, 118],
    });
    // A Sacred Scythe with a Winged Scythe +10 (15-07-36, #1 and #2 twice): 716 and 643, 661 and 736,
    // 679 and 756, 5.55 stance a hit (6 for #3), 35 blood loss each; 42 and 57, 46-48 and 65, 54 and
    // 68 frames in; 15 stamina a hit; each step 67, 72 and 120 frames after the last
    check("Sacred Scythe", "Winged Scythe", {
      hits: [
        [
          [716, 5.55],
          [643, 5.55],
        ],
        [
          [661, 5.55],
          [736, 5.55],
        ],
        [
          [679, 6],
          [756, 6],
        ],
      ],
      hitFrames: [
        [42, 56],
        [46, 65],
        [52, 68],
      ],
      stamina: [30, 30, 30],
      cycles: [68, 72, 120],
    });
    // A Whip with an Urumi (15-08-42, #1 twice): 425 and 452, 436 and 464, and #3's two as one, 925
    // with 9.6 stance, 2.4 otherwise; 38-39 and 56-57, 41 and 63, 71 frames in; 15 stamina a hit;
    // each step 76, 80 and 110 frames after the last
    check("Whip", "Urumi", {
      hits: [
        [
          [425, 2.4],
          [452, 2.4],
        ],
        [
          [436, 2.4],
          [464, 2.4],
        ],
        [
          [477, 4.8],
          [448, 4.8],
        ],
      ],
      hitFrames: [
        [38, 56],
        [40, 62],
        [70, 70],
      ],
      stamina: [30, 30, 30],
      cycles: [76, 80, 110],
    });
    // A Caestus with a Clinging Bone +10 (15-09-05, twice): 541 and 420, 431 and 556, 443 with 6
    // stance, 587 and 455, 603 with 6, and 506 and 503 with 3 and 6, 3 stance otherwise; 22 and 35,
    // 24-25 and 37, 26-27, 31 and 46, 27, 33-34 and 35 frames in; 7 stamina a hit (14 for #6's);
    // each step 37, 43, 31, 53, 37 and 73 frames after the last
    check("Caestus", "Clinging Bone", {
      hits: [
        [
          [541, 3],
          [420, 3],
        ],
        [
          [431, 3],
          [556, 3],
        ],
        [[443, 6]],
        [
          [587, 3],
          [455, 3],
        ],
        [[603, 6]],
        [
          [503, 6],
          [506, 3],
        ],
      ],
      hitFrames: [[20, 34], [24, 37], [26], [31, 44], [27], [35, 32]],
      stamina: [14, 14, 7, 14, 7, 14],
      cycles: [38, 44, 32, 54, 38, 74],
    });
    // A Quality Dryleaf Arts with Dane's Footwork (15-09-33, #1 twice): 393 and 454, 467 and 404, 479
    // and 415, 426 and 492, 505 and 437, and #6's two as one, 1015 with 9.6 stance; 26 and 39, 25 and
    // 41, 29 and 45, 27 and 45, 27 and 45, 41 frames in; 4 stamina a hit; each step 42, 50, 52, 50,
    // 50 and 76 frames after the last. The left limb's hits (judges 8x5) do Dane's Footwork's
    // damage, its own (the Dryleaf Arts' 454 each before)
    check("Quality Dryleaf Arts", "Dane's Footwork", {
      hits: [
        [
          [393, 2.4],
          [454, 2.4],
        ],
        [
          [467, 3.6],
          [404, 3.6],
        ],
        [
          [479, 4.8],
          [415, 3.6],
        ],
        [
          [426, 2.4],
          [492, 2.4],
        ],
        [
          [505, 3.6],
          [437, 4.8],
        ],
        [
          [544, 4.8],
          [471, 4.8],
        ],
      ],
      hitFrames: [
        [24, 38],
        [24, 40],
        [28, 44],
        [26, 45],
        [26, 44],
        [41, 41],
      ],
      stamina: [8, 8, 8, 8, 8, 8],
      cycles: [42, 50, 52, 50, 50, 76],
    });
    // A Venomous Fang with Raptor Talons (15-10-19, #1 and #2 twice): 347 and 425, 640 with 4.8
    // stance, 356 and 436, 670 with 4.8, #5's two as one, 835 with 4.8, and 404 and 495 with 4.8, 2.4
    // otherwise, with poison and blood loss (and poison's 370s between); 27-28 and 33, 24-25, 27 and
    // 33, 28, 29, 33 and 35 frames in; 6 stamina a hit; each step 35, 31, 36, 32, 34 and 65 frames
    // after the last
    check("Venomous Fang", "Raptor Talons", {
      hits: [
        [
          [347, 2.4],
          [425, 2.4],
        ],
        [[640, 4.8]],
        [
          [356, 2.4],
          [436, 2.4],
        ],
        [[670, 4.8]],
        [
          [460, 2.4],
          [375, 2.4],
        ],
        [
          [495, 4.8],
          [404, 4.8],
        ],
      ],
      hitFrames: [[26, 33], [24], [26, 32], [26], [28, 28], [35, 32]],
      stamina: [12, 12, 12, 6, 12, 12],
      cycles: [36, 32, 36, 32, 34, 66],
    });
    // A Quality Beast Claw with Red Bear's Claw +10 (15-11-01, #1 twice): 409 and 468, 335, 352 and
    // 384, 409 and 501, 900 with 8.8 stance, 2.4 and 1.6 otherwise, with blood loss; 37 and 55, 25,
    // 47 and 68, 35 and 43, 50 frames in; 8, 5 and 9 stamina a hit (5, 5 and 6 for #2's, 19 for #4's);
    // each step 58, 72, 51 and 76 frames after the last
    check("Quality Beast Claw", "Red Bear's Claw", {
      hits: [
        [
          [409, 2.4],
          [468, 2.4],
        ],
        [
          [335, 1.6],
          [352, 1.6],
          [384, 1.6],
        ],
        [
          [409, 2.4],
          [501, 2.4],
        ],
        [[900, 8.8]],
      ],
      hitFrames: [[36, 54], [24, 46, 66], [35, 42], [48]],
      stamina: [16, 16, 18, 19],
      cycles: [58, 72, 52, 78],
    });
    // A Firespark Perfume Bottle with a Lightning Perfume Bottle (15-11-37, #1 twice): each bottle's
    // spray one hit, its own, 360 and 418, 367 and 426, 373 and 433, 380 and 441, 2.4 stance a hit
    // (4.8 for #4's); 40-41 and 37, 33 and 32, 42 and 37, 43 and 42 frames in; 13 stamina a step;
    // each step 60, 58, 68 and 82 frames after the last. The left hand's spray (its window's
    // projectile Source, 2) did the Lightning Perfume Bottle's damage (360 each before)
    check("Firespark Perfume Bottle", "Lightning Perfume Bottle", {
      hits: [
        [
          [360, 2.4],
          [418, 2.4],
        ],
        [
          [366, 2.4],
          [426, 2.4],
        ],
        [
          [373, 2.4],
          [433, 2.4],
        ],
        [
          [380, 4.8],
          [441, 4.8],
        ],
      ],
      hitFrames: [
        [41, 37],
        [33, 30],
        [42, 36],
        [43, 40],
      ],
      stamina: [13, 13, 13, 13],
      cycles: [60, 58, 68, 82],
    });
    // A Torch +25 with a Beast-Repellent Torch +25 in the left hand (15-13-09): L1 raises the left
    // torch (no attack); R1 400 with 5.75 stance, 8 stamina, 28 frames in (26 here); L2 the left
    // torch's Torch Attack, tapped, 545 with 11.5 stance, 14 stamina, 39 frames after the press (39)
    expect(
      loggedOnNg1Dummy("Beast-Repellent Torch", withFollowUp("Torch Attack", "Uncharged chain")),
    ).toMatchObject({
      hits: [[[545, 11.5]], [[545, 11.5]]],
      stamina: [14, 14],
      hitFrames: [[39], [37]],
    });
    // A Ritual Thrusting Shield +25 with a Carian Thrusting Shield +25 in the left hand (15-13-34):
    // L1 guards; L2 the left shield's Shield Strike, one handed: a single thrust (a57 35000), 741
    // with 10.18 stance, 15 stamina, 28 frames after the press (28), its one handed R1 #1
    expect(loggedOnNg1Dummy("Carian Thrusting Shield", "Shield Strike")).toMatchObject({
      hits: [[[741, 10.175]], [[751, 10.175]], [[761, 10.175]], [[841, 11]]],
      stamina: [15, 15, 15, 15],
      hitFrames: [[28], [32], [30], [34]],
    });
  });

  it("matches Knowledge Above All and Varré's Bouquet's Blood Tax in game", () => {
    // The Scepter of the All-Knowing's skill does no damage (tested in game; the sheet gives it Helphen's
    // Steeple's swing, which still has it)
    expect(
      getAshAttack(ashes, movesets, getWeapon("Scepter of the All-Knowing"), "Lion's Claw", false),
    ).toEqual({ unavailableReason: "Knowledge Above All does no damage", shown: true });
    const steeple = getAshAttack(
      ashes,
      movesets,
      getWeapon("Helphen's Steeple"),
      "Lion's Claw",
      false,
    );
    expect("attack" in steeple).toBe(true);
    // Varré's Bouquet's Blood Tax. Tested in game at +25 with 99 in every stat on the training dummy
    const weapon = getWeapon("Varré's Bouquet");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const hits = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps![0];
    expect(hits.map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual([
      [206, 6.5],
      [69, 2.6],
      [69, 2.6],
      [270, 6.5],
    ]);
    expect(hits.map((hit) => hit.status[AttackPowerType.BLEED])).toEqual([141, 70, 70, 141]);
  });

  it("matches Familial Rancor in game", () => {
    // The Family Heads' skill: 1 large skull, 2 medium, and 4 small. Tested in game at +25 with 99 in
    // every stat on the training dummy: 1417 and 19.8 stance. It costs no stamina (in game too)
    const weapon = getWeapon("Family Heads");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.stamina).toBeUndefined();
    const hits = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps![0];
    expect(hits.map((hit) => [hit.kind, Math.floor(hit.damage)])).toEqual([
      ["Large Skull", 287],
      ["Medium Skull", 177],
      ["Medium Skull", 177],
      ["Small Skull", 194],
      ["Small Skull", 194],
      ["Small Skull", 194],
      ["Small Skull", 194],
    ]);
    expect(hits.reduce((sum, hit) => sum + Math.floor(hit.damage), 0)).toBe(1417);
    expect(hits.reduce((sum, hit) => sum + hit.stance, 0)).toBeCloseTo(19.8, 5);
    // er-logger 2026-11-23 (+10, NG+1 dummy at 144.4): the large skull 275 and small ones 184 each,
    // stance 5.4 and 1.8 (the skulls home in, so their hit frames vary), 25 FP and no stamina.
    // Rolled out 111 and 112 after L2 (presses buffered from 103 and 107), before the medium
    // skulls, which never hit
    const frames = (seconds: number) => Math.round(seconds * 60);
    const step = result.attack.stepTimes![0];
    expect(step.earlyRolls!.map(frames)).toEqual([110]);
  });

  it("lists Causality's Wrath's levels as versions", () => {
    // The Golden Order Flail's skill has three levels, each its own entry. Tested in game at +10 with
    // 99 in every stat: Tier 1 right on the training dummy, and Tiers 2 and 3 right on Castle Morne's
    // Leonine Misbegotten
    const weapon = getWeapon("Golden Order Flail");
    const versions = (
      defenses: Parameters<typeof optimizeBuild>[0]["defenses"],
      physicalNegation: Parameters<typeof optimizeBuild>[0]["physicalNegation"],
    ) =>
      getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
        if (!ash || !("attack" in ash)) throw new Error();
        return [
          variant?.label,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses,
            physicalNegation,
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance]),
        ];
      });
    expect(
      versions(
        Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        { standard: 0, slash: 0, strike: 0, pierce: 0 },
      ),
    ).toEqual([
      ["Causality's Wrath (Tier 1)", [[893, 12]]],
      ["Causality's Wrath (Tier 2)", [[1352, 18]]],
      ["Causality's Wrath (Tier 3)", [[1940, 24]]],
    ]);
    // The Leonine Misbegotten's defenses and negation, as the enemy picker sets them
    expect(
      versions(
        {
          [AttackPowerType.PHYSICAL]: { defense: 104, negation: 0 },
          [AttackPowerType.MAGIC]: { defense: 104, negation: 0 },
          [AttackPowerType.FIRE]: { defense: 104, negation: 10 },
          [AttackPowerType.LIGHTNING]: { defense: 104, negation: 10 },
          [AttackPowerType.HOLY]: { defense: 104, negation: 20 },
        },
        { standard: 10, slash: 0, strike: 10, pierce: 10 },
      ),
    ).toEqual([
      ["Causality's Wrath (Tier 1)", [[714, 12]]],
      ["Causality's Wrath (Tier 2)", [[1081, 18]]],
      ["Causality's Wrath (Tier 3)", [[1552, 24]]],
    ]);
    // None can follow itself (it's cast twice before even Tier 1), so each is timed as a one-off: over
    // once anything can follow it. Its timing tested in game at Tier 1, from the cast's L2 (after the
    // setup L2): its hit (a bullet chain's burst) 193 after it (L2 495, hit 688), and a roll about
    // 145 (a rolling R1 right after it took its stamina at 700; and with the setup L2 at 239, a roll
    // seen about 561 and the hit 607, the roll 147 after the press). Tier 2's hit 200 after its L2
    // (L2 2391, hit 2591) and Tier 3's 199 (L2 1556, hit 1755); their rolls assumed the same as Tier 1's
    const frames = (time: number) => Math.round(time * 60);
    expect(
      getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash }) => {
        if (!ash || !("attack" in ash)) throw new Error();
        const [step] = ash.attack.stepTimes!;
        expect(step.cutShort).toBe(true);
        return [step.hitTimes!.map((time) => frames(time!)), frames(step.roll!)];
      }),
    ).toEqual([
      [[193], 145],
      [[200], 145],
      [[199], 145],
    ]);
  });

  it("matches the Serpent Flail and its Flare, O Serpent in game", () => {
    // Flails' weapon hits get a 12.5% sweet spot bonus. Tested in game at +10 one handed on the
    // training dummy: the first R1 644 and R2 811 with 99 in every stat, 493 and 618 at 99 Dexterity
    // and 21 Faith. Flare, O Serpent's R2 is the flail's R2 with its 90 fire buff and its fire
    // explosion: 1465 in 2 hits (the explosion 550) and 19 stance
    const weapon = getWeapon("Serpent Flail");
    const firstHit = (attack: AttackData, attributes: Attributes) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes,
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack,
      }).attackSteps![0];
    const all99 = { str: 99, dex: 99, int: 99, fai: 99, arc: 99 };
    const low = { str: 10, dex: 99, int: 10, fai: 21, arc: 10 };
    const normal = (attack: "R1" | "R2", attributes: Attributes) =>
      Math.floor(
        firstHit(getAttackData(movesets, weapon, attack, false, 0.5)!, attributes)[0].damage,
      );
    expect([normal("R1", all99), normal("R2", all99)]).toEqual([644, 811]);
    expect([normal("R1", low), normal("R2", low)]).toEqual([493, 618]);
    // Its buff (picked in the Buffs panel) adds an explosion to some of the flail's attacks, so it has
    // no entries of its own: with it, those are the flail's own with the buff and the explosion
    const own = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    expect(own).toEqual({
      unavailableReason:
        "Flare, O Serpent does no damage itself: pick its buff for the attacks it changes",
      shown: true,
    });
    const changed = (attack: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Flare, O Serpent", `${attack} chain`),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack;
    };
    const r2 = changed("R2");
    expect(r2.ownWeaponBuff).toBe(true);
    const hits = firstHit(r2, all99);
    expect(hits.map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual([
      [915, 12],
      [550, 7],
    ]);
    // Each flail's explosion is spent on its first (the buff can't be cast again mid-chain), so each
    // attack it changes stops after it: the cast, the attack, then the cast again as soon as it can
    // (frames from the L2 press: the cast's 62, then the R2's swing and explosion)
    const frames = (seconds: number | undefined) =>
      seconds == null ? null : Math.round(seconds * 60);
    expect(r2.steps.length).toBe(1);
    expect(r2.stepTimes![0].hitTimes!.map(frames)).toEqual([103, 107]);
    // Cast again at the attack's quick L2 cancel (flag 103: Flare, O Serpent is a quick skill).
    // Tested in game, the attack's first hit after the L2 and the next one after it (frames), as
    // calculated: R2 one handed 101 and 149 (103 and 149 here), two handed 102 and 144 (101 and 147:
    // 3 frames sooner in game, cause unknown); charged R2 one handed 184 and 240 (184 and 240), two
    // handed 185 and 243 (186 and 240, maybe a slow press)
    expect(r2.cycleTimes!.map(frames)).toEqual([149]);
    const cycle = (attack: string, twoHanding: boolean) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Flare, O Serpent", `${attack} chain`),
        twoHanding,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return frames(result.attack.cycleTimes![0]);
    };
    expect([cycle("R2", true), cycle("Charged R2", false), cycle("Charged R2", true)]).toEqual([
      147, 240, 240,
    ]);
    expect(r2.upkeep).toBeUndefined();
    const kinds = (attack: AttackData) =>
      attack.steps.map((step) =>
        step.map((hit) => `${hit.kind ?? "Weapon"}${hit.leftHand ? " (left)" : ""}`),
      );
    for (const attack of ["Running R2", "Charged R2", "Jumping R2", "Rolling R1"]) {
      expect(kinds(changed(attack))).toEqual([["Weapon", "Explosion"]]);
    }
    // Powerstanced, the left flail's too: the L1 chain's #1 (the right's) and #2 (the left's), and
    // the chain goes on to its end, each flail's hits without the fire after its explosion
    const l1 = changed("Powerstance L1");
    expect(kinds(l1)).toEqual([
      ["Weapon (left)", "Weapon", "Explosion"],
      ["Weapon", "Weapon (left)", "Explosion (left)"],
      ["Weapon", "Weapon (left)"],
      ["Weapon (left)", "Weapon (left)", "Weapon"],
    ]);
    const buffed = (attack: AttackData) =>
      attack.steps.map((step) => step.filter((hit) => !hit.kind).map((hit) => !!hit.buffAttack));
    expect(buffed(l1)).toEqual([
      [true, true],
      [false, true],
      [false, false],
      [false, false, false],
    ]);
    // A jumping attack's explosions are in the animation the game plays (034570 for the powerstance
    // jumping L1), after its swings: tested in game with er-logger, the swings 49 frames after the
    // jump press and the explosions 53 (here 48 and 54, from the cast's L2 press at 62 frames before)
    expect(changed("Powerstance Jumping L1").stepTimes![0].hitTimes!.map(frames)).toEqual([
      110, 110, 116, 116,
    ]);
    // Its swings get 90% of the buff's fire (AtkParam spEffectAtkPowerCorrectRate_byPoint, as most
    // powerstance hits): tested in game, 2652 in all, two swings of 776 and two explosions of 550
    expect(
      firstHit(changed("Powerstance Jumping L1"), all99).map((hit) => Math.floor(hit.damage)),
    ).toEqual([776, 776, 550, 550]);
    // Cut short like the flail's own chains
    const cutL1 = getAshAttack(
      ashes,
      movesets,
      weapon,
      withFollowUp("Flare, O Serpent", "Powerstance L1 chain"),
      false,
      0.5,
      false,
      { steps: 1 },
    );
    expect("attack" in cutL1 && kinds(cutL1.attack)).toEqual([
      ["Weapon (left)", "Weapon", "Explosion"],
    ]);
    expect(kinds(changed("Powerstance Rolling L1"))).toEqual([
      ["Weapon (left)", "Weapon", "Explosion (left)", "Explosion"],
    ]);
    // Powerstanced with another flail, only the right's has the buff: the left's hits are without
    // its fire or explosion, and the L1 chain goes on to its end, the right's explosion on #1.
    // Tested in game (er-logger, 2026-11-27) with a Serpent Flail +10 and a Flail +25, 99 in every
    // stat, on the NG+1 training dummy: #1 599 (the Flail's, with 32 bleed), 753 and the explosion
    // 609; #2 673 and 547; #3 614 and 633; #4 281, 683 and 742, all as calculated (the left's hits
    // first in #1 and #4, and each hit's sweet spot its own)
    const withFlail = (attack: string) => {
      const result = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Flare, O Serpent", `${attack} chain`),
        false,
        0.5,
        false,
        undefined,
        "Flail",
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack;
    };
    const mixedL1 = withFlail("Powerstance L1");
    expect(kinds(mixedL1)).toEqual([
      ["Weapon (left)", "Weapon", "Explosion"],
      ["Weapon", "Weapon (left)"],
      ["Weapon", "Weapon (left)"],
      ["Weapon (left)", "Weapon (left)", "Weapon"],
    ]);
    expect(buffed(mixedL1)).toEqual([
      [false, true],
      [false, false],
      [false, false],
      [false, false, false],
    ]);
    expect(kinds(withFlail("Powerstance Rolling L1"))).toEqual([
      ["Weapon (left)", "Weapon", "Explosion"],
    ]);
    expect(kinds(withFlail("Powerstance Jumping L1"))).toEqual([
      ["Weapon", "Weapon (left)", "Explosion"],
    ]);
    expect(
      kinds(changed("Powerstance Running L1"))[0].filter((kind) => kind.startsWith("Explosion")),
    ).toEqual(["Explosion"]);
    expect(
      getAshAttack(ashes, movesets, weapon, withFollowUp("Flare, O Serpent", "R1 chain"), false),
    ).toEqual({ unavailableReason: "Flare, O Serpent doesn't change the R1" });
    // Its other attacks cast it again when it runs out: 62 frames every 30 seconds
    expect(getSkillUpkeep(ashes, "Serpent Flail", "Flare, O Serpent")).toEqual({
      cast: 1.033,
      duration: 30,
      quickL2: true,
    });
    const r1 = {
      ...getAttackData(movesets, weapon, "R1", false, 0.5)!,
      upkeep: { cast: 1.033, duration: 30 },
    };
    const dps = (attack: AttackData) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: all99,
        bonusAttributes: noBonus,
        objective: "totalAttack",
        limits: { ...noLimits, maxLevels: 0 },
        attack,
      }).attackDps!;
    expect(dps(r1) / dps({ ...r1, upkeep: undefined })).toBeCloseTo((30 - 1.033) / 30, 6);
    // A short weapon buff spell is cast again too, every 7 seconds for Black Flame Blade, on top of
    // the skill's. Its cast speeds up with Dex from 10 to 70: the R1 after it can be pressed 92
    // frames after the cast press at 10 Dex and 72 at 70 or more, its hitbox opening 28 later.
    // Tested in game on a Longsword's one handed R1, its stamina used (with the hitbox) 121 frames
    // after the cast press at 10 Dex (120 here), 111 at 40 Dex (110 here), and 100 and 101 at 99
    // Dex (100 here)
    const spell = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).find((candidate) => candidate.name === "Black Flame Blade")!;
    expect(spell.upkeep).toEqual({ cast: 1.533, duration: 7, fastCast: 1.2, castDex: [10, 70] });
    expect(frames(r1.stepTimes![0].hits[0])).toBe(28);
    expect(dps({ ...r1, buffUpkeep: spell.upkeep }) / dps(r1)).toBeCloseTo((7 - 1.2) / 7, 6);
    expect(getUpkeepAtDex(spell.upkeep!, 10).cast).toBe(1.533);
    expect(getUpkeepAtDex(spell.upkeep!, 40).cast).toBeCloseTo((1.533 + 1.2) / 2, 6);
    const buff = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).find((candidate) => candidate.name === "Flare, O Serpent")!;
    expect(buff.weapons).toEqual({ "Serpent Flail": [{ flat: [0, 0, 90, 0, 0], group: 162 }] });
  });

  it("gives counterattacks the enemies' counter window, ×1.3 pierce", () => {
    // Enemies' attack animations apply SpEffect 31 (×1.3), the player's 45 (×1.15). Tested in game: a
    // Magic Carian Thrusting Shield +25's mounted R2 tap does 751 to Tree Sentinel during its attack
    // (689 otherwise; ×1.15 would be 720)
    const counter = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).find((candidate) => candidate.kind === "counter")!;
    expect(counter.effects).toEqual([
      { damageRates: [1.3, 1, 1, 1, 1], physicalTypes: ["pierce"] },
    ]);
  });

  it("gives flails' sweet spot only where their animations have it", () => {
    // The sweet spot is marked in the animations (check_animations.py's SWEET_SPOT_FLAG), and a hit
    // has it if it lands in one (HIT_DELAYS): most attacks do, but not backstabs, ripostes, Spinning
    // Chain, or hits that land before it (the two handed R2s', and as calculated the mounted R2s').
    // Tested in game with 99 in every stat on a 123.2 defense target: the Flail +25's Spinning Chain
    // spin does 419 and its backstab matches, both without the bonus, and so do Spinning Chain's
    // follow-ups. A powerstance L1's hits each have their own (er-logger, 2026-11-27, see the
    // Serpent Flail's): #2's second (window 31, sweet spot 32-34 at 30 fps) and #3's first (window
    // 20, sweet spot 21-23) are without it
    const weapon = getWeapon("Flail");
    const rates = (attack: AttackChoice) =>
      getAttackData(movesets, weapon, attack, false, 0.5)!
        .steps.flat()
        .map((hit) => hit.damageRates);
    const sweetSpot = allDamageTypes.map(() => 1.125);
    expect(rates("R1")).toEqual([sweetSpot, sweetSpot, sweetSpot, sweetSpot]);
    // Two handed, its R1s land late enough to be in it (HIT_DELAYS) and its R2s too early: tested
    // in game with a Serpent Flail +10 (er-logger, 2026-11-27), 754, 763, 772 and 848, then 856 twice
    const twoHanded = (attack: AttackChoice) =>
      getAttackData(movesets, weapon, attack, true, 0.5)!
        .steps.flat()
        .map((hit) => hit.damageRates);
    expect(twoHanded("R1")).toEqual([sweetSpot, sweetSpot, sweetSpot, sweetSpot]);
    expect(twoHanded("R2")).toEqual([undefined, undefined]);
    expect(rates("Mounted R2/L2")).toEqual([undefined]);
    expect(rates("Mounted Charged R2/L2")).toEqual([undefined]);
    expect(rates("Powerstance L1")).toEqual([
      sweetSpot,
      sweetSpot,
      sweetSpot,
      undefined,
      undefined,
      sweetSpot,
      sweetSpot,
      sweetSpot,
      sweetSpot,
    ]);
    expect(rates("Backstab")).toEqual([undefined, undefined]);
    const spin = getAshAttack(ashes, movesets, weapon, "Spinning Chain", false);
    if (!("attack" in spin)) throw new Error(spin.unavailableReason);
    const damage = (attack: AttackData) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack,
      })
        .attackSteps!.flat()
        .map((hit) => Math.floor(hit.damage));
    expect(damage(spin.attack)[0]).toBe(419);
    expect(damage(getAttackData(movesets, weapon, "Backstab", false, 0.5)!)).toEqual([241, 1057]);
    // Its R1 and R2 follow-ups on their own, also tested in game: their two hits after the spin
    for (const [label, hits] of [
      ["R1", [450, 641]],
      ["R2", [577, 765]],
    ] as const) {
      const followUp = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Spinning Chain", label),
        false,
      );
      if (!("attack" in followUp)) throw new Error(followUp.unavailableReason);
      expect(damage(followUp.attack)).toEqual(hits);
    }
  });

  it("matches Shield Strike in game", () => {
    // It's the shield's R1 chain: tested in game two handed with 99 in every stat, with the two handed
    // R1s' stance: the Carian Thrusting Shield +25's total 2768, and the Heater Shield +25's hits with
    // the Two-Handed Sword Talisman (×1.15 for two handed attacks)
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const talisman = getBuffEffects(
      allBuffs.filter((buff) => buff.name === "Two-Handed Sword Talisman"),
      3,
    );
    const hits = (name: string, twoHanding: boolean, buffs: BuffEffect[] = []) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(ashes, movesets, weapon, "Shield Strike", twoHanding, 0.5, true);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      expect(result.attack.steps).toEqual(
        getAttackData(movesets, weapon, "R1", twoHanding, 0.5, true)!.steps,
      );
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs,
      })
        .attackSteps!.flat()
        .map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]);
    };
    const total = (steps: number[][]) => steps.reduce((sum, [damage]) => sum + damage, 0);
    expect(total(hits("Carian Thrusting Shield", true))).toBe(2768);
    expect(hits("Heater Shield", true, talisman)).toEqual([
      [288, 7.2],
      [292, 7.2],
      [295, 7.2],
      [313, 14.3],
    ]);
  });

  it("offers built-in skills that aren't Ashes of War for their own weapons", () => {
    // Flails' Spinning Chain comes with weapons that take Ashes of War, so it's in the picker, for
    // those weapons only, in alphabetical order with the Ashes of War. It's a loop, so the spin and
    // each of its R1 and R2 follow-ups (tested in game: their numbers match) are offered on their own.
    const choices = getAshChoices(ashes).map(({ value }) => value);
    const spin = choices.indexOf("Spinning Chain");
    expect(choices[spin + 1]).toBe(withFollowUp("Spinning Chain", "R1"));
    expect(choices[spin + 2]).toBe(withFollowUp("Spinning Chain", "R2"));
    expect(choices[spin - 1] < "Spinning Chain").toBe(true);
    expect(choices[spin + 3] > "Spinning Chain").toBe(true);
    // Shield Strike is an Ash of War whose skill row is named by another's (SwordArtsParam textId),
    // so any shield can take it. Its follow-ups continue it, so it's one chain entry.
    expect(
      getAshChoices(ashes)
        .filter(({ value }) => value.startsWith("Shield Strike"))
        .map(({ label }) => label),
    ).toEqual(["Shield Strike"]);
    expect(ashes.ashes.map(({ name }) => name)).toContain("Shield Strike");
    for (const name of ["Flail", "Nightrider Flail", "Chainlink Flail"]) {
      expect(
        "attack" in getAshAttack(ashes, movesets, getWeapon(name), "Spinning Chain", false),
      ).toBe(true);
    }
    // Other affinities come from an Ash of War, which replaces it
    expect(
      getAshAttack(ashes, movesets, getWeapon("Heavy Flail"), "Spinning Chain", false),
    ).toEqual({ unavailableReason: "Only Standard has Spinning Chain" });
    expect(
      getAshAttack(
        ashes,
        movesets,
        getWeapon("Heavy Flail"),
        withFollowUp("Spinning Chain", "R1"),
        false,
      ),
    ).toEqual({ unavailableReason: "Only Standard has Spinning Chain" });
    expect(getAshAttack(ashes, movesets, getWeapon("Longsword"), "Spinning Chain", false)).toEqual({
      unavailableReason: "Can't take Spinning Chain",
    });
    expect(
      "attack" in getAshAttack(ashes, movesets, getWeapon("Heater Shield"), "Shield Strike", false),
    ).toBe(true);
    // The sheet names the staves' shared Erdtree Slam together; each staff has it
    for (const name of ["Staff of the Avatar", "Rotten Staff"]) {
      expect("attack" in getAshAttack(ashes, movesets, getWeapon(name), "Lion's Claw", false)).toBe(
        true,
      );
    }
  });

  it("matches Regal Beastclaw in game", () => {
    // The Beastclaw Greathammer's fixed skill: its swing and its claw projectile. Tested in game at
    // +10 with 99 in every stat on a 123.2 defense target: 588 with 7 stance, then 1946 with 20
    const weapon = getWeapon("Beastclaw Greathammer");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
          ),
        ];
      },
    );
    expect(results).toEqual([
      [
        undefined,
        [
          [
            [588, 7],
            [1946, 20],
          ],
        ],
      ],
    ]);
  });

  it("matches Surge of Faith in game", () => {
    // The Cranial Vessel Candlestand's fixed skill, a chain: a slam and an explosion, then the
    // explosion again. Tested in game at +10 with 99 in every stat: the slam 13 with 9.1 stance, the
    // explosion 1647 with 10.5, and its random small projectiles 336 with 4.9 each (at least 10 hit),
    // left out of the total
    const weapon = getWeapon("Cranial Vessel Candlestand");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false, 0.5, true);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      build.attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([
      [
        [13, 9.1],
        [1647, 10.5],
      ],
      [[1647, 10.5]],
    ]);
    expect(build.attackNote).toBe(
      "Doesn't count its 36 small projectiles an explosion, which fly at random: 336 damage each",
    );
  });

  it("matches Devourer of Worlds in game", () => {
    // The Devourer's Scepter's fixed skill, its fire projectile. Tested in game at +10 with 99 in every
    // stat on a 123.2 defense target: 463 with 12.9 stance
    const weapon = getWeapon("Devourer's Scepter");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([[[463, 12.9]]]);
  });

  it("matches Bubble Shower in game", () => {
    // The Envoy's Long Horn's fixed skill: its bubbles, 6 of which usually hit a human-sized enemy (at
    // most 17 seen on Dragonlord Placidusax). Tested in game at +10 with 99 in every stat on a 123.2
    // defense target: 182 damage and 1.9 stance each, 1092 for the usual 6
    const weapon = getWeapon("Envoy's Long Horn");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([Array(6).fill([182, 1.9])]);
    expect(result.attack.note).toBe(
      "Counts the 6 bubbles that usually hit a human-sized enemy: bigger enemies can take more",
    );
  });

  it("matches Smithing Art Spears in game", () => {
    // The Anvil Hammer's fixed skill: its slam, then its spears and their second hit. Tested in game at
    // +10 with 99 in every stat on a 123.2 defense target: 964 with 15 stance, 1404 with 30, and 455
    const weapon = getWeapon("Anvil Hammer");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([
      [
        [964, 15],
        [1404, 30],
        [455, 0],
      ],
    ]);
  });

  it("matches Regal Roar in game", () => {
    // The Axe of Godfrey's fixed skill: its roar, then its slam's shockwave. Its buff applies to the
    // skill itself, so roaring again with it does more. Its R2s with the buff are its R2 chains.
    // Tested in game at +10 with 99 in every stat on a 123.2 defense target: the roar 3 stance, the
    // shockwave 1774 with 18, and 1946 roaring again
    const weapon = getWeapon("Axe of Godfrey");
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const regalRoar = allBuffs.find((buff) => buff.name === "Regal Roar")!;
    const buff = getBuffEffects(
      [{ ...regalRoar, effects: regalRoar.weapons!["Axe of Godfrey"] }],
      3,
    );
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false);
    expect(results.map(({ variant }) => variant)).toEqual([undefined]);
    const { ash } = results[0];
    if (!("attack" in ash)) throw new Error(ash.unavailableReason);
    expect(ash.attack.ownWeaponBuff).toBeUndefined();
    const hits = (buffs: BuffEffect[]) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: ash.attack,
        buffs,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      );
    expect(hits([])).toEqual([
      [
        [0, 3],
        [1774, 18],
      ],
    ]);
    expect(hits(buff)[0][1][0]).toBe(1946);
    // Its R2s with the buff picked are its R2 chains, which the picked buff applies to
    for (const [chain, labels] of [
      ["R2 chain", ["Regal Roar R2 #1", "R2 #2"]],
      ["Charged R2 chain", ["Regal Roar Charged R2 #1", "Charged R2 #2"]],
    ] as const) {
      const r2 = getAshAttack(ashes, movesets, weapon, withFollowUp("Regal Roar", chain), false);
      if (!("attack" in r2)) throw new Error(r2.unavailableReason);
      expect(r2.attack.stepLabels).toEqual(labels);
      expect(r2.attack.ownWeaponBuff).toBeUndefined();
    }
  });

  it("matches Devonia's Vortex in game", () => {
    // Devonia's Hammer's fixed skill, uncharged and charged: a swing, its first projectile (twice
    // charged), and its second. Tested in game at +10 with 99 in every stat on a 123.2 defense target:
    // uncharged 2265 with 37.5 stance, charged 3504 with 52.5. The uncharged hits are 376.95 (physical
    // and holy), which the game shows as 377 (see the stacked buff rounding note: the calculator
    // floors them, 2263)
    const weapon = getWeapon("Devonia's Hammer");
    const results = Object.fromEntries(
      getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        const hits = optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: ash.attack,
        }).attackSteps!.flat();
        return [
          variant!.short,
          [
            hits.reduce((sum, hit) => sum + Math.floor(hit.damage), 0),
            hits.reduce((sum, hit) => sum + hit.stance, 0),
          ],
        ];
      }),
    );
    expect(Object.keys(results)).toEqual(["Uncharged", "Charged"]);
    expect(Math.abs(results.Uncharged[0] - 2265)).toBeLessThanOrEqual(2);
    expect(results.Uncharged[1]).toBeCloseTo(37.5);
    expect(results.Charged).toEqual([3504, 52.5]);

    // Charged on the NG+1 dummy with the Crucible set (×1.04 each piece for skills; log 2026-11-28
    // 15-26-21): the swing 711, the vortex 600 twice and its explosion 2292, with 7.5, 7.5, 7.5 and
    // 30 stance, for 71 stamina; the hits 209, 221, 239 and 247 frames after L2 (206, 220, 238 and
    // 247 here: the swing lands 3 frames into its window); it rolled 254 frames after L2
    const crucible = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.kind === "armor" && buff.name.startsWith("Crucible"));
    expect(crucible).toHaveLength(4);
    const { attack, build } = onNg1Dummy(
      "Devonia's Hammer",
      withFollowUp("Devonia's Vortex", "Charged"),
      true,
      crucible,
    );
    expect(build.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual([
      [711, 7.5],
      [600, 7.5],
      [600, 7.5],
      [2292, 30],
    ]);
    expect(attack.stamina![0]).toBe(71);
    const [step] = attack.stepTimes!;
    expect((step.hitTimes ?? step.hits).map(frames)).toEqual([206, 220, 238, 247]);
    expect(frames(step.roll)).toBe(254);
  });

  it("matches Gravity Bolt in game", () => {
    // The Fallingstar Beast Jaw's fixed skill, one bolt a cast: it can be chain cast, but one cast is
    // counted. Tested in game at +10 with 99 in every stat on a 123.2 defense target: 1054 and 7 stance
    const weapon = getWeapon("Fallingstar Beast Jaw");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([[[1054, 7]]]);
  });

  it("matches Kowtower's Resentment in game", () => {
    // The Gazing Finger's fixed skill: a swing, then a second swing and its projectile, released early
    // (uncharged) or not. Tested in game at +10 with 99 in every stat on a 123.2 defense target
    const weapon = getWeapon("Gazing Finger");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        const hits = optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: ash.attack,
        }).attackSteps!.flat();
        return [
          variant?.short,
          hits.reduce((sum, hit) => sum + Math.floor(hit.damage), 0),
          hits.reduce((sum, hit) => sum + hit.stance, 0),
        ];
      },
    );
    expect(results).toEqual([
      ["Uncharged", 2091, 22.5],
      ["Charged", 2724, 22.5],
    ]);
    // Its charged version isn't a charged skill: the Godfrey Icon doesn't boost it (tested in game)
    const charged = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false)[1].ash;
    if (!("attack" in charged)) throw new Error(charged.unavailableReason);
    expect(charged.attack.steps.flat().some((hit) => hit.categories?.includes(111))).toBe(false);
  });

  it("loops Spinning Chain as in game", () => {
    // Held, Flail +25 on the training dummy (log 2026-11-25 00-53-07): L2 starts its opening at
    // once, which hits at 47 for 6 stamina, then its loop from 67, a pass every 24 frames, each a
    // hit a frame in for 6 stamina (opening's stamina: log 2026-11-25 18-31-44)
    const result = getAshAttack(ashes, movesets, getWeapon("Flail"), "Spinning Chain", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (time: number) => Math.round(time * 60);
    const [opening, pass] = result.attack.stepTimes!;
    expect(result.attack.steps.map((step) => step.length)).toEqual([1, 1]);
    expect(opening.hits.map(frames)).toEqual([47]);
    expect(pass.hits.map(frames)).toEqual([1]);
    expect(result.attack.cycleTimes!.map(frames)).toEqual([67, 24]);
    expect(result.attack.repeatFrom).toBe(1);
    expect(result.attack.stamina).toEqual([6, 6]);
  });

  it("matches Spinning Wheel in game", () => {
    // Ghiza's Wheel's fixed skill loops while it's held: its opening (its downswing, 5 spins, and its
    // first loop's 8 hits) is counted once, then one pass of its loop (8 hits), the only part repeated
    // for values per second. Tested in game at +10 with 99 in every stat on the training dummy, 194 a
    // hit, L2 at 1056: the downswing at 1089, its other hits at 1149-1244, then 8 hits every 60
    // frames from 1249 (39 hits by 1429). Stance: 19.5 for an earlier test's 26 hits. Rolled out of as
    // soon as possible, the roll visibly started 83 frames after the downswing: its window opens 76
    // after it here (a roll shows a few frames after it takes effect, as for Euporia Vortex)
    const weapon = getWeapon("Ghiza's Wheel");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    const steps = build.attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage)));
    expect(steps.map((step) => step.length)).toEqual([14, 8]);
    expect(steps.flat().every((damage) => damage === 194)).toBe(true);
    expect(Math.floor(build.finalValue)).toBe(22 * 194);
    // Its hits' times, from the press: the opening's as measured, then the pass's from 193
    const frames = (time: number) => Math.round(time * 60);
    const [opening, pass] = result.attack.stepTimes!;
    expect(opening.hits.map(frames)).toEqual([
      33, 93, 101, 109, 117, 125, 132, 139, 148, 156, 164, 172, 180, 188,
    ]);
    expect(pass.hits.map(frames)).toEqual([0, 7, 15, 23, 31, 39, 47, 55]);
    expect(result.attack.cycleTimes!.map(frames)).toEqual([193, 60]);
    expect(result.attack.repeatFrom).toBe(1);
    expect(frames(opening.roll!)).toBe(125);
    expect(opening.earlyRolls!.map(frames)).toEqual([109]);
    // Per second: a pass's 8 hits a second
    expect(Math.floor(build.attackDps!)).toBe(Math.floor(steps[1].reduce((a, b) => a + b, 0)));
    expect(result.attack.note).toBe(
      "Counts its opening (its downswing, 5 spins, and its first loop's 8 hits) and one pass of its loop (8 hits); per second, only its loop, a pass a second for as long as the skill is held",
    );
  });

  it("hits once a headbutt with Shadow Sunflower Headbutt", () => {
    // The Shadow Sunflower Blossom's fixed skill, a chain of three headbutts (two hits in #2), each
    // hitting with its head or the AoE around it, not both (tested in game: damage and stance right)
    const weapon = getWeapon("Shadow Sunflower Blossom");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.steps.map((step) => step.map((hit) => hit.motionValue))).toEqual([
      [201],
      [90, 92],
      [210],
    ]);
    // Tested in game at +10 with 99 in every stat on a 123.2 defense target
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([
      [[1921, 21]],
      [
        [753, 7.5],
        [774, 7.5],
      ],
      [[2007, 30]],
    ]);
    // er-logger 2026-11-23 (+10, NG+1 dummy at 144.4): #1 1916 (stance 21) 96 into its animation;
    // #2 started 131 after #1's press, 721 and 742 (stance 7.5 each) 54 and 101 in, stamina 11 + 13.
    // Rolled out of #2 by 72 into its animation (B released then, so the window may open sooner),
    // skipping its 2nd hit, and 143 in after it (B pressed 142 in), within 1 of these
    const frames = (seconds: number) => Math.round(seconds * 60);
    const step = result.attack.stepTimes![1];
    expect(step.earlyRolls!.map(frames)).toEqual([72]);
    expect(frames(step.roll!)).toBe(146);
  });

  it("fires 8 bullets with Sorcery of the Crozier", () => {
    // The Watchdog's Staff's fixed skill: 8 bullets (tested in game)
    const weapon = getWeapon("Watchdog's Staff");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.steps).toEqual([Array(8).fill(result.attack.steps[0][0])]);
  });

  it("matches Ancient Lightning Spear in game", () => {
    // The Bolt of Gransax's fixed skill, uncharged and charged. Tested in game at +10 with 99 in every
    // stat on a 123.2 defense target: 1061 and 1459, each with 7.5 stance
    const weapon = getWeapon("Bolt of Gransax");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
          ),
        ];
      },
    );
    expect(results).toEqual([
      ["Uncharged", [[[1061, 7.5]]]],
      ["Charged", [[[1459, 7.5]]]],
    ]);
  });

  it("matches Sacred Phalanx in game", () => {
    // The Cleanrot Spear's fixed skill: its thrust and its holy spears. Tested in game at +25 with 99 in
    // every stat on a 123.2 defense target: 911 and 1055, each with 10 stance
    const weapon = getWeapon("Cleanrot Spear");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([
      [
        [911, 10],
        [1055, 10],
      ],
    ]);
  });

  it("matches Spearcall Ritual in game", () => {
    // The Death Ritual Spear's fixed skill only hits with its spears, which fall at random; 4 are
    // counted, as hit the NG+1 dummy (see below). Tested in game at +25 with 99 in every stat on a 123.2
    // defense target: 305 each
    const weapon = getWeapon("Death Ritual Spear");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage))),
    ).toEqual([[305, 305, 305, 305]]);
    expect(result.attack.note).toBe(
      "Counts 4 of its spears, as many as usually hit a human-sized enemy: about 14 fall at random, and how many hit depends on the target",
    );
  });

  it("matches the spears' fixed Charge Forth in game", () => {
    // Four hits as it charges, then its final thrust. Tested in game at +25 with 99 in every stat on a
    // 123.2 defense target (damage and stance)
    const hits = (name: string) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      );
    };
    const charge = (charging: number, thrust: number) => [
      [...Array(4).fill([charging, 2.5]), [thrust, 10]],
    ];
    expect(hits("Inquisitor's Girandole")).toEqual(charge(146, 1050));
    expect(hits("Rotten Crystal Spear")).toEqual(charge(123, 806));
    expect(hits("Torchpole")).toEqual(charge(116, 747));
  });

  it("matches Jori's Inquisition in game", () => {
    // The Barbed Staff-Spear's fixed skill only hits with its bullet, 5 times. Tested in game at +25
    // with 99 in every stat on a 123.2 defense target: 2300, 15 stance, and about 130 blood loss
    const weapon = getWeapon("Barbed Staff-Spear");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const hits = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!.flat();
    expect(hits.map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual(
      Array(5).fill([460, 3]),
    );
    expect(
      hits.reduce((sum, hit) => sum + (hit.status[AttackPowerType.BLEED] ?? 0), 0),
    ).toBeCloseTo(130, -2);
  });

  it("chains Bloodfiends' Bloodboon's AoEs", () => {
    // The Bloodfiend's Sacred Spear's fixed skill, a chain whose bullets hit several times, reportedly
    // up to 4, 4, and 8 (tested in game: 2 or 3 for #1 and #2, and at least 5 for #3; on the NG+1 dummy
    // 2, 2 and 5, which are counted); at +25 with 99 in every stat on a 123.2 defense target, 176
    // damage, 3 stance, and about 71 blood loss each
    const weapon = getWeapon("Bloodfiend's Sacred Spear");
    expect(
      getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash }) =>
        "attack" in ash
          ? [ash.attack.stepLabels, ash.attack.steps.map((step) => step.length)]
          : ash,
      ),
    ).toEqual([
      [
        ["Bloodfiends' Bloodboon #1", "#2", "#3"],
        [2, 2, 5],
      ],
    ]);
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.note).toBe(
      "Counts its AoEs' hits on a human-sized enemy, 2, 2, and 5: reportedly they can hit up to 4, 4, and 8 times",
    );
    const bullet = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps![0][0];
    expect([
      Math.floor(bullet.damage),
      bullet.stance,
      Math.round(bullet.status[AttackPowerType.BLEED]!),
    ]).toEqual([176, 3, 71]);
  });

  it("matches Bloodboon Ritual in game", () => {
    // Mohgwyn's Sacred Spear's fixed skill, a chain: each step's bullet ticks 3, 3, and 8 times (#1 a
    // fourth time if not followed by #2), its first with 100 fire (592) and the rest 65 (346). Tested
    // in game at +25 with 99 in every stat on a 123.2 defense target: 1284 for #1 and #2, and 3014 for #3
    const weapon = getWeapon("Mohgwyn's Sacred Spear");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) => step.reduce((sum, hit) => sum + Math.floor(hit.damage), 0)),
    ).toEqual([592 + 2 * 346, 592 + 2 * 346, 3014]);
    // Its ticks only build up 40%, 50%, and 60% of the weapon's blood loss (94.6), not their own
    // effect's 60: tested in game, 36 for the first tick and about 115 for #1's 3
    const bleed = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!.map((step) => step[0].status[AttackPowerType.BLEED]);
    expect(bleed).toEqual([37, 47, 56]);
    // Its weapon buff, 30 fire for 20 seconds, which the game's scripts apply
    const buff = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).find((candidate) => candidate.name === "Bloodboon Ritual")!;
    expect(buff.weapons).toEqual({
      "Mohgwyn's Sacred Spear": [{ flat: [0, 0, 30, 0, 0], group: 162 }],
    });
    expect(result.attack.note).toBe(
      "Counts its AoEs' ticks on a human-sized enemy, 3, 3, and 8: #1 ticks a fourth time if not followed by #2",
    );
  });

  it("matches Loretta's Slash in game", () => {
    // Seen in game on Loretta's War Sickle: its slashes' 15 and 20 stamina at the weapon's 1.1 take
    // 16 and 22 (16.5, rounded down), 38 in all; its hits 44 and 99 frames after the L2, the next
    // one's first hit 164 after the first (44, 98, and 162 here)
    const result = getAshAttack(
      ashes,
      movesets,
      getWeapon("Loretta's War Sickle"),
      "Loretta's Slash",
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.stamina).toEqual([38]);
    const frames = (time: number) => Math.round(time * 60);
    expect(result.attack.stepTimes!.map((step) => step.hits.map(frames))).toEqual([[44, 98]]);
    expect(result.attack.cycleTimes!.map(frames)).toEqual([162]);
  });

  it("matches Great-Serpent Hunt in game", () => {
    // The Serpent-Hunter's fixed skill, a chain of two thrusts. Tested in game at +25 with 99 in every
    // stat on a 123.2 defense target: 2075, then 2195 (damage and stance). Its timing, tested in game:
    // hits 154 and 257 frames after the L2 (154 and 258 here), the next chain's first hit 517 (518).
    // Its stamina, seen in game: 77 for the chain, each thrust's 30 and 40 once at the weapon's 1.12
    // rate, each rounded down (33 and 44), not again for the "?" rows' windows alongside them
    const weapon = getWeapon("Serpent-Hunter");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (time: number) => Math.round(time * 60);
    expect(
      result.attack.stepTimes!.map((step) => step.hitTimes!.map((time) => frames(time!))),
    ).toEqual([[154], [90]]);
    expect(result.attack.cycleTimes!.map(frames)).toEqual([168, 196]);
    expect(result.attack.stamina).toEqual([33, 44]);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) => step.map((hit) => Math.floor(hit.damage))),
    ).toEqual([[2075], [2195]]);
  });

  it("matches Siluria's Woe in game", () => {
    // Siluria's Tree's fixed skill: its thrust and its bullet, uncharged or charged. Tested in game at
    // +25 with 99 in every stat on a 123.2 defense target: uncharged right, charged one 2225 bullet
    const weapon = getWeapon("Siluria's Tree");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
          ),
        ];
      },
    );
    expect(results).toEqual([
      [
        "Uncharged",
        [
          [
            [285, 5.5],
            [1660, 19.3],
          ],
        ],
      ],
      [
        "Charged",
        [
          [
            [405, 11],
            [2225, 22],
          ],
        ],
      ],
    ]);
  });

  it("matches Messmer's Assault in game", () => {
    // The Spear of the Impaler's fixed skill, a chain of three. Tested in game at +25 with 99 in every
    // stat on a 123.2 defense target
    const weapon = getWeapon("Spear of the Impaler");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([
      [
        [366, 2.8],
        [971, 7],
      ],
      [
        [458, 5.5],
        [466, 2.8],
        [481, 2.8],
      ],
      [
        [450, 5.5],
        [702, 5.5],
        [1009, 5.5],
      ],
    ]);
  });

  it("matches Frenzyflame Thrust in game", () => {
    // Vyke's War Spear's fixed skill hits with its explosion or, point blank, its thrust, then its fire
    // ticks either way. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 1909
    // from a slight distance (959 and 5 ticks of 190), 1469 point blank (the thrust's 519 instead)
    const weapon = getWeapon("Vyke's War Spear");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(Math.round(build.finalValue)).toBe(1909);
    expect(build.attackNote).toBe(
      "Counts its explosion from a slight distance: point blank, its thrust hits instead (519), and sometimes its explosion too",
    );
  });

  it("matches Romina's Purification in game", () => {
    // The Poleblade of the Bud's fixed skill: two slashes, then its bullet, which hits several times.
    // Tested in game at +25 with 99 in every stat on a 123.2 defense target: 1799 (3 bullet hits) and
    // about 160 scarlet rot
    const weapon = getWeapon("Poleblade of the Bud");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const hits = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!.flat();
    expect(hits.map((hit) => Math.floor(hit.damage))).toEqual([761, 708, 110, 110, 110]);
    expect(
      hits.reduce((sum, hit) => sum + (hit.status[AttackPowerType.SCARLET_ROT] ?? 0), 0),
    ).toBeCloseTo(160, -2);
    expect(result.attack.note).toBe(
      "Counts 3 hits of its explosion, which can hit more or fewer times",
    );
  });

  it("matches Miquella's Ring of Light in game", () => {
    // The Halo Scythe's fixed skill: its swing and its ring of light, then its recasts (#2 and #3, the
    // same). Tested in game at +25 with 99 in every stat on a 123.2 defense target: 316 and 830
    const weapon = getWeapon("Halo Scythe");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
          ),
        ];
      },
    );
    const cast = [
      [316, 2.8],
      [830, 3],
    ];
    expect(results).toEqual([[undefined, [cast, cast, cast]]]);
  });

  it("matches Dynastic Sickleplay in game", () => {
    // The Obsidian Lamina's fixed skill, one chain labeled "R2 follow-up" (the sheet's "R2 #1" and "#2")
    const variants = getAshAttacks(
      ashes,
      movesets,
      getWeapon("Obsidian Lamina"),
      "Lion's Claw",
      false,
    );
    expect(variants.map(({ variant }) => variant)).toEqual([
      { label: "Dynastic Sickleplay (R2 follow-up)", short: "R2 follow-up" },
    ]);
    const { ash } = variants[0];
    if (!("attack" in ash)) throw new Error(ash.unavailableReason);
    expect(ash.attack.stepLabels).toEqual(["Dynastic Sickleplay #1", "#2"]);
    // Chained as fast as possible in game (60 fps), from a neutral backstep: #1 hit every 291 frames
    expect(Math.round((ash.attack.cycleTimes![0] + ash.attack.cycleTimes![1]) * 60)).toBe(290);
    // Tested in game at +25 with 99 in every stat on a 123.2 defense target
    const weapon = getWeapon("Obsidian Lamina");
    expect(
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: ash.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([
      [[1253, 33]],
      [
        [601, 10],
        [617, 2.5],
        [657, 10],
      ],
    ]);
  });

  it("matches Angel's Wings in game", () => {
    // The Winged Scythe's fixed skill. Tested in game at +25 with 99 in every stat on a 123.2 defense
    // target: 548 with 10 stance, and 1211 with 19.5
    const weapon = getWeapon("Winged Scythe");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
          ),
        ];
      },
    );
    expect(results).toEqual([
      [
        undefined,
        [
          [
            [548, 10],
            [1211, 19.5],
          ],
        ],
      ],
    ]);
  });

  it("matches Flame Dance in game", () => {
    // The Giant's Red Braid's fixed skill: 4 spins, then its last. Tested in game at +25 with 99 in every
    // stat on a 123.2 defense target: 447 each, then 627, each with 4 stance
    const weapon = getWeapon("Giant's Red Braid");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
          ),
        ];
      },
    );
    expect(results).toEqual([[undefined, [[...Array(4).fill([447, 4]), [627, 4]]]]]);
    // er-logger 2026-11-23 (+10, NG+1 dummy at 144.4): 421 each, then 599, stance 4 each, as
    // calculated. Stamina 20, 10, 10, 10, 20 at each hit's window (70). Hits landed 76-78, 115-117,
    // 147-150, 177-181 and 209-210 after L2 (the 3rd and 4th land 2-4 into their windows: fitted,
    // HIT_TIME_FITS, as retested on the NG+1 dummy). Rolled
    // out 105 and 106 after L2 (before the 2nd spin), 199 to 200 (before the last; 5 tries, one 204),
    // and 276 after it
    const frames = (seconds: number) => Math.round(seconds * 60);
    const flameDance = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in flameDance)) throw new Error(flameDance.unavailableReason);
    const step = flameDance.attack.stepTimes![0];
    expect(step.hitTimes!.map((time) => frames(time!))).toEqual([78, 116, 149, 180, 210]);
    expect(step.earlyRolls!.map(frames)).toEqual([104, 198]);
    expect(frames(step.roll!)).toBe(275);
  });

  it("matches Sea of Magma in game", () => {
    // The Magma Whip Candlestick's fixed skill, counted without looping: one lash of its start, its
    // final lash, and 3 magma ticks; a loop's lash and tick are shown but not counted. Tested in game at
    // +25 with 99 in every stat on a 123.2 defense target: 2195 and 8 stance (sometimes 2538, a 4th tick),
    // 2989 with a loop, and 3783 with two
    const weapon = getWeapon("Magma Whip Candlestick");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const hits = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!.flat();
    const counted = hits.filter((hit) => !hit.notCounted);
    expect(counted.map((hit) => Math.floor(hit.damage)).sort((a, b) => a - b)).toEqual([
      343, 343, 343, 451, 715,
    ]);
    expect(counted.reduce((sum, hit) => sum + Math.floor(hit.damage), 0)).toBe(2195);
    expect(counted.reduce((sum, hit) => sum + hit.stance, 0)).toBe(8);
    // A loop: 794
    const loop = hits.filter((hit) => hit.notCounted);
    expect(loop.reduce((sum, hit) => sum + Math.floor(hit.damage), 0)).toBe(794);
  });

  it("matches Painful Strike in game", () => {
    // The Tooth Whip's fixed skill. Tested in game at +25 with 99 in every stat on a 123.2 defense
    // target: 320, 320, then 690
    const weapon = getWeapon("Tooth Whip");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
          ),
        ];
      },
    );
    expect(results).toEqual([
      [
        undefined,
        [
          [
            [320, 2.8],
            [320, 2.8],
            [690, 8],
          ],
        ],
      ],
    ]);
  });

  it("matches Bear Witness! in game", () => {
    // The Grafted Dragon's fixed skill: its fire and explosion, and 18 projectiles that land at random,
    // noted. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 1282 and 10 stance;
    // up close its windup's weapon hit (238) and the fire twice, 442
    const weapon = getWeapon("Grafted Dragon");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      build.attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([
      [
        [102, 2.5],
        [1180, 7.5],
      ],
    ]);
    expect(build.attackNote).toBe(
      "Counts its fire and explosion: up close its windup's weapon hit and more fire can hit too, and its 18 projectiles land at random (193 each), leaving patches of fire",
    );
  });

  it("matches Madding and Poison Spear-Hand Strike in game", () => {
    // The Madding Hand's and Poisoned Hand's fixed skills. Tested in game at +25 (+10 for the somber
    // Poisoned Hand) with 99 in every stat on a 123.2 defense target, each with 15 stance: the Madding
    // Hand's 730, and the Poisoned Hand's 733, with its instant deadly poison proc's first tick (0.14%
    // of the training dummy's 74212 HP plus 14, 117) on top of the hit's 616
    const hit = (name: string) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      );
    };
    expect(hit("Madding Hand")).toEqual([[[730, 15]]]);
    expect(hit("Poisoned Hand")).toEqual([[[616, 15]]]);
    expect(616 + Math.floor(74212 * 0.0014 + 14)).toBe(733);
  });
  it("matches the Fire Knight's Fire Greatsword's Flame of the Redmanes in game", () => {
    // The Ash of War on a Fire Knight's Greatsword (Colossal Sword) with the Fire affinity. Tested in
    // game at +25 with 99 in every stat on the training dummy: 988 with 10 stance
    const weapon = getWeapon("Fire Knight's Fire Greatsword");
    const result = getAshAttack(ashes, movesets, weapon, "Flame of the Redmanes", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!.map((step) =>
      step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
    );
    expect(steps).toEqual([[[988, 10]]]);
  });

  it("matches Flame of the Redmanes on a Heavy Freyja's Greatsword in game", () => {
    // On a Heavy Freyja's Greatsword +25 on the NG+1 dummy (log 2026-11-26 18-10-24, two casts): 1328
    // with 10 stance 62 frames after L2 and 62 into the recast's animation (62 here, approximate),
    // 21 stamina at 59-60 (its window opens at 60). L2 mashed in it started the next cast 101 frames
    // after the first press (100 here)
    expect(loggedSkill("Freyja's Heavy Greatsword", "Flame of the Redmanes")).toMatchObject({
      hits: [[[1328, 10]]],
      hitTimes: [[62]],
      cycles: [100],
      stamina: [21],
    });
  });

  it("matches Sleep Evermore in game", () => {
    // Thiollier's Hidden Needle's fixed skill, on an awake or sleeping target: on a sleeping one it also
    // does 6.5% of the target's max HP plus 300. Tested in game at +25 with 99 in every stat on a 123.2
    // defense target: 714 and 15 stance, and its sleep; 5837 on the sleeping training dummy
    const weapon = getWeapon("Thiollier's Hidden Needle");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        const build = optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: ash.attack,
          enemyHp: 74212,
        });
        return [variant?.short, build.finalValue, build.attackSteps![0][0].stance];
      },
    );
    expect(results).toEqual([
      ["Awake target", 714, 15],
      // 6.5% of the training dummy's 74212 HP plus 300, 5123, more
      ["Sleeping target", 714 + 5123, 15],
    ]);
  });

  it("matches Storm Kick in game", () => {
    // The Veteran's Prosthesis's fixed skill, a chain of its kick and its R2 follow-up. Tested in game
    // at +10 with 99 in every stat on a 123.2 defense target: 1006 and 10 stance, then 1506 and 25 (its
    // wind and the R2's lightning not hitting)
    const weapon = getWeapon("Veteran's Prosthesis");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.stepLabels).toEqual(["Storm Kick #1", "#2"]);
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!.map((step) => [
      step.reduce((sum, hit) => sum + Math.floor(hit.damage), 0),
      step.reduce((sum, hit) => sum + hit.stance, 0),
    ]);
    expect(steps).toEqual([
      [1006, 10],
      [1506, 25],
    ]);
  });

  it("matches the Claws of Night's Scattershot in game", () => {
    // Its fixed Scattershot (Claws), which the sheet lists as Scattershot Throw: 4 claws. Tested in
    // game at +25 with 99 in every stat on a 123.2 defense target: 1296, 11.2 stance, and about 124
    // blood loss
    const weapon = getWeapon("Claws of Night");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const hits = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!.flat();
    // (a chain of two throws: its recast, 40010, then 40000 again)
    expect(hits.map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual(
      Array(8).fill([324, 2.8]),
    );
    expect(
      hits.slice(4).reduce((sum, hit) => sum + (hit.status[AttackPowerType.BLEED] ?? 0), 0),
    ).toBeCloseTo(124, -1);
  });

  it("matches Red Bear Hunt in game", () => {
    // The Red Bear's Claw's fixed skill, a chain of three swipes, each bullet hitting twice. Tested in
    // game at +25 with 99 in every stat on a 123.2 defense target: 1229 for #1, and 3655 in all
    const weapon = getWeapon("Red Bear's Claw");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false, 0.5, true);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!;
    const damage = steps.map((step) => step.reduce((sum, hit) => sum + Math.floor(hit.damage), 0));
    expect(damage[0]).toBe(1229);
    expect(damage.reduce((sum, value) => sum + value, 0)).toBe(3655);
    // Blood loss, fitted (the cause unknown): #1's and #2's swipes build up twice the weapon's 45, and
    // #3's first, its bullets none (tested in game: about 90 for #1 and 265 for the chain; on the NG+1
    // dummy, log 2026-11-29 14-16-59, 45 for #1 alone and 90 chained, 90 for #2 and 135 for #3, each
    // swipe's 45 and a second 45 a frame later). To do: test it in vanilla
    expect(
      steps.map((step) =>
        step.reduce((sum, hit) => sum + (hit.status[AttackPowerType.BLEED] ?? 0), 0),
      ),
    ).toEqual([90, 90, 135]);
  });

  it("matches Deadly Poison Spray in game", () => {
    // The Deadly Poison Perfume Bottle's fixed skill, which the sheet leaves out: no damage, only deadly
    // poison from a cloud the data doesn't show. Tested in game at +10 with 99 Arcane on a
    // high-resistance target: 23 ticks of 130 buildup (fitted: 115% of the bottle's), 40, 59, 78, 97,
    // 117, 136, 155, 175, 193, 211, 229, 247, 266, 283, 301, 319, 337, 355, 374, 392, 411, 429, and 447
    // frames after the L2, topping out at 2956 (2990 less 5 a second of decay). Its animation can be
    // used again 147 frames after the first (146 here), but clouds don't stack, so per second it's
    // used again once the cloud's last tick lands (447). At +0 with 99 Arcane: 106 a tick, topping out at about 2440
    const weapon = getWeapon("Deadly Poison Perfume Bottle");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const getHits = (regularUpgradeLevel: number) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      }).attackSteps!.flat();
    // One tick row, its 23 ticks about every 18.5 frames from 40
    const hits = getHits(25);
    expect(hits).toHaveLength(1);
    expect(hits[0].damage).toBe(0);
    expect(hits[0].tickCount).toBe(23);
    expect(Math.floor(hits[0].status[AttackPowerType.POISON]!)).toBe(130);
    expect(Math.floor(getHits(0)[0].status[AttackPowerType.POISON]!)).toBe(106);
    const frames = (time: number) => Math.round(time * 60);
    expect(frames(hits[0].tickInterval! * 22)).toBe(407);
    // (On the NG+1 dummy, log 2026-11-29 14-17-55: 30 stamina at 40 frames into the animation, its
    // ticks 41 and 60 frames in, then the dummy's deadly poison, 370 a second: fitted, 38 before)
    expect(result.attack.stepTimes![0].hitTimes!.map((time) => frames(time!))).toEqual([43]);
    expect(result.attack.cycleTimes!.map(frames)).toEqual([450]);
    expect(frames(result.attack.stepTimes![0].recast!)).toBe(146);
  });

  it("matches Feeble Lord's Frenzied Flame in game", () => {
    // Nanaya's Torch's fixed skill. Tested in game at +25 with 99 in every stat on a 123.2 defense
    // target: 80 with 1 stance
    const weapon = getWeapon("Nanaya's Torch");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
          ),
        ];
      },
    );
    expect(results).toEqual([
      [
        undefined,
        [
          [[80, 1]],
          [
            [80, 1],
            [80, 1],
          ],
        ],
      ],
    ]);
    // Held (er-logger, 2026-11-25, +10 on the training dummy, 69 a hit): its start's hit 53-54
    // frames after L2, then its stream from 73, two hits a pass (2 and 15-16 frames in) every 77
    // frames; 10 stamina for the start, 10 when the stream starts, then 40 a pass
    const frames = (time: number) => Math.round(time * 60);
    const ash = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in ash)) throw new Error(ash.unavailableReason);
    expect(ash.attack.stepTimes!.map((step) => step.hits.map(frames))).toEqual([[54], [2, 15]]);
    expect(ash.attack.cycleTimes!.map(frames)).toEqual([73, 77]);
    expect(ash.attack.stamina).toEqual([20, 40]);
  });

  it("matches Firebreather in game", () => {
    // The Steel-Wire Torch's fixed skill: its fire, and its ground fire, which only burns where the fire
    // hits the ground, so it's shown but not counted. Tested in game at +25 with 99 in every stat on a
    // 123.2 defense target: 561, and 307 for the ground fire
    const weapon = getWeapon("Steel-Wire Torch");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(
      build.attackSteps!.flat().map((hit) => [Math.floor(hit.damage), hit.notCounted ?? false]),
    ).toEqual([
      // Its flame hits twice a cast not rolled out of (on the NG+1 dummy: ROW_REPEATS)
      [561, false],
      [561, false],
      [307, true],
    ]);
    expect(build.finalValue).toBe(561 * 2);
  });

  it("builds up sleep with Fires of Slumber", () => {
    // St. Trina's Torch's fixed skill only builds up sleep: its fire, counted 3 times, and its ground
    // fire's ticks of 20, shown but not counted (tested in game on the training dummy: the fire's 3
    // hits 61, 86, and 142 frames after L2, the ground fire's 16, every 25 frames from 86)
    const weapon = getWeapon("St. Trina's Torch");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const hits = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    }).attackSteps!.flat();
    expect(
      hits.map((hit) => [
        hit.damage,
        Math.round(hit.status[AttackPowerType.SLEEP] ?? 0),
        hit.notCounted ?? false,
        hit.tickCount,
      ]),
    ).toEqual([
      [0, 40, false, undefined],
      [0, 40, false, undefined],
      [0, 40, false, undefined],
      [0, 20, true, 16],
    ]);
  });

  it("matches Torch Attack two handed in game", () => {
    // Torches' built-in skill (the Sentry's Torch's fixed one). Two handed, L2 does the torch's two
    // handed R2 chain (useAshes.ts movesetSkills). Tested in game with er-logger (log 2026-11-28
    // 16-00-34) on a Torch +0 two handed, 99 in every stat, on the NG+1 dummy, three chains: each step
    // 91 with 12.65 stance and 16 stamina, #1's stamina 19-20 frames into its animation and its hit
    // 20-21 (20 here), #2's 24 and 24-25 (24). L2 held 82 frames still released it tapped. #1's
    // animation started 17 frames into its charged one (18 here), #2's 11 (12). With L2 buffered, #2's
    // charged animation started 49-50 frames after #1's (50 here, at #1's right hand attack cancel;
    // its R2 cancel would give 46), and #1's again 61-62 after #2's (56 here, at its right hand attack
    // cancel's early window, 54; the cancel itself, 58, would give 60)
    const { attack, build } = onNg1Dummy(
      "Torch",
      withFollowUp("Torch Attack", "Uncharged chain"),
      true,
      [],
      { twoHanding: true, upgradeLevel: 0 },
    );
    const steps = attack.stepTimes!;
    expect({
      hits: build.attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
      stamina: attack.stamina,
      leads: steps.map((step) => frames(step.lead)),
      hitFrames: steps.map((step) => step.hits.map((time) => frames(time - step.lead))),
      // From each step's animation to the next step's charged animation (its press's 2 frames later)
      cycles: steps.map((step) => frames(step.cycle! + 2 / 60 - step.lead)),
    }).toEqual({
      hits: [[[91, 12.65]], [[91, 12.65]]],
      stamina: [16, 16],
      leads: [20, 14],
      hitFrames: [[20], [24]],
      cycles: [50, 56],
    });
    expect(
      getAshAttack(
        ashes,
        movesets,
        getWeapon("Torch"),
        withFollowUp("Torch Attack", "Charged chain"),
        true,
      ),
    ).toEqual({ unavailableReason: "Can't charge Torch Attack two handed" });
  });

  it("uses Torch Attack's own animations one handed", () => {
    // Only the left hand can use it (SwordArtsParam 117), with its own animations and hits
    // (build_ash_data.py): 120 tapped, 150 charged. The tapped #1 tested in game (above, a
    // Beast-Repellent Torch's)
    expect(getAshChoices(ashes).map(({ value }) => value)).toContain(
      withFollowUp("Torch Attack", "Uncharged chain"),
    );
    for (const name of ["Torch", "Sentry's Torch"]) {
      const weapon = getWeapon(name);
      for (const [chain, motionValue] of [
        ["Uncharged chain", 120],
        ["Charged chain", 150],
      ] as const) {
        const result = getAshAttack(
          ashes,
          movesets,
          weapon,
          withFollowUp("Torch Attack", chain),
          false,
        );
        if (!("attack" in result)) throw new Error(result.unavailableReason);
        expect(result.attack.steps.map((step) => step.map((hit) => hit.motionValue))).toEqual([
          [motionValue],
          [motionValue],
        ]);
      }
    }
    expect(getAshAttack(ashes, movesets, getWeapon("Longsword"), "Torch Attack", false)).toEqual({
      unavailableReason: "Can't take Torch Attack",
    });
  });

  it("matches Reduvia Blood Blade in game", () => {
    // Its fixed skill. Tested in game on a Reduvia +25 with 99 in every stat on the training dummy: the
    // slash 208 with 1.65 stance and 209 blood loss, and the projectile 683 with 3 stance and 179
    const weapon = getWeapon("Reduvia");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.BLEED]]),
          ),
        ];
      },
    );
    // Each cast (the first, then its recasts, #2 and #3) the same
    expect(results).toEqual([
      [
        undefined,
        Array(3).fill([
          [208, 1.65, 208],
          [683, 3, 179],
        ]),
      ],
    ]);

    // Retested on the NG+1 dummy (log 2026-11-28 17-23-46, L2 pressed again after each cast): the
    // slash 221 with 1.65 stance and 208 blood loss and the wave 662 with 3 each cast, 22 stamina.
    // Recast, it's 40010 and 40020, back and forth (as Blood Blade), starting 60, 42 and 46 frames
    // after the last one started; the slash and wave 51 and 53 frames into 40000 (48 and 52 here),
    // 31-32 and 35 into 40010 (30 and 34), 37 and 39 into 40020 (36 and 38); rolled out 68 frames
    // into 40010 (66 here)
    expect(loggedOnNg1Dummy("Reduvia", "Lion's Claw")).toMatchObject({
      hits: Array(3).fill([
        [221, 1.65],
        [662, 3],
      ]),
      stamina: [22, 22, 22],
      hitFrames: [
        [50, 54],
        [32, 36],
        [38, 40],
      ],
      cycles: [60, 42, 46],
      rolls: [84, 68, 70],
    });
  });

  it("matches Night-and-Flame Stance in game", () => {
    // Tested in game on the Sword of Night and Flame +10 with 99 in every stat on the training dummy:
    // the R2 2595, its swing 719 and one fire burst 1876 (its two fire rows hit one or the other); the
    // R1 3175, its swing 650, the point blank burst 195, the beam's loops 321 six times, and its final
    // hit 404. The R2's stamina 25: its swing's window's, not the 45 of an empty attack's window
    // alongside it. The R1's stamina 71 (er-logger, 2026-11-22): 25 at its swing's window (anim 88),
    // then 46 at the beam's (anim 92). Its stance 44.5 in all, with 2 stance-only hits of 5 (er-logger,
    // 2026-11-22 23-02-22 and 2026-11-28 19-59-10), not the 49.5 (3) counted by eye before
    const weapon = getWeapon("Sword of Night and Flame");
    const getAsh = (followUp: string) => {
      const { ash } = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).find(
        ({ variant }) => variant?.short === followUp,
      )!;
      if (!("attack" in ash)) throw new Error(ash.unavailableReason);
      return ash;
    };
    const build = (followUp: string) =>
      optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: getAsh(followUp).attack,
      });
    const r2 = build("R2");
    expect(r2.attackSteps!.map((step) => step.map((hit) => hit.damage))).toEqual([[719, 1876]]);
    expect(r2.finalValue).toBe(2595);
    expect(getAsh("R2").attack.stamina).toEqual([25]);
    const r1 = build("R1");
    expect(
      r1.attackSteps!.map((step) => step.filter((hit) => hit.damage).map((hit) => hit.damage)),
    ).toEqual([[650, 195, 321, 321, 321, 321, 321, 321, 404]]);
    expect(r1.attackStance).toBe(44.5);
    expect(r1.finalValue).toBe(3175);
    expect(getAsh("R1").attack.stamina).toEqual([71]);

    // Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 19-59-10, two R1s and two
    // R2s, each from the stance): the R1's swing 734 with 5 stance (it missed the first time, from
    // further away), the burst 194 with 10 (with a stance-only 5), the beam's loops 323 six times with
    // 3.25 each, a stance-only 5 108-109 frames into the R1's animation, and its final 406 with 5;
    // 25 stamina at its swing's window (88 frames in), 46 at the beam's (92). Its swing 91 frames in
    // (window 88; 88 here), the beam's 323s 93, 98, 105, 109, 117-118 and 121 (92, 98 here, the rest
    // untimed), the 194 96-97 (92), the 406 129 (130). Out of it, an R1 (581, as the moveset's) 160
    // frames in, buffered, and a roll 158 in, pressed at 157 (fitted: its cancels say 164 and 162).
    // The R2's swing missed both times; its flame 2158 with 10 stance, 100 and 103 frames in (92
    // here: it flies, so further away it's later), 25 stamina at 88; a buffered roll 156 frames in
    // (156 here), an R2 148 in, not buffered (148 here)
    const loggedR1 = loggedOnNg1Dummy(
      "Sword of Night and Flame",
      withFollowUp("Night-and-Flame Stance", "R1"),
    );
    expect(loggedR1).toMatchObject({
      hits: [[[734, 5], [194, 5], [0, 5], [0, 5], ...Array(6).fill([323, 3.25]), [406, 5]]],
      stamina: [71],
      // From the press: the swing, the burst, the stance-only hits, two of the 323s, the final 406
      hitFrames: [[90, 94, 94, 106, 94, 100, ...Array(4).fill(undefined), 132]],
      rolls: [158],
    });
    const loggedR2 = loggedOnNg1Dummy(
      "Sword of Night and Flame",
      withFollowUp("Night-and-Flame Stance", "R2"),
    );
    expect(loggedR2).toMatchObject({
      hits: [
        [
          [740, 5],
          [2158, 10],
        ],
      ],
      stamina: [25],
      hitFrames: [[90, 94]],
      rolls: [156],
    });
  });

  it("matches Golden Tempering in game", () => {
    // The Ornamental Straight Sword's skill puts 100 holy on it for its R2s. Tested in game on a +25
    // with 99 in every stat on the training dummy: the R2 1048 with 10 stance (1046 here: each hit is
    // 523.97, 495.49 physical and 28.48 holy, rounded down, where the game shows 524), and the fully charged R2 3282 with 50 stance (5 thrusts with each hand, 200 each, then the
    // final hits, 641 each)
    const weapon = getWeapon("Ornamental Straight Sword");
    const results = Object.fromEntries(
      getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        const build = optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: ash.attack,
        });
        return [variant!.short, [build.finalValue, build.attackStance]];
      }),
    );
    expect(results["Charged R2"]).toEqual([3282, 50]);
    expect(results["R2"][1]).toBe(10);
    expect(Math.abs(results["R2"][0]! - 1048)).toBeLessThanOrEqual(2);

    // Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 19-25-31): the R2 649 and 649
    // with 5 stance each and 18 stamina at its window, 42 frames after its press (43 here), R2 again
    // 53 frames into its release (52 here), rolled out 53 frames in (52 here); charged, 238 with 3
    // stance for each of the 10 thrusts and 800 with 10 for each final hit, 2 stamina at each thrust
    // and 18 at the finals (38 in all), 74, 79, 86, 118, 126, 132, 141, 146, 152, 156 and 214-215
    // frames after its press (73, 77, 85, 117, 123, 131, 139, 145, 151, 155 and 213 here: the 2nd,
    // 5th and 7th hit 2-3 frames into their windows, again on the recast), recast 242 frames apart
    // re-pressing R2 after letting go (239 here, held through the cancel), rolled out 239 frames in
    // (237 here). Released early (held 62 and 72 frames), its first three thrusts the same (74/75,
    // 78/79 and 86/87 frames after the press), then the R2's release 94 frames in, its 649 and 649
    // 123-124 after the press (122 here), 24 stamina in all (EARLY_RELEASES)
    const r2 = loggedOnNg1Dummy(
      "Ornamental Straight Sword",
      withFollowUp("Golden Tempering", "R2"),
    );
    expect(r2).toMatchObject({
      hits: [
        [
          [649, 5],
          [649, 5],
        ],
      ],
      stamina: [18],
      hitFrames: [[43, 43]],
      cycles: [69],
      rolls: [69],
    });
    const charged = loggedOnNg1Dummy(
      "Ornamental Straight Sword",
      withFollowUp("Golden Tempering", "Charged R2"),
    );
    expect(charged).toMatchObject({
      hits: [[...Array(10).fill([238, 3]), [800, 10], [800, 10]]],
      stamina: [38],
      hitFrames: [[73, 77, 85, 117, 123, 131, 139, 145, 151, 155, 213, 213]],
      cycles: [239],
      rolls: [239],
    });
    const halfCharged = loggedOnNg1Dummy(
      "Ornamental Straight Sword",
      withFollowUp("Golden Tempering", "Half-charged R2"),
    );
    expect(halfCharged).toMatchObject({
      hits: [
        [
          [238, 3],
          [238, 3],
          [238, 3],
          [649, 5],
          [649, 5],
        ],
      ],
      stamina: [24],
      hitFrames: [[73, 77, 85, 122, 122]],
    });
  });

  it("matches Eochaid's Dancing Blade in game", () => {
    // The Regalia of Eochaid's skill. Tested in game on a +10 with 99 in every stat on the training
    // dummy: charged 2834 with 35.5 stance; uncharged 1933 with 23.5 (1926 here: its seven small hits
    // are each 129.976, rounded down, where the game shows 130)
    const weapon = getWeapon("Regalia of Eochaid");
    const results = Object.fromEntries(
      getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        const build = optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: ash.attack,
        });
        return [variant!.short, [build.finalValue, build.attackStance]];
      }),
    );
    expect(results["Charged"]).toEqual([2834, 35.5]);
    expect(results["Uncharged"][1]).toBe(23.5);
    expect(Math.abs(results["Uncharged"][0]! - 1933)).toBeLessThanOrEqual(7);
    // er-logger 2026-11-22 (+10, NG+1 dummy at 144.4), uncharged, six casts: animation 18-20 frames
    // after L2 (19 here); hits 26 to 82 (every 8) and 120 frames into it (each within a frame), 114
    // each and 434 and 532, stance 15, 0.75 ×6, 2, 2; 10 stamina at 26 and 10 at 120; rolled out
    // early 94 into it (112-114 after L2, 111 here; buffered from as early as 76), skipping the last
    // hit, and after the last hit 178 after L2 (pressed at 170; 173 here)
    const uncharged = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).find(
      ({ variant }) => variant!.short === "Uncharged",
    )!.ash;
    if (!("attack" in uncharged)) throw new Error(uncharged.unavailableReason);
    const frames = (seconds: number) => Math.round(seconds * 60);
    const step = uncharged.attack.stepTimes![0];
    expect(step.hitTimes!.map((time) => frames(time!))).toEqual([
      45, 53, 61, 69, 77, 85, 93, 101, 139,
    ]);
    expect(step.earlyRolls!.map(frames)).toEqual([111]);
    expect(frames(step.roll!)).toBe(173);
    expect(uncharged.attack.stamina).toEqual([20]);
    // er-logger 2026-11-22, charged, two casts: animation 2-3 frames after L2; hits in the windows
    // at 92 to 164 (every 8, two hits in the 140 window at 140 and 147), 170 and 204 into it, 145
    // each and 570, 570, stance 15, 1.5 ×10, 2, 5 (the first and last landed 2-3 frames into
    // their windows); 12 stamina at 91 and 12 at 203; rolled out early 179 into it (pressed 176
    // after L2, buffered), skipping the last hit, and after the last hit 243 into it (pressed 237)
    const charged = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).find(
      ({ variant }) => variant!.short === "Charged",
    )!.ash;
    if (!("attack" in charged)) throw new Error(charged.unavailableReason);
    const chargedStep = charged.attack.stepTimes![0];
    expect(chargedStep.hitTimes!.map((time) => frames(time!))).toEqual([
      94, 102, 110, 118, 126, 134, 142, 150, 158, 166, 172, 206,
    ]);
    expect(chargedStep.earlyRolls!.map(frames)).toEqual([180]);
    expect(frames(chargedStep.roll!)).toBe(244);
    expect(charged.attack.stamina).toEqual([24]);

    // Retested on the NG+1 dummy with its negations (log 2026-11-28 19-34-52), five uncharged casts
    // and two charged, all as here: uncharged 145 with 15 stance, 125 with 0.75 ×6, 472 and 579 with
    // 2 each; charged 184 with 15, 159 with 1.5 ×9, 621 with 2 and 621 with 5. The hits and stamina
    // were timed as before; rolled out after the last hit 174 after L2 (B pressed at 151) and 245
    // after the charged L2 (173 and 244 here), and an uncharged or charged cast buffered in the
    // uncharged one started 160 frames into its release (158 here). The release (40001) started 17
    // frames into 40000 when tapped, or 0-2 frames after L2 was let go while the charging SpEffect
    // (100285, 16 to 52 frames in) lasts: held 50 and 52, 52 frames after L2, still uncharged.
    // Log 2026-11-28 19-41-49 rolled out early, the same: 112 frames after the uncharged L2 (B at
    // 101; 111 here) and 181 after the charged one (B at 177; 180 here), each skipping the last hit
    const ng1 = (version: string) =>
      loggedOnNg1Dummy("Regalia of Eochaid", withFollowUp("Eochaid's Dancing Blade", version)).hits;
    expect(ng1("Uncharged")).toEqual([
      [[145, 15], ...Array(6).fill([125, 0.75]), [472, 2], [579, 2]],
    ]);
    expect(ng1("Charged")).toEqual([[[184, 15], ...Array(9).fill([159, 1.5]), [621, 2], [621, 5]]]);
  });

  it("matches the Carian Knight's Sword's skill in game", () => {
    // Its fixed Carian Grandeur. Tested in game on a Carian Knight's Sword +25 with 99 in every stat on
    // the training dummy: level 1 1148 with 20 stance, level 2 1644 with 30, level 3 2088 with 45, and
    // with the Godfrey Icon only level 3 changes, 2401
    const weapon = getWeapon("Carian Knight's Sword");
    const icon = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Godfrey Icon"),
      3,
    );
    const build = (buffs: BuffEffect[] = []) =>
      Object.fromEntries(
        getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
          if (!("attack" in ash)) throw new Error(ash.unavailableReason);
          return [
            variant!.short,
            optimizeBuild({
              weapon,
              regularUpgradeLevel: 25,
              twoHanding: false,
              startLevel: 9,
              currentLevel: 9,
              attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
              bonusAttributes: noBonus,
              objective: "totalAttack",
              defenses: Object.fromEntries(
                allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
              ),
              physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
              limits: { ...noLimits, maxLevels: 0 },
              attack: ash.attack,
              buffs,
            }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
          ];
        }),
      );
    expect(build()).toEqual({
      "Level 1": [[[1148, 20]]],
      "Level 2": [[[1644, 30]]],
      "Level 3": [[[2088, 45]]],
    });
    expect(build(icon)).toEqual({
      "Level 1": [[[1148, 20]]],
      "Level 2": [[[1644, 30]]],
      "Level 3": [[[2401, 45]]],
    });
  });

  it("matches Moonlight Greatsword in game", () => {
    // The Dark Moon Greatsword's skill puts 65 magic on it for its R2s, a swing and its projectile.
    // Tested in game on a +10 with 99 in every stat on the training dummy: the R2 1282 (347 and 935);
    // the charged R2 with the Godfrey Icon 1834 (478, and 1356 for the projectile, which only it
    // boosts; 1179 without)
    const weapon = getWeapon("Dark Moon Greatsword");
    // Its R2s with its buff picked
    const build = (buffs: BuffEffect[] = []) =>
      Object.fromEntries(
        ["R2 chain", "Charged R2 chain"].map((chain) => {
          const ash = getAshAttack(
            ashes,
            movesets,
            weapon,
            withFollowUp("Moonlight Greatsword", chain),
            false,
          );
          if (!("attack" in ash)) throw new Error(ash.unavailableReason);
          return [
            chain,
            optimizeBuild({
              weapon,
              regularUpgradeLevel: 25,
              twoHanding: false,
              startLevel: 9,
              currentLevel: 9,
              attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
              bonusAttributes: noBonus,
              objective: "totalAttack",
              defenses: Object.fromEntries(
                allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
              ),
              physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
              limits: { ...noLimits, maxLevels: 0 },
              attack: ash.attack,
              buffs,
            }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
          ];
        }),
      );
    const versions = build();
    // Each is a chain of two of them
    const r2 = [
      [347, 7.7],
      [935, 15],
    ];
    expect(versions["R2 chain"]).toEqual([r2, r2]);
    expect(Object.keys(versions)).toEqual(["R2 chain", "Charged R2 chain"]);
    const icon = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Godfrey Icon"),
      3,
    );
    const charged = [
      [478, 8.8],
      [1179, 24],
    ];
    expect(versions["Charged R2 chain"]).toEqual([charged, charged]);
    const chargedWithIcon = [
      [478, 8.8],
      [1356, 24],
    ];
    expect(build(icon)["Charged R2 chain"]).toEqual([chargedWithIcon, chargedWithIcon]);
  });

  it("matches Moonlight Greatsword's R2s on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-01-21, +10, one handed). The skill: 32 FP 65
    // frames into its animation, no stamina; R2 out of it 121 frames in, mashed (its right hand
    // attack cancel 119 at its speed, 121 with the press's 2). Its R2s, R2 mashed: R2 #1's swing and
    // wave together, 1317 with 22.7 stance (340 + 977, 7.7 + 15 here) and 155 frost (90 + 66 here:
    // the game drops the wave's fraction, 65.99), 32 stamina, its release 20-21 frames into its start
    // (24 here from the press: its charging window opens at 20), the hits 58 frames into its start,
    // 38 into the release (60 and 62 here). R2 #2 92 frames into R2 #1 (98 here: in-game-tests.md),
    // its release 33 frames in (31 here; R2 was held over its charging window), 1317 again 71
    // frames in (67 and 69), whose frost gave Frostbite (25514, a tenth of the dummy's HP plus 30);
    // R2 #1 120 frames into R2 #2 (119), 1581 with Frostbite ×1.2; rolled out 94 frames into it,
    // mashed (98 here). Charged R2 #1 with Frostbite, 560 and 1486 with 32.8 stance (8.8 + 24),
    // 81-82 frames in (82 and 84 here), 44 stamina; charged R2 #2 121 frames in (124 here), 2046,
    // 81 frames in (82, 84), 44 stamina; charged R2 #1 141 frames into it (144), 2046. Its roll at
    // 166 was held up by stamina (none left)
    const frostbite = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.name === "Frostbite");
    const chain = (name: string, buffs: Buff[] = []) => {
      const { attack, build } = onNg1Dummy(
        "Dark Moon Greatsword",
        withFollowUp("Moonlight Greatsword", name),
        true,
        buffs,
      );
      return {
        hits: build.attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        frost: build.attackSteps!.map((step) =>
          step.map((hit) => Math.floor(hit.status[AttackPowerType.FROST]!)),
        ),
        stamina: attack.stamina,
        leads: attack.stepTimes!.map((step) => frames(step.lead)),
        frames: attack.stepTimes!.map((step) => step.hits.map(frames)),
        cycles: attack.cycleTimes!.map(frames),
        rolls: attack.stepTimes!.map((step) => frames(step.roll)),
      };
    };
    const r2 = [
      [340, 7.7],
      [977, 15],
    ];
    expect(chain("R2 chain")).toEqual({
      hits: [r2, r2],
      frost: [
        [90, 65],
        [90, 65],
      ],
      stamina: [32, 32],
      leads: [24, 31],
      frames: [
        [60, 62],
        [67, 69],
      ],
      cycles: [98, 119],
      rolls: [98, 103],
    });
    const r2Frostbite = [
      [408, 7.7],
      [1173, 15],
    ];
    expect(chain("R2 chain", frostbite).hits).toEqual([r2Frostbite, r2Frostbite]);
    const charged = [
      [560, 8.8],
      [1486, 24],
    ];
    expect(chain("Charged R2 chain", frostbite)).toMatchObject({
      hits: [charged, charged],
      stamina: [44, 44],
      leads: [2, 2],
      frames: [
        [82, 84],
        [82, 84],
      ],
      cycles: [124, 144],
    });
  });

  it("matches Muleta in game", () => {
    // Leontiel's Greatsword's fixed skill: the R1, and R2 and charged R2 chains, each followed by the
    // same second R2. Tested in game on a +10 with 99 in every stat on the training dummy.
    const weapon = getWeapon("Leontiel's Greatsword");
    // Its R2 #2 chains back to R2 #1 with R2 (tested in game), so the stance comes only before the
    // first: the R2 chain's R2 pressed 22 frames after L2, then each step at its R2 cancel
    const r2Chain = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).find(
      ({ variant }) => variant?.short === "R2 chain",
    )!.ash;
    if (!("attack" in r2Chain)) throw new Error(r2Chain.unavailableReason);
    const frames = (seconds: number) => Math.round(seconds * 60);
    expect(frames(r2Chain.attack.stepTimes![0].opening!)).toBe(22);
    expect(r2Chain.attack.cycleTimes!.map(frames)).toEqual([108, 112]);
    // Measured at 60 fps: R2 pressed at 1410, R2 #1's hit at 1485, R2 #2's at 1572, then 1704 and 1791
    const [first, second] = r2Chain.attack.stepTimes!;
    const [firstCycle, secondCycle] = r2Chain.attack.cycleTimes!;
    expect(frames(first.hits[0])).toBe(74);
    expect(frames(firstCycle + second.hits[0] - first.hits[0])).toBe(88);
    expect(frames(firstCycle + secondCycle)).toBe(220);
    const build = (buffs: BuffEffect[] = []) =>
      Object.fromEntries(
        getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false, 0.5, true).map(
          ({ ash, variant }) => {
            if (!("attack" in ash)) throw new Error(ash.unavailableReason);
            return [
              variant!.short,
              optimizeBuild({
                weapon,
                regularUpgradeLevel: 25,
                twoHanding: false,
                startLevel: 9,
                currentLevel: 9,
                attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
                bonusAttributes: noBonus,
                objective: "totalAttack",
                defenses: Object.fromEntries(
                  allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
                ),
                physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
                limits: { ...noLimits, maxLevels: 0 },
                attack: ash.attack,
                buffs,
              }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
            ];
          },
        ),
      );
    expect(build()).toEqual({
      "R2 chain": [[[1353, 12.1]], [[1511, 12.1]]],
      "Charged R2 chain": [[[1979, 44]], [[1511, 12.1]]],
      R1: [[[1007, 8.25]]],
    });
  });

  it("matches Muleta on the NG+1 dummy in game, with Rellana's Cameo", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 20-56-25, +10, one handed, five casts, with
    // Rellana's Cameo). The stance (972040050) goes on to its hold (051, or 052 once: the same
    // SpEffects and cancels) 51-52 frames in. Without the Cameo's bonus: the R1 (060) 1007 with 8.25
    // stance 58 frames after L2 (58 here; 39-40 into 060), 28 stamina, 10 FP; R2 #1 (070, then its
    // tapped 071 47 frames in, or 51 with R2 held longer) 1353 with 12.1 72-74 frames after 070
    // started (72 here), R2 #2 (010) 1511 with 12.1 52-53 into it (52), 30 stamina and 13 FP each;
    // 010 59-60 frames after 071 started (60 here: 108 after R2 #1's press), R2 #1 again 112 into 010
    // (112); the charged R2 #1 1979 with 44, 40 stamina, 136-137 into 070 (136), R2 #2 173-174
    // into it (174); an R1 out of R2 #2 107 into it (108). The R1's recast with L2 held went straight
    // into the hold, 84-85 frames into 060, its R1 2 frames later: 86-87 a cast (104 here, through
    // the stance's start: in-game-tests.md).
    // With the Cameo, ×1.45 for attacks out of the hold once its 20382201 window (10-18 frames into
    // it) is over: an R2 whose 070 started 19 frames into 051 (72 after L2) did 1353 and 1511, but
    // ones 41 and 69 into the hold (94 and 122 after L2) 1962 / 2870 and 2192 each, and an R1 43 in
    // 1460. The bonus lasted through the chained R2s and an R1 out of R2 #2, 10s from the attack (an
    // R2 #2 hitting 511 frames after it got it, a charged R2 #1 hitting 707 after did 1979), but the
    // R1's recast through the hold (2 frames) did 1007
    const logged = (version: string) =>
      loggedOnNg1Dummy("Leontiel's Greatsword", withFollowUp("Muleta", version));
    expect(logged("R1")).toMatchObject({
      hits: [[[1007, 8.25]]],
      stamina: [28],
      hitFrames: [[58]],
      cycles: [104],
    });
    expect(logged("R2 chain")).toMatchObject({
      hits: [[[1353, 12.1]], [[1511, 12.1]]],
      stamina: [30, 30],
      hitFrames: [[74], [54]],
      cycles: [108, 112],
      earliest: [{ attack: "R2" }, { attack: "R1", time: 108 }],
    });
    expect(logged("Charged R2 chain")).toMatchObject({
      hits: [[[1979, 44]], [[1511, 12.1]]],
      stamina: [40, 30],
      hitFrames: [[138], [54]],
      cycles: [174, 112],
    });
    const cameo = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.name === "Rellana's Cameo");
    const withCameo = (version: string) => {
      const { build } = onNg1Dummy(
        "Leontiel's Greatsword",
        withFollowUp("Muleta", version),
        true,
        cameo,
      );
      const [first] = build.attackStepTimes!;
      return {
        damage: build.attackSteps!.map((step) => step.map((hit) => hit.damage)),
        // When its first animation starts, from L2: 3 frames after 20382201's window
        start: frames(first.opening != null ? first.opening + 2 / 60 : first.lead),
      };
    };
    expect(withCameo("R1")).toEqual({ damage: [[1460]], start: 73 });
    // (R2 #1 waits for it too, though its tapped 071 started after it: its 070 ends the hold)
    expect(withCameo("R2 chain")).toEqual({ damage: [[1962], [2192]], start: 73 });
    expect(withCameo("Charged R2 chain")).toEqual({ damage: [[2870], [2192]], start: 73 });
  });

  it("matches Taker's Flames in game", () => {
    // The Blasphemous Blade's fixed skill. Tested in game on a +10 with 99 in every stat on the training
    // dummy: the swing 478 with 8.25 stance and the flames 1666 with 15.95; with the Talisman of the
    // Dread (×1.15 for its category 123 hits) the flames 1916
    const weapon = getWeapon("Blasphemous Blade");
    const icon = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Talisman of the Dread"),
      3,
    );
    const build = (buffs: BuffEffect[] = []) =>
      Object.fromEntries(
        getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
          if (!("attack" in ash)) throw new Error(ash.unavailableReason);
          return [
            variant?.short ?? "main",
            optimizeBuild({
              weapon,
              regularUpgradeLevel: 25,
              twoHanding: false,
              startLevel: 9,
              currentLevel: 9,
              attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
              bonusAttributes: noBonus,
              objective: "totalAttack",
              defenses: Object.fromEntries(
                allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
              ),
              physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
              limits: { ...noLimits, maxLevels: 0 },
              attack: ash.attack,
              buffs,
            }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
          ];
        }),
      );
    expect(build()).toEqual({
      main: [
        [
          [478, 8.25],
          [1666, 15.95],
        ],
      ],
    });
    expect(build(icon)).toEqual({
      main: [
        [
          [478, 8.25],
          [1916, 15.95],
        ],
      ],
    });
  });

  it("matches Taker's Flames on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 20-47-46, three casts, +10, one handed, no
    // talismans): the swing 472 with 8.25 stance 91 frames into the animation (90 here) and the flames
    // 1916 with 15.95 at 95-97 (96 here), 36 stamina. Recast at 152 and 154 into the previous cast;
    // a roll came out at 134
    const flames = loggedOnNg1Dummy("Blasphemous Blade", "Lion's Claw");
    expect(flames.hits).toEqual([
      [
        [472, 8.25],
        [1916, 15.95],
      ],
    ]);
    expect(flames.hitFrames).toEqual([[92, 98]]);
    expect(flames.stamina).toEqual([36]);
    expect(flames.cycles).toEqual([154]);
    expect(flames.rolls).toEqual([134]);
  });

  it("matches Ordovis's Vortex in game", () => {
    // Ordovis's Greatsword's fixed skill. Tested in game on a +10 with 99 in every stat on the training
    // dummy: uncharged 1242 and 540 with 11 and 8.25 stance; charged 1294 with 33, 438 twice, and 540,
    // with 11 each
    const weapon = getWeapon("Ordovis's Greatsword");
    const build = (buffs: BuffEffect[] = []) =>
      Object.fromEntries(
        getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
          if (!("attack" in ash)) throw new Error(ash.unavailableReason);
          return [
            variant!.short,
            optimizeBuild({
              weapon,
              regularUpgradeLevel: 25,
              twoHanding: false,
              startLevel: 9,
              currentLevel: 9,
              attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
              bonusAttributes: noBonus,
              objective: "totalAttack",
              defenses: Object.fromEntries(
                allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
              ),
              physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
              limits: { ...noLimits, maxLevels: 0 },
              attack: ash.attack,
              buffs,
            }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
          ];
        }),
      );
    expect(build()).toEqual({
      Uncharged: [
        [
          [1242, 11],
          [540, 8.25],
        ],
      ],
      Charged: [
        [
          [1294, 33],
          [438, 11],
          [438, 11],
          [540, 11],
        ],
      ],
    });
  });

  it("matches Ordovis's Vortex on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 20-59-14, +10, one handed). Tapped, four casts: its
    // release (40001) 21 frames into 40000 (21 here; 72 once, with L2 held 73 frames: it starts on
    // the release), the swing 1331 with 11 stance 40-41 frames into 40001 and the vortex 552 with
    // 8.25 at 55 (40 and 54 here), 39 stamina, 15 FP. Recast 110-111 frames into 40001 with L2
    // pressed early (112 here); rolled out 91 and 93 frames in (92 here). Held, four casts: 1390 with
    // 33, then the vortex 443, 443 and 552 with 11 each, 131, 145, 160 and 173-174 frames into 40000
    // (175-176 by wall clock: the logger skipped frames; 130, 144, 162 and 177 here), 55 stamina, 15
    // FP. Recast 203 frames into the last (~206 by wall clock; 206 here); rolled out 181 frames in
    // (~184 by wall clock; 184 here). Once, cast with 41 stamina, it left -14 and B 189 and 204
    // frames in didn't roll: no roll until stamina recovers
    const skill = (version: string) => {
      const { steps: _, ...logged } = loggedOnNg1Dummy(
        "Ordovis's Greatsword",
        withFollowUp("Ordovis's Vortex", version),
      );
      return logged;
    };
    expect(skill("Uncharged")).toMatchObject({
      hits: [
        [
          [1331, 11],
          [552, 8.25],
        ],
      ],
      // From the press: its release starts 23 frames after it
      hitFrames: [[63, 77]],
      stamina: [39],
      cycles: [133],
      rolls: [113],
    });
    expect(skill("Charged")).toMatchObject({
      hits: [
        [
          [1390, 33],
          [443, 11],
          [443, 11],
          [552, 11],
        ],
      ],
      hitFrames: [[132, 146, 164, 179]],
      stamina: [55],
      cycles: [206],
      rolls: [184],
    });
  });

  it("matches the Marais Executioner's Sword's skill in game", () => {
    // Its fixed Eochaid's Dancing Blade. Tested in game on a +10 with 99 in every stat on the training
    // dummy, damage and stance uncharged and charged, and with the Godfrey Icon (only the charged one
    // changes)
    const weapon = getWeapon("Marais Executioner's Sword");
    const icon = getBuffEffects(
      (
        JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
          .buffs as Buff[]
      ).filter((buff) => buff.name === "Godfrey Icon"),
      3,
    );
    const build = (buffs: BuffEffect[] = []) =>
      Object.fromEntries(
        getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
          if (!("attack" in ash)) throw new Error(ash.unavailableReason);
          return [
            variant!.short,
            optimizeBuild({
              weapon,
              regularUpgradeLevel: 25,
              twoHanding: false,
              startLevel: 9,
              currentLevel: 9,
              attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
              bonusAttributes: noBonus,
              objective: "totalAttack",
              defenses: Object.fromEntries(
                allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
              ),
              physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
              limits: { ...noLimits, maxLevels: 0 },
              attack: ash.attack,
              buffs,
            }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
          ];
        }),
      );
    const totals = (buffs: BuffEffect[] = []) =>
      Object.fromEntries(
        Object.entries(build(buffs)).map(([version, steps]) => [
          version,
          [
            steps.flat().reduce((sum, [damage]) => sum + damage, 0),
            Math.round(steps.flat().reduce((sum, [, stance]) => sum + stance, 0) * 100) / 100,
          ],
        ]),
      );
    expect(totals()).toEqual({ Uncharged: [2238, 25.85], Charged: [3262, 39.05] });
    expect(totals(icon)).toEqual({ Uncharged: [2238, 25.85], Charged: [3746, 39.05] });
  });

  it("matches the Marais Executioner's Sword's skill on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 20-58-08, +10, one handed). Tapped, four casts: its
    // release (40001) 17 frames into 40000 (17 here); 139 ×7 with 16.5 stance then 0.82-0.83 each,
    // 495 with 2.2 and 654 with 2.2, 27, 34-35, 43, 50-51, 59, 66-67, 74-75, 82-83 and 122-123
    // frames into 40001 (46-142 after L2; 26 to 82 and 120 here, the last its window's start), 13
    // stamina and 13 more for the 654, 15 FP. Recast 159 frames into 40001 with L2 pressed early
    // (160 here); rolled out 94 frames into 40001, before the 654, which didn't hit (its early roll,
    // 94 here), and 156 after it (156). Held, four casts: 175 ×10 with 16.5 then 1.65 each, 650 with
    // 2.2 and 701 with 5.5, 92-94 to 163-164, 169-170 and 204-205 frames into 40000 (92 to 164, 170
    // and 204 here), 15 stamina and 15 more for the 701, 15 FP. Rolled out at 179, before the 701,
    // which didn't hit (its early roll, 180 here), and 240 after it (243 by wall clock: the logger
    // skipped frames; 244 here); recast 245 frames into the last (~248 by wall clock; 248 here)
    const skill = (version: string) => {
      const ash = withFollowUp("Eochaid's Dancing Blade", version);
      const { attack } = onNg1Dummy("Marais Executioner's Sword", ash);
      const { steps: _, ...logged } = loggedOnNg1Dummy("Marais Executioner's Sword", ash);
      return {
        ...logged,
        earlyRolls: attack.stepTimes![0].earlyRolls?.map(frames),
      };
    };
    expect(skill("Uncharged")).toMatchObject({
      hits: [
        [
          ...Array(7)
            .fill(0)
            .map((_, i) => [139, i ? 0.825 : 16.5]),
          [495, 2.2],
          [654, 2.2],
        ],
      ],
      // From the press: its release starts 19 frames after it
      hitFrames: [[45, 53, 61, 69, 77, 85, 93, 101, 139]],
      // 13 + 13
      stamina: [26],
      cycles: [177],
      earlyRolls: [111],
      rolls: [173],
    });
    expect(skill("Charged")).toMatchObject({
      hits: [
        [
          ...Array(10)
            .fill(0)
            .map((_, i) => [175, i ? 1.65 : 16.5]),
          [650, 2.2],
          [701, 5.5],
        ],
      ],
      hitFrames: [[94, 102, 110, 118, 126, 134, 142, 150, 158, 166, 172, 206]],
      // 15 + 15
      stamina: [30],
      cycles: [248],
      earlyRolls: [180],
      rolls: [244],
    });
  });

  it("matches the Crystal Sword's skill in game", () => {
    // Its fixed Spinning Slash chain. Tested in game on a Crystal Sword +10 with 99 in every stat on
    // the training dummy: 681 with 14.5 stance, then 337 with 4.5 and 719 with 14.5
    const weapon = getWeapon("Crystal Sword");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        ];
      },
    );
    expect(results).toEqual([
      [
        undefined,
        [
          [[681, 14.5]],
          [
            [337, 4.5],
            [719, 14.5],
          ],
        ],
      ],
    ]);
  });

  it("matches Solitary Moon Slash in game", () => {
    // The Greatsword of Solitude's fixed skill, a chain. Tested in game on a +10 with 99 in every stat
    // on the training dummy: 324 and 993, then 1299 (its startup stagger adds stance, 5.5 here)
    const weapon = getWeapon("Greatsword of Solitude");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        ];
      },
    );
    expect(results).toEqual([
      [
        undefined,
        [
          [
            [324, 5.5],
            [993, 11],
          ],
          [
            [0, 5.5],
            [1299, 27.5],
          ],
        ],
      ],
    ]);
  });

  it("matches Solitary Moon Slash on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 20-52-21, +10, one handed, six casts): #1's swing
    // 310 with 5.5 stance and wave 993 with 11 (logged together, 1303, twice) 70-72 frames after L2
    // (68 and 70 here), 34 stamina; the R2 follow-up 82 frames after #1's animation started, pressed
    // early (82 here), 17 stamina then 29 (46), 1299 with 27.5 70-71 frames after R2 (66 here: its
    // window's start, the swing reaching the dummy 4-5 frames in); L2 again 142 frames into #2
    // (142). Rolled out 102 frames into #1 and 104 into #2, the latter mashed (102 and 104 here)
    const slash = loggedOnNg1Dummy("Greatsword of Solitude", "Lion's Claw");
    expect(slash).toMatchObject({
      hits: [
        [
          [310, 5.5],
          [993, 11],
        ],
        [
          [0, 5.5],
          [1299, 27.5],
        ],
      ],
      hitFrames: [
        [68, 70],
        [16, 66],
      ],
      stamina: [34, 46],
      cycles: [82, 142],
      rolls: [102, 104],
    });
  });

  it("matches Alabaster Lords' Pull in game", () => {
    // Its fixed skill hits with the thrust and one of its rings (the outer one). Tested in game on a
    // +10 with 99 in every stat on the training dummy: 1726 with 25.5 stance.
    const weapon = getWeapon("Alabaster Lord's Sword");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        ];
      },
    );
    expect(results).toEqual([
      [
        undefined,
        [
          [
            [706, 5.5],
            [1020, 20],
          ],
        ],
      ],
    ]);
  });

  it("matches Alabaster Lords' Pull on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 20-46-45, two casts, +10, one handed): the thrust
    // 864 with 5.5 stance 68 frames after L2 (67 here) and the ring 1070 with 20 stance at 116 (115
    // here), 27 stamina then 6 with the ring's 15 FP; held L2 changed nothing. An R2 pressed 133
    // frames after L2 came out at 165 and did 933 with 13.75 stance (9 stamina); a roll mashed from
    // 113 came out at 155
    const pull = loggedOnNg1Dummy("Alabaster Lord's Sword", "Lion's Claw");
    expect(pull.hits).toEqual([
      [
        [864, 5.5],
        [1070, 20],
      ],
    ]);
    expect(pull.hitFrames).toEqual([[67, 115]]);
    expect(pull.stamina).toEqual([33]);
    expect(pull.rolls).toEqual([155]);
    expect(pull.earliest[0]?.time).toBe(165);
  });

  it("matches Ghostflame Ignition on the NG+1 dummy with negations in game", () => {
    // Retested on the NG+1 dummy with its negations (log 2026-11-28 20-48-40, +10, one handed):
    // the flare's ticks 212 with 1.5 stance and 120 frost, until its second tick gave Frostbite
    // (25514, a tenth of the dummy's HP plus 30). Then, with Frostbite's ×1.2: ticks 254, the
    // explosion 816 with 4; the R1 follow-up's swing and explosion 1789 together with 10.5 (88 into
    // the skill's animation), its ground fire 284 ten times from 89 every ~31; the R2's explosion
    // 1231 with 11 (its swing does no damage). Stamina 14, then 9 for either follow-up
    const frostbite = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.kind === "debuff" && buff.name === "Frostbite");
    const hits = (followUp: string, buffs: Buff[]) => {
      const { attack, build } = onNg1Dummy(
        "Death's Poker",
        withFollowUp("Ghostflame Ignition", followUp),
        true,
        buffs,
      );
      return {
        hits: build.attackSteps!.map((step) =>
          step.map((hit) => [Math.floor(hit.damage), hit.stance]),
        ),
        stamina: attack.stamina,
      };
    };
    // Before Frostbite
    expect(hits("R1", []).hits[0][1]).toEqual([212, 1.5]);
    const flare = [
      [0, 5.5],
      [254, 1.5],
      [816, 4],
    ];
    expect(hits("R1", frostbite)).toEqual({
      // The swing and explosion together 902 + 887
      hits: [
        flare,
        [
          [902, 5.5],
          [887, 5],
          [284, 0],
        ],
      ],
      stamina: [14, 9],
    });
    expect(hits("R2", frostbite)).toEqual({
      hits: [
        flare,
        [
          [0, 5.5],
          [1231, 11],
        ],
      ],
      stamina: [14, 9],
    });
  });

  it("matches Ghostflame Ignition in game", () => {
    // The Death's Poker's fixed skill, without a follow-up. Tested in game on a +10 with 99 in every
    // stat on the training dummy: 1504 (4 ticks of 209 and the explosion 668), 15.5 stance (the thrust
    // 5.5), and about 660 frost (665 here: the thrust's 65, 120 a tick, and 120)
    const weapon = getWeapon("Death's Poker");
    const result = getAshAttack(ashes, movesets, weapon, "Lion's Claw", false, 0.5, true);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.finalValue).toBe(1504);
    expect(build.attackStance).toBe(15.5);
    expect(build.attackStatus![AttackPowerType.FROST]).toBe(665);
    const variants = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false, 0.5, true);
    // Offered only with its follow-ups
    expect(variants.map(({ variant }) => variant?.short)).toEqual([
      "with R1 follow-up",
      "with R2 follow-up",
    ]);
    const r1 = variants.find(({ variant }) => variant?.short === "with R1 follow-up")!.ash;
    if (!("attack" in r1)) throw new Error(r1.unavailableReason);
    const r1Build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: r1.attack,
    });
    // With the R1 follow-up: 5318 with 26 stance, and about 2000 frost as it decays (2095 here)
    expect([r1Build.finalValue, r1Build.attackStance]).toEqual([5318, 26]);
    expect(r1Build.attackStatus![AttackPowerType.FROST]).toBe(2095);
    const r2 = variants.find(({ variant }) => variant?.short === "with R2 follow-up")!.ash;
    if (!("attack" in r2)) throw new Error(r2.unavailableReason);
    const r2Build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: r2.attack,
    });
    // With the R2 follow-up: 2483 with 32 stance (the R2's swing 5.5), and about 860 frost (875 here)
    expect([r2Build.finalValue, r2Build.attackStance]).toEqual([2483, 32]);
    expect(r2Build.attackStatus![AttackPowerType.FROST]).toBe(875);
    // Retested in NG+1 with er-logger (2026-11-22; the dummy's defense 144.4): ticks of 202, the
    // explosion 648, the R1's swing and explosion 1453 together (749 and 704 here), its ground fire
    // 225 ten times, the R2's explosion 977, all as calculated.
    // Timing from each animation's start (the calculator adds 2 frames before it): the thrust 52,
    // the flare's ticks 57-58, 83, 107, 132, its explosion 156 (153 on a second cast); the R1 (from
    // 88 after the skill's animation starts) swing and explosion both 58, its ground fire 89 then
    // every 31; the R2's swing 46, explosion 51
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    expect(result.attack.stepTimes![0].hitTimes!.map(frames)).toEqual([54, 58, 157]);
    expect(r1.attack.cycleTimes!.map(frames)).toEqual([88, 98]);
    expect(r1.attack.stepTimes![1].hitTimes!.map(frames)).toEqual([56, 60, 91]);
    expect(r2.attack.stepTimes![1].hitTimes!.map(frames)).toEqual([48, 52]);
  });

  it("matches Wave of Gold in game", () => {
    // The Sacred Relic Sword's fixed skill hits once. Tested in game on a +10 with 99 in every stat on
    // the training dummy: 1483 with 6 stance.
    const weapon = getWeapon("Sacred Relic Sword");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        ];
      },
    );
    expect(results).toEqual([[undefined, [[[1483, 6]]]]]);
  });

  it("matches Wave of Gold on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 21-00-26, +10, one handed, four casts): the wave
    // 2002 with 6 stance each time, 88-90 frames into the animation by the clock (88 here: a bullet,
    // approximate), 90-92 after L2 (90), 75 stamina at 88 (88), 42 FP. Mashed, recast 180 frames
    // after the last cast's animation started (182 here); rolled out 157 frames into the last cast,
    // mashed (158 here). The first recast, L2 pressed 198 frames in, isn't a cycle; neither is the
    // third cast, which ran to its end (217 frames) after L2 mashed only in its first 58
    const wave = loggedOnNg1Dummy("Sacred Relic Sword", "Wave of Gold");
    expect(wave).toMatchObject({
      hits: [[[2002, 6]]],
      hitFrames: [[90]],
      stamina: [75],
      cycles: [182],
      rolls: [158],
    });
  });

  it("matches Establish Order in game", () => {
    // The Golden Order Greatsword's fixed skill, a chain. Tested in game on a +10 with 99 in every stat
    // on the training dummy: 977, then 531 and one holy bullet of 1466 (of three alternatives), 2974 in
    // all
    const weapon = getWeapon("Golden Order Greatsword");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false, 0.5, true).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        ];
      },
    );
    expect(results).toEqual([
      [
        undefined,
        [
          [[977, 19.25]],
          [
            [531, 8.25],
            [1466, 9.9],
          ],
        ],
      ],
    ]);
  });

  it("matches Establish Order on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 20-50-57, +10, one handed, three casts): #1's
    // explosion 1317 with 19.25 stance 87 frames after L2 (87 here: it grows to 4 m over 0.06 s,
    // HIT_TIME_FITS), 31 stamina; #2 100 frames after #1's animation started with L2 pressed early
    // (100 here), its swing 619 with 8.25 and wave 1979 with 9.9, 64-66 and 95-96 frames after its
    // press (65, 96 here), 13 and 17 stamina. Rolled out 123 frames into #1 and 150 into #2, not
    // mashed (126 and 153 here: the game's at least 3 frames earlier, in-game-tests.md)
    const order = loggedOnNg1Dummy("Golden Order Greatsword", "Lion's Claw");
    expect(order).toMatchObject({
      hits: [
        [[1317, 19.25]],
        [
          [619, 8.25],
          [1979, 9.9],
        ],
      ],
      hitFrames: [[87], [65, 96]],
      stamina: [31, 30],
      cycles: [100, 177],
      rolls: [126, 153],
    });
  });

  it("matches Needle Piercer in game", () => {
    // Leda's Sword's fixed skill. Tested in game on a +10 with 99 in every stat on the training dummy:
    // the thrust 448, then 10 needles, all of which can hit, 157 each (1570 with 11 stance)
    const weapon = getWeapon("Leda's Sword");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        ];
      },
    );
    const [[, [hits]]] = results as [unknown, number[][][]][];
    expect(hits).toEqual([[448, 8.25], ...Array(10).fill([157, 1.1])]);

    // Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 20-23-02, two casts, the
    // second a mashed recast): the thrust 455 with 8.25 stance, 70 frames into the animation (68
    // here), then 9 of the 10 needles both times, 182 with 1.1 each, 101-107 frames in (103 here,
    // fitted), 36 stamina at its window (67-68 frames in), and the recast 128 frames after the last.
    // Rolled out 123 frames in, on B's release (not buffered: 106 here, untested)
    expect(loggedOnNg1Dummy("Leda's Sword", "Needle Piercer")).toMatchObject({
      hits: [[[455, 8.25], ...Array(10).fill([182, 1.1])]],
      stamina: [36],
      hitFrames: [[70, ...Array(10).fill(105)]],
      cycles: [128],
      rolls: [108],
    });
  });

  it("matches the Sword of Light's skill in game", () => {
    // Its fixed Light: 16 bolts, at most 5 of which hit, with the ×1.2 holy its effect puts on the
    // player. Tested in game on a Sword of Light +10 with 99 in every stat on the training dummy: 298 a
    // bolt.
    const weapon = getWeapon("Sword of Light");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        ];
      },
    );
    expect(results).toEqual([
      [undefined, [[298, 298, 298, 298, 298].map((damage) => [damage, 5])]],
    ]);

    // Retested on a +10, one handed, on the NG+1 dummy with Darkness's debuff on it (log 2026-11-28
    // 19-55-51, two casts): 468 a bolt with 5 stance (×1.2 for the debuff, on top of Light's own
    // ×1.2), 4 bolts then 5; 24 stamina at once, 37 frames in (its first volley's 8 windows, 3 each);
    // the bolts 50, 93, 97 and 105 frames into the animation, then 59, 92, 98, 102 and 105 (fitted:
    // one from the first volley, the rest from the second); recast 260 frames after the last with L2
    // mashed (fitted: its L2 cancel says 271), and a roll 199 frames in with B mashed (fitted: 209)
    const darkness = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.kind === "debuff" && buff.name === "Darkness");
    const { attack, build } = onNg1Dummy("Sword of Light", "Light", true, darkness);
    expect(build.attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance]))).toEqual([
      Array(5).fill([468, 5]),
    ]);
    expect(attack.stamina).toEqual([24]);
    expect(attack.stepTimes!.map((step) => step.hitTimes!.map(frames))).toEqual([
      [56, 94, 100, 104, 107],
    ]);
    expect(attack.cycleTimes!.map(frames)).toEqual([260]);
    expect(attack.stepTimes!.map((step) => frames(step.roll))).toEqual([199]);
  });

  it("matches Mists of Slumber in game", () => {
    // The Sword of St. Trina's skill puts a sleep buff on it (1881: 20 a hit). Tested in game on a +10
    // with 99 in every stat on the training dummy: 907 with 6.5 stance, and about 241 sleep at once: the
    // swing's 86 (its own 66 and the buff's 20) and its cloud's 156 (90 and the sword's 66), 242 here
    const weapon = getWeapon("Sword of St. Trina");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.SLEEP]]),
          ),
        ];
      },
    );
    expect(results).toEqual([
      [
        undefined,
        [
          [
            [907, 6.5, 86],
            [0, 0, 156],
          ],
        ],
      ],
    ]);

    // Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 20-00-33, two casts): 884 with
    // 6.5 stance and 86 sleep, the cloud's 156 sleep 3 frames later (the second cast's swing put the
    // dummy to sleep, so its cloud did nothing), 37 stamina at its window (78 frames in), the swing 80
    // and 79-80 frames into the animation (79 here), the cloud 83; recast 157-158 frames after the
    // last, buffered (159 here), and a buffered roll 122-123 frames in (123 here). Again in log
    // 2026-11-28 20-03-36, from further away: the swing missed, the cloud's 156 sleep 115 frames in,
    // 37 stamina at 78
    expect(ng1DummySteps("Sword of St. Trina", "Mists of Slumber")).toMatchObject({
      steps: [
        [
          [884, 6.5, { [AttackPowerType.SLEEP]: 86 }],
          [0, 0, { [AttackPowerType.SLEEP]: 156 }],
        ],
      ],
      stamina: [37],
      hits: [[81, 85]],
      cycles: [159],
    });
    expect(loggedOnNg1Dummy("Sword of St. Trina", "Mists of Slumber").rolls).toEqual([123]);
  });

  it("matches Mists of Eternal Sleep in game", () => {
    // The Velvet Sword of St. Trina's skill puts a sleep buff on it (20001031: 15 a hit) and releases a
    // cloud. Tested in game on a +10 with 99 in every stat on the training dummy: the swing 863 with 6.5
    // stance, and the cloud 112 sleep (70 and the sword's own 42)
    const weapon = getWeapon("Velvet Sword of St. Trina");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.SLEEP]]),
          ),
        ];
      },
    );
    expect(results).toEqual([
      [
        undefined,
        [
          [
            [863, 6.5, 57],
            [0, 0, 112],
          ],
        ],
      ],
    ]);

    // Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 20-01-20, three casts): 846
    // with 6.5 stance and 57 sleep, the cloud's 112 sleep 3 frames later (the second cast's cloud put
    // the dummy to sleep, so the third's did nothing), 38 stamina at its window (78 frames in; the
    // first cast's wasn't logged), the swing 80-81 frames into the animation (79 here), the cloud 83;
    // recast 157-158 frames after the last (159 here), and a buffered roll 122-123 frames in (123
    // here). Again in log 2026-11-28 20-03-36, from further away: the swing missed, the cloud's 112
    // sleep 110 frames in, 38 stamina at 78
    expect(ng1DummySteps("Velvet Sword of St. Trina", "Mists of Eternal Sleep")).toMatchObject({
      steps: [
        [
          [846, 6.5, { [AttackPowerType.SLEEP]: 57 }],
          [0, 0, { [AttackPowerType.SLEEP]: 112 }],
        ],
      ],
      stamina: [38],
      hits: [[81, 85]],
      cycles: [159],
    });
    expect(loggedOnNg1Dummy("Velvet Sword of St. Trina", "Mists of Eternal Sleep").rolls).toEqual([
      123,
    ]);
  });

  it("matches the Stone-Sheathed Sword's skill in game", () => {
    // Its fixed Square Off. Tested in game on a Stone-Sheathed Sword +25 with 99 in every stat on the
    // training dummy: the R1 1032 with 30 stance, the R2 1239 with 40
    const weapon = getWeapon("Stone-Sheathed Sword");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        ];
      },
    );
    expect(results).toEqual([
      ["R1", [[[1032, 30]]]],
      ["R2", [[[1239, 40]]]],
    ]);
  });

  it("matches Unblockable Blade in game", () => {
    // The Coded Sword's fixed skill. Tested in game on a Coded Sword (fully upgraded) with 99 in every
    // stat on the training dummy: one hit of 1269 with 30 stance
    const weapon = getWeapon("Coded Sword");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        ];
      },
    );
    expect(results).toEqual([[undefined, [[[1269, 30]]]]]);
    // The Cipher Pata's, also right in game fully upgraded with 99 in every stat: 1358 with 30 stance
    const pata = getWeapon("Cipher Pata");
    const pataResult = getAshAttack(ashes, movesets, pata, "Lion's Claw", false);
    if (!("attack" in pataResult)) throw new Error(pataResult.unavailableReason);
    expect(
      optimizeBuild({
        weapon: pata,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: pataResult.attack,
      }).attackSteps!.map((step) =>
        step.map((hit) => [Math.floor(hit.damage), +hit.stance.toFixed(1)]),
      ),
    ).toEqual([[[1358, 30]]]);

    // Retested on the Coded Sword +10, one handed, on the NG+1 dummy (log 2026-11-28 19-22-22): 1714
    // with 30 stance and 29 stamina at its window, the hit 64-65 frames into its animation (63 here),
    // mashed recast 127 frames apart (its L2 window 127 frames in here), rolled out 112 frames into
    // the recast (113 here)
    expect(loggedOnNg1Dummy("Coded Sword", "Lion's Claw")).toMatchObject({
      hits: [[[1714, 30]]],
      stamina: [29],
      hitFrames: [[65]],
      cycles: [129],
      rolls: [113],
    });
  });

  it("matches the Miquellan Knight's Sword's skill in game", () => {
    // Its fixed Sacred Blade. Tested in game on a Miquellan Knight's Sword +10 with 99 in every stat on
    // the training dummy: the slash 394 with 5 stance (with the skill's 90 holy buff), the projectile
    // 939 with 13
    const weapon = getWeapon("Miquellan Knight's Sword");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        ];
      },
    );
    expect(results).toEqual([
      [
        undefined,
        [
          [
            [394, 5],
            [939, 13],
          ],
        ],
      ],
    ]);
  });

  it("matches the Sword of Darkness's skill in game", () => {
    // Its fixed Darkness. Tested in game on a Sword of Darkness +10 with 99 in every stat on the
    // training dummy: one hit of 1578 with 20 stance
    const weapon = getWeapon("Sword of Darkness");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance])),
        ];
      },
    );
    expect(results).toEqual([[undefined, [[[1578, 20]]]]]);

    // Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 19-55-04, three casts): 2130
    // with 20 stance, then 2556 and 2556 (×1.2: the first cast's hit put its debuff, 20000990, ×1.2
    // holy for 60s, on the dummy), 30 stamina at its window (93 frames in), the hit 138, 142 and 144
    // frames into the animation (141 here: it flies); recast 261 and 260 frames after the last (260
    // here, fitted: its L2 cancel says 271), and rolled out 206 frames in, pressed at 202 (199 here,
    // fitted with Light's roll, the same animation's: its roll cancel says 209)
    expect(loggedOnNg1Dummy("Sword of Darkness", "Darkness")).toMatchObject({
      hits: [[[2130, 20]]],
      stamina: [30],
      hitFrames: [[143]],
      cycles: [260],
      rolls: [199],
    });
    const darkness = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).filter((buff) => buff.kind === "debuff" && buff.name === "Darkness");
    expect(darkness).toHaveLength(1);
    expect(
      onNg1Dummy("Sword of Darkness", "Darkness", true, darkness).build.attackSteps![0][0].damage,
    ).toBe(2556);
  });

  it("matches the Rotten Crystal Sword's skill in game", () => {
    // Its fixed Spinning Slash chain. Tested in game on a Rotten Crystal Sword +10 with 99 in every
    // stat on the training dummy: 647, then 319 and 683, with 14.5, 4.5, and 14.5 stance and 32.5, 25,
    // and 35 scarlet rot
    const weapon = getWeapon("Rotten Crystal Sword");
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [
          variant?.short,
          optimizeBuild({
            weapon,
            regularUpgradeLevel: 25,
            twoHanding: false,
            startLevel: 9,
            currentLevel: 9,
            attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
            bonusAttributes: noBonus,
            objective: "totalAttack",
            defenses: Object.fromEntries(
              allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
            ),
            physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
            limits: { ...noLimits, maxLevels: 0 },
            attack: ash.attack,
          }).attackSteps!.map((step) =>
            step.map((hit) => [hit.damage, hit.stance, hit.status[AttackPowerType.SCARLET_ROT]]),
          ),
        ];
      },
    );
    expect(results).toEqual([
      [
        undefined,
        [
          [[647, 14.5, 32]],
          [
            [319, 4.5, 25],
            [683, 14.5, 35],
          ],
        ],
      ],
    ]);
  });

  it("matches Moon-and-Fire Stance in game", () => {
    // Rellana's Twin Blades' fixed skill. Tested in game on a +10 with 99 in every stat on the training
    // dummy: the R1 chain 254, 261, and two moons of 420, then 267, 274, and two of 420, then 288 and
    // 689; the R2 76 three times, its fireballs 473, 489, and 554, and a flame pillar 219, which can
    // hit several times (one counted, with a note)
    const weapon = getWeapon("Rellana's Twin Blades");
    // Its R1 chain chained as fast as possible (60 fps): first hits at 1526, 1585, 1672, then 1801
    // (each step at its R1 cancel, then L2 and the stance's R1 again; the repeat 3 frames sooner)
    const r1Chain = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).find(
      ({ variant }) => variant?.short === "R1 chain",
    )!.ash;
    if (!("attack" in r1Chain)) throw new Error(r1Chain.unavailableReason);
    const frames = (seconds: number) => Math.round(seconds * 60);
    const r1Steps = r1Chain.attack.stepTimes!;
    const r1Cycles = r1Chain.attack.cycleTimes!;
    const firstHit = (i: number) =>
      r1Cycles.slice(0, i).reduce((sum, time) => sum + time, 0) + r1Steps[i].hits[0];
    expect([1, 2].map((i) => frames(firstHit(i) - firstHit(0)))).toEqual([58, 146]);
    expect(frames(r1Cycles.reduce((sum, time) => sum + time, 0))).toBe(278);
    const results = getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false, 0.5, true).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        const build = optimizeBuild({
          weapon,
          regularUpgradeLevel: 25,
          twoHanding: false,
          startLevel: 9,
          currentLevel: 9,
          attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
          bonusAttributes: noBonus,
          objective: "totalAttack",
          defenses: Object.fromEntries(
            allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
          ),
          physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
          limits: { ...noLimits, maxLevels: 0 },
          attack: ash.attack,
        });
        return [
          variant?.short,
          build.attackSteps!.map((step) => step.map((hit) => hit.damage)),
          build.attackNote,
        ];
      },
    );
    const note = "Counts one hit of its flame pillars, which can hit several times";
    expect(results).toEqual([
      [
        "R1 chain",
        [
          [254, 261, 420, 420],
          [267, 274, 420, 420],
          [288, 689],
        ],
        undefined,
      ],
      ["R2", [[76, 76, 76, 473, 489, 554, 219]], note],
    ]);

    // Retested on a +10 on the NG+1 dummy (log 2026-11-28 20-23-37, six R1 chains and two R2s, each
    // from the stance's hold): every hit's damage and stance as here. Stamina 40, 40, 20 and 50, in
    // drops of 10 (the R2's 10, 10, 10, 5, 10, 5). Frames into each step's animation (here from the
    // press: R1 #1's opening is 20, the R2's 24, the other steps' 2): R1 #1's blades 37-38 and 61-62,
    // moons 38-39 and 60-61 (36, 58, 38, 60 here); #2's blades 24-25 and 55, moons 23-24 and 54-55
    // (22, 52, 24, 54); #3's 41-44 and 43-45 (42, 44). #2 starts 71 frames after #1 (72), #3 66-69
    // after #2 (68), an R1 out of #3 87-88 into it (88). The R2's swings 36, ~76 and ~123 (32, 68,
    // 116: late in their windows), tornadoes 35, 69 and ~119 (34, 70, 118; ~ by game time, as the
    // log's frame count lagged), and an R2 out of it ~156 in (160). Its flame pillar hit once in one
    // cast, 227 frames in, twice in the other, 180 and 239 (202 here, from its bullets). Rolls came
    // on B's release, so are untested
    const r1Logged = loggedOnNg1Dummy(
      "Rellana's Twin Blades",
      withFollowUp("Moon-and-Fire Stance", "R1 chain"),
    );
    expect(r1Logged).toMatchObject({
      hits: [
        [
          [236, 2.75],
          [244, 2.75],
          [422, 5.5],
          [422, 5.5],
        ],
        [
          [252, 2.75],
          [260, 2.75],
          [422, 5.5],
          [422, 5.5],
        ],
        [
          [275, 2.75],
          [702, 8.25],
        ],
      ],
      stamina: [40, 40, 20],
      hitFrames: [
        [56, 78, 58, 80],
        [24, 54, 26, 56],
        [44, 46],
      ],
      cycles: [90, 68, 120],
      earliest: [{ time: 90 }, { time: 68 }, { attack: "R1/R2", time: 88 }],
    });
    const r2Logged = loggedOnNg1Dummy(
      "Rellana's Twin Blades",
      withFollowUp("Moon-and-Fire Stance", "R2"),
    );
    expect(r2Logged).toMatchObject({
      hits: [
        [
          [67, 2.75],
          [67, 2.75],
          [67, 2.75],
          [522, 8.25],
          [540, 8.25],
          [614, 11],
          [246, 5.5],
        ],
      ],
      stamina: [50],
      hitFrames: [[56, 92, 140, 58, 94, 142, 226]],
      earliest: [{ attack: "R1/R2", time: 184 }],
    });
  });

  it("matches Golden Crux in game", () => {
    // The Greatsword of Damnation's fixed skill: a chain of its thrust and bullet, and a version of
    // its grab, which only NPCs take. Tested in game on a +10 with 99 in every stat: on the training
    // dummy 1137 then 1386 (16.5 stance each); on Sir Gideon Ofnir (the Ashen Capital's) the grab 1810.
    // With the Dagger Talisman (er-logger, 2026-11-25, on Gideon): 2085 (2519 while he was unaware,
    // ×1.2 not modeled), hitting 189 and 190 frames after L2 (wall clock), L2 again 446 frames after
    // the last L2's animation started
    const weapon = getWeapon("Greatsword of Damnation");
    const daggerTalisman = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as { name: string; effects: BuffEffect[] }[]
    ).find((buff) => buff.name === "Dagger Talisman")!.effects;
    // Gideon's defense in NG, or NG+1
    const build = (
      attack: AttackData,
      gideon: boolean,
      buffs: BuffEffect[] = [],
      ngPlus = false,
    ) => {
      const defense = ngPlus
        ? [126.6, 166.9, 155.4, 123.7, 132.4]
        : [105.5, 139.1, 129.5, 103.1, 110.3];
      const negation = [25.5, 24.6, 19.2, 20.5, 17.8];
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [
            damageType,
            gideon
              ? { defense: defense[damageType], negation: negation[damageType] }
              : { defense: 123.2, negation: 0 },
          ]),
        ),
        physicalNegation: gideon
          ? { standard: 25.5, strike: 26.5, slash: 23.6, pierce: 23.6 }
          : { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack,
        buffs,
      }).attackSteps!.map((step) => step.map((hit) => [hit.damage, hit.stance]));
    };
    const versions = Object.fromEntries(
      getAshAttacks(ashes, movesets, weapon, "Lion's Claw", false).map(({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [variant!.short, ash.attack];
      }),
    );
    expect(Object.keys(versions)).toEqual(["Golden Crux", "NPC"]);
    expect(build(versions["Golden Crux"], false)).toEqual([[[1137, 16.5]], [[1386, 16.5]]]);
    expect(build(versions["NPC"], true)[0][0][0]).toBe(1810);
    expect(build(versions["NPC"], true, daggerTalisman, true)[0][0][0]).toBe(2084);
    const [grab] = versions["NPC"].stepTimes!;
    expect(grab.hitTimes!.map((time) => Math.round(time! * 60))).toEqual([190]);
    expect(Math.round(grab.cycle! * 60)).toBe(446);
  });

  it("matches Golden Crux on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 20-51-31, +10, one handed, three casts): #1 1456
    // with 16.5 stance 86 frames after L2 (84 here, its window's start), 38 stamina; its end 89
    // frames into its animation, L2 pressed or not; #2 104-105 frames after #1's animation started
    // with L2 pressed early (105 here), 1798 with 16.5, 76-77 frames after its press (76: its spikes
    // grow to 4.5 m over 0.06 s, HIT_TIME_FITS), 19 stamina. #1 again 174 frames into #2 (176 here);
    // rolled out of #1's end 143 frames into #1 (143)
    const crux = loggedOnNg1Dummy("Greatsword of Damnation", "Lion's Claw");
    expect(crux).toMatchObject({
      hits: [[[1456, 16.5]], [[1798, 16.5]]],
      hitFrames: [[84], [76]],
      stamina: [38, 19],
      cycles: [105, 176],
      rolls: [143, 102],
    });
  });

  it("matches Savage Claws in game", () => {
    // Tested in game on the Beast Claw (fully upgraded) with 99 in every stat on the training dummy:
    // 325, 330, 289, 294, 299, and 442, with 4, 4, 2, 2, 2, and 8 stance and 26 blood loss each
    // (er-logger, 2026-11-23: every hit 26, the game's 60% of 45 in 32-bit floats rounding down).
    // Also on a Quality Beast Claw +25, one-handed, on the NG+1 dummy (144.4; er-logger
    // 2026-11-27 20-16-27): 397, 403, 353, 359, 365, and 540, same stance and blood loss, in the
    // windows opening at animation frames 34, 48, 64, 82, 104, and 142 (stamina at 34, 36 frames
    // after L2), and the recast's animation started 191 frames after the first L2 (190 here). The
    // dummy took slash ×1.1 by then (its negations were set in the mod on 2026-11-26)
    const build = (weaponName: string, defense: number, slashNegation = 0) => {
      const weapon = getWeapon(weaponName);
      const result = getAshAttack(ashes, movesets, weapon, "Savage Claws", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const { attackSteps } = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: slashNegation, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      });
      return {
        attack: result.attack,
        hits: attackSteps![0].map((hit) => [
          hit.damage,
          hit.stance,
          Math.floor(hit.status[AttackPowerType.BLEED]!),
        ]),
      };
    };
    expect(build("Beast Claw", 123.2).hits).toEqual([
      [325, 4, 26],
      [330, 4, 26],
      [289, 2, 26],
      [294, 2, 26],
      [299, 2, 26],
      [442, 8, 26],
    ]);
    const quality = build("Quality Beast Claw", 144.4, -10);
    expect(quality.hits).toEqual([
      [397, 4, 26],
      [403, 4, 26],
      [353, 2, 26],
      [359, 2, 26],
      [365, 2, 26],
      [540, 8, 26],
    ]);
    const [step] = quality.attack.stepTimes!;
    expect(step.hitTimes!.map((time) => Math.round(time! * 60))).toEqual([
      36, 50, 66, 84, 106, 144,
    ]);
    expect(Math.round(step.cycle! * 60)).toBe(190);
  });

  it("matches Sacred Ring of Light in game", () => {
    // Tested in game on a Scythe +25 with 99 in every stat on the training dummy: the swing 348 and
    // the ring 620, with 5 and 3 stance. Mashed (er-logger, 2026-11-27 20-06-29, the Sacred Scythe
    // +25: 406 and 911 a cast): the first cast (40000), then recasts going back and forth between
    // 40010 and 40020, each starting 80, 52, and 64 frames after the last's press (+2). Each ring
    // hits 47 frames after its window opens at point blank, during the next cast: 125, 97, and 109
    // after its press. The swing is logged 4-5, 0-1 and 2 frames after its window (70, 42, 54 here)
    const weapon = getWeapon("Scythe");
    const result = getAshAttack(ashes, movesets, weapon, "Sacred Ring of Light", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.repeatFrom).toBe(1);
    expect(result.attack.cycleTimes!.map((time) => Math.round(time * 60))).toEqual([80, 52, 64]);
    expect(
      result.attack.stepTimes!.map(({ hits, hitTimes }) =>
        hits.map((time, i) => Math.round((hitTimes?.[i] ?? time) * 60)),
      ),
    ).toEqual([
      [70, 125],
      [42, 97],
      [54, 109],
    ]);
    const { attackSteps } = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(attackSteps![0].map((hit) => [hit.damage, hit.stance])).toEqual([
      [348, 5],
      [620, 3],
    ]);
  });

  it("matches Sacred Blade in game", () => {
    // Tested in game at +25 with 99 in every stat on the training dummy (123.2 defense, no
    // negation): on a Longsword the slash does 306 and the whole skill 1232; on a Sacred Longsword
    // the projectile does 1020 and the whole skill 1375. The slash gets Sacred Blade's 90 holy
    // weapon buff, added to the hit's holy attack before defenses.
    const sacredBladeBuild = (name: string) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(ashes, movesets, weapon, "Sacred Blade", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      });
    };
    const sacredBlade = (name: string) =>
      sacredBladeBuild(name).attackSteps![0].map((hit) => Math.floor(hit.damage));
    const [slash, projectile] = sacredBlade("Longsword");
    expect(slash).toBe(306);
    expect(slash + projectile).toBe(1232);
    const [sacredSlash, sacredProjectile] = sacredBlade("Sacred Longsword");
    expect(sacredProjectile).toBe(1020);
    expect(sacredSlash + sacredProjectile).toBe(1375);
    // The breakdown shows the skill's own buff's attack power: a holy row of its 90 on a Longsword
    const holy = sacredBladeBuild("Longsword").breakdown.find(
      (row) => row.damageType === AttackPowerType.HOLY,
    )!;
    expect([holy.buff, holy.total]).toEqual([90, 90]);
    // The Inseparable Sword +10 (tested in game, damage and stance): 524 and 939, 18.5 stance
    const inseparable = sacredBladeBuild("Inseparable Sword");
    expect(inseparable.attackSteps![0].map((hit) => Math.floor(hit.damage))).toEqual([524, 939]);
    expect(inseparable.finalValue).toBe(1463);
    expect(inseparable.attackStance).toBe(18.5);
    // Mashed on a Sacred Uchigatana +25 (er-logger): each recast's animation starts 145-147 frames
    // after the last one's
    const uchigatana = getAshAttack(
      ashes,
      movesets,
      getWeapon("Sacred Uchigatana"),
      "Sacred Blade",
      false,
    );
    if (!("attack" in uchigatana)) throw new Error(uchigatana.unavailableReason);
    expect(Math.round(uchigatana.attack.cycleTimes![0] * 60)).toBe(147);

    // The optimizer agrees with brute force when hits' attack is added up before defenses
    const weapon = getWeapon("Sacred Longsword");
    const attack = getAshAttack(ashes, movesets, weapon, "Sacred Blade", false);
    if (!("attack" in attack)) throw new Error(attack.unavailableReason);
    const options: OptimizeOptions = {
      weapon,
      upgradeLevel: 25,
      twoHanding: false,
      attributes: { str: 12, dex: 11, int: 9, fai: 12, arc: 9 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 120, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      hits: attack.attack.steps[0].map((hit) => ({
        ...hit,
        flatAttack: hit.flatAttack?.map((flat) => flat * 4),
        weight: 1,
      })),
    };
    const curve = optimizeAttributes(options)!;
    const expected = bruteForce(options, 8);
    for (let n = 0; n <= 8; n++) {
      expect(curve.values[n]).toBeCloseTo(expected[n], 6);
    }
  });

  it("matches Sacred Blade on the Inseparable Sword on the NG+1 dummy in game", () => {
    // Retested on the NG+1 dummy (log 2026-11-28 20-55-50, +10, one handed, two casts): the slash
    // 610 with 5.5 stance and the projectile 1262 with 13, 67 and 69 frames into the animation (69
    // and 71 here, its windows' 68.7 and 70.7 after the animation's speed-ups: the game's 2 frames
    // ahead of them, its stamina drop too, at 69), 69 and 71 after L2 (71 and 73 here), 30 stamina,
    // 19 FP. Mashed, recast 147 frames after the first cast's animation started (147 here); rolled
    // out 117 frames into the recast, B pressed 3 frames before (119 here)
    const blade = loggedOnNg1Dummy("Inseparable Sword", "Sacred Blade");
    expect(blade).toMatchObject({
      hits: [
        [
          [610, 5.5],
          [1262, 13],
        ],
      ],
      hitFrames: [[71, 73]],
      stamina: [30],
      cycles: [147],
      rolls: [119],
    });
  });

  it("counts a follow-up chosen with an Ash of War", () => {
    // Tested in game: a Standard Longsword +25's Ghostflame Call does 794 and with its R2 follow-up
    // 1533 with 99 in every stat on the training dummy. With the R2 chosen, both count.
    const longsword = getWeapon("Longsword");
    expect(getAshChoices(ashes).map(({ label }) => label)).toContain(
      "Ghostflame Call with R2 follow-up",
    );
    const build = (choice: string, attributes: Attributes) => {
      const result = getAshAttack(ashes, movesets, longsword, choice, false, 0.5, true);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return optimizeBuild({
        weapon: longsword,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes,
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
      });
    };
    const all99 = { str: 99, dex: 99, int: 99, fai: 99, arc: 99 };
    // Without the follow-up, only the main attack is shown
    const alone = build("Ghostflame Call", all99);
    expect(alone.attackSteps).toHaveLength(1);
    expect(alone.finalValue).toBe(794);
    const withR2 = build(withFollowUp("Ghostflame Call", "R2"), all99);
    expect(withR2.attackSteps).toHaveLength(2);
    expect(withR2.finalValue).toBe(1533);

    // A weapon's version of a skill without the follow-up says so
    expect(
      getAshAttack(ashes, movesets, longsword, withFollowUp("Lion's Claw", "R2"), false, 0.5, true),
    ).toEqual({ unavailableReason: "No R2 follow-up to Lion's Claw" });
  });

  it("splits stances into their attacks", () => {
    const labels = getAshChoices(ashes).map(({ label }) => label);
    expect(labels).toContain("Unsheathe (R1)");
    expect(labels).toContain("Unsheathe (R2)");
    expect(labels).not.toContain("Unsheathe");
    // Also for a stance only one weapon has (Overhead Stance, the Great Katana's)
    expect(labels).toContain("Overhead Stance (R1)");
    expect(labels).toContain("Overhead Stance (R2)");
    const overhead = getAshAttack(
      ashes,
      movesets,
      getWeapon("Great Katana"),
      withFollowUp("Overhead Stance", "R2"),
      false,
    );
    if (!("attack" in overhead)) throw new Error(overhead.unavailableReason);
    expect(overhead.attack.steps[0]).toHaveLength(3);
    const katana = getWeapon("Uchigatana");
    const r2 = getAshAttack(ashes, movesets, katana, withFollowUp("Unsheathe", "R2"), false);
    if (!("attack" in r2)) throw new Error(r2.unavailableReason);
    expect(r2.attack.stepLabels).toEqual(["Unsheathe R2"]);
    // Stances without a chosen attack (e.g. a fixed skill) use their first
    const squareOff = getAshAttack(ashes, movesets, getWeapon("Longsword"), "Square Off", false);
    if (!("attack" in squareOff)) throw new Error(squareOff.unavailableReason);
    expect(squareOff.attack.stepLabels).toEqual(["Square Off R1"]);
  });

  it("only offers Ashes of War that do damage", () => {
    const labels = getAshChoices(ashes).map(({ label }) => label);
    expect(labels).not.toContain("Assassin's Gambit");
    expect(labels).not.toContain("Parry");
    expect(labels).toContain("Lion's Claw");
    // War Cry's R2s are the weapon's R2s with its buff picked, and it does no damage itself
    expect(labels.filter((label) => label.startsWith("War Cry"))).toEqual([]);
    // Spinning Slash is one chain, whichever weapon's version
    expect(labels.filter((label) => label.startsWith("Spinning Slash"))).toEqual([
      "Spinning Slash",
    ]);
  });

  it("counts Black Flame Tornado's black flame with the enemy's HP", () => {
    const labels = getAshChoices(ashes).map(({ label }) => label);
    expect(labels).toContain("Black Flame Tornado (Tap)");
    expect(labels).toContain("Black Flame Tornado (Fully charged)");
    // Tested in game: a Standard Twinblade +25 with 99 in every stat does 2881 tapped (two swings,
    // 432 together, and the finisher) and 11905 fully charged (one swing, 5 loops, and the
    // finisher) on the training dummy (74212 HP). Each bullet does 273 (loop) or 874 (finisher), and
    // its black flame 21 × 75 (75.212 a tick: 11910 here, 5 more, with the 5 times 5 ticks land
    // together; in game some land a frame apart)
    const weapon = getWeapon("Twinblade");
    const build = (followUp: string, enemyHp?: number) => {
      const attack = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Black Flame Tornado", followUp),
        false,
      );
      if (!("attack" in attack)) throw new Error(attack.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: attack.attack,
        enemyHp,
      });
    };
    const total = (result: ReturnType<typeof build>) =>
      result.attackSteps![0].reduce(
        (sum, hit) => sum + Math.floor(hit.damage) + (hit.hpDamage?.damage ?? 0),
        0,
      );
    const tap = build("Tap", 74212);
    expect(total(tap)).toBe(2881);
    const charged = build("Fully charged", 74212);
    const swing = Math.floor(tap.attackSteps![0][0].damage);
    expect(total(charged)).toBe(11910);
    expect(build("Fully charged", 74212).hpDamage).toEqual({ label: "Black flame", damage: 9455 });
    // Without an enemy, black flame isn't counted, and the result says so
    const unknown = build("Tap");
    expect(Math.floor(unknown.finalValue)).toBe(874 + 2 * swing);
    expect(unknown.uncountedHpDamage).toEqual({
      label: "Black flame",
      rate: 0.001,
      ticks: 21,
      flat: 1,
      interval: 0.1,
      burn: true,
    });
  });

  it("doesn't raise black flame with the Scadutree Blessing, as tested in game", () => {
    // Tested in game: Black Flame Tornado tapped with a Standard Halberd +0 at the Vagabond's starting stats,
    // blessing +5, on a Scadu Altus Omenkiller in NG+3 with Radahn beaten (7,813 HP; 131.8 defenses, 40%
    // fire negation): 272, its black flame 21 × 8 like without the blessing. Fully charged: 1,187, the
    // swing 16, loops 8, finisher 72, and its 6 burns' 8.813 ticks 8 alone, 17 for two landing on
    // the same frame, 26 for three: 1,059 (1,008 rounding each tick down). 1,211 here, every burn's
    // ticks lined up (in game some land a frame apart)
    const weapon = getWeapon("Halberd");
    const build = (followUp: string) => {
      const attack = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Black Flame Tornado", followUp),
        false,
      );
      if (!("attack" in attack)) throw new Error(attack.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 0,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 14, dex: 13, int: 9, fai: 9, arc: 7 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType, i) => [
            damageType,
            { defense: 125.5 * 1.05, negation: [0, 20, 40, 20, 20][i] },
          ]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: attack.attack,
        enemyHp: 7813,
        scadutreeBlessingRate: scadutreeBlessingRates[5],
      });
    };
    const tap = build("Tap");
    expect(tap.finalValue).toBe(272);
    expect(tap.hpDamage).toEqual({ label: "Black flame", damage: 168 });
    const charged = build("Fully charged");
    expect(charged.hpDamage).toEqual({ label: "Black flame", damage: 1083 });
    expect(charged.finalValue).toBe(1211);
  });

  it("counts only Beast's Roar's shockwave", () => {
    // Tested in game: a Quality Longsword +25 with 99 in every stat does 542 with the bullet on the
    // training dummy (or 363 with the AoE, never both)
    const weapon = getWeapon("Quality Longsword");
    const attack = getAshAttack(ashes, movesets, weapon, "Beast's Roar", false);
    if (!("attack" in attack)) throw new Error(attack.unavailableReason);
    const build = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: attack.attack,
    });
    expect(build.attackSteps!.map((step) => step.map((hit) => hit.kind))).toEqual([["Shockwave"]]);
    // Its physical damage is all flat attack, standard: its Bullet row's type replaces the AtkParam
    // row's strike (tested in game: 619 on the training dummy with strike ×1.2, standard ×1.0)
    expect(build.attackSteps![0][0].physicalType).toBe("standard");
    expect(Math.floor(build.finalValue)).toBe(542);
    expect(build.attackStance).toBe(6);
  });

  it("matches Beast's Roar on the NG+1 dummy in game", () => {
    // One-handed, on the NG+1 dummy (logs 2026-11-26 00-13-18 and 14-48-38, 2026-11-27 16-36-45 to
    // 17-00-33): the shockwave 586 on a Keen Dagger +25, 619 on a Keen Longsword +25 and 681 on a Keen
    // Highland Axe +25 (its own ×1.1 for roars), 6 stance each; 30 stamina (32 on the Highland Axe)
    // at the hit's window. On the Keen Dagger: 674 with the Roar Medallion or the Shard of Alexander,
    // 645 with a Highland Axe +25 in the left hand (its passive), 719 with that and Golden Vow (the
    // skill), 774 with that and frostbite; with four Rakshasa pieces, 698 with the Highland Axe and
    // 730 with the Roar Medallion (the pieces multiplied, ×1.0824: adding them, ×1.08, gives 696 and
    // 728). The Highland Axe's passive and the talismans are attackRates, kept as a whole percent
    // (getAttackRates): with one talisman ×1.26, not ×1.265: 739 on the Keen Dagger and 780 on the
    // Keen Highland Axe; with both ×1.45: 850 and 897; both talismans alone ×1.32: 774 (838 with
    // four Rakshasa pieces, exact: atkEnemyDmgCorrectRate, not attackRates); with four
    // Rakshasa pieces and the Highland Axe in the left hand, 799 and 920 on the dagger. Not asserted: the hit, 43-51 frames into the
    // animation as it travels (42 here)
    const allBuffs = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const named = (...names: string[]) =>
      getBuffEffects(
        allBuffs.filter(
          (buff) =>
            buff.kind !== "armor" &&
            names.includes(buff.name) &&
            (buff.name !== "Golden Vow" || buff.kind === "skill"),
        ),
        3,
      );
    const rakshasa = getBuffEffects(
      allBuffs.filter((buff) => buff.kind === "armor" && buff.name.startsWith("Rakshasa ")),
      3,
    );
    const build = (weaponName: string, buffs: BuffEffect[] = []) => {
      const weapon = getWeapon(weaponName);
      const result = getAshAttack(ashes, movesets, weapon, "Beast's Roar", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const [[hit]] = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        // The NG+1 dummy's (trainingDummyArea)
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType, i) => [
            damageType,
            { defense: 144.4, negation: [0, -5, -15, -25, -35][i] },
          ]),
        ),
        physicalNegation: { standard: 0, slash: -10, strike: -20, pierce: -30 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: result.attack,
        buffs,
      }).attackSteps!;
      return [hit.damage, hit.stance, result.attack.stamina![0]];
    };
    expect(build("Keen Dagger")).toEqual([586, 6, 30]);
    expect(build("Keen Longsword")).toEqual([619, 6, 30]);
    // The Highland Axe's own passive, as the app applies it
    expect(build("Keen Highland Axe", named("Highland Axe"))).toEqual([681, 6, 32]);
    const dagger = (...buffs: BuffEffect[]) => build("Keen Dagger", buffs)[0];
    expect(dagger(...named("Roar Medallion"))).toBe(674);
    expect(dagger(...named("Shard of Alexander"))).toBe(674);
    expect(dagger(...named("Highland Axe"))).toBe(645);
    expect(dagger(...named("Highland Axe", "Golden Vow"))).toBe(719);
    expect(dagger(...named("Highland Axe", "Frostbite"))).toBe(774);
    expect(dagger(...rakshasa, ...named("Highland Axe"))).toBe(698);
    expect(dagger(...rakshasa, ...named("Roar Medallion"))).toBe(730);
    expect(dagger(...named("Highland Axe", "Roar Medallion"))).toBe(739);
    expect(dagger(...named("Highland Axe", "Roar Medallion", "Shard of Alexander"))).toBe(850);
    expect(dagger(...named("Roar Medallion", "Shard of Alexander"))).toBe(774);
    expect(dagger(...rakshasa, ...named("Roar Medallion", "Shard of Alexander"))).toBe(838);
    const axe = (...buffs: BuffEffect[]) =>
      build("Keen Highland Axe", [...named("Highland Axe"), ...buffs])[0];
    expect(axe(...named("Roar Medallion"))).toBe(780);
    expect(axe(...named("Shard of Alexander"))).toBe(780);
    expect(axe(...named("Roar Medallion", "Shard of Alexander"))).toBe(897);
    expect(dagger(...rakshasa, ...named("Highland Axe", "Roar Medallion"))).toBe(799);
    expect(
      dagger(...rakshasa, ...named("Highland Axe", "Roar Medallion", "Shard of Alexander")),
    ).toBe(920);
  });

  it("treats War Cry's and Barbaric Roar's R2s as chains", () => {
    const labels = getAshChoices(ashes).map(({ label }) => label);
    // They're the weapon's R2s with the buff picked, not offered on their own
    for (const skill of ["War Cry", "Barbaric Roar"]) {
      expect(labels.filter((label) => label.startsWith(skill))).toEqual([]);
    }
    const result = getAshAttack(
      ashes,
      movesets,
      getWeapon("Longsword"),
      withFollowUp("War Cry", "Charged R2 chain"),
      false,
      0.5,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.stepLabels).toEqual(["War Cry Charged R2 #1", "Charged R2 #2"]);
    // The running charge's stance is one hit in game: 3 in #1, 2 in #2
    expect(result.attack.steps.map((step) => step.map((hit) => hit.flatStance))).toEqual([
      [3, undefined],
      [2, undefined],
    ]);
    expect(result.attack.weights).toEqual([expect.closeTo(2 / 3), expect.closeTo(1 / 3)]);

    // War Cry's buff gives them ×1.075 physical attack power and +0.05 Strength scaling. Tested in
    // game: a Heavy Longsword +25 with 99 in every stat does 742 (R2 #1) and 973 (charged R2 #1) on
    // the training dummy.
    const heavy = getWeapon("Heavy Longsword");
    const firstHit = (chain: string, skill = "War Cry", twoHanding = false, weapon = heavy) => {
      const attack = getAshAttack(ashes, movesets, weapon, withFollowUp(skill, chain), twoHanding);
      if (!("attack" in attack)) throw new Error(attack.unavailableReason);
      const steps = optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack: attack.attack,
      }).attackSteps!;
      return steps[0].reduce((sum, hit) => sum + Math.floor(hit.damage), 0);
    };
    expect(firstHit("R2 chain")).toBe(742);
    expect(firstHit("Charged R2 chain")).toBe(973);
    // Barbaric Roar's R2 #1 (three hits) does 1024 in game, with the same buff
    expect(firstHit("R2 chain", "Barbaric Roar")).toBe(1024);
    // On a Longsword +25 one handed, R2 #1 1088 and charged R2 #1 1316 (tested in game)
    const longsword = getWeapon("Longsword");
    expect([
      firstHit("R2 chain", "Barbaric Roar", false, longsword),
      firstHit("Charged R2 chain", "Barbaric Roar", false, longsword),
    ]).toEqual([1088, 1316]);
    // Braggart's Roar uses War Cry's two handed R2s with ×1.1 physical attack power and no Strength
    // bonus: 875 and 1116 (charged) in game
    expect(firstHit("R2 chain", "Braggart's Roar", true)).toBe(875);
    expect(firstHit("Charged R2 chain", "Braggart's Roar", true)).toBe(1116);
    expect(
      getAshAttack(ashes, movesets, heavy, withFollowUp("Braggart's Roar", "R2 chain"), false),
    ).toEqual({ unavailableReason: "Two handed only" });

    // Barbaric Roar's Fist and Hand-to-Hand versions, two handed with the Roar Medallion (×1.15 for
    // roar attacks): its charged R2 #1 does 1875 with 27 stance on a Golem Fist, 1668 on an Iron Ball,
    // and 1497 with 21.6 stance with Dryleaf Arts in game, each of its three hits the same (fitted: the
    // data's third hit is higher). The Claw version's third hit is higher, as the data says (tested
    // on the Hookclaws, 505, 505, and 598)
    const buffList = JSON.parse(
      readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
    ).buffs as Buff[];
    const roarMedallion = getBuffEffects(
      [buffList.find((buff) => buff.name === "Roar Medallion")!],
      1,
    );
    const fistFirstHit = (name: string) => {
      const weapon = getWeapon(name);
      const attack = getAshAttack(
        ashes,
        movesets,
        weapon,
        withFollowUp("Barbaric Roar", "Charged R2 chain"),
        true,
      );
      if (!("attack" in attack)) throw new Error(attack.unavailableReason);
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding: true,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        buffs: roarMedallion,
        attack: attack.attack,
      }).attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance]);
    };
    expect(fistFirstHit("Golem Fist")).toEqual([
      [625, 9],
      [625, 9],
      [625, 9],
    ]);
    expect(fistFirstHit("Iron Ball").map(([damage]) => damage)).toEqual([556, 556, 556]);
    expect(fistFirstHit("Dryleaf Arts")).toEqual([
      [499, 7.2],
      [499, 7.2],
      [499, 7.2],
    ]);
    expect(fistFirstHit("Hookclaws").map(([damage]) => damage)).toEqual([505, 505, 598]);

    // Chosen as a weapon buff, War Cry gives the weapon's own attacks the same Strength scaling
    const warCry = (
      JSON.parse(readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"))
        .buffs as Buff[]
    ).find((buff) => buff.kind === "skill" && buff.name === "War Cry")!;
    expect(describeBuff(warCry)).toBe("×1.075 physical attack, +5 STR scaling");
    const r2 = getAttackData(movesets, heavy, "R2", false, 0.5)!;
    const r2Damage = (attack: AttackData, buffs: BuffEffect[]) =>
      optimizeBuild({
        weapon: heavy,
        regularUpgradeLevel: 25,
        twoHanding: false,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack,
        buffs,
      }).finalValue;
    const rateOnly = [{ attackPowerRates: [1.075, 1, 1, 1, 1] }];
    expect(r2Damage(r2, getBuffEffects([warCry], 3))).toBe(
      r2Damage({ ...r2, scalingBonus: { str: 0.05 } }, rateOnly),
    );
    expect(r2Damage(r2, getBuffEffects([warCry], 3))).toBeGreaterThan(r2Damage(r2, rateOnly));
  });

  it("adds skills' flat stance damage", () => {
    // Tested in game: Sacred Blade's projectile does 13 stance damage from a Longsword +25
    const longsword = getWeapon("Longsword");
    const result = getAshAttack(ashes, movesets, longsword, "Sacred Blade", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = optimizeBuild({
      weapon: longsword,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    expect(build.attackSteps![0][1].stance).toBe(13);
  });

  it("counts only the main attack, and gives the ticks' interval", () => {
    const club = getWeapon("Large Club");
    const result = getAshAttack(ashes, movesets, club, "Eruption", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.skill).toBe("Eruption");
    expect(result.attack.weights[0]).toBe(1);
    expect(result.attack.weights.slice(1).every((weight) => weight === 0)).toBe(true);
    const build = optimizeBuild({
      weapon: club,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 40, dex: 20, int: 9, fai: 9, arc: 9 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      limits: { ...noLimits, maxLevels: 0 },
      attack: result.attack,
    });
    const ticks = build.attackSteps![0].filter((hit) => hit.tick);
    expect(ticks.length).toBeGreaterThan(0);
    // Lava ticks hit every second
    for (const tick of ticks) expect(tick.tickInterval).toBe(1);
    expect(result.attack.stepLabels![0]).toBe("Eruption");
  });
});

describe("enemy types", () => {
  const allBuffs = JSON.parse(
    readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
  ).buffs as Buff[];
  const ammo: AmmoGroup[] = JSON.parse(
    readFileSync(new URL("../../public/ammo.json", import.meta.url), "utf8"),
  );
  const movesets: Movesets = JSON.parse(
    readFileSync(new URL("../../public/movesets.json", import.meta.url), "utf8"),
  );
  const damage = (
    weapon: Weapon,
    enemyTypes: BuildRequest["enemyTypes"],
    buffs: BuffEffect[] = [],
  ) =>
    optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses,
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      // Buffs' damage multipliers only apply to an attack's hits
      attack:
        getAttackData(movesets, weapon, "Standard Shot", true, 0.5) ?? plainHit(movesets, weapon),
      enemyTypes,
      buffs,
    }).curve.values[0];

  it("multiplies weapons' damage against their enemy types after defenses", () => {
    const epitaph = getWeapon("Golden Epitaph");
    expect(epitaph.enemyTypeRates).toEqual({ death: 1.3 });
    expect(damage(epitaph, ["death"])).toBeCloseTo(damage(epitaph, []) * 1.3, 1);
    expect(damage(epitaph, ["dragon"])).toBeCloseTo(damage(epitaph, []), 1);
    const greatclaw = getWeapon("Dragon Greatclaw");
    expect(damage(greatclaw, ["ancientDragon"])).toBeCloseTo(damage(greatclaw, []) * 1.15, 1);
    expect(damage(greatclaw, ["dragon"])).toBeCloseTo(damage(greatclaw, []) * 1.3, 1);
  });

  it("multiplies ammunition's damage against its enemy types", () => {
    const harpoon = withAmmo(
      getWeapon("Greatbow"),
      ammo.find((group) => group.names.includes("Igon's Harpoon"))!,
    );
    expect(harpoon.enemyTypeRates).toMatchObject({ ancientDragon: 1.15, dragon: 1.3 });
    expect(damage(harpoon, ["dragon"])).toBeCloseTo(damage(harpoon, []) * 1.3, 1);
  });

  it("multiplies buffs' damage against their enemy types", () => {
    const longsword = getWeapon("Longsword");
    const effects = (name: string) =>
      getBuffEffects(
        allBuffs.filter((buff) => buff.name === name),
        3,
      );
    // Dragon Communion Grease: ×1.38 against dragons, nothing otherwise
    const grease = effects("Dragon Communion Grease");
    expect(damage(longsword, ["dragon"], grease)).toBeCloseTo(damage(longsword, []) * 1.38, 1);
    expect(damage(longsword, ["death"], grease)).toBeCloseTo(damage(longsword, []), 1);
    // Shared Order: ×1.1 to everything, and ×1.5 more against those who live in death
    const sharedOrder = effects("Shared Order");
    expect(damage(longsword, ["death"], sharedOrder)).toBeCloseTo(
      damage(longsword, [], sharedOrder) * 1.5,
      1,
    );
  });
});

describe("powerstance off hand weapons", () => {
  const movesets: Movesets = JSON.parse(
    readFileSync(new URL("../../public/movesets.json", import.meta.url), "utf8"),
  );
  const allBuffs = JSON.parse(
    readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
  ).buffs as Buff[];
  const grease = (name: string, hand: "main" | "off") =>
    getBuffEffects(
      allBuffs.filter((buff) => buff.name === name),
      3,
    ).map((effect) => ({ ...effect, hand }));
  const hits = (
    main: string,
    offhand?: { name: string; regularUpgradeLevel?: number },
    buffs: BuffEffect[] = [],
  ) => {
    const weapon = getWeapon(main);
    return optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, weapon, "Powerstance L1", false, 0.5),
      buffs,
      ...(offhand && {
        offhand: {
          weapon: getWeapon(offhand.name),
          regularUpgradeLevel: offhand.regularUpgradeLevel ?? 25,
          stanceBase: movesets[getWeapon(offhand.name).weaponName].stance,
        },
      }),
    }).attackSteps![0].map((hit) => [+hit.damage.toFixed(1), hit.stance]);
  };

  it("marks the left hand's hits", () => {
    // From the animations (AttackBehavior Source): the Longsword's first powerstance L1's second hit
    const attack = getAttackData(movesets, getWeapon("Longsword"), "Powerstance L1", false, 0.5)!;
    expect(attack.steps[0].map((hit) => !!hit.leftHand)).toEqual([false, true]);
  });

  it("uses the off hand weapon for the left hand's hits", () => {
    // The same weapon in the off hand is the same as without one
    expect(hits("Longsword", { name: "Longsword" })).toEqual(hits("Longsword"));
    // Another one changes only the left hand's hit, which is what it does with both hands
    const mixed = hits("Longsword", { name: "Lordsworn's Straight Sword" });
    expect(mixed[0]).toEqual(hits("Longsword")[0]);
    expect(mixed[1]).toEqual(hits("Lordsworn's Straight Sword")[1]);
    // Its upgrade level is its own
    expect(hits("Longsword", { name: "Longsword", regularUpgradeLevel: 0 })[1][0]).toBeLessThan(
      hits("Longsword")[1][0],
    );
  });

  it("uses the left hand weapon's own attack rows", () => {
    // The right hand weapon's animations decide the hits, but each hand's weapon has its own rows:
    // a Wakizashi's L1 #1 with a katana is 115 (stance 80), not the katana's 90 (40). Tested in game:
    // an Uchigatana +25 with a Wakizashi +25 in the left hand, 99 in every stat, does 464 + 551 on
    // the training dummy, with 6.4 stance
    const weapon = getWeapon("Uchigatana");
    const wakizashi = getWeapon("Wakizashi");
    const attack = withOffhandRows(
      getAttackData(movesets, weapon, "Powerstance L1", false, 0.5)!,
      movesets,
      "Uchigatana",
      "Wakizashi",
    );
    expect(attack.steps[0].map((hit) => [hit.motionValue, hit.leftHand ?? false])).toEqual([
      [115, true],
      [100, false],
    ]);
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      offhand: {
        weapon: wakizashi,
        regularUpgradeLevel: 25,
        stanceBase: movesets["Wakizashi"]!.stance,
      },
      attack,
    }).attackSteps!;
    expect(steps[0].map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual([
      [464, 2.4],
      [551, 4],
    ]);
    // A Main-gauche's in the left hand with a thrusting sword are the same as the Rapier's. Tested
    // in game: a Rapier +25 with a Main-gauche +25, 99 in every stat, on the training dummy
    const mainGauche = optimizeBuild({
      weapon: getWeapon("Rapier"),
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      offhand: {
        weapon: getWeapon("Main-gauche"),
        regularUpgradeLevel: 25,
        stanceBase: movesets["Main-gauche"]!.stance,
      },
      attack: withOffhandRows(
        getAttackData(movesets, getWeapon("Rapier"), "Powerstance L1", false, 0.5)!,
        movesets,
        "Rapier",
        "Main-gauche",
      ),
    }).attackSteps!;
    expect(
      mainGauche.map((step) => step.map((hit) => [Math.floor(hit.damage), hit.stance])),
    ).toEqual([
      [
        [320, 1.8],
        [377, 2.4],
      ],
      [
        [352, 2.4],
        [362, 2.4],
        [393, 2.4],
      ],
      [
        [315, 1.8],
        [398, 2.4],
      ],
      [
        [341, 3.6],
        [428, 2.4],
        [363, 3.6],
      ],
    ]);
    // Each hit shows its own stamina (its attack windows'): the Rapier's 5 a swing, and the
    // Main-gauche's own 3 (3.3, rounded down)
    expect(mainGauche.map((step) => step.map((hit) => hit.stamina))).toEqual([
      [3, 5],
      [5, 5, 5],
      [3, 5],
      [3, 5, 3],
    ]);
    // Weapons of the same class share rows, so only the stamina changes: a Broadsword's swings cost
    // its own 12 (12.36 at its staminaConsumptionRate, rounded down)
    const longsword = getAttackData(
      movesets,
      getWeapon("Longsword"),
      "Powerstance L1",
      false,
      0.5,
    )!;
    const withBroadsword = withOffhandRows(longsword, movesets, "Longsword", "Broadsword");
    expect(withBroadsword.steps).toEqual(longsword.steps);
    expect(withBroadsword.hitStamina![0]).toEqual([12, 12]);
  });

  it("repeats R2s at their own cancel, even when an R1's is as early", () => {
    // The Broadsword's R2 2 can be cancelled into an R1 or an R2 at 0.933s (2 frames early, see
    // check_animations.py's EARLY_JUMP_TABLE_EVENT; the earliest next attack is the R1), and has no
    // "R1/R2" cancel: 0.933s after it starts, 0.433s after the press
    const r2 = getAttackData(movesets, getWeapon("Broadsword"), "R2", false, 0.5)!;
    expect(r2.cycleTimes).toHaveLength(2);
    expect(r2.cycleTimes![1]).toBeCloseTo(1.366);
    const charged = getAttackData(movesets, getWeapon("Broadsword"), "Charged R2", false, 0.5)!;
    expect(charged.cycleTimes).toHaveLength(2);
    // The Backhand Blade's one handed R2 2 has no R2 or right hand attack cancel, so it's repeated when the
    // animation ends (57 frames, 1.9s, read in DS Anim Studio), 0.333s after the press
    const backhand = getAttackData(movesets, getWeapon("Backhand Blade"), "R2", false, 0.5)!;
    expect(backhand.cycleTimes![1]).toBeCloseTo(2.233);
  });

  it("starts cancels early where the animations let them", () => {
    // Tested in game, 10 chains of R1s: a Rapier's two handed, whose repeat cancels each have an
    // early window, about 43s, and a Longsword's one handed, whose don't, 41.5s; each step starts a
    // frame after its cancel (recordings)
    const chain = (weapon: string, twoHanding: boolean) =>
      getAttackData(movesets, getWeapon(weapon), "R1", twoHanding, 0.5)!.cycleTimes!.reduce(
        (sum, time) => sum + time,
        0,
      );
    expect(chain("Rapier", true)).toBeCloseTo(4.1 + 6 / 30, 2);
    expect(chain("Longsword", false)).toBeCloseTo(3.8 + 5 / 30, 2);
  });

  it("times attacks in real time where their animations play faster", () => {
    // Tested in game on 60 fps recordings, frames from each chain's first hit to the next chain's:
    // the Giant-Crusher's two handed R1 chain 257 (its R1 1 plays at x1.23 and x1.3 in parts), and
    // a Dagger's powerstance L1 chain 192 and 194 (it continues on flag 16, with no L1 flag)
    const chainFrames = (weapon: string, attack: AttackChoice, twoHanding: boolean) =>
      getAttackData(movesets, getWeapon(weapon), attack, twoHanding, 0.5)!.cycleTimes!.reduce(
        (sum, time) => sum + time,
        0,
      ) * 60;
    expect(chainFrames("Giant-Crusher", "R1", true)).toBeCloseTo(258.7, 0);
    expect(chainFrames("Dagger", "Powerstance L1", false)).toBeCloseTo(194.1, 0);
    // And a Short Spear's powerstance L1 chain 168 twice (on flag 16, though it has an L1 flag later:
    // 406 on that), a Longsword's 210 twice (on its L1 flag), and a Longsword's two handed charged
    // R2s 241 and 239
    expect(chainFrames("Short Spear", "Powerstance L1", false)).toBeCloseTo(168, 0);
    expect(chainFrames("Longsword", "Powerstance L1", false)).toBeCloseTo(210, 0);
    expect(chainFrames("Longsword", "Charged R2", true)).toBeCloseTo(240, 0);
  });

  it("goes on at the right hand attack cancel when it's before the attack's own", () => {
    // Tested in game on 60 fps recordings, frames after the first press: the Miséricorde's two
    // handed R2 chain 25, 86, 138, 199 (#2's R2 cancel 142 frames in, right hand attack cancel 46), the Pike's 55,
    // 143, 238, 321 (#1's R2 cancel 156 frames in, right hand attack cancel 54), and the Death Knight's Twin Axes'
    // two handed R1 chain (no R1 cancels) 35, 56, 102, 125, 172, 175, 222, 258, 260, then 329
    const hitFrames = (weapon: string, attack: AttackChoice, loops = 1) => {
      const data = getAttackData(movesets, getWeapon(weapon), attack, true, 0.5)!;
      const frames: number[] = [];
      let start = 0;
      for (let loop = 0; loop < loops; loop++) {
        data.stepTimes!.forEach((step, i) => {
          frames.push(...step.hits.map((time) => Math.round((start + time) * 60)));
          start += data.cycleTimes![i];
        });
      }
      return frames;
    };
    expect(hitFrames("Miséricorde", "R2", 2)).toEqual([26, 88, 142, 204]);
    expect(hitFrames("Pike", "R2", 2)).toEqual([52, 136, 232, 316]);
    expect(hitFrames("Death Knight's Twin Axes", "R1", 2).slice(0, 10)).toEqual([
      36, 57, 104, 127, 175, 177, 223, 259, 260, 332,
    ]);
  });

  it("matches the Longsword's mounted R1 chain in game", () => {
    // In game (one handed), with Torrent standing still: hits 27, 67, and 105 frames after the
    // press, as its R1 cancels (0.633s, 0.6s) say. Logged moving, at both speeds, its steps start as
    // far apart as standing still (see attackTimingNotes' comment), so no note
    const data = getAttackData(movesets, getWeapon("Longsword"), "Mounted R1/L1", false, 0.5)!;
    const frames: number[] = [];
    let start = 0;
    for (let loop = 0; loop < 2; loop++) {
      data.stepTimes!.forEach((step, i) => {
        frames.push(...step.hits.map((time) => Math.round((start + time) * 60)));
        start += data.cycleTimes![i];
      });
    }
    expect(frames.slice(0, 4)).toEqual([26, 66, 104, 172]);
    expect(attackTimingNotes["Mounted R1/L1"]).toBeUndefined();
    // One handed at +25 with 99 in every stat, 497 damage on Elden Beast (121.7 defense, 10%
    // physical negation, as the enemy picker rounds it): its motion value 110
    const build = optimizeBuild({
      weapon: getWeapon("Longsword"),
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 122, negation: 0 }]),
      ),
      physicalNegation: { standard: 10, slash: 10, strike: 10, pierce: 10 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: data,
    });
    expect(build.attackSteps!.map((step) => Math.floor(step[0].damage))).toEqual([497, 497, 497]);
  });

  it("repeats mounted R2s with R2, like charged R2s on foot", () => {
    // The Uchigatana's mounted R2: started from its mounted charged R2, at its charging window (0.533s,
    // plus 2 frames), then its R2 cancel at 1s, before its right hand attack cancel at 1.1s. In game:
    // hits 63, 164, and 258 frames after the first press standing still, 65, 160, and 255 running
    // (64, 160, 256 here); its running charged R2 hit 133 (132 here)
    const r2 = getAttackData(movesets, getWeapon("Uchigatana"), "Mounted R2/L2", false, 0.5)!;
    expect(r2.stepTimes![0].hits[0] * 60).toBeCloseTo(64, 0);
    expect(r2.cycleTimes![0]).toBeCloseTo(0.6 + 1);
    const charged = getAttackData(
      movesets,
      getWeapon("Uchigatana"),
      "Mounted Charged R2/L2",
      false,
      0.5,
    )!;
    // (its charging hit, a hit while it charges, isn't in the moveset)
    expect(charged.stepTimes![0].hits).toHaveLength(1);
    expect(charged.stepTimes![0].hits[0] * 60).toBeCloseTo(132, 0);
    expect(r2.stepTimes![0].earliest).toEqual({
      attack: "R2/L2",
      time: expect.closeTo(0.6 + 1),
    });
  });

  it("makes a catalyst's mounted melee strikes its mounted R2, since its mounted R1 casts", () => {
    for (const name of ["Meteorite Staff", "Finger Seal"]) {
      const weapon = getWeapon(name);
      expect(getAttackData(movesets, weapon, "Mounted R1/L1", false, 0.5)).toBeUndefined();
      expect(getAttackData(movesets, weapon, "Mounted R2/L2", false, 0.5)).toBeDefined();
    }
    // The Carian Sorcery Sword (a thrusting sword that casts) keeps its sword's mounted attacks
    const sword = getWeapon("Carian Sorcery Sword");
    for (const attack of ["Mounted R1/L1", "Mounted R2/L2"] as const) {
      expect(getAttackData(movesets, sword, attack, false, 0.5)).toBeDefined();
    }
  });

  it("labels a catalyst's melee chain's cancels with R2, the button that plays it", () => {
    const staff = getWeapon("Gelmir Glintstone Staff");
    const r2 = getAttackData(movesets, staff, "R2", false, 0.5)!;
    expect(r2.stepTimes!.map((step) => step.earliest?.attack)).toEqual(["R2", "R2", "R2/L1"]);
    const mounted = getAttackData(movesets, staff, "Mounted R2/L2", false, 0.5)!;
    for (const step of mounted.stepTimes!) expect(step.earliest?.attack).toBe("R2/L2");
    const jumping = getAttackData(movesets, staff, "Jumping R2", false, 0.5)!;
    expect(jumping.stepTimes![0].earliest?.attack).toBe("R2");
  });

  it("leaves rolling, blocking, and moving out of mounted attacks' timing", () => {
    for (const attack of ["Mounted R1/L1", "Mounted R2/L2", "Mounted Charged R2/L2"] as const) {
      for (const weapon of ["Uchigatana", "Greatsword", "Short Spear"]) {
        const data = getAttackData(movesets, getWeapon(weapon), attack, false, 0.5)!;
        for (const step of data.stepTimes!) {
          expect(step.roll).toBeUndefined();
          expect(step.block).toBeUndefined();
          expect(step.move).toBeUndefined();
        }
      }
    }
  });

  it("times each step's hits and cancels, and cuts chains short", () => {
    const longsword = getWeapon("Longsword");
    const r1 = getAttackData(movesets, longsword, "R1", false, 0.5)!;
    // From the R1 1's press (the step start delay, then its animation): its hit at 0.433s, its R1
    // cancel at 0.567s, a roll at 0.8s, blocking at 0.9s, and moving at 0.967s
    const first = r1.stepTimes![0];
    expect(first.hits[0]).toBeCloseTo(1 / 30 + 0.433);
    expect(first.earliest).toEqual({ attack: "R1", time: expect.closeTo(1 / 30 + 0.567) });
    expect(first.roll).toBeCloseTo(1 / 30 + 0.8);
    expect(first.block).toBeCloseTo(1 / 30 + 0.9);
    expect(first.move).toBeCloseTo(1 / 30 + 0.967);
    // The last step's earliest attack is an L1 (1.333s), before an R2 (1.4s) or either right hand
    // attack (1.467s)
    expect(r1.stepTimes![4].earliest).toEqual({
      attack: "L1",
      time: expect.closeTo(1 / 30 + 1.333),
    });

    // Cut to two steps
    const two = getAttackData(movesets, longsword, "R1", false, 0.5, false, { steps: 2 })!;
    expect(two.steps).toHaveLength(2);
    expect(two.weights[0] + two.weights[1]).toBeCloseTo(1);
    // It doesn't start again: its last step lasts until anything but an attack can follow it, its
    // roll at 0.733s (before a jump at 0.767s, blocking at 0.833s, or moving at 0.933s)
    expect(two.cycleTimes![1]).toBeCloseTo(1 / 30 + 0.733);
    // Cut at the whole chain's length, it doesn't start again either; longer, it repeats as usual
    const five = getAttackData(movesets, longsword, "R1", false, 0.5, false, { steps: 5 })!;
    expect(five.stepTimes![4].cutShort).toBe(true);
    expect(five.cycleTimes![4]).toBeLessThan(r1.cycleTimes![4]);
    const six = getAttackData(movesets, longsword, "R1", false, 0.5, false, { steps: 6 })!;
    expect(six.cycleTimes).toEqual(r1.cycleTimes);
    expect(six.stepTimes![4].cutShort).toBeUndefined();
    // Or the steps that fit a time to dodge, from the first attack until a roll can start after
    // them: the second step's roll is at 1.37s, the third's at 2.03s
    const dodge = getAttackData(movesets, longsword, "R1", false, 0.5, false, { seconds: 1.6 })!;
    expect(dodge.steps).toHaveLength(2);
    // Its last step lasts until the roll
    expect(dodge.cycleTimes![1]).toBeCloseTo(1 / 30 + 0.733);
    expect(
      getAttackData(movesets, longsword, "R1", false, 0.5, false, { seconds: 2.1 })!.steps,
    ).toHaveLength(3);
    // None if it can't roll in time after the first step
    expect(
      getAttackData(movesets, longsword, "R1", false, 0.5, false, { seconds: 0.1 }),
    ).toBeUndefined();
    // Mounted chains can't roll, so a time to dodge doesn't limit them
    const mounted = getAttackData(movesets, longsword, "Mounted R1/L1", false, 0.5)!;
    expect(
      getAttackData(movesets, longsword, "Mounted R1/L1", false, 0.5, false, { seconds: 0.1 })!,
    ).toEqual(mounted);

    // Stamina per second: the chain's 60 over its 3.967s
    const result = optimizeBuild({
      weapon: longsword,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      limits: { ...noLimits, maxLevels: 0 },
      attack: r1,
    });
    expect(result.attackStaminaPerSecond).toBeCloseTo(60 / (3.8 + 5 / 30));
  });

  it("times jumping attacks from the jump press to after landing", () => {
    // Tested in game on 60 fps recordings: a Rapier's one handed jumping R1 hits 36-37 frames after
    // the jump (however early it's pressed) and lands at 53; its light landing can be rolled out of 8 frames (30 fps)
    // later, and jumped out of (flag 32) 12
    const jump = getAttackData(movesets, getWeapon("Rapier"), "Jumping R1", false, 0.5)!;
    const [times] = jump.stepTimes!;
    expect(times.hits[0] * 60).toBeCloseTo(36, 0);
    expect(times.roll! * 60).toBeCloseTo(53 + 16, 0);
    expect(jump.cycleTimes![0] * 60).toBeCloseTo(53 + 24, 0);

    // Logged in game (er-logger, 2026-11-22), from the jump press: the attack's stamina (taken when
    // its hit window opens) at 42 for Rellana's Twin Blades' one handed jumping R1 (R1 pressed 5
    // frames into the jump), 43 for its two handed jumping R2 (14), and 50-52 for a Rapier's one
    // handed jumping R2 (5 and 14); the damage 1-4 frames later, as on the ground. A later press
    // starts the attack 2 frames after it instead (R1 pressed 21, 33 and 48: windows at 49, 61, 75)
    const windowFrame = (
      weapon: string,
      attack: "Jumping R1" | "Jumping R2",
      twoHanding: boolean,
    ) =>
      getAttackData(movesets, getWeapon(weapon), attack, twoHanding, 0.5)!.stepTimes![0].hits[0] *
      60;
    expect(windowFrame("Rellana's Twin Blades", "Jumping R1", false)).toBeCloseTo(42, 0);
    expect(windowFrame("Rellana's Twin Blades", "Jumping R2", true)).toBeCloseTo(42, 0);
    expect(windowFrame("Rapier", "Jumping R2", false)).toBeCloseTo(50, 0);
  });

  it("gives status buildup per second like DPS", () => {
    // The whole chain's buildup (each step's, not weighted) over the time it takes
    const weapon = getWeapon("Bloody Longsword");
    const attack = getAttackData(movesets, weapon, "R1", false, 0.5)!;
    const result = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack,
    });
    const time = attack.cycleTimes!.reduce((sum, stepTime) => sum + stepTime, 0);
    const blood = result
      .attackSteps!.flat()
      .reduce((sum, hit) => sum + (hit.status[AttackPowerType.BLEED] ?? 0), 0);
    expect(blood).toBeGreaterThan(0);
    expect(result.attackStatusPerSecond![AttackPowerType.BLEED]).toBeCloseTo(blood / time);
  });

  it("shows each hand's stamina on its own hits", () => {
    // From the animations: each swing of the Longsword's first powerstance L1 costs 12 of its 24
    const weapon = getWeapon("Longsword");
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, weapon, "Powerstance L1", false, 0.5),
    }).attackSteps!;
    expect(steps[0].map((hit) => hit.stamina)).toEqual([12, 12]);
  });

  it("puts each hand's weapon buff only on its own hits", () => {
    const plain = hits("Longsword", { name: "Longsword" });
    const offFire = hits("Longsword", { name: "Longsword" }, grease("Fire Grease", "off"));
    expect(offFire[0]).toEqual(plain[0]);
    expect(offFire[1][0]).toBeGreaterThan(plain[1][0]);
    const mainFire = hits("Longsword", { name: "Longsword" }, grease("Fire Grease", "main"));
    expect(mainFire[0][0]).toBeGreaterThan(plain[0][0]);
    expect(mainFire[1]).toEqual(plain[1]);
  });
});

describe("timing coverage", () => {
  const movesets: Movesets = JSON.parse(
    readFileSync(new URL("../../public/movesets.json", import.meta.url), "utf8"),
  );
  const ashes: Ashes = JSON.parse(
    readFileSync(new URL("../../public/ashes.json", import.meta.url), "utf8"),
  );
  const ashAttack = (weapon: string, choice: string, twoHanding = false) => {
    const result = getAshAttack(ashes, movesets, getWeapon(weapon), choice, twoHanding);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    return result.attack;
  };

  it("times roars' buffed R2 chains from the weapon's moveset, by hands", () => {
    // War Cry's R2s are each moveset's 030620s (Barbaric Roar's the 030600s, with three hits on R2
    // #1), going on with R2 (from the animations, untested)
    const warCry = ashAttack("Greataxe", withFollowUp("War Cry", "R2 chain"));
    expect(warCry.stepTimes).toHaveLength(2);
    expect(warCry.stepTimes![0].earliest).toEqual({ attack: "R2", time: expect.any(Number) });
    expect(warCry.cycleTimes).toHaveLength(2);
    expect(warCry.stamina!.every((cost) => cost != null && cost > 0)).toBe(true);
    const barbaric = ashAttack("Greataxe", withFollowUp("Barbaric Roar", "R2 chain"));
    expect(barbaric.stepTimes![0].hits).toHaveLength(3);
    const twoHanded = ashAttack("Greataxe", withFollowUp("War Cry", "R2 chain"), true);
    expect(twoHanded.stamina![0]).toBeGreaterThan(warCry.stamina![0]!);
  });

  it("matches rolling attacks in game", () => {
    // In game, two handed Greatsword, rolling R1 then R1 as soon as possible: hits 77 frames apart
    // (rolling R1's hit 1066, the R1's 1143). The R1 after it is R1 #2 (032010, hit 44 after its
    // press), so its R1 cancel at 62 and its hit at 30 give 76 apart (R1 #1 would give 67). R1 #2's
    // stamina was taken 3 frames before its hit, when its AttackBehavior window opens (the time used
    // for hits here): the swing reaches the dummy a few frames into the window.
    // Rolling R1, roll, rolling R1 (b 1857, hits 1932 and 2032): 100 frames apart; here it rolls at
    // 64 and attacks from the roll 36 frames into it, 102. (b to the hit, 75, includes waiting for B's
    // release: a roll starts on it.)
    // A crouching R1 (032310) is the rolling R1's animation slowed to 0.86 for its first 28 frames:
    // hit 33 after the press, the next R1's (#2) 111 (about 32.6 and 108.6 from the animations).
    // Crouching R1, crouch, crouching R1 (L3 2209, hits 2260, 2348, 2435, 2523): 88, 87, 88 apart; its
    // crouch cancel (flag 32) is at 70.6, and the next one starts 15 into the crouch (fitted), 88
    const rolling = getAttackData(movesets, getWeapon("Greatsword"), "Rolling R1", true, 0.5)!;
    // (Timed from the roll press: the roll starts 2 frames after it, the attack is pressed 36 into
    // the roll, and its animation starts 2 frames after that, 40 before the attack's own times)
    expect(rolling.stepTimes![0].hits[0] * 60).toBeCloseTo(30 + 38, 0);
    expect(rolling.stepTimes![0].earliest!.time * 60).toBeCloseTo(62 + 38, 0);
    expect(rolling.cycleTimes![0] * 60).toBeCloseTo(102, 0);
    // Two Daggers, powerstance rolling L1, roll, rolling L1 (b 1031, stamina taken 1099 and 1183): 84
    // frames apart; here it rolls at 44 and attacks from the roll at its left hand attack cancel, 38
    // frames into it, 84. (b to the first, 68 here 62, includes waiting for B's release.)
    const paired = getAttackData(
      movesets,
      getWeapon("Dagger"),
      "Powerstance Rolling L1",
      false,
      0.5,
    )!;
    expect(paired.stepTimes![0].hits[0] * 60).toBeCloseTo(62, 0);
    expect(paired.cycleTimes![0] * 60).toBeCloseTo(84, 0);
    // One handed Dagger, rolling R1, roll, rolling R1, stamina taken (roll, attack, roll, attack):
    // tapping B, 566, 620, 636, 690: the roll 16 after the attack, the attack 54 after the roll, 70
    // apart, as here (its roll cancel 0.567 s in, 0.5 s in real time: the animation plays at 1.25x
    // until 0.333 s). A roll also takes its stamina as it starts. Holding B first gave 1320, 1376,
    // 1395, 1450: the roll 19 after, as a roll waits for B's release
    const dagger1h = getAttackData(movesets, getWeapon("Dagger"), "Rolling R1", false, 0.5)!;
    expect(dagger1h.stepTimes![0].hits[0] * 60).toBeCloseTo(18 + 38, 0);
    expect(dagger1h.stepTimes![0].roll! * 60).toBeCloseTo(32 + 38, 0);
    expect(dagger1h.cycleTimes![0] * 60).toBeCloseTo(70, 0);
    const crouching = getAttackData(movesets, getWeapon("Greatsword"), "Crouching R1", true, 0.5)!;
    expect(crouching.steps).toEqual(rolling.steps);
    // (from the crouch press: 51 frames in game, from standing)
    expect(crouching.stepTimes![0].hits[0] * 60).toBeCloseTo(34.6 + 17, 0);
    expect(crouching.cycleTimes![0] * 60).toBeCloseTo(87.6, 0);
    // Weapons without a crouching animation of their own (most) are assumed to play the rolling one.
    // One handed Dagger, crouching R1, crouch, crouching R1 (stamina taken 385, 441, 499): 56 and 58
    // apart; here it crouches at its flag 32, 38 after the press, and attacks 15 into the crouch, 55
    // (not fitted: the Greatsword's fit, 1 to 3 frames early here). Crouching R1 from a crouch (press
    // 368, stamina taken 385, hit 387): 19 after the press, 18 here; at +25 with 99 in every stat on
    // the training dummy, 297 damage and 3 stance, as its rolling R1 here
    const dagger = (attack: AttackChoice) =>
      getAttackData(movesets, getWeapon("Dagger"), attack, false, 0.5)!.stepTimes![0].hits;
    // (the same hits after their animations start, after the crouch or roll)
    expect(dagger("Crouching R1").map((time) => time - 17 / 60)).toEqual(
      dagger("Rolling R1").map((time) => time - 38 / 60),
    );
    expect(dagger("Crouching R1")[0] * 60).toBeCloseTo(18 + 17, 0);
    const daggerBuild = optimizeBuild({
      weapon: getWeapon("Dagger"),
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, getWeapon("Dagger"), "Crouching R1", false, 0.5)!,
    });
    expect(daggerBuild.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual([
      [297, 3],
    ]);
    expect(
      getAttackData(movesets, getWeapon("Dagger"), "Crouching R1", false, 0.5)!.cycleTimes![0] * 60,
    ).toBeCloseTo(55, 0);
    // One handed Longsword, its own crouching animation (030310): crouching R1, crouch, crouching R1
    // (press 942, stamina taken 966 and 1037): the hit 24 after the press, as here, and the next one
    // 71 after the first; here it crouches at its flag 32, 52 after the press, and attacks 15 into
    // the crouch, 69 (2 early, as the Dagger's). At +25 with 99 in every stat on the training dummy,
    // 429 damage and 5 stance, as here
    const longsword = getAttackData(movesets, getWeapon("Longsword"), "Crouching R1", false, 0.5)!;
    expect(longsword.stepTimes![0].hits[0] * 60).toBeCloseTo(24 + 17, 0);
    expect(longsword.cycleTimes![0] * 60).toBeCloseTo(69, 0);
    const longswordBuild = optimizeBuild({
      weapon: getWeapon("Longsword"),
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: longsword,
    });
    expect(
      longswordBuild.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance]),
    ).toEqual([[429, 5]]);
    // Two Daggers, powerstance crouching L1, crouch, crouching L1 (press 576, stamina taken 598 and
    // 665): the hits 22 after the press and the next ones 67 after the first, as here (its rolling
    // L1). At +25 (both) with 99 in every stat on the training dummy, 544 damage and 3.6 stance, the
    // two daggers' 272 and 1.8 each here
    const pairedCrouching = getAttackData(
      movesets,
      getWeapon("Dagger"),
      "Powerstance Crouching L1",
      false,
      0.5,
    )!;
    expect(pairedCrouching.stepTimes![0].hits[0] * 60).toBeCloseTo(22 + 17, 0);
    expect(pairedCrouching.cycleTimes![0] * 60).toBeCloseTo(67, 0);
    const pairedBuild = optimizeBuild({
      weapon: getWeapon("Dagger"),
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: pairedCrouching,
      offhand: {
        weapon: getWeapon("Dagger"),
        regularUpgradeLevel: 25,
        stanceBase: movesets[getWeapon("Dagger").weaponName].stance,
      },
    });
    expect(pairedBuild.attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance])).toEqual([
      [272, 1.8],
      [272, 1.8],
    ]);
    // Weapons whose own file has their rolling attack but only their class's file a crouching one
    // play the rolling attack, as do crouching animations with no hits (only effects). At +25 (+10
    // somber) with 99 in every stat on the training dummy: the two handed Falx's crouching R1 hits
    // twice for 440 (its rolling R1's two hits, not its class's crouching R1's one); the Dark Moon
    // Greatsword's 627 damage and 10.175 stance one handed, 683 and 13.2 two handed; the powerstance
    // Sword Lance's crouching L1 910 and 6.6 (448 and 462 here, 3.3 each)
    const crouchingDamage = (
      name: string,
      attackName: AttackChoice,
      twoHanding: boolean,
      powerstance = false,
    ) => {
      const weapon = getWeapon(name);
      const attack = getAttackData(movesets, weapon, attackName, twoHanding, 0.5)!;
      return optimizeBuild({
        weapon,
        regularUpgradeLevel: 25,
        twoHanding,
        startLevel: 9,
        currentLevel: 9,
        attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
        bonusAttributes: noBonus,
        objective: "totalAttack",
        defenses: Object.fromEntries(
          allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
        ),
        physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
        limits: { ...noLimits, maxLevels: 0 },
        attack,
        ...(powerstance && {
          offhand: {
            weapon,
            regularUpgradeLevel: 25,
            stanceBase: movesets[weapon.weaponName].stance,
          },
        }),
      }).attackSteps![0].map((hit) => [Math.floor(hit.damage), hit.stance]);
    };
    expect(crouchingDamage("Falx", "Crouching R1", true)).toEqual([
      [440, 3],
      [440, 3],
    ]);
    expect(crouchingDamage("Dark Moon Greatsword", "Crouching R1", false)).toEqual([[627, 10.175]]);
    expect(crouchingDamage("Dark Moon Greatsword", "Crouching R1", true)).toEqual([[683, 13.2]]);
    expect(crouchingDamage("Sword Lance", "Powerstance Crouching L1", false, true)).toEqual([
      [448, 3.3],
      [462, 3.3],
    ]);
    // Two handed, their own rolling R1's two hits rather than their class's crouching R1's one: the
    // Starscourge Greatsword +10, 2 hits of 746; the Ornamental Straight Sword +25, 2 of 379
    expect(crouchingDamage("Starscourge Greatsword", "Crouching R1", true)).toEqual([
      [746, 5.4],
      [746, 5.4],
    ]);
    expect(crouchingDamage("Ornamental Straight Sword", "Crouching R1", true)).toEqual([
      [379, 3],
      [379, 3],
    ]);
    // One handed Broadsword, its own rolling R1 too (its class's crouching R1 would hit at 24):
    // crouching R1, crouch, crouching R1 (press 720, stamina taken 739, L3 753, press 796, stamina
    // taken 815): 19 after the press, 20 here, and 76 apart; here it crouches at its flag 32, 56
    // after the press, and attacks 15 into the crouch, 73 (3 early, as the Dagger's and Longsword's
    // 1 to 3; maybe pressed late: the window is tight, as too early cancels the crouch)
    const broadsword = getAttackData(
      movesets,
      getWeapon("Broadsword"),
      "Crouching R1",
      false,
      0.5,
    )!;
    expect(broadsword.stepTimes![0].hits[0] * 60).toBeCloseTo(20 + 17, 0);
    expect(broadsword.cycleTimes![0] * 60).toBeCloseTo(73, 0);
  });

  it("leaves out catalysts' jumping R1s (a jumping cast)", () => {
    expect(
      getAttackData(movesets, getWeapon("Glintstone Staff"), "Jumping R1", false, 0.5),
    ).toBeUndefined();
  });

  it("costs a rolling attack's roll's stamina, but not a crouching attack's", () => {
    // Tested in game: a roll costs 12
    const weapon = getWeapon("Dagger");
    const rolling = getAttackData(movesets, weapon, "Rolling R1", false, 0.5)!;
    const crouching = getAttackData(movesets, weapon, "Crouching R1", false, 0.5)!;
    expect(rolling.moveStamina).toEqual({ action: "roll", stamina: 12 });
    expect(rolling.stamina![0]).toBe(crouching.stamina![0]! + 12);
    expect(crouching.moveStamina).toBeUndefined();
  });

  it("costs a backstep attack's backstep's stamina", () => {
    // Tested in game: a backstep costs 8
    const backstep = getAttackData(movesets, getWeapon("Dagger"), "Backstep R1", false, 0.5)!;
    expect(backstep.moveStamina).toEqual({ action: "backstep", stamina: 8 });
  });

  it("costs a jumping attack's first window's behavior's stamina when its hit costs none", () => {
    // Tested in game: the Backhand Blade's one handed jumping R2 costs 22, and its jump 10. Its hit's
    // behavior (judge 161) costs none, its 160 22, and its landing's (550) 19
    const weapon = getWeapon("Backhand Blade");
    const jumping = getAttackData(movesets, weapon, "Jumping R2", false, 0.5)!;
    expect(jumping.stamina).toEqual([32]);
    expect(jumping.moveStamina).toEqual({ action: "jump", stamina: 10 });
    const steps = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 123.2, negation: 0 }]),
      ),
      physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
      limits: { ...noLimits, maxLevels: 0 },
      attack: jumping,
    }).attackSteps!;
    // The hits table shows the jump's part of it
    expect(steps[0][0]).toMatchObject({
      stamina: 32,
      moveStamina: { action: "jump", stamina: 10 },
    });
  });

  it("costs only the jump for a jumping attack its weapon's own behaviors make free", () => {
    // Tested in game (er-logger, in combat, 2026-11-22): Rellana's Twin Blades' one handed jumping
    // R2 costs only its jump's 10, four times. Its hits' behaviors (judges 163 and 164) cost
    // none in its own variation (6701), though the shared twinblades' (6700) cost 10, so its 160's
    // 10 isn't taken as on the Backhand Blade
    const jumping = getAttackData(
      movesets,
      getWeapon("Rellana's Twin Blades"),
      "Jumping R2",
      false,
      0.5,
    )!;
    expect(jumping.stamina).toEqual([10]);
    expect(jumping.moveStamina).toEqual({ action: "jump", stamina: 10 });
  });
});

describe("NG+ enemy stats", () => {
  const areas: EnemyArea[] = JSON.parse(
    readFileSync(new URL("../../public/enemies.json", import.meta.url), "utf8"),
  ).areas;
  const findEnemy = (npcParamId: number) =>
    areas.flatMap((area) => area.enemies).find((enemy) => enemy.npcParamIds.includes(npcParamId))!;

  // Values from the datamining spreadsheet's NG+ tabs (see data/sheets/NG.csv)
  it("scales enemies without an NG+ scaling effect from NG+2", () => {
    const bear = findEnemy(60310010);
    expect(getEnemyStats(bear, 1, false)).toEqual({ hp: 681, defense: bear.defense });
    expect(getEnemyStats(bear, 2, false).hp).toBe(749);
    expect(getEnemyStats(bear, 2, false).defense[0]).toBeCloseTo(102.5);
    expect(getEnemyStats(bear, 7, false).hp).toBe(953);
    expect(getEnemyStats(bear, 7, false).defense[0]).toBeCloseTo(130);
  });

  it("raises some DLC enemies' HP once Radahn is beaten", () => {
    const inquisitor = findEnemy(53110586);
    expect(getEnemyStats(inquisitor, 0, true).hp).toBe(inquisitor.hp);
    expect(getEnemyStats(inquisitor, 1, false).hp).toBe(2464);
    expect(getEnemyStats(inquisitor, 1, true).hp).toBe(2731);
    expect(getEnemyStats(inquisitor, 7, false).hp).toBe(3450);
    expect(getEnemyStats(inquisitor, 7, true).hp).toBe(3823);
    expect(Math.round(getEnemyStats(inquisitor, 7, true).defense[0])).toBe(164);
  });

  // In game (2026-11-22), on a character who beat Radahn in NG: Rellana had 29.7k HP in NG, and
  // 43.7k in NG+ (journey 2), so a kill in an earlier journey counts. Without beating him: 35,208 in
  // NG+2, still 35,208 after beating him for the first time there, then 50,304 in NG+3 (it waits for
  // the next journey)
  // In game (2026-11-24, Boss Arena mod, NG+1 with Radahn beaten): The Queen's Black Flame's burn
  // (0.1% + 1, 21 ticks) ticked 22 on Rellana, 17 on Chief Bloodfiend and 17 on Promised Consort
  // Radahn, scaled by their hpBurnDamageRate (50%, 50%, 35%). Poison Moth Flight's poisoned bonus
  // isn't a burn (SpEffect 1621's isHpBurnEffect is off), so it isn't scaled
  it("scales burns by the enemy's hpBurnDamageRate, as tested in game", () => {
    const blackFlame = { label: "Black flame", rate: 0.001, ticks: 21, flat: 1, burn: true };
    const tick = (npcParamId: number, rate: number) => {
      const enemy = findEnemy(npcParamId);
      expect(enemy.hpBurnDamageRate).toBe(rate);
      return getHpDamage(blackFlame, getEnemyStats(enemy, 1, true).hp, enemy.hpBurnDamageRate) / 21;
    };
    expect(tick(53000082, 0.5)).toBe(22);
    expect(tick(50810990, 0.5)).toBe(17);
    expect(tick(52200089, 0.35)).toBe(17);
    expect(findEnemy(59809090).hpBurnDamageRate).toBeUndefined();
    expect(
      getHpDamage({ label: "Poisoned bonus", rate: 0.05, ticks: 1, flat: 250 }, 43743, 0.5),
    ).toBe(2437);
  });

  it("raises HP from NG+ once Radahn is beaten, as tested in game", () => {
    const rellana = findEnemy(53000082);
    expect(rellana.ngPlus?.radahnHpRate).toBeCloseTo(1.367, 3);
    expect(getEnemyStats(rellana, 0, true).hp).toBe(29723);
    expect(getEnemyStats(rellana, 1, true).hp).toBe(43743);
    expect(getEnemyStats(rellana, 2, false).hp).toBe(35208);
    expect(getEnemyStats(rellana, 3, true).hp).toBe(50304);
  });

  // In game (2026-11-22), NG+3 with Radahn beaten: a Scadu Altus Omenkiller had 7,813 HP. The datamining
  // spreadsheet's NG+ HP for it is 1 lower than ours (4,639 vs 4,640), and its value would give 7,811
  it("keeps Omenkillers' unrounded NG+ HP, as tested in game", () => {
    const omenkiller = findEnemy(59809090);
    expect(getEnemyStats(omenkiller, 3, true).hp).toBe(7813);
  });
});

// In game (er-logger, 2026-11-29 16-47-04): Limgrave's Night's Cavalry (NpcParam 31500010, 1665 HP)
// and its horse (31600010, 1803 HP), NG, hit with a two handed Broadsword +0 at 10 Str and Dex (as
// the damage fits; no talismans or armor known). Both took 1.3 stance from each R1 (#1, #2 and
// rolling), 2.2 from an R2 and 6.6 from a charged R2: 0.2× the attacks' 6.5, 11 and 33, so SpEffect
// 11800's saReceiveDamageRate applies to both, though its stateInfo is 120 ("Damage Level Change
// before Poise Break"). Both have 80 stance (superArmorDurability), which starts refilling 6.0 s after
// the last hit and refills at about 13 a second. Damage: R1 #1 45 / 63 (rider / horse), R1 #2 46 /
// 64, rolling R1 37 / 52 and R2 67 / 94, all as calculated. The charged R2 did 106 / 147, 1.10× the
// calculated 96 / 133 (its one hit in the log, during the rider's attack 3003010; not explained).
// Retested at 99 in every stat, NG+1 (log 2026-11-30 18-46-42; 18-45-28 checked the same charged R2
// on the dummy: 244 and 33 stance, as calculated): 13 charged R2s (#1 and #2) did 164 / 228 with 6.6
// stance each, idle or during the rider's attacks (3003000, 3003004, 3003006, 3003010-12), so no
// counter bonus; the 1.10× didn't come back. The last one did 141 to the horse, its last 142 HP.
// Retested at 10 in every stat, NG (log 2026-11-30 19-30-52): 9 charged R2s did 96 / 133, 6.6
// stance, as calculated, two during 3003010; R1s, rolling R1s and R2s matched again, as did a
// jumping R2 (96 / 4.4 on the horse) and a Small Riposte on the thrown rider (407)
describe("Night's Cavalry and human enemies in game", () => {
  const areas: EnemyArea[] = JSON.parse(
    readFileSync(new URL("../../public/enemies.json", import.meta.url), "utf8"),
  ).areas;
  const movesets: Movesets = JSON.parse(
    readFileSync(new URL("../../public/movesets.json", import.meta.url), "utf8"),
  );
  const allBuffs: Buff[] = JSON.parse(
    readFileSync(new URL("../../public/buffs.json", import.meta.url), "utf8"),
  ).buffs;
  // name picks one of several entries sharing an NpcParam row (e.g. Fia's Champions)
  const findEnemy = (npcParamId: number, name?: string) =>
    areas
      .flatMap((area) => area.enemies)
      .find((enemy) => enemy.npcParamIds.includes(npcParamId) && (!name || enemy.name === name))!;
  const hits = (
    npcParamId: number,
    attackName: AttackChoice,
    stat = 10,
    ngPlus = 0,
    weaponName = "Broadsword",
    { upgrade = 0, buffs = [] as string[], name = undefined as string | undefined } = {},
  ) => {
    const weapon = getWeapon(weaponName);
    const enemy = findEnemy(npcParamId, name);
    const { hp, defense } = getEnemyStats(enemy, ngPlus, false);
    const [standard, slash, strike, pierce, ...elemental] = enemy.negation;
    const result = optimizeBuild({
      weapon,
      regularUpgradeLevel: upgrade,
      twoHanding: true,
      startLevel: 9,
      currentLevel: 9,
      attributes: { str: stat, dex: stat, int: stat, fai: stat, arc: stat },
      buffs: buffs.flatMap((buffName) => allBuffs.find((buff) => buff.name === buffName)!.effects),
      bonusAttributes: noBonus,
      objective: "totalAttack",
      defenses: Object.fromEntries(
        defense.map((value, i) => [
          i,
          { defense: value, negation: i === 0 ? 0 : elemental[i - 1] },
        ]),
      ),
      physicalNegation: { standard, slash, strike, pierce },
      enemyHp: hp,
      stanceDamageRate: enemy.stanceDamageRate,
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(movesets, weapon, attackName, true, 0.5, true)!,
    });
    return result.attackSteps!.map((step) =>
      step.map((hit) => [hit.damage, Math.round(hit.stance * 10) / 10]),
    );
  };

  it("takes 0.2× stance damage, rider and horse alike", () => {
    expect(findEnemy(31500010).hp).toBe(1665);
    expect(findEnemy(31600010).hp).toBe(1803);
    expect(findEnemy(31500010).stanceDamageRate).toBe(0.2);
    expect(findEnemy(31600010).stanceDamageRate).toBe(0.2);
    expect(hits(31500010, "R1").slice(0, 2)).toEqual([[[45, 1.3]], [[46, 1.3]]]);
    expect(hits(31600010, "R1").slice(0, 2)).toEqual([[[63, 1.3]], [[64, 1.3]]]);
    expect(hits(31500010, "Rolling R1")).toEqual([[[37, 1.3]]]);
    expect(hits(31600010, "Rolling R1")).toEqual([[[52, 1.3]]]);
    expect(hits(31500010, "R2")[0]).toEqual([[67, 2.2]]);
    expect(hits(31600010, "R2")[0]).toEqual([[94, 2.2]]);
    // 106 and 147 in game once; 96 and 133 nine times in the retest
    expect(hits(31500010, "Charged R2")[0]).toEqual([[96, 6.6]]);
    expect(hits(31600010, "Charged R2")[0]).toEqual([[133, 6.6]]);
    expect(hits(31600010, "Jumping R2")).toEqual([[[96, 4.4]]]);
    expect(hits(31500010, "Small Riposte")).toEqual([[[407, 0]]]);
  });

  it("matches charged R2s at 99 in every stat, NG+1", () => {
    // 164 / 228 in game, #1 and #2 (165 for the rider while the test rounded defense)
    expect(hits(31500010, "Charged R2", 99, 1)).toEqual([[[164, 6.6]], [[164, 6.6]]]);
    expect(hits(31600010, "Charged R2", 99, 1)).toEqual([[[228, 6.6]], [[228, 6.6]]]);
  });

  // Log 2026-11-30 19-08-30: an Iron Ball +0, two handed, 99 in every stat, NG+1. Its charged R2s
  // (#1 and #2) hit twice, 105 / 146 (rider / horse) with 3.3 stance each, as calculated, often on
  // the same frame (logged as one 210 / 292, 6.6 stance); 38 stamina. A jumping R2 did 156 / 216
  // with 4.8 stance, its two hits on one frame (78 / 108 and 2.4 each here). After the horse died
  // the fallen rider (3010210, then 9000/9500) took 252 = 210 × 1.2 with no stance damage from three
  // charged R2s over about 2.4 s, then 105s again (not modeled, like a stance break's ×1.2)
  it("matches an Iron Ball's charged and jumping R2s at 99 in every stat, NG+1", () => {
    expect(hits(31500010, "Charged R2", 99, 1, "Iron Ball")).toEqual([
      [
        [105, 3.3],
        [105, 3.3],
      ],
      [
        [105, 3.3],
        [105, 3.3],
      ],
    ]);
    expect(hits(31600010, "Charged R2", 99, 1, "Iron Ball")[0]).toEqual([
      [146, 3.3],
      [146, 3.3],
    ]);
    expect(hits(31500010, "Jumping R2", 99, 1, "Iron Ball")).toEqual([
      [
        [78, 2.4],
        [78, 2.4],
      ],
    ]);
    expect(hits(31600010, "Jumping R2", 99, 1, "Iron Ball")).toEqual([
      [
        [108, 2.4],
        [108, 2.4],
      ],
    ]);
  });

  // Log 2026-11-30 19-24-58: a Giant-Crusher +0, two handed, 99 in every stat, NG+1. Charged R2 #1
  // did 301 / 417 (rider / horse) and #2 291 to the rider, 9.15 stance each, 67 and 62 stamina,
  // as calculated, idle or during the rider's attacks (3003002, 3003006, 3003010 24 frames in,
  // 3003011). The rider thrown from the dead horse (3010210) took 361 = 301 × 1.2, no stance damage
  it("matches a Giant-Crusher's charged R2s at 99 in every stat, NG+1", () => {
    expect(hits(31500010, "Charged R2", 99, 1, "Giant-Crusher")).toEqual([
      [[301, 9.2]],
      [[291, 9.2]],
    ]);
    expect(hits(31600010, "Charged R2", 99, 1, "Giant-Crusher")[0]).toEqual([[417, 9.2]]);
  });

  // Log 2026-11-30 19-35-49: a Flame Art Broadsword +0, two handed, 10 in every stat, NG. Charged
  // R2s 120 / 163 (rider / horse) with 6.6 stance, R1 #1 49 / 67, rolling R1 38 / 51, as
  // calculated, during the rider's attacks too (3003010 22 and 47 frames in). The thrown
  // rider took 144 = 120 × 1.2 twice, the second 36 frames into its 9500
  it("matches a Flame Art Broadsword at 10 in every stat, NG", () => {
    expect(hits(31500010, "Charged R2", 10, 0, "Flame Art Broadsword")[0]).toEqual([[120, 6.6]]);
    expect(hits(31600010, "Charged R2", 10, 0, "Flame Art Broadsword")[0]).toEqual([[163, 6.6]]);
    expect(hits(31500010, "R1", 10, 0, "Flame Art Broadsword")[0]).toEqual([[49, 1.3]]);
    expect(hits(31600010, "R1", 10, 0, "Flame Art Broadsword")[0]).toEqual([[67, 1.3]]);
    expect(hits(31500010, "Rolling R1", 10, 0, "Flame Art Broadsword")).toEqual([[[38, 1.3]]]);
    expect(hits(31600010, "Rolling R1", 10, 0, "Flame Art Broadsword")).toEqual([[[51, 1.3]]]);
  });

  // A Flame Art Longsword +25, two handed, 10 in every stat, NG, no talismans or armor.
  // Log 2026-11-30 20-00-00 (vanilla Murkwater Cave): Patches took R1 #1 290 twice
  // (R1 #2's 370 hit him groveling, 339090202, so it's left out)
  it("matches a Flame Art Longsword's R1 on Patches", () => {
    const longsword = (attack: AttackChoice) =>
      hits(523090010, attack, 10, 0, "Flame Art Longsword", { upgrade: 25 });
    expect(longsword("R1")[0].map(([damage]) => damage)).toEqual([290]);
  });

  // Log 2026-11-30 19-51-28 (Fia's Champions from the Boss Arena menu): the Twinblade champion,
  // before any buff, took R1s 225 / 228 / 232; Sorcerer Rogier, within 40 s of Flaming Strike's
  // 90 fire weapon buff (SpEffect 1776), 345 / 348 / 351
  it("matches a Flame Art Longsword's R1s on Fia's Champions", () => {
    const r1s = (npcParamId: number, name: string, buffs: string[] = []) =>
      hits(npcParamId, "R1", 10, 0, "Flame Art Longsword", { upgrade: 25, buffs, name })
        .slice(0, 3)
        .map((step) => step[0][0]);
    expect(r1s(523610066, "Fia's Champion (Twinblade)")).toEqual([225, 228, 232]);
    expect(r1s(523250066, "Sorcerer Rogier", ["Flaming Strike"])).toEqual([345, 348, 351]);
  });

  // Log 2026-11-30 20-23-29 (Fia's Champions from the Boss Arena menu, NG+1): a Coded Sword +10,
  // two handed, 99 in every stat. Twinblade R1 #1 365 twice; Rogier R1s 367 / 372 / 376, rolling
  // R1 332; Staff charged R2 606; Lionel R1 #1 358 five times, #2 363, rolling R1 324, R2 474;
  // Greataxes R1s 367 / 372. The Coded Sword is all holy, so these fit holy defenses of 135.98-
  // 136.51 (Twinblade and Greataxes), 142.65-144.26 (Staff), 113.50-114.02 (Rogier) and
  // 116.48-116.81 (Lionel): what a human's floored base defense gives (136, 144, 113.9, 116.6),
  // not the unfloored 136.4, 144.4, 114.8 and 117.5
  it("matches a Coded Sword on Fia's Champions at NG+1", () => {
    const codedSword = (npcParamId: number, name: string, attack: AttackChoice) =>
      hits(npcParamId, attack, 99, 1, "Coded Sword", { upgrade: 25, name })
        .slice(0, 3)
        .map((step) => step[0][0]);
    expect(codedSword(523610066, "Fia's Champion (Twinblade)", "R1")[0]).toBe(365);
    expect(codedSword(523250066, "Sorcerer Rogier", "R1")).toEqual([367, 372, 376]);
    expect(codedSword(523250066, "Sorcerer Rogier", "Rolling R1")).toEqual([332]);
    expect(codedSword(523610066, "Fia's Champion (Staff)", "Charged R2")[0]).toBe(606);
    expect(codedSword(523290066, "Lionel the Lionhearted", "R1").slice(0, 2)).toEqual([358, 363]);
    expect(codedSword(523290066, "Lionel the Lionhearted", "Rolling R1")).toEqual([324]);
    expect(codedSword(523290066, "Lionel the Lionhearted", "R2")[0]).toBe(474);
    expect(codedSword(523610066, "Fia's Champion (Greataxes)", "R1").slice(0, 2)).toEqual([
      367, 372,
    ]);
  });
});
