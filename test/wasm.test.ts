/**
 * The Rust engine (crates/, built to WASM by `npm run wasm`) gives the TS engine's results, run live
 * on inputs the saved fixtures don't have: every weapon at more upgrade levels and stat spreads, with
 * the real weapon objects (typed arrays and all) crossing into WASM as the app's workers will send
 * them. Skipped when the WASM hasn't been built, so `npm test` works without a Rust toolchain.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import getWeaponAttack, { type Attributes, type Weapon } from "../src/calculator/calculator.ts";
import { decodeRegulationData } from "../src/regulationData.ts";
import { FixtureWriter, differences } from "./fixtures.ts";

const pkg = new URL("../crates/er-calc-wasm/pkg/", import.meta.url);
const built = existsSync(new URL("er_calc_wasm_bg.wasm", pkg));

interface ErCalcWasm {
  initSync(options: { module: BufferSource }): unknown;
  getWeaponAttacks(weapon: Weapon, options: unknown[]): unknown[];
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
    const wasm = (await import(
      /* @vite-ignore */ new URL("er_calc_wasm.js", pkg).href
    )) as ErCalcWasm;
    wasm.initSync({ module: readFileSync(new URL("er_calc_wasm_bg.wasm", pkg)) });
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
});
