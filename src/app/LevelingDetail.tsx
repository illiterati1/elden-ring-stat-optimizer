import { memo, useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Box, Popper, TableCell, TableRow, Typography } from "@mui/material";
import { getAllocation } from "../engine/allocations.ts";
import { allAttributes, type Attributes, type BuildResult } from "../engine/types.ts";
import { formatNoRespecGap, getAllocationAtLevel } from "./results.ts";
import {
  formatAddedPoints,
  formatPathEnd,
  formatGain,
  formatStatChanges,
  getGainScale,
  getLevelGains,
  getPlanLines,
  getPlanSteps,
  getRaisedStat,
  summarizeGains,
  type LevelGain,
  type PlanLine,
  type PlanStep,
} from "./levelingPath.ts";
import { colors, statColors } from "./theme.ts";
import { getStatLabel } from "./uiUtils.ts";

const chartWidth = 520;
const chartHeight = 80;
/** The most steps a plan is shown in: longer paths merge their shortest adjacent steps */
const maxPlanSteps = 6;

/**
 * Bars of the value gained at each level, so soft caps show as the bars shrinking. Each bar takes
 * the color of the stat its level raises (the most-raised one when points move). Bars past the
 * stop level are dimmer, and the last bar of each plan step is brighter. Bars that tower over the
 * rest are cut short (see getGainScale). Hovering a bar, or moving along them with the arrow keys,
 * shows its level, gain and the stats raised.
 */
function GainBars({
  gains,
  steps,
  label,
  bestPerLevel,
  statsAt,
}: {
  gains: readonly LevelGain[];
  steps: readonly PlanStep[];
  /** What's gained, e.g. "Damage" */
  label: string;
  /** The values are the best at each level (which can move points), not a path's */
  bestPerLevel: boolean;
  /** The stats at a level, if known */
  statsAt: (level: number) => Attributes | null;
}) {
  const [active, setActive] = useState<number | null>(null);
  // The highlighted bar's slot, which the tooltip points at (in a portal, so the row can't clip it)
  const [anchor, setAnchor] = useState<SVGRectElement | null>(null);
  const { cap } = getGainScale(gains);
  const shown = gains.filter((gain) => !gain.pastStop);
  const stepEnds = new Set(steps.slice(0, -1).map((step) => step.endLevel));
  const slot = chartWidth / gains.length;
  const summary = summarizeGains(gains, steps);
  const description = `${label} gained per level${summary ? `: ${summary}` : ""}`;

  const raised = useMemo(
    () =>
      gains.map(({ level }) => {
        const before = statsAt(level - 1);
        const after = statsAt(level);
        return before && after ? getRaisedStat(before, after) : null;
      }),
    [gains, statsAt],
  );
  const legend = allAttributes.filter((attribute) => raised.includes(attribute));

  const activeGain = active != null ? gains[active] : undefined;
  let activeStats = "";
  if (activeGain) {
    const before = statsAt(activeGain.level - 1);
    const after = statsAt(activeGain.level);
    if (before && after) activeStats = formatStatChanges(before, after);
  }
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const i = Math.floor(((event.clientX - box.left) / box.width) * gains.length);
    setActive(Math.min(Math.max(i, 0), gains.length - 1));
  };
  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, Home: -gains.length, End: gains.length }[
      event.key
    ];
    if (step == null) return;
    event.preventDefault();
    setActive((i) => Math.min(Math.max((i ?? 0) + step, 0), gains.length - 1));
  };

  return (
    <Box sx={{ flex: "0 1 520px", minWidth: 0, maxWidth: chartWidth }}>
      <Typography variant="body2" color="text.secondary" aria-hidden sx={{ mb: 0.5 }}>
        {label} gained per level{bestPerLevel && " with the best stats for each"}
      </Typography>
      <Box>
        <Popper
          open={!!activeGain && !!anchor}
          anchorEl={anchor}
          placement="top"
          modifiers={[{ name: "offset", options: { offset: [0, 6] } }]}
          sx={{ pointerEvents: "none", zIndex: "tooltip" }}
        >
          <Box
            role="status"
            sx={{
              px: 1,
              py: 0.5,
              backgroundColor: colors.surfaceRaised,
              border: 1,
              borderColor: colors.border,
              borderRadius: 1,
              whiteSpace: "nowrap",
            }}
          >
            <Typography variant="caption" component="div" color="text.secondary">
              Level {activeGain?.level}
              {activeGain?.pastStop && " (past the stop)"}
            </Typography>
            <Typography variant="body2" component="div">
              +{formatGain(activeGain?.gain ?? 0)}{" "}
              {label === label.toUpperCase() ? label : label.toLowerCase()}
            </Typography>
            {activeStats && (
              <Typography variant="caption" component="div">
                {activeStats}
              </Typography>
            )}
          </Box>
        </Popper>
        <svg
          role="img"
          aria-label={`${description}. Use the arrow keys to read each level.`}
          tabIndex={0}
          width="100%"
          height={chartHeight}
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          preserveAspectRatio="none"
          style={{ display: "block", cursor: "crosshair" }}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setActive(null)}
          onFocus={() => setActive((i) => i ?? shown.length - 1)}
          onBlur={() => setActive(null)}
          onKeyDown={onKeyDown}
        >
          {active != null && (
            <rect
              ref={setAnchor}
              x={active * slot}
              width={slot}
              y={0}
              height={chartHeight}
              fill={colors.gold}
              opacity={0.12}
            />
          )}
          {cap > 0 &&
            gains.map(({ level, gain, pastStop }, i) => {
              const value = Math.max(0, gain);
              const height = (Math.min(value, cap) / cap) * (chartHeight - 1);
              const x = i * slot + slot * 0.15;
              const width = Math.max(slot * 0.7, 0.5);
              return [
                <rect
                  key={level}
                  x={x}
                  width={width}
                  y={chartHeight - height}
                  height={height}
                  fill={raised[i] ? statColors[raised[i]!] : colors.gold}
                  opacity={i === active ? 1 : pastStop ? 0.2 : stepEnds.has(level) ? 0.95 : 0.55}
                />,
                // A cut-short bar gets a gap near its top
                value > cap && (
                  <rect
                    key={`${level}-cut`}
                    x={x}
                    width={width}
                    y={6}
                    height={3}
                    fill={colors.surfaceRaised}
                  />
                ),
              ];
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
      </Box>
      <Box
        aria-hidden
        sx={{ display: "flex", justifyContent: "space-between", color: "text.secondary" }}
      >
        <Typography variant="caption">Level {gains[0].level}</Typography>
        {legend.length > 1 && (
          <Box sx={{ display: "flex", gap: 1.25 }}>
            {legend.map((attribute) => (
              <Typography
                key={attribute}
                variant="caption"
                sx={{ display: "flex", alignItems: "center", gap: 0.5 }}
              >
                <Box
                  component="span"
                  sx={{ width: 8, height: 8, borderRadius: "2px", bgcolor: statColors[attribute] }}
                />
                {getStatLabel(attribute).slice(0, 3)}
              </Typography>
            ))}
          </Box>
        )}
        <Typography variant="caption">{gains[gains.length - 1].level}</Typography>
      </Box>
    </Box>
  );
}

/** The plan as a list: the level each step reaches, then what it raises */
function PlanList({ lines }: { lines: readonly PlanLine[] }) {
  return (
    <Box
      component="ol"
      aria-label="Leveling order"
      sx={{
        m: 0,
        p: 0,
        listStyle: "none",
        display: "grid",
        gridTemplateColumns: "auto 1fr",
        columnGap: 1.5,
        rowGap: 0.25,
      }}
    >
      <Typography
        variant="caption"
        color="text.secondary"
        aria-hidden
        sx={{ gridColumn: "1 / -1", mb: 0.25 }}
      >
        Level reached, then the stats to raise
      </Typography>
      {lines.map(({ level, text }) => (
        <Box component="li" key={`${level}-${text}`} sx={{ display: "contents" }}>
          <Typography
            variant="body2"
            color="text.secondary"
            sx={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}
          >
            {level}
          </Typography>
          <Typography variant="body2" sx={{ whiteSpace: "normal" }}>
            {text}
          </Typography>
        </Box>
      ))}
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
  /**
   * Values are per second. The path and bars stay in damage: with a fixed attack time the same stats
   * are best for both, except with Black Flame Blade, whose recast speeds up with Dex.
   */
  showDps: boolean;
  /** The row's result was worked out in fast mode (a frozen pin's own setting) */
  fastMode: boolean;
  /** What the values are, e.g. "Total damage" */
  valueLabel: string;
}) {
  const detail = useMemo(() => {
    const { curve, finalLevel } = result;
    const dpsNote =
      showDps && result.activeBuffs?.includes("Black Flame Blade")
        ? "Black Flame Blade: stats optimized for damage, not DPS (more Dex casts it faster)."
        : undefined;
    const path = curve.path;
    if (path && path.values.length > 0) {
      const steps = getPlanSteps(
        { startLevel: curve.startLevel, allocations: path.allocations },
        finalLevel,
        maxPlanSteps,
      );
      const lines = getPlanLines(
        startAttributes,
        getAllocation(path.allocations, 0),
        curve.startLevel,
        steps,
      );
      const gap =
        result.pathFinalValue != null &&
        formatNoRespecGap(result.pathFinalValue, result.finalValue);
      const count = path.values.length;
      const last = Math.min(finalLevel - curve.startLevel, count - 1);
      return {
        lines,
        text: lines.length === 0 ? "No levels to spend." : undefined,
        notes: [
          gap &&
            `${valueLabel} lost at level ${finalLevel} by never respeccing: ${gap}, against the best stats at that level.`,
          formatPathEnd(getAllocation(path.allocations, last), result.attributes, finalLevel),
          dpsNote,
        ].filter((note): note is string => !!note),
        gains: getLevelGains(path.values, curve.startLevel, finalLevel),
        steps,
        gainsOf: valueLabel,
        bestPerLevel: false,
        statsAt: (level: number) => {
          const n = level - curve.startLevel;
          return n >= 0 && n < count ? getAllocation(path.allocations, n) : null;
        },
      };
    }
    const dps = showDps ? curve.dps : undefined;
    return {
      lines: [],
      text: formatAddedPoints(startAttributes, result.attributes) ?? "No levels to spend.",
      notes: [
        result.reason === "assumed"
          ? "No leveling order: these are assumed stats, worked out as they are."
          : fastMode
          ? "The leveling order isn't worked out in fast mode."
          : "The leveling order isn't available for this row.",
        dpsNote,
      ].filter((note): note is string => !!note),
      // The best value at each level, which can move points between levels
      gains: getLevelGains(dps ?? curve.values, curve.startLevel, finalLevel),
      steps: [],
      gainsOf: dps ? "DPS" : valueLabel,
      bestPerLevel: true,
      statsAt: (level: number) =>
        level < curve.startLevel ? null : getAllocationAtLevel(curve, level),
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
        {detail.lines.length > 0 && <PlanList lines={detail.lines} />}
        {detail.text && (
          <Typography variant="body2" sx={{ whiteSpace: "normal" }}>
            {detail.text}
          </Typography>
        )}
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
          statsAt={detail.statsAt}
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
