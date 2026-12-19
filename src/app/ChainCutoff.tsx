import { FormControl, InputLabel, MenuItem, Select, Typography } from "@mui/material";
import NumberTextField from "./NumberTextField.tsx";
import type { AppState, ChainLimitSetting, UpdateAppState } from "./useAppState.ts";

const chainLimitModes: [ChainLimitSetting["mode"], string][] = [
  ["none", "Whole chain"],
  ["steps", "Steps"],
  ["seconds", "Time to dodge"],
];

/** Shown under the picker: what the cutoff picked counts */
function getNotes({ mode }: ChainLimitSetting, mounted: boolean) {
  if (mode === "steps") {
    return [
      "For time scaling, a chain cut short lasts until anything but an attack can follow its last step (more steps than the chain has repeat it)",
    ];
  }
  if (mode === "seconds") {
    return mounted
      ? ["Mounted attacks can't roll, so they use the whole chain"]
      : [
          "The steps that fit from the first attack until a roll can start after them",
          "For time scaling, a chain cut short lasts until a roll can start (a weapon whose first step is too slow has no result)",
        ];
  }
  return [];
}

/**
 * Cutting chains short, by steps or by the time until a dodge: grid items for a two-column grid
 * (the picker, its number, and notes on a row of their own)
 */
export default function ChainCutoff({
  chainLimit,
  mounted,
  onChange,
}: {
  chainLimit: AppState["chainLimit"];
  /** The chosen attack is on horseback, where there's no rolling (so no time to dodge) */
  mounted: boolean;
  onChange: UpdateAppState;
}) {
  return (
    <>
      <FormControl fullWidth size="small" sx={{ gridColumn: 1 }}>
        <InputLabel id="chainLimitLabel">Chain cutoff</InputLabel>
        <Select
          labelId="chainLimitLabel"
          label="Chain cutoff"
          value={chainLimit.mode}
          onChange={(evt) =>
            onChange({
              chainLimit: { ...chainLimit, mode: evt.target.value as ChainLimitSetting["mode"] },
            })
          }
        >
          {chainLimitModes.map(([mode, label]) => (
            <MenuItem key={mode} value={mode} disabled={mounted && mode === "seconds"}>
              {label}
            </MenuItem>
          ))}
        </Select>
      </FormControl>
      {chainLimit.mode === "steps" && (
        <NumberTextField
          label="Steps"
          size="small"
          spinButtons
          value={chainLimit.steps}
          min={1}
          max={10}
          onChange={(steps) => onChange({ chainLimit: { ...chainLimit, steps } })}
        />
      )}
      {chainLimit.mode === "seconds" && (
        <NumberTextField
          label="Seconds"
          size="small"
          spinButtons
          value={chainLimit.seconds}
          min={0.1}
          step={0.1}
          onChange={(seconds) => onChange({ chainLimit: { ...chainLimit, seconds } })}
        />
      )}
      {getNotes(chainLimit, mounted).map((note) => (
        <Typography key={note} variant="body2" color="text.secondary" gridColumn="1 / -1">
          {note}
        </Typography>
      ))}
    </>
  );
}
