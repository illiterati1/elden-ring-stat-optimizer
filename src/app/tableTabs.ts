import type { AttackPowerType } from "../engine/types.ts";
import type { SortBy } from "./useAppState.ts";

/**
 * The table's optional columns, split into tabs so turning many on doesn't make the table too wide
 * to read. Weapon, the choice columns and final stats are on every tab.
 */
export const tableTabs = [
  { id: "damage", label: "Damage" },
  { id: "stance", label: "Stance" },
  { id: "stamina", label: "Stamina" },
  { id: "status", label: "Status" },
  { id: "build", label: "Build" },
] as const;

export type TableTab = typeof tableTabs[number]["id"];

export const isTableTab = (value: unknown): value is TableTab =>
  tableTabs.some((tab) => tab.id === value);

/** The optional columns the settings turn on */
export interface TabColumns {
  /** The value column (total damage or DPS), always on */
  showTotal: boolean;
  showHits: boolean;
  showNoRespec: boolean;
  showStance: boolean;
  showStancePerStamina: boolean;
  /** The To break column (the enemy's stance) is on */
  showStanceBreak: boolean;
  showStamina: boolean;
  showDamagePerStamina: boolean;
  statusColumns: readonly AttackPowerType[];
  showScaling: boolean;
  showRequirements: boolean;
  /** The final level column (on when rows differ in it) */
  showLevel: boolean;
}

/**
 * Each optional column's tab, and the sort it's the column of, if any. The value column has none:
 * it's the default sort, so keeping it on every tab for its sort would keep it on every tab.
 */
const columnTabs: {
  [K in Exclude<keyof TabColumns, "statusColumns">]: [TableTab, (sortBy: SortBy) => boolean];
} = {
  showTotal: ["damage", () => false],
  showHits: ["damage", (sortBy) => sortBy === "repeatTime"],
  showNoRespec: ["damage", () => false],
  showStance: ["stance", (sortBy) => sortBy === "stance"],
  showStancePerStamina: ["stamina", (sortBy) => sortBy === "stancePerStamina"],
  showStanceBreak: ["stance", () => false],
  showStamina: ["stamina", (sortBy) => sortBy === "stamina"],
  showDamagePerStamina: ["stamina", (sortBy) => sortBy === "damagePerStamina"],
  showScaling: ["build", (sortBy) => sortBy.startsWith("scaling:")],
  showRequirements: ["build", (sortBy) => sortBy.startsWith("requirement:")],
  showLevel: ["build", (sortBy) => sortBy === "level"],
};

/**
 * @param tab the tab picked; if it has no columns on, the first tab that does
 * @returns the tabs with columns on (none if fewer than two: everything shows, without tabs), the
 * tab shown, and the columns shown: the tab's, and the sort's column wherever it is, so switching
 * tabs never sorts the rows again
 */
export function getTabColumns(columns: TabColumns, tab: TableTab, sortBy: SortBy) {
  const has = new Set<TableTab>();
  for (const [key, [columnTab]] of Object.entries(columnTabs)) {
    if (columns[key as keyof typeof columnTabs]) has.add(columnTab);
  }
  if (columns.statusColumns.length > 0) has.add("status");
  const tabs = tableTabs.filter(({ id }) => has.has(id)).map(({ id }) => id);
  if (tabs.length < 2) return { tabs: [] as TableTab[], tab: undefined, shown: columns };
  const shownTab = has.has(tab) ? tab : tabs[0];
  const shown = { ...columns };
  for (const [key, [columnTab, sorts]] of Object.entries(columnTabs)) {
    shown[key as keyof typeof columnTabs] &&= columnTab === shownTab || sorts(sortBy);
  }
  if (shownTab !== "status") {
    shown.statusColumns = columns.statusColumns.filter((type) => sortBy === `status:${type}`);
  }
  return { tabs, tab: shownTab, shown };
}
