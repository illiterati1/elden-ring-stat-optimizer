import type { AttackPowerType } from "../calculator/attackPowerTypes.ts";
import type { Attribute } from "../calculator/attributes.ts";
import type { PhysicalType } from "../optimizer/defense.ts";

/** Filters on the weapons calculated, from the weapon settings' Filters section */
export interface WeaponFilters {
  /** Only weapons from the base game, not Shadow of the Erdtree */
  readonly baseGameOnly: boolean;
  /** Only weapons that deal any of these damage types (none for no filter) */
  readonly damageTypes: readonly AttackPowerType[];
  /** Only weapons that build up any of these statuses (none for no filter) */
  readonly statusTypes: readonly AttackPowerType[];
  /** Only weapons that weigh at most this much */
  readonly maxWeight: { readonly enabled: boolean; readonly value: number };
  /**
   * Only weapons whose listed requirements are at most these (and the off hand weapon's, when
   * powerstancing with another weapon)
   */
  readonly maxRequirements: {
    readonly enabled: boolean;
    readonly value: Readonly<Record<Attribute, number>>;
  };
  /** Only weapons that scale with all of these stats at their upgrade level (none for no filter) */
  readonly scalesWith: readonly Attribute[];
  /**
   * Only weapons whose chosen attack's hits deal physical damage of any of these types (or, with no
   * attack chosen, whose own physical damage type or their ammunition's is any of these; none for no
   * filter)
   */
  readonly physicalTypes: readonly PhysicalType[];
  /** Only the first results by the sort column */
  readonly topN: { readonly enabled: boolean; readonly value: number };
}

export const defaultWeaponFilters: WeaponFilters = {
  baseGameOnly: false,
  damageTypes: [],
  statusTypes: [],
  maxWeight: { enabled: false, value: 10 },
  maxRequirements: { enabled: false, value: { str: 99, dex: 99, int: 99, fai: 99, arc: 99 } },
  scalesWith: [],
  physicalTypes: [],
  topN: { enabled: false, value: 10 },
};

/** @returns the number of filters in use, for the section's title */
export function countActiveFilters(filters: WeaponFilters, onlyBuffable: boolean) {
  return (
    +onlyBuffable +
    +filters.baseGameOnly +
    +(filters.damageTypes.length > 0) +
    +(filters.statusTypes.length > 0) +
    +filters.maxWeight.enabled +
    +filters.maxRequirements.enabled +
    +(filters.scalesWith.length > 0) +
    +(filters.physicalTypes.length > 0) +
    +filters.topN.enabled
  );
}
