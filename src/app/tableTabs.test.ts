import { describe, expect, it } from "vitest";
import { AttackPowerType } from "../engine/types.ts";
import { statusSortBy } from "./useAppState.ts";
import { getTabColumns, isTableTab, type TabColumns } from "./tableTabs.ts";

const none: TabColumns = {
  showHits: false,
  showNoRespec: false,
  showPotential: false,
  showStance: false,
  showStancePerStamina: false,
  showStanceBreak: false,
  showStamina: false,
  showDamagePerStamina: false,
  statusColumns: [],
  showScaling: false,
  showRequirements: false,
};

describe("getTabColumns", () => {
  it("shows every column without tabs when one tab or none has columns", () => {
    const columns = { ...none, showHits: true, showNoRespec: true };
    expect(getTabColumns(columns, "stance", "total")).toEqual({
      tabs: [],
      tab: undefined,
      shown: columns,
    });
    expect(getTabColumns(none, "damage", "total").tabs).toEqual([]);
  });

  it("shows the tab's columns, in tab order", () => {
    const columns = {
      ...none,
      showHits: true,
      showStance: true,
      showStamina: true,
      statusColumns: [AttackPowerType.BLEED],
      showScaling: true,
    };
    const { tabs, tab, shown } = getTabColumns(columns, "stance", "total");
    expect(tabs).toEqual(["damage", "stance", "stamina", "status", "build"]);
    expect(tab).toBe("stance");
    expect(shown).toEqual({ ...none, showStance: true });
    expect(getTabColumns(columns, "stamina", "total").shown).toEqual({ ...none, showStamina: true });
    expect(getTabColumns(columns, "status", "total").shown).toEqual({
      ...none,
      statusColumns: [AttackPowerType.BLEED],
    });
  });

  it("falls back to the first tab with columns", () => {
    const columns = { ...none, showHits: true, showRequirements: true };
    const { tab, shown } = getTabColumns(columns, "stance", "total");
    expect(tab).toBe("damage");
    expect(shown).toEqual({ ...none, showHits: true });
  });

  it("keeps the sort's column on every tab", () => {
    const columns = {
      ...none,
      showHits: true,
      showStance: true,
      statusColumns: [AttackPowerType.BLEED, AttackPowerType.FROST],
      showRequirements: true,
    };
    expect(getTabColumns(columns, "damage", "stance").shown).toEqual({
      ...none,
      showHits: true,
      showStance: true,
    });
    expect(
      getTabColumns(columns, "damage", statusSortBy(AttackPowerType.FROST)).shown.statusColumns,
    ).toEqual([AttackPowerType.FROST]);
    expect(getTabColumns(columns, "damage", "requirement:str").shown.showRequirements).toBe(true);
  });
});

describe("isTableTab", () => {
  it("accepts the tabs only", () => {
    expect(isTableTab("build")).toBe(true);
    expect(isTableTab("columns")).toBe(false);
    expect(isTableTab(undefined)).toBe(false);
  });
});
