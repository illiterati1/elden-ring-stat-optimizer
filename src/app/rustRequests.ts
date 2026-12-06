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

/** Requests as Rust gives them, with the weapons made while building them (not the game data's) */
export interface RawRequests {
  requests: RawRequest[];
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
 * Each joined request's JSON as Rust gave it (weapons by name), for StableRequests. (Plain
 * JSON.stringify, the fastest: it writes Infinity and NaN as null, which no request holds; none of
 * the 6,473 saved in fixtures/requests.jsonl.gz does.)
 */
const rawJson = new WeakMap<BuildRequest, string>();

/**
 * @returns the requests with the page's weapons for their names, or the derived weapons Rust
 * returned for names the page doesn't have
 * @throws if a name is neither's
 */
export function joinRequests(raw: RawRequests, weaponsByName: WeaponLookup): JoinedRequests {
  const derived = raw.derivedWeapons ?? {};
  const byName = (name: string) =>
    weaponsByName.get(name) ?? (Object.hasOwn(derived, name) ? derived[name] : undefined);
  const weapon = (name: string) => {
    const found = byName(name);
    if (!found) throw new Error(`unknown weapon: ${name}`);
    return found;
  };
  const requests = raw.requests.map((request): BuildRequest => {
    const joined = { ...request, weapon: weapon(request.weapon) } as BuildRequest;
    if (request.offhand)
      joined.offhand = { ...request.offhand, weapon: weapon(request.offhand.weapon) };
    if (request.catalyst !== undefined) joined.catalyst = weapon(request.catalyst);
    rawJson.set(joined, JSON.stringify(request));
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

  /**
   * @returns the requests, with the previous request object in place of each one whose key
   * (getRequestKey) and values are the same, and the previous array if all of them were
   */
  update(next: readonly BuildRequest[]): BuildRequest[] {
    const byKey = new Map<string, { json: string; request: BuildRequest }>();
    let reused = 0;
    const requests = next.map((request) => {
      const key = getRequestKey(request);
      const json = requestJson(request);
      const old = this.byKey.get(key);
      const kept = old && old.json === json ? old.request : request;
      if (kept !== request) reused++;
      byKey.set(key, { json, request: kept });
      return kept;
    });
    this.byKey = byKey;
    if (
      reused === next.length &&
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

/** The table's requests for the settings (TS getAppRequests) */
export interface AppRequests extends JoinedRequests {
  /** Whether a weapon was left out because it has none of the chosen attacks or skills */
  movesetsMissing: boolean;
  /** The stats the optimizer starts from */
  plan: Stats;
}

/**
 * Builds requests for one app state (Rust's RequestBuilder), with the page's weapons. It holds WASM
 * memory: free() it when done (e.g. when the state changes and a new one is made).
 */
export class RustRequestBuilder {
  private readonly builder: engine.RequestBuilder;

  /** @throws Error("game data not loaded") before loadRustRequests */
  constructor(state: RequestState) {
    if (!dataLoaded) throw new Error("game data not loaded");
    this.builder = new engine.RequestBuilder(state);
  }

  /** The table's requests, filtered (TS getAppRequests) */
  appRequests(weaponsByName: WeaponLookup): AppRequests {
    const raw = this.builder.appRequests() as RawRequests & {
      movesetsMissing: boolean;
      plan: Stats;
    };
    return {
      ...joinRequests(raw, weaponsByName),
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
    const raw = this.builder.weaponRequests(weaponName, unavailableReason, choice) as RawRequests;
    return joinRequests(raw, weaponsByName);
  }

  /** Frees the WASM memory it holds (it can't be used after) */
  free() {
    this.builder.free();
  }
}
