import {
  Box,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from "@mui/material";
import type { BuildResult } from "../engine/types.ts";
import { getDamageHitsLayout } from "./damageHitsLayout.ts";
import {
  HitDetailCells,
  HitDetailHeadCells,
  HitFooterRows,
  KindCell,
  KindHead,
  OpeningRow,
  PhysicalCell,
  PhysicalHead,
  dividerRowSx,
  formatHitDamage,
  getChainEndText,
  getHitDetailColumnCount,
  hitCellSx,
  hitLabelCellSx,
} from "./hitCells.tsx";
import { getHitRows, type HitTimings } from "./hitRows.ts";
import HitsTimeline, { canShowTimeline } from "./HitsTimeline.tsx";
import type { HitsView } from "./useAppState.ts";
import { damageTypeColors } from "./theme.ts";
import { damageTypeIcons, damageTypeLabels } from "./uiUtils.ts";

const typeTooltip =
  "Each type rounded down on its own; the total is rounded once, so they may not add up exactly.";
/**
 * The expanded row's damage and hits in one grid: damage types as columns, the attack power
 * composition on top, then a row per hit with its damage split by type
 */
export default function DamageHitsTable({
  result,
  timings,
  skill,
  notes,
  pointLabel,
  view = "table",
  onViewChange,
}: {
  result: BuildResult;
  timings: HitTimings;
  skill: boolean;
  notes: string[];
  pointLabel: string;
  /** The hits as table rows, or on a timeline under the attack power rows */
  view?: HitsView;
  /** Shows a toggle between the views, where the hits can go on a timeline */
  onViewChange?: (view: HitsView) => void;
}) {
  const info = getHitRows(result, result.attackStepTimes, timings);
  const { rows, show } = info;
  const { columns, arRows, hitCells } = getDamageHitsLayout(result.breakdown, rows, pointLabel);
  const timelineShown = canShowTimeline(info) && !!result.attackStepTimes;
  const toggle = onViewChange && timelineShown && (
    <ToggleButtonGroup
      size="small"
      exclusive
      value={view}
      onChange={(_, value: HitsView | null) => value && onViewChange(value)}
      aria-label="Hits shown as"
      sx={{ mb: 1, "& .MuiToggleButton-root": { py: 0.25, px: 1.25, textTransform: "none" } }}
    >
      <ToggleButton value="table">Table</ToggleButton>
      <ToggleButton value="timeline">Timeline</ToggleButton>
    </ToggleButtonGroup>
  );
  if (view === "timeline" && timelineShown) {
    const mutedCell = { ...hitCellSx, color: "text.secondary" };
    return (
      <Box>
        {toggle}
        {arRows.length > 0 && (
          <Table size="small" sx={{ width: "auto", mb: 1.5 }}>
            <TableHead>
              <TableRow>
                <TableCell sx={hitLabelCellSx}></TableCell>
                {columns.map(({ damageType, penalized, maximized }) => (
                  <TableCell
                    key={damageType}
                    sx={{
                      ...hitCellSx,
                      color: penalized ? "error.light" : maximized ? "primary.main" : "inherit",
                    }}
                    align="right"
                    title={penalized ? "Requirements not met: base reduced by 40%" : undefined}
                  >
                    <Box display="flex" alignItems="center" justifyContent="flex-end" gap={0.5}>
                      <Box
                        component="span"
                        sx={{
                          width: 9,
                          height: 9,
                          backgroundColor: damageTypeColors[damageType],
                          flexShrink: 0,
                        }}
                      />
                      {damageTypeLabels.get(damageType)}
                    </Box>
                  </TableCell>
                ))}
                <TableCell sx={hitCellSx} align="right">
                  Total
                </TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {arRows.map(({ label, cells, total }) => (
                <TableRow key={label}>
                  <TableCell sx={mutedCell}>{label}</TableCell>
                  {cells.map((cell, i) => (
                    <TableCell
                      key={columns[i].damageType}
                      sx={{ ...mutedCell, ...(columns[i].penalized && { color: "error.light" }) }}
                      align="right"
                    >
                      {cell ?? "–"}
                    </TableCell>
                  ))}
                  <TableCell sx={mutedCell} align="right">
                    {total ?? "–"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <HitsTimeline
          info={info}
          stepTimes={result.attackStepTimes!}
          types={columns.map(({ damageType }) => damageType)}
          endLabel={getChainEndText(info, result.attackStepTimes, result.attackRepeatFrom, skill)}
        />
        {notes.map((note) => (
          <Typography key={note} variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            {note}
          </Typography>
        ))}
      </Box>
    );
  }
  const showKind = show.kind;
  // Cells of the hit-only columns, empty in the attack power rows
  const hitOnlyCount = 1 + (showKind ? 1 : 0) + getHitDetailColumnCount(info);
  const emptyCells = Array.from({ length: hitOnlyCount }, (_, i) => (
    <TableCell key={i} sx={hitCellSx} />
  ));
  const muted = { ...hitCellSx, color: "text.secondary" };
  const hasOpening = info.opening != null && (show.hitTimes || show.nextChain);
  const table = (
    <Table size="small">
      <TableHead>
        <TableRow>
          <TableCell sx={hitLabelCellSx}></TableCell>
          {columns.map(({ damageType, penalized, maximized }) => (
            <TableCell
              key={damageType}
              sx={{
                ...hitCellSx,
                color: penalized ? "error.light" : maximized ? "primary.main" : "inherit",
              }}
              align="right"
              title={
                penalized
                  ? `Requirements not met: base reduced by 40%. ${typeTooltip}`
                  : typeTooltip
              }
            >
              <Box display="flex" alignItems="center" justifyContent="flex-end" gap={0.5}>
                <img src={damageTypeIcons.get(damageType)} alt="" width={16} height={16} />
                {damageTypeLabels.get(damageType)}
              </Box>
            </TableCell>
          ))}
          <TableCell sx={hitCellSx} align="right">
            Total
          </TableCell>
          <PhysicalHead label="Physical type" />
          {showKind && <KindHead />}
          <HitDetailHeadCells info={info} />
        </TableRow>
      </TableHead>
      <TableBody>
        {arRows.map(({ label, cells, total }) => (
          <TableRow key={label}>
            <TableCell sx={{ ...hitLabelCellSx, color: "text.secondary" }}>{label}</TableCell>
            {cells.map((cell, i) => (
              <TableCell
                key={columns[i].damageType}
                sx={{
                  ...muted,
                  ...(columns[i].penalized && { color: "error.light" }),
                }}
                align="right"
              >
                {cell ?? "–"}
              </TableCell>
            ))}
            <TableCell sx={muted} align="right">
              {total ?? "–"}
            </TableCell>
            {emptyCells}
          </TableRow>
        ))}
        <OpeningRow info={info} topBorder />
        {rows.map((row, index) => {
          const { hit, label } = row;
          return (
            <TableRow key={label} sx={index === 0 && !hasOpening ? dividerRowSx : undefined}>
              <TableCell sx={hitLabelCellSx}>{label}</TableCell>
              {hitCells[index].cells.map((cell, i) => (
                <TableCell
                  key={columns[i].damageType}
                  sx={hitCellSx}
                  align="right"
                  title={cell != null ? typeTooltip : undefined}
                >
                  {cell ?? "–"}
                </TableCell>
              ))}
              <TableCell sx={hitCellSx} align="right">
                {hit ? formatHitDamage(hit) : "–"}
              </TableCell>
              <PhysicalCell hit={hit} />
              {showKind && <KindCell hit={hit} />}
              <HitDetailCells info={info} row={row} />
            </TableRow>
          );
        })}
        <HitFooterRows
          info={info}
          stepTimes={result.attackStepTimes}
          repeatFrom={result.attackRepeatFrom}
          skill={skill}
          notes={notes}
        />
      </TableBody>
    </Table>
  );
  return toggle ? (
    <Box>
      {toggle}
      {table}
    </Box>
  ) : (
    table
  );
}
