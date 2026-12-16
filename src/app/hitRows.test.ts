import { describe, expect, it } from "vitest";
import type { AttackResultHit, BuildResult, StepTimes } from "../engine/types.ts";
import { getHitRows, type HitTimings } from "./hitRows.ts";

const timings: HitTimings = {
  hits: true,
  cancel: true,
  roll: true,
  block: true,
  move: true,
  nextChain: true,
};

const hit = (damage: number) => ({ damage, status: {} } as unknown as AttackResultHit);
const resultOf = (attackSteps: AttackResultHit[][]) => ({ attackSteps } as unknown as BuildResult);
const stepTimes = (partial: Partial<StepTimes>) => ({ lead: 0, hits: [], ...partial } as StepTimes);

describe("getHitRows", () => {
  it("labels a step's hits step.hit, and a single hit by its step", () => {
    const { rows } = getHitRows(resultOf([[hit(1)], [hit(2), hit(3)]]), undefined, timings);
    expect(rows.map((row) => row.label)).toEqual(["1", "2.1", "2.2"]);
  });

  it("has a row without a hit for a step with no hits", () => {
    const { rows } = getHitRows(resultOf([[]]), undefined, timings);
    expect(rows).toHaveLength(1);
    expect(rows[0].hit).toBeUndefined();
  });

  it("times each hit from its step's start plus its time", () => {
    const times = [stepTimes({ hits: [0.5], cycle: 2 }), stepTimes({ hits: [0.25, 0.75] })];
    const { rows } = getHitRows(resultOf([[hit(1)], [hit(2), hit(3)]]), times, timings);
    expect(rows.map((row) => row.hitAt)).toEqual([0.5, 2.25, 2.75]);
  });

  it("puts a step's cancels on its last row only", () => {
    const times = [stepTimes({ hits: [0.1, 0.2], roll: 0.9, block: 0.8, move: 0.7 })];
    const { rows } = getHitRows(resultOf([[hit(1), hit(2)]]), times, timings);
    expect(rows.map((row) => row.roll)).toEqual([undefined, 0.9]);
    expect(rows.map((row) => row.block)).toEqual([undefined, 0.8]);
    expect(rows.map((row) => row.move)).toEqual([undefined, 0.7]);
  });
});
