/**
 * The page's Rust request building (rustRequests.ts): the WASM RequestBuilder joined with the page's
 * weapons gives the TS getAppRequests' requests, and StableRequests keeps their identity.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import * as engine from "../../crates/er-calc-wasm/pkg/er_calc_wasm.js";
import type { Weapon } from "../calculator/weapon.ts";
import type { BuildRequest } from "../optimizer/build.ts";
import { differences, fixtureFiles, readFixtures } from "../../test/fixtures.ts";
import { readGameData } from "../../test/requestFixtures.ts";
import { getAppRequests } from "./appRequests.ts";
import { getAmmoKey, getAmmoLabel, weaponTypeAmmoClasses, withAmmo } from "./useAmmo.ts";
import { defaultAppState, type AppState } from "./useAppState.ts";
import type { RowChoice } from "./pins.ts";
import { getRequestKey } from "./results.ts";
import {
  loadRustRequests,
  RustRequestBuilder,
  StableRequests,
  type GameDataTexts,
} from "./rustRequests.ts";

const pkg = new URL("../../crates/er-calc-wasm/pkg/", import.meta.url);
const publicDir = new URL("../../public/", import.meta.url);
const read = (file: string) => readFileSync(new URL(file, publicDir), "utf8");
const texts: GameDataTexts = {
  regulation: read("regulation-vanilla-v1.17.js"),
  movesets: read("movesets.json"),
  buffs: read("buffs.json"),
  ammo: read("ammo.json"),
  ashes: read("ashes.json"),
  buffable: read("buffable.json"),
  enemies: read("enemies.json"),
};
const wasmBytes = readFileSync(new URL("er_calc_wasm_bg.wasm", pkg));
const data = readGameData(publicDir);
const weaponsByName = new Map(data.weapons.map((weapon) => [weapon.name, weapon]));

/** Rust and V8 can differ in the last bit of e.g. `pow` */
const tolerance = 1e-9;

/**
 * @returns the value as JSON gives it, but with non-finite numbers as strings (so Infinity isn't
 * null) and typed arrays as arrays: undefined fields are dropped, holes are null
 */
const encode = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (_, v: unknown) =>
      typeof v === "number" && !Number.isFinite(v)
        ? String(v)
        : ArrayBuffer.isView(v)
        ? Array.from(v as Float64Array)
        : v,
    ),
  );

/**
 * Both sides encoded the same way, so a field only one side has still differs. (Not FixtureWriter's
 * encoding: it interns calcCorrectGraphs by exact value, and the Rust decoder's graphs can differ
 * from the TS's in the last bit.)
 */
const compare = (expected: unknown, actual: unknown) =>
  differences(encode(expected), encode(actual), "", tolerance).slice(0, 20);

/** @returns the Rust requests for a state, joined with the page's weapons */
const build = (state: AppState) => {
  const builder = new RustRequestBuilder(state);
  try {
    return builder.appRequests(weaponsByName).requests;
  } finally {
    builder.free();
  }
};

const defaultState = defaultAppState;

describe("Rust request building on the page", () => {
  beforeAll(() => {
    // The WASM is ready, but the game data isn't loaded yet
    engine.initSync({ module: wasmBytes });
  });

  it("throws before the data is loaded", () => {
    expect(() => new engine.RequestBuilder(defaultState)).toThrow("game data not loaded");
    expect(() => new RustRequestBuilder(defaultState)).toThrow("game data not loaded");
  });

  describe("once loaded", () => {
    beforeAll(async () => {
      await loadRustRequests(texts, wasmBytes);
    });

    it("matches the TS getAppRequests on the default state", () => {
      const ts = getAppRequests(defaultState, data);
      const builder = new RustRequestBuilder(defaultState);
      const rust = builder.appRequests(weaponsByName);
      builder.free();
      expect(rust.requests.length).toBeGreaterThan(0);
      expect(compare(ts.requests, rust.requests)).toEqual([]);
      expect(rust.movesetsMissing).toBe(ts.movesetsMissing);
      expect(rust.plan).toEqual(ts.plan);
      // The page's own weapons, not copies
      expect(rust.requests.every((r) => r.weapon === weaponsByName.get(r.weapon.name))).toBe(true);
    });

    it("joins ammunition weapons from derivedWeapons, and the rest with the page's weapons", () => {
      const state: AppState = {
        ...defaultState,
        selectedWeapons: ["Uchigatana", "Longbow", "Heavy Crossbow"],
        attacks: ["R1", "Standard Shot"],
        selectedAmmo: data.ammo.map(getAmmoKey),
      };
      const ts = getAppRequests(state, data);
      const builder = new RustRequestBuilder(state);
      const rust = builder.appRequests(weaponsByName);
      builder.free();
      expect(compare(ts.requests, rust.requests)).toEqual([]);
      const derived = rust.requests.filter((r) => !weaponsByName.has(r.weapon.name));
      expect(derived.length).toBeGreaterThan(0);
      for (const request of rust.requests) {
        const weapon = weaponsByName.get(request.weapon.name);
        if (weapon) expect(request.weapon).toBe(weapon);
        else expect(rust.byName(request.weapon.name)).toBe(request.weapon);
        if (request.offhand)
          expect(request.offhand.weapon).toBe(weaponsByName.get(request.offhand.weapon.name));
        if (request.catalyst)
          expect(request.catalyst).toBe(weaponsByName.get(request.catalyst.name));
      }
      expect(rust.byName("Longbow")).toBe(weaponsByName.get("Longbow"));
      expect(rust.byName("No such weapon")).toBeUndefined();
    });

    it("matches the TS getAppRequests on every 10th saved appRequests state", () => {
      const states = readFixtures<{ kind: string; input: { state: AppState } }>(
        fixtureFiles.requests,
      )
        .filter((record) => record.kind === "appRequests")
        .filter((_, i) => i % 10 === 0)
        .map((record) => record.input.state);
      expect(states.length).toBeGreaterThan(100);
      const found: string[] = [];
      let compared = 0;
      for (const state of states) {
        let ts;
        try {
          ts = getAppRequests(state, data).requests;
        } catch {
          continue;
        }
        found.push(...compare(ts, build(state)).slice(0, 20 - found.length));
        compared++;
      }
      expect(compared).toBeGreaterThan(100);
      expect(found).toEqual([]);
    });

    it("keeps a request holding an infinite number exact (JSON would make it null)", () => {
      const state: AppState = { ...defaultState, enemyHp: Infinity };
      const ts = getAppRequests(state, data).requests;
      const rust = build(state);
      expect(rust.length).toBeGreaterThan(0);
      expect(rust.every((request) => request.enemyHp === Infinity)).toBe(true);
      expect(compare(ts, rust)).toEqual([]);
    });

    it("reuses unchanged requests when given a StableRequests, unless the weapons change", () => {
      const stable = new StableRequests();
      const appRequests = (state: AppState, weapons = weaponsByName) => {
        const builder = new RustRequestBuilder(state);
        try {
          return builder.appRequests(weapons, stable).requests;
        } finally {
          builder.free();
        }
      };
      const one: AppState = { ...defaultState, weaponTypes: [], selectedWeapons: ["Uchigatana"] };
      const two: AppState = { ...one, selectedWeapons: ["Uchigatana", "Dagger"] };
      const first = appRequests(one);
      expect(first.length).toBeGreaterThan(0);
      expect(appRequests({ ...one, showStatus: true })).toBe(first);
      // Another weapon added: the first's rows keep their objects
      const both = appRequests(two);
      expect(both.length).toBeGreaterThan(first.length);
      expect(first.every((request) => both.includes(request))).toBe(true);
      expect(compare(build(two), both)).toEqual([]);
      // New weapon objects: nothing is reused
      const copies = new Map([...weaponsByName].map(([name, weapon]) => [name, { ...weapon }]));
      const copied = appRequests(two, copies);
      expect(copied.some((request) => both.includes(request))).toBe(false);
      expect(copied.every((request) => request.weapon === copies.get(request.weapon.name))).toBe(
        true,
      );
    });

    it("keeps identity when nothing changed", () => {
      const stable = new StableRequests();
      const first = stable.update(build(defaultState));
      expect(first.length).toBeGreaterThan(0);
      // (view settings: RequestState doesn't read them)
      expect(stable.update(build({ ...defaultState, showStatus: true, sortBy: "name" }))).toBe(
        first,
      );
      expect(stable.update(build(defaultState))).toBe(first);
    });

    it("keeps unchanged request objects when one changes", () => {
      const [arrow, boneArrow] = data.ammo.filter((group) => group.class === "arrow");
      const state: AppState = {
        ...defaultState,
        selectedWeapons: ["Uchigatana", "Longbow", "Dagger"],
        attacks: ["R1", "Standard Shot"],
        selectedAmmo: [getAmmoKey(arrow)],
      };
      const stable = new StableRequests();
      const first = stable.update(build(state));
      const isBow = (request: BuildRequest) => request.weapon.name.startsWith("Longbow");
      expect(first.filter(isBow).length).toBeGreaterThan(0);
      expect(first.filter((request) => !isBow(request)).length).toBeGreaterThan(0);
      // Another arrow changes only the Longbow's requests
      const second = stable.update(build({ ...state, selectedAmmo: [getAmmoKey(boneArrow)] }));
      expect(second).not.toBe(first);
      expect(second.length).toBe(first.length);
      second.forEach((request, i) => {
        if (isBow(request)) expect(request).not.toBe(first[i]);
        else expect(request).toBe(first[i]);
      });
      // A request whose key stays but whose values change is a new object
      const third = stable.update(
        build({ ...state, selectedAmmo: [getAmmoKey(boneArrow)], enemyHp: 12_345 }),
      );
      expect(third.length).toBe(second.length);
      expect(third.every((request, i) => getRequestKey(request) === getRequestKey(second[i]))).toBe(
        true,
      );
      expect(third.every((request, i) => request !== second[i])).toBe(true);
      // Fewer weapons: the rest keep their objects
      const fourth = stable.update(
        build({
          ...state,
          selectedWeapons: ["Uchigatana"],
          selectedAmmo: [getAmmoKey(boneArrow)],
          enemyHp: 12_345,
        }),
      );
      expect(fourth.length).toBeGreaterThan(0);
      expect(fourth.every((request) => third.includes(request))).toBe(true);
    });

    it("finds a pinned ranged weapon by its ammunition name", () => {
      const longbow = weaponsByName.get("Longbow")!;
      const arrow = data.ammo.find(
        (group) =>
          getAmmoLabel(group) === "Arrow" &&
          weaponTypeAmmoClasses.get(longbow.weaponType) === group.class,
      )!;
      const pin: RowChoice = { attack: "R1", ashOfWar: "", upgradeLevel: 25, twoHanding: true };
      const ts = getAppRequests(defaultState, data).getWeaponRequests(
        withAmmo(longbow, arrow),
        undefined,
        pin,
      );
      const builder = new RustRequestBuilder(defaultState);
      const rust = builder.weaponRequests(weaponsByName, "Longbow (Arrow)", undefined, pin);
      builder.free();
      expect(rust.requests.length).toBeGreaterThan(0);
      expect(compare(ts, rust.requests)).toEqual([]);
      expect(rust.requests[0].weapon.name).toBe("Longbow (Arrow)");
      expect(rust.byName("Longbow (Arrow)")).toBe(rust.requests[0].weapon);
    });

    it("gives a game data weapon's pin requests with the page's weapon", () => {
      const weapon = weaponsByName.get("Uchigatana")!;
      const pin: RowChoice = { attack: "R1", ashOfWar: "", upgradeLevel: 10, twoHanding: false };
      const ts = getAppRequests(defaultState, data).getWeaponRequests(weapon, "reason", pin);
      const builder = new RustRequestBuilder(defaultState);
      const rust = builder.weaponRequests(weaponsByName, "Uchigatana", "reason", pin);
      builder.free();
      expect(compare(ts, rust.requests)).toEqual([]);
      expect(rust.requests.every((request) => request.weapon === weapon)).toBe(true);
    });

    it("throws for a weapon name it doesn't know", () => {
      const builder = new RustRequestBuilder(defaultState);
      const pin: RowChoice = { attack: "R1", ashOfWar: "", upgradeLevel: 0, twoHanding: false };
      expect(() => builder.weaponRequests(weaponsByName, "No such weapon", undefined, pin)).toThrow(
        "no weapon named No such weapon",
      );
      builder.free();
    });

    it("throws for a name neither the page nor derivedWeapons has", () => {
      const builder = new RustRequestBuilder(defaultState);
      const name = new RustRequestBuilder(defaultState).appRequests(weaponsByName).requests[0]
        .weapon.name;
      const partial = new Map<string, Weapon>([...weaponsByName].filter(([n]) => n !== name));
      expect(() => builder.appRequests(partial)).toThrow(`unknown weapon: ${name}`);
      builder.free();
    });
  });
});
