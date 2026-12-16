import { TableCell, TableRow } from "@mui/material";
import type { AttackResultHit, StepTimes } from "../engine/types.ts";
import { detailsBackground } from "./Details.tsx";
import type { HitRow, HitRowsInfo } from "./hitRows.ts";
import { formatHit, formatSeconds, formatValue } from "./hitsText.ts";
import { formatStamina, formatStance } from "./resultFormat.ts";
import { physicalTypeLabels } from "./uiUtils.ts";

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
export function PhysicalHead({ label = "Physical" }: { label?: string }) {
  return <TableCell sx={hitCellSx}>{label}</TableCell>;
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

/** When step 1 (or the loop) starts, if it's after the press and timings are shown */
export function getOpeningText({ opening, loop, show }: HitRowsInfo) {
  if (opening == null || !(show.hitTimes || show.nextChain)) return null;
  return `${loop ? "Loop starts" : "Step 1 starts (after the stance)"} at ${formatSeconds(
    opening,
  )}`;
}

/** The row saying when step 1 (or the loop) starts, shown above the hits */
export function OpeningRow({ info, topBorder }: { info: HitRowsInfo; topBorder?: boolean }) {
  const text = getOpeningText(info);
  if (text == null) return null;
  return (
    <TableRow sx={topBorder ? dividerRowSx : undefined}>
      <TableCell sx={hitCellSx} colSpan={99}>
        {text}
      </TableCell>
    </TableRow>
  );
}

/** When the chain ends or repeats, if that timing is shown */
export function getChainEndText(
  { chainTime, recastTime, loop, show }: HitRowsInfo,
  stepTimes: StepTimes[] | undefined,
  repeatFrom: number | undefined,
  skill: boolean,
) {
  if (!show.nextChain) return null;
  return stepTimes?.[stepTimes.length - 1]?.cutShort
    ? `${stepTimes.length > 1 ? "Chain over" : "Over"} at ${formatSeconds(chainTime!)}`
    : repeatFrom
    ? `Back to step ${repeatFrom + 1} at ${formatSeconds(chainTime!)}`
    : loop
    ? `Next pass at ${formatSeconds(chainTime!)}`
    : `Same ${skill ? "skill" : "attack"} at ${formatSeconds(recastTime ?? chainTime!)}`;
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
  const end = getChainEndText(info, stepTimes, repeatFrom, skill);
  return (
    <>
      {end != null && (
        <TableRow>
          <TableCell sx={hitCellSx} colSpan={99}>
            {end}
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

/** A line above the first hit, under the attack power rows */
export const dividerRowSx = {
  "& > .MuiTableCell-root": { borderTop: 1, borderTopColor: "text.secondary" },
} as const;

/** How many columns HitDetailHeadCells has, for rows that leave them empty */
export function getHitDetailColumnCount({ hpDamageLabel, statusTypesShown, show }: HitRowsInfo) {
  return (
    (hpDamageLabel ? 1 : 0) +
    1 +
    (show.stamina ? 1 : 0) +
    statusTypesShown.length +
    [show.hitTimes, show.earliest, show.roll, show.block, show.move].filter(Boolean).length
  );
}
