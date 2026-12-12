import { describe, expect, it } from "vitest";
import type {
  Attributes,
  Weapon,
  Limits,
  AmmoGroup,
  AttackChoice,
  ChainLimit,
  Buff,
  Ashes,
  AttackData,
  BuffEffect,
  WeaponRequest,
  EnemyArea,
  OptimizeOptions,
} from "../src/engine/types.ts";
import { getTypedBuffs, groupBuffsByKind } from "../src/app/buffListing.tsx";
import { getPageData } from "../src/engine/pageData.ts";
import {
  allAttributes,
  allDamageTypes,
  allPhysicalTypes,
  AttackPowerType,
  attackTimingNotes,
  canTwoHand,
  describeBuff,
  evaluateObjective,
  gameAmmo,
  gameBuffs,
  gameEnemyAreas,
  getAllocation,
  getAmmoLabel,
  getAmmoOffhandEffects,
  getAshAttack,
  getAshAttacks,
  getAshChoices,
  getAttackData,
  getBuffEffects,
  getDamage,
  getDamageAfterDefense,
  getEnemyStats,
  getEquipWeightRate,
  getHpDamage,
  getHpStops,
  getLevelAttack,
  getLevelScaling,
  getSkillUpkeep,
  getStanceBase,
  getUpkeepAtDex,
  getWeapon,
  getWeaponAttack,
  isWeaponOnlyBuff,
  optimizeAttributes,
  optimizeBuild,
  readGameData,
  scadutreeBlessingRates,
  tooSlowReason,
  withAmmo,
  withFollowUp,
  withOffhandRows,
} from "./engineApi.ts";
import {
  MARGIT,
  NG1_DUMMY,
  gameEnemy,
  hitsOf,
  inGameCases,
  ng1DummyCases,
  type Enemy,
  type InGameCase,
  type Ng1DummySpec,
} from "./inGame.ts";

/** The game data's movesets as movesets.json has them (for their own stance and physical type) */
const movesets = readGameData<{ weapons: Record<string, { stance: number; type: number }> }>(
  "movesets.json",
).weapons;
/** The game data's skills as ashes.json has them */
const ashes = readGameData<Ashes>("ashes.json");

/** A single hit with 100 motion values, i.e. the weapon's plain attack power */
function plainHit(weapon: Weapon): AttackData {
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

/** The Crucible Knights' critical effects (×0.7 from their riposted and backstabbed animations) */
const crucibleKnightEffects = (gameEnemyAreas() as EnemyArea[])
  .flatMap((area) => area.enemies)
  .find((enemy) => enemy.name === "Crucible Knight [Boss]")!.criticalEffects;

/** A Crucible Knight as the Stormhill Evergaol's: 104 defense and 35% physical negation */
const CRUCIBLE_KNIGHT: Enemy = {
  defense: 104,
  physicalNegation: { standard: 35, slash: 35, strike: 35, pierce: 35 },
  criticalEffects: crucibleKnightEffects,
};

describe("bows", () => {
  const ammo: AmmoGroup[] = gameAmmo();
  const shoot = (bowName: string, arrowName: string) => {
    const group = ammo.find((group) => group.names.includes(arrowName))!;
    const bow = withAmmo(getWeapon(bowName), group);
    const { attackPower } = getWeaponAttack({
      weapon: bow,
      attributes: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
      twoHanding: true,
      upgradeLevel: bow.maxUpgradeLevel,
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
    const shot = getAttackData(getWeapon("Longbow"), "Standard Shot", true, 0.5)!;
    expect(Math.round(shot.stepTimes![0].hits[0] * 60)).toBe(65);
    // Its release can be cancelled into the next shot 36 frames in (99 from the press: tested on
    // the Black Bow, which hits 65 frames after the press too)
    expect(Math.round(shot.cycleTimes![0] * 60)).toBe(99);
    // A Shortbow's hits 50 frames after the press, then every 73
    const short = getAttackData(getWeapon("Shortbow"), "Standard Shot", true, 0.5)!;
    expect(Math.round(short.stepTimes![0].hits[0] * 60)).toBe(50);
    expect(Math.round(short.cycleTimes![0] * 60)).toBe(73);
    // Its jump shot then landing shot: 96% and 100%, a pair every 116 frames, the landing shot 56.5
    // after the jump shot
    const pair = getAttackData(getWeapon("Shortbow"), "Jump Shot + Landing Shot", true, 0.5)!;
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
      const jump = getAttackData(getWeapon(name), "Jumping R1", true, 0.5)!;
      expect(jump.stepTimes![0].hits[0] * 60).toBeCloseTo(hit);
      expect(jump.cycleTimes![0] * 60).toBeCloseTo(cycle);
    }
    // A Greatbow's hits 127 frames after the press, then every 220
    const great = getAttackData(getWeapon("Greatbow"), "Standard Shot", true, 0.5)!;
    expect(Math.round(great.stepTimes![0].hits[0] * 60)).toBe(127);
    expect(Math.round(great.cycleTimes![0] * 60)).toBe(220);
    // A loaded crossbow's bolt hits about 29 frames after the press (point blank); shooting again, with a reload each
    // time, the Heavy Crossbow's every 110.5 (an unloaded one's hits 75 frames after the press)
    const crossbow = getAttackData(getWeapon("Heavy Crossbow"), "Standard Shot", true, 0.5)!;
    expect(crossbow.stepTimes![0].hits[0] * 60).toBeCloseTo(29);
    expect(crossbow.stepTimes![0].approximate).toEqual([true]);
    expect(crossbow.cycleTimes![0] * 60).toBeCloseTo(110.5);
    // The Pulley Crossbow's 3 bolts 10 frames apart (logged loaded: 34-35, 44-45, and 54-55 frames
    // after the press), then every 118.5
    const pulley = getAttackData(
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
      const shot = getAttackData(getWeapon(name), "Standard Shot", true, 0.5)!;
      expect(shot.stepTimes![0].hits[0] * 60).toBeCloseTo(hit);
      expect(shot.cycleTimes![0] * 60).toBeCloseTo(cycle);
    }
    // The Jar Cannon's 85 frames after its R2, then every 263.5 (measured in game: 406, then 491,
    // 755, and 1018), each shot costing its ammunition's 40 stamina times its 1.12
    const jarCannon = getAttackData(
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
      const light = getAttackData(getWeapon(name), "Jump Shot + Landing Shot", true, 0.5)!;
      expect(Math.round(light.cycleTimes![0] * 60)).toBe(116);
      const [jump, landing] = light.stepTimes![0].hits;
      expect(Math.round(jump * 60)).toBe(33);
      expect(Math.round((landing - jump) * 60 * 2) / 2).toBe(56.5);
    }
    // Only light bows
    expect(
      getAttackData(getWeapon("Longbow"), "Jump Shot + Landing Shot", true, 0.5),
    ).toBeUndefined();
  });

  it("matches bows' jumping shots in game", () => {
    // Tested in game at +25 with 99 in every stat: a Longbow's shot does 309 with Arrows, its
    // jumping shot 293 (0.96 times the attack power, from its jumping animations' SpEffect 436)
    const { attackPower } = shoot("Longbow", "Arrow");
    const jumping = getAttackData(getWeapon("Longbow"), "Jumping R1", true, 0.5)!;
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
    expect(getAttackData(getWeapon("Greatbow"), "Jumping R1", true, 0.5)).toBeUndefined();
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

  it("gives status at the Arcane values where it bends", () => {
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
    // From its Arcane requirement (below it the status is penalized), at its own curve's
    // breakpoints (CalcCorrectGraph 5), to 99
    const { arcane, buildup } = serpent.statusByArcane!;
    expect(arcane).toEqual([11, 20, 40, 80, 99]);
    expect(Object.keys(buildup).map(Number)).toEqual([AttackPowerType.POISON]);
    const poison = buildup[AttackPowerType.POISON]!;
    expect(poison[0]).toBeCloseTo(serpent.statusBuildup[AttackPowerType.POISON]!);
    expect(poison.at(-1)).toBeCloseTo(
      shoot("Serpent Bow", "Serpent Arrow").attackPower[AttackPowerType.POISON]!,
    );
    // No status, or none that scales with Arcane
    expect(build("Longbow", "Arrow").statusByArcane).toBeUndefined();
  });

  it("uses the ammunition's stance", () => {
    // Tested in game: Stormwing Bone Arrows do 5 stance damage from a Longbow, whose own is 2
    const stance = (arrowName: string) =>
      getAttackData(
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
      attack: getAttackData(weapon, "Standard Shot", true, 0.5),
    });
    expect(result.attackSteps![0]).toHaveLength(3);
    expect(result.attackStatus![AttackPowerType.SCARLET_ROT]).toBe(141);
    // Bolts are pierce, whatever the crossbow's own type
    expect(result.attackSteps![0][0].physicalType).toBe("pierce");
  });

  inGameCases([
    {
      name: "a Light Crossbow's shot on the NG+1 dummy",
      note: "A Light Crossbow +25 in the right hand and a Heavy Crossbow +25 in the left, 99 in every stat, on the NG+1 dummy (er-logger 2026-11-29 15-12-22; the bolts aren't logged, these are plain Bolts'): R1 fired the Light Crossbow's (a46 37000) for 275, L1 the Heavy Crossbow's (37300) for 306 (twice), 2 stance and 10 stamina each, L1's hit 29 frames after its press (29 here)",
      weapon: "Light Crossbow",
      ammo: "Bolt",
      attack: "Standard Shot",
      chainWeight: 0.5,
      enemy: NG1_DUMMY,
      steps: [[275]],
      stances: [[2]],
      stamina: [10],
    },
    {
      name: "a Heavy Crossbow's shot on the NG+1 dummy",
      note: "A Light Crossbow +25 in the right hand and a Heavy Crossbow +25 in the left, 99 in every stat, on the NG+1 dummy (er-logger 2026-11-29 15-12-22; the bolts aren't logged, these are plain Bolts'): R1 fired the Light Crossbow's (a46 37000) for 275, L1 the Heavy Crossbow's (37300) for 306 (twice), 2 stance and 10 stamina each, L1's hit 29 frames after its press (29 here)",
      weapon: "Heavy Crossbow",
      ammo: "Bolt",
      attack: "Standard Shot",
      chainWeight: 0.5,
      enemy: NG1_DUMMY,
      steps: [[306]],
      stances: [[2]],
      stamina: [10],
      hitFrames: [[29]],
    },
  ]);

  it("fires three bolts in quick succession from the Pulley Crossbow", () => {
    const weapon = withAmmo(
      getWeapon("Pulley Crossbow"),
      ammo.find((group) => group.names.includes("Bolt"))!,
    );
    const attack = getAttackData(weapon, "Standard Shot", true, 0.5)!;
    expect(attack.steps[0].map((hit) => hit.statusMotionValue)).toEqual([100, 100, 100]);
  });

  it("charges a several-bolt shot's stamina (logged in game)", () => {
    const bolt = ammo.find((group) => group.names.includes("Bolt"))!;
    const stamina = (name: string, attack: "Standard Shot" | "Jumping R1") =>
      getAttackData(withAmmo(getWeapon(name), bolt), attack, true, 0.5)!.stamina![0];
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
    expect(combined.maxUpgradeLevel).toBe(25);
    for (let upgradeLevel = 0; upgradeLevel <= combined.maxUpgradeLevel; upgradeLevel++) {
      const attack = getLevelAttack(combined, upgradeLevel);
      const bow = getLevelAttack(longbow, upgradeLevel);
      expect(attack[AttackPowerType.PHYSICAL]).toBe((bow[AttackPowerType.PHYSICAL] ?? 0) + 28);
      expect(attack[AttackPowerType.BLEED]).toBe((bow[AttackPowerType.BLEED] ?? 0) + 55);
    }
    // The bow's own data isn't changed
    expect(getLevelAttack(longbow, 0)[AttackPowerType.BLEED]).toBeUndefined();

    // The arrow's damage is scaled by the bow
    const stats = { str: 20, dex: 40, int: 10, fai: 10, arc: 10 };
    const bowOnly = getWeaponAttack({ weapon: longbow, attributes: stats, upgradeLevel: 25 });
    const withArrow = getWeaponAttack({ weapon: combined, attributes: stats, upgradeLevel: 25 });
    const scaling =
      bowOnly.attackPower[AttackPowerType.PHYSICAL]! /
      getLevelAttack(longbow, 25)[AttackPowerType.PHYSICAL]!;
    expect(withArrow.attackPower[AttackPowerType.PHYSICAL]).toBeCloseTo(
      (getLevelAttack(longbow, 25)[AttackPowerType.PHYSICAL]! + 28) * scaling,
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
  const longsword = getWeapon("Longsword");

  it("weights chains towards the first hit", () => {
    const r1 = getAttackData(longsword, "R1", false, 0.5)!;
    expect(r1.steps.map((step) => step.map((hit) => hit.motionValue))).toEqual([
      [100],
      [101],
      [102],
      [103],
      [110],
    ]);
    expect(r1.weights.map((w) => w * 31)).toEqual([16, 8, 4, 2, 1].map((w) => expect.closeTo(w)));

    const r2 = getAttackData(longsword, "R2", false, 0.5)!;
    expect(r2.weights).toEqual([expect.closeTo(2 / 3), expect.closeTo(1 / 3)]);
    expect(r2.steps.map((step) => step[0].physicalType)).toEqual(["pierce", "standard"]);

    // Two handing uses the two handed attacks
    const r1TwoHanded = getAttackData(longsword, "R1", true, 0.5)!;
    expect(r1TwoHanded.steps[0][0].motionValue).toBe(103);
  });

  it("optimizes the weighted damage of an attack's hits", () => {
    const attack = getAttackData(longsword, "R1", false, 0.5)!;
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
    expect(getAttackData(longsword, "Standard Shot", false, 0.5)).toBeUndefined();
    expect(getAttackData(getWeapon("Longbow"), "Standard Shot", true, 0.5)).toBeDefined();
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
      attack: plainHit(uchigatana),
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
    const attack = getAttackData(wing, "R2", true, 0.5)!;
    const [blade, projectile] = attack.steps[0];
    expect(projectile.motionValues).toEqual([0, 150, 0, 0, 0]);
    expect(blade.motionValues).toBeUndefined();
  });

  inGameCases([
    {
      name: "Rellana's Twin Blades' jumping R2",
      note: "+25, 99 in every stat on the training dummy. Its one handed attacks and its magic blade have no fire damage.",
      weapon: "Rellana's Twin Blades",
      twoHanding: true,
      attack: "Jumping R2",
      chainWeight: 0.5,
      hits: [708],
    },
    {
      name: "the Wing of Astel's two handed R2",
      note: "Wing of Astel's R2 projectile is magic only. Tested in game at +10 with 99 in every stat, two handed, on a training dummy with 123.2 defense and no negation: the projectile does 470, and the blade and projectile together 881 (each hit is rounded down)",
      weapon: "Wing of Astel",
      twoHanding: true,
      attack: "R2",
      chainWeight: 0.5,
      hits: [null, 470],
      total: 881,
    },
    {
      name: "the Lizard Greatsword's two handed R2 projectile",
      note: "Tested in game: the Lizard Greatsword's two handed R2 projectile does 328 at +25 with 99 in every stat on the training dummy (340 with the bonus)",
      weapon: "Lizard Greatsword",
      twoHanding: true,
      attack: "R2",
      chainWeight: 0.5,
      hits: [null, 328],
    },
    {
      name: "the Black Steel Greathammer's two handed guard counter",
      note: "Black Steel Greathammer +25, 99 in every stat, two handed guard counter on the Weeping Peninsula Erdtree Avatar (105.3 defense; 0% strike and 40% holy negation): 148 from the area attack and 964 in total. Its 58 holy scales with Faith at an overwritten 25% (AttackElementCorrectParam 51070), not the weapon's own Faith scaling.",
      weapon: "Black Steel Greathammer",
      twoHanding: true,
      attack: "Guard Counter",
      chainWeight: 0.5,
      enemy: {
        defense: 105.3,
        negation: [0, 20, -40, 20, 40],
        physicalNegation: { standard: 10, slash: 10, strike: 0, pierce: 10 },
      },
      hits: [null, 148],
      total: 964,
    },
    {
      name: "the Golem Fist's two handed charged R2",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: the Golem Fist's two handed charged R2 (punch, projectile, punch, projectile) does 1734 in total on a Standard Golem Fist and 1662 on a Blood one. These hits get two handing's Strength bonus even though it's a paired weapon, unlike its two handed R1s.",
      weapon: "Golem Fist",
      twoHanding: true,
      attack: "Charged R2",
      chainWeight: 0.5,
      total: 1734,
    },
    {
      name: "the Blood Golem Fist's two handed charged R2",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: the Golem Fist's two handed charged R2 (punch, projectile, punch, projectile) does 1734 in total on a Standard Golem Fist and 1662 on a Blood one. These hits get two handing's Strength bonus even though it's a paired weapon, unlike its two handed R1s.",
      weapon: "Blood Golem Fist",
      twoHanding: true,
      attack: "Charged R2",
      chainWeight: 0.5,
      total: 1662,
    },
    {
      name: "the Death Knight's Twin Axes' one handed R2",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: R2 844 one handed and 880 two handed, charged R2 1255 and 1298",
      weapon: "Death Knight's Twin Axes",
      attack: "R2",
      chainWeight: 0.5,
      total: 844,
    },
    {
      name: "the Death Knight's Twin Axes' two handed R2",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: R2 844 one handed and 880 two handed, charged R2 1255 and 1298",
      weapon: "Death Knight's Twin Axes",
      twoHanding: true,
      attack: "R2",
      chainWeight: 0.5,
      total: 880,
    },
    {
      name: "the Death Knight's Twin Axes' one handed charged R2",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: R2 844 one handed and 880 two handed, charged R2 1255 and 1298",
      weapon: "Death Knight's Twin Axes",
      attack: "Charged R2",
      chainWeight: 0.5,
      total: 1255,
    },
    {
      name: "the Death Knight's Twin Axes' two handed charged R2",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: R2 844 one handed and 880 two handed, charged R2 1255 and 1298",
      weapon: "Death Knight's Twin Axes",
      twoHanding: true,
      attack: "Charged R2",
      chainWeight: 0.5,
      total: 1298,
    },
    {
      name: "the Starscourge Greatsword's two handed R2",
      note: "Tested in game at +10 with 99 in every stat on the training dummy: R2 1140, charged R2 1530 (and 1580 for the second), running R2 1091, and jumping R2 1188",
      weapon: "Starscourge Greatsword",
      twoHanding: true,
      attack: "R2",
      chainWeight: 0.5,
      stepLimit: 1,
      firstHits: [1140],
    },
    {
      name: "the Starscourge Greatsword's two handed charged R2",
      note: "Tested in game at +10 with 99 in every stat on the training dummy: R2 1140, charged R2 1530 (and 1580 for the second), running R2 1091, and jumping R2 1188",
      weapon: "Starscourge Greatsword",
      twoHanding: true,
      attack: "Charged R2",
      chainWeight: 0.5,
      stepLimit: 1,
      firstHits: [1530],
    },
    {
      name: "the Starscourge Greatsword's two handed charged R2 chain",
      note: "Tested in game at +10 with 99 in every stat on the training dummy: R2 1140, charged R2 1530 (and 1580 for the second), running R2 1091, and jumping R2 1188",
      weapon: "Starscourge Greatsword",
      twoHanding: true,
      attack: "Charged R2",
      chainWeight: 0.5,
      firstHits: [1530, 1580],
    },
    {
      name: "the Starscourge Greatsword's two handed running R2",
      note: "Tested in game at +10 with 99 in every stat on the training dummy: R2 1140, charged R2 1530 (and 1580 for the second), running R2 1091, and jumping R2 1188",
      weapon: "Starscourge Greatsword",
      twoHanding: true,
      attack: "Running R2",
      chainWeight: 0.5,
      stepLimit: 1,
      firstHits: [1091],
    },
    {
      name: "the Starscourge Greatsword's two handed jumping R2",
      note: "Tested in game at +10 with 99 in every stat on the training dummy: R2 1140, charged R2 1530 (and 1580 for the second), running R2 1091, and jumping R2 1188",
      weapon: "Starscourge Greatsword",
      twoHanding: true,
      attack: "Jumping R2",
      chainWeight: 0.5,
      stepLimit: 1,
      firstHits: [1188],
    },
    {
      name: "the Dryleaf Arts' two handed R1 chain",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: 4428 for the Dryleaf Arts' whole chain, whose sixth step hits twice, and 4019 for Dane's Footwork's, whose doesn't",
      weapon: "Dryleaf Arts",
      twoHanding: true,
      attack: "R1",
      chainWeight: 0.5,
      allTotal: 4428,
    },
    {
      name: "Dane's Footwork's two handed R1 chain",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: 4428 for the Dryleaf Arts' whole chain, whose sixth step hits twice, and 4019 for Dane's Footwork's, whose doesn't",
      weapon: "Dane's Footwork",
      twoHanding: true,
      attack: "R1",
      chainWeight: 0.5,
      allTotal: 4019,
    },
    {
      name: "Lusat's Glintstone Staff's one handed bonk",
      note: "Tested in game: Lusat's Glintstone Staff +10 with 99 in every stat bonks the training dummy for 30 one handed and 34 two handed. Its melee hits use standard weapon scaling (AttackElementCorrectParam 10000), not the staff's Intelligence scaling.",
      weapon: "Lusat's Glintstone Staff",
      attack: "R2",
      chainWeight: 0.5,
      stepLimit: 1,
      firstHits: [30],
    },
    {
      name: "Lusat's Glintstone Staff's two handed bonk",
      note: "Tested in game: Lusat's Glintstone Staff +10 with 99 in every stat bonks the training dummy for 30 one handed and 34 two handed. Its melee hits use standard weapon scaling (AttackElementCorrectParam 10000), not the staff's Intelligence scaling.",
      weapon: "Lusat's Glintstone Staff",
      twoHanding: true,
      attack: "R2",
      chainWeight: 0.5,
      stepLimit: 1,
      firstHits: [34],
    },
    {
      name: "a Dagger's powerstance L1 with Holy Grease on both",
      note: "A grease on powerstance hits gets AtkParam spEffectAtkPowerCorrectRate_byPoint's rate (88% on a dagger's L1 #1 and #4, 90% on #2 and #3). Tested in game with er-logger (2026-11-25): a Dagger +25 in each hand, both with Holy Grease, 99 in every stat, on the NG+1 dummy (144.4), the L1 chain hits for 258, 329, 338 and 272 (#3's 337.x rounds down to 337, 1 under the game's)",
      weapon: "Dagger",
      attack: "Powerstance L1",
      chainWeight: 0.5,
      buffs: ["Holy Grease"],
      enemy: { defense: 144.4 },
      firstHits: [258, 329, 337, 272],
    },
    {
      name: "a Beast Claw's powerstance L1 with Lightning Grease on both",
      note: "82% on a beast claw's L1 #2. Tested in game with er-logger (2026-11-25): a Beast Claw +25 in each hand, both with Lightning Grease, 99 in every stat, on the NG+1 dummy, the L1 chain hits for 333 and 374, 273, 282 and 312, 333 and 400, and 729 (#2's 3rd hit and #3's 2nd round down to 311 and 399, 1 under the game's) Blood loss in game (er-logger, 2026-11-25): 29 a hit, #2's 17 (40% of 45 in 32-bit floats, 17.999998), then 45",
      weapon: "Beast Claw",
      attack: "Powerstance L1",
      chainWeight: 0.5,
      buffs: ["Lightning Grease"],
      enemy: { defense: 144.4 },
      steps: [[333, 374], [273, 282, 311], [333, 399], [729]],
      bleeds: [[29, 29], [17, 17, 17], [29, 29], [45]],
    },
    {
      name: "the Death Knight's Twin Axes' two handed jumping R2",
      note: "99 in every stat, on the training dummy unless noted: the Death Knight's Twin Axes +10 two handed jumping R2 does 855 (127, with two handing's Strength bonus), and Rakshasa's Great Katana +25's powerstance L1 2 1426 (92 + 92)",
      weapon: "Death Knight's Twin Axes",
      twoHanding: true,
      attack: "Jumping R2",
      total: 855,
    },
    {
      name: "Rakshasa's Great Katana's powerstance L1 2",
      note: "99 in every stat, on the training dummy unless noted: the Death Knight's Twin Axes +10 two handed jumping R2 does 855 (127, with two handing's Strength bonus), and Rakshasa's Great Katana +25's powerstance L1 2 1426 (92 + 92)",
      weapon: "Rakshasa's Great Katana",
      attack: "Powerstance L1",
      step: 1,
      total: 1426,
    },
    {
      name: "the Death Knight's Twin Axes' two handed guard counter",
      note: "The Death Knight's Twin Axes' two handed guard counter does 866 on Margit (125, with the bonus)",
      weapon: "Death Knight's Twin Axes",
      twoHanding: true,
      attack: "Guard Counter",
      enemy: MARGIT,
      total: 866,
    },
    {
      name: "Dane's Footwork's two handed guard counter",
      note: "Dane's Footwork +10's two handed guard counter does 1616 on Margit: both kicks and one AoE",
      weapon: "Dane's Footwork",
      twoHanding: true,
      attack: "Guard Counter",
      enemy: MARGIT,
      total: 1616,
    },
    {
      name: "a Firespark Perfume Bottle's powerstance jumping L1",
      note: "A Firespark Perfume Bottle +25's powerstance jumping L1 does 814: each bottle's spray, 82 + 82",
      weapon: "Firespark Perfume Bottle",
      attack: "Powerstance Jumping L1",
      total: 814,
    },
    {
      name: "the Dancing Blade of Ranah's two handed R2",
      note: "+10, 99 in every stat, on the training dummy: 699 in all. Its two handed R2 1 is the one handed one's rows (85 + 74), as in the animations, not the sheet's 87 + 76 (about 718).",
      weapon: "Dancing Blade of Ranah",
      twoHanding: true,
      attack: "R2",
      total: 699,
    },
    {
      name: "a Longsword's one handed backstab",
      note: "Tested in game: a Longsword +25 with 99 in every stat backstabs the training dummy for 1220, the same two handed (no Strength bonus), and a Cold Dagger +25 for 1879 (its critical multiplier is in the motion value, and applies to its physical and magic damage)",
      weapon: "Longsword",
      attack: "Backstab",
      chainWeight: 0.5,
      total: 1220,
    },
    {
      name: "a Longsword's two handed backstab",
      note: "Tested in game: a Longsword +25 with 99 in every stat backstabs the training dummy for 1220, the same two handed (no Strength bonus), and a Cold Dagger +25 for 1879 (its critical multiplier is in the motion value, and applies to its physical and magic damage)",
      weapon: "Longsword",
      twoHanding: true,
      attack: "Backstab",
      chainWeight: 0.5,
      total: 1220,
    },
    {
      name: "a Cold Dagger's backstab",
      note: "Tested in game: a Longsword +25 with 99 in every stat backstabs the training dummy for 1220, the same two handed (no Strength bonus), and a Cold Dagger +25 for 1879 (its critical multiplier is in the motion value, and applies to its physical and magic damage)",
      weapon: "Cold Dagger",
      attack: "Backstab",
      chainWeight: 0.5,
      total: 1879,
    },
    {
      name: "a Stone Club's two-hit backstab on the NG+1 dummy",
      note: "Two-hit backstabs (er-logger, 2026-11-25): a Stone Club +25's did 266 and 1181 on the NG+1 dummy (144.4 defense; the big hits above are capped at 90% of attack, so they don't show which). 32 weapons' backstabs matched like this, or ×1.2 when the dummy was unaware.",
      weapon: "Stone Club",
      attack: "Backstab",
      chainWeight: 0.5,
      enemy: { defense: 144.4 },
      hits: [266, 1181],
    },
    {
      name: "a Longsword's large riposte on a Putrid Avatar",
      note: "A Longsword +25 large riposte on the Dragonbarrow Putrid Avatar (122 defense, 10% pierce negation in the enemy picker) does 2199 in game",
      weapon: "Longsword",
      attack: "Large Riposte",
      chainWeight: 0.5,
      enemy: { defense: 122, physicalNegation: { standard: 10, slash: 10, strike: 0, pierce: 10 } },
      total: 2199,
    },
    {
      name: "a Longsword +0's riposte on a Sanguine Noble",
      note: "A Longsword +0 riposte on the Writheblood Ruins Sanguine Noble (111 defense, 0% pierce negation) does 596 in game",
      weapon: "Longsword",
      upgrade: 0,
      attack: "Riposte",
      chainWeight: 0.5,
      enemy: { defense: 111, physicalNegation: { slash: -10 } },
      total: 596,
    },
    {
      name: "a Longsword's riposte on a Crucible Knight",
      note: "Crucible Knights take 30% less critical damage, after defenses: a Longsword +25 riposte does 833 to the Stormhill Evergaol one in game (104 defense, 35% pierce negation), and +0 does 274 (254 before defenses), though other attacks are unaffected",
      weapon: "Longsword",
      attack: "Riposte",
      chainWeight: 0.5,
      enemy: CRUCIBLE_KNIGHT,
      total: 833,
    },
    {
      name: "a Longsword +0's riposte on a Crucible Knight",
      note: "Crucible Knights take 30% less critical damage, after defenses: a Longsword +25 riposte does 833 to the Stormhill Evergaol one in game (104 defense, 35% pierce negation), and +0 does 274 (254 before defenses), though other attacks are unaffected",
      weapon: "Longsword",
      upgrade: 0,
      attack: "Riposte",
      chainWeight: 0.5,
      enemy: CRUCIBLE_KNIGHT,
      total: 274,
    },
    {
      name: "a Longsword's R1 on a Crucible Knight",
      note: "Crucible Knights take 30% less critical damage, after defenses: a Longsword +25 riposte does 833 to the Stormhill Evergaol one in game (104 defense, 35% pierce negation), and +0 does 274 (254 before defenses), though other attacks are unaffected",
      weapon: "Longsword",
      attack: "R1",
      chainWeight: 0.5,
      enemy: CRUCIBLE_KNIGHT,
      stepLimit: 1,
      firstHits: [331],
    },
    {
      name: "a Quality Miséricorde's riposte on the Leonine Misbegotten",
      note: "The Miséricorde's Critical 140: a Quality Miséricorde +25 riposte (after Buckler Parry) does 2261 to the Boss Arena's Leonine Misbegotten (NpcParam 34600913), er-logger 2026-11-23. The Leonine Misbegotten's defenses and negation, as the enemy picker sets them",
      weapon: "Quality Miséricorde",
      attack: "Riposte",
      chainWeight: 0.5,
      enemy: {
        defense: 104,
        negation: [0, 0, 10, 10, 20],
        physicalNegation: { standard: 10, slash: 0, strike: 10, pierce: 10 },
      },
      total: 2261,
    },
    {
      name: "a Longsword's R1 on a Crucible Knight without its critical effects",
      note: "The same Longsword +25 R1 that does 331 to the Stormhill Evergaol Crucible Knight, at +20 (each hit is rounded down after the multiplier)",
      weapon: "Longsword",
      attack: "R1",
      chainWeight: 0.5,
      enemy: {
        defense: 104,
        physicalNegation: { standard: 35, slash: 35, strike: 35, pierce: 35 },
      },
      stepLimit: 1,
      firstHits: [331],
    },
    {
      name: "a Longsword's R1 at Scadutree Blessing 20",
      note: "The same Longsword +25 R1 that does 331 to the Stormhill Evergaol Crucible Knight, at +20 (each hit is rounded down after the multiplier)",
      weapon: "Longsword",
      attack: "R1",
      chainWeight: 0.5,
      enemy: {
        defense: 104,
        physicalNegation: { standard: 35, slash: 35, strike: 35, pierce: 35 },
      },
      scadutreeBlessingRate: scadutreeBlessingRates[20],
      stepLimit: 1,
      firstHits: [678],
    },
  ]);

  it("gives Rellana's Twin Blades' two handed R2s the one handed ones' damage", () => {
    for (const attack of ["R2", "Charged R2"] as const) {
      const damage = (twoHanding: boolean) =>
        hitsOf({ weapon: "Rellana's Twin Blades", attack, twoHanding, chainWeight: 0.5 });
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
        attack: getAttackData(getWeapon("Bloodfiend's Arm"), attackName, false, 0.5)!,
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
        attack: getAttackData(blood, attackName, false, 0.5)!,
      });
    const r2 = bleed("R2");
    expect(r2.attackSteps![0][1].status[AttackPowerType.BLEED]).toBeCloseTo(144, -1);
    expect(r2.attackStatus![AttackPowerType.BLEED]).toBeCloseTo(290, -1);
    const charged = bleed("Charged R2");
    expect(charged.attackSteps![0][1].status[AttackPowerType.BLEED]).toBeCloseTo(187, -1);
  });

  it("leaves out two handing's Strength bonus for hits that don't get it", () => {
    const lizard = getWeapon("Lizard Greatsword");
    const attack = getAttackData(lizard, "R2", true, 0.5)!;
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

  it("finds the best allocations with flat attack", () => {
    // Bloodfiend's Flame Art Arm: its R2 area attack's flat fire scales with Faith, while the punch
    // scales with Strength
    const weapon = getWeapon("Bloodfiend's Flame Art Arm");
    const attack = getAttackData(weapon, "R2", true, 0.5)!;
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
    const r1 = getAttackData(getWeapon("Golem Fist"), "R1", true, 0.5)!;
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
          attack: getAttackData(weapon, attack, twoHanding, 0.5)!,
        }).attackSteps!.map((step) => step.map((hit) => hit.damage));
      expect(damage(true)).toEqual(damage(false));
    }
  });

  it("has four steps in the Ornamental Straight Sword's two handed R1", () => {
    // Tested in game: the sheet lists a fifth step, but there isn't one
    const weapon = getWeapon("Ornamental Straight Sword");
    expect(getAttackData(weapon, "R1", true, 0.5)!.steps).toHaveLength(4);
    expect(getAttackData(weapon, "R1", false, 0.5)!.steps).toHaveLength(5);
  });

  it("scales staves' melee hits like regular weapons", () => {
    // Tested in game: Lusat's Glintstone Staff +10 with 99 in every stat bonks the training dummy for
    // 30 one handed and 34 two handed. Its melee hits use standard weapon scaling
    // (AttackElementCorrectParam 10000), not the staff's Intelligence scaling.
    const weapon = getWeapon("Lusat's Glintstone Staff");
    expect(getAttackData(weapon, "R1", false, 0.5)).toBeUndefined();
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
      attack: getAttackData(weapon, "R2", false, 0.5)!,
    }).breakdown;
    expect(breakdown[0].total).toBeCloseTo(102.9, 0);
    expect(breakdown[0].attributes.int).toBeUndefined();

    // The optimizer values Strength and Dexterity for them, not Intelligence
    const attack = getAttackData(weapon, "R2", false, 0.5)!;
    for (const defenses of [
      undefined,
      Object.fromEntries(
        allDamageTypes.map((damageType) => [damageType, { defense: 50, negation: 0 }]),
      ),
    ]) {
      const options: OptimizeOptions = {
        weapon,
        upgradeLevel: weapon.maxUpgradeLevel,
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
    const oneHanded = getAttackData(grafted, "R1", false, 0.5)!;
    expect(getAttackData(grafted, "R1", true, 0.5)).toEqual(oneHanded);
    expect(canTwoHand(grafted)).toBe(false);
    expect(canTwoHand(longsword)).toBe(true);
  });

  it("applies buffs to the hits they apply to", () => {
    const buffs = gameBuffs() as { name: string; effects: BuffEffect[] }[];
    // Skills come last, e.g. Golden Vow is the incantation, not the skill
    const effectsOf = (...names: string[]) =>
      names.flatMap((name) => buffs.find((buff) => buff.name === name)!.effects);
    const buildResult = (attack: Parameters<typeof getAttackData>[1], buffEffects: BuffEffect[]) =>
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
        attack: getAttackData(longsword, attack, false, 0.5),
        buffs: buffEffects,
      });
    // Unrounded (the final value rounds each hit down), so multipliers can be compared exactly
    const build = (attack: Parameters<typeof getAttackData>[1], buffEffects: BuffEffect[]) =>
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
  });

  it("applies multipliers to hits that get none of a weapon buff", () => {
    // Tested in game: the Golem Fist +25's one handed charged R2 (99 in every stat, training dummy)
    // does 351 + 613; its fist hit has byPoint, byRate, and byDmg all 0, but with Golden Vow both
    // hits get its ×1.15: 1109 in total (1056 if the fist didn't). Blue Dancer Charm gave 1127, also
    // only possible if both hits get it (at about ×1.137, a lower equip load tier).
    const golemFist = getWeapon("Golem Fist");
    const allBuffs = gameBuffs() as Buff[];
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
        attack: getAttackData(golemFist, "Charged R2", false, 0.5),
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

  it("stacks water (fire ×0.9, lightning ×1.1) and rain (×0.8, ×1.2)", () => {
    const wet = (gameBuffs() as Buff[]).filter((buff) => buff.kind === "wet");
    expect(wet.map((buff) => buff.name)).toEqual(["Water", "Rain"]);
    expect(getBuffEffects(wet, 3)).toEqual([
      { damageRates: [1, 1, 0.9, 1.1, 1], sources: ["Water"] },
      { damageRates: [1, 1, 0.8, 1.2, 1], sources: ["Rain"] },
    ]);
  });

  it("scales status buffs with the weapon's Arcane status scaling", () => {
    const buffs = gameBuffs() as Buff[];
    const effectsOf = (name: string) => buffs.find((buff) => buff.name === name)!.effects;
    // A buffable weapon that scales with Arcane
    const rippleBlade = getWeapon("Ripple Blade");
    const buffable = readGameData("buffable.json") as Record<string, number[]>;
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
        attack: getAttackData(rippleBlade, "R1", false, 0.5),
        buffs: effectsOf(name),
      }).statusBuildup;
    // Poison, blood loss, and sleep scale with the weapon's Arcane like its own status would: 63 ×
    // (1 + the status curve at 99 Arcane × its Arcane scaling), 188 (tested in game: about 187)
    const factor =
      1 +
      rippleBlade.calcCorrectGraphs[AttackPowerType.POISON][99] *
        getLevelScaling(rippleBlade, rippleBlade.maxUpgradeLevel, "arc")!;
    expect(statusOf("Poison Grease", 99)[AttackPowerType.POISON]).toBeCloseTo(63 * factor);
    expect(statusOf("Poison Grease", 10)[AttackPowerType.POISON]).toBeLessThan(63 * factor);
    // Rot and frost don't scale with Arcane
    expect(statusOf("Rot Grease", 99)[AttackPowerType.SCARLET_ROT]).toBe(63);
    expect(statusOf("Freezing Grease", 99)[AttackPowerType.FROST]).toBe(63);
  });

  it("scales weapon buff spells with the catalyst's spell scaling", () => {
    const effects = (gameBuffs() as Buff[]).find(
      (buff) => buff.kind === "spell" && buff.name === "Electrify Armament",
    )!.effects;
    const stats = { str: 99, dex: 99, int: 99, fai: 99, arc: 99 };
    const buildResult = (
      buffs: BuffEffect[],
      catalyst?: Weapon,
      {
        attributes = stats,
        maxLevels = 0,
        ...options
      }: Partial<
        Pick<WeaponRequest, "castingRequirements" | "meetRequirements" | "catalystUpgradeLevel">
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
        attack: getAttackData(longsword, "R1", false, 0.5),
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
    const blackFlameBlade = (gameBuffs() as Buff[]).find(
      (buff) => buff.name === "Black Flame Blade",
    )!;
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
      attack: getAttackData(longsword, "R1", false, 0.5),
      buffs: getBuffEffects([blackFlameBlade], 1),
      catalyst: getWeapon("Finger Seal"),
      catalystUpgradeLevel: 0,
      enemyHp: 74212,
    }).attackSteps![0][0];
    expect(Math.floor(blackFlame.damage)).toBe(535);
    expect(blackFlame.hpDamage).toEqual({ label: "Black flame", damage: 1575 });
  });

  inGameCases([
    {
      name: "a Longsword's R1 #1 without a buff",
      note: "Tested in game on a Longsword +25's one handed R1 #1 with 99 in every stat on the training dummy: 490 without a buff, 521 with Seppuku, 882 with Royal Knight's Resolve, and 629 with Shriek of Sorrow at its strongest level (below 30% HP)",
      weapon: "Longsword",
      attack: "R1",
      chainWeight: 0.5,
      buffTier: 1,
      hits: [490],
    },
    {
      name: "a Longsword's R1 #1 with Seppuku",
      note: "Tested in game on a Longsword +25's one handed R1 #1 with 99 in every stat on the training dummy: 490 without a buff, 521 with Seppuku, 882 with Royal Knight's Resolve, and 629 with Shriek of Sorrow at its strongest level (below 30% HP)",
      weapon: "Longsword",
      attack: "R1",
      chainWeight: 0.5,
      buffTier: 1,
      buffs: ["Seppuku"],
      hits: [521],
    },
    {
      name: "a Longsword's R1 #1 with Royal Knight's Resolve",
      note: "Tested in game on a Longsword +25's one handed R1 #1 with 99 in every stat on the training dummy: 490 without a buff, 521 with Seppuku, 882 with Royal Knight's Resolve, and 629 with Shriek of Sorrow at its strongest level (below 30% HP) Royal Knight's Resolve, on the first hit only: 882 in game",
      weapon: "Longsword",
      attack: "R1",
      chainWeight: 0.5,
      buffTier: 1,
      buffs: ["Royal Knight's Resolve"],
      hits: [882],
    },
    {
      name: "a Longsword's R1 #1 with Shriek of Sorrow at 29% HP",
      note: "Tested in game on a Longsword +25's one handed R1 #1 with 99 in every stat on the training dummy: 490 without a buff, 521 with Seppuku, 882 with Royal Knight's Resolve, and 629 with Shriek of Sorrow at its strongest level (below 30% HP)",
      weapon: "Longsword",
      attack: "R1",
      chainWeight: 0.5,
      buffTier: 1,
      buffs: ["Shriek of Sorrow"],
      health: 29,
      hits: [629],
    },
    {
      name: "a Longsword's R1 #1 with Shriek of Sorrow at 54% HP",
      note: "Tested in game on a Longsword +25's one handed R1 #1 with 99 in every stat on the training dummy: 490 without a buff, 521 with Seppuku, 882 with Royal Knight's Resolve, and 629 with Shriek of Sorrow at its strongest level (below 30% HP) Weaker levels at more HP: ×1.2 below 55%, ×1.15 below 85%, ×1.1 above",
      weapon: "Longsword",
      attack: "R1",
      chainWeight: 0.5,
      buffTier: 1,
      buffs: ["Shriek of Sorrow"],
      health: 54,
      hits: [604],
    },
    {
      name: "a Longsword's R1 #1 with Shriek of Sorrow at 84% HP",
      note: "Tested in game on a Longsword +25's one handed R1 #1 with 99 in every stat on the training dummy: 490 without a buff, 521 with Seppuku, 882 with Royal Knight's Resolve, and 629 with Shriek of Sorrow at its strongest level (below 30% HP) Weaker levels at more HP: ×1.2 below 55%, ×1.15 below 85%, ×1.1 above",
      weapon: "Longsword",
      attack: "R1",
      chainWeight: 0.5,
      buffTier: 1,
      buffs: ["Shriek of Sorrow"],
      health: 84,
      hits: [579],
    },
    {
      name: "a Longsword's R1 #1 with Shriek of Sorrow at 100% HP",
      note: "Tested in game on a Longsword +25's one handed R1 #1 with 99 in every stat on the training dummy: 490 without a buff, 521 with Seppuku, 882 with Royal Knight's Resolve, and 629 with Shriek of Sorrow at its strongest level (below 30% HP) Weaker levels at more HP: ×1.2 below 55%, ×1.15 below 85%, ×1.1 above",
      weapon: "Longsword",
      attack: "R1",
      chainWeight: 0.5,
      buffTier: 1,
      buffs: ["Shriek of Sorrow"],
      health: 100,
      hits: [554],
    },
    {
      name: "a Longsword's R1 #1 with the Red-Feathered Branchsword at 100% HP",
      note: "Tested in game on a Longsword +25's one handed R1 #1 with 99 in every stat on the training dummy: 490 without a buff, 521 with Seppuku, 882 with Royal Knight's Resolve, and 629 with Shriek of Sorrow at its strongest level (below 30% HP) Talismans that only apply at some HP",
      weapon: "Longsword",
      attack: "R1",
      chainWeight: 0.5,
      buffTier: 1,
      buffs: ["Red-Feathered Branchsword"],
      health: 100,
      hits: [490],
    },
    {
      name: "a Longsword's R1 #1 with the Ritual Sword Talisman at 99% HP",
      note: "Tested in game on a Longsword +25's one handed R1 #1 with 99 in every stat on the training dummy: 490 without a buff, 521 with Seppuku, 882 with Royal Knight's Resolve, and 629 with Shriek of Sorrow at its strongest level (below 30% HP) Talismans that only apply at some HP",
      weapon: "Longsword",
      attack: "R1",
      chainWeight: 0.5,
      buffTier: 1,
      buffs: ["Ritual Sword Talisman"],
      health: 99,
      hits: [490],
    },
  ]);

  it("raises damage with the HP-dependent talismans only at their HP, and lists the HP stops", () => {
    const allBuffs = gameBuffs() as Buff[];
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
          attack: getAttackData(longsword, "R1", false, 0.5),
          buffs: getBuffEffects(
            allBuffs.filter((buff) => buff.name === name),
            1,
            health,
          ),
        }).attackSteps![0][0].damage,
      );
    // Talismans that only apply at some HP
    expect(firstHit("Red-Feathered Branchsword", 19)).toBeGreaterThan(490);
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

  it("gives attacks' damage per second from their animations", () => {
    // Longsword +25, 99 in every stat, on the training dummy, each attack repeated as fast as the
    // timings allow: the one handed R1 chain takes 3.967s (0.567 + 0.6 + 0.633 + 0.533 + 1.467, and
    // a frame more a step); the two handed tapped R2s 2.3s (0.3 + 0.633 + 0.333 + 1.033, with their
    // charging window starts; 2.31s on a recording)
    const dps = (attack: Parameters<typeof getAttackData>[1], twoHanding: boolean) => {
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
        attack: getAttackData(weapon, attack, twoHanding, 0.5),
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
    // Running attacks are repeated by dashing on through them: the running R1 at its move cancel,
    // and the step start delay (the dash before the first isn't repeated)
    const running = dps("Running R1", false);
    expect(running.dps).toBeCloseTo(running.damage / (1.23 + 1 / 30), 0);
  });

  it("gives the damage per second at each level of the curve, for the chart", () => {
    // Each level's DPS is the one a build stopping at that level gets, including a buff spell cast
    // again whenever it runs out, faster with more Dex (Black Flame Blade's, from 10 to 70 Dex)
    const weapon = getWeapon("Longsword");
    const attack = {
      ...getAttackData(weapon, "R1", false, 0.5)!,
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
      attack: Parameters<typeof getAttackData>[1],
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
        attack: getAttackData(weapon, attack, twoHanding, 0.5),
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

  inGameCases([
    {
      name: "the Backhand Blade's early jumping R2",
      note: "+25, 99 in every stat, on the training dummy: 702 early in the jump (127, the main animation), 670 late (122, the sheet's)",
      weapon: "Backhand Blade",
      attack: "Jumping R2",
      hits: [702],
    },
    {
      name: "the Backhand Blade's two handed guard counter",
      note: "+25, 99 in every stat, on Margit: 1955 in all, with the animations' 80 for the last hit (the sheet's 100 would be 2098)",
      weapon: "Backhand Blade",
      twoHanding: true,
      attack: "Guard Counter",
      enemy: MARGIT,
      total: 1955,
    },
  ]);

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
      attack: getAttackData(milady, "Riposte", true, 0.5),
    });
    expect(result.attributes.str).toBe(10);
    expect(result.ineffectiveAttributes).toEqual([]);
    expect(Math.round(result.finalValue)).toBe(1293);
  });

  it("has critical hits, powerstance, and mounted attacks", () => {
    const dagger = getWeapon("Dagger");
    const motionValues = (attack: Parameters<typeof getAttackData>[1], twoHanding = false) =>
      getAttackData(dagger, attack, twoHanding, 0.5)!.steps.map((step) =>
        step.map((hit) => hit.motionValue),
      );
    // The sheet's motion values include the weapon's critical multiplier (a dagger's 130)
    expect(motionValues("Backstab")).toEqual([[382.2]]);
    expect(motionValues("Riposte", true)).toEqual([[546]]);
    expect(motionValues("Large Riposte")).toEqual([[157.3, 517.4]]);
    expect(motionValues("Mounted R1/L1")).toEqual([[110], [110], [110]]);
    // Powerstance is always one handed
    expect(canTwoHand(dagger, "Powerstance L1")).toBe(false);
    expect(motionValues("Powerstance L1", true)[0]).toEqual([80, 80, 80]);
  });

  it("multiplies damage by the Scadutree Blessing's rate", () => {
    expect(scadutreeBlessingRates[20]).toBe(2.05);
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

describe("Ashes of War", () => {
  const skillOf = (name: string, ash: string) => {
    const result = getAshAttack(getWeapon(name), ash, false);
    return "skill" in result ? result.skill : result.unavailableReason;
  };
  /** The short labels of the versions of a weapon's fixed skill (undefined for one without versions) */
  const variantsOf = (weaponName: string) =>
    getAshAttacks(getWeapon(weaponName), "Lion's Claw", false).map(({ variant }) => variant?.short);
  /** The raw damage added up and the stance added up and rounded to 0.01, of all hits */
  const totalsOf = (steps: { hit: { damage: number }; stance: number }[][]) => [
    steps.flat().reduce((sum, hit) => sum + hit.hit.damage, 0),
    Math.round(steps.flat().reduce((sum, hit) => sum + hit.stance, 0) * 100) / 100,
  ];
  /** For a case's extra: every step of the attack has its hit times (not only the hits' own) */
  const hasHitTimes = ({ attack }: { attack: AttackData }) => {
    for (const step of attack.stepTimes!) expect(step.hitTimes).toBeDefined();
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
      typeof ash === "string" ? getAshAttack(weapon, ash, twoHanding) : { attack: ash(weapon) };
    if (!("attack" in result)) throw new Error(result.unavailableReason);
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
          stanceBase: getStanceBase(offhandWeapon),
        },
      }),
    });
    return { attack: result.attack, build };
  };
  // Frames at 60 fps
  const frames = (seconds: number | undefined) =>
    seconds == null ? undefined : Math.round(seconds * 60);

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
  it("matches Royal Knight's Resolve and Determination on whole attacks in game", () => {
    // Tested in game (log 2026-11-28 20-31-55) on a Quality Messmer Soldier's Spear +25: its
    // charged R2 right after Royal Knight's Resolve (15 FP), two handed, did 1176 and 2702 (13 and 37
    // stamina, stance 12.38 and 24.47, 77 and 93-95 frames into the animation), and after
    // Determination (10 FP), one handed, 899 and 2212 (10 and 30 stamina, stance 11 and 22, 76 and
    // 95 in). Both hits take the ×1.8 or ×1.6, not just the first
    const buffList = gameBuffs() as Buff[];
    const buffed = (
      weaponName: string,
      attackName: "R1" | "Charged R2",
      buff: string,
      twoHanding: boolean,
    ) => {
      const { attack, build } = onNg1Dummy(
        weaponName,
        (weapon) => getAttackData(weapon, attackName, twoHanding, 0.5)!,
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
    const result = getAshAttack(weapon, "Flame of the Redmanes", false);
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
    const result = getAshAttack(weapon, "Beast's Roar", false);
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
      const result = getAshAttack(weapon, "Beast's Roar", twoHanding);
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
      const result = ash ? getAshAttack(weapon, ash, false) : undefined;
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
        attack: result ? result.attack : getAttackData(weapon, "R1", false, 0.5),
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

  inGameCases([
    {
      name: "Blind Spot's stamina on a Backhand Blade",
      note: "Blind Spot's stamina: 12 for its step, then 30 on its hit (its step's behavior costs 9, see build_ash_data.py's STAMINA_FITS)",
      weapon: "Backhand Blade",
      ash: "Blind Spot",
      stamina: [42],
    },
    {
      name: "Blood Blade on a Backhand Blade with Ansbach's set and the Shard of Alexander",
      note: "Adding the Shard of Alexander (×1.15 for skills): 1058, so it multiplies with the armor's ×1.14 (adding them would give about 1042). The calculator gives 1060: the game seems to round each hit down between the two (639 × 1.15 → 734, 282 × 1.15 → 324).",
      weapon: "Backhand Blade",
      ash: "Blood Blade",
      buffs: [
        "Wise Man's Mask",
        "Ansbach's Attire",
        "Ansbach's Manchettes",
        "Ansbach's Boots",
        "Shard of Alexander",
      ],
      stepLimit: 1,
      total: 1058,
    },
    {
      name: "Blood Blade on a Backhand Blade with Bloodflame Blade cast with a Finger Seal",
      note: "Adding Bloodflame Blade cast with a Finger Seal +25: Blood Blade still does 1058, since its hits get none of a weapon buff (Weapon Buff MV 0), and a two handed R1's first step does 1028 (514 each hit): its hits get 90% of the buff's 40 fire × the seal's 349 Faith scaling",
      weapon: "Backhand Blade",
      ash: "Blood Blade",
      buffs: [
        "Wise Man's Mask",
        "Ansbach's Attire",
        "Ansbach's Manchettes",
        "Ansbach's Boots",
        "Shard of Alexander",
        { name: "Bloodflame Blade", kind: "spell" },
      ],
      catalyst: { weapon: "Finger Seal" },
      stepLimit: 1,
      total: 1058,
    },
    {
      name: "a two handed R1 on a Backhand Blade with Bloodflame Blade cast with a Finger Seal",
      note: "Adding Bloodflame Blade cast with a Finger Seal +25: Blood Blade still does 1058, since its hits get none of a weapon buff (Weapon Buff MV 0), and a two handed R1's first step does 1028 (514 each hit): its hits get 90% of the buff's 40 fire × the seal's 349 Faith scaling",
      weapon: "Backhand Blade",
      twoHanding: true,
      attack: "R1",
      chainWeight: 0.5,
      buffs: [
        "Wise Man's Mask",
        "Ansbach's Attire",
        "Ansbach's Manchettes",
        "Ansbach's Boots",
        "Shard of Alexander",
        { name: "Bloodflame Blade", kind: "spell" },
      ],
      catalyst: { weapon: "Finger Seal" },
      stepLimit: 1,
      hits: [514, 514],
      extra: ({ build }) => {
        // Only the weapon buff is active on the R1: the armor and the Shard are for skills     expect(r1Build.activeBuffs).toEqual(["Bloodflame Blade"]);
        expect(build.activeBuffs).toEqual(["Bloodflame Blade"]);
      },
    },
    {
      name: "Blood Blade's fire on a Backhand Blade with Bloodflame Blade cast with a Finger Seal",
      note: "The breakdown shows the buff's attack power before defenses: 40 fire × the seal's 349 Faith scaling, on a weapon with no fire of its own",
      weapon: "Backhand Blade",
      ash: "Blood Blade",
      buffs: [
        "Wise Man's Mask",
        "Ansbach's Attire",
        "Ansbach's Manchettes",
        "Ansbach's Boots",
        "Shard of Alexander",
        { name: "Bloodflame Blade", kind: "spell" },
      ],
      catalyst: { weapon: "Finger Seal" },
      extra: ({ build }) => {
        const fireRow = build.breakdown!.find((row) => row.damageType === AttackPowerType.FIRE)!;
        expect(fireRow.buff).toBeCloseTo(139.6, 1);
        expect(fireRow.total).toBeCloseTo(139.6, 1);
      },
    },
    {
      name: "Blood Blade on a Backhand Blade with Ansbach's set, the Shard of Alexander and Blood Grease",
      note: "With Blood Grease instead: Blood Blade builds up 145 blood loss, its own 55 + 60 plus the grease's 30 on the slash (by its status motion value, though it gets none of a weapon buff's flat attack); the projectile gets none of the weapon's status",
      weapon: "Backhand Blade",
      ash: "Blood Blade",
      buffs: [
        "Wise Man's Mask",
        "Ansbach's Attire",
        "Ansbach's Manchettes",
        "Ansbach's Boots",
        "Shard of Alexander",
        "Blood Grease",
      ],
      attackStatus: { [AttackPowerType.BLEED]: 145 },
    },
  ]);

  inGameCases([
    {
      name: "Blind Spot on a Backhand Blade",
      note: "Tested in game on a Backhand Blade +25 with 99 in every stat on the training dummy: Blind Spot is one hit of 813 (its two attack rows are alternatives, one per animation), Blinkbolt 186.",
      weapon: "Backhand Blade",
      ash: "Blind Spot",
      steps: [[813]],
    },
    {
      name: "Blinkbolt on a Backhand Blade",
      note: "Tested in game on a Backhand Blade +25 with 99 in every stat on the training dummy: Blind Spot is one hit of 813 (its two attack rows are alternatives, one per animation), Blinkbolt 186.",
      weapon: "Backhand Blade",
      ash: "Blinkbolt",
      steps: [[186]],
    },
    {
      name: "Blood Blade on a Backhand Blade",
      note: "Blood Blade: the projectile does 560 and the whole skill 807. Its hits apply blood loss through their own effects: the slash 55 (with the weapon's status correction, none here) and the projectile 60. The game rounds each hit down",
      weapon: "Backhand Blade",
      ash: "Blood Blade",
      stepLimit: 1,
      hits: [null, 560],
      total: 807,
      bleeds: [[55, 60]],
    },
    {
      name: "Blood Blade on a Backhand Blade with Ansbach's set",
      note: "With Ansbach's set (Wise Man's Mask ×1.05, the other pieces ×1.03, for dynastic skills): 639 and 921, so the game multiplies the pieces' attack rates and truncates the product once to a whole percent: 1.05 × 1.03 × 1.03 × 1.03 = 1.1474, so ×1.14",
      weapon: "Backhand Blade",
      ash: "Blood Blade",
      buffs: ["Wise Man's Mask", "Ansbach's Attire", "Ansbach's Manchettes", "Ansbach's Boots"],
      hits: [null, 639],
      total: 921,
      extra: ({ build }) => {
        // The active buffs list every piece, though their bonuses are merged     expect(ansbachBuild.activeBuffs).toEqual(ansbach.map((buff) => buff.name));
        expect(build.activeBuffs).toEqual(
          (gameBuffs() as Buff[])
            .filter(
              (buff) =>
                buff.kind === "armor" &&
                [
                  "Wise Man's Mask",
                  "Ansbach's Attire",
                  "Ansbach's Manchettes",
                  "Ansbach's Boots",
                ].includes(buff.name),
            )
            .map((buff) => buff.name),
        );
      },
    },
  ]);

  ng1DummyCases([
    {
      name: "Bloody Slash on a Heavy Dagger",
      note: "On a Heavy Dagger +25 on the NG+1 dummy (log 2026-11-26 16-40-50, three casts): 1656 with 6 stance and 60 blood loss, 20 stamina, the hit 62-63 frames after L2; L2 buffered in it started the next cast 137 frames after the last press (138 here)",
      weapon: "Heavy Dagger",
      ash: "Bloody Slash",
      status: "all",
      hits: [[[1656, 6, { [AttackPowerType.BLEED]: 60 }]]],
      stamina: [20],
      hitFrames: [[62]],
      cycles: [138],
    },
    {
      name: "Carian Grandeur on a Magic Dagger",
      note: "On a Magic Dagger +25 on the NG+1 dummy (log 2026-11-26 16-43-34): Level 1 1320 with 20 stance for 30 stamina, Level 2 1890 with 30 for 40, Level 3 2400 with 45 for 60. Each hit lands at the calculated frame of its animation: Level 1's 30 (four casts), Level 2's 30 (32 from its animation's press here), Level 3's 159, 161 by wall clock (161). Tapped, Level 1's animation (666040001) started 56 frames after the press (twice), its hit 86 (57.7 and 88 here: SKILL_CHARGING_LAG). Again in log 2026-11-28 13-55-19: held 46 frames, Level 1 started 57 after the press, its hit 87; held 73 (past the charging window), it started on the release (74) and still did Level 1's 1320; held 97, Level 2's 1890 with 30 stance at its 30",
      weapon: "Magic Dagger",
      ash: { ash: "Carian Grandeur", followUp: "Level 1" },
      status: "all",
      hits: [[[1320, 20, {}]]],
      stamina: [30],
      hitFrames: [[88]],
      and: [
        {
          weapon: "Magic Dagger",
          ash: { ash: "Carian Grandeur", followUp: "Level 2" },
          status: "all",
          hits: [[[1890, 30, {}]]],
          stamina: [40],
          hitFrames: [[32]],
        },
        {
          weapon: "Magic Dagger",
          ash: { ash: "Carian Grandeur", followUp: "Level 3" },
          status: "all",
          hits: [[[2400, 45, {}]]],
          stamina: [60],
          hitFrames: [[163]],
        },
      ],
    },
    {
      name: "Carian Sovereignty on a Magic Dagger",
      note: "On a Magic Dagger +25 on the NG+1 dummy (log 2026-11-26 16-47-01): uncharged 1890 with 30 stance for 45 stamina, then its follow-up (885040020) 1890 with 30 for 35; charged 1704 with 37 and the slash wave 953 with 11 for 60, then its follow-up 2400 with 45 for 45. Charged, the hits land 174 and 178 frames after L2, the follow-up's 72 into its animation (74 from its press), and the follow-up started 203 frames after L2 (twice), the next cast 131 after it (204 and 132 here). Uncharged, the follow-up's hit lands 72-73 into its animation, and the next cast started 131 after it (132). Tapped, the uncharged animation (885040001) started 71 frames after the press (73 here: SKILL_CHARGING_LAG), its hit 106 (107; 35 into its animation, 34 here), the follow-up 132 after L2 (133). Again in log 2026-11-28 13-55-19, all the damage, stance and stamina as before: tapped or held up to 61 frames, the uncharged animation started 70-72 frames after the charged one (five casts), its hit 106-108 after L2; the follow-up 133 after L2, its hit 73 into it. Charged (twice), the hits 173-174 and 178 after L2; its follow-up (885040010) started 204-206 after L2, its hit 71 into it, and a recast buffered in it started 128-130 after it (132 here)",
      weapon: "Magic Dagger",
      ash: { ash: "Carian Sovereignty", followUp: "Uncharged chain" },
      status: "all",
      hits: [[[1890, 30, {}]], [[1890, 30, {}]]],
      stamina: [45, 35],
      hitFrames: [[107], [74]],
      cycles: [133, 132],
      and: [
        {
          weapon: "Magic Dagger",
          ash: { ash: "Carian Sovereignty", followUp: "Charged chain" },
          status: "all",
          hits: [
            [
              [1704, 37, {}],
              [953, 11, {}],
            ],
            [[2400, 45, {}]],
          ],
          stamina: [60, 45],
          hitFrames: [[174, 178], [74]],
          cycles: [204, 132],
        },
        {
          note: "Charged on a Magic Parrying Dagger +25 with the Spellblade set (×1.02 each piece for magic skills; log 2026-11-28 15-21-28): 1840 with 37 stance and the slash wave 1029 with 11, for 60 stamina, the hits 174 and 178 after L2. The pieces add up to ×1.08 (1704 × 1.08 = 1840) rather than multiplying to ×1.0824 (1844), as Ansbach's do (mergeArmorEffects)",
          weapon: "Magic Parrying Dagger",
          ash: { ash: "Carian Sovereignty", followUp: "Charged chain" },
          buffs: [
            "Spellblade's Pointed Hat",
            "Spellblade's Traveling Attire",
            "Spellblade's Gloves",
            "Spellblade's Trousers",
          ],
          step: 0,
          hits: [
            [1840, 37],
            [1029, 11],
          ],
          hitFrames: [174, 178],
          stamina: [60],
          prefix: ["stamina"],
        },
      ],
    },
    {
      name: "Carian Greatsword on a Magic Dagger",
      note: "On a Magic Dagger +25 on the NG+1 dummy (log 2026-11-26 16-57-16): uncharged 1320 with 20 stance for 30 stamina, its hit 93-96 frames after L2 (three taps; 94 here); charged 2040 with 35 for 50, its hit 171-172 frames into the animation (two casts; 173 from the press, 171 into it, here)",
      weapon: "Magic Dagger",
      ash: { ash: "Carian Greatsword", followUp: "Uncharged" },
      status: "all",
      hits: [[[1320, 20, {}]]],
      stamina: [30],
      hitFrames: [[94]],
      and: [
        {
          weapon: "Magic Dagger",
          ash: { ash: "Carian Greatsword", followUp: "Charged" },
          status: "all",
          hits: [[[2040, 35, {}]]],
          stamina: [50],
          hitFrames: [[173]],
        },
      ],
    },
    {
      name: "Flame Skewer on a Flame Art Greatsword",
      note: "On a Flame Art Greatsword +25 on the NG+1 dummy (log 2026-11-26 18-00-31): #1 1507 with 24 stance for 45 stamina, its hit 54-55 frames after L2 (four casts); its R2 follow-up 798 with 15 for 22. The follow-up started 70 frames after L2 when buffered (68 here, at #1's R2 cancel rather than its L2 cancel at 118). #2's hit lands 40-41 frames into its animation (42 from its press here: its flame's third window, HIT_TIME_FITS). An R1 (26030000) about 3 seconds after it did 923, with the skill's 95 fire weapon buff still on. On a Flame Art Godskin Stitcher +25 (log 2026-11-28 13-30-06, twice): #1 1232 with 22 stance 54-55 frames after L2 (44 stamina at 52-53), the R2 798 with 15 at 42-43 after its press (22 stamina at 38); the R2 pressed 70 after L2",
      weapon: "Flame Art Greatsword",
      ash: { ash: "Flame Skewer", followUp: " chain" },
      status: "all",
      hits: [[[1507, 24, {}]], [[798, 15, {}]]],
      stamina: [45, 22],
      hitFrames: [[54], [42]],
      cycles: [68, 90],
      and: [
        {
          weapon: "Flame Art Godskin Stitcher",
          ash: { ash: "Flame Skewer", followUp: " chain" },
          status: "all",
          hits: [[[1232, 22, {}]], [[798, 15, {}]]],
          stamina: [44, 22],
          hitFrames: [[54], [42]],
        },
      ],
    },
    {
      name: "Flame Spear on a Flame Art Greatsword",
      note: "On a Flame Art Greatsword +25 on the NG+1 dummy (log 2026-11-26 18-07-21): uncharged (tapped, two casts) the thrust 801 with 13.5 stance and the spear 633 with 6, for 34 stamina, 58 and 66 frames after L2 (57 and 65 here; 57 and 65 for the second, buffered), and the next cast 123 after the first (123); charged the thrust 1281 with 32.4 and the spear 843 with 6, for 52, 102 frames into the animation (twice) and 108-110 (100 and 108 here, 102 and 110 from the press), and the next cast 168 after it (170)",
      weapon: "Flame Art Greatsword",
      ash: { ash: "Flame Spear", followUp: "Uncharged" },
      status: "all",
      hits: [
        [
          [801, 13.5, {}],
          [633, 6, {}],
        ],
      ],
      stamina: [34],
      hitFrames: [[57, 65]],
      cycles: [123],
      and: [
        {
          weapon: "Flame Art Greatsword",
          ash: { ash: "Flame Spear", followUp: "Charged" },
          status: "all",
          hits: [
            [
              [1281, 32.4, {}],
              [843, 6, {}],
            ],
          ],
          stamina: [52],
          hitFrames: [[102, 110]],
          cycles: [170],
        },
      ],
    },
    {
      name: "Flame Spear on a Flame Art Fire Knight's Greatsword on the NG+1 dummy",
      note: "On a Flame Art Fire Knight's Greatsword +25 on the NG+1 dummy (log 2026-11-28 21-03-55, one handed): charged, the log's first action, the thrust 1230 with 32.4 stance and the spear 843 with 6, 101 and 109 frames into the animation by the clock (100 and 108 here), 19 FP at 100, and no stamina, as the game didn't count the player in combat yet (44 here: untested). L2 again 174 frames in (129 did nothing) started the tapped cast (its 170 here); its release (40201) 42 frames after that press (43 here), then the thrust 776 with 13.5 and the spear 633 with 6, 14 and 22 frames into the release (14 and 22), 56 and 64 after L2 (57 and 65), 29 stamina at 14 (29), 19 FP. Rolled out 106 frames after its L2, 64 into the release, B pressed 17 frames before (105 here)",
      weapon: "Fire Knight's Flame Art Greatsword",
      ash: { ash: "Flame Spear", followUp: "Charged" },
      hits: [
        [
          [1230, 32.4],
          [843, 6],
        ],
      ],
      hitFrames: [[102, 110]],
      stamina: [44],
      cycles: [170],
      and: [
        {
          weapon: "Fire Knight's Flame Art Greatsword",
          ash: { ash: "Flame Spear", followUp: "Uncharged" },
          hits: [
            [
              [776, 13.5],
              [633, 6],
            ],
          ],
          hitFrames: [[57, 65]],
          stamina: [29],
          rolls: [105],
        },
      ],
    },
    {
      name: "Flaming Strike on a Flame Art Black Steel Greathammer",
      note: "On a Flame Art Black Steel Greathammer +25 on the NG+1 dummy (log 2026-11-26 18-12-49, two casts): the flame 791 with 10 stance for 10 stamina, 39 frames into the animation (40 from the press here), then the R2 1929 with 21 for 12, 37 into its animation (38 here). The R2 buffered started 64 frames after L2 (62 here, at the flame's R2 cancel rather than its L2 cancel at 82); L2 buffered in the R2 started the next cast 84 after it (84 here)",
      weapon: "Flame Art Black Steel Greathammer",
      ash: { ash: "Flaming Strike", followUp: " chain" },
      status: "all",
      hits: [[[791, 10, {}]], [[1929, 21, {}]]],
      stamina: [10, 12],
      hitFrames: [[40], [38]],
      cycles: [62, 84],
    },
  ]);

  inGameCases([
    {
      name: "Blood Tax on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Blood Tax: 1320 (417 + 176 + 176 + 551)",
      weapon: "Longsword",
      ash: "Blood Tax",
      hits: [417, 176, 176, 551],
    },
    {
      name: "Bloody Slash on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Bloody Slash: one hit of 1656, with 10 stance damage and 60 blood loss (and its animation's 20 stamina)",
      weapon: "Longsword",
      ash: "Bloody Slash",
      steps: [[1656]],
      stances: [[10]],
      staminas: [[20]],
      bleeds: [[60]],
      hitProps: [[{ physicalType: "standard" }]],
    },
    {
      name: "Carian Grandeur level 1 on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Carian Grandeur: each charge level is one hit (level 1 1132 with 20 stance, level 2 1620 with 30, level 3 2058 with 45), not the uncharged hit and then the charged one",
      weapon: "Longsword",
      ash: { ash: "Carian Grandeur", followUp: "Level 1" },
      steps: [[1132]],
      stances: [[20]],
    },
    {
      name: "Carian Grandeur level 2 on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Carian Grandeur: each charge level is one hit (level 1 1132 with 20 stance, level 2 1620 with 30, level 3 2058 with 45), not the uncharged hit and then the charged one",
      weapon: "Longsword",
      ash: { ash: "Carian Grandeur", followUp: "Level 2" },
      steps: [[1620]],
      stances: [[30]],
    },
    {
      name: "Carian Grandeur level 3 on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Carian Grandeur: each charge level is one hit (level 1 1132 with 20 stance, level 2 1620 with 30, level 3 2058 with 45), not the uncharged hit and then the charged one",
      weapon: "Longsword",
      ash: { ash: "Carian Grandeur", followUp: "Level 3" },
      steps: [[2058]],
      stances: [[45]],
    },
    {
      name: "Carian Sovereignty's uncharged chain on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Carian Sovereignty is cast again as a follow-up, chosen as a chain: uncharged 1620 then 1620, charged 2282 (821 of it the projectile) then 2058",
      weapon: "Longsword",
      ash: { ash: "Carian Sovereignty", followUp: "Uncharged chain" },
      steps: [[1620], [1620]],
    },
    {
      name: "Carian Sovereignty's charged chain on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Carian Sovereignty is cast again as a follow-up, chosen as a chain: uncharged 1620 then 1620, charged 2282 (821 of it the projectile) then 2058",
      weapon: "Longsword",
      ash: { ash: "Carian Sovereignty", followUp: "Charged chain" },
      steps: [[1461, 821], [2058]],
    },
    {
      name: "Flame Skewer on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Flame Skewer is a chain: 822 (with its own 95 fire weapon buff), then the R2 for 1460 in total",
      weapon: "Longsword",
      ash: { ash: "Flame Skewer", followUp: " chain" },
      steps: [[822], [638]],
    },
    {
      name: "Flame Spear uncharged on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Flame Spear uncharged: its thrust gets its own 95 fire weapon buff too, 395, and the projectile 507 (902 in total)",
      weapon: "Longsword",
      ash: { ash: "Flame Spear", followUp: "Uncharged" },
      hits: [395, 507],
    },
    {
      name: "Flame Spear uncharged on a Longsword with the Winged Serpent Helm",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. With the Winged Serpent Helm (×1.1 for fire knight skills): 992 (434 + 558)",
      weapon: "Longsword",
      ash: { ash: "Flame Spear", followUp: "Uncharged" },
      buffs: ["Winged Serpent Helm"],
      total: 992,
    },
    {
      name: "Flame Spear charged on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Charged: 1311 (638 thrust with the buff, 673 projectile)",
      weapon: "Longsword",
      ash: { ash: "Flame Spear", followUp: "Charged" },
      hits: [638, 673],
    },
    {
      name: "Flaming Strike on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Flaming Strike is a chain: the projectile 656, then the R2 with its own 90 fire weapon buff, 1622 in total",
      weapon: "Longsword",
      ash: { ash: "Flaming Strike", followUp: " chain" },
      steps: [[656], [966]],
    },
    {
      name: "Glintblade Phalanx on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Glintblade Phalanx is a chain: 4 glintblades (203 each, 812), then the R2 848",
      weapon: "Longsword",
      ash: { ash: "Glintblade Phalanx", followUp: " chain" },
      steps: [[203, 203, 203, 203], [848]],
    },
    {
      name: "Glintstone Pebble on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Glintstone Pebble is a chain: the pebble 691, then the R2 948",
      weapon: "Longsword",
      ash: { ash: "Glintstone Pebble", followUp: " chain" },
      steps: [[691], [948]],
    },
    {
      name: "Hoarah Loux's Earthshaker on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Hoarah Loux's Earthshaker is a chain: its roar (stance only) and first slam 1075, then its second slam 1222",
      weapon: "Longsword",
      ash: { ash: "Hoarah Loux's Earthshaker", followUp: " chain" },
      steps: [[0, 0, 0, 1075], [1222]],
      hitProps: [
        [{ kind: "Initial Roar" }, { kind: "Roar Tick" }, { kind: "Roar Tick" }, {}],
        [{}],
      ],
    },
    {
      name: "Hoarfrost Stomp on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Hoarfrost Stomp: the ice spikes 154 and the shatter 489, and 180 frost, the ice spikes' 70 and the shatter's 110",
      weapon: "Longsword",
      ash: "Hoarfrost Stomp",
      hits: [154, 489],
      hitProps: [
        [{ status: { [AttackPowerType.FROST]: 70 } }, { status: { [AttackPowerType.FROST]: 110 } }],
      ],
    },
    {
      name: "Kick on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Kick: 45, its 30 flat physical times 4 for the upgrade level, without stat scaling, and 6 stance",
      weapon: "Longsword",
      ash: "Kick",
      steps: [[45]],
      stances: [[6]],
    },
    {
      name: "Lightning Ram on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Lightning Ram: one hit of 551 a ram, then its recast, which chains into itself indefinitely",
      weapon: "Longsword",
      ash: "Lightning Ram",
      steps: [[551], [551]],
    },
    {
      name: "Lightning Slash on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Lightning Slash: the stomp 96, the slash 921 with its own 85 lightning weapon buff, and the bullet 554 (1571 in total; its water AoE only hits in water)",
      weapon: "Longsword",
      ash: "Lightning Slash",
      hits: [96, 921, 554],
    },
    {
      name: "Lion's Claw on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Lion's Claw: one hit of 1273 with 30 stance",
      weapon: "Longsword",
      ash: "Lion's Claw",
      steps: [[1273]],
      stances: [[30]],
    },
    {
      name: "Poison Moth Flight on a Poison Longsword",
      note: "Poison Moth Flight on a Poison Longsword +25 (tested in game): 706 with a flat 250 poison, and on a poisoned target 4666, the extra 5% of the training dummy's 74212 HP plus 250",
      weapon: "Poison Longsword",
      ash: { ash: "Poison Moth Flight", followUp: "Unpoisoned target" },
      enemy: { defense: 123.2, hp: 74212 },
      steps: [[706]],
      hitProps: [[{ status: { [AttackPowerType.POISON]: 250 } }]],
    },
    {
      name: "Poison Moth Flight on a Poison Longsword's poisoned target",
      note: "Poison Moth Flight on a Poison Longsword +25 (tested in game): 706 with a flat 250 poison, and on a poisoned target 4666, the extra 5% of the training dummy's 74212 HP plus 250",
      weapon: "Poison Longsword",
      ash: { ash: "Poison Moth Flight", followUp: "Poisoned target" },
      enemy: { defense: 123.2, hp: 74212 },
      total: 4666,
    },
    {
      name: "Poisonous Mist on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Poisonous Mist: the weapon hit 902 with 60 poison (its own buff's), the mist burst 60, and the cloud 120 a tick, 5 times (720 in all, tested in game)",
      weapon: "Longsword",
      ash: "Poisonous Mist",
      hits: [902, 0, 0],
      hitProps: [
        [
          { status: { [AttackPowerType.POISON]: 60 } },
          { status: { [AttackPowerType.POISON]: 60 } },
          { status: { [AttackPowerType.POISON]: 120 } },
        ],
      ],
    },
    {
      name: "Impaling Thrust on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Impaling Thrust: one hit of 992 with 30 stance",
      weapon: "Longsword",
      ash: "Impaling Thrust",
      steps: [[992]],
      stances: [[30]],
    },
    {
      name: "Double Slash on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy. Double Slash is a chain too: 962 in 2 hits, then 3 more for 2342 in total, then 1 more for 3105",
      weapon: "Longsword",
      ash: { ash: "Double Slash", followUp: " chain" },
      steps: [[441, 521], [393, 405, 582], [763]],
    },
  ]);

  it("gives Carian Greatsword's charged version only its own hits", () => {
    // Carian Greatsword's charged version is the same: only its own hits, not the uncharged ones too
    const weapon = getWeapon("Longsword");
    const result = getAshAttack(weapon, withFollowUp("Carian Greatsword", "Charged"), false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const greatswordCharged = ashes.skills["Carian Greatsword"].generic!.followUps.find(
      (followUp) => followUp.label === "Charged",
    )!;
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
    expect(build.attackSteps!.flat()).toHaveLength(greatswordCharged.hits.length);
  });

  ng1DummyCases([
    {
      name: "Glintblade Phalanx on a Magic Beastman's Cleaver",
      note: "Magic Beastman's Cleaver +25 on the NG+1 dummy (log 2026-11-26 18-21-39): the 4 glintblades 235 with 5 stance each, firing in two pairs once the R2 follow-up starts, 191-194 frames into the cast's animation (193 and 195 from the press here, 191 and 193 into the animation); left alone, they fired 433 frames in. The R2 1319 with 22 stance and 21 stamina, hitting 40 frames into its animation (42 from the press here). Mashed casts came 118-120 frames apart (120 here), the R2 started 91 frames into the cast (its earliest, 92 from the press here, 90 into the animation), and the L2 again 101 into the R2 (102 here). (The chain's first step's cycle, 120 here, is the L2's, not the R2's: not asserted.)",
      weapon: "Beastman's Magic Cleaver",
      ash: { ash: "Glintblade Phalanx", followUp: " chain" },
      hits: [
        [
          [235, 5],
          [235, 5],
          [235, 5],
          [235, 5],
        ],
        [[1319, 22]],
      ],
      hitFrames: [[193, 193, 195, 195], [42]],
      earliest: [{ attack: "R2", time: 92 }],
      // (The first step's cycle is the L2's: not asserted)
      cycles: [expect.anything(), 102],
      stamina: [0, 21],
      prefix: ["earliest"],
    },
    {
      name: "Glintstone Pebble on a Cold Great Katana",
      note: "Cold Great Katana +25 on the NG+1 dummy (log 2026-11-27 17-58-00, three casts): the pebble 746 with 3 stance and 10 stamina, and the R2 follow-up 1898 with 22 stance, 50 blood loss and 127 frostbite, and 30 stamina, hitting 41 frames into its animation (42 from the press here). The R2 started 78 frames into the pebble's animation, both times (its earliest, 78 from the press here), and rolls 80 frames into the pebble's and 88 into the R2's (80 and 88 from the press here, 78 and 86 into the animations). (The pebble hit 50-52 frames into its animation, 52-54 from the press, not the calculated, approximate 50; and the chain's first step's cycle, 90 here, is the L2's, not the R2's: neither asserted.)",
      weapon: "Cold Great Katana",
      ash: { ash: "Glintstone Pebble", followUp: " chain" },
      status: [AttackPowerType.BLEED, AttackPowerType.FROST],
      hits: [[[746, 3, undefined, undefined]], [[1898, 22, 50, 127]]],
      // Only the R2's first hit's frame
      hitFrames: [expect.anything(), [42]],
      earliest: [{ attack: "R1/R2", time: 78 }],
      rolls: [80, 88],
      stamina: [10, 30],
      prefix: ["hitFrames", "earliest"],
    },
    {
      name: "Hoarah Loux's Earthshaker on a Heavy Great Katana",
      note: "Heavy Great Katana +25 on the NG+1 dummy (log 2026-11-27 18-24-28): the first slam 1321 with 20 stance, the second 1501 with 20, 25 stamina each; the second hits 76-77 frames into its animation (78 from the press here, 76 into the animation). Not asserted, as they differ (see data/in-game-tests.md): the first slam cast from idle hit 118-121 frames in (a buffered recast 124), not the calculated 123; the second started 149-154 frames into the first's animation, not 155; and the roar's 15 stance and ticks didn't show as separate hits.",
      weapon: "Heavy Great Katana",
      ash: { ash: "Hoarah Loux's Earthshaker", followUp: " chain" },
      skipNoDamage: true,
      hits: [[[1321, 20]], [[1501, 20]]],
      // Only the second slam's hit's frame
      hitFrames: [expect.anything(), [78]],
      stamina: [25, 25],
      prefix: ["hitFrames"],
    },
    {
      name: "Lightning Ram on a Lightning Uchigatana",
      note: "Lightning Uchigatana +25 on the NG+1 dummy (log 2026-11-27 18-37-18): each ram 750 with 6 stance and 18 stamina. The first hit 81 frames into its animation (82 from the press here, 80 into the animation), and its recast (40010) started 112 frames in (112 here); the recast hit 11 frames into its animation (12 from the press here, 10 into it), and chained into itself every 46 frames (46 here)",
      weapon: "Lightning Uchigatana",
      ash: "Lightning Ram",
      hits: [[[750, 6]], [[750, 6]]],
      hitFrames: [[82], [12]],
      cycles: [112, 46],
      stamina: [18, 18],
    },
    {
      name: "Lightning Slash on a Lightning Uchigatana",
      note: "Lightning Uchigatana +25 on the NG+1 dummy (log 2026-11-27 18-43-43, four casts that hit): the stomp 158 with 2 stance, the slash 1260 with 15 and 45 blood loss, and the Bolt 771 with 10; stamina 10 at the stomp, 37 frames into the animation, and 15 at the slash, 80 in. The stomp hit 38 frames into the animation and the slash 80-81 (39 and 82 from the press here, 37 and 80 into it). (The Bolt hit 108 frames in, not the calculated 98, where its window opens: see data/in-game-tests.md; not asserted.)",
      weapon: "Lightning Uchigatana",
      ash: "Lightning Slash",
      step: 0,
      status: [AttackPowerType.BLEED],
      hits: [
        [158, 2, undefined],
        [1260, 15, 45],
        [771, 10, undefined],
      ],
      // The stomp's and the slash's
      hitFrames: [39, 82],
      stamina: [25],
      prefix: ["hitFrames"],
    },
    {
      name: "Poison Moth Flight on a Quality Smithscript Dagger",
      note: "Quality Smithscript Dagger +25 on the NG+1 dummy (log 2026-11-27 19-08-03, three casts): 448 with 2.5 stance and 250 poison, and 25 stamina, hitting 74-75 frames into its animation (75 from the press here, 73 into it); on the poisoned dummy, the bonus 12992 (5% of its 254846 HP plus 250) 76 frames in (78 from the press here, 76 into it)",
      weapon: "Quality Smithscript Dagger",
      ash: { ash: "Poison Moth Flight", followUp: "Unpoisoned target" },
      step: 0,
      status: [AttackPowerType.POISON],
      hits: [[448, 2.5, 250]],
      stamina: [25],
      and: [
        {
          weapon: "Quality Smithscript Dagger",
          ash: { ash: "Poison Moth Flight", followUp: "Poisoned target" },
          finalValue: 448 + 12992,
          step: 0,
          hitFrames: [75, 78],
        },
      ],
    },
    {
      name: "Poisonous Mist on a Quality Great Katana",
      note: "Quality Great Katana +25 on the NG+1 dummy (log 2026-11-27 19-17-20): the weapon hit 1393 with 11 stance, 60 poison and 55 blood loss, and 30 stamina, 68 frames into the animation (71 from the press here, 69 into it); then the burst's 60 poison 70 frames in, and the cloud's 120 at 112 (its second tick, 42 later, set off poison)",
      weapon: "Quality Great Katana",
      ash: "Poisonous Mist",
      step: 0,
      status: [AttackPowerType.POISON, AttackPowerType.BLEED],
      hits: [
        [1393, 11, 60, 55],
        [0, 0, 60, undefined],
        [0, 0, 120, undefined],
      ],
      // The weapon's hit
      hitFrames: [71],
      stamina: [30],
      prefix: ["hitFrames"],
    },
  ]);

  inGameCases([
    {
      name: "Charge Forth on a Spear",
      note: "Tested in game on a Spear +25 with 99 in every stat on the training dummy: four hits of 122 and a final thrust of 748",
      weapon: "Spear",
      ash: "Charge Forth",
      hits: [122, 122, 122, 122, 748],
      stance: [2.5, 2.5, 2.5, 2.5, 10],
    },
    {
      name: "Charge Forth on a Spear with the Godfrey Icon",
      note: "Tested in game on a Spear +25 with 99 in every stat on the training dummy: with the Godfrey Icon (×1.15 for charged skills) only the thrust gets it, 860",
      weapon: "Spear",
      ash: "Charge Forth",
      buffs: ["Godfrey Icon"],
      hits: [122, 122, 122, 122, 860],
    },
    {
      name: "Charge Forth tapped on a Spear",
      note: "Tapped, it's its early release: one hit and a thrust with less stance (er-logger, 2026-11-26, on a Quality Gargoyle's Halberd +25: 249 with 2.5 stance, then 1396 with 7.5)",
      weapon: "Spear",
      ash: { ash: "Charge Forth", followUp: "Uncharged" },
      stance: [2.5, 7.5],
    },
  ]);

  ng1DummyCases([
    {
      name: "Charge Forth on a Quality Gargoyle's Halberd",
      note: "Quality Gargoyle's Halberd +25 on the NG+1 dummy (log 2026-11-26 17-03-22). Charged (L2 held 140): four hits of 249 with 2.5 stance 54, 67, 79 and 91 frames after L2 (56, 68, 80 and 92 here), then 1396 with 10 at 115 (116); 75 stamina, 8 a hit then 43. A charged cast buffered in it started 178 and 180 frames after the last one (180 here). Tapped (held 5): 249 with 2.5 at 66, then 1396 with 7.5 at 90 (68 and 92); 40 stamina, 8 then 32",
      weapon: "Gargoyle's Quality Halberd",
      ash: "Charge Forth",
      hits: [
        [
          [249, 2.5],
          [249, 2.5],
          [249, 2.5],
          [249, 2.5],
          [1396, 10],
        ],
      ],
      stamina: [75],
      hitFrames: [[56, 68, 80, 92, 116]],
      cycles: [180],
      and: [
        {
          weapon: "Gargoyle's Quality Halberd",
          ash: { ash: "Charge Forth", followUp: "Uncharged" },
          hits: [
            [
              [249, 2.5],
              [1396, 7.5],
            ],
          ],
          stamina: [40],
          hitFrames: [[68, 92]],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Earthshaker on a Great Mace",
      note: "Tested in game: a Great Mace +25 with 99 in every stat on the training dummy does 1484 (609 + 321 + 554), then 887 with the follow-up R2, a chain",
      weapon: "Great Mace",
      ash: { ash: "Earthshaker", followUp: " chain" },
      steps: [[609, 321, 554], [887]],
    },
    {
      name: "Eruption on a Great Mace",
      note: "Eruption: its weapon hits (552 and 674), then its lava: one hit of 136 with 5 stance, and ticks of 136 with 3 stance each",
      weapon: "Great Mace",
      ash: "Eruption",
      hits: [552, 674, 136, 136],
      stance: [17.5, 8.4, 5, 3],
      hitProps: [
        [
          expect.not.objectContaining({ tick: true }),
          expect.not.objectContaining({ tick: true }),
          expect.not.objectContaining({ tick: true }),
          { tick: true },
        ],
      ],
    },
  ]);

  it("lists a skill that's one chain by its name alone", () => {
    // A skill that's one chain is listed by its name alone
    expect(
      getAshChoices().find(({ value }) => value === withFollowUp("Earthshaker", " chain"))!.label,
    ).toBe("Earthshaker");
  });

  ng1DummyCases([
    {
      name: "Earthshaker on an Occult Giant-Crusher",
      note: "Occult Giant-Crusher +25 on the NG+1 dummy (log 2026-11-26 17-52-21, five casts): #1 1174 with 7.5 stance, 643 with 4.5 and the shockwave 534 with 30, 59-60, 93-94 and 97-98 frames after L2; 42 stamina, 32 at its first hit and 10 at about 92. R2 buffered in it started #2 118-119 frames after #1's animation (120 from the press here). #2 1646 with 10.5 stance and 45 stamina, but its hit lands 49-52 frames into its animation, not 44 (data/in-game-tests.md)",
      weapon: "Occult Giant-Crusher",
      ash: { ash: "Earthshaker", followUp: " chain" },
      hits: [
        [
          [1174, 7.5],
          [643, 4.5],
          [534, 30],
        ],
        [[1646, 10.5]],
      ],
      stamina: [42, 45],
      hitFrames: [[59, 94, 98]],
      earliest: [{ attack: "R2", time: 120 }],
      prefix: ["hitFrames", "earliest"],
    },
  ]);

  ng1DummyCases([
    {
      name: "Eruption on a Flame Art Bloodfiend's Arm",
      note: "Flame Art Bloodfiend's Arm +25 on the NG+1 dummy (log 2026-11-26 17-56-45): 1076 with 18.75 stance 69 frames after L2 (68 here), 1320 with 9 at 124, the lava's first hit 158 with 5 at 137, then ticks of 158 with 3 at 157, 219, 280, 341 and 401 (5 ticks, every 60 here: 157 to 397); 50 stamina, 30 at the first hit and 20 at the second. Mashing L2 recast it only after its animation ended, 232 frames after the first cast, not at its L2 cancel (178): fitted",
      weapon: "Bloodfiend's Flame Art Arm",
      ash: "Eruption",
      cycles: [232],
      hits: [
        [
          [1076, 18.75],
          [1320, 9],
          [158, 5],
          [158, 3],
        ],
      ],
      hitProps: [[{}, {}, {}, { tick: true, tickCount: 5 }]],
      stamina: [50],
      hitFrames: [[68, 124, 137, 157]],
      and: [
        {
          note: "Fire Black Steel Greathammer +25 on the NG+1 dummy (log 2026-11-30 18-33-24, two casts): 839 with 17.5 stance 68-69 frames after L2, 1038 with 8.4 at 124-125, the lava 171 with 5 at 137, ticks of 171 with 3 at 157, 219, 280 and 340; 53 stamina, 32 at the first hit and 21 at the second. L2 mashed every 11 frames from the press: presses 176-226 frames in didn't take, it went idle at 230 and recast 237 after the first (232 here). B mashed from 119 frames in: rolled out 175 by wall clock, 171 by the logger's count (174 here)",
          weapon: "Fire Black Steel Greathammer",
          ash: "Eruption",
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
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Giant Hunt on a Greatsword",
      note: "Tested in game: a Greatsword +25 with 99 in every stat on the training dummy does 1695 in one hit",
      weapon: "Greatsword",
      ash: "Giant Hunt",
      steps: [[1695]],
      finalValue: 1695,
    },
  ]);

  ng1DummyCases([
    {
      name: "Giant Hunt on a Flame Art Greatsword",
      note: "Flame Art Greatsword +25 on the NG+1 dummy (log 2026-11-26 18-19-26): 2405 with 36 stance 64 frames after L2; 45 stamina at the hit. L2 buffered in it started the next cast 132 frames after the first, whose hit landed 63 frames into it (62 here)",
      weapon: "Flame Art Greatsword",
      ash: "Giant Hunt",
      hits: [[[2405, 36]]],
      stamina: [45],
      hitFrames: [[64]],
      cycles: [132],
    },
  ]);

  inGameCases([
    {
      name: "Golden Land's wave on a Greatsword",
      note: "Tested in game on a Greatsword +25 with 99 in every stat: 764, 412, and 905 (the explosion), then the wave hits up to 4 times, 367 each (1468 at most). It's a chain with its R2",
      weapon: "Greatsword",
      ash: { ash: "Golden Land", followUp: " chain" },
      hits: [764, 412, 905, 367, 367, 367, 367],
      stepCount: 2,
    },
    {
      name: "Golden Land on a Sacred Large Club",
      note: "Timed in game with er-logger on a Sacred Large Club +25 (NG+1, so the dummy's defense is 144.4): its swings land 77 and 112 frames after L2 (586 and 295 damage), the explosion 145 (997, 30 stance), and the wave 290, 308 and 334 (398 each; 3 hits on two casts). It takes 35 stamina 76 frames after L2. The 4th wave hit (326 here) wasn't seen (HIT_TIME_FITS)",
      weapon: "Sacred Large Club",
      ash: { ash: "Golden Land", followUp: " chain" },
      enemy: { defense: 144.4 },
      hits: [586, 295, 997, 398, 398, 398, 398],
      stance: [7, 4.2, 30, 1, 1, 1, 1],
      roundStance: true,
    },
    {
      name: "the Great Club's fixed Golden Land",
      note: "The Great Club's fixed Golden Land, also right in game at +25 with 99 in every stat",
      weapon: "Great Club",
      ash: "Lion's Claw",
      steps: [[796, 409, 905, 367, 367, 367, 367], [1157]],
      stances: [[7.5, 4.5, 30, 1, 1, 1, 1], [7.5]],
      roundStance: true,
    },
  ]);

  it("times Golden Land's wave hits and has one version for the Great Club", () => {
    const weapon = getWeapon("Greatsword");
    const result = getAshAttack(weapon, withFollowUp("Golden Land", " chain"), false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    // Timed in game with er-logger on a Sacred Large Club +25 (NG+1, so the dummy's defense is
    // 144.4): its swings land 77 and 112 frames after L2 (586 and 295 damage), the explosion 145
    // (997, 30 stance), and the wave 290, 308 and 334 (398 each; 3 hits on two casts). It takes 35
    // stamina 76 frames after L2. The 4th wave hit (326 here) wasn't seen (HIT_TIME_FITS)
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    expect(result.attack.stepTimes![0].hitTimes!.map(frames)).toEqual([
      76, 112, 145, 290, 308, 326, 334,
    ]);
    // The Great Club's fixed Golden Land, also right in game at +25 with 99 in every stat
    const club = getWeapon("Great Club");
    expect(getAshAttacks(club, "Lion's Claw", false).map(({ variant }) => variant?.short)).toEqual([
      undefined,
    ]);
  });

  ng1DummyCases([
    {
      name: "Golden Land on a Sacred Bloodfiend's Arm",
      note: "Sacred Bloodfiend's Arm +25 on the NG+1 dummy (log 2026-11-27 18-01-24, three casts): #1 1126 with 7.5 stance 76 frames after L2, 593 with 4.5 at 112 and the explosion 1346 with 30 at 145-146 (145 here), then the wave 537 with 1 stance, 3 hits; 45 stamina, 35 at 75 and 10 at 111. #2 1710 with 7.5 stance and 35 stamina, but its hit lands 50 frames into its animation (52 by wall clock), not 44 (data/in-game-tests.md)",
      weapon: "Bloodfiend's Sacred Arm",
      ash: { ash: "Golden Land", followUp: " chain" },
      hits: [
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
      ],
      stamina: [45, 35],
      hitFrames: [[76, 112, 145]],
      prefix: ["hitFrames"],
    },
  ]);

  inGameCases([
    {
      name: "Golden Slam on a Greatsword",
      note: "Tested in game on a Greatsword +25 with 99 in every stat: one hit, 1584 close (the tush) or 1132 further away (the shockwave); the close one counts, and the shockwave is shown but not counted",
      weapon: "Greatsword",
      ash: "Golden Slam",
      hits: [1584, 1132],
      hitProps: [[{ kind: "Tush" }, { kind: "Shockwave", notCounted: true }]],
      stepCount: 1,
    },
    {
      name: "the Rotten Staff's Erdtree Slam",
      note: "So is the Rotten Staff's Erdtree Slam: tested in game at +10 with 99 in every stat, 1441 with 36 stance close (the tush), or 1169 further away (the shockwave)",
      weapon: "Rotten Staff",
      ash: "Lion's Claw",
      hits: [1441, 1169],
      hitProps: [
        [
          { stance: 36, kind: "Tush" },
          { kind: "Shockwave", notCounted: true },
        ],
      ],
      stepCount: 1,
    },
    {
      name: "the Staff of the Avatar's Erdtree Slam",
      note: "The Staff of the Avatar's is right in game too at +10 with 99 in every stat: 2175 with 36 stance. Its shockwave isn't tested in game",
      weapon: "Staff of the Avatar",
      ash: "Lion's Claw",
      hits: [2175, 1801],
      hitProps: [
        [
          { stance: 36, kind: "Tush" },
          { kind: "Shockwave", notCounted: true },
        ],
      ],
      stepCount: 1,
    },
  ]);

  it("shows Ground Slam's shockwave but doesn't count it", () => {
    const weapon = getWeapon("Greatsword");
    // Ground Slam is the same: only its tush counts, and its shockwave is shown but not counted
    // (tested in game on a Heavy Great Katana +25 with 99 in every stat: 1902 and 36 stance close,
    // or 1050 and 12 further away)
    const groundSlam = getAshAttack(weapon, "Ground Slam", false);
    if (!("attack" in groundSlam)) throw new Error(groundSlam.unavailableReason);
    expect(groundSlam.attack.steps).toMatchObject([
      [{ kind: "Tush" }, { kind: "Shockwave", notCounted: true }],
    ]);
  });

  ng1DummyCases([
    {
      name: "Golden Slam on a Sacred Bloodfiend's Arm and Ground Slam on a Heavy Great Katana",
      note: "Golden Slam on a Sacred Bloodfiend's Arm +25 on the NG+1 dummy (log 2026-11-27 18-05-38): its slam (40004) started 127 frames after L2 (128 here), costing 60 stamina then; close, the tush 2060 with 36 stance at 127 (128 here), further away the shockwave 1683 with 12 at 129 (130)",
      weapon: "Bloodfiend's Sacred Arm",
      ash: "Golden Slam",
      hits: [
        [
          [2060, 36],
          [1683, 12],
        ],
      ],
      hitProps: [[{ kind: "Tush" }, { kind: "Shockwave", notCounted: true }]],
      stamina: [60],
      hitFrames: [[128, 130]],
      and: [
        {
          note: "Ground Slam on a Heavy Great Katana +25 (log 2026-11-27 18-10-56, five casts): its slam started 107-108 frames after L2 (108 here), costing 40 stamina then; the tush 1902 with 36 stance at 108-109 (108), the shockwave 1050 with 12 at 110-111 (110)",
          weapon: "Heavy Great Katana",
          ash: "Ground Slam",
          hits: [
            [
              [1902, 36],
              [1050, 12],
            ],
          ],
          hitProps: [[{ kind: "Tush" }, { kind: "Shockwave", notCounted: true }]],
          stamina: [40],
          hitFrames: [[108, 110]],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Gravitas on a Greatsword",
      note: "Tested in game on a Greatsword +25 with 99 in every stat: 1505 in total, the weapon hit and its three rings, which stack",
      weapon: "Greatsword",
      ash: "Gravitas",
      hits: [764, 247, 247, 247],
      finalValue: 1505,
    },
  ]);

  ng1DummyCases([
    {
      name: "Gravitas on a Magic Giant-Crusher",
      note: "Magic Giant-Crusher +25 on the NG+1 dummy (log 2026-11-27 18-08-00, six casts): the swing 913 with 7.5 stance 43 frames after L2 (42 here), then the rings at 85-86 (85), stacked: 852 in one hit when all three hit (568 or 284 when fewer did), 20 stance in all; 38 stamina at 41-42",
      weapon: "Magic Giant-Crusher",
      ash: "Gravitas",
      hits: [
        [
          [913, 7.5],
          [284, 0],
          [284, 0],
          [284, 20],
        ],
      ],
      stamina: [38],
      hitFrames: [[42, 85, 85, 85]],
    },
  ]);

  inGameCases([
    {
      name: "Dryleaf Whirlwind on a Dryleaf Arts",
      note: "Tested in game: Dryleaf Arts +25 with 99 in every stat on the training dummy, 1731 damage and 28 stance",
      weapon: "Dryleaf Arts",
      ash: "Dryleaf Whirlwind",
      hits: [478, 337, 337, 579],
      stance: [8, 2, 2, 16],
      finalValue: 1731,
      attackStance: 28,
    },
    {
      name: "Dryleaf Whirlwind on a Dryleaf Arts against an enemy with a stance multiplier",
      note: "An enemy's stance damage multiplier (SpEffectParam saReceiveDamageRate, e.g. 0.2 for ancient dragons) scales its stance damage, not its damage",
      weapon: "Dryleaf Arts",
      ash: "Dryleaf Whirlwind",
      enemy: { defense: 123.2, stanceDamageRate: 0.2 },
      finalValue: 1731,
      stance: [1.6, 0.4, 0.4, 3.2],
      attackStance: 5.6,
      roundStance: true,
    },
    {
      name: "Palm Blast uncharged on a Dryleaf Arts",
      note: "Palm Blast: uncharged 954 (20 stance), charged 1996 (36 stance)",
      weapon: "Dryleaf Arts",
      ash: { ash: "Palm Blast", followUp: "Uncharged" },
      steps: [[954]],
      stances: [[20]],
    },
    {
      name: "Palm Blast charged on a Dryleaf Arts",
      note: "Palm Blast: uncharged 954 (20 stance), charged 1996 (36 stance)",
      weapon: "Dryleaf Arts",
      ash: { ash: "Palm Blast", followUp: "Charged" },
      steps: [[1996]],
      stances: [[36]],
    },
  ]);

  it("scales an enemy's stance damage per second with its stance multiplier", () => {
    const weapon = getWeapon("Dryleaf Arts");
    const result = getAshAttack(weapon, "Dryleaf Whirlwind", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const build = (stanceDamageRate?: number) =>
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
        stanceDamageRate,
      });
    const dragon = build(0.2);
    const normal = build();
    expect(normal.attackStancePerSecond).toBeGreaterThan(0);
    expect(dragon.attackStancePerSecond).toBeCloseTo(normal.attackStancePerSecond! * 0.2);
  });

  ng1DummyCases([
    {
      name: "Dryleaf Whirlwind and Palm Blast on a Quality Dryleaf Arts",
      note: "Quality Dryleaf Arts +25 on the NG+1 dummy. Dryleaf Whirlwind (log 2026-11-26 17-49-55, three casts): 636 with 8 stance 36 frames after L2, 448 with 2 at 48-49, 448 with 2 at 59-60 and 770 with 16 at 93 (36, 48, 60 and 94 here); 40 stamina, 10 a hit. L2 buffered in it started the next cast 134 and 136 frames after the last (136 here)",
      weapon: "Quality Dryleaf Arts",
      ash: "Dryleaf Whirlwind",
      hits: [
        [
          [636, 8],
          [448, 2],
          [448, 2],
          [770, 16],
        ],
      ],
      stamina: [40],
      hitFrames: [[36, 48, 60, 94]],
      cycles: [136],
      and: [
        {
          note: "Palm Blast (log 2026-11-27 18-56-16): uncharged, its release (40001) started 21 frames after L2 (21 here), 1282 with 20 stance at 54 (53), 45 stamina; a tap buffered in it started the next cast 105 frames after the last (105). Charged, 2682 with 36 stance 141 frames into its animation (140 here), 55 stamina; a charged cast buffered in it started 190 frames after the last (190)",
          weapon: "Quality Dryleaf Arts",
          ash: { ash: "Palm Blast", followUp: "Uncharged" },
          hits: [[[1282, 20]]],
          stamina: [45],
          hitFrames: [[53]],
          cycles: [105],
        },
        {
          weapon: "Quality Dryleaf Arts",
          ash: { ash: "Palm Blast", followUp: "Charged" },
          hits: [[[2682, 36]]],
          stamina: [55],
          hitFrames: [[142]],
          cycles: [190],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Cragblade on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy: 490 (7.5 stance) and 370 (5 stance)",
      weapon: "Longsword",
      ash: "Cragblade",
      hits: [490, 370],
      stance: [7.5, 5],
    },
  ]);

  ng1DummyCases([
    {
      name: "Cragblade on an Occult Giant-Crusher",
      note: "On an Occult Giant-Crusher +25 with 99 in every stat on the NG+1 dummy (log 2026-11-26 17-21-25): the slam 1174 with 11.25 stance 41 frames after L2 (40 here) and the rocks 914 with 7.5 at 129 (128 here), 25 stamina at each. L2 mashed, the next cast's animation started 172 frames after the first's (172 here); it did 1352 and 1073, with the first cast's buff",
      weapon: "Occult Giant-Crusher",
      ash: "Cragblade",
      hitFrames: [[40, 128]],
      cycles: [172],
      stamina: [50],
      hits: [
        [
          [1174, 11.25],
          [914, 7.5],
        ],
      ],
    },
  ]);

  inGameCases([
    {
      name: "Divine Beast Frost Stomp uncharged on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy, uncharged: the ice spikes 672 and the shatter 96 (768 in total), and 140 frost (70 each)",
      weapon: "Longsword",
      ash: { ash: "Divine Beast Frost Stomp", followUp: "Uncharged" },
      steps: [[672, 96]],
      attackStatus: { [AttackPowerType.FROST]: 140 },
    },
    {
      name: "Divine Beast Frost Stomp charged on a Longsword",
      note: "Charged: 954 and 181",
      weapon: "Longsword",
      ash: { ash: "Divine Beast Frost Stomp", followUp: "Charged" },
      steps: [[954, 181]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Divine Beast Frost Stomp on a Keen Clayman's Harpoon",
      note: "On a Keen Clayman's Harpoon +25 with 99 in every stat on the NG+1 dummy (logs 2026-11-26 17-24-12, 17-30-22, 17-32-33 and 17-33-54). Uncharged: the spikes 808 with 5 stance and 70 frost, the shatter 114 with 70 frost; 34 stamina. Charged: the spikes 1149 with 10 stance and 70 frost; 34 stamina. But the charged shatter did 217 both times, not 216 as here. The spikes land 53 frames after L2 point blank uncharged (53 here), later further away (59-102), 87 charged (88 here), later further away (94, 109); the shatter 57 and 54 after the uncharged spikes (110 here: HIT_TIME_FITS), 50 and 56 after the charged ones (137 here). Charged with L2 held, the recast's animation started 127 frames after the press (127 here: CANCEL_FITS)",
      weapon: "Clayman's Keen Harpoon",
      ash: { ash: "Divine Beast Frost Stomp", followUp: "Uncharged" },
      status: [AttackPowerType.FROST],
      hits: [
        [
          [808, 5, 70],
          [114, 0, 70],
        ],
      ],
      hitFrames: [[53, 110]],
      stamina: [34],
      and: [
        {
          weapon: "Clayman's Keen Harpoon",
          ash: { ash: "Divine Beast Frost Stomp", followUp: "Charged" },
          status: [AttackPowerType.FROST],
          // Only the spikes
          hits: [[[1149, 10, 70]]],
          hitFrames: [[88, 137]],
          cycles: [127],
          stamina: [34],
          prefix: ["hits"],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Ghostflame Call on a Longsword",
      note: "Tested in game point blank on a Longsword +25 with 99 in every stat on the training dummy: 794 in total, the weapon hit (205), 4 ticks (96 each, every 0.4s for 1.46s), and the explosion (205); about 95 frost (20 a tick and 20 for the explosion, less what wears off meanwhile)",
      weapon: "Longsword",
      ash: "Ghostflame Call",
      sumChains: true,
      hits: [205, 96, 205],
      finalValue: 794,
      attackStatus: { [AttackPowerType.FROST]: 100 },
    },
    {
      name: "Ghostflame Call's R1 follow-up on a Longsword",
      note: "With the R1 follow-up, not quite point blank: 1770, the R1's weapon hit (341), its wave (205), and its ground flame's 10 ticks (43 each, every 0.5s for 5s). From a distance only the wave and the flame hit: 635.",
      weapon: "Longsword",
      ash: { ash: "Ghostflame Call", followUp: "R1" },
      sumChains: true,
      step: 1,
      hits: [341, 205, 43],
      finalValue: 1770,
    },
    {
      name: "Ghostflame Call's R2 follow-up on a Longsword",
      note: "With the R2 follow-up: 1533 (its weapon hit 370 and its bullet 369)",
      weapon: "Longsword",
      ash: { ash: "Ghostflame Call", followUp: "R2" },
      sumChains: true,
      step: 1,
      hits: [370, 369],
      finalValue: 1533,
    },
    {
      name: "Ghostflame Call's R1 follow-up on a Magic Claymore on the NG+1 dummy",
      note: "Retested with er-logger (2026-11-22) on a Magic Claymore +25 with 99 in every stat on the training dummy in NG+1 (defense 144.4), every hit as calculated: the swing 238 (5.5 stance), the flare's 4 ticks 93 (no stance), its explosion 211 (4); the R1's swing 431, explosion 211 (5), ground fire 38 ten times",
      weapon: "Magic Claymore",
      ash: { ash: "Ghostflame Call", followUp: "R1" },
      sumChains: true,
      enemy: { defense: 144.4 },
      steps: [
        [238, 93, 211],
        [431, 211, 38],
      ],
      stances: [
        [5.5, 0, 4],
        [5.5, 5, 0],
      ],
    },
    {
      name: "Ghostflame Call's R2 follow-up on a Magic Claymore on the NG+1 dummy",
      note: "Retested with er-logger (2026-11-22) on a Magic Claymore +25 with 99 in every stat on the training dummy in NG+1 (defense 144.4), every hit as calculated: the swing 238 (5.5 stance), the flare's 4 ticks 93 (no stance), its explosion 211 (4); the R2's swing 470, explosion 377 (11)",
      weapon: "Magic Claymore",
      ash: { ash: "Ghostflame Call", followUp: "R2" },
      sumChains: true,
      enemy: { defense: 144.4 },
      steps: [
        [238, 93, 211],
        [470, 377],
      ],
      stances: [
        [5.5, 0, 4],
        [5.5, 11],
      ],
    },
  ]);

  it("times Ghostflame Call's follow-ups on a Magic Claymore as in game", () => {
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
      const result = getAshAttack(claymore, ash, false, 0.5, true);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return {
        hitTimes: result.attack.stepTimes!.map((step) => step.hitTimes!.map(frames)),
        cycleTimes: result.attack.cycleTimes!.map(frames),
      };
    };
    expect(claymoreBuild(withFollowUp("Ghostflame Call", "R1"))).toEqual({
      hitTimes: [
        [54, 58, 157],
        [56, 60, 91],
      ],
      cycleTimes: [88, 98],
    });
    expect(claymoreBuild(withFollowUp("Ghostflame Call", "R2"))).toMatchObject({
      hitTimes: [
        [54, 58, 157],
        [48, 52],
      ],
    });
  });

  inGameCases([
    {
      name: "Ghostflame Call's R1 follow-up on a Keen Watchdog's Greatsword with buffs",
      note: "On a Keen Watchdog's Greatsword +25 with 99 in every stat on the NG+1 dummy, before its negations were set (no negation), with the Shard of Alexander, Magic Scorpion Charm and four Rakshasa pieces (logs 2026-11-26 01-13-20 and 01-18-40): the swing 392 with 6 stance, the flare's ticks 147 with 20 frost each (every 24-25 frames), its explosion 321 with 4; the R1's swing 656 with 6, its explosion 321 with 5, its ground fire 64 with 20 frost ten times (every 30-31): 2918 for L2 and R1. The four Rakshasa pieces' ×1.02 multiply (×1.0824; adding them, ×1.08, would give 391, 147, 320; 654, 320, 64, 2913)",
      weapon: "Watchdog's Keen Greatsword",
      ash: { ash: "Ghostflame Call", followUp: "R1" },
      sumChains: true,
      enemy: { defense: 144.4 },
      buffs: [
        "Shard of Alexander",
        "Magic Scorpion Charm",
        "Rakshasa Helm",
        "Rakshasa Armor",
        "Rakshasa Gauntlets",
        "Rakshasa Greaves",
      ],
      steps: [
        [392, 147, 321],
        [656, 321, 64],
      ],
      stances: [
        [6, 0, 4],
        [6, 5, 0],
      ],
      finalValue: 2918,
    },
    {
      name: "Ghostflame Call's R2 follow-up on a Keen Watchdog's Greatsword with buffs",
      note: "The R2 (on a frostbitten dummy, ×1.2) did 853 and 689, so 711 and 574",
      weapon: "Watchdog's Keen Greatsword",
      ash: { ash: "Ghostflame Call", followUp: "R2" },
      sumChains: true,
      enemy: { defense: 144.4 },
      buffs: [
        "Shard of Alexander",
        "Magic Scorpion Charm",
        "Rakshasa Helm",
        "Rakshasa Armor",
        "Rakshasa Gauntlets",
        "Rakshasa Greaves",
      ],
      steps: [
        [392, 147, 321],
        [711, 574],
      ],
      stances: [
        [6, 0, 4],
        [6, 11],
      ],
    },
  ]);

  it("costs 15 stamina for Ghostflame Call and 10 for its follow-ups", () => {
    // 15 stamina for the skill, 10 for the R1 and the R2
    const weapon = getWeapon("Watchdog's Keen Greatsword");
    for (const followUp of ["R1", "R2"]) {
      const result = getAshAttack(
        weapon,
        withFollowUp("Ghostflame Call", followUp),
        false,
        0.5,
        true,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      expect(result.attack.stamina).toEqual([15, 10]);
    }
  });

  inGameCases([
    {
      name: "Chilling Mist's frost on a Longsword",
      note: "The weapon hit gets the skill's frost weapon buff (60, like a grease), the mist burst applies 60, and the lingering cloud 120 each tick (every 0.7s for 4s). The attack's total counts every tick of the cloud: 60 + 60 + 5 × 120",
      weapon: "Longsword",
      ash: "Chilling Mist",
      hitProps: [
        [
          { status: { [AttackPowerType.FROST]: 60 } },
          { status: { [AttackPowerType.FROST]: 60 } },
          { status: { [AttackPowerType.FROST]: 120 } },
        ],
      ],
      attackStatus: { [AttackPowerType.FROST]: 720 },
    },
    {
      name: "Chilling Mist on a Magic Giant-Crusher",
      note: "On a Magic Giant-Crusher +25 with 99 in every stat on the NG+1 dummy (logs 2026-11-26 17-14-48 and 17-19-19): the hit 1743 with 15 stance and 60 frost 69 frames after L2 (71 here), the mist's burst 60 frost at 71 (72 here), the cloud 120 frost at 113 (115 here) and 42 later (every 42 here), where the dummy was frostbitten; 38 stamina at 70-71",
      weapon: "Magic Giant-Crusher",
      ash: "Chilling Mist",
      enemy: NG1_DUMMY,
      hits: [1743, 0, 0],
      stance: [15, 0, 0],
      hitProps: [
        [
          { status: { [AttackPowerType.FROST]: 60 } },
          { status: { [AttackPowerType.FROST]: 60 } },
          { status: { [AttackPowerType.FROST]: 120 }, tickInterval: expect.closeTo(0.7, 2) },
        ],
      ],
    },
  ]);

  it("times Chilling Mist on a Magic Giant-Crusher as in game", () => {
    // On a Magic Giant-Crusher +25 with 99 in every stat on the NG+1 dummy (logs 2026-11-26 17-14-48
    // and 17-19-19): the hit 1743 with 15 stance and 60 frost 69 frames after L2 (71 here), the
    // mist's burst 60 frost at 71 (72 here), the cloud 120 frost at 113 (115 here) and 42 later
    // (every 42 here), where the dummy was frostbitten; 38 stamina at 70-71
    const weapon = getWeapon("Magic Giant-Crusher");
    const result = getAshAttack(weapon, "Chilling Mist", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    expect({
      hits: result.attack.stepTimes!.map((step) => step.hitTimes!.map(frames)),
      stamina: result.attack.stamina,
    }).toEqual({ hits: [[71, 72, 115]], stamina: [38] });
  });

  ng1DummyCases([
    {
      name: "Chilling Mist on a Magic Giant-Crusher",
      note: "On a Magic Giant-Crusher +25 with 99 in every stat on the NG+1 dummy (logs 2026-11-26 17-14-48 and 17-19-19): the hit 1743 with 15 stance and 60 frost 69 frames after L2 (71 here), the mist's burst 60 frost at 71 (72 here), the cloud 120 frost at 113 (115 here) and 42 later (every 42 here), where the dummy was frostbitten; 38 stamina at 70-71",
      weapon: "Magic Giant-Crusher",
      ash: "Chilling Mist",
      status: [AttackPowerType.FROST],
      hits: [
        [
          [1743, 15, 60],
          [0, 0, 60],
          [0, 0, 120],
        ],
      ],
      hitFrames: [[71, 72, 115]],
      stamina: [38],
    },
  ]);

  it("ticks Chilling Mist's cloud every 42 frames", () => {
    const { build } = onNg1Dummy("Magic Giant-Crusher", "Chilling Mist");
    expect(frames(build.attackSteps![0][2].tickInterval)).toBe(42);
  });

  inGameCases([
    {
      name: "Blood Blade's blood loss on a Bloody Longsword",
      note: "Blood Blade on a Bloody Longsword +25 (tested in game): the slash's own 55 and the weapon's blood loss, and the projectile's 60, both with the weapon's Arcane correction",
      weapon: "Bloody Longsword",
      ash: "Blood Blade",
      stepLimit: 1,
      hits: [null, null],
      bleeds: [[195, 86]],
    },
  ]);

  it("scales Bloody Slash's blood loss with the weapon", () => {
    // Tested in game: about 85 blood loss on a Blood Great Katana +25 with 99 in every stat, its 60
    // with the weapon's Arcane correction for blood loss (×1.435)
    const weapon = getWeapon("Blood Great Katana");
    const result = getAshAttack(weapon, "Bloody Slash", false);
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
  });

  describe("blood and blink skills on the NG+1 dummy", () => {
    const allBuffs = gameBuffs() as Buff[];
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
      const result = getAshAttack(getWeapon(weaponName), ash, false);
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

    ng1DummyCases([
      {
        name: "Blind Spot on a Cold Reverse-Bladed Sword",
        note: "On a Cold Reverse-Bladed Sword +25, one-handed (log 2026-11-26 00-22-12, three casts): 1101 with 10 stance and 105 frostbite; 12 stamina at the press, then 30 at the hit, 41 frames after L2 (40 here); L2 buffered in it started the next cast 82 frames after the last press, twice (80 here). Retested with no talismans or armor (log 2026-11-28 14-47-07, three casts): 1164 each, as calculated with its physical as pierce, and the next cast 79-80 frames after the last one started (80 here); the third's frostbite proc did 25514. The first log's 1101 was presumably another setup",
        weapon: "Cold Reverse-Bladed Sword",
        ash: "Blind Spot",
        floorDamage: true,
        status: [AttackPowerType.FROST],
        hits: [[[1164, 10, expect.closeTo(105, 0)]]],
        stamina: [42],
        hitFrames: [[40]],
        cycles: [80],
      },
      {
        name: "Blind Spot on a Keen Reverse-Bladed Sword and Smithscript Cirque",
        note: "One-handed, no talismans or armor (log 2026-11-28 14-41-37, three casts each): 941 on a Keen Reverse-Bladed Sword +25, its pierce (the weapon's second type), and 938 on a Keen Smithscript Cirque +25 (slash only), 10 stance each; 12 stamina and 9 FP at the press, then 30 stamina at the hit, 40-41 frames after L2 (40 here). L2 buffered in it started the next cast 80 frames after the last one started, every time (80 here)",
        weapon: "Keen Reverse-Bladed Sword",
        ash: "Blind Spot",
        hits: [[[expect.closeTo(941, -0.5), 10]]],
        hitFrames: [[40]],
        cycles: [80],
        stamina: [42],
        and: [
          {
            weapon: "Keen Smithscript Cirque",
            ash: "Blind Spot",
            hits: [[[expect.closeTo(938, -0.5), 10]]],
            hitFrames: [[40]],
            cycles: [80],
            stamina: [42],
          },
        ],
      },
    ]);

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

  inGameCases([
    {
      name: "Rolling Sparks on a Firespark Perfume Bottle",
      note: "Tested in game on a Firespark Perfume Bottle +25 with 99 in every stat: 461 to 886, a spark 9 and the explosion 407, so 6 sparks and 1 explosion at least (2 explosions and 8 sparks at most). Its explosion lands 103 frames after L2; used again (L2 held from its skill input window), the next explosions land 103 and 110 later (287, 390, 500), so it's used again every 110 (its quick L2 cancel) and later casts' explosions land 96 after their press. Its animation starts moving 2 frames after L2 (STEP_START_DELAY) and takes stamina 34 after it, at its WeaponArtFPConsumption event (330, 32 frames in, when it fires its sparks), which takes stamina for skills without FP",
      weapon: "Firespark Perfume Bottle",
      ash: "Rolling Sparks",
      hits: [9, 9, 9, 9, 9, 9, 407],
      total: 461,
      attackNote: /single explosion/,
    },
  ]);

  it("times Rolling Sparks as in game", () => {
    // Tested in game on a Firespark Perfume Bottle +25 with 99 in every stat: 461 to 886, a spark 9
    // and the explosion 407, so 6 sparks and 1 explosion at least (2 explosions and 8 sparks at most).
    // Its explosion lands 103 frames after L2; used again (L2 held from its skill input window), the
    // next explosions land 103 and 110 later (287, 390, 500), so it's used again every 110 (its quick
    // L2 cancel) and later casts' explosions land 96 after their press. Its animation starts moving 2
    // frames after L2 (STEP_START_DELAY) and takes stamina 34 after it, at its WeaponArtFPConsumption
    // event (330, 32 frames in, when it fires its sparks), which takes stamina for skills without FP
    const weapon = getWeapon("Firespark Perfume Bottle");
    const result = getAshAttack(weapon, "Rolling Sparks", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (time: number) => Math.round(time * 60);
    expect(result.attack.stepTimes![0].hitTimes!.map((time) => frames(time!)).at(-1)).toBe(103);
    expect(result.attack.cycleTimes!.map(frames)).toEqual([110]);
  });

  inGameCases([
    {
      name: "Rolling Sparks on a Chilling Perfume Bottle",
      note: "On a Chilling Perfume Bottle +25 with 99 in every stat on the NG+1 dummy (log 2026-11-27 19-54-19, three casts): sparks 8 with 5 frost each (5 to 8 of them a cast), the explosion 409 with 3.2 stance and 54 frost (twice in two casts), 96-112 frames after L2 (103 here); 10 stamina 33-34 frames after L2 and 10 more 52 later (20 here) Buildup rounded down, as the game shows it",
      weapon: "Chilling Perfume Bottle",
      ash: "Rolling Sparks",
      enemy: NG1_DUMMY,
      hits: [8, 8, 8, 8, 8, 8, 409],
      stance: [0, 0, 0, 0, 0, 0, 3.2],
      statuses: { [AttackPowerType.FROST]: [[5, 5, 5, 5, 5, 5, 54]] },
    },
  ]);

  it("times Rolling Sparks on a Chilling Perfume Bottle as in game", () => {
    // On a Chilling Perfume Bottle +25 with 99 in every stat on the NG+1 dummy (log 2026-11-27
    // 19-54-19, three casts): sparks 8 with 5 frost each (5 to 8 of them a cast), the explosion 409
    // with 3.2 stance and 54 frost (twice in two casts), 96-112 frames after L2 (103 here); 10
    // stamina 33-34 frames after L2 and 10 more 52 later (20 here)
    const weapon = getWeapon("Chilling Perfume Bottle");
    const result = getAshAttack(weapon, "Rolling Sparks", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    expect(frames(result.attack.stepTimes![0].hitTimes!.at(-1))).toBe(103);
    expect(result.attack.stamina).toEqual([20]);
  });

  inGameCases([
    {
      name: "Repeating Thrust on a Bloody Longsword",
      note: "Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: 534, 266, 266, and 640, with 10, 2, 2, and 5 stance and 118, 59, 59, and 118 blood loss. Also as calculated on the NG+1 dummy (log 2026-11-27 19-40-18): a Keen Uchigatana +25's 669, 332, 332 and 807 at 40, 64, 74 and 96 frames into its animation, and a Keen Great Katana +25's (609040200) 858, 428, 428 and 1026 at 51, 75, 85 and 107, both 33 stamina (7, 7, 7, 12)",
      weapon: "Bloody Longsword",
      ash: "Repeating Thrust",
      stepLimit: 1,
      hits: [534, 266, 266, 640],
      stance: [10, 2, 2, 5],
      bleeds: [[117, 58, 58, 117]],
    },
  ]);

  inGameCases([
    {
      name: "Overhead Stance's R1 on a Great Katana",
      note: "Tested in game on a Great Katana +25 with 99 in every stat on the training dummy: the R1 1008, and the R2 566, 645, and 692",
      weapon: "Great Katana",
      ash: { ash: "Overhead Stance", followUp: "R1" },
      hits: [1008],
    },
    {
      name: "Overhead Stance's R2 on a Great Katana",
      note: "Tested in game on a Great Katana +25 with 99 in every stat on the training dummy: the R1 1008, and the R2 566, 645, and 692",
      weapon: "Great Katana",
      ash: { ash: "Overhead Stance", followUp: "R2" },
      hits: [566, 645, 692],
    },
    {
      name: "Piercing Fang on a Great Katana",
      note: "Piercing Fang: one hit of 1454 (33 stance)",
      weapon: "Great Katana",
      ash: "Piercing Fang",
      steps: [[1454]],
      stances: [[33]],
    },
  ]);

  inGameCases([
    {
      name: "Overhead Stance's R1 on a Keen Great Katana",
      note: "On a Keen Great Katana +25 with 99 in every stat on the NG+1 dummy (logs 2026-11-27 18-51-18 and 18-54-00): the stance R1 1136 with 11 stance and 55 blood loss 25-27 frames after the R1 (26 here), 20 stamina; back in the stance 82 and 84 frames after it (84 here). The R2 619, 708 and 761 with 5.5, 5.5 and 11 stance and 38, 41 and 46 blood loss, 20 stamina at its first hit (60 in all); back in the stance 145-146 frames after it (146 here). Its hits land 36, 60 and 100-101 frames into its animation, where the second is 56 here (see data/in-game-tests.md); the first and last 34 and 100 here. Piercing Fang (log 2026-11-27 19-03-32): 1937 with 33 stance and 55 blood loss 64 frames after L2 (64 here), 30 stamina; a buffered L2 started the next cast's animation 118 frames after the first's (120 here)",
      weapon: "Keen Great Katana",
      ash: { ash: "Overhead Stance", followUp: "R1" },
      enemy: NG1_DUMMY,
      steps: [[1136]],
      stances: [[11]],
      bleeds: [[55]],
    },
    {
      name: "Overhead Stance's R2 on a Keen Great Katana",
      note: "On a Keen Great Katana +25 with 99 in every stat on the NG+1 dummy (logs 2026-11-27 18-51-18 and 18-54-00): the stance R1 1136 with 11 stance and 55 blood loss 25-27 frames after the R1 (26 here), 20 stamina; back in the stance 82 and 84 frames after it (84 here). The R2 619, 708 and 761 with 5.5, 5.5 and 11 stance and 38, 41 and 46 blood loss, 20 stamina at its first hit (60 in all); back in the stance 145-146 frames after it (146 here). Its hits land 36, 60 and 100-101 frames into its animation, where the second is 56 here (see data/in-game-tests.md); the first and last 34 and 100 here. Piercing Fang (log 2026-11-27 19-03-32): 1937 with 33 stance and 55 blood loss 64 frames after L2 (64 here), 30 stamina; a buffered L2 started the next cast's animation 118 frames after the first's (120 here)",
      weapon: "Keen Great Katana",
      ash: { ash: "Overhead Stance", followUp: "R2" },
      enemy: NG1_DUMMY,
      steps: [[619, 708, 761]],
      stances: [[5.5, 5.5, 11]],
      bleeds: [[38, 41, 46]],
    },
    {
      name: "Piercing Fang on a Keen Great Katana",
      note: "On a Keen Great Katana +25 with 99 in every stat on the NG+1 dummy (logs 2026-11-27 18-51-18 and 18-54-00): the stance R1 1136 with 11 stance and 55 blood loss 25-27 frames after the R1 (26 here), 20 stamina; back in the stance 82 and 84 frames after it (84 here). The R2 619, 708 and 761 with 5.5, 5.5 and 11 stance and 38, 41 and 46 blood loss, 20 stamina at its first hit (60 in all); back in the stance 145-146 frames after it (146 here). Its hits land 36, 60 and 100-101 frames into its animation, where the second is 56 here (see data/in-game-tests.md); the first and last 34 and 100 here. Piercing Fang (log 2026-11-27 19-03-32): 1937 with 33 stance and 55 blood loss 64 frames after L2 (64 here), 30 stamina; a buffered L2 started the next cast's animation 118 frames after the first's (120 here)",
      weapon: "Keen Great Katana",
      ash: "Piercing Fang",
      enemy: NG1_DUMMY,
      steps: [[1937]],
      stances: [[33]],
      bleeds: [[55]],
    },
  ]);

  it("times Overhead Stance and Piercing Fang on a Keen Great Katana as in game", () => {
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
    const timing = (ash: string) => {
      const result = getAshAttack(weapon, ash, false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return {
        hits: result.attack.stepTimes!.map((step) => step.hitTimes!.map(frames)),
        cycles: result.attack.cycleTimes!.map(frames),
        stamina: result.attack.stamina,
      };
    };
    expect(timing(withFollowUp("Overhead Stance", "R1"))).toEqual({
      hits: [[26]],
      cycles: [84],
      stamina: [20],
    });
    const r2 = timing(withFollowUp("Overhead Stance", "R2"));
    expect(r2).toEqual({
      hits: [r2.hits[0]],
      cycles: [146],
      stamina: [60],
    });
    expect([r2.hits[0][0], r2.hits[0][2]]).toEqual([36, 102]);
    expect(timing("Piercing Fang")).toEqual({
      hits: [[64]],
      cycles: [120],
      stamina: [30],
    });
  });

  inGameCases([
    {
      name: "Ice Spear on a Spear",
      note: "Tested in game on a Spear +25 with 99 in every stat on the training dummy: the startup spin 361 (10 stance), and the bullet 1219 (25 stance) with 160 frost",
      weapon: "Spear",
      ash: "Ice Spear",
      stepLimit: 1,
      hits: [361, 1219],
      stance: [10, 25],
      statuses: { [AttackPowerType.FROST]: [[undefined, 160]] },
    },
    {
      name: "Phantom Slash on a Spear",
      note: "Phantom Slash is a chain: 905 (the phantom) and 671, then 931 and 701",
      weapon: "Spear",
      ash: { ash: "Phantom Slash", followUp: " chain" },
      steps: [
        [905, 671],
        [931, 701],
      ],
    },
    {
      name: "Loretta's Slash on a Spear",
      note: "Loretta's Slash: 196 (12.5 stance) and 637 (10 stance)",
      weapon: "Spear",
      ash: "Loretta's Slash",
      hits: [196, 637],
      stance: [12.5, 10],
    },
    {
      name: "Loretta's War Sickle's Loretta's Slash",
      note: "Loretta's War Sickle's own, also right in game at +25 with 99 in every stat: 572 and 1411",
      weapon: "Loretta's War Sickle",
      ash: "Lion's Claw",
      steps: [[572, 1411]],
      stances: [[12.5, 10]],
      roundStance: true,
    },
  ]);

  ng1DummyCases([
    {
      name: "Ice Spear on a Cold Clayman's Harpoon",
      note: "On a Cold Clayman's Harpoon +25 on the NG+1 dummy (log 2026-11-27 18-32-53): the startup spin 401 with 10 stance and 105 frost 32 frames after L2, the spear 1377 with 25 stance and 160 frost at 76; stamina 5 at the spin, then 11 at the spear. A second cast's spin missed and its spear hit at 90, then the dummy's frostbite (25514)",
      weapon: "Clayman's Cold Harpoon",
      ash: "Ice Spear",
      status: [AttackPowerType.FROST],
      hits: [
        [
          [401, 10, 105],
          [1377, 25, 160],
        ],
      ],
      hitFrames: [[32, 76]],
      stamina: [16],
    },
    {
      name: "Loretta's Slash on a Magic Clayman's Harpoon",
      note: "On a Magic Clayman's Harpoon +25 on the NG+1 dummy (log 2026-11-27 18-49-27, two casts): 358 with 12.5 stance 46 and 45 frames after L2 (44 here), and 1046 with 10 stance at 99 and 98 (98 here); stamina 17 at the first, then 22 at the second. L2 mashed in it started the next cast 164 frames after the first press (162 here)",
      weapon: "Clayman's Magic Harpoon",
      ash: "Loretta's Slash",
      hits: [
        [
          [358, 12.5],
          [1046, 10],
        ],
      ],
      hitFrames: [[44, 98]],
      cycles: [162],
      stamina: [39],
    },
    {
      name: "Phantom Slash on a Quality Guardian's Swordspear",
      note: "On a Quality Guardian's Swordspear +25 on the NG+1 dummy (log 2026-11-27 18-58-14, five casts with L2 mashed): #1 976 with 8 stance (the phantom) and 917 with 7.5, #2 1005 with 8 and 955 with 7.75; stamina 5 at the start and 10 at the slash, each step. #1's phantom 69-70 frames after L2 (68 here) and its slash 108 (106 here; the first cast's frames lagged); #2's phantom 56-57 frames into its animation (57 here). #2's slash landed 89 frames in, not the calculated 86 (in data/in-game-tests.md). #2 started 128 frames after #1's press (126 here), and #1 again 145-146 after #2's (146 here)",
      weapon: "Guardian's Quality Swordspear",
      ash: { ash: "Phantom Slash", followUp: " chain" },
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
      // Both of the first step's hits, and the second step's first
      hitFrames: [[68, 106], [59]],
      cycles: [126, 146],
      stamina: [15, 15],
      prefix: ["hitFrames"],
    },
  ]);

  inGameCases([
    {
      name: "Piercing Throw on a Blood Smithscript Dagger",
      note: "Tested in game on a Blood Smithscript Dagger +25 with 99 in every stat on the training dummy: one hit of 571, 3 stance, and 50 blood loss",
      weapon: "Blood Smithscript Dagger",
      ash: "Piercing Throw",
      steps: [[571]],
      stances: [[3]],
      bleeds: [[50]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Piercing Throw on a Keen Smithscript Dagger",
      note: "On a Keen Smithscript Dagger +25 on the NG+1 dummy (log 2026-11-27 19-05-44, three casts with L2 mashed or held): 770 with 3 stance, 1-3 frames after the window opening 72 frames into the animation (74 after L2 here, approximate as the dagger flies); 20 stamina at 72. Each recast's animation started 98 frames after the last's (98 here)",
      weapon: "Keen Smithscript Dagger",
      ash: "Piercing Throw",
      hits: [[[770, 3]]],
      hitFrames: [[74]],
      cycles: [98],
      stamina: [20],
    },
  ]);

  inGameCases([
    {
      name: "Prayerful Strike on Great Stars",
      note: "Tested in game on Great Stars (fully upgraded) with 99 in every stat on the training dummy: one hit of 1600, 42 stance, and 55 blood loss. Also as calculated on a Sacred Mace +25 on the NG+1 dummy (log 2026-11-27 19-31-24): 1945 and 39 stance, 100-101 frames into its animation, 42 stamina",
      weapon: "Great Stars",
      ash: "Prayerful Strike",
      steps: [[1600]],
      stances: [[42]],
      bleeds: [[55]],
    },
  ]);

  inGameCases([
    {
      name: "Raging Beast on a Beast Claw",
      note: "Raging Beast is a chain: the leap, then its R2 (two hits). Tested in game on the Beast Claw (fully upgraded) with 99 in every stat on the training dummy: 679, then 299 and 759. Also as calculated on a Keen Beast Claw +25 on the NG+1 dummy (log 2026-11-27 19-38-00): 745 (6 stance, 45 bleed) 54-56 frames into the leap, then 325 and 838 at 46-47 and 72-75, 15 then 30 (10, 20) stamina, and the R2 after it 590 at 40-43, 19 stamina",
      weapon: "Beast Claw",
      ash: { ash: "Raging Beast", followUp: " chain" },
      steps: [[679], [299, 759]],
    },
  ]);

  inGameCases([
    {
      name: "Prelate's Charge on Great Stars",
      note: "Tested in game on Great Stars (fully upgraded) with 99 in every stat on the training dummy, one press: 937 before the final attack, 1507 after it, and 2299 once the fire runs out (5 ticks of 198)",
      weapon: "Great Stars",
      ash: "Prelate's Charge",
      hits: [727, 4, 4, 4, 198, 570],
      finalValue: 2299,
    },
  ]);

  ng1DummyCases([
    {
      name: "Prelate's Charge on a Flame Art Great Mace",
      note: "On a Flame Art Great Mace +25 on the NG+1 dummy, tapped (log 2026-11-27 19-34-36, L2 held 7 frames): the initial attack 1055 with 7 stance 74 frames after L2, charge ticks of 5 (0.35 stance) from 96, the ground fire 248 (1 stance) five times about 60 frames apart, and the final attack 864 with 7 stance; stamina 31, 4, 4, 4, then 31 at the final attack. The finish (40004) started 106 frames after L2, when the start ends, and the same held 86 frames (log 2026-11-28 13-49-05: 107 by wall clock): its charge hits 107 and ~119, the ground fire first ~122, the final attack ~143 both times (106, 118, 122, 142 here)",
      weapon: "Flame Art Great Mace",
      ash: "Prelate's Charge",
      hits: [
        [
          [1055, 7],
          [5, 0.35],
          [5, 0.35],
          [5, 0.35],
          [248, 1],
          [864, 7],
        ],
      ],
      finalValue: 1055 + 3 * 5 + 5 * 248 + 864,
      hitFrames: [[74, 96, 106, 118, 122, 142]],
      stamina: [74],
    },
  ]);

  inGameCases([
    {
      name: "Carian Retaliation on a Beast Crest Heater Shield",
      note: "Tested in game: a Beast Crest Heater Shield +25 with 99 in every stat on the training dummy fires 3 swords of 185 each, 555 in total (the swords' 270 magic doesn't scale), and 9 stance",
      weapon: "Beast Crest Heater Shield",
      ash: "Carian Retaliation",
      steps: [[185, 185, 185]],
      stances: [[3, 3, 3]],
    },
  ]);

  it("times Carian Retaliation as in game", () => {
    const weapon = getWeapon("Beast Crest Heater Shield");
    const result = getAshAttack(weapon, "Carian Retaliation", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    // A one-off: each use needs an enemy's attack to parry, so its values per second last until anything can follow it, its R1/R2 cancel 48 frames from the press. A successful parry keeps the animation's cancels: rolled out 50-52 frames into it after two parries and a miss (er-logger 2026-11-27 20-41-54; roll cancel 50 here)
    expect(result.attack.cycleTimes![0]).toBeCloseTo(48 / 60, 2);
    expect(result.attack.stepTimes![0].roll).toBeCloseTo(52 / 60, 2);
  });

  inGameCases([
    {
      name: "Savage Lion's Claw on Great Stars",
      note: "Savage Lion's Claw is a chain: the spin, then its follow-up (two hits). Tested in game on Great Stars +25 with 99 in every stat on the training dummy: 1328, then 413 and 1055. Also on a Heavy Uchigatana +25, one-handed, on the NG+1 dummy (144.4, slash ×1.1; er-logger 2026-11-27 20-22-29): 1179 with 12.5 stance, then 331 and 922 with 10 and 20 stance, 45 blood loss each, in the windows opening at animation frames 90, then 32 and 68; stamina 37 at 90, then 20 at 32 and 30 at 68 (50), and the follow-up 10 FP",
      weapon: "Great Stars",
      ash: { ash: "Savage Lion's Claw", followUp: " chain" },
      steps: [[1328], [413, 1055]],
    },
    {
      name: "Savage Lion's Claw on a Heavy Uchigatana",
      note: "Savage Lion's Claw is a chain: the spin, then its follow-up (two hits). Tested in game on Great Stars +25 with 99 in every stat on the training dummy: 1328, then 413 and 1055. Also on a Heavy Uchigatana +25, one-handed, on the NG+1 dummy (144.4, slash ×1.1; er-logger 2026-11-27 20-22-29): 1179 with 12.5 stance, then 331 and 922 with 10 and 20 stance, 45 blood loss each, in the windows opening at animation frames 90, then 32 and 68; stamina 37 at 90, then 20 at 32 and 30 at 68 (50), and the follow-up 10 FP",
      weapon: "Heavy Uchigatana",
      ash: { ash: "Savage Lion's Claw", followUp: " chain" },
      enemy: { defense: 144.4, physicalNegation: { slash: -10 } },
      steps: [[1179], [331, 922]],
      stances: [[12.5], [10, 20]],
      bleeds: [[45], [45, 45]],
    },
  ]);

  it("times Savage Lion's Claw as in game", () => {
    // Savage Lion's Claw is a chain: the spin, then its follow-up (two hits). Tested in game on Great Stars +25 with 99 in every stat on the training dummy: 1328, then 413 and 1055. Also on a Heavy Uchigatana +25, one-handed, on the NG+1 dummy (144.4, slash ×1.1; er-logger 2026-11-27 20-22-29): 1179 with 12.5 stance, then 331 and 922 with 10 and 20 stance, 45 blood loss each, in the windows opening at animation frames 90, then 32 and 68; stamina 37 at 90, then 20 at 32 and 30 at 68 (50), and the follow-up 10 FP
    const result = getAshAttack(
      getWeapon("Heavy Uchigatana"),
      withFollowUp("Savage Lion's Claw", " chain"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(
      result.attack.stepTimes!.map((step) => step.hitTimes!.map((time) => Math.round(time! * 60))),
    ).toEqual([[92], [34, 70]]);
    expect(result.attack.stamina).toEqual([37, 50]);
  });

  ng1DummyCases([
    {
      name: "Lion's Claw on a Heavy Great Katana",
      note: "On a Heavy Great Katana +25 on the NG+1 dummy (log 2026-11-27 18-47-21, two casts): 1700 with 33 stance and 55 blood loss 87 frames after L2 (87 here), 45 stamina at its window (84.6). L2 mashed in it started the next cast 144 frames after the first press (145 here)",
      weapon: "Heavy Great Katana",
      ash: "Lion's Claw",
      status: [AttackPowerType.BLEED],
      hits: [[[1700, 33, expect.closeTo(55, 0)]]],
      hitFrames: [[87]],
      cycles: [145],
      stamina: [45],
    },
  ]);

  inGameCases([
    {
      name: "Scattershot Throw on a Blood Smithscript Dagger",
      note: "4 daggers a throw, 960; it can be chain thrown, but one throw is counted. Tested in game on a Blood Smithscript Dagger +25 with 99 in every stat on the training dummy: 240 each, with 2.4 stance and 35 blood loss. Also on a Keen Smithscript Dagger +25, one-handed, on the NG+1 dummy (144.4; er-logger 2026-11-27 20-26-28, 4 throws): 324 each with 2.4 stance, all 4 hitting 1-3 frames after the window opening at animation frame 48 (52 for the chain throw, 40010), 49-53 frames after L2 (50 here); 32 stamina; the chain throw's animation started 68 frames after the first's (68 here). The dummy took pierce ×1.3 by then (its negations were set in the mod on 2026-11-26). Its chain throw is 40010, then 40000 again (er-logger 2026-11-29 14-16-16, the Claws of Night): a chain of the two, the same daggers each",
      weapon: "Blood Smithscript Dagger",
      ash: "Scattershot Throw",
      steps: [
        [240, 240, 240, 240],
        [240, 240, 240, 240],
      ],
      stances: [
        [2.4, 2.4, 2.4, 2.4],
        [2.4, 2.4, 2.4, 2.4],
      ],
      bleeds: [
        [35, 35, 35, 35],
        [35, 35, 35, 35],
      ],
    },
    {
      name: "Scattershot Throw on a Keen Smithscript Dagger",
      note: "4 daggers a throw, 960; it can be chain thrown, but one throw is counted. Tested in game on a Blood Smithscript Dagger +25 with 99 in every stat on the training dummy: 240 each, with 2.4 stance and 35 blood loss. Also on a Keen Smithscript Dagger +25, one-handed, on the NG+1 dummy (144.4; er-logger 2026-11-27 20-26-28, 4 throws): 324 each with 2.4 stance, all 4 hitting 1-3 frames after the window opening at animation frame 48 (52 for the chain throw, 40010), 49-53 frames after L2 (50 here); 32 stamina; the chain throw's animation started 68 frames after the first's (68 here). The dummy took pierce ×1.3 by then (its negations were set in the mod on 2026-11-26). Its chain throw is 40010, then 40000 again (er-logger 2026-11-29 14-16-16, the Claws of Night): a chain of the two, the same daggers each",
      weapon: "Keen Smithscript Dagger",
      ash: "Scattershot Throw",
      enemy: { defense: 144.4, physicalNegation: { pierce: -30 } },
      steps: [
        [324, 324, 324, 324],
        [324, 324, 324, 324],
      ],
      stances: [
        [2.4, 2.4, 2.4, 2.4],
        [2.4, 2.4, 2.4, 2.4],
      ],
    },
  ]);

  it("lists and times Scattershot Throw as in game", () => {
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
      getAshChoices()
        .filter(({ value }) => value.startsWith("Scattershot Throw"))
        .map(({ value }) => value),
    ).toEqual([withFollowUp("Scattershot Throw", " chain")]);
    const result = getAshAttack(getWeapon("Keen Smithscript Dagger"), "Scattershot Throw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.stamina).toEqual([32, 32]);
    const [step, chained] = result.attack.stepTimes!;
    expect(step.hitTimes!.map((time) => Math.round(time! * 60))).toEqual([50, 50, 50, 50]);
    expect(chained.hitTimes!.map((time) => Math.round(time! * 60))).toEqual([54, 54, 54, 54]);
    expect(Math.round(step.cycle! * 60)).toBe(68);
  });

  inGameCases([
    {
      name: "Shield Bash on a Blood Brass Shield",
      note: "Tested in game on a Blood Brass Shield +25 with 99 in every stat on the training dummy: one hit of 456, with 6.9 stance and 118 blood loss",
      weapon: "Blood Brass Shield",
      ash: "Shield Bash",
      steps: [[456]],
      stances: [[6.875]],
      bleeds: [[117]],
    },
  ]);

  inGameCases([
    {
      name: "Shield Crash on a Blood Brass Shield",
      note: "Tested in game on a Blood Brass Shield +25 with 99 in every stat on the training dummy, fully charged: 192 three times, 192, and 362, with 4.1 stance (6.9 for the last) and 11.8 blood loss (117.7 for the last two)",
      weapon: "Blood Brass Shield",
      ash: { ash: "Shield Crash", followUp: "Fully charged" },
      stepLimit: 1,
      hits: [192, 192, 192, 192, 362],
      stance: [4.125, 4.125, 4.125, 4.125, 6.875],
      bleeds: [[11, 11, 11, 117, 117]],
    },
  ]);

  it("lists Shield Crash's charge levels", () => {
    expect(getAshChoices().map(({ label }) => label)).toContain("Shield Crash (Fully charged)");
  });

  inGameCases([
    {
      name: "Spectral Lance on a Bloody Spear",
      note: "Tested in game on a Bloody Spear +25 with 99 in every stat on the training dummy: one hit of 616 with 25 stance, and 677 with the Smithing Talisman (×1.1 for thrown weapon skills)",
      weapon: "Bloody Spear",
      ash: "Spectral Lance",
      steps: [[616]],
      stances: [[25]],
      attackNote: /head/,
    },
    {
      name: "Spectral Lance on a Bloody Spear with the Smithing Talisman",
      note: "Tested in game on a Bloody Spear +25 with 99 in every stat on the training dummy: one hit of 616 with 25 stance, and 677 with the Smithing Talisman (×1.1 for thrown weapon skills)",
      weapon: "Bloody Spear",
      ash: "Spectral Lance",
      buffs: ["Smithing Talisman"],
      hits: [677],
    },
    {
      name: "Spectral Lance on an Occult Pike on the NG+1 dummy",
      note: "And with er-logger on an Occult Pike +25 on the NG+1 training dummy (144.4 defense, -30% pierce negation; log 2026-11-27 20-50-35): 833 with 25 stance, or 1249 with 37.5 on a headshot (×1.5 both). It takes 28 stamina 70 frames into the animation, lands 75 to 84 in as the lance flies (79 from the press here, HIT_TIME_FITS), and can be used again every 143 frames (144 here)",
      weapon: "Occult Pike",
      ash: "Spectral Lance",
      enemy: { defense: 144.4, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [[833]],
      stances: [[25]],
    },
  ]);

  it("times Spectral Lance on an Occult Pike as in game", () => {
    // And with er-logger on an Occult Pike +25 on the NG+1 training dummy (144.4 defense, -30% pierce negation; log 2026-11-27 20-50-35): 833 with 25 stance, or 1249 with 37.5 on a headshot (×1.5 both). It takes 28 stamina 70 frames into the animation, lands 75 to 84 in as the lance flies (79 from the press here, HIT_TIME_FITS), and can be used again every 143 frames (144 here)
    const result = getAshAttack(getWeapon("Occult Pike"), "Spectral Lance", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (seconds: number | undefined) => Math.round(seconds! * 60);
    expect(result.attack.stepTimes![0].hitTimes!.map(frames)).toEqual([79]);
    expect(frames(result.attack.cycleTimes![0])).toBe(144);
  });

  inGameCases([
    {
      name: "Spinning Gravity Thrust on a Blood Sword Lance",
      note: "Spinning Gravity Thrust is a chain: 5 hits, then 4. Tested in game on a Blood Sword Lance +25 with 99 in every stat on the training dummy: 144 four times and 693, then 144 three times and 761, with 3.85 stance (5.5 and 13.2 for the big hits) and 112 blood loss a hit. And on a Heavy Greatsword +25, one handed, on the NG+1 training dummy (logs 2026-11-25 18-13-25 and 18-15-20): 185 four times and 873, then 185 three times and 957, with 4.2 stance (6 and 14.4)",
      weapon: "Blood Sword Lance",
      ash: { ash: "Spinning Gravity Thrust", followUp: " chain" },
      steps: [
        [144, 144, 144, 144, 693],
        [144, 144, 144, 761],
      ],
      stances: [
        [3.85, 3.85, 3.85, 3.85, 5.5],
        [3.85, 3.85, 3.85, 13.2],
      ],
      bleeds: [
        [111, 111, 111, 111, 111],
        [111, 111, 111, 111],
      ],
    },
    {
      name: "Spinning Gravity Thrust on a Heavy Greatsword",
      note: "Spinning Gravity Thrust is a chain: 5 hits, then 4. Tested in game on a Blood Sword Lance +25 with 99 in every stat on the training dummy: 144 four times and 693, then 144 three times and 761, with 3.85 stance (5.5 and 13.2 for the big hits) and 112 blood loss a hit. And on a Heavy Greatsword +25, one handed, on the NG+1 training dummy (logs 2026-11-25 18-13-25 and 18-15-20): 185 four times and 873, then 185 three times and 957, with 4.2 stance (6 and 14.4)",
      weapon: "Heavy Greatsword",
      ash: { ash: "Spinning Gravity Thrust", followUp: " chain" },
      enemy: { defense: 144.4 },
      steps: [
        [185, 185, 185, 185, 873],
        [185, 185, 185, 957],
      ],
      stances: [
        [4.2, 4.2, 4.2, 4.2, 6],
        [4.2, 4.2, 4.2, 14.4],
      ],
      roundStance: true,
    },
  ]);

  it("times Spinning Gravity Thrust as in game", () => {
    // Heavy Greatsword +25, one handed, on the training dummy (logs 2026-11-25 18-13-25 and
    // 18-15-20), from each animation's start: #1's hits at 88, 98, 108, 118 and 128, each with a
    // stamina window (3 a window, the last 17: 29), rolled out of at 242; #2's at 26, 36, 46 and 64
    // (3 a window, the last 22: 31), rolled out of at 108, 2 frames after the earliest roll here
    const result = getAshAttack(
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

  inGameCases([
    {
      name: "Spinning Slash on a Spear",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: on a Spear 509, then 251 and 539; on a Bloody Longsword 607, then 314 and 640, with blood loss; and the Dragon Halberd's own version, with its 160 lightning weapon buff, 849, then 471, 889, and the projectile 317 (2526 in all, the same with 10 Intelligence and Faith)",
      weapon: "Spear",
      ash: { ash: "Spinning Slash", followUp: " chain" },
      steps: [[509], [251, 539]],
      stances: [[11.5], [3.75, 11.5]],
      bleeds: [[undefined], [undefined, undefined]],
      hitStatuses: [[{}], [{}, {}]],
    },
    {
      name: "Spinning Slash on a Bloody Longsword",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: on a Spear 509, then 251 and 539; on a Bloody Longsword 607, then 314 and 640, with blood loss; and the Dragon Halberd's own version, with its 160 lightning weapon buff, 849, then 471, 889, and the projectile 317 (2526 in all, the same with 10 Intelligence and Faith)",
      weapon: "Bloody Longsword",
      ash: { ash: "Spinning Slash", followUp: " chain" },
      steps: [[607], [314, 640]],
      stances: [[14.5], [4.5, 14.5]],
      bleeds: [[76], [58, 82]],
      hitStatuses: [
        [{ [AttackPowerType.BLEED]: 76 }],
        [{ [AttackPowerType.BLEED]: 58 }, { [AttackPowerType.BLEED]: 82 }],
      ],
    },
    {
      name: "Spinning Slash on a Dragon Halberd",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: on a Spear 509, then 251 and 539; on a Bloody Longsword 607, then 314 and 640, with blood loss; and the Dragon Halberd's own version, with its 160 lightning weapon buff, 849, then 471, 889, and the projectile 317 (2526 in all, the same with 10 Intelligence and Faith)",
      weapon: "Dragon Halberd",
      ash: { ash: "Spinning Slash", followUp: " chain" },
      steps: [[849], [471, 889, 317]],
    },
  ]);

  inGameCases([
    {
      name: "Spinning Slash on a Keen Milady",
      note: "Keen Milady +25, one handed, 99 in every stat, on the NG+1 training dummy (log 2026-11-27 20-57-36): it plays the skill's 40000 and 40010, not the spears' 40300 and 40310 (its wepmotionOneHandId is a spear's, 3, but its wepmotionBothHandId 10). From each animation's start: #1 582 (15.95 stance) at 38 (36 here, its window opening), stamina 14 at 35-36; #2 299 (4.95) at 17 and 615 (15.95) at 44-45, stamina 9 at 16 and 14 at 44; each next L2's animation 47-48 frames after #1's, and 92 after #2's",
      weapon: "Keen Milady",
      ash: { ash: "Spinning Slash", followUp: " chain" },
      enemy: { defense: 144.4 },
      steps: [[582], [299, 615]],
      stances: [[15.95], [4.95, 15.95]],
    },
    {
      name: "Spinning Slash on a Keen Warped Axe",
      note: "Keen Warped Axe +25, the same way (log 2026-11-27 20-58-37): 40000 and 40010 too. #1 718 (14.5) at 37-38 (36 here), stamina 18 at 36; #2 372 (4.5) at 17 and 757 (14.5) at 44-45, stamina 12 at 16 and 18 at 44; the next L2's animation 48 frames after #1's, 92 after #2's",
      weapon: "Keen Warped Axe",
      ash: { ash: "Spinning Slash", followUp: " chain" },
      enemy: { defense: 144.4 },
      steps: [[718], [372, 757]],
      stances: [[14.5], [4.5, 14.5]],
    },
  ]);

  it.each([
    // Keen Milady +25, one handed, 99 in every stat, on the NG+1 training dummy (log 2026-11-27
    // 20-57-36): it plays the skill's 40000 and 40010, not the spears' 40300 and 40310 (its
    // wepmotionOneHandId is a spear's, 3, but its wepmotionBothHandId 10). From each animation's
    // start: #1 582 (15.95 stance) at 38 (36 here, its window opening), stamina 14 at 35-36; #2 299
    // (4.95) at 17 and 615 (15.95) at 44-45, stamina 9 at 16 and 14 at 44; each next L2's animation
    // 47-48 frames after #1's, and 92 after #2's
    { name: "Keen Milady", stamina: [14, 23] },
    // Keen Warped Axe +25, the same way (log 2026-11-27 20-58-37): 40000 and 40010 too. #1 718
    // (14.5) at 37-38 (36 here), stamina 18 at 36; #2 372 (4.5) at 17 and 757 (14.5) at 44-45,
    // stamina 12 at 16 and 18 at 44; the next L2's animation 48 frames after #1's, 92 after #2's
    { name: "Keen Warped Axe", stamina: [18, 30] },
  ])("times Spinning Slash on a $name as in game", ({ name, stamina }) => {
    const weapon = getWeapon(name);
    const result = getAshAttack(weapon, withFollowUp("Spinning Slash", " chain"), false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attack } = result;
    const frames = (time: number) => Math.round(time * 60);
    const [first, second] = attack.stepTimes!;
    expect(first.hits.map((hit) => frames(hit - first.lead))).toEqual([36]);
    expect(second.hits.map((hit) => frames(hit - second.lead))).toEqual([16, 44]);
    expect(attack.cycleTimes!.map(frames)).toEqual([48, 92]);
    expect(attack.stamina).toEqual(stamina);
  });

  inGameCases([
    {
      name: "Impaling Thrust on a Great Épée",
      note: "Great Épée +25, one handed, 99 in every stat, on the NG+1 training dummy (log 2026-11-27 21-08-52): it plays the skill's 40000 (601040000), not the spears' 40300, like Spinning Slash on a Keen Milady. From the animation's start: 1473 (33 stance) at 46 and 45 (45 here), stamina 41 at 45; the next L2's animation 101 frames after the first's (103 here); a roll (B released 74 frames in) started 77 frames in (75 here; the spears' 40300 would be ~86)",
      weapon: "Great Épée",
      ash: "Impaling Thrust",
      enemy: { defense: 144.4, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [[1473]],
      stances: [[33]],
    },
  ]);

  it("times Impaling Thrust on a heavy thrusting sword as in game", () => {
    // Great Épée +25, one handed, 99 in every stat, on the NG+1 training dummy (log 2026-11-27
    // 21-08-52): it plays the skill's 40000 (601040000), not the spears' 40300, like Spinning
    // Slash on a Keen Milady. From the animation's start: 1473 (33 stance) at 46 and 45 (45 here),
    // stamina 41 at 45; the next L2's animation 101 frames after the first's (103 here); a roll
    // (B released 74 frames in) started 77 frames in (75 here; the spears' 40300 would be ~86)
    const weapon = getWeapon("Great Épée");
    const result = getAshAttack(weapon, "Impaling Thrust", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const { attack } = result;
    const frames = (time: number) => Math.round(time * 60);
    const [step] = attack.stepTimes!;
    expect(step.hits.map((hit) => frames(hit - step.lead))).toEqual([45]);
    expect(attack.cycleTimes!.map(frames)).toEqual([103]);
    expect(attack.stamina).toEqual([41]);
  });

  ng1DummyCases([
    {
      name: "Impaling Thrust on katanas",
      note: "On the NG+1 dummy (log 2026-11-27 18-34-58, two casts each, L2 mashed): a Keen Great Katana +25 plays 601040200, 1708 with 33 stance and 55 blood loss 53-54 frames after L2 (53 here), 40 stamina at 51.4; the recast 110 frames after the first press (109 here). A Keen Uchigatana +25 plays 601040000, 1399 with 30 stance and 45 blood loss at 47-48 (47 here), 40 stamina at 45.3; the recast at 104 (103 here)",
      weapon: "Keen Great Katana",
      ash: "Impaling Thrust",
      status: [AttackPowerType.BLEED],
      hits: [[[1708, 33, expect.closeTo(55, 0)]]],
      hitFrames: [[53]],
      cycles: [109],
      stamina: [40],
      and: [
        {
          weapon: "Keen Uchigatana",
          ash: "Impaling Thrust",
          status: [AttackPowerType.BLEED],
          hits: [[[1399, 30, expect.closeTo(45, 0)]]],
          hitFrames: [[47]],
          cycles: [103],
          stamina: [40],
        },
      ],
    },
  ]);

  it("lists each version of a weapon's fixed skill", () => {
    const variants = (name: string) =>
      getAshAttacks(getWeapon(name), "Lion's Claw", false).map(({ variant }) => variant?.short);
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
    const variants = getAshAttacks(getWeapon("Rellana's Twin Blades"), "Lion's Claw", false).map(
      ({ ash, variant }) => {
        if (!("attack" in ash)) throw new Error(ash.unavailableReason);
        return [variant?.short, ash.attack.steps.map((step) => step.length), !!ash.attack.chain];
      },
    );
    expect(variants).toEqual([
      ["R1 chain", [4, 4, 2], true],
      ["R2", [7], false],
    ]);
  });

  it("cuts skills' chains short like the weapon's own", () => {
    const frames = (seconds: number | undefined) =>
      seconds == null ? null : Math.round(seconds * 60);
    const versions = (weaponName: string, choice: string, limit?: ChainLimit) =>
      getAshAttacks(getWeapon(weaponName), choice, false, 0.5, false, limit).map(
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
      const result = getAshAttack(weapon, chain, false, 0.5, sumChains);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack.weights;
    };
    expect(weights(false)).toEqual([2 / 3, 1 / 3]);
    expect(weights(true)).toEqual([1, 1]);
    // A skill with a follow-up counts as a chain too
    const followUp = (sumChains: boolean) => {
      const result = getAshAttack(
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
    const r1 = getAttackData(weapon, "R1", false, 0.5, true)!;
    expect(r1.weights.every((weight) => weight === 1)).toBe(true);
  });

  inGameCases([
    {
      name: "the Dragon Halberd's Spinning Slash at +0",
      note: "Tested in game on the training dummy: at +0 with 99 Strength and Dexterity (256, then 151, 267, and 140), and two handed at +10 with 15 Strength and 10 Dexterity (1416 in all, two handing meeting its 22 Strength requirement; the projectile's physical attack doesn't scale with stats)",
      weapon: "Dragon Halberd",
      ash: { ash: "Spinning Slash", followUp: " chain" },
      upgrade: 0,
      attributes: { int: 10, fai: 10, arc: 10 },
      steps: [[256], [151, 267, 140]],
    },
    {
      name: "the Dragon Halberd's Spinning Slash two handed with low stats",
      note: "Tested in game on the training dummy: at +0 with 99 Strength and Dexterity (256, then 151, 267, and 140), and two handed at +10 with 15 Strength and 10 Dexterity (1416 in all, two handing meeting its 22 Strength requirement; the projectile's physical attack doesn't scale with stats)",
      weapon: "Dragon Halberd",
      ash: { ash: "Spinning Slash", followUp: " chain" },
      twoHanding: true,
      attributes: { str: 15, dex: 10, int: 10, fai: 10, arc: 10 },
      steps: [[416], [247, 436, 317]],
    },
    {
      name: "the Dragon Halberd's Spinning Slash's stance",
      note: "Stance: 31.75 for the whole chain, the projectile's stance motion value alone (5, not its flat 10)",
      weapon: "Dragon Halberd",
      ash: { ash: "Spinning Slash", followUp: " chain" },
      sumChains: true,
      attackStance: 31.75,
    },
    {
      name: "the Dragon Halberd's Spinning Slash's frost",
      note: "Frost: only the weapon hits apply it (70 times their status motion values, 45 for the first in game), not the projectile, whose 80 is times its status motion value of 0 (3 frost hits in game)",
      weapon: "Dragon Halberd",
      ash: { ash: "Spinning Slash", followUp: " chain" },
      sumChains: true,
      statuses: { [AttackPowerType.FROST]: [[45], [35, 49, undefined]] },
    },
  ]);

  it("uses each weapon's Spinning Slash", () => {
    const steps = (name: string) => {
      const weapon = getWeapon(name);
      const result = getAshAttack(weapon, withFollowUp("Spinning Slash", " chain"), false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack.steps.map((step) => step.length);
    };
    // A straight sword's, a greatsword's (the sheet's [Var1]), and the Dragon Halberd's, whose second
    // spin also fires a projectile
    expect(steps("Longsword")).toEqual([1, 2]);
    expect(steps("Claymore")).toEqual([1, 2]);
    expect(steps("Dragon Halberd")).toEqual([1, 3]);
  });

  inGameCases([
    {
      name: "Spinning Strikes on a Scythe",
      note: "Tested in game on a Scythe +25 with 99 in every stat on the training dummy: the spin 717, with 5.6 stance and 55 blood loss, then its R1 481 and 703, or its R2 589 and 1177 Its opening's two spins, then a pass of its loop's two (LOOP_HIT_ORDERS)",
      weapon: "Scythe",
      ash: "Spinning Strikes",
      steps: [
        [717, 717],
        [717, 717],
      ],
      stances: [
        [5.6, 5.6],
        [5.6, 5.6],
      ],
      bleeds: [
        [55, 55],
        [55, 55],
      ],
    },
    {
      name: "Spinning Strikes's R1 follow-up on a Scythe",
      note: "Tested in game on a Scythe +25 with 99 in every stat on the training dummy: the spin 717, with 5.6 stance and 55 blood loss, then its R1 481 and 703, or its R2 589 and 1177",
      weapon: "Scythe",
      ash: { ash: "Spinning Strikes", followUp: "R1" },
      steps: [[481, 703]],
      stances: [[4, 5.5]],
      bleeds: [[55, 55]],
    },
    {
      name: "Spinning Strikes's R2 follow-up on a Scythe",
      note: "Tested in game on a Scythe +25 with 99 in every stat on the training dummy: the spin 717, with 5.6 stance and 55 blood loss, then its R1 481 and 703, or its R2 589 and 1177",
      weapon: "Scythe",
      ash: { ash: "Spinning Strikes", followUp: "R2" },
      steps: [[589, 1177]],
      stances: [[4.75, 9]],
      bleeds: [[55, 55]],
    },
  ]);

  it("lists and times Spinning Strikes as in game", () => {
    // A loop, offered on its own and each follow-up on its own (Ghostflame Call only with its
    // follow-ups)
    expect(
      getAshChoices()
        .map(({ label }) => label)
        .filter((label) => /^(Spinning Strikes|Ghostflame Call)\b/.test(label)),
    ).toEqual([
      "Ghostflame Call with R1 follow-up",
      "Ghostflame Call with R2 follow-up",
      "Spinning Strikes",
      "Spinning Strikes (R1 follow-up)",
      "Spinning Strikes (R2 follow-up)",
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
      const result = getAshAttack(glaive, choice, false);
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
  });

  inGameCases([
    {
      name: "Spinning Weapon on a Digger's Staff on the NG+1 dummy",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: on a Longsword 312, 246 five times, and 312, with 2 stance each; on the Staff of the Guilty 74, 51 five times, and 74, with 1.2 stance and 22.5 blood loss each. On a Digger's Staff +25 on the NG+1 dummy (log 2026-11-27 21-25-54, four casts): 77, 48 five times, and 77, 1.2 stance each, landing 46, 60, 74, 88, 102, 116 and 130 frames after L2 (±1), stamina 38; the next L2's animation 161 and 160 frames after the last's, and a roll 166 after L2",
      weapon: "Digger's Staff",
      ash: "Spinning Weapon",
      enemy: { defense: 144.4, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [[77, 48, 48, 48, 48, 48, 77]],
      stances: [[1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2]],
      bleeds: [Array(7).fill(undefined)],
      hitStatuses: [Array(7).fill({})],
    },
    {
      name: "Spinning Weapon on a Longsword",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: on a Longsword 312, 246 five times, and 312, with 2 stance each; on the Staff of the Guilty 74, 51 five times, and 74, with 1.2 stance and 22.5 blood loss each. On a Digger's Staff +25 on the NG+1 dummy (log 2026-11-27 21-25-54, four casts): 77, 48 five times, and 77, 1.2 stance each, landing 46, 60, 74, 88, 102, 116 and 130 frames after L2 (±1), stamina 38; the next L2's animation 161 and 160 frames after the last's, and a roll 166 after L2",
      weapon: "Longsword",
      ash: "Spinning Weapon",
      steps: [[312, 246, 246, 246, 246, 246, 312]],
      stances: [[2, 2, 2, 2, 2, 2, 2]],
      bleeds: [Array(7).fill(undefined)],
      hitStatuses: [Array(7).fill({})],
    },
    {
      name: "Spinning Weapon on the Staff of the Guilty",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: on a Longsword 312, 246 five times, and 312, with 2 stance each; on the Staff of the Guilty 74, 51 five times, and 74, with 1.2 stance and 22.5 blood loss each. On a Digger's Staff +25 on the NG+1 dummy (log 2026-11-27 21-25-54, four casts): 77, 48 five times, and 77, 1.2 stance each, landing 46, 60, 74, 88, 102, 116 and 130 frames after L2 (±1), stamina 38; the next L2's animation 161 and 160 frames after the last's, and a roll 166 after L2",
      weapon: "Staff of the Guilty",
      ash: "Spinning Weapon",
      steps: [[74, 51, 51, 51, 51, 51, 74]],
      stances: [[1.2, 1.2, 1.2, 1.2, 1.2, 1.2, 1.2]],
      bleeds: [Array(7).fill(22)],
      hitStatuses: [Array(7).fill({ [AttackPowerType.BLEED]: 22 })],
    },
  ]);

  it("times Spinning Weapon on a Digger's Staff as in game", () => {
    // Tested in game at +25 with 99 in every stat on the training dummy: on a Longsword 312, 246 five
    // times, and 312, with 2 stance each; on the Staff of the Guilty 74, 51 five times, and 74, with
    // 1.2 stance and 22.5 blood loss each. On a Digger's Staff +25 on the NG+1 dummy (log 2026-11-27
    // 21-25-54, four casts): 77, 48 five times, and 77, 1.2 stance each, landing 46, 60, 74, 88,
    // 102, 116 and 130 frames after L2 (±1), stamina 38; the next L2's animation 161 and 160 frames
    // after the last's, and a roll 166 after L2
    const frames = (seconds: number) => Math.round(seconds * 60);
    const result = getAshAttack(getWeapon("Digger's Staff"), "Spinning Weapon", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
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
  });

  inGameCases([
    {
      name: "Square Off's R1 on a Bloody Longsword",
      note: "Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: the R1 1149 with 30 stance, the R2 1379 with 40, 2000 with Rellana's Cameo (×1.45), and 118 blood loss each. On a Broadsword +25 (log 2026-11-27 21-29-35, R1 twice, R2 once, each from the stance's loop): the R1 1084 with 30 stance, landing 32 frames after its press, 24 stamina at 31 (its TAE window); the R2 1692 with 39.78, landing 51 after its press (50 here), 41 stamina at 51 (TAE 50). Rolls buffered from 47 and 66 after the press came out 77 after the R1 and 98 after the R2 (76 and 96 here, their windows). An R1 pressed 72 after the R1 was a plain R1 (earliest 70 here)",
      weapon: "Bloody Longsword",
      ash: { ash: "Square Off", followUp: "R1" },
      steps: [[1149]],
      stances: [[30]],
      bleeds: [[117]],
    },
    {
      name: "Square Off's R2 on a Bloody Longsword",
      note: "Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: the R1 1149 with 30 stance, the R2 1379 with 40, 2000 with Rellana's Cameo (×1.45), and 118 blood loss each. On a Broadsword +25 (log 2026-11-27 21-29-35, R1 twice, R2 once, each from the stance's loop): the R1 1084 with 30 stance, landing 32 frames after its press, 24 stamina at 31 (its TAE window); the R2 1692 with 39.78, landing 51 after its press (50 here), 41 stamina at 51 (TAE 50). Rolls buffered from 47 and 66 after the press came out 77 after the R1 and 98 after the R2 (76 and 96 here, their windows). An R1 pressed 72 after the R1 was a plain R1 (earliest 70 here)",
      weapon: "Bloody Longsword",
      ash: { ash: "Square Off", followUp: "R2" },
      steps: [[1379]],
      stances: [[40]],
      bleeds: [[117]],
    },
    {
      name: "Square Off's R2 on a Bloody Longsword with Rellana's Cameo",
      note: "Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: the R1 1149 with 30 stance, the R2 1379 with 40, 2000 with Rellana's Cameo (×1.45), and 118 blood loss each. On a Broadsword +25 (log 2026-11-27 21-29-35, R1 twice, R2 once, each from the stance's loop): the R1 1084 with 30 stance, landing 32 frames after its press, 24 stamina at 31 (its TAE window); the R2 1692 with 39.78, landing 51 after its press (50 here), 41 stamina at 51 (TAE 50). Rolls buffered from 47 and 66 after the press came out 77 after the R1 and 98 after the R2 (76 and 96 here, their windows). An R1 pressed 72 after the R1 was a plain R1 (earliest 70 here)",
      weapon: "Bloody Longsword",
      ash: { ash: "Square Off", followUp: "R2" },
      buffs: ["Rellana's Cameo"],
      steps: [[2000]],
      stances: [[40]],
      bleeds: [[117]],
    },
    {
      name: "Square Off's R1 on a Broadsword",
      note: "The Broadsword was tested on the dummy with its negations (slash -10, strike -20, pierce -30) The Broadsword was tested on the dummy with its negations (slash -10, strike -20, pierce -30)",
      weapon: "Broadsword",
      ash: { ash: "Square Off", followUp: "R1" },
      enemy: { defense: 123.2, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [[1084]],
      stances: [[30]],
    },
    {
      name: "Square Off's R2 on a Broadsword",
      note: "The Broadsword was tested on the dummy with its negations (slash -10, strike -20, pierce -30) The Broadsword was tested on the dummy with its negations (slash -10, strike -20, pierce -30)",
      weapon: "Broadsword",
      ash: { ash: "Square Off", followUp: "R2" },
      enemy: { defense: 123.2, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [[1692]],
      stances: [[40]],
    },
  ]);

  it("times Square Off as in game", () => {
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
  });

  inGameCases([
    {
      name: "Stamp (Upward Cut) on Great Stars",
      note: "Tested in game on Great Stars +25 with 99 in every stat on the training dummy: one hit of 1464, with 42 stance and 55 blood loss. On a Heavy Giant-Crusher +25 on the NG+1 dummy (log 2026-11-27 22-01-30, three upward cuts): 2154 with 45 stance; 64 stamina at its animation's 53-54 (54 here); the hit landing 56 frames after the R2 press (56 here, its window). The stamp (#1, 40000) took an R2 pressed 21 frames into it (23 after L2) without delay, so its R2 opens by then (20 here): the upward cut came out 25 after L2 and hit 79 after it (R2 22 and the hit 78 here, pressed as soon as it opens). L2 buffered in the upward cut (#2) started the stamp 141 frames into it, 142 pressed late (140 here), and a roll pressed 132 frames in came out at 133 (132 here). Rolls buffered in the stamp alone came out 57-58 frames into it, 59-60 after L2 (58 here)",
      weapon: "Great Stars",
      ash: "Stamp (Upward Cut)",
      steps: [[], [1464]],
      stances: [[], [42]],
      bleeds: [[], [55]],
    },
    {
      name: "Stamp (Upward Cut) on a Heavy Giant-Crusher on the NG+1 dummy",
      note: "Tested in game on Great Stars +25 with 99 in every stat on the training dummy: one hit of 1464, with 42 stance and 55 blood loss. On a Heavy Giant-Crusher +25 on the NG+1 dummy (log 2026-11-27 22-01-30, three upward cuts): 2154 with 45 stance; 64 stamina at its animation's 53-54 (54 here); the hit landing 56 frames after the R2 press (56 here, its window). The stamp (#1, 40000) took an R2 pressed 21 frames into it (23 after L2) without delay, so its R2 opens by then (20 here): the upward cut came out 25 after L2 and hit 79 after it (R2 22 and the hit 78 here, pressed as soon as it opens). L2 buffered in the upward cut (#2) started the stamp 141 frames into it, 142 pressed late (140 here), and a roll pressed 132 frames in came out at 133 (132 here). Rolls buffered in the stamp alone came out 57-58 frames into it, 59-60 after L2 (58 here)",
      weapon: "Heavy Giant-Crusher",
      ash: "Stamp (Upward Cut)",
      enemy: { defense: 144.4, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [[], [2154]],
      stances: [[], [45]],
    },
  ]);

  it("times Stamp (Upward Cut) as in game", () => {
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
    const upwardCut = getAshAttack(getWeapon("Heavy Giant-Crusher"), "Stamp (Upward Cut)", false);
    if (!("attack" in upwardCut)) throw new Error(upwardCut.unavailableReason);
    const frames = (seconds: number) => Math.round(seconds * 60);
    const { stepTimes, cycleTimes, stamina } = upwardCut.attack;
    expect({
      hits: stepTimes!.map((step) => step.hits.map(frames)),
      cycles: cycleTimes!.map(frames),
      rolls: stepTimes!.map((step) => frames(step.roll!)),
      stamina,
    }).toEqual({ hits: [[], [56]], cycles: [22, 142], rolls: [58, 134], stamina: [0, 64] });
  });

  inGameCases([
    {
      name: "Stamp (Sweep) on Great Stars",
      note: "Tested in game on Great Stars +25 with 99 in every stat on the training dummy: 601 and 755, with 10.5 and 17.5 stance and 55 blood loss each. On a Heavy Giant-Crusher +25 on the NG+1 dummy (log 2026-11-27 21-37-25, five sweeps): 892 and 1116, with 11.25 and 18.75 stance; 19 stamina at its animation's 38 and 45 at 54 (64 at its ×1.295 rate); the hits landing 42-43 and 58-59 frames after the R2 press (40 and 56 here, their windows). The stamp (#1, 40200) only takes R2 from 36: an R2 pressed 34 frames after L2 came out 36 after it (38 here, the R2 press then), its hits 76 and 93 after L2 (78 and 94 here). L2 buffered in the sweep (#2) started the stamp 141 frames into it (140 here), and a roll 134 (132 here). Rolls from the stamp came out 57-58 frames into it (60 after L2), before its roll window (64; 66 after L2 here)",
      weapon: "Great Stars",
      ash: "Stamp (Sweep)",
      steps: [[], [601, 755]],
      stances: [[], [10.5, 17.5]],
      bleeds: [[], [55, 55]],
    },
    {
      name: "Stamp (Sweep) on a Heavy Giant-Crusher on the NG+1 dummy",
      note: "Tested in game on Great Stars +25 with 99 in every stat on the training dummy: 601 and 755, with 10.5 and 17.5 stance and 55 blood loss each. On a Heavy Giant-Crusher +25 on the NG+1 dummy (log 2026-11-27 21-37-25, five sweeps): 892 and 1116, with 11.25 and 18.75 stance; 19 stamina at its animation's 38 and 45 at 54 (64 at its ×1.295 rate); the hits landing 42-43 and 58-59 frames after the R2 press (40 and 56 here, their windows). The stamp (#1, 40200) only takes R2 from 36: an R2 pressed 34 frames after L2 came out 36 after it (38 here, the R2 press then), its hits 76 and 93 after L2 (78 and 94 here). L2 buffered in the sweep (#2) started the stamp 141 frames into it (140 here), and a roll 134 (132 here). Rolls from the stamp came out 57-58 frames into it (60 after L2), before its roll window (64; 66 after L2 here)",
      weapon: "Heavy Giant-Crusher",
      ash: "Stamp (Sweep)",
      enemy: { defense: 144.4, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [[], [892, 1116]],
      stances: [[], [11.25, 18.75]],
    },
  ]);

  it("times Stamp (Sweep) as in game", () => {
    // Tested in game on Great Stars +25 with 99 in every stat on the training dummy: 601 and 755, with
    // 10.5 and 17.5 stance and 55 blood loss each. On a Heavy Giant-Crusher +25 on the NG+1 dummy (log
    // 2026-11-27 21-37-25, five sweeps): 892 and 1116, with 11.25 and 18.75 stance; 19 stamina at its
    // animation's 38 and 45 at 54 (64 at its ×1.295 rate); the hits landing 42-43 and 58-59 frames
    // after the R2 press (40 and 56 here, their windows). The stamp (#1, 40200) only takes R2 from
    // 36: an R2 pressed 34 frames after L2 came out 36 after it (38 here, the R2 press then), its
    // hits 76 and 93 after L2 (78 and 94 here). L2 buffered in the sweep (#2) started the stamp 141
    // frames into it (140 here), and a roll 134 (132 here). Rolls from the stamp came out 57-58
    // frames into it (60 after L2), before its roll window (64; 66 after L2 here)
    const sweep = getAshAttack(getWeapon("Heavy Giant-Crusher"), "Stamp (Sweep)", false);
    if (!("attack" in sweep)) throw new Error(sweep.unavailableReason);
    const frames = (seconds: number) => Math.round(seconds * 60);
    const { stepTimes, cycleTimes, stamina } = sweep.attack;
    expect({
      hits: stepTimes!.map((step) => step.hits.map(frames)),
      cycles: cycleTimes!.map(frames),
      rolls: stepTimes!.map((step) => frames(step.roll!)),
      stamina,
    }).toEqual({ hits: [[], [40, 56]], cycles: [38, 142], rolls: [66, 134], stamina: [0, 64] });
  });

  inGameCases([
    {
      name: "Storm Assault on a Bloody Spear",
      note: "Tested in game on a Bloody Spear +25 with 99 in every stat on the training dummy: a whirlwind (on the jump or the landing, not both) 231 with 5 stance, and the thrust 1139 with 20 stance and 118 blood loss; with the Enraged Divine Beast talisman (×1.1 for its storm skills) 254, and 1507 in all. Two handed, the whirlwind gets two handing's bonus (238) but the thrust doesn't (isDisableBothHandsAtkBonus), 1139. On a Quality Banished Knight's Halberd +25 on the NG+1 dummy (log 2026-11-27 22-05-25, four casts): 238 with 5 stance and 1828 with 20; 10 stamina at the whirlwind's window, then 20 at the thrust's; the whirlwind 49 frames after L2 (5 after its window opens, as it grows: HIT_TIME_FITS) and the thrust 107 (106 here). L2 buffered in it started the next cast 197 frames after the last press (196 here). Rolls (B mashed) came out 164 frames after L2 (164 here: its second roll window, CANCEL_FITS), none released at 137 or 150; again in log 2026-11-27 22-14-29: none released at 142 or 152, then 164",
      weapon: "Bloody Spear",
      ash: "Storm Assault",
      steps: [[231, 1139]],
      stances: [[5, 20]],
      bleeds: [[undefined, 117]],
    },
    {
      name: "Storm Assault on a Bloody Spear with the Enraged Divine Beast talisman",
      note: "Tested in game on a Bloody Spear +25 with 99 in every stat on the training dummy: a whirlwind (on the jump or the landing, not both) 231 with 5 stance, and the thrust 1139 with 20 stance and 118 blood loss; with the Enraged Divine Beast talisman (×1.1 for its storm skills) 254, and 1507 in all. Two handed, the whirlwind gets two handing's bonus (238) but the thrust doesn't (isDisableBothHandsAtkBonus), 1139. On a Quality Banished Knight's Halberd +25 on the NG+1 dummy (log 2026-11-27 22-05-25, four casts): 238 with 5 stance and 1828 with 20; 10 stamina at the whirlwind's window, then 20 at the thrust's; the whirlwind 49 frames after L2 (5 after its window opens, as it grows: HIT_TIME_FITS) and the thrust 107 (106 here). L2 buffered in it started the next cast 197 frames after the last press (196 here). Rolls (B mashed) came out 164 frames after L2 (164 here: its second roll window, CANCEL_FITS), none released at 137 or 150; again in log 2026-11-27 22-14-29: none released at 142 or 152, then 164",
      weapon: "Bloody Spear",
      ash: "Storm Assault",
      buffs: ["Enraged Divine Beast"],
      hits: [254, null],
      finalValue: 1507,
    },
    {
      name: "Storm Assault on a Bloody Spear two handed",
      note: "Tested in game on a Bloody Spear +25 with 99 in every stat on the training dummy: a whirlwind (on the jump or the landing, not both) 231 with 5 stance, and the thrust 1139 with 20 stance and 118 blood loss; with the Enraged Divine Beast talisman (×1.1 for its storm skills) 254, and 1507 in all. Two handed, the whirlwind gets two handing's bonus (238) but the thrust doesn't (isDisableBothHandsAtkBonus), 1139. On a Quality Banished Knight's Halberd +25 on the NG+1 dummy (log 2026-11-27 22-05-25, four casts): 238 with 5 stance and 1828 with 20; 10 stamina at the whirlwind's window, then 20 at the thrust's; the whirlwind 49 frames after L2 (5 after its window opens, as it grows: HIT_TIME_FITS) and the thrust 107 (106 here). L2 buffered in it started the next cast 197 frames after the last press (196 here). Rolls (B mashed) came out 164 frames after L2 (164 here: its second roll window, CANCEL_FITS), none released at 137 or 150; again in log 2026-11-27 22-14-29: none released at 142 or 152, then 164",
      weapon: "Bloody Spear",
      ash: "Storm Assault",
      twoHanding: true,
      hits: [238, 1139],
    },
    {
      name: "Storm Assault on a Quality Banished Knight's Halberd on the NG+1 dummy",
      note: "Tested in game on a Bloody Spear +25 with 99 in every stat on the training dummy: a whirlwind (on the jump or the landing, not both) 231 with 5 stance, and the thrust 1139 with 20 stance and 118 blood loss; with the Enraged Divine Beast talisman (×1.1 for its storm skills) 254, and 1507 in all. Two handed, the whirlwind gets two handing's bonus (238) but the thrust doesn't (isDisableBothHandsAtkBonus), 1139. On a Quality Banished Knight's Halberd +25 on the NG+1 dummy (log 2026-11-27 22-05-25, four casts): 238 with 5 stance and 1828 with 20; 10 stamina at the whirlwind's window, then 20 at the thrust's; the whirlwind 49 frames after L2 (5 after its window opens, as it grows: HIT_TIME_FITS) and the thrust 107 (106 here). L2 buffered in it started the next cast 197 frames after the last press (196 here). Rolls (B mashed) came out 164 frames after L2 (164 here: its second roll window, CANCEL_FITS), none released at 137 or 150; again in log 2026-11-27 22-14-29: none released at 142 or 152, then 164",
      weapon: "Banished Knight's Quality Halberd",
      ash: "Storm Assault",
      enemy: { defense: 144.4, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [[238, 1828]],
      stances: [[5, 20]],
    },
  ]);

  it("times Storm Assault as in game", () => {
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
  });

  inGameCases([
    {
      name: "Storm Blade on a Bloody Longsword",
      note: "Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: the slash 314 with 3.25 stance and 118 blood loss, and the projectile 832 with 7.5; with the Enraged Divine Beast talisman 346 and 915, then 353 and 915, and 359 and 915. It's a chain, each slash firing the projectile: then 320 with 3.3 stance and 832, and 327 with 3.35 stance and 832, looping over those two in game. On a Quality Falchion +25 (a curved sword) on the NG+1 dummy (log 2026-11-27 22-16-34): 346 and 818, 353 and 818, and 360 and 818, with the same stance, 20 stamina a step. The slash takes the weapon's physical type, so the dummy's -10% slash negation shows on the Falchion's, not on the Longsword's (standard).",
      weapon: "Bloody Longsword",
      ash: { ash: "Storm Blade", followUp: " chain" },
      enemy: { defense: 123.2, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [
        [314, 832],
        [320, 832],
        [327, 832],
      ],
      stances: [
        [3.25, 7.5],
        [3.3, 7.5],
        [3.35, 7.5],
      ],
      bleeds: [
        [117, undefined],
        [117, undefined],
        [117, undefined],
      ],
    },
    {
      name: "Storm Blade on a Bloody Longsword with the Enraged Divine Beast talisman",
      note: "Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: the slash 314 with 3.25 stance and 118 blood loss, and the projectile 832 with 7.5; with the Enraged Divine Beast talisman 346 and 915, then 353 and 915, and 359 and 915. It's a chain, each slash firing the projectile: then 320 with 3.3 stance and 832, and 327 with 3.35 stance and 832, looping over those two in game. On a Quality Falchion +25 (a curved sword) on the NG+1 dummy (log 2026-11-27 22-16-34): 346 and 818, 353 and 818, and 360 and 818, with the same stance, 20 stamina a step. The slash takes the weapon's physical type, so the dummy's -10% slash negation shows on the Falchion's, not on the Longsword's (standard).",
      weapon: "Bloody Longsword",
      ash: { ash: "Storm Blade", followUp: " chain" },
      enemy: { defense: 123.2, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      buffs: ["Enraged Divine Beast"],
      steps: [
        [346, 915],
        [353, 915],
        [359, 915],
      ],
    },
    {
      name: "Storm Blade on a Quality Falchion on the NG+1 dummy",
      note: "Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: the slash 314 with 3.25 stance and 118 blood loss, and the projectile 832 with 7.5; with the Enraged Divine Beast talisman 346 and 915, then 353 and 915, and 359 and 915. It's a chain, each slash firing the projectile: then 320 with 3.3 stance and 832, and 327 with 3.35 stance and 832, looping over those two in game. On a Quality Falchion +25 (a curved sword) on the NG+1 dummy (log 2026-11-27 22-16-34): 346 and 818, 353 and 818, and 360 and 818, with the same stance, 20 stamina a step. The slash takes the weapon's physical type, so the dummy's -10% slash negation shows on the Falchion's, not on the Longsword's (standard).",
      weapon: "Quality Falchion",
      ash: { ash: "Storm Blade", followUp: " chain" },
      enemy: { defense: 144.4, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [
        [346, 818],
        [353, 818],
        [360, 818],
      ],
      stances: [
        [3.25, 7.5],
        [3.3, 7.5],
        [3.35, 7.5],
      ],
      bleeds: [
        [undefined, undefined],
        [undefined, undefined],
        [undefined, undefined],
      ],
    },
  ]);

  it("times Storm Blade as in game", () => {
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
        getWeapon(weaponName),
        withFollowUp("Storm Blade", " chain"),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack;
    };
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

  inGameCases([
    {
      name: "Prelate's Charge on a Heavy Great Stars",
      note: "Tested in game with 99 in every stat on the training dummy, one press: 2263 on a Heavy Great Stars +25 and 2834 on a Flame Art one. The fire's flat attack (added to the weapon's base attack, with its own 25% Faith scaling) does 198 a tick on Standard and Heavy, 221 on Flame Art, whose upgrades and scaling curve differ.",
      weapon: "Heavy Great Stars",
      ash: "Prelate's Charge",
      finalValue: 2263,
    },
    {
      name: "Prelate's Charge on a Flame Art Great Stars",
      note: "Tested in game with 99 in every stat on the training dummy, one press: 2263 on a Heavy Great Stars +25 and 2834 on a Flame Art one. The fire's flat attack (added to the weapon's base attack, with its own 25% Faith scaling) does 198 a tick on Standard and Heavy, 221 on Flame Art, whose upgrades and scaling curve differ.",
      weapon: "Flame Art Great Stars",
      ash: "Prelate's Charge",
      finalValue: 2834,
    },
  ]);

  inGameCases([
    {
      name: "Storm Stomp on a Bloody Longsword",
      note: "Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: one hit of 216 with 10 stance, 237 with the Enraged Divine Beast talisman",
      weapon: "Bloody Longsword",
      ash: "Storm Stomp",
      steps: [[216]],
      stances: [[10]],
    },
    {
      name: "Storm Stomp on a Bloody Longsword with the Enraged Divine Beast talisman",
      note: "Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: one hit of 216 with 10 stance, 237 with the Enraged Divine Beast talisman",
      weapon: "Bloody Longsword",
      ash: "Storm Stomp",
      buffs: ["Enraged Divine Beast"],
      steps: [[237]],
      stances: [[10]],
    },
  ]);

  it("splits Stormcaller into weapon and AoE chains", () => {
    // Each swing hits with the weapon or its whirlwind, not both (seen in game)
    expect(
      getAshChoices()
        .map(({ label }) => label)
        .filter((label) => label.startsWith("Stormcaller")),
    ).toEqual(["Stormcaller", "Stormcaller (AoE only chain)"]);
    const steps = (chain: string) => {
      const result = getAshAttack(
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

  inGameCases([
    {
      name: "Stormcaller on a Longsword",
      note: "Tested in game at +25 with 99 in every stat on the training dummy: on a Longsword 441, 453, and 472, then 478 and 490, then 508 and 582, with 12 stance for the first hit and 5 for the rest",
      weapon: "Longsword",
      ash: { ash: "Stormcaller", followUp: " chain" },
      steps: [
        [441, 453, 472],
        [478, 490],
        [508, 582],
      ],
      stances: [
        [12, 5, 5],
        [5, 5],
        [5, 5],
      ],
    },
    {
      name: "Stormcaller on a Bloody Longsword",
      note: "On a Bloody Longsword, the first hit's 88 blood loss (75% status motion value)",
      weapon: "Bloody Longsword",
      ash: { ash: "Stormcaller", followUp: " chain" },
      stepLimit: 1,
      hitStatuses: [[{ [AttackPowerType.BLEED]: 88 }, null, null]],
    },
    {
      name: "Stormcaller's whirlwinds on a Forked Hatchet",
      note: "The whirlwinds alone on a Forked Hatchet: 266, 273, and 284, then 288 and 296, then 191 twice, 5 stance each",
      weapon: "Forked Hatchet",
      ash: { ash: "Stormcaller", followUp: "AoE only chain" },
      steps: [
        [266, 273, 284],
        [288, 296],
        [191, 191],
      ],
      stances: [
        [5, 5, 5],
        [5, 5],
        [5, 5],
      ],
      hitStatuses: [
        [{}, {}, {}],
        [{}, {}],
        [{}, {}],
      ],
    },
    {
      name: "Stormcaller on a Quality Falchion on the NG+1 dummy",
      note: "On a Quality Falchion +25 (a curved sword) on the NG+1 dummy (log 2026-11-27 22-22-21): 539, 554 and 576, then 583 and 598, then 621 and 711, the same stance, and 10 stamina a swing but #3's last, 15 (30, 20 and 25 a step)",
      weapon: "Quality Falchion",
      ash: { ash: "Stormcaller", followUp: " chain" },
      enemy: { defense: 144.4, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [
        [539, 554, 576],
        [583, 598],
        [621, 711],
      ],
      stances: [
        [12, 5, 5],
        [5, 5],
        [5, 5],
      ],
      hitStatuses: [
        [{}, {}, {}],
        [{}, {}],
        [{}, {}],
      ],
    },
  ]);

  it("times Stormcaller on a Quality Falchion as in game", () => {
    const result = getAshAttack(
      getWeapon("Quality Falchion"),
      withFollowUp("Stormcaller", " chain"),
      false,
    );
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const falchion = result.attack;
    // On a Quality Falchion +25 (a curved sword) on the NG+1 dummy (log 2026-11-27 22-22-21): 539, 554 and 576, then 583 and 598, then 621 and 711, the same stance, and 10 stamina a swing but #3's last, 15 (30, 20 and 25 a step)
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

  inGameCases([
    {
      name: "Swift Slash uncharged on a Blood Backhand Blade",
      note: "Tested in game on a Blood Backhand Blade +25 with 99 in every stat on the training dummy: uncharged 518 and 712 with 5 stance each, charged 602 with 15 stance and 965 with 5, 118 blood loss each; with the Godfrey Icon, charged 692 and 965, and with it and the Shard of Alexander 1760 in all, uncharged 1308 with the Shard (skill buffs don't boost the second slash)",
      weapon: "Blood Backhand Blade",
      ash: { ash: "Swift Slash", followUp: "Uncharged" },
      steps: [[518, 712]],
      stances: [[5, 5]],
      bleeds: [[117, 117]],
    },
    {
      name: "Swift Slash charged on a Blood Backhand Blade",
      note: "Tested in game on a Blood Backhand Blade +25 with 99 in every stat on the training dummy: uncharged 518 and 712 with 5 stance each, charged 602 with 15 stance and 965 with 5, 118 blood loss each; with the Godfrey Icon, charged 692 and 965, and with it and the Shard of Alexander 1760 in all, uncharged 1308 with the Shard (skill buffs don't boost the second slash)",
      weapon: "Blood Backhand Blade",
      ash: { ash: "Swift Slash", followUp: "Charged" },
      steps: [[602, 965]],
      stances: [[15, 5]],
      bleeds: [[117, 117]],
    },
    {
      name: "Swift Slash charged on a Blood Backhand Blade with the Godfrey Icon",
      note: "Tested in game on a Blood Backhand Blade +25 with 99 in every stat on the training dummy: uncharged 518 and 712 with 5 stance each, charged 602 with 15 stance and 965 with 5, 118 blood loss each; with the Godfrey Icon, charged 692 and 965, and with it and the Shard of Alexander 1760 in all, uncharged 1308 with the Shard (skill buffs don't boost the second slash)",
      weapon: "Blood Backhand Blade",
      ash: { ash: "Swift Slash", followUp: "Charged" },
      buffs: ["Godfrey Icon"],
      hits: [692, 965],
    },
    {
      name: "Swift Slash charged on a Blood Backhand Blade with the Godfrey Icon and the Shard of Alexander",
      note: "Tested in game on a Blood Backhand Blade +25 with 99 in every stat on the training dummy: uncharged 518 and 712 with 5 stance each, charged 602 with 15 stance and 965 with 5, 118 blood loss each; with the Godfrey Icon, charged 692 and 965, and with it and the Shard of Alexander 1760 in all, uncharged 1308 with the Shard (skill buffs don't boost the second slash) Both ×1.15s are attackRates: ×1.3225 kept as ×1.32 (getAttackRates), so 795",
      weapon: "Blood Backhand Blade",
      ash: { ash: "Swift Slash", followUp: "Charged" },
      buffs: ["Godfrey Icon", "Shard of Alexander"],
      allTotal: 1760,
    },
    {
      name: "Swift Slash uncharged on a Blood Backhand Blade with the Shard of Alexander",
      note: "Tested in game on a Blood Backhand Blade +25 with 99 in every stat on the training dummy: uncharged 518 and 712 with 5 stance each, charged 602 with 15 stance and 965 with 5, 118 blood loss each; with the Godfrey Icon, charged 692 and 965, and with it and the Shard of Alexander 1760 in all, uncharged 1308 with the Shard (skill buffs don't boost the second slash)",
      weapon: "Blood Backhand Blade",
      ash: { ash: "Swift Slash", followUp: "Uncharged" },
      buffs: ["Shard of Alexander"],
      allTotal: 1308,
    },
    {
      name: "Swift Slash uncharged on a Keen Reverse-Bladed Sword on the NG+1 dummy",
      note: "And with er-logger on a Keen Reverse-Bladed Sword +25, one-handed, on the NG+1 dummy (log 2026-11-27 22-28-06): uncharged 452 then 631, charged 528 (15 stance) then 894, 5 stance otherwise, all as here; 30 and 50 stamina. Frames from L2: uncharged, the slash 33-35 and the vacuum 60-61 (31 and 61 here); charged, the slash 63-64, 6 frames into its window (58 here), and the vacuum 83-84 (84). One charged slash missed and only its vacuum hit, so the dummy was at the edge of its reach, which may be why it landed later than on the Backhand Blade. B mashed, a roll 80 frames after L2 uncharged, 112-114 charged (79 and 112 here)",
      weapon: "Keen Reverse-Bladed Sword",
      ash: { ash: "Swift Slash", followUp: "Uncharged" },
      enemy: { defense: 144.4, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [[452, 631]],
      stances: [[5, 5]],
    },
    {
      name: "Swift Slash charged on a Keen Reverse-Bladed Sword on the NG+1 dummy",
      note: "And with er-logger on a Keen Reverse-Bladed Sword +25, one-handed, on the NG+1 dummy (log 2026-11-27 22-28-06): uncharged 452 then 631, charged 528 (15 stance) then 894, 5 stance otherwise, all as here; 30 and 50 stamina. Frames from L2: uncharged, the slash 33-35 and the vacuum 60-61 (31 and 61 here); charged, the slash 63-64, 6 frames into its window (58 here), and the vacuum 83-84 (84). One charged slash missed and only its vacuum hit, so the dummy was at the edge of its reach, which may be why it landed later than on the Backhand Blade. B mashed, a roll 80 frames after L2 uncharged, 112-114 charged (79 and 112 here)",
      weapon: "Keen Reverse-Bladed Sword",
      ash: { ash: "Swift Slash", followUp: "Charged" },
      enemy: { defense: 144.4, physicalNegation: { slash: -10, strike: -20, pierce: -30 } },
      steps: [[528, 894]],
      stances: [[15, 5]],
    },
  ]);

  it("times Swift Slash as in game", () => {
    // Tested in game on a Keen Backhand Blade +25, two-handed, with 99 in every stat on the NG+1
    // training dummy (144.4 defense): uncharged 471 then 657, charged 550 then 919 (both as here).
    // The slash landed 36 frames after L2 tapped, 61 charged (31 and 58 here: 3-5 frames after its
    // window opens), and the vacuum 60 and 84 (61 and 84: measured, HIT_TIME_FITS)
    const keen = getWeapon("Keen Backhand Blade");
    const hitFrames = (followUp: string) => {
      const result = getAshAttack(keen, withFollowUp("Swift Slash", followUp), true);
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
    for (const [followUp, stamina, hits, roll] of [
      ["Uncharged", 30, [31, 61], 79],
      ["Charged", 50, [58, 84], 112],
    ] as const) {
      const result = getAshAttack(reverse, withFollowUp("Swift Slash", followUp), false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const step = result.attack.stepTimes![0];
      expect({
        stamina: result.attack.stamina,
        hits: step.hitTimes!.map((time) => Math.round(time! * 60)),
        roll: Math.round(step.roll! * 60),
      }).toEqual({ stamina: [stamina], hits, roll });
    }
  });

  inGameCases([
    {
      name: "Sword Dance on a Bloody Longsword",
      note: "A single chain entry. Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: 673 twice with 6 stance, then 861 with 7.5, with 88, 118, and 118 blood loss; with the Shard of Alexander 774 twice, then 991",
      weapon: "Bloody Longsword",
      ash: { ash: "Sword Dance", followUp: " chain" },
      steps: [[673, 673], [861]],
      stances: [[6, 6], [7.5]],
      bleeds: [[88, 117], [117]],
    },
    {
      name: "Sword Dance on a Bloody Longsword with the Shard of Alexander",
      note: "A single chain entry. Tested in game on a Bloody Longsword +25 with 99 in every stat on the training dummy: 673 twice with 6 stance, then 861 with 7.5, with 88, 118, and 118 blood loss; with the Shard of Alexander 774 twice, then 991",
      weapon: "Bloody Longsword",
      ash: { ash: "Sword Dance", followUp: " chain" },
      buffs: ["Shard of Alexander"],
      steps: [[774, 774], [991]],
    },
  ]);

  it("lists Sword Dance as a single chain entry", () => {
    expect(getAshChoices().filter(({ label }) => label.startsWith("Sword Dance"))).toEqual([
      { value: withFollowUp("Sword Dance", " chain"), label: "Sword Dance" },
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
    const dancers = (gameBuffs() as Buff[]).filter(
      (buff) => buff.kind === "armor" && buff.name.startsWith("Dancer's "),
    );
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

  inGameCases([
    {
      name: "The Poison Flower Blooms Twice with the Shattered Stone Talisman on a Longsword",
      note: "With the Shattered Stone Talisman (×1.1 for kicks and stomps): 842 and 330 (tested in game)",
      weapon: "Longsword",
      ash: { ash: "The Poison Flower Blooms Twice", followUp: "Unafflicted target" },
      enemy: { defense: 123.2, hp: 74212 },
      buffs: ["Shattered Stone Talisman"],
      steps: [[842, 330]],
    },
    {
      name: "The Poison Flower Blooms Twice on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy: the kick 765 with 11 stance and 160 scarlet rot, and the projectile 300 with 9. On a poisoned or rotted target the kick does 5% of its max HP plus 250 instead of the rot (3960 on the dummy's 74212 HP), about 5025 in all in game.",
      weapon: "Longsword",
      ash: { ash: "The Poison Flower Blooms Twice", followUp: "Unafflicted target" },
      enemy: { defense: 123.2, hp: 74212 },
      hitProps: [
        [
          { damage: 765, stance: 11, status: { [AttackPowerType.SCARLET_ROT]: 160 } },
          { damage: 300, stance: 9, status: {} },
        ],
      ],
    },
    {
      name: "The Poison Flower Blooms Twice on a poisoned or rotted Longsword target",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy: the kick 765 with 11 stance and 160 scarlet rot, and the projectile 300 with 9. On a poisoned or rotted target the kick does 5% of its max HP plus 250 instead of the rot (3960 on the dummy's 74212 HP), about 5025 in all in game.",
      weapon: "Longsword",
      ash: { ash: "The Poison Flower Blooms Twice", followUp: "Poisoned or rotted target" },
      enemy: { defense: 123.2, hp: 74212 },
      finalValue: 5025,
    },
  ]);

  inGameCases([
    {
      name: "The Poison Flower Blooms Twice on a poisoned or rotted target on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy: the kick 765 with 11 stance and 160 scarlet rot, and the projectile 300 with 9. On a poisoned or rotted target the kick does 5% of its max HP plus 250 instead of the rot (3960 on the dummy's 74212 HP), about 5025 in all in game.",
      weapon: "Longsword",
      ash: { ash: "The Poison Flower Blooms Twice", followUp: "Poisoned or rotted target" },
      enemy: { defense: 123.2, hp: 74212 },
      finalValue: 5025,
      extra: ({ build }) => {
        expect(build.attackStatus?.[AttackPowerType.SCARLET_ROT]).toBeFalsy();
      },
    },
  ]);

  it("lists The Poison Flower Blooms Twice by its targets", () => {
    expect(
      getAshChoices()
        .map(({ label }) => label)
        .filter((label) => label.startsWith("The Poison Flower")),
    ).toEqual([
      "The Poison Flower Blooms Twice (Unafflicted target)",
      "The Poison Flower Blooms Twice (Poisoned or rotted target)",
    ]);
  });

  ng1DummyCases([
    {
      name: "The Poison Flower Blooms Twice on an Occult Iron Greatsword",
      note: "On an Occult Iron Greatsword +25 on the NG+1 dummy (er-logger, 2026-11-28 15-43-41, four casts, no armor or talismans): the kick 972 with 11 stance and 160 rot, 70-71 frames into the animation (76-77 in two casts, late in its window, 70 to 80), the wave 287 with 9 at 82-83 (87 after a late kick), 43 stamina at 70. On the rotted dummy: 972 and no rot, then the bonus 12992 a frame after the kick (71 here), then 287. The wave missed the cast whose kick set off the rot (see data/in-game-tests.md). A roll buffered 13 frames ahead came 121 frames after L2 (120 here)",
      weapon: "Occult Iron Greatsword",
      ash: { ash: "The Poison Flower Blooms Twice", followUp: "Unafflicted target" },
      hitProps: [
        [
          { damage: 972, stance: 11, status: { [AttackPowerType.SCARLET_ROT]: 160 } },
          { damage: 287, stance: 9, status: {} },
        ],
      ],
      stamina: [43],
      hitFrames: [[72, 84]],
      rolls: [120],
    },
    {
      name: "The Poison Flower Blooms Twice on a poisoned or rotted target",
      note: "On an Occult Iron Greatsword +25 on the NG+1 dummy (er-logger, 2026-11-28 15-43-41, four casts, no armor or talismans): the kick 972 with 11 stance and 160 rot, 70-71 frames into the animation (76-77 in two casts, late in its window, 70 to 80), the wave 287 with 9 at 82-83 (87 after a late kick), 43 stamina at 70. On the rotted dummy: 972 and no rot, then the bonus 12992 a frame after the kick (71 here), then 287. The wave missed the cast whose kick set off the rot (see data/in-game-tests.md). A roll buffered 13 frames ahead came 121 frames after L2 (120 here)",
      weapon: "Occult Iron Greatsword",
      ash: { ash: "The Poison Flower Blooms Twice", followUp: "Poisoned or rotted target" },
      // The bonus is HP damage, in the total rather than the hit
      hitProps: [[{ damage: 972, stance: 11, status: {} }, { damage: 287 }, {}]],
      finalValue: 972 + 287 + 12992,
      hitFrames: [[72, 84, 73]],
    },
  ]);

  inGameCases([
    {
      name: "Thunderbolt on a Longsword",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy: the bolt 554 with 5 stance, 621 with the Lightning Scorpion Charm (×1.12 lightning) Its first cast, then its recast (the same bolt)",
      weapon: "Longsword",
      ash: "Thunderbolt",
      steps: [[554], [554]],
      stances: [[5], [5]],
    },
    {
      name: "Thunderbolt on a Longsword with the Lightning Scorpion Charm",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy: the bolt 554 with 5 stance, 621 with the Lightning Scorpion Charm (×1.12 lightning)",
      weapon: "Longsword",
      ash: "Thunderbolt",
      buffs: ["Lightning Scorpion Charm"],
      steps: [[621], [621]],
      stances: [[5], [5]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Thunderbolt's recast",
      note: "On a Lightning Iron Greatsword +25, one handed, on the NG+1 dummy (log 2026-11-28 15-52-52, L2 mashed: a cast and three recasts, then a cast alone): each bolt 771 with 5 stance, 10 stamina at its window. Mashing L2 recasts it as 40010 (ANIMATION_SEQUENCES), again and again: 40010 starts 116 frames after the first cast's press (L2 pressed at 113, buffered), then 85-86 after the last recast started; the bolt 75-77 frames after the first cast's animation starts (74 here: it falls from the sky), 77-79 from the press (76 here), and 44 after the recast's (42 here; 46 from its press, 44 here). Rolled out 80 frames into a recast's animation, at its roll cancel",
      weapon: "Lightning Iron Greatsword",
      ash: "Thunderbolt",
      hits: [[[771, 5]], [[771, 5]]],
      stamina: [10, 10],
      hitFrames: [[76], [44]],
      cycles: [116, 86],
    },
  ]);

  inGameCases([
    {
      name: "Troll's Roar on Great Stars",
      note: "One chain entry: the roar, then the R2. The inner and outer roars hit one or the other, so only the inner one counts, and so do the R2's direct hit and shockwave, so only the direct hit counts. Tested in game on Great Stars +25 with 99 in every stat on the training dummy: the roar 953, then the R2's direct hit 1226 (or its shockwave 506).",
      weapon: "Great Stars",
      ash: { ash: "Troll's Roar", followUp: " chain" },
      steps: [[953], [1226]],
    },
  ]);

  it("lists Troll's Roar as one chain entry", () => {
    expect(
      getAshChoices()
        .map(({ label }) => label)
        .filter((label) => label.startsWith("Troll's Roar")),
    ).toEqual(["Troll's Roar"]);
  });

  ng1DummyCases([
    {
      name: "Troll's Roar on a Fire Giant-Crusher",
      note: "Fire Giant-Crusher +25, one handed, on the NG+1 dummy (log 2026-11-28 16-26-10, four roars, two R2s): the roar 1264 with 40 stance for 38 stamina, 86-88 frames after L2 (84-85 into its animation); the R2 1882 with 45 for 51, 103 frames into its animation. Mashed, by wall clock (the log's frame count dropped a few frames here): a recast started 156 frames after the last cast's animation (156 here, at its L2 cancel plus the press's delay), the R2 129-130 after the roar's (130), and L2 in the R2 the next roar 184 after it (185). 22 FP a roar (not modeled)",
      weapon: "Fire Giant-Crusher",
      ash: { ash: "Troll's Roar", followUp: " chain" },
      hits: [[[1264, 40]], [[1882, 45]]],
      stamina: [38, 51],
      hitFrames: [[86], [105]],
      cycles: [130, 185],
    },
  ]);

  inGameCases([
    {
      name: "Unsheathe's R1 on an Uchigatana",
      note: "Tested in game on an Uchigatana +25 with 99 in every stat on the training dummy: the R1 1109 with 15 stance, the R2 1430 with 30, and 45 blood loss each",
      weapon: "Uchigatana",
      ash: { ash: "Unsheathe", followUp: "R1" },
      steps: [[1109]],
      stances: [[15]],
      bleeds: [[45]],
    },
    {
      name: "Unsheathe's R2 on an Uchigatana",
      note: "Tested in game on an Uchigatana +25 with 99 in every stat on the training dummy: the R1 1109 with 15 stance, the R2 1430 with 30, and 45 blood loss each",
      weapon: "Uchigatana",
      ash: { ash: "Unsheathe", followUp: "R2" },
      steps: [[1430]],
      stances: [[30]],
      bleeds: [[45]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Unsheathe on a Nagakiba",
      note: "Nagakiba +25, one handed, on the NG+1 dummy (log 2026-11-28 16-34-57, four R1s and four R2s): the R1 1189 with 15 stance and 45 blood loss 28-29 frames after its press (27 into its animation; 28 here, 26), 27 stamina (the first R1, the log's first attack, cost none); the R2 1534 with 30 and 45, 32-33 after it (30-31 in; 32 here), 45 stamina. With L2 held, back in the stance 101 frames after the R1 (102 here) and 116 after the R2 (116). Rolls out (the roll's stamina) 64 after the R1 (64) and 76 after the R2 (76). Out of a fresh stance, an R1 pressed 13 frames after L2 started 19 after it (not modeled: the stance's lead is the press's delay only). 10 FP an R1, 15 an R2 (not modeled)",
      weapon: "Nagakiba",
      ash: { ash: "Unsheathe", followUp: "R1" },
      status: [AttackPowerType.BLEED],
      hits: [[[1189, 15, 45]]],
      stamina: [27],
      hitFrames: [[28]],
      cycles: [102],
      rolls: [64],
      and: [
        {
          weapon: "Nagakiba",
          ash: { ash: "Unsheathe", followUp: "R2" },
          status: [AttackPowerType.BLEED],
          hits: [[[1534, 30, 45]]],
          stamina: [45],
          hitFrames: [[32]],
          cycles: [116],
          rolls: [76],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Vacuum Slice on an Uchigatana",
      note: "Tested in game on an Uchigatana +25 with 99 in every stat on the training dummy: the slash 385 with 7.5 stance and 45 blood loss, and the projectile 1029 with 20 stance",
      weapon: "Uchigatana",
      ash: "Vacuum Slice",
      steps: [[385, 1029]],
      stances: [[7.5, 20]],
      bleeds: [[45, undefined]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Vacuum Slice on a Quality Watchdog's Greatsword",
      note: "On a Quality Watchdog's Greatsword +25, one handed, 99 in every stat on the NG+1 dummy, no buffs (log 2026-11-28 16-45-56): the slash 583 with 9 stance 74 frames after L2, the vacuum 1111 with 20 stance at 76, 26 stamina at 75. Re-used, its next animation started 146 frames after the first's (147 here), and hit 1 frame later in it (73 and 75); a roll after the re-use started 130 frames into its animation (128 here: 130 from the press)",
      weapon: "Watchdog's Quality Greatsword",
      ash: "Vacuum Slice",
      hits: [
        [
          [583, 9],
          [1111, 20],
        ],
      ],
      stamina: [26],
      hitFrames: [[74, 76]],
      cycles: [147],
      rolls: [130],
    },
  ]);

  inGameCases([
    {
      name: "Wall of Sparks uncharged on a Firespark Perfume Bottle",
      note: "Tested in game on a Firespark Perfume Bottle +25 with 99 in every stat on the training dummy: 245, 490, 735, or 989 in all, explosions of 245 (1 to 4) and the odd spark of 9, so 1 explosion counts, with a note; charged, its explosions do the same. Tapped (uncharged), it costs 20 stamina, its explosion lands 137 frames after L2, and it's used again every 137 (136 here); charged, it costs 30, its explosion lands 174 frames after L2, and it's used again every 214 (only its first wall's explosions reached the dummy up close: its second's 165 lands farther out, seen from a distance, though hard to get to hit)",
      weapon: "Firespark Perfume Bottle",
      ash: { ash: "Wall of Sparks", followUp: "Uncharged" },
      steps: [[245]],
      stances: [[1.2]],
      finalValue: 245,
      attackNote: /^Counts a single explosion: it can do more, and some sparks$/,
    },
    {
      name: "Wall of Sparks charged on a Firespark Perfume Bottle",
      note: "Tested in game on a Firespark Perfume Bottle +25 with 99 in every stat on the training dummy: 245, 490, 735, or 989 in all, explosions of 245 (1 to 4) and the odd spark of 9, so 1 explosion counts, with a note; charged, its explosions do the same. Tapped (uncharged), it costs 20 stamina, its explosion lands 137 frames after L2, and it's used again every 137 (136 here); charged, it costs 30, its explosion lands 174 frames after L2, and it's used again every 214 (only its first wall's explosions reached the dummy up close: its second's 165 lands farther out, seen from a distance, though hard to get to hit)",
      weapon: "Firespark Perfume Bottle",
      ash: { ash: "Wall of Sparks", followUp: "Charged" },
      steps: [[245]],
      stances: [[1.2]],
      attackNote: /second, farther wall/,
    },
  ]);

  it("times Wall of Sparks as in game", () => {
    // Tested in game on a Firespark Perfume Bottle +25 with 99 in every stat on the training dummy:
    // 245, 490, 735, or 989 in all, explosions of 245 (1 to 4) and the odd spark of 9, so 1 explosion
    // counts, with a note; charged, its explosions do the same. Tapped (uncharged), it costs 20
    // stamina, its explosion lands 137 frames after L2, and it's used again every 137 (136 here);
    // charged, it costs 30, its explosion lands 174 frames after L2, and it's used again every 214
    // (only its first wall's explosions reached the dummy up close: its second's 165 lands farther out,
    // seen from a distance, though hard to get to hit)
    const weapon = getWeapon("Firespark Perfume Bottle");
    const build = (label: string) => {
      const result = getAshAttack(weapon, withFollowUp("Wall of Sparks", label), false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      const frames = (time: number) => Math.round(time * 60);
      return {
        stamina: result.attack.stamina,
        hitTimes: result.attack.stepTimes!.map((step) =>
          step.hitTimes!.map((time) => frames(time!)),
        ),
        cycleTimes: result.attack.cycleTimes!.map(frames),
      };
    };
    expect(build("Uncharged")).toMatchObject({
      stamina: [20],
      hitTimes: [[137]],
      cycleTimes: [136],
    });
    expect(build("Charged")).toMatchObject({
      stamina: [30],
      hitTimes: [[174]],
      cycleTimes: [214],
    });
  });

  ng1DummyCases([
    {
      name: "Wall of Sparks on a Chilling Perfume Bottle",
      note: "On a Chilling Perfume Bottle +25, one handed, 99 in every stat on the NG+1 dummy, no buffs (log 2026-11-28 16-51-36, frames by wall clock): explosions of 249 with 1.2 stance and 30 frost (2 to 4 a cast), sparks of 8 with 11 frost; frostbite (×1.2) made later ones 299 and 10. Tapped, it costs 20 stamina, its release (40001) starts 38 frames into its start (36 here), the first explosion lands 137 frames after L2 (twice; 135 once when re-used), and a mashed roll started 100 frames into the release, 139 from the press (136 here); charged, it costs 30 and its explosions are the same (only the first wall's reach the dummy), the first landing 171 to 173 frames after L2 (174 here), and it's used again 214 frames after the last cast's animation started",
      weapon: "Chilling Perfume Bottle",
      ash: { ash: "Wall of Sparks", followUp: "Uncharged" },
      status: [AttackPowerType.FROST],
      hits: [[[249, 1.2, 30]]],
      stamina: [20],
      hitFrames: [[137]],
      rolls: [136],
      and: [
        {
          weapon: "Chilling Perfume Bottle",
          ash: { ash: "Wall of Sparks", followUp: "Charged" },
          hits: [[[249, 1.2]]],
          stamina: [30],
          hitFrames: [[174]],
          cycles: [214],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Waves of Darkness on Great Stars",
      note: "One chain entry. Tested in game on Great Stars +25 with 99 in every stat on the training dummy: 822, 352, then the waves' three rings 590 each (2944), then the R2 953",
      weapon: "Great Stars",
      ash: { ash: "Waves of Darkness", followUp: " chain" },
      steps: [[822, 352, 590, 590, 590], [953]],
    },
  ]);

  it("lists Waves of Darkness as one chain entry and matches its logs", () => {
    expect(
      getAshChoices()
        .map(({ label }) => label)
        .filter((label) => label.startsWith("Waves of Darkness")),
    ).toEqual(["Waves of Darkness"]);
  });

  ng1DummyCases([
    {
      name: "Waves of Darkness on a Magic Giant-Crusher",
      note: "Logged with er-logger on a Magic Giant-Crusher +25, one handed (2026-11-28 16-56-52, 6 casts, 3 with the R2): 1448 (7.5 stance) 73-75 frames into L2's animation, 475 (4.5) 105-107, the waves 680 (8) each at 114-115, 163-165 and 246-249 (fitted on a Greataxe: 116, 165, 248). 45 stamina at 73-75 and 38 at 105 (83). The R2 starts 137-138 frames into L2's animation (its R2 cancel's 136 plus 2) and hits 1387 (7.5) 52-54 frames into its own, 8-10 into its window (fitted), 45 stamina at 44. Rolled out 162 frames into L2's animation and 122 into the R2's (their roll cancels' 160 and 120, plus 2). 16 FP for L2, 5 for the R2 (not modeled)",
      weapon: "Magic Giant-Crusher",
      ash: { ash: "Waves of Darkness", followUp: " chain" },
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
    },
  ]);

  it("names shields', staves', and seals' default skill", () => {
    // Skill 10 is "No Skill"; the DLC's text has a "DLC dummy" placeholder for it, which isn't used
    for (const name of ["Glintstone Staff", "Finger Seal", "Kite Shield"]) {
      expect(ashes.weapons[name]?.skill).toBe("No Skill");
    }
    const seal = getAshAttack(getWeapon("Finger Seal"), "No Skill", false);
    expect(seal).toEqual({ unavailableReason: "No skill" });
  });

  it("does nothing with a skill whose weapon's requirements aren't met", () => {
    // A Longsword needs 10 Strength: a skill can't be used below that (its damage is 0), so the
    // optimizer levels Strength to meet it first
    const longsword = getWeapon("Longsword");
    const claw = getAshAttack(longsword, "Lion's Claw", false);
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

  inGameCases([
    {
      name: "the Smithscript Shield's Discus Hurl",
      note: "Tested in game with 99 in every stat on the training dummy The Smithscript Shield's Discus Hurl (+25): 263 and 627, 5 stance each",
      weapon: "Smithscript Shield",
      ash: "Discus Hurl",
      hits: [263, 627],
      stance: [5, 5],
      hitStatuses: [[{}, {}]],
    },
    {
      name: "the Coil Shield's Viper Bite",
      note: "Tested in game with 99 in every stat on the training dummy The Coil Shield's Viper Bite (+10): 638, 11 stance, and 322 poison",
      weapon: "Coil Shield",
      ash: "Viper Bite",
      hits: [638],
      stance: [11],
      hitStatuses: [[{ [AttackPowerType.POISON]: 322 }]],
    },
    {
      name: "the Visage Shield's Tongues of Fire",
      note: "Tested in game with 99 in every stat on the training dummy The Visage Shield's Tongues of Fire (+10): 501 and 13 stance each breath",
      weapon: "Visage Shield",
      ash: "Tongues of Fire",
      hits: [501],
      stance: [13],
      hitStatuses: [[{}]],
    },
    {
      name: "the Erdtree Greatshield's Golden Retaliation on Rennala's second phase",
      note: "The Erdtree Greatshield's Golden Retaliation (+10) on Rennala's second phase (109.3 defense, 40% holy negation): its projectile's 831; its explosion is shown, not counted",
      weapon: "Erdtree Greatshield",
      ash: "Golden Retaliation",
      enemy: {
        defense: 109.3,
        negation: [0, 0, 0, 0, 40],
        physicalNegation: { standard: -10, slash: 0, strike: -10, pierce: -10 },
      },
      hits: [831, 498],
      hitProps: [
        [
          { kind: "Projectile", notCounted: false },
          { kind: "Explosion", notCounted: true },
        ],
      ],
    },
    {
      name: "the Verdigris Greatshield's Moore's Charge",
      note: "Tested in game with 99 in every stat on the training dummy The Verdigris Greatshield's Moore's Charge only does stance damage: 30 charged",
      weapon: "Verdigris Greatshield",
      ash: "Moore's Charge",
      hits: [0, 0, 0, 0, 0, 0],
    },
    {
      name: "the Madding Hand's Madding Spear-Hand Strike",
      note: "Tested in game with 99 in every stat on the training dummy The Madding Hand's Madding Spear-Hand Strike (+10): 730 and 15 stance (its 305 madness untested)",
      weapon: "Madding Hand",
      ash: "Madding Spear-Hand Strike",
      steps: [[730]],
      stances: [[15]],
    },
    {
      name: "the Golden Lion Shield's Roaring Bash",
      note: "Tested in game with 99 in every stat on the training dummy The Golden Lion Shield's Roaring Bash (+10): 467, its first strike alone",
      weapon: "Golden Lion Shield",
      ash: "Roaring Bash",
      steps: [[467]],
    },
  ]);

  it("times shields' own skills as in game", () => {
    // Tested in game with 99 in every stat on the training dummy
    // The Visage Shield's Tongues of Fire, held: a breath every 60.75 frames (measured; its first 87
    // after L2), each pass of its loop starting with one
    const tongues = getAshAttack(getWeapon("Visage Shield"), "Tongues of Fire", false);
    if (!("attack" in tongues)) throw new Error(tongues.unavailableReason);
    expect(tongues.attack.stepTimes![0].hits).toEqual([0]);
    expect(tongues.attack.cycleTimes![0] * 60).toBeCloseTo(60.75, 0);
    // The Shield of Night's Revenge of the Night, and its guard counter on its own, which only does
    // its bigger hit (tested in game: damage and stance right)
    const night = getAshAttacks(getWeapon("Shield of Night"), "", false);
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
    // The Verdigris Greatshield's Moore's Charge only does stance damage: 30 charged
    const moore = getAshAttack(getWeapon("Verdigris Greatshield"), "", false);
    if (!("attack" in moore)) throw new Error(moore.unavailableReason);
    expect(
      moore.attack.steps
        .flat()
        .reduce((total, hit) => total + (moore.attack.stanceBase * hit.stanceMotionValue) / 100, 0),
    ).toBeCloseTo(30);
    // Its hits from its animation, matched by their stance: 72 to 152 frames after L2 (71 to 151 in
    // game), used again every 198 (as in game)
    expect(moore.attack.stepTimes![0].hits.map((time) => Math.round(time * 60))).toEqual([
      72, 86, 100, 114, 150, 152,
    ]);
    expect(Math.round(moore.attack.cycleTimes![0] * 60)).toBe(198);
  });

  inGameCases([
    {
      name: "the Igon's Greatbow's Igon's Drake Hunt with Igon's Harpoons",
      note: "The Igon's Greatbow's Igon's Drake Hunt with Igon's Harpoons does 1213 to the dummy (tested in game at +25 with 99 in every stat): its 155%, and the bow's ×1.2 physical for the harpoon's category 135",
      weapon: "Igon's Greatbow",
      ammo: "Igon's Harpoon",
      ash: "Igon's Drake Hunt",
      twoHanding: true,
      hits: [1213],
    },
    {
      name: "Through and Through on the Golem Greatbow with Great Arrows",
      note: "Through and Through on the Golem Greatbow +10 with Great Arrows: 1091 (tested in game)",
      weapon: "Golem Greatbow",
      ammo: "Great Arrow",
      ash: "Through and Through",
      twoHanding: true,
      hits: [1091],
    },
    {
      name: "Enchanted Shot on the Albinauric Bow with Bloodbone Arrows",
      note: "Enchanted Shot on the Albinauric Bow +25 with Bloodbone Arrows does 418 and 82 blood loss (tested in game, 99 in every stat)",
      weapon: "Albinauric Bow",
      ammo: "Bloodbone Arrow",
      ash: "Enchanted Shot",
      twoHanding: true,
      stepLimit: 1,
      hits: [418],
      bleeds: [[82]],
    },
  ]);

  it("has bows' skills, firing their ammunition", () => {
    const steps = (weaponName: string, choice: string) => {
      const result = getAshAttack(getWeapon(weaponName), choice, false);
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
    const radahn = getAshAttack(getWeapon("Lion Greatbow"), "Radahn's Rain", false);
    if (!("attack" in radahn)) throw new Error(radahn.unavailableReason);
    const landed = radahn.attack.stepTimes![0].hitTimes!.map((time) => Math.round(time! * 60));
    expect([landed[0], landed[15]]).toEqual([168, 249]);
    // Rain of Arrows' land 133 to 176 frames after the press on a Longbow
    const rain = getAshAttack(getWeapon("Longbow"), "Rain of Arrows", false);
    if (!("attack" in rain)) throw new Error(rain.unavailableReason);
    const rainHits = rain.attack.stepTimes![0].hitTimes!.map((time) => Math.round(time! * 60));
    expect([rainHits[0], rainHits[11]]).toEqual([133, 176]);
    // It costs 50 stamina on a Longbow, its behavior's (tested in game), but nothing on a Greatbow,
    // whose version's behavior costs 0 (also tested)
    expect(rain.attack.stamina).toEqual([50]);
    const greatbowRain = getAshAttack(getWeapon("Greatbow"), "Rain of Arrows", false);
    if (!("attack" in greatbowRain)) throw new Error(greatbowRain.unavailableReason);
    expect(greatbowRain.attack.stamina).toBeUndefined();
    const ammo: AmmoGroup[] = gameAmmo();
    // Some ammunition fires a skill differently: Rancor Shot with Bloodbone Arrows builds up 45% of
    // their blood loss, 75% with others (tested in game on the Bone Bow +25: 24 of a shot's 55)
    const rancor = (arrowName: string) => {
      const bow = withAmmo(
        getWeapon("Bone Bow"),
        ammo.find((group) => group.names.includes(arrowName))!,
      );
      const result = getAshAttack(bow, "Rancor Shot", false);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack.steps[0][0].statusMotionValue;
    };
    expect([rancor("Bloodbone Arrow"), rancor("Arrow")]).toEqual([45, 75]);
    // The Repeating Crossbow's Repeating Fire fires 12 bolts at 59% of their attack
    expect(
      steps("Repeating Crossbow", "Repeating Fire")
        .flat()
        .map((hit) => hit.motionValue),
    ).toEqual(Array(12).fill(59));
    // Readied each time: its first bolt 104 frames after L2, its last 186 (measured in game: 104, and
    // 28 to 110 frames after its R1)
    const repeating = getAshAttack(getWeapon("Repeating Crossbow"), "Repeating Fire", false);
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
    const spit = getAshAttack(getWeapon("One-Eyed Shield"), "Flame Spit", false);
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
      const result = getAshAttack(getWeapon(weaponName), choice, false);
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

  it("lists Wild Strikes as a loop and each follow-up on its own", () => {
    // A loop, offered on its own and each follow-up on its own
    expect(
      getAshChoices()
        .map(({ label }) => label)
        .filter((label) => label.startsWith("Wild Strikes")),
    ).toEqual(["Wild Strikes", "Wild Strikes (R1 follow-up)", "Wild Strikes (R2 follow-up)"]);
  });

  inGameCases([
    {
      name: "Wild Strikes's loop on a Brick Hammer",
      note: "Tested in game on a Brick Hammer +25 with 99 in every stat on the training dummy: the loop's swings 666 and 717, the R1 225 and 983, and the R2 219 and 1296",
      weapon: "Brick Hammer",
      ash: "Wild Strikes",
      steps: [[666, 717]],
    },
    {
      name: "Wild Strikes's R1 on a Brick Hammer",
      note: "Tested in game on a Brick Hammer +25 with 99 in every stat on the training dummy: the loop's swings 666 and 717, the R1 225 and 983, and the R2 219 and 1296",
      weapon: "Brick Hammer",
      ash: { ash: "Wild Strikes", followUp: "R1" },
      steps: [[225, 983]],
    },
    {
      name: "Wild Strikes's R2 on a Brick Hammer",
      note: "Tested in game on a Brick Hammer +25 with 99 in every stat on the training dummy: the loop's swings 666 and 717, the R1 225 and 983, and the R2 219 and 1296",
      weapon: "Brick Hammer",
      ash: { ash: "Wild Strikes", followUp: "R2" },
      steps: [[219, 1296]],
    },
    {
      name: "Wild Strikes's loop on a Quality Scimitar",
      note: "Also right in game on a Quality Scimitar +25: the swings 688 and 644, the R1 228 and 1021, and the R2 228 and 1355",
      weapon: "Quality Scimitar",
      ash: "Wild Strikes",
      steps: [[688, 644]],
    },
    {
      name: "Wild Strikes's R1 on a Quality Scimitar",
      note: "Also right in game on a Quality Scimitar +25: the swings 688 and 644, the R1 228 and 1021, and the R2 228 and 1355",
      weapon: "Quality Scimitar",
      ash: { ash: "Wild Strikes", followUp: "R1" },
      steps: [[228, 1021]],
    },
    {
      name: "Wild Strikes's R2 on a Quality Scimitar",
      note: "Also right in game on a Quality Scimitar +25: the swings 688 and 644, the R1 228 and 1021, and the R2 228 and 1355",
      weapon: "Quality Scimitar",
      ash: { ash: "Wild Strikes", followUp: "R2" },
      steps: [[228, 1355]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Wild Strikes on an Occult Warped Axe on the NG+1 dummy",
      note: "er-logger 2026-11-28 17-06-53, Occult Warped Axe +25 one handed. Held, the opening (a610 40050) started 1-3 frames after L2 and each pass (40051) 41 after it (40 here: its 38 and the press's 2), passes 76 apart, their swings' windows 10 and 48 into each (stamina drops), each 981 and 923 with 5 stance, 7 stamina a swing",
      weapon: "Occult Warped Axe",
      ash: "Wild Strikes",
      hits: [
        [
          [981, 5],
          [923, 5],
        ],
      ],
      stamina: [14],
      hitFrames: [[10, 48]],
      cycles: [76],
      start: 40,
    },
    {
      name: "Wild Strikes's R1 on an Occult Warped Axe on the NG+1 dummy",
      note: "R1 after the second swing (40060): its windows 11 and 55 frames after the press (12 and 56 here), 334 and 1427 with 5 and 20 stance, 24 stamina",
      weapon: "Occult Warped Axe",
      ash: { ash: "Wild Strikes", followUp: "R1" },
      hits: [
        [
          [334, 5],
          [1427, 20],
        ],
      ],
      stamina: [24],
      hitFrames: [[12, 56]],
    },
    {
      name: "Wild Strikes's R2 on an Occult Warped Axe on the NG+1 dummy",
      note: "R2 after the second swing or in the opening (40070): its finisher's window 59, 61 and 62 frames after the press (60 here), 334 and 1895 with 5 and 30 stance, 36 stamina, and rolled out of 137 after it (136)",
      weapon: "Occult Warped Axe",
      ash: { ash: "Wild Strikes", followUp: "R2" },
      hits: [
        [
          [334, 5],
          [1895, 30],
        ],
      ],
      stamina: [36],
      hitFrames: [[8, 60]],
      rolls: [136],
    },
  ]);
  // Not modeled (data/in-game-tests.md): pressed between the swings, R1 and R2 play 40062 and
  // 40072 (R2's finisher 57-58 after the press, R1's 57); rolling out after the second swing
  // (60-61 into the pass, its roll window at 58); and L2 tapped, released in the opening (40053,
  // one swing)

  inGameCases([
    {
      name: "Aspects of the Crucible: Wings on a Sacred Dagger",
      note: "Its versions differ by weapon class. Tested in game on Sacred weapons +25 with 99 in every stat on the training dummy: a Dagger 1320 with 12 stance, a Broadsword (Straight Sword) 1583 with 20, a Flamberge (Greatsword) 1816 with 22, a Fire Knight's Greatsword (Colossal Sword) 2089 with 24, and a Twinblade's 8 hits 2014 with 20 in all",
      weapon: "Sacred Dagger",
      ash: "Aspects of the Crucible: Wings",
      allTotal: 1320,
      attackStance: 12,
    },
    {
      name: "Aspects of the Crucible: Wings on a Sacred Broadsword",
      note: "Its versions differ by weapon class. Tested in game on Sacred weapons +25 with 99 in every stat on the training dummy: a Dagger 1320 with 12 stance, a Broadsword (Straight Sword) 1583 with 20, a Flamberge (Greatsword) 1816 with 22, a Fire Knight's Greatsword (Colossal Sword) 2089 with 24, and a Twinblade's 8 hits 2014 with 20 in all",
      weapon: "Sacred Broadsword",
      ash: "Aspects of the Crucible: Wings",
      allTotal: 1583,
      attackStance: 20,
    },
    {
      name: "Aspects of the Crucible: Wings on a Sacred Flamberge",
      note: "Its versions differ by weapon class. Tested in game on Sacred weapons +25 with 99 in every stat on the training dummy: a Dagger 1320 with 12 stance, a Broadsword (Straight Sword) 1583 with 20, a Flamberge (Greatsword) 1816 with 22, a Fire Knight's Greatsword (Colossal Sword) 2089 with 24, and a Twinblade's 8 hits 2014 with 20 in all",
      weapon: "Sacred Flamberge",
      ash: "Aspects of the Crucible: Wings",
      allTotal: 1816,
      attackStance: 22,
    },
    {
      name: "Aspects of the Crucible: Wings on a Fire Knight's Sacred Greatsword",
      note: "Its versions differ by weapon class. Tested in game on Sacred weapons +25 with 99 in every stat on the training dummy: a Dagger 1320 with 12 stance, a Broadsword (Straight Sword) 1583 with 20, a Flamberge (Greatsword) 1816 with 22, a Fire Knight's Greatsword (Colossal Sword) 2089 with 24, and a Twinblade's 8 hits 2014 with 20 in all",
      weapon: "Fire Knight's Sacred Greatsword",
      ash: "Aspects of the Crucible: Wings",
      allTotal: 2089,
      attackStance: 24,
    },
    {
      name: "Aspects of the Crucible: Wings on a Sacred Twinblade",
      note: "Its versions differ by weapon class. Tested in game on Sacred weapons +25 with 99 in every stat on the training dummy: a Dagger 1320 with 12 stance, a Broadsword (Straight Sword) 1583 with 20, a Flamberge (Greatsword) 1816 with 22, a Fire Knight's Greatsword (Colossal Sword) 2089 with 24, and a Twinblade's 8 hits 2014 with 20 in all",
      weapon: "Sacred Twinblade",
      ash: "Aspects of the Crucible: Wings",
      allTotal: 2014,
      attackStance: 20,
    },
  ]);

  ng1DummyCases([
    {
      name: "Aspects of the Crucible: Wings on a Quality Twinned Knight Swords",
      note: "On a Quality Twinned Knight Swords +25 (a Twinblade), one-handed, on the NG+1 dummy (logs 2026-11-26 00-07-49 and 00-09-20, three casts): 8 hits of 231, 231, 331, 331, 365, 365, 259 and 259 (364 here: the calculator's hits a hair under a whole number), 2.5 stance each; 10 stamina a frame before each hit, 80 in all; the hits 116-118, 119-121, 131-132, 135-136, 147-148, 151-152, 167 and 169-170 frames after L2 (112, 118, 132, 136, 148, 152, 166 and 170 here). The first hit lands 4-6 frames after its window opens (not asserted), and missed once",
      weapon: "Quality Twinned Knight Swords",
      ash: "Aspects of the Crucible: Wings",
      step: 0,
      hits: [231, 231, 331, 331, 364, 364, 259, 259].map((damage) => [damage, 2.5]),
      stamina: [80],
      // The first hit's frame isn't asserted
      hitFrames: [expect.anything(), 118, 132, 136, 148, 152, 166, 170],
    },
  ]);

  inGameCases([
    {
      name: "Storm Blade's first hit on a Longsword with the Divine Beast Head",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy: Storm Blade's first hit 1091 with the Divine Beast Head (×1.04 in game, fitted: the data says ×1.05), and with the Enraged Divine Beast too, 1201, then 3622 for all three (the same in vanilla)",
      weapon: "Longsword",
      ash: { ash: "Storm Blade", followUp: " chain" },
      buffs: ["Divine Beast Head"],
      buffTier: 1,
      total: 1091,
    },
    {
      name: "Storm Blade on a Longsword with the Divine Beast Head and the Enraged Divine Beast",
      note: "Tested in game on a Longsword +25 with 99 in every stat on the training dummy: Storm Blade's first hit 1091 with the Divine Beast Head (×1.04 in game, fitted: the data says ×1.05), and with the Enraged Divine Beast too, 1201, then 3622 for all three (the same in vanilla)",
      weapon: "Longsword",
      ash: { ash: "Storm Blade", followUp: " chain" },
      buffs: ["Divine Beast Head", "Enraged Divine Beast"],
      buffTier: 1,
      total: 1201,
      allTotal: 3622,
    },
  ]);

  describe("buffs confirmed in game", () => {
    // Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the
    // values are the calculator's
    const allBuffs = gameBuffs() as Buff[];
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
      getAttackData(getWeapon(weaponName), attack, twoHanding, 0.5)!;
    const skill = (weaponName: string, ash: string, twoHanding = false) => {
      const result = getAshAttack(getWeapon(weaponName), ash, twoHanding);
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
        const found = getAshAttacks(getWeapon(weaponName), "Lion's Claw", false).find(
          ({ variant }) => variant?.label === label,
        )!.ash;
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

    inGameCases([
      {
        name: "a Longsword's R1 with the Blue Dancer Charm",
        note: "The Blue Dancer Charm alone on a Longsword +0 (4.4 equip weight with the charm): its R1 143 Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Longsword",
        upgrade: 0,
        attack: "R1",
        chainWeight: 0.5,
        buffs: ["Blue Dancer Charm"],
        equipWeight: 0.9,
        hits: [143],
      },
      {
        name: "a Longsword's R2 with the Silver Tear Mask",
        note: "The Silver Tear Mask's ×0.95 physical attack: the R2 605 Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Longsword",
        attack: "R2",
        chainWeight: 0.5,
        buffs: ["Silver Tear Mask"],
        hits: [605],
      },
      {
        name: "Flame of the Redmanes on a Longsword with Soul Stifler and a Hefty Oil Pot",
        note: "Flame of the Redmanes with Soul Stifler and a Hefty Oil Pot on the enemy, 1669, and with the Flame-Shrouding Cracked Tear alone, 1055 Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Longsword",
        ash: "Flame of the Redmanes",
        buffs: ["Soul Stifler", "Hefty Oil Pot"],
        steps: [[1669]],
      },
      {
        name: "Flame of the Redmanes on a Longsword with the Flame-Shrouding Cracked Tear",
        note: "Flame of the Redmanes with Soul Stifler and a Hefty Oil Pot on the enemy, 1669, and with the Flame-Shrouding Cracked Tear alone, 1055 Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Longsword",
        ash: "Flame of the Redmanes",
        buffs: ["Flame-Shrouding Cracked Tear"],
        steps: [[1055]],
      },
    ]);

    inGameCases([
      {
        name: "a Longsword's backstab with the Dagger Talisman",
        note: "Tested in game: a Longsword's backstab 1414 (a point under the calculator's, within the game's own variation: 407-408 at +0) and a Dagger's 1758 on the training dummy, and a Longsword's riposte 1911 on the Weeping Peninsula's Leonine Misbegotten (×1.16, fitted) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Longsword",
        attack: "Backstab",
        chainWeight: 0.5,
        buffs: ["Dagger Talisman"],
        steps: [[1415]],
      },
      {
        name: "a Dagger's backstab with the Dagger Talisman",
        note: "Tested in game: a Longsword's backstab 1414 (a point under the calculator's, within the game's own variation: 407-408 at +0) and a Dagger's 1758 on the training dummy, and a Longsword's riposte 1911 on the Weeping Peninsula's Leonine Misbegotten (×1.16, fitted) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Dagger",
        attack: "Backstab",
        chainWeight: 0.5,
        buffs: ["Dagger Talisman"],
        steps: [[1758]],
      },
      {
        name: "a Longsword's riposte with the Dagger Talisman on the Leonine Misbegotten",
        note: "Tested in game: a Longsword's backstab 1414 (a point under the calculator's, within the game's own variation: 407-408 at +0) and a Dagger's 1758 on the training dummy, and a Longsword's riposte 1911 on the Weeping Peninsula's Leonine Misbegotten (×1.16, fitted) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Longsword",
        attack: "Riposte",
        chainWeight: 0.5,
        buffs: ["Dagger Talisman"],
        // The Leonine Misbegotten's defenses and negation, as the enemy picker sets them
        enemy: {
          defense: 104,
          negation: [0, 0, 10, 10, 20],
          physicalNegation: { standard: 10, slash: 0, strike: 10, pierce: 10 },
        },
        hits: [1911],
      },
    ]);

    inGameCases([
      {
        name: "Claymore's War Cry R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Claymore",
        ash: { ash: "War Cry", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1135,
      },
      {
        name: "Claymore's War Cry Charged R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Claymore",
        ash: { ash: "War Cry", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1598,
      },
      {
        name: "Claymore's War Cry R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Claymore",
        twoHanding: true,
        ash: { ash: "War Cry", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1323,
      },
      {
        name: "Claymore's War Cry Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Claymore",
        twoHanding: true,
        ash: { ash: "War Cry", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1808,
      },
      {
        name: "Claymore's Barbaric Roar R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Claymore",
        ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1665,
      },
      {
        name: "Claymore's Barbaric Roar Charged R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Claymore",
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2004,
      },
      {
        name: "Claymore's Barbaric Roar R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Claymore",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1920,
      },
      {
        name: "Claymore's Barbaric Roar Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Claymore",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2275,
      },
      {
        name: "Claymore's Braggart's Roar R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Claymore",
        twoHanding: true,
        ash: { ash: "Braggart's Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1322,
      },
      {
        name: "Claymore's Braggart's Roar Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Claymore",
        twoHanding: true,
        ash: { ash: "Braggart's Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1807,
      },
      {
        name: "Greatsword's War Cry R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greatsword",
        ash: { ash: "War Cry", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1314,
      },
      {
        name: "Greatsword's War Cry Charged R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greatsword",
        ash: { ash: "War Cry", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1899,
      },
      {
        name: "Greatsword's War Cry R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greatsword",
        twoHanding: true,
        ash: { ash: "War Cry", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1448,
      },
      {
        name: "Greatsword's War Cry Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greatsword",
        twoHanding: true,
        ash: { ash: "War Cry", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2120,
      },
      {
        name: "Greatsword's Barbaric Roar R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greatsword",
        ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1994,
      },
      {
        name: "Greatsword's Barbaric Roar Charged R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greatsword",
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2384,
      },
      {
        name: "Greatsword's Barbaric Roar R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greatsword",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2321,
      },
      {
        name: "Greatsword's Barbaric Roar Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greatsword",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2724,
      },
      {
        name: "Greatsword's Braggart's Roar R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greatsword",
        twoHanding: true,
        ash: { ash: "Braggart's Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1446,
      },
      {
        name: "Greatsword's Braggart's Roar Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greatsword",
        twoHanding: true,
        ash: { ash: "Braggart's Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2118,
      },
      {
        name: "Warped Axe's War Cry R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Warped Axe",
        ash: { ash: "War Cry", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1071,
      },
      {
        name: "Warped Axe's War Cry Charged R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Warped Axe",
        ash: { ash: "War Cry", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1377,
      },
      {
        name: "Warped Axe's War Cry R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Warped Axe",
        twoHanding: true,
        ash: { ash: "War Cry", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1242,
      },
      {
        name: "Warped Axe's War Cry Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Warped Axe",
        twoHanding: true,
        ash: { ash: "War Cry", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1573,
      },
      {
        name: "Warped Axe's Barbaric Roar R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Warped Axe",
        ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1480,
      },
      {
        name: "Warped Axe's Barbaric Roar Charged R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Warped Axe",
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1785,
      },
      {
        name: "Warped Axe's Barbaric Roar R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Warped Axe",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1776,
      },
      {
        name: "Warped Axe's Barbaric Roar Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Warped Axe",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2111,
      },
      {
        name: "Warped Axe's Braggart's Roar R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Warped Axe",
        twoHanding: true,
        ash: { ash: "Braggart's Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1242,
      },
      {
        name: "Warped Axe's Braggart's Roar Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Warped Axe",
        twoHanding: true,
        ash: { ash: "Braggart's Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1574,
      },
      {
        name: "Greataxe's War Cry R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greataxe",
        ash: { ash: "War Cry", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1313,
      },
      {
        name: "Greataxe's War Cry Charged R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greataxe",
        ash: { ash: "War Cry", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1829,
      },
      {
        name: "Greataxe's War Cry R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greataxe",
        twoHanding: true,
        ash: { ash: "War Cry", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1532,
      },
      {
        name: "Greataxe's War Cry Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greataxe",
        twoHanding: true,
        ash: { ash: "War Cry", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2075,
      },
      {
        name: "Greataxe's Barbaric Roar R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greataxe",
        ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1905,
      },
      {
        name: "Greataxe's Barbaric Roar Charged R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greataxe",
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2284,
      },
      {
        name: "Greataxe's Barbaric Roar R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greataxe",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2201,
      },
      {
        name: "Greataxe's Barbaric Roar Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greataxe",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2591,
      },
      {
        name: "Greataxe's Braggart's Roar R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greataxe",
        twoHanding: true,
        ash: { ash: "Braggart's Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1531,
      },
      {
        name: "Greataxe's Braggart's Roar Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Greataxe",
        twoHanding: true,
        ash: { ash: "Braggart's Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 2075,
      },
      {
        name: "Golem Fist's War Cry R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Golem Fist",
        ash: { ash: "War Cry", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 861,
      },
      {
        name: "Golem Fist's War Cry Charged R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Golem Fist",
        ash: { ash: "War Cry", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1128,
      },
      {
        name: "Golem Fist's War Cry R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Golem Fist",
        twoHanding: true,
        ash: { ash: "War Cry", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1298,
      },
      {
        name: "Golem Fist's War Cry Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Golem Fist",
        twoHanding: true,
        ash: { ash: "War Cry", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1690,
      },
      {
        name: "Golem Fist's Barbaric Roar R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Golem Fist",
        ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1254,
      },
      {
        name: "Golem Fist's Barbaric Roar Charged R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Golem Fist",
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1529,
      },
      {
        name: "Golem Fist's Barbaric Roar R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Golem Fist",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1806,
      },
      {
        name: "Golem Fist's Barbaric Roar Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Golem Fist",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1875,
      },
      {
        name: "Golem Fist's Braggart's Roar R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Golem Fist",
        twoHanding: true,
        ash: { ash: "Braggart's Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1296,
      },
      {
        name: "Golem Fist's Braggart's Roar Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Golem Fist",
        twoHanding: true,
        ash: { ash: "Braggart's Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1688,
      },
      {
        name: "Clayman's Harpoon's War Cry R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Clayman's Harpoon",
        ash: { ash: "War Cry", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 957,
      },
      {
        name: "Clayman's Harpoon's War Cry Charged R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Clayman's Harpoon",
        ash: { ash: "War Cry", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1301,
      },
      {
        name: "Clayman's Harpoon's War Cry R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Clayman's Harpoon",
        twoHanding: true,
        ash: { ash: "War Cry", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1094,
      },
      {
        name: "Clayman's Harpoon's War Cry Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Clayman's Harpoon",
        twoHanding: true,
        ash: { ash: "War Cry", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1440,
      },
      {
        name: "Clayman's Harpoon's Barbaric Roar R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Clayman's Harpoon",
        ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1259,
      },
      {
        name: "Clayman's Harpoon's Barbaric Roar Charged R2 chain one handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Clayman's Harpoon",
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1549,
      },
      {
        name: "Clayman's Harpoon's Barbaric Roar R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Clayman's Harpoon",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1457,
      },
      {
        name: "Clayman's Harpoon's Barbaric Roar Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Clayman's Harpoon",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1767,
      },
      {
        name: "Clayman's Harpoon's Braggart's Roar R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Clayman's Harpoon",
        twoHanding: true,
        ash: { ash: "Braggart's Roar", followUp: "R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1091,
      },
      {
        name: "Clayman's Harpoon's Braggart's Roar Charged R2 chain two handed with the Roar Medallion",
        note: "R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Clayman's Harpoon",
        twoHanding: true,
        ash: { ash: "Braggart's Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        total: 1437,
      },
      {
        name: "the Beast Claw's two handed Barbaric Roar charged R2 chain with the Roar Medallion",
        note: "The Beast Claw's Barbaric Roar two handed charged R2 #1, its third hit higher (unlike Fists') R2 #1's total, one and two handed (Braggart's Roar's one handed R2s are the weapon's own) Confirmed right in game at +25 (+10 somber) with 99 in every stat on the training dummy; the values are the calculator's",
        weapon: "Beast Claw",
        twoHanding: true,
        ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
        buffs: ["Roar Medallion"],
        hits: [573, 573, 676],
      },
    ]);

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
    const allBuffs = gameBuffs() as Buff[];
    const weapon = getWeapon("Lightning Longsword");
    const result = getAshAttack(weapon, "Lightning Slash", false);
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

  inGameCases([
    {
      name: "Sword Dance's Great Katana version",
      note: "Skills whose motion values differ by weapon class, each tested in game on a weapon of a class with its own version, at +25 with 99 in every stat on the training dummy: the totals of the steps given Sword Dance's Great Katana version, its first move",
      weapon: "Cold Reed Great Katana",
      ash: { ash: "Sword Dance", followUp: " chain" },
      stepLimit: 1,
      allTotal: 2054,
    },
    {
      name: "Sword Dance's Spear version",
      note: "Skills whose motion values differ by weapon class, each tested in game on a weapon of a class with its own version, at +25 with 99 in every stat on the training dummy: the totals of the steps given Its Spear version, both moves",
      weapon: "Clayman's Harpoon",
      ash: { ash: "Sword Dance", followUp: " chain" },
      allTotal: 2233,
    },
    {
      name: "Flame Skewer's general version",
      note: "Skills whose motion values differ by weapon class, each tested in game on a weapon of a class with its own version, at +25 with 99 in every stat on the training dummy: the totals of the steps given Flame Skewer's general version (a Thrusting Shield) and its Heavy Thrusting Sword one",
      weapon: "Flame Art Dueling Shield",
      ash: { ash: "Flame Skewer", followUp: " chain" },
      allTotal: 1708,
    },
    {
      name: "Flame Skewer's Heavy Thrusting Sword version",
      note: "Skills whose motion values differ by weapon class, each tested in game on a weapon of a class with its own version, at +25 with 99 in every stat on the training dummy: the totals of the steps given Flame Skewer's general version (a Thrusting Shield) and its Heavy Thrusting Sword one",
      weapon: "Flame Art Great Épée",
      ash: { ash: "Flame Skewer", followUp: " chain" },
      allTotal: 1757,
    },
    {
      name: "Bloody Slash's Curved Greatsword version",
      note: "Skills whose motion values differ by weapon class, each tested in game on a weapon of a class with its own version, at +25 with 99 in every stat on the training dummy: the totals of the steps given Bloody Slash's Curved Greatsword version",
      weapon: "Dismounter",
      ash: "Bloody Slash",
      allTotal: 1775,
    },
    {
      name: "Blood Tax's Dagger version",
      note: "Skills whose motion values differ by weapon class, each tested in game on a weapon of a class with its own version, at +25 with 99 in every stat on the training dummy: the totals of the steps given Blood Tax's Dagger version",
      weapon: "Occult Wakizashi",
      ash: "Blood Tax",
      allTotal: 906,
    },
    {
      name: "Shield Bash's Thrusting Shield version",
      note: "Skills whose motion values differ by weapon class, each tested in game on a weapon of a class with its own version, at +25 with 99 in every stat on the training dummy: the totals of the steps given Shield Bash's Thrusting Shield version",
      weapon: "Magic Carian Thrusting Shield",
      ash: "Shield Bash",
      allTotal: 640,
    },
  ]);

  inGameCases([
    {
      name: "Wing Stance's R1 on a Blood Milady",
      note: "Tested in game on a Blood Milady +25 with 99 in every stat on the training dummy: the R1 472, 480, and 501 with 5.5, 2.75, and 8.25 stance and 94 blood loss each; the R2 1558 with 30.25 stance and 118 blood loss",
      weapon: "Blood Milady",
      ash: { ash: "Wing Stance", followUp: "R1" },
      steps: [[472, 480, 501]],
      stances: [[5.5, 2.75, 8.25]],
      bleeds: [[94, 94, 94]],
    },
    {
      name: "Wing Stance's R2 on a Blood Milady",
      note: "Tested in game on a Blood Milady +25 with 99 in every stat on the training dummy: the R1 472, 480, and 501 with 5.5, 2.75, and 8.25 stance and 94 blood loss each; the R2 1558 with 30.25 stance and 118 blood loss",
      weapon: "Blood Milady",
      ash: { ash: "Wing Stance", followUp: "R2" },
      steps: [[1558]],
      stances: [[30.25]],
      bleeds: [[117]],
    },
  ]);

  inGameCases([
    {
      name: "Wing Stance's R1 timing on a Blood Milady",
      note: "Tested in game on a Blood Milady +25 with 99 in every stat on the training dummy: the R1 472, 480, and 501 with 5.5, 2.75, and 8.25 stance and 94 blood loss each; the R2 1558 with 30.25 stance and 118 blood loss Timed from the Ash of War's animations (not the Milady's own skill's): its R1 goes on to another R1 (or R2) at its R1 cancel, so the stance comes only before the first, 34 frames from L2 to the R1. Tested in game at 60 fps: R1 pressed at 482, its hits at 518, 534, and 556, then 622, 638, and 661, and 726, 742, and 764 (every 104 frames; the third hit 2 or 3 frames into its window)",
      weapon: "Blood Milady",
      ash: { ash: "Wing Stance", followUp: "R1" },
      hitFrames: [[36, 52, 72]],
      cycles: [104],
      extra: ({ attack }) => {
        expect(Math.round(attack.stepTimes![0].opening! * 60)).toBe(34);
      },
    },
  ]);

  ng1DummyCases([
    {
      name: "Wing Stance's R1 on a Quality Milady on the NG+1 dummy",
      note: "Retested on a Quality Milady +25, one handed, on the NG+1 dummy (log 2026-11-28 17-15-47): the R1 458, 465 and 486 with 5.5, 2.75 and 8.25 stance and 6 stamina at each of its windows, 37, 53 and 75 frames after its press (36, 52 and 72 here: 2, 2 and 4 frames into the windows), recast 103-104 frames apart; the R2 2043 with 30.25 stance, 29 stamina at its window, the hit 48-50 frames into its animation (44 here, its 16-frame window's start), again from the stance 131 frames later (its L2 cancel back to the stance at 96, then the stance's R2 at 35)",
      weapon: "Quality Milady",
      ash: { ash: "Wing Stance", followUp: "R1" },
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
    },
    {
      name: "Wing Stance's R2 on a Quality Milady on the NG+1 dummy",
      note: "Retested on a Quality Milady +25, one handed, on the NG+1 dummy (log 2026-11-28 17-15-47): the R1 458, 465 and 486 with 5.5, 2.75 and 8.25 stance and 6 stamina at each of its windows, 37, 53 and 75 frames after its press (36, 52 and 72 here: 2, 2 and 4 frames into the windows), recast 103-104 frames apart; the R2 2043 with 30.25 stance, 29 stamina at its window, the hit 48-50 frames into its animation (44 here, its 16-frame window's start), again from the stance 131 frames later (its L2 cancel back to the stance at 96, then the stance's R2 at 35)",
      weapon: "Quality Milady",
      ash: { ash: "Wing Stance", followUp: "R2" },
      hits: [[[2043, 30.25]]],
      stamina: [29],
      cycles: [132],
    },
    {
      name: "Wing Stance's R1 on a Quality Milady with Rellana's Cameo",
      note: "With Rellana's Cameo on throughout, an attack out of the stance's start (40050, 35-36 frames in) did the above, but one out of its hold (40051, which starts 44 frames into 40050 and applies the Cameo's SpEffects 20382205 and 20382201 at its frames 0 and 2) did ×1.45: the R2 2963 13, 54, 20 and 30 frames into 40051, the R1 665, 675 and 705 31 frames in. The bonus (20382204, 10s from the attack) lasted through four R1 recasts and the R2 after them, 514 frames after the first R1, which got it too. No 1s hold, but the earliest R1 and R2 (34 and 36 frames after L2) come before the bonus",
      weapon: "Quality Milady",
      ash: { ash: "Wing Stance", followUp: "R1" },
      buffs: ["Rellana's Cameo"],
      damages: [[665, 675, 705]],
    },
    {
      name: "Wing Stance's R2 on a Quality Milady with Rellana's Cameo",
      note: "With Rellana's Cameo on throughout, an attack out of the stance's start (40050, 35-36 frames in) did the above, but one out of its hold (40051, which starts 44 frames into 40050 and applies the Cameo's SpEffects 20382205 and 20382201 at its frames 0 and 2) did ×1.45: the R2 2963 13, 54, 20 and 30 frames into 40051, the R1 665, 675 and 705 31 frames in. The bonus (20382204, 10s from the attack) lasted through four R1 recasts and the R2 after them, 514 frames after the first R1, which got it too. No 1s hold, but the earliest R1 and R2 (34 and 36 frames after L2) come before the bonus",
      weapon: "Quality Milady",
      ash: { ash: "Wing Stance", followUp: "R2" },
      buffs: ["Rellana's Cameo"],
      damages: [[2963]],
    },
  ]);

  it("times Wing Stance with Rellana's Cameo as in game", () => {
    const frames = (seconds: number) => Math.round(seconds * 60);
    const cameo = (gameBuffs() as Buff[]).filter((buff) => buff.name === "Rellana's Cameo");
    // So with it, the R1 and R2 wait for it (holdWait): they start 58 frames after L2, 4 after the
    // hold's 20382201 window ends (its frames 2-10; fitted to every stance skill with presser.exe,
    // STANCE_HOLD_BONUS_DELAY), not 34 and 36; the R1 pressed at 56, the R2 hitting 102 frames after L2 and
    // repeating every 154 (the R1's recasts, from the R1, aren't slower)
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
    // The R1 repeats without going back through the stance, but the bonus only lasts 10s (Muleta's R2
    // chain, er-logger 2026-12-01 20-45-29: 20382204 off 10.05s after it came on, hits 9.9s in got
    // ×1.45, 12.1s in didn't), so it goes back through the stance (56 frames) every 10s
    expect(timedWithCameo("R1")).toEqual({
      opening: 56,
      hits: [36, 52, 72],
      cycle: 104,
      dps: Math.round((((665 + 675 + 705) * 60) / 104) * (10 / (10 + 56 / 60))),
    });
    expect(timedWithCameo("R2")).toMatchObject({ hits: [102], cycle: 154 });
    expect(timedWithCameo("R2").dps).toBe(Math.round((2963 * 60) / 154));
    // (without it, as before)
    expect(
      frames(
        onNg1Dummy("Quality Milady", withFollowUp("Wing Stance", "R2")).build.attackStepTimes![0]
          .cycle!,
      ),
    ).toBe(132);
  });

  inGameCases([
    {
      name: "Glintstone Dart's uncharged chain on a Glintstone Kris",
      note: "The Glintstone Kris has a chain for its uncharged and charged dart, each then its R2. Tested in game on a Glintstone Kris +10 with 99 in every stat on the training dummy: the dart 959 with 3 stance or charged 1176 with 5.5, then the R2 746 with 30. With the Godfrey Icon, the charged dart 1352 (×1.15), the rest the same.",
      weapon: "Glintstone Kris",
      ash: { ash: "Glintstone Dart", followUp: "Uncharged chain" },
      steps: [[959], [746]],
      stances: [[3], [30]],
    },
    {
      name: "Glintstone Dart's charged chain on a Glintstone Kris",
      note: "The Glintstone Kris has a chain for its uncharged and charged dart, each then its R2. Tested in game on a Glintstone Kris +10 with 99 in every stat on the training dummy: the dart 959 with 3 stance or charged 1176 with 5.5, then the R2 746 with 30. With the Godfrey Icon, the charged dart 1352 (×1.15), the rest the same.",
      weapon: "Glintstone Kris",
      ash: { ash: "Glintstone Dart", followUp: "Charged chain" },
      steps: [[1176], [746]],
      stances: [[5.5], [30]],
    },
    {
      name: "Glintstone Dart's uncharged chain on a Glintstone Kris with the Godfrey Icon",
      note: "The Glintstone Kris has a chain for its uncharged and charged dart, each then its R2. Tested in game on a Glintstone Kris +10 with 99 in every stat on the training dummy: the dart 959 with 3 stance or charged 1176 with 5.5, then the R2 746 with 30. With the Godfrey Icon, the charged dart 1352 (×1.15), the rest the same.",
      weapon: "Glintstone Kris",
      ash: { ash: "Glintstone Dart", followUp: "Uncharged chain" },
      buffs: ["Godfrey Icon"],
      steps: [[959], [746]],
      stances: [[3], [30]],
    },
    {
      name: "Glintstone Dart's charged chain on a Glintstone Kris with the Godfrey Icon",
      note: "The Glintstone Kris has a chain for its uncharged and charged dart, each then its R2. Tested in game on a Glintstone Kris +10 with 99 in every stat on the training dummy: the dart 959 with 3 stance or charged 1176 with 5.5, then the R2 746 with 30. With the Godfrey Icon, the charged dart 1352 (×1.15), the rest the same.",
      weapon: "Glintstone Kris",
      ash: { ash: "Glintstone Dart", followUp: "Charged chain" },
      buffs: ["Godfrey Icon"],
      steps: [[1352], [746]],
      stances: [[5.5], [30]],
    },
  ]);

  it("has Glintstone Dart's two chains", () => {
    expect(
      getAshAttacks(getWeapon("Glintstone Kris"), "Lion's Claw", false).map(
        ({ variant }) => variant?.short,
      ),
    ).toEqual(["Uncharged chain", "Charged chain"]);
  });

  ng1DummyCases([
    {
      name: "Glintstone Dart's uncharged chain on a Glintstone Kris on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 17-20-55): the dart 1004 with 3 stance and 12 stamina, 69 frames after L2 (its release, 40001, 28 frames in), recast 107-108 frames apart; charged, 1235 with 5.5 and 20 stamina, 115-116 frames into 40000; the R2 836 with 30 and 24 stamina, 43-45 frames after its press, 82 after the dart's L2 at the earliest, the next dart 99 after the R2 started (all within a frame or two here); rolled out 97 frames into the dart and 86 into the R2 (97 and 84 here). The chain goes on to the R2 at its R2 cancel (81 here), not at the dart's L2 cancel (107)",
      weapon: "Glintstone Kris",
      ash: { ash: "Glintstone Dart", followUp: "Uncharged chain" },
      hits: [[[1004, 3]], [[836, 30]]],
      stamina: [12, 24],
      hitFrames: [[69], [44]],
      cycles: [81, 100],
      rolls: [97, 86],
      earliest: [{ attack: "R2", time: 81 }, null],
    },
    {
      name: "Glintstone Dart's charged chain on a Glintstone Kris on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 17-20-55): the dart 1004 with 3 stance and 12 stamina, 69 frames after L2 (its release, 40001, 28 frames in), recast 107-108 frames apart; charged, 1235 with 5.5 and 20 stamina, 115-116 frames into 40000; the R2 836 with 30 and 24 stamina, 43-45 frames after its press, 82 after the dart's L2 at the earliest, the next dart 99 after the R2 started (all within a frame or two here); rolled out 97 frames into the dart and 86 into the R2 (97 and 84 here). The chain goes on to the R2 at its R2 cancel (81 here), not at the dart's L2 cancel (107)",
      weapon: "Glintstone Kris",
      ash: { ash: "Glintstone Dart", followUp: "Charged chain" },
      hits: [[[1235, 5.5]], [[836, 30]]],
      stamina: [20, 24],
      hitFrames: [[116], [44]],
    },
  ]);

  inGameCases([
    {
      name: "Blade of Gold on a Blade of Calling",
      note: "The Blade of Calling's skill. Tested in game on a Blade of Calling +10 with 99 in every stat on the training dummy: one hit of 1226 with 10 stance.",
      weapon: "Blade of Calling",
      ash: "Lion's Claw",
      steps: [[1226]],
      stances: [[10]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Blade of Gold on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 17-22-30): 1656 with 10 stance and 37 stamina, the hit 103-104 frames into its animation (102 here), recast 176 frames later (178 here)",
      weapon: "Blade of Calling",
      ash: "Lion's Claw",
      hits: [[[1656, 10]]],
      stamina: [37],
      hitFrames: [[104]],
      cycles: [178],
    },
  ]);

  inGameCases([
    {
      name: "Repeating Thrust on the Scorpion's Stinger",
      note: "Its fixed skill. Tested in game on a Scorpion's Stinger +10 with 99 in every stat on the training dummy: 320, 209, 209, and 320, with 6, 1.2, 1.2, and 2.4 stance and 50, 25, 25, and 50 scarlet rot",
      weapon: "Scorpion's Stinger",
      ash: "Repeating Thrust",
      steps: [[320, 209, 209, 320]],
      stances: [[6, 1.2, 1.2, 2.4]],
      statuses: { [AttackPowerType.SCARLET_ROT]: [[50, 25, 25, 50]] },
    },
  ]);

  ng1DummyCases([
    {
      name: "Repeating Thrust on the Scorpion's Stinger on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 17-24-48): 398, 263, 263 and 398 with the same stance and scarlet rot, 42, 65-66, 76-77 and 95-96 frames into its animation (40, 64, 74 and 96 here), 5, 5, 5 and 11 stamina at its windows (the first cast's first cost none), recast 129 frames later; rolled out 129 frames in (128 here)",
      weapon: "Scorpion's Stinger",
      ash: "Lion's Claw",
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
    },
  ]);

  inGameCases([
    {
      name: "Blade of Death on a Black Knife",
      note: "The Black Knife's skill: its projectile applies Destined Death, 0.045% of the enemy's max HP (lowered to 90% by it) plus 4 every 0.1s for 5s, 51 ticks. Tested in game on the training dummy (74212 HP) with 99 in every stat: 1090 for the projectile and the first tick (1056 and 34), and 2916 in all with the Sacred Scorpion Charm (the projectile 1182, then 51 ticks of 34)",
      weapon: "Black Knife",
      ash: "Lion's Claw",
      enemy: { defense: 123.2, hp: 74212 },
      hitProps: [[{ damage: 1056 }]],
      hpDamage: { label: "Destined Death", damage: 51 * 34 },
    },
    {
      name: "Blade of Death on a Black Knife with the Sacred Scorpion Charm",
      note: "The Black Knife's skill: its projectile applies Destined Death, 0.045% of the enemy's max HP (lowered to 90% by it) plus 4 every 0.1s for 5s, 51 ticks. Tested in game on the training dummy (74212 HP) with 99 in every stat: 1090 for the projectile and the first tick (1056 and 34), and 2916 in all with the Sacred Scorpion Charm (the projectile 1182, then 51 ticks of 34)",
      weapon: "Black Knife",
      ash: "Lion's Claw",
      enemy: { defense: 123.2, hp: 74212 },
      buffs: ["Sacred Scorpion Charm"],
      finalValue: 2916,
    },
  ]);

  ng1DummyCases([
    {
      name: "Blade of Death on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (254846 HP, log 2026-11-28 17-23-05): the projectile 1425 with 10 stance and 39 stamina, 103-104 frames into its animation (102 here), then 51 ticks of 107 each cast, every 6 frames (a recast's overlapping the last one's), recast 176-178 frames later; rolled out 156 frames in (154 here)",
      weapon: "Black Knife",
      ash: "Lion's Claw",
      hits: [[[1425, 10]]],
      stamina: [39],
      hitFrames: [[104]],
      cycles: [178],
      rolls: [156],
      hpDamage: { label: "Destined Death", damage: 51 * 107 },
    },
  ]);

  inGameCases([
    {
      name: "Corpse Wax Cutter on a Gargoyle's Blackblade",
      note: "The Gargoyle's Blackblade's skill: its projectile applies Destined Death (860), 0.1% of the enemy's max HP plus 1 every 0.1s for 2s, 21 ticks of 75 on the training dummy (74212 HP). Tested in game with 99 in every stat: 3062 in all",
      weapon: "Gargoyle's Blackblade",
      ash: "Lion's Claw",
      enemy: { defense: 123.2, hp: 74212 },
      hpDamage: { label: "Destined Death", damage: 21 * 75 },
      finalValue: 3062,
    },
  ]);

  ng1DummyCases([
    {
      name: "Corpse Wax Cutter on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-49-21, two casts, +10, one handed): the swing 581 with 8.25 stance 71-73 frames into the animation (72 here), the wave 1309 with 20 at 73-75 (74 here), then 21 ticks of 255 every 6 frames (254846 HP), 26 stamina. Recast at 146 into the previous cast (147 here); a roll came out at 130",
      weapon: "Gargoyle's Blackblade",
      ash: "Lion's Claw",
      hits: [
        [
          [581, 8.25],
          [1309, 20],
        ],
      ],
      hpDamage: { label: "Destined Death", damage: 21 * 255 },
      hitFrames: [[74, 76]],
      stamina: [26],
      cycles: [147],
      rolls: [130],
    },
  ]);

  inGameCases([
    {
      name: "Ruinous Ghostflame on Helphen's Steeple",
      note: "Helphen's Steeple's skill puts 110 magic and 80 frost a hit on the weapon (1806, 1809), then swings. Tested in game on the training dummy with 99 in every stat: 1003, about 78 frost",
      weapon: "Helphen's Steeple",
      ash: "Lion's Claw",
      finalValue: 1003,
      attackStatus: { [AttackPowerType.FROST]: 80 },
    },
  ]);

  ng1DummyCases([
    {
      name: "Ruinous Ghostflame on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-54-05, +10, one handed, five casts): the swing 993 with 6.6 stance and 80 frost 50-52 frames after L2 (50 here), 11 stamina; recast 100 frames after its animation started (100 here), R2 out of it 75-76 frames in (76 here), rolled out 82 in, mashed (82). The R2s with its buff: R2 #1 1040 with 13.2 stance and 80 frost, 27 stamina, 41-42 frames after its press (41 here); after Frostbite (25514, a tenth of the dummy's HP plus 30) ×1.2, R2 #1 and #2 1248 each, #2 57 frames after its press (55 here), its animation 65 and 67 frames after #1's (67 here; 63 after #1's release each time)",
      weapon: "Helphen's Steeple",
      ash: "Lion's Claw",
      hits: [[[993, 6.6]]],
      hitFrames: [[50]],
      stamina: [11],
      cycles: [100],
      rolls: [82],
      earliest: [{ attack: "R2", time: 76 }],
      statusObjects: [[{ [AttackPowerType.FROST]: 80 }]],
    },
    {
      name: "Ruinous Ghostflame's R2s on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-54-05, +10, one handed, five casts): the swing 993 with 6.6 stance and 80 frost 50-52 frames after L2 (50 here), 11 stamina; recast 100 frames after its animation started (100 here), R2 out of it 75-76 frames in (76 here), rolled out 82 in, mashed (82). The R2s with its buff: R2 #1 1040 with 13.2 stance and 80 frost, 27 stamina, 41-42 frames after its press (41 here); after Frostbite (25514, a tenth of the dummy's HP plus 30) ×1.2, R2 #1 and #2 1248 each, #2 57 frames after its press (55 here), its animation 65 and 67 frames after #1's (67 here; 63 after #1's release each time)",
      weapon: "Helphen's Steeple",
      ash: { attack: "R2", chainWeight: 0.5 },
      weaponBuffs: ["Ruinous Ghostflame"],
      hits: [[[1040, 13.2]], [[1040, 13.2]]],
      statusObjects: [[{ [AttackPowerType.FROST]: 80 }], [{ [AttackPowerType.FROST]: 80 }]],
      stamina: [27, 27],
      hitFrames: [[41], [55]],
      cycles: [67, 97],
    },
    {
      name: "Ruinous Ghostflame's R2s after Frostbite on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-54-05, +10, one handed, five casts): the swing 993 with 6.6 stance and 80 frost 50-52 frames after L2 (50 here), 11 stamina; recast 100 frames after its animation started (100 here), R2 out of it 75-76 frames in (76 here), rolled out 82 in, mashed (82). The R2s with its buff: R2 #1 1040 with 13.2 stance and 80 frost, 27 stamina, 41-42 frames after its press (41 here); after Frostbite (25514, a tenth of the dummy's HP plus 30) ×1.2, R2 #1 and #2 1248 each, #2 57 frames after its press (55 here), its animation 65 and 67 frames after #1's (67 here; 63 after #1's release each time)",
      weapon: "Helphen's Steeple",
      ash: { attack: "R2", chainWeight: 0.5 },
      weaponBuffs: ["Ruinous Ghostflame"],
      buffs: ["Frostbite"],
      hits: [[[1248, 13.2]], [[1248, 13.2]]],
      statusObjects: [[{ [AttackPowerType.FROST]: 80 }], [{ [AttackPowerType.FROST]: 80 }]],
    },
  ]);

  inGameCases([
    {
      name: "Shriek of Milos's R2 chain on the Sword of Milos",
      note: "The Sword of Milos's skill: its shriek gives the R2s War Cry's buff (1681) and the enemy takes 5% more damage (the Shriek of Milos enemy debuff). Tested in game at +10 with 99 in every stat on the training dummy, with the debuff: R2 #1 1738 (three hits), R2 #2 1155; charged R2 #1 2082, charged R2 #2 1669. One handed: its two handed R2s have higher motion values",
      weapon: "Sword of Milos",
      ash: { ash: "Shriek of Milos", followUp: "R2 chain" },
      buffs: [{ name: "Shriek of Milos", kind: "debuff" }],
      steps: [[563, 563, 612], [1155]],
      stances: [[5.5, 5.5, 8.25], [11]],
      bleeds: [[41, 41, 41], [82]],
    },
    {
      name: "Shriek of Milos's charged R2 chain on the Sword of Milos",
      note: "The Sword of Milos's skill: its shriek gives the R2s War Cry's buff (1681) and the enemy takes 5% more damage (the Shriek of Milos enemy debuff). Tested in game at +10 with 99 in every stat on the training dummy, with the debuff: R2 #1 1738 (three hits), R2 #2 1155; charged R2 #1 2082, charged R2 #2 1669. One handed: its two handed R2s have higher motion values",
      weapon: "Sword of Milos",
      ash: { ash: "Shriek of Milos", followUp: "Charged R2 chain" },
      buffs: [{ name: "Shriek of Milos", kind: "debuff" }],
      steps: [[681, 681, 720], [1669]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Shriek of Milos's R2 chain on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-02-19, +10, one handed). The shriek: 16 stance, no damage, 21 stamina and 30 FP 86 frames into its animation, as its data says (the app doesn't count it); R2 out of it 154 frames in, mashed (its right hand attack cancel's early window says 158: in-game-tests.md). Then with its buff and debuff, R2 mashed: R2 #1 541, 541 and 590 with 5.5, 5.5 and 8.25 stance and 41 blood loss each (41.25, rounded down, as the game does), 9, 9 and 17 stamina, its release 33 frames into its start (26 here: R2 was held over its charging window), the hits 57, 88 and 139 frames into the release (52, 86 and 136 here, the windows' starts); R2 #2 188 frames after R2 #1's release (186 here, plus the 2 before its animation), its release 37 frames in (36; R2 held again), 1155 with 11 and 82, 38 stamina, 48 frames into the release (46); charged R2 #1 110 frames after that (108 + 2). Charged R2 #1 659, 659 and 699 with 9.35, 9.35 and 13.2 and 46 (46.75), the third's hemorrhage 38326 (15% of the dummy's HP plus 100), 11, 11 and 19 stamina, 102, 133 and 189 frames into its animation (100, 132 and 188 here from the press); charged R2 #2 230 frames in (230), 1669 with 33 and 110, 44 stamina, 105 frames in (106)",
      weapon: "Sword of Milos",
      ash: { ash: "Shriek of Milos", followUp: "R2 chain" },
      buffs: [{ name: "Shriek of Milos", kind: "debuff" }],
      status: [AttackPowerType.BLEED],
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
      hitFrames: [[80, 114, 164], [84]],
      cycles: [214, 146],
    },
    {
      name: "Shriek of Milos's charged R2 chain on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-02-19, +10, one handed). The shriek: 16 stance, no damage, 21 stamina and 30 FP 86 frames into its animation, as its data says (the app doesn't count it); R2 out of it 154 frames in, mashed (its right hand attack cancel's early window says 158: in-game-tests.md). Then with its buff and debuff, R2 mashed: R2 #1 541, 541 and 590 with 5.5, 5.5 and 8.25 stance and 41 blood loss each (41.25, rounded down, as the game does), 9, 9 and 17 stamina, its release 33 frames into its start (26 here: R2 was held over its charging window), the hits 57, 88 and 139 frames into the release (52, 86 and 136 here, the windows' starts); R2 #2 188 frames after R2 #1's release (186 here, plus the 2 before its animation), its release 37 frames in (36; R2 held again), 1155 with 11 and 82, 38 stamina, 48 frames into the release (46); charged R2 #1 110 frames after that (108 + 2). Charged R2 #1 659, 659 and 699 with 9.35, 9.35 and 13.2 and 46 (46.75), the third's hemorrhage 38326 (15% of the dummy's HP plus 100), 11, 11 and 19 stamina, 102, 133 and 189 frames into its animation (100, 132 and 188 here from the press); charged R2 #2 230 frames in (230), 1669 with 33 and 110, 44 stamina, 105 frames in (106)",
      weapon: "Sword of Milos",
      ash: { ash: "Shriek of Milos", followUp: "Charged R2 chain" },
      buffs: [{ name: "Shriek of Milos", kind: "debuff" }],
      status: [AttackPowerType.BLEED],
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
      hitFrames: [[100, 132, 188], [106]],
      cycles: [230, 174],
    },
  ]);

  inGameCases([
    {
      name: "White Light Charge on an Ancient Meteoric Ore Greatsword",
      note: "The Ancient Meteoric Ore Greatsword's skill, one chain: the swing, then the projectile. Tested in game at +10 with 99 in every stat on the training dummy (damage and stance)",
      weapon: "Ancient Meteoric Ore Greatsword",
      ash: "Lion's Claw",
      steps: [[736], [1713]],
      stances: [[12], [24]],
    },
  ]);

  it("has White Light Charge as one chain with two steps", () => {
    const weapon = getWeapon("Ancient Meteoric Ore Greatsword");
    const variants = getAshAttacks(weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["White Light Charge #1", "#2"]);
  });

  ng1DummyCases([
    {
      name: "White Light Charge on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-04-42, +10, one handed, five casts of #1, two of #2): #1's swing 903 with 12 stance 58-59 frames into its animation (60 here from the press), 15 stamina and 10 FP; #2 78 frames into #1 with L2 pressed early (78), 80 when pressed late; L2 104 frames into #1 did nothing, as its first L2 window (76-98) had closed. #2's explosion 2167 with 24, 33 frames into its animation both times (35 here: it grows to 1.5 m over 0.06 s, HIT_TIME_FITS), 21 stamina and 25 FP; #1 again 109 frames into #2 (110). Rolled out of #1 88 and 90 frames in, on B's release (88), and of #2 76-77 in, mashed (78)",
      weapon: "Ancient Meteoric Ore Greatsword",
      ash: "Lion's Claw",
      hits: [[[903, 12]], [[2167, 24]]],
      hitFrames: [[60], [35]],
      stamina: [15, 21],
      cycles: [78, 110],
      rolls: [88, 78],
    },
  ]);

  inGameCases([
    {
      name: "The Queen's Black Flame on a Godslayer's Greatsword",
      note: "The Godslayer's Greatsword's skill, one chain. Tested in game at +10 with 99 in every stat on the training dummy (74212 HP): the first swing 606, the second 3634 with its black flame (21 ticks of 75), then the follow-up 3733 with its black flame. With #2 at its earliest, #2's black flame restarts #1's after 16 ticks (tested on the NG+1 dummy, below): 3259 here",
      weapon: "Godslayer's Greatsword",
      ash: "Lion's Claw",
      enemy: { defense: 123.2, hp: 74212 },
      steps: [[606, 3259], [3733]],
    },
  ]);

  it("times The Queen's Black Flame as in game", () => {
    const weapon = getWeapon("Godslayer's Greatsword");
    const result = getAshAttack(weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.stepLabels).toEqual(["The Queen's Black Flame #1", "#2"]);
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

  ng1DummyCases([
    {
      name: "The Queen's Black Flame on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-06-44, +10, one handed, five chains, by wall clock): #1's first swing 597 with 6 stance 33-38 frames into its animation (34 here), 5 stamina; its black flame swing 2128 with 18 at 138-139 (136), 20 stamina and 15 FP; #2 158 frames into #1, L2 mashed or held (160 here), 2232 with 24 at 76-78 (76), 25 stamina and 15 FP; #1 again 162 frames into #2 (163). Rolled out 184 frames into #1 (186) and 160 into #2, twice (162). Its black flame ticks 255 (0.1% of the dummy's 254846 HP, plus 1) every 6 frames, 21 ticks after #1 alone; but #2's restarts #1's burn rather than adding to it: 16 + 21 ticks for #1 then #2, as here (#2's swing 100 frames after #1's, over 6 a tick). Both apply SpEffect 855, spCategory 20 (HpDamage restarts); Destined Death's 6850 and Black Flame Tornado's 835, which do add up when they overlap, are category 10",
      weapon: "Godslayer's Greatsword",
      ash: "Lion's Claw",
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
      hpDamages: [[undefined, 16 * 255], [21 * 255]],
    },
  ]);

  inGameCases([
    {
      name: "Lifesteal Fist on an Iron Ball (training dummy)",
      note: "Its confirmed grab's 3 + 2 hits (motion values 62 and 91) scale with AttackElementCorrectParam 52000's Influence*CorrectRate (the lower of 0.7 × each of Str's and Dex's multipliers if either is below 1) and the weapon's Critical before defenses (eldenring.exe, 2026-11-24). er-logger 2026-11-23 on the training dummy (NG 123.2, NG+1 144.4), each hit's damage in game, and each hit 68-70, 121-122, 184-186, 262-264, and 265-266 frames after L2",
      weapon: "Iron Ball",
      twoHanding: true,
      ash: "Lifesteal Fist",
      enemy: { defense: 123.2 },
      steps: [[281, 281, 281, 341, 341]],
      hitFrames: [[69, 121, 185, 263, 265]],
    },
    {
      name: "Lifesteal Fist on an Iron Ball with 10 Arcane",
      note: "Its confirmed grab's 3 + 2 hits (motion values 62 and 91) scale with AttackElementCorrectParam 52000's Influence*CorrectRate (the lower of 0.7 × each of Str's and Dex's multipliers if either is below 1) and the weapon's Critical before defenses (eldenring.exe, 2026-11-24). er-logger 2026-11-23 on the training dummy (NG 123.2, NG+1 144.4), each hit's damage in game, and each hit 68-70, 121-122, 184-186, 262-264, and 265-266 frames after L2",
      weapon: "Iron Ball",
      twoHanding: true,
      ash: "Lifesteal Fist",
      attributes: { arc: 10 },
      enemy: { defense: 123.2 },
      steps: [[167, 167, 167, 227, 227]],
    },
    {
      name: "Lifesteal Fist on an Iron Ball with 15 Strength and 10 Dexterity",
      note: "Its confirmed grab's 3 + 2 hits (motion values 62 and 91) scale with AttackElementCorrectParam 52000's Influence*CorrectRate (the lower of 0.7 × each of Str's and Dex's multipliers if either is below 1) and the weapon's Critical before defenses (eldenring.exe, 2026-11-24). er-logger 2026-11-23 on the training dummy (NG 123.2, NG+1 144.4), each hit's damage in game, and each hit 68-70, 121-122, 184-186, 262-264, and 265-266 frames after L2",
      weapon: "Iron Ball",
      twoHanding: true,
      ash: "Lifesteal Fist",
      attributes: { str: 15, dex: 10 },
      enemy: { defense: 123.2 },
      steps: [[256, 256, 256, 303, 303]],
    },
    {
      name: "Lifesteal Fist on an Iron Ball with 15 Strength and 99 Dexterity",
      note: "Its confirmed grab's 3 + 2 hits (motion values 62 and 91) scale with AttackElementCorrectParam 52000's Influence*CorrectRate (the lower of 0.7 × each of Str's and Dex's multipliers if either is below 1) and the weapon's Critical before defenses (eldenring.exe, 2026-11-24). er-logger 2026-11-23 on the training dummy (NG 123.2, NG+1 144.4), each hit's damage in game, and each hit 68-70, 121-122, 184-186, 262-264, and 265-266 frames after L2",
      weapon: "Iron Ball",
      twoHanding: true,
      ash: "Lifesteal Fist",
      attributes: { str: 15, dex: 99 },
      enemy: { defense: 123.2 },
      steps: [[270, 270, 270, 323, 323]],
    },
    {
      name: "Lifesteal Fist on an Iron Ball on the NG+1 dummy",
      note: "Its confirmed grab's 3 + 2 hits (motion values 62 and 91) scale with AttackElementCorrectParam 52000's Influence*CorrectRate (the lower of 0.7 × each of Str's and Dex's multipliers if either is below 1) and the weapon's Critical before defenses (eldenring.exe, 2026-11-24). er-logger 2026-11-23 on the training dummy (NG 123.2, NG+1 144.4), each hit's damage in game, and each hit 68-70, 121-122, 184-186, 262-264, and 265-266 frames after L2",
      weapon: "Iron Ball",
      twoHanding: true,
      ash: "Lifesteal Fist",
      enemy: { defense: 144.4 },
      steps: [[265, 265, 265, 323, 323]],
    },
    {
      name: "Lifesteal Fist on an Iron Ball one handed on the NG+1 dummy",
      note: "Its confirmed grab's 3 + 2 hits (motion values 62 and 91) scale with AttackElementCorrectParam 52000's Influence*CorrectRate (the lower of 0.7 × each of Str's and Dex's multipliers if either is below 1) and the weapon's Critical before defenses (eldenring.exe, 2026-11-24). er-logger 2026-11-23 on the training dummy (NG 123.2, NG+1 144.4), each hit's damage in game, and each hit 68-70, 121-122, 184-186, 262-264, and 265-266 frames after L2",
      weapon: "Iron Ball",
      ash: "Lifesteal Fist",
      enemy: { defense: 144.4 },
      steps: [[265, 265, 265, 323, 323]],
    },
    {
      name: "Lifesteal Fist on an Iron Ball +0 one handed on the NG+1 dummy",
      note: "Its confirmed grab's 3 + 2 hits (motion values 62 and 91) scale with AttackElementCorrectParam 52000's Influence*CorrectRate (the lower of 0.7 × each of Str's and Dex's multipliers if either is below 1) and the weapon's Critical before defenses (eldenring.exe, 2026-11-24). er-logger 2026-11-23 on the training dummy (NG 123.2, NG+1 144.4), each hit's damage in game, and each hit 68-70, 121-122, 184-186, 262-264, and 265-266 frames after L2",
      weapon: "Iron Ball",
      upgrade: 0,
      ash: "Lifesteal Fist",
      enemy: { defense: 144.4 },
      steps: [[14, 14, 14, 21, 21]],
    },
    {
      name: "Lifesteal Fist on an Occult Iron Ball",
      note: "The Dagger Talisman's ×1.16 (fitted) applies to its critical hits too: er-logger 2026-11-25, Occult Iron Ball +25, two handed, 99 in every stat, NG+1 dummy (238 and 278 without it)",
      weapon: "Occult Iron Ball",
      twoHanding: true,
      ash: "Lifesteal Fist",
      enemy: { defense: 144.4 },
      steps: [[238, 238, 238, 278, 278]],
    },
    {
      name: "Lifesteal Fist on an Occult Iron Ball with the Dagger Talisman",
      note: "The Dagger Talisman's ×1.16 (fitted) applies to its critical hits too: er-logger 2026-11-25, Occult Iron Ball +25, two handed, 99 in every stat, NG+1 dummy (238 and 278 without it)",
      weapon: "Occult Iron Ball",
      twoHanding: true,
      ash: "Lifesteal Fist",
      enemy: { defense: 144.4 },
      buffs: ["Dagger Talisman"],
      steps: [[277, 277, 277, 323, 323]],
    },
    {
      name: "Lifesteal Fist on an Occult Iron Ball with the Dagger Talisman on a Crucible Knight",
      note: "Crucible Knights' ×0.7 for critical hits applies to it too: er-logger 2026-11-25, the same with the Dagger Talisman on the Stormhill Evergaol one (NpcParam 25000010), NG+1 (122 defense, 35% physical negation), twice",
      weapon: "Occult Iron Ball",
      twoHanding: true,
      ash: "Lifesteal Fist",
      enemy: {
        ...CRUCIBLE_KNIGHT,
        defense: 122,
        negation: [0, 40, 20, 20, 40],
      },
      buffs: ["Dagger Talisman"],
      steps: [[124, 124, 124, 147, 147]],
    },
    {
      name: "Lifesteal Fist on a Clinging Bone",
      note: "Clinging Bone (+10, its somber level for 25), one handed",
      weapon: "Clinging Bone",
      ash: "Lifesteal Fist",
      enemy: { defense: 144.4 },
      steps: [[299, 299, 299, 366, 366]],
    },
    {
      name: "Lifesteal Fist on a Clinging Bone with 16 Arcane",
      note: "Clinging Bone (+10, its somber level for 25), one handed",
      weapon: "Clinging Bone",
      ash: "Lifesteal Fist",
      attributes: { arc: 16 },
      enemy: { defense: 123.2 },
      steps: [[207, 207, 207, 266, 266]],
    },
    {
      name: "Lifesteal Fist on a Clinging Bone +0",
      note: "Clinging Bone (+10, its somber level for 25), one handed",
      weapon: "Clinging Bone",
      upgrade: 0,
      ash: "Lifesteal Fist",
      enemy: { defense: 144.4 },
      steps: [[19, 19, 19, 27, 27]],
    },
    {
      name: "Lifesteal Fist on a Clinging Bone with 10 Strength",
      note: "Clinging Bone (+10, its somber level for 25), one handed",
      weapon: "Clinging Bone",
      ash: "Lifesteal Fist",
      attributes: { str: 10 },
      enemy: { defense: 123.2 },
      steps: [[309, 309, 309, 373, 373]],
    },
    {
      name: "Lifesteal Fist on a Beast Claw",
      note: "Beast Claw, two handed",
      weapon: "Beast Claw",
      twoHanding: true,
      ash: "Lifesteal Fist",
      enemy: { defense: 144.4 },
      steps: [[307, 307, 307, 391, 391]],
    },
    {
      name: "Lifesteal Fist on a Beast Claw with 13 Strength and 10 Arcane",
      note: "Beast Claw, two handed",
      weapon: "Beast Claw",
      twoHanding: true,
      ash: "Lifesteal Fist",
      attributes: { str: 13, arc: 10 },
      enemy: { defense: 123.2 },
      steps: [[149, 149, 149, 199, 199]],
    },
    {
      name: "Lifesteal Fist on a Beast Claw with 10 Arcane",
      note: "Beast Claw, two handed",
      weapon: "Beast Claw",
      twoHanding: true,
      ash: "Lifesteal Fist",
      attributes: { arc: 10 },
      enemy: { defense: 123.2 },
      steps: [[211, 211, 211, 294, 294]],
    },
    {
      name: "Lifesteal Fist on a Beast Claw with 11 Dexterity and 10 Arcane",
      note: "Beast Claw, two handed",
      weapon: "Beast Claw",
      twoHanding: true,
      ash: "Lifesteal Fist",
      attributes: { dex: 11, arc: 10 },
      enemy: { defense: 123.2 },
      steps: [[142, 142, 142, 188, 188]],
    },
    {
      name: "Lifesteal Fist on Hookclaws with 10 Strength",
      note: "Hookclaws (Critical 110), two handed: its first hit at Str 99 / Arc 10 did 189",
      weapon: "Hookclaws",
      twoHanding: true,
      ash: "Lifesteal Fist",
      attributes: { str: 10 },
      enemy: { defense: 123.2 },
      steps: [[286, 286, 286, 334, 334]],
    },
    {
      name: "Lifesteal Fist on Hookclaws with 10 Arcane",
      note: "Hookclaws (Critical 110), two handed: its first hit at Str 99 / Arc 10 did 189",
      weapon: "Hookclaws",
      twoHanding: true,
      ash: "Lifesteal Fist",
      attributes: { arc: 10 },
      enemy: { defense: 123.2 },
      hits: [189, null, null, null, null],
    },
  ]);

  it("optimizes Lifesteal Fist's influenced scaling exactly", () => {
    // Its grab's physical is the lower of Str's and Dex's multipliers while either is below 1, so it
    // doesn't add up: the optimizer has to try allocations, and get the regular calculator's values
    for (const [name, attributes] of [
      ["Hookclaws", { str: 8, dex: 20, int: 9, fai: 9, arc: 12 }],
      ["Beast Claw", { str: 13, dex: 11, int: 9, fai: 9, arc: 12 }],
    ] as const) {
      const weapon = getWeapon(name);
      const [{ ash }] = getAshAttacks(weapon, "Lifesteal Fist", true);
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

  inGameCases([
    {
      name: "Lightspeed Slash uncharged on the Greatsword of Radahn (Light)",
      note: "The Greatsword of Radahn (Light)'s skill, its swing without its fixed 20 holy (the game doesn't add fixed flat attack to weapon hits). Tested in game at +10 with 99 in every stat on the training dummy: 829 uncharged, 1147 charged. Its light beams strike at random, so it's noted",
      weapon: "Greatsword of Radahn (Light)",
      ash: { ash: "Lightspeed Slash", followUp: "Uncharged" },
      hits: [829, null, null],
    },
    {
      name: "Lightspeed Slash charged on the Greatsword of Radahn (Light)",
      note: "The Greatsword of Radahn (Light)'s skill, its swing without its fixed 20 holy (the game doesn't add fixed flat attack to weapon hits). Tested in game at +10 with 99 in every stat on the training dummy: 829 uncharged, 1147 charged. Its light beams strike at random, so it's noted",
      weapon: "Greatsword of Radahn (Light)",
      ash: { ash: "Lightspeed Slash", followUp: "Charged" },
      hits: [1147, null, null],
    },
    {
      name: "Lightspeed Slash charged on the Greatsword of Radahn (Light) with the Godfrey Icon",
      note: "The Godfrey Icon and the Shard of Alexander boost the charged swing but not its light beams: totals of 2012, 2243, 2315, and 2474 with the icon are the swing's 1319 and three to five 231 beams (and a 72), and 2690 with the shard is 1319, five 231 beams, and three 72s",
      weapon: "Greatsword of Radahn (Light)",
      ash: { ash: "Lightspeed Slash", followUp: "Charged" },
      buffs: ["Godfrey Icon"],
      hits: [1319, 231, 72],
    },
    {
      name: "Lightspeed Slash charged on the Greatsword of Radahn (Light) with the Shard of Alexander",
      note: "The Godfrey Icon and the Shard of Alexander boost the charged swing but not its light beams: totals of 2012, 2243, 2315, and 2474 with the icon are the swing's 1319 and three to five 231 beams (and a 72), and 2690 with the shard is 1319, five 231 beams, and three 72s",
      weapon: "Greatsword of Radahn (Light)",
      ash: { ash: "Lightspeed Slash", followUp: "Charged" },
      buffs: ["Shard of Alexander"],
      hits: [1319, 231, 72],
    },
    {
      name: "Lightspeed Slash uncharged on the Greatsword of Radahn (Light) with the Shard of Alexander",
      note: "Nor the uncharged ones: 1835 with the shard is the swing's 953, four 206 beams, and a 58 (the calculator's big beam is 205.999, a hair under the game's 206: see the precision note)",
      weapon: "Greatsword of Radahn (Light)",
      ash: { ash: "Lightspeed Slash", followUp: "Uncharged" },
      buffs: ["Shard of Alexander"],
      hits: [953, 205, 58],
    },
  ]);

  it("notes that Lightspeed Slash's light beams strike at random", () => {
    const weapon = getWeapon("Greatsword of Radahn (Light)");
    const [{ ash }] = getAshAttacks(weapon, "Lion's Claw", false);
    if (!ash || !("attack" in ash)) throw new Error();
    expect(ash.attack.note).toMatch(/at random/);
  });

  ng1DummyCases([
    {
      name: "Lightspeed Slash uncharged on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-08-23, +10, one handed, by wall clock). Tapped twice: its release (40001) 15 frames into its start, L2 released at 9 (17 here from the press), and 17 when held to 16; 32 FP, 56 stamina, the swing 805 with 15 stance 46 frames into the release (44 here), then its light beams, 191 with 1 stance five times and 47 once or twice; recast 157 frames into the start, L2 mashed (157 here), and rolled out 127 into the release (126 here). Charged, held: 32 FP, 72 stamina, the swing 1139 with 27 104-105 frames in (104 here), then beams of 217 with 1 stance, five and four times, and one 62; recast 201-202 frames in, L2 held (200 here), and rolled out 188 into it (188). The logger's frame count fell well behind the wall clock in these, by up to 45 frames",
      weapon: "Greatsword of Radahn (Light)",
      ash: { ash: "Lightspeed Slash", followUp: "Uncharged" },
      hits: [
        [
          [805, 15],
          [191, 1],
          [47, 0],
        ],
      ],
      stamina: [56],
      leads: [17],
      hitFrames: [[61, 69, 69]],
      cycles: [157],
      rolls: [143],
    },
    {
      name: "Lightspeed Slash charged on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-08-23, +10, one handed, by wall clock). Tapped twice: its release (40001) 15 frames into its start, L2 released at 9 (17 here from the press), and 17 when held to 16; 32 FP, 56 stamina, the swing 805 with 15 stance 46 frames into the release (44 here), then its light beams, 191 with 1 stance five times and 47 once or twice; recast 157 frames into the start, L2 mashed (157 here), and rolled out 127 into the release (126 here). Charged, held: 32 FP, 72 stamina, the swing 1139 with 27 104-105 frames in (104 here), then beams of 217 with 1 stance, five and four times, and one 62; recast 201-202 frames in, L2 held (200 here), and rolled out 188 into it (188). The logger's frame count fell well behind the wall clock in these, by up to 45 frames",
      weapon: "Greatsword of Radahn (Light)",
      ash: { ash: "Lightspeed Slash", followUp: "Charged" },
      hits: [
        [
          [1139, 27],
          [217, 1],
          [62, 0],
        ],
      ],
      stamina: [72],
      leads: [2],
      hitFrames: [[104, 112, 112]],
      cycles: [200],
      rolls: [188],
    },
  ]);

  inGameCases([
    {
      name: "Promised Consort on the Greatsword of Radahn (Lord)",
      note: "Tested in game at +10 with 99 in every stat on the training dummy: 4135 and 52 stance for the whole chain, with only #3's last projectile hitting. The small ones are left out, and their damage is in the note.",
      weapon: "Greatsword of Radahn (Lord)",
      ash: "Lion's Claw",
      steps: [
        [644, 664],
        [644, 664],
        [400, 440, 679],
      ],
      allTotal: 4135,
      allStance: 52,
      attackNote: /^Doesn't count its small light beams, which may miss: 97 damage each$/,
    },
  ]);

  it("has Promised Consort as one chain of three steps with their stamina", () => {
    // The Greatsword of Radahn (Lord)'s skill, one chain: three steps, the first two with the same hits. Its stamina, seen in game: 42, 42, then 48 (#3's two slash windows at once both charged, having different AttackIndex)
    const weapon = getWeapon("Greatsword of Radahn (Lord)");
    const variants = getAshAttacks(weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Promised Consort #1", "#2", "#3"]);
    expect(result.attack.stamina).toEqual([42, 42, 48]);
  });

  ng1DummyCases([
    {
      name: "Promised Consort on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-08-58, +10, one handed, by wall clock: the logger's frame count fell behind it by up to 17 frames). #1 (40000): 20 FP, 617 with 12 stance 70-73 frames into it (72 here), 638 with 3 at 111-114 (110), 21 stamina each; #2 143 frames into #1, L2 mashed (142). #2 is its own animation, 40010 (ANIMATION_SEQUENCES): 10 FP, the same hits sooner, 53-55 and 79 frames in (54 and 80 here), 21 stamina each; #3 104 frames into it (102). #3: 10 FP, 380 with 9 at 32 (32), 417 with 3 at 89-90 (92), its wave 889 with 10 at 112-113 (106 here, approximate: it travels), 18 then 30 stamina; #1 again 162 into it (162). Rolled out 143 frames into #1 (142), 110 into #2 (108), and 137 into #3 (136). Its small beams didn't hit",
      weapon: "Greatsword of Radahn (Lord)",
      ash: "Lion's Claw",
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
    },
  ]);

  inGameCases([
    {
      name: "Maliketh's Black Blade's Destined Death",
      note: "Its swings and projectiles each apply Destined Death (21 ticks), and the projectiles lower the enemy's max HP to 90%, which most of the swings' ticks are of. Tested in game at +10 with 99 in every stat on the training dummy (74212 HP): 9509 to 9726, more when the projectiles hit later. Overlapping ticks that land together are added up before rounding down (getStepHpDamages) Each a tick of 67.79 (0.1% of the lowered max HP, plus 1): 5 × 21 × 67 rounding each down",
      weapon: "Maliketh's Black Blade",
      ash: "Lion's Claw",
      enemy: { defense: 123.2, hp: 74212 },
      plainHits: [692, 801, 323, 323, 323],
      hpDamage: { label: "Destined Death", damage: 7098 },
      finalValue: 9560,
    },
  ]);

  it("notes that Destined Death does a little more", () => {
    const result = getAshAttack(getWeapon("Maliketh's Black Blade"), "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.note).toMatch(/a little more/);
  });

  ng1DummyCases([
    {
      name: "Destined Death on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-11-47, Maliketh's Black Blade +10, one handed, by wall clock), twice, L2 mashed: 40 FP; 739 with 7.8 stance 48 frames into the animation (47 here), 1016 with 9 at 121 (120), then the projectiles 334 with 1.8 each at 161, 175 and 188 (158 here, approximate: they travel); 19, 22 and 22 stamina at 47, 119 and 157 frames in; recast 243 frames into the first (244), rolled out 229 into the second (230). Each hit's Destined Death (6850) ticks 21 times, adding up when they overlap (e.g. 460 and 691 at once); 230 a tick (0.1% of 90% of the dummy's 254846 HP, plus 1) once the projectiles' 6865 lowered its max HP, before that 255: 26 of the first cast's ticks, 650 more than calculated. 54467 in all for the two casts: 26928 each here, plus those 650, less 39 (the projectiles' ticks don't all line up as assumed)",
      weapon: "Maliketh's Black Blade",
      ash: "Lion's Claw",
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
      hitFrames: [[49, 122, 160, 160, 160]],
      cycles: [244],
      stamina: [63],
      hpDamages: [[21 * 230, 21 * 230, 4832, 4842, 4837]],
      rolls: [230],
    },
  ]);

  inGameCases([
    {
      name: "Tremendous Phalanx on Moonrithyll's Knight Sword",
      note: "Moonrithyll's Knight Sword's skill, one chain: its 3 swords, then its R2 Tested in game at +10 with 99 in every stat on the training dummy (damage and stance)",
      weapon: "Moonrithyll's Knight Sword",
      ash: "Lion's Claw",
      steps: [[334, 334, 334], [1395]],
      stances: [[8, 8, 8], [15]],
    },
  ]);

  it("has Tremendous Phalanx as one chain of two steps", () => {
    // Moonrithyll's Knight Sword's skill, one chain: its 3 swords, then its R2
    const weapon = getWeapon("Moonrithyll's Knight Sword");
    const variants = getAshAttacks(weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Tremendous Phalanx #1", "#2"]);
  });

  ng1DummyCases([
    {
      name: "Tremendous Phalanx on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-12-34, +10, one handed, three casts, by wall clock): 16 FP and no stamina 66 frames into the animation; its 3 swords 335 with 8 stance each, one 195 frames in and two together (670) at 196, as fitted (HIT_TIME_FITS: they hover, then fire on their own), the same after a roll out of it 100 frames in (102 here), when one missed. An L2 recast 120 frames in (its L2 cancel's 118 plus the press's 2) made new swords in place of the first's, 198-199 into the recast. The R2 follow-up wasn't tested again (in-game-tests.md)",
      weapon: "Moonrithyll's Knight Sword",
      ash: "Lion's Claw",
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
    },
  ]);

  inGameCases([
    {
      name: "Wolf's Assault on a Royal Greatsword",
      note: "The Royal Greatsword's skill. Tested in game at +10 with 99 in every stat on the training dummy (damage, stance, and frost)",
      weapon: "Royal Greatsword",
      ash: "Lion's Claw",
      stepLimit: 1,
      hits: [1340, 1444],
      stance: [10.2, 10.2],
      statuses: { [AttackPowerType.FROST]: [[100, 60]] },
    },
  ]);

  it("has Wolf's Assault as one version", () => {
    const variants = getAshAttacks(getWeapon("Royal Greatsword"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
  });

  ng1DummyCases([
    {
      name: "Wolf's Assault on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-13-25, the Royal Greatsword +10, one handed, three casts, by wall clock): 20 FP and 32 stamina 87 frames into the animation; the slam 1488 with 10.2 stance and 100 frost at 87 (87 here), the explosion 1464 with 10.2 and 60 frost at 153 (154); recast 232 frames in, L2 mashed (232), and rolled out 199 frames in, twice, B mashed (200). The third cast's slam gave Frostbite (25514, a tenth of the dummy's HP plus 30), and its explosion did 1757 with it (×1.2)",
      weapon: "Royal Greatsword",
      ash: "Lion's Claw",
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
      statuses: { [AttackPowerType.FROST]: [[100, 60]] },
    },
    {
      name: "Wolf's Assault with Frostbite on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-13-25, the Royal Greatsword +10, one handed, three casts, by wall clock): 20 FP and 32 stamina 87 frames into the animation; the slam 1488 with 10.2 stance and 100 frost at 87 (87 here), the explosion 1464 with 10.2 and 60 frost at 153 (154); recast 232 frames in, L2 mashed (232), and rolled out 199 frames in, twice, B mashed (200). The third cast's slam gave Frostbite (25514, a tenth of the dummy's HP plus 30), and its explosion did 1757 with it (×1.2)",
      weapon: "Royal Greatsword",
      ash: "Lion's Claw",
      buffs: ["Frostbite"],
      hits: [[null, [1757, null]]],
    },
  ]);

  inGameCases([
    {
      name: "Wave of Destruction on a Ruins Greatsword",
      note: "The Ruins Greatsword's skill. Tested in game at +10 with 99 in every stat on the training dummy (damage and stance)",
      weapon: "Ruins Greatsword",
      ash: "Lion's Claw",
      hits: [662, 1432],
      stance: [5.1, 18],
    },
  ]);

  it("has Wave of Destruction as one version", () => {
    const variants = getAshAttacks(getWeapon("Ruins Greatsword"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
  });

  ng1DummyCases([
    {
      name: "Wave of Destruction on the NG+1 dummy",
      note: "On the Ruins Greatsword +10 on the NG+1 dummy (logs 2026-11-26 14-48-38, one-handed, two casts, and 14-51-07, two-handed, five): the stomp 635 with 5.1 stance (one-handed, one cast; it missed otherwise) 92 frames after L2 (90 here), the wave 1424 with 18 both ways; 32 stamina 90 frames after L2. The wave lands 100-112 frames after L2 as it travels (90 here, approximate). Again in log 2026-11-28 21-14-13 (one-handed, three casts, L2 mashed, by wall clock): 635 and 1424 each time, 87-89 and 96 frames into the animation; 25 FP and 32 stamina 87 frames in (the first cast's stamina wasn't logged); recast 174 and 172 frames in (174 here), rolled out 155 frames in, B mashed (156)",
      weapon: "Ruins Greatsword",
      ash: "Lion's Claw",
      hits: [
        [
          [635, 5.1],
          [1424, 18],
        ],
      ],
      hitFrames: [[90]],
      stamina: [32],
      cycles: [174],
      rolls: [156],
      prefix: ["hitFrames"],
      and: [
        {
          weapon: "Ruins Greatsword",
          ash: "Lion's Claw",
          twoHanding: true,
          hits: [
            [
              [635, 5.1],
              [1424, 18],
            ],
          ],
          hitFrames: [[90]],
          stamina: [32],
          cycles: [174],
          rolls: [156],
          prefix: ["hitFrames"],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Starcaller Cry on a Starscourge Greatsword",
      note: "The Starscourge Greatsword's skill, a chain of two hits. Tested in game at +10 with 99 in every stat on the training dummy: 685 and 15 stance, then 2461 and 10.2. Its stamina, seen in game: 30 for each step, #2's two 15 windows at once both charged (different AttackIndex, unlike Great-Serpent Hunt's)",
      weapon: "Starscourge Greatsword",
      ash: "Lion's Claw",
      steps: [[685], [2461]],
      stances: [[15], [10.2]],
    },
  ]);

  it("has Starcaller Cry as one chain of two steps with 30 stamina each", () => {
    // Its stamina, seen in game: 30 for each step, #2's two 15 windows at once both charged
    // (different AttackIndex, unlike Great-Serpent Hunt's)
    const weapon = getWeapon("Starscourge Greatsword");
    const variants = getAshAttacks(weapon, "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Starcaller Cry #1", "#2"]);
    expect(result.attack.stamina).toEqual([30, 30]);
  });

  ng1DummyCases([
    {
      name: "Starcaller Cry on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-14-58, +10, one handed, five casts): #1 673 with 15 stance 92-94 frames after L2 (92 here), 30 stamina (and 20 FP); #2 122 frames into #1, L2 mashed (124 here, ~124 by wall clock), 2490 with 10.2 76 frames after its press (76: sped up ×1.25 for its first 80 frames), 30 stamina; #1 again 160 frames into #2, L2 mashed (168 here, ~167 by wall clock: the log's frame count fell behind). Rolled out 162 frames into #1 and 135 into #2 (~141 by wall clock), B mashed (164 and 142 here)",
      weapon: "Starscourge Greatsword",
      ash: "Lion's Claw",
      hits: [[[673, 15]], [[2490, 10.2]]],
      hitFrames: [[92], [76]],
      stamina: [30, 30],
      cycles: [124, 168],
      rolls: [164, 142],
    },
  ]);

  inGameCases([
    {
      name: "the Troll Knight's Sword's Troll's Roar",
      note: "Its own version of the skill, a chain like the Ash of War's. Tested in game at +10 with 99 in every stat on the training dummy (damage and stance)",
      weapon: "Troll Knight's Sword",
      ash: "Lion's Claw",
      steps: [[1003], [1695]],
      stances: [[40], [36]],
    },
    {
      name: "the Troll's Hammer's Troll's Roar",
      note: "The Troll's Hammer's, also right in game at +25 with 99 in every stat: 953 with 40 stance, then 1546 with 45",
      weapon: "Troll's Hammer",
      ash: "Lion's Claw",
      steps: [[953], [1546]],
      stances: [[40], [45]],
      roundStance: true,
    },
  ]);

  it("has the Troll Knight's Sword's and the Troll's Hammer's Troll's Roar as one chain", () => {
    // Its own version of the skill, a chain like the Ash of War's
    const variants = getAshAttacks(getWeapon("Troll Knight's Sword"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Troll's Roar #1", "#2"]);
    expect(getAshAttacks(getWeapon("Troll's Hammer"), "Lion's Claw", false)).toHaveLength(1);
  });

  ng1DummyCases([
    {
      name: "the Troll Knight's Sword's Troll's Roar on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-15-35, +10, one handed, five casts; the log's frame count fell behind the wall clock by about 4%, so by wall clock): #1 1203 with 40 stance 87-89 frames after L2 (86 here), 30 stamina (and 22 FP); #2 129-130 frames into #1, R2 mashed (124-125 by frame count; 130 here), 1698 with 36 102-103 frames into it (105 after its press here), 40 stamina; L2 again 156 frames into #1, L2 held (151; 156 here), and rolled out 156 into #1, mashed (151; 156: both its L2 and roll cancels are at 154 at real speed); an R2 out of #2 184 frames in, mashed (185 here)",
      weapon: "Troll Knight's Sword",
      ash: "Lion's Claw",
      hits: [[[1203, 40]], [[1698, 36]]],
      hitFrames: [[86], [105]],
      stamina: [30, 40],
      cycles: [130, 185],
      rolls: [156, 157],
      earliest: [
        { attack: "R2", time: 130 },
        { attack: "R1/R2", time: 185 },
      ],
    },
  ]);

  it("scales the Carian Sorcery Sword's physical damage with Intelligence in vanilla", () => {
    expect(
      getWeapon("Carian Sorcery Sword").attackElementCorrect[AttackPowerType.PHYSICAL],
    ).toEqual({
      str: true,
      dex: true,
      int: true,
    });
  });

  inGameCases([
    {
      name: "the Carian Sorcery Sword's Impaling Thrust",
      note: "Its physical damage scales with Intelligence (AttackElementCorrectParam 20010800), at its staff upgrades' 202% at +25: 1035. The Boss Arena mod it was tested with gives it the standard scaling instead (10000: physical with Strength and Dexterity only), so the test does too. Vanilla's INT scaling is confirmed at +0 and +24 by the next test. Tested in game at +25 with 99 in every stat on the training dummy: 795 (damage and stance)",
      weapon: "Carian Sorcery Sword",
      weaponEdit: (vanilla) => ({
        ...vanilla,
        attackElementCorrect: {
          ...vanilla.attackElementCorrect,
          [AttackPowerType.PHYSICAL]: { str: true as const, dex: true as const },
        },
      }),
      ash: "Lion's Claw",
      hits: [795],
      stance: [24],
      extra: ({ build }) => {
        expect(build.menuAttackPower).toBe(false);
      },
    },
    {
      name: "the Carian Sorcery Sword's R1",
      note: "Its R1s too: the first does 345 in game. And unlike a staff's or seal's, its attack power isn't the menu's misleading catalyst scaling",
      weapon: "Carian Sorcery Sword",
      weaponEdit: (vanilla) => ({
        ...vanilla,
        attackElementCorrect: {
          ...vanilla.attackElementCorrect,
          [AttackPowerType.PHYSICAL]: { str: true as const, dex: true as const },
        },
      }),
      attack: "R1",
      chainWeight: 0.5,
      hits: [345],
    },
    {
      name: "the Carian Sorcery Sword's Impaling Thrust in vanilla",
      note: "In vanilla, with Intelligence",
      weapon: "Carian Sorcery Sword",
      ash: "Lion's Claw",
      hits: [1035],
    },
  ]);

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
      attack: getAttackData(weapon, "R1", true, 0.5),
    });
    const physical = build.breakdown!.find((row) => row.damageType === AttackPowerType.PHYSICAL)!;
    const magic = build.breakdown!.find((row) => row.damageType === AttackPowerType.MAGIC)!;
    expect([physical.base, Math.floor(physical.total - physical.base)]).toEqual([38, 22]);
    expect([magic.base, Math.floor(magic.total - magic.base)]).toEqual([69, 14]);
  });

  inGameCases([
    {
      name: "the Carian Sorcery Sword's R1s in vanilla",
      note: 'Tested in vanilla, two handed at +0 with 80 STR, 80 DEX, 23 INT, 43 FAI, 61 ARC, on an NG+ Haligtree Foot Soldier (147.6 defense, -10% pierce negation): R1s 25, 25, 26, 26, 27, 30, and Impaling Thrust 98; at +24, Impaling Thrust 560. The menu showed 38 + 22 physical and 69 + 14 magic at +0, as calculated (38 + 22.9, 69 + 14.3). Physical scales with INT in vanilla: without it, every R1 is 1-2 lower and Impaling Thrust 91 (472 at +24). R1s 1, 3, and 5 come out 1 low (24.9, 25.9, and 26.9): see "Off by one" in known-issues.md',
      weapon: "Carian Sorcery Sword",
      twoHanding: true,
      upgrade: 0,
      attributes: { str: 80, dex: 80, int: 23, fai: 43, arc: 61 },
      enemy: {
        defense: 147.6,
        negation: [0, 0, 0, -20, 20],
        physicalNegation: { pierce: -10 },
      },
      attack: "R1",
      chainWeight: 0.5,
      // (1 below the game's on hits 1, 3, and 5)
      firstHits: [24, 25, 25, 26, 26, 30],
    },
    {
      name: "the Carian Sorcery Sword's Impaling Thrust in vanilla at +0",
      note: 'Tested in vanilla, two handed at +0 with 80 STR, 80 DEX, 23 INT, 43 FAI, 61 ARC, on an NG+ Haligtree Foot Soldier (147.6 defense, -10% pierce negation): R1s 25, 25, 26, 26, 27, 30, and Impaling Thrust 98; at +24, Impaling Thrust 560. The menu showed 38 + 22 physical and 69 + 14 magic at +0, as calculated (38 + 22.9, 69 + 14.3). Physical scales with INT in vanilla: without it, every R1 is 1-2 lower and Impaling Thrust 91 (472 at +24). R1s 1, 3, and 5 come out 1 low (24.9, 25.9, and 26.9): see "Off by one" in known-issues.md',
      weapon: "Carian Sorcery Sword",
      twoHanding: true,
      upgrade: 0,
      attributes: { str: 80, dex: 80, int: 23, fai: 43, arc: 61 },
      enemy: {
        defense: 147.6,
        negation: [0, 0, 0, -20, 20],
        physicalNegation: { pierce: -10 },
      },
      ash: "Lion's Claw",
      firstHits: [98],
    },
    {
      name: "the Carian Sorcery Sword's Impaling Thrust in vanilla at +24",
      note: 'Tested in vanilla, two handed at +0 with 80 STR, 80 DEX, 23 INT, 43 FAI, 61 ARC, on an NG+ Haligtree Foot Soldier (147.6 defense, -10% pierce negation): R1s 25, 25, 26, 26, 27, 30, and Impaling Thrust 98; at +24, Impaling Thrust 560. The menu showed 38 + 22 physical and 69 + 14 magic at +0, as calculated (38 + 22.9, 69 + 14.3). Physical scales with INT in vanilla: without it, every R1 is 1-2 lower and Impaling Thrust 91 (472 at +24). R1s 1, 3, and 5 come out 1 low (24.9, 25.9, and 26.9): see "Off by one" in known-issues.md',
      weapon: "Carian Sorcery Sword",
      twoHanding: true,
      upgrade: 24,
      attributes: { str: 80, dex: 80, int: 23, fai: 43, arc: 61 },
      enemy: {
        defense: 147.6,
        negation: [0, 0, 0, -20, 20],
        physicalNegation: { pierce: -10 },
      },
      ash: "Lion's Claw",
      firstHits: [560],
    },
  ]);

  inGameCases([
    {
      name: "the Frozen Needle's Impaling Thrust",
      note: "Tested in game at +25 with 99 in every stat on the training dummy (damage, stance, and frost)",
      weapon: "Frozen Needle",
      ash: "Lion's Claw",
      hits: [899],
      stance: [24],
      statuses: { [AttackPowerType.FROST]: [[60]] },
    },
    {
      name: "the Crystal Spear's Impaling Thrust",
      note: "The Crystal Spear's, also right in game at +25 with 99 in every stat: 1139 with 30 stance",
      weapon: "Crystal Spear",
      ash: "Lion's Claw",
      steps: [[1139]],
      stances: [[30]],
      roundStance: true,
    },
  ]);

  it("times War Cry's R2 chains", () => {
    // Its buffed R2s on a Greataxe, chained as fast as possible in game (60 fps), from the R2 #1
    // press: R2 #1's hit, R2 #2's, and the next R2 #1's. Measured one handed 57, 127, 225 (charged
    // 142, 299, 483), and two handed 59, 129, 232 (charged 144, 301, 486)
    const frames = (seconds: number) => Math.round(seconds * 60);
    const chain = (version: string, twoHanding: boolean) => {
      const ash = getAshAttack(getWeapon("Greataxe"), withFollowUp("War Cry", version), twoHanding);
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
      getWeapon("Ornamental Straight Sword"),
      withFollowUp("Golden Tempering", "R2"),
      false,
    );
    if (!("attack" in ash)) throw new Error(ash.unavailableReason);
    expect(frames(ash.attack.stepTimes![0].hits[0])).toBe(43);
    expect(ash.attack.cycleTimes!.map(frames)).toEqual([69]);
    // Charged, holding R2 down through its R2 cancel: first hits 239 frames apart (3347, 3586)
    const charged = getAshAttack(
      getWeapon("Ornamental Straight Sword"),
      withFollowUp("Golden Tempering", "Charged R2"),
      false,
    );
    if (!("attack" in charged)) throw new Error(charged.unavailableReason);
    expect(charged.attack.cycleTimes!.map(frames)).toEqual([239]);
  });

  inGameCases([
    {
      name: "Dynast's Finesse on a Bloody Helice",
      note: 'The Bloody Helice\'s skill, one chain labeled "Follow-up R2": its thrust, then the follow-up R2. Tested in game at +25 with 99 in every stat on the training dummy (damage, stance, and blood loss)',
      weapon: "Bloody Helice",
      ash: "Lion's Claw",
      steps: [[1299], [607, 647]],
      stances: [[33], [11, 11]],
      statuses: { [AttackPowerType.BLEED]: [[104], [104, 104]] },
    },
  ]);

  it("times Dynast's Finesse as one chain labeled Follow-up R2", () => {
    // The Bloody Helice's skill, one chain labeled "Follow-up R2": its thrust, then the follow-up R2.
    const weapon = getWeapon("Bloody Helice");
    const variants = getAshAttacks(weapon, "Lion's Claw", false);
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
  });

  ng1DummyCases([
    {
      name: "Dynast's Finesse's thrust with armor on the NG+1 dummy",
      note: "On the NG+1 dummy (log 2026-11-28 15-07-00), the thrust three times: without armor 1688, with four Rakshasa pieces 1827 (their ×1.02 multiplied, ×1.0824), with Ansbach's set 1925 (Wise Man's Mask ×1.05 and the other pieces ×1.03 multiplied, 1.1474 truncated once to a whole percent: ×1.14), each with 33 stance and 104 blood loss. The backstep cost 17 stamina and the thrust 29. The thrust hit 81-83 frames after L2 (R2 pressed 34-38 frames after it, buffered until its animation started 55-56 after L2)",
      weapon: "Bloody Helice",
      ash: "Lion's Claw",
      step: 0,
      floorDamage: true,
      status: [AttackPowerType.BLEED],
      hits: [[1688, 33, 104]],
      stamina: [46],
      hitFrames: [82],
      prefix: ["stamina", "hitFrames"],
      and: [
        {
          weapon: "Bloody Helice",
          ash: "Lion's Claw",
          buffs: ["Rakshasa Helm", "Rakshasa Armor", "Rakshasa Gauntlets", "Rakshasa Greaves"],
          step: 0,
          floorDamage: true,
          status: [AttackPowerType.BLEED],
          hits: [[1827, 33, 104]],
        },
        {
          weapon: "Bloody Helice",
          ash: "Lion's Claw",
          buffs: ["Wise Man's Mask", "Ansbach's Attire", "Ansbach's Manchettes", "Ansbach's Boots"],
          step: 0,
          floorDamage: true,
          status: [AttackPowerType.BLEED],
          hits: [[1925, 33, 104]],
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Dynast's Finesse's whole chain on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-17-45, +10, one handed, six casts, no armor): the backstep 17 stamina (5 FP), the thrust 54 frames into it with R2 mashed (56 after L2 here), 1688 with 33 stance and 104 blood loss 82-83 frames after L2 (82), 29 stamina (7 FP); the follow-up R2 42 frames into the thrust, mashed (40 into it here, 96 after L2), 762 and 626, each 11 stance and 104 blood loss, 36-37 and 63 frames in (38 and 64 after its press here), 11 then 23 stamina (7 FP). L2 again 120 frames into the follow-up (120), rolled out 108 into it (108) and 80 into the thrust (78 into it here, its roll cancel's early window), and an R2 out of it 108 in (108), each mashed. The second hit's blood loss procs (38326, 15% of the dummy's HP plus 100)",
      weapon: "Bloody Helice",
      ash: "Lion's Claw",
      status: [AttackPowerType.BLEED],
      hits: [
        [[1688, 33, 104]],
        [
          [762, 11, 104],
          [626, 11, 104],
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
      leads: [56],
      prefix: ["leads"],
    },
  ]);

  inGameCases([
    {
      name: "Thundercloud Form on a Dragon King's Cragblade, uncharged",
      note: "The Dragon King's Cragblade's skill. Tested in game at +10 with 99 in every stat on the training dummy: uncharged right as it was (its lightning once), charged 2783 and 45 stance in all (its lightning loops 6 times)",
      weapon: "Dragon King's Cragblade",
      ash: { ash: "Thundercloud Form", followUp: "Uncharged" },
      allTotal: 1661,
      allStance: 13,
    },
    {
      name: "Thundercloud Form on a Dragon King's Cragblade, charged",
      note: "The Dragon King's Cragblade's skill. Tested in game at +10 with 99 in every stat on the training dummy: uncharged right as it was (its lightning once), charged 2783 and 45 stance in all (its lightning loops 6 times)",
      weapon: "Dragon King's Cragblade",
      ash: { ash: "Thundercloud Form", followUp: "Charged" },
      allTotal: 2783,
      allStance: 45,
    },
  ]);

  it("has Thundercloud Form as an uncharged and a charged version", () => {
    const variants = getAshAttacks(getWeapon("Dragon King's Cragblade"), "Lion's Claw", false);
    expect(variants.map(({ variant }) => variant?.short)).toEqual(["Uncharged", "Charged"]);
  });

  ng1DummyCases([
    {
      name: "Thundercloud Form on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-18-55, +10, one handed; by wall clock where the log's frame count fell behind). Tapped, four times: its first lightning 136 with 2 stance 64 frames after L2 (64 here; was 62, before_release), 5 stamina (none the first time), its release (826040001) 66 frames into the start (68 after L2 here), then its bolt 1935 with 11 17-19 frames into it (14 here, its window's start: it lands 3-5 frames in, charged too), 33 stamina and 28 FP; L2 again 114 frames into the release, mashed (180 after L2 here, 112 into it), and rolled out 106 into it (104 here). Held, four times: 6 lightning, each 136 with 2 and 5 stamina, 62, 77, 92, 107, 125 and 141 frames into it (64-143 after L2 here), then the bolt 2607 with 33 163-164 frames in (161 after L2 here), 33 stamina and 28 FP; rolled out 232 frames after L2 (233)",
      weapon: "Dragon King's Cragblade",
      ash: { ash: "Thundercloud Form", followUp: "Uncharged" },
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
      and: [
        {
          weapon: "Dragon King's Cragblade",
          ash: { ash: "Thundercloud Form", followUp: "Charged" },
          hits: [[...Array(6).fill([136, 2]), [2607, 33]]],
          hitFrames: [[64, 78, 93, 109, 127, 143, 161]],
          stamina: [63],
          rolls: [233],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Unending Dance on a Dancing Blade of Ranah",
      note: "The Dancing Blade of Ranah's skill: its opening slash, then 12 looping slashes. Tested in game at +25 with 99 in every stat on the training dummy: right, varying with how long it's held (the loop cycles while it's held, and can stop early; noted)",
      weapon: "Dancing Blade of Ranah",
      ash: "Lion's Claw",
      // (its opening, then a pass of its loop)
      steps: [[526], [319, 409, 319, 319, 319, 319, 526, 585, 409, 297, 585, 319]],
      finalValue: 5251,
      attackNote: /while the skill is held/,
    },
  ]);

  it("has Unending Dance as one version", () => {
    const variants = getAshAttacks(getWeapon("Dancing Blade of Ranah"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
  });

  ng1DummyCases([
    {
      name: "Unending Dance on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-20-23, +10, one handed, held, five casts): its opening slash 556 with 6 stance 34-35 frames after L2 (35 here), 8 stamina, then its loop 44-45 after L2 (45), a pass every 252 frames (its animation's length; was 231 here, the average gap of its windows), its slashes 336 / 1.5, 431 / 2, 336 / 1.5, 336 / 2, 336 / 1.5, 336 / 2, 556 / 3, 620 / 3.5, 744 / 4.5 (two at once: 431 and 313), 620 / 3.5 and 336 / 1.5 at 35, 42, 90, 99, 112, 121, 153, 163, 211, 241 and 247 frames into it (0-4 after their windows open, LOOP_FITS), 58 stamina a pass, each window's as it opens",
      weapon: "Dancing Blade of Ranah",
      ash: "Lion's Claw",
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
    },
  ]);

  inGameCases([
    {
      name: "Death Flare on an Eclipse Shotel",
      note: "The Eclipse Shotel's skill, labeled as a follow-up. Tested in game at +25 with 99 in every stat on the training dummy (damage and stance)",
      weapon: "Eclipse Shotel",
      ash: "Lion's Claw",
      hits: [1153],
      stance: [30],
    },
  ]);

  it("has Death Flare as one follow-up version", () => {
    const variants = getAshAttacks(getWeapon("Eclipse Shotel"), "Lion's Claw", false);
    expect(variants.map(({ variant }) => variant)).toEqual([
      { label: "Death Flare (Follow-up)", short: "Follow-up" },
    ]);
  });

  ng1DummyCases([
    {
      name: "Death Flare on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-21-31, +10, one handed, three casts): its stance (16 FP, 43 frames in), then L2 again for its flare 48 frames in, mashed, twice (ANIMATION_SEQUENCES: it was timed as the flare alone), 1298 with 30 stance (1297 here) 59-60 frames into the flare, 108 after the first L2 (108 here), 28 stamina and 16 FP; L2 again goes back to the stance 123 frames into the flare (172 after the stance's L2 here, 48 + 122 + 2). Rolled out 111 frames into the flare, B mashed (160 after the stance's L2 here: 48 + 110 + 2), and 83 into the stance; an R2 out of the stance 134 frames in",
      weapon: "Eclipse Shotel",
      ash: "Lion's Claw",
      hits: [[[1297, 30]]],
      hitFrames: [[108]],
      stamina: [28],
      cycles: [172],
      rolls: [160],
    },
  ]);

  inGameCases([
    {
      name: "Revenger's Blade on a Falx",
      note: "The Falx's skill: its slash, or its charged slash, each followed by its R2. Tested in game at +25 with 99 in every stat on the training dummy: the slash and R2 right (damage, stance, and blood loss), the charged slash 1327, 15 stance, and 110 blood loss",
      weapon: "Falx",
      ash: "Lion's Claw",
      variant: "Revenger's Blade",
      stepTotals: [1370, 2684],
      stepStances: [10, 24.5],
      stepStatusTotals: { [AttackPowerType.BLEED]: [110, 385] },
    },
    {
      name: "Revenger's Blade (Charged) on a Falx",
      note: "The Falx's skill: its slash, or its charged slash, each followed by its R2. Tested in game at +25 with 99 in every stat on the training dummy: the slash and R2 right (damage, stance, and blood loss), the charged slash 1327, 15 stance, and 110 blood loss",
      weapon: "Falx",
      ash: "Lion's Claw",
      variant: "Revenger's Blade (Charged)",
      stepTotals: [1327, 2684],
      stepStances: [15, 24.5],
      stepStatusTotals: { [AttackPowerType.BLEED]: [110, 385] },
    },
  ]);

  const revengerR2 = {
    hits: [...Array(5).fill([234, 3.5]), [859, 3.5], [859, 3.5]],
    hitFrames: [36, 50, 64, 82, 96, 144, 144],
  };
  ng1DummyCases([
    {
      name: "Revenger's Blade on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-22-14, +10, one handed). Tapped, six times: its release (910040001) 45 frames into its start (47 after L2 here), its two slashes together, 1462 with 10 stance and 110 blood loss (731, 5 and 55 each here), 63-64 frames after L2 (63), 14 stamina (15 FP); L2 again 44 frames into the release, mashed (42 here), rolled out 52 into it, mashed (50). Held, twice: 1427 with 15 and 110 (929 and 498 here) 106 frames after L2 (106), 22 stamina. Its R2 follow-up 32 frames into the release (79 after L2), R2 mashed (30 into it here, 77 after L2: was at the L2 cancel, 89, before the follow-up's button was R2): 5 hits of 234 with 3.5 and 55, 36, 50, 64-65, 81 and 96 frames in, then 859 twice at once with 3.5 and 55 each, 145-146 in (36-144 after its press here), 2 stamina each and 22 for the last two (and 10 FP); rolled out 172 frames into it, mashed (172). Blood loss doesn't build up for a while after it procs (38326): the R2's first hit's after one",
      weapon: "Falx",
      ash: { ash: "Revenger's Blade", followUp: " chain" },
      hits: [
        [
          [731, 5],
          [731, 5],
        ],
        revengerR2.hits,
      ],
      hitFrames: [[63, 63], revengerR2.hitFrames],
      stamina: [14, 32],
      cycles: [77, 192],
      rolls: [97, 172],
      and: [
        {
          weapon: "Falx",
          ash: { ash: "Revenger's Blade", followUp: "Charged chain" },
          hits: [
            [
              [929, 5],
              [498, 10],
            ],
            revengerR2.hits,
          ],
          hitFrames: [[106, 106], revengerR2.hitFrames],
          stamina: [22, 32],
          cycles: [120, 192],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Horn Calling on a Horned Warrior's Sword",
      note: "The Horned Warrior's Sword's skill: its slash and its projectile. Tested in game at +10 with 99 in every stat on the training dummy (damage and stance)",
      weapon: "Horned Warrior's Sword",
      ash: "Lion's Claw",
      hits: [610, 1106],
      stance: [5, 12],
    },
  ]);

  it("has Horn Calling as one version", () => {
    const variants = getAshAttacks(getWeapon("Horned Warrior's Sword"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
  });

  ng1DummyCases([
    {
      name: "Horn Calling on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-23-36, +10, one handed, three casts, 17 FP each): the slash 648 with 5 stance (4.78 as logged, the dummy's stance recovering) 42 frames after L2 (42 here), 71 stamina with it; the horns 1493 with 12 stance 91 frames into the animation, 51 after the slash (93 after L2 here: HIT_TIME_FITS, its chain of bullets), also on the first cast, whose slash missed from further away (and whose stamina wasn't taken, the log's first action). Recast 140-141 frames after the last, L2 mashed (141 here; the logger's frame count says 131), and rolled out 126-127 frames into it, mashed (125 here; 121 by the frame count)",
      weapon: "Horned Warrior's Sword",
      ash: "Lion's Claw",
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
    },
  ]);

  inGameCases([
    {
      name: "Magma Shower on a Magma Blade",
      note: "The Magma Blade's skill, one chain: its slash and magma, then its follow-up. Tested in game at +25 with 99 in every stat on the training dummy: stance right, and its magma's pool can hit many times, counted at the most seen: 1119 for #1, its 619 slash and 4 hits of 125, and 3239 with #2's 346 and 774 and 8 more",
      weapon: "Magma Blade",
      ash: "Lion's Claw",
      steps: [
        [619, 125, 125, 125, 125],
        [346, 774, 125, 125, 125, 125, 125, 125, 125, 125],
      ],
      total: 1119,
      allTotal: 3239,
    },
    {
      name: "Magma Shower with the Talisman of the Dread on a Magma Blade",
      note: "With the Talisman of the Dread (×1.15 for its hits, category 123), also right in game",
      weapon: "Magma Blade",
      ash: "Lion's Claw",
      buffs: ["Talisman of the Dread"],
      steps: [
        [712, 144, 144, 144, 144],
        [397, 890, 144, 144, 144, 144, 144, 144, 144, 144],
      ],
    },
  ]);

  it("has Magma Shower as one chain of two steps", () => {
    const variants = getAshAttacks(getWeapon("Magma Blade"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Magma Shower #1", "#2"]);
  });

  ng1DummyCases([
    {
      name: "Magma Shower on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-24-38, +10, one handed, five #1s and three #2s): #1's slash 656 with 14.5 stance 36-39 frames into its animation (36 here, 38 from the press), 15 stamina at its window; its pool's 4 hits of 129 57-58, 82-83, 106-108 and 131-133 frames in (58, 83, 107 and 132 here: HIT_TIME_FITS, its magma falls before the pool forms). #2 48 frames into #1, L2 mashed (48 here): its slashes 362 with 4.5 and 833 with 14.5, 17 and 45 frames in (16 and 44 here), 10 and 15 stamina at their windows; its two pools' 8 hits of 129 from 46-48 and 74-76 frames in, then about every 25 (47 to 150 here). #1 again 91 frames into #2 (92 here). Rolled out 69-70 frames into #1 and 82 into #2, mashed (70 and 82 here)",
      weapon: "Magma Blade",
      ash: "Lion's Claw",
      hits: [
        [[656, 14.5], ...Array(4).fill([129, 0])],
        [[362, 4.5], [833, 14.5], ...Array(8).fill([129, 0])],
      ],
      hitFrames: [
        [38, 60, 85, 109, 134],
        [18, 46, 49, 74, 77, 98, 102, 123, 126, 152],
      ],
      stamina: [15, 25],
      cycles: [48, 92],
      rolls: [70, 82],
    },
  ]);

  inGameCases([
    {
      name: "Flowing Form on a Nox Flowing Sword",
      note: "The Nox Flowing Sword's skill. Tested in game at +25 with 99 in every stat on the training dummy (damage and stance)",
      weapon: "Nox Flowing Sword",
      ash: "Lion's Claw",
      steps: [[1196]],
      stances: [[22]],
    },
  ]);

  it("has Flowing Form as one version", () => {
    const variants = getAshAttacks(getWeapon("Nox Flowing Sword"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
  });

  ng1DummyCases([
    {
      name: "Flowing Form on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-25-16, a Nox Flowing Sword +10, one handed, two casts): 1316 with 22 stance 68 frames into the animation (68 here, 70 from the press), 27 stamina a frame before it (its window at 68); recast 133 frames into it, L2 mashed (134 here), and rolled out 103 frames into the recast, mashed (104 here)",
      weapon: "Nox Flowing Sword",
      ash: "Lion's Claw",
      hits: [[[1316, 22]]],
      hitFrames: [[70]],
      stamina: [27],
      cycles: [134],
      rolls: [104],
    },
  ]);

  inGameCases([
    {
      name: "Rancor Slash on a Spirit Sword",
      note: "The Spirit Sword's and Spirit Glaive's skill, one chain: its 2 slashes and 2 spirit projectiles, then its follow-up and 3 more. Every hit gets the skill's 20 magic buff. Tested in game on the Spirit Sword +10 with 99 in every stat on the training dummy: the 5 spirits 995 by themselves, #1 1142, and 2042 with #2 (one spirit missed: 2241 if all hit), and stance right",
      weapon: "Spirit Sword",
      ash: "Lion's Claw",
      steps: [
        [372, 372, 199, 199],
        [502, 199, 199, 199],
      ],
      total: 1142,
    },
    {
      name: "Rancor Slash on a Spirit Glaive",
      note: "The Spirit Glaive's, also right in game at +10 with 99 in every stat",
      weapon: "Spirit Glaive",
      ash: "Lion's Claw",
      steps: [
        [502, 502, 196, 196],
        [673, 196, 196, 196],
      ],
    },
    {
      name: "Rancor Slash's frost on a Spirit Sword",
      note: "Frost: the buff's 80 on the slashes, times their status motion value and share of the buff (75% each for the first two): about 170 for all three in game, none on the spirits",
      weapon: "Spirit Sword",
      ash: "Lion's Claw",
      statuses: {
        [AttackPowerType.FROST]: [
          [45, 45, undefined, undefined],
          [80, undefined, undefined, undefined],
        ],
      },
    },
  ]);

  it("has Rancor Slash as one chain of two steps", () => {
    // The Spirit Sword's and Spirit Glaive's skill, one chain: its 2 slashes and 2 spirit projectiles,
    // then its follow-up and 3 more
    for (const name of ["Spirit Sword", "Spirit Glaive"]) {
      const variants = getAshAttacks(getWeapon(name), "Lion's Claw", false);
      expect(variants).toHaveLength(1);
      const result = variants[0].ash;
      if (!result || !("attack" in result)) throw new Error();
      expect(result.attack.stepLabels).toEqual(["Rancor Slash #1", "#2"]);
    }
  });

  const spirit = [200, 1];
  ng1DummyCases([
    {
      name: "Rancor Slash on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-25-55, a Spirit Sword +10, one handed, seven chains, 12 FP a step): #1's slashes 382 with 4.25 stance and 45 frost each, 54-55 and 79 frames into its animation (54 and 78 here, from the press 56 and 80), 18 stamina each at their windows; its 2 spirits 200 with 1 stance 61-62 and 79 frames in (62 and 79 here: HIT_TIME_FITS, they fly slowly; the second logged with the second slash, 582). #2 99-100 frames into #1, L2 mashed (100 here): its slash 517 with 6 stance and 80 frost 37 frames in (36 here), 27 stamina, but only 1 or 2 of its 3 spirits, 67-74 frames in (67, 71 and 74 here; the NG test also saw one miss). #1 again 97-98 frames into #2 (98 here); rolled out of #2 85 frames in, mashed (86 here). After Frostbite (25514, a tenth of the dummy's HP plus 30, from #2's frost), ×1.2: 459, 621 and 240. From further away the slashes missed and the spirits landed later (137 and 149 frames into #1)",
      weapon: "Spirit Sword",
      ash: "Lion's Claw",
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
      statuses: {
        [AttackPowerType.FROST]: [
          [45, 45, undefined, undefined],
          [80, undefined, undefined, undefined],
        ],
      },
      and: [
        {
          weapon: "Spirit Sword",
          ash: "Lion's Claw",
          buffs: ["Frostbite"],
          damages: [
            [459, 459, 240, 240],
            [621, 240, 240, 240],
          ],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "the Wing of Astel's Nebula",
      note: "Its 11 explosions can each hit, 3 on a human-sized enemy: counted, and noted. Tested in game at +25 with 99 in every stat on the training dummy: 703 and 13 stance each",
      weapon: "Wing of Astel",
      ash: "Lion's Claw",
      hits: [703, 703, 703],
      stance: [13, 13, 13],
      attackNote: /3 of its 11 explosions/,
    },
    {
      name: "the Bastard's Stars' Nebula",
      note: "The Bastard's Stars' version has its own note: its swing and its projectile, which can hit several times. Tested in game at +10 with 99 in every stat: its numbers right",
      weapon: "Bastard's Stars",
      ash: "Lion's Claw",
      hits: [1006, 1062],
      stance: [9, 13],
    },
  ]);

  it("notes that the Bastard's Stars' Nebula counts one hit of its projectile", () => {
    // The Bastard's Stars' version has its own note: its swing and its projectile, which can hit
    // several times
    const stars = getAshAttack(getWeapon("Bastard's Stars"), "Lion's Claw", false);
    if (!("attack" in stars)) throw new Error(stars.unavailableReason);
    expect(stars.attack.note).toBe("Counts one hit of its projectile, which can hit several times");
  });

  ng1DummyCases([
    {
      name: "Nebula on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-26-46, a Wing of Astel +10, one handed, eleven casts, the first three from further away, missing): 27 stamina 62 frames into the animation (62 here, 64 from the press: its window); its explosions 718 with 13 stance each, but only 2 or 3 a cast (3 here), 118-125, 143-156 and 153-183 frames in (fitted at 121, 150 and 168). Recast 111-113 frames after the last, L2 mashed (112 here), and rolled out 101 frames in, mashed (100 here)",
      weapon: "Wing of Astel",
      ash: "Lion's Claw",
      hits: [
        [
          [718, 13],
          [718, 13],
          [718, 13],
        ],
      ],
      hitFrames: [[123, 152, 170]],
      stamina: [27],
      cycles: [112],
      rolls: [100],
    },
  ]);

  inGameCases([
    {
      name: "Bloodhound's Finesse on a Bloodhound's Fang",
      note: "The Bloodhound's Fang's skill, one chain: its slash, then its R2. Tested in game at +10 with 99 in every stat on the training dummy",
      weapon: "Bloodhound's Fang",
      ash: "Lion's Claw",
      steps: [[1658], [1785]],
      stances: [[22], [22]],
      statuses: { [AttackPowerType.BLEED]: [[55], [55]] },
    },
  ]);

  it("has Bloodhound's Finesse as one chain of two steps", () => {
    const result = getAshAttack(getWeapon("Bloodhound's Fang"), "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.stepLabels).toEqual(["Bloodhound's Finesse #1", "#2"]);
  });

  ng1DummyCases([
    {
      name: "Bloodhound's Finesse on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-27-45, +10, one handed, three #1s and two #2s): #1's slash 1823 with 22 stance and 55 bleed 48-49 frames into its animation (46 here, its window's start, 48 from the press), 32 stamina at its window; #2 (R2) 108 frames into #1, pressed early (108 here), 1964 with 22 stance and 55 bleed 54 frames in (50 here, 52 from the press), 32 stamina at its window; #1 again 120 frames into #2 (120 here). Rolled out 120 frames into #1 and 102 into #2, mashed (120 and 102 here)",
      weapon: "Bloodhound's Fang",
      ash: "Lion's Claw",
      hits: [[[1823, 22]], [[1964, 22]]],
      hitFrames: [[48], [52]],
      stamina: [32, 32],
      cycles: [108, 120],
      rolls: [120, 102],
      statuses: { [AttackPowerType.BLEED]: [[55], [55]] },
    },
  ]);

  inGameCases([
    {
      name: "Horn Calling: Storm on a Horned Warrior's Greatsword",
      note: "The Horned Warrior's Greatsword's skill, one chain of three steps. Each slash fires a wind projectile, but only the first hits, and only point blank, so it's left out. Tested in game at +25 with 99 in every stat on the training dummy: 1919 for #1 (with the 131 wind), 3741 with #2, and 5597 with #3",
      weapon: "Horned Warrior's Greatsword",
      ash: "Lion's Claw",
      stepTotals: [1919 - 131, 3741 - 1919, 5597 - 3741],
      attackNote: false,
    },
  ]);

  it("has Horn Calling: Storm as one chain of three steps", () => {
    const variants = getAshAttacks(getWeapon("Horned Warrior's Greatsword"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Horn Calling: Storm #1", "#2", "#3"]);
  });

  ng1DummyCases([
    {
      name: "Horn Calling: Storm on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-28-22, +10, one handed, four chains; the logger's frame count fell behind, so by game time and wall clock, up to 4 apart): each hit 1% more than the last (motion values 99 to 104), 897 with 13.2 stance, 906, then #2's 915 and 924 (923 here), #3's 932 and 941, each 5.5 stance after the first; 13 stamina a slash, #3's second 20, at their windows (56 and 94 frames into #1, 58 and 86 into #2 and #3), the slashes landing 4-9 frames later (#1's first 65, 56 here: recorded, not fitted). #2 125-127 frames into #1, L2 mashed (124 here), #3 108-110 into #2 (108), #1 again 142-146 into #3 (144). Rolled out 145-147 frames into #1, 141-146 into #3 and 133-136 into #2, mashed (144, 144 and 134 here). #1's winds (118 with 2.75 stance as they're made) hit 0 to 2 times a chain, #2's and #3's never, so none count",
      weapon: "Horned Warrior's Greatsword",
      ash: "Lion's Claw",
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
    },
  ]);

  inGameCases([
    {
      name: "Magma Guillotine on a Magma Wyrm's Scalesword",
      note: "The Magma Wyrm's Scalesword's skill, one chain: its slash and 5 hits of its lava (its explosion doesn't add to the slash), then its follow-up. Tested in game at +25 with 99 in every stat on the training dummy: 1566 for the slash, 2526 with the lava, 4841 with the follow-up Stance right too, and the lava hits are hits, not damage over time",
      weapon: "Magma Wyrm's Scalesword",
      ash: "Lion's Claw",
      steps: [
        [1566, 192, 192, 192, 192, 192],
        [650, 1665],
      ],
      total: 2526,
      allTotal: 4841,
      stances: [
        [16.5, 0, 0, 0, 0, 0],
        [33, 5.5],
      ],
      noTicks: true,
    },
    {
      name: "Magma Guillotine with the Talisman of the Dread on a Magma Wyrm's Scalesword",
      note: "With the Talisman of the Dread (×1.15 for its hits, category 123), also right in game",
      weapon: "Magma Wyrm's Scalesword",
      ash: "Lion's Claw",
      buffs: ["Talisman of the Dread"],
      steps: [
        [1801, 221, 221, 221, 221, 221],
        [747, 1915],
      ],
    },
  ]);

  it("has Magma Guillotine as one chain of two steps", () => {
    const variants = getAshAttacks(getWeapon("Magma Wyrm's Scalesword"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Magma Guillotine #1", "#2"]);
  });

  ng1DummyCases([
    {
      name: "Magma Guillotine on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-29-27, +10, one handed, five casts): #1's slash 1725 with 16.5 stance 82 frames into its animation (84 after L2 here), 44 stamina at 81, 20 FP; its lava 210 five times, 115, 176, 236, 296 and 356 frames in by wall clock (117 to 358 here: HIT_TIME_FITS), with no stance. #2 109 frames into #1 with L2 pressed early (110 here), 695 with 33 and 1835 with 5.5, 63 and 99 frames into it by wall clock (61 and 92 by the logger's count; 64 and 100 here), 17 and 13 stamina, 10 FP; #1 again 213 frames into #2 by wall clock (200 by count; 214 here). Rolled out of #1 152 and 154 frames in and #2 177 by wall clock (151, 144 and 165 by count), mashed (153 and 178 here)",
      weapon: "Magma Wyrm's Scalesword",
      ash: "Lion's Claw",
      hits: [
        [[1725, 16.5], ...Array(5).fill([210, 0])],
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
    },
  ]);

  inGameCases([
    {
      name: "Cursed-Blood Slice on a Morgott's Cursed Sword",
      note: "Morgott's Cursed Sword's skill, one chain: its slash, then its follow-up. Tested in game at +10 with 99 in every stat on the training dummy (damage, stance, and blood loss; #1's slash lands 70 frames after L2 and its explosion 107, #2's slash 52)",
      weapon: "Morgott's Cursed Sword",
      ash: "Lion's Claw",
      steps: [[851, 226], [851]],
      stances: [[10.12, 8], [13.2]],
      // (blood loss in 32-bit floats, as the game computes it)
      statuses: { [AttackPowerType.BLEED]: [[101, 64], [101]] },
    },
  ]);

  it("has Cursed-Blood Slice as one chain of two steps", () => {
    const variants = getAshAttacks(getWeapon("Morgott's Cursed Sword"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Cursed-Blood Slice #1", "#2"]);
  });

  ng1DummyCases([
    {
      name: "Cursed-Blood Slice on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-30-22, +10, one handed, six casts of #1, four of #2): #1's slash 907 with 10.12 stance and 101 blood loss 68-69 frames into its animation (70 after L2 here), 14 stamina at 66-68, 20 FP; its explosion 253 with 8 and 64, 106 frames in (107 here), but only when #1 ran that long (in-game-tests.md). #2 (its own animation, 40010: ANIMATION_SEQUENCES) 83-85 frames into #1 with L2 pressed early (84 here), 907 with 13.2 and 101 at 52 (52 here), 14 stamina at 49-50, 20 FP; #1 again 107-109 frames into #2 (110 here). Rolled out of #1 100 frames in and #2 84, B pressed early (102 and 86 here)",
      weapon: "Morgott's Cursed Sword",
      ash: "Lion's Claw",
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
      statuses: { [AttackPowerType.BLEED]: [[101, 64], [101]] },
    },
  ]);

  inGameCases([
    {
      name: "Onyx Lords' Repulsion on an Onyx Lord's Greatsword",
      note: "The Onyx Lord's Greatsword's skill: its swing and one of its three rings. Tested in game at +10 with 99 in every stat on the training dummy (damage and stance)",
      weapon: "Onyx Lord's Greatsword",
      ash: "Lion's Claw",
      steps: [[744, 1368]],
      stances: [[5.5, 20]],
    },
  ]);

  it("times Onyx Lords' Repulsion as in game", () => {
    // er-logger 2026-11-22 (+10, NG+1 dummy at 144.4): hits 81 and 134 frames after L2 for 715 and
    // 1368, stance 5.5 and 20, 30 stamina at the swing and 9 at the ring, rolled out 178 after L2
    // (pressed at 173, buffered), and in another cast rolled out early 124 after L2 (pressed at 113,
    // buffered; a press at 99 did nothing), skipping the ring
    const result = getAshAttack(getWeapon("Onyx Lord's Greatsword"), "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    const frames = (seconds: number) => Math.round(seconds * 60);
    const step = result.attack.stepTimes![0];
    expect(step.hitTimes!.map((time) => frames(time!))).toEqual([80, 134]);
    expect(step.earlyRolls!.map(frames)).toEqual([122]);
    expect(frames(step.roll!)).toBe(178);
    expect(result.attack.stamina).toEqual([39]);
  });

  ng1DummyCases([
    {
      name: "Onyx Lords' Repulsion on the NG+1 dummy",
      note: "Retested on the NG+1 dummy with its negations (log 2026-11-28 21-31-08, +10, one handed, three casts): the swing 775 with 5.5 stance 79 frames into its animation (774 here, the off-by-one of hits mixing damage types; 80 after L2), 30 stamina at 78; the ring 1436 with 20 at 132 (134 here), 9 stamina and 27 FP with it (39 stamina in all). Recast 196 frames into the first cast, L2 mashed (198 here); rolled out early 126 frames into the recast, before its ring, B pressed once 119 frames in and released at 125 (its early roll window is 120-125; 122 here), and the FP wasn't spent. Rolled out 176 frames into the third cast, mashed (178 here)",
      weapon: "Onyx Lord's Greatsword",
      ash: "Lion's Claw",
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
      earlyRolls: [[122]],
    },
  ]);

  inGameCases([
    {
      name: "Zamor Ice Storm on a Zamor Curved Sword",
      note: "The Zamor Curved Sword's skill: its swing and 5 projectile hits (one, and one that hits 4 times), without its lingering frost. Tested in game at +25 with 99 in every stat on the training dummy: 2075 and about 770 frost Stance right too: its projectiles' flat stance adds to their motion value's (Revenger's Blade)",
      weapon: "Zamor Curved Sword",
      ash: "Lion's Claw",
      hits: [385, 338, 338, 338, 338, 338],
      finalValue: 2075,
      attackStatus: { [AttackPowerType.FROST]: 790 },
      stance: [5.5, 7.5, 7.5, 7.5, 7.5, 7.5],
    },
  ]);

  ng1DummyCases([
    {
      name: "Zamor Ice Storm on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-32-02, +10, one handed, four casts): the swing 405 with 5.5 stance and 65 frost 49-50 frames into its animation (50 after L2 here), 8 stamina at 49; the storm 340 with 7.5 and 145 frost, 15 stamina and 15 FP at 91, then 4 more hits of 340 with 7.5: 95, 112, 137, 162 and 187 frames in by wall clock, within a frame each cast (97 to 189 here: HIT_TIME_FITS), the last two after a roll or recast too. Its third hit's frost gave Frostbite (25514, a tenth of the dummy's HP plus 30), and after it, ×1.2: 409 for the storm, 486 for the next swing. Recast 174 frames into the cast by wall clock (172 by the logger's count), L2 pressed early (176 here); rolled out 142 frames in twice, mashed (142 here)",
      weapon: "Zamor Curved Sword",
      ash: "Lion's Claw",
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
      statuses: { [AttackPowerType.FROST]: [[65, 145, 145, 145, 145, 145]] },
      and: [
        {
          weapon: "Zamor Curved Sword",
          ash: "Lion's Claw",
          buffs: ["Frostbite"],
          damages: [[486, 409, 409, 409, 409, 409]],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Deadly Dance on a Curseblade's Cirque",
      note: "Curseblade's Cirque's skill, one chain: its dance, then its follow-up. Tested in game at +25 with 99 in every stat on the training dummy (damage, stance, and blood loss)",
      weapon: "Curseblade's Cirque",
      ash: "Lion's Claw",
      steps: [[421, 421, 421, 421], [927]],
      stances: [[4, 4, 4, 4], [20]],
      statuses: { [AttackPowerType.BLEED]: [[11, 11, 11, 11], [undefined]] },
    },
  ]);

  it("has Deadly Dance as one chain of two steps", () => {
    const variants = getAshAttacks(getWeapon("Curseblade's Cirque"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Deadly Dance #1", "#2"]);
  });

  ng1DummyCases([
    {
      name: "Deadly Dance on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-33-21, +10, one handed, four casts of #1, three of #2): #1's dances 444 with 4 stance and 11 blood loss each, 67, 75, 81 and 89 frames into its animation (68, 76, 82 and 90 after L2 here), 11 stamina at each (the first cast's first not seen, at full stamina), 15 FP; #2 116 frames into #1 with L2 pressed early (116 here), 1107 with 20 at 37 (38 here), 11 stamina, 8 FP; #1 again 70 frames into #2 (70). Rolled out of #2 116 frames in and #1 152, B pressed early (116 and 152 here)",
      weapon: "Curseblade's Cirque",
      ash: "Lion's Claw",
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
      statuses: { [AttackPowerType.BLEED]: [[11, 11, 11, 11], [undefined]] },
    },
  ]);

  inGameCases([
    {
      name: "Ice Lightning Sword on a Dragonscale Blade",
      note: "The Dragonscale Blade's skill puts the Dragon Halberd's 160 lightning and 80 frost on it. Tested in game at +10 with 99 in every stat on the training dummy: 1792 damage (the stomp's 30 flat lightning 167, scaled by the blade's lightning curve 4, not its physical curve 0), about 148 frost (its slash's own 70 and the buff's), and stance right",
      weapon: "Dragonscale Blade",
      ash: "Lion's Claw",
      attackStatus: { [AttackPowerType.FROST]: 150 },
      stance: [2, 15, 5],
      hits: [167, 1359, 266],
    },
  ]);

  ng1DummyCases([
    {
      name: "Ice Lightning Sword on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-34-23, +10, one handed, two casts): the stomp's lightning 193 with 2 stance 38 frames into its animation (39 after L2 here), 10 stamina and 25 FP at 37-38; the slash 1494 with 15 and 150 frost at 81 (82 here), 15 stamina at 80; the bolt 262 with 5 at 108 (110 here, 108 into the animation: HIT_TIME_FITS). Recast 143 frames into the first cast, L2 pressed early (144 here); rolled out 134 frames into the recast, B pressed at 127 and released at 133 (132 here)",
      weapon: "Dragonscale Blade",
      ash: "Lion's Claw",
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
      hitProps: [[{}, { status: { [AttackPowerType.FROST]: 150 } }, {}]],
    },
  ]);

  inGameCases([
    {
      name: "the Hand of Malenia's Waterfowl Dance",
      note: "Tested in game at +10 with 99 in every stat on the training dummy (damage, stance, and status) The Hand of Malenia's Waterfowl Dance, one chain of its three flurries",
      weapon: "Hand of Malenia",
      ash: "Lion's Claw",
      steps: [
        [374, 374, 374, 478],
        [584, 918],
        [443, 443, 792, 584],
      ],
      stances: [
        [3.5, 3.5, 3.5, 4.25],
        [5, 7.5],
        [4, 4, 6.5, 5],
      ],
      statuses: {
        [AttackPowerType.BLEED]: [
          [25, 25, 25, 25],
          [25, 25],
          [25, 25, 25, 25],
        ],
      },
    },
    {
      name: "the Meteoric Ore Blade's Gravitas",
      note: "Tested in game at +10 with 99 in every stat on the training dummy (damage, stance, and status) The Meteoric Ore Blade's Gravitas: its swing and 3 projectiles",
      weapon: "Meteoric Ore Blade",
      ash: "Lion's Claw",
      steps: [[669, 251, 251, 251]],
      stances: [[5, 0, 0, 20]],
      statuses: { [AttackPowerType.BLEED]: [[50, undefined, undefined, undefined]] },
    },
  ]);

  it("has Waterfowl Dance and Gravitas as one chain each", () => {
    const labels = (name: string) => {
      const variants = getAshAttacks(getWeapon(name), "Lion's Claw", false);
      expect(variants).toHaveLength(1);
      const result = variants[0].ash;
      if (!result || !("attack" in result)) throw new Error();
      return result.attack.stepLabels;
    };
    // The Hand of Malenia's Waterfowl Dance, one chain of its three flurries
    expect(labels("Hand of Malenia")).toEqual(["Waterfowl Dance #1", "#2", "#3"]);
    labels("Meteoric Ore Blade");
  });

  ng1DummyCases([
    {
      name: "the Meteoric Ore Blade's Gravitas on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-35-53, +10, one handed, three casts): the swing 786 with 5 stance and 50 blood loss 40-42 frames into the animation (40 here), the 3 projectiles together 765 with 20 (255 each, the last one's 20 here) 83-84 in (83), 31 stamina, 13 FP (as the projectiles land); recast 159 frames into the last cast (159); rolls 124-125 into it (125 from the press here)",
      weapon: "Meteoric Ore Blade",
      ash: "Lion's Claw",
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
      hitProps: [[{ status: { [AttackPowerType.BLEED]: 50 } }, {}, {}, {}]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Waterfowl Dance on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-34-50, +10, one handed, five casts of #1, three of #2, two of #3), 25 blood loss a hit: #1's flurries 395 with 3.5 stance three times and 505 with 4.25, 93, 115, 127 and 143 frames into its animation (94, 116, 128 and 144 after L2 here: HIT_TIME_FITS), 14 stamina at each (its leap none: get_windows_stamina), 12 FP; #2 162 frames into #1 with L2 pressed early (162 here), 620 with 5 and 1004 with 7.5 at 47 and 61 (48 and 62), 14 stamina each, 9 FP; #3 70 frames into #2 (70), 468 with 4 twice, 853 with 6.5 and 620 with 5 at 69, 92-93, 111-113 and 153-155 (70, 94, 114 and 156), 14, 14 and 18 stamina, 9 FP; #1 again 203 frames into #3 (204). Rolled out of #1 212 frames in, #2 98 and #3 194 (212, 98 and 194 here)",
      weapon: "Hand of Malenia",
      ash: "Lion's Claw",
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
    },
  ]);

  inGameCases([
    {
      name: "Transient Moonlight's R1 version on a Moonveil",
      note: "Moonveil's skill, its R1 and R2 versions: the slash and its projectile. Tested in game at +10 with 99 in every stat on the training dummy (damage, stance, and blood loss)",
      weapon: "Moonveil",
      ash: { ash: "Transient Moonlight", followUp: "R1" },
      hits: [245, 1048],
      stance: [22.5, 5],
      statuses: { [AttackPowerType.BLEED]: [[50, undefined]] },
    },
    {
      name: "Transient Moonlight's R2 version on a Moonveil",
      note: "Moonveil's skill, its R1 and R2 versions: the slash and its projectile. Tested in game at +10 with 99 in every stat on the training dummy (damage, stance, and blood loss)",
      weapon: "Moonveil",
      ash: { ash: "Transient Moonlight", followUp: "R2" },
      hits: [284, 1160],
      stance: [22.5, 7.5],
      statuses: { [AttackPowerType.BLEED]: [[50, undefined]] },
    },
  ]);

  it("has Transient Moonlight as an R1 and an R2 version", () => {
    const variants = getAshAttacks(getWeapon("Moonveil"), "Lion's Claw", false);
    expect(variants.map(({ variant }) => variant?.short)).toEqual(["R1", "R2"]);
  });

  ng1DummyCases([
    {
      name: "Transient Moonlight on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-36-31, +10, one handed, with Rellana's Cameo). Without the Cameo's bonus, out of the stance (778040050) before its hold: the R1 or R2 started 18-21 frames after it, pressed 9-38 in (not modeled: the stance's lead is the press's delay only, as for Unsheathe). The R1 (060): its slash and wave together 1335 with 27.5 stance (235 + 1100, 22.5 + 5 here) and 50 blood loss, 26-27 frames into it (26 here), 32 stamina, 15 FP; with L2 held, back in the stance 100 frames into it (102 from the press here); rolls 64 into it twice (64). The R2 (070): the slash 277 with 22.5 and 50 31 frames in (30 here), the wave 1218 with 7.5 33 in (32), 32 stamina, 20 FP; back in the stance 114 frames in, twice (116 from the press). Out of the R1, the weapon's R1 (630 with 5, 12 stamina; the R1 chain's #1 630) came 83 frames in, not mashed (60 here); out of the R2, its R2 (29030500, then 29030505) 90 frames in, 905 with 10 and 21 stamina (the R2's 905)",
      weapon: "Moonveil",
      ash: { ash: "Transient Moonlight", followUp: "R1" },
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
      statuses: { [AttackPowerType.BLEED]: [[50, undefined]] },
      and: [
        {
          weapon: "Moonveil",
          ash: { ash: "Transient Moonlight", followUp: "R2" },
          hits: [
            [
              [277, 22.5],
              [1218, 7.5],
            ],
          ],
          stamina: [32],
          hitFrames: [[32, 34]],
          cycles: [116],
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Transient Moonlight's R1 on the NG+1 dummy, with Rellana's Cameo",
      note: "With the Cameo, ×1.45 for attacks out of the stance's hold (051), which started 51-52 frames into the stance (52-53 after L2): R1s 18-19 frames into it (70-74 after L2 or the stance's start) 1937, an R2 402 and 1767, twice. Attacks 19-39 frames into the stance, before the hold, didn't get it (the numbers above), even 4s after one that did (the R2 that went back through the stance). The hold's 20382201 is in the stance from 48 frames, which ends at 50, so the calculator starts its attacks 56 frames after L2 (4 frames after the hold starts)",
      weapon: "Moonveil",
      ash: { ash: "Transient Moonlight", followUp: "R1" },
      buffs: ["Rellana's Cameo"],
      floorDamage: true,
      hits: [
        [
          [341, null],
          [1596, null],
        ],
      ],
      start: 56,
    },
    {
      name: "Transient Moonlight's R2 on the NG+1 dummy, with Rellana's Cameo",
      note: "With the Cameo, ×1.45 for attacks out of the stance's hold (051), which started 51-52 frames into the stance (52-53 after L2): R1s 18-19 frames into it (70-74 after L2 or the stance's start) 1937, an R2 402 and 1767, twice. Attacks 19-39 frames into the stance, before the hold, didn't get it (the numbers above), even 4s after one that did (the R2 that went back through the stance). The hold's 20382201 is in the stance from 48 frames, which ends at 50, so the calculator starts its attacks 56 frames after L2 (4 frames after the hold starts)",
      weapon: "Moonveil",
      ash: { ash: "Transient Moonlight", followUp: "R2" },
      buffs: ["Rellana's Cameo"],
      floorDamage: true,
      hits: [
        [
          [402, null],
          [1767, null],
        ],
      ],
      start: 56,
    },
  ]);

  inGameCases([
    {
      name: "Corpse Piler on a Rivers of Blood",
      note: "The Rivers of Blood's skill: three steps of slashes, each hitting with the blade or its blood extension, not both (seen in game), so the extensions are left out. Tested in game at +10 with 99 in every stat on the training dummy: damage and stance right, the first slash about 77 blood loss (about 600 for the chain)",
      weapon: "Rivers of Blood",
      ash: "Lion's Claw",
      steps: [[561, 582], [502, 517, 648], [1015]],
      hitProps: [[{ status: { [AttackPowerType.BLEED]: 76 } }, {}], [{}, {}, {}], [{}]],
      statusTotals: { [AttackPowerType.BLEED]: 588 },
    },
  ]);

  it("has Corpse Piler as one chain of three steps without blood extensions", () => {
    const variants = getAshAttacks(getWeapon("Rivers of Blood"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Corpse Piler #1", "#2", "#3"]);
    expect(result.attack.steps.flat().some((hit) => hit.kind)).toBe(false);
  });

  ng1DummyCases([
    {
      name: "Corpse Piler on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (logs 2026-11-28 21-37-34 and 21-38-29, +10, one handed, the chain four times, L2 mashed): #1 599 and 624 with 4 stance each and 76 and 118 blood loss, 39 and 53 frames into its animation (38 and 52 here), 14 stamina each, 17 FP; #2 71-72 into #1 (72), 533, 549 and 698 with 4 each and 76, 76 and 118, 23-25, 40-41 and 58-59 into it (24, 40 and 58), 14 stamina each, 9 FP; #3 76 into #2 (76), 1094 with 10 and 124, 42-43 into it (42), 21 stamina (with 9 left too), 9 FP; #1 again 94 into #3 (94). Rolls 78 into #1 (78), 85 into #2 (86) and 80 into #3 (80) The weapon's blood loss (its status motion value's share, 67.74) and the slash's own effect's (51.83 and 57.58) are each rounded down: 118 and 124, not 119 and 125 (the first slash's 49.41 + 27.57 is 76 either way). 588 for the chain",
      weapon: "Rivers of Blood",
      ash: "Lion's Claw",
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
      floorStatus: true,
      statuses: { [AttackPowerType.BLEED]: [[76, 118], [76, 76, 118], [124]] },
    },
  ]);

  inGameCases([
    {
      name: "Onze's Line of Stars on a Star-Lined Sword",
      note: "The Star-Lined Sword's skill, one chain of its three steps. Tested in game at +25 with 99 in every stat on the training dummy (damage, stance, and blood loss)",
      weapon: "Star-Lined Sword",
      ash: "Lion's Claw",
      steps: [
        [489, 497],
        [604, 619],
        [435, 954],
      ],
      stances: [
        [5, 2.5],
        [3.75, 3.75],
        [2.5, 12.5],
      ],
      statuses: {
        [AttackPowerType.BLEED]: [
          [45, 45],
          [45, 45],
          [45, 45],
        ],
      },
    },
  ]);

  it("has Onze's Line of Stars as one chain of its three steps", () => {
    // The Star-Lined Sword's skill, one chain of its three steps
    const variants = getAshAttacks(getWeapon("Star-Lined Sword"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Onze's Line of Stars #1", "#2", "#3"]);
    expect(result.attack.steps.map((step) => step.length)).toEqual([2, 2, 2]);
  });

  ng1DummyCases([
    {
      name: "Onze's Line of Stars on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-39-57, +10, one handed, four casts, L2 mashed). By the log's wall clock (its frame count fell up to 5 frames behind in #3): #1 502 and 511 with 5 and 2.5 stance, 44-45 and 70-71 frames into its animation (44 and 70 here), 9 stamina each, 10 FP; #2 81-82 frames into #1 (82), 629 and 645 with 3.75 each, 27-29 and 96-97 in (28 and 96), 15 stamina each, 8 FP; #3 121 into #2 (122), 444 with 2.5 56 frames in, 4 late (52 here: recorded, not fitted, like other swings), 994 with 12.5 71-72 in (70), 7 and 35 stamina, 8 FP; #1 again 96 into #3 (96). 45 blood loss a hit. Rolls 117 into #1 (118), 121 into #2 (122) and 96 into #3 (96)",
      weapon: "Star-Lined Sword",
      ash: "Lion's Claw",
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
      floorStatus: true,
      statuses: {
        [AttackPowerType.BLEED]: [
          [45, 45],
          [45, 45],
          [45, 45],
        ],
      },
    },
  ]);

  inGameCases([
    {
      name: "the Serpentbone Blade's Double Slash",
      note: "Its fixed skill, the Double Slash chain. Tested in game at +25 with 99 in every stat on the training dummy (damage, stance, and poison)",
      weapon: "Serpentbone Blade",
      ash: "Lion's Claw",
      steps: [[500, 588], [446, 460, 656], [849]],
      stances: [[3.75, 5], [3.75, 3.75, 5], [10]],
      statuses: { [AttackPowerType.POISON]: [[49, 66], [49, 49, 66], [66]] },
    },
  ]);

  it("has the Serpentbone Blade's Double Slash as one chain of three steps", () => {
    const variants = getAshAttacks(getWeapon("Serpentbone Blade"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Double Slash #1", "#2", "#3"]);
  });

  ng1DummyCases([
    {
      name: "the Serpentbone Blade's Double Slash on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-39-05, +25, one handed, the chain twice, L2 mashed): #1 529 and 624 with 3.75 and 5 stance and 49 and 66 poison, 39 and 53 frames into its animation (38 and 52 here); #2 72 frames into #1 (72), 471, 485 and 698 with 3.75, 3.75 and 5 and 49, 49 and 66 poison, 25, 41 and 59 into it (24, 40 and 58); #3 76 into #2 (76), 920 with 10, 42-43 into it (42); #1 again 94 into #3 (94). Stamina 14 a hit, 20 for #3; FP 6, 3 and 3. The poison's ticks did 370 a second (not modeled here)",
      weapon: "Serpentbone Blade",
      ash: "Lion's Claw",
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
      floorStatus: true,
      statuses: { [AttackPowerType.POISON]: [[49, 66], [49, 49, 66], [66]] },
    },
  ]);

  ng1DummyCases([
    {
      name: "the Double Slash chain on four weapons",
      note: "On the NG+1 dummy (logs 2026-11-26 17-37-47, 17-45-25 and 17-47-10), the chain #1, #2, #3, then #1 again, each with L2 pressed as soon as it could be. Damage, stance and stamina match on all four, and each step's animation started 0-1 frames before the calculated cycle after the last's. On a Quality Gargoyle's Halberd +25 every hit landed within 1 frame of the calculated time. The others had a hit or two land 2-3 frames late (in data/in-game-tests.md): the Twinned Knight Swords' #1 second hit, the Uchigatana's #1 second and #2 third, the Beastman's Cleaver's #2 first",
      weapon: "Gargoyle's Quality Halberd",
      ash: { ash: "Double Slash", followUp: " chain" },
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
      hitFrames: [[46, 66], [50, 72, 94], [44]],
      // In game 77, 115 and 101 from animation to animation
      cycles: [78, 116, 102],
      stamina: [30, 45, 21],
      and: [
        {
          // Twinned Knight Swords: in game 78, 116 and 102 apart, 14 + 14, 14 × 3 and 20 stamina
          weapon: "Quality Twinned Knight Swords",
          ash: { ash: "Double Slash", followUp: " chain" },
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
        },
        {
          // Uchigatana: 33 or 45 blood loss a hit; in game 71, 76 and 94 apart
          weapon: "Quality Uchigatana",
          ash: { ash: "Double Slash", followUp: " chain" },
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
          floorStatus: true,
          statuses: { [AttackPowerType.BLEED]: [[33, 45], [33, 33, 45], [45]] },
        },
        {
          // Beastman's Cleaver: 4.12-4.13 stance in game (4.125); 88, 110 and 121 apart
          weapon: "Beastman's Quality Cleaver",
          ash: { ash: "Double Slash", followUp: " chain" },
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
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Witching Hour Slash, uncharged, on a Sword of Night",
      note: "The Sword of Night's skill, uncharged and charged. Tested in game at +10 with 99 in every stat on the training dummy (damage, stance, and blood loss), and with the Godfrey Icon, which only boosts the charged one",
      weapon: "Sword of Night",
      ash: { ash: "Witching Hour Slash", followUp: "Uncharged" },
      hits: [444, 451, 480],
      stance: [3.5, 3.5, 6.5],
      statuses: { [AttackPowerType.BLEED]: [[45, 45, 45]] },
    },
    {
      name: "Witching Hour Slash, charged, on a Sword of Night",
      note: "The Sword of Night's skill, uncharged and charged. Tested in game at +10 with 99 in every stat on the training dummy (damage, stance, and blood loss), and with the Godfrey Icon, which only boosts the charged one",
      weapon: "Sword of Night",
      ash: { ash: "Witching Hour Slash", followUp: "Charged" },
      hits: [531, 539, 673],
      stance: [7, 7, 13],
      statuses: { [AttackPowerType.BLEED]: [[45, 45, 45]] },
    },
    {
      name: "Witching Hour Slash, uncharged, with the Godfrey Icon on a Sword of Night",
      note: "The Sword of Night's skill, uncharged and charged. Tested in game at +10 with 99 in every stat on the training dummy (damage, stance, and blood loss), and with the Godfrey Icon, which only boosts the charged one",
      weapon: "Sword of Night",
      ash: { ash: "Witching Hour Slash", followUp: "Uncharged" },
      buffs: ["Godfrey Icon"],
      hits: [444, 451, 480],
      stance: [3.5, 3.5, 6.5],
      statuses: { [AttackPowerType.BLEED]: [[45, 45, 45]] },
    },
    {
      name: "Witching Hour Slash, charged, with the Godfrey Icon on a Sword of Night",
      note: "The Sword of Night's skill, uncharged and charged. Tested in game at +10 with 99 in every stat on the training dummy (damage, stance, and blood loss), and with the Godfrey Icon, which only boosts the charged one",
      weapon: "Sword of Night",
      ash: { ash: "Witching Hour Slash", followUp: "Charged" },
      buffs: ["Godfrey Icon"],
      hits: [611, 620, 774],
      stance: [7, 7, 13],
      statuses: { [AttackPowerType.BLEED]: [[45, 45, 45]] },
    },
  ]);

  it("has Witching Hour Slash as an uncharged and a charged version", () => {
    const variants = getAshAttacks(getWeapon("Sword of Night"), "Lion's Claw", false);
    expect(variants.map(({ variant }) => variant?.short)).toEqual(["Uncharged", "Charged"]);
  });

  ng1DummyCases([
    {
      name: "Witching Hour Slash on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-40-45, +10, one handed, six casts). Uncharged: the tapped release (927040001) 33 frames into the start (040000; 35 here from the press), 458, 465 and 495 with 3.5, 3.5 and 6.5 stance and 45 blood loss each, 19, 30-31 and 57 frames into it (18, 30 and 56 here), 9 stamina each, 21 FP; the next cast's start 84 frames into the release, L2 mashed, twice (its quick L2 cancel 82, 84 with the press's 2: a 117 cycle); a roll 80 into it (80). Charged: 548, 556 and 699 with 7, 7 and 13, 109-110, 121-122 and 147-148 frames into the start (108, 120 and 146 here), 12 stamina each, 21 FP",
      weapon: "Sword of Night",
      ash: { ash: "Witching Hour Slash", followUp: "Uncharged" },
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
      statuses: { [AttackPowerType.BLEED]: [[45, 45, 45]] },
      and: [
        {
          weapon: "Sword of Night",
          ash: { ash: "Witching Hour Slash", followUp: "Charged" },
          hits: [
            [
              [548, 7],
              [556, 7],
              [699, 13],
            ],
          ],
          stamina: [36],
          hitFrames: [[110, 122, 148]],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Dragonwound Slash, uncharged, on a Dragon-Hunter's Great Katana",
      note: "Tested in game at +25 with 99 in every stat on the training dummy, Dragonwound Slash with the Godfrey Icon too (which only boosts the charged one) The Dragon-Hunter's Great Katana's Dragonwound Slash: its slash, or charged its slash and wave",
      weapon: "Dragon-Hunter's Great Katana",
      ash: { ash: "Dragonwound Slash", followUp: "Uncharged" },
      hits: [1286],
      stance: [22],
      statuses: { [AttackPowerType.BLEED]: [[55]] },
    },
    {
      name: "Dragonwound Slash, charged, on a Dragon-Hunter's Great Katana",
      note: "Tested in game at +25 with 99 in every stat on the training dummy, Dragonwound Slash with the Godfrey Icon too (which only boosts the charged one) The Dragon-Hunter's Great Katana's Dragonwound Slash: its slash, or charged its slash and wave",
      weapon: "Dragon-Hunter's Great Katana",
      ash: { ash: "Dragonwound Slash", followUp: "Charged" },
      hits: [449, 1453],
      stance: [16.5, 16.5],
      statuses: { [AttackPowerType.BLEED]: [[55, undefined]] },
    },
    {
      name: "Dragonwound Slash, uncharged, with the Godfrey Icon on a Dragon-Hunter's Great Katana",
      note: "Tested in game at +25 with 99 in every stat on the training dummy, Dragonwound Slash with the Godfrey Icon too (which only boosts the charged one) The Dragon-Hunter's Great Katana's Dragonwound Slash: its slash, or charged its slash and wave",
      weapon: "Dragon-Hunter's Great Katana",
      ash: { ash: "Dragonwound Slash", followUp: "Uncharged" },
      buffs: ["Godfrey Icon"],
      hits: [1286],
      stance: [22],
      statuses: { [AttackPowerType.BLEED]: [[55]] },
    },
    {
      name: "Dragonwound Slash, charged, with the Godfrey Icon on a Dragon-Hunter's Great Katana",
      note: "Tested in game at +25 with 99 in every stat on the training dummy, Dragonwound Slash with the Godfrey Icon too (which only boosts the charged one) The Dragon-Hunter's Great Katana's Dragonwound Slash: its slash, or charged its slash and wave",
      weapon: "Dragon-Hunter's Great Katana",
      ash: { ash: "Dragonwound Slash", followUp: "Charged" },
      buffs: ["Godfrey Icon"],
      hits: [516, 1671],
      stance: [16.5, 16.5],
      statuses: { [AttackPowerType.BLEED]: [[55, undefined]] },
    },
    {
      name: "Weed Cutter on a Rakshasa's Great Katana",
      note: "Tested in game at +25 with 99 in every stat on the training dummy, Dragonwound Slash with the Godfrey Icon too (which only boosts the charged one) The Rakshasa's Great Katana's Weed Cutter",
      weapon: "Rakshasa's Great Katana",
      ash: "Lion's Claw",
      stepLimit: 1,
      hits: [766, 833],
      stance: [5.5, 5.5],
      statuses: { [AttackPowerType.BLEED]: [[55, 55]] },
    },
  ]);

  it("has Dragonwound Slash as an uncharged and a charged version and Weed Cutter as one", () => {
    const shorts = (name: string) =>
      getAshAttacks(getWeapon(name), "Lion's Claw", false).map(({ variant }) => variant?.short);
    expect(shorts("Dragon-Hunter's Great Katana")).toEqual(["Uncharged", "Charged"]);
    expect(shorts("Rakshasa's Great Katana")).toEqual([undefined]);
  });

  ng1DummyCases([
    {
      name: "Dragonwound Slash on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-41-37, +10, one handed). Tapped, twice: its release (40001) 49-50 frames after L2 (51 here, its charging window's opening plus SKILL_CHARGING_LAG), 48 stamina 16 frames into it, the slash 1415 with 22 stance and 55 blood loss 20 frames into it, 70 after L2 (67 here, its window's start), 18 FP; rolled out 60 frames into its release, mashed (its roll cancel's 58 plus 2; 109 after L2 here). Charged, held 107 and 98 frames: 63 stamina 83-84 frames after L2 (84 here), the slash 473 with 16.5 stance and 55 blood loss and the wave 1453 with 16.5 85-90 frames after L2, in either order (84 and 86 here), 18 FP. Its cancels came early (in-game-tests.md): with L2 mashed, the tapped recast's release came 212 frames into the charged one, so its 40000 about 163 in (its L2 cancel's early window 166, plus 2 168 here), and mashed, it rolled out 126 frames in (130 plus 2, 132)",
      weapon: "Dragon-Hunter's Great Katana",
      ash: { ash: "Dragonwound Slash", followUp: "Uncharged" },
      hits: [[[1415, 22]]],
      leads: [51],
      hitFrames: [[67]],
      stamina: [48],
      cycles: [141],
      rolls: [109],
      statusObjects: [[{ [AttackPowerType.BLEED]: 55 }]],
      and: [
        {
          weapon: "Dragon-Hunter's Great Katana",
          ash: { ash: "Dragonwound Slash", followUp: "Charged" },
          hits: [
            [
              [473, 16.5],
              [1453, 16.5],
            ],
          ],
          leads: [2],
          hitFrames: [[84, 86]],
          stamina: [63],
          cycles: [168],
          rolls: [132],
          statusObjects: [[{ [AttackPowerType.BLEED]: 55 }, {}]],
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Weed Cutter on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-42-09, +10, one handed, L2 mashed). Recast, it's 40010 and 40020, back and forth (as Blood Blade): #1 (40000), #2 (40010) 113 frames into it (114 here), #3 (40020) 99 into #2 (100), #2 again 89 into #3 (90). Each cast's slashes 822 and 902 with 5.5 stance and 55 blood loss each (one set off blood loss, 38326), 13 stamina at each one's window and 8 FP: #1's 61 and 92 frames after L2 (60 and 90 here), #2's 35 and 69 frames into its animation (34 and 66 here: the second reaches the dummy 3 frames into its window), #3's 33 and 64 (32 and 62). Rolled out 111 frames into #2, mashed (112 here)",
      weapon: "Rakshasa's Great Katana",
      ash: "Lion's Claw",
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
    },
  ]);

  inGameCases([
    {
      name: "Euporia Vortex on a Euporia",
      note: "Euporia's skill and its separate Luster Tier 1 and 2 versions, whose first three hits get the luster buff (95 and 120 holy) before the luster runs out. Tested in game on the training dummy, one handed. At +25 with 99 in every stat: 2040; Luster Tier 1 2530; Tier 2 6921 with 61 stance. At 89 Strength and Dexterity and 25 Faith: Tier 1 1676, Tier 2 4416. At +0 with 99 in every stat, Tier 1 hit by hit: a projectile 77, a swing 59, a projectile 77 (87-93 frames after the press, with the buff), then 9, 9 + 7, 9, 9, 7, 9, 9, 7, 11, 7 (projectiles 9, swings 7, the last projectile 11), 306 in all. Its hits came 87-146 frames after the press: the calculator's timing is 3-4 frames earlier (84-144). Tier 2, the same way: its 34 steps' damage as calculated (528 in all), at 91-254 frames, 3-6 earlier in the calculator (88-250). The plain skill's hits came 90, 104, 117, 131, and 145 frames after the press, 1-2 after the calculator's; used again as soon as possible, its first hits 177 frames apart (the calculator's 176)",
      weapon: "Euporia",
      ash: "Lion's Claw",
      variant: "Euporia Vortex",
      allTotal: 2040,
      allStance: 6.25,
    },
    {
      name: "Euporia Vortex (Luster Tier 1) on a Euporia",
      note: "Euporia's skill and its separate Luster Tier 1 and 2 versions, whose first three hits get the luster buff (95 and 120 holy) before the luster runs out. Tested in game on the training dummy, one handed. At +25 with 99 in every stat: 2040; Luster Tier 1 2530; Tier 2 6921 with 61 stance. At 89 Strength and Dexterity and 25 Faith: Tier 1 1676, Tier 2 4416. At +0 with 99 in every stat, Tier 1 hit by hit: a projectile 77, a swing 59, a projectile 77 (87-93 frames after the press, with the buff), then 9, 9 + 7, 9, 9, 7, 9, 9, 7, 11, 7 (projectiles 9, swings 7, the last projectile 11), 306 in all. Its hits came 87-146 frames after the press: the calculator's timing is 3-4 frames earlier (84-144). Tier 2, the same way: its 34 steps' damage as calculated (528 in all), at 91-254 frames, 3-6 earlier in the calculator (88-250). The plain skill's hits came 90, 104, 117, 131, and 145 frames after the press, 1-2 after the calculator's; used again as soon as possible, its first hits 177 frames apart (the calculator's 176)",
      weapon: "Euporia",
      ash: "Lion's Claw",
      variant: "Euporia Vortex (Luster Tier 1)",
      allTotal: 2530,
      allStance: 21.25,
    },
    {
      name: "Euporia Vortex (Luster Tier 2) on a Euporia",
      note: "Euporia's skill and its separate Luster Tier 1 and 2 versions, whose first three hits get the luster buff (95 and 120 holy) before the luster runs out. Tested in game on the training dummy, one handed. At +25 with 99 in every stat: 2040; Luster Tier 1 2530; Tier 2 6921 with 61 stance. At 89 Strength and Dexterity and 25 Faith: Tier 1 1676, Tier 2 4416. At +0 with 99 in every stat, Tier 1 hit by hit: a projectile 77, a swing 59, a projectile 77 (87-93 frames after the press, with the buff), then 9, 9 + 7, 9, 9, 7, 9, 9, 7, 11, 7 (projectiles 9, swings 7, the last projectile 11), 306 in all. Its hits came 87-146 frames after the press: the calculator's timing is 3-4 frames earlier (84-144). Tier 2, the same way: its 34 steps' damage as calculated (528 in all), at 91-254 frames, 3-6 earlier in the calculator (88-250). The plain skill's hits came 90, 104, 117, 131, and 145 frames after the press, 1-2 after the calculator's; used again as soon as possible, its first hits 177 frames apart (the calculator's 176)",
      weapon: "Euporia",
      ash: "Lion's Claw",
      variant: "Euporia Vortex (Luster Tier 2)",
      allTotal: 6921,
      allStance: 61,
    },
    {
      name: "Euporia Vortex (Luster Tier 1) on a Euporia with 89 Strength and Dexterity and 25 Faith",
      note: "Euporia's skill and its separate Luster Tier 1 and 2 versions, whose first three hits get the luster buff (95 and 120 holy) before the luster runs out. Tested in game on the training dummy, one handed. At +25 with 99 in every stat: 2040; Luster Tier 1 2530; Tier 2 6921 with 61 stance. At 89 Strength and Dexterity and 25 Faith: Tier 1 1676, Tier 2 4416. At +0 with 99 in every stat, Tier 1 hit by hit: a projectile 77, a swing 59, a projectile 77 (87-93 frames after the press, with the buff), then 9, 9 + 7, 9, 9, 7, 9, 9, 7, 11, 7 (projectiles 9, swings 7, the last projectile 11), 306 in all. Its hits came 87-146 frames after the press: the calculator's timing is 3-4 frames earlier (84-144). Tier 2, the same way: its 34 steps' damage as calculated (528 in all), at 91-254 frames, 3-6 earlier in the calculator (88-250). The plain skill's hits came 90, 104, 117, 131, and 145 frames after the press, 1-2 after the calculator's; used again as soon as possible, its first hits 177 frames apart (the calculator's 176)",
      weapon: "Euporia",
      ash: "Lion's Claw",
      variant: "Euporia Vortex (Luster Tier 1)",
      attributes: { str: 89, dex: 89, int: 99, fai: 25, arc: 99 },
      allTotal: 1676,
    },
    {
      name: "Euporia Vortex (Luster Tier 2) on a Euporia with 89 Strength and Dexterity and 25 Faith",
      note: "Euporia's skill and its separate Luster Tier 1 and 2 versions, whose first three hits get the luster buff (95 and 120 holy) before the luster runs out. Tested in game on the training dummy, one handed. At +25 with 99 in every stat: 2040; Luster Tier 1 2530; Tier 2 6921 with 61 stance. At 89 Strength and Dexterity and 25 Faith: Tier 1 1676, Tier 2 4416. At +0 with 99 in every stat, Tier 1 hit by hit: a projectile 77, a swing 59, a projectile 77 (87-93 frames after the press, with the buff), then 9, 9 + 7, 9, 9, 7, 9, 9, 7, 11, 7 (projectiles 9, swings 7, the last projectile 11), 306 in all. Its hits came 87-146 frames after the press: the calculator's timing is 3-4 frames earlier (84-144). Tier 2, the same way: its 34 steps' damage as calculated (528 in all), at 91-254 frames, 3-6 earlier in the calculator (88-250). The plain skill's hits came 90, 104, 117, 131, and 145 frames after the press, 1-2 after the calculator's; used again as soon as possible, its first hits 177 frames apart (the calculator's 176)",
      weapon: "Euporia",
      ash: "Lion's Claw",
      variant: "Euporia Vortex (Luster Tier 2)",
      attributes: { str: 89, dex: 89, int: 99, fai: 25, arc: 99 },
      allTotal: 4416,
    },
    {
      name: "Euporia Vortex (Luster Tier 1) on a Euporia +0",
      note: "Euporia's skill and its separate Luster Tier 1 and 2 versions, whose first three hits get the luster buff (95 and 120 holy) before the luster runs out. Tested in game on the training dummy, one handed. At +25 with 99 in every stat: 2040; Luster Tier 1 2530; Tier 2 6921 with 61 stance. At 89 Strength and Dexterity and 25 Faith: Tier 1 1676, Tier 2 4416. At +0 with 99 in every stat, Tier 1 hit by hit: a projectile 77, a swing 59, a projectile 77 (87-93 frames after the press, with the buff), then 9, 9 + 7, 9, 9, 7, 9, 9, 7, 11, 7 (projectiles 9, swings 7, the last projectile 11), 306 in all. Its hits came 87-146 frames after the press: the calculator's timing is 3-4 frames earlier (84-144). Tier 2, the same way: its 34 steps' damage as calculated (528 in all), at 91-254 frames, 3-6 earlier in the calculator (88-250). The plain skill's hits came 90, 104, 117, 131, and 145 frames after the press, 1-2 after the calculator's; used again as soon as possible, its first hits 177 frames apart (the calculator's 176)",
      weapon: "Euporia",
      ash: "Lion's Claw",
      variant: "Euporia Vortex (Luster Tier 1)",
      upgrade: 0,
      // In the game's order (its 9 + 7 is the swing and projectile at the same time)
      steps: [[77, 59, 77, 9, 7, 9, 9, 9, 7, 9, 9, 7, 11, 7]],
      allTotal: 306,
    },
    {
      name: "Euporia Vortex (Luster Tier 2) on a Euporia +0",
      note: "Tier 2's early roll-out, fitted: in game at +0 with 99 in every stat, rolling as soon as possible left 375, the roll visibly starting 180 frames after the press (see CANCEL_FITS)",
      weapon: "Euporia",
      ash: "Lion's Claw",
      variant: "Euporia Vortex (Luster Tier 2)",
      upgrade: 0,
      earlyRolls: [[169]],
      extra: ({ attack, steps }) => {
        const times = attack.stepTimes![0];
        // Its roll window stays open to the end, so that's its only roll shown (not the plain skill's)
        expect(times.earlyRollStaysOpen).toBe(true);
        expect(
          steps[0]
            .filter((_, i) => times.hitTimes![i]! < times.earlyRolls![0])
            .reduce((sum, hit) => sum + hit.damage, 0),
        ).toBe(375);
      },
    },
  ]);

  it("times Euporia Vortex's luster tiers and keeps its own luster", () => {
    const weapon = getWeapon("Euporia");
    // The Luster Tiers use up the luster, so they can't be used again right away: their values per
    // second last until anything can follow them (Tier 1 an R2, Tier 2 a roll), while the plain skill
    // repeats with its L2
    const cycles = getAshAttacks(weapon, "Lion's Claw", false).map(({ ash }) => {
      if (!ash || !("attack" in ash)) throw new Error();
      const last = ash.attack.stepTimes!.at(-1)!;
      return [Math.round(last.cycle! * 60), !!last.cutShort];
    });
    expect(cycles).toEqual([
      [176, false],
      [160, true],
      [250, true],
    ]);
    // The skill has its own luster, so the luster buffs aren't added to it
    const result = getAshAttack(weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.ownWeaponBuff).toBe(true);
  });

  it("lists weapons' own skills' buffs by the skill's name", () => {
    // Each skill a weapon can't change is its own weapon buff, for the weapons with it, shown only
    // when one of them is picked; one that's also an Ash of War's buff (Sacred Blade) is that buff
    const allBuffs = gameBuffs() as Buff[];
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
    const options = getTypedBuffs(groupBuffsByKind(getPageData(false).buffs), "weapon");
    const own = options.filter((buff) => buff.weaponOnly);
    expect(own.length).toBeGreaterThan(0);
    // All of them, by name, then the other skills' (by name), spells', and items'
    expect(options.slice(0, own.length)).toEqual(
      [...own].sort((a, b) => a.name.localeCompare(b.name)),
    );
    expect(options.slice(own.length).some((buff) => buff.weaponOnly)).toBe(false);
    expect(options.map((buff) => buff.name)).toEqual(
      expect.arrayContaining(["Golden Tempering", "Sacred Blade", "Magic Grease"]),
    );
    expect(options[own.length].kind).toBe("skill");
    expect(options.at(-1)!.kind).not.toBe("skill");
  });

  it("makes Euporia's luster tier buffs exclusive", () => {
    const allBuffs = gameBuffs() as Buff[];
    for (const name of ["Luster Tier 1", "Luster Tier 2"]) {
      expect(allBuffs.find((candidate) => candidate.name === name)!.exclusive).toEqual(["luster"]);
    }
  });

  inGameCases([
    {
      name: "Euporia's first R1",
      note: "Its luster tier buffs, 95 and 120 holy for it only. Tested in game at +25 with 99 in every stat on the training dummy: its first one handed R1 637, 733 with Tier 1, and 759 with Tier 2",
      weapon: "Euporia",
      attack: "R1",
      chainWeight: 0.5,
      hits: [637],
    },
    {
      name: "Euporia's first R1 with Luster Tier 1",
      note: "Its luster tier buffs, 95 and 120 holy for it only. Tested in game at +25 with 99 in every stat on the training dummy: its first one handed R1 637, 733 with Tier 1, and 759 with Tier 2",
      weapon: "Euporia",
      attack: "R1",
      chainWeight: 0.5,
      weaponBuffs: ["Luster Tier 1"],
      hits: [733],
    },
    {
      name: "Euporia's first R1 with Luster Tier 2",
      note: "Its luster tier buffs, 95 and 120 holy for it only. Tested in game at +25 with 99 in every stat on the training dummy: its first one handed R1 637, 733 with Tier 1, and 759 with Tier 2",
      weapon: "Euporia",
      attack: "R1",
      chainWeight: 0.5,
      weaponBuffs: ["Luster Tier 2"],
      hits: [759],
    },
  ]);

  ng1DummyCases([
    {
      name: "Euporia's powerstance L1 #3's left hand hit",
      note: "Euporia +0 in the left hand, powerstance L1 #3's left hand hit on the NG+1 dummy (log 2026-11-29 15-00-57, with the Twinned Knight Swords): 120 the first chain, 226 the second, once its hits had built up Tier 1",
      weapon: "Euporia",
      upgrade: 0,
      offhand: { weapon: "Euporia", upgrade: 0 },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      hits: [null, null, [null, [120, null]]],
    },
    {
      name: "Euporia's powerstance L1 #3's left hand hit with Luster Tier 1",
      note: "Euporia +0 in the left hand, powerstance L1 #3's left hand hit on the NG+1 dummy (log 2026-11-29 15-00-57, with the Twinned Knight Swords): 120 the first chain, 226 the second, once its hits had built up Tier 1",
      weapon: "Euporia",
      upgrade: 0,
      offhand: { weapon: "Euporia", upgrade: 0 },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      weaponBuffs: ["Luster Tier 1"],
      hits: [null, null, [null, [226, null]]],
    },
  ]);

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
  });

  ng1DummyCases([
    {
      name: "Euporia's R1s on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-44-52, +10, one handed). The plain skill: 468 with 1.25 stance five times, 88, 101, 115, 128 and 142-144 frames into its animation (86, 100, 114, 128 and 142 here), 10 stamina at each, 50 in all, 28 FP. Luster Tier 1, after four R1s: its 14 hits as calculated, in 13 drops (a swing's 62 and a beam's 279 together, 341), 83-143 frames in by wall clock (82-142 here), 10 stamina at each swing, 50, 28 FP. Luster Tier 2: its 38 hits as calculated, in 34 drops (four pairs together: 598 and 383 three times), 88-250 by wall clock (86-248 here), 10 stamina at each swing, 109 (110 here; the last 9), 28 FP. Its R1s, as calculated: 729, 739, 748 and 757 (5 stance), R1 #5 951 (10) with Luster Tier 1, then R1 #1 and #2 854 and 864 with Tier 1, and #3 907 with Tier 2, 14 stamina each; R1 #1 88 frames into R1 #5 (88 here). (The luster came after 4 R1s, Tier 2 after 3 more)",
      weapon: "Euporia",
      ash: { attack: "R1", chainWeight: 0.5 },
      hits: [[[729, 5]], [[739, 5]], [[748, 5]], [[757, 5]], [[823, 10]]],
      stamina: Array(5).fill(14),
      cycles: [null, null, null, null, 88],
    },
    {
      name: "Euporia's R1s with Luster Tier 1 on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-44-52, +10, one handed). The plain skill: 468 with 1.25 stance five times, 88, 101, 115, 128 and 142-144 frames into its animation (86, 100, 114, 128 and 142 here), 10 stamina at each, 50 in all, 28 FP. Luster Tier 1, after four R1s: its 14 hits as calculated, in 13 drops (a swing's 62 and a beam's 279 together, 341), 83-143 frames in by wall clock (82-142 here), 10 stamina at each swing, 50, 28 FP. Luster Tier 2: its 38 hits as calculated, in 34 drops (four pairs together: 598 and 383 three times), 88-250 by wall clock (86-248 here), 10 stamina at each swing, 109 (110 here; the last 9), 28 FP. Its R1s, as calculated: 729, 739, 748 and 757 (5 stance), R1 #5 951 (10) with Luster Tier 1, then R1 #1 and #2 854 and 864 with Tier 1, and #3 907 with Tier 2, 14 stamina each; R1 #1 88 frames into R1 #5 (88 here). (The luster came after 4 R1s, Tier 2 after 3 more)",
      weapon: "Euporia",
      ash: { attack: "R1", chainWeight: 0.5 },
      weaponBuffs: ["Luster Tier 1"],
      hits: [[[854, null]], [[864, null]], [[873, null]], [[883, null]], [[951, null]]],
    },
    {
      name: "Euporia's R1 #3 with Luster Tier 2 on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-44-52, +10, one handed). The plain skill: 468 with 1.25 stance five times, 88, 101, 115, 128 and 142-144 frames into its animation (86, 100, 114, 128 and 142 here), 10 stamina at each, 50 in all, 28 FP. Luster Tier 1, after four R1s: its 14 hits as calculated, in 13 drops (a swing's 62 and a beam's 279 together, 341), 83-143 frames in by wall clock (82-142 here), 10 stamina at each swing, 50, 28 FP. Luster Tier 2: its 38 hits as calculated, in 34 drops (four pairs together: 598 and 383 three times), 88-250 by wall clock (86-248 here), 10 stamina at each swing, 109 (110 here; the last 9), 28 FP. Its R1s, as calculated: 729, 739, 748 and 757 (5 stance), R1 #5 951 (10) with Luster Tier 1, then R1 #1 and #2 854 and 864 with Tier 1, and #3 907 with Tier 2, 14 stamina each; R1 #1 88 frames into R1 #5 (88 here). (The luster came after 4 R1s, Tier 2 after 3 more)",
      weapon: "Euporia",
      ash: { attack: "R1", chainWeight: 0.5 },
      weaponBuffs: ["Luster Tier 2"],
      hits: [null, null, [[907, 5]], null, null],
    },
  ]);

  inGameCases([
    {
      name: "Bloodblade Dance on an Eleonora's Poleblade",
      note: "Eleonora's Poleblade's skill, one chain: its dance (its second slash doesn't land), then its follow-up. Its slashes' own blood loss effect also gets their status motion value, like Corpse Piler's. Tested in game at +25 with 99 in every stat on the training dummy: 1949 and about 350 blood loss for #1, and the follow-up (352 since its first slash's own blood loss gets its byPoint rate, 50, not its 30 twice: OWN_STATUS_MOTION_ROWS, from the NG+1 retest below; each hit's rounded down)",
      weapon: "Eleonora's Poleblade",
      ash: "Lion's Claw",
      total: 1949,
      stepStatusTotals: { [AttackPowerType.BLEED]: [352, 126] },
    },
    {
      name: "Bloodblade Dance's follow-up on an Eleonora's Poleblade",
      note: "And the follow-up, right in game too",
      weapon: "Eleonora's Poleblade",
      ash: "Lion's Claw",
      step: 1,
      hits: [376, 632],
    },
  ]);

  it("has Bloodblade Dance as one chain of two steps", () => {
    const variants = getAshAttacks(getWeapon("Eleonora's Poleblade"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Bloodblade Dance #1", "#2"]);
  });

  ng1DummyCases([
    {
      name: "Bloodblade Dance on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-44-15, +10, one handed, four #1s and three #2s, L2 mashed): #1's slashes 172 with 2.5 stance and 37 blood loss, then 308 four times (5, 5, 7.5 and 7.5 stance) and 507 with 15, 63 blood loss each, 16-17, 62-63, 66-68, 98-99, 120-122 and 122-124 frames after L2 (16, 60, 66, 96, 118 and 122 here: the swings reach the dummy 1-4 frames into their windows); 43 stamina (4, 4, 5, 5, 7, 7 and 11), 11 FP. #2 147-148 frames into #1 (148 here), 375 and 643 with 15 stance each and 63 blood loss, 28-29 and 39-42 frames into its animation (28 and 38 here), 28 stamina (13 and 15), 6 FP. Rolled out 102-104 frames into #2 (104 here) and 167 into #1 (168). The first slash's 37 is the weapon's 84.7 × its 30% (25) and its own 6402's 55 × 30% × its byPoint 50% × the 1.54 correction (12), each effect's fraction dropped (37 and 63 here too: OWN_STATUS_MOTION_ROWS, each rounded down in getHitStatus). #2's first slash built up none 54-55 frames after a blood loss proc (twice), and once #1's first slash missed",
      weapon: "Eleonora's Poleblade",
      ash: "Lion's Claw",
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
      statuses: { [AttackPowerType.BLEED]: [[37, ...Array(5).fill(63)], Array(2).fill(63)] },
    },
  ]);

  inGameCases([
    {
      name: "the Gargoyle's Black Blades' Spinning Slash",
      note: "Its fixed skill, the Spinning Slash chain (its Var1 follow-up). Tested in game at +25 with 99 in every stat on the training dummy",
      weapon: "Gargoyle's Black Blades",
      ash: "Lion's Claw",
      steps: [[643], [315, 682]],
      stances: [[14.5], [4.5, 14.5]],
    },
    {
      name: "the Gargoyle's Black Halberd's Spinning Slash",
      note: "The Gargoyle's Black Halberd's, also right in game at +25 with 99 in every stat: 797, then 395 and 845",
      weapon: "Gargoyle's Black Halberd",
      ash: "Lion's Claw",
      steps: [[797], [395, 845]],
      stances: [[11.5], [3.8, 11.5]],
      roundStance: true,
    },
  ]);

  it("has the Gargoyle's Black Blades' Spinning Slash as one chain of two steps", () => {
    // Its fixed skill, the Spinning Slash chain (its Var1 follow-up)
    const variants = getAshAttacks(getWeapon("Gargoyle's Black Blades"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Spinning Slash #1", "#2"]);
    expect(
      getAshAttack(getWeapon("Gargoyle's Black Halberd"), "Lion's Claw", false),
    ).toHaveProperty("attack");
  });

  ng1DummyCases([
    {
      name: "the Gargoyle's Black Blades' Spinning Slash on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-45-51, +10, one handed, four #1s and two #2s, L2 mashed): #1 705 with 14.5 stance 37 frames into its animation, 38-39 after L2 (38 here), 20 stamina and 6 FP at 36; #2 50 frames into #1 (50 here), 331 with 4.5 and 747 with 14.5, 17 and 45 frames in (16 and 44 here), 10 then 20 stamina and 12 FP; #1 again 106 frames into #2 (106). Rolled out 70 frames into #1 and 98 into #2, mashed (70 and 98 here)",
      weapon: "Gargoyle's Black Blades",
      ash: "Lion's Claw",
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
    },
  ]);

  inGameCases([
    {
      name: "Blinkbolt: Twinaxe on a Death Knight's Twin Axes",
      note: "The Death Knight's Twin Axes' skill, one chain: its blink's lightning, then its R2. Tested in game at +10 with 99 in every stat on the training dummy",
      weapon: "Death Knight's Twin Axes",
      ash: "Lion's Claw",
      steps: [[198], [158, 172, 283, 290, 312, 371]],
    },
  ]);

  it("has Blinkbolt: Twinaxe as one chain of two steps", () => {
    const variants = getAshAttacks(getWeapon("Death Knight's Twin Axes"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Blinkbolt: Twinaxe #1", "#2"]);
  });

  inGameCases([
    {
      name: "Dragonform Flame on a Forked-Tongue Hatchet",
      note: "The Forked-Tongue Hatchet's skill: its flame, twice (as on the NG+1 dummy, below), and its ground fire, which only burns where the stream hits the ground, so it's shown but not counted. Tested in game at +25 with 99 in every stat on the training dummy",
      weapon: "Forked-Tongue Hatchet",
      ash: "Lion's Claw",
      steps: [[262, 262, 81]],
      hitProps: [[{ notCounted: false }, { notCounted: false }, { notCounted: true }]],
      finalValue: 524,
    },
  ]);

  inGameCases([
    {
      name: "the Icerind Hatchet's Hoarfrost Stomp",
      note: "Its fixed skill: the ice spikes and the shatter. Tested in game at +25 with 99 in every stat on the training dummy (damage, stance, and frost)",
      weapon: "Icerind Hatchet",
      ash: "Lion's Claw",
      hits: [160, 507],
      stance: [0, 0],
      statuses: { [AttackPowerType.FROST]: [[70, 110]] },
    },
  ]);

  ng1DummyCases([
    {
      name: "Hoarfrost Stomp",
      note: "On a Cold Great Katana +25 on the NG+1 dummy (log 2026-11-27 18-30-14): the ice spikes 166 with 70 frost 45-49 frames into the animation in three casts (47 here, approximate as they travel), and the shatter 541 with 110 frost 106-108 in (108 here); 30 stamina at 42. With L2 mashed, each recast's animation started 108-111 frames after the last's (110 here). Once the dummy was frostbitten (25514), 200 and 650 (its 20% more damage taken). A fourth cast, from idle, hit 70 and 129 frames in: not explained (the dummy further away?)",
      weapon: "Cold Great Katana",
      ash: "Hoarfrost Stomp",
      hits: [
        [
          [166, 0],
          [541, 0],
        ],
      ],
      hitFrames: [[49, 110]],
      cycles: [110],
      stamina: [30],
      statuses: { [AttackPowerType.FROST]: [[70, 110]] },
      and: [
        {
          // On a Keen Clayman's Harpoon +25 on the NG+1 dummy before its negations were set (logs
          // 2026-11-25 23-47-08 and 23-50-21): 175 and 559 with 70 and 110 frost, the spikes 45-49 and the
          // shatter 106-108 frames into the animation, 34 stamina; each recast 108-111 after the last
          weapon: "Clayman's Keen Harpoon",
          ash: "Hoarfrost Stomp",
          negations: false,
          hits: [
            [
              [175, 0],
              [559, 0],
            ],
          ],
          hitFrames: [[49, 110]],
          cycles: [110],
          stamina: [34],
        },
        {
          // On a Quality Dagger +25 with the Shattered Stone Talisman (×1.1 for kicks) and Divine Bird
          // Warrior Greaves (×1.05), on the NG+1 dummy (log 2026-11-30 18-31-52, two casts): the ice
          // spikes 180 with 70 frost 49 frames into the animation, the shatter 592 with 110 frost 108 in,
          // 30 stamina at 42. Recast 109 frames in (L2 pressed once, at 50), and both its hits landed
          // (unlike the Icerind Hatchet's at 109): its spikes 48 frames in, its shatter 104 by the logger's
          // count, 118 by wall clock, with the dummy frostbitten (25514) by it
          weapon: "Quality Dagger",
          ash: "Hoarfrost Stomp",
          buffs: ["Shattered Stone Talisman", "Divine Bird Warrior Greaves"],
          damages: [[180, 592]],
          statuses: { [AttackPowerType.FROST]: [[70, 110]] },
          stamina: [30],
          cycles: [110],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "the Ripple Crescent Halberd's Spinning Slash",
      note: "Its fixed skill, the Spinning Slash chain. Tested in game at +25 with 99 in every stat on a 123.2 defense target with Fire Grease: 659, then 338 and 695",
      weapon: "Ripple Crescent Halberd",
      ash: "Lion's Claw",
      buffs: ["Fire Grease"],
      steps: [[659], [338, 695]],
      stances: [[11.5], [3.8, 11.5]],
      roundStance: true,
    },
  ]);

  inGameCases([
    {
      name: "the Ripple Blade's Wild Strikes loop",
      note: "Its fixed skill: its loop, and its R1 or R2 follow-up. Tested in game at +25 with 99 in every stat on the training dummy, and with Fire Grease",
      weapon: "Ripple Blade",
      ash: "Wild Strikes",
      steps: [[767, 720]],
      stances: [[5, 5]],
    },
    {
      name: "the Ripple Blade's Wild Strikes R1 follow-up",
      note: "Its fixed skill: its loop, and its R1 or R2 follow-up. Tested in game at +25 with 99 in every stat on the training dummy, and with Fire Grease",
      weapon: "Ripple Blade",
      ash: { ash: "Wild Strikes", followUp: "R1" },
      steps: [[257, 1123]],
      stances: [[5, 20]],
    },
    {
      name: "the Ripple Blade's Wild Strikes R2 follow-up",
      note: "Its fixed skill: its loop, and its R1 or R2 follow-up. Tested in game at +25 with 99 in every stat on the training dummy, and with Fire Grease",
      weapon: "Ripple Blade",
      ash: { ash: "Wild Strikes", followUp: "R2" },
      steps: [[257, 1492]],
      stances: [[5, 30]],
    },
    {
      name: "the Ripple Blade's Wild Strikes loop with Fire Grease",
      note: "Its fixed skill: its loop, and its R1 or R2 follow-up. Tested in game at +25 with 99 in every stat on the training dummy, and with Fire Grease",
      weapon: "Ripple Blade",
      ash: "Wild Strikes",
      buffs: ["Fire Grease"],
      steps: [[787, 739]],
      stances: [[5, 5]],
    },
    {
      name: "the Ripple Blade's Wild Strikes R1 follow-up with Fire Grease",
      note: "Its fixed skill: its loop, and its R1 or R2 follow-up. Tested in game at +25 with 99 in every stat on the training dummy, and with Fire Grease",
      weapon: "Ripple Blade",
      ash: { ash: "Wild Strikes", followUp: "R1" },
      buffs: ["Fire Grease"],
      steps: [[277, 1143]],
      stances: [[5, 20]],
    },
    {
      name: "the Ripple Blade's Wild Strikes R2 follow-up with Fire Grease",
      note: "Its fixed skill: its loop, and its R1 or R2 follow-up. Tested in game at +25 with 99 in every stat on the training dummy, and with Fire Grease",
      weapon: "Ripple Blade",
      ash: { ash: "Wild Strikes", followUp: "R2" },
      buffs: ["Fire Grease"],
      steps: [[277, 1511]],
      stances: [[5, 30]],
    },
  ]);

  it("has the Ripple Blade's Wild Strikes as a loop and two follow-ups", () => {
    const variants = getAshAttacks(getWeapon("Ripple Blade"), "Lion's Claw", false);
    expect(variants.map(({ variant }) => variant?.short)).toEqual([
      "Wild Strikes",
      "R1 follow-up",
      "R2 follow-up",
    ]);
  });

  inGameCases([
    {
      name: "Rosus's Summons on a Rosus' Axe",
      note: "Rosus' Axe's skill: its 3 summoned spirits and its swing. Tested in game at +10 with 99 in every stat on the training dummy",
      weapon: "Rosus' Axe",
      ash: "Lion's Claw",
      hits: [787, 787, 787, 741],
      stance: [7.5, 7.5, 7.5, 7.5],
    },
  ]);

  inGameCases([
    {
      name: "Thunderstorm on a Stormhawk Axe",
      note: "The Stormhawk Axe's skill, one chain of three steps: its lightning strikes only (not its weapon rows), with its 120 lightning buff at their 150% share. Tested in game at +25 on the training dummy: 1470, 2632, and 3882 for the chain with 99 in every stat (#1's strikes 443, 482, 545; 28.5 stance), and 883 for #1 at 20 Strength and 15 Dexterity",
      weapon: "Stormhawk Axe",
      ash: "Lion's Claw",
      steps: [
        [443, 482, 545],
        [561, 601],
        [617, 633],
      ],
      stanceTotal: 28.5,
    },
    {
      name: "Thunderstorm on a Stormhawk Axe at 20 Strength and 15 Dexterity",
      note: "The Stormhawk Axe's skill, one chain of three steps: its lightning strikes only (not its weapon rows), with its 120 lightning buff at their 150% share. Tested in game at +25 on the training dummy: 1470, 2632, and 3882 for the chain with 99 in every stat (#1's strikes 443, 482, 545; 28.5 stance), and 883 for #1 at 20 Strength and 15 Dexterity",
      weapon: "Stormhawk Axe",
      ash: "Lion's Claw",
      attributes: { str: 20, dex: 15 },
      total: 883,
    },
  ]);

  it("has Thunderstorm as one chain of three steps", () => {
    const variants = getAshAttacks(getWeapon("Stormhawk Axe"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Thunderstorm #1", "#2", "#3"]);
  });

  inGameCases([
    {
      name: "I Command Thee, Kneel! on an Axe of Godrick",
      note: "The Axe of Godrick's skill, one chain: each swing hits with the axe or its shockwave, not both, so its shockwaves are counted (less point blank, noted). Tested in game at +25 with 99 in every stat on the training dummy: #1 1663 at most, 16.5 stance",
      weapon: "Axe of Godrick",
      ash: "Lion's Claw",
      steps: [[823, 840], [1572]],
      stanceTotal: 16.5,
      attackNote: /point blank/,
    },
  ]);

  it("times I Command Thee, Kneel! as in game", () => {
    const variants = getAshAttacks(getWeapon("Axe of Godrick"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["I Command Thee, Kneel! #1", "#2"]);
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

  inGameCases([
    {
      name: "Blinkbolt: Long-hafted Axe on a Death Knight's Longhaft Axe",
      note: "The Death Knight's Longhaft Axe's skill, one chain: its blink's lightning, then its R2. Tested in game at +10 with 99 in every stat on the training dummy",
      weapon: "Death Knight's Longhaft Axe",
      ash: "Lion's Claw",
      steps: [[198], [1335, 413]],
      stances: [[0], [22, 10]],
    },
  ]);

  it("has Blinkbolt: Long-hafted Axe as one chain of two steps", () => {
    const variants = getAshAttacks(getWeapon("Death Knight's Longhaft Axe"), "Lion's Claw", false);
    expect(variants).toHaveLength(1);
    const result = variants[0].ash;
    if (!result || !("attack" in result)) throw new Error();
    expect(result.attack.stepLabels).toEqual(["Blinkbolt: Long-hafted Axe #1", "#2"]);
  });

  inGameCases([
    {
      name: "the Gargoyle's Black Axe's War Cry, R2 chain",
      note: "Its fixed skill, War Cry's R2 and charged R2 chains with its buff, which are its R2s with the buff picked. Tested in game two handed at +10 with 99 in every stat on the training dummy",
      weapon: "Gargoyle's Black Axe",
      twoHanding: true,
      ash: { ash: "War Cry", followUp: "R2 chain" },
      steps: [[1393], [1393]],
      stances: [[13.2], [13.2]],
    },
    {
      name: "the Gargoyle's Black Axe's War Cry, charged R2 chain",
      note: "Its fixed skill, War Cry's R2 and charged R2 chains with its buff, which are its R2s with the buff picked. Tested in game two handed at +10 with 99 in every stat on the training dummy",
      weapon: "Gargoyle's Black Axe",
      twoHanding: true,
      ash: { ash: "War Cry", followUp: "Charged R2 chain" },
      steps: [
        [0, 1926],
        [0, 1972],
      ],
      stances: [
        [3, 36.3],
        [2, 36.3],
      ],
    },
  ]);

  it("has no War Cry damage of its own on the Gargoyle's Black Axe", () => {
    expect(getAshAttacks(getWeapon("Gargoyle's Black Axe"), "Lion's Claw", true)).toEqual([
      {
        ash: {
          unavailableReason: "War Cry does no damage itself: pick its buff for its R2s",
          shown: true,
        },
      },
    ]);
  });

  it("cuts buffed R2 chains short like the weapon's own", () => {
    const weapon = getWeapon("Longsword");
    const frames = (seconds: number | undefined) =>
      seconds == null ? null : Math.round(seconds * 60);
    const warCry = (limit?: ChainLimit) =>
      getAshAttack(weapon, withFollowUp("War Cry", "R2 chain"), true, 0.5, false, limit);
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

  inGameCases([
    {
      name: "Spinning Guillotine on a Putrescence Cleaver",
      note: "The Putrescence Cleaver's skill, and its L2 (repeatable) and R2 follow-ups on their own. Tested in game at +25 with 99 in every stat on the training dummy (damage, stance, and status)",
      weapon: "Putrescence Cleaver",
      ash: "Lion's Claw",
      steps: [[1478]],
      stances: [[16.5]],
      statuses: { [AttackPowerType.FROST]: [[55]] },
    },
    {
      name: "Spinning Guillotine's chainable L2 follow-up on a Putrescence Cleaver",
      note: "The Putrescence Cleaver's skill, and its L2 (repeatable) and R2 follow-ups on their own. Tested in game at +25 with 99 in every stat on the training dummy (damage, stance, and status)",
      weapon: "Putrescence Cleaver",
      ash: { ash: "Spinning Guillotine", followUp: "chainable L2 follow-up" },
      steps: [[646, 656, 688]],
      stances: [[5.5, 2.75, 5.5]],
      statuses: { [AttackPowerType.FROST]: [[55, 55, 55]] },
    },
    {
      name: "Spinning Guillotine's R2 follow-up on a Putrescence Cleaver",
      note: "The Putrescence Cleaver's skill, and its L2 (repeatable) and R2 follow-ups on their own. Tested in game at +25 with 99 in every stat on the training dummy (damage, stance, and status)",
      weapon: "Putrescence Cleaver",
      ash: { ash: "Spinning Guillotine", followUp: "R2 follow-up" },
      steps: [[677, 698, 772]],
      stances: [[8.25, 8.25, 16.5]],
      statuses: { [AttackPowerType.FROST]: [[55, 55, 55]] },
    },
  ]);

  it("has Spinning Guillotine with L2 and R2 follow-ups", () => {
    const variants = getAshAttacks(getWeapon("Putrescence Cleaver"), "Lion's Claw", false);
    expect(variants.map(({ variant }) => variant?.label)).toEqual([
      "Spinning Guillotine",
      "Spinning Guillotine (chainable L2 follow-up)",
      "Spinning Guillotine (R2 follow-up)",
    ]);
  });

  inGameCases([
    {
      name: "the Envoy's Horn's Oracular Bubble",
      note: "Its fixed skill hits with its bubble or its burst, not both; recast, the same bubble (a chain, as on the NG+1 dummy, below). Tested in game at +10 with 99 in every stat on the training dummy",
      weapon: "Envoy's Horn",
      ash: "Lion's Claw",
      steps: [[639], [639], [639]],
      stances: [[5.2], [5.2], [5.2]],
    },
    {
      name: "the Envoy's Horn's Oracular Bubble with the Envoy Crown",
      note: "With the Envoy Crown (×1.15 for horns' attacks), also right in game",
      weapon: "Envoy's Horn",
      ash: "Lion's Claw",
      buffs: ["Envoy Crown"],
      hits: [735],
    },
  ]);

  it("has the Envoy's Greathorn's Great Oracular Bubble as one step of one hit", () => {
    // The Envoy's Greathorn's Great Oracular Bubble too (tested in game)
    const great = getAshAttack(getWeapon("Envoy's Greathorn"), "Lion's Claw", false);
    if (!("attack" in great)) throw new Error(great.unavailableReason);
    expect(great.attack.steps.map((step) => step.length)).toEqual([1]);
  });

  inGameCases([
    {
      name: "Flower Dragonbolt, uncharged, on a Flowerstone Gavel",
      note: "The Flowerstone Gavel's skill, uncharged and charged. Tested in game at +10 with 99 in every stat on the training dummy, and with the Godfrey Icon (which only boosts the charged one)",
      weapon: "Flowerstone Gavel",
      ash: { ash: "Flower Dragonbolt", followUp: "Uncharged" },
      steps: [[1017]],
      stances: [[5]],
    },
    {
      name: "Flower Dragonbolt, charged, on a Flowerstone Gavel",
      note: "The Flowerstone Gavel's skill, uncharged and charged. Tested in game at +10 with 99 in every stat on the training dummy, and with the Godfrey Icon (which only boosts the charged one)",
      weapon: "Flowerstone Gavel",
      ash: { ash: "Flower Dragonbolt", followUp: "Charged" },
      steps: [[1340]],
      stances: [[5]],
    },
    {
      name: "Flower Dragonbolt, uncharged, with the Godfrey Icon on a Flowerstone Gavel",
      note: "The Flowerstone Gavel's skill, uncharged and charged. Tested in game at +10 with 99 in every stat on the training dummy, and with the Godfrey Icon (which only boosts the charged one)",
      weapon: "Flowerstone Gavel",
      ash: { ash: "Flower Dragonbolt", followUp: "Uncharged" },
      buffs: ["Godfrey Icon"],
      steps: [[1017]],
      stances: [[5]],
    },
    {
      name: "Flower Dragonbolt, charged, with the Godfrey Icon on a Flowerstone Gavel",
      note: "The Flowerstone Gavel's skill, uncharged and charged. Tested in game at +10 with 99 in every stat on the training dummy, and with the Godfrey Icon (which only boosts the charged one)",
      weapon: "Flowerstone Gavel",
      ash: { ash: "Flower Dragonbolt", followUp: "Charged" },
      buffs: ["Godfrey Icon"],
      steps: [[1541]],
      stances: [[5]],
    },
  ]);

  it("has Flower Dragonbolt as an uncharged and a charged version", () => {
    const variants = getAshAttacks(getWeapon("Flowerstone Gavel"), "Lion's Claw", false);
    expect(variants.map(({ variant }) => variant?.short)).toEqual(["Uncharged", "Charged"]);
  });

  inGameCases([
    {
      name: "Gold Breaker on a Marika's Hammer",
      note: "Tested in game at +25 with 99 in every stat on the training dummy (Marika's Hammer and the Ringed Finger at +10). Claw Flick's first hit only does stance damage (13)",
      weapon: "Marika's Hammer",
      ash: "Lion's Claw",
      hits: [633, 1993],
      stance: [26.65, 16.25],
    },
    {
      name: "the Nox Flowing Hammer's Flowing Form",
      note: "Tested in game at +25 with 99 in every stat on the training dummy (Marika's Hammer and the Ringed Finger at +10). Claw Flick's first hit only does stance damage (13)",
      weapon: "Nox Flowing Hammer",
      ash: "Lion's Claw",
      hits: [662, 739],
      stance: [9.75, 9.75],
    },
    {
      name: "Claw Flick on a Ringed Finger",
      note: "Tested in game at +25 with 99 in every stat on the training dummy (Marika's Hammer and the Ringed Finger at +10). Claw Flick's first hit only does stance damage (13)",
      weapon: "Ringed Finger",
      ash: "Lion's Claw",
      hits: [0, 1640],
      stance: [13, 26],
    },
  ]);

  ng1DummyCases([
    {
      name: "Blinkbolt: Twinaxe on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-05-16, +10, one handed, five #1s and three #2s): #1's lightning 237 38-39 frames into its animation (38 here), 23 stamina and 8 FP at 38; #2 (R2) 54-56 frames into #1 (54 here), its 6 axes 145, 159, 283, 290, 312 and 369 with 5 stance each, 30-31, 37-38, 42-43, 49-50, 57 and 63-64 frames into it (30, 38, 42, 48, 56 and 62 here; the second fitted, HIT_TIME_FITS), 6 stamina each and 10 FP. Rolled out 95 frames into #2 (96 here) and 76 into #1, not mashed (76)",
      weapon: "Death Knight's Twin Axes",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Dragonform Flame on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-06-11, the Forked-Tongue Hatchet +25, one handed, nine casts): its flame 289 59 frames into the animation (58 here), then again 144-166 (150 here, fitted: HIT_TIME_FITS) in each of the six casts not rolled out of first, 11 stamina and 14 FP at 58; one cast aimed at the ground burned it 4 times with its ground fire instead, 81 each (not counted). Recast 218 frames in (218 here); rolled out 120 frames in (120)",
      weapon: "Forked-Tongue Hatchet",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "the Icerind Hatchet's Hoarfrost Stomp on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-07-33, +10, one handed, five casts): its ice spikes 155 with 70 frost 45-48 frames into the animation (47 here), its shatter 511 with 110 frost 108 in (108), 29 stamina at 42; recast 109 frames in, L2 mashed (110 here); rolled out 93 frames in (94). Once the dummy was frostbitten (25514, at the third shatter), its spikes 186 (×1.2). A recast at 109 frames hit nothing (its stamina taken): not explained, and taken as a one-off, as a Quality Dagger's recast at 109 hit with both (log 2026-11-30 18-31-52)",
      weapon: "Icerind Hatchet",
      ash: "Lion's Claw",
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
      statuses: { [AttackPowerType.FROST]: [[70, 110]] },
    },
  ]);

  ng1DummyCases([
    {
      name: "Rosus's Summons on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-08-19, Rosus' Axe +10, one handed, three casts): its swing 726 with 7.5 stance 92 frames into the animation (91 here), then its 3 skeletons 824 with 7.5 each, 102-103, 116-117 and 129-131 frames in (fitted: HIT_TIME_FITS), 22 stamina at 91 and 15 FP; recast 181 frames in (181 here); rolled out 145 frames in (145)",
      weapon: "Rosus' Axe",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Thunderstorm on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-08-49, the Stormhawk Axe +10, one handed, the chain four times, L2 pressed again after each step): #1's whirlwinds 439, 476 and 537 with 9.5 stance each, 51-52, 89-90 and 131-132 frames into it (51, 90 and 131 here), 11 stamina at each window, 48, 86 and 128, and 19 FP; #2 136 frames into #1 (137 here), 552 and 592 with 9.5 at 54 and 75-76 (53 and 75), 11 stamina at 50 and 71, 12 FP; #3 79-80 frames into #2 (80), 607 and 623 with 9.5 at 54 and 75 (53 and 75), 11 and 14 stamina at 49 and 73, 12 FP; #1 again 124-125 frames into #3 (126). Rolled out 148 frames into #1 (149), 97 into #2 (98; 103 once, mashed early) and 105 into #3 (106)",
      weapon: "Stormhawk Axe",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "I Command Thee, Kneel! on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-10-26, the Axe of Godrick +10, one handed, six #1s and four #2s; by wall clock where the log's frame count fell behind). From a few steps away: #1's shockwaves 809 and 827 with 8.25 stance each 72-73 and 126 frames into it (73 and 125 here), 30 stamina at each axe window, 63 and 116-119, and 15 FP; #2 144-145 frames into #1 (145 here), its shockwave 1572 with 8.25 89-91 frames in (88 here), 30 stamina; #1 again 167 frames into #2 (168). Point blank the axe hits instead, 673 with 8.25 each time: #1's 63-64 and 118-119 frames in, #2's 80 (its window opens at 82). Rolled out 94 frames into #1 (its early roll's 95 here) and 182 (183)",
      weapon: "Axe of Godrick",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Blinkbolt: Long-hafted Axe on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-12-40, the Death Knight's Longhaft Axe +10, one handed, six #1s and three #2s): #1's lightning 237 38-41 frames into its animation (44 once; 38 here), 22 stamina at 37-38; #2 (R2) 54 frames into #1 at the earliest (54 here), its swing 1408 with 22 stance 55 frames in (54 here) and its bolt 495 with 10 at 71 (fitted: HIT_TIME_FITS), 35 stamina at 54. #1 recast 73 frames into #1 (its L2 cancel's 70 plus 2). Rolled out 77 frames into #1 (76 here) and 96 into #2 (96)",
      weapon: "Death Knight's Longhaft Axe",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Spinning Guillotine on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-13-47, the Putrescence Cleaver +10, one handed): its spin 1606 with 16.5 stance and 55 frost 62-63 frames into its animation (62 here), 23 stamina at 61-62; its L2 follow-up 83-84 frames into it (84 here), 673, 684 and 719 with 5.5, 2.75 and 5.5 stance and 55 frost each 41, 88-89 and 122-124 frames in (40, 88 and 122 here), 11 stamina at each window and 7 FP, again 140 frames into itself (140); its R2 follow-up 139 frames into the L2 one (140), 708, 731 and 813 with 8.25, 8.25 and 16.5 at 70-71, 100-101 and 120-121 (70, 100 and 120), 8, 8 and 21 stamina, 7 FP; the spin again 178 frames into it (178). On the frostbitten dummy (×1.2): the spin 1927, the L2 follow-up's 807, 821 and 863, the R2's 849, 877 and 976. Rolled out 103 frames into the spin (104 here), 147 into the L2 follow-up (148) and 157 into the R2 (158)",
      weapon: "Putrescence Cleaver",
      ash: "Lion's Claw",
      hits: [[[1606, 16.5]]],
      hitFrames: [[64]],
      stamina: [23],
      cycles: [84],
      rolls: [104],
      and: [
        {
          weapon: "Putrescence Cleaver",
          ash: { ash: "Spinning Guillotine", followUp: "chainable L2 follow-up" },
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
          statuses: { [AttackPowerType.FROST]: [[55, 55, 55]] },
        },
        {
          weapon: "Putrescence Cleaver",
          ash: { ash: "Spinning Guillotine", followUp: "R2 follow-up" },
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
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Oracular Bubble on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-16-14, the Envoy's Horn +10, one handed, L2 pressed again after each cast): its bubble 834 with 5.2 stance 87 and 97 frames into its animation (40000; 92 here, fitted: HIT_TIME_FITS), 9 stamina and 6 FP at 68-69; recast, 40010 103 frames into it (102 here), its bubble 73-83 frames in (79), 9 stamina at 54; then 40020 88 frames into 40010 (88), its bubble 85 in (85), 9 stamina at 56; then 40010 again 92 frames into 40020 (92). Rolled out 94 frames into 40010 (94)",
      weapon: "Envoy's Horn",
      ash: "Lion's Claw",

      hits: [[[834, 5.2]], [[834, 5.2]], [[834, 5.2]]],
      hitFrames: [[94], [81], [87]],
      stamina: [9, 9, 9],
      cycles: [102, 88, 92],
      rolls: [106, 94, 98],
    },
  ]);

  ng1DummyCases([
    {
      name: "Flower Dragonbolt on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-16-49, the Flowerstone Gavel +10, one handed): tapped, its release (40001) 37 frames into the start (37 here; 42 when L2 was pressed again before then, held until 41), its bolt 1271 with 5 stance 42 frames into the release (40 here), 16 stamina at 40 and 18 FP; held, its bolt 1876 with 5 at 116 frames in (114 here), 16 stamina at 114, recast 176 frames in (178 here, its L2 cancel's 176 plus 2). Held 80 frames, it's released at 79, before the charge ends: the tapped one. Its bolt's debuff (×1.12 lightning tapped, ×1.17 held, each replacing the other) shows in the next: the first bolt 1271, then held 1876 (×1.12; 1675 here unbuffed), tapped 1487 after a held one (×1.17) and 1424 after a tapped one (×1.12). Rolled out 80 frames into the release (78 here) and 138 into the held one (136)",
      weapon: "Flowerstone Gavel",
      ash: { ash: "Flower Dragonbolt", followUp: "Uncharged" },
      hits: [[[1271, 5]]],
      hitFrames: [[79]],
      stamina: [16],
      cycles: [145],
      rolls: [117],
      and: [
        {
          weapon: "Flowerstone Gavel",
          ash: { ash: "Flower Dragonbolt", followUp: "Charged" },
          hits: [[[1675, 5]]],
          hitFrames: [[116]],
          stamina: [16],
          cycles: [178],
          rolls: [136],
        },
        {
          weapon: "Flowerstone Gavel",
          ash: { ash: "Flower Dragonbolt", followUp: "Uncharged" },
          buffs: ["Flower Dragonbolt (charged)"],
          damages: [[1487]],
        },
        {
          weapon: "Flowerstone Gavel",
          ash: { ash: "Flower Dragonbolt", followUp: "Uncharged" },
          buffs: ["Flower Dragonbolt"],
          damages: [[1424]],
        },
        {
          weapon: "Flowerstone Gavel",
          ash: { ash: "Flower Dragonbolt", followUp: "Charged" },
          buffs: ["Flower Dragonbolt"],
          damages: [[1876]],
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Gold Breaker and Claw Flick on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (logs 2026-11-29 13-17-29 and 13-18-45, Marika's Hammer and the Ringed Finger +10, one handed, three casts each). Gold Breaker's slam (829040004) 129-131 frames into its leap (40000), its hit 746 with 26.65 stance 134 frames after L2 (135 here) and its AoE 2174 with 16.25 9-10 frames into the slam (6 here; the AoE alone once), 27 stamina at the slam's start and 26 FP; L2 again 107 frames into the slam (108 here); rolled out 60 into it (60). Claw Flick's flick 13 stance (no damage) 42 frames in (42 here), 15 stamina and 14 FP, its claw 1969 with 26 stance 92-93 frames in (92), 31 stamina; recast 178 frames in (178), rolled out 166 (166)",
      weapon: "Marika's Hammer",
      ash: "Lion's Claw",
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
      and: [
        {
          weapon: "Ringed Finger",
          ash: "Lion's Claw",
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
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Blood Tax on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-20-06, Varré's Bouquet +10, one handed, two casts): its hits 238, 72, 72 and 311 with 6.5, 2.6, 2.6 and 6.5 stance, 41-42, 66, 76 and 95 frames into the animation (40, 64, 74 and 96 here), 141, 70 and 70 bleed, the fourth hit's 141 making the dummy bleed (38426); 8, 8, 8 and 13 stamina at 40, 63, 73 and 95 (the first cast's first 8 not seen) and 14 FP; recast 129 frames in, L2 mashed (130 here); rolled out 129 frames in (130)",
      weapon: "Varré's Bouquet",
      ash: "Lion's Claw",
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
      statuses: { [AttackPowerType.BLEED]: [[141, 70, 70, 141]] },
    },
  ]);

  ng1DummyCases([
    {
      name: "the Bastard's Stars's Nebula on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-22-18, +10, one handed, eight casts): its swing 1069 with 9 stance 89-92 frames into the animation (90 here, fitted: HIT_TIME_FITS), 26 stamina at 82 and 25 FP; its explosion 1116 with 13, 0 to 2 times a cast, 163-215 frames in (170, the one counted, fitted). Recast 160-161 frames in by wall clock, L2 mashed (163 here); rolled out 142 frames in (143)",
      weapon: "Bastard's Stars",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Familial Rancor on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-23-56, the Family Heads +10, one handed, five casts): its large skull 289 with 5.4 stance, medium ones 174 with 3.6 and small ones 193 with 1.8, as here, but slowly homing in from a few steps away, 112-340 frames after its window (72 here), some landing after the next cast or a roll, and some never; 25 FP at 70, no stamina. Recast 219-236 frames in (220 here); rolled out 111 frames in (its early roll cancel's 110 here)",
      weapon: "Family Heads",
      ash: "Lion's Claw",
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
      earlyRolls: [[110]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Regal Beastclaw on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-24-50, the Beastclaw Greathammer +10, one handed, two casts): its swing 688 with 7 stance 88-89 frames into the animation (86 here, 2-3 frames into its window), its claws 1946 with 20 at 93 (92), 42 stamina at 86 and 20 FP; recast 168 frames in (168 here); rolled out 146 frames in (146)",
      weapon: "Beastclaw Greathammer",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Surge of Faith on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-25-22, the Cranial Vessel Candlestand +10, one handed, three #1s and four #2s): #1's slam 14 with 9.1 stance 42 frames into it (41 here), its explosion 1894 with 10.5 at 103 (fitted: HIT_TIME_FITS), 52 stamina at 98 and 15 FP; #2 (40010, now ANIMATION_SEQUENCES: 101 here before) 223 frames into #1 (225 here), its explosion at 58-59 (59, fitted), 52 stamina at 53-54; #2 again 161-163 frames into #2 by wall clock (162 here). Rolled out 257 frames into #1 (259) and 189 into #2 (190). One small projectile, 370 with 4.9, hit in two of the casts (not counted)",
      weapon: "Cranial Vessel Candlestand",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Devourer of Worlds on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-26-19, the Devourer's Scepter +10, one handed, two casts): 511 with 12.95 stance 143 frames into the animation (142 here), 56 stamina at 142 and 35 FP; recast 204 frames in (206 here); rolled out 181 frames in (182)",
      weapon: "Devourer's Scepter",
      ash: "Lion's Claw",

      hits: [[[511, 12.95]]],
      hitFrames: [[144]],
      stamina: [56],
      cycles: [206],
      rolls: [182],
    },
  ]);

  ng1DummyCases([
    {
      name: "Bubble Shower on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-26-51, the Envoy's Long Horn +10, one handed, four casts): 6 bubbles (5 once), 230 with 1.9 stance each, one every 13-15 frames from 108-118 frames into the animation (88-124 here before, as they're fired: fitted, HIT_TIME_FITS), 10 stamina at 88 and 16 FP; recast 222 frames in (222 here); rolled out 202 frames in (202)",
      weapon: "Envoy's Long Horn",
      ash: "Lion's Claw",

      hits: [Array(6).fill([230, 1.9])],
      hitFrames: [[114, 127, 142, 156, 169, 181]],
      stamina: [10],
      cycles: [222],
      rolls: [202],
    },
  ]);

  ng1DummyCases([
    {
      name: "Smithing Art Spears on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-28-47, the Anvil Hammer +10, one handed, two casts): its slam 1115 with 15 stance 69 frames into the animation (68 here), its spears 1765 with 30 at 131 and their second hit 547 at 190 (both 70 here before: fitted, HIT_TIME_FITS), 10 stamina at 68 and 70 each and 18 FP; recast 193 frames in (194 here); rolled out 179 frames in (180)",
      weapon: "Anvil Hammer",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Regal Roar on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-29-19, the Axe of Godfrey +10, one handed, three casts): its roar 3 stance 38 frames into the animation, its shockwave 1774 with 18 at 157-158 by wall clock (33 and 145 here before: fitted, HIT_TIME_FITS), 1946 roaring again (its own buff), 35 stamina at 144 and 25 FP; recast 253 frames in by wall clock (253 here); rolled out 179-181 frames in by wall clock (181). With the buff its rolling R1 did 819 with 14.4 (819 here), 16 stamina after the roll's 12 (28)",
      weapon: "Axe of Godfrey",
      ash: "Lion's Claw",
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
      and: [
        {
          weapon: "Axe of Godfrey",
          ash: "Lion's Claw",
          weaponBuffs: ["Regal Roar"],
          damages: [[0, 1946]],
        },
        {
          weapon: "Axe of Godfrey",
          ash: { attack: "Rolling R1", chainWeight: 0.5 },
          weaponBuffs: ["Regal Roar"],
          hits: [[[819, 14.4]]],
          stamina: [28],
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Devonia's Vortex on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-30-02, Devonia's Hammer +10, one handed). Uncharged, three times: its release (40001) 53 frames after L2 held 10 (51 here), its swing 432 with 7.5 stance 66-67 frames into it (64 here), its vortex 364 with 7.5 at 79 (78; 363 here, the stacked buff rounding), its explosion 1564 with 22.5 at 90-92 (78 here before: fitted, HIT_TIME_FITS; 145 frames after L2, as data/in-game-tests.md guessed), 40 stamina at 64 and 16 FP; L2 again 157 frames into the release (about 158 here); rolled out 111 into it (about 112). Charged, three times: 613, 517, 517 and 1975 with 7.5, 7.5, 7.5 and 30, 204-207, 216-218, 234-237 and 242-244 frames in (204, 218, 236 and 245 here), 71 stamina at 201-204 and 16 FP; recast 299 frames in by wall clock (302 here); rolled out 248-251 frames in (254)",
      weapon: "Devonia's Hammer",
      ash: { ash: "Devonia's Vortex", followUp: "Uncharged" },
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
      and: [
        {
          weapon: "Devonia's Hammer",
          ash: { ash: "Devonia's Vortex", followUp: "Charged" },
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
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Great Oracular Bubble on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-31-01, the Envoy's Greathorn +10, one handed, six casts): its bubble 2357 with 10 stance 177-178 frames into the animation (fitted: HIT_TIME_FITS), in two of them (see data/in-game-tests.md), 11 stamina at 102-103 and 16 FP; recast 225 frames in (227 here); rolled out 193 frames in (193)",
      weapon: "Envoy's Greathorn",
      ash: "Lion's Claw",

      hits: [[[2357, 10]]],
      hitFrames: [[180]],
      stamina: [11],
      cycles: [227],
      rolls: [193],
    },
  ]);

  ng1DummyCases([
    {
      name: "Gravity Bolt on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-31-54, the Fallingstar Beast Jaw +10, one handed, six casts): its bolt 1212 with 7 stance 78 frames into the animation (76 here), 12 stamina at 76 and 13 FP; chain cast (40010, not counted) 118 frames in (118 here), its bolt 46 frames into it, 12 stamina at 44, then again every 86 frames (its L2 cancel, 84, plus 2); rolled out 88 frames into 40010 (its roll cancel's 86 plus 2)",
      weapon: "Fallingstar Beast Jaw",
      ash: "Lion's Claw",

      hits: [[[1212, 7]]],
      hitFrames: [[78]],
      stamina: [12],
      cycles: [118],
      rolls: [120],
    },
  ]);

  ng1DummyCases([
    {
      name: "Kowtower's Resentment on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-32-30, the Gazing Finger +10, one handed, two casts of each). Uncharged: its swing 722 with 7.5 stance 51-53 frames into 40000, 20 stamina at 49-50 and 31 FP; 40001 74 frames in as its charging window opens (75 here; 83 with L2 held through it), its swing 558 with 7.5 17 frames into it (16 here) and its wave 1246 with 7.5 at 25 (fitted: HIT_TIME_FITS), 10 stamina at 16; recast 84 frames into 40001 by wall clock (82 here); rolled out 49-51 frames into it (48). Charged: 722 at 52, 805 at 129 (128 here), its wave 1822 at 133-134 (84 before: fitted), 20 and 25 stamina at 50 and 128; recast about 196 frames in by wall clock (196 here); rolled out about 163-167 into the recast (162). Its stamina isn't at the finger's 0.935 rate (27 and 41 here before: STAMINA_FITS)",
      weapon: "Gazing Finger",
      ash: { ash: "Kowtower's Resentment", followUp: "Uncharged" },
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
      and: [
        {
          weapon: "Gazing Finger",
          ash: { ash: "Kowtower's Resentment", followUp: "Charged" },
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
        },
      ],
    },
  ]);

  const wheelPass = [0.9, 0.6, 0.6, 0.6, 0.9, 0.6, 0.6, 0.6];
  ng1DummyCases([
    {
      name: "Spinning Wheel on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-36-46, Ghiza's Wheel +10, one handed, four casts): 184 a hit with 20 bleed; its downswing 31 frames into 40050, its spins 91, 99, 107, 115 and 123, with 1.8, 1.8, 0.6, 0.6 and 0.6 stance (the second 0.6 here before: LOOP_HIT_ORDERS, now as its windows' behaviors are), then 40051 129-131 frames in, its 8 hits 1, 8, 17, 25, 33, 41, 49 and 56-57 frames into it (0, 7, 16, ... here) with 0.9, 0.6, 0.6, 0.6, 0.9, 0.6, 0.6 and 0.6, again every 61 frames (60 here); 2 stamina a window from 74 frames into 40050 (30 for the opening, 16 a pass: LOOP_FITS) and 3 FP a pass. Rolled out 121 frames into 40050 (B pressed at 114; its early roll's 107 here)",
      weapon: "Ghiza's Wheel",
      ash: "Lion's Claw",
      hitFrames: [
        [33, 93, 101, 109, 117, 125, 132, 139, 148, 156, 164, 172, 180, 188],
        [0, 7, 15, 23, 31, 39, 47, 55],
      ],
      stamina: [30, 16],
      cycles: [193, 60],
      hits: [
        [0.6, 1.8, 1.8, 0.6, 0.6, 0.6, ...wheelPass].map((stance) => [184, stance]),
        wheelPass.map((stance) => [184, stance]),
      ],
      statuses: {
        [AttackPowerType.BLEED]: [Array(14).fill(20), Array(8).fill(20)],
      },
    },
  ]);

  ng1DummyCases([
    {
      name: "the Great Club's Golden Land on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-40-34, +25, one handed, three casts, the first one out of its swings' reach): 929 with 7.5 stance and 469 with 4.5, 74 and 110 frames into the animation, its explosion 1213 with 30 at 142-143 (all as here), 39 and 11 stamina at 73 and 109, 16 FP; its wave 475 with 1, four hits 287-288, 300-303, 317-321 and 334 frames in (288, 306, 324 and 332 here, approximate); recast at its end, 245 frames in (no L2 cancel). #2 (R2) 137 frames in (136 here), 1391 with 7.5 52 frames into it by wall clock (49 by the logger's count; 44 here before: fitted, HIT_TIME_FITS, as on the Sacred Bloodfiend's Arm), 39 stamina at 41-44 and 5 FP",
      weapon: "Great Club",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Erdtree Slam on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (logs 2026-11-29 13-41-14 and 13-42-39, the Staff of the Avatar and the Rotten Staff +10, one handed, four and two casts): its slam (40004) 125 frames into its jump (126 here), close up its tush 2753 with 36 stance (the Rotten Staff's 1772) a frame into it, or further away (after 40003) only its shockwave, 2066 with 18 at 2; 53 stamina (51) as it starts and 19 FP; recast 113 frames into the slam by wall clock (112 here); rolled out 85-86 by wall clock (84). One cast hit nothing",
      weapon: "Staff of the Avatar",
      ash: "Lion's Claw",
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
      and: [
        {
          weapon: "Rotten Staff",
          ash: "Lion's Claw",
          hits: [
            [
              [1772, 36],
              [1264, 18],
            ],
          ],
          stamina: [51],
          cycles: [240],
          rolls: [212],
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Shadow Sunflower Headbutt on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-43-03, the Shadow Sunflower Blossom +10, one handed, three chains): #1 2446 with 21 stance 97 frames in, 19 stamina at 96 and 16 FP; #2 130 frames in (129-130), 921 and 947 with 7.5 each at 54-55 and 102-103, 11 and 13 stamina at 53-54 and 102, 8 FP; #3 130 frames into #2 (129), 2561 with 30 at 69-70, 24 stamina at 68-69 and 8 FP; #1 again 140 frames into #3 (142 here). Rolled out 137 frames into #1, 145 into #2 and 111 into #3 (136, 144 and 112 here). All as here",
      weapon: "Shadow Sunflower Blossom",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "the Troll's Hammer's Troll's Roar on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-43-54, +25, one handed, two casts of #1): its roar 1140 with 40 stance 85 frames into the animation (84 here), 33 stamina at 84 and 22 FP; recast (L2 mashed) 151 frames in, 155 by wall clock (its L2 cancel's 154); rolled out 155 frames into the recast by wall clock (154). #2 not tried",
      weapon: "Troll's Hammer",
      ash: "Lion's Claw",

      hits: [[[1140, 40]], [[1835, 45]]],
      hitFrames: [[86], [105]],
      stamina: [33, 44],
      rolls: [156, 157],
    },
  ]);

  ng1DummyCases([
    {
      name: "Sorcery of the Crozier on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-44-25, the Watchdog's Staff +10, one handed, four casts): 8 bullets, 152 with 1.5 stance each, 159-161, 167-168, 168-169, 178, 180, 184-185, 184-185 and 186-187 frames into the animation (a fourth cast's 2-8 later; only the first, as it was fired at 64, here before: fitted, HIT_TIME_FITS), 46 stamina at 64 and 15 FP. L2 mashed, it isn't used again at its L2 cancel (106): only from a press after its animation ends (129), 135 and 140 frames after the last (108 here before: CANCEL_FITS, data/in-game-tests.md). Rolled out 101-102 frames in (its roll cancel's 100 plus 2)",
      weapon: "Watchdog's Staff",
      ash: "Lion's Claw",

      hits: [Array(8).fill([152, 1.5])],
      hitFrames: [[162, 170, 170, 180, 182, 186, 186, 189]],
      stamina: [46],
      cycles: [131],
      rolls: [102],
    },
  ]);

  ng1DummyCases([
    {
      name: "Ancient Lightning Spear on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-45-06, the Bolt of Gransax +10, one handed). Uncharged, twice: its release (40001) 49 frames in (50 here), its bolt 1327 with 7.5 stance 52-53 frames into it (52), 42 stamina at 51 and 24 FP; recast 124 frames into the release (122); rolled out 98 into it (96). Charged, three times: 1824 with 7.5 at 150 (148 here), 56 stamina at 148 and 24 FP; recast 226 frames in (224 here); rolled out 201 into the recast (199)",
      weapon: "Bolt of Gransax",
      ash: { ash: "Ancient Lightning Spear", followUp: "Uncharged" },
      hits: [[[1327, 7.5]]],
      hitFrames: [[104]],
      stamina: [42],
      cycles: [174],
      rolls: [148],
      and: [
        {
          weapon: "Bolt of Gransax",
          ash: { ash: "Ancient Lightning Spear", followUp: "Charged" },
          hits: [[[1824, 7.5]]],
          hitFrames: [[150]],
          stamina: [56],
          cycles: [226],
          rolls: [201],
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Sacred Phalanx on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-45-50, the Cleanrot Spear +10, one handed, four casts): its thrust 964 with 10 stance 85-86 frames into the animation (82 here before: fitted, HIT_TIME_FITS), 39 stamina at 82 and 15 FP; its spears 1424 with 10 at 172 and 174 (88 before: fitted), in two of the casts (data/in-game-tests.md). L2 pressed 164 frames in, it wasn't used again at its L2 cancel (140) but from a press as its animation ended, 197 frames in (142 here before: CANCEL_FITS); rolled out 124 frames in (its roll cancel's 122 plus 2)",
      weapon: "Cleanrot Spear",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "the Crystal Spear's Impaling Thrust on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-46-58, +10, one handed, two casts): 1436 with 30 stance 50-51 frames into the animation (50 here), 45 stamina at 49-50; recast 106 frames in (106 here); rolled out 88 frames into the recast (86)",
      weapon: "Crystal Spear",
      ash: "Lion's Claw",

      hits: [[[1436, 30]]],
      hitFrames: [[52]],
      stamina: [45],
      cycles: [108],
      rolls: [88],
    },
  ]);

  ng1DummyCases([
    {
      name: "Spearcall Ritual on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-47-24, the Death Ritual Spear +10, one handed, three casts, L2 mashed): its spears 307 with 6 stance, 4, 4 and 3 a cast (one counted here before: ROW_REPEATS), 128-129, 140-143, 154-156 and 174-182 frames into the animation (74 here before: fitted, HIT_TIME_FITS), still landing after rolling out; 31 stamina at 72 and 20 FP; recast 125 frames in by the logger's count, 134 by wall clock (128 here); rolled out 110 frames into the recast (111)",
      weapon: "Death Ritual Spear",
      ash: "Lion's Claw",

      hits: [Array(4).fill([307, 6])],
      hitFrames: [[131, 143, 157, 180]],
      stamina: [31],
      cycles: [130],
      rolls: [113],
    },
  ]);

  const chargeForthHits = (charging: number, thrust: number, stance: number, count: number) => [
    [...Array(count).fill([charging, 2.5]), [thrust, stance]],
  ];
  const [chargeForthFirst, ...chargeForthRest] = (
    [
      ["Inquisitor's Girandole", 160, 1271, 48, 90],
      ["Rotten Crystal Spear", 142, 995, 43, 81],
      ["Torchpole", 134, 931, 45, 84],
    ] as const
  ).flatMap(([weapon, charging, thrust, tapped, charged]): Ng1DummySpec[] => [
    {
      weapon,
      ash: { ash: "Charge Forth", followUp: "Uncharged" },
      hits: chargeForthHits(charging, thrust, 7.5, 1),
      hitFrames: [[68, 92]],
      stamina: [tapped],
      cycles: [150],
      rolls: [142],
    },
    {
      weapon,
      ash: { ash: "Charge Forth", followUp: "Charged" },
      hits: chargeForthHits(charging, thrust, 10, 4),
      hitFrames: [[56, 68, 80, 92, 116]],
      stamina: [charged],
      rolls: [172],
      ...(weapon === "Inquisitor's Girandole" && {
        statuses: { [AttackPowerType.BLEED]: [[12, 12, 12, 12, 50]] },
      }),
      ...(weapon === "Rotten Crystal Spear" && {
        statuses: { [AttackPowerType.SCARLET_ROT]: [[13, 13, 13, 13, 55]] },
      }),
    },
  ]);
  ng1DummyCases([
    {
      name: "the spears' fixed Charge Forth on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (logs 2026-11-29 13-48-52, 13-49-25 and 13-50-05, the Inquisitor's Girandole and the Rotten Crystal Spear +10 and the Torchpole +25, one handed, five tapped and six charged casts), all as here: tapped, 40001 52-53 frames into 40000, its hit and thrust 15 and 39 frames into it (68 and 92 from the press); charged, its four hits and thrust 54, 66, 78, 90 and 114 frames in. The Girandole's 160 with 12 blood loss and 1271 with 50, the Rotten Crystal Spear's 142 with 13 scarlet rot and 995 with 55, the Torchpole's 134 and 931; 2.5 stance, then 7.5 tapped or 10 charged. Stamina 10 (9) a hit, then 38, 34 and 36 tapped, 50, 45 and 48 charged; 16 FP. Tapped, used again 96-98 frames into 40001 (96 here); rolled out 89 into it (88) and 170-171 into a charged cast (170)",
      ...chargeForthFirst,
      and: chargeForthRest,
    },
  ]);

  ng1DummyCases([
    {
      name: "Jori's Inquisition on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-51-38, the Barbed Staff-Spear +10, one handed): held to its end (four casts), its bullet 595 with 3 stance and 27 blood loss five times, 66-81, 98-112, 129-142, 159-174 and 188-205 frames into the animation (60, 90, ... here before: fitted, HIT_TIME_FITS), 22 stamina and 6 FP at 60, then 10 and 6 every 20 frames from 80 to 180 (82 stamina in all); rolled out 201 frames in (200 here). Tapped (three casts), it hits once at 63-66 for its 22 stamina (32 when L2 was held past 78), then plays 40001 79-85 frames in, which isn't calculated",
      weapon: "Barbed Staff-Spear",
      ash: "Lion's Claw",

      hits: [Array(5).fill([595, 3])],
      hitFrames: [[74, 105, 136, 166, 197]],
      stamina: [82],
      rolls: [202],
    },
  ]);

  ng1DummyCases([
    {
      name: "Bloodfiends' Bloodboon on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-53-13, the Bloodfiend's Sacred Spear +10, one handed, four chains, L2 mashed), by wall clock: its AoEs 189 with 3 stance and 71 blood loss, #1's twice, 114 and 140-142 frames into 40000, #2's twice, 54-55 and 81 into 40010, #3's five times, 81, 108, 133, 156 and 179 into 40020 (4, 4 and 8 here before, at 72, 96, ... into 40000 for each: fitted, NAME_REPEATS and HIT_TIME_FITS); 15 stamina and 20 FP at 72, 13 and 39-40 (15 for #3 here before; #2 and #3 are 40010 and 40020, ANIMATION_SEQUENCES); #2 164 frames into #1 (162 here), #3 104-107 into #2 (106); rolled out 116 into #2 and 138 into #3 (116 and 138)",
      weapon: "Bloodfiend's Sacred Spear",
      ash: "Lion's Claw",

      hits: [Array(2).fill([189, 3]), Array(2).fill([189, 3]), Array(5).fill([189, 3])],
      hitFrames: [
        [116, 143],
        [57, 83],
        [83, 110, 135, 158, 181],
      ],
      stamina: [15, 15, 25],
      cycles: [162, 106, 304],
      rolls: [164, 116, 138],
    },
  ]);

  ng1DummyCases([
    {
      name: "Bloodboon Ritual on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-55-12, Mohgwyn's Sacred Spear +10, one handed, five chains, L2 pressed again after each step): each step's AoE 657 with 10 stance, then 381 with 3, with 37, 47 and 56 blood loss; #1 ticks 3 times, 101-102, 119-121 and 136-140 frames into 40000 (a fourth time at 155-157 if not followed by #2), #2 3 times, 58-59, 77-78 and 95-97 into 40010, #3 8 times, 75, 94, 111-112, 130, 148, 166-167, 185-186 and 204-205 into 40020 (4, 4 and 8 here before, at 98, 98, 98, 116, ... into 40000 for each: fitted, ROW_REPEATS and HIT_TIME_FITS); 27 stamina at 97, 53-54 and 70; #2 147 frames into #1 (146 here), #3 105-106 into #2 (148 here before: ANIMATION_SEQUENCES, now 104), #1 again 288-289 into #3 (288); rolled out 149 into #1 (148) and 123 into #3 (122)",
      weapon: "Mohgwyn's Sacred Spear",
      ash: "Lion's Claw",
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
      hitProps: [
        [{ status: { [AttackPowerType.BLEED]: 37 } }, {}, {}],
        [{ status: { [AttackPowerType.BLEED]: 47 } }, {}, {}],
        [{ status: { [AttackPowerType.BLEED]: 56 } }, ...Array(7).fill({})],
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Great-Serpent Hunt on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-56-08, the Serpent-Hunter +10, one handed, four chains): #1 2697 with 49.5 stance 154-155 frames into its animation (152 here), 33 stamina at 151-152; #2 2853 with 33 at 88-89 (88), 44 stamina at 88; #2 167-168 frames into #1 (166 here), #1 again 196 into #2 (194); rolled out 204 into #1 and 173 into #2 (202 and 172)",
      weapon: "Serpent-Hunter",
      ash: "Lion's Claw",

      hits: [[[2697, 49.5]], [[2853, 33]]],
      hitFrames: [[154], [90]],
      stamina: [33, 44],
      cycles: [168, 196],
      rolls: [204, 174],
    },
  ]);

  ng1DummyCases([
    {
      name: "Siluria's Woe on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-57-04, Siluria's Tree +10, one handed). Tapped (three casts): 40001 46 frames into 40000, its thrust 343 with 5.5 stance and its blast 1886 with 19.25 42 and 50 frames into it (42 here, and 46 before: fitted, HIT_TIME_FITS), 44 stamina at 41; rolled out 95 frames into it (94). Charged (two casts): 512 with 11 and 2571 with 22 128-129 and 133-134 frames in (128 and 132 here), 44 stamina at 127-128; charged again 201 frames in (202), rolled out 190 frames into that (188)",
      weapon: "Siluria's Tree",
      ash: { ash: "Siluria's Woe", followUp: "Uncharged" },
      hits: [
        [
          [343, 5.5],
          [1886, 19.25],
        ],
      ],
      hitFrames: [[90, 98]],
      stamina: [44],
      rolls: [142],
      and: [
        {
          weapon: "Siluria's Tree",
          ash: { ash: "Siluria's Woe", followUp: "Charged" },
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
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Messmer's Assault on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-57-59, the Spear of the Impaler +10, one handed, five #1s, three #2s, two #3s): #1 369 with 2.75 stance and its flame 1115 with 7 89 and 90-91 frames into 40000 (88 and 90 here), 8 and 13 stamina at 36 and 88, 15 FP; #2 548 with 5.5, 557 and 574 with 2.75 37, 52-53 and 72-73 into 40010 (36, 52 and 70), 7 stamina each at 36, 52 and 70, 9 FP; #3 539 with 5.5 69 into 40020 (62 here before: fitted, HIT_TIME_FITS), then its fire and spears together, 1912 with 11, at 125 (722 and 1190 with 5.5 each at 124 here), 16 stamina at 62, 9 FP. #2 122 frames into #1 (120 here), #3 80 into #2 (78), #1 again 275 into #3 by wall clock (274); rolled out 136 into #1 and 224 into #3 (134 and 226)",
      weapon: "Spear of the Impaler",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Frenzyflame Thrust on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 13-59-14, Vyke's War Spear +10, one handed, two casts): point blank, its thrust 618 with 8.25 stance 100-101 frames into the animation (100 here); in the second cast its explosion 1100 with 20 hit too, at 109 (104 here before: fitted, HIT_TIME_FITS; data/in-game-tests.md); then its flames 206 with 1 five times, 112-116 frames in (fitted) and every 22-26; 40 stamina at 99-100; recast 199 frames in (202 here). Log 2026-11-30 21-03-06 and 21-10-54: in 20 point blank casts the thrust 618 every time and the explosion 1100 too in 5, 5-8 frames after it; from a distance the explosion alone, as here. Which hits is positioning; stamina, damage and flames as before",
      weapon: "Vyke's War Spear",
      ash: "Lion's Claw",

      hits: [
        [
          [1100, 20],
          [206, 1],
        ],
      ],
      hitFrames: [[111, 116]],
      stamina: [40],
      cycles: [204],
    },
  ]);

  ng1DummyCases([
    {
      name: "the Dragon Halberd's Spinning Slash on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-00-44, +10, one handed, four #1s and two #2s): #1 838 with 11.5 stance 57-58 frames after the press (56 here), 21 stamina at 54 and 17 FP; #2 462 with 3.75, 881 with 11.5 and its bolt 317 with 5 25-26, 63-64 and 67-68 frames after the press (26, 64 and 68), 10 and 26 stamina at 24 and 62, 11 FP; #2 82 frames into #1 (80 here), #1 again 130 into #2 (128); rolled out 98 into #1 and 126 into #2 (96 and 124). Its frost a hit was 44, 34 and 47, not 45, 35 and 49 as here (and as tested before at NG): data/in-game-tests.md",
      weapon: "Dragon Halberd",
      ash: "Lion's Claw",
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
      statuses: { [AttackPowerType.FROST]: [[45], [35, 49, undefined]] },
    },
  ]);

  ng1DummyCases([
    {
      name: "Loretta's Slash on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-01-38, Loretta's War Sickle +10, one handed, two casts, L2 mashed): its slashes 589 with 12.5 stance and 1512 with 10, 42-43 and 96-97 frames into the animation (42 and 96 here), 16 and 22 stamina and 14 FP each at 42 and 96; recast 162-163 frames in (162 here), rolled out 151-152 into the recast (152). The first slash is a point below the game's (588 here): known-issues.md's off by one, a hit that mixes damage types",
      weapon: "Loretta's War Sickle",
      ash: "Loretta's Slash",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Romina's Purification on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-02-01, the Poleblade of the Bud +10, one handed, two casts, L2 mashed): its slashes 817 with 8.5 stance and 55 scarlet rot and 756 with 11 and 55, 111 (117 in the recast) and 182 frames into the animation (110 and 180 here; the recast's second missed); its butterflies 97 with 2 and 21 three times, 208, 212-214 and 219-220 frames in, then four times, 203, 210, 216 and 222 (three, at 172, 178 and 184 as they're fired here before: fitted, HIT_TIME_FITS); 11 stamina at 110, then at each butterfly's window and the second slash's, 66 in all, 24 FP; recast 229 frames in by the logger's count, 231 by wall clock (232 here), rolled out 230 into the recast (230)",
      weapon: "Poleblade of the Bud",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "the Spirit Glaive's Rancor Slash on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-02-39, the Spirit Glaive +10, one handed, five #1s and three #2s): #1's slashes 518 with 7.5 stance and 45 frost 60-61 and 84-85 frames into 40000 (58 and 82 here), its spirits 196 with 1 62-63 and 93-99 (62, and 79 as the Spirit Sword's here before: fitted for the Glaive, HIT_TIME_FITS), the second missing once; 23 and 19 stamina at 58 and 82. #2's slash 703 with 8.5 and 80 frost 37 frames into 40010 (36), its spirits 75-78, then 86, only 1 or 2 of its 3 hitting (67-74 before, fitted; data/in-game-tests.md), 33 stamina at 36. #2 104 frames into #1 (104 here), #1 again 97 into #2 (98); rolled out 122 into #1 and 86 into #2 (122 and 86). Once frostbitten, the dummy took 1.2 times as much (622, 844 and 235)",
      weapon: "Spirit Glaive",
      ash: "Lion's Claw",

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
    },
  ]);

  const ringOfLightCast = [
    [340, 2.75],
    [1102, 3],
  ];
  ng1DummyCases([
    {
      name: "Miquella's Ring of Light on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-03-45, the Halo Scythe +10, one handed, six casts, L2 pressed again after each): its recasts are 40010 and 40020, then 40010 again (one cast before: ANIMATION_SEQUENCES), 80, 54 and 64 frames into the one before (80, 54 and 64 here); each cast's swing 340 with 2.75 stance and 55 blood loss 72 frames into 40000 (fitted), 40-41 into 40010 and 54 into 40020 (40 and 52 here), and its ring 1102 with 3 during the next cast, 118, 92 and 104 frames in (72, as made, before: fitted, HIT_TIME_FITS); 20 stamina at 72, 44 and 56-57; rolled out 86 frames into 40010 (86)",
      weapon: "Halo Scythe",
      ash: "Lion's Claw",
      hits: [ringOfLightCast, ringOfLightCast, ringOfLightCast],
      hitFrames: [
        [74, 120],
        [42, 94],
        [54, 106],
      ],
      stamina: [20, 20, 20],
      cycles: [80, 54, 64],
      rolls: [116, 86, 98],
    },
  ]);

  ng1DummyCases([
    {
      name: "Dynastic Sickleplay on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-04-33, the Obsidian Lamina +10, one handed, ten steps and R2s, three of them on to #2): its step (40080-40083) 18 stamina as it starts, #1's R2 (40010) 44 frames into it, its swing 1378 with 33 stance and 79 blood loss 31-33 frames into 40010, 76-77 after the L2 (76 here), 26 stamina at 30; #2 (40020) 54 frames into 40010, 99-100 after the L2 (98 here), its hits 638 with 10, 655 with 2.5 and 700 with 10, each with 79, 39, 63 and 117 frames into 40020 (38, 62 and 116), 10, 10 and 17 stamina at 38, 62 and 116. Rolled out 68 frames into 40010, 112 after the L2 (112), and 178 into 40020 (178)",
      weapon: "Obsidian Lamina",
      ash: "Dynastic Sickleplay (R2 follow-up)",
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
  ]);

  ng1DummyCases([
    {
      name: "Angel's Wings on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-06-17, the Winged Scythe +10, one handed, two casts): 649 with 10 stance and 1442 with 19.5, each with 55 blood loss, 43 and 95-97 frames into the animation (42 and 96 here), 18 and 21 stamina at 42 and 95, 17 FP; recast 161 frames in (162 here), rolled out 152 into the recast (152)",
      weapon: "Winged Scythe",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Flame Dance on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-07-14, the Giant's Red Braid +10, one handed, six casts): 499 with 4 stance four times, then 710 with 4, 76-78, 113-115, 146-148, 177-179 and 208-209 frames into the animation (76, 114, 144, 174 and 208 here before: the third and fourth fitted, HIT_TIME_FITS), 20, 10, 10, 10 and 20 stamina at each window, 25 FP; recast 289 frames in (290 here), rolled out 104, 197 and 276 frames in (104, 198 and 275)",
      weapon: "Giant's Red Braid",
      ash: "Lion's Claw",

      hits: [[...Array(4).fill([499, 4]), [710, 4]]],
      hitFrames: [[78, 116, 149, 180, 210]],
      stamina: [70],
      cycles: [290],
      rolls: [275],
    },
  ]);

  ng1DummyCases([
    {
      name: "Sea of Magma on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-08-13, the Magma Whip Candlestick +10, one handed, 13 casts). Tapped, its start (40000) goes on to its final lash (40004) 60-61 frames in (here before, the final had no time: ANIMATION_SEQUENCES); its first lash 508 with 0 stance 43-45 frames in (43 here), 15 stamina at 43; the final 808 with 8 41-43 into 40004 (42), 101-103 into 40000, 20 stamina at 41-42 (15 here before); the lava 378 with 0, 45-50 and 103-111 frames in, then the final's 124-135 and, when not rolled out of, 190-195 (27, 27, 87 and 147 here before: fitted, HIT_TIME_FITS). Recast 108 frames into 40004 (106 here, 166 into 40000), rolled out 96-97 into it (96). With L2 mashed through 40000, it goes on to its second lash (508 with 8, 98 frames in, 15 stamina at 97, shown but not counted), the final 111-121 frames in",
      weapon: "Magma Whip Candlestick",
      ash: "Lion's Claw",
      hits: [[[508, 0], [508, 8], [808, 8], ...Array(4).fill([378, 0])]],
      // (but the second lash's, untimed)
      hitFrames: [[45, 45, 104, 50, 110, 133, 195]],
      stamina: [35],
      cycles: [168],
      rolls: [158],
    },
  ]);

  ng1DummyCases([
    {
      name: "Painful Strike on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-09-43, the Tooth Whip +10, one handed, two casts): 368 with 2.8 stance and 33 poison twice, then 803 with 8 and 66, 21-22, 43 and 46, and 69-70 frames into the animation (20, 40 here before: the second fitted, HIT_TIME_FITS, and 68), 10, 10 and 26 stamina at 20, 40 and 68, 16 FP; rolled out 111 frames in (110 here)",
      weapon: "Tooth Whip",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "the Cipher Pata's Unblockable Blade on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-10-54, the Cipher Pata +10, one handed, two casts): 1833 with 30 stance 57 frames into the animation (56 here), 35 stamina at 56; recast 112 frames in (112 here), rolled out 98 into the recast (98)",
      weapon: "Cipher Pata",
      ash: "Lion's Claw",

      hits: [[[1833, 30]]],
      hitFrames: [[58]],
      stamina: [35],
      cycles: [112],
      rolls: [98],
    },
  ]);

  ng1DummyCases([
    {
      name: "Bear Witness! on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-12-01, the Grafted Dragon +10, one handed, two casts): its fire 104 with 2.5 stance 96 frames into the animation, in the first cast only (74 here before: fitted, HIT_TIME_FITS; a second 104 at 279), its explosion 1357 with 7.5 135 in both (130 here before: fitted), 44 stamina at 130; recast 178 frames in (179 here), rolled out 165 into the recast (165)",
      weapon: "Grafted Dragon",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Poison Spear-Hand Strike on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-13-02, the Poisoned Hand +10, one handed, three casts): 714 with 15 stance 55 frames into the animation (54 here), its deadly poison's first tick (370: 0.14% of the dummy's 254846 HP plus 14) on the same frame, then one every 60 frames; 38 stamina at 54; recast 104 frames in (104 here), rolled out 100 into the recast and the next cast (100). The later casts, on the poisoned dummy, did 768: the Poisoned Hand's own ×1.075 after poison nearby (its weapon effect)",
      weapon: "Poisoned Hand",
      ash: "Lion's Claw",
      hits: [[[714, 15]]],
      hitFrames: [[56]],
      stamina: [38],
      cycles: [104],
      rolls: [100],
      and: [
        {
          weapon: "Poisoned Hand",
          ash: "Lion's Claw",
          buffs: ["Poisoned Hand"],
          floorDamage: true,
          hits: [[[768, 15]]],
        },
      ],
    },
  ]);

  it("has the Poisoned Hand's deadly poison tick of 370 and its one weapon effect", () => {
    expect(Math.floor(254846 * 0.0014 + 14)).toBe(370);
    const poisonedHand = (gameBuffs() as Buff[]).filter(
      (buff) => buff.kind === "weaponEffect" && buff.name === "Poisoned Hand",
    );
    expect(poisonedHand).toHaveLength(1);
  });

  ng1DummyCases([
    {
      name: "Madding Spear-Hand Strike on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-13-56, the Madding Hand +10, one handed, two casts): 818 with 15 stance 55 frames into the animation (54 here), 38 stamina at 54; recast 104 frames in (104 here), rolled out 100 into the recast (100)",
      weapon: "Madding Hand",
      ash: "Lion's Claw",

      hits: [[[818, 15]]],
      hitFrames: [[56]],
      stamina: [38],
      cycles: [104],
      rolls: [100],
    },
  ]);

  ng1DummyCases([
    {
      name: "Sleep Evermore on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-14-33, Thiollier's Hidden Needle +10, one handed, five casts): 844 with 15 stance and 42 then 55 sleep 46-47 frames into the animation (45 here), 37 stamina at 45; recast 113 frames in (113 here), rolled out 91 into the last (91). The fifth put the dummy to sleep, and its sleeping bonus, 16864 (6.5% of the dummy's 254846 HP plus 300), landed a frame after its hit",
      weapon: "Thiollier's Hidden Needle",
      ash: "Lion's Claw",
      hits: [[[844, 15]]],
      hitFrames: [[47]],
      stamina: [37],
      cycles: [113],
      rolls: [91],
      and: [
        {
          weapon: "Thiollier's Hidden Needle",
          ash: { ash: "Sleep Evermore", followUp: "Sleeping target" },
          finalValue: 844 + 16864,
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Storm Kick on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-15-01, the Veteran's Prosthesis +10, one handed, eleven kicks, four on to the R2): the kick 1256 with 10 stance 44-45 frames into 40000 (44 here), 18 stamina at 44; the R2 (40010) 54 frames into 40000 (54 here), its kick 1875 with 25 84-85 into it (84), 30 stamina at 28 (28); rolled out 89-90 frames into 40000 (90) and 137-138 into 40010 (138). Recast without the R2, 40000 again 94-96 frames in, every other kick did 718 with 5 instead, its wind ([2], window 48-50, 48-49 frames in), not its kick. Log 2026-11-30 21-05-16 (two handed, four L2-R2 rounds): the kick 1256 every time, ~43-44 frames into 40000 by wall clock; the R2 ~56-63 into it (R2 pressed late), its kick 1875 at ~83-85 into 40010; 40000 again ~155-157 into 40010 (156 here). Log 2026-11-30 21-10-19 (12 recasts of 40000 alone): the kick 9 times, the wind 3; the misses are positioning (you, 2026-11-30), so the kick is counted",
      weapon: "Veteran's Prosthesis",
      ash: "Lion's Claw",

      hits: [[[1256, 10]], [[1875, 25]]],
      hitFrames: [[46], [86]],
      stamina: [18, 30],
      cycles: [54, 156],
      rolls: [90, 138],
    },
  ]);

  ng1DummyCases([
    {
      name: "the Claws of Night's Scattershot Throw on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-16-16, the Claws of Night +10, one handed, five throws): its recast is 40010, then 40000 again (one throw counted before: now a chain, ANIMATION_SEQUENCES), 67-68 frames into 40000 (68 here) and 76 into 40010 (76); its 4 claws 370 with 2.8 stance and 31 blood loss each, 48-49 frames into 40000 (48 here) and 52-53 into 40010 (52), 32 stamina at each; rolled out 68 frames into 40000 and 76 into 40010 (68 and 76)",
      weapon: "Claws of Night",
      ash: "Lion's Claw",

      hits: Array(2).fill(Array(4).fill([370, 2.8])),
      hitFrames: [Array(4).fill(50), Array(4).fill(54)],
      stamina: [32, 32],
      cycles: [68, 76],
      rolls: [68, 76],
    },
  ]);

  ng1DummyCases([
    {
      name: "Red Bear Hunt on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-16-59, the Red Bear's Claw +10, one handed, five #1s, three #2s and two #3s, L2 mashed): #1's swipe 796 with 8 stance 46-47 frames into 40000, its bullet 236 with 1.2 twice, 57 and 69-70 (44, 48 and 60 here before: fitted, HIT_TIME_FITS), 23 stamina at 44; #2 (40010) 61-62 frames in (62 here), its swipe 734 with 8 26-27 frames in, its bullet 236 twice, 35 and 47 (22, 28 and 40 before: fitted), 23 stamina at 21; #3 (40020) 38-39 frames in (40), its swipes 441 with 4.6 twice 34 frames in (32), its bullet 199 with 1.2 twice, 41-43 and 53-57 (36 and 48 before: fitted), 29 stamina at 31; #1 again ~70 frames into #3 by wall clock (70; 66 by the logger's count). Rolled out 72 frames into #1, 61 into #2, ~70 into #3 (72, 62 and 70). Blood loss 45 for #1 alone (90 chained from #3), 90 for #2, 135 for #3",
      weapon: "Red Bear's Claw",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Deadly Poison Spray on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-17-55, the Deadly Poison Perfume Bottle +10, one handed, one cast): 30 stamina 40 frames into the animation (40 here), its cloud's 130 deadly poison 41 and 60 frames in (38 here before: fitted), then the dummy's deadly poison, 370 (0.14% of its 254846 HP plus 14) every 60 frames",
      weapon: "Deadly Poison Perfume Bottle",
      ash: "Lion's Claw",
      hitFrames: [[43]],
      stamina: [30],
      floorStatus: true,
      statuses: { [AttackPowerType.POISON]: [[130]] },
    },
  ]);

  ng1DummyCases([
    {
      name: "Firebreather on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-19-35, the Steel-Wire Torch +25, one handed, three casts): its flame 575 with 0 stance 61 frames into the animation, then again 140 (once, at 58, here before: ROW_REPEATS and HIT_TIME_FITS; 69 and 148 in one cast), 9 stamina at 58; rolled out 123 frames in, before the second (120 here before), then 142, just after it (142 now: CANCEL_FITS), and 182, at its next roll window",
      weapon: "Steel-Wire Torch",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Viper Bite on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-30-19, the Coil Shield +10, one handed, two casts): 740 with 11 stance 71 frames into the animation (70 here), 9 stamina at 70, the dummy already poisoned (185 a tick); recast 148 frames in (148 here), rolled out 128 into the recast (128)",
      weapon: "Coil Shield",
      ash: "Lion's Claw",

      hits: [[[740, 11]]],
      hitFrames: [[72]],
      stamina: [9],
      cycles: [148],
      rolls: [128],
    },
  ]);

  ng1DummyCases([
    {
      name: "Roaring Bash on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-32-36, the Golden Lion Shield +10, one handed, four casts): 538 with 6.88 stance 52-53 frames into the animation (51 here), 45 stamina at 51-52; recast 115 frames in (116 here), rolled out 95-96 frames in (96)",
      weapon: "Golden Lion Shield",
      ash: "Lion's Claw",
      hits: [[[538, 6.875]]],
      hitFrames: [[53]],
      stamina: [45],
      cycles: [116],
      rolls: [96],
    },
  ]);

  ng1DummyCases([
    {
      name: "Flame Spit on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-33-12, the One-Eyed Shield +10, two handed, two casts): 1593 with 22.8 stance and 109 stamina. The first raised the shield (40000), went on to 40003 109 frames in, with L2 pressed again, and spat (40004) 7 frames later, its hit 124 frames into 40000; the second, 40030, spat (40034) 109 frames in, its hit 119 in (120 here, 112 and 8), 162 frames into the first's spit (164 here: 278 from the press)",
      weapon: "One-Eyed Shield",
      ash: "Lion's Claw",
      twoHanding: true,
      hits: [[[1593, 22.8]]],
      stamina: [109],
      hitFrames: [[122]],
      cycles: [278],
    },
  ]);

  ng1DummyCases([
    {
      name: "Revenge of the Night on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-34-00, the Shield of Night +10, one handed, two casts): 358 with 3 stance 57-58 frames into the animation (56 here), 7 stamina at 56; recast 90 frames in (90 here), rolled out 80 into the recast (80)",
      weapon: "Shield of Night",
      ash: "Lion's Claw",

      hits: [[[358, 3]]],
      hitFrames: [[58]],
      stamina: [7],
      cycles: [90],
      rolls: [80],
    },
  ]);

  ng1DummyCases([
    {
      name: "Discus Hurl on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-34-48, the Smithscript Shield +25, one handed, six casts, L2 mashed): its release 302 with 5 stance 41 frames into the animation (40 here), though not in the first two casts, and its strike 727 with 5 77-80 frames in, during the next cast (40 here before: fitted, HIT_TIME_FITS), 10 stamina at 40; recast 72 frames in (72 here), rolled out 60 into the recast (60)",
      weapon: "Smithscript Shield",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Moore's Charge on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-35-53, the Verdigris Greatshield +10, one handed, three casts, two held): only stance damage, 4.5 70-71, 84-85, 98-99 and 112-113 frames into the animation (70, 84, 98 and 112 here), 7.5 at 148-149 and its shockwave's 4.5 at 150-151 (148 and 150), 6 stamina at each 4.5 and 34 at the 7.5 (58 in all), 16 FP; recast 198 frames in (198 here), rolled out 201-202 into the last (202). Tapped (L2 held 7), its release (40001) starts 79 frames in, as its charging window opens (78.3), after one 4.5: 7.5 and 4.5 24 and 29 frames into it, 34 stamina at 24, a version not offered (the sheet's \"Early Release\": data/in-game-tests.md)",
      weapon: "Verdigris Greatshield",
      ash: "Lion's Claw",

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
    },
  ]);

  ng1DummyCases([
    {
      name: "Tongues of Fire on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-29 14-37-06, the Visage Shield +10, two handed, L2 held 339 and 158 frames): its breath (40003) 553 with 13 stance 88 frames after the press (87 here), then every 60-61 frames while held (60.75), 16 stamina and 5 FP each. Tapped, the shield goes on to its end (40004) 85 frames in without breathing. Rolled out 2-5 frames after a breath's start, the breath hit 11 frames in instead of 1-4, from further away",
      weapon: "Visage Shield",
      ash: "Lion's Claw",
      twoHanding: true,
      hits: [[[553, 13]]],
      hitFrames: [[0]],
      stamina: [16],
    },
  ]);

  ng1DummyCases([
    {
      name: "the Beastman's Jar-Shield's Shield Bash, Shield Crash and Shield Strike on the NG+1 dummy",
      note: "Retested on the NG+1 dummy, a Beastman's Jar-Shield +25, one handed. Shield Bash (log 2026-11-29 14-44-27, two casts): 311 with 6.88 stance 52 frames into the animation (51 here), 33 stamina at 51; recast 115 frames in (116 here), rolled out 95 into the recast (96)",
      weapon: "Beastman's Jar-Shield",
      ash: "Shield Bash",
      hits: [[[311, 6.875]]],
      hitFrames: [[53]],
      stamina: [33],
      cycles: [116],
      rolls: [96],
      and: [
        {
          // Shield Crash (log 14-45-14, six casts), fully charged (L2 held 164): 110 with 4.12 stance 64, 78,
          // 91 and 106 frames in (64, 78, 92 and 106 here) and 251 with 6.88 at 142 (142), 4 stamina at each
          // 110 and 26 at the 251 (42), 12 FP; rolled out 195 frames in (196). Released sooner (held 7-105),
          // its release (40001) starts at the next charging window, 72, 86 or 106 frames in, after one, two
          // or three 110s: its 251 25 frames into it, 26 stamina at 24, and it goes on to another cast 73
          // frames in (L2 cancel 72), rolled out 78. Not offered (the sheet's "Early Release")
          weapon: "Beastman's Jar-Shield",
          ash: { ash: "Shield Crash", followUp: "Fully charged" },
          hits: [
            [
              [110, 4.125],
              [110, 4.125],
              [110, 4.125],
              [110, 4.125],
              [251, 6.875],
            ],
          ],
          hitFrames: [[66, 80, 94, 108, 144]],
          stamina: [42],
          cycles: [192],
          rolls: [196],
        },
        {
          // Shield Strike (log 14-47-50), two handed, L2 mashed, two chains: 202, 205, 208 and 223 with 7.15
          // stance (14.3 for #4), 10 stamina each, 32-33, 31, 32 and 35 frames into each step (33, 30, 32
          // and 34 here: #1 and #3 land 2.7 and 4 frames after their windows open, HIT_DELAYS in
          // check_animations.py); each step 54 frames after the last, and #1 again 90 after #4, at their L2
          // cancels (54, 54, 54 and 90 here: pressedWithL2); rolled out 53 frames into #1 and 86 into #4
          // (52 and 86). One handed, with the shield in the right hand, it punched with the empty left hand
          // instead (42035000-42035020: 5 damage, 1 stance and 8 stamina each)
          weapon: "Beastman's Jar-Shield",
          ash: "Shield Strike",
          twoHanding: true,
          hits: [[[202, 7.15]], [[205, 7.15]], [[208, 7.15]], [[223, 14.3]]],
          hitFrames: [[35], [32], [34], [36]],
          stamina: [10, 10, 10, 10],
          cycles: [54, 54, 54, 90],
          rolls: [52, 50, 52, 86],
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "the powerstance L1 chain of Erdsteel Dagger with Fire Knight's Shortsword",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-52-01 to 14-57-46), +25 (+10 somber), 99 in every stat, L1 mashed. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. An Erdsteel Dagger with a Fire Knight's Shortsword (14-52-01, three chains): 248, 248 and 234, 298 and 318, 327 and 306, 310, 264 and 249, with 1.8 stance (1.2, 3 and 3 for #4), 21, 31, 43-44; 19, 24-25; 20, 32-33; 22, 38, 43 frames in; 6 stamina at each hit of #1 and #4, 8 at each of #2 and #3; each step 50, 31, 37 and 73 frames after the last",
      weapon: "Erdsteel Dagger",
      offhand: { weapon: "Fire Knight's Shortsword" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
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
    },
    {
      name: "the powerstance L1 chain of Lordsworn's Straight Sword with Crystal Sword",
      note: "A Lordsworn's Straight Sword with a Crystal Sword (14-53-04, twice): 407 and 522, 419 and 537, 559 and 669, and #4's two hits as one, 1064 with 12 stance (464 and 600 with 6 each here), 3 stance each otherwise; 29 and 30-31, 27 and 28, 23 and 34-35, 39 frames in; 12 stamina a hit; each step 38, 38, 46 and 88 frames after the last. The Crystal Sword's 522 is 521 here: the known off by one with mixed damage types",
      weapon: "Lordsworn's Straight Sword",
      offhand: { weapon: "Crystal Sword" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      hits: [
        [
          [407, null],
          [521, null],
        ],
        [
          [419, null],
          [537, null],
        ],
        [
          [559, null],
          [669, null],
        ],
        [
          [464, null],
          [600, null],
        ],
      ],
      floorDamage: true,
      hitFrames: [
        [31, 32],
        [28, 28],
        [24, 36],
        [40, 40],
      ],
      stamina: [24, 24, 24, 24],
      cycles: [38, 38, 46, 88],
    },
    {
      name: "the powerstance L1 chain of Quality Milady with Idus Sword",
      note: "A Quality Milady with an Idus Sword (14-54-20): 546 and 679, #2's two as one, 968 with 6.6 stance (536 and 432 here), 324, 403 and 380, then 140, 182 and #4's last two as one, 549 with 6.6 (303 and 246), 3.3 stance a hit (2.2 for #3); 29 and 46, 29, 22, 41 and 46, 29, 36 and 61 frames in; each step 58, 44, 54 and 92 frames after the last. Stamina 12 and 11, 23, 12 and 12, 12, 11 and 23: #3 and #4 cost 24 and 46 (23 and 45 here: data/in-game-tests.md)",
      weapon: "Quality Milady",
      offhand: { weapon: "Idus Sword" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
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
    },
    {
      name: "the powerstance L1 chain of Lordsworn's Greatsword with Gargoyle's Greatsword",
      note: "A Lordsworn's Greatsword with a Gargoyle's Greatsword (14-54-53, two chains, the second cut short): 529 and 540, 554 and 544, 569 and 558, with 6.11 stance (6.6 for #3); 39-40 and 41, 43-44 and 46, 55 and 55 frames in; 15 stamina a hit; each step 53, 62 and 120 frames after the last",
      weapon: "Lordsworn's Greatsword",
      offhand: { weapon: "Gargoyle's Greatsword" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
      hits: [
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
      ],
      hitFrames: [
        [42, 42],
        [44, 46],
        [57, 56],
      ],
      stamina: [30, 30, 30],
      cycles: [54, 62, 120],
    },
    {
      name: "the powerstance L1 chain of Heavy Greatsword with Moonrithyll's Knight Sword",
      note: "A Heavy Greatsword with Moonrithyll's Knight Sword +10 (14-56-34, five #1s): 787 and 672, #2's two as one, 1499 with 17.28 stance (809 and 690 here), 831 and 707, 8.64 stance a hit; 41-42 and 49-50, 52, 64 and 67 frames in; 20 and 22 stamina, 42 for #2; each step 83, 79 and 143 frames after the last; rolled out 96 frames into #1 (98)",
      weapon: "Heavy Greatsword",
      offhand: { weapon: "Moonrithyll's Knight Sword" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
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
    },
    {
      name: "the powerstance L1 chain of Rapier with Noble's Estoc",
      note: "A Rapier with a Noble's Estoc (14-57-21): 494 and 470, 439, 451 and 489, 375 and 495, 527 with 4.8 stance and #4's last two as one, 1095 with 7.2 (534 and 561 here), 2.4 stance otherwise; 29 and 42-43, 21, 35 and 59, 31 and 46, 23 and 69 frames in; 5 stamina a hit; each step 52, 68 and 96 frames after the last (#4 after #3 56, pressed late)",
      weapon: "Rapier",
      offhand: { weapon: "Noble's Estoc" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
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
    },
    {
      name: "the powerstance L1 chain of Flame Art Godskin Stitcher with Sword Lance",
      note: "A Flame Art Godskin Stitcher with a Sword Lance (14-57-46, two chains): 663 and 641, 550 and 680, and #3's two as one, 1357 with 13.2 stance (668 and 689 here), 3.3 otherwise; 28-29 and 48-49, 31 and 49, 45 frames in; 12 stamina a hit; each step 62, 60 and 88 frames after the last",
      weapon: "Flame Art Godskin Stitcher",
      offhand: { weapon: "Sword Lance" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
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
    },
    {
      name: "the powerstance L1 chain of Quality Falchion with Flowing Curved Sword",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches A Quality Falchion with a Flowing Curved Sword (14-58-13, twice): 449 and 539, 554 and 461, 568 and 474, and #4's two as one, 1125 with 12 stance (613 and 512 here), 3 stance otherwise; 29-30 and 34, 24-25 and 29-30, 28 and 35, 30 frames in; 12 stamina a hit; each step 42, 36, 46 and 76 frames after the last",
      weapon: "Quality Falchion",
      offhand: { weapon: "Flowing Curved Sword" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance jumping L1 of Quality Falchion with Flowing Curved Sword",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches Then its powerstance jumping L1 (a28 34570), L1 pressed 33 frames into the jump: 252 and 209 with 3.5 stance, 531 and 636 with 4, 19, 23, 32 and 36 frames after the press (14, 16, 28 and 28 into the animation: it starts later the later the press), 10 stamina for the jump and 5 a hit",
      weapon: "Quality Falchion",
      offhand: { weapon: "Flowing Curved Sword" },
      ash: { attack: "Powerstance Jumping L1", chainWeight: 0.5, offhandRows: true },
      hits: [
        [
          [252, 3.5],
          [209, 3.5],
          [636, 4],
          [531, 4],
        ],
      ],
      stamina: [30],
    },
    {
      name: "the powerstance L1 chain of Hefty Scimitar with Onyx Lord's Greatsword",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches A Hefty Scimitar with Onyx Lord's Greatsword +10 (14-58-43, #1 twice): 699 and 608, 625 and 718, 641 and 737, 6.11 stance a hit; 37-38 and 39-40, 44 and 45, 54 and 55 frames in; 15 stamina a hit; each step 53, 62 and 120 frames after the last. The last L1 (pressed 21 frames into #1) went on 89 frames into #1, at its right hand attack cancel (87.7), to its one handed R1 #1 (40030000: 674 with 10.18 stance, 34 frames in, 15 stamina, as calculated)",
      weapon: "Hefty Scimitar",
      offhand: { weapon: "Onyx Lord's Greatsword" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Backhand Blade with Smithscript Cirque",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches A Backhand Blade with a Smithscript Cirque (14-59-24, #1 and #2 twice): 488 and 490, 497 and 495, 504 and 502, 717 with 6 stance, 509 and 510, 517 and 516 with 6, 3 stance otherwise; 22-23 and 37, 26 and 36-37, 30 and 40, 33, 27 and 50, 32 and 35 frames in; 8 and 9 stamina a step's hits (17 for #4's one); each step 44, 44, 50, 42, 55 and 71 frames after the last. #2's second and #5's second hit did slash (495 and 510; 585 and 603 with the sheet's pierce): the Backhand Blade's own #2 right hand hit is slash, and the Cirque's rows' \"weapon's second type\" (252) is its slash",
      weapon: "Backhand Blade",
      offhand: { weapon: "Smithscript Cirque" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Nagakiba with Moonveil",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches A Nagakiba with Moonveil +10 (15-00-03, #1 twice): 555 and 566, 495 and 630, 555 and 668, 711 and 637 with 5 stance, 2 and 4 stance otherwise, with 32 and 29 blood loss; 31 and 48-49, 27 and 44, 34 and 50, 50 and 51 frames in; 12 and 13 stamina a step's hits (25 for #4's); each step 54, 51, 55 and 101 frames after the last",
      weapon: "Nagakiba",
      offhand: { weapon: "Moonveil" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Reed Great Katana with Rakshasa's Great Katana",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches A Reed Great Katana with Rakshasa's Great Katana +10 (15-00-29, twice): 599 and 763, 783 and 727, and #3's two as one, 1434 with 13.2 stance (631 and 803 here), 6.11 otherwise, 35 blood loss a hit (a 38326 hemorrhage after #2 once); 45 and 69, 40-41 and 69-71, 66 frames in; 15 stamina a hit; each step 84, 77 and 118 frames after the last. #2's first hit (the left hand's, judge 815) did slash and its second (810) pierce, as their game rows give (783 and 727; 925 and 615 with the sheet's, the other way around)",
      weapon: "Reed Great Katana",
      offhand: { weapon: "Rakshasa's Great Katana" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Twinned Knight Swords with Euporia",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches Twinned Knight Swords with Euporia +0 (15-00-57, twice): 97 and 463, 475 and 103, 514 and 120 (226 the second time, with Luster Tier 1: \"matches Euporia's luster tiers\"), 3 stance a hit (6 for #3); 29-30 and 43, 35 and 46, 34-35 and 46-47 frames in; 14 stamina a hit; each step 48, 54 and 88 frames after the last",
      weapon: "Twinned Knight Swords",
      offhand: { weapon: "Euporia", upgrade: 0 },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    {
      name: "the powerstance L1 chain of Battle Axe with Celebrant's Cleaver",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches A Battle Axe with a Celebrant's Cleaver (15-01-23, #1 and #2 twice): 489 and 504, 511 and 496, 525 and 510, 378, 544 and 560 with 2, 5 and 5 stance, 3 otherwise; 34-35 and 56, 35 and 57-58, 36 and 39, 34, 70 and 72 frames in; 9 stamina a hit (6 for #4's first); each step 67, 69, 51 and 107 frames after the last",
      weapon: "Battle Axe",
      offhand: { weapon: "Celebrant's Cleaver" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Longhaft Axe with Executioner's Greataxe",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches A Longhaft Axe with an Executioner's Greataxe (15-01-48, twice): 590 and 634, 651 and 606, 668 and 622, 6.11 stance a hit (6.6 for #3); 34 and 40, 39 and 44-45, 54 and 55 frames in; 16 and 17 stamina a step's hits (33 for #3's); each step 61-62, 62 and 95 frames after the last",
      weapon: "Longhaft Axe",
      offhand: { weapon: "Executioner's Greataxe" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Stone Club with Warpick",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches A Stone Club with a Warpick (15-02-25, #1 and #2 twice): 533 and 613, 630 and 548, 647 and 563, 248, 608 and 697 with 2.6, 6.5 and 6.5 stance, 3.9 otherwise; 34-35 and 55-56, 34-35 and 57-58, 36 and 38, 34, 69 and 72 frames in; 10 and 13 stamina a step's hits (5, 9 and 13 for #4's); each step 67, 68, 51 and 107 frames after the last. The Warpick's hits did pierce, its weapon type (the rows' 253): 492, 506, 519, 229 and 561 as strike, the Stone Club's",
      weapon: "Stone Club",
      offhand: { weapon: "Warpick" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Flail with Golden Order Flail",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches A Flail with a Golden Order Flail +10 (15-03-09, #1 twice): 690 and 599, 616 and 631, 562 and 731, 279, 793 and 683, with 2.4 and 4.8, 2.4 and 4.8, 3.6, and 6, 6 and 2.4 stance, the Flail's hits with 32 blood loss (25 for #4's); 34 and 58, 35 and 58, 36 and 38, 33, 70 and 72 frames in; 14 stamina a hit (7 and 12 for #4's first two); each step 67, 69, 51 and 107 frames after the last",
      weapon: "Flail",
      offhand: { weapon: "Golden Order Flail" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Large Club with Great Stars",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches A Large Club with Great Stars (15-03-49, #1 twice): 696 and 587, 603 and 715, and #3's two as one, 1352 with 16.8 stance (619 and 733 here), 7.77 otherwise, the Great Stars' hits with 35 blood loss; 34 and 41-42, 40 and 45, 56 frames in; 16 and 17 stamina a step's hits (33 for #3's); each step 61, 62 and 95 frames after the last",
      weapon: "Large Club",
      offhand: { weapon: "Great Stars" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Duelist Greataxe with Great Club",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 14-58-13 to 15-04-13), +25 (+10 somber), 99 in every stat, L1 mashed, as the test above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows (2.6 at most) unless HIT_DELAYS in check_animations.py has them. Each hit's stamina is its row's (each hand's weapon's own), and each step's total matches A Duelist Greataxe with a Great Club (15-04-13, #1 twice): 833 and 682, 857 and 700, 882 and 718, with 10.8 and 8.64 stance; 39-40 and 47-48, 52 and 52, 64 and 68 frames in; 22 and 20 stamina a step's hits (42 for #2's); each step 79, 79 and 143 frames after the last. The Great Club's hits did strike, its weapon type (the rows' 253): 706, 727 and 748 as standard, the Duelist Greataxe's",
      weapon: "Duelist Greataxe",
      offhand: { weapon: "Great Club" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Short Spear with Spear",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match A Short Spear with a Spear (15-04-51, twice): #1's two as one, 1117 with 6 stance (557 and 560 here), 565 and 568, 636 and 633 with 6, 3 stance otherwise; 31, 35-36 and 37, 43 and 44 frames in; 14 stamina a hit; each step 44, 48 and 76 frames after the last",
      weapon: "Short Spear",
      offhand: { weapon: "Spear" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance jumping L1 of Short Spear with Spear",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match Its powerstance jumping L1 (twice): 621 and 618 with 7.5 stance, 12 stamina each and 9-10 for the jump; its jumping R1 648 with 7.5, 12 and 10 for the jump; its powerstance rolling L1 (a36 34300), #1's two as one, 970 with 6 stance, 24 stamina and 12 for the roll, 69 frames after the roll started (72 here, from its press, timed on the medium roll; 70 on the light roll, which this was probably at)",
      weapon: "Short Spear",
      offhand: { weapon: "Spear" },
      ash: { attack: "Powerstance Jumping L1", chainWeight: 0.5, offhandRows: true },
      hits: [
        [
          [621, 7.5],
          [618, 7.5],
        ],
      ],
      stamina: [34],
    },
    {
      name: "the jumping R1 of Short Spear with Spear",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match Its powerstance jumping L1 (twice): 621 and 618 with 7.5 stance, 12 stamina each and 9-10 for the jump; its jumping R1 648 with 7.5, 12 and 10 for the jump; its powerstance rolling L1 (a36 34300), #1's two as one, 970 with 6 stance, 24 stamina and 12 for the roll, 69 frames after the roll started (72 here, from its press, timed on the medium roll; 70 on the light roll, which this was probably at)",
      weapon: "Short Spear",
      offhand: { weapon: "Spear" },
      ash: { attack: "Jumping R1", chainWeight: 0.5, offhandRows: true },
      hits: [[[648, 7.5]]],
      stamina: [22],
    },
    {
      name: "the powerstance rolling L1 of Short Spear with Spear",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match Its powerstance jumping L1 (twice): 621 and 618 with 7.5 stance, 12 stamina each and 9-10 for the jump; its jumping R1 648 with 7.5, 12 and 10 for the jump; its powerstance rolling L1 (a36 34300), #1's two as one, 970 with 6 stance, 24 stamina and 12 for the roll, 69 frames after the roll started (72 here, from its press, timed on the medium roll; 70 on the light roll, which this was probably at)",
      weapon: "Short Spear",
      offhand: { weapon: "Spear" },
      ash: { attack: "Powerstance Rolling L1", chainWeight: 0.5, offhandRows: true },
      hits: [
        [
          [484, 3],
          [486, 3],
        ],
      ],
      hitFrames: [[72, 72]],
      stamina: [36],
    },
    {
      name: "the powerstance L1 chain of Lance with Serpent-Hunter",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match A Lance with a Serpent-Hunter +0 (15-06-15, #1 twice): #1's two as one, 809 with 12.21 stance, 689 and 143, and #3's two as one, 857 with 13.2; 45, 50 and 61, 69 frames in; 39 stamina a step (19 and 20 for #2's); each step 70, 80 and 124 frames after the last",
      weapon: "Lance",
      offhand: { weapon: "Serpent-Hunter", upgrade: 0 },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    {
      name: "the powerstance L1 chain of Halberd with Gargoyle's Black Halberd",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match A Halberd with a Gargoyle's Black Halberd +10 (15-06-46, #1 twice): 745 and 695, 549 and 766, 564 and 787, 5.55 stance a hit (6 for #3); 49 and 69, 49 and 64, 59 and 60 frames in; 15 and 16 stamina a step's hits; each step 80, 76 and 118 frames after the last",
      weapon: "Halberd",
      offhand: { weapon: "Gargoyle's Black Halberd" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Sacred Scythe with Winged Scythe",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match A Sacred Scythe with a Winged Scythe +10 (15-07-36, #1 and #2 twice): 716 and 643, 661 and 736, 679 and 756, 5.55 stance a hit (6 for #3), 35 blood loss each; 42 and 57, 46-48 and 65, 54 and 68 frames in; 15 stamina a hit; each step 67, 72 and 120 frames after the last",
      weapon: "Sacred Scythe",
      offhand: { weapon: "Winged Scythe" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Whip with Urumi",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match A Whip with an Urumi (15-08-42, #1 twice): 425 and 452, 436 and 464, and #3's two as one, 925 with 9.6 stance, 2.4 otherwise; 38-39 and 56-57, 41 and 63, 71 frames in; 15 stamina a hit; each step 76, 80 and 110 frames after the last",
      weapon: "Whip",
      offhand: { weapon: "Urumi" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Caestus with Clinging Bone",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match A Caestus with a Clinging Bone +10 (15-09-05, twice): 541 and 420, 431 and 556, 443 with 6 stance, 587 and 455, 603 with 6, and 506 and 503 with 3 and 6, 3 stance otherwise; 22 and 35, 24-25 and 37, 26-27, 31 and 46, 27, 33-34 and 35 frames in; 7 stamina a hit (14 for #6's); each step 37, 43, 31, 53, 37 and 73 frames after the last",
      weapon: "Caestus",
      offhand: { weapon: "Clinging Bone" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Quality Dryleaf Arts with Dane's Footwork",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match A Quality Dryleaf Arts with Dane's Footwork (15-09-33, #1 twice): 393 and 454, 467 and 404, 479 and 415, 426 and 492, 505 and 437, and #6's two as one, 1015 with 9.6 stance; 26 and 39, 25 and 41, 29 and 45, 27 and 45, 27 and 45, 41 frames in; 4 stamina a hit; each step 42, 50, 52, 50, 50 and 76 frames after the last. The left limb's hits (judges 8x5) do Dane's Footwork's damage, its own (the Dryleaf Arts' 454 each before)",
      weapon: "Quality Dryleaf Arts",
      offhand: { weapon: "Dane's Footwork" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Venomous Fang with Raptor Talons",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match A Venomous Fang with Raptor Talons (15-10-19, #1 and #2 twice): 347 and 425, 640 with 4.8 stance, 356 and 436, 670 with 4.8, #5's two as one, 835 with 4.8, and 404 and 495 with 4.8, 2.4 otherwise, with poison and blood loss (and poison's 370s between); 27-28 and 33, 24-25, 27 and 33, 28, 29, 33 and 35 frames in; 6 stamina a hit; each step 35, 31, 36, 32, 34 and 65 frames after the last",
      weapon: "Venomous Fang",
      offhand: { weapon: "Raptor Talons" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Quality Beast Claw with Red Bear's Claw",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match A Quality Beast Claw with Red Bear's Claw +10 (15-11-01, #1 twice): 409 and 468, 335, 352 and 384, 409 and 501, 900 with 8.8 stance, 2.4 and 1.6 otherwise, with blood loss; 37 and 55, 25, 47 and 68, 35 and 43, 50 frames in; 8, 5 and 9 stamina a hit (5, 5 and 6 for #2's, 19 for #4's); each step 58, 72, 51 and 76 frames after the last",
      weapon: "Quality Beast Claw",
      offhand: { weapon: "Red Bear's Claw" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "the powerstance L1 chain of Firespark Perfume Bottle with Lightning Perfume Bottle",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match A Firespark Perfume Bottle with a Lightning Perfume Bottle (15-11-37, #1 twice): each bottle's spray one hit, its own, 360 and 418, 367 and 426, 373 and 433, 380 and 441, 2.4 stance a hit (4.8 for #4's); 40-41 and 37, 33 and 32, 42 and 37, 43 and 42 frames in; 13 stamina a step; each step 60, 58, 68 and 82 frames after the last. The left hand's spray (its window's projectile Source, 2) did the Lightning Perfume Bottle's damage (360 each before)",
      weapon: "Firespark Perfume Bottle",
      offhand: { weapon: "Lightning Perfume Bottle" },
      ash: { attack: "Powerstance L1", chainWeight: 0.5, offhandRows: true },
      stanceDigits: 2,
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
    },
    {
      name: "Torch Attack tapped with a Beast-Repellent Torch in the left hand",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match A Torch +25 with a Beast-Repellent Torch +25 in the left hand (15-13-09): L1 raises the left torch (no attack); R1 400 with 5.75 stance, 8 stamina, 28 frames in (26 here); L2 the left torch's Torch Attack, tapped, 545 with 11.5 stance, 14 stamina, 39 frames after the press (39)",
      weapon: "Beast-Repellent Torch",
      ash: { ash: "Torch Attack", followUp: "Uncharged chain" },
      hits: [[[545, 11.5]], [[545, 11.5]]],
      stamina: [14, 14],
      hitFrames: [[39], [37]],
    },
    {
      name: "Carian Thrusting Shield's Shield Strike",
      note: "Tested on the NG+1 dummy (logs 2026-11-29 15-04-51 to 15-11-37), +25 (+10 somber), 99 in every stat, L1 mashed, as the tests above. Frames from each step's animation, here from the press (2 more); hits within 2 frames of their windows unless HIT_DELAYS in check_animations.py has them. Each step's stamina (both hands' windows) and cycle match A Ritual Thrusting Shield +25 with a Carian Thrusting Shield +25 in the left hand (15-13-34): L1 guards; L2 the left shield's Shield Strike, one handed: a single thrust (a57 35000), 741 with 10.18 stance, 15 stamina, 28 frames after the press (28), its one handed R1 #1",
      weapon: "Carian Thrusting Shield",
      ash: "Shield Strike",
      hits: [[[741, 10.175]], [[751, 10.175]], [[761, 10.175]], [[841, 11]]],
      stamina: [15, 15, 15, 15],
      hitFrames: [[28], [32], [30], [34]],
    },
  ]);

  it("matches Knowledge Above All in game", () => {
    // The Scepter of the All-Knowing's skill does no damage (tested in game; the sheet gives it Helphen's
    // Steeple's swing, which still has it)
    expect(getAshAttack(getWeapon("Scepter of the All-Knowing"), "Lion's Claw", false)).toEqual({
      unavailableReason: "Knowledge Above All does no damage",
      shown: true,
    });
    const steeple = getAshAttack(getWeapon("Helphen's Steeple"), "Lion's Claw", false);
    expect("attack" in steeple).toBe(true);
  });

  inGameCases([
    {
      name: "Varré's Bouquet's Blood Tax",
      note: "Varré's Bouquet's Blood Tax. Tested in game at +25 with 99 in every stat on the training dummy",
      weapon: "Varré's Bouquet",
      ash: "Lion's Claw",
      steps: [[206, 69, 69, 270]],
      stances: [[6.5, 2.6, 2.6, 6.5]],
      statuses: { [AttackPowerType.BLEED]: [[141, 70, 70, 141]] },
    },
  ]);

  inGameCases([
    {
      name: "Familial Rancor",
      note: "The Family Heads' skill: 1 large skull, 2 medium, and 4 small. Tested in game at +25 with 99 in every stat on the training dummy: 1417 and 19.8 stance. It costs no stamina (in game too) er-logger 2026-11-23 (+10, NG+1 dummy at 144.4): the large skull 275 and small ones 184 each, stance 5.4 and 1.8 (the skulls home in, so their hit frames vary), 25 FP and no stamina. Rolled out 111 and 112 after L2 (presses buffered from 103 and 107), before the medium skulls, which never hit",
      weapon: "Family Heads",
      ash: "Lion's Claw",
      attackProps: { stamina: undefined },
      hits: [287, 177, 177, 194, 194, 194, 194],
      hitProps: [
        [
          { kind: "Large Skull" },
          { kind: "Medium Skull" },
          { kind: "Medium Skull" },
          { kind: "Small Skull" },
          { kind: "Small Skull" },
          { kind: "Small Skull" },
          { kind: "Small Skull" },
        ],
      ],
      total: 1417,
      earlyRolls: [[110]],
      extra: ({ steps }) => {
        expect(steps[0].reduce((sum, hit) => sum + hit.stance, 0)).toBeCloseTo(19.8, 5);
      },
    },
  ]);

  const LEONINE_MISBEGOTTEN: Enemy = {
    defense: 104,
    negation: [0, 0, 10, 10, 20],
    physicalNegation: { standard: 10, slash: 0, strike: 10, pierce: 10 },
  };
  const causalitysWrath = (tier: number) => `Causality's Wrath (Tier ${tier})`;
  inGameCases([
    {
      name: "Causality's Wrath (Tier 1)",
      note: "The Golden Order Flail's skill has three levels, each its own entry. Tested in game at +10 with 99 in every stat: Tier 1 right on the training dummy, and Tiers 2 and 3 right on Castle Morne's Leonine Misbegotten. None can follow itself (it's cast twice before even Tier 1), so each is timed as a one-off: over once anything can follow it. Its timing tested in game at Tier 1, from the cast's L2 (after the setup L2): its hit (a bullet chain's burst) 193 after it (L2 495, hit 688), and a roll about 145 (a rolling R1 right after it took its stamina at 700; and with the setup L2 at 239, a roll seen about 561 and the hit 607, the roll 147 after the press)",
      weapon: "Golden Order Flail",
      ash: "Lion's Claw",
      variant: causalitysWrath(1),
      steps: [[893]],
      stances: [[12]],
      hitFrames: [[193]],
      rolls: [145],
      extra: ({ attack }) => {
        // The three levels, in order, each its own entry
        expect(
          getAshAttacks(getWeapon("Golden Order Flail"), "Lion's Claw", false).map(
            ({ variant }) => variant?.label,
          ),
        ).toEqual([causalitysWrath(1), causalitysWrath(2), causalitysWrath(3)]);
        expect(attack.stepTimes![0].cutShort).toBe(true);
        expect(attack.stepTimes![0].hitTimes).toBeDefined();
      },
    },
    {
      name: "Causality's Wrath (Tier 2)",
      note: "The Golden Order Flail's skill has three levels, each its own entry. Tested in game at +10 with 99 in every stat: Tier 1 right on the training dummy, and Tiers 2 and 3 right on Castle Morne's Leonine Misbegotten. Tier 2's hit 200 after its L2 (L2 2391, hit 2591); its roll assumed the same as Tier 1's",
      weapon: "Golden Order Flail",
      ash: "Lion's Claw",
      variant: causalitysWrath(2),
      steps: [[1352]],
      stances: [[18]],
      hitFrames: [[200]],
      rolls: [145],
      extra: ({ attack }) => {
        expect(attack.stepTimes![0].cutShort).toBe(true);
        expect(attack.stepTimes![0].hitTimes).toBeDefined();
      },
    },
    {
      name: "Causality's Wrath (Tier 3)",
      note: "The Golden Order Flail's skill has three levels, each its own entry. Tested in game at +10 with 99 in every stat: Tier 1 right on the training dummy, and Tiers 2 and 3 right on Castle Morne's Leonine Misbegotten. Tier 3's 199 (L2 1556, hit 1755); its roll assumed the same as Tier 1's",
      weapon: "Golden Order Flail",
      ash: "Lion's Claw",
      variant: causalitysWrath(3),
      steps: [[1940]],
      stances: [[24]],
      hitFrames: [[199]],
      rolls: [145],
      extra: ({ attack }) => {
        expect(attack.stepTimes![0].cutShort).toBe(true);
        expect(attack.stepTimes![0].hitTimes).toBeDefined();
      },
    },
    {
      name: "Causality's Wrath (Tier 1) on Castle Morne's Leonine Misbegotten",
      note: "The Golden Order Flail's skill has three levels, each its own entry. Tested in game at +10 with 99 in every stat: Tier 1 right on the training dummy, and Tiers 2 and 3 right on Castle Morne's Leonine Misbegotten. The Leonine Misbegotten's defenses and negation, as the enemy picker sets them",
      weapon: "Golden Order Flail",
      ash: "Lion's Claw",
      variant: causalitysWrath(1),
      enemy: LEONINE_MISBEGOTTEN,
      steps: [[714]],
      stances: [[12]],
    },
    {
      name: "Causality's Wrath (Tier 2) on Castle Morne's Leonine Misbegotten",
      note: "The Golden Order Flail's skill has three levels, each its own entry. Tested in game at +10 with 99 in every stat: Tier 1 right on the training dummy, and Tiers 2 and 3 right on Castle Morne's Leonine Misbegotten. The Leonine Misbegotten's defenses and negation, as the enemy picker sets them",
      weapon: "Golden Order Flail",
      ash: "Lion's Claw",
      variant: causalitysWrath(2),
      enemy: LEONINE_MISBEGOTTEN,
      steps: [[1081]],
      stances: [[18]],
    },
    {
      name: "Causality's Wrath (Tier 3) on Castle Morne's Leonine Misbegotten",
      note: "The Golden Order Flail's skill has three levels, each its own entry. Tested in game at +10 with 99 in every stat: Tier 1 right on the training dummy, and Tiers 2 and 3 right on Castle Morne's Leonine Misbegotten. The Leonine Misbegotten's defenses and negation, as the enemy picker sets them",
      weapon: "Golden Order Flail",
      ash: "Lion's Claw",
      variant: causalitysWrath(3),
      enemy: LEONINE_MISBEGOTTEN,
      steps: [[1552]],
      stances: [[24]],
    },
  ]);

  inGameCases([
    {
      name: "the Serpent Flail's R1",
      note: "Flails' weapon hits get a 12.5% sweet spot bonus. Tested in game at +10 one handed on the training dummy: the first R1 644 and R2 811 with 99 in every stat, 493 and 618 at 99 Dexterity and 21 Faith",
      weapon: "Serpent Flail",
      attack: "R1",
      chainWeight: 0.5,
      stepLimit: 1,
      firstHits: [644],
    },
    {
      name: "the Serpent Flail's R2",
      note: "Flails' weapon hits get a 12.5% sweet spot bonus. Tested in game at +10 one handed on the training dummy: the first R1 644 and R2 811 with 99 in every stat, 493 and 618 at 99 Dexterity and 21 Faith",
      weapon: "Serpent Flail",
      attack: "R2",
      chainWeight: 0.5,
      stepLimit: 1,
      firstHits: [811],
    },
    {
      name: "the Serpent Flail's R1 at 99 Dexterity and 21 Faith",
      note: "Flails' weapon hits get a 12.5% sweet spot bonus. Tested in game at +10 one handed on the training dummy: the first R1 644 and R2 811 with 99 in every stat, 493 and 618 at 99 Dexterity and 21 Faith",
      weapon: "Serpent Flail",
      attack: "R1",
      chainWeight: 0.5,
      attributes: { str: 10, dex: 99, int: 10, fai: 21, arc: 10 },
      stepLimit: 1,
      firstHits: [493],
    },
    {
      name: "the Serpent Flail's R2 at 99 Dexterity and 21 Faith",
      note: "Flails' weapon hits get a 12.5% sweet spot bonus. Tested in game at +10 one handed on the training dummy: the first R1 644 and R2 811 with 99 in every stat, 493 and 618 at 99 Dexterity and 21 Faith",
      weapon: "Serpent Flail",
      attack: "R2",
      chainWeight: 0.5,
      attributes: { str: 10, dex: 99, int: 10, fai: 21, arc: 10 },
      stepLimit: 1,
      firstHits: [618],
    },
    {
      name: "Flare, O Serpent's R2",
      note: "Flare, O Serpent's R2 is the flail's R2 with its 90 fire buff and its fire explosion: 1465 in 2 hits (the explosion 550) and 19 stance. Each flail's explosion is spent on its first (the buff can't be cast again mid-chain), so each attack it changes stops after it: the cast, the attack, then the cast again as soon as it can (frames from the L2 press: the cast's 62, then the R2's swing and explosion). Cast again at the attack's quick L2 cancel (flag 103: Flare, O Serpent is a quick skill). Tested in game, the attack's first hit after the L2 and the next one after it (frames), as calculated: R2 one handed 101 and 149 (103 and 149 here), two handed 102 and 144 (101 and 147: 3 frames sooner in game, cause unknown); charged R2 one handed 184 and 240 (184 and 240), two handed 185 and 243 (186 and 240, maybe a slow press)",
      weapon: "Serpent Flail",
      ash: { ash: "Flare, O Serpent", followUp: "R2 chain" },
      attackProps: { ownWeaponBuff: true, upkeep: undefined },
      hits: [915, 550],
      stance: [12, 7],
      roundStance: true,
      hitFrames: [[103, 107]],
      cycles: [149],
      extra: ({ attack }) => {
        expect(attack.steps.length).toBe(1);
        expect(attack.stepTimes![0].hitTimes).toBeDefined();
      },
    },
    {
      name: "Flare, O Serpent's R2 two handed",
      note: "Cast again at the attack's quick L2 cancel (flag 103: Flare, O Serpent is a quick skill). Tested in game, the attack's first hit after the L2 and the next one after it (frames), as calculated: R2 one handed 101 and 149 (103 and 149 here), two handed 102 and 144 (101 and 147: 3 frames sooner in game, cause unknown); charged R2 one handed 184 and 240 (184 and 240), two handed 185 and 243 (186 and 240, maybe a slow press)",
      weapon: "Serpent Flail",
      twoHanding: true,
      ash: { ash: "Flare, O Serpent", followUp: "R2 chain" },
      cycles: [147],
      prefix: ["cycles"],
    },
    {
      name: "Flare, O Serpent's Charged R2",
      note: "Cast again at the attack's quick L2 cancel (flag 103: Flare, O Serpent is a quick skill). Tested in game, the attack's first hit after the L2 and the next one after it (frames), as calculated: R2 one handed 101 and 149 (103 and 149 here), two handed 102 and 144 (101 and 147: 3 frames sooner in game, cause unknown); charged R2 one handed 184 and 240 (184 and 240), two handed 185 and 243 (186 and 240, maybe a slow press)",
      weapon: "Serpent Flail",
      ash: { ash: "Flare, O Serpent", followUp: "Charged R2 chain" },
      cycles: [240],
      prefix: ["cycles"],
    },
    {
      name: "Flare, O Serpent's Charged R2 two handed",
      note: "Cast again at the attack's quick L2 cancel (flag 103: Flare, O Serpent is a quick skill). Tested in game, the attack's first hit after the L2 and the next one after it (frames), as calculated: R2 one handed 101 and 149 (103 and 149 here), two handed 102 and 144 (101 and 147: 3 frames sooner in game, cause unknown); charged R2 one handed 184 and 240 (184 and 240), two handed 185 and 243 (186 and 240, maybe a slow press)",
      weapon: "Serpent Flail",
      twoHanding: true,
      ash: { ash: "Flare, O Serpent", followUp: "Charged R2 chain" },
      cycles: [240],
      prefix: ["cycles"],
    },
    {
      name: "Flare, O Serpent's Powerstance Jumping L1",
      note: "A jumping attack's explosions are in the animation the game plays (034570 for the powerstance jumping L1), after its swings: tested in game with er-logger, the swings 49 frames after the jump press and the explosions 53 (here 48 and 54, from the cast's L2 press at 62 frames before). Its swings get 90% of the buff's fire (AtkParam spEffectAtkPowerCorrectRate_byPoint, as most powerstance hits): tested in game, 2652 in all, two swings of 776 and two explosions of 550",
      weapon: "Serpent Flail",
      ash: { ash: "Flare, O Serpent", followUp: "Powerstance Jumping L1 chain" },
      hits: [776, 776, 550, 550],
      hitFrames: [[110, 110, 116, 116]],
      prefix: ["hitFrames"],
    },
  ]);

  it("matches the Serpent Flail and its Flare, O Serpent in game", () => {
    const weapon = getWeapon("Serpent Flail");
    const all99 = { str: 99, dex: 99, int: 99, fai: 99, arc: 99 };
    // Its buff (picked in the Buffs panel) adds an explosion to some of the flail's attacks, so it has
    // no entries of its own: with it, those are the flail's own with the buff and the explosion
    const own = getAshAttack(weapon, "Lion's Claw", false);
    expect(own).toEqual({
      unavailableReason:
        "Flare, O Serpent does no damage itself: pick its buff for the attacks it changes",
      shown: true,
    });
    const changed = (attack: string) => {
      const result = getAshAttack(
        weapon,
        withFollowUp("Flare, O Serpent", `${attack} chain`),
        false,
      );
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      return result.attack;
    };
    const frames = (seconds: number | undefined) =>
      seconds == null ? null : Math.round(seconds * 60);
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
    // Cut short like the flail's own chains
    const cutL1 = getAshAttack(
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
    expect(getAshAttack(weapon, withFollowUp("Flare, O Serpent", "R1 chain"), false)).toEqual({
      unavailableReason: "Flare, O Serpent doesn't change the R1",
    });
    // Its other attacks cast it again when it runs out: 62 frames every 30 seconds
    expect(getSkillUpkeep("Serpent Flail", "Flare, O Serpent")).toEqual({
      cast: 1.033,
      duration: 30,
      quickL2: true,
    });
    const r1 = {
      ...getAttackData(weapon, "R1", false, 0.5)!,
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
    const spell = (gameBuffs() as Buff[]).find(
      (candidate) => candidate.name === "Black Flame Blade",
    )!;
    expect(spell.upkeep).toEqual({ cast: 1.533, duration: 7, fastCast: 1.2, castDex: [10, 70] });
    expect(frames(r1.stepTimes![0].hits[0])).toBe(28);
    expect(dps({ ...r1, buffUpkeep: spell.upkeep }) / dps(r1)).toBeCloseTo((7 - 1.2) / 7, 6);
    expect(getUpkeepAtDex(spell.upkeep!, 10).cast).toBe(1.533);
    expect(getUpkeepAtDex(spell.upkeep!, 40).cast).toBeCloseTo((1.533 + 1.2) / 2, 6);
    const buff = (gameBuffs() as Buff[]).find(
      (candidate) => candidate.name === "Flare, O Serpent",
    )!;
    expect(buff.weapons).toEqual({ "Serpent Flail": [{ flat: [0, 0, 90, 0, 0], group: 162 }] });
  });

  it("gives counterattacks the enemies' counter window, ×1.3 pierce", () => {
    // Enemies' attack animations apply SpEffect 31 (×1.3), the player's 45 (×1.15). Tested in game: a
    // Magic Carian Thrusting Shield +25's mounted R2 tap does 751 to Tree Sentinel during its attack
    // (689 otherwise; ×1.15 would be 720)
    const counter = (gameBuffs() as Buff[]).find((candidate) => candidate.kind === "counter")!;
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
      getAttackData(weapon, attack, false, 0.5)!
        .steps.flat()
        .map((hit) => hit.damageRates);
    const sweetSpot = allDamageTypes.map(() => 1.125);
    expect(rates("R1")).toEqual([sweetSpot, sweetSpot, sweetSpot, sweetSpot]);
    // Two handed, its R1s land late enough to be in it (HIT_DELAYS) and its R2s too early: tested
    // in game with a Serpent Flail +10 (er-logger, 2026-11-27), 754, 763, 772 and 848, then 856 twice
    const twoHanded = (attack: AttackChoice) =>
      getAttackData(weapon, attack, true, 0.5)!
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
  });

  inGameCases([
    {
      name: "the Flail's Spinning Chain",
      note: "Tested in game with 99 in every stat on a 123.2 defense target: the Flail +25's Spinning Chain spin does 419 and its backstab matches, both without the bonus, and so do Spinning Chain's follow-ups",
      weapon: "Flail",
      ash: "Spinning Chain",
      hits: [419],
    },
    {
      name: "the Flail's backstab",
      note: "Tested in game with 99 in every stat on a 123.2 defense target: the Flail +25's Spinning Chain spin does 419 and its backstab matches, both without the bonus, and so do Spinning Chain's follow-ups",
      weapon: "Flail",
      attack: "Backstab",
      chainWeight: 0.5,
      steps: [[241, 1057]],
    },
    {
      name: "Spinning Chain's R1 follow-up",
      note: "Its R1 and R2 follow-ups on their own, also tested in game: their two hits after the spin",
      weapon: "Flail",
      ash: { ash: "Spinning Chain", followUp: "R1" },
      steps: [[450, 641]],
    },
    {
      name: "Spinning Chain's R2 follow-up",
      note: "Its R1 and R2 follow-ups on their own, also tested in game: their two hits after the spin",
      weapon: "Flail",
      ash: { ash: "Spinning Chain", followUp: "R2" },
      steps: [[577, 765]],
    },
  ]);

  it("gives Shield Strike its shield's R1 chain's steps", () => {
    // It's the shield's R1 chain
    for (const name of ["Carian Thrusting Shield", "Heater Shield"]) {
      const weapon = getWeapon(name);
      const result = getAshAttack(weapon, "Shield Strike", true, 0.5, true);
      if (!("attack" in result)) throw new Error(result.unavailableReason);
      expect(result.attack.steps).toEqual(getAttackData(weapon, "R1", true, 0.5, true)!.steps);
    }
  });

  inGameCases([
    {
      name: "the Carian Thrusting Shield's Shield Strike",
      note: "It's the shield's R1 chain: tested in game two handed with 99 in every stat, with the two handed R1s' stance: the Carian Thrusting Shield +25's total 2768, and the Heater Shield +25's hits with the Two-Handed Sword Talisman (×1.15 for two handed attacks)",
      weapon: "Carian Thrusting Shield",
      twoHanding: true,
      ash: "Shield Strike",
      sumChains: true,
      allTotal: 2768,
    },
    {
      name: "the Heater Shield's Shield Strike with the Two-Handed Sword Talisman",
      note: "It's the shield's R1 chain: tested in game two handed with 99 in every stat, with the two handed R1s' stance: the Carian Thrusting Shield +25's total 2768, and the Heater Shield +25's hits with the Two-Handed Sword Talisman (×1.15 for two handed attacks)",
      weapon: "Heater Shield",
      twoHanding: true,
      ash: "Shield Strike",
      sumChains: true,
      buffs: ["Two-Handed Sword Talisman"],
      steps: [[288], [292], [295], [313]],
      stances: [[7.2], [7.2], [7.2], [14.3]],
      roundStance: true,
    },
  ]);

  it("offers built-in skills that aren't Ashes of War for their own weapons", () => {
    // Flails' Spinning Chain comes with weapons that take Ashes of War, so it's in the picker, for
    // those weapons only, in alphabetical order with the Ashes of War. It's a loop, so the spin and
    // each of its R1 and R2 follow-ups (tested in game: their numbers match) are offered on their own.
    const choices = getAshChoices().map(({ value }) => value);
    const spin = choices.indexOf("Spinning Chain");
    expect(choices[spin + 1]).toBe(withFollowUp("Spinning Chain", "R1"));
    expect(choices[spin + 2]).toBe(withFollowUp("Spinning Chain", "R2"));
    expect(choices[spin - 1] < "Spinning Chain").toBe(true);
    expect(choices[spin + 3] > "Spinning Chain").toBe(true);
    // Shield Strike is an Ash of War whose skill row is named by another's (SwordArtsParam textId),
    // so any shield can take it. Its follow-ups continue it, so it's one chain entry.
    expect(
      getAshChoices()
        .filter(({ value }) => value.startsWith("Shield Strike"))
        .map(({ label }) => label),
    ).toEqual(["Shield Strike"]);
    expect(ashes.ashes.map(({ name }) => name)).toContain("Shield Strike");
    for (const name of ["Flail", "Nightrider Flail", "Chainlink Flail"]) {
      expect("attack" in getAshAttack(getWeapon(name), "Spinning Chain", false)).toBe(true);
    }
    // Other affinities come from an Ash of War, which replaces it
    expect(getAshAttack(getWeapon("Heavy Flail"), "Spinning Chain", false)).toEqual({
      unavailableReason: "Only Standard has Spinning Chain",
    });
    expect(
      getAshAttack(getWeapon("Heavy Flail"), withFollowUp("Spinning Chain", "R1"), false),
    ).toEqual({ unavailableReason: "Only Standard has Spinning Chain" });
    expect(getAshAttack(getWeapon("Longsword"), "Spinning Chain", false)).toEqual({
      unavailableReason: "Can't take Spinning Chain",
    });
    expect("attack" in getAshAttack(getWeapon("Heater Shield"), "Shield Strike", false)).toBe(true);
    // The sheet names the staves' shared Erdtree Slam together; each staff has it
    for (const name of ["Staff of the Avatar", "Rotten Staff"]) {
      expect("attack" in getAshAttack(getWeapon(name), "Lion's Claw", false)).toBe(true);
    }
  });

  inGameCases([
    {
      name: "Regal Beastclaw",
      note: "The Beastclaw Greathammer's fixed skill: its swing and its claw projectile. Tested in game at +10 with 99 in every stat on a 123.2 defense target: 588 with 7 stance, then 1946 with 20",
      weapon: "Beastclaw Greathammer",
      ash: "Lion's Claw",
      steps: [[588, 1946]],
      stances: [[7, 20]],
      roundStance: true,
      extra: () => {
        expect(
          getAshAttacks(getWeapon("Beastclaw Greathammer"), "Lion's Claw", false).map(
            ({ variant }) => variant?.short,
          ),
        ).toEqual([undefined]);
      },
    },
  ]);

  inGameCases([
    {
      name: "Surge of Faith",
      note: "The Cranial Vessel Candlestand's fixed skill, a chain: a slam and an explosion, then the explosion again. Tested in game at +10 with 99 in every stat: the slam 13 with 9.1 stance, the explosion 1647 with 10.5, and its random small projectiles 336 with 4.9 each (at least 10 hit), left out of the total",
      weapon: "Cranial Vessel Candlestand",
      ash: "Lion's Claw",
      sumChains: true,
      steps: [[13, 1647], [1647]],
      stances: [[9.1, 10.5], [10.5]],
      roundStance: true,
      attackNote:
        "Doesn't count its 36 small projectiles an explosion, which fly at random: 336 damage each",
    },
  ]);

  inGameCases([
    {
      name: "Devourer of Worlds",
      note: "The Devourer's Scepter's fixed skill, its fire projectile. Tested in game at +10 with 99 in every stat on a 123.2 defense target: 463 with 12.9 stance",
      weapon: "Devourer's Scepter",
      ash: "Lion's Claw",
      steps: [[463]],
      stances: [[12.9]],
      roundStance: true,
    },
  ]);

  inGameCases([
    {
      name: "Bubble Shower",
      note: "The Envoy's Long Horn's fixed skill: its bubbles, 6 of which usually hit a human-sized enemy (at most 17 seen on Dragonlord Placidusax). Tested in game at +10 with 99 in every stat on a 123.2 defense target: 182 damage and 1.9 stance each, 1092 for the usual 6",
      weapon: "Envoy's Long Horn",
      ash: "Lion's Claw",
      steps: [Array(6).fill(182)],
      stances: [Array(6).fill(1.9)],
      roundStance: true,
      attackProps: {
        note: "Counts the 6 bubbles that usually hit a human-sized enemy: bigger enemies can take more",
      },
    },
  ]);

  inGameCases([
    {
      name: "Smithing Art Spears",
      note: "The Anvil Hammer's fixed skill: its slam, then its spears and their second hit. Tested in game at +10 with 99 in every stat on a 123.2 defense target: 964 with 15 stance, 1404 with 30, and 455",
      weapon: "Anvil Hammer",
      ash: "Lion's Claw",
      steps: [[964, 1404, 455]],
      stances: [[15, 30, 0]],
      roundStance: true,
    },
  ]);

  inGameCases([
    {
      name: "Regal Roar",
      note: "The Axe of Godfrey's fixed skill: its roar, then its slam's shockwave. Its buff applies to the skill itself, so roaring again with it does more. Its R2s with the buff are its R2 chains. Tested in game at +10 with 99 in every stat on a 123.2 defense target: the roar 3 stance, the shockwave 1774 with 18, and 1946 roaring again",
      weapon: "Axe of Godfrey",
      ash: "Lion's Claw",
      stepCount: 1,
      hits: [0, 1774],
      stance: [3, 18],
      roundStance: true,
    },
    {
      name: "Regal Roar roaring again with its buff",
      note: "The Axe of Godfrey's fixed skill: its roar, then its slam's shockwave. Its buff applies to the skill itself, so roaring again with it does more. Its R2s with the buff are its R2 chains. Tested in game at +10 with 99 in every stat on a 123.2 defense target: the roar 3 stance, the shockwave 1774 with 18, and 1946 roaring again",
      weapon: "Axe of Godfrey",
      ash: "Lion's Claw",
      weaponBuffs: ["Regal Roar"],
      hits: [null, 1946],
    },
  ]);

  it("gives Regal Roar's buff to its R2 chains", () => {
    const weapon = getWeapon("Axe of Godfrey");
    const results = getAshAttacks(weapon, "Lion's Claw", false);
    expect(results.map(({ variant }) => variant)).toEqual([undefined]);
    const { ash } = results[0];
    if (!("attack" in ash)) throw new Error(ash.unavailableReason);
    expect(ash.attack.ownWeaponBuff).toBeUndefined();
    // Its R2s with the buff picked are its R2 chains, which the picked buff applies to
    for (const [chain, labels] of [
      ["R2 chain", ["Regal Roar R2 #1", "R2 #2"]],
      ["Charged R2 chain", ["Regal Roar Charged R2 #1", "Charged R2 #2"]],
    ] as const) {
      const r2 = getAshAttack(weapon, withFollowUp("Regal Roar", chain), false);
      if (!("attack" in r2)) throw new Error(r2.unavailableReason);
      expect(r2.attack.stepLabels).toEqual(labels);
      expect(r2.attack.ownWeaponBuff).toBeUndefined();
    }
  });

  inGameCases([
    {
      name: "Devonia's Vortex uncharged",
      note: "Devonia's Hammer's fixed skill, uncharged and charged: a swing, its first projectile (twice charged), and its second. Tested in game at +10 with 99 in every stat on a 123.2 defense target: uncharged 2265 with 37.5 stance, charged 3504 with 52.5. The uncharged hits are 376.95 (physical and holy), which the game shows as 377 (see the stacked buff rounding note: the calculator floors them, 2263)",
      weapon: "Devonia's Hammer",
      ash: "Lion's Claw",
      variant: "Uncharged",
      extra: ({ steps }) => {
        expect(
          getAshAttacks(getWeapon("Devonia's Hammer"), "Lion's Claw", false).map(
            ({ variant }) => variant!.short,
          ),
        ).toEqual(["Uncharged", "Charged"]);
        const hits = steps.flat();
        expect(Math.abs(hits.reduce((sum, hit) => sum + hit.damage, 0) - 2265)).toBeLessThanOrEqual(
          2,
        );
        expect(hits.reduce((sum, hit) => sum + hit.stance, 0)).toBeCloseTo(37.5);
      },
    },
    {
      name: "Devonia's Vortex charged",
      note: "Devonia's Hammer's fixed skill, uncharged and charged: a swing, its first projectile (twice charged), and its second. Tested in game at +10 with 99 in every stat on a 123.2 defense target: uncharged 2265 with 37.5 stance, charged 3504 with 52.5. The uncharged hits are 376.95 (physical and holy), which the game shows as 377 (see the stacked buff rounding note: the calculator floors them, 2263)",
      weapon: "Devonia's Hammer",
      ash: "Lion's Claw",
      variant: "Charged",
      allTotal: 3504,
      allStance: 52.5,
    },
  ]);

  ng1DummyCases([
    {
      name: "Devonia's Vortex charged on the NG+1 dummy with the Crucible set",
      note: "Charged on the NG+1 dummy with the Crucible set (×1.04 each piece for skills; log 2026-11-28 15-26-21): the swing 711, the vortex 600 twice and its explosion 2292, with 7.5, 7.5, 7.5 and 30 stance, for 71 stamina; the hits 209, 221, 239 and 247 frames after L2 (206, 220, 238 and 247 here: the swing lands 3 frames into its window); it rolled 254 frames after L2",
      weapon: "Devonia's Hammer",
      ash: { ash: "Devonia's Vortex", followUp: "Charged" },
      buffs: [
        "Crucible Axe Helm / Tree Helm / Hammer-Helm",
        "Crucible Axe Armor / Tree Armor",
        "Crucible Gauntlets",
        "Crucible Greaves",
      ],
      floorDamage: true,
      hits: [
        [
          [711, 7.5],
          [600, 7.5],
          [600, 7.5],
          [2292, 30],
        ],
      ],
      stamina: [71],
      hitFrames: [[206, 220, 238, 247]],
      rolls: [254],
      prefix: ["hits", "stamina", "hitFrames", "rolls"],
    },
  ]);

  inGameCases([
    {
      name: "Gravity Bolt",
      note: "The Fallingstar Beast Jaw's fixed skill, one bolt a cast: it can be chain cast, but one cast is counted. Tested in game at +10 with 99 in every stat on a 123.2 defense target: 1054 and 7 stance",
      weapon: "Fallingstar Beast Jaw",
      ash: "Lion's Claw",
      steps: [[1054]],
      stances: [[7]],
      roundStance: true,
    },
  ]);

  inGameCases([
    {
      name: "Kowtower's Resentment uncharged",
      note: "The Gazing Finger's fixed skill: a swing, then a second swing and its projectile, released early (uncharged) or not. Tested in game at +10 with 99 in every stat on a 123.2 defense target",
      weapon: "Gazing Finger",
      ash: "Lion's Claw",
      variant: "Uncharged",
      allTotal: 2091,
      allStance: 22.5,
      extra: () => {
        expect(
          getAshAttacks(getWeapon("Gazing Finger"), "Lion's Claw", false).map(
            ({ variant }) => variant?.short,
          ),
        ).toEqual(["Uncharged", "Charged"]);
      },
    },
    {
      name: "Kowtower's Resentment charged",
      note: "The Gazing Finger's fixed skill: a swing, then a second swing and its projectile, released early (uncharged) or not. Tested in game at +10 with 99 in every stat on a 123.2 defense target. Its charged version isn't a charged skill: the Godfrey Icon doesn't boost it (tested in game)",
      weapon: "Gazing Finger",
      ash: "Lion's Claw",
      variant: "Charged",
      allTotal: 2724,
      allStance: 22.5,
      extra: ({ attack }) => {
        expect(attack.steps.flat().some((hit) => hit.categories?.includes(111))).toBe(false);
      },
    },
  ]);

  inGameCases([
    {
      name: "Spinning Chain's loop",
      note: "Held, Flail +25 on the training dummy (log 2026-11-25 00-53-07): L2 starts its opening at once, which hits at 47 for 6 stamina, then its loop from 67, a pass every 24 frames, each a hit a frame in for 6 stamina (opening's stamina: log 2026-11-25 18-31-44)",
      weapon: "Flail",
      ash: "Spinning Chain",
      cycles: [67, 24],
      attackProps: { repeatFrom: 1, stamina: [6, 6] },
      extra: ({ attack }) => {
        const frames = (time: number) => Math.round(time * 60);
        const [opening, pass] = attack.stepTimes!;
        expect(attack.steps.map((step) => step.length)).toEqual([1, 1]);
        expect(opening.hits.map(frames)).toEqual([47]);
        expect(pass.hits.map(frames)).toEqual([1]);
      },
    },
  ]);

  inGameCases([
    {
      name: "Spinning Wheel",
      note: "Ghiza's Wheel's fixed skill loops while it's held: its opening (its downswing, 5 spins, and its first loop's 8 hits) is counted once, then one pass of its loop (8 hits), the only part repeated for values per second. Tested in game at +10 with 99 in every stat on the training dummy, 194 a hit, L2 at 1056: the downswing at 1089, its other hits at 1149-1244, then 8 hits every 60 frames from 1249 (39 hits by 1429). Stance: 19.5 for an earlier test's 26 hits. Rolled out of as soon as possible, the roll visibly started 83 frames after the downswing: its window opens 76 after it here (a roll shows a few frames after it takes effect, as for Euporia Vortex)",
      weapon: "Ghiza's Wheel",
      ash: "Lion's Claw",
      steps: [Array(14).fill(194), Array(8).fill(194)],
      cycles: [193, 60],
      rolls: [125],
      earlyRolls: [[109], null],
      prefix: ["rolls"],
      attackProps: {
        repeatFrom: 1,
        note: "Counts its opening (its downswing, 5 spins, and its first loop's 8 hits) and one pass of its loop (8 hits); per second, only its loop, a pass a second for as long as the skill is held",
      },
      extra: ({ attack, build, steps }) => {
        expect(Math.floor(build.finalValue)).toBe(22 * 194);
        // Its hits' times, from the press: the opening's as measured, then the pass's from 193
        const frames = (time: number) => Math.round(time * 60);
        const [opening, pass] = attack.stepTimes!;
        expect(opening.hits.map(frames)).toEqual([
          33, 93, 101, 109, 117, 125, 132, 139, 148, 156, 164, 172, 180, 188,
        ]);
        expect(pass.hits.map(frames)).toEqual([0, 7, 15, 23, 31, 39, 47, 55]);
        // Per second: a pass's 8 hits a second
        expect(Math.floor(build.attackDps!)).toBe(
          Math.floor(steps[1].reduce((sum, hit) => sum + hit.damage, 0)),
        );
      },
    },
  ]);

  inGameCases([
    {
      name: "Shadow Sunflower Headbutt",
      note: "The Shadow Sunflower Blossom's fixed skill, a chain of three headbutts (two hits in #2), each hitting with its head or the AoE around it, not both (tested in game: damage and stance right). Tested in game at +10 with 99 in every stat on a 123.2 defense target. er-logger 2026-11-23 (+10, NG+1 dummy at 144.4): #1 1916 (stance 21) 96 into its animation; #2 started 131 after #1's press, 721 and 742 (stance 7.5 each) 54 and 101 in, stamina 11 + 13. Rolled out of #2 by 72 into its animation (B released then, so the window may open sooner), skipping its 2nd hit, and 143 in after it (B pressed 142 in), within 1 of these",
      weapon: "Shadow Sunflower Blossom",
      ash: "Lion's Claw",
      steps: [[1921], [753, 774], [2007]],
      stances: [[21], [7.5, 7.5], [30]],
      roundStance: true,
      earlyRolls: [null, [72]],
      rolls: [null, 146],
      prefix: ["earlyRolls", "rolls"],
      extra: ({ attack }) => {
        expect(attack.steps.map((step) => step.map((hit) => hit.motionValue))).toEqual([
          [201],
          [90, 92],
          [210],
        ]);
      },
    },
  ]);

  it("fires 8 bullets with Sorcery of the Crozier", () => {
    // The Watchdog's Staff's fixed skill: 8 bullets (tested in game)
    const weapon = getWeapon("Watchdog's Staff");
    const result = getAshAttack(weapon, "Lion's Claw", false);
    if (!("attack" in result)) throw new Error(result.unavailableReason);
    expect(result.attack.steps).toEqual([Array(8).fill(result.attack.steps[0][0])]);
  });

  inGameCases([
    {
      name: "Ancient Lightning Spear uncharged",
      note: "The Bolt of Gransax's fixed skill, uncharged and charged. Tested in game at +10 with 99 in every stat on a 123.2 defense target: 1061 and 1459, each with 7.5 stance",
      weapon: "Bolt of Gransax",
      ash: "Lion's Claw",
      variant: "Uncharged",
      steps: [[1061]],
      stances: [[7.5]],
      roundStance: true,
      extra: () => {
        expect(
          getAshAttacks(getWeapon("Bolt of Gransax"), "Lion's Claw", false).map(
            ({ variant }) => variant?.short,
          ),
        ).toEqual(["Uncharged", "Charged"]);
      },
    },
    {
      name: "Ancient Lightning Spear charged",
      note: "The Bolt of Gransax's fixed skill, uncharged and charged. Tested in game at +10 with 99 in every stat on a 123.2 defense target: 1061 and 1459, each with 7.5 stance",
      weapon: "Bolt of Gransax",
      ash: "Lion's Claw",
      variant: "Charged",
      steps: [[1459]],
      stances: [[7.5]],
      roundStance: true,
    },
  ]);

  inGameCases([
    {
      name: "Sacred Phalanx",
      note: "The Cleanrot Spear's fixed skill: its thrust and its holy spears. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 911 and 1055, each with 10 stance",
      weapon: "Cleanrot Spear",
      ash: "Lion's Claw",
      steps: [[911, 1055]],
      stances: [[10, 10]],
      roundStance: true,
    },
  ]);

  inGameCases([
    {
      name: "Spearcall Ritual",
      note: "The Death Ritual Spear's fixed skill only hits with its spears, which fall at random; 4 are counted, as hit the NG+1 dummy (see below). Tested in game at +25 with 99 in every stat on a 123.2 defense target: 305 each",
      weapon: "Death Ritual Spear",
      ash: "Lion's Claw",
      steps: [[305, 305, 305, 305]],
      attackProps: {
        note: "Counts 4 of its spears, as many as usually hit a human-sized enemy: about 14 fall at random, and how many hit depends on the target",
      },
    },
  ]);

  inGameCases([
    {
      name: "the Inquisitor's Girandole's fixed Charge Forth",
      note: "Four hits as it charges, then its final thrust. Tested in game at +25 with 99 in every stat on a 123.2 defense target (damage and stance)",
      weapon: "Inquisitor's Girandole",
      ash: "Lion's Claw",
      steps: [[146, 146, 146, 146, 1050]],
      stances: [[2.5, 2.5, 2.5, 2.5, 10]],
      roundStance: true,
    },
    {
      name: "the Rotten Crystal Spear's fixed Charge Forth",
      note: "Four hits as it charges, then its final thrust. Tested in game at +25 with 99 in every stat on a 123.2 defense target (damage and stance)",
      weapon: "Rotten Crystal Spear",
      ash: "Lion's Claw",
      steps: [[123, 123, 123, 123, 806]],
      stances: [[2.5, 2.5, 2.5, 2.5, 10]],
      roundStance: true,
    },
    {
      name: "the Torchpole's fixed Charge Forth",
      note: "Four hits as it charges, then its final thrust. Tested in game at +25 with 99 in every stat on a 123.2 defense target (damage and stance)",
      weapon: "Torchpole",
      ash: "Lion's Claw",
      steps: [[116, 116, 116, 116, 747]],
      stances: [[2.5, 2.5, 2.5, 2.5, 10]],
      roundStance: true,
    },
  ]);

  inGameCases([
    {
      name: "Jori's Inquisition",
      note: "The Barbed Staff-Spear's fixed skill only hits with its bullet, 5 times. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 2300, 15 stance, and about 130 blood loss",
      weapon: "Barbed Staff-Spear",
      ash: "Lion's Claw",
      steps: [Array(5).fill(460)],
      stances: [Array(5).fill(3)],
      extra: ({ steps }) => {
        expect(
          steps.flat().reduce((sum, hit) => sum + (hit.hit.status[AttackPowerType.BLEED] ?? 0), 0),
        ).toBeCloseTo(130, -2);
      },
    },
  ]);

  inGameCases([
    {
      name: "Bloodfiends' Bloodboon",
      note: "The Bloodfiend's Sacred Spear's fixed skill, a chain whose bullets hit several times, reportedly up to 4, 4, and 8 (tested in game: 2 or 3 for #1 and #2, and at least 5 for #3; on the NG+1 dummy 2, 2 and 5, which are counted); at +25 with 99 in every stat on a 123.2 defense target, 176 damage, 3 stance, and about 71 blood loss each",
      weapon: "Bloodfiend's Sacred Spear",
      ash: "Lion's Claw",
      attackProps: {
        note: "Counts its AoEs' hits on a human-sized enemy, 2, 2, and 5: reportedly they can hit up to 4, 4, and 8 times",
      },
      extra: ({ steps }) => {
        expect(
          getAshAttacks(getWeapon("Bloodfiend's Sacred Spear"), "Lion's Claw", false).map(
            ({ ash }) =>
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
        const bullet = steps[0][0];
        expect([
          bullet.damage,
          bullet.stance,
          Math.round(bullet.hit.status[AttackPowerType.BLEED]!),
        ]).toEqual([176, 3, 71]);
      },
    },
  ]);

  inGameCases([
    {
      name: "Bloodboon Ritual",
      note: "Mohgwyn's Sacred Spear's fixed skill, a chain: each step's bullet ticks 3, 3, and 8 times (#1 a fourth time if not followed by #2), its first with 100 fire (592) and the rest 65 (346). Tested in game at +25 with 99 in every stat on a 123.2 defense target: 1284 for #1 and #2, and 3014 for #3. Its ticks only build up 40%, 50%, and 60% of the weapon's blood loss (94.6), not their own effect's 60: tested in game, 36 for the first tick and about 115 for #1's 3",
      weapon: "Mohgwyn's Sacred Spear",
      ash: "Lion's Claw",
      stepTotals: [592 + 2 * 346, 592 + 2 * 346, 3014],
      attackProps: {
        note: "Counts its AoEs' ticks on a human-sized enemy, 3, 3, and 8: #1 ticks a fourth time if not followed by #2",
      },
      extra: ({ steps }) => {
        expect(steps.map((step) => step[0].hit.status[AttackPowerType.BLEED])).toEqual([
          37, 47, 56,
        ]);
      },
    },
  ]);

  it("gives Bloodboon Ritual its weapon buff", () => {
    // Its weapon buff, 30 fire for 20 seconds, which the game's scripts apply
    const buff = (gameBuffs() as Buff[]).find(
      (candidate) => candidate.name === "Bloodboon Ritual",
    )!;
    expect(buff.weapons).toEqual({
      "Mohgwyn's Sacred Spear": [{ flat: [0, 0, 30, 0, 0], group: 162 }],
    });
  });

  inGameCases([
    {
      name: "Loretta's Slash",
      note: "Seen in game on Loretta's War Sickle: its slashes' 15 and 20 stamina at the weapon's 1.1 take 16 and 22 (16.5, rounded down), 38 in all; its hits 44 and 99 frames after the L2, the next one's first hit 164 after the first (44, 98, and 162 here)",
      weapon: "Loretta's War Sickle",
      ash: "Loretta's Slash",
      stamina: [38],
      cycles: [162],
      extra: ({ attack }) => {
        const frames = (time: number) => Math.round(time * 60);
        expect(attack.stepTimes!.map((step) => step.hits.map(frames))).toEqual([[44, 98]]);
      },
    },
  ]);

  inGameCases([
    {
      name: "Great-Serpent Hunt",
      note: "The Serpent-Hunter's fixed skill, a chain of two thrusts. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 2075, then 2195 (damage and stance). Its timing, tested in game: hits 154 and 257 frames after the L2 (154 and 258 here), the next chain's first hit 517 (518). Its stamina, seen in game: 77 for the chain, each thrust's 30 and 40 once at the weapon's 1.12 rate, each rounded down (33 and 44), not again for the \"?\" rows' windows alongside them",
      weapon: "Serpent-Hunter",
      ash: "Lion's Claw",
      hitFrames: [[154], [90]],
      cycles: [168, 196],
      stamina: [33, 44],
      steps: [[2075], [2195]],
      extra: hasHitTimes,
    },
  ]);

  inGameCases([
    {
      name: "Siluria's Woe uncharged",
      note: "Siluria's Tree's fixed skill: its thrust and its bullet, uncharged or charged. Tested in game at +25 with 99 in every stat on a 123.2 defense target: uncharged right, charged one 2225 bullet",
      weapon: "Siluria's Tree",
      ash: "Lion's Claw",
      variant: "Uncharged",
      steps: [[285, 1660]],
      stances: [[5.5, 19.3]],
      roundStance: true,
      extra: () => expect(variantsOf("Siluria's Tree")).toEqual(["Uncharged", "Charged"]),
    },
    {
      name: "Siluria's Woe charged",
      note: "Siluria's Tree's fixed skill: its thrust and its bullet, uncharged or charged. Tested in game at +25 with 99 in every stat on a 123.2 defense target: uncharged right, charged one 2225 bullet",
      weapon: "Siluria's Tree",
      ash: "Lion's Claw",
      variant: "Charged",
      steps: [[405, 2225]],
      stances: [[11, 22]],
      roundStance: true,
    },
  ]);

  inGameCases([
    {
      name: "Messmer's Assault",
      note: "The Spear of the Impaler's fixed skill, a chain of three. Tested in game at +25 with 99 in every stat on a 123.2 defense target",
      weapon: "Spear of the Impaler",
      ash: "Lion's Claw",
      steps: [
        [366, 971],
        [458, 466, 481],
        [450, 702, 1009],
      ],
      stances: [
        [2.8, 7],
        [5.5, 2.8, 2.8],
        [5.5, 5.5, 5.5],
      ],
      roundStance: true,
    },
  ]);

  inGameCases([
    {
      name: "Frenzyflame Thrust",
      note: "Vyke's War Spear's fixed skill hits with its explosion or, point blank, its thrust, then its fire ticks either way. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 1909 from a slight distance (959 and 5 ticks of 190), 1469 point blank (the thrust's 519 instead)",
      weapon: "Vyke's War Spear",
      ash: "Lion's Claw",
      attackNote:
        "Counts its explosion from a slight distance: point blank, its thrust hits instead (519), and sometimes its explosion too",
      extra: ({ build }) => expect(Math.round(build.finalValue)).toBe(1909),
    },
  ]);

  inGameCases([
    {
      name: "Romina's Purification",
      note: "The Poleblade of the Bud's fixed skill: two slashes, then its bullet, which hits several times. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 1799 (3 bullet hits) and about 160 scarlet rot",
      weapon: "Poleblade of the Bud",
      ash: "Lion's Claw",
      hits: [761, 708, 110, 110, 110],
      attackProps: { note: "Counts 3 hits of its explosion, which can hit more or fewer times" },
      extra: ({ steps }) => {
        expect(
          steps
            .flat()
            .reduce((sum, hit) => sum + (hit.hit.status[AttackPowerType.SCARLET_ROT] ?? 0), 0),
        ).toBeCloseTo(160, -2);
      },
    },
  ]);

  inGameCases([
    {
      name: "Miquella's Ring of Light",
      note: "The Halo Scythe's fixed skill: its swing and its ring of light, then its recasts (#2 and #3, the same). Tested in game at +25 with 99 in every stat on a 123.2 defense target: 316 and 830",
      weapon: "Halo Scythe",
      ash: "Lion's Claw",
      steps: [
        [316, 830],
        [316, 830],
        [316, 830],
      ],
      stances: [
        [2.8, 3],
        [2.8, 3],
        [2.8, 3],
      ],
      roundStance: true,
      extra: () => expect(variantsOf("Halo Scythe")).toEqual([undefined]),
    },
  ]);

  inGameCases([
    {
      name: "Dynastic Sickleplay",
      note: 'The Obsidian Lamina\'s fixed skill, one chain labeled "R2 follow-up" (the sheet\'s "R2 #1" and "#2"). Chained as fast as possible in game (60 fps), from a neutral backstep: #1 hit every 291 frames. Tested in game at +25 with 99 in every stat on a 123.2 defense target',
      weapon: "Obsidian Lamina",
      ash: "Lion's Claw",
      attackProps: { stepLabels: ["Dynastic Sickleplay #1", "#2"] },
      steps: [[1253], [601, 617, 657]],
      stances: [[33], [10, 2.5, 10]],
      roundStance: true,
      extra: ({ attack }) => {
        expect(
          getAshAttacks(getWeapon("Obsidian Lamina"), "Lion's Claw", false).map(
            ({ variant }) => variant,
          ),
        ).toEqual([{ label: "Dynastic Sickleplay (R2 follow-up)", short: "R2 follow-up" }]);
        expect(Math.round((attack.cycleTimes![0] + attack.cycleTimes![1]) * 60)).toBe(290);
      },
    },
  ]);

  inGameCases([
    {
      name: "Angel's Wings",
      note: "The Winged Scythe's fixed skill. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 548 with 10 stance, and 1211 with 19.5",
      weapon: "Winged Scythe",
      ash: "Lion's Claw",
      steps: [[548, 1211]],
      stances: [[10, 19.5]],
      roundStance: true,
      extra: () => expect(variantsOf("Winged Scythe")).toEqual([undefined]),
    },
  ]);

  inGameCases([
    {
      name: "Flame Dance",
      note: "The Giant's Red Braid's fixed skill: 4 spins, then its last. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 447 each, then 627, each with 4 stance. er-logger 2026-11-23 (+10, NG+1 dummy at 144.4): 421 each, then 599, stance 4 each, as calculated. Stamina 20, 10, 10, 10, 20 at each hit's window (70). Hits landed 76-78, 115-117, 147-150, 177-181 and 209-210 after L2 (the 3rd and 4th land 2-4 into their windows: fitted, HIT_TIME_FITS, as retested on the NG+1 dummy). Rolled out 105 and 106 after L2 (before the 2nd spin), 199 to 200 (before the last; 5 tries, one 204), and 276 after it",
      weapon: "Giant's Red Braid",
      ash: "Lion's Claw",
      steps: [[447, 447, 447, 447, 627]],
      stances: [[4, 4, 4, 4, 4]],
      roundStance: true,
      hitFrames: [[78, 116, 149, 180, 210]],
      earlyRolls: [[104, 198]],
      rolls: [275],
      prefix: ["hitFrames", "earlyRolls", "rolls"],
      extra: (context) => {
        hasHitTimes(context);
        expect(variantsOf("Giant's Red Braid")).toEqual([undefined]);
      },
    },
  ]);

  inGameCases([
    {
      name: "Sea of Magma",
      note: "The Magma Whip Candlestick's fixed skill, counted without looping: one lash of its start, its final lash, and 3 magma ticks; a loop's lash and tick are shown but not counted. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 2195 and 8 stance (sometimes 2538, a 4th tick), 2989 with a loop, and 3783 with two. A loop: 794",
      weapon: "Magma Whip Candlestick",
      ash: "Lion's Claw",
      extra: ({ steps }) => {
        const hits = steps.flat();
        const counted = hits.filter((hit) => !hit.hit.notCounted);
        expect(counted.map((hit) => hit.damage).sort((a, b) => a - b)).toEqual([
          343, 343, 343, 451, 715,
        ]);
        expect(counted.reduce((sum, hit) => sum + hit.damage, 0)).toBe(2195);
        expect(counted.reduce((sum, hit) => sum + hit.stance, 0)).toBe(8);
        const loop = hits.filter((hit) => hit.hit.notCounted);
        expect(loop.reduce((sum, hit) => sum + hit.damage, 0)).toBe(794);
      },
    },
  ]);

  inGameCases([
    {
      name: "Painful Strike",
      note: "The Tooth Whip's fixed skill. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 320, 320, then 690",
      weapon: "Tooth Whip",
      ash: "Lion's Claw",
      steps: [[320, 320, 690]],
      stances: [[2.8, 2.8, 8]],
      roundStance: true,
      extra: () => expect(variantsOf("Tooth Whip")).toEqual([undefined]),
    },
  ]);

  inGameCases([
    {
      name: "Bear Witness!",
      note: "The Grafted Dragon's fixed skill: its fire and explosion, and 18 projectiles that land at random, noted. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 1282 and 10 stance; up close its windup's weapon hit (238) and the fire twice, 442",
      weapon: "Grafted Dragon",
      ash: "Lion's Claw",
      steps: [[102, 1180]],
      stances: [[2.5, 7.5]],
      roundStance: true,
      attackNote:
        "Counts its fire and explosion: up close its windup's weapon hit and more fire can hit too, and its 18 projectiles land at random (193 each), leaving patches of fire",
    },
  ]);

  inGameCases([
    {
      name: "Madding Spear-Hand Strike",
      note: "The Madding Hand's and Poisoned Hand's fixed skills. Tested in game at +25 (+10 for the somber Poisoned Hand) with 99 in every stat on a 123.2 defense target, each with 15 stance: the Madding Hand's 730, and the Poisoned Hand's 733, with its instant deadly poison proc's first tick (0.14% of the training dummy's 74212 HP plus 14, 117) on top of the hit's 616",
      weapon: "Madding Hand",
      ash: "Lion's Claw",
      steps: [[730]],
      stances: [[15]],
      roundStance: true,
    },
    {
      name: "Poison Spear-Hand Strike",
      note: "The Madding Hand's and Poisoned Hand's fixed skills. Tested in game at +25 (+10 for the somber Poisoned Hand) with 99 in every stat on a 123.2 defense target, each with 15 stance: the Madding Hand's 730, and the Poisoned Hand's 733, with its instant deadly poison proc's first tick (0.14% of the training dummy's 74212 HP plus 14, 117) on top of the hit's 616",
      weapon: "Poisoned Hand",
      ash: "Lion's Claw",
      steps: [[616]],
      stances: [[15]],
      roundStance: true,
      extra: () => expect(616 + Math.floor(74212 * 0.0014 + 14)).toBe(733),
    },
  ]);
  inGameCases([
    {
      name: "the Fire Knight's Fire Greatsword's Flame of the Redmanes",
      note: "The Ash of War on a Fire Knight's Greatsword (Colossal Sword) with the Fire affinity. Tested in game at +25 with 99 in every stat on the training dummy: 988 with 10 stance",
      weapon: "Fire Knight's Fire Greatsword",
      ash: "Flame of the Redmanes",
      steps: [[988]],
      stances: [[10]],
      roundStance: true,
    },
  ]);

  ng1DummyCases([
    {
      name: "Flame of the Redmanes on a Heavy Freyja's Greatsword",
      note: "On a Heavy Freyja's Greatsword +25 on the NG+1 dummy (log 2026-11-26 18-10-24, two casts): 1328 with 10 stance 62 frames after L2 and 62 into the recast's animation (62 here, approximate), 21 stamina at 59-60 (its window opens at 60). L2 mashed in it started the next cast 101 frames after the first press (100 here)",
      weapon: "Freyja's Heavy Greatsword",
      ash: "Flame of the Redmanes",
      hits: [[[1328, 10]]],
      hitFrames: [[62]],
      cycles: [100],
      stamina: [21],
    },
  ]);

  inGameCases([
    {
      name: "Sleep Evermore on an awake target",
      note: "Thiollier's Hidden Needle's fixed skill, on an awake or sleeping target: on a sleeping one it also does 6.5% of the target's max HP plus 300. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 714 and 15 stance, and its sleep; 5837 on the sleeping training dummy",
      weapon: "Thiollier's Hidden Needle",
      ash: "Lion's Claw",
      variant: "Awake target",
      enemy: { defense: 123.2, hp: 74212 },
      finalValue: 714,
      extra: ({ steps }) => expect(steps[0][0].stance).toBe(15),
    },
    {
      name: "Sleep Evermore on a sleeping target",
      note: "Thiollier's Hidden Needle's fixed skill, on an awake or sleeping target: on a sleeping one it also does 6.5% of the target's max HP plus 300. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 714 and 15 stance, and its sleep; 5837 on the sleeping training dummy. 6.5% of the training dummy's 74212 HP plus 300, 5123, more",
      weapon: "Thiollier's Hidden Needle",
      ash: "Lion's Claw",
      variant: "Sleeping target",
      enemy: { defense: 123.2, hp: 74212 },
      finalValue: 714 + 5123,
      extra: ({ steps }) => expect(steps[0][0].stance).toBe(15),
    },
  ]);

  inGameCases([
    {
      name: "Storm Kick",
      note: "The Veteran's Prosthesis's fixed skill, a chain of its kick and its R2 follow-up. Tested in game at +10 with 99 in every stat on a 123.2 defense target: 1006 and 10 stance, then 1506 and 25 (its wind and the R2's lightning not hitting)",
      weapon: "Veteran's Prosthesis",
      ash: "Lion's Claw",
      attackProps: { stepLabels: ["Storm Kick #1", "#2"] },
      stepTotals: [1006, 1506],
      stepStances: [10, 25],
    },
  ]);

  inGameCases([
    {
      name: "the Claws of Night's Scattershot",
      note: "Its fixed Scattershot (Claws), which the sheet lists as Scattershot Throw: 4 claws. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 1296, 11.2 stance, and about 124 blood loss. (a chain of two throws: its recast, 40010, then 40000 again)",
      weapon: "Claws of Night",
      ash: "Lion's Claw",
      steps: [Array(4).fill(324), Array(4).fill(324)],
      stances: [Array(4).fill(2.8), Array(4).fill(2.8)],
      extra: ({ steps }) => {
        expect(
          steps
            .flat()
            .slice(4)
            .reduce((sum, hit) => sum + (hit.hit.status[AttackPowerType.BLEED] ?? 0), 0),
        ).toBeCloseTo(124, -1);
      },
    },
  ]);

  inGameCases([
    {
      name: "Red Bear Hunt",
      note: "The Red Bear's Claw's fixed skill, a chain of three swipes, each bullet hitting twice. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 1229 for #1, and 3655 in all. Blood loss, fitted (the cause unknown): #1's and #2's swipes build up twice the weapon's 45, and #3's first, its bullets none (tested in game: about 90 for #1 and 265 for the chain; on the NG+1 dummy, log 2026-11-29 14-16-59, 45 for #1 alone and 90 chained, 90 for #2 and 135 for #3, each swipe's 45 and a second 45 a frame later). To do: test it in vanilla",
      weapon: "Red Bear's Claw",
      ash: "Lion's Claw",
      sumChains: true,
      total: 1229,
      allTotal: 3655,
      stepStatusTotals: { [AttackPowerType.BLEED]: [90, 90, 135] },
    },
  ]);

  inGameCases([
    {
      name: "Deadly Poison Spray",
      note: "The Deadly Poison Perfume Bottle's fixed skill, which the sheet leaves out: no damage, only deadly poison from a cloud the data doesn't show. Tested in game at +10 with 99 Arcane on a high-resistance target: 23 ticks of 130 buildup (fitted: 115% of the bottle's), 40, 59, 78, 97, 117, 136, 155, 175, 193, 211, 229, 247, 266, 283, 301, 319, 337, 355, 374, 392, 411, 429, and 447 frames after the L2, topping out at 2956 (2990 less 5 a second of decay). Its animation can be used again 147 frames after the first (146 here), but clouds don't stack, so per second it's used again once the cloud's last tick lands (447). One tick row, its 23 ticks about every 18.5 frames from 40. (On the NG+1 dummy, log 2026-11-29 14-17-55: 30 stamina at 40 frames into the animation, its ticks 41 and 60 frames in, then the dummy's deadly poison, 370 a second: fitted, 38 before)",
      weapon: "Deadly Poison Perfume Bottle",
      ash: "Lion's Claw",
      statuses: { [AttackPowerType.POISON]: [[130]] },
      hitFrames: [[43]],
      cycles: [450],
      prefix: ["hitFrames"],
      extra: ({ attack, steps }) => {
        const hits = steps.flat();
        expect(hits).toHaveLength(1);
        expect(hits[0].hit.damage).toBe(0);
        expect(hits[0].hit.tickCount).toBe(23);
        const frames = (time: number) => Math.round(time * 60);
        expect(frames(hits[0].hit.tickInterval! * 22)).toBe(407);
        expect(attack.stepTimes![0].hitTimes).toBeDefined();
        expect(frames(attack.stepTimes![0].recast!)).toBe(146);
      },
    },
    {
      name: "Deadly Poison Spray at +0",
      note: "At +0 with 99 Arcane: 106 a tick, topping out at about 2440",
      weapon: "Deadly Poison Perfume Bottle",
      upgrade: 0,
      ash: "Lion's Claw",
      statuses: { [AttackPowerType.POISON]: [[106]] },
    },
  ]);

  inGameCases([
    {
      name: "Feeble Lord's Frenzied Flame",
      note: "Nanaya's Torch's fixed skill. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 80 with 1 stance. Held (er-logger, 2026-11-25, +10 on the training dummy, 69 a hit): its start's hit 53-54 frames after L2, then its stream from 73, two hits a pass (2 and 15-16 frames in) every 77 frames; 10 stamina for the start, 10 when the stream starts, then 40 a pass",
      weapon: "Nanaya's Torch",
      ash: "Lion's Claw",
      steps: [[80], [80, 80]],
      stances: [[1], [1, 1]],
      roundStance: true,
      cycles: [73, 77],
      stamina: [20, 40],
      extra: ({ attack }) => {
        const frames = (time: number) => Math.round(time * 60);
        expect(variantsOf("Nanaya's Torch")).toEqual([undefined]);
        expect(attack.stepTimes!.map((step) => step.hits.map(frames))).toEqual([[54], [2, 15]]);
      },
    },
  ]);

  inGameCases([
    {
      name: "Firebreather",
      note: "The Steel-Wire Torch's fixed skill: its fire, and its ground fire, which only burns where the fire hits the ground, so it's shown but not counted. Tested in game at +25 with 99 in every stat on a 123.2 defense target: 561, and 307 for the ground fire. Its flame hits twice a cast not rolled out of (on the NG+1 dummy: ROW_REPEATS)",
      weapon: "Steel-Wire Torch",
      ash: "Lion's Claw",
      hits: [561, 561, 307],
      hitProps: [[{ notCounted: false }, { notCounted: false }, { notCounted: true }]],
      finalValue: 561 * 2,
    },
  ]);

  inGameCases([
    {
      name: "Fires of Slumber",
      note: "St. Trina's Torch's fixed skill only builds up sleep: its fire, counted 3 times, and its ground fire's ticks of 20, shown but not counted (tested in game on the training dummy: the fire's 3 hits 61, 86, and 142 frames after L2, the ground fire's 16, every 25 frames from 86)",
      weapon: "St. Trina's Torch",
      ash: "Lion's Claw",
      extra: ({ steps }) => {
        expect(
          steps
            .flat()
            .map((hit) => [
              hit.hit.damage,
              Math.round(hit.hit.status[AttackPowerType.SLEEP] ?? 0),
              hit.hit.notCounted ?? false,
              hit.hit.tickCount,
            ]),
        ).toEqual([
          [0, 40, false, undefined],
          [0, 40, false, undefined],
          [0, 40, false, undefined],
          [0, 20, true, 16],
        ]);
      },
    },
  ]);

  ng1DummyCases([
    {
      name: "Torch Attack two handed",
      note: "Torches' built-in skill (the Sentry's Torch's fixed one). Two handed, L2 does the torch's two handed R2 chain (the engine's MovesetSkill). Tested in game with er-logger (log 2026-11-28 16-00-34) on a Torch +0 two handed, 99 in every stat, on the NG+1 dummy, three chains: each step 91 with 12.65 stance and 16 stamina, #1's stamina 19-20 frames into its animation and its hit 20-21 (20 here), #2's 24 and 24-25 (24). L2 held 82 frames still released it tapped. #1's animation started 17 frames into its charged one (18 here), #2's 11 (12). With L2 buffered, #2's charged animation started 49-50 frames after #1's (50 here, at #1's right hand attack cancel; its R2 cancel would give 46), and #1's again 61-62 after #2's (56 here, at its right hand attack cancel's early window, 54; the cancel itself, 58, would give 60)",
      weapon: "Torch",
      ash: { ash: "Torch Attack", followUp: "Uncharged chain" },
      twoHanding: true,
      upgrade: 0,
      hits: [[[91, 12.65]], [[91, 12.65]]],
      stamina: [16, 16],
      leads: [20, 14],
      fromLead: true,
      hitFrames: [[20], [24]],
      cycles: [50, 56],
    },
  ]);

  it("can't charge Torch Attack two handed", () => {
    expect(
      getAshAttack(getWeapon("Torch"), withFollowUp("Torch Attack", "Charged chain"), true),
    ).toEqual({ unavailableReason: "Can't charge Torch Attack two handed" });
  });

  it("uses Torch Attack's own animations one handed", () => {
    // Only the left hand can use it (SwordArtsParam 117), with its own animations and hits
    // (build_ash_data.py): 120 tapped, 150 charged. The tapped #1 tested in game (above, a
    // Beast-Repellent Torch's)
    expect(getAshChoices().map(({ value }) => value)).toContain(
      withFollowUp("Torch Attack", "Uncharged chain"),
    );
    for (const name of ["Torch", "Sentry's Torch"]) {
      const weapon = getWeapon(name);
      for (const [chain, motionValue] of [
        ["Uncharged chain", 120],
        ["Charged chain", 150],
      ] as const) {
        const result = getAshAttack(weapon, withFollowUp("Torch Attack", chain), false);
        if (!("attack" in result)) throw new Error(result.unavailableReason);
        expect(result.attack.steps.map((step) => step.map((hit) => hit.motionValue))).toEqual([
          [motionValue],
          [motionValue],
        ]);
      }
    }
    expect(getAshAttack(getWeapon("Longsword"), "Torch Attack", false)).toEqual({
      unavailableReason: "Can't take Torch Attack",
    });
  });

  inGameCases([
    {
      name: "Reduvia Blood Blade",
      note: "Its fixed skill. Tested in game on a Reduvia +25 with 99 in every stat on the training dummy: the slash 208 with 1.65 stance and 209 blood loss, and the projectile 683 with 3 stance and 179. Each cast (the first, then its recasts, #2 and #3) the same",
      weapon: "Reduvia",
      ash: "Lion's Claw",
      exactHits: Array(3).fill([208, 683]),
      stances: Array(3).fill([1.65, 3]),
      statuses: { [AttackPowerType.BLEED]: Array(3).fill([208, 179]) },
      extra: () => expect(variantsOf("Reduvia")).toEqual([undefined]),
    },
  ]);

  ng1DummyCases([
    {
      name: "Reduvia Blood Blade on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 17-23-46, L2 pressed again after each cast): the slash 221 with 1.65 stance and 208 blood loss and the wave 662 with 3 each cast, 22 stamina. Recast, it's 40010 and 40020, back and forth (as Blood Blade), starting 60, 42 and 46 frames after the last one started; the slash and wave 51 and 53 frames into 40000 (48 and 52 here), 31-32 and 35 into 40010 (30 and 34), 37 and 39 into 40020 (36 and 38); rolled out 68 frames into 40010 (66 here)",
      weapon: "Reduvia",
      ash: "Lion's Claw",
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
    },
  ]);

  inGameCases([
    {
      name: "Night-and-Flame Stance R2",
      note: "Tested in game on the Sword of Night and Flame +10 with 99 in every stat on the training dummy: the R2 2595, its swing 719 and one fire burst 1876 (its two fire rows hit one or the other); the R1 3175, its swing 650, the point blank burst 195, the beam's loops 321 six times, and its final hit 404. The R2's stamina 25: its swing's window's, not the 45 of an empty attack's window alongside it. The R1's stamina 71 (er-logger, 2026-11-22): 25 at its swing's window (anim 88), then 46 at the beam's (anim 92). Its stance 44.5 in all, with 2 stance-only hits of 5 (er-logger, 2026-11-22 23-02-22 and 2026-11-28 19-59-10), not the 49.5 (3) counted by eye before",
      weapon: "Sword of Night and Flame",
      ash: "Lion's Claw",
      variant: "R2",
      exactHits: [[719, 1876]],
      finalValue: 2595,
      stamina: [25],
    },
    {
      name: "Night-and-Flame Stance R1",
      note: "Tested in game on the Sword of Night and Flame +10 with 99 in every stat on the training dummy: the R2 2595, its swing 719 and one fire burst 1876 (its two fire rows hit one or the other); the R1 3175, its swing 650, the point blank burst 195, the beam's loops 321 six times, and its final hit 404. The R2's stamina 25: its swing's window's, not the 45 of an empty attack's window alongside it. The R1's stamina 71 (er-logger, 2026-11-22): 25 at its swing's window (anim 88), then 46 at the beam's (anim 92). Its stance 44.5 in all, with 2 stance-only hits of 5 (er-logger, 2026-11-22 23-02-22 and 2026-11-28 19-59-10), not the 49.5 (3) counted by eye before",
      weapon: "Sword of Night and Flame",
      ash: "Lion's Claw",
      variant: "R1",
      attackStance: 44.5,
      finalValue: 3175,
      stamina: [71],
      extra: ({ build }) => {
        expect(
          build.attackSteps!.map((step) =>
            step.filter((hit) => hit.damage).map((hit) => hit.damage),
          ),
        ).toEqual([[650, 195, 321, 321, 321, 321, 321, 321, 404]]);
      },
    },
  ]);

  ng1DummyCases([
    {
      name: "Night-and-Flame Stance R1 on the NG+1 dummy",
      note: "Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 19-59-10, two R1s and two R2s, each from the stance): the R1's swing 734 with 5 stance (it missed the first time, from further away), the burst 194 with 10 (with a stance-only 5), the beam's loops 323 six times with 3.25 each, a stance-only 5 108-109 frames into the R1's animation, and its final 406 with 5; 25 stamina at its swing's window (88 frames in), 46 at the beam's (92). Its swing 91 frames in (window 88; 88 here), the beam's 323s 93, 98, 105, 109, 117-118 and 121 (92, 98 here, the rest untimed), the 194 96-97 (92), the 406 129 (130). Out of it, an R1 (581, as the moveset's) 160 frames in, buffered, and a roll 158 in, pressed at 157 (fitted: its cancels say 164 and 162). The R2's swing missed both times; its flame 2158 with 10 stance, 100 and 103 frames in (92 here: it flies, so further away it's later), 25 stamina at 88; a buffered roll 156 frames in (156 here), an R2 148 in, not buffered (148 here)",
      weapon: "Sword of Night and Flame",
      ash: { ash: "Night-and-Flame Stance", followUp: "R1" },
      hits: [[[734, 5], [194, 5], [0, 5], [0, 5], ...Array(6).fill([323, 3.25]), [406, 5]]],
      stamina: [71],
      // From the press: the swing, the burst, the stance-only hits, two of the 323s, the final 406
      hitFrames: [[90, 94, 94, 106, 94, 100, ...Array(4).fill(undefined), 132]],
      rolls: [158],
    },
    {
      name: "Night-and-Flame Stance R2 on the NG+1 dummy",
      note: "Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 19-59-10, two R1s and two R2s, each from the stance): the R1's swing 734 with 5 stance (it missed the first time, from further away), the burst 194 with 10 (with a stance-only 5), the beam's loops 323 six times with 3.25 each, a stance-only 5 108-109 frames into the R1's animation, and its final 406 with 5; 25 stamina at its swing's window (88 frames in), 46 at the beam's (92). Its swing 91 frames in (window 88; 88 here), the beam's 323s 93, 98, 105, 109, 117-118 and 121 (92, 98 here, the rest untimed), the 194 96-97 (92), the 406 129 (130). Out of it, an R1 (581, as the moveset's) 160 frames in, buffered, and a roll 158 in, pressed at 157 (fitted: its cancels say 164 and 162). The R2's swing missed both times; its flame 2158 with 10 stance, 100 and 103 frames in (92 here: it flies, so further away it's later), 25 stamina at 88; a buffered roll 156 frames in (156 here), an R2 148 in, not buffered (148 here)",
      weapon: "Sword of Night and Flame",
      ash: { ash: "Night-and-Flame Stance", followUp: "R2" },
      hits: [
        [
          [740, 5],
          [2158, 10],
        ],
      ],
      stamina: [25],
      hitFrames: [[90, 94]],
      rolls: [156],
    },
  ]);

  inGameCases([
    {
      name: "Golden Tempering charged R2",
      note: "The Ornamental Straight Sword's skill puts 100 holy on it for its R2s. Tested in game on a +25 with 99 in every stat on the training dummy: the R2 1048 with 10 stance (1046 here: each hit is 523.97, 495.49 physical and 28.48 holy, rounded down, where the game shows 524), and the fully charged R2 3282 with 50 stance (5 thrusts with each hand, 200 each, then the final hits, 641 each)",
      weapon: "Ornamental Straight Sword",
      ash: "Lion's Claw",
      variant: "Charged R2",
      finalValue: 3282,
      attackStance: 50,
    },
    {
      name: "Golden Tempering R2",
      note: "The Ornamental Straight Sword's skill puts 100 holy on it for its R2s. Tested in game on a +25 with 99 in every stat on the training dummy: the R2 1048 with 10 stance (1046 here: each hit is 523.97, 495.49 physical and 28.48 holy, rounded down, where the game shows 524), and the fully charged R2 3282 with 50 stance (5 thrusts with each hand, 200 each, then the final hits, 641 each)",
      weapon: "Ornamental Straight Sword",
      ash: "Lion's Claw",
      variant: "R2",
      attackStance: 10,
      extra: ({ build }) => expect(Math.abs(build.finalValue - 1048)).toBeLessThanOrEqual(2),
    },
  ]);

  ng1DummyCases([
    {
      name: "Golden Tempering R2 on the NG+1 dummy",
      note: "Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 19-25-31): the R2 649 and 649 with 5 stance each and 18 stamina at its window, 42 frames after its press (43 here), R2 again 53 frames into its release (52 here), rolled out 53 frames in (52 here); charged, 238 with 3 stance for each of the 10 thrusts and 800 with 10 for each final hit, 2 stamina at each thrust and 18 at the finals (38 in all), 74, 79, 86, 118, 126, 132, 141, 146, 152, 156 and 214-215 frames after its press (73, 77, 85, 117, 123, 131, 139, 145, 151, 155 and 213 here: the 2nd, 5th and 7th hit 2-3 frames into their windows, again on the recast), recast 242 frames apart re-pressing R2 after letting go (239 here, held through the cancel), rolled out 239 frames in (237 here). Released early (held 62 and 72 frames), its first three thrusts the same (74/75, 78/79 and 86/87 frames after the press), then the R2's release 94 frames in, its 649 and 649 123-124 after the press (122 here), 24 stamina in all (EARLY_RELEASES)",
      weapon: "Ornamental Straight Sword",
      ash: { ash: "Golden Tempering", followUp: "R2" },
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
    },
    {
      name: "Golden Tempering charged R2 on the NG+1 dummy",
      note: "Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 19-25-31): the R2 649 and 649 with 5 stance each and 18 stamina at its window, 42 frames after its press (43 here), R2 again 53 frames into its release (52 here), rolled out 53 frames in (52 here); charged, 238 with 3 stance for each of the 10 thrusts and 800 with 10 for each final hit, 2 stamina at each thrust and 18 at the finals (38 in all), 74, 79, 86, 118, 126, 132, 141, 146, 152, 156 and 214-215 frames after its press (73, 77, 85, 117, 123, 131, 139, 145, 151, 155 and 213 here: the 2nd, 5th and 7th hit 2-3 frames into their windows, again on the recast), recast 242 frames apart re-pressing R2 after letting go (239 here, held through the cancel), rolled out 239 frames in (237 here). Released early (held 62 and 72 frames), its first three thrusts the same (74/75, 78/79 and 86/87 frames after the press), then the R2's release 94 frames in, its 649 and 649 123-124 after the press (122 here), 24 stamina in all (EARLY_RELEASES)",
      weapon: "Ornamental Straight Sword",
      ash: { ash: "Golden Tempering", followUp: "Charged R2" },
      hits: [[...Array(10).fill([238, 3]), [800, 10], [800, 10]]],
      stamina: [38],
      hitFrames: [[73, 77, 85, 117, 123, 131, 139, 145, 151, 155, 213, 213]],
      cycles: [239],
      rolls: [239],
    },
    {
      name: "Golden Tempering half-charged R2 on the NG+1 dummy",
      note: "Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 19-25-31): the R2 649 and 649 with 5 stance each and 18 stamina at its window, 42 frames after its press (43 here), R2 again 53 frames into its release (52 here), rolled out 53 frames in (52 here); charged, 238 with 3 stance for each of the 10 thrusts and 800 with 10 for each final hit, 2 stamina at each thrust and 18 at the finals (38 in all), 74, 79, 86, 118, 126, 132, 141, 146, 152, 156 and 214-215 frames after its press (73, 77, 85, 117, 123, 131, 139, 145, 151, 155 and 213 here: the 2nd, 5th and 7th hit 2-3 frames into their windows, again on the recast), recast 242 frames apart re-pressing R2 after letting go (239 here, held through the cancel), rolled out 239 frames in (237 here). Released early (held 62 and 72 frames), its first three thrusts the same (74/75, 78/79 and 86/87 frames after the press), then the R2's release 94 frames in, its 649 and 649 123-124 after the press (122 here), 24 stamina in all (EARLY_RELEASES)",
      weapon: "Ornamental Straight Sword",
      ash: { ash: "Golden Tempering", followUp: "Half-charged R2" },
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
    },
  ]);

  inGameCases([
    {
      name: "Eochaid's Dancing Blade charged",
      note: "The Regalia of Eochaid's skill. Tested in game on a +10 with 99 in every stat on the training dummy: charged 2834 with 35.5 stance; uncharged 1933 with 23.5 (1926 here: its seven small hits are each 129.976, rounded down, where the game shows 130) er-logger 2026-11-22, charged, two casts: animation 2-3 frames after L2; hits in the windows at 92 to 164 (every 8, two hits in the 140 window at 140 and 147), 170 and 204 into it, 145 each and 570, 570, stance 15, 1.5 ×10, 2, 5 (the first and last landed 2-3 frames into their windows); 12 stamina at 91 and 12 at 203; rolled out early 179 into it (pressed 176 after L2, buffered), skipping the last hit, and after the last hit 243 into it (pressed 237)",
      weapon: "Regalia of Eochaid",
      ash: "Lion's Claw",
      variant: "Charged",
      finalValue: 2834,
      attackStance: 35.5,
      hitFrames: [[94, 102, 110, 118, 126, 134, 142, 150, 158, 166, 172, 206]],
      earlyRolls: [[180]],
      rolls: [244],
      stamina: [24],
      prefix: ["hitFrames", "earlyRolls", "rolls"],
      extra: hasHitTimes,
    },
    {
      name: "Eochaid's Dancing Blade uncharged",
      note: "The Regalia of Eochaid's skill. Tested in game on a +10 with 99 in every stat on the training dummy: charged 2834 with 35.5 stance; uncharged 1933 with 23.5 (1926 here: its seven small hits are each 129.976, rounded down, where the game shows 130) er-logger 2026-11-22 (+10, NG+1 dummy at 144.4), uncharged, six casts: animation 18-20 frames after L2 (19 here); hits 26 to 82 (every 8) and 120 frames into it (each within a frame), 114 each and 434 and 532, stance 15, 0.75 ×6, 2, 2; 10 stamina at 26 and 10 at 120; rolled out early 94 into it (112-114 after L2, 111 here; buffered from as early as 76), skipping the last hit, and after the last hit 178 after L2 (pressed at 170; 173 here)",
      weapon: "Regalia of Eochaid",
      ash: "Lion's Claw",
      variant: "Uncharged",
      attackStance: 23.5,
      hitFrames: [[45, 53, 61, 69, 77, 85, 93, 101, 139]],
      earlyRolls: [[111]],
      rolls: [173],
      stamina: [20],
      prefix: ["hitFrames", "earlyRolls", "rolls"],
      extra: (context) => {
        hasHitTimes(context);
        expect(Math.abs(context.build.finalValue - 1933)).toBeLessThanOrEqual(7);
      },
    },
  ]);

  ng1DummyCases([
    {
      name: "Eochaid's Dancing Blade uncharged on the NG+1 dummy",
      note: "Retested on the NG+1 dummy with its negations (log 2026-11-28 19-34-52), five uncharged casts and two charged, all as here: uncharged 145 with 15 stance, 125 with 0.75 ×6, 472 and 579 with 2 each; charged 184 with 15, 159 with 1.5 ×9, 621 with 2 and 621 with 5. The hits and stamina were timed as before; rolled out after the last hit 174 after L2 (B pressed at 151) and 245 after the charged L2 (173 and 244 here), and an uncharged or charged cast buffered in the uncharged one started 160 frames into its release (158 here). The release (40001) started 17 frames into 40000 when tapped, or 0-2 frames after L2 was let go while the charging SpEffect (100285, 16 to 52 frames in) lasts: held 50 and 52, 52 frames after L2, still uncharged. Log 2026-11-28 19-41-49 rolled out early, the same: 112 frames after the uncharged L2 (B at 101; 111 here) and 181 after the charged one (B at 177; 180 here), each skipping the last hit",
      weapon: "Regalia of Eochaid",
      ash: { ash: "Eochaid's Dancing Blade", followUp: "Uncharged" },
      hits: [[[145, 15], ...Array(6).fill([125, 0.75]), [472, 2], [579, 2]]],
    },
    {
      name: "Eochaid's Dancing Blade charged on the NG+1 dummy",
      note: "Retested on the NG+1 dummy with its negations (log 2026-11-28 19-34-52), five uncharged casts and two charged, all as here: uncharged 145 with 15 stance, 125 with 0.75 ×6, 472 and 579 with 2 each; charged 184 with 15, 159 with 1.5 ×9, 621 with 2 and 621 with 5. The hits and stamina were timed as before; rolled out after the last hit 174 after L2 (B pressed at 151) and 245 after the charged L2 (173 and 244 here), and an uncharged or charged cast buffered in the uncharged one started 160 frames into its release (158 here). The release (40001) started 17 frames into 40000 when tapped, or 0-2 frames after L2 was let go while the charging SpEffect (100285, 16 to 52 frames in) lasts: held 50 and 52, 52 frames after L2, still uncharged. Log 2026-11-28 19-41-49 rolled out early, the same: 112 frames after the uncharged L2 (B at 101; 111 here) and 181 after the charged one (B at 177; 180 here), each skipping the last hit",
      weapon: "Regalia of Eochaid",
      ash: { ash: "Eochaid's Dancing Blade", followUp: "Charged" },
      hits: [[[184, 15], ...Array(9).fill([159, 1.5]), [621, 2], [621, 5]]],
    },
  ]);

  inGameCases([
    {
      name: "Carian Grandeur level 1",
      note: "Its fixed Carian Grandeur. Tested in game on a Carian Knight's Sword +25 with 99 in every stat on the training dummy: level 1 1148 with 20 stance, level 2 1644 with 30, level 3 2088 with 45, and with the Godfrey Icon only level 3 changes, 2401",
      weapon: "Carian Knight's Sword",
      ash: "Lion's Claw",
      variant: "Level 1",
      exactHits: [[1148]],
      stances: [[20]],
    },
    {
      name: "Carian Grandeur level 1 with the Godfrey Icon",
      note: "Its fixed Carian Grandeur. Tested in game on a Carian Knight's Sword +25 with 99 in every stat on the training dummy: level 1 1148 with 20 stance, level 2 1644 with 30, level 3 2088 with 45, and with the Godfrey Icon only level 3 changes, 2401",
      weapon: "Carian Knight's Sword",
      ash: "Lion's Claw",
      variant: "Level 1",
      buffs: ["Godfrey Icon"],
      exactHits: [[1148]],
      stances: [[20]],
    },
    {
      name: "Carian Grandeur level 2",
      note: "Its fixed Carian Grandeur. Tested in game on a Carian Knight's Sword +25 with 99 in every stat on the training dummy: level 1 1148 with 20 stance, level 2 1644 with 30, level 3 2088 with 45, and with the Godfrey Icon only level 3 changes, 2401",
      weapon: "Carian Knight's Sword",
      ash: "Lion's Claw",
      variant: "Level 2",
      exactHits: [[1644]],
      stances: [[30]],
    },
    {
      name: "Carian Grandeur level 2 with the Godfrey Icon",
      note: "Its fixed Carian Grandeur. Tested in game on a Carian Knight's Sword +25 with 99 in every stat on the training dummy: level 1 1148 with 20 stance, level 2 1644 with 30, level 3 2088 with 45, and with the Godfrey Icon only level 3 changes, 2401",
      weapon: "Carian Knight's Sword",
      ash: "Lion's Claw",
      variant: "Level 2",
      buffs: ["Godfrey Icon"],
      exactHits: [[1644]],
      stances: [[30]],
    },
    {
      name: "Carian Grandeur level 3",
      note: "Its fixed Carian Grandeur. Tested in game on a Carian Knight's Sword +25 with 99 in every stat on the training dummy: level 1 1148 with 20 stance, level 2 1644 with 30, level 3 2088 with 45, and with the Godfrey Icon only level 3 changes, 2401",
      weapon: "Carian Knight's Sword",
      ash: "Lion's Claw",
      variant: "Level 3",
      exactHits: [[2088]],
      stances: [[45]],
    },
    {
      name: "Carian Grandeur level 3 with the Godfrey Icon",
      note: "Its fixed Carian Grandeur. Tested in game on a Carian Knight's Sword +25 with 99 in every stat on the training dummy: level 1 1148 with 20 stance, level 2 1644 with 30, level 3 2088 with 45, and with the Godfrey Icon only level 3 changes, 2401",
      weapon: "Carian Knight's Sword",
      ash: "Lion's Claw",
      variant: "Level 3",
      buffs: ["Godfrey Icon"],
      exactHits: [[2401]],
      stances: [[45]],
    },
  ]);

  inGameCases([
    {
      name: "Moonlight Greatsword's R2 chain",
      note: "The Dark Moon Greatsword's skill puts 65 magic on it for its R2s, a swing and its projectile. Tested in game on a +10 with 99 in every stat on the training dummy: the R2 1282 (347 and 935); the charged R2 with the Godfrey Icon 1834 (478, and 1356 for the projectile, which only it boosts; 1179 without). Its R2s with its buff picked. Each is a chain of two of them",
      weapon: "Dark Moon Greatsword",
      ash: { ash: "Moonlight Greatsword", followUp: "R2 chain" },
      exactHits: [
        [347, 935],
        [347, 935],
      ],
      stances: [
        [7.7, 15],
        [7.7, 15],
      ],
    },
    {
      name: "Moonlight Greatsword's charged R2 chain",
      note: "The Dark Moon Greatsword's skill puts 65 magic on it for its R2s, a swing and its projectile. Tested in game on a +10 with 99 in every stat on the training dummy: the R2 1282 (347 and 935); the charged R2 with the Godfrey Icon 1834 (478, and 1356 for the projectile, which only it boosts; 1179 without). Its R2s with its buff picked. Each is a chain of two of them",
      weapon: "Dark Moon Greatsword",
      ash: { ash: "Moonlight Greatsword", followUp: "Charged R2 chain" },
      exactHits: [
        [478, 1179],
        [478, 1179],
      ],
      stances: [
        [8.8, 24],
        [8.8, 24],
      ],
    },
    {
      name: "Moonlight Greatsword's charged R2 chain with the Godfrey Icon",
      note: "The Dark Moon Greatsword's skill puts 65 magic on it for its R2s, a swing and its projectile. Tested in game on a +10 with 99 in every stat on the training dummy: the R2 1282 (347 and 935); the charged R2 with the Godfrey Icon 1834 (478, and 1356 for the projectile, which only it boosts; 1179 without). Its R2s with its buff picked. Each is a chain of two of them",
      weapon: "Dark Moon Greatsword",
      ash: { ash: "Moonlight Greatsword", followUp: "Charged R2 chain" },
      buffs: ["Godfrey Icon"],
      exactHits: [
        [478, 1356],
        [478, 1356],
      ],
      stances: [
        [8.8, 24],
        [8.8, 24],
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "the Blood Lizard Greatsword's R2s on the NG+1 dummy",
      note: "Tested in game (logs 2026-12-08 11-37-46 and 11-43-35), Blood Lizard Greatsword +25, 99 in every stat. Frames from the press. One handed R2: the swing 707 with 7.7 stance and 71 blood loss, 25 stamina, 43-44 frames (47 once, from farther away); the projectile 455 with 5.5 stance and 143 blood loss at 51. The one handed projectile missed the dummy from up close (probably slightly bugged); from farther away it hit. Charged R2: 1022 (27.5 stance, 143 blood loss, 35 stamina) at 81-84, and its projectile 655 (5.5) at 89. Two handed R2 ×4: 752 (9.02, 143, 30 stamina) at 40 and 455 (5.5, 143) at 46; charged 1095 (30.8, 143, 40 stamina) at 76 and 655 (5.5, 143) at 83. The 38326 hits were blood loss procs.",
      weapon: "Blood Lizard Greatsword",
      ash: { attack: "R2", chainWeight: 0.5 },
      step: 0,
      hits: [
        [707, 7.7],
        [455, 5.5],
      ],
      statuses: { [AttackPowerType.BLEED]: [[71, 143], null] },
      floorStatus: true,
      stamina: [25],
      hitFrames: [44, 50],
      prefix: ["stamina"],
      and: [
        {
          weapon: "Blood Lizard Greatsword",
          ash: { attack: "Charged R2", chainWeight: 0.5 },
          step: 0,
          hits: [
            [1022, 27.5],
            [655, 5.5],
          ],
          statuses: { [AttackPowerType.BLEED]: [[143, 143], null] },
          floorStatus: true,
          stamina: [35],
          hitFrames: [82, 88],
          prefix: ["stamina"],
        },
        {
          weapon: "Blood Lizard Greatsword",
          ash: { attack: "R2", chainWeight: 0.5 },
          twoHanding: true,
          step: 0,
          hits: [
            [752, 9.02],
            [455, 5.5],
          ],
          statuses: { [AttackPowerType.BLEED]: [[143, 143], null] },
          floorStatus: true,
          stamina: [30],
          hitFrames: [40, 46],
          prefix: ["stamina"],
        },
        {
          weapon: "Blood Lizard Greatsword",
          ash: { attack: "Charged R2", chainWeight: 0.5 },
          twoHanding: true,
          step: 0,
          hits: [
            [1095, 30.8],
            [655, 5.5],
          ],
          statuses: { [AttackPowerType.BLEED]: [[143, 143], null] },
          floorStatus: true,
          stamina: [40],
          hitFrames: [76, 84],
          prefix: ["stamina"],
        },
      ],
    },
  ]);

  ng1DummyCases([
    {
      name: "Moonlight Greatsword's R2s on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-01-21, +10, one handed). The skill: 32 FP 65 frames into its animation, no stamina; R2 out of it 121 frames in, mashed (its right hand attack cancel 119 at its speed, 121 with the press's 2). Its R2s, R2 mashed: R2 #1's swing and wave together, 1317 with 22.7 stance (340 + 977, 7.7 + 15 here) and 155 frost (90 + 66 here: the game drops the wave's fraction, 65.99), 32 stamina, its release 20-21 frames into its start (24 here from the press: its charging window opens at 20), the hits 58 frames into its start, 38 into the release (60 and 62 here). R2 #2 92 frames into R2 #1 (98 here: in-game-tests.md), its release 33 frames in (31 here; R2 was held over its charging window), 1317 again 71 frames in (67 and 69), whose frost gave Frostbite (25514, a tenth of the dummy's HP plus 30); R2 #1 120 frames into R2 #2 (119), 1581 with Frostbite ×1.2; rolled out 94 frames into it, mashed (98 here). Charged R2 #1 with Frostbite, 560 and 1486 with 32.8 stance (8.8 + 24), 81-82 frames in (82 and 84 here), 44 stamina; charged R2 #2 121 frames in (124 here), 2046, 81 frames in (82, 84), 44 stamina; charged R2 #1 141 frames into it (144), 2046. Its roll at 166 was held up by stamina (none left)",
      weapon: "Dark Moon Greatsword",
      ash: { ash: "Moonlight Greatsword", followUp: "R2 chain" },
      hits: [
        [
          [340, 7.7],
          [977, 15],
        ],
        [
          [340, 7.7],
          [977, 15],
        ],
      ],
      statuses: {
        [AttackPowerType.FROST]: [
          [90, 65],
          [90, 65],
        ],
      },
      floorStatus: true,
      stamina: [32, 32],
      leads: [24, 31],
      hitFrames: [
        [60, 62],
        [67, 69],
      ],
      cycles: [98, 119],
      rolls: [98, 103],
      and: [
        {
          weapon: "Dark Moon Greatsword",
          ash: { ash: "Moonlight Greatsword", followUp: "R2 chain" },
          buffs: ["Frostbite"],
          hits: [
            [
              [408, 7.7],
              [1173, 15],
            ],
            [
              [408, 7.7],
              [1173, 15],
            ],
          ],
        },
        {
          weapon: "Dark Moon Greatsword",
          ash: { ash: "Moonlight Greatsword", followUp: "Charged R2 chain" },
          buffs: ["Frostbite"],
          hits: [
            [
              [560, 8.8],
              [1486, 24],
            ],
            [
              [560, 8.8],
              [1486, 24],
            ],
          ],
          stamina: [44, 44],
          leads: [2, 2],
          hitFrames: [
            [82, 84],
            [82, 84],
          ],
          cycles: [124, 144],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Muleta's R2 chain",
      note: "Leontiel's Greatsword's fixed skill: the R1, and R2 and charged R2 chains, each followed by the same second R2. Tested in game on a +10 with 99 in every stat on the training dummy. Its R2 #2 chains back to R2 #1 with R2 (tested in game), so the stance comes only before the first: the R2 chain's R2 pressed 22 frames after L2, then each step at its R2 cancel. Measured at 60 fps: R2 pressed at 1410, R2 #1's hit at 1485, R2 #2's at 1572, then 1704 and 1791",
      weapon: "Leontiel's Greatsword",
      ash: "Lion's Claw",
      variant: "R2 chain",
      sumChains: true,
      exactHits: [[1353], [1511]],
      stances: [[12.1], [12.1]],
      extra: () => {
        const weapon = getWeapon("Leontiel's Greatsword");
        const r2Chain = getAshAttacks(weapon, "Lion's Claw", false).find(
          ({ variant }) => variant?.short === "R2 chain",
        )!.ash;
        if (!("attack" in r2Chain)) throw new Error(r2Chain.unavailableReason);
        const frames = (seconds: number) => Math.round(seconds * 60);
        expect(frames(r2Chain.attack.stepTimes![0].opening!)).toBe(22);
        expect(r2Chain.attack.cycleTimes!.map(frames)).toEqual([108, 112]);
        const [first, second] = r2Chain.attack.stepTimes!;
        const [firstCycle, secondCycle] = r2Chain.attack.cycleTimes!;
        expect(frames(first.hits[0])).toBe(74);
        expect(frames(firstCycle + second.hits[0] - first.hits[0])).toBe(88);
        expect(frames(firstCycle + secondCycle)).toBe(220);
      },
    },
    {
      name: "Muleta's charged R2 chain",
      note: "Leontiel's Greatsword's fixed skill: the R1, and R2 and charged R2 chains, each followed by the same second R2. Tested in game on a +10 with 99 in every stat on the training dummy.",
      weapon: "Leontiel's Greatsword",
      ash: "Lion's Claw",
      variant: "Charged R2 chain",
      sumChains: true,
      exactHits: [[1979], [1511]],
      stances: [[44], [12.1]],
    },
    {
      name: "Muleta's R1",
      note: "Leontiel's Greatsword's fixed skill: the R1, and R2 and charged R2 chains, each followed by the same second R2. Tested in game on a +10 with 99 in every stat on the training dummy.",
      weapon: "Leontiel's Greatsword",
      ash: "Lion's Claw",
      variant: "R1",
      sumChains: true,
      exactHits: [[1007]],
      stances: [[8.25]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Muleta on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-56-25, +10, one handed, five casts, with Rellana's Cameo). The stance (972040050) goes on to its hold (051, or 052 once: the same SpEffects and cancels) 51-52 frames in. Without the Cameo's bonus: the R1 (060) 1007 with 8.25 stance 58 frames after L2 (58 here; 39-40 into 060), 28 stamina, 10 FP; R2 #1 (070, then its tapped 071 47 frames in, or 51 with R2 held longer) 1353 with 12.1 72-74 frames after 070 started (72 here), R2 #2 (010) 1511 with 12.1 52-53 into it (52), 30 stamina and 13 FP each; 010 59-60 frames after 071 started (60 here: 108 after R2 #1's press), R2 #1 again 112 into 010 (112); the charged R2 #1 1979 with 44, 40 stamina, 136-137 into 070 (136), R2 #2 173-174 into it (174); an R1 out of R2 #2 107 into it (108). The R1's recast with L2 held went straight into the hold, 84-85 frames into 060, its R1 2 frames later: 86-87 a cast (104 here, through the stance's start: in-game-tests.md).",
      weapon: "Leontiel's Greatsword",
      ash: { ash: "Muleta", followUp: "R1" },
      hits: [[[1007, 8.25]]],
      stamina: [28],
      hitFrames: [[58]],
      cycles: [104],
      and: [
        {
          weapon: "Leontiel's Greatsword",
          ash: { ash: "Muleta", followUp: "R2 chain" },
          hits: [[[1353, 12.1]], [[1511, 12.1]]],
          stamina: [30, 30],
          hitFrames: [[74], [54]],
          cycles: [108, 112],
          earliest: [
            { attack: "R2", time: null },
            { attack: "R1", time: 108 },
          ],
        },
        {
          weapon: "Leontiel's Greatsword",
          ash: { ash: "Muleta", followUp: "Charged R2 chain" },
          hits: [[[1979, 44]], [[1511, 12.1]]],
          stamina: [40, 30],
          hitFrames: [[138], [54]],
          cycles: [174, 112],
        },
      ],
    },
    {
      name: "Muleta with Rellana's Cameo on the NG+1 dummy",
      note: "With the Cameo, ×1.45 for attacks out of the hold once its 20382201 window (10-18 frames into it) is over: an R2 whose 070 started 19 frames into 051 (72 after L2) did 1353 and 1511, but ones 41 and 69 into the hold (94 and 122 after L2) 1962 / 2870 and 2192 each, and an R1 43 in 1460. The bonus lasted through the chained R2s and an R1 out of R2 #2, 10s from the attack (an R2 #2 hitting 511 frames after it got it, a charged R2 #1 hitting 707 after did 1979), but the R1's recast through the hold (2 frames) did 1007. Retested with the Cameo (log 2026-12-01 20-26-44): three R1s 61-264 frames into the hold did 1460 with 8.25, 28 stamina, 10 FP, hitting 40 into 060 by wall clock; and (20-42-03, presser.exe, see in-game-tests.md) tapped R2s out of the hold 1353 without the bonus and 1962 with it, 30 stamina, 13 FP, ~70-73 after 070 started (R2 #1 waits for it too, though its tapped 071 started after it: its 070 ends the hold)",
      weapon: "Leontiel's Greatsword",
      ash: { ash: "Muleta", followUp: "R1" },
      buffs: ["Rellana's Cameo"],
      damages: [[1460]],
      start: 74,
      and: [
        {
          weapon: "Leontiel's Greatsword",
          ash: { ash: "Muleta", followUp: "R2 chain" },
          buffs: ["Rellana's Cameo"],
          damages: [[1962], [2192]],
          start: 74,
        },
        {
          weapon: "Leontiel's Greatsword",
          ash: { ash: "Muleta", followUp: "Charged R2 chain" },
          buffs: ["Rellana's Cameo"],
          damages: [[2870], [2192]],
          start: 74,
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Taker's Flames",
      note: "The Blasphemous Blade's fixed skill. Tested in game on a +10 with 99 in every stat on the training dummy: the swing 478 with 8.25 stance and the flames 1666 with 15.95; with the Talisman of the Dread (×1.15 for its category 123 hits) the flames 1916",
      weapon: "Blasphemous Blade",
      ash: "Lion's Claw",
      exactHits: [[478, 1666]],
      stances: [[8.25, 15.95]],
      extra: () => expect(variantsOf("Blasphemous Blade")).toEqual([undefined]),
    },
    {
      name: "Taker's Flames with the Talisman of the Dread",
      note: "The Blasphemous Blade's fixed skill. Tested in game on a +10 with 99 in every stat on the training dummy: the swing 478 with 8.25 stance and the flames 1666 with 15.95; with the Talisman of the Dread (×1.15 for its category 123 hits) the flames 1916",
      weapon: "Blasphemous Blade",
      ash: "Lion's Claw",
      buffs: ["Talisman of the Dread"],
      exactHits: [[478, 1916]],
      stances: [[8.25, 15.95]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Taker's Flames on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-47-46, three casts, +10, one handed, no talismans): the swing 472 with 8.25 stance 91 frames into the animation (90 here) and the flames 1916 with 15.95 at 95-97 (96 here), 36 stamina. Recast at 152 and 154 into the previous cast; a roll came out at 134",
      weapon: "Blasphemous Blade",
      ash: "Lion's Claw",
      hits: [
        [
          [472, 8.25],
          [1916, 15.95],
        ],
      ],
      hitFrames: [[92, 98]],
      stamina: [36],
      cycles: [154],
      rolls: [134],
    },
  ]);

  inGameCases([
    {
      name: "Ordovis's Vortex uncharged",
      note: "Ordovis's Greatsword's fixed skill. Tested in game on a +10 with 99 in every stat on the training dummy: uncharged 1242 and 540 with 11 and 8.25 stance; charged 1294 with 33, 438 twice, and 540, with 11 each",
      weapon: "Ordovis's Greatsword",
      ash: "Lion's Claw",
      variant: "Uncharged",
      exactHits: [[1242, 540]],
      stances: [[11, 8.25]],
      extra: () => expect(variantsOf("Ordovis's Greatsword")).toEqual(["Uncharged", "Charged"]),
    },
    {
      name: "Ordovis's Vortex charged",
      note: "Ordovis's Greatsword's fixed skill. Tested in game on a +10 with 99 in every stat on the training dummy: uncharged 1242 and 540 with 11 and 8.25 stance; charged 1294 with 33, 438 twice, and 540, with 11 each",
      weapon: "Ordovis's Greatsword",
      ash: "Lion's Claw",
      variant: "Charged",
      exactHits: [[1294, 438, 438, 540]],
      stances: [[33, 11, 11, 11]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Ordovis's Vortex on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-59-14, +10, one handed). Tapped, four casts: its release (40001) 21 frames into 40000 (21 here; 72 once, with L2 held 73 frames: it starts on the release), the swing 1331 with 11 stance 40-41 frames into 40001 and the vortex 552 with 8.25 at 55 (40 and 54 here), 39 stamina, 15 FP. Recast 110-111 frames into 40001 with L2 pressed early (112 here); rolled out 91 and 93 frames in (92 here). Held, four casts: 1390 with 33, then the vortex 443, 443 and 552 with 11 each, 131, 145, 160 and 173-174 frames into 40000 (175-176 by wall clock: the logger skipped frames; 130, 144, 162 and 177 here), 55 stamina, 15 FP. Recast 203 frames into the last (~206 by wall clock; 206 here); rolled out 181 frames in (~184 by wall clock; 184 here). Once, cast with 41 stamina, it left -14 and B 189 and 204 frames in didn't roll: no roll until stamina recovers",
      weapon: "Ordovis's Greatsword",
      ash: { ash: "Ordovis's Vortex", followUp: "Uncharged" },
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
      and: [
        {
          weapon: "Ordovis's Greatsword",
          ash: { ash: "Ordovis's Vortex", followUp: "Charged" },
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
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "the Marais Executioner's Sword's skill uncharged",
      note: "Its fixed Eochaid's Dancing Blade. Tested in game on a +10 with 99 in every stat on the training dummy, damage and stance uncharged and charged, and with the Godfrey Icon (only the charged one changes)",
      weapon: "Marais Executioner's Sword",
      ash: "Lion's Claw",
      variant: "Uncharged",
      extra: ({ steps }) => {
        expect(totalsOf(steps)).toEqual([2238, 25.85]);
        expect(variantsOf("Marais Executioner's Sword")).toEqual(["Uncharged", "Charged"]);
      },
    },
    {
      name: "the Marais Executioner's Sword's skill charged",
      note: "Its fixed Eochaid's Dancing Blade. Tested in game on a +10 with 99 in every stat on the training dummy, damage and stance uncharged and charged, and with the Godfrey Icon (only the charged one changes)",
      weapon: "Marais Executioner's Sword",
      ash: "Lion's Claw",
      variant: "Charged",
      extra: ({ steps }) => expect(totalsOf(steps)).toEqual([3262, 39.05]),
    },
    {
      name: "the Marais Executioner's Sword's skill uncharged with the Godfrey Icon",
      note: "Its fixed Eochaid's Dancing Blade. Tested in game on a +10 with 99 in every stat on the training dummy, damage and stance uncharged and charged, and with the Godfrey Icon (only the charged one changes)",
      weapon: "Marais Executioner's Sword",
      ash: "Lion's Claw",
      variant: "Uncharged",
      buffs: ["Godfrey Icon"],
      extra: ({ steps }) => expect(totalsOf(steps)).toEqual([2238, 25.85]),
    },
    {
      name: "the Marais Executioner's Sword's skill charged with the Godfrey Icon",
      note: "Its fixed Eochaid's Dancing Blade. Tested in game on a +10 with 99 in every stat on the training dummy, damage and stance uncharged and charged, and with the Godfrey Icon (only the charged one changes)",
      weapon: "Marais Executioner's Sword",
      ash: "Lion's Claw",
      variant: "Charged",
      buffs: ["Godfrey Icon"],
      extra: ({ steps }) => expect(totalsOf(steps)).toEqual([3746, 39.05]),
    },
  ]);

  ng1DummyCases([
    {
      name: "the Marais Executioner's Sword's skill on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-58-08, +10, one handed). Tapped, four casts: its release (40001) 17 frames into 40000 (17 here); 139 ×7 with 16.5 stance then 0.82-0.83 each, 495 with 2.2 and 654 with 2.2, 27, 34-35, 43, 50-51, 59, 66-67, 74-75, 82-83 and 122-123 frames into 40001 (46-142 after L2; 26 to 82 and 120 here, the last its window's start), 13 stamina and 13 more for the 654, 15 FP. Recast 159 frames into 40001 with L2 pressed early (160 here); rolled out 94 frames into 40001, before the 654, which didn't hit (its early roll, 94 here), and 156 after it (156). Held, four casts: 175 ×10 with 16.5 then 1.65 each, 650 with 2.2 and 701 with 5.5, 92-94 to 163-164, 169-170 and 204-205 frames into 40000 (92 to 164, 170 and 204 here), 15 stamina and 15 more for the 701, 15 FP. Rolled out at 179, before the 701, which didn't hit (its early roll, 180 here), and 240 after it (243 by wall clock: the logger skipped frames; 244 here); recast 245 frames into the last (~248 by wall clock; 248 here)",
      weapon: "Marais Executioner's Sword",
      ash: { ash: "Eochaid's Dancing Blade", followUp: "Uncharged" },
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
      earlyRolls: [[111]],
      rolls: [173],
      and: [
        {
          weapon: "Marais Executioner's Sword",
          ash: { ash: "Eochaid's Dancing Blade", followUp: "Charged" },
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
          earlyRolls: [[180]],
          rolls: [244],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "the Crystal Sword's skill",
      note: "Its fixed Spinning Slash chain. Tested in game on a Crystal Sword +10 with 99 in every stat on the training dummy: 681 with 14.5 stance, then 337 with 4.5 and 719 with 14.5",
      weapon: "Crystal Sword",
      ash: "Lion's Claw",
      exactHits: [[681], [337, 719]],
      stances: [[14.5], [4.5, 14.5]],
      extra: () => expect(variantsOf("Crystal Sword")).toEqual([undefined]),
    },
  ]);

  inGameCases([
    {
      name: "Solitary Moon Slash",
      note: "The Greatsword of Solitude's fixed skill, a chain. Tested in game on a +10 with 99 in every stat on the training dummy: 324 and 993, then 1299 (its startup stagger adds stance, 5.5 here)",
      weapon: "Greatsword of Solitude",
      ash: "Lion's Claw",
      exactHits: [
        [324, 993],
        [0, 1299],
      ],
      stances: [
        [5.5, 11],
        [5.5, 27.5],
      ],
      extra: () => expect(variantsOf("Greatsword of Solitude")).toEqual([undefined]),
    },
  ]);

  ng1DummyCases([
    {
      name: "Solitary Moon Slash on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-52-21, +10, one handed, six casts): #1's swing 310 with 5.5 stance and wave 993 with 11 (logged together, 1303, twice) 70-72 frames after L2 (68 and 70 here), 34 stamina; the R2 follow-up 82 frames after #1's animation started, pressed early (82 here), 17 stamina then 29 (46), 1299 with 27.5 70-71 frames after R2 (66 here: its window's start, the swing reaching the dummy 4-5 frames in); L2 again 142 frames into #2 (142). Rolled out 102 frames into #1 and 104 into #2, the latter mashed (102 and 104 here)",
      weapon: "Greatsword of Solitude",
      ash: "Lion's Claw",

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
    },
  ]);

  inGameCases([
    {
      name: "Alabaster Lords' Pull",
      note: "Its fixed skill hits with the thrust and one of its rings (the outer one). Tested in game on a +10 with 99 in every stat on the training dummy: 1726 with 25.5 stance.",
      weapon: "Alabaster Lord's Sword",
      ash: "Lion's Claw",
      exactHits: [[706, 1020]],
      stances: [[5.5, 20]],
      extra: () => expect(variantsOf("Alabaster Lord's Sword")).toEqual([undefined]),
    },
  ]);

  ng1DummyCases([
    {
      name: "Alabaster Lords' Pull on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-46-45, two casts, +10, one handed): the thrust 864 with 5.5 stance 68 frames after L2 (67 here) and the ring 1070 with 20 stance at 116 (115 here), 27 stamina then 6 with the ring's 15 FP; held L2 changed nothing. An R2 pressed 133 frames after L2 came out at 165 and did 933 with 13.75 stance (9 stamina); a roll mashed from 113 came out at 155",
      weapon: "Alabaster Lord's Sword",
      ash: "Lion's Claw",
      hits: [
        [
          [864, 5.5],
          [1070, 20],
        ],
      ],
      hitFrames: [[67, 115]],
      stamina: [33],
      rolls: [155],
      earliest: [{ attack: "R1/R2", time: 165 }],
    },
  ]);

  ng1DummyCases([
    {
      name: "Ghostflame Ignition on the NG+1 dummy with negations",
      note: "Retested on the NG+1 dummy with its negations (log 2026-11-28 20-48-40, +10, one handed): the flare's ticks 212 with 1.5 stance and 120 frost, until its second tick gave Frostbite (25514, a tenth of the dummy's HP plus 30). Then, with Frostbite's ×1.2: ticks 254, the explosion 816 with 4; the R1 follow-up's swing and explosion 1789 together with 10.5 (88 into the skill's animation), its ground fire 284 ten times from 89 every ~31; the R2's explosion 1231 with 11 (its swing does no damage). Stamina 14, then 9 for either follow-up",
      weapon: "Death's Poker",
      ash: { ash: "Ghostflame Ignition", followUp: "R1" },
      floorDamage: true,
      // Before Frostbite
      hits: [[null, [212, 1.5], null], null],
      and: [
        {
          weapon: "Death's Poker",
          ash: { ash: "Ghostflame Ignition", followUp: "R1" },
          buffs: ["Frostbite"],
          floorDamage: true,
          hits: [
            [
              [0, 5.5],
              [254, 1.5],
              [816, 4],
            ],
            // The swing and explosion together 902 + 887
            [
              [902, 5.5],
              [887, 5],
              [284, 0],
            ],
          ],
          stamina: [14, 9],
        },
        {
          weapon: "Death's Poker",
          ash: { ash: "Ghostflame Ignition", followUp: "R2" },
          buffs: ["Frostbite"],
          floorDamage: true,
          hits: [
            [
              [0, 5.5],
              [254, 1.5],
              [816, 4],
            ],
            [
              [0, 5.5],
              [1231, 11],
            ],
          ],
          stamina: [14, 9],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "Ghostflame Ignition",
      note: "The Death's Poker's fixed skill, without a follow-up. Tested in game on a +10 with 99 in every stat on the training dummy: 1504 (4 ticks of 209 and the explosion 668), 15.5 stance (the thrust 5.5), and about 660 frost (665 here: the thrust's 65, 120 a tick, and 120). Offered only with its follow-ups. Retested in NG+1 with er-logger (2026-11-22; the dummy's defense 144.4): ticks of 202, the explosion 648, the R1's swing and explosion 1453 together (749 and 704 here), its ground fire 225 ten times, the R2's explosion 977, all as calculated. Timing from each animation's start (the calculator adds 2 frames before it): the thrust 52, the flare's ticks 57-58, 83, 107, 132, its explosion 156 (153 on a second cast); the R1 (from 88 after the skill's animation starts) swing and explosion both 58, its ground fire 89 then every 31; the R2's swing 46, explosion 51",
      weapon: "Death's Poker",
      ash: "Lion's Claw",
      sumChains: true,
      finalValue: 1504,
      attackStance: 15.5,
      attackStatus: { [AttackPowerType.FROST]: 665 },
      hitFrames: [[54, 58, 157]],
      prefix: ["hitFrames"],
      extra: (context) => {
        hasHitTimes(context);
        // Offered only with its follow-ups
        expect(
          getAshAttacks(getWeapon("Death's Poker"), "Lion's Claw", false, 0.5, true).map(
            ({ variant }) => variant?.short,
          ),
        ).toEqual(["with R1 follow-up", "with R2 follow-up"]);
      },
    },
    {
      name: "Ghostflame Ignition with the R1 follow-up",
      note: "The Death's Poker's fixed skill, without a follow-up. Tested in game on a +10 with 99 in every stat on the training dummy: 1504 (4 ticks of 209 and the explosion 668), 15.5 stance (the thrust 5.5), and about 660 frost (665 here: the thrust's 65, 120 a tick, and 120). Offered only with its follow-ups. Retested in NG+1 with er-logger (2026-11-22; the dummy's defense 144.4): ticks of 202, the explosion 648, the R1's swing and explosion 1453 together (749 and 704 here), its ground fire 225 ten times, the R2's explosion 977, all as calculated. Timing from each animation's start (the calculator adds 2 frames before it): the thrust 52, the flare's ticks 57-58, 83, 107, 132, its explosion 156 (153 on a second cast); the R1 (from 88 after the skill's animation starts) swing and explosion both 58, its ground fire 89 then every 31; the R2's swing 46, explosion 51 With the R1 follow-up: 5318 with 26 stance, and about 2000 frost as it decays (2095 here)",
      weapon: "Death's Poker",
      ash: "Lion's Claw",
      variant: "with R1 follow-up",
      sumChains: true,
      finalValue: 5318,
      attackStance: 26,
      attackStatus: { [AttackPowerType.FROST]: 2095 },
      cycles: [88, 98],
      hitFrames: [null, [56, 60, 91]],
      prefix: ["hitFrames"],
      extra: hasHitTimes,
    },
    {
      name: "Ghostflame Ignition with the R2 follow-up",
      note: "The Death's Poker's fixed skill, without a follow-up. Tested in game on a +10 with 99 in every stat on the training dummy: 1504 (4 ticks of 209 and the explosion 668), 15.5 stance (the thrust 5.5), and about 660 frost (665 here: the thrust's 65, 120 a tick, and 120). Offered only with its follow-ups. Retested in NG+1 with er-logger (2026-11-22; the dummy's defense 144.4): ticks of 202, the explosion 648, the R1's swing and explosion 1453 together (749 and 704 here), its ground fire 225 ten times, the R2's explosion 977, all as calculated. Timing from each animation's start (the calculator adds 2 frames before it): the thrust 52, the flare's ticks 57-58, 83, 107, 132, its explosion 156 (153 on a second cast); the R1 (from 88 after the skill's animation starts) swing and explosion both 58, its ground fire 89 then every 31; the R2's swing 46, explosion 51 With the R2 follow-up: 2483 with 32 stance (the R2's swing 5.5), and about 860 frost (875 here)",
      weapon: "Death's Poker",
      ash: "Lion's Claw",
      variant: "with R2 follow-up",
      sumChains: true,
      finalValue: 2483,
      attackStance: 32,
      attackStatus: { [AttackPowerType.FROST]: 875 },
      hitFrames: [null, [48, 52]],
      prefix: ["hitFrames"],
      extra: hasHitTimes,
    },
  ]);

  inGameCases([
    {
      name: "Wave of Gold",
      note: "The Sacred Relic Sword's fixed skill hits once. Tested in game on a +10 with 99 in every stat on the training dummy: 1483 with 6 stance.",
      weapon: "Sacred Relic Sword",
      ash: "Lion's Claw",
      exactHits: [[1483]],
      stances: [[6]],
      extra: () => expect(variantsOf("Sacred Relic Sword")).toEqual([undefined]),
    },
  ]);

  ng1DummyCases([
    {
      name: "Wave of Gold on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 21-00-26, +10, one handed, four casts): the wave 2002 with 6 stance each time, 88-90 frames into the animation by the clock (88 here: a bullet, approximate), 90-92 after L2 (90), 75 stamina at 88 (88), 42 FP. Mashed, recast 180 frames after the last cast's animation started (182 here); rolled out 157 frames into the last cast, mashed (158 here). The first recast, L2 pressed 198 frames in, isn't a cycle; neither is the third cast, which ran to its end (217 frames) after L2 mashed only in its first 58",
      weapon: "Sacred Relic Sword",
      ash: "Wave of Gold",

      hits: [[[2002, 6]]],
      hitFrames: [[90]],
      stamina: [75],
      cycles: [182],
      rolls: [158],
    },
  ]);

  inGameCases([
    {
      name: "Establish Order",
      note: "The Golden Order Greatsword's fixed skill, a chain. Tested in game on a +10 with 99 in every stat on the training dummy: 977, then 531 and one holy bullet of 1466 (of three alternatives), 2974 in all",
      weapon: "Golden Order Greatsword",
      ash: "Lion's Claw",
      sumChains: true,
      exactHits: [[977], [531, 1466]],
      stances: [[19.25], [8.25, 9.9]],
      extra: () =>
        expect(
          getAshAttacks(getWeapon("Golden Order Greatsword"), "Lion's Claw", false, 0.5, true).map(
            ({ variant }) => variant?.short,
          ),
        ).toEqual([undefined]),
    },
  ]);

  ng1DummyCases([
    {
      name: "Establish Order on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-50-57, +10, one handed, three casts): #1's explosion 1317 with 19.25 stance 87 frames after L2 (87 here: it grows to 4 m over 0.06 s, HIT_TIME_FITS), 31 stamina; #2 100 frames after #1's animation started with L2 pressed early (100 here), its swing 619 with 8.25 and wave 1979 with 9.9, 64-66 and 95-96 frames after its press (65, 96 here), 13 and 17 stamina. Rolled out 123 frames into #1 and 150 into #2, not mashed (126 and 153 here: the game's at least 3 frames earlier, in-game-tests.md)",
      weapon: "Golden Order Greatsword",
      ash: "Lion's Claw",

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
    },
  ]);

  inGameCases([
    {
      name: "Needle Piercer",
      note: "Leda's Sword's fixed skill. Tested in game on a +10 with 99 in every stat on the training dummy: the thrust 448, then 10 needles, all of which can hit, 157 each (1570 with 11 stance)",
      weapon: "Leda's Sword",
      ash: "Lion's Claw",
      exactHits: [[448, ...Array(10).fill(157)]],
      stances: [[8.25, ...Array(10).fill(1.1)]],
    },
  ]);

  ng1DummyCases([
    {
      name: "Needle Piercer on the NG+1 dummy",
      note: "Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 20-23-02, two casts, the second a mashed recast): the thrust 455 with 8.25 stance, 70 frames into the animation (68 here), then 9 of the 10 needles both times, 182 with 1.1 each, 101-107 frames in (103 here, fitted), 36 stamina at its window (67-68 frames in), and the recast 128 frames after the last. Rolled out 123 frames in, on B's release (not buffered: 106 here, untested)",
      weapon: "Leda's Sword",
      ash: "Needle Piercer",
      hits: [[[455, 8.25], ...Array(10).fill([182, 1.1])]],
      stamina: [36],
      hitFrames: [[70, ...Array(10).fill(105)]],
      cycles: [128],
      rolls: [108],
    },
  ]);

  inGameCases([
    {
      name: "the Sword of Light's skill",
      note: "Its fixed Light: 16 bolts, at most 5 of which hit, with the ×1.2 holy its effect puts on the player. Tested in game on a Sword of Light +10 with 99 in every stat on the training dummy: 298 a bolt.",
      weapon: "Sword of Light",
      ash: "Lion's Claw",
      exactHits: [Array(5).fill(298)],
      stances: [Array(5).fill(5)],
      extra: () => expect(variantsOf("Sword of Light")).toEqual([undefined]),
    },
  ]);

  ng1DummyCases([
    {
      name: "the Sword of Light's skill on the NG+1 dummy with Darkness",
      note: "Retested on a +10, one handed, on the NG+1 dummy with Darkness's debuff on it (log 2026-11-28 19-55-51, two casts): 468 a bolt with 5 stance (×1.2 for the debuff, on top of Light's own ×1.2), 4 bolts then 5; 24 stamina at once, 37 frames in (its first volley's 8 windows, 3 each); the bolts 50, 93, 97 and 105 frames into the animation, then 59, 92, 98, 102 and 105 (fitted: one from the first volley, the rest from the second); recast 260 frames after the last with L2 mashed (fitted: its L2 cancel says 271), and a roll 199 frames in with B mashed (fitted: 209)",
      weapon: "Sword of Light",
      ash: "Light",
      buffs: ["Darkness"],
      hits: [Array(5).fill([468, 5])],
      stamina: [24],
      hitFrames: [[56, 94, 100, 104, 107]],
      cycles: [260],
      rolls: [199],
    },
  ]);

  inGameCases([
    {
      name: "Mists of Slumber",
      note: "The Sword of St. Trina's skill puts a sleep buff on it (1881: 20 a hit). Tested in game on a +10 with 99 in every stat on the training dummy: 907 with 6.5 stance, and about 241 sleep at once: the swing's 86 (its own 66 and the buff's 20) and its cloud's 156 (90 and the sword's 66), 242 here",
      weapon: "Sword of St. Trina",
      ash: "Lion's Claw",
      exactHits: [[907, 0]],
      stances: [[6.5, 0]],
      statuses: { [AttackPowerType.SLEEP]: [[86, 156]] },
      extra: () => expect(variantsOf("Sword of St. Trina")).toEqual([undefined]),
    },
  ]);

  ng1DummyCases([
    {
      name: "Mists of Slumber on the NG+1 dummy",
      note: "Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 20-00-33, two casts): 884 with 6.5 stance and 86 sleep, the cloud's 156 sleep 3 frames later (the second cast's swing put the dummy to sleep, so its cloud did nothing), 37 stamina at its window (78 frames in), the swing 80 and 79-80 frames into the animation (79 here), the cloud 83; recast 157-158 frames after the last, buffered (159 here), and a buffered roll 122-123 frames in (123 here). Again in log 2026-11-28 20-03-36, from further away: the swing missed, the cloud's 156 sleep 115 frames in, 37 stamina at 78",
      weapon: "Sword of St. Trina",
      ash: "Mists of Slumber",
      status: [AttackPowerType.SLEEP],
      hits: [
        [
          [884, 6.5, 86],
          [0, 0, 156],
        ],
      ],
      stamina: [37],
      hitFrames: [[81, 85]],
      cycles: [159],
      rolls: [123],
    },
  ]);

  inGameCases([
    {
      name: "Mists of Eternal Sleep",
      note: "The Velvet Sword of St. Trina's skill puts a sleep buff on it (20001031: 15 a hit) and releases a cloud. Tested in game on a +10 with 99 in every stat on the training dummy: the swing 863 with 6.5 stance, and the cloud 112 sleep (70 and the sword's own 42)",
      weapon: "Velvet Sword of St. Trina",
      ash: "Lion's Claw",
      exactHits: [[863, 0]],
      stances: [[6.5, 0]],
      statuses: { [AttackPowerType.SLEEP]: [[57, 112]] },
      extra: () => expect(variantsOf("Velvet Sword of St. Trina")).toEqual([undefined]),
    },
  ]);

  ng1DummyCases([
    {
      name: "Mists of Eternal Sleep on the NG+1 dummy",
      note: "Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 20-01-20, three casts): 846 with 6.5 stance and 57 sleep, the cloud's 112 sleep 3 frames later (the second cast's cloud put the dummy to sleep, so the third's did nothing), 38 stamina at its window (78 frames in; the first cast's wasn't logged), the swing 80-81 frames into the animation (79 here), the cloud 83; recast 157-158 frames after the last (159 here), and a buffered roll 122-123 frames in (123 here). Again in log 2026-11-28 20-03-36, from further away: the swing missed, the cloud's 112 sleep 110 frames in, 38 stamina at 78",
      weapon: "Velvet Sword of St. Trina",
      ash: "Mists of Eternal Sleep",
      status: [AttackPowerType.SLEEP],
      hits: [
        [
          [846, 6.5, 57],
          [0, 0, 112],
        ],
      ],
      stamina: [38],
      hitFrames: [[81, 85]],
      cycles: [159],
      rolls: [123],
    },
  ]);

  inGameCases([
    {
      name: "the Stone-Sheathed Sword's skill R1",
      note: "Its fixed Square Off. Tested in game on a Stone-Sheathed Sword +25 with 99 in every stat on the training dummy: the R1 1032 with 30 stance, the R2 1239 with 40",
      weapon: "Stone-Sheathed Sword",
      ash: "Lion's Claw",
      variant: "R1",
      exactHits: [[1032]],
      stances: [[30]],
      extra: () => expect(variantsOf("Stone-Sheathed Sword")).toEqual(["R1", "R2"]),
    },
    {
      name: "the Stone-Sheathed Sword's skill R2",
      note: "Its fixed Square Off. Tested in game on a Stone-Sheathed Sword +25 with 99 in every stat on the training dummy: the R1 1032 with 30 stance, the R2 1239 with 40",
      weapon: "Stone-Sheathed Sword",
      ash: "Lion's Claw",
      variant: "R2",
      exactHits: [[1239]],
      stances: [[40]],
    },
  ]);

  inGameCases([
    {
      name: "Unblockable Blade",
      note: "The Coded Sword's fixed skill. Tested in game on a Coded Sword (fully upgraded) with 99 in every stat on the training dummy: one hit of 1269 with 30 stance",
      weapon: "Coded Sword",
      ash: "Lion's Claw",
      exactHits: [[1269]],
      stances: [[30]],
      extra: () => expect(variantsOf("Coded Sword")).toEqual([undefined]),
    },
    {
      name: "the Cipher Pata's Unblockable Blade",
      note: "The Cipher Pata's, also right in game fully upgraded with 99 in every stat: 1358 with 30 stance",
      weapon: "Cipher Pata",
      ash: "Lion's Claw",
      steps: [[1358]],
      stances: [[30]],
      roundStance: true,
    },
  ]);

  ng1DummyCases([
    {
      name: "Unblockable Blade on the NG+1 dummy",
      note: "Retested on the Coded Sword +10, one handed, on the NG+1 dummy (log 2026-11-28 19-22-22): 1714 with 30 stance and 29 stamina at its window, the hit 64-65 frames into its animation (63 here), mashed recast 127 frames apart (its L2 window 127 frames in here), rolled out 112 frames into the recast (113 here)",
      weapon: "Coded Sword",
      ash: "Lion's Claw",
      hits: [[[1714, 30]]],
      stamina: [29],
      hitFrames: [[65]],
      cycles: [129],
      rolls: [113],
    },
  ]);

  inGameCases([
    {
      name: "the Miquellan Knight's Sword's skill",
      note: "Its fixed Sacred Blade. Tested in game on a Miquellan Knight's Sword +10 with 99 in every stat on the training dummy: the slash 394 with 5 stance (with the skill's 90 holy buff), the projectile 939 with 13",
      weapon: "Miquellan Knight's Sword",
      ash: "Lion's Claw",
      exactHits: [[394, 939]],
      stances: [[5, 13]],
      extra: () => expect(variantsOf("Miquellan Knight's Sword")).toEqual([undefined]),
    },
  ]);

  inGameCases([
    {
      name: "the Sword of Darkness's skill",
      note: "Its fixed Darkness. Tested in game on a Sword of Darkness +10 with 99 in every stat on the training dummy: one hit of 1578 with 20 stance",
      weapon: "Sword of Darkness",
      ash: "Lion's Claw",
      exactHits: [[1578]],
      stances: [[20]],
      extra: () => expect(variantsOf("Sword of Darkness")).toEqual([undefined]),
    },
  ]);

  ng1DummyCases([
    {
      name: "the Sword of Darkness's skill on the NG+1 dummy",
      note: "Retested on a +10, one handed, on the NG+1 dummy (log 2026-11-28 19-55-04, three casts): 2130 with 20 stance, then 2556 and 2556 (×1.2: the first cast's hit put its debuff, 20000990, ×1.2 holy for 60s, on the dummy), 30 stamina at its window (93 frames in), the hit 138, 142 and 144 frames into the animation (141 here: it flies); recast 261 and 260 frames after the last (260 here, fitted: its L2 cancel says 271), and rolled out 206 frames in, pressed at 202 (199 here, fitted with Light's roll, the same animation's: its roll cancel says 209)",
      weapon: "Sword of Darkness",
      ash: "Darkness",
      hits: [[[2130, 20]]],
      stamina: [30],
      hitFrames: [[143]],
      cycles: [260],
      rolls: [199],
      and: [
        {
          weapon: "Sword of Darkness",
          ash: "Darkness",
          buffs: ["Darkness"],
          damages: [[2556]],
        },
      ],
    },
  ]);

  inGameCases([
    {
      name: "the Rotten Crystal Sword's skill",
      note: "Its fixed Spinning Slash chain. Tested in game on a Rotten Crystal Sword +10 with 99 in every stat on the training dummy: 647, then 319 and 683, with 14.5, 4.5, and 14.5 stance and 32.5, 25, and 35 scarlet rot",
      weapon: "Rotten Crystal Sword",
      ash: "Lion's Claw",
      exactHits: [[647], [319, 683]],
      stances: [[14.5], [4.5, 14.5]],
      statuses: { [AttackPowerType.SCARLET_ROT]: [[32], [25, 35]] },
      extra: () => expect(variantsOf("Rotten Crystal Sword")).toEqual([undefined]),
    },
  ]);

  inGameCases([
    {
      name: "Moon-and-Fire Stance R1 chain",
      note: "Rellana's Twin Blades' fixed skill. Tested in game on a +10 with 99 in every stat on the training dummy: the R1 chain 254, 261, and two moons of 420, then 267, 274, and two of 420, then 288 and 689; the R2 76 three times, its fireballs 473, 489, and 554, and a flame pillar 219, which can hit several times (one counted, with a note) Its R1 chain chained as fast as possible (60 fps): first hits at 1526, 1585, 1672, then 1801 (each step at its R1 cancel, then L2 and the stance's R1 again; the repeat 3 frames sooner)",
      weapon: "Rellana's Twin Blades",
      ash: "Lion's Claw",
      variant: "R1 chain",
      sumChains: true,
      exactHits: [
        [254, 261, 420, 420],
        [267, 274, 420, 420],
        [288, 689],
      ],
      attackNote: false,
      extra: () => {
        expect(variantsOf("Rellana's Twin Blades")).toEqual(["R1 chain", "R2"]);
        const r1Chain = getAshAttacks(
          getWeapon("Rellana's Twin Blades"),
          "Lion's Claw",
          false,
        ).find(({ variant }) => variant?.short === "R1 chain")!.ash;
        if (!("attack" in r1Chain)) throw new Error(r1Chain.unavailableReason);
        const frames = (seconds: number) => Math.round(seconds * 60);
        const r1Steps = r1Chain.attack.stepTimes!;
        const r1Cycles = r1Chain.attack.cycleTimes!;
        const firstHit = (i: number) =>
          r1Cycles.slice(0, i).reduce((sum, time) => sum + time, 0) + r1Steps[i].hits[0];
        expect([1, 2].map((i) => frames(firstHit(i) - firstHit(0)))).toEqual([58, 146]);
        expect(frames(r1Cycles.reduce((sum, time) => sum + time, 0))).toBe(278);
      },
    },
    {
      name: "Moon-and-Fire Stance R2",
      note: "Rellana's Twin Blades' fixed skill. Tested in game on a +10 with 99 in every stat on the training dummy: the R1 chain 254, 261, and two moons of 420, then 267, 274, and two of 420, then 288 and 689; the R2 76 three times, its fireballs 473, 489, and 554, and a flame pillar 219, which can hit several times (one counted, with a note)",
      weapon: "Rellana's Twin Blades",
      ash: "Lion's Claw",
      variant: "R2",
      sumChains: true,
      exactHits: [[76, 76, 76, 473, 489, 554, 219]],
      attackNote: "Counts one hit of its flame pillars, which can hit several times",
    },
  ]);

  ng1DummyCases([
    {
      name: "Moon-and-Fire Stance on the NG+1 dummy",
      note: "Retested on a +10 on the NG+1 dummy (log 2026-11-28 20-23-37, six R1 chains and two R2s, each from the stance's hold): every hit's damage and stance as here. Stamina 40, 40, 20 and 50, in drops of 10 (the R2's 10, 10, 10, 5, 10, 5). Frames into each step's animation (here from the press: R1 #1's opening is 20, the R2's 24, the other steps' 2): R1 #1's blades 37-38 and 61-62, moons 38-39 and 60-61 (36, 58, 38, 60 here); #2's blades 24-25 and 55, moons 23-24 and 54-55 (22, 52, 24, 54); #3's 41-44 and 43-45 (42, 44). #2 starts 71 frames after #1 (72), #3 66-69 after #2 (68), an R1 out of #3 87-88 into it (88). The R2's swings 36, ~76 and ~123 (32, 68, 116: late in their windows), tornadoes 35, 69 and ~119 (34, 70, 118; ~ by game time, as the log's frame count lagged), and an R2 out of it ~156 in (160). Its flame pillar hit once in one cast, 227 frames in, twice in the other, 180 and 239 (202 here, from its bullets). Rolls came on B's release, so are untested",
      weapon: "Rellana's Twin Blades",
      ash: { ash: "Moon-and-Fire Stance", followUp: "R1 chain" },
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
      earliest: [
        { attack: null, time: 90 },
        { attack: null, time: 68 },
        { attack: "R1/R2", time: 88 },
      ],
      and: [
        {
          weapon: "Rellana's Twin Blades",
          ash: { ash: "Moon-and-Fire Stance", followUp: "R2" },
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
        },
      ],
    },
  ]);

  const GIDEON: Enemy = {
    defense: [105.5, 139.1, 129.5, 103.1, 110.3],
    negation: [25.5, 24.6, 19.2, 20.5, 17.8],
    physicalNegation: { standard: 25.5, strike: 26.5, slash: 23.6, pierce: 23.6 },
  };
  inGameCases([
    {
      name: "Golden Crux",
      note: "The Greatsword of Damnation's fixed skill: a chain of its thrust and bullet, and a version of its grab, which only NPCs take. Tested in game on a +10 with 99 in every stat: on the training dummy 1137 then 1386 (16.5 stance each); on Sir Gideon Ofnir (the Ashen Capital's) the grab 1810. With the Dagger Talisman (er-logger, 2026-11-25, on Gideon): 2085 (2519 while he was unaware, ×1.2 not modeled), hitting 189 and 190 frames after L2 (wall clock), L2 again 446 frames after the last L2's animation started",
      weapon: "Greatsword of Damnation",
      ash: "Lion's Claw",
      variant: "Golden Crux",
      exactHits: [[1137], [1386]],
      stances: [[16.5], [16.5]],
      extra: () => expect(variantsOf("Greatsword of Damnation")).toEqual(["Golden Crux", "NPC"]),
    },
    {
      name: "Golden Crux's grab on Sir Gideon Ofnir",
      note: "The Greatsword of Damnation's fixed skill: a chain of its thrust and bullet, and a version of its grab, which only NPCs take. Tested in game on a +10 with 99 in every stat: on the training dummy 1137 then 1386 (16.5 stance each); on Sir Gideon Ofnir (the Ashen Capital's) the grab 1810. With the Dagger Talisman (er-logger, 2026-11-25, on Gideon): 2085 (2519 while he was unaware, ×1.2 not modeled), hitting 189 and 190 frames after L2 (wall clock), L2 again 446 frames after the last L2's animation started Gideon's defense in NG, or NG+1",
      weapon: "Greatsword of Damnation",
      ash: "Lion's Claw",
      variant: "NPC",
      enemy: GIDEON,
      hitFrames: [[190]],
      prefix: ["hitFrames"],
      extra: ({ attack, steps }) => {
        expect(steps[0][0].hit.damage).toBe(1810);
        const [grab] = attack.stepTimes!;
        expect(grab.hitTimes).toBeDefined();
        expect(Math.round(grab.cycle! * 60)).toBe(446);
      },
    },
    {
      name: "Golden Crux's grab on Sir Gideon Ofnir in NG+1 with the Dagger Talisman",
      note: "The Greatsword of Damnation's fixed skill: a chain of its thrust and bullet, and a version of its grab, which only NPCs take. Tested in game on a +10 with 99 in every stat: on the training dummy 1137 then 1386 (16.5 stance each); on Sir Gideon Ofnir (the Ashen Capital's) the grab 1810. With the Dagger Talisman (er-logger, 2026-11-25, on Gideon): 2085 (2519 while he was unaware, ×1.2 not modeled), hitting 189 and 190 frames after L2 (wall clock), L2 again 446 frames after the last L2's animation started Gideon's defense in NG, or NG+1",
      weapon: "Greatsword of Damnation",
      ash: "Lion's Claw",
      variant: "NPC",
      buffs: ["Dagger Talisman"],
      enemy: { ...GIDEON, defense: [126.6, 166.9, 155.4, 123.7, 132.4] },
      extra: ({ steps }) => expect(steps[0][0].hit.damage).toBe(2084),
    },
  ]);

  ng1DummyCases([
    {
      name: "Golden Crux on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-51-31, +10, one handed, three casts): #1 1456 with 16.5 stance 86 frames after L2 (84 here, its window's start), 38 stamina; its end 89 frames into its animation, L2 pressed or not; #2 104-105 frames after #1's animation started with L2 pressed early (105 here), 1798 with 16.5, 76-77 frames after its press (76: its spikes grow to 4.5 m over 0.06 s, HIT_TIME_FITS), 19 stamina. #1 again 174 frames into #2 (176 here); rolled out of #1's end 143 frames into #1 (143)",
      weapon: "Greatsword of Damnation",
      ash: "Lion's Claw",

      hits: [[[1456, 16.5]], [[1798, 16.5]]],
      hitFrames: [[84], [76]],
      stamina: [38, 19],
      cycles: [105, 176],
      rolls: [143, 102],
    },
  ]);

  inGameCases([
    {
      name: "Savage Claws on the Beast Claw",
      note: "Tested in game on the Beast Claw (fully upgraded) with 99 in every stat on the training dummy: 325, 330, 289, 294, 299, and 442, with 4, 4, 2, 2, 2, and 8 stance and 26 blood loss each (er-logger, 2026-11-23: every hit 26, the game's 60% of 45 in 32-bit floats rounding down). Also on a Quality Beast Claw +25, one-handed, on the NG+1 dummy (144.4; er-logger 2026-11-27 20-16-27): 397, 403, 353, 359, 365, and 540, same stance and blood loss, in the windows opening at animation frames 34, 48, 64, 82, 104, and 142 (stamina at 34, 36 frames after L2), and the recast's animation started 191 frames after the first L2 (190 here). The dummy took slash ×1.1 by then (its negations were set in the mod on 2026-11-26)",
      weapon: "Beast Claw",
      ash: "Savage Claws",
      stepLimit: 1,
      exactHits: [[325, 330, 289, 294, 299, 442]],
      stances: [[4, 4, 2, 2, 2, 8]],
      bleeds: [Array(6).fill(26)],
    },
    {
      name: "Savage Claws on the Quality Beast Claw",
      note: "Tested in game on the Beast Claw (fully upgraded) with 99 in every stat on the training dummy: 325, 330, 289, 294, 299, and 442, with 4, 4, 2, 2, 2, and 8 stance and 26 blood loss each (er-logger, 2026-11-23: every hit 26, the game's 60% of 45 in 32-bit floats rounding down). Also on a Quality Beast Claw +25, one-handed, on the NG+1 dummy (144.4; er-logger 2026-11-27 20-16-27): 397, 403, 353, 359, 365, and 540, same stance and blood loss, in the windows opening at animation frames 34, 48, 64, 82, 104, and 142 (stamina at 34, 36 frames after L2), and the recast's animation started 191 frames after the first L2 (190 here). The dummy took slash ×1.1 by then (its negations were set in the mod on 2026-11-26)",
      weapon: "Quality Beast Claw",
      ash: "Savage Claws",
      enemy: { defense: 144.4, physicalNegation: { slash: -10 } },
      stepLimit: 1,
      exactHits: [[397, 403, 353, 359, 365, 540]],
      stances: [[4, 4, 2, 2, 2, 8]],
      bleeds: [Array(6).fill(26)],
      hitFrames: [[36, 50, 66, 84, 106, 144]],
      prefix: ["hitFrames"],
      extra: ({ attack }) => {
        const [step] = attack.stepTimes!;
        expect(step.hitTimes).toBeDefined();
        expect(Math.round(step.cycle! * 60)).toBe(190);
      },
    },
  ]);

  inGameCases([
    {
      name: "Sacred Ring of Light",
      note: "Tested in game on a Scythe +25 with 99 in every stat on the training dummy: the swing 348 and the ring 620, with 5 and 3 stance. Mashed (er-logger, 2026-11-27 20-06-29, the Sacred Scythe +25: 406 and 911 a cast): the first cast (40000), then recasts going back and forth between 40010 and 40020, each starting 80, 52, and 64 frames after the last's press (+2). Each ring hits 47 frames after its window opens at point blank, during the next cast: 125, 97, and 109 after its press. The swing is logged 4-5, 0-1 and 2 frames after its window (70, 42, 54 here)",
      weapon: "Scythe",
      ash: "Sacred Ring of Light",
      attackProps: { repeatFrom: 1 },
      cycles: [80, 52, 64],
      hitFrames: [
        [70, 125],
        [42, 97],
        [54, 109],
      ],
      stepLimit: 1,
      exactHits: [[348, 620]],
      stances: [[5, 3]],
    },
  ]);

  inGameCases([
    {
      name: "Sacred Blade on a Longsword",
      note: "Tested in game at +25 with 99 in every stat on the training dummy (123.2 defense, no negation): on a Longsword the slash does 306 and the whole skill 1232; on a Sacred Longsword the projectile does 1020 and the whole skill 1375. The slash gets Sacred Blade's 90 holy weapon buff, added to the hit's holy attack before defenses. The breakdown shows the skill's own buff's attack power: a holy row of its 90 on a Longsword",
      weapon: "Longsword",
      ash: "Sacred Blade",
      hits: [306, null],
      total: 1232,
      extra: ({ build }) => {
        const holy = build.breakdown.find((row) => row.damageType === AttackPowerType.HOLY)!;
        expect([holy.buff, holy.total]).toEqual([90, 90]);
      },
    },
    {
      name: "Sacred Blade on a Sacred Longsword",
      note: "Tested in game at +25 with 99 in every stat on the training dummy (123.2 defense, no negation): on a Longsword the slash does 306 and the whole skill 1232; on a Sacred Longsword the projectile does 1020 and the whole skill 1375. The slash gets Sacred Blade's 90 holy weapon buff, added to the hit's holy attack before defenses.",
      weapon: "Sacred Longsword",
      ash: "Sacred Blade",
      hits: [null, 1020],
      total: 1375,
    },
    {
      name: "Sacred Blade on the Inseparable Sword",
      note: "The Inseparable Sword +10 (tested in game, damage and stance): 524 and 939, 18.5 stance",
      weapon: "Inseparable Sword",
      ash: "Sacred Blade",
      hits: [524, 939],
      finalValue: 1463,
      attackStance: 18.5,
    },
    {
      name: "Sacred Blade on a Sacred Uchigatana",
      note: "Mashed on a Sacred Uchigatana +25 (er-logger): each recast's animation starts 145-147 frames after the last one's",
      weapon: "Sacred Uchigatana",
      ash: "Sacred Blade",
      cycles: [147],
      prefix: ["cycles"],
    },
  ]);

  it("optimizes Sacred Blade like brute force", () => {
    // The optimizer agrees with brute force when hits' attack is added up before defenses
    const weapon = getWeapon("Sacred Longsword");
    const attack = getAshAttack(weapon, "Sacred Blade", false);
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

  ng1DummyCases([
    {
      name: "Sacred Blade on the Inseparable Sword on the NG+1 dummy",
      note: "Retested on the NG+1 dummy (log 2026-11-28 20-55-50, +10, one handed, two casts): the slash 610 with 5.5 stance and the projectile 1262 with 13, 67 and 69 frames into the animation (69 and 71 here, its windows' 68.7 and 70.7 after the animation's speed-ups: the game's 2 frames ahead of them, its stamina drop too, at 69), 69 and 71 after L2 (71 and 73 here), 30 stamina, 19 FP. Mashed, recast 147 frames after the first cast's animation started (147 here); rolled out 117 frames into the recast, B pressed 3 frames before (119 here)",
      weapon: "Inseparable Sword",
      ash: "Sacred Blade",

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
    },
  ]);

  it("counts a follow-up chosen with an Ash of War", () => {
    // Tested in game: a Standard Longsword +25's Ghostflame Call does 794 and with its R2 follow-up
    // 1533 with 99 in every stat on the training dummy. With the R2 chosen, both count.
    const longsword = getWeapon("Longsword");
    expect(getAshChoices().map(({ label }) => label)).toContain(
      "Ghostflame Call with R2 follow-up",
    );
    const build = (choice: string, attributes: Attributes) => {
      const result = getAshAttack(longsword, choice, false, 0.5, true);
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
    expect(getAshAttack(longsword, withFollowUp("Lion's Claw", "R2"), false, 0.5, true)).toEqual({
      unavailableReason: "No R2 follow-up to Lion's Claw",
    });
  });

  it("splits stances into their attacks", () => {
    const labels = getAshChoices().map(({ label }) => label);
    expect(labels).toContain("Unsheathe (R1)");
    expect(labels).toContain("Unsheathe (R2)");
    expect(labels).not.toContain("Unsheathe");
    // Also for a stance only one weapon has (Overhead Stance, the Great Katana's)
    expect(labels).toContain("Overhead Stance (R1)");
    expect(labels).toContain("Overhead Stance (R2)");
    const overhead = getAshAttack(
      getWeapon("Great Katana"),
      withFollowUp("Overhead Stance", "R2"),
      false,
    );
    if (!("attack" in overhead)) throw new Error(overhead.unavailableReason);
    expect(overhead.attack.steps[0]).toHaveLength(3);
    const katana = getWeapon("Uchigatana");
    const r2 = getAshAttack(katana, withFollowUp("Unsheathe", "R2"), false);
    if (!("attack" in r2)) throw new Error(r2.unavailableReason);
    expect(r2.attack.stepLabels).toEqual(["Unsheathe R2"]);
    // Stances without a chosen attack (e.g. a fixed skill) use their first
    const squareOff = getAshAttack(getWeapon("Longsword"), "Square Off", false);
    if (!("attack" in squareOff)) throw new Error(squareOff.unavailableReason);
    expect(squareOff.attack.stepLabels).toEqual(["Square Off R1"]);
  });

  it("only offers Ashes of War that do damage", () => {
    const labels = getAshChoices().map(({ label }) => label);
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

  it("offers Black Flame Tornado tapped and fully charged", () => {
    const labels = getAshChoices().map(({ label }) => label);
    expect(labels).toContain("Black Flame Tornado (Tap)");
    expect(labels).toContain("Black Flame Tornado (Fully charged)");
  });

  const blackFlameTotal = (steps: { hit: { damage: number; hpDamage?: { damage: number } } }[][]) =>
    steps[0].reduce(
      (sum, hit) => sum + Math.floor(hit.hit.damage) + (hit.hit.hpDamage?.damage ?? 0),
      0,
    );
  inGameCases([
    {
      name: "Black Flame Tornado tapped",
      note: "Tested in game: a Standard Twinblade +25 with 99 in every stat does 2881 tapped (two swings, 432 together, and the finisher) and 11905 fully charged (one swing, 5 loops, and the finisher) on the training dummy (74212 HP). Each bullet does 273 (loop) or 874 (finisher), and its black flame 21 × 75 (75.212 a tick: 11910 here, 5 more, with the 5 times 5 ticks land together; in game some land a frame apart)",
      weapon: "Twinblade",
      ash: { ash: "Black Flame Tornado", followUp: "Tap" },
      enemy: { defense: 123.2, hp: 74212 },
      extra: ({ steps }) => expect(blackFlameTotal(steps)).toBe(2881),
    },
    {
      name: "Black Flame Tornado fully charged",
      note: "Tested in game: a Standard Twinblade +25 with 99 in every stat does 2881 tapped (two swings, 432 together, and the finisher) and 11905 fully charged (one swing, 5 loops, and the finisher) on the training dummy (74212 HP). Each bullet does 273 (loop) or 874 (finisher), and its black flame 21 × 75 (75.212 a tick: 11910 here, 5 more, with the 5 times 5 ticks land together; in game some land a frame apart)",
      weapon: "Twinblade",
      ash: { ash: "Black Flame Tornado", followUp: "Fully charged" },
      enemy: { defense: 123.2, hp: 74212 },
      hpDamage: { label: "Black flame", damage: 9455 },
      extra: ({ steps }) => expect(blackFlameTotal(steps)).toBe(11910),
    },
    {
      name: "Black Flame Tornado tapped without the enemy's HP",
      note: "Tested in game: a Standard Twinblade +25 with 99 in every stat does 2881 tapped (two swings, 432 together, and the finisher) and 11905 fully charged (one swing, 5 loops, and the finisher) on the training dummy (74212 HP). Each bullet does 273 (loop) or 874 (finisher), and its black flame 21 × 75 (75.212 a tick: 11910 here, 5 more, with the 5 times 5 ticks land together; in game some land a frame apart) Without an enemy, black flame isn't counted, and the result says so",
      weapon: "Twinblade",
      ash: { ash: "Black Flame Tornado", followUp: "Tap" },
      extra: ({ build, steps }) => {
        const swing = Math.floor(steps[0][0].hit.damage);
        expect(Math.floor(build.finalValue)).toBe(874 + 2 * swing);
        expect(build.uncountedHpDamage).toEqual({
          label: "Black flame",
          rate: 0.001,
          ticks: 21,
          flat: 1,
          interval: 0.1,
          burn: true,
        });
      },
    },
  ]);

  const OMENKILLER: Enemy = { defense: 125.5 * 1.05, negation: [0, 20, 40, 20, 20], hp: 7813 };
  inGameCases([
    {
      name: "Black Flame Tornado tapped with the Scadutree Blessing",
      note: "Tested in game: Black Flame Tornado tapped with a Standard Halberd +0 at the Vagabond's starting stats, blessing +5, on a Scadu Altus Omenkiller in NG+3 with Radahn beaten (7,813 HP; 131.8 defenses, 40% fire negation): 272, its black flame 21 × 8 like without the blessing. Fully charged: 1,187, the swing 16, loops 8, finisher 72, and its 6 burns' 8.813 ticks 8 alone, 17 for two landing on the same frame, 26 for three: 1,059 (1,008 rounding each tick down). 1,211 here, every burn's ticks lined up (in game some land a frame apart)",
      weapon: "Halberd",
      upgrade: 0,
      attributes: { str: 14, dex: 13, int: 9, fai: 9, arc: 7 },
      ash: { ash: "Black Flame Tornado", followUp: "Tap" },
      enemy: OMENKILLER,
      scadutreeBlessingRate: scadutreeBlessingRates[5],
      finalValue: 272,
      hpDamage: { label: "Black flame", damage: 168 },
    },
    {
      name: "Black Flame Tornado fully charged with the Scadutree Blessing",
      note: "Tested in game: Black Flame Tornado tapped with a Standard Halberd +0 at the Vagabond's starting stats, blessing +5, on a Scadu Altus Omenkiller in NG+3 with Radahn beaten (7,813 HP; 131.8 defenses, 40% fire negation): 272, its black flame 21 × 8 like without the blessing. Fully charged: 1,187, the swing 16, loops 8, finisher 72, and its 6 burns' 8.813 ticks 8 alone, 17 for two landing on the same frame, 26 for three: 1,059 (1,008 rounding each tick down). 1,211 here, every burn's ticks lined up (in game some land a frame apart)",
      weapon: "Halberd",
      upgrade: 0,
      attributes: { str: 14, dex: 13, int: 9, fai: 9, arc: 7 },
      ash: { ash: "Black Flame Tornado", followUp: "Fully charged" },
      enemy: OMENKILLER,
      scadutreeBlessingRate: scadutreeBlessingRates[5],
      hpDamage: { label: "Black flame", damage: 1083 },
      finalValue: 1211,
    },
  ]);

  inGameCases([
    {
      name: "Beast's Roar's shockwave",
      note: "Tested in game: a Quality Longsword +25 with 99 in every stat does 542 with the bullet on the training dummy (or 363 with the AoE, never both). Its physical damage is all flat attack, standard: its Bullet row's type replaces the AtkParam row's strike (tested in game: 619 on the training dummy with strike ×1.2, standard ×1.0)",
      weapon: "Quality Longsword",
      ash: "Beast's Roar",
      hitProps: [[{ kind: "Shockwave", physicalType: "standard" }]],
      attackStance: 6,
      extra: ({ build }) => expect(Math.floor(build.finalValue)).toBe(542),
    },
  ]);

  const RAKSHASA = ["Rakshasa Helm", "Rakshasa Armor", "Rakshasa Gauntlets", "Rakshasa Greaves"];
  const GOLDEN_VOW = { name: "Golden Vow", kind: "skill" };
  inGameCases(
    (
      [
        ["the Keen Dagger", "Keen Dagger", [], 586, 30],
        ["the Keen Longsword", "Keen Longsword", [], 619, 30],
        // The Highland Axe's own passive, as the app applies it
        [
          "the Keen Highland Axe with the Highland Axe",
          "Keen Highland Axe",
          ["Highland Axe"],
          681,
          32,
        ],
        ["the Keen Dagger with the Roar Medallion", "Keen Dagger", ["Roar Medallion"], 674],
        ["the Keen Dagger with the Shard of Alexander", "Keen Dagger", ["Shard of Alexander"], 674],
        ["the Keen Dagger with the Highland Axe", "Keen Dagger", ["Highland Axe"], 645],
        [
          "the Keen Dagger with the Highland Axe and Golden Vow",
          "Keen Dagger",
          ["Highland Axe", GOLDEN_VOW],
          719,
        ],
        [
          "the Keen Dagger with the Highland Axe and Frostbite",
          "Keen Dagger",
          ["Highland Axe", "Frostbite"],
          774,
        ],
        [
          "the Keen Dagger with Rakshasa and the Highland Axe",
          "Keen Dagger",
          [...RAKSHASA, "Highland Axe"],
          698,
        ],
        [
          "the Keen Dagger with Rakshasa and the Roar Medallion",
          "Keen Dagger",
          [...RAKSHASA, "Roar Medallion"],
          730,
        ],
        [
          "the Keen Dagger with the Highland Axe and the Roar Medallion",
          "Keen Dagger",
          ["Highland Axe", "Roar Medallion"],
          739,
        ],
        [
          "the Keen Dagger with the Highland Axe, the Roar Medallion and the Shard of Alexander",
          "Keen Dagger",
          ["Highland Axe", "Roar Medallion", "Shard of Alexander"],
          850,
        ],
        [
          "the Keen Dagger with the Roar Medallion and the Shard of Alexander",
          "Keen Dagger",
          ["Roar Medallion", "Shard of Alexander"],
          774,
        ],
        [
          "the Keen Dagger with Rakshasa, the Roar Medallion and the Shard of Alexander",
          "Keen Dagger",
          [...RAKSHASA, "Roar Medallion", "Shard of Alexander"],
          838,
        ],
        [
          "the Keen Highland Axe with the Highland Axe and the Roar Medallion",
          "Keen Highland Axe",
          ["Highland Axe", "Roar Medallion"],
          780,
        ],
        [
          "the Keen Highland Axe with the Highland Axe and the Shard of Alexander",
          "Keen Highland Axe",
          ["Highland Axe", "Shard of Alexander"],
          780,
        ],
        [
          "the Keen Highland Axe with the Highland Axe, the Roar Medallion and the Shard of Alexander",
          "Keen Highland Axe",
          ["Highland Axe", "Roar Medallion", "Shard of Alexander"],
          897,
        ],
        [
          "the Keen Dagger with Rakshasa, the Highland Axe and the Roar Medallion",
          "Keen Dagger",
          [...RAKSHASA, "Highland Axe", "Roar Medallion"],
          799,
        ],
        [
          "the Keen Dagger with Rakshasa, the Highland Axe, the Roar Medallion and the Shard of Alexander",
          "Keen Dagger",
          [...RAKSHASA, "Highland Axe", "Roar Medallion", "Shard of Alexander"],
          920,
        ],
      ] as [string, string, (string | { name: string; kind: string })[], number, number?][]
    ).map(
      ([name, weapon, buffs, damage, stamina]): InGameCase => ({
        name: `Beast's Roar on ${name}`,
        note: "One-handed, on the NG+1 dummy (logs 2026-11-26 00-13-18 and 14-48-38, 2026-11-27 16-36-45 to 17-00-33): the shockwave 586 on a Keen Dagger +25, 619 on a Keen Longsword +25 and 681 on a Keen Highland Axe +25 (its own ×1.1 for roars), 6 stance each; 30 stamina (32 on the Highland Axe) at the hit's window. On the Keen Dagger: 674 with the Roar Medallion or the Shard of Alexander, 645 with a Highland Axe +25 in the left hand (its passive), 719 with that and Golden Vow (the skill), 774 with that and frostbite; with four Rakshasa pieces, 698 with the Highland Axe and 730 with the Roar Medallion (the pieces multiplied, ×1.0824: adding them, ×1.08, gives 696 and 728). The Highland Axe's passive and the talismans are attackRates, kept as a whole percent (getAttackRates): with one talisman ×1.26, not ×1.265: 739 on the Keen Dagger and 780 on the Keen Highland Axe; with both ×1.45: 850 and 897; both talismans alone ×1.32: 774 (838 with four Rakshasa pieces, exact: atkEnemyDmgCorrectRate, not attackRates); with four Rakshasa pieces and the Highland Axe in the left hand, 799 and 920 on the dagger. Not asserted: the hit, 43-51 frames into the animation as it travels (42 here)",
        weapon,
        ash: "Beast's Roar",
        enemy: NG1_DUMMY,
        buffs,
        exactHits: [[damage]],
        ...(stamina && { stances: [[6]], stamina: [stamina], prefix: ["stamina" as const] }),
      }),
    ),
  );

  it("treats War Cry's and Barbaric Roar's R2s as chains", () => {
    const labels = getAshChoices().map(({ label }) => label);
    // They're the weapon's R2s with the buff picked, not offered on their own
    for (const skill of ["War Cry", "Barbaric Roar"]) {
      expect(labels.filter((label) => label.startsWith(skill))).toEqual([]);
    }
    const result = getAshAttack(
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

    const heavy = getWeapon("Heavy Longsword");
    expect(getAshAttack(heavy, withFollowUp("Braggart's Roar", "R2 chain"), false)).toEqual({
      unavailableReason: "Two handed only",
    });

    // Chosen as a weapon buff, War Cry gives the weapon's own attacks the same Strength scaling
    const warCry = (gameBuffs() as Buff[]).find(
      (buff) => buff.kind === "skill" && buff.name === "War Cry",
    )!;
    expect(describeBuff(warCry)).toBe("×1.075 physical attack, +5 STR scaling");
    const r2 = getAttackData(heavy, "R2", false, 0.5)!;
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

  inGameCases([
    {
      name: "War Cry's R2 #1",
      note: "War Cry's buff gives them ×1.075 physical attack power and +0.05 Strength scaling. Tested in game: a Heavy Longsword +25 with 99 in every stat does 742 (R2 #1) and 973 (charged R2 #1) on the training dummy.",
      weapon: "Heavy Longsword",
      ash: { ash: "War Cry", followUp: "R2 chain" },
      total: 742,
    },
    {
      name: "War Cry's charged R2 #1",
      note: "War Cry's buff gives them ×1.075 physical attack power and +0.05 Strength scaling. Tested in game: a Heavy Longsword +25 with 99 in every stat does 742 (R2 #1) and 973 (charged R2 #1) on the training dummy.",
      weapon: "Heavy Longsword",
      ash: { ash: "War Cry", followUp: "Charged R2 chain" },
      total: 973,
    },
    {
      name: "Barbaric Roar's R2 #1",
      note: "Barbaric Roar's R2 #1 (three hits) does 1024 in game, with the same buff",
      weapon: "Heavy Longsword",
      ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
      total: 1024,
    },
    {
      name: "Barbaric Roar's R2 #1 on a Longsword",
      note: "On a Longsword +25 one handed, R2 #1 1088 and charged R2 #1 1316 (tested in game)",
      weapon: "Longsword",
      ash: { ash: "Barbaric Roar", followUp: "R2 chain" },
      total: 1088,
    },
    {
      name: "Barbaric Roar's charged R2 #1 on a Longsword",
      note: "On a Longsword +25 one handed, R2 #1 1088 and charged R2 #1 1316 (tested in game)",
      weapon: "Longsword",
      ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
      total: 1316,
    },
    {
      name: "Braggart's Roar's R2 #1",
      note: "Braggart's Roar uses War Cry's two handed R2s with ×1.1 physical attack power and no Strength bonus: 875 and 1116 (charged) in game",
      weapon: "Heavy Longsword",
      twoHanding: true,
      ash: { ash: "Braggart's Roar", followUp: "R2 chain" },
      total: 875,
    },
    {
      name: "Braggart's Roar's charged R2 #1",
      note: "Braggart's Roar uses War Cry's two handed R2s with ×1.1 physical attack power and no Strength bonus: 875 and 1116 (charged) in game",
      weapon: "Heavy Longsword",
      twoHanding: true,
      ash: { ash: "Braggart's Roar", followUp: "Charged R2 chain" },
      total: 1116,
    },
    {
      name: "Barbaric Roar's charged R2 #1 on Golem Fist",
      note: "Barbaric Roar's Fist and Hand-to-Hand versions, two handed with the Roar Medallion (×1.15 for roar attacks): its charged R2 #1 does 1875 with 27 stance on a Golem Fist, 1668 on an Iron Ball, and 1497 with 21.6 stance with Dryleaf Arts in game, each of its three hits the same (fitted: the data's third hit is higher). The Claw version's third hit is higher, as the data says (tested on the Hookclaws, 505, 505, and 598)",
      weapon: "Golem Fist",
      twoHanding: true,
      ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
      buffs: ["Roar Medallion"],
      buffTier: 1,
      hits: [625, 625, 625],
      stance: [9, 9, 9],
    },
    {
      name: "Barbaric Roar's charged R2 #1 on Iron Ball",
      note: "Barbaric Roar's Fist and Hand-to-Hand versions, two handed with the Roar Medallion (×1.15 for roar attacks): its charged R2 #1 does 1875 with 27 stance on a Golem Fist, 1668 on an Iron Ball, and 1497 with 21.6 stance with Dryleaf Arts in game, each of its three hits the same (fitted: the data's third hit is higher). The Claw version's third hit is higher, as the data says (tested on the Hookclaws, 505, 505, and 598)",
      weapon: "Iron Ball",
      twoHanding: true,
      ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
      buffs: ["Roar Medallion"],
      buffTier: 1,
      hits: [556, 556, 556],
    },
    {
      name: "Barbaric Roar's charged R2 #1 on Dryleaf Arts",
      note: "Barbaric Roar's Fist and Hand-to-Hand versions, two handed with the Roar Medallion (×1.15 for roar attacks): its charged R2 #1 does 1875 with 27 stance on a Golem Fist, 1668 on an Iron Ball, and 1497 with 21.6 stance with Dryleaf Arts in game, each of its three hits the same (fitted: the data's third hit is higher). The Claw version's third hit is higher, as the data says (tested on the Hookclaws, 505, 505, and 598)",
      weapon: "Dryleaf Arts",
      twoHanding: true,
      ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
      buffs: ["Roar Medallion"],
      buffTier: 1,
      hits: [499, 499, 499],
      stance: [7.2, 7.2, 7.2],
    },
    {
      name: "Barbaric Roar's charged R2 #1 on Hookclaws",
      note: "Barbaric Roar's Fist and Hand-to-Hand versions, two handed with the Roar Medallion (×1.15 for roar attacks): its charged R2 #1 does 1875 with 27 stance on a Golem Fist, 1668 on an Iron Ball, and 1497 with 21.6 stance with Dryleaf Arts in game, each of its three hits the same (fitted: the data's third hit is higher). The Claw version's third hit is higher, as the data says (tested on the Hookclaws, 505, 505, and 598)",
      weapon: "Hookclaws",
      twoHanding: true,
      ash: { ash: "Barbaric Roar", followUp: "Charged R2 chain" },
      buffs: ["Roar Medallion"],
      buffTier: 1,
      hits: [505, 505, 598],
    },
  ]);

  inGameCases([
    {
      name: "Sacred Blade's flat stance damage",
      note: "Tested in game: Sacred Blade's projectile does 13 stance damage from a Longsword +25",
      weapon: "Longsword",
      ash: "Sacred Blade",
      extra: ({ steps }) => expect(steps[0][1].stance).toBe(13),
    },
  ]);

  it("counts only the main attack, and gives the ticks' interval", () => {
    const club = getWeapon("Large Club");
    const result = getAshAttack(club, "Eruption", false);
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

  ng1DummyCases([
    {
      name: "movement attacks' damage and stamina on the NG+1 dummy",
      note: "The hits of the presser.exe timing runs (their timing is in \"timing coverage\" and data/in-game-tests.md), 99 in every stat. Stamina includes the backstep's or jump's (8 and 10, taken as it starts). Queelign's Greatsword +25, one handed. Log 2026-12-01 22-15-05: backstep R1s (030400) 843 with 11 stance, 19 stamina + 8 for the backstep. 22-26-48: crouching R1s (030310) 606 with 5.5, 19 stamina, no crouch stamina (605 here: off by one). 2026-12-02 01-04-30: running R1 (030200) 745 with 5.5, 19; running R2 (030210) 891 with 11, 27; and from presses before the dash's attack window, R1 1 and 2 (030000, 030010) 698 and 707 with 5.5, 16 each, and a tapped R2 #1 (030505) 939 with 11, 27. Jumping attacks, from a standing (202000) or moving (202020) jump and, pressed late, from the falling ones (0310x0, 0312x0). Log 2026-12-02 00-23-09, Rapier +25 one handed: jumping R1 547 with 6 stance, jumping R2 679 with 16; 10 and 20 stamina + 10 for the jump. 00-39-17, Iron Ball +0 two handed: jumping R1 two hits of 103 with 4.5 (often on one frame: 206), 14 stamina; jumping R2 two of 128 with 12 (often 256), 24 stamina; + 10 for the jump. 00-52-45, Keen Backhand Blade +25 two handed: jumping R2 two hits of 569 with 11 (often 1138 on one frame), 13 + 14 stamina + 10 for the jump",
      weapon: "Queelign's Greatsword",
      ash: { attack: "Backstep R1", chainWeight: 0.5 },
      hits: [[[843, 11]]],
      stamina: [19 + 8],
      and: [
        {
          weapon: "Queelign's Greatsword",
          ash: { attack: "Crouching R1", chainWeight: 0.5 },
          hits: [[[605, 5.5]]],
          stamina: [19],
        },
        {
          weapon: "Queelign's Greatsword",
          ash: { attack: "Running R1", chainWeight: 0.5 },
          hits: [[[745, 5.5]]],
          stamina: [19],
        },
        {
          weapon: "Queelign's Greatsword",
          ash: { attack: "Running R2", chainWeight: 0.5 },
          hits: [[[891, 11]]],
          stamina: [27],
        },
        {
          weapon: "Queelign's Greatsword",
          ash: { attack: "R1", chainWeight: 0.5 },
          hits: [[[698, 5.5]], [[707, 5.5]]],
          stamina: [16, 16],
          prefix: ["hits", "stamina"],
        },
        {
          weapon: "Queelign's Greatsword",
          ash: { attack: "R2", chainWeight: 0.5 },
          hits: [[[939, 11]], [[939, 11]]],
          stamina: [27, 30],
        },
        {
          weapon: "Rapier",
          ash: { attack: "Jumping R1", chainWeight: 0.5 },
          hits: [[[547, 6]]],
          stamina: [10 + 10],
        },
        {
          weapon: "Rapier",
          ash: { attack: "Jumping R2", chainWeight: 0.5 },
          hits: [[[679, 16]]],
          stamina: [10 + 20],
        },
        {
          weapon: "Iron Ball",
          ash: { attack: "Jumping R1", chainWeight: 0.5 },
          twoHanding: true,
          upgrade: 0,
          hits: [
            [
              [103, 4.5],
              [103, 4.5],
            ],
          ],
          stamina: [10 + 14],
        },
        {
          weapon: "Iron Ball",
          ash: { attack: "Jumping R2", chainWeight: 0.5 },
          twoHanding: true,
          upgrade: 0,
          hits: [
            [
              [128, 12],
              [128, 12],
            ],
          ],
          stamina: [10 + 24],
        },
        {
          weapon: "Keen Backhand Blade",
          ash: { attack: "Jumping R2", chainWeight: 0.5 },
          twoHanding: true,
          hits: [
            [
              [569, 11],
              [569, 11],
            ],
          ],
          stamina: [10 + 13 + 14],
        },
      ],
    },
  ]);
});

describe("enemy types", () => {
  const allBuffs = gameBuffs() as Buff[];
  const ammo: AmmoGroup[] = gameAmmo();
  const damage = (
    weapon: Weapon,
    enemyTypes: WeaponRequest["enemyTypes"],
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
      attack: getAttackData(weapon, "Standard Shot", true, 0.5) ?? plainHit(weapon),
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
  const allBuffs = gameBuffs() as Buff[];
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
      attack: getAttackData(weapon, "Powerstance L1", false, 0.5),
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
    const attack = getAttackData(getWeapon("Longsword"), "Powerstance L1", false, 0.5)!;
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
    const attack = withOffhandRows(
      getAttackData(weapon, "Powerstance L1", false, 0.5)!,
      "Uchigatana",
      "Wakizashi",
    );
    expect(attack.steps[0].map((hit) => [hit.motionValue, hit.leftHand ?? false])).toEqual([
      [115, true],
      [100, false],
    ]);
    // Weapons of the same class share rows, so only the stamina changes: a Broadsword's swings cost
    // its own 12 (12.36 at its staminaConsumptionRate, rounded down)
    const longsword = getAttackData(getWeapon("Longsword"), "Powerstance L1", false, 0.5)!;
    const withBroadsword = withOffhandRows(longsword, "Longsword", "Broadsword");
    expect(withBroadsword.steps).toEqual(longsword.steps);
    expect(withBroadsword.hitStamina![0]).toEqual([12, 12]);
  });

  inGameCases([
    {
      name: "an Uchigatana's powerstance L1 with a Wakizashi",
      note: "The right hand weapon's animations decide the hits, but each hand's weapon has its own rows: a Wakizashi's L1 #1 with a katana is 115 (stance 80), not the katana's 90 (40). Tested in game: an Uchigatana +25 with a Wakizashi +25 in the left hand, 99 in every stat, does 464 + 551 on the training dummy, with 6.4 stance",
      weapon: "Uchigatana",
      attack: "Powerstance L1",
      chainWeight: 0.5,
      offhand: { weapon: "Wakizashi", rows: true },
      hits: [464, 551],
      stance: [2.4, 4],
    },
    {
      name: "a Rapier's powerstance L1 with a Main-gauche",
      note: "A Main-gauche's in the left hand with a thrusting sword are the same as the Rapier's. Tested in game: a Rapier +25 with a Main-gauche +25, 99 in every stat, on the training dummy Each hit shows its own stamina (its attack windows'): the Rapier's 5 a swing, and the Main-gauche's own 3 (3.3, rounded down)",
      weapon: "Rapier",
      attack: "Powerstance L1",
      chainWeight: 0.5,
      offhand: { weapon: "Main-gauche", rows: true },
      steps: [
        [320, 377],
        [352, 362, 393],
        [315, 398],
        [341, 428, 363],
      ],
      stances: [
        [1.8, 2.4],
        [2.4, 2.4, 2.4],
        [1.8, 2.4],
        [3.6, 2.4, 3.6],
      ],
      staminas: [
        [3, 5],
        [5, 5, 5],
        [3, 5],
        [3, 5, 3],
      ],
    },
    {
      name: "the Longsword's mounted R1 chain on Elden Beast",
      note: "One handed at +25 with 99 in every stat, 497 damage on Elden Beast (121.7 defense, 10% physical negation, as the enemy picker rounds it): its motion value 110",
      weapon: "Longsword",
      attack: "Mounted R1/L1",
      chainWeight: 0.5,
      enemy: {
        defense: 122,
        physicalNegation: { standard: 10, slash: 10, strike: 10, pierce: 10 },
      },
      firstHits: [497, 497, 497],
    },
  ]);

  it("repeats R2s at their own cancel, even when an R1's is as early", () => {
    // The Broadsword's R2 2 can be cancelled into an R1 or an R2 at 0.933s (2 frames early, see
    // check_animations.py's EARLY_JUMP_TABLE_EVENT; the earliest next attack is the R1), and has no
    // "R1/R2" cancel: 0.933s after it starts, 0.433s after the press
    const r2 = getAttackData(getWeapon("Broadsword"), "R2", false, 0.5)!;
    expect(r2.cycleTimes).toHaveLength(2);
    expect(r2.cycleTimes![1]).toBeCloseTo(1.366);
    const charged = getAttackData(getWeapon("Broadsword"), "Charged R2", false, 0.5)!;
    expect(charged.cycleTimes).toHaveLength(2);
    // The Backhand Blade's one handed R2 2 has no R2 or right hand attack cancel, so it's repeated when the
    // animation ends (57 frames, 1.9s, read in DS Anim Studio), 0.333s after the press
    const backhand = getAttackData(getWeapon("Backhand Blade"), "R2", false, 0.5)!;
    expect(backhand.cycleTimes![1]).toBeCloseTo(2.233);
  });

  it("starts cancels early where the animations let them", () => {
    // Tested in game, 10 chains of R1s: a Rapier's two handed, whose repeat cancels each have an
    // early window, about 43s, and a Longsword's one handed, whose don't, 41.5s; each step starts a
    // frame after its cancel (recordings)
    const chain = (weapon: string, twoHanding: boolean) =>
      getAttackData(getWeapon(weapon), "R1", twoHanding, 0.5)!.cycleTimes!.reduce(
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
      getAttackData(getWeapon(weapon), attack, twoHanding, 0.5)!.cycleTimes!.reduce(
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
      const data = getAttackData(getWeapon(weapon), attack, true, 0.5)!;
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

  inGameCases([
    {
      name: "the Backhand Blade's one handed R2 timing",
      note: "With er-logger on the NG+1 dummy, one handed R2 chains, frames by wall clock. A Backhand Blade +25's (log 2026-12-01 19-53-47): 736 with 10 stance and 22 stamina each; #2 (a58 30515, no R2 or right hand attack cancel) ran to its 114-frame end, chains 187, 191 and 196 frames apart. A Ruins Greatsword +10's (log 2026-12-01 19-47-34): 977 and 1024, 14.4 stance and 32 stamina each; #2 started about 83 frames after #1's press, the next chain 139 after #2's animation started (about 115 frames into a138 30515, no cancel either, its end 162), 221-224 apart (CANCEL_FITS in check_animations.py)",
      weapon: "Backhand Blade",
      attack: "R2",
      chainWeight: 0.5,
      cycles: [56, 134],
    },
    {
      name: "the Ruins Greatsword's one handed R2 timing",
      note: "With er-logger on the NG+1 dummy, one handed R2 chains, frames by wall clock. A Backhand Blade +25's (log 2026-12-01 19-53-47): 736 with 10 stance and 22 stamina each; #2 (a58 30515, no R2 or right hand attack cancel) ran to its 114-frame end, chains 187, 191 and 196 frames apart. A Ruins Greatsword +10's (log 2026-12-01 19-47-34): 977 and 1024, 14.4 stance and 32 stamina each; #2 started about 83 frames after #1's press, the next chain 139 after #2's animation started (about 115 frames into a138 30515, no cancel either, its end 162), 221-224 apart (CANCEL_FITS in check_animations.py)",
      weapon: "Ruins Greatsword",
      attack: "R2",
      chainWeight: 0.5,
      cycles: [82, 141],
    },
  ]);

  it("matches the Longsword's mounted R1 chain in game", () => {
    // In game (one handed), with Torrent standing still: hits 27, 67, and 105 frames after the
    // press, as its R1 cancels (0.633s, 0.6s) say. Logged moving, at both speeds, its steps start as
    // far apart as standing still (see attackTimingNotes' comment), so no note
    const data = getAttackData(getWeapon("Longsword"), "Mounted R1/L1", false, 0.5)!;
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
  });

  it("repeats mounted R2s with R2, like charged R2s on foot", () => {
    // The Uchigatana's mounted R2: started from its mounted charged R2, at its charging window (0.533s,
    // plus 2 frames), then its R2 cancel at 1s, before its right hand attack cancel at 1.1s. In game:
    // hits 63, 164, and 258 frames after the first press standing still, 65, 160, and 255 running
    // (64, 160, 256 here); its running charged R2 hit 133 (132 here)
    const r2 = getAttackData(getWeapon("Uchigatana"), "Mounted R2/L2", false, 0.5)!;
    expect(r2.stepTimes![0].hits[0] * 60).toBeCloseTo(64, 0);
    expect(r2.cycleTimes![0]).toBeCloseTo(0.6 + 1);
    const charged = getAttackData(getWeapon("Uchigatana"), "Mounted Charged R2/L2", false, 0.5)!;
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
      expect(getAttackData(weapon, "Mounted R1/L1", false, 0.5)).toBeUndefined();
      expect(getAttackData(weapon, "Mounted R2/L2", false, 0.5)).toBeDefined();
    }
    // The Carian Sorcery Sword (a thrusting sword that casts) keeps its sword's mounted attacks
    const sword = getWeapon("Carian Sorcery Sword");
    for (const attack of ["Mounted R1/L1", "Mounted R2/L2"] as const) {
      expect(getAttackData(sword, attack, false, 0.5)).toBeDefined();
    }
  });

  it("labels a catalyst's melee chain's cancels with R2, the button that plays it", () => {
    const staff = getWeapon("Gelmir Glintstone Staff");
    const r2 = getAttackData(staff, "R2", false, 0.5)!;
    expect(r2.stepTimes!.map((step) => step.earliest?.attack)).toEqual(["R2", "R2", "R2/L1"]);
    const mounted = getAttackData(staff, "Mounted R2/L2", false, 0.5)!;
    for (const step of mounted.stepTimes!) expect(step.earliest?.attack).toBe("R2/L2");
    const jumping = getAttackData(staff, "Jumping R2", false, 0.5)!;
    expect(jumping.stepTimes![0].earliest?.attack).toBe("R2");
  });

  it("leaves rolling, blocking, and moving out of mounted attacks' timing", () => {
    for (const attack of ["Mounted R1/L1", "Mounted R2/L2", "Mounted Charged R2/L2"] as const) {
      for (const weapon of ["Uchigatana", "Greatsword", "Short Spear"]) {
        const data = getAttackData(getWeapon(weapon), attack, false, 0.5)!;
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
    const r1 = getAttackData(longsword, "R1", false, 0.5)!;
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
    const two = getAttackData(longsword, "R1", false, 0.5, false, { steps: 2 })!;
    expect(two.steps).toHaveLength(2);
    expect(two.weights[0] + two.weights[1]).toBeCloseTo(1);
    // It doesn't start again: its last step lasts until anything but an attack can follow it, its
    // roll at 0.733s (before a jump at 0.767s, blocking at 0.833s, or moving at 0.933s)
    expect(two.cycleTimes![1]).toBeCloseTo(1 / 30 + 0.733);
    // Cut at the whole chain's length, it doesn't start again either; longer, it repeats as usual
    const five = getAttackData(longsword, "R1", false, 0.5, false, { steps: 5 })!;
    expect(five.stepTimes![4].cutShort).toBe(true);
    expect(five.cycleTimes![4]).toBeLessThan(r1.cycleTimes![4]);
    const six = getAttackData(longsword, "R1", false, 0.5, false, { steps: 6 })!;
    expect(six.cycleTimes).toEqual(r1.cycleTimes);
    expect(six.stepTimes![4].cutShort).toBeUndefined();
    // Or the steps that fit a time to dodge, from the first attack until a roll can start after
    // them: the second step's roll is at 1.37s, the third's at 2.03s
    const dodge = getAttackData(longsword, "R1", false, 0.5, false, { seconds: 1.6 })!;
    expect(dodge.steps).toHaveLength(2);
    // Its last step lasts until the roll
    expect(dodge.cycleTimes![1]).toBeCloseTo(1 / 30 + 0.733);
    expect(getAttackData(longsword, "R1", false, 0.5, false, { seconds: 2.1 })!.steps).toHaveLength(
      3,
    );
    // None if it can't roll in time after the first step
    expect(getAttackData(longsword, "R1", false, 0.5, false, { seconds: 0.1 })).toBeUndefined();
    // Mounted chains can't roll, so a time to dodge doesn't limit them
    const mounted = getAttackData(longsword, "Mounted R1/L1", false, 0.5)!;
    expect(getAttackData(longsword, "Mounted R1/L1", false, 0.5, false, { seconds: 0.1 })!).toEqual(
      mounted,
    );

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

  inGameCases([
    {
      name: "a Rapier's one handed jumping R1 timing",
      note: "Tested in game on 60 fps recordings: a Rapier's one handed jumping R1 hits 36-37 frames after the jump (however early it's pressed) and lands at 53; its light landing can be rolled out of 8 frames (30 fps) later, and jumped out of (flag 32) 12",
      weapon: "Rapier",
      attack: "Jumping R1",
      chainWeight: 0.5,
      hitFrames: [[36]],
      rolls: [53 + 16],
      cycles: [53 + 24],
      prefix: ["hitFrames", "rolls", "cycles"],
    },
    {
      name: "Rellana's Twin Blades' one handed jumping R1 timing",
      note: "Logged in game (er-logger, 2026-11-22), from the jump press: the attack's stamina (taken when its hit window opens) at 42 for Rellana's Twin Blades' one handed jumping R1 (R1 pressed 5 frames into the jump), 43 for its two handed jumping R2 (14), and 50-52 for a Rapier's one handed jumping R2 (5 and 14); the damage 1-4 frames later, as on the ground. A later press starts the attack 2 frames after it instead (R1 pressed 21, 33 and 48: windows at 49, 61, 75)",
      weapon: "Rellana's Twin Blades",
      attack: "Jumping R1",
      chainWeight: 0.5,
      hitFrames: [[42]],
      prefix: ["hitFrames"],
    },
    {
      name: "Rellana's Twin Blades' two handed jumping R2 timing",
      note: "Logged in game (er-logger, 2026-11-22), from the jump press: the attack's stamina (taken when its hit window opens) at 42 for Rellana's Twin Blades' one handed jumping R1 (R1 pressed 5 frames into the jump), 43 for its two handed jumping R2 (14), and 50-52 for a Rapier's one handed jumping R2 (5 and 14); the damage 1-4 frames later, as on the ground. A later press starts the attack 2 frames after it instead (R1 pressed 21, 33 and 48: windows at 49, 61, 75)",
      weapon: "Rellana's Twin Blades",
      twoHanding: true,
      attack: "Jumping R2",
      chainWeight: 0.5,
      hitFrames: [[42]],
      prefix: ["hitFrames"],
    },
    {
      name: "a Rapier's one handed jumping R2 timing",
      note: "Logged in game (er-logger, 2026-11-22), from the jump press: the attack's stamina (taken when its hit window opens) at 42 for Rellana's Twin Blades' one handed jumping R1 (R1 pressed 5 frames into the jump), 43 for its two handed jumping R2 (14), and 50-52 for a Rapier's one handed jumping R2 (5 and 14); the damage 1-4 frames later, as on the ground. A later press starts the attack 2 frames after it instead (R1 pressed 21, 33 and 48: windows at 49, 61, 75)",
      weapon: "Rapier",
      attack: "Jumping R2",
      chainWeight: 0.5,
      hitFrames: [[50]],
      prefix: ["hitFrames"],
    },
  ]);

  it("gives status buildup per second like DPS", () => {
    // The whole chain's buildup (each step's, not weighted) over the time it takes
    const weapon = getWeapon("Bloody Longsword");
    const attack = getAttackData(weapon, "R1", false, 0.5)!;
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

  it("gives the attack's status and per second at the Arcane values where it bends", () => {
    const weapon = getWeapon("Occult Uchigatana");
    const result = optimizeBuild({
      weapon,
      regularUpgradeLevel: 25,
      twoHanding: false,
      startLevel: 30,
      currentLevel: 30,
      attributes: { str: 12, dex: 15, int: 9, fai: 9, arc: 30 },
      classAttributes: { str: 11, dex: 13, int: 9, fai: 9, arc: 7 },
      bonusAttributes: noBonus,
      objective: "totalAttack",
      limits: { ...noLimits, maxLevels: 0 },
      attack: getAttackData(weapon, "R1", false, 0.5)!,
    });
    const { arcane, buildup, perSecond } = result.statusByArcane!;
    expect(arcane).toEqual([7, 25, 45, 60, 99]);
    const bleed = buildup[AttackPowerType.BLEED]!;
    expect(bleed[0]).toBeLessThan(bleed[1]);
    expect(bleed[1]).toBeLessThan(result.attackStatus![AttackPowerType.BLEED]!);
    expect(bleed[2]).toBeGreaterThan(result.attackStatus![AttackPowerType.BLEED]!);
    expect(perSecond![AttackPowerType.BLEED]!.at(-1)).toBeGreaterThan(
      result.attackStatusPerSecond![AttackPowerType.BLEED]!,
    );
  });

  inGameCases([
    {
      name: "a Longsword's powerstance L1 stamina on each hand's hit",
      note: "From the animations: each swing of the Longsword's first powerstance L1 costs 12 of its 24",
      weapon: "Longsword",
      attack: "Powerstance L1",
      chainWeight: 0.5,
      stepLimit: 1,
      staminas: [[12, 12]],
    },
  ]);

  it("puts each hand's weapon buff only on its own hits", () => {
    const plain = hits("Longsword", { name: "Longsword" });
    const offFire = hits("Longsword", { name: "Longsword" }, grease("Fire Grease", "off"));
    expect(offFire[0]).toEqual(plain[0]);
    expect(offFire[1][0]).toBeGreaterThan(plain[1][0]);
    const mainFire = hits("Longsword", { name: "Longsword" }, grease("Fire Grease", "main"));
    expect(mainFire[0][0]).toBeGreaterThan(plain[0][0]);
    expect(mainFire[1]).toEqual(plain[1]);
  });

  it("puts a first-attack-only buff on the off hand's hits of the first step", () => {
    // Determination on the off hand weapon: ×1.6 on its hits of the first step
    const plain = hits("Longsword", { name: "Longsword" });
    const offDetermination = hits(
      "Longsword",
      { name: "Longsword" },
      grease("Determination", "off"),
    );
    expect(offDetermination[0]).toEqual(plain[0]);
    expect(offDetermination[1][0]).toBeCloseTo(plain[1][0] * 1.6, 0);
  });
});

describe("timing coverage", () => {
  const ashAttack = (weapon: string, choice: string, twoHanding = false) => {
    const result = getAshAttack(getWeapon(weapon), choice, twoHanding);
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

  inGameCases([
    {
      name: "a Greatsword's two handed rolling R1 timing",
      note: "In game, two handed Greatsword, rolling R1 then R1 as soon as possible: hits 77 frames apart (rolling R1's hit 1066, the R1's 1143). The R1 after it is R1 #2 (032010, hit 44 after its press), so its R1 cancel at 62 and its hit at 30 give 76 apart (R1 #1 would give 67). R1 #2's stamina was taken 3 frames before its hit, when its AttackBehavior window opens (the time used for hits here): the swing reaches the dummy a few frames into the window. Rolling R1, roll, rolling R1 (b 1857, hits 1932 and 2032): 100 frames apart; here it rolls at 64 and attacks from the roll 40 frames into the medium roll, 106 (102 from the light roll's 36, which this was probably at). (b to the hit, 75, includes waiting for B's release: a roll starts on it.) A crouching R1 (032310) is the rolling R1's animation slowed to 0.86 for its first 28 frames: hit 33 after the press, the next R1's (#2) 111 (about 32.6 and 108.6 from the animations). Crouching R1, crouch, crouching R1 (L3 2209, hits 2260, 2348, 2435, 2523): 88, 87, 88 apart; its crouch cancel (flag 32) is at 70.6, and the next one starts 15 into the crouch (fitted), 88     const rolling = getAttackData(getWeapon(\"Greatsword\"), \"Rolling R1\", true, 0.5)!; (Timed from the roll press: the roll starts 2 frames after it, the attack is pressed 40 into the roll, and its animation starts 2 frames after that, 44 before the attack's own times)",
      weapon: "Greatsword",
      twoHanding: true,
      attack: "Rolling R1",
      chainWeight: 0.5,
      hitFrames: [[30 + 42]],
      earliest: [{ attack: null, time: 62 + 42 }],
      cycles: [106],
      prefix: ["hitFrames", "earliest", "cycles"],
    },
    {
      name: "two Daggers' powerstance rolling L1 timing",
      note: "Two Daggers, powerstance rolling L1, roll, rolling L1 (b 1031, stamina taken 1099 and 1183): 84 frames apart; here it rolls at 44 and attacks from the roll at its left hand attack cancel, 40 frames into the medium roll, 86 (84 from the light roll's 38, which this was probably at). (b to the first, 68 here 64, includes waiting for B's release.)",
      weapon: "Dagger",
      attack: "Powerstance Rolling L1",
      chainWeight: 0.5,
      hitFrames: [[64]],
      cycles: [86],
      prefix: ["hitFrames", "cycles"],
    },
    {
      name: "a Dagger's one handed rolling R1 timing",
      note: "One handed Dagger, rolling R1, roll, rolling R1, stamina taken (roll, attack, roll, attack): tapping B, 566, 620, 636, 690: the roll 16 after the attack, the attack 54 after the roll, 70 apart (74 here from the medium roll, 70 from the light roll's, which this was probably at; its roll cancel 0.567 s in, 0.5 s in real time: the animation plays at 1.25x until 0.333 s). A roll also takes its stamina as it starts. Holding B first gave 1320, 1376, 1395, 1450: the roll 19 after, as a roll waits for B's release",
      weapon: "Dagger",
      attack: "Rolling R1",
      chainWeight: 0.5,
      hitFrames: [[18 + 42]],
      rolls: [32 + 42],
      cycles: [74],
      prefix: ["hitFrames", "rolls", "cycles"],
    },
    {
      name: "a Queelign's Greatsword's backstep R1 timing",
      note: "One handed Queelign's Greatsword (presser.exe): the backstep (027010) starts 2 frames after the button's release, the backstep R1 (030400, window at 30) 20 frames into it, and backstepping again from its roll cancel (56) the next backstep R1 starts 78 frames after the first",
      weapon: "Queelign's Greatsword",
      attack: "Backstep R1",
      chainWeight: 0.5,
      hitFrames: [[2 + 20 + 30]],
      cycles: [78],
      prefix: ["hitFrames", "cycles"],
    },
    {
      name: "a Queelign's Greatsword's rolling R1 timing",
      note: "Its rolling R1 (presser.exe roll, 2026-12-01). At a medium load the roll is 027110, the rolling R1 (030300) started 41-43 frames into it (flag 4 at 40), and rolling again 40-44 into the attack started the roll 57.7-60.4 in (its roll cancel 60, early window 56): rolling R1s 99.5, 100.5, 102.4, 99.6 and 103.1 apart (100 here). At a light load (roll 027100, flag 36): R1 38-39 in, the roll again 56.5-60 in, 94.4, 96.3, 98.2 and 98.3 apart. At a heavy load (roll 027120, flag 46): R1 47-49 in, the roll again 57.4-60.3 in, 107.8, 106.8, 104.9, 106.5 and 109.1 apart (106 on 027120)",
      weapon: "Queelign's Greatsword",
      attack: "Rolling R1",
      chainWeight: 0.5,
      cycles: [100],
      prefix: ["cycles"],
    },
    {
      name: "a Queelign's Greatsword's running R1 timing",
      note: "Its running attacks (presser.exe run, 2026-12-02), holding W and Shift: the running R1 (030200) started 26.5-27.8 frames after the press (pressed 24 in; earlier, a plain R1), its stamina taken 33 later; holding them through, the next running R1 started 83-85 after it (move cancel 84, early window 80). The running R2 (030210) the same from the press; the next 91-93 after (move cancel 92, early window 88)",
      weapon: "Queelign's Greatsword",
      attack: "Running R1",
      chainWeight: 0.5,
      leads: [26],
      hitFrames: [[60]],
      cycles: [82],
      prefix: ["leads", "hitFrames", "cycles"],
    },
    {
      name: "a Queelign's Greatsword's running R2 timing",
      note: "Its running attacks (presser.exe run, 2026-12-02), holding W and Shift: the running R1 (030200) started 26.5-27.8 frames after the press (pressed 24 in; earlier, a plain R1), its stamina taken 33 later; holding them through, the next running R1 started 83-85 after it (move cancel 84, early window 80). The running R2 (030210) the same from the press; the next 91-93 after (move cancel 92, early window 88)",
      weapon: "Queelign's Greatsword",
      attack: "Running R2",
      chainWeight: 0.5,
      hitFrames: [[60]],
      cycles: [90],
      prefix: ["hitFrames", "cycles"],
    },
    {
      name: "a Broadsword's crouching R1 timing",
      note: "One handed Broadsword, its own rolling R1 too (its class's crouching R1 would hit at 24): crouching R1, crouch, crouching R1 (press 720, stamina taken 739, L3 753, press 796, stamina taken 815): 19 after the press, 20 here, and 76 apart; here it crouches at its flag 32, 56 after the press, and attacks 16 into the crouch, 74 (2 early; maybe pressed late: the window is tight, as too early cancels the crouch)",
      weapon: "Broadsword",
      attack: "Crouching R1",
      chainWeight: 0.5,
      hitFrames: [[20 + 18]],
      cycles: [74],
      prefix: ["hitFrames", "cycles"],
    },
  ]);

  it("times crouching attacks like rolling ones", () => {
    const rolling = getAttackData(getWeapon("Greatsword"), "Rolling R1", true, 0.5)!;
    const crouching = getAttackData(getWeapon("Greatsword"), "Crouching R1", true, 0.5)!;
    expect(crouching.steps).toEqual(rolling.steps);
    // (from the crouch press: 51 frames in game, from standing; 88 apart. A frame later here, from
    // the crouch's attack flag at 16, which presser.exe confirmed on a one handed Queelign's
    // Greatsword: the crouch 2 frames after the press, the attack 18 into it, every 81)
    expect(crouching.stepTimes![0].hits[0] * 60).toBeCloseTo(34.6 + 18, 0);
    expect(crouching.cycleTimes![0] * 60).toBeCloseTo(88.6, 0);
    const queelign = getAttackData(getWeapon("Queelign's Greatsword"), "Crouching R1", false, 0.5)!;
    expect(queelign.stepTimes![0].lead * 60).toBeCloseTo(2 + 18, 0);
    expect(queelign.cycleTimes![0] * 60).toBeCloseTo(80.6, 0);
    const dagger = (attack: AttackChoice) =>
      getAttackData(getWeapon("Dagger"), attack, false, 0.5)!.stepTimes![0].hits;
    // (the same hits after their animations start, after the crouch or roll)
    expect(dagger("Crouching R1").map((time) => Math.round((time - 18 / 60) * 6000))).toEqual(
      dagger("Rolling R1").map((time) => Math.round((time - 42 / 60) * 6000)),
    );
  });

  inGameCases([
    {
      name: "a Dagger's crouching R1",
      note: "Weapons without a crouching animation of their own (most) are assumed to play the rolling one. One handed Dagger, crouching R1, crouch, crouching R1 (stamina taken 385, 441, 499): 56 and 58 apart; here it crouches at its flag 32, 38 after the press, and attacks 16 into the crouch, 56. Crouching R1 from a crouch (press 368, stamina taken 385, hit 387): 19 after the press, 19 here; at +25 with 99 in every stat on the training dummy, 297 damage and 3 stance, as its rolling R1 here",
      weapon: "Dagger",
      attack: "Crouching R1",
      chainWeight: 0.5,
      steps: [[297]],
      stances: [[3]],
      hitFrames: [[18 + 18]],
      cycles: [56],
      prefix: ["hitFrames", "cycles"],
    },
    {
      name: "a Longsword's crouching R1",
      note: "One handed Longsword, its own crouching animation (030310): crouching R1, crouch, crouching R1 (press 942, stamina taken 966 and 1037): the hit 24 after the press, as here, and the next one 71 after the first; here it crouches at its flag 32, 52 after the press, and attacks 16 into the crouch, 70 (1 early). At +25 with 99 in every stat on the training dummy, 429 damage and 5 stance, as here",
      weapon: "Longsword",
      attack: "Crouching R1",
      chainWeight: 0.5,
      steps: [[429]],
      stances: [[5]],
      hitFrames: [[24 + 18]],
      cycles: [70],
      prefix: ["hitFrames", "cycles"],
    },
    {
      name: "two Daggers' powerstance crouching L1",
      note: "Two Daggers, powerstance crouching L1, crouch, crouching L1 (press 576, stamina taken 598 and 665): the hits 22 after the press and the next ones 67 after the first (68 here, attacking at the crouch's flag 16, which presser.exe confirmed for the crouching R1; its rolling L1's hits). At +25 (both) with 99 in every stat on the training dummy, 544 damage and 3.6 stance, the two daggers' 272 and 1.8 each here",
      weapon: "Dagger",
      attack: "Powerstance Crouching L1",
      chainWeight: 0.5,
      offhand: { weapon: "Dagger" },
      steps: [[272, 272]],
      stances: [[1.8, 1.8]],
      hitFrames: [[22 + 18]],
      cycles: [68],
      prefix: ["hitFrames", "cycles"],
    },
    {
      name: "the Falx's two handed crouching R1",
      note: "Weapons whose own file has their rolling attack but only their class's file a crouching one play the rolling attack, as do crouching animations with no hits (only effects). At +25 (+10 somber) with 99 in every stat on the training dummy: the two handed Falx's crouching R1 hits twice for 440 (its rolling R1's two hits, not its class's crouching R1's one); the Dark Moon Greatsword's 627 damage and 10.175 stance one handed, 683 and 13.2 two handed; the powerstance Sword Lance's crouching L1 910 and 6.6 (448 and 462 here, 3.3 each)",
      weapon: "Falx",
      twoHanding: true,
      attack: "Crouching R1",
      chainWeight: 0.5,
      steps: [[440, 440]],
      stances: [[3, 3]],
    },
    {
      name: "the Dark Moon Greatsword's one handed crouching R1",
      note: "Weapons whose own file has their rolling attack but only their class's file a crouching one play the rolling attack, as do crouching animations with no hits (only effects). At +25 (+10 somber) with 99 in every stat on the training dummy: the two handed Falx's crouching R1 hits twice for 440 (its rolling R1's two hits, not its class's crouching R1's one); the Dark Moon Greatsword's 627 damage and 10.175 stance one handed, 683 and 13.2 two handed; the powerstance Sword Lance's crouching L1 910 and 6.6 (448 and 462 here, 3.3 each)",
      weapon: "Dark Moon Greatsword",
      attack: "Crouching R1",
      chainWeight: 0.5,
      steps: [[627]],
      stances: [[10.175]],
    },
    {
      name: "the Dark Moon Greatsword's two handed crouching R1",
      note: "Weapons whose own file has their rolling attack but only their class's file a crouching one play the rolling attack, as do crouching animations with no hits (only effects). At +25 (+10 somber) with 99 in every stat on the training dummy: the two handed Falx's crouching R1 hits twice for 440 (its rolling R1's two hits, not its class's crouching R1's one); the Dark Moon Greatsword's 627 damage and 10.175 stance one handed, 683 and 13.2 two handed; the powerstance Sword Lance's crouching L1 910 and 6.6 (448 and 462 here, 3.3 each)",
      weapon: "Dark Moon Greatsword",
      twoHanding: true,
      attack: "Crouching R1",
      chainWeight: 0.5,
      steps: [[683]],
      stances: [[13.2]],
    },
    {
      name: "the Sword Lance's powerstance crouching L1",
      note: "Weapons whose own file has their rolling attack but only their class's file a crouching one play the rolling attack, as do crouching animations with no hits (only effects). At +25 (+10 somber) with 99 in every stat on the training dummy: the two handed Falx's crouching R1 hits twice for 440 (its rolling R1's two hits, not its class's crouching R1's one); the Dark Moon Greatsword's 627 damage and 10.175 stance one handed, 683 and 13.2 two handed; the powerstance Sword Lance's crouching L1 910 and 6.6 (448 and 462 here, 3.3 each)",
      weapon: "Sword Lance",
      attack: "Powerstance Crouching L1",
      chainWeight: 0.5,
      offhand: { weapon: "Sword Lance" },
      steps: [[448, 462]],
      stances: [[3.3, 3.3]],
    },
    {
      name: "the Starscourge Greatsword's two handed crouching R1",
      note: "Two handed, their own rolling R1's two hits rather than their class's crouching R1's one: the Starscourge Greatsword +10, 2 hits of 746; the Ornamental Straight Sword +25, 2 of 379",
      weapon: "Starscourge Greatsword",
      twoHanding: true,
      attack: "Crouching R1",
      chainWeight: 0.5,
      steps: [[746, 746]],
      stances: [[5.4, 5.4]],
    },
    {
      name: "the Ornamental Straight Sword's two handed crouching R1",
      note: "Two handed, their own rolling R1's two hits rather than their class's crouching R1's one: the Starscourge Greatsword +10, 2 hits of 746; the Ornamental Straight Sword +25, 2 of 379",
      weapon: "Ornamental Straight Sword",
      twoHanding: true,
      attack: "Crouching R1",
      chainWeight: 0.5,
      steps: [[379, 379]],
      stances: [[3, 3]],
    },
  ]);

  it("leaves out catalysts' jumping R1s (a jumping cast)", () => {
    expect(getAttackData(getWeapon("Glintstone Staff"), "Jumping R1", false, 0.5)).toBeUndefined();
  });

  it("costs a rolling attack's roll's stamina, but not a crouching attack's", () => {
    // Tested in game: a roll costs 12
    const weapon = getWeapon("Dagger");
    const rolling = getAttackData(weapon, "Rolling R1", false, 0.5)!;
    const crouching = getAttackData(weapon, "Crouching R1", false, 0.5)!;
    expect(rolling.moveStamina).toEqual({ action: "roll", stamina: 12 });
    expect(rolling.stamina![0]).toBe(crouching.stamina![0]! + 12);
    expect(crouching.moveStamina).toBeUndefined();
  });

  inGameCases([
    {
      name: "a Dagger's backstep R1 stamina",
      note: "Tested in game: a backstep costs 8",
      weapon: "Dagger",
      attack: "Backstep R1",
      chainWeight: 0.5,
      attackProps: { moveStamina: { action: "backstep", stamina: 8 } },
    },
  ]);

  inGameCases([
    {
      name: "the Backhand Blade's one handed jumping R2 stamina",
      note: "Tested in game: the Backhand Blade's one handed jumping R2 costs 22, and its jump 10. Its hit's behavior (judge 161) costs none, its 160 22, and its landing's (550) 19",
      weapon: "Backhand Blade",
      attack: "Jumping R2",
      chainWeight: 0.5,
      attackProps: { stamina: [32], moveStamina: { action: "jump", stamina: 10 } },
      // The hits table shows the jump's part of it
      hitProps: [[{ stamina: 32, moveStamina: { action: "jump", stamina: 10 } }]],
    },
  ]);

  inGameCases([
    {
      name: "Rellana's Twin Blades' one handed jumping R2 stamina",
      note: "Tested in game (er-logger, in combat, 2026-11-22): Rellana's Twin Blades' one handed jumping R2 costs only its jump's 10, four times. Its hits' behaviors (judges 163 and 164) cost none in its own variation (6701), though the shared twinblades' (6700) cost 10, so its 160's 10 isn't taken as on the Backhand Blade",
      weapon: "Rellana's Twin Blades",
      attack: "Jumping R2",
      chainWeight: 0.5,
      attackProps: { stamina: [10], moveStamina: { action: "jump", stamina: 10 } },
    },
  ]);
});

describe("NG+ enemy stats", () => {
  const areas: EnemyArea[] = gameEnemyAreas();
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
  const areas: EnemyArea[] = gameEnemyAreas();
  // name picks one of several entries sharing an NpcParam row (e.g. Fia's Champions)
  const findEnemy = (npcParamId: number, name?: string) =>
    areas
      .flatMap((area) => area.enemies)
      .find((enemy) => enemy.npcParamIds.includes(npcParamId) && (!name || enemy.name === name))!;
  const stats = (level: number) => ({ str: level, dex: level, int: level, fai: level, arc: level });
  // The logs' notes, for the cases that share them
  const notes = {
    ironBall:
      "Log 2026-11-30 19-08-30: an Iron Ball +0, two handed, 99 in every stat, NG+1. Its charged R2s (#1 and #2) hit twice, 105 / 146 (rider / horse) with 3.3 stance each, as calculated, often on the same frame (logged as one 210 / 292, 6.6 stance); 38 stamina. A jumping R2 did 156 / 216 with 4.8 stance, its two hits on one frame (78 / 108 and 2.4 each here). After the horse died the fallen rider (3010210, then 9000/9500) took 252 = 210 × 1.2 with no stance damage from three charged R2s over about 2.4 s, then 105s again (not modeled, like a stance break's ×1.2)",
    crusher:
      "Log 2026-11-30 19-24-58: a Giant-Crusher +0, two handed, 99 in every stat, NG+1. Charged R2 #1 did 301 / 417 (rider / horse) and #2 291 to the rider, 9.15 stance each, 67 and 62 stamina, as calculated, idle or during the rider's attacks (3003002, 3003006, 3003010 24 frames in, 3003011). The rider thrown from the dead horse (3010210) took 361 = 301 × 1.2, no stance damage",
    flameBroad:
      "Log 2026-11-30 19-35-49: a Flame Art Broadsword +0, two handed, 10 in every stat, NG. Charged R2s 120 / 163 (rider / horse) with 6.6 stance, R1 #1 49 / 67, rolling R1 38 / 51, as calculated, during the rider's attacks too (3003010 22 and 47 frames in). The thrown rider took 144 = 120 × 1.2 twice, the second 36 frames into its 9500",
    patches:
      "A Flame Art Longsword +25, two handed, 10 in every stat, NG, no talismans or armor. Log 2026-11-30 20-00-00 (vanilla Murkwater Cave): Patches took R1 #1 290 twice (R1 #2's 370 hit him groveling, 339090202, so it's left out)",
    fiaFlame:
      "Log 2026-11-30 19-51-28 (Fia's Champions from the Boss Arena menu): the Twinblade champion, before any buff, took R1s 225 / 228 / 232; Sorcerer Rogier, within 40 s of Flaming Strike's 90 fire weapon buff (SpEffect 1776), 345 / 348 / 351",
    coded:
      "Log 2026-11-30 20-23-29 (Fia's Champions from the Boss Arena menu, NG+1): a Coded Sword +10, two handed, 99 in every stat. Twinblade R1 #1 365 twice; Rogier R1s 367 / 372 / 376, rolling R1 332; Staff charged R2 606; Lionel R1 #1 358 five times, #2 363, rolling R1 324, R2 474; Greataxes R1s 367 / 372. The Coded Sword is all holy, so these fit holy defenses of 135.98-136.51 (Twinblade and Greataxes), 142.65-144.26 (Staff), 113.50-114.02 (Rogier) and 116.48-116.81 (Lionel): what a human's floored base defense gives (136, 144, 113.9, 116.6), not the unfloored 136.4, 144.4, 114.8 and 117.5",
    dragon:
      "Small Flying Dragon (45050042, Greyoll's Dragonbarrow) at NG+3, 23 Strength, 13 Dexterity, 10 in the rest, +0, no talismans or armor; leg hits unless said. Log 2026-11-30 22-49-09, a Longsword (physical only, so dry or wet alike): one-handed R1 chain 28, 28-29, 29, 30, then 36 with 9 stance; Large Riposte 73, 470 and 290 (the 470 is 6% of its max HP, SpEffect 10281 from its riposted animation, in every riposte logged). Log 22-32-14, a Lightning Longsword with the dragon standing in water in the rain: one handed R1 #1 25, #2 26; two handed R1 #1 27, rolling R1 27, #2 28, #3 29; to the head (×1.5) R1s 41, 42, 43, R2 72, charged R2 134; Large Riposte 58, 470 and 346. Lightning ×1.32 (water ×1.1 and rain ×1.2) fits them all but R1 #3 (28 here); ×1.21 fits none, ×1.331 gives 348 for the riposte. The logger's frame counts for the riposte's hits (23 and 77 into its animation) run slow; by wall clock they're about the 46 and 164 here.",
    rain: "Log 22-54-15, in the rain only, two handed: R1 #1 26, #2 26, #3 27, #4 28; Large Riposte 55, 470 and 331: lightning ×1.2",
    flameDragon:
      "Log 23-00-10, a Flame Art Longsword, 99 Faith, two handed, the dragon in water and rain (fire ×0.72): running R1 35; R1 #1 30, #2 31; Large Riposte 62, 470 and 314. For a while (f711-861) out of the water, in rain only (fire ×0.8): R1s 32, 33, 33, 34. Stance broken (×1.2): 36, 37",
    flameCharged:
      "Log 23-06-53, the same, mostly charged R2s and ripostes: charged R2 88 in water and rain (133 to the head), 94 in rain only; ripostes 62, 470 and 314, or 66, 470 and 328 in rain only",
  };
  // Most of these cases are a two handed +0 weapon, its chain weighted towards the first hit, with its chains summed
  const cavalryCases = (cases: InGameCase[]) =>
    inGameCases(
      cases.map((c) => ({ upgrade: 0, twoHanding: true, chainWeight: 0.5, sumChains: true, ...c })),
    );

  it("takes 0.2× stance damage, rider and horse alike", () => {
    expect(findEnemy(31500010).hp).toBe(1665);
    expect(findEnemy(31600010).hp).toBe(1803);
    expect(findEnemy(31500010).stanceDamageRate).toBe(0.2);
    expect(findEnemy(31600010).stanceDamageRate).toBe(0.2);
  });

  cavalryCases([
    {
      name: "a Broadsword's R1 chain on a Night's Cavalry rider",
      weapon: "Broadsword",
      attack: "R1",
      attributes: stats(10),
      stepLimit: 2,
      enemy: gameEnemy(31500010),
      steps: [[45], [46]],
      stances: [[1.3], [1.3]],
      roundStance: true,
    },
    {
      name: "a Broadsword's R1 chain on a Night's Cavalry horse",
      weapon: "Broadsword",
      attack: "R1",
      attributes: stats(10),
      stepLimit: 2,
      enemy: gameEnemy(31600010),
      steps: [[63], [64]],
      stances: [[1.3], [1.3]],
      roundStance: true,
    },
    {
      name: "a Broadsword's rolling R1 on a Night's Cavalry rider",
      weapon: "Broadsword",
      attack: "Rolling R1",
      attributes: stats(10),
      enemy: gameEnemy(31500010),
      steps: [[37]],
      stances: [[1.3]],
      roundStance: true,
    },
    {
      name: "a Broadsword's rolling R1 on a Night's Cavalry horse",
      weapon: "Broadsword",
      attack: "Rolling R1",
      attributes: stats(10),
      enemy: gameEnemy(31600010),
      steps: [[52]],
      stances: [[1.3]],
      roundStance: true,
    },
    {
      name: "a Broadsword's R2 on a Night's Cavalry rider",
      weapon: "Broadsword",
      attack: "R2",
      attributes: stats(10),
      enemy: gameEnemy(31500010),
      hits: [67],
      stance: [2.2],
      roundStance: true,
    },
    {
      name: "a Broadsword's R2 on a Night's Cavalry horse",
      weapon: "Broadsword",
      attack: "R2",
      attributes: stats(10),
      enemy: gameEnemy(31600010),
      hits: [94],
      stance: [2.2],
      roundStance: true,
    },
    {
      name: "a Broadsword's charged R2 on a Night's Cavalry rider",
      note: "106 and 147 in game once; 96 and 133 nine times in the retest",
      weapon: "Broadsword",
      attack: "Charged R2",
      attributes: stats(10),
      enemy: gameEnemy(31500010),
      hits: [96],
      stance: [6.6],
      roundStance: true,
    },
    {
      name: "a Broadsword's charged R2 on a Night's Cavalry horse",
      note: "106 and 147 in game once; 96 and 133 nine times in the retest",
      weapon: "Broadsword",
      attack: "Charged R2",
      attributes: stats(10),
      enemy: gameEnemy(31600010),
      hits: [133],
      stance: [6.6],
      roundStance: true,
    },
    {
      name: "a Broadsword's jumping R2 on a Night's Cavalry horse",
      weapon: "Broadsword",
      attack: "Jumping R2",
      attributes: stats(10),
      enemy: gameEnemy(31600010),
      steps: [[96]],
      stances: [[4.4]],
      roundStance: true,
    },
    {
      name: "a Broadsword's small riposte on a Night's Cavalry rider",
      weapon: "Broadsword",
      attack: "Small Riposte",
      attributes: stats(10),
      enemy: gameEnemy(31500010),
      steps: [[407]],
      stances: [[0]],
      roundStance: true,
    },
    {
      name: "a Broadsword's charged R2s on a Night's Cavalry rider at NG+1",
      note: "164 / 228 in game, #1 and #2 (165 for the rider while the test rounded defense)",
      weapon: "Broadsword",
      attack: "Charged R2",
      enemy: gameEnemy(31500010, { ngPlus: 1 }),
      steps: [[164], [164]],
      stances: [[6.6], [6.6]],
      roundStance: true,
    },
    {
      name: "a Broadsword's charged R2s on a Night's Cavalry horse at NG+1",
      note: "164 / 228 in game, #1 and #2 (165 for the rider while the test rounded defense)",
      weapon: "Broadsword",
      attack: "Charged R2",
      enemy: gameEnemy(31600010, { ngPlus: 1 }),
      steps: [[228], [228]],
      stances: [[6.6], [6.6]],
      roundStance: true,
    },
    {
      name: "an Iron Ball's charged R2s on a Night's Cavalry rider at NG+1",
      note: notes.ironBall,
      weapon: "Iron Ball",
      attack: "Charged R2",
      enemy: gameEnemy(31500010, { ngPlus: 1 }),
      steps: [
        [105, 105],
        [105, 105],
      ],
      stances: [
        [3.3, 3.3],
        [3.3, 3.3],
      ],
      roundStance: true,
    },
    {
      name: "an Iron Ball's charged R2 on a Night's Cavalry horse at NG+1",
      note: notes.ironBall,
      weapon: "Iron Ball",
      attack: "Charged R2",
      enemy: gameEnemy(31600010, { ngPlus: 1 }),
      hits: [146, 146],
      stance: [3.3, 3.3],
      roundStance: true,
    },
    {
      name: "an Iron Ball's jumping R2 on a Night's Cavalry rider at NG+1",
      note: notes.ironBall,
      weapon: "Iron Ball",
      attack: "Jumping R2",
      enemy: gameEnemy(31500010, { ngPlus: 1 }),
      steps: [[78, 78]],
      stances: [[2.4, 2.4]],
      roundStance: true,
    },
    {
      name: "an Iron Ball's jumping R2 on a Night's Cavalry horse at NG+1",
      note: notes.ironBall,
      weapon: "Iron Ball",
      attack: "Jumping R2",
      enemy: gameEnemy(31600010, { ngPlus: 1 }),
      steps: [[108, 108]],
      stances: [[2.4, 2.4]],
      roundStance: true,
    },
    {
      name: "a Giant-Crusher's charged R2s on a Night's Cavalry rider at NG+1",
      note: notes.crusher,
      weapon: "Giant-Crusher",
      attack: "Charged R2",
      enemy: gameEnemy(31500010, { ngPlus: 1 }),
      steps: [[301], [291]],
      stances: [[9.2], [9.2]],
      roundStance: true,
    },
    {
      name: "a Giant-Crusher's charged R2 on a Night's Cavalry horse at NG+1",
      note: notes.crusher,
      weapon: "Giant-Crusher",
      attack: "Charged R2",
      enemy: gameEnemy(31600010, { ngPlus: 1 }),
      hits: [417],
      stance: [9.2],
      roundStance: true,
    },
    {
      name: "a Flame Art Broadsword's charged R2 on a Night's Cavalry rider",
      note: notes.flameBroad,
      weapon: "Flame Art Broadsword",
      attack: "Charged R2",
      attributes: stats(10),
      enemy: gameEnemy(31500010),
      hits: [120],
      stance: [6.6],
      roundStance: true,
    },
    {
      name: "a Flame Art Broadsword's R1 on a Night's Cavalry rider",
      note: notes.flameBroad,
      weapon: "Flame Art Broadsword",
      attack: "R1",
      attributes: stats(10),
      enemy: gameEnemy(31500010),
      hits: [49],
      stance: [1.3],
      roundStance: true,
    },
    {
      name: "a Flame Art Broadsword's rolling R1 on a Night's Cavalry rider",
      note: notes.flameBroad,
      weapon: "Flame Art Broadsword",
      attack: "Rolling R1",
      attributes: stats(10),
      enemy: gameEnemy(31500010),
      steps: [[38]],
      stances: [[1.3]],
      roundStance: true,
    },
    {
      name: "a Flame Art Broadsword's charged R2 on a Night's Cavalry horse",
      note: notes.flameBroad,
      weapon: "Flame Art Broadsword",
      attack: "Charged R2",
      attributes: stats(10),
      enemy: gameEnemy(31600010),
      hits: [163],
      stance: [6.6],
      roundStance: true,
    },
    {
      name: "a Flame Art Broadsword's R1 on a Night's Cavalry horse",
      note: notes.flameBroad,
      weapon: "Flame Art Broadsword",
      attack: "R1",
      attributes: stats(10),
      enemy: gameEnemy(31600010),
      hits: [67],
      stance: [1.3],
      roundStance: true,
    },
    {
      name: "a Flame Art Broadsword's rolling R1 on a Night's Cavalry horse",
      note: notes.flameBroad,
      weapon: "Flame Art Broadsword",
      attack: "Rolling R1",
      attributes: stats(10),
      enemy: gameEnemy(31600010),
      steps: [[51]],
      stances: [[1.3]],
      roundStance: true,
    },
    {
      name: "a Flame Art Longsword's R1 on Patches",
      note: notes.patches,
      weapon: "Flame Art Longsword",
      attack: "R1",
      attributes: stats(10),
      upgrade: 25,
      enemy: gameEnemy(523090010),
      hits: [290],
    },
    {
      name: "a Flame Art Longsword's R1s on Fia's Twinblade champion",
      note: notes.fiaFlame,
      weapon: "Flame Art Longsword",
      attack: "R1",
      attributes: stats(10),
      upgrade: 25,
      stepLimit: 3,
      enemy: gameEnemy(523610066, { name: "Fia's Champion (Twinblade)" }),
      firstHits: [225, 228, 232],
    },
    {
      name: "a Flame Art Longsword's R1s on Sorcerer Rogier with Flaming Strike",
      note: notes.fiaFlame,
      weapon: "Flame Art Longsword",
      attack: "R1",
      attributes: stats(10),
      upgrade: 25,
      stepLimit: 3,
      buffs: ["Flaming Strike"],
      enemy: gameEnemy(523250066, { name: "Sorcerer Rogier" }),
      firstHits: [345, 348, 351],
    },
    {
      name: "a Coded Sword's R1 on Fia's Twinblade champion",
      note: notes.coded,
      weapon: "Coded Sword",
      attack: "R1",
      upgrade: 25,
      stepLimit: 1,
      enemy: gameEnemy(523610066, { name: "Fia's Champion (Twinblade)", ngPlus: 1 }),
      firstHits: [365],
    },
    {
      name: "a Coded Sword's R1s on Sorcerer Rogier",
      note: notes.coded,
      weapon: "Coded Sword",
      attack: "R1",
      upgrade: 25,
      stepLimit: 3,
      enemy: gameEnemy(523250066, { name: "Sorcerer Rogier", ngPlus: 1 }),
      firstHits: [367, 372, 376],
    },
    {
      name: "a Coded Sword's rolling R1 on Sorcerer Rogier",
      note: notes.coded,
      weapon: "Coded Sword",
      attack: "Rolling R1",
      upgrade: 25,
      stepLimit: 3,
      enemy: gameEnemy(523250066, { name: "Sorcerer Rogier", ngPlus: 1 }),
      firstHits: [332],
    },
    {
      name: "a Coded Sword's charged R2 on Fia's Staff champion",
      note: notes.coded,
      weapon: "Coded Sword",
      attack: "Charged R2",
      upgrade: 25,
      stepLimit: 1,
      enemy: gameEnemy(523610066, { name: "Fia's Champion (Staff)", ngPlus: 1 }),
      firstHits: [606],
    },
    {
      name: "a Coded Sword's R1s on Lionel the Lionhearted",
      note: notes.coded,
      weapon: "Coded Sword",
      attack: "R1",
      upgrade: 25,
      stepLimit: 2,
      enemy: gameEnemy(523290066, { name: "Lionel the Lionhearted", ngPlus: 1 }),
      firstHits: [358, 363],
    },
    {
      name: "a Coded Sword's rolling R1 on Lionel the Lionhearted",
      note: notes.coded,
      weapon: "Coded Sword",
      attack: "Rolling R1",
      upgrade: 25,
      stepLimit: 3,
      enemy: gameEnemy(523290066, { name: "Lionel the Lionhearted", ngPlus: 1 }),
      firstHits: [324],
    },
    {
      name: "a Coded Sword's R2 on Lionel the Lionhearted",
      note: notes.coded,
      weapon: "Coded Sword",
      attack: "R2",
      upgrade: 25,
      stepLimit: 1,
      enemy: gameEnemy(523290066, { name: "Lionel the Lionhearted", ngPlus: 1 }),
      firstHits: [474],
    },
    {
      name: "a Coded Sword's R1s on Fia's Greataxes champion",
      note: notes.coded,
      weapon: "Coded Sword",
      attack: "R1",
      upgrade: 25,
      stepLimit: 2,
      enemy: gameEnemy(523610066, { name: "Fia's Champion (Greataxes)", ngPlus: 1 }),
      firstHits: [367, 372],
    },
    {
      name: "a Longsword's one handed R1 chain on a Small Flying Dragon",
      note: notes.dragon,
      weapon: "Longsword",
      attack: "R1",
      attributes: { str: 23, dex: 13, int: 10, fai: 10, arc: 10 },
      twoHanding: false,
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[28], [29], [29], [30], [36]],
    },
    {
      name: "a Longsword's one handed large riposte on a Small Flying Dragon",
      note: notes.dragon,
      weapon: "Longsword",
      attack: "Large Riposte",
      attributes: { str: 23, dex: 13, int: 10, fai: 10, arc: 10 },
      twoHanding: false,
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[73, 470, 290]],
    },
    {
      name: "a Lightning Longsword's one handed R1s on a Small Flying Dragon in water and rain",
      note: notes.dragon,
      weapon: "Lightning Longsword",
      attack: "R1",
      attributes: { str: 23, dex: 13, int: 10, fai: 10, arc: 10 },
      twoHanding: false,
      stepLimit: 2,
      buffs: ["Water", "Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[25], [26]],
    },
    {
      name: "a Lightning Longsword's two handed R1s on a Small Flying Dragon in water and rain",
      note: notes.dragon,
      weapon: "Lightning Longsword",
      attack: "R1",
      attributes: { str: 23, dex: 13, int: 10, fai: 10, arc: 10 },
      stepLimit: 3,
      buffs: ["Water", "Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[27], [28], [28]],
    },
    {
      name: "a Lightning Longsword's two handed rolling R1 on a Small Flying Dragon in water and rain",
      note: notes.dragon,
      weapon: "Lightning Longsword",
      attack: "Rolling R1",
      attributes: { str: 23, dex: 13, int: 10, fai: 10, arc: 10 },
      buffs: ["Water", "Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[27]],
    },
    {
      name: "a Lightning Longsword's two handed R2 on a Small Flying Dragon in water and rain",
      note: notes.dragon,
      weapon: "Lightning Longsword",
      attack: "R2",
      attributes: { str: 23, dex: 13, int: 10, fai: 10, arc: 10 },
      buffs: ["Water", "Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      hits: [48],
    },
    {
      name: "a Lightning Longsword's two handed charged R2 on a Small Flying Dragon in water and rain",
      note: notes.dragon,
      weapon: "Lightning Longsword",
      attack: "Charged R2",
      attributes: { str: 23, dex: 13, int: 10, fai: 10, arc: 10 },
      buffs: ["Water", "Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      hits: [89],
    },
    {
      name: "a Lightning Longsword's two handed large riposte on a Small Flying Dragon in water and rain",
      note: notes.dragon,
      weapon: "Lightning Longsword",
      attack: "Large Riposte",
      attributes: { str: 23, dex: 13, int: 10, fai: 10, arc: 10 },
      buffs: ["Water", "Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[58, 470, 346]],
    },
    {
      name: "a Lightning Longsword's two handed R1s on a Small Flying Dragon in rain",
      note: `${notes.dragon} ${notes.rain}`,
      weapon: "Lightning Longsword",
      attack: "R1",
      attributes: { str: 23, dex: 13, int: 10, fai: 10, arc: 10 },
      stepLimit: 4,
      buffs: ["Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[26], [26], [27], [28]],
    },
    {
      name: "a Lightning Longsword's two handed large riposte on a Small Flying Dragon in rain",
      note: `${notes.dragon} ${notes.rain}`,
      weapon: "Lightning Longsword",
      attack: "Large Riposte",
      attributes: { str: 23, dex: 13, int: 10, fai: 10, arc: 10 },
      buffs: ["Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[55, 470, 331]],
    },
    {
      name: "a Flame Art Longsword's two handed running R1 on a Small Flying Dragon in water and rain",
      note: notes.flameDragon,
      weapon: "Flame Art Longsword",
      attack: "Running R1",
      attributes: { str: 23, dex: 13, int: 10, fai: 99, arc: 10 },
      buffs: ["Water", "Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[35]],
    },
    {
      name: "a Flame Art Longsword's two handed R1s on a Small Flying Dragon in water and rain",
      note: notes.flameDragon,
      weapon: "Flame Art Longsword",
      attack: "R1",
      attributes: { str: 23, dex: 13, int: 10, fai: 99, arc: 10 },
      stepLimit: 2,
      buffs: ["Water", "Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[30], [31]],
    },
    {
      name: "a Flame Art Longsword's two handed large riposte on a Small Flying Dragon in water and rain",
      note: notes.flameDragon,
      weapon: "Flame Art Longsword",
      attack: "Large Riposte",
      attributes: { str: 23, dex: 13, int: 10, fai: 99, arc: 10 },
      buffs: ["Water", "Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[62, 470, 314]],
    },
    {
      name: "a Flame Art Longsword's two handed R1s on a Small Flying Dragon in rain",
      note: notes.flameDragon,
      weapon: "Flame Art Longsword",
      attack: "R1",
      attributes: { str: 23, dex: 13, int: 10, fai: 99, arc: 10 },
      stepLimit: 4,
      buffs: ["Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[32], [33], [33], [34]],
    },
    {
      name: "a Flame Art Longsword's two handed charged R2 on a Small Flying Dragon in water and rain",
      note: notes.flameCharged,
      weapon: "Flame Art Longsword",
      attack: "Charged R2",
      attributes: { str: 23, dex: 13, int: 10, fai: 99, arc: 10 },
      buffs: ["Water", "Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      hits: [88],
    },
    {
      name: "a Flame Art Longsword's two handed charged R2 on a Small Flying Dragon in rain",
      note: notes.flameCharged,
      weapon: "Flame Art Longsword",
      attack: "Charged R2",
      attributes: { str: 23, dex: 13, int: 10, fai: 99, arc: 10 },
      buffs: ["Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      hits: [94],
    },
    {
      name: "a Flame Art Longsword's two handed large riposte on a Small Flying Dragon in rain",
      note: notes.flameCharged,
      weapon: "Flame Art Longsword",
      attack: "Large Riposte",
      attributes: { str: 23, dex: 13, int: 10, fai: 99, arc: 10 },
      buffs: ["Rain"],
      enemy: gameEnemy(45050042, { ngPlus: 3 }),
      steps: [[66, 470, 328]],
    },
  ]);
});
