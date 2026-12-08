import { describe, expect, it } from "vitest";
import { AttackPowerType } from "../calculator/attackPowerTypes.ts";
import type { AttackDataHit } from "../optimizer/build.ts";
import type { BuildRequest } from "../engine/types.ts";
import { findWeapon, getRequestTypes, passesFilters } from "../engine/engine.ts";
import { defaultWeaponFilters, type WeaponFilters } from "./weaponFilters.ts";
import { RustRequestBuilder } from "./rustRequests.ts";
import { defaultAppState } from "./useAppState.ts";

/** A built request's fields the filters don't read, with no attack, buffs or off hand weapon */
const template = (() => {
  const builder = new RustRequestBuilder(defaultAppState);
  try {
    const [built] = builder.weaponRequests("Uchigatana", undefined, {
      attack: "R1",
      ashOfWar: "",
      upgradeLevel: 25,
      twoHanding: false,
    });
    const { attack: _a, buffs: _b, offhand: _o, catalyst: _c, ...rest } = built;
    return rest;
  } finally {
    builder.free();
  }
})();

/** A request for the weapon with this name, at +25 */
function request(name: string, extra: Partial<BuildRequest> = {}): BuildRequest {
  if (!findWeapon(name)) throw new Error(`No weapon named ${name}`);
  return { ...template, weapon: name, regularUpgradeLevel: 25, ...extra };
}

/** The game data's weapon with this name */
const weapon = (name: string) => findWeapon(name)!;

const hit = (extra: Partial<AttackDataHit> = {}): AttackDataHit => ({
  motionValue: 100,
  statusMotionValue: 100,
  stanceMotionValue: 100,
  physicalType: "standard",
  ...extra,
});

describe("weapon filters", () => {
  it("finds the weapon's own damage types and statuses", () => {
    const types = getRequestTypes(request("Fire Uchigatana"));
    expect(types.has(AttackPowerType.PHYSICAL)).toBe(true);
    expect(types.has(AttackPowerType.FIRE)).toBe(true);
    expect(types.has(AttackPowerType.BLEED)).toBe(true);
    expect(types.has(AttackPowerType.MAGIC)).toBe(false);
  });

  it("counts a weapon buff's damage and status", () => {
    const flat = [0, 0, 0, 0, 0];
    flat[AttackPowerType.LIGHTNING] = 110;
    const types = getRequestTypes(
      request("Uchigatana", {
        buffs: [{ flat }, { status: { [AttackPowerType.POISON]: 100 } }],
      }),
    );
    expect(types.has(AttackPowerType.LIGHTNING)).toBe(true);
    expect(types.has(AttackPowerType.POISON)).toBe(true);
  });

  it("counts an attack's own flat attack, but not damage types its hits don't use", () => {
    const flatAttack = [0, 0, 0, 0, 0];
    flatAttack[AttackPowerType.HOLY] = 50;
    const types = getRequestTypes(
      request("Fire Uchigatana", {
        attack: {
          steps: [[hit({ motionValues: [100, 100, 0, 100, 100], flatAttack })]],
          weights: [1],
          stanceBase: 10,
        },
      }),
    );
    expect(types.has(AttackPowerType.HOLY)).toBe(true);
    expect(types.has(AttackPowerType.FIRE)).toBe(false);
  });

  it("filters by any of the checked types and by weight", () => {
    const fire = { ...defaultWeaponFilters, damageTypes: [AttackPowerType.FIRE] };
    expect(passesFilters(request("Fire Uchigatana"), fire)).toBe(true);
    expect(passesFilters(request("Uchigatana"), fire)).toBe(false);
    expect(
      passesFilters(request("Uchigatana"), {
        ...fire,
        damageTypes: [AttackPowerType.FIRE, AttackPowerType.PHYSICAL],
      }),
    ).toBe(true);

    const uchigatana = request("Uchigatana");
    const light = { ...defaultWeaponFilters, maxWeight: { enabled: true, value: 5 } };
    expect(weapon("Uchigatana").weight).toBe(5.5);
    expect(passesFilters(uchigatana, light)).toBe(false);
    expect(passesFilters(uchigatana, { ...light, maxWeight: { enabled: true, value: 5.5 } })).toBe(
      true,
    );
  });

  it("leaves out DLC weapons for base game only", () => {
    const baseGame = { ...defaultWeaponFilters, baseGameOnly: true };
    expect(passesFilters(request("Uchigatana"), baseGame)).toBe(true);
    expect(passesFilters(request("Star-Lined Sword"), baseGame)).toBe(false);
  });

  it("filters by max requirements, including the off hand weapon's", () => {
    const max = (value: Partial<WeaponFilters["maxRequirements"]["value"]>) => ({
      ...defaultWeaponFilters,
      maxRequirements: {
        enabled: true,
        value: { ...defaultWeaponFilters.maxRequirements.value, ...value },
      },
    });
    const uchigatana = request("Uchigatana");
    expect(weapon("Uchigatana").requirements).toMatchObject({ str: 11, dex: 15 });
    expect(passesFilters(uchigatana, max({ str: 11, dex: 15 }))).toBe(true);
    expect(passesFilters(uchigatana, max({ dex: 14 }))).toBe(false);
    expect(
      passesFilters(uchigatana, {
        ...max({ dex: 14 }),
        maxRequirements: {
          ...max({ dex: 14 }).maxRequirements,
          enabled: false,
        },
      }),
    ).toBe(true);

    const powerstanced = request("Uchigatana", {
      offhand: { weapon: "Greatsword", regularUpgradeLevel: 25, stanceBase: 0 },
    });
    expect(passesFilters(powerstanced, max({ str: 11, dex: 15 }))).toBe(false);
  });

  it("filters by the stats a weapon scales with, all of them", () => {
    const filters = (scalesWith: WeaponFilters["scalesWith"]) => ({
      ...defaultWeaponFilters,
      scalesWith,
    });
    expect(passesFilters(request("Uchigatana"), filters(["str", "dex"]))).toBe(true);
    expect(passesFilters(request("Uchigatana"), filters(["int"]))).toBe(false);
    expect(passesFilters(request("Magic Uchigatana"), filters(["dex", "int"]))).toBe(true);
    expect(passesFilters(request("Heavy Uchigatana"), filters(["dex"]))).toBe(false);
  });

  it("filters by the weapon's own physical damage type, including standard", () => {
    const filters = (physicalTypes: WeaponFilters["physicalTypes"]) => ({
      ...defaultWeaponFilters,
      physicalTypes,
    });
    expect(passesFilters(request("Uchigatana"), filters(["slash"]))).toBe(true);
    expect(passesFilters(request("Uchigatana"), filters(["strike", "pierce"]))).toBe(false);
    expect(passesFilters(request("Club"), filters(["strike"]))).toBe(true);
    expect(passesFilters(request("Rapier"), filters(["pierce"]))).toBe(true);
    expect(passesFilters(request("Longsword"), filters(["standard"]))).toBe(true);
    expect(passesFilters(request("Longsword"), filters(["slash"]))).toBe(false);
  });

  it("filters by a chosen attack's hits' physical damage types, not the weapon's", () => {
    const filters = (physicalTypes: WeaponFilters["physicalTypes"]) => ({
      ...defaultWeaponFilters,
      physicalTypes,
    });
    const magic = [0, 100, 0, 0, 0];
    const attack = {
      steps: [
        [hit({ physicalType: "pierce" })],
        // No physical damage, so its type doesn't count
        [hit({ physicalType: "strike", motionValues: magic })],
        // Not counted
        [hit({ physicalType: "standard", notCounted: true })],
      ],
      weights: [1, 1, 1],
      stanceBase: 10,
    };
    const uchigatana = request("Uchigatana", { attack });
    expect(passesFilters(uchigatana, filters(["pierce"]))).toBe(true);
    expect(passesFilters(uchigatana, filters(["slash"]))).toBe(false);
    expect(passesFilters(uchigatana, filters(["strike", "standard"]))).toBe(false);
  });
});
