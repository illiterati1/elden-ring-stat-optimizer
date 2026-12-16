import {
  allAttributes,
  allDamageTypes,
  type AttackPowerType,
  type BreakdownRow,
} from "../engine/types.ts";
import type { HitRow } from "./hitRows.ts";
import { formatFloor, getStatLabel } from "./uiUtils.ts";

export interface DamageHitsLayout {
  columns: { damageType: AttackPowerType; penalized: boolean; maximized: boolean }[];

  /** The attack power composition rows (null cells are shown as "–") */
  arRows: { label: string; cells: (string | null)[]; total: string | null }[];

  /** One per hit row, each type's damage floored on its own (null if the row has no hit) */
  hitCells: { cells: (string | null)[]; total: string | null }[];
}

/**
 * Works out the combined damage and hits grid: damage types as columns, the attack power
 * composition on top, then one row per hit split by type
 */
export function getDamageHitsLayout(
  breakdown: BreakdownRow[],
  hitRows: HitRow[],
  pointLabel: string,
): DamageHitsLayout {
  // Spell scaling isn't really a damage type, so just show the school that's used (the best one)
  const spellScaling = pointLabel === "scaling";
  const rows =
    spellScaling && breakdown.length
      ? [breakdown.reduce((best, row) => (row.total > best.total ? row : best))]
      : breakdown;
  const damageRows = rows.filter((row) => allDamageTypes.includes(row.damageType));

  // Breakdown's types first, then types only the hits have (e.g. a buff), in the usual order
  const types = damageRows.map((row) => row.damageType);
  for (const type of allDamageTypes) {
    if (!types.includes(type) && hitRows.some((r) => r.hit?.damageByType?.[type] != null)) {
      types.push(type);
    }
  }
  const byType = new Map(damageRows.map((row) => [row.damageType, row]));
  const columns = types.map((damageType) => ({
    damageType,
    penalized: byType.get(damageType)?.penalized ?? false,
    maximized: byType.get(damageType)?.maximized ?? false,
  }));

  const cellsFor = (getCell: (row: BreakdownRow) => string | null) =>
    types.map((type) => {
      const row = byType.get(type);
      return row ? getCell(row) : null;
    });
  const sum = (getValue: (row: BreakdownRow) => number | undefined) =>
    damageRows.reduce((total, row) => total + (getValue(row) ?? 0), 0);

  const arRows: DamageHitsLayout["arRows"] = [
    {
      label: "Base",
      cells: cellsFor((row) => (row.flatOnly ? null : formatFloor(row.base))),
      total: damageRows.length ? formatFloor(sum((row) => row.base)) : null,
    },
  ];
  for (const attribute of allAttributes) {
    if (!damageRows.some((row) => row.attributes[attribute])) continue;
    arRows.push({
      label: getStatLabel(attribute).slice(0, 3),
      cells: cellsFor((row) => {
        const bonus = row.attributes[attribute];
        return bonus ? `+${formatFloor(bonus)}` : null;
      }),
      total: `+${formatFloor(sum((row) => row.attributes[attribute]))}`,
    });
  }
  if (damageRows.some((row) => row.buff)) {
    arRows.push({
      label: "Buff",
      cells: cellsFor((row) => (row.buff ? `+${formatFloor(row.buff)}` : null)),
      total: `+${formatFloor(sum((row) => row.buff))}`,
    });
  }
  arRows.push({
    label: spellScaling ? "Scaling" : "AR",
    cells: cellsFor((row) => (row.flatOnly && !row.buff ? null : formatFloor(row.total))),
    total: damageRows.length ? formatFloor(sum((row) => row.total)) : null,
  });

  const hitCells = hitRows.map(({ hit }) =>
    hit
      ? {
          cells: types.map((type) => {
            const value = hit.damageByType?.[type];
            return value != null ? formatFloor(value) : null;
          }),
          total: formatFloor(hit.damage),
        }
      : { cells: types.map(() => null), total: null },
  );

  return { columns, arRows, hitCells };
}
