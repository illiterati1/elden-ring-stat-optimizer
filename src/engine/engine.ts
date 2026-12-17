/**
 * The Rust engine (crates/er-calc through the WASM in crates/er-calc-wasm/pkg): the only module
 * besides the optimizer's worker that imports the WASM package. The page starts it before its first
 * render (src/index.tsx), the MCP server and tests at once (initEngineSync); calls that need no game
 * data work from then on, the rest once loadEngineData has given it public/game-data.rkyv.
 */
import * as wasm from "../../crates/er-calc-wasm/pkg/er_calc_wasm.js";
// (imported here, not when initEngine runs, so the page's first render doesn't wait for one more
// file before it fetches the WASM)
import wasmUrl from "../../crates/er-calc-wasm/pkg/er_calc_wasm_bg.wasm?url";
import type {
  AttackPowerType,
  Attribute,
  Attributes,
  BuildRequest,
  BuildResult,
  EnemySettings,
  Stats,
  Weapon,
  WeaponRequest,
} from "./types.ts";
import type { NamedRequest } from "../optimizer/worker.ts";
import type { RequestState } from "../app/rustRequests.ts";
import type { GameConstants } from "./constants.ts";
import type { PageData } from "./pageData.ts";
import type { WeaponFilters } from "../app/weaponFilters.ts";

let started: Promise<void> | undefined;
let dataLoaded = false;
let compiled: Promise<WebAssembly.Module> | undefined;

/**
 * The WASM file, fetched and compiled once for the page and its workers (see workerPool.ts), which
 * would otherwise each fetch it
 * @throws (rejects) if it can't be fetched or compiled; a later call tries again
 */
export function compileEngine(): Promise<WebAssembly.Module> {
  compiled ??= fetch(wasmUrl).then((res) => {
    if (!res.ok) throw new Error(`${wasmUrl}: ${res.status} ${res.statusText}`);
    // (streaming needs the WASM MIME type, which a dev server may not send)
    return res.headers.get("Content-Type") === "application/wasm"
      ? WebAssembly.compileStreaming(res)
      : res.arrayBuffer().then((bytes) => WebAssembly.compile(bytes));
  });
  compiled.catch(() => (compiled = undefined));
  return compiled;
}

/**
 * Starts the WASM (once), fetching its file
 * @throws (rejects) if it can't be fetched or instantiated; a later call tries again
 */
export function initEngine(): Promise<void> {
  started ??= compileEngine()
    .then((module) => wasm.default({ module_or_path: module }))
    .then(() => {});
  started.catch(() => (started = undefined));
  return started;
}

/**
 * Starts the WASM at once from its file's bytes (Node: the MCP server, tests); does nothing if it
 * has started
 */
export function initEngineSync(module: BufferSource): void {
  wasm.initSync({ module });
  started ??= Promise.resolve();
}

/**
 * Gives the started WASM the game data (public/game-data.rkyv's bytes) the calls that read it use
 * @throws for bytes that aren't the archive this WASM reads
 */
export function loadEngineData(archive: Uint8Array): void {
  wasm.loadGameData(archive);
  dataLoaded = true;
}

/** Whether loadEngineData has been called (with an archive it could read) */
export function isEngineDataLoaded(): boolean {
  return dataLoaded;
}

// No game data needed

/** The game constants (see constants.ts, which reads them once) */
export const getConstants = (): GameConstants => wasm.getConstants() as GameConstants;

/** A character's level: the sum of their stats minus 79 */
export const getCharacterLevel = (stats: Stats): number => wasm.getCharacterLevel(stats);

/**
 * @returns the stats to optimize from: planned stats where set (at least the class's base, at
 * most 99), and the current stats otherwise
 */
export const getPlannedStats = (stats: Stats, planned: Partial<Stats>, baseStats: Stats): Stats =>
  wasm.getPlannedStats(stats, planned, baseStats) as Stats;

/** @returns a somber weapon's upgrade level for a regular weapon's (rounded down) */
export const toSpecialUpgradeLevel = (regularUpgradeLevel: number): number =>
  wasm.toSpecialUpgradeLevel(regularUpgradeLevel);

/** @returns the multiplier on the stance damage every enemy takes at an NG+ level (1 for NG) */
export const getNgPlusStanceRate = (ngPlus: number): number => wasm.getNgPlusStanceRate(ngPlus);

/** @returns "NG", "NG+", "NG+2", etc. */
export const getNgPlusLabel = (ngPlus: number): string => wasm.getNgPlusLabel(ngPlus);

/** @returns an Ash of War picker value's Ash of War and counted follow-up, if any */
export const parseAshChoice = (choice: string): [ash: string, followUp: string | undefined] =>
  wasm.parseAshChoice(choice) as [string, string | undefined];

/** An attack's label with its grip before it, e.g. "2H R1" (kept together) */
export const withGrip = (label: string, twoHanding: boolean): string =>
  wasm.withGrip(label, twoHanding);

/**
 * A weapon's name with its upgrade level, on its own scale (e.g. +10 for a somber weapon), kept
 * together so the level doesn't wrap onto a line alone
 * @param weapon the weapon (only its maxUpgradeLevel is read), or undefined for the regular scale
 */
export const withUpgradeLevel = (
  weapon: Pick<Weapon, "maxUpgradeLevel"> | undefined,
  name: string,
  regularUpgradeLevel: number,
): string => wasm.withUpgradeLevel(weapon, name, regularUpgradeLevel);

/**
 * The picked attacks that are choices, each once: a riposte the picked enemy can't take becomes one
 * it can
 */
export const getChosenAttacks = (
  savedAttacks: readonly string[],
  attackChoices: readonly string[],
): string[] => wasm.getChosenAttacks([...savedAttacks], [...attackChoices]);

// Game data needed (throw "game data not loaded" before loadEngineData)

/** Builds the optimizer's requests for one app state (see rustRequests.ts) */
export const RequestBuilder = wasm.RequestBuilder;
export type RequestBuilder = wasm.RequestBuilder;

/**
 * The weapon with this name, or a ranged weapon's with its ammunition's label ("Longbow
 * (Arrow)"), whole: a new object each call; undefined for a name that's neither
 */
export const findWeapon = (name: string): Weapon | undefined =>
  wasm.findWeapon(name) as Weapon | undefined;

/** The weapon with this name firing the ammunition with this key (getAmmoKey) */
export const getAmmoWeapon = (weaponName: string, ammoKey: string): Weapon =>
  wasm.getAmmoWeapon(weaponName, ammoKey) as Weapon;

/** The Ash of War picker's choices */
export const getAshChoices = (): { value: string; label: string }[] =>
  wasm.getAshChoices() as { value: string; label: string }[];

/** The attack picker's choices for the state's picked weapons */
export const getAttackChoices = (state: RequestState): string[] => wasm.getAttackChoices(state);

/** The Ash of War picker's choices for the state's picked weapons */
export const getUsableAshChoices = (state: RequestState): { value: string; label: string }[] =>
  wasm.getUsableAshChoices(state) as { value: string; label: string }[];

/** Whether the weapon with this name (or "<bow> (<ammo>)") can be two handed, for the attack */
export const canTwoHand = (weaponName: string, attack?: string): boolean =>
  wasm.canTwoHand(weaponName, attack);

/**
 * An enemy's settings (by its getEnemyKey) in an area (by name), or the area's without a key
 * @throws above NG+7
 */
export const getEnemySettings = (
  areaName: string,
  enemyKey: string | undefined,
  ngPlus: number,
  radahnBeaten: boolean,
): EnemySettings =>
  wasm.getEnemySettings(areaName, enemyKey, ngPlus, radahnBeaten) as EnemySettings;

/** The HP percentages where the buffs with these keys (getBuffKey) start or stop applying */
export const getHpStops = (buffKeys: string[]): number[] => Array.from(wasm.getHpStops(buffKeys));

/** Whether the buffs with these two keys can't be active together */
export const buffsConflict = (a: string, b: string): boolean => wasm.buffsConflict(a, b);

/** The page's lists (see pageData.ts, which keeps them) */
export const getPageDataJs = (debug: boolean): PageData => wasm.getPageData(debug) as PageData;

/** The stats the buffs with these keys add (not counted towards level); unknown keys are left out */
export const getBuffStats = (buffKeys: readonly string[]): Attributes =>
  wasm.getBuffStats([...buffKeys]) as Attributes;

/**
 * The stat whose part of a catalyst's spell scaling multiplies the buffs' (by key) flat attack,
 * e.g. Faith for Electrify Armament, or undefined if none does
 */
export const getSpellScalingAttribute = (buffKeys: readonly string[]): Attribute | undefined =>
  wasm.getSpellScalingAttribute([...buffKeys]) as Attribute | undefined;

/** The keys of the weapon buffs the state's powerstance off hand weapon can take */
export const getOffhandBuffChoices = (state: RequestState): string[] =>
  wasm.getOffhandBuffChoices(state);

/**
 * Whether a request (weapons by name) passes the weapon settings' filters that apply before
 * optimizing (all but top N)
 * @throws for a weapon name the game data doesn't have
 */
export const passesFilters = (request: NamedRequest, filters: WeaponFilters): boolean =>
  wasm.passesFilters(request, filters);

/**
 * The damage types and statuses a request (weapons by name) can deal or build up, before any stats
 * @throws for a weapon name the game data doesn't have
 */
export const getRequestTypes = (request: NamedRequest): Set<AttackPowerType> =>
  new Set(Array.from(wasm.getRequestTypes(request)) as AttackPowerType[]);

/**
 * A not applicable result saying what went wrong, for a request (weapons by name) that couldn't be
 * calculated
 * @throws if the request can't be read or its weapons found
 */
export const getErrorResult = (request: BuildRequest, error: string): BuildResult =>
  wasm.getErrorResult(request, error) as BuildResult;

/** Optimizes a request whose weapons are named, looked up in the game data */
export const optimizeBuildNamed = (request: NamedRequest): BuildResult =>
  wasm.optimizeBuildNamed(request) as BuildResult;

// No game data needed: the request carries its weapons

/** Optimizes a request with its weapons */
export const optimizeBuild = (request: WeaponRequest): BuildResult =>
  wasm.optimizeBuild(request) as BuildResult;
