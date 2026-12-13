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
 * @param affinity the weapon's affinity, if it has one, which the name starts with unless Standard
 */
export function splitRowName(
  name: string,
  affinity: string | undefined,
  separator: string,
): RowParts {
  const [first, ...attack] = name.split(separator);
  // (the level is kept together with the name by a no-break space)
  const level = /^(.*) \+(\d+)$/.exec(first);
  const base = level ? level[1] : first;
  const prefix = affinity && affinity !== "Standard" ? `${affinity} ` : "";
  return {
    weapon: prefix && base.startsWith(prefix) ? base.slice(prefix.length) : base,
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

/** A row's attack without its grip ("2H R1" is "R1"), which the grip says instead */
export const withoutGrip = (attack: string) => attack.replace(/^[12]H\u00a0/, "");
