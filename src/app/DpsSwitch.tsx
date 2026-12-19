import { FormControlLabel, Switch, type SxProps, type Theme } from "@mui/material";
import type { UpdateAppState } from "./useAppState.ts";

/** Shows values per second (scaled by the attack's time) instead of per attack */
export default function DpsSwitch({
  checked,
  onChange,
  sx,
}: {
  checked: boolean;
  onChange: UpdateAppState;
  sx?: SxProps<Theme>;
}) {
  return (
    <FormControlLabel
      label="DPS"
      labelPlacement="start"
      title="Scale values by time"
      sx={[{ mr: 0, ml: 1, flexShrink: 0 }, ...(Array.isArray(sx) ? sx : [sx])]}
      control={
        <Switch
          size="small"
          checked={checked}
          onChange={(evt) => onChange({ showDps: evt.currentTarget.checked })}
        />
      }
    />
  );
}
