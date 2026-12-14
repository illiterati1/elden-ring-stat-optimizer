/** A row's name split into the choices that make it up, each its own column */
export interface RowParts {
  /** The weapon's name alone */
  weapon: string;
  /** The affinity ("Keen"), or "–" for a weapon without one */
  affinity: string;
  /** The upgrade level as the name shows it, e.g. "+25", or +10 for a somber weapon */
  upgrade: string;
  /** The attack or skill, with its grip if the name has it, e.g. "2H R1"; empty if it has none */
  attack: string;
}

/**
 * @param name a row's name: the weapon with its upgrade level, then after the separator its attack
 * @param affinity the weapon's affinity, if it has one
 * @param baseWeaponName the weapon's name without its affinity, from the game data (the affinity
 * isn't always the name's first word: "Bandit's Heavy Curved Sword"); without it, an affinity the
 * name starts with is taken off
 */
export function splitRowName(
  name: string,
  affinity: string | undefined,
  separator: string,
  baseWeaponName?: string,
): RowParts {
  const [first, ...attack] = name.split(separator);
  // (the level is kept together with the name by a no-break space)
  const level = /^(.*)\u00a0\+(\d+)$/.exec(first);
  const base = level ? level[1] : first;
  const prefix = affinity && affinity !== "Standard" ? `${affinity} ` : "";
  return {
    weapon:
      baseWeaponName ?? (prefix && base.startsWith(prefix) ? base.slice(prefix.length) : base),
    affinity: affinity ?? "–",
    upgrade: level ? `+${level[2]}` : "",
    attack: attack.join(separator),
  };
}

/**
 * What the Weapon column shows, to sort by: the name without its upgrade level, attack, and
 * affinity (read from the name's first word, so a weapon whose own name starts with an affinity's,
 * e.g. the Heavy Crossbow, sorts under its second word)
 */
export function weaponSortName(name: string, separator: string, affinities: readonly string[]) {
  const first = name.split(separator)[0].replace(/\u00a0\+\d+$/, "");
  const affinity = affinities.find((text) => first.startsWith(`${text} `));
  return affinity ? first.slice(affinity.length + 1) : first;
}

import type { GroupBy } from "./rowGroups.ts";

/** A row's grip label before its attack: 1H, 2H, or both for a row the same either way */
const gripPrefix = /^(1H\/2H|[12]H)\u00a0/;

/** A row's attack without its grip ("2H R1" is "R1"), which the grip says instead */
export const withoutGrip = (attack: string) => attack.replace(gripPrefix, "");

/**
 * What the table's Attack column is decided by: the attack without its grip, then "|" and the grip
 * the row really has, or both for a row the same either way (e.g. "R1|2H", "R2|1H/2H")
 */
export function attackKey(attack: string, twoHanding: boolean) {
  const grip = gripPrefix.exec(attack)?.[1];
  return `${withoutGrip(attack)}|${grip === "1H/2H" ? grip : twoHanding ? "2H" : "1H"}`;
}

/** The value of a row's choice that it's grouped by: attacks without their grips */
export const groupValue = (parts: RowParts, groupBy: Exclude<GroupBy, "none">) =>
  groupBy === "attack" ? withoutGrip(parts.attack) : parts[groupBy];
