import { memo, useMemo } from "react";
import { Box, TableCell, TableRow, Typography } from "@mui/material";
import { getAllocation } from "../engine/allocations.ts";
import type { Attributes, BuildResult } from "../engine/types.ts";
import { formatNoRespecGap } from "./results.ts";
import {
  formatAddedPoints,
  formatPathEnd,
  formatGain,
  formatPlan,
  getLevelGains,
  getPlanSteps,
  summarizeGains,
  type LevelGain,
  type PlanStep,
} from "./levelingPath.ts";
import { colors } from "./theme.ts";

const chartWidth = 520;
const chartHeight = 80;

/**
 * Bars of the value gained at each level, so soft caps show as the bars shrinking. Bars past the
 * stop level are dimmer, and the last bar of each plan step is brighter.
 */
function GainBars({
  gains,
  steps,
  label,
  bestPerLevel,
}: {
  gains: readonly LevelGain[];
  steps: readonly PlanStep[];
  /** What's gained, e.g. "Damage" */
  label: string;
  /** The values are the best at each level (which can move points), not a path's */
  bestPerLevel: boolean;
}) {
  const max = Math.max(...gains.map((gain) => gain.gain), 0);
  const shown = gains.filter((gain) => !gain.pastStop);
  const lastShown = shown[shown.length - 1];
  const stepEnds = new Set(steps.slice(0, -1).map((step) => step.endLevel));
  const slot = chartWidth / gains.length;
  const summary = summarizeGains(gains, steps);
  const description = `${label} gained per level${summary ? `: ${summary}` : ""}`;
  return (
    <Box sx={{ flex: "0 1 520px", minWidth: 0, maxWidth: chartWidth }}>
      <Typography variant="body2" color="text.secondary" aria-hidden sx={{ mb: 0.5 }}>
        {label} gained per level{bestPerLevel && " with the best stats for each"}
        {max > 0 && ` (up to ${formatGain(max)}`}
        {lastShown && lastShown.level < gains[gains.length - 1].level
          ? `${max > 0 ? "; " : " ("}dimmer after level ${lastShown.level}, where leveling stops)`
          : max > 0 && ")"}
      </Typography>
      <svg
        role="img"
        aria-label={description}
        width="100%"
        height={chartHeight}
        viewBox={`0 0 ${chartWidth} ${chartHeight}`}
        preserveAspectRatio="none"
        style={{ display: "block" }}
      >
        {max > 0 &&
          gains.map(({ level, gain, pastStop }, i) => {
            const height = (Math.max(0, gain) / max) * (chartHeight - 1);
            return (
              <rect
                key={level}
                x={i * slot + slot * 0.15}
                width={Math.max(slot * 0.7, 0.5)}
                y={chartHeight - height}
                height={height}
                fill={colors.gold}
                opacity={pastStop ? 0.2 : stepEnds.has(level) ? 0.95 : 0.55}
              />
            );
          })}
        <line
          x1={0}
          x2={chartWidth}
          y1={chartHeight - 0.5}
          y2={chartHeight - 0.5}
          stroke={colors.border}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <Box
        aria-hidden
        sx={{ display: "flex", justifyContent: "space-between", color: "text.secondary" }}
      >
        <Typography variant="caption">Level {gains[0].level}</Typography>
        <Typography variant="caption">{gains[gains.length - 1].level}</Typography>
      </Box>
    </Box>
  );
}

/**
 * A row's leveling path: what to level, in what order, and what each level gains. Only rendered
 * while the row is open, so it works things out then.
 */
const LevelingDetail = memo(function LevelingDetail({
  result,
  colSpan,
  block = false,
  startAttributes,
  id,
  showDps,
  fastMode,
  valueLabel,
}: {
  result: BuildResult;
  /** The columns of the table row it fills (not used as a block) */
  colSpan?: number;
  /** A block in a list of cards, not a table row */
  block?: boolean;
  /** The row's toggle controls this */
  id: string;
  /** The stats before leveling */
  startAttributes: Attributes;
  /** Values are per second, which the no-respec path isn't worked out for */
  showDps: boolean;
  /** The row's result was worked out in fast mode (a frozen pin's own setting) */
  fastMode: boolean;
  /** What the values are, e.g. "Total damage" */
  valueLabel: string;
}) {
  const detail = useMemo(() => {
    const { curve, finalLevel } = result;
    const path = !showDps ? curve.path : undefined;
    if (path && path.values.length > 0) {
      const steps = getPlanSteps(
        { startLevel: curve.startLevel, allocations: path.allocations },
        finalLevel,
      );
      const plan = formatPlan(
        startAttributes,
        getAllocation(path.allocations, 0),
        curve.startLevel,
        steps,
      );
      const gap =
        result.pathFinalValue != null &&
        formatNoRespecGap(result.pathFinalValue, result.finalValue);
      const last = Math.min(finalLevel - curve.startLevel, path.values.length - 1);
      return {
        text: plan || "No levels to spend.",
        notes: [
          gap &&
            `${valueLabel} lost at level ${finalLevel} by never respeccing: ${gap}, against the best stats at that level.`,
          formatPathEnd(getAllocation(path.allocations, last), result.attributes, finalLevel),
        ].filter((note): note is string => !!note),
        gains: getLevelGains(path.values, curve.startLevel, finalLevel),
        steps,
        gainsOf: valueLabel,
        bestPerLevel: false,
      };
    }
    const dps = showDps ? curve.dps : undefined;
    return {
      text: formatAddedPoints(startAttributes, result.attributes) ?? "No levels to spend.",
      notes: [
        result.reason === "assumed"
          ? "No leveling order: these are assumed stats, worked out as they are."
          : showDps
          ? "The leveling order isn't worked out for DPS; switch DPS off to see it."
          : fastMode
          ? "The leveling order isn't worked out in fast mode."
          : "The leveling order isn't available for this row.",
      ],
      // The best value at each level, which can move points between levels
      gains: getLevelGains(dps ?? curve.values, curve.startLevel, finalLevel),
      steps: [],
      gainsOf: dps ? "DPS" : valueLabel,
      bestPerLevel: true,
    };
  }, [result, startAttributes, showDps, fastMode, valueLabel]);
  const content = (
    <Box
      sx={
        block
          ? { display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 2 }
          : {
              // Stays in view when the table scrolls sideways
              position: "sticky",
              left: 16,
              // The table's visible width (it's a size container), less the cell's padding
              width: "min(1100px, calc(100cqw - 32px))",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "flex-start",
              gap: 3,
            }
      }
    >
      <Box sx={{ flex: "1 1 280px", maxWidth: 520 }}>
        <Typography variant="body2" sx={{ whiteSpace: "normal" }}>
          {detail.text}
        </Typography>
        {detail.notes.map((note) => (
          <Typography
            key={note}
            variant="body2"
            color="text.secondary"
            sx={{ mt: 0.5, whiteSpace: "normal" }}
          >
            {note}
          </Typography>
        ))}
      </Box>
      {detail.gains.length > 0 && (
        <GainBars
          gains={detail.gains}
          steps={detail.steps}
          label={detail.gainsOf}
          bestPerLevel={detail.bestPerLevel}
        />
      )}
    </Box>
  );
  if (block) {
    return (
      <Box id={id} sx={{ backgroundColor: colors.surfaceRaised, px: 2, py: 1.5 }}>
        {content}
      </Box>
    );
  }
  return (
    <TableRow id={id} sx={{ backgroundColor: colors.surfaceRaised }}>
      <TableCell colSpan={colSpan} sx={{ py: 1.5 }}>
        {content}
      </TableCell>
    </TableRow>
  );
});

export default LevelingDetail;
