/**
 * Drift guard: the enum lists types.ts writes the engine's keys with equal the engine's
 */
import { describe, expect, it } from "vitest";
import { constants } from "./constants.ts";
import { getPageData } from "./pageData.ts";
import {
  allAttributes,
  allDamageTypes,
  allEnemyTypes,
  allPhysicalTypes,
  allStats,
  allStatusTypes,
  AttackPowerType,
  WeaponType,
} from "./types.ts";

describe("types.ts enums", () => {
  it("equal the engine's lists", () => {
    const { enums } = constants;
    expect(allAttributes).toEqual(enums.attributes);
    expect(allDamageTypes).toEqual(enums.damageTypes);
    expect(allStatusTypes).toEqual(enums.statusTypes);
    expect(allPhysicalTypes).toEqual(enums.physicalTypes);
    expect(allEnemyTypes).toEqual(enums.enemyTypes);
    expect(allStats).toEqual(enums.stats);
  });

  it("number every damage type and status as the engine does", () => {
    expect(Object.values(AttackPowerType)).toEqual([
      ...constants.enums.damageTypes,
      ...constants.enums.statusTypes,
    ]);
  });

  it("have every stack tier (StackTier)", () => {
    expect(constants.stackTiers).toEqual([0, 1, 2, 3]);
  });

  it("have every weapon type the engine's weapons and ammunition use", () => {
    const weaponTypes = new Set<number>(Object.values(WeaponType));
    const used = new Set([
      ...getPageData(false).weapons.map((weapon) => weapon.weaponType),
      ...constants.weaponTypeAmmoClasses.map(([weaponType]) => weaponType),
    ]);
    expect([...used].filter((weaponType) => !weaponTypes.has(weaponType))).toEqual([]);
  });
});
