import { memo, useMemo, type MouseEvent } from "react";
import {
  Box,
  Button,
  IconButton,
  Link,
  NativeSelect,
  Paper,
  SvgIcon,
  Typography,
  alpha,
  type SxProps,
  type Theme,
} from "@mui/material";
import type { Attributes, BuildResult, Stats } from "../engine/types.ts";
import { getValueColumns, sharedOutcome } from "./results.ts";
import LevelingDetail from "./LevelingDetail.tsx";
import RowName from "./RowName.tsx";
import LazyTooltip from "./LazyTooltip.tsx";
import { getPinChartKey, type Pin } from "./pins.ts";
import { colors } from "./theme.ts";
import { countRender } from "./perfProbe.ts";
import type { RowParts } from "./rowColumns.ts";
import { useChartToggle } from "./rowLines.ts";
import {
  AssumeIcon,
  AttackHits,
  ChartCheckbox,
  ChevronIcon,
  PinnedCell,
  ResultValue,
  RowLimitBar,
  RowPinCell,
  SnowflakeIcon,
  frozenTooltip,
  levelingDetailId,
  oneOffNote,
  pinHoverSx,
  type PinActions,
  type PinnedRow,
  type ResultsTableProps,
  type RowAttack,
} from "./ResultsTable.tsx";
import {
  formatAdded,
  getCardFields,
  getChangedStats,
  getSortOptions,
  type CardFieldOptions,
} from "./cardFields.ts";
import type { GroupBy } from "./rowGroups.ts";
import type { SortBy } from "./useAppState.ts";

/** Buttons are at least this big to tap */
const touchSize = 40;
const touchButtonSx = { width: touchSize, height: touchSize };
const touchCheckboxSx = { width: touchSize, height: touchSize, p: 0 };

/** What every card is shown with */
interface CardOptions {
  fields: CardFieldOptions;
  chartDisabled: boolean;
  valueLabel: string;
  pointLabel: string;
  notApplicableLabel: string;
  showHits: boolean;
  showAffinity: boolean;
  showUpgrade: boolean;
  showAttack: boolean;
  stanceBreak?: number;
  pinActions: PinActions;
  onAssumeStats: ResultsTableProps["onAssumeStats"];
  onToggleChart: (chartKey: string, checked: boolean) => void;
  onToggleExpand: (expandKey: string) => void;
  groupBy: GroupBy;
}

interface CardProps extends RowAttack {
  result: BuildResult;
  name: string;
  parts?: RowParts;
  chartKey: string;
  charted: boolean;
  chartFull: boolean;
  pin?: Pin;
  pinned?: PinnedRow;
  lastPinned?: boolean;
  assumeKey: string;
  expanded: boolean;
  groupPlace?: "first" | "start" | "rest";
  assumed: boolean;
  startAttributes: Attributes;
  planStats: Stats;
  assumeResult?: BuildResult;
  assumePlanStats?: Stats;
  options: CardOptions;
}

const assumedSx: SxProps<Theme> = {
  backgroundColor: (theme: Theme) => alpha(theme.palette.primary.main, 0.16),
};

const secondarySx = { color: "text.secondary" };

/**
 * One result, as an item of the list: its weapon, objective value and hits, the stats it levels,
 * and the optional columns' values. Tapping it opens its leveling path. Memoized, so a card whose
 * props are the same (e.g. when the list is only sorted again) doesn't render again.
 */
const ResultCard = memo(function ResultCard({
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
  expanded,
  groupPlace,
  assumed,
  skill,
  oneOffAttack,
  hitsNote,
  tooltipTimings,
  startAttributes,
  planStats,
  assumeResult,
  assumePlanStats,
  options,
}: CardProps) {
  countRender("ResultCard");
  const { groupBy, fields: fieldOptions } = options;
  const { showDps } = fieldOptions;
  const frozen = pinned?.pin.frozen;
  const enemyStance = frozen ? frozen.settings.enemyStance ?? 0 : options.stanceBreak;
  const rowSx: SxProps<Theme> = [
    pinHoverSx,
    { borderBottom: 1, borderColor: "divider" },
    // A group's first row has a slightly stronger line above it
    groupPlace === "start" && { borderTop: 1, borderTopColor: alpha(colors.gold, 0.4) },
    pinned && {
      backgroundColor: (theme: Theme) =>
        frozen ? alpha(theme.palette.info.main, 0.08) : theme.palette.action.hover,
    },
    pinned && lastPinned && { borderBottomWidth: 3 },
    // A live pin is the same row, so it's dimmed
    !pinned && pin && !pin.frozen && { opacity: 0.55 },
    assumed && { opacity: 1, ...(assumedSx as object) },
  ].filter(Boolean) as SxProps<Theme>;
  const stats = useMemo(
    () => (result.applicable ? getChangedStats(result, startAttributes) : []),
    [result, startAttributes],
  );
  const fields = useMemo(
    () => (result.applicable ? getCardFields(result, fieldOptions, enemyStance) : []),
    [result, fieldOptions, enemyStance],
  );
  // The weapon's name, dimmed after a group's first row when rows are grouped by weapon
  const weaponName = result.applicable && parts ? parts.weapon : <RowName name={name} />;
  const weaponSx = groupPlace === "rest" && groupBy === "weapon" ? secondarySx : undefined;
  const choices = [
    options.showAffinity && parts?.affinity,
    options.showUpgrade && parts?.upgrade,
    options.showAttack && parts?.attack,
  ];
  const choiceGroups = ["affinity", "upgrade", "attack"];
  const toggle = () => options.onToggleExpand(assumeKey);
  // Tapping the card opens it, unless the tap is on something with its own action
  const onClick = (evt: MouseEvent<HTMLElement>) => {
    if (!result.applicable) return;
    if ((evt.target as HTMLElement).closest("a, button, input, label, [role=dialog]")) return;
    if (window.getSelection()?.toString()) return;
    toggle();
  };
  const valueUnavailable = result.applicable && result.skillRequirementsUnmet;
  return (
    <Box component="li" sx={rowSx} className={groupPlace === "start" ? "group-start" : undefined}>
      <Box
        onClick={onClick}
        sx={{ display: "flex", alignItems: "flex-start", gap: 0.5, pl: 2, pr: 0.5, py: 0.5 }}
      >
        <Box sx={{ flex: 1, minWidth: 0, py: 1 }}>
          <Box sx={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", columnGap: 1.5 }}>
            {frozen && (
              <LazyTooltip
                title={pinned.settingLines ? frozenTooltip(pinned.settingLines) : "Frozen pin"}
              >
                <SnowflakeIcon
                  role="img"
                  aria-label="Frozen: keeps the values it was pinned with"
                  color="info"
                  sx={{ fontSize: 16, alignSelf: "center" }}
                />
              </LazyTooltip>
            )}
            <Typography component="span" sx={{ fontWeight: 600, ...weaponSx }}>
              {result.url ? (
                <Link href={result.url} target="_blank" rel="noopener noreferrer" color="inherit">
                  {weaponName}
                </Link>
              ) : (
                weaponName
              )}
            </Typography>
            {result.applicable && parts && choices.some(Boolean) && (
              // Kept together, so the choices wrap as one under a long name
              <Box sx={{ display: "flex", columnGap: 1.5, whiteSpace: "nowrap" }}>
                {choices.map(
                  (text, i) =>
                    text && (
                      <Typography
                        key={choiceGroups[i]}
                        component="span"
                        variant="body2"
                        sx={secondarySx}
                      >
                        {text}
                      </Typography>
                    ),
                )}
              </Box>
            )}
          </Box>
          {!result.applicable && (
            <Typography variant="body2" color="text.secondary">
              {result.unavailableReason ?? options.notApplicableLabel}
            </Typography>
          )}
        </Box>
        {result.applicable && !valueUnavailable && (
          <Typography
            variant="h6"
            component="div"
            sx={{
              py: 1,
              lineHeight: "24px",
              flexShrink: 0,
              textAlign: "right",
              fontVariantNumeric: "tabular-nums",
              ...(result.ineffectiveAttributes.length > 0 && { color: "error.main" }),
            }}
          >
            <ResultValue
              result={result}
              name={name}
              valueLabel={options.valueLabel}
              pointLabel={options.pointLabel}
              showDps={showDps}
              oneOffAttack={oneOffAttack}
            />
          </Typography>
        )}
        <Box sx={{ display: "flex", flexShrink: 0 }}>
          {result.applicable && (
            <ChartCheckbox
              chartKey={chartKey}
              weaponName={name}
              checked={charted}
              full={chartFull}
              disabled={options.chartDisabled}
              onToggle={options.onToggleChart}
              sx={touchCheckboxSx}
            />
          )}
          {pinned ? (
            <PinnedCell
              pinned={pinned}
              pinActions={options.pinActions}
              buttonSx={touchButtonSx}
              buttons="unpin"
            />
          ) : (
            <RowPinCell
              result={result}
              pin={pin}
              pinActions={options.pinActions}
              buttonSx={touchButtonSx}
            />
          )}
          {result.applicable && (
            <IconButton
              sx={touchButtonSx}
              aria-expanded={expanded}
              aria-controls={expanded ? levelingDetailId(assumeKey) : undefined}
              aria-label={`${expanded ? "Hide" : "Show"} the leveling path for ${name}`}
              onClick={toggle}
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
        </Box>
      </Box>
      {result.applicable && (
        <Box onClick={onClick} sx={{ px: 2, pb: 1.25, mt: -0.5 }}>
          {valueUnavailable && (
            <Typography variant="body2" color="error.main">
              Skill requirements not met
            </Typography>
          )}
          {options.showHits && result.attackStepsText != null && (
            <Typography variant="body2" component="div">
              <AttackHits
                result={result}
                text={result.attackStepsText}
                stepTimes={result.attackStepTimes}
                repeatFrom={result.attackRepeatFrom}
                timings={tooltipTimings}
                skill={skill}
                title={`${name}: hits`}
                wrap
                notes={[hitsNote, showDps && oneOffAttack && oneOffNote].filter(
                  (note): note is string => !!note,
                )}
              />
            </Typography>
          )}
          {stats.length > 0 && (
            <Box
              sx={{
                display: "flex",
                flexWrap: "wrap",
                columnGap: 1.5,
                fontVariantNumeric: "tabular-nums",
                mt: 0.25,
              }}
            >
              {stats.map(({ attribute, label, value, added, ineffective }) => (
                <Typography key={attribute} component="span" variant="body2">
                  <Box component="span" sx={secondarySx}>
                    {label}
                  </Box>{" "}
                  <Box component="span" sx={ineffective ? { color: "error.main" } : undefined}>
                    {value}
                  </Box>{" "}
                  <Box component="span" sx={{ color: "primary.main", fontSize: "0.85em" }}>
                    {formatAdded(added)}
                  </Box>
                </Typography>
              ))}
            </Box>
          )}
          {fields.length > 0 && (
            <Box sx={{ display: "flex", flexWrap: "wrap", columnGap: 1.5, mt: 0.25 }}>
              {fields.map(({ label, value }) => (
                <Typography
                  key={label}
                  component="span"
                  variant="body2"
                  sx={{ fontVariantNumeric: "tabular-nums" }}
                >
                  <Box component="span" sx={secondarySx}>
                    {label}
                  </Box>{" "}
                  {value}
                </Typography>
              ))}
            </Box>
          )}
        </Box>
      )}
      {expanded && result.applicable && (
        <>
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 0.5, px: 1, pb: 0.5 }}>
            <Button
              size="small"
              color={assumed ? "primary" : "inherit"}
              aria-pressed={assumed}
              startIcon={<AssumeIcon fontSize="small" />}
              sx={{ minHeight: touchSize, color: assumed ? undefined : "text.secondary" }}
              onClick={() =>
                options.onAssumeStats(assumeKey, {
                  ...(assumePlanStats ?? planStats),
                  ...(assumeResult ?? result).attributes,
                })
              }
            >
              {assumed ? "Stop assuming these stats" : "Assume these stats"}
            </Button>
            {pinned && (
              <PinnedCell
                pinned={pinned}
                pinActions={options.pinActions}
                buttonSx={touchButtonSx}
                buttons="freeze"
              />
            )}
          </Box>
          <LevelingDetail
            id={levelingDetailId(assumeKey)}
            result={result}
            block
            startAttributes={startAttributes}
            showDps={showDps}
            fastMode={frozen ? !!frozen.settings.fastMode : options.chartDisabled}
            valueLabel={options.valueLabel.replace(/ \(.*/, "")}
          />
        </>
      )}
    </Box>
  );
});

/** A group's button under its rows, to show the rest of them or fewer again */
const GroupMoreButton = memo(function GroupMoreButton({
  groupKey,
  label,
  hidden,
  open,
  onToggle,
}: {
  groupKey: string;
  label: string;
  hidden: number;
  open: boolean;
  onToggle: (groupKey: string) => void;
}) {
  return (
    <Box component="li" sx={{ borderBottom: 1, borderColor: "divider", px: 1 }}>
      <Button
        size="small"
        color="inherit"
        aria-expanded={open}
        onClick={() => onToggle(groupKey)}
        sx={{ color: "text.secondary", minHeight: touchSize }}
      >
        {open ? `Show fewer ${label}` : `Show ${hidden} more ${label}`}
      </Button>
    </Box>
  );
});

const ArrowIcon = ({ up }: { up: boolean }) => (
  <SvgIcon fontSize="small" sx={{ transform: up ? "rotate(180deg)" : undefined }}>
    <path d="m20 12-1.41-1.41L13 16.17V4h-2v12.17l-5.58-5.59L4 12l8 8z" />
  </SvgIcon>
);

/**
 * The results as a list of cards, for narrow screens where the table's columns don't fit: the
 * same rows, order, groups and pinned rows, with a select to sort by what the table's headers sort
 */
function ResultCards({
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
  showScaling,
  showRequirements,
  statusTypes: statusColumns,
  showHits,
  showStance,
  showStamina,
  showDamagePerStamina,
  showStancePerStamina,
  stanceBreak,
  showPotential,
  showNoRespec,
  showDps,
  rowAttacks,
  rowParts,
  choiceColumns,
  sortBy,
  reverse,
  groupBy,
  onAssumeStats,
  onChange,
  viewState,
}: ResultsTableProps) {
  countRender("ResultCards");
  const { lines, rowCount, shownRowCount, rowLimit, showRows, onToggleGroup } = viewState.rows;
  const { showLevel, showStoppedBy } = useMemo(() => {
    const shared = sharedOutcome([...pinnedRows.map((row) => row.result), ...sorted]);
    return { showLevel: shared.finalLevel == null, showStoppedBy: shared.reason == null };
  }, [pinnedRows, sorted]);
  // Sorts by scaling and requirements only for stats some row has a value in, like the table's columns
  const { scalingAttributes, requirementAttributes } = useMemo(() => {
    const results = [...pinnedRows.map((row) => row.result), ...sorted];
    return {
      scalingAttributes: showScaling ? getValueColumns(results, (result) => result.scaling) : [],
      requirementAttributes: showRequirements
        ? getValueColumns(results, (result) => result.requirements)
        : [],
    };
  }, [pinnedRows, sorted, showScaling, showRequirements]);
  const { onToggleChart, chartFull } = useChartToggle(chartWeapons, onChange);
  const [expandedKeys, onToggleExpand] = viewState.expanded;
  // The column header leaves out the attack, e.g. "Total damage" rather than "Total damage (R1)"
  const headerLabel = valueLabel.replace(/ \(.*/, "");
  const fieldOptions = useMemo<CardFieldOptions>(
    () => ({
      showDps,
      showNoRespec,
      showDamagePerStamina,
      showPotential,
      showStance,
      showStancePerStamina,
      stanceBreak,
      showStamina,
      statusTypes: statusColumns,
      showLevel,
      showStoppedBy,
      showScaling,
      showRequirements,
    }),
    [
      showDps,
      showNoRespec,
      showDamagePerStamina,
      showPotential,
      showStance,
      showStancePerStamina,
      stanceBreak,
      showStamina,
      statusColumns,
      showLevel,
      showStoppedBy,
      showScaling,
      showRequirements,
    ],
  );
  const options = useMemo<CardOptions>(
    () => ({
      fields: fieldOptions,
      chartDisabled,
      valueLabel,
      pointLabel,
      notApplicableLabel,
      showHits,
      showAffinity: choiceColumns.affinity,
      showUpgrade: choiceColumns.upgrade,
      showAttack: choiceColumns.attack,
      stanceBreak,
      pinActions,
      onAssumeStats,
      onToggleChart,
      onToggleExpand,
      groupBy,
    }),
    [
      fieldOptions,
      chartDisabled,
      valueLabel,
      pointLabel,
      notApplicableLabel,
      showHits,
      choiceColumns,
      stanceBreak,
      pinActions,
      onAssumeStats,
      onToggleChart,
      onToggleExpand,
      groupBy,
    ],
  );
  const sortOptions = useMemo(
    () =>
      getSortOptions({
        showDps,
        valueLabel: headerLabel,
        showDamagePerStamina,
        showPotential,
        showHits,
        showStance,
        showStancePerStamina,
        showStamina,
        statusTypes: statusColumns,
        showLevel,
        scalingAttributes,
        requirementAttributes,
      }),
    [
      showDps,
      headerLabel,
      showDamagePerStamina,
      showPotential,
      showHits,
      showStance,
      showStancePerStamina,
      showStamina,
      statusColumns,
      showLevel,
      scalingAttributes,
      requirementAttributes,
    ],
  );
  const sortOption = sortOptions.find((option) => option.value === sortBy);
  const flipped = (sortOption?.defaultDirection === "asc") !== reverse;
  return (
    <Paper>
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          pl: 2,
          pr: 0.5,
          py: 0.5,
          borderBottom: 1,
          borderColor: "divider",
        }}
      >
        <Typography
          component="label"
          htmlFor="card-sort"
          variant="body2"
          sx={{ color: "text.secondary" }}
        >
          Sort by
        </Typography>
        <NativeSelect
          value={sortOption ? sortBy : ""}
          onChange={(evt) => {
            const next = evt.target.value as SortBy;
            onChange({ sortBy: next, reverse: false });
          }}
          inputProps={{ id: "card-sort" }}
          sx={{ flex: "0 1 auto", minWidth: 0, minHeight: touchSize }}
        >
          {!sortOption && <option value="">Other</option>}
          {sortOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
        <IconButton
          sx={touchButtonSx}
          aria-label={
            flipped
              ? "Sorted lowest first. Reverse the order"
              : "Sorted highest first. Reverse the order"
          }
          onClick={() => onChange({ reverse: !reverse })}
        >
          <ArrowIcon up={flipped} />
        </IconButton>
        {pinnedRows.length > 0 && (
          <Button
            size="small"
            color="inherit"
            sx={{ ml: "auto", color: "text.secondary", minHeight: touchSize }}
            onClick={pinActions.unpinAll}
          >
            Unpin all
          </Button>
        )}
      </Box>
      <Box component="ul" role="list" aria-label="Results" sx={{ listStyle: "none", m: 0, p: 0 }}>
        {pinnedRows.flatMap((pinned, i) => {
          const key = `pin:${pinned.pin.id}`;
          return [
            <ResultCard
              key={pinned.pin.id}
              result={pinned.result}
              name={pinned.name}
              parts={rowParts.get(pinned.result)}
              chartKey={pinned.chartKey}
              charted={chartWeapons.includes(pinned.chartKey)}
              chartFull={chartFull}
              pinned={pinned}
              lastPinned={i === pinnedRows.length - 1 && sorted.length > 0}
              assumeKey={key}
              assumed={assumedKey === key}
              expanded={expandedKeys.has(key)}
              skill={pinned.skill}
              oneOffAttack={pinned.oneOffAttack}
              hitsNote={pinned.hitsNote}
              tooltipTimings={pinned.tooltipTimings}
              startAttributes={pinned.startAttributes}
              planStats={pinned.planStats}
              assumeResult={pinned.assumeResult}
              assumePlanStats={pinned.assumePlanStats}
              options={options}
            />,
          ];
        })}
        {lines.map((line) => {
          if (line.kind === "more") {
            return (
              <GroupMoreButton
                key={`group:${line.group}`}
                groupKey={`${groupBy}:${line.group}`}
                label={line.group}
                hidden={line.hidden}
                open={line.open}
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
          return (
            <ResultCard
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
              options={options}
            />
          );
        })}
      </Box>
      <RowLimitBar
        shownRowCount={shownRowCount}
        rowCount={rowCount}
        rowLimit={rowLimit}
        buttonSx={{ minHeight: touchSize }}
        onShow={showRows}
        showAll={() => showRows(sorted.length)}
      />
    </Paper>
  );
}

export default memo(ResultCards);
