import { memo } from "react";
import {
  Box,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Select,
  Switch,
  Typography,
} from "@mui/material";
import NumberTextField from "./NumberTextField.tsx";
import Section from "./Section.tsx";
import InfoButton from "./InfoButton.tsx";
import type { AppState, ChainLimitSetting, UpdateAppState } from "./useAppState.ts";

interface Props {
  showDps: AppState["showDps"];
  chainLimit: AppState["chainLimit"];
  /** Spell scaling has no attack to time, so values aren't per second */
  spellScaling: boolean;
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
 * Settings for attacks' timing: showing values per second, and cutting chains short
 */
function TimingSettings({ showDps, chainLimit, spellScaling, mounted, onChange }: Props) {
  return (
    <Section
      id="timing"
      title="Timing"
      info={
        showDps && !spellScaling ? (
          <InfoButton label="About timing one-off attacks">
            <Typography variant="body2">
              Guard counter and critical attacks are timed from the attack press until anything can
              follow it, and don&apos;t include the time to repeat it (blocking or getting a
              critical hit again).
            </Typography>
          </InfoButton>
        ) : undefined
      }
      action={
        <FormControlLabel
          label="DPS"
          labelPlacement="start"
          title="Scale values by time"
          disabled={spellScaling}
          sx={{ mr: 0 }}
          control={
            <Switch
              size="small"
              checked={showDps}
              onChange={(evt) => onChange({ showDps: evt.currentTarget.checked })}
            />
          }
        />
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
