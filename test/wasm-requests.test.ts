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
import {
  buffedR2Skills,
  fixedSkillsChoice,
  getAshAttack,
  getAshAttacks,
  getAshChoices,
  withFollowUp,
  type Ashes,
} from "../src/app/useAshes.ts";
import {
  allAttacks,
  canTwoHand,
  expandMovesets,
  getAttackData,
  type ChainLimit,
} from "../src/app/useMovesets.ts";
import { getAmmoKey, withAmmo, type AmmoGroup } from "../src/app/useAmmo.ts";
import {
  getAttackChoices,
  getPickedWeaponList,
  getPickedWeapons,
  getUsableAshChoices,
  getValidSelectedWeapons,
} from "../src/app/appRequests.ts";
import type { AppState } from "../src/app/useAppState.ts";
import { differences, FixtureWriter, fixtureFiles, readFixtures } from "./fixtures.ts";

const pkg = new URL("../crates/er-calc-wasm/pkg/", import.meta.url);
const built = existsSync(new URL("er_calc_wasm_bg.wasm", pkg));
const publicDir = new URL("../public/", import.meta.url);

/** The game data files' texts, for the TS side */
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
  loadGameData(archive: Uint8Array): void;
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
  getAshAttacks(
    weaponName: string,
    choice: string,
    twoHanding: boolean,
    chainWeight: number,
    sumChains: boolean,
    limit?: { steps: number } | { seconds: number },
    ammoKey?: string,
  ): unknown;
  getAshAttack(
    weaponName: string,
    choice: string,
    twoHanding: boolean,
    chainWeight: number,
    sumChains: boolean,
    limit?: { steps: number } | { seconds: number },
    offhandName?: string,
    ammoKey?: string,
  ): unknown;
  getAshChoices(): { value: string; label: string }[];
  getAttackChoices(state: AppState): string[];
  getUsableAshChoices(state: AppState): { value: string; label: string }[];
  canTwoHand(weaponName: string, attack?: string): boolean;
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
/** What the Rust engine loads (built from the files by `npm run data:rkyv`) */
const archive = readFileSync(new URL("game-data.rkyv", publicDir));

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
    wasm.loadGameData(archive);
  });

  it("refuses bytes that aren't a game data archive", () => {
    // e.g. the page's index.html, which Cloudflare Pages serves for a missing file
    expect(() => wasm.loadGameData(new TextEncoder().encode("<!doctype html><html></html>"))).toThrow(
      /not a game data archive/,
    );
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
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const compareRecords = (kind: string, minimum: number, run: (input: any) => unknown) => {
    // (not encoded: weapons' graphs are read back whole)
    const records = readFixtures<RequestRecord>(fixtureFiles.requests).filter(
      (record) => record.kind === kind,
    );
    const found: string[] = [];
    let compared = 0;
    let differing = 0;
    for (const { label, input, output } of records) {
      const recordDifferences = differences(plain(output), plain(run(input)), label, tolerance);
      compared++;
      if (recordDifferences.length) differing++;
      found.push(...recordDifferences.slice(0, 20 - found.length));
    }
    expect(compared, `${compared} of ${records.length} ${kind} records compared`).toBe(
      records.length,
    );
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

  it("getAshAttacks matches the saved ashAttacks records", () => {
    compareRecords("ashAttacks", 100_000, (input) =>
      wasm.getAshAttacks(
        input.weapon,
        input.choice,
        input.twoHanding,
        input.chainWeight,
        input.sumChains,
        input.limit,
        input.ammo,
      ),
    );
  });

  it("getAshAttack matches the saved ashAttack records", () => {
    compareRecords("ashAttack", 800, (input) =>
      wasm.getAshAttack(
        input.weapon,
        input.choice,
        input.twoHanding,
        input.chainWeight,
        input.sumChains,
        input.limit,
        input.offhandName,
        input.ammo,
      ),
    );
  });

  it("getAshChoices matches", () => {
    const ashes = JSON.parse(files.ashes) as Ashes;
    expect(wasm.getAshChoices()).toEqual(getAshChoices(ashes));
  });

  it("getAshAttacks matches with chain limits, sumChains and another chain weight", () => {
    // (the saved records are nearly all at the defaults: this covers cutting skills' chains short)
    const ashes = JSON.parse(files.ashes) as Ashes;
    const movesets = expandMovesets(JSON.parse(files.movesets));
    const weapons = decodeRegulationData(JSON.parse(files.regulation));
    const firstOfEach = [...new Map(weapons.map((weapon) => [weapon.weaponName, weapon])).values()];
    const choices = [fixedSkillsChoice, ...getAshChoices(ashes).map(({ value }) => value)];
    const settings = [
      { chainWeight: 0.5, sumChains: false, limit: { steps: 1 } },
      { chainWeight: 0.5, sumChains: false, limit: { steps: 2 } },
      { chainWeight: 0.5, sumChains: false, limit: { seconds: 1 } },
      { chainWeight: 0.5, sumChains: false, limit: { seconds: 2.5 } },
      { chainWeight: 0.3, sumChains: true, limit: undefined },
    ];
    const found: string[] = [];
    let compared = 0;
    let differing = 0;
    for (const [i, weapon] of firstOfEach.entries()) {
      const info = ashes.weapons[weapon.weaponName];
      // Each fixed skill's weapon, and every 3rd weapon taking Ashes of War with each choice it
      // gets an attack for
      const weaponChoices =
        !info || !info.canChange ? [fixedSkillsChoice] : i % 3 === 0 ? choices : [];
      for (const choice of weaponChoices) {
        for (const twoHanding of [false, true]) {
          for (const { chainWeight, sumChains, limit } of settings) {
            const expected = getAshAttacks(
              ashes,
              movesets,
              weapon,
              choice,
              twoHanding,
              chainWeight,
              sumChains,
              limit,
            );
            if (info?.canChange && !expected.some(({ ash }) => "attack" in ash)) continue;
            compared++;
            const recordDifferences = differences(
              plain(expected),
              plain(
                wasm.getAshAttacks(weapon.name, choice, twoHanding, chainWeight, sumChains, limit),
              ),
              `${weapon.name} ${choice} ${twoHanding} ${JSON.stringify(limit)} ${chainWeight}`,
              tolerance,
            );
            if (recordDifferences.length) differing++;
            found.push(...recordDifferences.slice(0, 20 - found.length));
          }
        }
      }
    }
    expect(compared).toBeGreaterThan(10_000);
    expect(found, `${differing} of ${compared} differ`).toEqual([]);
  });

  it("getAshAttack matches for skills' chains of the weapon's attacks (weaponRequests' skillChain)", () => {
    // A fixed skill's or a buffed R2 skill's "<attack> chain" (e.g. War Cry's R2s, Flare, O
    // Serpent's), as weaponRequests asks for them, also with the off hand for powerstance attacks
    const ashes = JSON.parse(files.ashes) as Ashes;
    const movesets = expandMovesets(JSON.parse(files.movesets));
    const weapons = decodeRegulationData(JSON.parse(files.regulation));
    const firstOfEach = [...new Map(weapons.map((weapon) => [weapon.weaponName, weapon])).values()];
    const settings = [
      { chainWeight: 0.5, sumChains: false, limit: undefined },
      { chainWeight: 0.3, sumChains: true, limit: { steps: 2 } },
      { chainWeight: 0.5, sumChains: false, limit: { seconds: 1.5 } },
    ];
    const found: string[] = [];
    let compared = 0;
    let attacks = 0;
    let differing = 0;
    for (const [i, weapon] of firstOfEach.entries()) {
      const fixedSkill = ashes.weapons[weapon.weaponName]?.skill;
      const skills = [
        ...(fixedSkill ? [fixedSkill] : []),
        ...(i % 8 === 0 ? [...buffedR2Skills].filter((skill) => skill !== fixedSkill) : []),
      ];
      for (const skill of skills) {
        for (const attack of allAttacks) {
          const offhands = attack.startsWith("Powerstance")
            ? [undefined, weapon.weaponName, firstOfEach[(i + 1) % firstOfEach.length].weaponName]
            : [undefined];
          for (const twoHanding of [false, true]) {
            for (const [j, { chainWeight, sumChains, limit }] of settings.entries()) {
              for (const offhandName of offhands) {
                // (every setting for a fixed skill, the first for the others)
                if (j > 0 && skill !== fixedSkill) continue;
                const choice = withFollowUp(skill, `${attack} chain`);
                const expected = getAshAttack(
                  ashes,
                  movesets,
                  weapon,
                  choice,
                  twoHanding,
                  chainWeight,
                  sumChains,
                  limit,
                  offhandName,
                );
                compared++;
                if ("attack" in expected) attacks++;
                const recordDifferences = differences(
                  plain(expected),
                  plain(
                    wasm.getAshAttack(
                      weapon.name,
                      choice,
                      twoHanding,
                      chainWeight,
                      sumChains,
                      limit,
                      offhandName,
                    ),
                  ),
                  `${weapon.name} ${choice} ${twoHanding} ${JSON.stringify(limit)} ${offhandName}`,
                  tolerance,
                );
                if (recordDifferences.length) differing++;
                found.push(...recordDifferences.slice(0, 20 - found.length));
              }
            }
          }
        }
      }
    }
    expect(attacks, `${attacks} attacks of ${compared}`).toBeGreaterThan(1_000);
    expect(found, `${differing} of ${compared} differ`).toEqual([]);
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
    // Both throw above NG+7, with the same message
    const area = areas[0];
    const message = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        return (error as Error).message;
      }
      return "no error";
    };
    const areaError = message(() => getAreaSettings(area, 8));
    expect(areaError).toMatch(/^Cannot read properties of undefined/);
    expect(message(() => wasm.getEnemySettings(area.name, undefined, 8, false))).toBe(areaError);
    const enemyError = message(() => getEnemySettings(area, area.enemies[0], 8, false));
    expect(enemyError).toMatch(/^Cannot read properties of undefined/);
    expect(
      message(() => wasm.getEnemySettings(area.name, getEnemyKey(area.enemies[0]), 8, false)),
    ).toBe(enemyError);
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

  it("picker calls match (getAttackChoices, getUsableAshChoices, canTwoHand)", () => {
    const states = readFixtures<RequestRecord>(fixtureFiles.requests)
      .filter((record) => record.kind === "appRequests")
      .map((record) => (record.input as { state: AppState }).state);
    const weapons = decodeRegulationData(JSON.parse(files.regulation));
    const movesets = expandMovesets(JSON.parse(files.movesets));
    const ashes = JSON.parse(files.ashes) as Ashes;
    const allAshChoices = getAshChoices(ashes);
    const found: string[] = [];
    let twoHandChecks = 0;
    for (const [i, state] of states.entries()) {
      const pickedWeaponList = getPickedWeaponList(
        weapons,
        getPickedWeapons(
          weapons,
          getValidSelectedWeapons(weapons, state.selectedWeapons),
          state.weaponTypes,
        ),
      );
      const attackChoices = getAttackChoices(state.enemyRipostes, pickedWeaponList, movesets);
      const ashChoices = getUsableAshChoices(allAshChoices, pickedWeaponList, ashes);
      for (const difference of [
        ...differences(attackChoices, wasm.getAttackChoices(state), "attackChoices", tolerance),
        ...differences(ashChoices, wasm.getUsableAshChoices(state), "ashChoices", tolerance),
      ]) {
        found.push(`state ${i}  ${difference}`);
      }
      for (const weapon of pickedWeaponList) {
        for (const attack of [undefined, ...state.attacks]) {
          twoHandChecks++;
          const expected = canTwoHand(movesets, weapon, attack);
          if (wasm.canTwoHand(weapon.name, attack) !== expected) {
            found.push(`state ${i}  canTwoHand(${weapon.name}, ${attack}) != ${expected}`);
          }
        }
      }
    }
    expect(states.length).toBeGreaterThanOrEqual(1_427);
    expect(twoHandChecks).toBeGreaterThanOrEqual(9_090);
    expect(found.slice(0, 20), `${found.length} differences`).toEqual([]);
  });

  it("chain limits of any number of steps (2.5, 0, -1) and seconds match", () => {
    // (a scenario can set any finite number; the TS uses Math.max(1, Math.floor(steps)))
    const ashes = JSON.parse(files.ashes) as Ashes;
    const movesets = expandMovesets(JSON.parse(files.movesets));
    const weapons = decodeRegulationData(JSON.parse(files.regulation));
    const firstOfEach = [...new Map(weapons.map((weapon) => [weapon.weaponName, weapon])).values()];
    const limits: ChainLimit[] = [
      { steps: 2.5 },
      { steps: 1.9 },
      { steps: 0 },
      { steps: -1 },
      { seconds: 0 },
      { seconds: -1 },
    ];
    const found: string[] = [];
    let compared = 0;
    for (const [i, weapon] of firstOfEach.entries()) {
      for (const twoHanding of [false, true]) {
        for (const limit of limits) {
          const label = `${weapon.name} ${twoHanding} ${JSON.stringify(limit)}`;
          for (const attack of ["R1", "R2", "Charged R2", "Powerstance L1"] as const) {
            const expected = getAttackData(movesets, weapon, attack, twoHanding, 0.5, false, limit);
            const actual = wasm.getAttackData(weapon.name, attack, twoHanding, 0.5, false, limit);
            compared++;
            found.push(
              ...differences(
                plain(expected ?? null),
                plain(actual),
                `${label} ${attack}`,
                tolerance,
              ),
            );
          }
          if (i % 4 !== 0) continue;
          const expected = getAshAttacks(
            ashes,
            movesets,
            weapon,
            fixedSkillsChoice,
            twoHanding,
            0.5,
            false,
            limit,
          );
          const actual = wasm.getAshAttacks(
            weapon.name,
            fixedSkillsChoice,
            twoHanding,
            0.5,
            false,
            limit,
          );
          compared++;
          found.push(...differences(plain(expected), plain(actual), `${label} fixed`, tolerance));
        }
      }
    }
    expect(compared).toBeGreaterThanOrEqual(24_888);
    expect(found.slice(0, 20), `${found.length} differences in ${compared}`).toEqual([]);
  });

  it("canTwoHand finds a ranged weapon by its name with ammunition", () => {
    const movesets = expandMovesets(JSON.parse(files.movesets));
    const weapons = decodeRegulationData(JSON.parse(files.regulation));
    const ammo = JSON.parse(files.ammo) as AmmoGroup[];
    const arrows = ammo.find((group) => group.class === "arrow")!;
    const longbow = weapons.find((weapon) => weapon.name === "Longbow")!;
    const ranged = withAmmo(longbow, arrows);
    const name = (wasm.getAmmoWeapon("Longbow", getAmmoKey(arrows)) as Weapon).name;
    expect(name).toBe(ranged.name);
    for (const attack of [undefined, "Standard Shot", "R1"]) {
      expect(wasm.canTwoHand(name, attack)).toBe(canTwoHand(movesets, ranged, attack));
    }
  });
});
