import { memo } from "react";
import { ToggleButton, ToggleButtonGroup } from "@mui/material";
import type { ResultsView } from "./compareGrid.ts";
import type { UpdateAppState } from "./useAppState.ts";

/** Switches the results between the table and the compare grids */
function ResultsViewControl({ value, onChange }: { value: ResultsView; onChange: UpdateAppState }) {
  return (
    <ToggleButtonGroup
      size="small"
      exclusive
      aria-label="Results view"
      value={value}
      // (pressing the chosen one again keeps it)
      onChange={(_, resultsView: ResultsView | null) => resultsView && onChange({ resultsView })}
    >
      <ToggleButton value="table" sx={{ px: 1, py: 0.125 }}>
        Table
      </ToggleButton>
      <ToggleButton
        value="compare"
        sx={{ px: 1, py: 0.125 }}
        title="Grids of one choice against another, e.g. weapons by affinity"
      >
        Compare
      </ToggleButton>
    </ToggleButtonGroup>
  );
}

export default memo(ResultsViewControl);
