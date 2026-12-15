import { describe, expect, it } from "vitest";
import { AttackPowerType } from "../engine/types.ts";
import { statusSortBy } from "./useAppState.ts";
import { getTabColumns, isTableTab, type TabColumns } from "./tableTabs.ts";

const none: TabColumns = {
  showTotal: true,
  showHits: false,
  showNoRespec: false,
  showStance: false,
  showStancePerStamina: false,
  showStanceBreak: false,
  showStamina: false,
  showDamagePerStamina: false,
  statusColumns: [],
  showScaling: false,
  showRequirements: false,
  showLevel: false,
};

describe("getTabColumns", () => {
  it("shows every column without tabs when only the damage tab has columns", () => {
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
      showStancePerStamina: true,
      showDamagePerStamina: true,
      statusColumns: [AttackPowerType.BLEED],
      showLevel: true,
    };
    const { tabs, tab, shown } = getTabColumns(columns, "stance", "total");
    expect(tabs).toEqual(["damage", "stance", "stamina", "status", "build"]);
    expect(tab).toBe("stance");
    expect(shown).toEqual({ ...none, showTotal: false, showStance: true });
    expect(getTabColumns(columns, "stamina", "total").shown).toEqual({
      ...none,
      showTotal: false,
      showStamina: true,
      showStancePerStamina: true,
      showDamagePerStamina: true,
    });
    expect(getTabColumns(columns, "status", "total").shown).toEqual({
      ...none,
      showTotal: false,
      statusColumns: [AttackPowerType.BLEED],
    });
    expect(getTabColumns(columns, "build", "total").shown).toEqual({
      ...none,
      showTotal: false,
      showLevel: true,
    });
    expect(getTabColumns(columns, "damage", "total").shown).toEqual({ ...none, showHits: true });
  });

  it("has a damage tab for the value even with no other damage column", () => {
    const columns = { ...none, showRequirements: true };
    const { tabs, tab, shown } = getTabColumns(columns, "stance", "total");
    expect(tabs).toEqual(["damage", "build"]);
    expect(tab).toBe("damage");
    expect(shown).toEqual(none);
  });

  it("keeps the sort's column on every tab, except the value's", () => {
    const columns = {
      ...none,
      showHits: true,
      showStance: true,
      statusColumns: [AttackPowerType.BLEED, AttackPowerType.FROST],
      showRequirements: true,
      showLevel: true,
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
    expect(getTabColumns(columns, "damage", "level").shown.showLevel).toBe(true);
    expect(getTabColumns(columns, "stance", "total").shown.showTotal).toBe(false);
  });
});

describe("isTableTab", () => {
  it("accepts the tabs only", () => {
    expect(isTableTab("build")).toBe(true);
    expect(isTableTab("stamina")).toBe(true);
    expect(isTableTab("columns")).toBe(false);
    expect(isTableTab(undefined)).toBe(false);
  });
});
