/**
 * The Rust request building (crates/er-calc/src/requests, built to WASM by `npm run wasm`) gives the
 * TS's results, run live on the game data in public/. Skipped when the WASM hasn't been built, so
 * `npm test` works without a Rust toolchain.
 */
import { existsSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { Weapon } from "../src/calculator/calculator.ts";
import { decodeRegulationData } from "../src/regulationData.ts";
import type { AttackData } from "../src/optimizer/build.ts";
import { differences, FixtureWriter, fixtureFiles, readFixtures } from "./fixtures.ts";

const pkg = new URL("../crates/er-calc-wasm/pkg/", import.meta.url);
const built = existsSync(new URL("er_calc_wasm_bg.wasm", pkg));
const publicDir = new URL("../public/", import.meta.url);

/** The game data files' texts (crates/er-calc requests::GameDataFiles) */
interface GameDataFiles {
  regulation: string;
  movesets: string;
  buffs: string;
  ammo: string;
  ashes: string;
  buffable: string;
  enemies: string;
}

interface ErCalcWasm {
  initSync(options: { module: BufferSource }): unknown;
  loadGameData(files: GameDataFiles): void;
  getWeapons(): Weapon[];
  getAttackData(
    weaponName: string,
    attack: string,
    twoHanding: boolean,
    chainWeight: number,
    sumChains: boolean,
    limit?: { steps: number } | { seconds: number },
    ammoKey?: string,
  ): AttackData | null;
  getBuffEffects(buffKeys: string[], stackTier: number, health: number): unknown;
  getAmmoWeapon(weaponName: string, ammoKey: string): unknown;
}

/** A saved request-building record (test/fixtures.ts readFixtures) */
interface RequestRecord {
  label: string;
  kind: string;
  input: Record<string, unknown>;
  output: unknown;
}

const read = (file: string) => readFileSync(new URL(file, publicDir), "utf8");

const files: GameDataFiles = {
  regulation: read("regulation-vanilla-v1.17.js"),
  movesets: read("movesets.json"),
  buffs: read("buffs.json"),
  ammo: read("ammo.json"),
  ashes: read("ashes.json"),
  buffable: read("buffable.json"),
  enemies: read("enemies.json"),
};

/** Rust and V8 can differ in the last bit of e.g. `pow` */
const tolerance = 1e-9;

/**
 * @returns the value as JSON gives it: typed arrays as arrays, holes and NaN as null, undefined
 * fields dropped (so a field only one side has, even as null, still differs)
 */
const plain = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (_, v) => (ArrayBuffer.isView(v) ? Array.from(v as Float64Array) : v)),
  );

describe.skipIf(!built)("Rust request building (WASM) matches TS", () => {
  let wasm: ErCalcWasm;
  beforeAll(async () => {
    wasm = (await import(/* @vite-ignore */ new URL("er_calc_wasm.js", pkg).href)) as ErCalcWasm;
    wasm.initSync({ module: readFileSync(new URL("er_calc_wasm_bg.wasm", pkg)) });
    wasm.loadGameData(files);
  });

  it("decoded weapons match decodeRegulationData", () => {
    const expected = decodeRegulationData(JSON.parse(files.regulation));
    const actual = wasm.getWeapons();
    expect(actual.map((weapon) => weapon.name)).toEqual(expected.map((weapon) => weapon.name));
    const found: string[] = [];
    expected.forEach((weapon, i) => {
      for (const difference of differences(plain(weapon), plain(actual[i]), "", tolerance)) {
        if (found.length < 20) found.push(`${weapon.name}  ${difference}`);
      }
    });
    expect(found).toEqual([]);
  });

  it("getAttackData matches the saved attackData records", () => {
    const records = readFixtures<RequestRecord>(fixtureFiles.requests).filter(
      (record) => record.kind === "attackData",
    );
    const encoder = new FixtureWriter();
    const found: string[] = [];
    let compared = 0;
    let differing = 0;
    for (const { label, input, output } of records) {
      const { weapon, ammo, attack, twoHanding, chainWeight, sumChains, limit } = input as {
        weapon: string;
        ammo?: string;
        attack: string;
        twoHanding: boolean;
        chainWeight: number;
        sumChains: boolean;
        limit?: { steps: number } | { seconds: number };
      };
      const actual = wasm.getAttackData(
        weapon,
        attack,
        twoHanding,
        chainWeight,
        sumChains,
        limit,
        ammo,
      );
      compared++;
      const recordDifferences = differences(
        encoder.encode(output),
        encoder.encode(plain(actual)),
        label,
        tolerance,
      );
      if (recordDifferences.length) differing++;
      found.push(...recordDifferences.slice(0, 20 - found.length));
    }
    expect(compared, `${compared} of ${records.length} compared`).toBe(records.length);
    expect(compared).toBeGreaterThan(29_000);
    expect(found, `${differing} of ${compared} records differ`).toEqual([]);
  });

  /** Compares each saved record of a kind with what the Rust gives for its input */
  const compareRecords = (kind: string, minimum: number, run: (input: any) => unknown) => {
    // (not encoded: weapons' graphs are read back whole)
    const records = readFixtures<RequestRecord>(fixtureFiles.requests).filter(
      (record) => record.kind === kind,
    );
    const found: string[] = [];
    let differing = 0;
    for (const { label, input, output } of records) {
      const recordDifferences = differences(
        plain(output),
        plain(run(input)),
        label,
        tolerance,
      );
      if (recordDifferences.length) differing++;
      found.push(...recordDifferences.slice(0, 20 - found.length));
    }
    expect(records.length).toBeGreaterThan(minimum);
    expect(found, `${differing} of ${records.length} ${kind} records differ`).toEqual([]);
  };

  it("getBuffEffects matches the saved buffEffects records", () => {
    compareRecords("buffEffects", 1_000, (input) =>
      wasm.getBuffEffects(input.buffs, input.stackTier, input.health),
    );
  });

  it("getAmmoWeapon matches the saved ammoWeapon records", () => {
    compareRecords("ammoWeapon", 500, (input) => wasm.getAmmoWeapon(input.weapon, input.ammo));
  });
});
