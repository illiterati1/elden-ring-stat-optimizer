import type { LimitReason } from "../engine/types.ts";
import type { SectionId } from "./Section.tsx";
import { sharedOutcome } from "./results.ts";

/** A piece of the assumptions sentence: plain text, or a value that opens the panel setting it */
export interface Segment {
  text: string;
  /** The panel that sets the value, if it's a value */
  section?: SectionId;
  /** Says which settings the value opens */
  title?: string;
}

/** How each reason for stopping reads: what comes before it, and the part that's a value */
const stopPhrases: Record<LimitReason, { lead: string; text: string; linked: boolean }> = {
  maxLevels: { lead: "stopped by ", text: "the level limit", linked: true },
  minGainPerLevel: { lead: "stopped by ", text: "the minimum gain per level", linked: true },
  minRelativeGainPerLevel: {
    lead: "stopped by ",
    text: "the minimum % gain per level",
    linked: true,
  },
  runeBudget: { lead: "stopped by ", text: "the rune budget", linked: true },
  targetValue: { lead: "stopped on ", text: "reaching the target", linked: true },
  targetPotential: { lead: "stopped on ", text: "reaching the target potential", linked: true },
  minPotentialPerRemainingLevel: {
    lead: "stopped by ",
    text: "the minimum potential left per level",
    linked: true,
  },
  maxedOut: { lead: "stopped when ", text: "more levels add nothing", linked: false },
  assumed: { lead: "using ", text: "assumed stats", linked: false },
};

/** What one table row (live or pinned) was worked out with, as far as the sentence tells it */
export interface RowAssumption {
  /** False for a row without a result, which has nothing to tell */
  applicable: boolean;
  finalLevel: number;
  levels: number;
  reason: LimitReason;
  /** The level the optimizer started from (the planned stats' level) */
  planLevel?: number;
  /** The level of the character's current stats */
  startLevel?: number;
  /** The affinity ("Keen"), "–" if the weapon has none */
  affinity?: string;
  /** The attack column's text: the attack with its grip if the name has it (empty if none) */
  attackColumn?: string;
  /** The row's attack or skill, e.g. "R1 chain", if the objective has one */
  attack?: string;
  /** How a chain's steps are combined; null if the attack isn't a chain */
  chain?: { sum: boolean; weight: number } | null;
  /** The grip the row really has (a weapon that can't be two handed is one handed) */
  twoHanding?: boolean;
  /** The weapon's upgrade level on its own scale (+10 for a somber weapon) */
  upgradeLevel?: number;
  /** Names of the buffs picked */
  buffs?: readonly string[];
  /** The enemy picked, with its NG+ level; the name is undefined without one */
  enemy?: { name?: string; ngPlus: number; customDefenses: boolean };
  /**
   * The no-respec path loses value against the best stats (see formatNoRespecGap); undefined
   * without the No respec column or a path
   */
  noRespecLoss?: boolean;
}

const titles = {
  character: "Opens the Character settings",
  limits: "Opens the settings for when to stop leveling",
  weapon: "Opens the Weapon settings",
  buffs: "Opens the Buffs settings",
  enemy: "Opens the Enemy settings",
} as const;

function value(text: string, section: keyof typeof titles): Segment {
  return { text, section, title: titles[section] };
}

function joinNames(names: readonly string[]) {
  if (names.length <= 2) return names.join(" and ");
  return `${names.length} buffs`;
}

/** @returns what every applicable row has for a field, or undefined if any lacks it or they differ */
function shared<T>(rows: readonly RowAssumption[], pick: (row: RowAssumption) => T | undefined) {
  let first: T | undefined;
  let firstJson = "";
  rows.forEach((row, i) => {
    const picked = pick(row);
    const json = JSON.stringify(picked) ?? "";
    if (i === 0) {
      first = picked;
      firstJson = json;
    } else if (json !== firstJson) {
      first = undefined;
    }
    if (picked === undefined) first = undefined;
  });
  return first;
}

/**
 * The settings that apply to every row but aren't in the table, as the sentences that tell them:
 * each is a list of segments. A phrase is only there if it's true for every applicable row (each
 * live or pinned row has its own settings), so the level and the reason for stopping are here
 * exactly when the table hides their columns.
 * @returns no sentences if no row has a result
 */
export function getAssumptions(allRows: readonly RowAssumption[]): Segment[][] {
  const rows = allRows.filter((row) => row.applicable);
  if (rows.length === 0) return [];
  const outcome = sharedOutcome(rows);
  const planLevel = shared(rows, (row) => row.planLevel);
  const startLevel = shared(rows, (row) => row.startLevel);

  // From level, to level, stopped by
  const first: Segment[] = [];
  if (planLevel != null) {
    first.push({ text: "From " }, value(`level ${planLevel}`, "character"));
    if (startLevel != null && planLevel !== startLevel) {
      first.push({ text: ` (planned; now level ${startLevel})` });
    }
  }
  if (outcome.finalLevel != null) {
    first.push(
      { text: first.length ? " to " : "To level " },
      value(String(outcome.finalLevel), "limits"),
    );
  }
  if (outcome.reason != null) {
    const { lead, text, linked } = stopPhrases[outcome.reason];
    const lead2 = first.length ? `, ${lead}` : lead;
    first.push({ text: lead2 }, linked ? value(text, "limits") : { text });
  }
  // Said where the table hides the No respec column for showing nothing lost
  if (first.length && shared(rows, (row) => row.noRespecLoss) === false) {
    first.push({ text: "; no respec needed" });
  }
  if (first.length) first.push({ text: "." });

  const items: Segment[][] = [];
  const affinity = shared(rows, (row) => row.affinity);
  // (Standard goes unsaid: it is what a weapon is without an affinity)
  if (affinity != null && affinity !== "–" && affinity !== "Standard")
    items.push([value(`${affinity} affinity`, "weapon")]);
  const attack = shared(rows, (row) => row.attack);
  if (attack != null) items.push([value(attack, "weapon")]);
  const chain = shared(rows, (row) => row.chain ?? undefined);
  if (chain) {
    items.push([
      value(chain.sum ? "chain steps summed" : `chain steps weighted ${chain.weight}`, "weapon"),
    ]);
  }
  const twoHanding = shared(rows, (row) => row.twoHanding);
  if (twoHanding != null) {
    items.push([value(twoHanding ? "two-handed" : "one-handed", "weapon")]);
  }
  const upgradeLevel = shared(rows, (row) => row.upgradeLevel);
  if (upgradeLevel != null) items.push([{ text: "at " }, value(`+${upgradeLevel}`, "weapon")]);
  const buffs = shared(rows, (row) => row.buffs);
  if (buffs) {
    items.push([
      { text: "with " },
      value(buffs.length === 0 ? "no buffs" : joinNames(buffs), "buffs"),
    ]);
  }
  const enemy = shared(rows, (row) => row.enemy);
  if (enemy) {
    items.push([
      { text: "against " },
      enemy.name != null
        ? value(enemy.name + (enemy.ngPlus > 0 ? ` in NG+${enemy.ngPlus}` : ""), "enemy")
        : value(enemy.customDefenses ? "custom defenses" : "no enemy", "enemy"),
    ]);
  }

  const second: Segment[] = [];
  items.forEach((item, i) => {
    if (i > 0) second.push({ text: ", " });
    second.push(...item);
  });
  if (second.length) second.push({ text: "." });

  // Each sentence starts with a capital
  return [first, second]
    .filter((sentence) => sentence.length > 0)
    .map(([start, ...rest]) => [
      { ...start, text: start.text[0].toUpperCase() + start.text.slice(1) },
      ...rest,
    ]);
}

/**
 * Which of the choice columns the rows need: one only appears if the applicable rows differ in it,
 * the same rows and values the sentence tells when they don't
 */
export function getChoiceColumns(allRows: readonly RowAssumption[]) {
  const rows = allRows.filter((row) => row.applicable);
  const differ = (pick: (row: RowAssumption) => unknown) =>
    new Set(rows.map((row) => JSON.stringify(pick(row)))).size > 1;
  return {
    affinity: differ((row) => row.affinity),
    upgrade: differ((row) => row.upgradeLevel),
    attack: differ((row) => row.attackColumn),
    // (not a choice, but hidden the same way: only shown if some row loses by never respeccing)
    noRespec: rows.some((row) => row.noRespecLoss),
  };
}
