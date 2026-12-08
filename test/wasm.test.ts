/**
 * The Rust engine (crates/, built to WASM by `npm run wasm`) gives the TS engine's results, run live
 * on inputs the saved fixtures don't have: every weapon at more upgrade levels and stat spreads, with
 * the real weapon objects (typed arrays and all) crossing into WASM as the app's workers will send
 * them. Skipped when the WASM hasn't been built, so `npm test` works without a Rust toolchain.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import getWeaponAttack, { type Attributes, type Weapon } from "../src/calculator/calculator.ts";
import { optimizeBuild, type BuildRequest } from "../src/optimizer/build.ts";
import {
  getBreakdown,
  optimizeAttributes,
  type OptimizationCurve,
  type OptimizeOptions,
} from "../src/optimizer/optimizer.ts";
import { getAllocation, getAllocationCount } from "../src/optimizer/allocations.ts";
import { decodeRegulationData } from "../src/regulationData.ts";
import { FixtureWriter, differences, fixtureFiles, readFixtures } from "./fixtures.ts";
import { toNamedRequest } from "../src/app/workerPool.ts";
import type { NamedRequest } from "../src/optimizer/worker.ts";

const pkg = new URL("../crates/er-calc-wasm/pkg/", import.meta.url);
const built = existsSync(new URL("er_calc_wasm_bg.wasm", pkg));

interface ErCalcWasm {
  initSync(options: { module: BufferSource }): unknown;
  getWeaponAttacks(weapon: Weapon, options: unknown[]): unknown[];
  optimizeAttributes(options: OptimizeOptions): OptimizationCurve | null;
  getBreakdown(options: OptimizeOptions, leveled: Attributes): unknown;
  optimizeBuild(request: BuildRequest): unknown;
  optimizeBuildCached(request: NamedRequest): unknown;
  dpsCurves(requests: NamedRequest[]): (Float64Array | undefined)[];
  loadGameData(archive: Uint8Array): void;
}

async function loadWasm() {
  const wasm = (await import(
    /* @vite-ignore */ new URL("er_calc_wasm.js", pkg).href
  )) as ErCalcWasm;
  wasm.initSync({ module: readFileSync(new URL("er_calc_wasm_bg.wasm", pkg)) });
  return wasm;
}

/** Rust and V8 can differ in the last bit of e.g. `pow` */
const tolerance = 1e-9;

/** Below most requirements, maxed, balanced, leaning ones, and Strength that two handing takes past 99 */
const spreads: Attributes[] = [
  { str: 8, dex: 8, int: 8, fai: 8, arc: 8 },
  { str: 99, dex: 99, int: 99, fai: 99, arc: 99 },
  { str: 30, dex: 30, int: 30, fai: 30, arc: 30 },
  { str: 80, dex: 15, int: 9, fai: 12, arc: 7 },
  { str: 12, dex: 60, int: 45, fai: 9, arc: 25 },
  { str: 16, dex: 10, int: 20, fai: 70, arc: 55 },
  { str: 18, dex: 13, int: 7, fai: 40, arc: 99 },
  { str: 66, dex: 40, int: 31, fai: 25, arc: 11 },
];

describe.skipIf(!built)("Rust engine (WASM) matches TS", () => {
  it("getWeaponAttack", async () => {
    const wasm = await loadWasm();
    const weapons = decodeRegulationData(
      JSON.parse(
        readFileSync(new URL("../public/regulation-vanilla-v1.17.js", import.meta.url), "utf8"),
      ),
    );
    expect(weapons.length).toBeGreaterThan(1000);

    const encoder = new FixtureWriter();
    const found: string[] = [];
    for (const weapon of weapons) {
      const max = weapon.maxUpgradeLevel;
      const levels = [...new Set([0, 1, Math.floor(max / 2), max - 1, max])].filter(
        (level) => level >= 0 && level <= max,
      );
      const options = levels.flatMap((upgradeLevel) =>
        spreads.flatMap((attributes) =>
          [false, true].flatMap((twoHanding) => [
            { attributes, twoHanding, upgradeLevel },
            // Critical hits: two handing counts for requirements only, and a hit's own attack
            { attributes, twoHanding, upgradeLevel, noTwoHandingScaling: true },
            { attributes, twoHanding, upgradeLevel, baseAttack: { 0: 100, 2: 50, 7: 30 } },
          ]),
        ),
      );
      const actual = wasm.getWeaponAttacks(weapon, options);
      options.forEach((option, i) => {
        const expected = getWeaponAttack({ weapon, ...option });
        for (const difference of differences(
          encoder.encode(expected),
          encoder.encode(actual[i]),
          `[${JSON.stringify(option)}]`,
          tolerance,
        )) {
          found.push(`${weapon.name}  ${difference}`);
        }
      });
      if (found.length >= 20) break;
    }
    expect(found).toEqual([]);
  }, 120_000);

  // Every optimizeAttributes call the saved optimizeBuild requests make, given to both engines,
  // plus variants for the paths those calls don't reach: onlyLevels, spell scaling, and
  // Influence*CorrectRate on every scaling attribute from low stats (exhaustive and local searches).
  // Also getBreakdown at each curve's last allocation.
  it("optimizeAttributes and getBreakdown", async () => {
    const wasm = await loadWasm();
    const encoder = new FixtureWriter();
    const found: string[] = [];
    const counts: Record<string, number> = {};
    let calls = 0;
    let tsTime = 0;
    let wasmTime = 0;
    const check = (label: string, expected: unknown, actual: () => unknown) => {
      let result: unknown;
      try {
        result = actual();
      } catch (error) {
        result = `error: ${error}`;
      }
      for (const difference of differences(
        encoder.encode(expected),
        encoder.encode(result),
        "",
        tolerance,
      )) {
        if (found.length < 20) found.push(`${label}  ${difference}`);
      }
    };
    const compare = (label: string, options: OptimizeOptions, timed = false) => {
      let start = performance.now();
      const expected = optimizeAttributes(options);
      if (timed) tsTime += performance.now() - start;
      start = performance.now();
      let actual: unknown;
      try {
        actual = wasm.optimizeAttributes(options);
      } catch (error) {
        actual = `error: ${error}`;
      }
      if (timed) wasmTime += performance.now() - start;
      const kind = !expected ? "null" : expected.exact ? "exact" : "approximate";
      counts[kind] = (counts[kind] ?? 0) + 1;
      for (const difference of differences(
        encoder.encode(expected),
        encoder.encode(actual),
        "",
        tolerance,
      )) {
        if (found.length < 20) found.push(`${label}  ${difference}`);
      }
      return expected;
    };
    const lowStats = { str: 10, dex: 10, int: 10, fai: 10, arc: 10 };
    for (const file of [fixtureFiles.optimizer, fixtureFiles.optimizerTests]) {
      const records = readFixtures<{ label: string; request: BuildRequest }>(file);
      expect(records.length).toBeGreaterThan(0);
      for (const { label, request } of records) {
        optimizeBuild(request, (options) => {
          calls++;
          compare(`${label} [${calls}] onlyLevels`, { ...options, onlyLevels: 40 });
          if (calls % 10 === 0) {
            compare(`${label} [${calls}] spellScaling`, { ...options, objective: "spellScaling" });
          }
          if (calls % 25 === 0) {
            const { weapon } = options;
            const influenced: OptimizeOptions = {
              ...options,
              attributes: lowStats,
              weapon: {
                ...weapon,
                attackElementInfluence: Object.fromEntries(
                  Object.entries(weapon.attackElementCorrect).map(([type, correct]) => [
                    type,
                    Object.fromEntries(Object.keys(correct ?? {}).map((a) => [a, 0.9])),
                  ]),
                ),
              },
            };
            compare(`${label} [${calls}] influenced`, influenced);
            compare(`${label} [${calls}] influenced onlyLevels`, { ...influenced, onlyLevels: 60 });
          }
          const curve = compare(`${label} [${calls}]`, options, true);
          // The breakdown at the curve's last allocation
          const leveled = curve
            ? getAllocation(curve.allocations, getAllocationCount(curve.allocations) - 1)
            : options.attributes;
          check(`${label} [${calls}] breakdown`, getBreakdown(options, leveled), () =>
            wasm.getBreakdown(options, leveled),
          );
          return curve;
        });
      }
    }
    console.log(
      `optimizeAttributes: ${calls} calls, TS ${Math.round(tsTime)} ms, WASM ${Math.round(
        wasmTime,
      )} ms`,
      counts,
    );
    expect(calls).toBeGreaterThan(1000);
    expect(counts.approximate).toBeGreaterThan(0);
    expect(found).toEqual([]);
  }, 600_000);

  // Every saved optimizeBuild request (as sent to a worker), given to both engines
  it("optimizeBuild", async () => {
    const wasm = await loadWasm();
    const encoder = new FixtureWriter();
    const found: string[] = [];
    let requests = 0;
    let tsTime = 0;
    let wasmTime = 0;
    for (const file of [fixtureFiles.optimizer, fixtureFiles.optimizerTests]) {
      for (const { label, request } of readFixtures<{ label: string; request: BuildRequest }>(
        file,
      )) {
        requests++;
        let start = performance.now();
        const expected = optimizeBuild(request);
        tsTime += performance.now() - start;
        start = performance.now();
        let actual: unknown;
        try {
          actual = wasm.optimizeBuild(request);
        } catch (error) {
          actual = `error: ${error}`;
        }
        wasmTime += performance.now() - start;
        for (const difference of differences(
          encoder.encode(expected),
          encoder.encode(actual),
          "",
          tolerance,
        )) {
          if (found.length < 20) found.push(`${label}  ${difference}`);
        }
      }
    }
    console.log(
      `optimizeBuild: ${requests} requests, TS ${Math.round(tsTime)} ms, WASM ${Math.round(
        wasmTime,
      )} ms`,
    );
    expect(requests).toBeGreaterThan(2000);
    expect(found).toEqual([]);
  }, 600_000);

  // The worker's entry points (src/optimizer/worker.ts): every generated request, with its weapons by
  // name as the workers get them, twice through the WASM's curve cache, so the second pass finds
  // each curve cached, and every 10th's DPS curve. (Not the optimizer tests' requests: some change
  // a weapon without renaming it, which a name can't carry.)
  it("optimizeBuildCached and dpsCurves", async () => {
    const wasm = await loadWasm();
    wasm.loadGameData(readFileSync(new URL("../public/game-data.rkyv", import.meta.url)));
    const encoder = new FixtureWriter();
    const found: string[] = [];
    const records = [
      ...readFixtures<{ label: string; request: BuildRequest }>(fixtureFiles.optimizer),
    ];
    for (const pass of [1, 2]) {
      for (const { label, request } of records) {
        const actual = wasm.optimizeBuildCached(toNamedRequest(request)) as ReturnType<
          typeof optimizeBuild
        >;
        expect(actual.curve.values).toBeInstanceOf(Float64Array);
        for (const difference of differences(
          encoder.encode(optimizeBuild(request)),
          encoder.encode(actual),
          "",
          tolerance,
        )) {
          if (found.length < 20) found.push(`pass ${pass} ${label}  ${difference}`);
        }
      }
    }
    const dpsRequests = records.filter((_, i) => i % 10 === 0).map(({ request }) => request);
    const curves = wasm.dpsCurves(dpsRequests.map(toNamedRequest));
    expect(curves.filter((curve) => curve instanceof Float64Array).length).toBeGreaterThan(50);
    dpsRequests.forEach((request, i) => {
      const expected = optimizeBuild({ ...request, fast: false, dpsCurve: true }).curve.dps;
      for (const difference of differences(
        encoder.encode(expected),
        encoder.encode(curves[i]),
        "",
        tolerance,
      )) {
        if (found.length < 20) found.push(`dps ${request.weapon.name}  ${difference}`);
      }
    });
    expect(found).toEqual([]);
  }, 600_000);
});
