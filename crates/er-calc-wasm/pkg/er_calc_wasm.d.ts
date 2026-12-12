/* tslint:disable */
/* eslint-disable */

/**
 * Builds the optimizer's requests for one app state (er_calc RequestBuilder), with weapons by name
 * (src/app/rustRequests.ts), as the workers take them. Holds the builder, made once for the state, and the game data it was
 * made with; free() it when done.
 */
export class RequestBuilder {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The table's requests (TS getAppRequests): `{requests, attacks, attackIds, nonFinite,
     * movesetsMissing, plan}`, the requests as JSON strings (see requests_to_js)
     */
    appRequests(): any;
    /**
     * `state` is the app state (fields RequestState doesn't read are ignored). Throws "game data
     * not loaded" before loadGameData, and where the TS getAppRequests would throw for the state.
     */
    constructor(state: any);
    /**
     * One weapon's requests with a row's choices (`{attack, ashOfWar, upgradeLevel, twoHanding}`,
     * e.g. a pin), as TS getAppRequests' getWeaponRequests(weapon, unavailableReason, choice):
     * `{requests, attacks, attackIds, nonFinite}` (see requests_to_js). `weapon_name` is a game data
     * weapon's name or a ranged
     * weapon's with its ammunition's label, e.g. "Longbow (Arrow)".
     */
    weaponRequests(weapon_name: string, unavailable_reason: string | null | undefined, choice: any): any;
}

/**
 * buffsConflict for the buffs with these two keys
 */
export function buffsConflict(a: string, b: string): boolean;

/**
 * Whether the weapon with this name can be two handed, for the attack if given (TS `canTwoHand`).
 * A ranged weapon can be named with its ammunition, e.g. "Longbow (Arrow)" (as pins name it).
 */
export function canTwoHand(weapon_name: string, attack?: string | null): boolean;

/**
 * The DPS curves of some requests with their weapons by name (the worker's handleDpsRequest):
 * each one's damage per second at every level as a Float64Array, through the curve cache, or
 * undefined if its attack's timing isn't known or the calculation fails, or a weapon name isn't
 * found (logged to the console). Throws "game data not loaded" before loadGameData.
 */
export function dpsCurves(requests: any): Array<any>;

/**
 * The objective's value at these leveled attributes, or undefined if it doesn't apply (TS
 * `evaluateObjective`)
 */
export function evaluateObjective(options: any, leveled: any): number | undefined;

/**
 * The weapon with this name, or a ranged weapon's with its ammunition's label, e.g. "Longbow
 * (Arrow)" (TS `findWeaponWithAmmo` with `withAmmo`, as pins name weapons), whole; undefined for a
 * name that's neither
 */
export function findWeapon(name: string): any;

/**
 * The ammunition's names, any words they all end with once (TS `getAmmoLabel`)
 */
export function getAmmoLabel(group: any): string;

/**
 * The ammunition's bonuses from the off hand weapon with this name (TS `getAmmoOffhandEffects`)
 */
export function getAmmoOffhandEffects(weapon: any, offhand_name?: string | null): any;

/**
 * The weapon with this name firing the ammunition with this key (getAmmoKey): TS `withAmmo`
 */
export function getAmmoWeapon(weapon_name: string, ammo_key: string): any;

/**
 * getAshAttack for the weapon with this name, or this weapon (TS `getAshAttack`): `{skill, attack}` or
 * `{unavailableReason, shown?}`. `offhand_name` is a powerstance attack's left hand weapon's
 * weaponName.
 */
export function getAshAttack(weapon: any, choice: string, two_handing: boolean, chain_weight: number, sum_chains: boolean, limit: any, offhand_name?: string | null, ammo_key?: string | null): any;

/**
 * getAshAttacks for the weapon with this name, or this weapon (TS `getAshAttacks`): `[{ash, variant?}]`. `limit`
 * is `{steps}`, `{seconds}` or undefined; `ammo_key` the ammunition a ranged weapon fires, if any.
 */
export function getAshAttacks(weapon: any, choice: string, two_handing: boolean, chain_weight: number, sum_chains: boolean, limit: any, ammo_key?: string | null): any;

/**
 * The Ash of War picker's choices, `[{value, label}]` (TS `getAshChoices`)
 */
export function getAshChoices(): any;

/**
 * The attack picker's choices for the state's picked weapons (TS `getAttackChoices` of
 * appRequests.ts' picked weapon list). `state` is the app state (fields RequestState doesn't read
 * are ignored).
 */
export function getAttackChoices(state: any): string[];

/**
 * getAttackData for the weapon with this name, or this weapon (TS `getAttackData`): the attack's
 * data, or null if the weapon doesn't have it. `limit` is `{steps}`, `{seconds}` or undefined. `ammo_key` is the
 * ammunition (getAmmoKey) a ranged weapon fires, if any.
 */
export function getAttackData(weapon: any, attack: string, two_handing: boolean, chain_weight: number, sum_chains: boolean, limit: any, ammo_key?: string | null): any;

/**
 * getBreakdown: where the objective value comes from for the given leveled attributes
 */
export function getBreakdown(options: any, leveled: any): any;

/**
 * getBuffEffects for these buffs (by key, or the buffs themselves), in this order (for tests)
 */
export function getBuffEffects(buffs: any, stack_tier: number, health: number): any;

/**
 * The stats the buffs with these keys add (TS `getBuffStats`)
 */
export function getBuffStats(buff_keys: string[]): any;

/**
 * A character's level for their stats (TS `getCharacterLevel`)
 */
export function getCharacterLevel(stats: any): number;

/**
 * The picked attacks that are choices: a riposte the picked enemy can't take becomes one it can
 * (TS `getChosenAttacks`)
 */
export function getChosenAttacks(saved_attacks: string[], attack_choices: string[]): string[];

/**
 * The game constants the page reads (er_calc `GameConstants`: starting classes, maximum levels,
 * attack lists…); no game data needed
 */
export function getConstants(): any;

/**
 * One damage type's damage with the options' hits or motion value (TS `getDamage`)
 */
export function getDamage(damage_type: number, attack_power: number, defense: any, options: any): number;

/**
 * One damage type's damage after defense and negation (TS `getDamageAfterDefense`)
 */
export function getDamageAfterDefense(attack_power: number, defense: any, motion_value?: number | null): number;

/**
 * getEnemySettings for an enemy (by its getEnemyKey) in an area (by name), or getAreaSettings
 * without an enemy key; throws above NG+7, as the TS does
 */
export function getEnemySettings(area_name: string, enemy_key: string | null | undefined, ng_plus: number, radahn_beaten: boolean): any;

/**
 * An enemy's (by its getEnemyKey) HP and defenses in an area (by name) at an NG+ level (TS
 * `getEnemyStats`): `{hp, defense}`; throws above NG+7
 */
export function getEnemyStats(area_name: string, enemy_key: string, ng_plus: number, radahn_beaten: boolean): any;

/**
 * The equip load's damage multiplier for the Blue Dancer Charm (TS `getEquipWeightRate`)
 */
export function getEquipWeightRate(weight: number): number;

/**
 * A not applicable result saying what went wrong, for a request with its weapons by name the
 * worker couldn't calculate (TS `getErrorResult`). Only its weapon is looked up (the result reads
 * no other), so an off hand weapon or catalyst name that isn't found doesn't matter. Throws if the
 * request can't be read or its weapon found.
 */
export function getErrorResult(request: any, error: string): any;

/**
 * Percentage of max HP damage over all its ticks, each rounded down (TS `getHpDamage`)
 */
export function getHpDamage(hp_damage: any, enemy_hp: number, hp_burn_damage_rate?: number | null): number;

/**
 * getHpStops for the buffs with these keys (getBuffKey)
 */
export function getHpStops(buff_keys: string[]): Float64Array;

/**
 * The weapon's attack at an upgrade level (TS `getLevelAttack`)
 */
export function getLevelAttack(weapon: any, upgrade_level: number): any;

/**
 * The weapon's scaling with a stat ("str"…) at an upgrade level, or undefined (TS
 * `getLevelScaling`)
 */
export function getLevelScaling(weapon: any, upgrade_level: number, attribute: any): number | undefined;

/**
 * "NG", "NG+", "NG+2"… (TS `getNgPlusLabel`)
 */
export function getNgPlusLabel(ng_plus: number): string;

/**
 * The multiplier on the stance damage every enemy takes at an NG+ level (TS
 * `getNgPlusStanceRate`)
 */
export function getNgPlusStanceRate(ng_plus: number): number;

/**
 * The keys of the weapon buffs the state's powerstance off hand weapon can take (TS
 * `getOffhandBuffChoices` of `getOffhandWeaponData`)
 */
export function getOffhandBuffChoices(state: any): string[];

/**
 * The page's lists (er_calc `PageData`: weapon summaries, buffs, ammunition, enemy areas… with
 * their keys, labels and descriptions); with `debug`, the Training Dummy area too
 */
export function getPageData(debug: boolean): any;

/**
 * The stats to optimize from (TS `getPlannedStats`)
 */
export function getPlannedStats(stats: any, planned: any, base_stats: any): any;

/**
 * The damage types and statuses a request with its weapons by name can deal or build up, before
 * any stats (TS `getRequestTypes`, as an array). Throws "no weapon named X" for an unknown name.
 */
export function getRequestTypes(request: any): Uint32Array;

/**
 * A weapon's own skill's buff cast again when it runs out, or null (TS `getSkillUpkeep`)
 */
export function getSkillUpkeep(weapon_name: string, skill: string): any;

/**
 * The stat whose part of a catalyst's spell scaling multiplies the buffs' flat attack, e.g. "fai",
 * or undefined (TS `getSpellScalingAttribute`)
 */
export function getSpellScalingAttribute(buff_keys: string[]): string | undefined;

/**
 * The weapon's base stance damage (TS `getStanceBase`)
 */
export function getStanceBase(weapon: any): number;

/**
 * A buff's upkeep with its cast time at this Dexterity (TS `getUpkeepAtDex`)
 */
export function getUpkeepAtDex(upkeep: any, dex: number): any;

/**
 * The Ash of War picker's choices for the state's picked weapons (TS `getUsableAshChoices`):
 * `[{value, label}]`
 */
export function getUsableAshChoices(state: any): any;

/**
 * getWeaponAttack for one weapon with each set of options (`{attributes, twoHanding, upgradeLevel,
 * …}`), so the weapon is converted once
 */
export function getWeaponAttacks(weapon: any, options: any): any;

/**
 * Reads public/game-data.rkyv's bytes (`npm run data:rkyv`) and keeps the game data for the
 * request building calls. Throws for other bytes, another archive format or a damaged file.
 */
export function loadGameData(archive: Uint8Array | number[]): void;

/**
 * optimizeAttributes: the best attributes at every level (`OptimizationCurve`, allocations a
 * Uint8Array), or null if the objective doesn't apply to the weapon
 */
export function optimizeAttributes(options: any): any;

/**
 * optimizeBuild with optimizeAttributes finding the curve: one weapon's build (`BuildResult`,
 * curve.values and dps arrays, curve.allocations a Uint8Array). Throws on a calculation error,
 * like the TS (the worker turns it into getErrorResult). `on_curve_options`, if given, is called
 * with each optimizeAttributes options the build finds a curve for (for tests); what it throws is
 * thrown on.
 */
export function optimizeBuild(request: any, on_curve_options?: Function | null): any;

/**
 * optimizeBuild with the curve cache, on a request with its weapons by name (resolve_request):
 * one weapon's build, as the worker sends it but for the worker's own changes to it
 * (attackStepsText etc.). curve.values and dps are Float64Arrays. A calculation error (a bug)
 * gives a not applicable result saying so, logged to the console, so the rest of the run still
 * finishes (the worker's optimizeBuildSafely).
 */
export function optimizeBuildCached(request: any): any;

/**
 * optimizeBuild on a request with its weapons by name (resolve_request): one weapon's build, as
 * optimizeBuild gives it (for the page's getAttackSteps). Throws on a calculation error.
 */
export function optimizeBuildNamed(request: any): any;

/**
 * An Ash of War picker value's Ash of War and counted follow-up: `[ash, followUp | undefined]`
 * (TS `parseAshChoice`)
 */
export function parseAshChoice(choice: string): Array<any>;

/**
 * Whether a request with its weapons by name passes the weapon settings' filters that apply
 * before optimizing (TS `passesFilters`). Throws "no weapon named X" for an unknown weapon name.
 */
export function passesFilters(request: any, filters: any): boolean;

/**
 * Whether the off hand weapon powerstances with the main one (TS `powerstancesWith`)
 */
export function powerstancesWith(main: any, offhand: any): boolean;

export function start(): void;

/**
 * A somber weapon's upgrade level for a regular weapon's (TS `toSpecialUpgradeLevel`)
 */
export function toSpecialUpgradeLevel(regular_upgrade_level: number): number;

/**
 * Why an attack too slow to roll in time can't be used (TS `tooSlowReason`)
 */
export function tooSlowReason(): string;

/**
 * A ranged weapon firing this ammunition (TS `withAmmo`)
 */
export function withAmmo(weapon: any, group: any): any;

/**
 * An Ash of War picker value for a skill's follow-up (TS `withFollowUp`)
 */
export function withFollowUp(ash: string, follow_up: string): string;

/**
 * An attack's label with its grip before it, e.g. "2H R1" (TS `withGrip`)
 */
export function withGrip(label: string, two_handing: boolean): string;

/**
 * A powerstance attack with its left hand hits' attack rows for the off hand weapon (TS
 * `withOffhandRows`)
 */
export function withOffhandRows(attack: any, main_weapon_name: string, offhand_weapon_name: string): any;

/**
 * A weapon's name with its upgrade level on its own scale (TS `withUpgradeLevel`): `weapon` is
 * the weapon (only its `maxUpgradeLevel` is read) or undefined
 */
export function withUpgradeLevel(weapon: any, name: string, regular_upgrade_level: number): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_requestbuilder_free: (a: number, b: number) => void;
    readonly buffsConflict: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly canTwoHand: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly dpsCurves: (a: any) => [number, number, number];
    readonly evaluateObjective: (a: any, b: any) => [number, number, number, number];
    readonly findWeapon: (a: number, b: number) => [number, number, number];
    readonly getAmmoLabel: (a: any) => [number, number, number, number];
    readonly getAmmoOffhandEffects: (a: any, b: number, c: number) => [number, number, number];
    readonly getAmmoWeapon: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly getAshAttack: (a: any, b: number, c: number, d: number, e: number, f: number, g: any, h: number, i: number, j: number, k: number) => [number, number, number];
    readonly getAshAttacks: (a: any, b: number, c: number, d: number, e: number, f: number, g: any, h: number, i: number) => [number, number, number];
    readonly getAshChoices: () => [number, number, number];
    readonly getAttackChoices: (a: any) => [number, number, number, number];
    readonly getAttackData: (a: any, b: number, c: number, d: number, e: number, f: number, g: any, h: number, i: number) => [number, number, number];
    readonly getBreakdown: (a: any, b: any) => [number, number, number];
    readonly getBuffEffects: (a: any, b: number, c: number) => [number, number, number];
    readonly getBuffStats: (a: number, b: number) => [number, number, number];
    readonly getCharacterLevel: (a: any) => [number, number, number];
    readonly getChosenAttacks: (a: number, b: number, c: number, d: number) => [number, number];
    readonly getConstants: () => [number, number, number];
    readonly getDamage: (a: number, b: number, c: any, d: any) => [number, number, number];
    readonly getDamageAfterDefense: (a: number, b: any, c: number, d: number) => [number, number, number];
    readonly getEnemySettings: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly getEnemyStats: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly getEquipWeightRate: (a: number) => number;
    readonly getErrorResult: (a: any, b: number, c: number) => [number, number, number];
    readonly getHpDamage: (a: any, b: number, c: number, d: number) => [number, number, number];
    readonly getHpStops: (a: number, b: number) => [number, number, number, number];
    readonly getLevelAttack: (a: any, b: number) => [number, number, number];
    readonly getLevelScaling: (a: any, b: number, c: any) => [number, number, number, number];
    readonly getNgPlusLabel: (a: number) => [number, number];
    readonly getNgPlusStanceRate: (a: number) => number;
    readonly getOffhandBuffChoices: (a: any) => [number, number, number, number];
    readonly getPageData: (a: number) => [number, number, number];
    readonly getPlannedStats: (a: any, b: any, c: any) => [number, number, number];
    readonly getRequestTypes: (a: any) => [number, number, number, number];
    readonly getSkillUpkeep: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly getSpellScalingAttribute: (a: number, b: number) => [number, number, number, number];
    readonly getStanceBase: (a: any) => [number, number, number];
    readonly getUpkeepAtDex: (a: any, b: number) => [number, number, number];
    readonly getUsableAshChoices: (a: any) => [number, number, number];
    readonly getWeaponAttacks: (a: any, b: any) => [number, number, number];
    readonly loadGameData: (a: number, b: number) => [number, number];
    readonly optimizeAttributes: (a: any) => [number, number, number];
    readonly optimizeBuild: (a: any, b: number) => [number, number, number];
    readonly optimizeBuildCached: (a: any) => [number, number, number];
    readonly optimizeBuildNamed: (a: any) => [number, number, number];
    readonly parseAshChoice: (a: number, b: number) => any;
    readonly passesFilters: (a: any, b: any) => [number, number, number];
    readonly powerstancesWith: (a: any, b: any) => [number, number, number];
    readonly requestbuilder_appRequests: (a: number) => [number, number, number];
    readonly requestbuilder_new: (a: any) => [number, number, number];
    readonly requestbuilder_weaponRequests: (a: number, b: number, c: number, d: number, e: number, f: any) => [number, number, number];
    readonly start: () => void;
    readonly toSpecialUpgradeLevel: (a: number) => number;
    readonly tooSlowReason: () => [number, number];
    readonly withAmmo: (a: any, b: any) => [number, number, number];
    readonly withFollowUp: (a: number, b: number, c: number, d: number) => [number, number];
    readonly withGrip: (a: number, b: number, c: number) => [number, number];
    readonly withOffhandRows: (a: any, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly withUpgradeLevel: (a: any, b: number, c: number, d: number) => [number, number, number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __externref_drop_slice: (a: number, b: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
