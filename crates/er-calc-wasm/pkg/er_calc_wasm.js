/* @ts-self-types="./er_calc_wasm.d.ts" */

/**
 * Builds the optimizer's requests for one app state (er_calc RequestBuilder), with weapons by name
 * (src/app/rustRequests.ts), as the workers take them. Holds the builder, made once for the state, and the game data it was
 * made with; free() it when done.
 */
export class RequestBuilder {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RequestBuilderFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_requestbuilder_free(ptr, 0);
    }
    /**
     * The table's requests (TS getAppRequests): `{requests, attacks, attackIds, nonFinite,
     * movesetsMissing, plan}`, the requests as JSON strings (see requests_to_js)
     * @returns {any}
     */
    appRequests() {
        const ret = wasm.requestbuilder_appRequests(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * `state` is the app state (fields RequestState doesn't read are ignored). Throws "game data
     * not loaded" before loadGameData, and where the TS getAppRequests would throw for the state.
     * @param {any} state
     */
    constructor(state) {
        const ret = wasm.requestbuilder_new(state);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        RequestBuilderFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * One weapon's requests with a row's choices (`{attack, ashOfWar, upgradeLevel, twoHanding}`,
     * e.g. a pin), as TS getAppRequests' getWeaponRequests(weapon, unavailableReason, choice):
     * `{requests, attacks, attackIds, nonFinite}` (see requests_to_js). `weapon_name` is a game data
     * weapon's name or a ranged
     * weapon's with its ammunition's label, e.g. "Longbow (Arrow)".
     * @param {string} weapon_name
     * @param {string | null | undefined} unavailable_reason
     * @param {any} choice
     * @returns {any}
     */
    weaponRequests(weapon_name, unavailable_reason, choice) {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(weapon_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = isLikeNone(unavailable_reason) ? 0 : passStringToWasm0(unavailable_reason, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.requestbuilder_weaponRequests(this.__wbg_ptr, ptr0, len0, ptr1, len1, choice);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
}
if (Symbol.dispose) RequestBuilder.prototype[Symbol.dispose] = RequestBuilder.prototype.free;

/**
 * buffsConflict for the buffs with these two keys
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function buffsConflict(a, b) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(a, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(b, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.buffsConflict(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] !== 0;
}

/**
 * Whether the weapon with this name can be two handed, for the attack if given (TS `canTwoHand`).
 * A ranged weapon can be named with its ammunition, e.g. "Longbow (Arrow)" (as pins name it).
 * @param {string} weapon_name
 * @param {string | null} [attack]
 * @returns {boolean}
 */
export function canTwoHand(weapon_name, attack) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(weapon_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = isLikeNone(attack) ? 0 : passStringToWasm0(attack, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.canTwoHand(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] !== 0;
}

/**
 * The DPS curves of some requests with their weapons by name (the worker's handleDpsRequest):
 * each one's damage per second at every level as a Float64Array, through the curve cache, or
 * undefined if its attack's timing isn't known or the calculation fails, or a weapon name isn't
 * found (logged to the console). Throws "game data not loaded" before loadGameData.
 * @param {any} requests
 * @returns {Array<any>}
 */
export function dpsCurves(requests) {
    const ret = wasm.dpsCurves(requests);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * The objective's value at these leveled attributes, or undefined if it doesn't apply (TS
 * `evaluateObjective`)
 * @param {any} options
 * @param {any} leveled
 * @returns {number | undefined}
 */
export function evaluateObjective(options, leveled) {
    const ret = wasm.evaluateObjective(options, leveled);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    return ret[0] === 0 ? undefined : ret[1];
}

/**
 * The weapon with this name, or a ranged weapon's with its ammunition's label, e.g. "Longbow
 * (Arrow)" (TS `findWeaponWithAmmo` with `withAmmo`, as pins name weapons), whole; undefined for a
 * name that's neither
 * @param {string} name
 * @returns {any}
 */
export function findWeapon(name) {
    const ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.findWeapon(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * The ammunition's names, any words they all end with once (TS `getAmmoLabel`)
 * @param {any} group
 * @returns {string}
 */
export function getAmmoLabel(group) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ret = wasm.getAmmoLabel(group);
        var ptr1 = ret[0];
        var len1 = ret[1];
        if (ret[3]) {
            ptr1 = 0; len1 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred2_0 = ptr1;
        deferred2_1 = len1;
        return getStringFromWasm0(ptr1, len1);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * The ammunition's bonuses from the off hand weapon with this name (TS `getAmmoOffhandEffects`)
 * @param {any} weapon
 * @param {string | null} [offhand_name]
 * @returns {any}
 */
export function getAmmoOffhandEffects(weapon, offhand_name) {
    var ptr0 = isLikeNone(offhand_name) ? 0 : passStringToWasm0(offhand_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    var len0 = WASM_VECTOR_LEN;
    const ret = wasm.getAmmoOffhandEffects(weapon, ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * The weapon with this name firing the ammunition with this key (getAmmoKey): TS `withAmmo`
 * @param {string} weapon_name
 * @param {string} ammo_key
 * @returns {any}
 */
export function getAmmoWeapon(weapon_name, ammo_key) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(weapon_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(ammo_key, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.getAmmoWeapon(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * getAshAttack for the weapon with this name, or this weapon (TS `getAshAttack`): `{skill, attack}` or
 * `{unavailableReason, shown?}`. `offhand_name` is a powerstance attack's left hand weapon's
 * weaponName.
 * @param {any} weapon
 * @param {string} choice
 * @param {boolean} two_handing
 * @param {number} chain_weight
 * @param {boolean} sum_chains
 * @param {any} limit
 * @param {string | null} [offhand_name]
 * @param {string | null} [ammo_key]
 * @returns {any}
 */
export function getAshAttack(weapon, choice, two_handing, chain_weight, sum_chains, limit, offhand_name, ammo_key) {
    const val4 = +two_handing;
    const val5 = +chain_weight;
    const val6 = +sum_chains;
    let ptr0, len0, ptr1, len1, ptr2, len2;
    try {
        ptr0 = passStringToWasm0(choice, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = isLikeNone(offhand_name) ? 0 : passStringToWasm0(offhand_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
        ptr2 = isLikeNone(ammo_key) ? 0 : passStringToWasm0(ammo_key, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len2 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr2) { wasm.__wbindgen_free(ptr2, len2 * 1, 1); }
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.getAshAttack(weapon, ptr0, len0, val4, val5, val6, limit, ptr1, len1, ptr2, len2);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * getAshAttacks for the weapon with this name, or this weapon (TS `getAshAttacks`): `[{ash, variant?}]`. `limit`
 * is `{steps}`, `{seconds}` or undefined; `ammo_key` the ammunition a ranged weapon fires, if any.
 * @param {any} weapon
 * @param {string} choice
 * @param {boolean} two_handing
 * @param {number} chain_weight
 * @param {boolean} sum_chains
 * @param {any} limit
 * @param {string | null} [ammo_key]
 * @returns {any}
 */
export function getAshAttacks(weapon, choice, two_handing, chain_weight, sum_chains, limit, ammo_key) {
    const val3 = +two_handing;
    const val4 = +chain_weight;
    const val5 = +sum_chains;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(choice, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = isLikeNone(ammo_key) ? 0 : passStringToWasm0(ammo_key, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.getAshAttacks(weapon, ptr0, len0, val3, val4, val5, limit, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * The Ash of War picker's choices, `[{value, label}]` (TS `getAshChoices`)
 * @returns {any}
 */
export function getAshChoices() {
    const ret = wasm.getAshChoices();
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * The attack picker's choices for the state's picked weapons (TS `getAttackChoices` of
 * appRequests.ts' picked weapon list). `state` is the app state (fields RequestState doesn't read
 * are ignored).
 * @param {any} state
 * @returns {string[]}
 */
export function getAttackChoices(state) {
    const ret = wasm.getAttackChoices(state);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * getAttackData for the weapon with this name, or this weapon (TS `getAttackData`): the attack's
 * data, or null if the weapon doesn't have it. `limit` is `{steps}`, `{seconds}` or undefined. `ammo_key` is the
 * ammunition (getAmmoKey) a ranged weapon fires, if any.
 * @param {any} weapon
 * @param {string} attack
 * @param {boolean} two_handing
 * @param {number} chain_weight
 * @param {boolean} sum_chains
 * @param {any} limit
 * @param {string | null} [ammo_key]
 * @returns {any}
 */
export function getAttackData(weapon, attack, two_handing, chain_weight, sum_chains, limit, ammo_key) {
    const val3 = +two_handing;
    const val4 = +chain_weight;
    const val5 = +sum_chains;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(attack, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = isLikeNone(ammo_key) ? 0 : passStringToWasm0(ammo_key, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.getAttackData(weapon, ptr0, len0, val3, val4, val5, limit, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * getBreakdown: where the objective value comes from for the given leveled attributes
 * @param {any} options
 * @param {any} leveled
 * @returns {any}
 */
export function getBreakdown(options, leveled) {
    const ret = wasm.getBreakdown(options, leveled);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * getBuffEffects for these buffs (by key, or the buffs themselves), in this order (for tests)
 * @param {any} buffs
 * @param {number} stack_tier
 * @param {number} health
 * @returns {any}
 */
export function getBuffEffects(buffs, stack_tier, health) {
    const ret = wasm.getBuffEffects(buffs, stack_tier, health);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * The stats the buffs with these keys add (TS `getBuffStats`)
 * @param {string[]} buff_keys
 * @returns {any}
 */
export function getBuffStats(buff_keys) {
    const ptr0 = passArrayJsValueToWasm0(buff_keys, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.getBuffStats(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * A character's level for their stats (TS `getCharacterLevel`)
 * @param {any} stats
 * @returns {number}
 */
export function getCharacterLevel(stats) {
    const ret = wasm.getCharacterLevel(stats);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

/**
 * The picked attacks that are choices: a riposte the picked enemy can't take becomes one it can
 * (TS `getChosenAttacks`)
 * @param {string[]} saved_attacks
 * @param {string[]} attack_choices
 * @returns {string[]}
 */
export function getChosenAttacks(saved_attacks, attack_choices) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passArrayJsValueToWasm0(saved_attacks, wasm.__wbindgen_malloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passArrayJsValueToWasm0(attack_choices, wasm.__wbindgen_malloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__externref_drop_slice(ptr1, len1); wasm.__wbindgen_free(ptr1, len1 * 4, 4); }
        if (ptr0) { wasm.__externref_drop_slice(ptr0, len0); wasm.__wbindgen_free(ptr0, len0 * 4, 4); }
        throw e;
    }
    const ret = wasm.getChosenAttacks(ptr0, len0, ptr1, len1);
    var v3 = getArrayJsValueFromWasm0(ret[0], ret[1]);
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v3;
}

/**
 * The game constants the page reads (er_calc `GameConstants`: starting classes, maximum levels,
 * attack lists…); no game data needed
 * @returns {any}
 */
export function getConstants() {
    const ret = wasm.getConstants();
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * One damage type's damage with the options' hits or motion value (TS `getDamage`)
 * @param {number} damage_type
 * @param {number} attack_power
 * @param {any} defense
 * @param {any} options
 * @returns {number}
 */
export function getDamage(damage_type, attack_power, defense, options) {
    const ret = wasm.getDamage(damage_type, attack_power, defense, options);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

/**
 * One damage type's damage after defense and negation (TS `getDamageAfterDefense`)
 * @param {number} attack_power
 * @param {any} defense
 * @param {number | null} [motion_value]
 * @returns {number}
 */
export function getDamageAfterDefense(attack_power, defense, motion_value) {
    const ret = wasm.getDamageAfterDefense(attack_power, defense, !isLikeNone(motion_value), isLikeNone(motion_value) ? 0 : motion_value);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

/**
 * getEnemySettings for an enemy (by its getEnemyKey) in an area (by name), or getAreaSettings
 * without an enemy key; throws above NG+7, as the TS does
 * @param {string} area_name
 * @param {string | null | undefined} enemy_key
 * @param {number} ng_plus
 * @param {boolean} radahn_beaten
 * @returns {any}
 */
export function getEnemySettings(area_name, enemy_key, ng_plus, radahn_beaten) {
    const val3 = +ng_plus;
    const val4 = +radahn_beaten;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(area_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = isLikeNone(enemy_key) ? 0 : passStringToWasm0(enemy_key, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.getEnemySettings(ptr0, len0, ptr1, len1, val3, val4);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * An enemy's (by its getEnemyKey) HP and defenses in an area (by name) at an NG+ level (TS
 * `getEnemyStats`): `{hp, defense}`; throws above NG+7
 * @param {string} area_name
 * @param {string} enemy_key
 * @param {number} ng_plus
 * @param {boolean} radahn_beaten
 * @returns {any}
 */
export function getEnemyStats(area_name, enemy_key, ng_plus, radahn_beaten) {
    const val3 = +ng_plus;
    const val4 = +radahn_beaten;
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(area_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(enemy_key, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.getEnemyStats(ptr0, len0, ptr1, len1, val3, val4);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * The equip load's damage multiplier for the Blue Dancer Charm (TS `getEquipWeightRate`)
 * @param {number} weight
 * @returns {number}
 */
export function getEquipWeightRate(weight) {
    const ret = wasm.getEquipWeightRate(weight);
    return ret;
}

/**
 * A not applicable result saying what went wrong, for a request with its weapons by name the
 * worker couldn't calculate (TS `getErrorResult`). Only its weapon is looked up (the result reads
 * no other), so an off hand weapon or catalyst name that isn't found doesn't matter. Throws if the
 * request can't be read or its weapon found.
 * @param {any} request
 * @param {string} error
 * @returns {any}
 */
export function getErrorResult(request, error) {
    const ptr0 = passStringToWasm0(error, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.getErrorResult(request, ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * Percentage of max HP damage over all its ticks, each rounded down (TS `getHpDamage`)
 * @param {any} hp_damage
 * @param {number} enemy_hp
 * @param {number | null} [hp_burn_damage_rate]
 * @returns {number}
 */
export function getHpDamage(hp_damage, enemy_hp, hp_burn_damage_rate) {
    const ret = wasm.getHpDamage(hp_damage, enemy_hp, !isLikeNone(hp_burn_damage_rate), isLikeNone(hp_burn_damage_rate) ? 0 : hp_burn_damage_rate);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

/**
 * getHpStops for the buffs with these keys (getBuffKey)
 * @param {string[]} buff_keys
 * @returns {Float64Array}
 */
export function getHpStops(buff_keys) {
    const ptr0 = passArrayJsValueToWasm0(buff_keys, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.getHpStops(ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v2 = getArrayF64FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
    return v2;
}

/**
 * The weapon's attack at an upgrade level (TS `getLevelAttack`)
 * @param {any} weapon
 * @param {number} upgrade_level
 * @returns {any}
 */
export function getLevelAttack(weapon, upgrade_level) {
    const ret = wasm.getLevelAttack(weapon, upgrade_level);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * The weapon's scaling with a stat ("str"…) at an upgrade level, or undefined (TS
 * `getLevelScaling`)
 * @param {any} weapon
 * @param {number} upgrade_level
 * @param {any} attribute
 * @returns {number | undefined}
 */
export function getLevelScaling(weapon, upgrade_level, attribute) {
    const ret = wasm.getLevelScaling(weapon, upgrade_level, attribute);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    return ret[0] === 0 ? undefined : ret[1];
}

/**
 * "NG", "NG+", "NG+2"… (TS `getNgPlusLabel`)
 * @param {number} ng_plus
 * @returns {string}
 */
export function getNgPlusLabel(ng_plus) {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.getNgPlusLabel(ng_plus);
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * The multiplier on the stance damage every enemy takes at an NG+ level (TS
 * `getNgPlusStanceRate`)
 * @param {number} ng_plus
 * @returns {number}
 */
export function getNgPlusStanceRate(ng_plus) {
    const ret = wasm.getNgPlusStanceRate(ng_plus);
    return ret;
}

/**
 * The keys of the weapon buffs the state's powerstance off hand weapon can take (TS
 * `getOffhandBuffChoices` of `getOffhandWeaponData`)
 * @param {any} state
 * @returns {string[]}
 */
export function getOffhandBuffChoices(state) {
    const ret = wasm.getOffhandBuffChoices(state);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]);
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * The page's lists (er_calc `PageData`: weapon summaries, buffs, ammunition, enemy areas… with
 * their keys, labels and descriptions); with `debug`, the Training Dummy area too
 * @param {boolean} debug
 * @returns {any}
 */
export function getPageData(debug) {
    const ret = wasm.getPageData(debug);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * The stats to optimize from (TS `getPlannedStats`)
 * @param {any} stats
 * @param {any} planned
 * @param {any} base_stats
 * @returns {any}
 */
export function getPlannedStats(stats, planned, base_stats) {
    const ret = wasm.getPlannedStats(stats, planned, base_stats);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * The damage types and statuses a request with its weapons by name can deal or build up, before
 * any stats (TS `getRequestTypes`, as an array). Throws "no weapon named X" for an unknown name.
 * @param {any} request
 * @returns {Uint32Array}
 */
export function getRequestTypes(request) {
    const ret = wasm.getRequestTypes(request);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    var v1 = getArrayU32FromWasm0(ret[0], ret[1]).slice();
    wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
    return v1;
}

/**
 * A weapon's own skill's buff cast again when it runs out, or null (TS `getSkillUpkeep`)
 * @param {string} weapon_name
 * @param {string} skill
 * @returns {any}
 */
export function getSkillUpkeep(weapon_name, skill) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(weapon_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(skill, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.getSkillUpkeep(ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * The stat whose part of a catalyst's spell scaling multiplies the buffs' flat attack, e.g. "fai",
 * or undefined (TS `getSpellScalingAttribute`)
 * @param {string[]} buff_keys
 * @returns {string | undefined}
 */
export function getSpellScalingAttribute(buff_keys) {
    const ptr0 = passArrayJsValueToWasm0(buff_keys, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.getSpellScalingAttribute(ptr0, len0);
    if (ret[3]) {
        throw takeFromExternrefTable0(ret[2]);
    }
    let v2;
    if (ret[0] !== 0) {
        v2 = getStringFromWasm0(ret[0], ret[1]);
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
    }
    return v2;
}

/**
 * The weapon's base stance damage (TS `getStanceBase`)
 * @param {any} weapon
 * @returns {number}
 */
export function getStanceBase(weapon) {
    const ret = wasm.getStanceBase(weapon);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0];
}

/**
 * A buff's upkeep with its cast time at this Dexterity (TS `getUpkeepAtDex`)
 * @param {any} upkeep
 * @param {number} dex
 * @returns {any}
 */
export function getUpkeepAtDex(upkeep, dex) {
    const ret = wasm.getUpkeepAtDex(upkeep, dex);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * The Ash of War picker's choices for the state's picked weapons (TS `getUsableAshChoices`):
 * `[{value, label}]`
 * @param {any} state
 * @returns {any}
 */
export function getUsableAshChoices(state) {
    const ret = wasm.getUsableAshChoices(state);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * getWeaponAttack for one weapon with each set of options (`{attributes, twoHanding, upgradeLevel,
 * …}`), so the weapon is converted once
 * @param {any} weapon
 * @param {any} options
 * @returns {any}
 */
export function getWeaponAttacks(weapon, options) {
    const ret = wasm.getWeaponAttacks(weapon, options);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * Reads public/game-data.rkyv's bytes (`npm run data:rkyv`) and keeps the game data for the
 * request building calls. Throws for other bytes, another archive format or a damaged file.
 * @param {Uint8Array | number[]} archive
 */
export function loadGameData(archive) {
    const ptr0 = passArray8ToWasm0(archive, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.loadGameData(ptr0, len0);
    if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
    }
}

/**
 * optimizeAttributes: the best attributes at every level (`OptimizationCurve`, allocations a
 * Uint8Array), or null if the objective doesn't apply to the weapon
 * @param {any} options
 * @returns {any}
 */
export function optimizeAttributes(options) {
    const ret = wasm.optimizeAttributes(options);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * optimizeBuild with optimizeAttributes finding the curve: one weapon's build (`BuildResult`,
 * curve.values and dps arrays, curve.allocations a Uint8Array). Throws on a calculation error,
 * like the TS (the worker turns it into getErrorResult). `on_curve_options`, if given, is called
 * with each optimizeAttributes options the build finds a curve for (for tests); what it throws is
 * thrown on.
 * @param {any} request
 * @param {Function | null} [on_curve_options]
 * @returns {any}
 */
export function optimizeBuild(request, on_curve_options) {
    const ret = wasm.optimizeBuild(request, isLikeNone(on_curve_options) ? 0 : addToExternrefTable0(on_curve_options));
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * optimizeBuild with the curve cache, on a request with its weapons by name (resolve_request):
 * one weapon's build, as the worker sends it but for the worker's own changes to it
 * (attackStepsText etc.). curve.values and dps are Float64Arrays. A calculation error (a bug)
 * gives a not applicable result saying so, logged to the console, so the rest of the run still
 * finishes (the worker's optimizeBuildSafely).
 * @param {any} request
 * @returns {any}
 */
export function optimizeBuildCached(request) {
    const ret = wasm.optimizeBuildCached(request);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * optimizeBuild on a request with its weapons by name (resolve_request): one weapon's build, as
 * optimizeBuild gives it (for the page's getAttackSteps). Throws on a calculation error.
 * @param {any} request
 * @returns {any}
 */
export function optimizeBuildNamed(request) {
    const ret = wasm.optimizeBuildNamed(request);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * An Ash of War picker value's Ash of War and counted follow-up: `[ash, followUp | undefined]`
 * (TS `parseAshChoice`)
 * @param {string} choice
 * @returns {Array<any>}
 */
export function parseAshChoice(choice) {
    const ptr0 = passStringToWasm0(choice, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.parseAshChoice(ptr0, len0);
    return ret;
}

/**
 * Whether a request with its weapons by name passes the weapon settings' filters that apply
 * before optimizing (TS `passesFilters`). Throws "no weapon named X" for an unknown weapon name.
 * @param {any} request
 * @param {any} filters
 * @returns {boolean}
 */
export function passesFilters(request, filters) {
    const ret = wasm.passesFilters(request, filters);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] !== 0;
}

/**
 * Whether the off hand weapon powerstances with the main one (TS `powerstancesWith`)
 * @param {any} main
 * @param {any} offhand
 * @returns {boolean}
 */
export function powerstancesWith(main, offhand) {
    const ret = wasm.powerstancesWith(main, offhand);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] !== 0;
}

export function start() {
    wasm.start();
}

/**
 * A somber weapon's upgrade level for a regular weapon's (TS `toSpecialUpgradeLevel`)
 * @param {number} regular_upgrade_level
 * @returns {number}
 */
export function toSpecialUpgradeLevel(regular_upgrade_level) {
    const ret = wasm.toSpecialUpgradeLevel(regular_upgrade_level);
    return ret;
}

/**
 * Why an attack too slow to roll in time can't be used (TS `tooSlowReason`)
 * @returns {string}
 */
export function tooSlowReason() {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.tooSlowReason();
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * A ranged weapon firing this ammunition (TS `withAmmo`)
 * @param {any} weapon
 * @param {any} group
 * @returns {any}
 */
export function withAmmo(weapon, group) {
    const ret = wasm.withAmmo(weapon, group);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * An Ash of War picker value for a skill's follow-up (TS `withFollowUp`)
 * @param {string} ash
 * @param {string} follow_up
 * @returns {string}
 */
export function withFollowUp(ash, follow_up) {
    let deferred3_0;
    let deferred3_1;
    try {
        let ptr0, len0, ptr1, len1;
        try {
            ptr0 = passStringToWasm0(ash, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len0 = WASM_VECTOR_LEN;
            ptr1 = passStringToWasm0(follow_up, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            len1 = WASM_VECTOR_LEN;
        } catch (e) {
            if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
            if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
            throw e;
        }
        const ret = wasm.withFollowUp(ptr0, len0, ptr1, len1);
        deferred3_0 = ret[0];
        deferred3_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * An attack's label with its grip before it, e.g. "2H R1" (TS `withGrip`)
 * @param {string} label
 * @param {boolean} two_handing
 * @returns {string}
 */
export function withGrip(label, two_handing) {
    let deferred3_0;
    let deferred3_1;
    try {
        const val2 = +two_handing;
        const ptr0 = passStringToWasm0(label, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.withGrip(ptr0, len0, val2);
        deferred3_0 = ret[0];
        deferred3_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * A powerstance attack with its left hand hits' attack rows for the off hand weapon (TS
 * `withOffhandRows`)
 * @param {any} attack
 * @param {string} main_weapon_name
 * @param {string} offhand_weapon_name
 * @returns {any}
 */
export function withOffhandRows(attack, main_weapon_name, offhand_weapon_name) {
    let ptr0, len0, ptr1, len1;
    try {
        ptr0 = passStringToWasm0(main_weapon_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len0 = WASM_VECTOR_LEN;
        ptr1 = passStringToWasm0(offhand_weapon_name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        len1 = WASM_VECTOR_LEN;
    } catch (e) {
        if (ptr1) { wasm.__wbindgen_free(ptr1, len1 * 1, 1); }
        if (ptr0) { wasm.__wbindgen_free(ptr0, len0 * 1, 1); }
        throw e;
    }
    const ret = wasm.withOffhandRows(attack, ptr0, len0, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return takeFromExternrefTable0(ret[0]);
}

/**
 * A weapon's name with its upgrade level on its own scale (TS `withUpgradeLevel`): `weapon` is
 * the weapon (only its `maxUpgradeLevel` is read) or undefined
 * @param {any} weapon
 * @param {string} name
 * @param {number} regular_upgrade_level
 * @returns {string}
 */
export function withUpgradeLevel(weapon, name, regular_upgrade_level) {
    let deferred4_0;
    let deferred4_1;
    try {
        const val2 = +regular_upgrade_level;
        const ptr0 = passStringToWasm0(name, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.withUpgradeLevel(weapon, ptr0, len0, val2);
        var ptr3 = ret[0];
        var len3 = ret[1];
        if (ret[3]) {
            ptr3 = 0; len3 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred4_0 = ptr3;
        deferred4_1 = len3;
        return getStringFromWasm0(ptr3, len3);
    } finally {
        wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
    }
}
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_208446807d0d1e30: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_Number_ff192a72a0dcdf6d: function(arg0) {
            const ret = Number(arg0);
            return ret;
        },
        __wbg_String_8564e559799eccda: function(arg0, arg1) {
            const ret = String(arg1);
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_bigint_get_as_i64_11da4b52cd0aedef: function(arg0, arg1) {
            const v = arg1;
            const ret = typeof(v) === 'bigint' ? v : undefined;
            getDataViewMemory0().setBigInt64((arg0 >>> 0) + 8 * 1, isLikeNone(ret) ? BigInt(0) : ret, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, !isLikeNone(ret), true);
        },
        __wbg___wbindgen_boolean_get_4f1baf9a00be3c74: function(arg0) {
            const v = arg0;
            const ret = typeof(v) === 'boolean' ? v : undefined;
            return isLikeNone(ret) ? 0xFFFFFF : ret ? 1 : 0;
        },
        __wbg___wbindgen_debug_string_f249a2a76caa9a55: function(arg0, arg1) {
            const ret = debugString(arg1);
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_in_3f58a9d3b3a7eed2: function(arg0, arg1) {
            const ret = arg0 in arg1;
            return ret;
        },
        __wbg___wbindgen_is_bigint_5fa10641e039d3ef: function(arg0) {
            const ret = typeof(arg0) === 'bigint';
            return ret;
        },
        __wbg___wbindgen_is_function_741ff2bb612836f5: function(arg0) {
            const ret = typeof(arg0) === 'function';
            return ret;
        },
        __wbg___wbindgen_is_null_c22311b1cc228e3a: function(arg0) {
            const ret = arg0 === null;
            return ret;
        },
        __wbg___wbindgen_is_object_8b968c3ab8e96595: function(arg0) {
            const val = arg0;
            const ret = typeof(val) === 'object' && val !== null;
            return ret;
        },
        __wbg___wbindgen_is_string_fc456fee5d3317de: function(arg0) {
            const ret = typeof(arg0) === 'string';
            return ret;
        },
        __wbg___wbindgen_is_undefined_be5b34249ff1fc15: function(arg0) {
            const ret = arg0 === undefined;
            return ret;
        },
        __wbg___wbindgen_jsval_eq_38d7bfbe4cc84039: function(arg0, arg1) {
            const ret = arg0 === arg1;
            return ret;
        },
        __wbg___wbindgen_jsval_loose_eq_b2f214e2e4b30e36: function(arg0, arg1) {
            const ret = arg0 == arg1;
            return ret;
        },
        __wbg___wbindgen_number_get_934b640d0889af78: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'number' ? obj : undefined;
            getDataViewMemory0().setFloat64((arg0 >>> 0) + 8 * 1, isLikeNone(ret) ? 0 : ret, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, !isLikeNone(ret), true);
        },
        __wbg___wbindgen_string_get_7ce8eee7fd327545: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'string' ? obj : undefined;
            var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            var len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_call_40b008ba32f73991: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.call(arg1);
            return ret;
        }, arguments); },
        __wbg_call_a410eb4b59ed5965: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.call(arg1, arg2);
            return ret;
        }, arguments); },
        __wbg_done_57e08d0be6e30c02: function(arg0) {
            const ret = arg0.done;
            return ret;
        },
        __wbg_entries_7bb1459bd9b5c2b9: function(arg0) {
            const ret = Object.entries(arg0);
            return ret;
        },
        __wbg_error_757e9472f8410341: function(arg0, arg1) {
            let deferred0_0;
            let deferred0_1;
            try {
                deferred0_0 = arg0;
                deferred0_1 = arg1;
                console.error(getStringFromWasm0(arg0, arg1));
            } finally {
                wasm.__wbindgen_free(deferred0_0, deferred0_1, 1);
            }
        },
        __wbg_error_d96848b18a4e328f: function(arg0, arg1) {
            console.error(getStringFromWasm0(arg0, arg1));
        },
        __wbg_from_eac91875c8a5ffa4: function(arg0) {
            const ret = Array.from(arg0);
            return ret;
        },
        __wbg_get_2080c49015e35254: function() { return handleError(function (arg0, arg1) {
            const ret = Reflect.get(arg0, arg1);
            return ret;
        }, arguments); },
        __wbg_get_635eea311fa1a291: function() { return handleError(function (arg0, arg1) {
            const ret = Reflect.get(arg0, arg1);
            return ret;
        }, arguments); },
        __wbg_get_d7176cfb76d71114: function(arg0, arg1) {
            const ret = arg0[arg1 >>> 0];
            return ret;
        },
        __wbg_get_unchecked_e6325ad374eff861: function(arg0, arg1) {
            const ret = arg0[arg1 >>> 0];
            return ret;
        },
        __wbg_get_with_ref_key_fc601247060b7204: function(arg0, arg1) {
            const ret = arg0[arg1];
            return ret;
        },
        __wbg_instanceof_ArrayBuffer_12cdaa4161423e6b: function(arg0) {
            let result;
            try {
                result = arg0 instanceof ArrayBuffer;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Map_0b4fc8b62e73f163: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Map;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Uint8Array_d7aeb0dcb3108fea: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Uint8Array;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_isArray_bcf1376d0d732d08: function(arg0) {
            const ret = Array.isArray(arg0);
            return ret;
        },
        __wbg_isSafeInteger_1a35ba4d31e71d38: function(arg0) {
            const ret = Number.isSafeInteger(arg0);
            return ret;
        },
        __wbg_iterator_e4c5e8f68ada7b58: function() {
            const ret = Symbol.iterator;
            return ret;
        },
        __wbg_length_186163212ffe79c3: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_b03a0fabb109b1e9: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_new_13de428334042d26: function(arg0) {
            const ret = new Uint8Array(arg0);
            return ret;
        },
        __wbg_new_37eb45aaf5eeb820: function() {
            const ret = new Array();
            return ret;
        },
        __wbg_new_7075786089b89c5e: function() {
            const ret = new Map();
            return ret;
        },
        __wbg_new_bb74001155cb8ca8: function() {
            const ret = new Error();
            return ret;
        },
        __wbg_new_cd4348290afae586: function() {
            const ret = new Object();
            return ret;
        },
        __wbg_new_from_slice_aaf85a9746711968: function(arg0, arg1) {
            const ret = new Float64Array(getArrayF64FromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_new_from_slice_e0c60a796e12bb7c: function(arg0, arg1) {
            const ret = new Int32Array(getArrayI32FromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_new_with_length_a3dc62dea6e2e158: function(arg0) {
            const ret = new Array(arg0 >>> 0);
            return ret;
        },
        __wbg_next_178c1651c11432b3: function(arg0) {
            const ret = arg0.next;
            return ret;
        },
        __wbg_next_af5ac6a08bb0a717: function() { return handleError(function (arg0) {
            const ret = arg0.next();
            return ret;
        }, arguments); },
        __wbg_of_e7ea0fcd535c1444: function(arg0, arg1) {
            const ret = Array.of(arg0, arg1);
            return ret;
        },
        __wbg_prototypesetcall_13162965d1fe7aa3: function(arg0, arg1, arg2) {
            Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
        },
        __wbg_push_c9f4893fc209f768: function(arg0, arg1) {
            const ret = arg0.push(arg1);
            return ret;
        },
        __wbg_set_2793479888329cb6: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = Reflect.set(arg0, arg1, arg2);
            return ret;
        }, arguments); },
        __wbg_set_8282f7e0d2d01336: function(arg0, arg1, arg2) {
            const ret = arg0.set(arg1, arg2);
            return ret;
        },
        __wbg_set_d2d33b52458e984a: function(arg0, arg1, arg2) {
            arg0[arg1 >>> 0] = arg2;
        },
        __wbg_set_e4b9a833d288759a: function(arg0, arg1, arg2) {
            arg0[arg1] = arg2;
        },
        __wbg_stack_575c4e0918581b9c: function(arg0, arg1) {
            const ret = arg1.stack;
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg_value_e0f328965e184931: function(arg0) {
            const ret = arg0.value;
            return ret;
        },
        __wbindgen_generic_0000000000000001: function(arg0) {
            // Cast intrinsic for `F64 -> Externref`.
            const ret = arg0;
            return ret;
        },
        __wbindgen_generic_0000000000000002: function(arg0) {
            // Cast intrinsic for `I64 -> Externref`.
            const ret = arg0;
            return ret;
        },
        __wbindgen_generic_0000000000000003: function(arg0, arg1) {
            // Cast intrinsic for `Ref(Slice(U8)) -> NamedExternref("Uint8Array")`.
            const ret = getArrayU8FromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_generic_0000000000000004: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_generic_0000000000000005: function(arg0) {
            // Cast intrinsic for `U64 -> Externref`.
            const ret = BigInt.asUintN(64, arg0);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./er_calc_wasm_bg.js": import0,
    };
}

const RequestBuilderFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_requestbuilder_free(ptr, 1));

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function debugString(val) {
    switch (typeof val) {
        // primitive types
        case 'number':
        case 'boolean':
        case 'undefined':
        return `${val}`;
        case 'string':
        return JSON.stringify(val);
        case 'bigint':
        return `${val}n`;
        case 'symbol':
        return val.description !== undefined
            ? `Symbol(${val.description})`
            : 'Symbol';
        case 'function':
        return typeof val.name === 'string' && val.name !== ''
            ? `Function(${val.name})`
            : 'Function';
        case 'object': {
            if (val === null) {
                return 'null';
            }
            // objects
            if (Array.isArray(val)) {
                return '[' + Array.from(val, debugString).join(', ') + ']';
            }
            // errors
            if (val instanceof Error) {
                return `${val.name}: ${val.message}\n${val.stack}`;
            }

            const toStringOutput = toString.call(val);
            // Test for built-in
            const className = /\[object ([^\]]+)\]/.exec(toStringOutput)?.[1];

            // Failed to match the standard '[object ClassName]'
            if (className === undefined) {
                return toStringOutput;
            }
            if (className === 'Object') {
                // we're a user defined class or Object
                // JSON.stringify avoids problems with cycles, and is generally much
                // easier than looping through ownProperties of `val`.
                try {
                    return 'Object(' + JSON.stringify(val) + ')';
                } catch (_) {
                    return 'Object';
                }
            }
            // TODO we could test for more things here, like `Set`s and `Map`s.
            return className;
        }
        // Per MDN: 'This list of values is exhaustive.'
        // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/typeof#description
    }
}

function getArrayF64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayI32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getInt32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
}

function getArrayU32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

let cachedFloat64ArrayMemory0 = null;
function getFloat64ArrayMemory0() {
    if (cachedFloat64ArrayMemory0 === null || cachedFloat64ArrayMemory0.byteLength === 0) {
        cachedFloat64ArrayMemory0 = new Float64Array(wasm.memory.buffer);
    }
    return cachedFloat64ArrayMemory0;
}

let cachedInt32ArrayMemory0 = null;
function getInt32ArrayMemory0() {
    if (cachedInt32ArrayMemory0 === null || cachedInt32ArrayMemory0.byteLength === 0) {
        cachedInt32ArrayMemory0 = new Int32Array(wasm.memory.buffer);
    }
    return cachedInt32ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passArrayJsValueToWasm0(array, malloc) {
    const ptr = malloc(array.length * 4, 4) >>> 0;
    for (let i = 0; i < array.length; i++) {
        const add = addToExternrefTable0(array[i]);
        getDataViewMemory0().setUint32(ptr + 4 * i, add, true);
    }
    WASM_VECTOR_LEN = array.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedDataViewMemory0 = null;
    cachedFloat64ArrayMemory0 = null;
    cachedInt32ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('er_calc_wasm_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
