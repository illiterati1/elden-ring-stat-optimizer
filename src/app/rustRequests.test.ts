/**
 * The page's Rust request building (rustRequests.ts): the WASM RequestBuilder gives the requests
 * saved in fixtures/requests.jsonl.gz (the TS getAppRequests'), with their weapons by name, and
 * StableRequests keeps their identity.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as engine from "../engine/engine.ts";
import type { Weapon } from "../calculator/weapon.ts";
import type { BuildRequest } from "../engine/types.ts";
import { weaponTypeAmmoClasses } from "../engine/constants.ts";
import { getPageData } from "../engine/pageData.ts";
import { differences, fixtureFiles, readFixtures } from "../../test/fixtures.ts";
import type { RequestRecord } from "../../test/requestFixtures.ts";
import { defaultAppState, type AppState } from "./useAppState.ts";
import type { RowChoice } from "./pins.ts";
import { getRequestKey } from "./results.ts";
import {
  loadRustRequests,
  RustRequestBuilder,
  StableRequests,
  StableRequestsById,
  findWeapon,
  requestStateKeys,
  type RawRequests,
  type RequestState,
} from "./rustRequests.ts";

const pkg = new URL("../../crates/er-calc-wasm/pkg/", import.meta.url);
const publicDir = new URL("../../public/", import.meta.url);
/** What the Rust engine loads (built from public/'s JSON by `npm run data:rkyv`) */
const archive = readFileSync(new URL("game-data.rkyv", publicDir));
const wasmBytes = readFileSync(new URL("er_calc_wasm_bg.wasm", pkg));
const pageData = getPageData(false);
/** The game data's weapons, by name */
const weaponsByName = new Map(pageData.weapons.map((weapon) => [weapon.name, weapon]));
/** Each ammunition group, with its key, label and class */
const ammo = pageData.ammo;

/** The saved request records (the TS request building's outputs) */
const records = readFixtures<RequestRecord>(fixtureFiles.requests);
/** The saved record with this label */
const record = (label: string) => {
  const found = records.find((candidate) => candidate.label === label);
  if (!found) throw new Error(`No record ${label}`);
  return found;
};
/** The saved appRequests records' states and outputs (none is an error) */
const appRequestRecords = records.filter((candidate) => candidate.kind === "appRequests") as {
  label: string;
  input: { state: AppState };
  output: {
    requests: BuildRequest[];
    derivedWeapons?: Record<string, Weapon>;
    movesetsMissing: boolean;
    plan: unknown;
  };
}[];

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

/** @returns the Rust requests for a state */
const build = (state: AppState) => {
  const builder = new RustRequestBuilder(state);
  try {
    return builder.appRequests().requests;
  } finally {
    builder.free();
  }
};

const defaultState = defaultAppState;

describe("Rust request building on the page", () => {
  it("throws before the data is loaded", async () => {
    // (fresh modules: the setup file has given these the game data)
    vi.resetModules();
    const fresh = await import("../engine/engine.ts");
    const { RustRequestBuilder, findWeapon } = await import("./rustRequests.ts");
    // The WASM is ready, but the game data isn't loaded yet
    fresh.initEngineSync(wasmBytes);
    expect(fresh.isEngineDataLoaded()).toBe(false);
    // (every call that reads the game data, with the same message)
    expect(() => new fresh.RequestBuilder(defaultState)).toThrow("game data not loaded");
    expect(() => new RustRequestBuilder(defaultState)).toThrow("game data not loaded");
    expect(() => fresh.findWeapon("Longbow (Arrow)")).toThrow("game data not loaded");
    expect(() => fresh.getAshChoices()).toThrow("game data not loaded");
    expect(() => findWeapon("Longbow (Arrow)")).toThrow("game data not loaded");
    vi.resetModules();
  });

  describe("once loaded", () => {
    beforeAll(async () => {
      await loadRustRequests(archive, wasmBytes);
    });

    it("matches the saved getAppRequests on the default state", () => {
      const saved = record("appRequests default");
      expect(saved.input.state).toEqual(defaultState);
      const builder = new RustRequestBuilder(defaultState);
      const rust = builder.appRequests();
      builder.free();
      expect(rust.requests.length).toBeGreaterThan(0);
      expect(compare(saved.output.requests, rust.requests)).toEqual([]);
      expect(rust.movesetsMissing).toBe(saved.output.movesetsMissing);
      expect(rust.plan).toEqual(saved.output.plan);
      // Game data weapons, by name
      expect(rust.requests.every((r) => weaponsByName.has(r.weapon))).toBe(true);
    });

    it("requests name ranged weapons with their ammunition", () => {
      // The saved state with the most ranged weapons with ammunition
      const derivedCount = (saved: typeof appRequestRecords[number]) =>
        Object.keys(saved.output.derivedWeapons ?? {}).length;
      const saved = appRequestRecords.reduce((best, candidate) =>
        derivedCount(candidate) > derivedCount(best) ? candidate : best,
      );
      expect(derivedCount(saved)).toBeGreaterThan(1);
      const builder = new RustRequestBuilder(saved.input.state);
      const rust = builder.appRequests();
      builder.free();
      expect(compare(saved.output.requests, rust.requests)).toEqual([]);
      // e.g. "Longbow (Arrow)", which the engine finds as the bow firing it
      const ranged = rust.requests.filter((r) => !weaponsByName.has(r.weapon));
      expect(ranged.length).toBeGreaterThan(0);
      for (const request of ranged) {
        const [, base, label] = /^(.+) \((.+)\)$/.exec(request.weapon)!;
        expect(weaponsByName.has(base), request.weapon).toBe(true);
        expect(
          ammo.some((group) => group.label === label),
          request.weapon,
        ).toBe(true);
        expect(findWeapon(request.weapon)?.name).toBe(request.weapon);
        expect(
          compare(saved.output.derivedWeapons![request.weapon], findWeapon(request.weapon)),
        ).toEqual([]);
      }
      for (const request of rust.requests) {
        if (request.offhand) expect(weaponsByName.has(request.offhand.weapon)).toBe(true);
        if (request.catalyst !== undefined) expect(weaponsByName.has(request.catalyst)).toBe(true);
      }
    });

    it("matches the saved getAppRequests on every 10th saved appRequests state", () => {
      const saved = appRequestRecords.filter((_, i) => i % 10 === 0);
      expect(saved.length).toBeGreaterThan(100);
      const found: string[] = [];
      let compared = 0;
      for (const { label, input, output } of saved) {
        found.push(
          ...compare(output.requests, build(input.state))
            .slice(0, 20 - found.length)
            .map((difference) => `${label}  ${difference}`),
        );
        compared++;
      }
      expect(compared).toBeGreaterThan(100);
      expect(found).toEqual([]);
    });

    it("builds the same requests from the fields the page sends (requestStateKeys)", () => {
      // The page sends Rust only requestStateKeys' fields; the tests and the MCP server send the
      // whole state
      const states = appRequestRecords.map((saved) => saved.input.state);
      expect(states.length).toBeGreaterThanOrEqual(2_827);
      const raw = (state: RequestState) => {
        const builder = new engine.RequestBuilder(state);
        try {
          return encode(builder.appRequests() as RawRequests);
        } catch (error) {
          return { error: String(error) };
        }
      };
      const found: string[] = [];
      let requests = 0;
      for (const [i, state] of states.entries()) {
        const picked = Object.fromEntries(
          requestStateKeys.map((key) => [key, state[key]]),
        ) as RequestState;
        expect(Object.keys(picked).length).toBeLessThan(Object.keys(state).length);
        const whole = raw(state);
        requests += (whole as { requests?: unknown[] }).requests?.length ?? 0;
        found.push(...differences(whole, raw(picked), `state ${i}`, 0).slice(0, 20 - found.length));
      }
      expect(requests).toBeGreaterThan(5_000);
      expect(found).toEqual([]);
    });

    it("requestStateKeys are the fields Rust's RequestState reads", () => {
      // (crates/er-calc/tests/requests.rs request_state_reads_every_field checks its READ list is
      // exactly what RequestState reads and writes)
      const rustTest = readFileSync(
        new URL("../../crates/er-calc/tests/requests.rs", import.meta.url),
        "utf8",
      );
      const list = /const READ: \[&str; \d+\] = \[([^\]]*)\]/.exec(rustTest)?.[1];
      expect(list).toBeDefined();
      const read = [...list!.matchAll(/"(\w+)"/g)].map((match) => match[1]);
      expect([...requestStateKeys].sort()).toEqual(read.sort());
    });

    it("can be used again after free(), building the WASM builder again", () => {
      // (StrictMode and Fast Refresh run an effect's cleanup, then keep using the memoized builder)
      const builder = new RustRequestBuilder(defaultState);
      const before = builder.appRequests().requests;
      builder.free();
      builder.free();
      expect(compare(before, builder.appRequests().requests)).toEqual([]);
      const pin: RowChoice = { attack: "R1", ashOfWar: "", upgradeLevel: 25, twoHanding: false };
      builder.free();
      expect(builder.weaponRequests("Uchigatana", undefined, pin).length).toBeGreaterThan(0);
      builder.free();
    });

    it("findWeapon finds the weapons findWeaponWithAmmo does, by every bow and ammunition name", () => {
      // The saved ammoWeapon records: a ranged weapon firing some ammunition (TS withAmmo)
      const saved = new Map(
        records
          .filter((candidate) => candidate.kind === "ammoWeapon")
          .map(({ input, output }) => [`${input.weapon}\n${input.ammo}`, output as Weapon]),
      );
      expect(saved.size).toBeGreaterThan(500);
      // (labels name groups: each is one group's)
      expect(new Set(ammo.map((group) => group.label)).size).toBe(ammo.length);
      /** Each name's weapon as TS findWeaponWithAmmo finds it: null for none */
      const expected = new Map<string, () => Weapon | null>();
      let fromRecords = 0;
      for (const weapon of pageData.weapons) {
        const ammoClass = weaponTypeAmmoClasses.get(weapon.weaponType);
        if (!ammoClass) continue;
        for (const group of ammo) {
          const name = `${weapon.name} (${group.label})`;
          if (group.class !== ammoClass) {
            expected.set(name, () => null);
            continue;
          }
          const record = saved.get(`${weapon.name}\n${group.key}`);
          if (record) fromRecords++;
          // (the ones no record has: withAmmo as the engine has it, held to the ammoWeapon records
          // in test/requests-fixtures.test.ts)
          expected.set(name, () => record ?? engine.getAmmoWeapon(weapon.name, group.key));
        }
      }
      expect(fromRecords).toBe(saved.size);
      const ammoClasses = new Set(ammo.map((group) => group.class));
      expect(ammoClasses.size).toBeGreaterThan(2);
      // ... plus names that aren't: a melee weapon with arrows, cut short, unknown, empty, doubled
      const nonMatches = [
        "Uchigatana (Arrow)",
        "Longbow (Arrow",
        "Longbow Arrow",
        "No such weapon",
        "No such weapon (Arrow)",
        "",
        "Longbow (Arrow) (Arrow)",
        "longbow (arrow)",
      ];
      let found = 0;
      let notFound = 0;
      const wrong: string[] = [];
      for (const name of nonMatches) expected.set(name, () => null);
      for (const name of ["Longbow", "Uchigatana"]) {
        expected.set(name, () => {
          const weapon = engine.findWeapon(name)!;
          expect(weapon.name).toBe(name);
          return weapon;
        });
      }
      for (const [name, get] of expected) {
        const weapon = get();
        const actual = findWeapon(name);
        if (weapon) found++;
        else notFound++;
        wrong.push(...compare(weapon, actual ?? null).map((d) => `${name}  ${d}`));
      }
      for (const name of nonMatches) expect(findWeapon(name), name).toBeUndefined();
      // (a bow only fires its own class of ammunition, so many of the names are neither)
      expect(found).toBeGreaterThan(500);
      expect(notFound).toBeGreaterThan(nonMatches.length);
      expect(wrong.slice(0, 20), `${wrong.length} differences`).toEqual([]);
    });

    it("keeps a request holding an infinite number exact (JSON would make it null)", () => {
      const state: AppState = { ...defaultState, enemyHp: Infinity };
      // The default state's saved requests, counting the infinite HP
      const expected = record("appRequests default").output.requests.map(
        (request: BuildRequest) => ({ ...request, enemyHp: Infinity }),
      );
      const rust = build(state);
      expect(rust.length).toBeGreaterThan(0);
      expect(rust.every((request) => request.enemyHp === Infinity)).toBe(true);
      expect(compare(expected, rust)).toEqual([]);
    });

    it("reuses unchanged requests when given a StableRequests", () => {
      const stable = new StableRequests();
      const appRequests = (state: AppState) => {
        const builder = new RustRequestBuilder(state);
        try {
          return builder.appRequests(stable).requests;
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
    });

    it("doesn't reuse a request whose attack data changed", () => {
      const stable = new StableRequests();
      const appRequests = (state: AppState) => {
        const builder = new RustRequestBuilder(state);
        try {
          return builder.appRequests(stable).requests;
        } finally {
          builder.free();
        }
      };
      const state: AppState = {
        ...defaultState,
        weaponTypes: [],
        selectedWeapons: ["Uchigatana", "Longsword"],
        attacks: ["R1"],
      };
      // (a chain limit only changes the attack data)
      const limited: AppState = {
        ...state,
        chainLimit: { ...state.chainLimit, mode: "steps", steps: 2 },
      };
      const first = appRequests(state);
      const second = appRequests(limited);
      expect(second.length).toBe(first.length);
      const withoutAttack = ({ attack: _, ...rest }: BuildRequest) => JSON.stringify(rest);
      const changed = second.filter(
        (request, i) =>
          withoutAttack(request) === withoutAttack(first[i]) &&
          JSON.stringify(request.attack) !== JSON.stringify(first[i].attack),
      );
      expect(changed.length).toBeGreaterThan(0);
      expect(changed.some((request) => first.includes(request))).toBe(false);
      expect(compare(build(limited), second)).toEqual([]);
    });

    it("reuses a ranged weapon's requests with its ammunition", () => {
      const arrow = ammo.find((group) => group.class === "arrow")!;
      const stable = new StableRequests();
      const appRequests = (state: AppState) => {
        const builder = new RustRequestBuilder(state);
        try {
          return builder.appRequests(stable).requests;
        } finally {
          builder.free();
        }
      };
      const bow: AppState = {
        ...defaultState,
        weaponTypes: [],
        selectedWeapons: ["Longbow"],
        attacks: ["Standard Shot"],
        selectedAmmo: [arrow.key],
      };
      const first = appRequests(bow);
      expect(first.length).toBeGreaterThan(0);
      expect(first.every((request) => !weaponsByName.has(request.weapon))).toBe(true);
      const more = appRequests({ ...bow, selectedWeapons: ["Longbow", "Shortbow"] });
      expect(first.every((request) => more.includes(request))).toBe(true);
      expect(more.length).toBeGreaterThan(first.length);
      expect(compare(build({ ...bow, selectedWeapons: ["Longbow", "Shortbow"] }), more)).toEqual(
        [],
      );
    });

    it("keeps live pins' requests and their map through a table-only change", () => {
      const pins: [string, RowChoice & { weaponName: string }][] = [
        [
          "a",
          {
            weaponName: "Uchigatana",
            attack: "R1",
            ashOfWar: "",
            upgradeLevel: 25,
            twoHanding: false,
          },
        ],
        [
          "b",
          {
            weaponName: "Longbow (Arrow)",
            attack: "Standard Shot",
            ashOfWar: "",
            upgradeLevel: 25,
            twoHanding: true,
          },
        ],
      ];
      const pinRequests = (state: AppState) => {
        const builder = new RustRequestBuilder(state);
        try {
          return new Map(
            pins.map(([id, pin]) => [
              id,
              builder.weaponRequests(pin.weaponName, undefined, pin)[0],
            ]),
          );
        } finally {
          builder.free();
        }
      };
      const stable = new StableRequestsById();
      const first = stable.update(pinRequests(defaultState));
      expect(first.size).toBe(2);
      expect(first.get("b")!.weapon).toBe("Longbow (Arrow)");
      // Table-only settings: each pin is built again as a new object, with the same values
      const tableOnly: AppState = {
        ...defaultState,
        selectedWeapons: ["Dagger"],
        weaponTypes: [],
        grips: ["1h", "2h"],
        upgradeLevels: [10],
      };
      const rebuilt = pinRequests(tableOnly);
      expect(rebuilt.get("a")).not.toBe(first.get("a"));
      expect(stable.update(rebuilt)).toBe(first);
      // A setting pins use: new objects for both
      const changed = stable.update(pinRequests({ ...tableOnly, enemyHp: 5_000 }));
      expect(changed).not.toBe(first);
      expect([...changed].every(([id, request]) => request !== first.get(id))).toBe(true);
      // One pin fewer: the other keeps its object
      const fewer = stable.update(
        new Map([["a", pinRequests({ ...tableOnly, enemyHp: 5_000 }).get("a")!]]),
      );
      expect(fewer).not.toBe(changed);
      expect(fewer.get("a")).toBe(changed.get("a"));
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
      const [arrow, boneArrow] = ammo.filter((group) => group.class === "arrow");
      const state: AppState = {
        ...defaultState,
        selectedWeapons: ["Uchigatana", "Longbow", "Dagger"],
        attacks: ["R1", "Standard Shot"],
        selectedAmmo: [arrow.key],
      };
      const stable = new StableRequests();
      const first = stable.update(build(state));
      const isBow = (request: BuildRequest) => request.weapon.startsWith("Longbow");
      expect(first.filter(isBow).length).toBeGreaterThan(0);
      expect(first.filter((request) => !isBow(request)).length).toBeGreaterThan(0);
      // Another arrow changes only the Longbow's requests
      const second = stable.update(build({ ...state, selectedAmmo: [boneArrow.key] }));
      expect(second).not.toBe(first);
      expect(second.length).toBe(first.length);
      second.forEach((request, i) => {
        if (isBow(request)) expect(request).not.toBe(first[i]);
        else expect(request).toBe(first[i]);
      });
      // A request whose key stays but whose values change is a new object
      const third = stable.update(
        build({ ...state, selectedAmmo: [boneArrow.key], enemyHp: 12_345 }),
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
          selectedAmmo: [boneArrow.key],
          enemyHp: 12_345,
        }),
      );
      expect(fourth.length).toBeGreaterThan(0);
      expect(fourth.every((request) => third.includes(request))).toBe(true);
    });

    it("finds a pinned ranged weapon by its ammunition name", () => {
      const pin: RowChoice = { attack: "R1", ashOfWar: "", upgradeLevel: 25, twoHanding: true };
      // (the default state with an arrow selected, which a pin's requests don't read)
      const saved = record("weaponRequests default Longbow R1  2h");
      expect(saved.input).toMatchObject({ weapon: "Longbow", ammo: "arrow:Arrow", choice: pin });
      expect(saved.input.unavailableReason).toBeUndefined();
      expect(saved.input.state).toEqual({ ...defaultState, selectedAmmo: ["arrow:Arrow"] });
      const builder = new RustRequestBuilder(defaultState);
      const rust = builder.weaponRequests("Longbow (Arrow)", undefined, pin);
      builder.free();
      expect(rust.length).toBeGreaterThan(0);
      expect(compare(saved.output.requests, rust)).toEqual([]);
      expect(rust[0].weapon).toBe("Longbow (Arrow)");
    });

    it("gives a game data weapon's pin requests", () => {
      const pin: RowChoice = { attack: "R1", ashOfWar: "", upgradeLevel: 25, twoHanding: false };
      const saved = record("weaponRequests default Uchigatana R1  1h");
      expect(saved.input).toMatchObject({ weapon: "Uchigatana", choice: pin });
      expect(saved.input.unavailableReason).toBeUndefined();
      expect(saved.input.state).toEqual({ ...defaultState, selectedAmmo: ["arrow:Arrow"] });
      // The saved requests, with the reason given
      const expected = saved.output.requests.map((request: BuildRequest) => ({
        ...request,
        unavailableReason: "reason",
      }));
      const builder = new RustRequestBuilder(defaultState);
      const rust = builder.weaponRequests("Uchigatana", "reason", pin);
      builder.free();
      expect(rust.length).toBeGreaterThan(0);
      expect(compare(expected, rust)).toEqual([]);
      expect(rust.every((request) => request.weapon === "Uchigatana")).toBe(true);
      // At another upgrade level, in another saved state
      const other = record("weaponRequests state 560 Claws of Night R1  1h");
      expect(other.input.choice.upgradeLevel).toBe(10);
      const otherBuilder = new RustRequestBuilder(other.input.state);
      const atTen = otherBuilder.weaponRequests("Claws of Night", undefined, other.input.choice);
      otherBuilder.free();
      expect(atTen.length).toBeGreaterThan(0);
      expect(compare(other.output.requests, atTen)).toEqual([]);
    });

    it("throws for a weapon name it doesn't know", () => {
      const builder = new RustRequestBuilder(defaultState);
      const pin: RowChoice = { attack: "R1", ashOfWar: "", upgradeLevel: 0, twoHanding: false };
      expect(() => builder.weaponRequests("No such weapon", undefined, pin)).toThrow(
        "no weapon named No such weapon",
      );
      builder.free();
    });
  });
});
