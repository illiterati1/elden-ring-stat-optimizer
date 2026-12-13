import { memo } from "react";
import { useMediaQuery, type Theme } from "@mui/material";
import ResultsTable, { type ResultsTableProps } from "./ResultsTable.tsx";
import ResultCards from "./ResultCards.tsx";

export type { PinnedRow } from "./ResultsTable.tsx";

/** Below this width (MUI's `sm` breakpoint) the results are cards, which fit a phone's screen */
export const useCardLayout = () =>
  useMediaQuery((theme: Theme) => theme.breakpoints.down("sm"), { noSsr: true });

/** The results: a table, or on a narrow screen a list of cards */
function ResultsView(props: ResultsTableProps) {
  const cards = useCardLayout();
  return cards ? <ResultCards {...props} /> : <ResultsTable {...props} />;
}

export default memo(ResultsView);
