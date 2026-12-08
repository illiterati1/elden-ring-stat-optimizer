/**
 * The workers get requests with their weapons by name and look the weapons up in their own game
 * data: optimizeBuildNamed (the WASM, with public/game-data.rkyv loaded) on saved optimizeBuild
 * requests whose weapons are the game data's gives the saved results
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import * as engine from "../crates/er-calc-wasm/pkg/er_calc_wasm.js";
import type { BuildRequest, BuildResult } from "../src/optimizer/build.ts";
import { toNamedRequest } from "../src/app/workerPool.ts";
import { FixtureWriter, differences, fixtureFiles, readFixtures } from "./fixtures.ts";

/** Rust and V8 can differ in the last bit of e.g. `pow` */
const tolerance = 1e-9;

/** How many requests to check, spread out over the saved ones */
const count = 50;

beforeAll(() => {
  const pkg = new URL("../crates/er-calc-wasm/pkg/", import.meta.url);
  engine.initSync({ module: readFileSync(new URL("er_calc_wasm_bg.wasm", pkg)) });
  engine.loadGameData(readFileSync(new URL("../public/game-data.rkyv", import.meta.url)));
});

describe("requests with weapons by name", () => {
  it("give the saved results for the game data's weapons", () => {
    // The generated requests (test/cases.ts), whose weapons are the game data's (ranged ones with
    // their ammunition). (Saved with only the levels they use, as levelOverrides, so that can't tell
    // them from the optimizer tests' own weapons: those can't go by name.)
    const records = readFixtures<{ label: string; request: BuildRequest; result: BuildResult }>(
      fixtureFiles.optimizer,
    );
    expect(records.length).toBeGreaterThan(count);
    const step = Math.floor(records.length / count);
    const picked = records.filter((_, i) => i % step === 0).slice(0, count);
    const encoder = new FixtureWriter();
    const found = picked.flatMap(({ label, request, result }) =>
      differences(
        encoder.encode(result),
        encoder.encode(engine.optimizeBuildNamed(toNamedRequest(request))),
        "",
        tolerance,
      ).map((difference) => `${label}  ${difference}`),
    );
    expect(picked).toHaveLength(count);
    expect(found).toEqual([]);
  });

  it("throw for a weapon name that isn't the game data's", () => {
    const [{ request }] = readFixtures<{ request: BuildRequest }>(fixtureFiles.optimizer);
    expect(() => engine.optimizeBuildNamed({ ...toNamedRequest(request), weapon: "Nope" })).toThrow(
      "no weapon named Nope",
    );
  });
});
