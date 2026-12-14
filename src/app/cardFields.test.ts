import { describe, expect, it } from "vitest";
import { AttackPowerType, type Attributes, type BuildResult } from "../engine/types.ts";
import { formatAdded, getCardFields, getChangedStats, getSortOptions } from "./cardFields.ts";

const start = { vig: 10, min: 10, end: 10, str: 14, dex: 13, int: 9, fai: 9, arc: 7 } as Attributes;

describe("getChangedStats", () => {
  it("lists only the stats that changed, in order, with their change", () => {
    const attributes = { ...start, dex: 63, str: 22 };
    const changes = getChangedStats({ attributes, ineffectiveAttributes: ["str"] }, start);
    expect(
      changes.map(({ label, value, added, ineffective }) => [label, value, added, ineffective]),
    ).toEqual([
      ["Str", 22, 8, true],
      ["Dex", 63, 50, false],
    ]);
  });

  it("lists nothing when no stat changed", () => {
    expect(getChangedStats({ attributes: start, ineffectiveAttributes: [] }, start)).toEqual([]);
  });

  it("formats gains and losses", () => {
    expect(formatAdded(50)).toBe("+50");
    expect(formatAdded(-3)).toBe("−3");
  });
});

const noFields = {
  showDps: false,
  showNoRespec: false,
  showDamagePerStamina: false,
  showPotential: false,
  showStance: false,
  showStancePerStamina: false,
  showStamina: false,
  statusTypes: [],
  showLevel: false,
  showStoppedBy: false,
  showScaling: false,
  showRequirements: false,
};

describe("getCardFields", () => {
  const result = {
    finalValue: 1000,
    attackStance: 31.46,
    attackStamina: 22,
    potential: 0.456,
    attackStatus: { [AttackPowerType.BLEED]: 120 },
    scaling: { dex: 0.65, str: 0.3, arc: 0 },
    requirements: { str: 11, dex: 18 },
  } as unknown as BuildResult;

  it("has nothing when no optional column is on", () => {
    expect(getCardFields(result, noFields)).toEqual([]);
  });

  it("has the values of the columns that are on", () => {
    expect(
      getCardFields(result, {
        ...noFields,
        showStance: true,
        showStamina: true,
        showPotential: true,
        statusTypes: [AttackPowerType.BLEED, AttackPowerType.FROST],
      }),
    ).toEqual([
      { label: "Potential", value: "46%" },
      { label: "Stance", value: "31.5" },
      { label: "Stamina", value: "22" },
      { label: "Bleed", value: "120" },
    ]);
  });

  it("skips values a result doesn't have", () => {
    const bare = { finalValue: 1 } as unknown as BuildResult;
    expect(getCardFields(bare, { ...noFields, showStance: true, showPotential: true })).toEqual([]);
  });

  it("lists scaling and requirements by stat", () => {
    expect(
      getCardFields(result, { ...noFields, showScaling: true, showRequirements: true }),
    ).toEqual([
      { label: "Scaling", value: "Str 30 Dex 65" },
      { label: "Requires", value: "Str 11 Dex 18" },
    ]);
  });
});

describe("getSortOptions", () => {
  const base = {
    showDps: false,
    valueLabel: "Total damage",
    showDamagePerStamina: false,
    showPotential: false,
    showHits: false,
    showStance: false,
    showStancePerStamina: false,
    showStamina: false,
    statusTypes: [],
    showLevel: false,
    scalingAttributes: [],
    requirementAttributes: [],
  };

  it("always offers the weapon and the value", () => {
    expect(getSortOptions(base).map((option) => option.value)).toEqual(["name", "total"]);
  });

  it("adds the columns that are shown, labelled as their headings", () => {
    const options = getSortOptions({
      ...base,
      showDps: true,
      showStamina: true,
      statusTypes: [AttackPowerType.BLEED],
    });
    expect(options.map((option) => [option.value, option.label])).toEqual([
      ["name", "Weapon"],
      ["total", "DPS"],
      ["stamina", "Stamina/s"],
      [`status:${AttackPowerType.BLEED}`, "Bleed/s"],
    ]);
  });

  it("offers a sort for each stat's scaling and requirement given", () => {
    const options = getSortOptions({
      ...base,
      scalingAttributes: ["str", "dex"],
      requirementAttributes: ["dex"],
    });
    expect(options.slice(2).map((option) => [option.value, option.label])).toEqual([
      ["scaling:str", "Strength scaling"],
      ["scaling:dex", "Dexterity scaling"],
      ["requirement:dex", "Dexterity requirement"],
    ]);
  });
});
