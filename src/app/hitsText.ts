import type { AttackResultHit } from "../engine/types.ts";

/**
 * The results table's hits cell text, e.g. "312 | 315 | 150 + 160". The workers send this instead
 * of each hit (BuildResult attackStepsText): only the hits tooltip needs those, and it works out the
 * row's on the page when it's opened (see getAttackSteps).
 */

/** Rounded down (but not a float's error below a whole number) */
export function formatValue(value: number) {
  return Math.floor(value + 1e-9).toString();
}

/** Seconds without trailing zeros, e.g. "0.7s" */
export const formatSeconds = (seconds: number) => `${+seconds.toFixed(2)}s`;

/**
 * Damage over time is shown per tick over its interval like status buildup, e.g. "64/0.5s", or
 * just per tick if its interval isn't known (just 0 for ticks that only build up status, e.g.
 * Chilling Mist's cloud)
 */
export const formatHit = (hit: AttackResultHit) =>
  hit.damage === 0
    ? "0"
    : hit.tick
    ? `${formatValue(hit.damage)}/${hit.tickInterval ? formatSeconds(hit.tickInterval) : "tick"}`
    : formatValue(hit.damage);

/**
 * Damage of a percentage of the enemy's HP (e.g. black flame) follows the hit in parentheses. A hit
 * that isn't counted (e.g. Dragonform Flame's ground fire) is in parentheses, unless it hits instead
 * of the others (then it follows "or").
 */
function formatHitWithHpDamage(hit: AttackResultHit) {
  const text = formatHit(hit) + (hit.hpDamage ? ` (+${formatValue(hit.hpDamage.damage)})` : "");
  return hit.notCounted && !hit.instead ? `(${text})` : text;
}

/**
 * Hits that only do stance damage (e.g. War Cry's charged R2 ticks) are left out of the text, but
 * shown in the tooltip. Repeated hits are shown once with how many there are, e.g. "619 + 125×4". A
 * hit instead of the others follows them with "or", e.g. Golden Slam's "1584 or 1132".
 */
function formatStep(step: AttackResultHit[]) {
  if (!step.length) return "–";
  const damaging = step.filter((hit) => hit.damage > 0);
  const counts = new Map<string, { count: number; instead: boolean }>();
  for (const hit of damaging.length ? damaging : step) {
    const text = formatHitWithHpDamage(hit);
    const entry = counts.get(text);
    if (entry) entry.count++;
    else counts.set(text, { count: 1, instead: !!hit.instead });
  }
  return [...counts]
    .map(([text, { count, instead }], i) => {
      const separator = i === 0 ? "" : instead ? " or " : " + ";
      return separator + (count > 1 ? `${text}×${count}` : text);
    })
    .join("");
}

/** Each step's hits, kept on one line since wrapped chains are hard to read */
export function formatAttackSteps(steps: AttackResultHit[][]) {
  return steps.map(formatStep).join(" | ");
}
