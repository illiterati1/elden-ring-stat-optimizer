/**
 * The game constants and no-data calls from Rust (src/engine) equal the TS ones they replace
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { GameData } from "../src/app/appRequests.ts";
import { decodeRegulationData } from "../src/regulationData.ts";
import { allAttributes } from "../src/calculator/attributes.ts";
import { allDamageTypes, allStatusTypes } from "../src/calculator/attackPowerTypes.ts";
import { allEnemyTypes } from "../src/calculator/weapon.ts";
import {
  maxRegularUpgradeLevel,
  maxSpecialUpgradeLevel,
  scadutreeBlessingRates,
  toSpecialUpgradeLevel,
} from "../src/optimizer/build.ts";
import { allPhysicalTypes } from "../src/optimizer/defense.ts";
import { maxCharacterLevel } from "../src/optimizer/runes.ts";
import {
  allStats,
  getCharacterLevel,
  getPlannedStats,
  startingClasses,
  type Stats,
} from "../src/optimizer/startingClasses.ts";
import { ammoClassLabels, weaponTypeAmmoClasses } from "../src/app/useAmmo.ts";
import {
  ashAttack,
  fixedSkillsChoice,
  getAshChoices,
  parseAshChoice,
} from "../src/app/useAshes.ts";
import { stackTiers } from "../src/app/useBuffs.ts";
import { getNgPlusLabel, getNgPlusStanceRate, maxNgPlus } from "../src/app/useEnemies.ts";
import {
  allAttacks,
  attackTimingNotes,
  chainAttacks,
  expandMovesets,
  mountedAttacks,
  oneOffAttacks,
} from "../src/app/useMovesets.ts";
import { labelSeparator, withGrip, withUpgradeLevel } from "../src/app/weaponRequests.ts";
import { constants } from "../src/engine/constants.ts";
import * as engine from "../src/engine/engine.ts";
/** The game JSON in public/, as the TS read it (this test goes with the TS) */
function readGameData(): GameData {
  const read = (file: string) =>
    JSON.parse(readFileSync(new URL(`../public/${file}`, import.meta.url), "utf8"));
  return {
    weapons: decodeRegulationData(read("regulation-vanilla-v1.17.js")),
    buffs: read("buffs.json").buffs,
    ammo: read("ammo.json"),
    ashes: read("ashes.json"),
    enemyAreas: read("enemies.json").areas,
    movesets: expandMovesets(read("movesets.json")),
    buffable: read("buffable.json"),
  };
}

const data = readGameData();

describe("game constants from Rust", () => {
  it("equal the TS values", () => {
    expect(constants.startingClasses).toEqual(startingClasses);
    expect(Object.keys(constants.startingClasses)).toEqual(Object.keys(startingClasses));
    expect(constants.maxCharacterLevel).toBe(maxCharacterLevel);
    expect(constants.maxRegularUpgradeLevel).toBe(maxRegularUpgradeLevel);
    expect(constants.maxSpecialUpgradeLevel).toBe(maxSpecialUpgradeLevel);
    expect(constants.scadutreeBlessingRates).toEqual(scadutreeBlessingRates);
    expect(constants.maxNgPlus).toBe(maxNgPlus);
    expect(constants.ashAttack).toBe(ashAttack);
    expect(constants.fixedSkillsChoice).toBe(fixedSkillsChoice);
    expect(constants.labelSeparator).toBe(labelSeparator);
    expect(constants.stackTiers).toEqual(stackTiers);
    expect(constants.allAttacks).toEqual(allAttacks);
    // (in the same order, as the TS sets iterate)
    expect([...constants.chainAttacks]).toEqual([...chainAttacks]);
    expect([...constants.mountedAttacks]).toEqual([...mountedAttacks]);
    expect([...constants.oneOffAttacks]).toEqual([...oneOffAttacks]);
    expect(constants.attackTimingNotes).toEqual(attackTimingNotes);
    expect(Object.keys(constants.attackTimingNotes)).toEqual(Object.keys(attackTimingNotes));
    expect(constants.ammoClassLabels).toEqual(ammoClassLabels);
    expect([...constants.weaponTypeAmmoClasses]).toEqual([...weaponTypeAmmoClasses]);
  });

  it("have the enum lists the TS encodes the boundary with", () => {
    expect(constants.enums).toEqual({
      attributes: allAttributes,
      damageTypes: allDamageTypes,
      statusTypes: allStatusTypes,
      physicalTypes: allPhysicalTypes,
      enemyTypes: allEnemyTypes,
      stats: allStats,
    });
  });
});

describe("no-data calls from Rust", () => {
  const classes = Object.values(startingClasses);
  const plans: Partial<Stats>[] = [
    {},
    { str: 99 },
    { vig: 1, dex: 150 },
    { int: 40, fai: 40, arc: 12.5 },
    Object.fromEntries(allStats.map((stat) => [stat, 60])),
  ];
  const leveled = (base: Stats, add: number): Stats =>
    Object.fromEntries(
      allStats.map((stat, i) => [stat, base[stat] + ((add * (i + 1)) % 37)]),
    ) as Stats;

  it("getCharacterLevel and getPlannedStats equal the TS", () => {
    for (const base of classes) {
      for (const stats of [base, leveled(base, 5), leveled(base, 30)]) {
        expect(engine.getCharacterLevel(stats)).toBe(getCharacterLevel(stats));
        for (const planned of plans) {
          const plan = engine.getPlannedStats(stats, planned, base);
          expect(plan).toEqual(getPlannedStats(stats, planned, base));
          expect(engine.getCharacterLevel(plan)).toBe(getCharacterLevel(plan));
        }
      }
    }
  });

  it("toSpecialUpgradeLevel equals the TS at every level", () => {
    for (let level = 0; level <= maxRegularUpgradeLevel; level++) {
      expect(engine.toSpecialUpgradeLevel(level)).toBe(toSpecialUpgradeLevel(level));
    }
  });

  it("NG+ stance rates and labels equal the TS", () => {
    for (let ngPlus = 0; ngPlus <= maxNgPlus + 1; ngPlus++) {
      expect(engine.getNgPlusStanceRate(ngPlus)).toBe(getNgPlusStanceRate(ngPlus));
      expect(engine.getNgPlusLabel(ngPlus)).toBe(getNgPlusLabel(ngPlus));
    }
  });

  it("parseAshChoice equals the TS on every ash choice", () => {
    const choices = getAshChoices(data.ashes);
    expect(choices.length).toBeGreaterThan(100);
    const values = [...choices.map(({ value }) => value), fixedSkillsChoice, "", "a + b + c"];
    for (const value of values) {
      expect(engine.parseAshChoice(value)).toStrictEqual(parseAshChoice(value));
    }
  });

  it("withGrip equals the TS on every attack label", () => {
    const labels = [
      ...allAttacks,
      ashAttack,
      "",
      ...getAshChoices(data.ashes).map(({ label }) => label),
    ];
    for (const label of labels) {
      for (const twoHanding of [false, true]) {
        expect(engine.withGrip(label, twoHanding)).toBe(withGrip(label, twoHanding));
      }
    }
  });

  it("withUpgradeLevel equals the TS for each kind of weapon at every level", () => {
    const byMaxLevel = new Map(data.weapons.map((weapon) => [weapon.maxUpgradeLevel, weapon]));
    expect(byMaxLevel.size).toBeGreaterThan(1);
    for (const weapon of [undefined, ...byMaxLevel.values()]) {
      for (let level = 0; level <= maxRegularUpgradeLevel; level++) {
        expect(engine.withUpgradeLevel(weapon, "Longsword", level)).toBe(
          withUpgradeLevel(weapon, "Longsword", level),
        );
      }
    }
  });
});
