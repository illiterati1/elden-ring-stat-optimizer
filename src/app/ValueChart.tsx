import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Box, Button, ToggleButton, ToggleButtonGroup, Typography } from "@mui/material";
import { maxCharacterLevel } from "../optimizer/runes.ts";
import NumberTextField from "./NumberTextField.tsx";
import { colors } from "./theme.ts";
import type { AppState, UpdateAppState } from "./useAppState.ts";
import type { BuildResult, ValueCurve } from "../optimizer/build.ts";
import { getAllocationAtLevel, getValueAtLevel } from "./results.ts";
import { allAttributes, type AttackPowerType } from "../calculator/calculator.ts";
import { getStatLabel } from "../optimizer/startingClasses.ts";
import { countRender } from "./perfProbe.ts";
import RowName from "./RowName.tsx";
import { statusTypes } from "./uiUtils.ts";

interface Props {
  /** Results to chart, in display order. Only the first few are shown. */
  results: BuildResult[];
  startLevel: number;
  valueLabel: string;
  range: AppState["chartRange"];
  /** Chart each result's status buildup by Arcane (arcaneStatus) instead of its value by level */
  status: boolean;
  /** In status mode, chart the chosen attacks' status buildup per second (with DPS shown) */
  perSecond: boolean;
  onChange: UpdateAppState;
}

/** One line on the chart: a result's value curve, or one of its statuses' buildup by Arcane */
interface Line {
  key: string;
  result: BuildResult;
  /** The status, in status mode */
  statusLabel?: string;
  /** By character level, or by Arcane in status mode */
  curve: ValueCurve;
}

function getLines(results: BuildResult[], status: boolean, perSecond: boolean): Line[] {
  const lines = status
    ? results.flatMap((result) =>
        Object.entries(
          (perSecond ? result.arcaneStatus?.perSecond : result.arcaneStatus?.buildup) ?? {},
        ).map(([type, values]) => ({
          key: `${result.weaponName}\n${type}`,
          result,
          statusLabel: statusTypes.get(+type as AttackPowerType)?.label,
          curve: { startLevel: result.arcaneStatus!.from, values },
        })),
      )
    : results
        .filter((result) => result.curve.values.length > 0)
        .map((result) => ({ key: result.weaponName, result, curve: result.curve }));
  return lines.slice(0, maxSeries);
}

function LineName({ line }: { line: Line }) {
  return (
    <>
      <RowName name={line.result.weaponName} />
      {line.statusLabel && ` · ${line.statusLabel}`}
    </>
  );
}

/** Categorical palette (dark steps), validated against the chart surface below */
const seriesColors = [
  "#3987e5",
  "#d95926",
  "#199e70",
  "#c98500",
  "#d55181",
  "#008300",
  "#9085e9",
  "#e66767",
];
export const maxSeries = seriesColors.length;

const surface = colors.surface;
const textPrimary = colors.text;
const textSecondary = colors.textSecondary;
const gridColor = "#2e2a22";

const height = 280;
const margin = { top: 12, right: 16, bottom: 32, left: 48 };
/** Below this width (phones), the tooltip spans the top of the chart, above the finger, rather than following it */
const narrowWidth = 600;

function niceTicks(min: number, max: number, count: number) {
  const span = max - min || 1;
  const step = 10 ** Math.floor(Math.log10(span / count));
  const niceStep = [1, 2, 5, 10].map((m) => m * step).find((s) => span / s <= count) ?? step * 10;
  const ticks = [];
  for (let tick = Math.ceil(min / niceStep) * niceStep; tick <= max; tick += niceStep) {
    ticks.push(tick);
  }
  return ticks;
}

/**
 * Line chart of the best value at each character level for the top weapons, or of their status
 * buildup at each Arcane
 */
function ValueChart({
  results,
  startLevel,
  valueLabel,
  range,
  status,
  perSecond,
  onChange,
}: Props) {
  countRender("ValueChart");
  const [width, setWidth] = useState(600);
  const [hoverLevel, setHoverLevel] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  // A touch leaves the tooltip up after the finger lifts, so it's hidden by touching anywhere else
  const showingTooltip = hoverLevel != null;
  useEffect(() => {
    if (!showingTooltip) return;
    const hide = (evt: PointerEvent) => {
      if (!svgRef.current?.contains(evt.target as Node)) setHoverLevel(null);
    };
    document.addEventListener("pointerdown", hide);
    return () => document.removeEventListener("pointerdown", hide);
  }, [showingTooltip]);

  // The chart isn't rendered until there are results, so the container is measured whenever it
  // appears rather than once on mount. React calls this with null when it goes away, which
  // disconnects the observer.
  const observerRef = useRef<ResizeObserver>();
  const containerRef = useCallback((container: HTMLDivElement | null) => {
    observerRef.current?.disconnect();
    if (container) {
      observerRef.current = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
      observerRef.current.observe(container);
    }
  }, []);

  const series = useMemo(() => getLines(results, status, perSecond), [results, status, perSecond]);
  const statusLabel = perSecond ? "Status buildup per second" : "Status buildup";

  // Colors follow the line's weapon (and status), not its rank, so re-sorting doesn't repaint a line
  // that stays in the chart
  const slotsRef = useRef(new Map<string, number>());
  const slots = useMemo(() => {
    const previous = slotsRef.current;
    const next = new Map<string, number>();
    for (const { key } of series) {
      if (previous.has(key)) next.set(key, previous.get(key)!);
    }
    for (const { key } of series) {
      if (!next.has(key)) {
        let slot = 0;
        while ([...next.values()].includes(slot)) slot++;
        next.set(key, slot);
      }
    }
    return next;
  }, [series]);
  useEffect(() => {
    slotsRef.current = slots;
  }, [slots]);

  // (in status mode, the chart stays up without lines, so it can be switched back)
  if (series.length === 0 && !status) {
    return null;
  }

  const narrow = width < narrowWidth;
  const plotRight = width - margin.right;
  const plotBottom = height - margin.bottom;

  // By default, from the current level to a little past the furthest leveled weapon. Status mode
  // shows leveled Arcane from the class's to 99.
  const autoMaxLevel = Math.min(
    maxCharacterLevel,
    Math.max(...series.map(({ result }) => result.finalLevel), startLevel + 10) + 10,
  );
  const minLevel = status
    ? Math.min(98, ...series.map(({ curve }) => curve.startLevel))
    : Math.min(range.min ?? startLevel, maxCharacterLevel - 1);
  const maxLevel = status ? 99 : Math.max(range.max ?? autoMaxLevel, minLevel + 1);
  const xLabel = status ? "Arcane" : "Character level";

  const valuesInRange = series.flatMap(({ curve }) => {
    const { startLevel: curveStart, values } = curve;
    const inRange = values.filter((_, i) => {
      const level = curveStart + i;
      return level >= minLevel && level <= maxLevel;
    });
    // Include the flat part after the curve ends
    if (curveStart + values.length - 1 < maxLevel && values.length > 0) {
      inRange.push(values[values.length - 1]);
    }
    return inRange;
  });
  const minValue = valuesInRange.length ? Math.min(...valuesInRange) : 0;
  const maxValue = valuesInRange.length ? Math.max(...valuesInRange) : 1;
  const padding = (maxValue - minValue) * 0.05 || 1;
  const yMin = Math.max(0, minValue - padding);
  const yMax = maxValue + padding;

  const x = (level: number) =>
    margin.left + ((level - minLevel) / (maxLevel - minLevel)) * (plotRight - margin.left);
  const y = (value: number) =>
    plotBottom - ((value - yMin) / (yMax - yMin)) * (plotBottom - margin.top);

  const paths = series.map(({ curve }) => {
    const { startLevel: curveStart, values } = curve;
    const points = values
      .map((value, i) => [curveStart + i, value] as const)
      .filter(([level]) => level >= minLevel && level <= maxLevel);
    // A curve ends when every useful stat is at 99, and stays flat after that
    const lastLevel = curveStart + values.length - 1;
    if (lastLevel < maxLevel && values.length > 0) {
      if (lastLevel < minLevel) points.push([minLevel, values[values.length - 1]]);
      points.push([maxLevel, values[values.length - 1]]);
    }
    return points.map(([level, value], i) => `${i ? "L" : "M"}${x(level)},${y(value)}`).join("");
  });

  const handlePointer = (evt: React.PointerEvent<SVGRectElement>) => {
    const bounds = evt.currentTarget.getBoundingClientRect();
    const fraction = (evt.clientX - bounds.left) / bounds.width;
    setHoverLevel(Math.round(minLevel + fraction * (maxLevel - minLevel)));
  };

  const hoverValues =
    hoverLevel == null
      ? []
      : series
          .map((line) => ({
            line,
            value: getValueAtLevel(line.curve, hoverLevel),
            allocation: getAllocationAtLevel(line.curve, hoverLevel),
          }))
          .filter((entry) => entry.value != null)
          .sort((a, b) => b.value! - a.value!);

  return (
    <Box
      ref={containerRef}
      sx={{
        position: "relative",
        bgcolor: surface,
        border: 1,
        borderColor: "divider",
        borderRadius: 1,
        p: 1.5,
        color: textPrimary,
      }}
    >
      <Box
        display="flex"
        flexWrap="wrap"
        alignItems="center"
        justifyContent="space-between"
        gap={1}
        mb={1}
      >
        <Box display="flex" alignItems="center" gap={1}>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={status}
            onChange={(_, value: boolean | null) =>
              value != null && onChange({ chartStatus: value })
            }
          >
            <ToggleButton value={false} sx={{ px: 1, py: 0.25 }}>
              Damage
            </ToggleButton>
            <ToggleButton value={true} sx={{ px: 1, py: 0.25 }}>
              Status
            </ToggleButton>
          </ToggleButtonGroup>
          <Typography variant="subtitle2">
            {status ? `${statusLabel} by Arcane` : `${valueLabel} by character level`}
          </Typography>
          {/* Unchecks every weapon in the table, which hides the chart */}
          <Button size="small" onClick={() => onChange({ chartWeapons: [] })}>
            Clear all
          </Button>
        </Box>
        <Box display={status ? "none" : "flex"} flexWrap="wrap" alignItems="center" gap={1}>
          {(
            [
              ["min", "From level", minLevel],
              ["max", "To level", maxLevel],
            ] as const
          ).map(([bound, label, value]) => (
            <Box key={bound} display="flex" alignItems="center">
              <NumberTextField
                label={range[bound] == null ? `${label} (auto)` : label}
                size="small"
                spinButtons
                sx={{ width: 150 }}
                value={value}
                min={1}
                max={maxCharacterLevel}
                onChange={(newValue) => onChange({ chartRange: { ...range, [bound]: newValue } })}
              />
              {/* Always takes up space, so the fields don't shift when it appears */}
              <Button
                size="small"
                sx={{ visibility: range[bound] == null ? "hidden" : "visible" }}
                onClick={() => onChange({ chartRange: { ...range, [bound]: null } })}
              >
                Auto
              </Button>
            </Box>
          ))}
        </Box>
      </Box>

      <svg
        ref={svgRef}
        width={width}
        height={height}
        role="img"
        aria-label={status ? `${statusLabel} by Arcane` : `${valueLabel} by level`}
      >
        {niceTicks(yMin, yMax, 5).map((tick) => (
          <g key={`y${tick}`}>
            <line x1={margin.left} x2={plotRight} y1={y(tick)} y2={y(tick)} stroke={gridColor} />
            <text
              x={margin.left - 6}
              y={y(tick)}
              dy="0.32em"
              textAnchor="end"
              fontSize={11}
              fill={textSecondary}
            >
              {tick}
            </text>
          </g>
        ))}
        {niceTicks(minLevel, maxLevel, 8).map((tick) => (
          <text
            key={`x${tick}`}
            x={x(tick)}
            y={plotBottom + 16}
            textAnchor="middle"
            fontSize={11}
            fill={textSecondary}
          >
            {tick}
          </text>
        ))}
        <text
          x={(margin.left + plotRight) / 2}
          y={height - 2}
          textAnchor="middle"
          fontSize={11}
          fill={textSecondary}
        >
          {xLabel}
        </text>
        {series.length === 0 && (
          <text
            x={(margin.left + plotRight) / 2}
            y={(margin.top + plotBottom) / 2}
            textAnchor="middle"
            fontSize={13}
            fill={textSecondary}
          >
            {perSecond
              ? "No charted attack has timed status buildup that scales with Arcane"
              : "No charted weapon has status buildup that scales with Arcane"}
          </text>
        )}

        {paths.map((path, i) => (
          <path
            key={series[i].key}
            d={path}
            fill="none"
            stroke={seriesColors[slots.get(series[i].key)!]}
            strokeWidth={2}
            strokeLinejoin="round"
          />
        ))}

        {hoverLevel != null && (
          <g pointerEvents="none">
            <line
              x1={x(hoverLevel)}
              x2={x(hoverLevel)}
              y1={margin.top}
              y2={plotBottom}
              stroke={textSecondary}
            />
            {hoverValues.map(({ line, value }) => (
              <circle
                key={line.key}
                cx={x(hoverLevel)}
                cy={y(value!)}
                r={4}
                fill={seriesColors[slots.get(line.key)!]}
                stroke={surface}
                strokeWidth={2}
              />
            ))}
          </g>
        )}

        {/* Hit target for the crosshair, covering the whole plot area */}
        <rect
          x={margin.left}
          y={margin.top}
          width={Math.max(0, plotRight - margin.left)}
          height={plotBottom - margin.top}
          fill="transparent"
          // Horizontal drags move the crosshair rather than being taken by the browser; vertical
          // ones still scroll the page
          style={{ touchAction: "pan-y" }}
          onPointerDown={handlePointer}
          onPointerMove={handlePointer}
          onPointerLeave={(evt) => evt.pointerType === "mouse" && setHoverLevel(null)}
        />
      </svg>

      {hoverLevel != null && hoverValues.length > 0 && (
        <Box
          sx={{
            position: "absolute",
            ...(narrow
              ? { top: 8, left: 8, right: 8 }
              : // Beside the cursor, on the side with more room (anchored on that side, so it
              // isn't squeezed by the chart's edge)
              x(hoverLevel) < width / 2
              ? { top: 40, left: x(hoverLevel) + 24 }
              : { top: 40, right: width - x(hoverLevel) + 24 }),
            bgcolor: colors.surfaceRaised,
            border: 1,
            borderColor: gridColor,
            borderRadius: 1,
            px: 1,
            py: 0.5,
            pointerEvents: "none",
            // Above the level fields' floating labels
            zIndex: 2,
            minWidth: 180,
          }}
        >
          {/* Each line's value and the stats that achieve it (not in status mode), in columns */}
          <Box
            display="grid"
            gridTemplateColumns={`auto minmax(0, 1fr) auto repeat(${
              status ? 0 : allAttributes.length
            }, auto)`}
            alignItems="center"
            columnGap={narrow ? 0.75 : 1}
          >
            <Typography variant="caption" sx={{ color: textSecondary, gridColumn: "1 / 4" }}>
              {status ? "Arcane" : "Level"} {hoverLevel}
            </Typography>
            {!status &&
              allAttributes.map((attribute) => (
                <Typography
                  key={attribute}
                  variant="caption"
                  align="right"
                  sx={{ color: textSecondary }}
                >
                  {getStatLabel(attribute).slice(0, 3)}
                </Typography>
              ))}
            {hoverValues.map(({ line, value, allocation }) => [
              <Box
                key={`${line.key}-dot`}
                sx={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  bgcolor: seriesColors[slots.get(line.key)!],
                }}
              />,
              <Typography key={`${line.key}-name`} variant="caption" noWrap={narrow}>
                <LineName line={line} />
              </Typography>,
              <Typography key={`${line.key}-value`} variant="caption" align="right">
                {Math.floor(value! + 1e-9)}
              </Typography>,
              ...(status ? [] : allAttributes).map((attribute) => (
                <Typography
                  key={`${line.key}-${attribute}`}
                  variant="caption"
                  align="right"
                  sx={{ color: textSecondary }}
                >
                  {allocation?.[attribute] ?? "–"}
                </Typography>
              )),
            ])}
          </Box>
        </Box>
      )}

      {/* Legend */}
      <Box display="flex" flexWrap="wrap" columnGap={2} rowGap={0.5} mt={1}>
        {series.map((line) => (
          <Box key={line.key} display="flex" alignItems="center" gap={0.75}>
            <Box
              sx={{
                width: 12,
                height: 2,
                bgcolor: seriesColors[slots.get(line.key)!],
              }}
            />
            <Typography variant="caption">
              <LineName line={line} />
            </Typography>
          </Box>
        ))}
      </Box>
    </Box>
  );
}

export default memo(ValueChart);
