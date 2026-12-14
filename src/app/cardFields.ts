import {
  allAttributes,
  type AttackPowerType,
  type Attribute,
  type Attributes,
  type BuildResult,
} from "../engine/types.ts";
import { getStatLabel, limitReasonLabels, statusTypes } from "./uiUtils.ts";
import {
  formatNoRespecGap,
  getAttacksToBreak,
  getDamagePerStamina,
  getResultStatus,
  getStancePerStamina,
} from "./results.ts";
import { statusSortBy, type SortBy } from "./useAppState.ts";
import {
  formatAttacksToBreak,
  formatDamagePerStamina,
  formatPercent,
  formatStamina,
  formatStance,
  formatStancePerStamina,
  perStaminaCell,
} from "./resultFormat.ts";
import { formatValue } from "./hitsText.ts";

/** A stat a result levels, for a card's stats line */
export interface StatChange {
  attribute: Attribute;
  /** The short name, e.g. "Dex" */
  label: string;
  value: number;
  /** Points added to the start, never 0 */
  added: number;
  /** The weapon's requirement isn't met */
  ineffective: boolean;
}

/** @returns the stats the result changes from the starting ones, in the usual order */
export function getChangedStats(
  result: Pick<BuildResult, "attributes" | "ineffectiveAttributes">,
  start: Attributes,
): StatChange[] {
  const changes: StatChange[] = [];
  for (const attribute of allAttributes) {
    const value = result.attributes[attribute];
    const added = value - start[attribute];
    if (added === 0) continue;
    changes.push({
      attribute,
      label: getStatLabel(attribute).slice(0, 3),
      value,
      added,
      ineffective: result.ineffectiveAttributes.includes(attribute),
    });
  }
  return changes;
}

/** @returns a stat's change, e.g. "+50", with a minus sign for a loss */
export function formatAdded(added: number) {
  return added > 0 ? `+${added}` : `−${-added}`;
}

/** Which of the table's optional columns are on */
export interface CardFieldOptions {
  showDps: boolean;
  showNoRespec: boolean;
  showDamagePerStamina: boolean;
  showPotential: boolean;
  showStance: boolean;
  showStancePerStamina: boolean;
  /** The enemy's stance, for how many attacks break it (0 if unknown), or undefined without it */
  stanceBreak?: number;
  showStamina: boolean;
  statusTypes: readonly AttackPowerType[];
  showLevel: boolean;
  showStoppedBy: boolean;
  showScaling: boolean;
  showRequirements: boolean;
}

/** A labelled value on a card's last line */
export interface CardField {
  label: string;
  value: string;
}

const attributeValues = (
  values: Partial<Record<Attribute, number>>,
  format: (n?: number) => string | null,
) =>
  allAttributes
    .map((attribute) => {
      const text = format(values[attribute]);
      return text == null ? null : `${getStatLabel(attribute).slice(0, 3)} ${text}`;
    })
    .filter((text): text is string => text != null)
    .join(" ");

/**
 * @param enemyStance the stance the row's enemy has (a frozen pin's own), for how many attacks break it
 * @returns the values of the table's optional columns that are on, in the table's order, skipping
 * the ones the result has no value for
 */
export function getCardFields(
  result: BuildResult,
  options: CardFieldOptions,
  enemyStance = options.stanceBreak ?? 0,
): CardField[] {
  const fields: CardField[] = [];
  const add = (label: string, value: string | undefined | null) => {
    if (value) fields.push({ label, value });
  };
  const { showDps } = options;
  if (options.showNoRespec && result.pathFinalValue != null) {
    const gap = formatNoRespecGap(result.pathFinalValue, result.finalValue);
    add("No respec", `${formatValue(result.pathFinalValue)}${gap ? ` ${gap}` : ""}`);
  }
  if (options.showDamagePerStamina) {
    add(
      showDps ? "Damage/stamina/s" : "Damage/stamina",
      perStaminaCell(getDamagePerStamina(result, showDps), formatDamagePerStamina),
    );
  }
  if (options.showPotential && result.potential != null) {
    add("Potential", formatPercent(result.potential));
  }
  if (options.showStance) {
    const stance = showDps ? result.attackStancePerSecond : result.attackStance;
    add(showDps ? "Stance/s" : "Stance", stance != null ? formatStance(stance) : "");
  }
  if (options.showStancePerStamina) {
    add(
      showDps ? "Stance/stamina/s" : "Stance/stamina",
      perStaminaCell(getStancePerStamina(result, showDps), formatStancePerStamina),
    );
  }
  if (options.stanceBreak != null) {
    add("To break", formatAttacksToBreak(getAttacksToBreak(enemyStance, result.attackStance)));
  }
  if (options.showStamina) {
    const stamina = showDps ? result.attackStaminaPerSecond : result.attackStamina;
    add(showDps ? "Stamina/s" : "Stamina", stamina != null ? formatStamina(stamina) : "");
  }
  for (const statusType of options.statusTypes) {
    const buildup = getResultStatus(result, showDps)[statusType];
    if (buildup) {
      add(`${statusTypes.get(statusType)!.label}${showDps ? "/s" : ""}`, formatValue(buildup));
    }
  }
  if (options.showLevel) add("Level", `${result.finalLevel} (+${result.levels})`);
  if (options.showScaling) {
    add(
      "Scaling",
      attributeValues(result.scaling, (n) => (n ? String(Math.round(n * 100)) : null)),
    );
  }
  if (options.showRequirements) {
    add(
      "Requires",
      attributeValues(result.requirements, (n) => (n == null ? null : String(n))),
    );
  }
  if (options.showStoppedBy) add("Stopped by", limitReasonLabels[result.reason]);
  return fields;
}

/** A column the cards can be sorted by */
export interface SortOption {
  value: SortBy;
  label: string;
  /** The direction the column sorts in first */
  defaultDirection: "asc" | "desc";
}

/**
 * @param valueLabel the objective's column heading, e.g. "Total damage"
 * @returns the sortable columns of the table, with the same headings
 */
export function getSortOptions(options: {
  showDps: boolean;
  valueLabel: string;
  showDamagePerStamina: boolean;
  showPotential: boolean;
  showHits: boolean;
  showStance: boolean;
  showStancePerStamina: boolean;
  showStamina: boolean;
  statusTypes: readonly AttackPowerType[];
  showLevel: boolean;
  /** The stats whose scaling columns are shown, and requirement columns (none if off) */
  scalingAttributes: readonly Attribute[];
  requirementAttributes: readonly Attribute[];
}): SortOption[] {
  const { showDps } = options;
  const list: SortOption[] = [
    { value: "name", label: "Weapon", defaultDirection: "asc" },
    { value: "total", label: showDps ? "DPS" : options.valueLabel, defaultDirection: "desc" },
  ];
  if (options.showDamagePerStamina) {
    list.push({
      value: "damagePerStamina",
      label: showDps ? "Damage/stamina/s" : "Damage/stamina",
      defaultDirection: "desc",
    });
  }
  if (options.showPotential) {
    list.push({ value: "potential", label: "Potential", defaultDirection: "desc" });
  }
  if (options.showHits) list.push({ value: "repeatTime", label: "Hits", defaultDirection: "asc" });
  if (options.showStance) {
    list.push({
      value: "stance",
      label: showDps ? "Stance/s" : "Stance",
      defaultDirection: "desc",
    });
  }
  if (options.showStancePerStamina) {
    list.push({
      value: "stancePerStamina",
      label: showDps ? "Stance/stamina/s" : "Stance/stamina",
      defaultDirection: "desc",
    });
  }
  if (options.showStamina) {
    list.push({
      value: "stamina",
      label: showDps ? "Stamina/s" : "Stamina",
      defaultDirection: "asc",
    });
  }
  for (const statusType of options.statusTypes) {
    list.push({
      value: statusSortBy(statusType),
      label: `${statusTypes.get(statusType)!.label}${showDps ? "/s" : ""}`,
      defaultDirection: "desc",
    });
  }
  if (options.showLevel) list.push({ value: "level", label: "Level", defaultDirection: "asc" });
  for (const attribute of options.scalingAttributes) {
    list.push({
      value: `scaling:${attribute}`,
      label: `${getStatLabel(attribute)} scaling`,
      defaultDirection: "desc",
    });
  }
  for (const attribute of options.requirementAttributes) {
    list.push({
      value: `requirement:${attribute}`,
      label: `${getStatLabel(attribute)} requirement`,
      defaultDirection: "asc",
    });
  }
  return list;
}
