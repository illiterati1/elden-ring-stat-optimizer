import { getAllocation, getAllocationCount } from "../engine/allocations.ts";
import { allAttributes, type Attribute, type Attributes } from "../engine/types.ts";
import { getStatLabel } from "./uiUtils.ts";

/**
 * One step of a leveling plan: points into one stat over consecutive levels, or into a few stats
 * taken in turn (a path that alternates between them a point or two at a time)
 */
export interface PlanStep {
  /** The stats raised, in the order first raised */
  attributes: Attribute[];
  /** Each raised stat's value at the end of the step */
  to: Partial<Attributes>;
  /** The level of the step's first point */
  startLevel: number;
  /** The level reached at its end */
  endLevel: number;
}

/**
 * Runs this short or shorter always merge: consecutive ones become one step that raises their stats
 * in turn, so a path that alternates a point or two at a time doesn't become a step per level
 */
const shortRun = 2;

/** @returns the number of levels a step spans */
const stepLength = (step: PlanStep) => step.endLevel - step.startLevel + 1;

/**
 * @param curve a no-respec path's allocations (each adding one point to the one before), from its
 * start level
 * @param stopLevel where leveling stops; points after it aren't planned
 * @param maxSteps the most steps wanted: while there are more, the adjacent pair spanning the fewest
 * levels merges (on a tie, the pair adding the fewest stats, then the earliest), so long runs stay
 * their own steps
 * @returns the path compressed into steps: consecutive levels into the same stat merge, and runs of
 * short alternating runs merge into one step
 */
export function getPlanSteps(
  curve: { startLevel: number; allocations: Uint8Array },
  stopLevel: number,
  maxSteps = Infinity,
): PlanStep[] {
  const count = getAllocationCount(curve.allocations);
  const last = Math.min(stopLevel - curve.startLevel, count - 1);
  // Single-stat runs first
  const runs: { attribute: Attribute; to: number; startLevel: number; endLevel: number }[] = [];
  let previous = count > 0 ? getAllocation(curve.allocations, 0) : undefined;
  for (let n = 1; n <= last; n++) {
    const allocation = getAllocation(curve.allocations, n);
    const level = curve.startLevel + n;
    // A path step adds one point; if one ever adds more, each raised stat counts at this level
    for (const attribute of allAttributes) {
      if (allocation[attribute] <= previous![attribute]) continue;
      const run = runs[runs.length - 1];
      if (run && run.attribute === attribute) {
        run.to = allocation[attribute];
        run.endLevel = level;
      } else {
        runs.push({ attribute, to: allocation[attribute], startLevel: level, endLevel: level });
      }
    }
    previous = allocation;
  }
  const steps: PlanStep[] = [];
  let merging = false; // the last step is made of short runs
  for (const run of runs) {
    const short = run.endLevel - run.startLevel + 1 <= shortRun;
    const step = steps[steps.length - 1];
    if (short && step && merging) {
      if (!step.attributes.includes(run.attribute)) step.attributes.push(run.attribute);
      step.to[run.attribute] = run.to;
      step.endLevel = run.endLevel;
    } else {
      steps.push({
        attributes: [run.attribute],
        to: { [run.attribute]: run.to },
        startLevel: run.startLevel,
        endLevel: run.endLevel,
      });
      merging = short;
    }
  }
  while (steps.length > Math.max(maxSteps, 1)) {
    let best = 0;
    let bestLength = Infinity;
    let bestAdded = Infinity;
    for (let i = 0; i + 1 < steps.length; i++) {
      const length = stepLength(steps[i]) + stepLength(steps[i + 1]);
      const added = steps[i + 1].attributes.filter((a) => !steps[i].attributes.includes(a)).length;
      if (length < bestLength || (length === bestLength && added < bestAdded)) {
        best = i;
        bestLength = length;
        bestAdded = added;
      }
    }
    const [first, second] = steps.splice(best, 2);
    steps.splice(best, 0, {
      attributes: [
        ...first.attributes,
        ...second.attributes.filter((a) => !first.attributes.includes(a)),
      ],
      to: { ...first.to, ...second.to },
      startLevel: first.startLevel,
      endLevel: second.endLevel,
    });
  }
  return steps;
}

const statName = (attribute: Attribute) => getStatLabel(attribute).slice(0, 3);

/** @returns a list joined with commas and a final "and" */
function joinAnd(items: string[]) {
  return items.length <= 2
    ? items.join(" and ")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** @returns a step's stats in words, e.g. "Dex to 20" or "Str and Dex in turn to 30 and 28" */
export function formatStepStats({ attributes, to }: PlanStep) {
  return attributes.length === 1
    ? `${statName(attributes[0])} to ${to[attributes[0]]}`
    : `${joinAnd(attributes.map(statName))} in turn to ${joinAnd(
        attributes.map((attribute) => `${to[attribute]}`),
      )}`;
}

/** @returns a step in words, e.g. "Dex to 20 (level 16)" or "Str and Dex in turn to 30 and 28 (level 50)" */
export function formatPlanStep(step: PlanStep) {
  return `${formatStepStats(step)} (level ${step.endLevel})`;
}

/** A line of a leveling plan: what to raise, by the level it reaches */
export interface PlanLine {
  level: number;
  text: string;
}

/**
 * @param start the stats before leveling
 * @param first the path's first allocation (its start level's, after meeting requirements)
 * @returns the plan as lines, e.g. level 20 "Str to 18 for the requirements", level 42 "Dex to 40"
 */
export function getPlanLines(
  start: Attributes,
  first: Attributes,
  startLevel: number,
  steps: readonly PlanStep[],
): PlanLine[] {
  const raised = allAttributes.filter((attribute) => first[attribute] > start[attribute]);
  return [
    ...(raised.length > 0
      ? [
          {
            level: startLevel,
            text: `${joinAnd(
              raised.map((attribute) => `${statName(attribute)} to ${first[attribute]}`),
            )} for the requirements`,
          },
        ]
      : []),
    ...steps.map((step) => ({ level: step.endLevel, text: formatStepStats(step) })),
  ];
}

/**
 * @returns the plan in words, e.g. "Str to 18 for the requirements (level 20), then Dex to 40
 * (level 42), then …"
 */
export function formatPlan(
  start: Attributes,
  first: Attributes,
  startLevel: number,
  steps: readonly PlanStep[],
) {
  const lines = getPlanLines(start, first, startLevel, steps);
  if (lines.length === 0) return "";
  const text = lines.map(({ level, text }) => `${text} (level ${level})`).join(", then ");
  return `${text[0].toUpperCase()}${text.slice(1)}.`;
}

/**
 * @returns the stat raised most between two allocations (the first in stat order on a tie), or null
 * if none is raised
 */
export function getRaisedStat(before: Attributes, after: Attributes): Attribute | null {
  let best: Attribute | null = null;
  let bestPoints = 0;
  for (const attribute of allAttributes) {
    const points = after[attribute] - before[attribute];
    if (points > bestPoints) {
      best = attribute;
      bestPoints = points;
    }
  }
  return best;
}

/**
 * @returns the final stats as points added, e.g. "Level Dex +50 and Str +10.", biggest first, or
 * null if none are added
 */
export function formatAddedPoints(start: Attributes, final: Attributes) {
  const added = allAttributes
    .map((attribute) => ({ attribute, points: final[attribute] - start[attribute] }))
    .filter(({ points }) => points > 0)
    .sort((a, b) => b.points - a.points);
  return added.length > 0
    ? `Level ${joinAnd(added.map(({ attribute, points }) => `${statName(attribute)} +${points}`))}.`
    : null;
}

/** The value gained by one level */
export interface LevelGain {
  /** The level reached */
  level: number;
  /** Its value minus the level before's */
  gain: number;
  /** It's past where leveling stops */
  pastStop: boolean;
}

/** How many levels past the stop the gains run on, as the chart's range does by default */
export const levelsPastStop = 10;

/**
 * @param values the value at each level from startLevel (a curve's or a path's)
 * @returns the value gained at each level after the first, up to levelsPastStop levels past the
 * stop level, marking those past it
 */
export function getLevelGains(
  values: ArrayLike<number>,
  startLevel: number,
  stopLevel: number,
): LevelGain[] {
  const gains: LevelGain[] = [];
  const end = Math.min(values.length, stopLevel + levelsPastStop - startLevel + 1);
  for (let n = 1; n < end; n++) {
    const level = startLevel + n;
    const gain = values[n] - values[n - 1];
    // (a missing value counts as no gain)
    gains.push({ level, gain: Number.isFinite(gain) ? gain : 0, pastStop: level > stopLevel });
  }
  return gains;
}

/**
 * @returns the potential of each gain's level (1 = 100%), from the values at each level, or
 * undefined if there's no range to measure it in (an attack the stats can't raise)
 */
export function getLevelPotentials(
  gains: readonly LevelGain[],
  values: ArrayLike<number>,
  startLevel: number,
  range: { min: number; max: number } | undefined,
): (number | null)[] | undefined {
  if (!range || range.max - range.min <= 1e-9) return undefined;
  return gains.map(({ level }) => {
    const value = values[level - startLevel];
    return Number.isFinite(value) ? (value - range.min) / (range.max - range.min) : null;
  });
}

/**
 * The height the gain bars scale to: the biggest gain, or if a few gains tower over the rest (e.g.
 * the level a requirement is met), a cap that keeps the others readable, the taller bars cut short
 */
export function getGainScale(gains: readonly LevelGain[]) {
  const values = gains
    .filter((gain) => !gain.pastStop)
    .map((gain) => Math.max(0, gain.gain))
    .sort((a, b) => a - b);
  const max = Math.max(...gains.map((gain) => gain.gain), 0);
  // (a short chart has too few bars to tell the usual from the outliers)
  if (values.length < 8) return { max, cap: max };
  const usual = values[Math.floor(0.9 * (values.length - 1))];
  return { max, cap: usual > 0 && max > usual * 3 ? usual * 1.5 : max };
}

/** @returns a gain rounded for reading: whole numbers, or one decimal under 10 */
export function formatGain(gain: number) {
  const value = Number.isFinite(gain) ? Math.max(0, gain) : 0;
  return value < 10 ? `${+value.toFixed(1)}` : `${Math.round(value)}`;
}

/** The most parts a summary of gains is split into, before it's split more coarsely */
const maxSummaryParts = 6;

/**
 * @param steps where the plan's steps end: the gains are split there, and also where they change by
 * more than a ratio (the smallest that keeps the summary short), so a soft cap within a step shows
 * @returns the gains up to the stop level in words, e.g. "7–8 up to level 20, then 4 up to level
 * 30, then 2–3", merging neighbouring parts that read the same
 */
export function summarizeGains(gains: readonly LevelGain[], steps: readonly PlanStep[]) {
  const shown = gains.filter((gain) => !gain.pastStop);
  if (shown.length === 0) return "";
  const stepEnds = new Set(steps.map((step) => step.endLevel));
  let parts: { range: string; endLevel: number }[] = [];
  for (const ratio of [1.35, 1.8, 3, Infinity]) {
    parts = [];
    let min = Infinity;
    let max = -Infinity;
    const close = (endLevel: number) => {
      const low = formatGain(min);
      const high = formatGain(max);
      const range = low === high ? low : `${low}–${high}`;
      const previous = parts[parts.length - 1];
      if (previous && previous.range === range) previous.endLevel = endLevel;
      else parts.push({ range, endLevel });
    };
    shown.forEach(({ gain: raw, level }, i) => {
      const gain = Math.max(0, raw);
      const newMin = Math.min(min, gain);
      const newMax = Math.max(max, gain);
      // (gains within a tenth of each other always read as one range)
      if (
        i > 0 &&
        (stepEnds.has(level - 1) || (newMax > newMin * ratio && newMax - newMin > 0.1))
      ) {
        close(level - 1);
        min = max = gain;
      } else {
        min = newMin;
        max = newMax;
      }
    });
    close(shown[shown.length - 1].level);
    if (parts.length <= maxSummaryParts) break;
  }
  return parts
    .map(({ range, endLevel }, i) =>
      i < parts.length - 1 ? `${range} up to level ${endLevel}` : range,
    )
    .join(", then ");
}

/**
 * @param pathEnd the path's leveled stats at the stop level
 * @param shown the row's stats (the best at that level, which can move points)
 * @returns a line saying where the path ends, if it isn't at the row's stats, e.g. "Ends at Dex 60
 * and Str 18; the row shows the best stats for level 59.", or null
 */
export function formatPathEnd(pathEnd: Attributes, shown: Attributes, level: number) {
  const differ = allAttributes.filter((attribute) => pathEnd[attribute] !== shown[attribute]);
  if (differ.length === 0) return null;
  const stats = differ.map((attribute) => `${statName(attribute)} ${pathEnd[attribute]}`);
  return `Ends at ${joinAnd(stats)}; the row shows the best stats for level ${level}.`;
}
