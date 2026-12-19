import { Box, Popper, Typography } from "@mui/material";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { AttackPowerType, AttackResultHit, StepTimes } from "../engine/types.ts";
import { formatHitDamage, formatStatus } from "./hitCells.tsx";
import type { HitRow, HitRowsInfo } from "./hitRows.ts";
import { formatSeconds, formatValue } from "./hitsText.ts";
import { formatStamina, formatStance } from "./resultFormat.ts";
import { colors, damageTypeColors } from "./theme.ts";
import { damageTypeLabels, physicalTypeLabels } from "./uiUtils.ts";

/** Room for the lanes' labels on the left, and for the last labels past the end on the right */
const gutter = 96;
const rightPad = 28;
const minWidth = 520;
const maxWidth = 1100;
/** Pixels per second the timeline would like, and per hit, before it's fit to the space */
const idealPerSecond = 260;
const idealPerHit = 48;
const axisHeight = 22;
const bandHeight = 26;
const damageHeight = 104;
const laneHeight = 22;
const laneGap = 4;
const barWidth = 14;
const narrowBarWidth = 6;
/** Rough width of a 13px character, to tell when labels would overlap */
const charWidth = 7.2;

/**
 * Whether the hits can go on a timeline: every hit's time, and every step's start and the chain's
 * end, are known
 */
export function canShowTimeline(info: HitRowsInfo) {
  return (
    info.rows.some((row) => row.hit) &&
    info.rows.every((row) => !row.hit || row.hitAt != null) &&
    info.stepStarts.every((start) => start != null) &&
    info.chainTime != null
  );
}

interface Lane {
  key: string;
  label: string;
  /** An icon before the label, e.g. a status's */
  icon?: string;
  /** A row's value, or for hits drawn together, their sum ("" for none) */
  value: (rows: HitRow[]) => string;
  color?: string;
}

/** The timing lanes: when a step can be rolled, blocked or moved out of */
type TimeLane = "roll" | "block" | "move";
const timeLaneLabels: Record<TimeLane, string> = { roll: "Roll", block: "Block", move: "Move" };

const sumOf = (rows: HitRow[], get: (hit: AttackResultHit) => number | undefined) =>
  rows.reduce((total, { hit }) => total + ((hit && get(hit)) ?? 0), 0);

/**
 * A value of hits drawn together: the counted hits', then "or" the hits instead of them (e.g. Golden
 * Slam's tush or its shockwave), then any other not counted hits' in parentheses
 */
function combine(rows: HitRow[], value: (rows: HitRow[]) => string) {
  const counted = rows.filter(({ hit }) => !hit?.notCounted);
  const instead = rows.filter(({ hit }) => hit?.notCounted && hit.instead);
  const extra = rows.filter(({ hit }) => hit?.notCounted && !hit.instead);
  let text = counted.length ? value(counted) : "";
  const add = (separator: string, part: string) => {
    text = text ? text + separator + part : part;
  };
  const insteadValue = instead.length ? value(instead) : "";
  if (insteadValue) add(" ", `or ${insteadValue}`);
  const extraValue = extra.length ? value(extra) : "";
  if (extraValue) add(" + ", `(${extraValue})`);
  return text;
}

/**
 * An attack's hits along its time: each step as a band, a bar per hit (as tall as its damage, split
 * by type), and lanes of each hit's stance, stamina and status under it, then when each step can be
 * rolled, blocked or moved out of
 */
export default function HitsTimeline({
  info,
  stepTimes,
  types,
  endLabel,
}: {
  info: HitRowsInfo;
  stepTimes: StepTimes[];
  /** The damage types in the order of the attack power rows above */
  types: AttackPowerType[];
  /** What happens at the end, e.g. "Same attack at 4.07s" */
  endLabel: string | null;
}) {
  const { rows, stepStarts, opening, loop, chainTime, show, statusTypesShown, hpDamageLabel } =
    info;
  // In the order they land (a step's projectile can land after the next step's swing)
  const hitRows = rows
    .filter((row) => row.hit && row.hitAt != null)
    .sort((a, b) => a.hitAt! - b.hitAt!);
  const timeLanes = (["roll", "block", "move"] as const).filter((lane) => show[lane]);
  const end = Math.max(
    chainTime!,
    ...rows.flatMap((row) => [
      row.hitAt ?? 0,
      row.earliest?.time ?? 0,
      ...timeLanes.map((lane) => row[lane] ?? 0),
    ]),
  );

  // Fits to the space: as wide as it would like, within the row's width
  const ideal = Math.min(
    Math.max(
      gutter + rightPad + Math.max(end * idealPerSecond, hitRows.length * idealPerHit),
      minWidth,
    ),
    maxWidth,
  );
  const boxRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(ideal);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  const plot = Math.max(width - gutter - rightPad, 1);
  const x = (time: number) => gutter + (time / end) * plot;

  // Hits too close for their own labels are drawn thin, with one label for them all
  const label = (row: HitRow) => formatHitDamage(row.hit!);
  const damageText = (rs: HitRow[]) =>
    rs.length > 1 ? `${rs.length}× ${formatValue(sumOf(rs, (hit) => hit.damage))}` : label(rs[0]);
  const groups: HitRow[][] = [];
  for (const row of hitRows) {
    const group = groups[groups.length - 1];
    const previous = group?.[group.length - 1];
    const room = previous ? ((label(previous).length + label(row).length) * charWidth) / 2 + 6 : 0;
    if (previous && x(row.hitAt!) - x(previous.hitAt!) < Math.max(room, 24)) group.push(row);
    else groups.push([row]);
  }

  const lanes: Lane[] = [
    ...(hpDamageLabel
      ? [
          {
            key: "hp",
            label: hpDamageLabel,
            value: (rs: HitRow[]) => {
              const sum = sumOf(rs, (hit) => hit.hpDamage?.damage);
              return sum ? formatValue(sum) : "";
            },
          },
        ]
      : []),
    {
      key: "stance",
      label: "Stance",
      value: (rs) => {
        const sum = sumOf(rs, (hit) => hit.stance);
        return sum ? formatStance(sum) : "";
      },
    },
    ...(show.stamina
      ? [
          {
            key: "stamina",
            label: "Stamina",
            value: (rs: HitRow[]) =>
              rs.some(({ hit }) => hit?.stamina != null)
                ? formatStamina(sumOf(rs, (hit) => hit.stamina))
                : "",
          },
        ]
      : []),
    ...statusTypesShown.map(([statusType, { label: statusLabel, icon }]) => ({
      key: `status-${statusType}`,
      label: statusLabel,
      icon,
      value: (rs: HitRow[]) => {
        if (rs.length === 1) {
          const { hit } = rs[0];
          return hit?.status[statusType] ? formatStatus(hit, hit.status[statusType]!) : "";
        }
        const sum = sumOf(rs, (hit) => hit.status[statusType]);
        return sum ? formatValue(sum) : "";
      },
    })),
  ];

  // Lanes from the top: steps, damage, the number lanes, then the timing lanes
  const bandTop = axisHeight;
  const damageTop = bandTop + bandHeight + laneGap;
  const lanesTop = damageTop + damageHeight + laneGap;
  const timeLanesTop = lanesTop + lanes.length * (laneHeight + laneGap);
  const height = timeLanesTop + timeLanes.length * (laneHeight + laneGap) + 2;

  const maxDamage = Math.max(...hitRows.map(({ hit }) => hit!.damage), 1);
  const base = damageTop + damageHeight - 2;
  const room = damageHeight - 22;

  // Axis ticks a readable distance apart, leaving room for the end label (on the same line)
  const tickStep = [0.25, 0.5, 1, 2, 5, 10, 20].find((step) => (step / end) * plot >= 80) ?? 30;
  const endLabelLeft = endLabel ? x(chainTime!) - endLabel.length * 6.2 - 20 : Infinity;
  const ticks: number[] = [];
  for (let t = 0; t <= end + 1e-9; t += tickStep) {
    if (t > 0 && x(t) + 16 > endLabelLeft && x(t) - 16 < x(chainTime!)) continue;
    ticks.push(t);
  }

  // The hit the tooltip is on (hover, or arrow keys when focused)
  const [active, setActive] = useState<number | null>(null);
  const [anchor, setAnchor] = useState<SVGRectElement | null>(null);
  const activeRow = active != null ? hitRows[active] : undefined;
  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (step == null) return;
    event.preventDefault();
    setActive((i) => Math.min(Math.max((i ?? -1) + step, 0), hitRows.length - 1));
  };
  const totalHits = hitRows.length;
  const description =
    `${totalHits} hit${totalHits === 1 ? "" : "s"} over ${formatSeconds(end)}` +
    ". Use the arrow keys to read each hit.";

  const text = (props: Record<string, unknown>, children: ReactNode) => (
    <text fontSize={13} fill={colors.text} {...props}>
      {children}
    </text>
  );
  const laneLabel = (y: number, children: ReactNode, key: string, icon?: string) => (
    <g key={key}>
      {icon && <image href={icon} x={0} y={y - 12} width={14} height={14} />}
      <text x={icon ? 18 : 0} y={y} fontSize={13} fill={colors.textSecondary}>
        {children}
      </text>
    </g>
  );

  return (
    <Box ref={boxRef} sx={{ width: ideal, maxWidth: "100%", position: "relative" }}>
      <Popper
        open={!!activeRow && !!anchor}
        anchorEl={anchor}
        placement="right-start"
        modifiers={[{ name: "offset", options: { offset: [0, 10] } }]}
        sx={{ pointerEvents: "none", zIndex: "tooltip" }}
      >
        {activeRow && <HitTooltip row={activeRow} info={info} types={types} />}
      </Popper>
      <svg
        role="img"
        aria-label={description}
        tabIndex={0}
        width={width}
        height={height}
        style={{ display: "block", fontFamily: "inherit" }}
        onKeyDown={onKeyDown}
        onFocus={() => setActive((i) => i ?? 0)}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
      >
        {/* Lane labels */}
        {laneLabel(bandTop + 18, "Step", "step")}
        {laneLabel(base - 2, "Damage", "damage")}
        {lanes.map((lane, i) =>
          laneLabel(lanesTop + i * (laneHeight + laneGap) + 15, lane.label, lane.key, lane.icon),
        )}
        {timeLanes.map((lane, i) =>
          laneLabel(timeLanesTop + i * (laneHeight + laneGap) + 15, timeLaneLabels[lane], lane),
        )}

        {/* Time axis */}
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={x(t)}
              x2={x(t)}
              y1={axisHeight - 6}
              y2={height - 4}
              stroke={colors.border}
              strokeDasharray="1 4"
            />
            <text x={x(t)} y={12} fontSize={11} fill={colors.textSecondary} textAnchor="middle">
              {t === 0 ? "0" : formatSeconds(t)}
            </text>
          </g>
        ))}

        {/* What's before step 1: the stance, or a loop's opening */}
        {opening != null && opening > 0 && (
          <g>
            <rect
              x={x(0)}
              y={bandTop}
              width={Math.max(x(opening) - x(0) - 1, 0)}
              height={bandHeight}
              fill={colors.gold}
              opacity={0.06}
            />
            {x(opening) - x(0) > 60 && (
              <text x={x(0) + 8} y={bandTop + 18} fontSize={12} fill={colors.textSecondary}>
                {loop ? "Opening" : "Stance"}
              </text>
            )}
          </g>
        )}

        {/* Step bands, and when each can first be cancelled into another attack */}
        {stepTimes.map((_, i) => {
          const start = stepStarts[i]!;
          const stop = stepStarts[i + 1] ?? chainTime!;
          const bandWidth = Math.max(x(stop) - x(start) - 1, 0);
          const earliestOf = (step: number) =>
            rows.find((row) => row.step === step && row.earliest?.time != null)?.earliest;
          const earliest = earliestOf(i);
          // The number goes after the previous step's cancel mark if that mark's label (right
          // aligned to it) would cover it
          const previous = show.earliest ? earliestOf(i - 1) : undefined;
          const covered =
            previous?.time != null &&
            x(previous.time) > x(start) - 2 &&
            x(previous.time) - 5 - previous.attack.length * 6.6 < x(start) + 20;
          const numberX = covered ? x(previous.time!) + 7 : x(start) + 7;
          return (
            <g key={i}>
              <rect
                x={x(start)}
                y={bandTop}
                width={bandWidth}
                height={bandHeight}
                fill={colors.gold}
                opacity={i % 2 ? 0.1 : 0.18}
              />
              {x(stop) - numberX > 10 && text({ x: numberX, y: bandTop + 18 }, i + 1)}
              {show.earliest && earliest?.time != null && (
                <g>
                  <line
                    x1={x(earliest.time)}
                    x2={x(earliest.time)}
                    y1={bandTop - 2}
                    y2={bandTop + bandHeight + 2}
                    stroke={colors.gold}
                    strokeWidth={2}
                  />
                  <text
                    x={x(earliest.time) - 5}
                    y={bandTop + 18}
                    fontSize={12}
                    fill={colors.goldLight}
                    textAnchor="end"
                  >
                    {earliest.attack}
                  </text>
                </g>
              )}
            </g>
          );
        })}
        {endLabel && (
          <text
            x={x(chainTime!)}
            y={bandTop - 6}
            fontSize={11}
            fill={colors.goldLight}
            textAnchor="end"
          >
            {endLabel}
          </text>
        )}

        {/* A guide from each hit down through its lanes */}
        {hitRows.map((row) => (
          <line
            key={row.label}
            x1={x(row.hitAt!)}
            x2={x(row.hitAt!)}
            y1={bandTop + bandHeight}
            y2={height - 6}
            stroke={colors.text}
            strokeOpacity={0.1}
          />
        ))}

        {/* Damage bars, stacked by type, scaled to the biggest hit */}
        {groups.map((group) =>
          group.map((row) => {
            const hit = row.hit!;
            const w = group.length > 1 ? narrowBarWidth : barWidth;
            const barHeight = Math.max((hit.damage / maxDamage) * room, hit.damage > 0 ? 1 : 0);
            const byType = types
              .map((type) => [type, hit.damageByType?.[type] ?? 0] as const)
              .filter(([, value]) => value > 0);
            const typeTotal = byType.reduce((total, [, value]) => total + value, 0);
            const segments: [string, number][] = typeTotal
              ? byType.map(([type, value]) => [
                  damageTypeColors[type] ?? colors.gold,
                  (value / typeTotal) * barHeight,
                ])
              : [[colors.gold, barHeight]];
            let top = base;
            const index = hitRows.indexOf(row);
            return (
              <g key={row.label}>
                {segments.map(([color, segment], i) => {
                  top -= segment;
                  return (
                    <rect
                      key={i}
                      x={x(row.hitAt!) - w / 2}
                      y={top}
                      width={w}
                      height={segment}
                      fill={hit.notCounted && !hit.instead ? "none" : color}
                      fillOpacity={hit.instead ? 0.4 : undefined}
                      stroke={hit.notCounted ? color : undefined}
                    />
                  );
                })}
                {hit.damage === 0 && (
                  <rect
                    x={x(row.hitAt!) - w / 2}
                    y={base - 2}
                    width={w}
                    height={2}
                    fill={colors.textSecondary}
                  />
                )}
                {active === index && (
                  <rect
                    x={x(row.hitAt!) - w / 2 - 3}
                    y={top - 3}
                    width={w + 6}
                    height={base - top + 6}
                    fill="none"
                    stroke={colors.goldLight}
                  />
                )}
                {/* The hover target: the hit's whole column */}
                <rect
                  ref={active === index ? setAnchor : undefined}
                  x={x(row.hitAt!) - Math.max(w, 12) / 2}
                  y={bandTop}
                  width={Math.max(w, 12)}
                  height={height - bandTop}
                  fill="transparent"
                  onPointerEnter={() => setActive(index)}
                />
              </g>
            );
          }),
        )}
        {groups.map((group) => {
          const first = group[0];
          const last = group[group.length - 1];
          const mid = (x(first.hitAt!) + x(last.hitAt!)) / 2;
          const top = base - (Math.max(...group.map(({ hit }) => hit!.damage)) / maxDamage) * room;
          if (group.length === 1) {
            return (
              <text
                key={first.label}
                x={mid}
                y={top - 6}
                fontSize={13}
                fill={colors.text}
                textAnchor="middle"
              >
                {combine(group, damageText)}
              </text>
            );
          }
          const y = top - 8;
          return (
            <g key={first.label}>
              <path
                d={`M${x(first.hitAt!) - 4},${y + 4}V${y}H${x(last.hitAt!) + 4}V${y + 4}`}
                fill="none"
                stroke={colors.textSecondary}
              />
              <text x={mid} y={y - 5} fontSize={13} fill={colors.text} textAnchor="middle">
                {combine(group, damageText)}
              </text>
            </g>
          );
        })}

        {/* Number lanes, at each hit (or each group of hits) */}
        {lanes.map((lane, i) =>
          groups.map((group) => (
            <text
              key={`${lane.key}-${group[0].label}`}
              x={(x(group[0].hitAt!) + x(group[group.length - 1].hitAt!)) / 2}
              y={lanesTop + i * (laneHeight + laneGap) + 15}
              fontSize={13}
              fill={lane.color ?? colors.text}
              textAnchor="middle"
            >
              {combine(group, lane.value)}
            </text>
          )),
        )}

        {/* Timing lanes: from the step's last hit (or its start) to when it can be left */}
        {timeLanes.map((lane, i) => {
          const y = timeLanesTop + i * (laneHeight + laneGap) + 11;
          return rows
            .filter((row) => row[lane] != null)
            .map((row) => {
              const time = row[lane]!;
              const from = row.hitAt ?? stepStarts[row.step]!;
              return (
                <g key={`${lane}-${row.label}`}>
                  {x(time) - x(from) > 6 && (
                    <line
                      x1={x(from)}
                      x2={x(time) - 5}
                      y1={y}
                      y2={y}
                      stroke={colors.textSecondary}
                      strokeDasharray="2 3"
                    />
                  )}
                  <circle
                    cx={x(time)}
                    cy={y}
                    r={4.5}
                    fill="none"
                    stroke={colors.text}
                    strokeWidth={1.5}
                  />
                  <text x={x(time) + 8} y={y + 4} fontSize={11} fill={colors.textSecondary}>
                    {formatSeconds(time)}
                  </text>
                </g>
              );
            });
        })}
      </svg>
    </Box>
  );
}

/** Everything about one hit: its damage by type, and the table's other columns */
function HitTooltip({
  row,
  info,
  types,
}: {
  row: HitRow;
  info: HitRowsInfo;
  types: AttackPowerType[];
}) {
  const hit = row.hit!;
  const { show, statusTypesShown, hpDamageLabel } = info;
  const entries: [string, string][] = [];
  for (const type of types) {
    const value = hit.damageByType?.[type];
    if (value) entries.push([damageTypeLabels.get(type) ?? "", formatValue(Math.floor(value))]);
  }
  entries.push(["Total", formatHitDamage(hit)]);
  if (hit.physicalType) entries.push(["Physical type", physicalTypeLabels[hit.physicalType]]);
  if (hit.kind) entries.push(["Kind", hit.kind]);
  if (hit.notCounted) {
    // The hits it lands instead of: its step's counted hits
    const counted = info.rows
      .filter((other) => other.step === row.step && other.hit && !other.hit.notCounted)
      .map((other) => other.label);
    entries.push([
      "Counted",
      hit.instead && counted.length
        ? `No, hits instead of hit${counted.length > 1 ? "s" : ""} ${counted.join(", ")}`
        : "No",
    ]);
  }
  if (hpDamageLabel && hit.hpDamage)
    entries.push([hpDamageLabel, formatValue(hit.hpDamage.damage)]);
  entries.push(["Stance", formatStance(hit.stance)]);
  if (show.stamina && hit.stamina != null) entries.push(["Stamina", formatStamina(hit.stamina)]);
  for (const [statusType, { label }] of statusTypesShown) {
    const buildup = hit.status[statusType];
    if (buildup) entries.push([label, formatStatus(hit, buildup)]);
  }
  if (show.earliest && row.earliest?.time != null) {
    entries.push([
      "Earliest attack",
      `${formatSeconds(row.earliest.time)} (${row.earliest.attack})`,
    ]);
  }
  if (show.roll && row.roll != null) entries.push(["Roll", formatSeconds(row.roll)]);
  if (show.block && row.block != null) entries.push(["Block", formatSeconds(row.block)]);
  if (show.move && row.move != null) entries.push(["Move", formatSeconds(row.move)]);
  return (
    <Box
      role="status"
      sx={{
        px: 1.25,
        py: 0.75,
        backgroundColor: colors.surface,
        border: 1,
        borderColor: colors.goldDark,
        borderRadius: 1,
        whiteSpace: "nowrap",
      }}
    >
      <Typography variant="body2" component="div" sx={{ color: colors.goldLight, mb: 0.25 }}>
        Hit {row.label} at {row.approximate ? "~" : ""}
        {formatSeconds(row.hitAt!)}
      </Typography>
      <Box
        component="dl"
        sx={(theme) => ({
          ...theme.typography.caption,
          display: "grid",
          gridTemplateColumns: "auto auto",
          columnGap: 2,
          m: 0,
        })}
      >
        {entries.flatMap(([name, value]) => [
          <Box key={`${name}-name`} component="dt" sx={{ color: "text.secondary" }}>
            {name}
          </Box>,
          <Box key={`${name}-value`} component="dd" sx={{ m: 0, textAlign: "right" }}>
            {value}
          </Box>,
        ])}
      </Box>
    </Box>
  );
}
