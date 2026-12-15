import { memo, useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import {
  Box,
  Button,
  Checkbox,
  IconButton,
  Link,
  Paper,
  SvgIcon,
  type SvgIconProps,
  type SxProps,
  type Theme,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TableSortLabel,
  Tab,
  Tabs,
  Tooltip,
  Typography,
  alpha,
} from "@mui/material";
import {
  allAttributes,
  type Attribute,
  type AttackPowerType,
  type Attributes,
  type AttackResultHit,
  type BuildResult,
  type StepTimes,
  type Stats,
  type ScalingSource,
} from "../engine/types.ts";
import { getStatLabel } from "./uiUtils.ts";
import { damageTypeLabels, limitReasonLabels, physicalTypeLabels, statusTypes } from "./uiUtils.ts";
import {
  formatNoRespecGap,
  getChainTimes,
  getDamagePerStamina,
  getAttacksToBreak,
  getStancePerStamina,
  getResultStatus,
  getStatColumns,
  getValueColumns,
  sharedOutcome,
} from "./results.ts";
import { statusSortBy } from "./useAppState.ts";
import { getTabColumns, tableTabs, type TableTab } from "./tableTabs.ts";
import type { RowParts } from "./rowColumns.ts";
import BreakdownTable from "./BreakdownTable.tsx";
import Details, { detailsBackground, tooltipCueSx, tooltipCueUnderline } from "./Details.tsx";
import type { AppState, SortBy, TooltipTimings, UpdateAppState } from "./useAppState.ts";
import LazyTooltip from "./LazyTooltip.tsx";
import { maxSeries } from "./ValueChart.tsx";
import { getPinChartKey, type FrozenPin, type Pin, type PinSettingLine } from "./pins.ts";
import { countRender } from "./perfProbe.ts";
import RowName from "./RowName.tsx";
import { formatHit, formatSeconds, formatValue } from "./hitsText.ts";
import { getAttackSteps } from "./workerPool.ts";
import LevelingDetail from "./LevelingDetail.tsx";
import type { GroupBy } from "./rowGroups.ts";
import { useChartToggle, rowLimitStep, type ResultsViewState } from "./rowLines.ts";
import {
  formatAttacksToBreak,
  formatDamagePerStamina,
  formatPercent,
  formatStamina,
  formatStance,
  formatStancePerStamina,
  perStaminaCell,
} from "./resultFormat.ts";
import { colors } from "./theme.ts";

/** A pinned row, shown above the rest with its own attack's values */
export interface PinnedRow {
  pin: Pin;
  result: BuildResult;
  /** The weapon's name with its attack, e.g. "Keen Uchigatana · R1" */
  name: string;
  /** Its key in chartWeapons */
  chartKey: string;
  /**
   * Why a live pin can't be frozen, if it can't: its weapon or attack isn't found, or it's already
   * frozen with the same settings
   */
  freezeBlocked?: string;
  skill: boolean;
  oneOffAttack: boolean;
  hitsNote?: string;
  tooltipTimings: TooltipTimings;
  startAttributes: Attributes;
  planStats: Stats;
  /**
   * With stats assumed, a live pin's optimized result and the planned stats it started from, whose
   * final stats its button assumes (its result is worked out with the assumed stats)
   */
  assumeResult?: BuildResult;
  assumePlanStats?: Stats;
  /** A frozen pin's settings, for its tooltip */
  settingLines?: PinSettingLine[];
  /** Restoring a frozen pin's settings would change the current ones */
  restorable?: boolean;
}

/** What a row's attack is shown with */
export interface RowAttack {
  /** The attack is a skill (Ash of War) */
  skill: boolean;
  /**
   * The attack is done once from a block or a critical hit (oneOffAttacks): its
   * values per second only count the attack itself, not setting it up again
   */
  oneOffAttack: boolean;
  /** A note on the attack's timing, shown under its hits */
  hitsNote?: string;
  /** Timings shown in the hits tooltip */
  tooltipTimings: TooltipTimings;
}

/** The actions on pinned rows, from App */
export interface PinActions {
  pin: (result: BuildResult) => void;
  unpin: (id: string) => void;
  unpinAll: () => void;
  toggleFreeze: (id: string) => void;
  restore: (id: string) => void;
}

export const ChartIcon = (props: SvgIconProps) => (
  <SvgIcon {...props}>
    <path d="M3.5 18.49l6-6.01 4 4L22 6.92l-1.41-1.41-7.09 7.97-4-4L2 16.99z" />
  </SvgIcon>
);

export const PinIcon = ({ outlined, ...props }: SvgIconProps & { outlined?: boolean }) => (
  <SvgIcon {...props}>
    <path
      d={
        outlined
          ? "M14 4v5c0 1.12.37 2.16 1 3H9c.65-.86 1-1.9 1-3V4h4m3-2H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3V4h1c.55 0 1-.45 1-1s-.45-1-1-1z"
          : "M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"
      }
    />
  </SvgIcon>
);

export const SnowflakeIcon = (props: SvgIconProps) => (
  <SvgIcon {...props}>
    <path d="M22 11h-4.17l3.24-3.24-1.41-1.42L15 11h-2V9l4.66-4.66-1.42-1.41L13 6.17V2h-2v4.17L7.76 2.93 6.34 4.34 11 9v2H9L4.34 6.34 2.93 7.76 6.17 11H2v2h4.17l-3.24 3.24 1.41 1.42L9 13h2v2l-4.66 4.66 1.42 1.41L11 17.83V22h2v-4.17l3.24 3.24 1.42-1.41L13 15v-2h2l4.66 4.66 1.41-1.42L17.83 13H22z" />
  </SvgIcon>
);

export const RestoreIcon = (props: SvgIconProps) => (
  <SvgIcon {...props}>
    <path d="M13 3c-4.97 0-9 4.03-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42C8.27 19.99 10.51 21 13 21c4.97 0 9-4.03 9-9s-4.03-9-9-9zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z" />
  </SvgIcon>
);

export const ChevronIcon = (props: SvgIconProps) => (
  <SvgIcon {...props}>
    <path d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z" />
  </SvgIcon>
);

export const AssumeIcon = (props: SvgIconProps) => (
  <SvgIcon {...props}>
    <path d="M21 3.01H3c-1.1 0-2 .9-2 2V9h2V4.99h18v14.03H3V15H1v4.01c0 1.1.9 1.98 2 1.98h18c1.1 0 2-.88 2-1.98v-14c0-1.11-.9-2-2-2zM11 16l4-4-4-4v3H1v2h10v3z" />
  </SvgIcon>
);

/** A row's pin button is faint until the row is hovered (always shown on touch devices) */
export const pinHoverSx = {
  "& .pin-hover": { opacity: 0.3 },
  "&:hover .pin-hover, & .pin-hover:focus-visible": { opacity: 1 },
  "@media (hover: none)": { "& .pin-hover": { opacity: 1 } },
};
export const pinButtonSx = { p: 0.5 };
/** The id of a row's leveling path, by its key, for its toggle's aria-controls */
export const levelingDetailId = (key: string) => `leveling-path-${encodeURIComponent(key)}`;
/** A row's leveling path toggle, before the weapon's name */
const expandButtonSx = { p: 0.25, mr: 0.25 };

/** A frozen pin's settings, the ones different now highlighted */
export function frozenTooltip(lines: PinSettingLine[]) {
  return (
    <Box>
      <Box sx={{ mb: 0.5 }}>Frozen with these settings (highlighted: different now)</Box>
      {lines.map(({ label, value, changed }) => (
        <Box key={label} sx={changed ? { color: "warning.light" } : undefined}>
          {label}: {value}
        </Box>
      ))}
      <Box sx={{ mt: 0.5 }}>Click to unfreeze</Box>
    </Box>
  );
}

export interface ResultsTableProps {
  /** The state shared with the card view (see ResultsView) */
  viewState: ResultsViewState;
  /** Results, already sorted */
  results: BuildResult[];
  /** Pinned rows, already sorted, shown first */
  pinnedRows: PinnedRow[];
  /** The pin of each result that's pinned too */
  rowPins: Map<BuildResult, Pin>;
  pinActions: PinActions;
  chartWeapons: AppState["chartWeapons"];
  /** True if there's no chart (fast mode), so weapons can't be added to it */
  chartDisabled?: boolean;
  startAttributes: Attributes;
  /**
   * The planned stats the optimizer starts from (or the assumed stats, with stats assumed), for
   * Vigor, Mind, and Endurance's final values
   */
  planStats: Stats;
  /** The key of the row whose final stats are assumed for every other row, if any */
  assumedKey?: string;
  /**
   * With stats assumed, each table row's optimized result (by result key), and the planned stats
   * they started from: a row's button assumes its final stats
   */
  assumeSources?: ReadonlyMap<string, BuildResult>;
  assumePlanStats?: Stats;
  valueLabel: string;
  /** What one point of the objective is called: "damage" or "scaling" */
  pointLabel: string;
  notApplicableLabel: string;
  showScaling: boolean;
  showRequirements: boolean;
  /** A column for each of these status effects */
  statusTypes: AttackPowerType[];
  /** Show each hit of the chosen attack */
  showHits: boolean;
  /** Show the chosen attack's stance damage */
  showStance: boolean;
  /** Show the chosen attack's stamina cost */
  showStamina: boolean;
  /** Show the chosen attack's damage per point of stamina */
  showDamagePerStamina: boolean;
  /** Show the chosen attack's stance damage per point of stamina */
  showStancePerStamina: boolean;
  /**
   * The enemy's stance, for a column of how many of the chosen attack break it (0 if unknown), or
   * undefined without the column
   */
  stanceBreak?: number;
  /**
   * Show where each weapon's value sits between its value with each damage stat at the higher of
   * the weapon's requirement and the class's base, and with 99 in each
   */
  showPotential: boolean;
  /** Show each weapon's value at the end of its no-respec path, and what it loses */
  showNoRespec: boolean;
  /** Show the chosen attack's damage per second */
  showDps: boolean;
  /**
   * Every row's attack is done once from a block or a critical hit
   * (oneOffAttacks): its values per second only count the attack itself, not setting it up again
   */
  oneOffAttack: boolean;
  /** Each row's name split into its choices (by result) */
  rowParts: ReadonlyMap<BuildResult, RowParts>;
  /** Which of the choice columns to show: those the rows differ in */
  choiceColumns: { affinity: boolean; upgrade: boolean; attack: boolean };
  /** Each result's attack */
  rowAttacks: ReadonlyMap<BuildResult, RowAttack>;
  sortBy: AppState["sortBy"];
  reverse: AppState["reverse"];
  /** What the rows are grouped by (pinned rows aren't) */
  groupBy: GroupBy;
  /** The tab of optional columns picked (the table's; cards show every field) */
  tableTab: TableTab;
  /**
   * Assumes a row's final stats for every other row, or stops assuming them if they're the row's
   * already (key: a table row's result key, or "pin:" and a pinned row's pin ID)
   */
  onAssumeStats: (key: string, finalStats: Stats) => void;
  onChange: UpdateAppState;
}

/** Borders around the final stats and scaling column groups */
const leftBorderSx = { borderLeft: 1, borderLeftColor: "divider" };
const bothBordersSx = { ...leftBorderSx, borderRight: 1, borderRightColor: "divider" };

/** A hit's status buildup: per tick for a tick, e.g. "120/0.7s (×5)" for a lingering cloud */
export function formatStatus(hit: AttackResultHit, buildup: number) {
  if (!hit.tick || !hit.tickInterval) return formatValue(buildup);
  return (
    `${formatValue(buildup)}/${formatSeconds(hit.tickInterval)}` +
    (hit.tickCount ? ` (×${hit.tickCount})` : "")
  );
}

interface AttackHitsTableProps {
  /** The result whose hits these are (see getAttackSteps) */
  result: BuildResult;
  stepTimes?: StepTimes[];
  /** The step the chain goes back to, if not the first */
  repeatFrom?: number;
  timings: TooltipTimings;
  /** The attack is a skill, repeated as the same skill rather than the same attack */
  skill: boolean;
  /** Notes on the attack's timing, under its hits */
  notes: string[];
}

/**
 * Each step of an attack's damage, e.g. "312 | 315 | 150 + 160" (BuildResult attackStepsText),
 * with a tooltip of each hit's damage, stance damage, and status buildup
 */
export function AttackHits({
  text,
  title,
  wrap = false,
  ...props
}: AttackHitsTableProps & {
  text: string;
  /** The text may wrap (a narrow card), rather than staying on one line */
  wrap?: boolean;
  /** The heading of the details drawer on touch devices */
  title: string;
}) {
  return (
    <Details
      title={title}
      triggerSx={wrap ? undefined : { whiteSpace: "nowrap" }}
      content={<AttackHitsTable {...props} />}
    >
      {text}
    </Details>
  );
}

/**
 * The hits tooltip's table: each hit's damage, stance damage, status buildup and timings. Only
 * rendered while the tooltip (or drawer) is open, since the row's hits are worked out then.
 */
function AttackHitsTable({
  result,
  stepTimes,
  repeatFrom,
  timings,
  skill,
  notes,
}: AttackHitsTableProps) {
  const steps = getAttackSteps(result) ?? [];
  // When each step starts, from the start of the chain (as far as the steps' lengths are known),
  // or for a loop, from the press (after its opening)
  const opening = stepTimes?.[0]?.opening;
  const loop = !!stepTimes?.[0]?.loop;
  const stepStarts: (number | undefined)[] = [];
  let elapsed: number | undefined = opening ?? 0;
  for (const times of stepTimes ?? []) {
    stepStarts.push(elapsed);
    elapsed = elapsed != null && times.cycle != null ? elapsed + times.cycle : undefined;
  }
  // When the chain ends, and when the attack can actually start again, if sooner than its cycle
  const { chainTime, recastTime } = stepTimes ? getChainTimes(stepTimes) : {};
  const at = (stepIndex: number, time: number | undefined) =>
    stepStarts[stepIndex] != null && time != null ? stepStarts[stepIndex]! + time : undefined;
  // (a step without hits, e.g. Stamp's stamp, has a row of its own for its cancels)
  const hitRows = steps.flatMap((step, i) =>
    (step.length ? step : [undefined]).map((hit: AttackResultHit | undefined, j) => {
      const times = stepTimes?.[i];
      // Each hit's own time if known, or if the animations have as many, or else the step's first's
      const ownTimes = times?.hitTimes?.length === step.length ? times.hitTimes : undefined;
      const hitTime =
        times &&
        (ownTimes
          ? ownTimes[j]
          : times.hits.length === step.length
          ? times.hits[j]
          : j === 0
          ? times.hits[0]
          : null);
      return {
        step: i,
        hit,
        hitAt: hitTime != null ? at(i, hitTime) : undefined,
        // Projectiles' times are when they're created, or measured at one distance
        approximate: !!(ownTimes && times?.approximate?.[j]),
      };
    }),
  );
  type HitRow = typeof hitRows[number];
  // In order of when they hit (a hit without a time stays after the one before it), e.g. a
  // projectile landing after the next step's swing, for which hit each step's cancels go on
  let previousTime = -Infinity;
  const timedHitRows = hitRows
    .map((row, index) => {
      previousTime = row.hitAt ?? previousTime;
      return { row, time: previousTime, index };
    })
    .sort((a, b) => a.time - b.time || a.index - b.index);
  const hitsByTime = timedHitRows.map(({ row }) => row);
  // Each step's cancels, on its last hit to land before any later step's first (e.g. not on
  // Ghostflame Call's flames landing after the follow-up's swing), or on its first if none does
  const firstRows = new Map<number, number>();
  hitsByTime.forEach((row, index) => {
    if (!firstRows.has(row.step)) firstRows.set(row.step, index);
  });
  const lastRows = new Map<number, HitRow>();
  hitsByTime.forEach((row, index) => {
    const laterStep = Math.min(
      ...[...firstRows].filter(([step]) => step > row.step).map(([, first]) => first),
    );
    if (index < laterStep || !lastRows.has(row.step)) lastRows.set(row.step, row);
  });
  // Each step's early roll-outs (before its last hit, skipping the rest), on the last hit before
  // each
  const earlyRolls = new Map<HitRow, number>();
  stepTimes?.forEach((times, step) => {
    for (const time of times?.earlyRolls ?? []) {
      let before: HitRow | undefined;
      hitsByTime.forEach((row) => {
        if (row.step === step && row.hitAt != null && row.hitAt <= (at(step, time) ?? -Infinity)) {
          before = row;
        }
      });
      if (before != null && !earlyRolls.has(before)) earlyRolls.set(before, at(step, time)!);
    }
  });
  // Shown by step, each step's hits in the order they land, and numbered in that order ("step.hit"),
  // even when a step's hit lands after the next step's (Glintblade Phalanx's blades after its R2)
  const sortedHitRows = timedHitRows
    .sort((a, b) => a.row.step - b.row.step || a.time - b.time || a.index - b.index)
    .map(({ row }) => row);
  const hitNumbers = new Map<number, number>();
  const rows = sortedHitRows.map((row) => {
    const times = stepTimes?.[row.step];
    const last = lastRows.get(row.step) === row;
    const number = (hitNumbers.get(row.step) ?? 0) + 1;
    hitNumbers.set(row.step, number);
    return {
      ...row,
      label: steps[row.step].length > 1 ? `${row.step + 1}.${number}` : `${row.step + 1}`,
      earliest:
        last && times?.earliest
          ? { ...times.earliest, time: at(row.step, times.earliest.time) }
          : undefined,
      // (a window open since before the last hit shows only when it opens)
      roll:
        earlyRolls.get(row) ??
        (last && !times?.earlyRollStaysOpen ? at(row.step, times?.roll) : undefined),
      earlyRoll: earlyRolls.has(row),
      block: last ? at(row.step, times?.block) : undefined,
      move: last ? at(row.step, times?.move) : undefined,
    };
  });
  const showHitTimes = timings.hits && rows.some((row) => row.hitAt != null);
  const showEarliest = timings.cancel && rows.some((row) => row.earliest?.time != null);
  const showRoll = timings.roll && rows.some((row) => row.roll != null);
  const showBlock = timings.block && rows.some((row) => row.block != null);
  const showMove = timings.move && rows.some((row) => row.move != null);
  const showNextChain = timings.nextChain && chainTime != null;
  const statusTypesShown = [...statusTypes].filter(([statusType]) =>
    rows.some(({ hit }) => hit?.status[statusType]),
  );
  // Only attacks with projectiles, area attacks, etc. need a column saying which hits they are
  const showKind = rows.some(({ hit }) => hit?.kind);
  // Each step's stamina cost, on its first hit
  const showStaminaColumn = rows.some(({ hit }) => hit?.stamina != null);
  const hpDamageLabel = rows.find(({ hit }) => hit?.hpDamage)?.hit!.hpDamage!.label;
  const cellSx = { color: "inherit", px: 1, py: 0.25 };
  // The hit's label stays in view when the table scrolls sideways (in the drawer on touch devices)
  const labelCellSx = {
    ...cellSx,
    position: "sticky",
    left: 0,
    zIndex: 1,
    backgroundColor: detailsBackground,
  };
  return (
    <Table size="small">
      <TableHead>
        <TableRow>
          <TableCell sx={labelCellSx}>Hit</TableCell>
          {showKind && <TableCell sx={cellSx}>Kind</TableCell>}
          <TableCell sx={cellSx}>Physical</TableCell>
          <TableCell sx={cellSx} align="right">
            Damage
          </TableCell>
          {hpDamageLabel && (
            <TableCell sx={cellSx} align="right">
              {hpDamageLabel}
            </TableCell>
          )}
          <TableCell sx={cellSx} align="right">
            Stance
          </TableCell>
          {showStaminaColumn && (
            <TableCell sx={cellSx} align="right">
              Stamina
            </TableCell>
          )}
          {statusTypesShown.map(([statusType, { label, icon }]) => (
            <TableCell key={statusType} sx={cellSx} align="right">
              <img src={icon} alt={label} title={label} width={16} height={16} />
            </TableCell>
          ))}
          {showHitTimes && (
            <TableCell
              sx={cellSx}
              align="right"
              title="When the hit lands (~: approximate, a projectile's, which depends on how far away the target is)"
            >
              Hit at
            </TableCell>
          )}
          {showEarliest && (
            <TableCell
              sx={cellSx}
              title="When the step can first be cancelled into another attack, and which (R1/R2: either right hand attack)"
            >
              Earliest attack
            </TableCell>
          )}
          {showRoll && (
            <TableCell sx={cellSx} align="right" title="When the step can be rolled out of">
              Roll
            </TableCell>
          )}
          {showBlock && (
            <TableCell sx={cellSx} align="right" title="When the step can be blocked out of">
              Block
            </TableCell>
          )}
          {showMove && (
            <TableCell sx={cellSx} align="right" title="When moving can end the step">
              Move
            </TableCell>
          )}
        </TableRow>
      </TableHead>
      <TableBody>
        {opening != null && (showHitTimes || showNextChain) && (
          <TableRow>
            <TableCell sx={cellSx} colSpan={99}>
              {loop ? "Loop starts" : "Step 1 starts (after the stance)"} at{" "}
              {formatSeconds(opening)}
            </TableCell>
          </TableRow>
        )}
        {rows.map(({ label, hit, hitAt, approximate, earliest, roll, earlyRoll, block, move }) => (
          <TableRow key={label}>
            <TableCell sx={labelCellSx}>{label}</TableCell>
            {showKind && <TableCell sx={cellSx}>{hit ? hit.kind ?? "Weapon" : "–"}</TableCell>}
            <TableCell sx={cellSx}>
              {hit?.physicalType ? physicalTypeLabels[hit.physicalType] : "–"}
            </TableCell>
            <TableCell sx={cellSx} align="right">
              {hit ? formatHit(hit) : "–"}
              {hit?.tick && hit.tickCount && hit.damage !== 0 ? ` (×${hit.tickCount})` : ""}
            </TableCell>
            {hpDamageLabel && (
              <TableCell sx={cellSx} align="right">
                {hit?.hpDamage ? formatValue(hit.hpDamage.damage) : "–"}
              </TableCell>
            )}
            <TableCell sx={cellSx} align="right">
              {hit ? formatStance(hit.stance) : "–"}
            </TableCell>
            {showStaminaColumn && (
              <TableCell sx={cellSx} align="right">
                {hit?.stamina != null
                  ? hit.moveStamina
                    ? `${formatStamina(hit.stamina)} (${formatStamina(
                        hit.stamina - hit.moveStamina.stamina,
                      )} + ${formatStamina(hit.moveStamina.stamina)} ${hit.moveStamina.action})`
                    : formatStamina(hit.stamina)
                  : ""}
              </TableCell>
            )}
            {statusTypesShown.map(([statusType]) => (
              <TableCell key={statusType} sx={cellSx} align="right">
                {hit?.status[statusType] ? formatStatus(hit, hit.status[statusType]!) : "–"}
              </TableCell>
            ))}
            {showHitTimes && (
              <TableCell sx={cellSx} align="right">
                {hitAt != null ? `${approximate ? "~" : ""}${formatSeconds(hitAt)}` : ""}
              </TableCell>
            )}
            {showEarliest && (
              <TableCell sx={cellSx}>
                {earliest?.time != null
                  ? `${formatSeconds(earliest.time)} (${earliest.attack})`
                  : ""}
              </TableCell>
            )}
            {showRoll && (
              <TableCell
                sx={cellSx}
                align="right"
                title={earlyRoll ? "Rolling here skips the step's later hits" : undefined}
              >
                {roll != null ? formatSeconds(roll) : ""}
              </TableCell>
            )}
            {showBlock && (
              <TableCell sx={cellSx} align="right">
                {block != null ? formatSeconds(block) : ""}
              </TableCell>
            )}
            {showMove && (
              <TableCell sx={cellSx} align="right">
                {move != null ? formatSeconds(move) : ""}
              </TableCell>
            )}
          </TableRow>
        ))}
        {showNextChain && (
          <TableRow>
            <TableCell sx={cellSx} colSpan={99}>
              {stepTimes?.[stepTimes.length - 1]?.cutShort
                ? `${stepTimes.length > 1 ? "Chain over" : "Over"} at ${formatSeconds(chainTime!)}`
                : repeatFrom
                ? `Back to step ${repeatFrom + 1} at ${formatSeconds(chainTime!)}`
                : loop
                ? `Next pass at ${formatSeconds(chainTime!)}`
                : `Same ${skill ? "skill" : "attack"} at ${formatSeconds(
                    recastTime ?? chainTime!,
                  )}`}
            </TableCell>
          </TableRow>
        )}
        {notes.map((note) => (
          <TableRow key={note}>
            <TableCell sx={cellSx} colSpan={99}>
              {note}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Status columns are narrow, so they're packed closer together than other columns */
export const statusCellSx = { px: 0.75 };
/** A status tooltip's table of the status at each Arcane */
const tooltipCellSx = { color: "inherit", px: 0.75, py: 0.25 };

export function formatScaling(scaling: number | undefined) {
  return scaling ? Math.round(scaling * 100).toString() : "–";
}

const scalingKindLabels: Record<NonNullable<ScalingSource["kind"]>, string> = {
  offhand: "off hand",
  flat: "flat attack",
  spellBuff: "buff, from the catalyst",
};

/** @returns e.g. "40: Physical, Fire · 25: Fire (flat attack)", highest first */
function formatMixedScaling(sources: readonly ScalingSource[]) {
  const byValue = new Map<number, string[]>();
  for (const { value, damageType, kind } of sources) {
    const rounded = Math.round(value * 100);
    const label = `${damageTypeLabels.get(damageType) ?? damageType}${
      kind ? ` (${scalingKindLabels[kind]})` : ""
    }`;
    const labels = byValue.get(rounded) ?? [];
    if (!labels.includes(label)) labels.push(label);
    byValue.set(rounded, labels);
  }
  return [...byValue]
    .sort(([a], [b]) => b - a)
    .map(([value, labels]) => `${value}: ${labels.join(", ")}`)
    .join(" · ");
}

// Match the row borders to the column group borders
const tableSx = {
  "& .MuiTableCell-root": { borderBottomColor: "divider" },
  // A group's first row has a slightly stronger line above it (the row before's bottom border,
  // which wins over the row's own top border in a collapsed table)
  "& tr:has(+ tr.group-start) > td": { borderBottomColor: alpha(colors.gold, 0.4) },
};

/**
 * Keeps a copy of a table's header stuck to the top of the page: copies the table's column widths
 * to the copy's columns, and scrolls each sideways along with the other.
 */
function useStickyHead() {
  const tableRef = useRef<HTMLTableElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const overlayTableRef = useRef<HTMLTableElement>(null);
  const overlayScrollRef = useRef<HTMLDivElement>(null);
  const colgroupRef = useRef<HTMLTableColElement>(null);
  const observerRef = useRef<ResizeObserver | null>(null);

  // Header cells change size whenever any column does, so watching them is enough. Runs after
  // every render, since columns come and go.
  useLayoutEffect(() => {
    const table = tableRef.current!;
    observerRef.current ??= new ResizeObserver(() => {
      // Read the table again, since a hot reload can swap it for a new one
      const head = tableRef.current?.tHead;
      if (!head) return;
      // Lays the header's cells out on a grid of columns, like the browser does, and takes each
      // column's width from a cell that spans just it. (Comparing cell edges instead adds columns
      // at zoom levels where neighbouring edges differ by a fraction of a pixel.)
      const widths: number[] = [];
      const filledUntilRow: number[] = []; // per column, the row a cell spanning down ends at
      [...head.rows].forEach((row, r) => {
        let column = 0;
        for (const cell of row.cells) {
          while ((filledUntilRow[column] ?? 0) > r) column++;
          if (cell.colSpan === 1) widths[column] = cell.getBoundingClientRect().width;
          for (let c = column; c < column + cell.colSpan; c++) {
            filledUntilRow[c] = r + cell.rowSpan;
          }
          column += cell.colSpan;
        }
      });
      const colgroup = colgroupRef.current!;
      colgroup.replaceChildren(
        ...Array.from(widths, (width) => {
          const col = document.createElement("col");
          col.style.width = `${width ?? 0}px`;
          return col;
        }),
      );
      overlayTableRef.current!.style.width = `${widths.reduce(
        (sum, width) => sum + (width ?? 0),
        0,
      )}px`;
      overlayScrollRef.current!.scrollLeft = scrollRef.current!.scrollLeft;
      // The table starts under the copy, its own header behind it
      scrollRef.current!.style.marginTop = `-${head.getBoundingClientRect().height}px`;
    });
    const observer = observerRef.current;
    observer.disconnect();
    observer.observe(table);
    for (const th of table.tHead!.querySelectorAll("th")) observer.observe(th);
  });
  useLayoutEffect(() => () => observerRef.current?.disconnect(), []);

  // Each box copies the other's sideways scroll. Setting one fires a scroll event on it a frame
  // later, by when a smooth (wheel) scroll of the other has moved on, so copying that event back
  // would drag the other back and restart its animation, slowing it down. Each box remembers the
  // position it was given and ignores the event that position causes.
  const syncedRef = useRef<{ table?: number; overlay?: number }>({});
  const onScroll = useCallback(() => {
    const left = scrollRef.current!.scrollLeft;
    const synced = syncedRef.current;
    if (synced.table !== undefined && Math.abs(left - synced.table) < 1) {
      synced.table = undefined;
      return;
    }
    synced.table = undefined;
    const overlay = overlayScrollRef.current!;
    if (Math.abs(overlay.scrollLeft - left) < 1) return;
    overlay.scrollLeft = left;
    synced.overlay = overlay.scrollLeft;
  }, []);
  // The copy can be scrolled sideways too (with a trackpad, or shift and the wheel)
  const onOverlayScroll = useCallback(() => {
    const left = overlayScrollRef.current!.scrollLeft;
    const synced = syncedRef.current;
    if (synced.overlay !== undefined && Math.abs(left - synced.overlay) < 1) {
      synced.overlay = undefined;
      return;
    }
    synced.overlay = undefined;
    const table = scrollRef.current!;
    if (Math.abs(table.scrollLeft - left) < 1) return;
    table.scrollLeft = left;
    synced.table = table.scrollLeft;
  }, []);
  return {
    tableRef,
    scrollRef,
    overlayTableRef,
    overlayScrollRef,
    colgroupRef,
    onScroll,
    onOverlayScroll,
  };
}

/** What a row is shown with: the table's columns and actions, the same for every row */
/** A final stat's change ("+12"), a slot the width of "+99" after the value, also left empty
 *  after the stat's header so the header lines up with the values */
const statChangeSlotSx = {
  display: "inline-block",
  width: "2.4em",
  textAlign: "left",
  fontSize: "0.75em",
  ml: "0.25em",
} as const;

interface RowTableOptions {
  chartDisabled: boolean;
  valueLabel: string;
  pointLabel: string;
  notApplicableLabel: string;
  showScaling: boolean;
  showRequirements: boolean;
  statusColumns: AttackPowerType[];
  showHits: boolean;
  showStance: boolean;
  showStamina: boolean;
  showDamagePerStamina: boolean;
  showStancePerStamina: boolean;
  stanceBreak?: number;
  showPotential: boolean;
  showNoRespec: boolean;
  showDps: boolean;
  /** The final stats' columns: the stats some row changes (see getStatColumns) */
  statAttributes: readonly Attribute[];
  /** The scaling and requirement columns: the stats some row has a value in (see getValueColumns) */
  scalingAttributes: readonly Attribute[];
  requirementAttributes: readonly Attribute[];
  /** The choice columns shown: affinity, upgrade level, and attack or skill */
  showAffinity: boolean;
  showUpgrade: boolean;
  showAttack: boolean;
  /** Show each row's final level (the rows differ in it) */
  showLevel: boolean;
  /** Show why each row stopped leveling (the rows differ in it) */
  showStoppedBy: boolean;
  pinActions: PinActions;
  onAssumeStats: ResultsTableProps["onAssumeStats"];
  onToggleChart: (chartKey: string, checked: boolean) => void;
  /** Opens or closes a row's leveling path (by its expand key) */
  onToggleExpand: (expandKey: string) => void;
  /** What the rows are grouped by: a group's rows after its first dim the grouped choice */
  groupBy: GroupBy;
}

/**
 * How many columns follow the Weapon column (the cell of a row that's not applicable spans them)
 */
function getColumnsAfterWeapon(options: RowTableOptions) {
  return (
    2 +
    +options.showAffinity +
    +options.showUpgrade +
    +options.showAttack +
    +options.showLevel +
    +options.showStoppedBy +
    options.statusColumns.length +
    +options.showHits +
    +options.showStance +
    +options.showStamina +
    +options.showDamagePerStamina +
    +options.showStancePerStamina +
    +(options.stanceBreak != null) +
    +options.showPotential +
    +options.showNoRespec +
    options.statAttributes.length +
    (options.showScaling ? options.scalingAttributes.length : 0) +
    (options.showRequirements ? options.requirementAttributes.length : 0)
  );
}

/** Every column: the chart checkbox, pin and Weapon columns, and the rest */
const getColumnCount = (options: RowTableOptions) => 3 + getColumnsAfterWeapon(options);

interface ResultRowProps extends RowAttack {
  result: BuildResult;
  /** The weapon's name, with its attack for a pinned row */
  name: string;
  /** The name split into its choices */
  parts?: RowParts;
  chartKey: string;
  /** Shown on the chart */
  charted: boolean;
  /** The chart has as many weapons as it can show */
  chartFull: boolean;
  /** A table row's live pin, if it's pinned too */
  pin?: Pin;
  /** A pinned row's pin and controls */
  pinned?: PinnedRow;
  /** The last pinned row, with a thicker border under it */
  lastPinned?: boolean;
  /** Its key for assuming its stats (see Props onAssumeStats), and for opening its leveling path */
  assumeKey: string;
  /** Its leveling path is open below it */
  expanded: boolean;
  /**
   * With rows grouped, its place in its group: the first row of the first group, the first row of
   * a later one (with a line above it), or one after the first (its grouped choice dimmed)
   */
  groupPlace?: "first" | "start" | "rest";
  /** Its final stats are the ones assumed for every other row */
  assumed: boolean;
  startAttributes: Attributes;
  /** The planned stats the row's result started from (the assumed stats, with stats assumed) */
  planStats: Stats;
  /**
   * With stats assumed, its optimized result and the planned stats that started from, whose final
   * stats its button assumes
   */
  assumeResult?: BuildResult;
  assumePlanStats?: Stats;
  options: RowTableOptions;
}

/** Values per second of a one-off attack, noted briefly in the hits' timings */
export const oneOffNote = "Per second without the time to repeat it";

/** A one-off attack's DPS, noted on the value (marked with an asterisk) */
const oneOffDpsNote =
  "This DPS isn't comparable to other attack types': it only counts the attack itself, not the time to run, block, or land a critical hit again";

/**
 * Each attribute column group gets a border on its left, and the last group also gets one on its
 * right. The final stats start with the button to plan them, which has the left border instead.
 */
function groupBorderSx(
  i: number,
  lastGroup: boolean,
  planCell = false,
  count: number = allAttributes.length,
) {
  if (i === 0) return planCell ? undefined : leftBorderSx;
  if (lastGroup && i === count - 1) {
    return { borderRight: 1, borderRightColor: "divider" };
  }
  return undefined;
}

/** The last attribute column group shown: final stats, scaling, or requirements */
function getLastGroup(showScaling: boolean, showRequirements: boolean) {
  return showRequirements ? "requirements" : showScaling ? "scaling" : "stats";
}

export const ChartCheckbox = memo(function ChartCheckbox({
  chartKey,
  weaponName,
  checked,
  full: chartFull,
  disabled,
  onToggle,
  sx,
}: {
  /** For a larger touch target */
  sx?: SxProps<Theme>;
  chartKey: string;
  weaponName: string;
  checked: boolean;
  full: boolean;
  disabled: boolean;
  onToggle: (chartKey: string, checked: boolean) => void;
}) {
  const full = !checked && chartFull;
  return (
    <LazyTooltip
      title={
        disabled
          ? "No chart in fast mode"
          : full
          ? `The chart shows up to ${maxSeries} weapons`
          : "Show on chart"
      }
    >
      {/* Wrapped so the tooltip still works when the checkbox is disabled */}
      <span>
        <Checkbox
          size="small"
          sx={sx}
          checked={checked && !disabled}
          disabled={full || disabled}
          inputProps={{ "aria-label": `Show ${weaponName} on chart` }}
          onChange={(evt) => onToggle(chartKey, evt.currentTarget.checked)}
        />
      </span>
    </LazyTooltip>
  );
});

/** A table row's pin button: pins it with the chosen attack, or unpins it if it's pinned */
export function RowPinCell({
  result,
  pin,
  pinActions,
  buttonSx = pinButtonSx,
}: {
  result: BuildResult;
  pin: Pin | undefined;
  pinActions: PinActions;
  buttonSx?: SxProps<Theme>;
}) {
  return pin ? (
    <LazyTooltip title="Unpin">
      <IconButton
        size="small"
        sx={buttonSx}
        aria-label={`Unpin ${result.weaponName}`}
        onClick={() => pinActions.unpin(pin.id)}
      >
        <PinIcon fontSize="small" />
      </IconButton>
    </LazyTooltip>
  ) : (
    <LazyTooltip title="Pin to the top, with this attack">
      <IconButton
        size="small"
        className="pin-hover"
        sx={buttonSx}
        aria-label={`Pin ${result.weaponName}`}
        onClick={() => pinActions.pin(result)}
      >
        <PinIcon outlined fontSize="small" />
      </IconButton>
    </LazyTooltip>
  );
}

/**
 * A pinned row's buttons: unpin, freeze or unfreeze, and restore a frozen one's settings if they
 * differ from the current ones
 */
export function PinnedCell({
  pinned: { pin, name, freezeBlocked, settingLines, restorable },
  pinActions,
  buttonSx = pinButtonSx,
  buttons = "all",
}: {
  pinned: PinnedRow;
  pinActions: PinActions;
  buttonSx?: SxProps<Theme>;
  /** Which buttons to show: all, only the unpin button, or only the freeze and restore buttons */
  buttons?: "all" | "unpin" | "freeze";
}) {
  return (
    <>
      {buttons !== "freeze" && (
        <LazyTooltip title="Unpin">
          <IconButton
            size="small"
            sx={buttonSx}
            aria-label={`Unpin ${name}`}
            onClick={() => pinActions.unpin(pin.id)}
          >
            <PinIcon fontSize="small" />
          </IconButton>
        </LazyTooltip>
      )}
      {buttons !== "unpin" && (
        <>
          <LazyTooltip
            title={
              settingLines
                ? frozenTooltip(settingLines)
                : freezeBlocked ?? "Freeze: keep these values when the settings change"
            }
          >
            <span>
              <IconButton
                size="small"
                className={pin.frozen ? undefined : "pin-hover"}
                sx={buttonSx}
                color={pin.frozen ? "info" : "default"}
                disabled={!pin.frozen && !!freezeBlocked}
                aria-label={`${pin.frozen ? "Unfreeze" : "Freeze"} ${name}`}
                aria-pressed={!!pin.frozen}
                onClick={() => pinActions.toggleFreeze(pin.id)}
              >
                <SnowflakeIcon fontSize="small" />
              </IconButton>
            </span>
          </LazyTooltip>
          {pin.frozen && restorable && (
            <LazyTooltip title="Restore the settings it was frozen with">
              <IconButton
                size="small"
                sx={buttonSx}
                aria-label={`Restore the settings ${name} was frozen with`}
                onClick={() => pinActions.restore(pin.id)}
              >
                <RestoreIcon fontSize="small" />
              </IconButton>
            </LazyTooltip>
          )}
        </>
      )}
    </>
  );
}

/**
 * Assumes a row's final stats for every other row, or stops assuming them on the row that's
 * assumed
 */
export function AssumeStatsButton({
  name,
  assumed,
  onAssume,
}: {
  name: string;
  assumed: boolean;
  onAssume: () => void;
}) {
  return (
    <LazyTooltip title={assumed ? "Stop assuming these stats" : "Assume these stats"}>
      <IconButton
        size="small"
        className={assumed ? undefined : "pin-hover"}
        sx={pinButtonSx}
        color={assumed ? "primary" : "default"}
        aria-label={`Assume ${name}'s final stats`}
        aria-pressed={assumed}
        onClick={onAssume}
      >
        <AssumeIcon fontSize="small" />
      </IconButton>
    </LazyTooltip>
  );
}

/** The row whose stats are assumed is highlighted */
const assumedRowSx: SxProps<Theme> = {
  opacity: 1,
  backgroundColor: (theme: Theme) => alpha(theme.palette.primary.main, 0.16),
};

/** Pinned rows are tinted (blue if frozen), with a thicker border under the last */
const pinnedRowSx = (pin: Pin, last: boolean): SxProps<Theme> => ({
  ...pinHoverSx,
  backgroundColor: (theme: Theme) =>
    pin.frozen ? alpha(theme.palette.info.main, 0.08) : theme.palette.action.hover,
  ...(last && { "& > td": { borderBottomWidth: 3 } }),
});
// A live pin is the same row, so it's dimmed in the table
const dimmedRowSx = { ...pinHoverSx, opacity: 0.55 };

/** A row's objective value, with its breakdown and notes in its details */
export function ResultValue({
  result,
  name,
  valueLabel,
  pointLabel,
  showDps,
  oneOffAttack,
}: {
  result: BuildResult;
  name: string;
  valueLabel: string;
  pointLabel: string;
  showDps: boolean;
  oneOffAttack: boolean;
}) {
  // Notes on the value, shown above its breakdown
  const valueNotes = [result.attackNote, result.buffNote, showDps && oneOffAttack && oneOffDpsNote]
    .filter((note): note is string => !!note)
    .map((note) => (note.endsWith(".") ? note : `${note}.`));
  return (
    <>
      {result.skillRequirementsUnmet ? (
        // A skill can't be used without the weapon's requirements
        "Skill requirements not met"
      ) : (
        <>
          {!result.exact && (
            <LazyTooltip title="This weapon scales with many stats, so a faster approximate search was used. The result may be slightly below optimal.">
              <span>≈</span>
            </LazyTooltip>
          )}
          <Details
            title={`${name}: ${valueLabel}`}
            content={
              (result.breakdown.length > 0 || valueNotes.length > 0 || !!result.activeBuffs) && (
                <>
                  {valueNotes.map((note) => (
                    <Box key={note} sx={{ maxWidth: 360, px: 1, mb: 1 }}>
                      {note}
                    </Box>
                  ))}
                  {result.hpDamage && (
                    <Box sx={{ maxWidth: 360, px: 1, mb: 1 }}>
                      Includes {formatValue(result.hpDamage.damage)}{" "}
                      {result.hpDamage.label.toLowerCase()} damage, a percentage of the enemy&apos;s
                      max HP, which stats don&apos;t change.
                    </Box>
                  )}
                  {result.uncountedHpDamage && (
                    <Box sx={{ maxWidth: 360, px: 1, mb: 1 }}>
                      {result.uncountedHpDamage.label} isn&apos;t counted: it does{" "}
                      {result.uncountedHpDamage.rate * 100}% of the enemy&apos;s max HP
                      {result.uncountedHpDamage.flat
                        ? ` plus ${result.uncountedHpDamage.flat}`
                        : ""}{" "}
                      {result.uncountedHpDamage.ticks} times after each hit. Enter the enemy&apos;s
                      HP in the enemy defenses, or pick an enemy, to include it.
                    </Box>
                  )}
                  {result.breakdown.length > 0 && (
                    <BreakdownTable rows={result.breakdown} pointLabel={pointLabel} />
                  )}
                  {result.activeBuffs && (
                    <Box sx={{ maxWidth: 360, px: 1, mt: 1 }}>
                      Buffs: {result.activeBuffs.join("; ")}
                    </Box>
                  )}
                  {result.menuAttackPower && (
                    <Box sx={{ maxWidth: 360, px: 1, mt: 1 }}>
                      This is the attack power the game&apos;s menu shows, which uses the
                      catalyst&apos;s own scaling, but its melee attacks scale like regular weapons
                      (Strength and Dexterity), so it&apos;s misleading. Choose the R1 chain attack
                      to see its actual melee damage.
                    </Box>
                  )}
                </>
              )
            }
          >
            {showDps
              ? result.attackDps != null
                ? formatValue(result.attackDps)
                : "–"
              : formatValue(result.finalValue)}
            {/* Marks a value with notes, which are in its details (the value is
              easier to tap than a lone asterisk) */}
            {(valueNotes.length > 0 || result.uncountedHpDamage) && "*"}
          </Details>
        </>
      )}
    </>
  );
}

/**
 * A row of the table: a weapon's, or a pinned row's with its own attack. Memoized, so a row whose
 * props are the same (e.g. when the table is only sorted again) doesn't render again.
 */
const ResultRow = memo(function ResultRow({
  result,
  name,
  parts,
  chartKey,
  charted,
  chartFull,
  pin,
  pinned,
  lastPinned = false,
  assumeKey,
  assumed,
  expanded,
  groupPlace,
  skill,
  oneOffAttack,
  hitsNote,
  tooltipTimings,
  startAttributes,
  planStats,
  assumeResult,
  assumePlanStats,
  options,
}: ResultRowProps) {
  countRender("ResultRow");
  const {
    valueLabel,
    pointLabel,
    notApplicableLabel,
    showScaling,
    showRequirements,
    statusColumns,
    showHits,
    showStance,
    showStamina,
    showDamagePerStamina,
    showStancePerStamina,
    stanceBreak,
    showPotential,
    showNoRespec,
    showDps,
    statAttributes,
    scalingAttributes,
    requirementAttributes,
    showAffinity,
    showUpgrade,
    showAttack,
    showLevel,
    showStoppedBy,
    groupBy,
  } = options;
  // A group's rows after its first dim its choice, which the first row shows
  const groupedSx = (column: GroupBy) =>
    groupPlace === "rest" && groupBy === column ? { color: "text.secondary" } : undefined;
  // A frozen pin's enemy is the one it was frozen with (pins frozen before stance was a setting
  // don't have it)
  const frozen = pinned?.pin.frozen;
  const enemyStance = frozen ? frozen.settings.enemyStance ?? 0 : stanceBreak;
  const lastGroup = getLastGroup(showScaling, showRequirements);
  const baseRowSx = pinned
    ? pinnedRowSx(pinned.pin, lastPinned)
    : pin && !pin.frozen
    ? dimmedRowSx
    : pinHoverSx;
  const rowSx = assumed ? [baseRowSx, assumedRowSx].flat() : baseRowSx;
  return (
    <TableRow sx={rowSx} className={groupPlace === "start" ? "group-start" : undefined}>
      <TableCell padding="checkbox">
        {result.applicable && (
          <ChartCheckbox
            chartKey={chartKey}
            weaponName={name}
            checked={charted}
            full={chartFull}
            disabled={options.chartDisabled}
            onToggle={options.onToggleChart}
          />
        )}
      </TableCell>
      <TableCell padding="none" sx={{ whiteSpace: "nowrap" }}>
        {pinned ? (
          <PinnedCell pinned={pinned} pinActions={options.pinActions} />
        ) : (
          <RowPinCell result={result} pin={pin} pinActions={options.pinActions} />
        )}
      </TableCell>
      <TableCell sx={{ whiteSpace: "nowrap", pl: 0.5, ...groupedSx("weapon") }}>
        {result.applicable && (
          <IconButton
            size="small"
            sx={expandButtonSx}
            aria-expanded={expanded}
            aria-controls={expanded ? levelingDetailId(assumeKey) : undefined}
            aria-label={`${expanded ? "Hide" : "Show"} the leveling path for ${name}`}
            onClick={() => options.onToggleExpand(assumeKey)}
          >
            <ChevronIcon
              fontSize="small"
              sx={{
                transform: expanded ? "rotate(90deg)" : undefined,
                transition: "transform 120ms",
              }}
            />
          </IconButton>
        )}
        {result.url ? (
          <Link href={result.url} target="_blank" rel="noopener noreferrer" color="inherit">
            {result.applicable && parts ? parts.weapon : <RowName name={name} />}
          </Link>
        ) : result.applicable && parts ? (
          parts.weapon
        ) : (
          <RowName name={name} />
        )}
      </TableCell>
      {result.applicable && parts && (
        <>
          {showAffinity && (
            <TableCell sx={{ whiteSpace: "nowrap", ...groupedSx("affinity") }}>
              {parts.affinity}
            </TableCell>
          )}
          {showUpgrade && <TableCell sx={{ whiteSpace: "nowrap" }}>{parts.upgrade}</TableCell>}
          {showAttack && (
            <TableCell sx={{ whiteSpace: "nowrap", ...groupedSx("attack") }}>
              {parts.attack}
            </TableCell>
          )}
        </>
      )}
      {result.applicable ? (
        <>
          <TableCell
            align="right"
            sx={result.ineffectiveAttributes.length > 0 ? { color: "error.main" } : undefined}
          >
            <ResultValue
              result={result}
              name={name}
              valueLabel={valueLabel}
              pointLabel={pointLabel}
              showDps={showDps}
              oneOffAttack={oneOffAttack}
            />
          </TableCell>
          {showNoRespec && (
            <TableCell align="right">
              {result.pathFinalValue == null ? (
                "–"
              ) : (
                <>
                  {formatValue(result.pathFinalValue)}
                  {(() => {
                    const gap = formatNoRespecGap(result.pathFinalValue, result.finalValue);
                    return (
                      gap && (
                        <LazyTooltip title="Damage lost at this level by never respeccing.">
                          <Typography component="span" variant="body2" color="text.secondary">
                            {" "}
                            {gap}
                          </Typography>
                        </LazyTooltip>
                      )
                    );
                  })()}
                </>
              )}
            </TableCell>
          )}
          {showDamagePerStamina && (
            <TableCell align="right">
              {perStaminaCell(getDamagePerStamina(result, showDps), formatDamagePerStamina)}
            </TableCell>
          )}
          {showPotential && (
            <TableCell align="right">
              {result.potential != null ? formatPercent(result.potential) : ""}
            </TableCell>
          )}
          {showHits && (
            <TableCell>
              {result.attackStepsText != null && (
                <AttackHits
                  result={result}
                  text={result.attackStepsText}
                  stepTimes={result.attackStepTimes}
                  repeatFrom={result.attackRepeatFrom}
                  timings={tooltipTimings}
                  skill={skill}
                  title={`${name}: hits`}
                  notes={[hitsNote, showDps && oneOffAttack && oneOffNote].filter(
                    (note): note is string => !!note,
                  )}
                />
              )}
            </TableCell>
          )}
          {showStance && (
            <TableCell align="right">
              {showDps
                ? result.attackStancePerSecond != null
                  ? formatStance(result.attackStancePerSecond)
                  : ""
                : result.attackStance != null
                ? formatStance(result.attackStance)
                : ""}
            </TableCell>
          )}
          {showStancePerStamina && (
            <TableCell align="right">
              {perStaminaCell(getStancePerStamina(result, showDps), formatStancePerStamina)}
            </TableCell>
          )}
          {stanceBreak != null && (
            <TableCell align="right">
              {formatAttacksToBreak(getAttacksToBreak(enemyStance ?? 0, result.attackStance))}
            </TableCell>
          )}
          {showStamina && (
            <TableCell align="right">
              {showDps
                ? result.attackStaminaPerSecond != null
                  ? formatStamina(result.attackStaminaPerSecond)
                  : ""
                : result.attackStamina != null
                ? formatStamina(result.attackStamina)
                : ""}
            </TableCell>
          )}
          {statusColumns.map((statusType) => {
            const buildup = getResultStatus(result, showDps)[statusType];
            const byArcane = result.statusByArcane;
            const atArcane = (showDps ? byArcane?.perSecond : byArcane?.buildup)?.[statusType];
            return (
              <TableCell key={statusType} align="right" sx={statusCellSx}>
                {buildup && atArcane ? (
                  <LazyTooltip
                    title={
                      <>
                        {statusTypes.get(statusType)!.label}
                        {showDps ? " per second" : ""} by Arcane (linear between)
                        <Table size="small">
                          <TableHead>
                            <TableRow>
                              <TableCell sx={tooltipCellSx}>Arcane</TableCell>
                              {byArcane!.arcane.map((arc) => (
                                <TableCell key={arc} sx={tooltipCellSx} align="right">
                                  {arc}
                                </TableCell>
                              ))}
                            </TableRow>
                          </TableHead>
                          <TableBody>
                            <TableRow>
                              <TableCell sx={tooltipCellSx}>
                                {statusTypes.get(statusType)!.label}
                              </TableCell>
                              {atArcane.map((value, i) => (
                                <TableCell key={i} sx={tooltipCellSx} align="right">
                                  {formatValue(value)}
                                </TableCell>
                              ))}
                            </TableRow>
                          </TableBody>
                        </Table>
                      </>
                    }
                  >
                    <Box component="span" sx={tooltipCueSx}>
                      {formatValue(buildup)}
                    </Box>
                  </LazyTooltip>
                ) : buildup ? (
                  formatValue(buildup)
                ) : (
                  "–"
                )}
              </TableCell>
            );
          })}
          {showLevel && (
            <TableCell align="right">
              <LazyTooltip title={`${result.runes.toLocaleString()} runes`}>
                <Box component="span" sx={tooltipCueSx}>
                  {result.finalLevel} (+{result.levels})
                </Box>
              </LazyTooltip>
            </TableCell>
          )}
          <TableCell padding="none" sx={leftBorderSx}>
            <AssumeStatsButton
              name={name}
              assumed={assumed}
              onAssume={() =>
                options.onAssumeStats(assumeKey, {
                  ...(assumePlanStats ?? planStats),
                  ...(assumeResult ?? result).attributes,
                })
              }
            />
          </TableCell>
          {statAttributes.map((attribute, i) => {
            const leveled = result.attributes[attribute];
            const effective = result.effectiveAttributes[attribute];
            const added = leveled - startAttributes[attribute];
            const ineffective = result.ineffectiveAttributes.includes(attribute);
            const details = [
              ineffective &&
                `Requires ${result.requirements[attribute]} ${getStatLabel(attribute)}`,
              effective !== leveled &&
                `Counts as ${effective} (bonus stats${
                  attribute === "str" ? " and two handing" : ""
                } included)`,
            ].filter(Boolean);
            const value = (
              <Box
                component="span"
                color={ineffective ? "error.main" : added !== 0 ? "text.primary" : "text.secondary"}
                // Mark values that count as something else, e.g. two handed Strength
                sx={
                  effective !== leveled
                    ? {
                        cursor: "help",
                        "tr:hover > td &, &:focus-visible, tr:focus-within > td &":
                          tooltipCueUnderline,
                      }
                    : undefined
                }
              >
                {leveled}
              </Box>
            );
            return (
              <TableCell
                key={attribute}
                align="right"
                sx={{
                  ...groupBorderSx(i, lastGroup === "stats", true, statAttributes.length),
                  whiteSpace: "nowrap",
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {details.length > 0 ? (
                  <LazyTooltip title={details.join(" · ")}>{value}</LazyTooltip>
                ) : (
                  value
                )}
                {/* A slot the width of "+99", always there, so values line up across rows */}
                <Box component="span" color="primary.main" sx={statChangeSlotSx}>
                  {added === 0 ? "" : added > 0 ? `+${added}` : `\u2212${-added}`}
                </Box>
              </TableCell>
            );
          })}
          {showScaling &&
            scalingAttributes.map((attribute, i) => (
              <TableCell
                key={`${attribute}-scaling`}
                align="right"
                sx={groupBorderSx(i, lastGroup === "scaling", false, scalingAttributes.length)}
              >
                {result.mixedScaling?.[attribute] ? (
                  <LazyTooltip title={formatMixedScaling(result.mixedScaling[attribute]!)}>
                    <Box component="span" sx={tooltipCueSx}>
                      {formatScaling(result.scaling[attribute])}
                    </Box>
                  </LazyTooltip>
                ) : (
                  formatScaling(result.scaling[attribute])
                )}
              </TableCell>
            ))}
          {showRequirements &&
            requirementAttributes.map((attribute, i) => (
              <TableCell
                key={`${attribute}-requirement`}
                align="right"
                sx={groupBorderSx(
                  i,
                  lastGroup === "requirements",
                  false,
                  requirementAttributes.length,
                )}
              >
                {result.requirements[attribute] ?? "–"}
              </TableCell>
            ))}
          {showStoppedBy && <TableCell>{limitReasonLabels[result.reason]}</TableCell>}
        </>
      ) : (
        <TableCell colSpan={getColumnsAfterWeapon(options)}>
          <Typography variant="body2" color="text.secondary">
            {result.unavailableReason ?? notApplicableLabel}
          </Typography>
        </TableCell>
      )}
    </TableRow>
  );
});

/**
 * A group's button under its rows, to show the rest of them or fewer again. Memoized, so opening
 * one group doesn't render the others' again.
 */
const GroupMoreRow = memo(function GroupMoreRow({
  groupKey,
  label,
  hidden,
  open,
  colSpan,
  onToggle,
}: {
  /** The group's key in the open groups */
  groupKey: string;
  /** The group's value, e.g. "Uchigatana" */
  label: string;
  /** How many of its rows a closed group doesn't show */
  hidden: number;
  open: boolean;
  colSpan: number;
  onToggle: (groupKey: string) => void;
}) {
  return (
    <TableRow>
      <TableCell colSpan={colSpan} sx={{ py: 0.25 }}>
        <Box sx={{ position: "sticky", left: 16, display: "inline-block" }}>
          <Button
            size="small"
            color="inherit"
            aria-expanded={open}
            onClick={() => onToggle(groupKey)}
            sx={{ color: "text.secondary", textTransform: "none", py: 0 }}
          >
            {open ? `Show fewer ${label}` : `Show ${hidden} more ${label}`}
          </Button>
        </Box>
      </TableCell>
    </TableRow>
  );
});

/** Under the rows when only the first ones are shown: how many, and buttons for more */
export function RowLimitBar({
  shownRowCount,
  rowCount,
  rowLimit,
  onShow,
  showAll,
  buttonSx,
}: {
  /** For larger touch targets */
  buttonSx?: SxProps<Theme>;
  shownRowCount: number;
  rowCount: number;
  rowLimit: number;
  onShow: (limit: number) => void;
  showAll: () => void;
}) {
  if (shownRowCount >= rowCount) return null;
  return (
    <Box
      sx={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 1,
        px: 2,
        py: 1,
        borderTop: 1,
        borderColor: "divider",
      }}
    >
      <Typography variant="body2" color="text.secondary" sx={{ mr: "auto" }}>
        Showing the first {shownRowCount.toLocaleString()} of {rowCount.toLocaleString()} rows
      </Typography>
      <Button size="small" sx={buttonSx} onClick={() => onShow(rowLimit + rowLimitStep)}>
        Show {Math.min(rowLimitStep, rowCount - rowLimit).toLocaleString()} more
      </Button>
      <Tooltip describeChild title="Many rows can make the page slow or run out of memory">
        <Button size="small" color="inherit" sx={buttonSx} onClick={() => showAll()}>
          Show all
        </Button>
      </Tooltip>
    </Box>
  );
}

/**
 * Compares the optimized build for each selected weapon
 */
function ResultsTable({
  results: sorted,
  pinnedRows,
  rowPins,
  pinActions,
  chartWeapons,
  chartDisabled = false,
  startAttributes,
  planStats,
  assumedKey,
  assumeSources,
  assumePlanStats,
  valueLabel,
  pointLabel,
  notApplicableLabel,
  showScaling: scalingOn,
  showRequirements: requirementsOn,
  statusTypes: statusOn,
  showHits: hitsOn,
  showStance: stanceOn,
  showStamina: staminaOn,
  showDamagePerStamina: damagePerStaminaOn,
  showStancePerStamina: stancePerStaminaOn,
  stanceBreak: stanceBreakOn,
  showPotential: potentialOn,
  showNoRespec: noRespecOn,
  showDps,
  oneOffAttack,
  rowAttacks,
  rowParts,
  choiceColumns,
  sortBy,
  reverse,
  groupBy,
  tableTab,
  onAssumeStats,
  onChange,
  viewState,
}: ResultsTableProps) {
  countRender("ResultsTable");
  // Scaling and requirement columns only for stats some row has a value in (a group with none is
  // off), like the final stats counting every result, so "Show more" never brings a column back
  const { scalingAttributes, requirementAttributes } = useMemo(() => {
    const results = [...pinnedRows.map((row) => row.result), ...sorted];
    return {
      scalingAttributes: getValueColumns(results, (result) => result.scaling),
      requirementAttributes: getValueColumns(results, (result) => result.requirements),
    };
  }, [pinnedRows, sorted]);
  const hasScaling = scalingOn && scalingAttributes.length > 0;
  const hasRequirements = requirementsOn && requirementAttributes.length > 0;
  // The optional columns the settings turn on, of which the tab picked shows its own
  const tabColumns = useMemo(
    () =>
      getTabColumns(
        {
          showHits: hitsOn,
          showNoRespec: noRespecOn,
          showPotential: potentialOn,
          showStance: stanceOn,
          showStancePerStamina: stancePerStaminaOn,
          showStanceBreak: stanceBreakOn != null,
          showStamina: staminaOn,
          showDamagePerStamina: damagePerStaminaOn,
          statusColumns: statusOn,
          showScaling: hasScaling,
          showRequirements: hasRequirements,
        },
        tableTab,
        sortBy,
      ),
    [
      hitsOn,
      noRespecOn,
      potentialOn,
      stanceOn,
      stancePerStaminaOn,
      stanceBreakOn,
      staminaOn,
      damagePerStaminaOn,
      statusOn,
      hasScaling,
      hasRequirements,
      tableTab,
      sortBy,
    ],
  );
  const {
    showHits,
    showNoRespec,
    showPotential,
    showStance,
    showStancePerStamina,
    showStamina,
    showDamagePerStamina,
    showScaling,
    showRequirements,
  } = tabColumns.shown;
  const statusColumns = tabColumns.shown.statusColumns as AttackPowerType[];
  const stanceBreak = tabColumns.shown.showStanceBreak ? stanceBreakOn : undefined;
  const stickyHead = useStickyHead();
  const { lines, rowCount, shownRowCount, rowLimit, showRows, onToggleGroup } = viewState.rows;
  // Level and the reason for stopping only get columns when rows differ in them (otherwise the
  // page above the table can say it once). All results count, not just the first rowLimit shown,
  // so "Show more" never brings a column back, and the page above the table can make the same check
  const showAffinity = choiceColumns.affinity;
  const showUpgrade = choiceColumns.upgrade;
  const showAttack = choiceColumns.attack;
  const { showLevel, showStoppedBy } = useMemo(() => {
    const shared = sharedOutcome([...pinnedRows.map((row) => row.result), ...sorted]);
    return { showLevel: shared.finalLevel == null, showStoppedBy: shared.reason == null };
  }, [pinnedRows, sorted]);
  const statAttributes = useMemo(
    () => getStatColumns(pinnedRows, sorted, startAttributes),
    [pinnedRows, sorted, startAttributes],
  );
  /**
   * @param compact for narrow columns: the arrow sits in the cell's left padding instead of
   * widening the column
   */
  const sortLabel = (
    column: SortBy,
    label: ReactNode,
    defaultDirection: "asc" | "desc",
    compact = false,
  ) => {
    const flip = (direction: "asc" | "desc") => (direction === "asc" ? "desc" : "asc");
    return (
      <TableSortLabel
        sx={
          compact
            ? {
                position: "relative",
                "& .MuiTableSortLabel-icon": { position: "absolute", left: -18, mx: 0 },
              }
            : undefined
        }
        active={sortBy === column}
        direction={sortBy === column && reverse ? flip(defaultDirection) : defaultDirection}
        onClick={() =>
          onChange(sortBy === column ? { reverse: !reverse } : { sortBy: column, reverse: false })
        }
      >
        {label}
      </TableSortLabel>
    );
  };

  const { onToggleChart, chartFull } = useChartToggle(chartWeapons, onChange);
  // Rows whose leveling path is open, by their assume key (not saved)
  const [expandedKeys, onToggleExpand] = viewState.expanded;
  // The same for every row, so a row only renders again when its own props change
  const rowOptions = useMemo<RowTableOptions>(
    () => ({
      chartDisabled,
      valueLabel,
      pointLabel,
      notApplicableLabel,
      showScaling,
      showRequirements,
      statusColumns,
      showHits,
      showStance,
      showStamina,
      showDamagePerStamina,
      showStancePerStamina,
      stanceBreak,
      showPotential,
      showNoRespec,
      showDps,
      statAttributes,
      scalingAttributes,
      requirementAttributes,
      showAffinity,
      showUpgrade,
      showAttack,
      showLevel,
      showStoppedBy,
      pinActions,
      onAssumeStats,
      onToggleChart,
      onToggleExpand,
      groupBy,
    }),
    [
      chartDisabled,
      valueLabel,
      pointLabel,
      notApplicableLabel,
      showScaling,
      showRequirements,
      statusColumns,
      showHits,
      showStance,
      showStamina,
      showDamagePerStamina,
      showStancePerStamina,
      stanceBreak,
      showPotential,
      showNoRespec,
      showDps,
      statAttributes,
      scalingAttributes,
      requirementAttributes,
      showAffinity,
      showUpgrade,
      showAttack,
      showLevel,
      showStoppedBy,
      pinActions,
      onAssumeStats,
      onToggleChart,
      onToggleExpand,
      groupBy,
    ],
  );
  const columnCount = getColumnCount(rowOptions);
  /** @param frozen a frozen pin's settings, which its result was worked out with */
  const levelingDetail = (
    result: BuildResult,
    key: string,
    start: Attributes,
    frozen?: FrozenPin,
  ) =>
    expandedKeys.has(key) &&
    result.applicable && (
      <LevelingDetail
        key={`${key}-path`}
        id={levelingDetailId(key)}
        result={result}
        colSpan={columnCount}
        startAttributes={start}
        showDps={showDps}
        fastMode={frozen ? !!frozen.settings.fastMode : chartDisabled}
        valueLabel={headerLabel}
      />
    );

  // Columns for each attribute, grouped: final stats, then scaling and requirements if shown
  const groups = [
    ["stats", "Final stats"],
    ...(showScaling ? [["scaling", "Scaling"]] : []),
    ...(showRequirements ? [["requirements", "Requirements"]] : []),
  ] as const;
  const lastGroup = groups[groups.length - 1][0];
  const headerRows = groups.length > 1 ? 2 : 1;

  // Scaling (highest first) and requirement (lowest first) columns can be sorted by
  const attributeHeaders = (group: typeof groups[number][0], lastGroup = false) => {
    const attributes =
      group === "stats"
        ? statAttributes
        : group === "scaling"
        ? scalingAttributes
        : requirementAttributes;
    return [
      group === "stats" && <TableCell key="stats-plan" padding="none" sx={leftBorderSx} />,
      ...attributes.map((attribute, i) => {
        const label = getStatLabel(attribute).slice(0, 3);
        return (
          <TableCell
            key={`${group}-${attribute}`}
            align="right"
            title={getStatLabel(attribute)}
            sx={{
              ...groupBorderSx(i, lastGroup, group === "stats", attributes.length),
              whiteSpace: "nowrap",
            }}
          >
            {group === "scaling"
              ? sortLabel(`scaling:${attribute}`, label, "desc", true)
              : group === "requirements"
              ? sortLabel(`requirement:${attribute}`, label, "asc", true)
              : label}
            {/* The cells' change slot, empty, so the label sits over the value */}
            {group === "stats" && <Box component="span" sx={statChangeSlotSx} />}
          </TableCell>
        );
      }),
    ];
  };

  // Values per second: a one-off attack's don't count the time to set it up again, noted briefly in
  // the hits' timings (and at length in the timing settings)
  const perSecondOver = oneOffAttack
    ? " over the attack itself, until anything can follow it, not counting the time to repeat it"
    : ", repeating the attack as fast as the game allows";
  // The column header leaves out the attack, e.g. "Total damage" rather than "Total damage (R1)"
  const headerLabel = valueLabel.replace(/ \(.*/, "");

  const head = (
    <TableHead>
      <TableRow>
        <TableCell rowSpan={headerRows} padding="checkbox" align="center">
          <Tooltip title="Show on chart">
            <Box component="span" sx={{ display: "inline-flex", verticalAlign: "middle" }}>
              <ChartIcon fontSize="small" color="action" />
            </Box>
          </Tooltip>
        </TableCell>
        <TableCell rowSpan={headerRows} padding="none">
          {pinnedRows.length > 0 ? (
            <Tooltip title="Unpin all">
              <IconButton
                size="small"
                sx={pinButtonSx}
                aria-label="Unpin all"
                onClick={pinActions.unpinAll}
              >
                <PinIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          ) : (
            <Tooltip title="Pin rows to keep them at the top">
              <Box
                component="span"
                sx={{ display: "inline-flex", verticalAlign: "middle", mx: 0.5 }}
              >
                <PinIcon outlined fontSize="small" color="action" />
              </Box>
            </Tooltip>
          )}
        </TableCell>
        <TableCell rowSpan={headerRows}>{sortLabel("name", "Weapon", "asc")}</TableCell>
        {showAffinity && <TableCell rowSpan={headerRows}>Affinity</TableCell>}
        {showUpgrade && <TableCell rowSpan={headerRows}>Upgrade</TableCell>}
        {showAttack && <TableCell rowSpan={headerRows}>Attack</TableCell>}
        <TableCell rowSpan={headerRows} align="right">
          {showDps ? (
            <Tooltip
              title={
                oneOffAttack
                  ? `Damage per second${perSecondOver}, from its animations`
                  : `Damage per second${perSecondOver} (a chain starts again after its last step), from its animations`
              }
            >
              {sortLabel("total", "DPS", "desc")}
            </Tooltip>
          ) : (
            sortLabel("total", headerLabel, "desc")
          )}
        </TableCell>
        {showNoRespec && (
          <TableCell rowSpan={headerRows} align="right">
            <Tooltip title="The value at the end of the path that never lowers a stat (no respec), and what it loses against the best stats at that level">
              <span>No respec</span>
            </Tooltip>
          </TableCell>
        )}
        {showDamagePerStamina && (
          <TableCell rowSpan={headerRows} align="right">
            <Tooltip
              title={
                showDps
                  ? "DPS per point of stamina the attack costs (rewards attacks that are both fast and cheap)"
                  : `Damage per point of stamina, each weighted across a chain the same way`
              }
            >
              {sortLabel(
                "damagePerStamina",
                showDps ? "Damage/stamina/s" : "Damage/stamina",
                "desc",
              )}
            </Tooltip>
          </TableCell>
        )}
        {showPotential && (
          <TableCell rowSpan={headerRows} align="right">
            <Tooltip title="How much of the weapon's potential the stats reach: 0% with each damage stat at the higher of the weapon's requirement and the class's base, 100% with 99 in each">
              {sortLabel("potential", "Potential", "desc")}
            </Tooltip>
          </TableCell>
        )}
        {showHits && (
          <TableCell rowSpan={headerRows}>
            <Tooltip title="Sort by when the attack repeats (or its chain ends), soonest first">
              {sortLabel("repeatTime", "Hits", "asc")}
            </Tooltip>
          </TableCell>
        )}
        {showStance && (
          <TableCell rowSpan={headerRows} align="right">
            <Tooltip
              title={
                showDps
                  ? `Stance damage (often called poise damage) per second${perSecondOver}`
                  : "Stance damage (often called poise damage), weighted across a chain the same way as damage"
              }
            >
              {sortLabel("stance", showDps ? "Stance/s" : "Stance", "desc")}
            </Tooltip>
          </TableCell>
        )}
        {showStancePerStamina && (
          <TableCell rowSpan={headerRows} align="right">
            <Tooltip
              title={
                showDps
                  ? "Stance damage per second per point of stamina the attack costs (rewards attacks that are both fast and cheap)"
                  : "Stance damage per point of stamina, each weighted across a chain the same way"
              }
            >
              {sortLabel(
                "stancePerStamina",
                showDps ? "Stance/stamina/s" : "Stance/stamina",
                "desc",
              )}
            </Tooltip>
          </TableCell>
        )}
        {stanceBreak != null && (
          <TableCell rowSpan={headerRows} align="right">
            <Tooltip
              title={
                stanceBreak > 0
                  ? `How many of the attack break the enemy's ${stanceBreak} stance, counting the one it breaks during (a chain's steps weighted the same way as damage; not counting stance recovering between attacks)`
                  : "How many of the attack break the enemy's stance: pick an enemy, or enter its stance, in Enemy"
              }
            >
              <span>To break</span>
            </Tooltip>
          </TableCell>
        )}
        {showStamina && (
          <TableCell rowSpan={headerRows} align="right">
            <Tooltip
              title={
                showDps
                  ? `Stamina spent per second${perSecondOver} (not counting stamina recovery)`
                  : "Stamina cost, weighted across a chain the same way as damage"
              }
            >
              {sortLabel("stamina", showDps ? "Stamina/s" : "Stamina", "asc")}
            </Tooltip>
          </TableCell>
        )}
        {statusColumns.map((statusType) => {
          const { label, icon } = statusTypes.get(statusType)!;
          return (
            <TableCell key={statusType} rowSpan={headerRows} align="right" sx={statusCellSx}>
              {sortLabel(
                statusSortBy(statusType),
                // One element, since right-aligned sort labels reverse their children
                <Box component="span" display="inline-flex" alignItems="center">
                  <img
                    src={icon}
                    alt={showDps ? `${label} per second` : label}
                    title={
                      showDps ? `${label} buildup per second${perSecondOver}` : `${label} buildup`
                    }
                    width={20}
                    height={20}
                  />
                  {showDps && "/s"}
                </Box>,
                "desc",
              )}
            </TableCell>
          );
        })}
        {showLevel && (
          <TableCell rowSpan={headerRows} align="right">
            {sortLabel("level", "Level", "asc")}
          </TableCell>
        )}
        {headerRows > 1
          ? groups.map(([group, label]) => (
              <TableCell
                key={group}
                colSpan={
                  group === "stats"
                    ? statAttributes.length + 1
                    : group === "scaling"
                    ? scalingAttributes.length
                    : requirementAttributes.length
                }
                align="center"
                sx={group === lastGroup ? bothBordersSx : leftBorderSx}
              >
                {label}
              </TableCell>
            ))
          : attributeHeaders("stats", true)}
        {showStoppedBy && <TableCell rowSpan={headerRows}>Stopped by</TableCell>}
      </TableRow>
      {headerRows > 1 && (
        <TableRow>{groups.map(([group]) => attributeHeaders(group, group === lastGroup))}</TableRow>
      )}
    </TableHead>
  );

  return (
    <Paper>
      {tabColumns.tabs.length > 0 && (
        <Tabs
          value={tabColumns.tab}
          onChange={(_, tab: TableTab) => onChange({ tableTab: tab })}
          aria-label="Columns shown"
          sx={{
            px: 1,
            minHeight: 40,
            borderBottom: 1,
            borderColor: "divider",
            "& .MuiTab-root": { minHeight: 40, py: 1, textTransform: "none" },
          }}
        >
          {tableTabs
            .filter(({ id }) => tabColumns.tabs.includes(id))
            .map(({ id, label }) => (
              <Tab key={id} value={id} label={label} />
            ))}
        </Tabs>
      )}
      {/* The header sticks to the top of the page. It can't stick inside the table, since the
          box that scrolls the table sideways would also have to scroll it down, so a copy of it
          sits over the table's own (hidden) header, with the same column widths, and scrolls
          sideways along with the table. The table is pulled up under it by its height. (Not a
          box of no height that the copy overflows: Safari then leaves parts of it unpainted.) */}
      <Box sx={{ position: "sticky", top: 0, zIndex: 3 }}>
        <Box
          ref={stickyHead.overlayScrollRef}
          onScroll={stickyHead.onOverlayScroll}
          sx={(theme) => ({
            overflowX: "auto",
            scrollbarWidth: "none",
            "&::-webkit-scrollbar": { display: "none" },
            backgroundColor: "background.paper",
            borderRadius: `${theme.shape.borderRadius}px ${theme.shape.borderRadius}px 0 0`,
          })}
        >
          <Table
            ref={stickyHead.overlayTableRef}
            size="small"
            sx={{ ...tableSx, tableLayout: "fixed" }}
          >
            <colgroup ref={stickyHead.colgroupRef} />
            {head}
          </Table>
        </Box>
      </Box>
      {/* A container, so an open row's leveling path can fit the width that's in view */}
      <TableContainer
        ref={stickyHead.scrollRef}
        onScroll={stickyHead.onScroll}
        sx={{ containerType: "inline-size" }}
      >
        <Table
          ref={stickyHead.tableRef}
          size="small"
          sx={{ ...tableSx, "& .MuiTableHead-root": { visibility: "hidden" } }}
        >
          {head}
          <TableBody>
            {pinnedRows.flatMap((pinned, i) => [
              <ResultRow
                key={pinned.pin.id}
                result={pinned.result}
                name={pinned.name}
                parts={rowParts.get(pinned.result)}
                chartKey={pinned.chartKey}
                charted={chartWeapons.includes(pinned.chartKey)}
                chartFull={chartFull}
                pinned={pinned}
                lastPinned={i === pinnedRows.length - 1 && sorted.length > 0}
                assumeKey={`pin:${pinned.pin.id}`}
                assumed={assumedKey === `pin:${pinned.pin.id}`}
                expanded={expandedKeys.has(`pin:${pinned.pin.id}`)}
                skill={pinned.skill}
                oneOffAttack={pinned.oneOffAttack}
                hitsNote={pinned.hitsNote}
                tooltipTimings={pinned.tooltipTimings}
                startAttributes={pinned.startAttributes}
                planStats={pinned.planStats}
                assumeResult={pinned.assumeResult}
                assumePlanStats={pinned.assumePlanStats}
                options={rowOptions}
              />,
              levelingDetail(
                pinned.result,
                `pin:${pinned.pin.id}`,
                pinned.startAttributes,
                pinned.pin.frozen,
              ),
            ])}
            {lines.flatMap((line) => {
              if (line.kind === "more") {
                return (
                  <GroupMoreRow
                    key={`group:${line.group}`}
                    groupKey={`${groupBy}:${line.group}`}
                    label={line.group}
                    hidden={line.hidden}
                    open={line.open}
                    colSpan={columnCount}
                    onToggle={onToggleGroup}
                  />
                );
              }
              const { row: result } = line;
              const pin = rowPins.get(result);
              const key = result.row?.id ?? result.weaponName;
              // A live pin's row is the pin's line, so it's checked with the pin
              const chartKey = pin && !pin.frozen ? getPinChartKey(pin) : key;
              const { skill, oneOffAttack, hitsNote, tooltipTimings } = rowAttacks.get(result)!;
              return [
                <ResultRow
                  key={key}
                  result={result}
                  name={result.row?.name ?? result.weaponName}
                  parts={rowParts.get(result)}
                  chartKey={chartKey}
                  charted={chartWeapons.includes(chartKey)}
                  chartFull={chartFull}
                  pin={pin}
                  assumeKey={key}
                  assumed={assumedKey === key}
                  expanded={expandedKeys.has(key)}
                  groupPlace={
                    groupBy === "none"
                      ? undefined
                      : line.first
                      ? "first"
                      : line.groupStart
                      ? "start"
                      : "rest"
                  }
                  skill={skill}
                  oneOffAttack={oneOffAttack}
                  hitsNote={hitsNote}
                  tooltipTimings={tooltipTimings}
                  startAttributes={startAttributes}
                  planStats={planStats}
                  assumeResult={assumeSources?.get(key)}
                  assumePlanStats={assumeSources && assumePlanStats}
                  options={rowOptions}
                />,
                levelingDetail(result, key, startAttributes),
              ];
            })}
          </TableBody>
        </Table>
      </TableContainer>
      <RowLimitBar
        shownRowCount={shownRowCount}
        rowCount={rowCount}
        rowLimit={rowLimit}
        onShow={showRows}
        showAll={() => showRows(sorted.length)}
      />
    </Paper>
  );
}

export default memo(ResultsTable);
