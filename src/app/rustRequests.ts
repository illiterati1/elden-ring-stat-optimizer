/**
 * The optimizer's requests built by the Rust engine (crates/er-calc requests, through the WASM's
 * RequestBuilder) on the main thread. Rust names each request's weapons, and joinRequests puts the
 * page's own Weapon objects in their place (or, for weapons made while building, like a bow with
 * its arrows, the ones Rust returns whole). StableRequests keeps the request objects and the array
 * the same while their values are, so the optimizer only reruns when the requests change.
 */
import * as engine from "../../crates/er-calc-wasm/pkg/er_calc_wasm.js";
import type { Weapon } from "../calculator/weapon.ts";
import type { BuildRequest } from "../optimizer/build.ts";
import type { Stats } from "../optimizer/startingClasses.ts";
import type { RowChoice } from "./pins.ts";
import { getRequestKey } from "./results.ts";
import type { AppState } from "./useAppState.ts";

/**
 * The game data files' texts, as fetched from public/ (crates/er-calc requests::GameDataFiles):
 * regulation-vanilla-v1.17.js, movesets.json, buffs.json, ammo.json, ashes.json, buffable.json and
 * enemies.json
 */
export interface GameDataTexts {
  regulation: string;
  movesets: string;
  buffs: string;
  ammo: string;
  ashes: string;
  buffable: string;
  enemies: string;
}

/**
 * The app state's fields requests are built from (crates/er-calc RequestState: every field
 * appRequests.ts reads)
 */
export const requestStateKeys = [
  "startingClass",
  "stats",
  "plannedStats",
  "buffs",
  "stackTier",
  "health",
  "catalyst",
  "catalystUpgradeLevel",
  "equipWeight",
  "selectedWeapons",
  "weaponTypes",
  "enemyRipostes",
  "attacks",
  "ashesOfWar",
  "objective",
  "offhandWeapon",
  "offhandAffinityId",
  "offhandUpgradeLevel",
  "offhandBuff",
  "chainWeight",
  "sumChains",
  "physicalNegation",
  "criticalEffects",
  "hpBurnDamageRate",
  "enemyTypes",
  "limits",
  "fastMode",
  "meetRequirements",
  "chainLimit",
  "enemyHp",
  "stanceDamageRate",
  "ngPlus",
  "enemyKey",
  "enemyInRealmOfShadow",
  "scadutreeBlessing",
  "scadutreeBlessingLevel",
  "defenses",
  "affinityIds",
  "selectedAmmo",
  "onlyBuffable",
  "grips",
  "upgradeLevels",
  "weaponFilters",
] as const;

/** The settings requests are built from (the whole app state does too: Rust ignores the rest) */
export type RequestState = Pick<AppState, typeof requestStateKeys[number]>;

/** The weapon a name stands for, e.g. the page's weapons by name */
export type WeaponLookup = Pick<ReadonlyMap<string, Weapon>, "get">;

/** A request as Rust gives it: its weapon, off hand weapon and catalyst by name */
export type RawRequest = Omit<BuildRequest, "weapon" | "offhand" | "catalyst"> & {
  weapon: string;
  offhand?: Omit<NonNullable<BuildRequest["offhand"]>, "weapon"> & { weapon: string };
  catalyst?: string;
};

/**
 * Requests as Rust gives them, with the weapons made while building them (not the game data's):
 * each request's JSON (cheaper to send than objects, and compared with the last call's so only the
 * ones that changed are parsed). JSON writes NaN and infinite numbers as null, so a request holding
 * one is in nonFinite too, as `[index, request]`, to use in place of its JSON.
 */
export interface RawRequests {
  /** Each request's JSON, with 0 in place of its attack (see attackIds) */
  requests: string[];
  /** Each attack's JSON, once (many requests share one) */
  attacks: string[];
  /** Each request's index into attacks, or -1 for none */
  attackIds: Int32Array;
  nonFinite: [number, RawRequest][];
  derivedWeapons?: Record<string, Weapon>;
}

/** Requests with weapons, and the weapon each name stands for (the page's, else a derived one) */
export interface JoinedRequests {
  requests: BuildRequest[];
  byName: (name: string) => Weapon | undefined;
}

let loaded: Promise<void> | undefined;
let dataLoaded = false;

/**
 * Starts the WASM on the main thread (once) and gives it the game data, so RustRequestBuilder can
 * be used
 * @param wasm the WASM file's bytes, where it can't be fetched (Node, tests); the page fetches it
 */
export async function loadRustRequests(texts: GameDataTexts, wasm?: BufferSource): Promise<void> {
  loaded ??= (async () => {
    const module =
      wasm ?? (await import("../../crates/er-calc-wasm/pkg/er_calc_wasm_bg.wasm?url")).default;
    await engine.default({ module_or_path: module });
  })();
  try {
    await loaded;
  } catch (error) {
    loaded = undefined;
    throw error;
  }
  engine.loadGameData(texts);
  dataLoaded = true;
}

/**
 * loadRustRequests at once, with the WASM file's bytes (e.g. the MCP server's, read from a file)
 * @throws if the WASM or the game data can't be loaded
 */
export function loadRustRequestsSync(texts: GameDataTexts, wasm: BufferSource) {
  engine.initSync({ module: wasm });
  engine.loadGameData(texts);
  dataLoaded = true;
}

/**
 * Each joined request's values as Rust gave them, for StableRequests: its JSON (weapons by name,
 * NaN and infinite numbers as null) and its attack's
 */
const rawJson = new WeakMap<BuildRequest, string>();

/**
 * @returns the requests with the page's weapons for their names, or the derived weapons Rust
 * returned for names the page doesn't have
 * @param reuse requests already joined, by their JSON: one with the same JSON is used as it is
 * (instead of parsing and joining it again)
 * @throws if a name is neither's
 */
export function joinRequests(
  raw: RawRequests,
  weaponsByName: WeaponLookup,
  stable?: StableRequests,
): JoinedRequests {
  const reuse = stable?.reusable(weaponsByName);
  // (a request's values are its JSON and its attack's: the attack's JSON, or for a StableRequests
  // a number it gives each attack's JSON)
  const attackKeys = stable ? stable.attackKeys(raw.attacks) : raw.attacks;
  const attacks: BuildRequest["attack"][] = [];
  const derived = raw.derivedWeapons ?? {};
  const byName = (name: string) =>
    weaponsByName.get(name) ?? (Object.hasOwn(derived, name) ? derived[name] : undefined);
  const weapon = (name: string) => {
    const found = byName(name);
    if (!found) throw new Error(`unknown weapon: ${name}`);
    return found;
  };
  const exact = raw.nonFinite.length ? new Map(raw.nonFinite) : undefined;
  const requests = raw.requests.map((requestJson, i): BuildRequest => {
    const attackId = raw.attackIds[i];
    // (a request with a NaN or infinite number has null for it in its JSON, as for a missing value,
    // so it's never taken for a request without one)
    const json =
      (attackId < 0 ? requestJson : `${requestJson}\n${attackKeys[attackId]}`) +
      (exact?.has(i) ? "\nnon-finite" : "");
    const kept = reuse?.get(json);
    if (kept) return kept;
    let request = exact?.get(i);
    if (!request) {
      request = JSON.parse(requestJson) as RawRequest;
      // (in its place, and the same object for the requests that share it)
      if (attackId >= 0)
        request.attack = attacks[attackId] ??= JSON.parse(
          raw.attacks[attackId],
        ) as BuildRequest["attack"];
    }
    const joined = { ...request, weapon: weapon(request.weapon) } as BuildRequest;
    if (request.offhand)
      joined.offhand = { ...request.offhand, weapon: weapon(request.offhand.weapon) };
    if (request.catalyst !== undefined) joined.catalyst = weapon(request.catalyst);
    rawJson.set(joined, json);
    return joined;
  });
  return { requests, byName };
}

/**
 * The request's values as JSON with its weapons by name, as Rust gives them: joinRequests' saved
 * JSON of the request it joined, or worked out for any other request
 */
const requestJson = (request: BuildRequest) =>
  rawJson.get(request) ??
  JSON.stringify(request, (key, value: unknown) =>
    (key === "weapon" || key === "catalyst") && value && typeof value === "object"
      ? (value as Weapon).name
      : value,
  );

/**
 * Keeps request objects the same while their values are: the optimizer reruns when the array is a
 * new one, and results are kept by request object
 */
export class StableRequests {
  private previous: BuildRequest[] = [];
  private byKey = new Map<string, { json: string; request: BuildRequest }>();
  private weapons?: WeaponLookup;
  /** A number for each attack's JSON in the last call (so requests are compared without it) */
  private attackNumbers = new Map<string, number>();
  private nextAttackNumber = 0;

  /**
   * @returns a key for each attack's JSON, the same for the same JSON as in the last call
   */
  attackKeys(attacks: readonly string[]): string[] {
    const numbers = new Map<string, number>();
    const keys = attacks.map((json) => {
      const number = this.attackNumbers.get(json) ?? this.nextAttackNumber++;
      numbers.set(json, number);
      return `#${number}`;
    });
    this.attackNumbers = numbers;
    return keys;
  }

  /**
   * @returns the requests kept, by their JSON, for joinRequests to reuse: none if the weapons
   * aren't the last call's (then none is kept, as they'd hold the old weapons)
   */
  reusable(weaponsByName: WeaponLookup): Map<string, BuildRequest> | undefined {
    if (this.weapons !== weaponsByName) {
      this.weapons = weaponsByName;
      this.byKey = new Map();
      this.previous = [];
      return undefined;
    }
    return new Map([...this.byKey.values()].map(({ json, request }) => [json, request]));
  }

  /**
   * @returns the requests, with the previous request object in place of each one whose key
   * (getRequestKey) and values are the same, and the previous array if all of them were
   */
  update(next: readonly BuildRequest[]): BuildRequest[] {
    const byKey = new Map<string, { json: string; request: BuildRequest }>();
    const requests = next.map((request) => {
      const key = getRequestKey(request);
      const json = requestJson(request);
      const old = this.byKey.get(key);
      const kept = old && old.json === json ? old.request : request;
      byKey.set(key, { json, request: kept });
      return kept;
    });
    this.byKey = byKey;
    if (
      requests.length === this.previous.length &&
      requests.every((request, i) => request === this.previous[i])
    ) {
      return this.previous;
    }
    this.previous = requests;
    return requests;
  }
}

/**
 * The weapon with this name firing this ammunition (TS withAmmo), from the game data Rust has
 * @param ammoKey the ammunition's getAmmoKey
 * @throws before loadRustRequests, or for a name or key Rust doesn't know
 */
export function getAmmoWeapon(weaponName: string, ammoKey: string): Weapon {
  if (!dataLoaded) throw new Error("game data not loaded");
  return engine.getAmmoWeapon(weaponName, ammoKey) as Weapon;
}

/**
 * The weapon with this name, or a ranged weapon's with its ammunition's label ("Longbow (Arrow)",
 * as pins name them), from the game data Rust has (TS findWeaponWithAmmo with withAmmo): a new
 * object each call
 * @returns undefined for a name that's neither
 * @throws before loadRustRequests
 */
export function findWeapon(name: string): Weapon | undefined {
  if (!dataLoaded) throw new Error("game data not loaded");
  return engine.findWeapon(name) as Weapon | undefined;
}

/** Whether two requests have the same values and weapons (e.g. one built again for the same pin) */
const sameRequest = (a: BuildRequest, b: BuildRequest) =>
  a === b ||
  (a.weapon === b.weapon &&
    a.offhand?.weapon === b.offhand?.weapon &&
    a.catalyst === b.catalyst &&
    requestJson(a) === requestJson(b));

/**
 * Keeps requests by ID (e.g. the pinned rows', built again with each settings change) the same
 * objects while their values and weapons are, and the map while all of them are: a request that's
 * a new object is optimized again
 */
export class StableRequestsById {
  private previous = new Map<string, BuildRequest>();

  /** @returns the requests, with the previous object for each ID whose request is the same */
  update(next: ReadonlyMap<string, BuildRequest>): Map<string, BuildRequest> {
    const kept = new Map<string, BuildRequest>();
    for (const [id, request] of next) {
      const old = this.previous.get(id);
      kept.set(id, old && sameRequest(old, request) ? old : request);
    }
    const previousIds = [...this.previous.keys()];
    if (
      kept.size === this.previous.size &&
      [...kept].every(
        ([id, request], i) => id === previousIds[i] && request === this.previous.get(id),
      )
    ) {
      return this.previous;
    }
    this.previous = kept;
    return kept;
  }
}

/** The table's requests for the settings (TS getAppRequests) */
export interface AppRequests extends JoinedRequests {
  /** Whether a weapon was left out because it has none of the chosen attacks or skills */
  movesetsMissing: boolean;
  /** The stats the optimizer starts from */
  plan: Stats;
}

/**
 * Builds requests for one app state (Rust's RequestBuilder), with the page's weapons. It holds WASM
 * memory: free() it when done (e.g. when the state changes and a new one is made). Used after
 * free(), it builds the WASM builder again (React's StrictMode and Fast Refresh run an effect's
 * cleanup and then keep using the memoized object), so it must be freed again after that.
 */
export class RustRequestBuilder {
  private builder: engine.RequestBuilder | undefined;
  private readonly state: RequestState;

  /** @throws Error("game data not loaded") before loadRustRequests */
  constructor(state: RequestState) {
    if (!dataLoaded) throw new Error("game data not loaded");
    this.state = state;
    this.builder = new engine.RequestBuilder(state);
  }

  /** The WASM builder, built again if it was freed */
  private live(): engine.RequestBuilder {
    return (this.builder ??= new engine.RequestBuilder(this.state));
  }

  /**
   * The table's requests, filtered (TS getAppRequests)
   * @param stable keeps the request objects (and the array) the same while their values are; only
   * the requests that changed are parsed and joined
   */
  appRequests(weaponsByName: WeaponLookup, stable?: StableRequests): AppRequests {
    const raw = this.live().appRequests() as RawRequests & {
      movesetsMissing: boolean;
      plan: Stats;
    };
    const joined = joinRequests(raw, weaponsByName, stable);
    return {
      ...joined,
      requests: stable ? stable.update(joined.requests) : joined.requests,
      movesetsMissing: raw.movesetsMissing,
      plan: raw.plan,
    };
  }

  /**
   * One weapon's requests with a row's choices, e.g. a pinned row's (TS getAppRequests'
   * getWeaponRequests). A fixed skill with several versions gives one request per version.
   * @param weaponName a game data weapon's name, or a ranged weapon's with its ammunition's label
   * ("Longbow (Arrow)")
   * @throws for a name Rust doesn't know
   */
  weaponRequests(
    weaponsByName: WeaponLookup,
    weaponName: string,
    unavailableReason: string | undefined,
    choice: RowChoice,
  ): JoinedRequests {
    const raw = this.live().weaponRequests(weaponName, unavailableReason, choice) as RawRequests;
    return joinRequests(raw, weaponsByName);
  }

  /** Frees the WASM memory it holds (again or not: using it after builds the WASM builder again) */
  free() {
    this.builder?.free();
    this.builder = undefined;
  }
}
