import { memo, useMemo } from "react";
import {
  Box,
  FormControl,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
  alpha,
} from "@mui/material";
import { allAttributes, type Attributes, type BuildResult } from "../engine/types.ts";
import type { AppState, UpdateAppState } from "./useAppState.ts";
import LazyTooltip from "./LazyTooltip.tsx";
import DpsSwitch from "./DpsSwitch.tsx";
import { formatValue } from "./hitsText.ts";
import { getStatLabel } from "./uiUtils.ts";
import { colors } from "./theme.ts";
import {
  compareDimLabels,
  compareValueLabel,
  getCompareAxes,
  pivotCompare,
  shadeAlpha,
  shadeRange,
  type CompareCell,
  type CompareDim,
  type CompareItem,
} from "./compareGrid.ts";

/** Hidden from view, still read by screen readers */
const visuallyHidden = {
  border: 0,
  clip: "rect(0 0 0 0)",
  height: "1px",
  margin: "-1px",
  overflow: "hidden",
  padding: 0,
  position: "absolute",
  whiteSpace: "nowrap",
  width: "1px",
} as const;

const cellSx = { px: 1, whiteSpace: "nowrap" } as const;
const valueCellSx = { ...cellSx, fontVariantNumeric: "tabular-nums" } as const;
const emptyCellSx = { ...cellSx, color: "text.secondary" } as const;
/** The row headers stay in view while the grid scrolls sideways (over an opaque background) */
const stickySx = {
  ...cellSx,
  position: "sticky",
  left: 0,
  zIndex: 1,
  backgroundColor: "background.paper",
  borderRight: 1,
  borderRightColor: "divider",
} as const;

/** @returns a row's final stats with what was added, e.g. "Str 22 +8, Dex 55 +42" */
function statsText(result: BuildResult, startAttributes: Attributes) {
  const leveled = allAttributes.filter(
    (attribute) => result.attributes[attribute] !== startAttributes[attribute],
  );
  if (leveled.length === 0) return "No stats added";
  return leveled
    .map((attribute) => {
      const added = result.attributes[attribute] - startAttributes[attribute];
      return `${getStatLabel(attribute).slice(0, 3)} ${result.attributes[attribute]} ${
        added > 0 ? "+" : "−"
      }${Math.abs(added)}`;
    })
    .join(", ");
}

function Cell({
  cell,
  min,
  max,
  startAttributes,
}: {
  cell: CompareCell<BuildResult> | undefined;
  min: number;
  max: number;
  startAttributes: Attributes;
}) {
  if (!cell) {
    return (
      <TableCell align="right" sx={emptyCellSx}>
        –
      </TableCell>
    );
  }
  const { row: result, value, best } = cell;
  return (
    <LazyTooltip
      describeChild
      title={
        <>
          <Box>{result.row?.name ?? result.weaponName}</Box>
          <Box>{statsText(result, startAttributes)}</Box>
        </>
      }
    >
      <TableCell
        align="right"
        sx={valueCellSx}
        // (inline, not sx: sx makes a CSS class per shade, and every new rule restyles the whole page)
        style={{
          // (text stays colors.text: on the strongest shade it still has a contrast of about 5.7)
          backgroundColor: alpha(colors.gold, shadeAlpha(value, min, max)),
          ...(best && { boxShadow: `inset 0 0 0 1px ${colors.goldLight}` }),
        }}
      >
        {formatValue(value)}
      </TableCell>
    </LazyTooltip>
  );
}

/**
 * A cell renders again only when what it shows changes: the grids are worked out again whenever
 * the requests change (each settings change, before its results come), with new cell objects for
 * the same results, and a big grid has thousands of cells.
 */
const MemoCell = memo(
  Cell,
  (a, b) =>
    a.min === b.min &&
    a.max === b.max &&
    a.startAttributes === b.startAttributes &&
    a.cell?.row === b.cell?.row &&
    a.cell?.value === b.cell?.value &&
    a.cell?.best === b.cell?.best,
);

function AxisSelect({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string;
  label: string;
  value: CompareDim;
  options: readonly CompareDim[];
  onChange: (dim: CompareDim) => void;
}) {
  return (
    <FormControl
      size="small"
      sx={{ minWidth: 112, "& .MuiInputBase-root": { typography: "body2" } }}
    >
      <InputLabel id={id}>{label}</InputLabel>
      <Select
        labelId={id}
        label={label}
        value={value}
        onChange={(event) => onChange(event.target.value as CompareDim)}
      >
        {options.map((dim) => (
          <MenuItem key={dim} value={dim}>
            {compareDimLabels[dim]}
          </MenuItem>
        ))}
      </Select>
    </FormControl>
  );
}

/**
 * The results as grids of one choice against another (e.g. weapons by affinity), a grid per value of
 * a third, each cell the result's value shaded on one scale across them all
 */
function CompareView({
  items,
  varying,
  savedAxes,
  showDps,
  dpsSwitch,
  valueLabel,
  startAttributes,
  hasPins,
  onChange,
}: {
  /** The live results with a result, sorted as the table sorts them */
  items: readonly CompareItem<BuildResult>[];
  /** The choices the rows differ in (at least two) */
  varying: readonly CompareDim[];
  savedAxes: AppState["compareAxes"];
  showDps: boolean;
  /** Offer the DPS switch (not for spell scaling, which has no attack to time) */
  dpsSwitch: boolean;
  valueLabel: string;
  startAttributes: Attributes;
  /** Pinned rows aren't in the grids, which says so */
  hasPins: boolean;
  onChange: UpdateAppState;
}) {
  const axes = useMemo(() => getCompareAxes(varying, savedAxes), [varying, savedAxes]);
  const grids = useMemo(() => pivotCompare(items, axes), [items, axes]);
  // Picking the other axis's choice swaps them
  const setAxis = (axis: "rows" | "columns", dim: CompareDim) => {
    const other = axis === "rows" ? "columns" : "rows";
    onChange({
      compareAxes: {
        [axis]: dim,
        [other]: axes[other] === dim ? axes[axis] : axes[other],
      } as AppState["compareAxes"],
    });
  };
  // (a choice left over that each cell has one value of, e.g. the upgrade when it's only a
  // somber weapon's +10, goes unsaid)
  const { over, other: mergedOther } = grids.merged;
  const label = showDps ? "DPS" : valueLabel;
  const lower = (dim: CompareDim) => compareDimLabels[dim].toLowerCase();
  const notes = [
    mergedOther
      ? "Some cells combine several results; each shows the best."
      : over.length > 0 && `Each cell is its best ${over.map(lower).join(" and ")}.`,
    hasPins && "Pinned rows aren't included.",
  ].filter(Boolean);

  return (
    <Paper>
      <Box
        display="flex"
        flexWrap="wrap"
        alignItems="center"
        columnGap={1.5}
        rowGap={1}
        sx={{ px: 1.5, pt: 1.5, pb: notes.length ? 0.5 : 1.5 }}
      >
        <AxisSelect
          id="compareRowsLabel"
          label="Rows"
          value={axes.rows}
          options={varying}
          onChange={(dim) => setAxis("rows", dim)}
        />
        <AxisSelect
          id="compareColumnsLabel"
          label="Columns"
          value={axes.columns}
          options={varying}
          onChange={(dim) => setAxis("columns", dim)}
        />
        {grids.min !== undefined && grids.min !== grids.max && (
          <Box
            display="flex"
            alignItems="center"
            columnGap={0.75}
            ml="auto"
            aria-hidden
            sx={{ typography: "caption", color: "text.secondary" }}
          >
            lower
            <Box
              sx={{
                width: 64,
                height: 8,
                borderRadius: 0.5,
                background: `linear-gradient(to right, ${alpha(
                  colors.gold,
                  shadeRange.low,
                )}, ${alpha(colors.gold, shadeRange.high)})`,
              }}
            />
            higher
          </Box>
        )}
        {dpsSwitch && (
          <DpsSwitch
            checked={showDps}
            onChange={onChange}
            // (after the legend, which is already pushed right)
            sx={{ ml: grids.min !== undefined && grids.min !== grids.max ? 1.5 : "auto" }}
          />
        )}
      </Box>
      {notes.length > 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ px: 1.5, pb: 1 }}>
          {notes.join(" ")}
        </Typography>
      )}
      {grids.panels.length === 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ px: 1.5, pb: 1.5 }}>
          No results to compare.
        </Typography>
      )}
      {grids.panels.map((panel) => {
        const caption =
          `${label} by ${lower(axes.rows)} (rows) and ${lower(axes.columns)} (columns)` +
          (axes.panels && panel.key !== null
            ? `, ${lower(axes.panels)} ${compareValueLabel(panel.key)}`
            : "") +
          (mergedOther
            ? ", the best result in each cell"
            : over.length
            ? `, best ${over.map(lower).join(" and ")} in each cell`
            : "") +
          "; the best in each row is outlined";
        return (
          <Box key={panel.key ?? ""} sx={{ borderTop: 1, borderColor: "divider" }}>
            {panel.key !== null && (
              <Typography
                variant="h6"
                component="h3"
                sx={{ fontSize: "0.9375rem", px: 1.5, pt: 1, pb: 0.5 }}
              >
                {compareValueLabel(panel.key)}
              </Typography>
            )}
            <TableContainer>
              <Table
                size="small"
                sx={{
                  width: "auto",
                  "& .MuiTableCell-root": { borderBottomColor: "divider" },
                  "& tbody tr:last-of-type > *": { borderBottom: 0 },
                }}
              >
                <Box component="caption" sx={visuallyHidden}>
                  {caption}
                </Box>
                <TableHead>
                  <TableRow>
                    <TableCell scope="col" sx={{ ...stickySx, color: "text.secondary" }}>
                      {compareDimLabels[axes.rows]}
                    </TableCell>
                    {panel.columns.map((column) => (
                      <TableCell key={column} scope="col" align="right" sx={cellSx}>
                        {compareValueLabel(column)}
                      </TableCell>
                    ))}
                  </TableRow>
                </TableHead>
                <TableBody>
                  {panel.rows.map((row) => (
                    <TableRow key={row.key}>
                      <TableCell component="th" scope="row" sx={stickySx}>
                        {compareValueLabel(row.key)}
                      </TableCell>
                      {row.cells.map((cell, i) => (
                        <MemoCell
                          key={panel.columns[i]}
                          cell={cell}
                          min={grids.min!}
                          max={grids.max!}
                          startAttributes={startAttributes}
                        />
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </Box>
        );
      })}
    </Paper>
  );
}

export default memo(CompareView);
