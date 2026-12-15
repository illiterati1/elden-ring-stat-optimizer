import { describe, expect, it } from "vitest";
import { packAllocations } from "../engine/allocations.ts";
import type { Attribute, Attributes } from "../engine/types.ts";
import {
  formatAddedPoints,
  formatGain,
  formatPathEnd,
  formatPlan,
  getGainScale,
  getLevelGains,
  getLevelPotentials,
  getPlanLines,
  getPlanSteps,
  summarizeGains,
  type PlanStep,
} from "./levelingPath.ts";

const base: Attributes = { str: 10, dex: 10, int: 9, fai: 9, arc: 7 };

/** A path from base raising the given stats one point a level */
function path(order: Attribute[], first = base) {
  const allocations = [first];
  for (const attribute of order) {
    const last = allocations[allocations.length - 1];
    allocations.push({ ...last, [attribute]: last[attribute] + 1 });
  }
  return packAllocations(allocations);
}

const repeat = (attribute: Attribute, n: number) => Array<Attribute>(n).fill(attribute);

describe("getPlanSteps", () => {
  it("merges consecutive levels into the same stat, with the level each run reaches", () => {
    const allocations = path([...repeat("dex", 10), ...repeat("str", 8), ...repeat("dex", 5)]);
    const steps = getPlanSteps({ startLevel: 20, allocations }, 100);
    expect(steps).toEqual([
      { attributes: ["dex"], to: { dex: 20 }, startLevel: 21, endLevel: 30 },
      { attributes: ["str"], to: { str: 18 }, startLevel: 31, endLevel: 38 },
      { attributes: ["dex"], to: { dex: 25 }, startLevel: 39, endLevel: 43 },
    ]);
    expect(formatPlan(base, base, 20, steps)).toBe(
      "Dex to 20 (level 30), then Str to 18 (level 38), then Dex to 25 (level 43).",
    );
  });

  it("merges a path that alternates stats into one step taking them in turn", () => {
    const alternating = Array.from({ length: 10 }, (_, i): Attribute => (i % 2 ? "dex" : "str"));
    const allocations = path([...repeat("dex", 5), ...alternating, ...repeat("arc", 3)]);
    const steps = getPlanSteps({ startLevel: 20, allocations }, 100);
    expect(steps).toEqual([
      { attributes: ["dex"], to: { dex: 15 }, startLevel: 21, endLevel: 25 },
      { attributes: ["str", "dex"], to: { str: 15, dex: 20 }, startLevel: 26, endLevel: 35 },
      { attributes: ["arc"], to: { arc: 10 }, startLevel: 36, endLevel: 38 },
    ]);
    expect(formatPlan(base, base, 20, steps)).toBe(
      "Dex to 15 (level 25), then Str and Dex in turn to 15 and 20 (level 35), then Arc to 10 (level 38).",
    );
  });

  it("merges longer runs taken in turn when there are more steps than wanted", () => {
    // Str and Dex in turns of 5, then Arc
    const turns = [0, 1, 2, 3].flatMap((i) => repeat(i % 2 ? "dex" : "str", 5));
    const allocations = path([...repeat("dex", 12), ...turns, ...repeat("arc", 10)]);
    expect(getPlanSteps({ startLevel: 20, allocations }, 100)).toHaveLength(6);
    expect(getPlanSteps({ startLevel: 20, allocations }, 100, 3)).toEqual([
      { attributes: ["dex"], to: { dex: 22 }, startLevel: 21, endLevel: 32 },
      { attributes: ["str", "dex"], to: { str: 20, dex: 32 }, startLevel: 33, endLevel: 52 },
      { attributes: ["arc"], to: { arc: 17 }, startLevel: 53, endLevel: 62 },
    ]);
    expect(getPlanSteps({ startLevel: 20, allocations }, 100, 1)).toHaveLength(1);
  });

  it("merges the shortest adjacent steps first, keeping long runs on a long path", () => {
    // Runs too long to merge as alternation, with the shortest pair in the middle
    const lengths = [20, 17, 20, 5, 6, 17, 20];
    const allocations = path(lengths.flatMap((n, i) => repeat(i % 2 ? "str" : "dex", n)));
    const steps = getPlanSteps({ startLevel: 1, allocations }, 713, 6);
    expect(steps.map((step) => step.attributes)).toEqual([
      ["dex"],
      ["str"],
      ["dex"],
      ["str", "dex"],
      ["str"],
      ["dex"],
    ]);
    expect(steps[3]).toEqual({
      attributes: ["str", "dex"],
      to: { str: 32, dex: 56 },
      startLevel: 59,
      endLevel: 69,
    });
  });

  it("stops at the stop level", () => {
    const allocations = path(repeat("dex", 10));
    expect(getPlanSteps({ startLevel: 20, allocations }, 24)).toEqual([
      { attributes: ["dex"], to: { dex: 14 }, startLevel: 21, endLevel: 24 },
    ]);
    expect(getPlanSteps({ startLevel: 20, allocations }, 20)).toEqual([]);
  });

  it("starts with the points that meet requirements", () => {
    const first = { ...base, str: 18 };
    const steps = getPlanSteps({ startLevel: 28, allocations: path(repeat("dex", 2), first) }, 99);
    expect(formatPlan(base, first, 28, steps)).toBe(
      "Str to 18 for the requirements (level 28), then Dex to 12 (level 30).",
    );
  });
});

describe("getPlanLines", () => {
  it("lists the requirements, then each step, by the level reached", () => {
    const first = { ...base, str: 18, dex: 12 };
    const allocations = path([...repeat("dex", 3), "str", "dex", "str", "dex"], first);
    const steps = getPlanSteps({ startLevel: 28, allocations }, 99);
    expect(getPlanLines(base, first, 28, steps)).toEqual([
      { level: 28, text: "Str to 18 and Dex to 12 for the requirements" },
      { level: 31, text: "Dex to 15" },
      { level: 35, text: "Str and Dex in turn to 20 and 17" },
    ]);
    expect(getPlanLines(base, base, 28, [])).toEqual([]);
  });
});

describe("getLevelPotentials", () => {
  const gains = [11, 12, 13].map((level) => ({ level, gain: 0, pastStop: false }));

  it("places each level's value between the values at 0% and 100%", () => {
    expect(getLevelPotentials(gains, [100, 150, 200, NaN], 10, { min: 100, max: 300 })).toEqual([
      0.25,
      0.5,
      null,
    ]);
  });

  it("has no line when the stats can't raise the value", () => {
    expect(getLevelPotentials(gains, [100, 100, 100, 100], 10, { min: 100, max: 100 })).toBe(
      undefined,
    );
    expect(getLevelPotentials(gains, [100, 100, 100, 100], 10, undefined)).toBe(undefined);
  });
});

describe("getGainScale", () => {
  const gains = (values: number[], pastStop = 0) =>
    values.map((gain, i) => ({ level: 10 + i, gain, pastStop: i >= values.length - pastStop }));

  it("scales to the biggest gain normally", () => {
    expect(getGainScale(gains([5, 5, 4, 4, 4, 3, 3, 3, 2, 2]))).toEqual({ max: 5, cap: 5 });
  });

  it("caps a few towering gains at 1.5 times the usual top", () => {
    expect(getGainScale(gains([40, 4, 4, 4, 3, 3, 3, 3, 2, 2]))).toEqual({ max: 40, cap: 6 });
  });

  it("doesn't cap a short chart", () => {
    expect(getGainScale(gains([40, 4, 3, 2]))).toEqual({ max: 40, cap: 40 });
  });
});

describe("formatAddedPoints", () => {
  it("lists points added, most first", () => {
    expect(formatAddedPoints(base, { ...base, str: 20, dex: 60 })).toBe(
      "Level Dex +50 and Str +10.",
    );
    expect(formatAddedPoints(base, base)).toBeNull();
  });
});

describe("getLevelGains", () => {
  it("ends levelsPastStop levels past the stop, on a curve that runs on", () => {
    const values = Array.from({ length: 100 }, (_, n) => 100 + n);
    const gains = getLevelGains(values, 10, 30);
    expect(gains[gains.length - 1]).toEqual({ level: 40, gain: 1, pastStop: true });
    expect(gains.filter((gain) => gain.pastStop)).toHaveLength(10);
  });

  it("is each level's value minus the one before, marking levels past the stop", () => {
    const gains = getLevelGains(Float64Array.of(100, 108, 115, 119, 121), 10, 12);
    expect(gains).toEqual([
      { level: 11, gain: 8, pastStop: false },
      { level: 12, gain: 7, pastStop: false },
      { level: 13, gain: 4, pastStop: true },
      { level: 14, gain: 2, pastStop: true },
    ]);
  });
});

describe("summarizeGains", () => {
  it("summarises gains up to the stop, step by step, merging steps that read the same", () => {
    const values = [100, 108, 115, 122, 126, 130, 132.5, 135, 136, 137];
    const gains = getLevelGains(values, 10, 17);
    const steps: PlanStep[] = [
      { attributes: ["dex"], to: { dex: 13 }, startLevel: 11, endLevel: 13 },
      { attributes: ["str"], to: { str: 12 }, startLevel: 14, endLevel: 15 },
      { attributes: ["dex"], to: { dex: 15 }, startLevel: 16, endLevel: 16 },
      { attributes: ["arc"], to: { arc: 10 }, startLevel: 17, endLevel: 19 },
    ];
    // Past the stop level (17), the gains of 1 aren't counted
    expect(summarizeGains(gains, steps)).toBe(
      "7–8 up to level 13, then 4 up to level 15, then 2.5",
    );
    // Without steps, it still splits where the gains drop (soft caps within a step)
    expect(summarizeGains(gains, [])).toBe("7–8 up to level 13, then 4 up to level 15, then 2.5");
    expect(summarizeGains([], steps)).toBe("");
  });

  it("splits a smooth decline more coarsely, to keep it short", () => {
    const values = [100];
    for (let n = 1; n <= 100; n++) values.push(values[n - 1] + 8 * 0.98 ** n);
    const summary = summarizeGains(getLevelGains(values, 10, 200), []);
    expect(summary.split(", then ").length).toBeLessThanOrEqual(6);
    expect(summary).toBe(
      "4.4–7.8 up to level 40, then 2.4–4.3 up to level 70, then 1.3–2.3 up to level 100, then 1.1–1.3",
    );
  });

  it("rounds gains of 10 or more to whole numbers", () => {
    expect(formatGain(12.6)).toBe("13");
    expect(formatGain(3.04)).toBe("3");
    expect(formatGain(-1)).toBe("0");
  });
});

describe("formatPathEnd", () => {
  it("names the path's stats that differ from the row's, or is null when they match", () => {
    expect(formatPathEnd({ ...base, dex: 60, str: 18 }, { ...base, dex: 63, str: 15 }, 59)).toBe(
      "Ends at Str 18 and Dex 60; the row shows the best stats for level 59.",
    );
    expect(formatPathEnd(base, base, 59)).toBeNull();
  });
});

describe("NaN values", () => {
  it("count as no gain", () => {
    const gains = getLevelGains([100, NaN, 110], 10, 20);
    expect(gains.map((gain) => gain.gain)).toEqual([0, 0]);
    expect(summarizeGains(gains, [])).toBe("0");
    expect(formatGain(NaN)).toBe("0");
  });
});
