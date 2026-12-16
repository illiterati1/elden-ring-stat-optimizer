import { Box, Table, TableBody, TableCell, TableHead, TableRow } from "@mui/material";
import type { AttackResultHit, BuildResult, StepTimes } from "../engine/types.ts";
import { detailsBackground } from "./Details.tsx";
import { getDamageHitsLayout } from "./damageHitsLayout.ts";
import { getHitRows, type HitRow, type HitRowsInfo, type HitTimings } from "./hitRows.ts";
import { formatHit, formatSeconds, formatValue } from "./hitsText.ts";
import { formatStamina, formatStance } from "./resultFormat.ts";
import { damageTypeIcons, damageTypeLabels, physicalTypeLabels } from "./uiUtils.ts";

export const hitCellSx = { color: "inherit", px: 1, py: 0.25 };
/** The hit's label stays in view when the table scrolls sideways (in the drawer on touch devices) */
export const hitLabelCellSx = {
  ...hitCellSx,
  position: "sticky",
  left: 0,
  zIndex: 1,
  backgroundColor: detailsBackground,
} as const;

/** A hit's status buildup: per tick for a tick, e.g. "120/0.7s (×5)" for a lingering cloud */
export function formatStatus(hit: AttackResultHit, buildup: number) {
  if (!hit.tick || !hit.tickInterval) return formatValue(buildup);
  return (
    `${formatValue(buildup)}/${formatSeconds(hit.tickInterval)}` +
    (hit.tickCount ? ` (×${hit.tickCount})` : "")
  );
}

/** A hit's damage, with how many ticks there are for a tick */
export function formatHitDamage(hit: AttackResultHit) {
  return (
    formatHit(hit) + (hit.tick && hit.tickCount && hit.damage !== 0 ? ` (×${hit.tickCount})` : "")
  );
}

export function KindHead() {
  return <TableCell sx={hitCellSx}>Kind</TableCell>;
}
export function KindCell({ hit }: { hit: AttackResultHit | undefined }) {
  return <TableCell sx={hitCellSx}>{hit ? hit.kind ?? "Weapon" : "–"}</TableCell>;
}
export function PhysicalHead() {
  return <TableCell sx={hitCellSx}>Physical</TableCell>;
}
export function PhysicalCell({ hit }: { hit: AttackResultHit | undefined }) {
  return (
    <TableCell sx={hitCellSx}>
      {hit?.physicalType ? physicalTypeLabels[hit.physicalType] : "–"}
    </TableCell>
  );
}

/** The header cells after the damage ones: HP damage, stance, stamina, status, timings */
export function HitDetailHeadCells({ info }: { info: HitRowsInfo }) {
  const { hpDamageLabel, statusTypesShown, show } = info;
  return (
    <>
      {hpDamageLabel && (
        <TableCell sx={hitCellSx} align="right">
          {hpDamageLabel}
        </TableCell>
      )}
      <TableCell sx={hitCellSx} align="right">
        Stance
      </TableCell>
      {show.stamina && (
        <TableCell sx={hitCellSx} align="right">
          Stamina
        </TableCell>
      )}
      {statusTypesShown.map(([statusType, { label, icon }]) => (
        <TableCell key={statusType} sx={hitCellSx} align="right">
          <img src={icon} alt={label} title={label} width={16} height={16} />
        </TableCell>
      ))}
      {show.hitTimes && (
        <TableCell
          sx={hitCellSx}
          align="right"
          title="When the hit lands (~: approximate, a projectile's, which depends on how far away the target is)"
        >
          Hit at
        </TableCell>
      )}
      {show.earliest && (
        <TableCell
          sx={hitCellSx}
          title="When the step can first be cancelled into another attack, and which (R1/R2: either right hand attack)"
        >
          Earliest attack
        </TableCell>
      )}
      {show.roll && (
        <TableCell sx={hitCellSx} align="right" title="When the step can be rolled out of">
          Roll
        </TableCell>
      )}
      {show.block && (
        <TableCell sx={hitCellSx} align="right" title="When the step can be blocked out of">
          Block
        </TableCell>
      )}
      {show.move && (
        <TableCell sx={hitCellSx} align="right" title="When moving can end the step">
          Move
        </TableCell>
      )}
    </>
  );
}

/** A hit row's cells matching HitDetailHeadCells */
export function HitDetailCells({ info, row }: { info: HitRowsInfo; row: HitRow }) {
  const { hit, hitAt, approximate, earliest, roll, earlyRoll, block, move } = row;
  const { hpDamageLabel, statusTypesShown, show } = info;
  return (
    <>
      {hpDamageLabel && (
        <TableCell sx={hitCellSx} align="right">
          {hit?.hpDamage ? formatValue(hit.hpDamage.damage) : "–"}
        </TableCell>
      )}
      <TableCell sx={hitCellSx} align="right">
        {hit ? formatStance(hit.stance) : "–"}
      </TableCell>
      {show.stamina && (
        <TableCell sx={hitCellSx} align="right">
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
        <TableCell key={statusType} sx={hitCellSx} align="right">
          {hit?.status[statusType] ? formatStatus(hit, hit.status[statusType]!) : "–"}
        </TableCell>
      ))}
      {show.hitTimes && (
        <TableCell sx={hitCellSx} align="right">
          {hitAt != null ? `${approximate ? "~" : ""}${formatSeconds(hitAt)}` : ""}
        </TableCell>
      )}
      {show.earliest && (
        <TableCell sx={hitCellSx}>
          {earliest?.time != null ? `${formatSeconds(earliest.time)} (${earliest.attack})` : ""}
        </TableCell>
      )}
      {show.roll && (
        <TableCell
          sx={hitCellSx}
          align="right"
          title={earlyRoll ? "Rolling here skips the step's later hits" : undefined}
        >
          {roll != null ? formatSeconds(roll) : ""}
        </TableCell>
      )}
      {show.block && (
        <TableCell sx={hitCellSx} align="right">
          {block != null ? formatSeconds(block) : ""}
        </TableCell>
      )}
      {show.move && (
        <TableCell sx={hitCellSx} align="right">
          {move != null ? formatSeconds(move) : ""}
        </TableCell>
      )}
    </>
  );
}

/** The row saying when step 1 (or the loop) starts, shown above the hits */
export function OpeningRow({ info, topBorder }: { info: HitRowsInfo; topBorder?: boolean }) {
  const { opening, loop, show } = info;
  if (opening == null || !(show.hitTimes || show.nextChain)) return null;
  return (
    <TableRow sx={topBorder ? dividerRowSx : undefined}>
      <TableCell sx={hitCellSx} colSpan={99}>
        {loop ? "Loop starts" : "Step 1 starts (after the stance)"} at {formatSeconds(opening)}
      </TableCell>
    </TableRow>
  );
}

/** The rows under the hits: when the chain ends or repeats, and the attack's notes */
export function HitFooterRows({
  info,
  stepTimes,
  repeatFrom,
  skill,
  notes,
}: {
  info: HitRowsInfo;
  stepTimes?: StepTimes[];
  repeatFrom?: number;
  skill: boolean;
  notes: string[];
}) {
  const { chainTime, recastTime, loop, show } = info;
  return (
    <>
      {show.nextChain && (
        <TableRow>
          <TableCell sx={hitCellSx} colSpan={99}>
            {stepTimes?.[stepTimes.length - 1]?.cutShort
              ? `${stepTimes.length > 1 ? "Chain over" : "Over"} at ${formatSeconds(chainTime!)}`
              : repeatFrom
              ? `Back to step ${repeatFrom + 1} at ${formatSeconds(chainTime!)}`
              : loop
              ? `Next pass at ${formatSeconds(chainTime!)}`
              : `Same ${skill ? "skill" : "attack"} at ${formatSeconds(recastTime ?? chainTime!)}`}
          </TableCell>
        </TableRow>
      )}
      {notes.map((note) => (
        <TableRow key={note}>
          <TableCell sx={hitCellSx} colSpan={99}>
            {note}
          </TableCell>
        </TableRow>
      ))}
    </>
  );
}

const typeTooltip =
  "Each type rounded down on its own; the total is rounded once, so they may not add up exactly.";
/** A line above the first hit, under the attack power rows */
const dividerRowSx = {
  "& > .MuiTableCell-root": { borderTop: 1, borderTopColor: "text.secondary" },
} as const;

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
}: {
  result: BuildResult;
  timings: HitTimings;
  skill: boolean;
  notes: string[];
  pointLabel: string;
}) {
  const info = getHitRows(result, result.attackStepTimes, timings);
  const { rows, show, statusTypesShown } = info;
  const { columns, arRows, hitCells } = getDamageHitsLayout(result.breakdown, rows, pointLabel);
  const showKind = show.kind;
  // Cells of the hit-only columns, empty in the attack power rows
  const hitOnlyCount =
    1 +
    (showKind ? 1 : 0) +
    (info.hpDamageLabel ? 1 : 0) +
    1 +
    (show.stamina ? 1 : 0) +
    statusTypesShown.length +
    [show.hitTimes, show.earliest, show.roll, show.block, show.move].filter(Boolean).length;
  const emptyCells = Array.from({ length: hitOnlyCount }, (_, i) => (
    <TableCell key={i} sx={hitCellSx} />
  ));
  const muted = { ...hitCellSx, color: "text.secondary" };
  const hasOpening = info.opening != null && (show.hitTimes || show.nextChain);
  return (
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
          <PhysicalHead />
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
}
