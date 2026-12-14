import type { RowParts } from "./rowColumns.ts";

/** How the results are shown: the table, or grids comparing one choice against another */
export const resultsViews = ["table", "compare"] as const;

export type ResultsView = typeof resultsViews[number];

export const isResultsView = (value: unknown): value is ResultsView =>
  resultsViews.includes(value as ResultsView);

/** A choice the compare grids can lay out: one of a row's parts */
export type CompareDim = keyof RowParts;

/** The choices, in the order they're offered */
export const compareDims: readonly CompareDim[] = ["weapon", "affinity", "upgrade", "attack"];

export const isCompareDim = (value: unknown): value is CompareDim =>
  compareDims.includes(value as CompareDim);

export const compareDimLabels: Record<CompareDim, string> = {
  weapon: "Weapon",
  affinity: "Affinity",
  upgrade: "Upgrade",
  attack: "Attack",
};

/** What a part's value reads as in a grid's header ("–" or empty is none) */
export const compareValueLabel = (value: string) =>
  value === "–" || value === "" ? "None" : value;

/** The grids' axes */
export interface CompareAxes {
  rows: CompareDim;
  columns: CompareDim;
  /** One grid per value of this, if a third choice varies */
  panels: CompareDim | null;
  /** The choices left over, whose best value each cell takes */
  collapsed: readonly CompareDim[];
}

// The choice the rows, columns and panels default to, in order of preference
const rowPreference: readonly CompareDim[] = ["weapon", "affinity", "attack", "upgrade"];
const columnPreference: readonly CompareDim[] = ["affinity", "weapon", "attack", "upgrade"];
const panelPreference: readonly CompareDim[] = ["attack", "affinity", "upgrade", "weapon"];

/**
 * @param varying the choices the rows differ in (at least two)
 * @param saved the rows and columns picked, used where they vary and differ
 */
export function getCompareAxes(
  varying: readonly CompareDim[],
  saved: { rows: CompareDim; columns: CompareDim },
): CompareAxes {
  const pick = (preferred: CompareDim, order: readonly CompareDim[], taken: CompareDim[]) =>
    varying.includes(preferred) && !taken.includes(preferred)
      ? preferred
      : order.find((dim) => varying.includes(dim) && !taken.includes(dim))!;
  const rows = pick(saved.rows, rowPreference, []);
  const columns = pick(saved.columns, columnPreference, [rows]);
  const panels =
    panelPreference.find((dim) => varying.includes(dim) && dim !== rows && dim !== columns) ?? null;
  const collapsed = compareDims.filter(
    (dim) => varying.includes(dim) && dim !== rows && dim !== columns && dim !== panels,
  );
  return { rows, columns, panels, collapsed };
}

/** A result to lay out: its choices, and its value (undefined if it has none) */
export interface CompareItem<T> {
  parts: RowParts;
  value: number | undefined;
  row: T;
  /** Where its values go among others of the same choice (lowest first), e.g. its attack's place in the attack picker */
  rank?: Partial<Record<CompareDim, number>>;
}

export interface CompareCell<T> {
  value: number;
  row: T;
  /** The best value in its grid row (ties are all best) */
  best: boolean;
}

export interface CompareGridRow<T> {
  key: string;
  /** One per column, undefined where there's no such result */
  cells: (CompareCell<T> | undefined)[];
}

export interface ComparePanel<T> {
  /** The panel's value of the panel choice, null without panels */
  key: string | null;
  rows: CompareGridRow<T>[];
}

export interface CompareGrids<T> {
  /** The columns' values, the same in every panel */
  columns: string[];
  panels: ComparePanel<T>[];
  /**
   * How cells took the best of several results: over choices left over (the collapsed axes they
   * differed in), and whether some differed in none of them (e.g. only in an Ash of War's ammo)
   */
  merged: { over: CompareDim[]; other: boolean };
  /** The lowest and highest value in all the panels (undefined if there are none) */
  min?: number;
  max?: number;
}

/**
 * Values in the order of their items' ranks, then the order they first appear in the items (the
 * table's order)
 */
function firstSeen<T>(items: readonly CompareItem<T>[], dim: CompareDim) {
  const ranks = new Map<string, number>();
  for (const item of items) {
    const value = item.parts[dim];
    const rank = item.rank?.[dim] ?? Infinity;
    ranks.set(value, Math.min(ranks.get(value) ?? Infinity, rank));
  }
  // (a stable sort, so values of the same rank stay in the table's order)
  return [...ranks.keys()].sort((a, b) => {
    const [rankA, rankB] = [ranks.get(a)!, ranks.get(b)!];
    return rankA === rankB ? 0 : rankA - rankB;
  });
}

/**
 * Pivots the results into grids: rows by one choice, columns by another, a grid per value of a
 * third. Where more than one result falls in a cell (a choice left over), the best value is kept.
 * @param items in the table's order, which the rows, columns and panels follow
 */
export function pivotCompare<T>(
  items: readonly CompareItem<T>[],
  axes: Pick<CompareAxes, "rows" | "columns" | "panels"> & Partial<Pick<CompareAxes, "collapsed">>,
): CompareGrids<T> {
  const collapsed = axes.collapsed ?? [];
  const columns = firstSeen(items, axes.columns);
  const rowKeys = firstSeen(items, axes.rows);
  const panelKeys = axes.panels ? firstSeen(items, axes.panels) : [null];
  const cells = new Map<string, { value: number; row: T; parts: CompareItem<T>["parts"] }>();
  const cellKey = (panel: string | null, row: string, column: string) =>
    JSON.stringify([panel, row, column]);
  let min: number | undefined;
  let max: number | undefined;
  const over = new Set<CompareDim>();
  let other = false;
  for (const item of items) {
    if (item.value === undefined || !Number.isFinite(item.value)) continue;
    const key = cellKey(
      axes.panels ? item.parts[axes.panels] : null,
      item.parts[axes.rows],
      item.parts[axes.columns],
    );
    const cell = cells.get(key);
    if (cell) {
      const differ = collapsed.filter((dim) => cell.parts[dim] !== item.parts[dim]);
      differ.forEach((dim) => over.add(dim));
      if (differ.length === 0) other = true;
    }
    if (!cell || item.value > cell.value) {
      cells.set(key, { value: item.value, row: item.row, parts: item.parts });
    }
    min = min === undefined ? item.value : Math.min(min, item.value);
    max = max === undefined ? item.value : Math.max(max, item.value);
  }
  const panels = panelKeys.flatMap((panel): ComparePanel<T>[] => {
    const rows = rowKeys.flatMap((row): CompareGridRow<T>[] => {
      const found = columns.map((column) => cells.get(cellKey(panel, row, column)));
      if (found.every((cell) => !cell)) return [];
      const best = Math.max(...found.map((cell) => cell?.value ?? -Infinity));
      return [
        {
          key: row,
          cells: found.map(
            (cell) => cell && { value: cell.value, row: cell.row, best: cell.value === best },
          ),
        },
      ];
    });
    return rows.length ? [{ key: panel, rows }] : [];
  });
  // Columns whose results all lack a value are left out
  const filled = columns.map((_, i) =>
    panels.some((panel) => panel.rows.some((row) => row.cells[i])),
  );
  return {
    columns: columns.filter((_, i) => filled[i]),
    merged: { over: collapsed.filter((dim) => over.has(dim)), other },
    panels: panels.map((panel) => ({
      ...panel,
      rows: panel.rows.map((row) => ({ ...row, cells: row.cells.filter((_, i) => filled[i]) })),
    })),
    ...(min !== undefined && { min, max }),
  };
}

/** The faintest and strongest shade of a cell's background (gold's alpha) */
export const shadeRange = { low: 0.06, high: 0.45 } as const;

/** @returns the alpha of a cell's shade: low at min, high at max (middle if they're the same) */
export function shadeAlpha(value: number, min: number, max: number) {
  const t = max > min ? (value - min) / (max - min) : 0.5;
  return shadeRange.low + Math.min(1, Math.max(0, t)) * (shadeRange.high - shadeRange.low);
}

/** @returns the choices the items differ in, in the order they're offered */
export const getVaryingDims = (items: readonly Pick<CompareItem<unknown>, "parts">[]) =>
  compareDims.filter((dim) => new Set(items.map((item) => item.parts[dim])).size > 1);

/**
 * @param attackKeys each row's attack as the table's Attack column is decided by (its attack without
 * the grip, then "|" and the grip it really has, e.g. "R1|2H")
 * @returns each key as the grids show it: the attack, with its grip only if the rows differ in grip
 * (e.g. "2H R1")
 */
export function attackLabels(attackKeys: readonly string[]) {
  const split = (key: string) => {
    const i = key.lastIndexOf("|");
    return i < 0 ? [key, ""] : [key.slice(0, i), key.slice(i + 1)];
  };
  const grips = new Set(attackKeys.map((key) => split(key)[1]));
  return new Map(
    attackKeys.map((key) => {
      const [attack, grip] = split(key);
      return [key, grips.size > 1 && grip ? (attack ? `${grip}\u00a0${attack}` : grip) : attack];
    }),
  );
}

/**
 * @returns whether each value of one choice goes with only one value of another (e.g. each weapon
 * has one upgrade level when only a somber weapon's differs)
 */
export function isDetermined(
  items: readonly Pick<CompareItem<unknown>, "parts">[],
  dim: CompareDim,
  by: CompareDim,
) {
  const seen = new Map<string, string>();
  for (const { parts } of items) {
    const value = seen.get(parts[by]);
    if (value === undefined) seen.set(parts[by], parts[dim]);
    else if (value !== parts[dim]) return false;
  }
  return true;
}

/**
 * The choices the grids can lay out: the ones the items differ in, less any that another of them
 * determines (it would only split the grid into panels that each hold some of its rows). The least
 * preferred go first, so of two choices that determine each other the other stays.
 */
export function getCompareDims(items: readonly Pick<CompareItem<unknown>, "parts">[]) {
  const dims = getVaryingDims(items);
  for (const dim of [...rowPreference].reverse()) {
    if (dims.includes(dim) && dims.some((by) => by !== dim && isDetermined(items, dim, by))) {
      dims.splice(dims.indexOf(dim), 1);
    }
  }
  return dims;
}
