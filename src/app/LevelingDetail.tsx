import {
  memo,
  useMemo,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Box, Popper, TableCell, TableRow, Typography } from "@mui/material";
import { getAllocation } from "../engine/allocations.ts";
import {
  allAttributes,
  type Attribute,
  type Attributes,
  type BuildResult,
} from "../engine/types.ts";
import { formatNoRespecGap, getAllocationAtLevel } from "./results.ts";
import {
  formatBestStats,
  formatGain,
  getGainScale,
  getLevelGains,
  getLevelPotentials,
  getPlanSteps,
  getRaisedStat,
  summarizeGains,
  type LevelGain,
  type PlanStep,
} from "./levelingPath.ts";
import { formatPercent } from "./resultFormat.ts";
import { colors, statColors, statTextColors } from "./theme.ts";
import { getStatLabel } from "./uiUtils.ts";

const chartWidth = 520;
const chartHeight = 80;
/** The most steps a plan is shown in: longer paths merge their shortest adjacent steps */
const maxPlanSteps = 6;

/**
 * Bars of the value gained at each level, so soft caps show as the bars shrinking. Each bar takes
 * the color of the stat its level raises (the most-raised one when points move). Bars past the
 * stop level are dimmer. Bars that tower over the rest are cut short (see getGainScale). Hovering a
 * bar, or moving along them with the arrow keys, shows its level, gain and the leveled stats
 * there.
 */
function GainBars({
  gains,
  steps,
  label,
  bestPerLevel,
  statsAt,
  potentials,
  fill = false,
}: {
  gains: readonly LevelGain[];
  steps: readonly PlanStep[];
  /** What's gained, e.g. "Damage" */
  label: string;
  /** The values are the best at each level (which can move points), not a path's */
  bestPerLevel: boolean;
  /** The stats at a level, if known */
  statsAt: (level: number) => Attributes | null;
  /** The potential at each bar's level (1 = 100%), drawn as a line on its own 0-100% scale */
  potentials?: readonly (number | null)[];
  /** Stretches to its column's width (the hits table's), at least its usual width */
  fill?: boolean;
}) {
  const [active, setActive] = useState<number | null>(null);
  // The highlighted bar's slot, which the tooltip points at (in a portal, so the row can't clip it)
  const [anchor, setAnchor] = useState<SVGRectElement | null>(null);
  const { cap } = getGainScale(gains);
  const shown = gains.filter((gain) => !gain.pastStop);
  const slot = chartWidth / gains.length;
  const summary = summarizeGains(gains, steps);
  const description = `${label} gained per level${summary ? `: ${summary}` : ""}`;

  // The stat each bar's level raises, and the stats raised anywhere on the chart
  const { raised, leveled } = useMemo(() => {
    const start = statsAt(gains[0].level - 1);
    const changed = new Set<Attribute>();
    const raised = gains.map(({ level }) => {
      const before = statsAt(level - 1);
      const after = statsAt(level);
      if (start && after) {
        for (const attribute of allAttributes) {
          if (after[attribute] !== start[attribute]) changed.add(attribute);
        }
      }
      return before && after ? getRaisedStat(before, after) : null;
    });
    return { raised, leveled: allAttributes.filter((attribute) => changed.has(attribute)) };
  }, [gains, statsAt]);

  const activeGain = active != null ? gains[active] : undefined;
  const activeStats = activeGain ? statsAt(activeGain.level) : null;
  const activePotential = active != null ? potentials?.[active] : null;
  // The potential line through the bars' centers, broken where a value is missing, and carried
  // flat out to the chart's edges from the first and last bars
  const potentialPath = potentials
    ?.map((potential, i) => {
      if (potential == null) return "";
      const y = chartHeight - Math.min(Math.max(potential, 0), 1) * (chartHeight - 1);
      const command = i > 0 && potentials[i - 1] != null ? "L" : "M";
      const start = i === 0 ? `M0,${y}L` : command;
      const end = i === potentials.length - 1 ? `L${chartWidth},${y}` : "";
      return `${start}${(i + 0.5) * slot},${y}${end}`;
    })
    .join("");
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
    <Box
      sx={
        fill
          ? { minWidth: `min(${chartWidth}px, 100%)` }
          : { flex: "0 1 520px", minWidth: 0, maxWidth: chartWidth }
      }
    >
      <Typography variant="body2" color="text.secondary" aria-hidden sx={{ mb: 0.5 }}>
        {label} gained per level{bestPerLevel && " with the best stats for each"}
        {potentials && ", line: potential"}
      </Typography>
      <Box sx={{ position: "relative" }}>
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
            {activePotential != null && (
              <Typography variant="caption" component="div">
                Potential {formatPercent(activePotential)}
              </Typography>
            )}
            {activeStats && leveled.length > 0 && (
              <Typography variant="caption" component="div" sx={{ display: "flex", gap: 1 }}>
                {leveled.map((attribute) => (
                  <span
                    key={attribute}
                    style={
                      attribute === raised[active!]
                        ? { color: statTextColors[attribute] }
                        : undefined
                    }
                  >
                    {getStatLabel(attribute).slice(0, 3)} {activeStats[attribute]}
                  </span>
                ))}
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
                  opacity={i === active ? 1 : pastStop ? 0.2 : 0.55}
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
          {potentialPath && (
            <path
              d={potentialPath}
              fill="none"
              stroke={colors.text}
              strokeOpacity={0.22}
              strokeWidth={1.5}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          )}
          <line
            x1={0}
            x2={chartWidth}
            y1={chartHeight - 0.5}
            y2={chartHeight - 0.5}
            stroke={colors.border}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {/* Potential ticks at 25%, 50%, 75% and 100%, in pixels so the stretched SVG can't widen them */}
        {potentials &&
          [0.25, 0.5, 0.75, 1].map((fraction) => (
            <Box
              key={fraction}
              aria-hidden
              sx={{
                position: "absolute",
                right: 0,
                top: chartHeight - fraction * (chartHeight - 1) - 0.5,
                width: 6,
                height: "1px",
                backgroundColor: colors.text,
                opacity: 0.35,
                pointerEvents: "none",
              }}
            />
          ))}
      </Box>
      <Box
        aria-hidden
        sx={{ display: "flex", justifyContent: "space-between", color: "text.secondary" }}
      >
        <Typography variant="caption">1</Typography>
        <Typography variant="caption">Added damage stat levels</Typography>
        <Typography variant="caption">{gains.length}</Typography>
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
  id,
  showDps,
  fastMode,
  valueLabel,
  children,
}: {
  result: BuildResult;
  /** The columns of the table row it fills (not used as a block) */
  colSpan?: number;
  /** A block in a list of cards, not a table row */
  block?: boolean;
  /** The row's toggle controls this */
  id: string;
  /**
   * Values are per second. The path and bars stay in damage: with a fixed attack time the same stats
   * are best for both, except with Black Flame Blade, whose recast speeds up with Dex.
   */
  showDps: boolean;
  /** The row's result was worked out in fast mode (a frozen pin's own setting) */
  fastMode: boolean;
  /** What the values are, e.g. "Total damage" */
  valueLabel: string;
  /** More details after the leveling path, e.g. the damage and hits tables */
  children?: ReactNode;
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
      const { bestValue, bestAttributes } = result;
      const gap = bestValue != null && formatNoRespecGap(result.finalValue, bestValue);
      const bestStats = bestAttributes && formatBestStats(bestAttributes, result.attributes);
      const count = path.values.length;
      const pathGains = getLevelGains(path.values, curve.startLevel, finalLevel);
      return {
        notes: [
          pathGains.length === 0 && "No levels to spend.",
          gap &&
            `${valueLabel} lost at level ${finalLevel} by never respeccing: ${Math.round(
              bestValue! - result.finalValue,
            )}, against the best stats at that level${bestStats ? ` (${bestStats})` : ""}.`,
          dpsNote,
        ].filter((note): note is string => !!note),
        gains: pathGains,
        potentials: getLevelPotentials(
          pathGains,
          path.values,
          curve.startLevel,
          result.potentialRange,
        ),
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
    const gains = getLevelGains(dps ?? curve.values, curve.startLevel, finalLevel);
    return {
      notes: [
        gains.length === 0 && "No levels to spend.",
        result.reason === "assumed"
          ? "No leveling order: these are assumed stats, worked out as they are."
          : fastMode
          ? "The leveling order isn't worked out in fast mode."
          : "The leveling order isn't available for this row.",
        dpsNote,
      ].filter((note): note is string => !!note),
      // The best value at each level, which can move points between levels
      gains,
      // (in damage, also when the bars are DPS)
      potentials: getLevelPotentials(gains, curve.values, curve.startLevel, result.potentialRange),
      steps: [],
      gainsOf: dps ? "DPS" : valueLabel,
      bestPerLevel: true,
      statsAt: (level: number) =>
        level < curve.startLevel ? null : getAllocationAtLevel(curve, level),
    };
  }, [result, showDps, fastMode, valueLabel]);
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
              // One column as wide as the hits table, so the graph matches its width
              display: "grid",
              gridTemplateColumns: "fit-content(100%)",
              gap: 3,
            }
      }
    >
      {detail.notes.length > 0 && (
        <Box sx={{ flex: "1 1 280px", maxWidth: 520 }}>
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
      )}
      {detail.gains.length > 0 && (
        <GainBars
          gains={detail.gains}
          steps={detail.steps}
          label={detail.gainsOf}
          bestPerLevel={detail.bestPerLevel}
          statsAt={detail.statsAt}
          potentials={detail.potentials}
          fill={!block}
        />
      )}
      {children}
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
