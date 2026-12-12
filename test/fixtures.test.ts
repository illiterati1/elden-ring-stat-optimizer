/**
 * The Rust engine through the WASM (as the workers run it) gives the saved engine outputs
 * (test/fixtures.ts) on the saved inputs: getWeaponAttack for every weapon, and optimizeBuild on
 * the generated requests and the optimizer tests' (with whole weapons, and by name through the
 * workers' curve cache). After an intended change, rewrite the outputs with `npm run fixtures`.
 */
import { describe, expect, it } from "vitest";
import * as wasm from "../crates/er-calc-wasm/pkg/er_calc_wasm.js";
import type { Weapon } from "../src/calculator/calculator.ts";
import type { BuildRequest } from "../src/optimizer/build.ts";
import { FixtureWriter, differences, fixtureFiles, readFixtures } from "./fixtures.ts";
import { toNamedRequest } from "./toNamedRequest.ts";

const encoder = new FixtureWriter();

/** Rust and V8 can differ in the last bit of e.g. `pow` */
const tolerance = 1e-9;

/** @returns the call's result, or `"error: …"` with what it threw */
function attempt(run: () => unknown) {
  try {
    return run();
  } catch (error) {
    return `error: ${error}`;
  }
}

/** Checks every record, listing the first differences found */
function check<T extends { label: string }>(records: T[], compare: (record: T) => string[]) {
  expect(records.length).toBeGreaterThan(1000);
  const found: string[] = [];
  for (const record of records) {
    for (const difference of compare(record)) found.push(`${record.label}  ${difference}`);
    if (found.length >= 20) break;
  }
  expect(found).toEqual([]);
}

type BuildRecord = { label: string; request: BuildRequest; result: unknown };

const compareBuild = ({ request, result }: BuildRecord) =>
  differences(
    encoder.encode(result),
    encoder.encode(attempt(() => wasm.optimizeBuild(request))),
    "",
    tolerance,
  );

describe("saved outputs", () => {
  it("getWeaponAttack", () => {
    type Record = {
      label: string;
      weapon: Weapon;
      cases: { request: object; result: unknown }[];
    };
    check(readFixtures<Record>(fixtureFiles.calculator), ({ weapon, cases }) => {
      const actual = wasm.getWeaponAttacks(
        weapon,
        cases.map(({ request }) => request),
      ) as unknown[];
      return cases.flatMap(({ result }, i) =>
        differences(encoder.encode(result), encoder.encode(actual[i]), `[${i}]`, tolerance),
      );
    });
  }, 120_000);

  it("optimizeBuild on generated requests", () => {
    check(readFixtures<BuildRecord>(fixtureFiles.optimizer), compareBuild);
  }, 600_000);

  it("optimizeBuild on optimizer.test.ts's requests", () => {
    check(readFixtures<BuildRecord>(fixtureFiles.optimizerTests), compareBuild);
  }, 600_000);

  // The workers' entry point: the generated requests with their weapons by name (looked up in the
  // engine's game data), twice through the curve cache, so the second pass finds each curve
  // cached. (Not the optimizer tests' requests: some change a weapon without renaming it, which a
  // name can't carry.)
  it("optimizeBuildCached on generated requests, by name", () => {
    const records = readFixtures<BuildRecord>(fixtureFiles.optimizer);
    for (const pass of [1, 2]) {
      check(records, ({ request, result }) =>
        differences(
          encoder.encode(result),
          encoder.encode(attempt(() => wasm.optimizeBuildCached(toNamedRequest(request)))),
          `pass ${pass}`,
          tolerance,
        ),
      );
    }
  }, 600_000);
});
