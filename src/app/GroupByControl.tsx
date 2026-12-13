import { memo } from "react";
import { Box, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { groupByLabels, type GroupBy } from "./rowGroups.ts";
import type { UpdateAppState } from "./useAppState.ts";

/** Picks what the results table's rows are grouped by, among the choices the rows differ in */
function GroupByControl({
  value,
  options,
  onChange,
}: {
  value: GroupBy;
  /** The choices offered, starting with "none" */
  options: readonly GroupBy[];
  onChange: UpdateAppState;
}) {
  return (
    <Box display="flex" alignItems="center" columnGap={1} flexShrink={0}>
      <Typography id="groupByLabel" variant="body2" color="text.secondary">
        Group by
      </Typography>
      <ToggleButtonGroup
        size="small"
        exclusive
        aria-labelledby="groupByLabel"
        value={value}
        // (pressing the chosen one again keeps it)
        onChange={(_, groupBy: GroupBy | null) => groupBy && onChange({ groupBy })}
      >
        {options.map((option) => (
          <ToggleButton key={option} value={option} sx={{ px: 1, py: 0.125 }}>
            {groupByLabels[option]}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  );
}

export default memo(GroupByControl);
