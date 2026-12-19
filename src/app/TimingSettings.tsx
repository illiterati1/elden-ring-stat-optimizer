import { memo } from "react";
import { Box, FormControl, InputLabel, MenuItem, Select, Typography } from "@mui/material";
import NumberTextField from "./NumberTextField.tsx";
import Section from "./Section.tsx";
import InfoButton from "./InfoButton.tsx";
import type { AppState, ChainLimitSetting, UpdateAppState } from "./useAppState.ts";

interface Props {
  /** Values are per second (the DPS switch over the results) */
  showDps: boolean;
  chainLimit: AppState["chainLimit"];
  /** The chosen attack is on horseback, where there's no rolling (so no time to dodge) */
  mounted: boolean;
  onChange: UpdateAppState;
}

const chainLimitModes: [ChainLimitSetting["mode"], string][] = [
  ["none", "Whole chain"],
  ["steps", "Steps"],
  ["seconds", "Time to dodge"],
];

/**
 * Settings for attacks' timing: cutting chains short (values per second are switched on over the
 * results)
 */
function TimingSettings({ showDps, chainLimit, mounted, onChange }: Props) {
  return (
    <Section
      id="timing"
      title="Timing"
      info={
        showDps ? (
          <InfoButton label="About timing one-off attacks">
            <Typography variant="body2">
              Guard counter and critical attacks are timed from the attack press until anything can
              follow it, and don&apos;t include the time to repeat it (blocking or getting a
              critical hit again).
            </Typography>
          </InfoButton>
        ) : undefined
      }
    >
      <Box display="grid" gap={1}>
        <Box display="grid" gridTemplateColumns="1fr 1fr" gap={1}>
          <FormControl fullWidth size="small">
            <InputLabel id="chainLimitLabel">Chain cutoff</InputLabel>
            <Select
              labelId="chainLimitLabel"
              label="Chain cutoff"
              value={chainLimit.mode}
              onChange={(evt) =>
                onChange({
                  chainLimit: {
                    ...chainLimit,
                    mode: evt.target.value as ChainLimitSetting["mode"],
                  },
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
        </Box>
        {chainLimit.mode === "seconds" && mounted && (
          <Typography variant="body2" color="text.secondary">
            Mounted attacks can't roll, so they use the whole chain
          </Typography>
        )}
        {chainLimit.mode === "seconds" && !mounted && (
          <Typography variant="body2" color="text.secondary">
            The steps that fit from the first attack until a roll can start after them
          </Typography>
        )}
        {chainLimit.mode === "steps" && (
          <Typography variant="body2" color="text.secondary">
            For time scaling, a chain cut short lasts until anything but an attack can follow its
            last step (more steps than the chain has repeat it)
          </Typography>
        )}
        {chainLimit.mode === "seconds" && !mounted && (
          <Typography variant="body2" color="text.secondary">
            For time scaling, a chain cut short lasts until a roll can start (a weapon whose first
            step is too slow has no result)
          </Typography>
        )}
      </Box>
    </Section>
  );
}

export default memo(TimingSettings);
