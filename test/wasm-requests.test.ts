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
import {
  getAreaSettings,
  getEnemyKey,
  getEnemySettings,
  type EnemyArea,
} from "../src/app/useEnemies.ts";
import { buffsConflict, getBuffKey, getHpStops, type Buff } from "../src/app/useBuffs.ts";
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
  getHpStops(buffKeys: string[]): number[];
  buffsConflict(a: string, b: string): boolean;
  getEnemySettings(
    areaName: string,
    enemyKey: string | undefined,
    ngPlus: number,
    radahnBeaten: boolean,
  ): unknown;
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

  it("getEnemySettings and getAreaSettings match for every enemy and NG+ level", () => {
    const areas = (JSON.parse(files.enemies) as { areas: EnemyArea[] }).areas;
    const found: string[] = [];
    let compared = 0;
    for (const area of areas) {
      for (let ngPlus = 0; ngPlus <= 7; ngPlus++) {
        compared++;
        found.push(
          ...differences(
            plain(getAreaSettings(area, ngPlus)),
            plain(wasm.getEnemySettings(area.name, undefined, ngPlus, false)),
            `${area.name} NG+${ngPlus}`,
            tolerance,
          ),
        );
        for (const enemy of area.enemies) {
          for (const radahnBeaten of [false, true]) {
            compared++;
            found.push(
              ...differences(
                plain(getEnemySettings(area, enemy, ngPlus, radahnBeaten)),
                plain(wasm.getEnemySettings(area.name, getEnemyKey(enemy), ngPlus, radahnBeaten)),
                `${area.name} ${getEnemyKey(enemy)} NG+${ngPlus} ${radahnBeaten}`,
                tolerance,
              ),
            );
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(10_000);
    expect(found.slice(0, 20), `${found.length} differences in ${compared}`).toEqual([]);
    // Both throw above NG+7
    const area = areas[0];
    expect(() => getAreaSettings(area, 8)).toThrow();
    expect(() => wasm.getEnemySettings(area.name, undefined, 8, false)).toThrow();
    expect(() => getEnemySettings(area, area.enemies[0], 8, false)).toThrow();
    expect(() => wasm.getEnemySettings(area.name, getEnemyKey(area.enemies[0]), 8, false)).toThrow();
  });

  it("getHpStops and buffsConflict match for every buff", () => {
    const buffs = (JSON.parse(files.buffs) as { buffs: Buff[] }).buffs;
    const keys = buffs.map(getBuffKey);
    for (const [i, buff] of buffs.entries()) {
      expect(Array.from(wasm.getHpStops([keys[i]])), keys[i]).toEqual(getHpStops([buff]));
    }
    expect(Array.from(wasm.getHpStops(keys))).toEqual(getHpStops(buffs));
    const wrong: string[] = [];
    for (const [i, a] of buffs.entries()) {
      for (const [j, b] of buffs.entries()) {
        if (wasm.buffsConflict(keys[i], keys[j]) !== buffsConflict(a, b)) {
          wrong.push(`${keys[i]} / ${keys[j]}`);
        }
      }
    }
    expect(wrong.slice(0, 20), `${wrong.length} pairs differ`).toEqual([]);
  });
});
