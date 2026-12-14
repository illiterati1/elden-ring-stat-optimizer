import { useCallback, useMemo, useRef, useState } from "react";
import type { BuildResult } from "../engine/types.ts";
import type { AppState, UpdateAppState } from "./useAppState.ts";
import { groupValue, type RowParts } from "./rowColumns.ts";
import { maxSeries } from "./ValueChart.tsx";
import { getGroupedLines, groupRows, type GroupBy, type GroupedLine } from "./rowGroups.ts";

/**
 * How many of the results are shown at first, and how many more each time more are asked for. A
 * row takes a few milliseconds to render, so thousands of them would hold up the page for many
 * seconds (long enough for the browser to call it unresponsive) and use gigabytes of memory.
 */
export const rowLimitStep = 200;

/** A set of keys that toggle in and out, not saved */
export function useToggleSet() {
  const [keys, setKeys] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = useCallback(
    (key: string) =>
      setKeys((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    [],
  );
  return [keys, toggle] as const;
}

/**
 * The lines the results show: the rows (the groups' rows shown, with grouping), up to the row
 * limit, which counts only the rows the groups show. The limit goes back to its first value when
 * the number of results changes (e.g. other weapons are picked), but not when they're only sorted
 * again or recalculated.
 */
export function useRowLines(
  sorted: readonly BuildResult[],
  groupBy: GroupBy,
  rowParts: ReadonlyMap<BuildResult, RowParts>,
) {
  // (kept with the number of results it was asked for with, so it doesn't take another render)
  const [shownMore, setShownMore] = useState({ count: 0, limit: rowLimitStep });
  const rowLimit = shownMore.count === sorted.length ? shownMore.limit : rowLimitStep;
  const showRows = (limit: number) => setShownMore({ count: sorted.length, limit });
  // Groups opened to show all their rows, by what the rows are grouped by and the group's value
  const [openGroups, onToggleGroup] = useToggleSet();
  // (rows without a result have no choices to group by, so they go last, together, as they sort)
  const rowGroups = useMemo(() => {
    if (groupBy === "none") return null;
    const grouped = sorted.filter((result) => result.applicable && rowParts.has(result));
    const rest = sorted.filter((result) => !(result.applicable && rowParts.has(result)));
    const groups = groupRows(grouped, (result) => groupValue(rowParts.get(result)!, groupBy));
    return rest.length ? [...groups, { key: "", rows: rest, flat: true }] : groups;
  }, [sorted, groupBy, rowParts]);
  // (and how many rows there are to show without the limit)
  const { lines, total: rowCount } = useMemo(() => {
    if (!rowGroups) {
      const shown = sorted.length > rowLimit ? sorted.slice(0, rowLimit) : sorted;
      return {
        lines: shown.map(
          (row): GroupedLine<BuildResult> => ({
            kind: "row",
            row,
            groupStart: false,
            first: false,
          }),
        ),
        total: sorted.length,
      };
    }
    const prefix = `${groupBy}:`;
    const open = new Set(
      [...openGroups]
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length)),
    );
    return getGroupedLines(rowGroups, open, rowLimit);
  }, [rowGroups, groupBy, openGroups, sorted, rowLimit]);
  const shownRowCount = lines.filter((line) => line.kind === "row").length;
  return { lines, rowCount, shownRowCount, rowLimit, showRows, onToggleGroup };
}

/** Toggling a row on the chart: reads the latest chart weapons, so every row gets the same function */
export function useChartToggle(chartWeapons: AppState["chartWeapons"], onChange: UpdateAppState) {
  const chartWeaponsRef = useRef(chartWeapons);
  chartWeaponsRef.current = chartWeapons;
  const onToggleChart = useCallback(
    (chartKey: string, checked: boolean) => {
      const current = chartWeaponsRef.current;
      onChange({
        chartWeapons: checked
          ? [...current, chartKey]
          : current.filter((name) => name !== chartKey),
      });
    },
    [onChange],
  );
  return { onToggleChart, chartFull: chartWeapons.length >= maxSeries };
}

/** The state both views of the results share, so it stays when the screen crosses the breakpoint */
export interface ResultsViewState {
  rows: ReturnType<typeof useRowLines>;
  expanded: ReturnType<typeof useToggleSet>;
}
