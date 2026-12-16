import type { AttackPowerType, AttackResultHit, BuildResult } from "../engine/types.ts";
import { getChainTimes } from "./results.ts";
import type { TooltipTimings } from "./useAppState.ts";
import { statusTypes } from "./uiUtils.ts";
import { getAttackSteps } from "./workerPool.ts";

/** Which of the hits' timing columns are on (the tooltip timings setting) */
export type HitTimings = TooltipTimings;

/** Everything an attack's hits table shows, worked out from the result's hits and step times */
export function getHitRows(
  result: BuildResult,
  stepTimes: BuildResult["attackStepTimes"],
  timings: HitTimings,
) {
  const steps = getAttackSteps(result) ?? [];
  // When each step starts, from the start of the chain (as far as the steps' lengths are known),
  // or for a loop, from the press (after its opening)
  const opening = stepTimes?.[0]?.opening;
  const loop = !!stepTimes?.[0]?.loop;
  const stepStarts: (number | undefined)[] = [];
  let elapsed: number | undefined = opening ?? 0;
  for (const times of stepTimes ?? []) {
    stepStarts.push(elapsed);
    elapsed = elapsed != null && times.cycle != null ? elapsed + times.cycle : undefined;
  }
  // When the chain ends, and when the attack can actually start again, if sooner than its cycle
  const { chainTime, recastTime } = stepTimes ? getChainTimes(stepTimes) : {};
  const at = (stepIndex: number, time: number | undefined) =>
    stepStarts[stepIndex] != null && time != null ? stepStarts[stepIndex]! + time : undefined;
  // (a step without hits, e.g. Stamp's stamp, has a row of its own for its cancels)
  const hitRows = steps.flatMap((step, i) =>
    (step.length ? step : [undefined]).map((hit: AttackResultHit | undefined, j) => {
      const times = stepTimes?.[i];
      // Each hit's own time if known, or if the animations have as many, or else the step's first's
      const ownTimes = times?.hitTimes?.length === step.length ? times.hitTimes : undefined;
      const hitTime =
        times &&
        (ownTimes
          ? ownTimes[j]
          : times.hits.length === step.length
          ? times.hits[j]
          : j === 0
          ? times.hits[0]
          : null);
      return {
        step: i,
        hit,
        hitAt: hitTime != null ? at(i, hitTime) : undefined,
        // Projectiles' times are when they're created, or measured at one distance
        approximate: !!(ownTimes && times?.approximate?.[j]),
      };
    }),
  );
  type HitRow = typeof hitRows[number];
  // In order of when they hit (a hit without a time stays after the one before it), e.g. a
  // projectile landing after the next step's swing, for which hit each step's cancels go on
  let previousTime = -Infinity;
  const timedHitRows = hitRows
    .map((row, index) => {
      previousTime = row.hitAt ?? previousTime;
      return { row, time: previousTime, index };
    })
    .sort((a, b) => a.time - b.time || a.index - b.index);
  const hitsByTime = timedHitRows.map(({ row }) => row);
  // Each step's cancels, on its last hit to land before any later step's first (e.g. not on
  // Ghostflame Call's flames landing after the follow-up's swing), or on its first if none does
  const firstRows = new Map<number, number>();
  hitsByTime.forEach((row, index) => {
    if (!firstRows.has(row.step)) firstRows.set(row.step, index);
  });
  const lastRows = new Map<number, HitRow>();
  hitsByTime.forEach((row, index) => {
    const laterStep = Math.min(
      ...[...firstRows].filter(([step]) => step > row.step).map(([, first]) => first),
    );
    if (index < laterStep || !lastRows.has(row.step)) lastRows.set(row.step, row);
  });
  // Each step's early roll-outs (before its last hit, skipping the rest), on the last hit before
  // each
  const earlyRolls = new Map<HitRow, number>();
  stepTimes?.forEach((times, step) => {
    for (const time of times?.earlyRolls ?? []) {
      let before: HitRow | undefined;
      hitsByTime.forEach((row) => {
        if (row.step === step && row.hitAt != null && row.hitAt <= (at(step, time) ?? -Infinity)) {
          before = row;
        }
      });
      if (before != null && !earlyRolls.has(before)) earlyRolls.set(before, at(step, time)!);
    }
  });
  // Shown by step, each step's hits in the order they land, and numbered in that order ("step.hit"),
  // even when a step's hit lands after the next step's (Glintblade Phalanx's blades after its R2)
  const sortedHitRows = timedHitRows
    .sort((a, b) => a.row.step - b.row.step || a.time - b.time || a.index - b.index)
    .map(({ row }) => row);
  const hitNumbers = new Map<number, number>();
  const rows = sortedHitRows.map((row) => {
    const times = stepTimes?.[row.step];
    const last = lastRows.get(row.step) === row;
    const number = (hitNumbers.get(row.step) ?? 0) + 1;
    hitNumbers.set(row.step, number);
    return {
      ...row,
      label: steps[row.step].length > 1 ? `${row.step + 1}.${number}` : `${row.step + 1}`,
      earliest:
        last && times?.earliest
          ? { ...times.earliest, time: at(row.step, times.earliest.time) }
          : undefined,
      // (a window open since before the last hit shows only when it opens)
      roll:
        earlyRolls.get(row) ??
        (last && !times?.earlyRollStaysOpen ? at(row.step, times?.roll) : undefined),
      earlyRoll: earlyRolls.has(row),
      block: last ? at(row.step, times?.block) : undefined,
      move: last ? at(row.step, times?.move) : undefined,
    };
  });
  const showHitTimes = timings.hits && rows.some((row) => row.hitAt != null);
  const showEarliest = timings.cancel && rows.some((row) => row.earliest?.time != null);
  const showRoll = timings.roll && rows.some((row) => row.roll != null);
  const showBlock = timings.block && rows.some((row) => row.block != null);
  const showMove = timings.move && rows.some((row) => row.move != null);
  const showNextChain = timings.nextChain && chainTime != null;
  const statusTypesShown = [...statusTypes].filter(([statusType]) =>
    rows.some(({ hit }) => hit?.status[statusType]),
  );
  // Only attacks with projectiles, area attacks, etc. need a column saying which hits they are
  const showKind = rows.some(({ hit }) => hit?.kind);
  // Each step's stamina cost, on its first hit
  const showStaminaColumn = rows.some(({ hit }) => hit?.stamina != null);
  const hpDamageLabel = rows.find(({ hit }) => hit?.hpDamage)?.hit!.hpDamage!.label;
  return {
    rows,
    /** When each step starts, as for the rows' times (undefined once a step's length isn't known) */
    stepStarts,
    opening,
    loop,
    chainTime,
    recastTime,
    show: {
      hitTimes: showHitTimes,
      earliest: showEarliest,
      roll: showRoll,
      block: showBlock,
      move: showMove,
      nextChain: showNextChain,
      kind: showKind,
      stamina: showStaminaColumn,
    },
    statusTypesShown: statusTypesShown as [AttackPowerType, { label: string; icon: string }][],
    hpDamageLabel,
  };
}

export type HitRowsInfo = ReturnType<typeof getHitRows>;
export type HitRow = HitRowsInfo["rows"][number];
