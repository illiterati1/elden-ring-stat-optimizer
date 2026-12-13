import { memo } from "react";
import { useMediaQuery, type Theme } from "@mui/material";
import ResultsTable, { type ResultsTableProps } from "./ResultsTable.tsx";
import ResultCards from "./ResultCards.tsx";
import { useRowLines, useToggleSet } from "./rowLines.ts";

export type { PinnedRow } from "./ResultsTable.tsx";

/** Below this width (MUI's `sm` breakpoint) the results are cards, which fit a phone's screen */
export const useCardLayout = () =>
  useMediaQuery((theme: Theme) => theme.breakpoints.down("sm"), { noSsr: true });

/**
 * The results: a table, or on a narrow screen a list of cards. Opened rows, opened groups and the
 * row limit are kept here, so they stay when the screen crosses the breakpoint.
 */
function ResultsView(props: Omit<ResultsTableProps, "viewState">) {
  const cards = useCardLayout();
  const rows = useRowLines(props.results, props.groupBy, props.rowParts);
  const expanded = useToggleSet();
  const viewState = { rows, expanded };
  return cards ? (
    <ResultCards {...props} viewState={viewState} />
  ) : (
    <ResultsTable {...props} viewState={viewState} />
  );
}

export default memo(ResultsView);
