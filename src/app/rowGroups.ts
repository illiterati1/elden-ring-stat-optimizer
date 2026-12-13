/** What the results table's rows are grouped by: none (a flat list), or one of the row's choices */
export const groupByOptions = ["none", "weapon", "affinity", "attack"] as const;

export type GroupBy = typeof groupByOptions[number];

export const isGroupBy = (value: unknown): value is GroupBy =>
  groupByOptions.includes(value as GroupBy);

export const groupByLabels: Record<GroupBy, string> = {
  none: "None",
  weapon: "Weapon",
  affinity: "Affinity",
  attack: "Attack",
};

/** Rows sharing a value of the grouped choice */
export interface RowGroup<T> {
  /** The value, e.g. "Uchigatana" */
  key: string;
  rows: T[];
  /** Shows all its rows, never closed (the rows without a result, which have no choices) */
  flat?: boolean;
}

/**
 * @param sorted rows in the table's order
 * @returns the rows in groups by their key: groups in the order of their first (best) row, rows in
 * the table's order within each
 */
export function groupRows<T>(sorted: readonly T[], getKey: (row: T) => string): RowGroup<T>[] {
  const groups = new Map<string, RowGroup<T>>();
  for (const row of sorted) {
    const key = getKey(row);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { key, rows: [] }));
    group.rows.push(row);
  }
  return [...groups.values()];
}

/** How many rows a closed group shows */
export const groupRowsShown = 3;

/** A line of the grouped table: a row, or a group's button to show the rest of it or fewer */
export type GroupedLine<T> =
  | {
      kind: "row";
      row: T;
      /** The first row of its group (which reads as its header) */
      groupStart: boolean;
      /** The first line of the first group */
      first: boolean;
    }
  | {
      kind: "more";
      group: string;
      /** The group's rows not shown while it's closed */
      hidden: number;
      open: boolean;
    };

/**
 * @param open the keys of the groups opened to show all their rows
 * @param rowLimit the most rows shown, counting only the rows the groups show (a group's button
 * after the limit isn't shown)
 * @returns the table's lines, and how many rows the groups show without the limit
 */
export function getGroupedLines<T>(
  groups: readonly RowGroup<T>[],
  open: ReadonlySet<string>,
  rowLimit: number,
) {
  const lines: GroupedLine<T>[] = [];
  let shownRows = 0;
  let total = 0;
  for (const group of groups) {
    // A group one row longer than it shows closed shows that row too, rather than a button for it
    const collapsible = !group.flat && group.rows.length > groupRowsShown + 1;
    const visible = collapsible && !open.has(group.key) ? groupRowsShown : group.rows.length;
    total += visible;
    group.rows.slice(0, visible).forEach((row, i) => {
      if (shownRows >= rowLimit) return;
      lines.push({ kind: "row", row, groupStart: i === 0, first: lines.length === 0 });
      shownRows++;
    });
    if (collapsible && shownRows < rowLimit) {
      lines.push({
        kind: "more",
        group: group.key,
        hidden: group.rows.length - groupRowsShown,
        open: open.has(group.key),
      });
    }
  }
  return { lines, total };
}
