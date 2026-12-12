//! JS entry points to er-calc. Values cross as plain JS objects shaped like the TS engine's
//! (serde-wasm-bindgen), so callers pass the same weapons and options they'd give the TS.

mod interned;
mod non_finite;

use std::cell::RefCell;
use std::rc::Rc;

use er_calc::optimizer::build::attack::{get_hp_damage, get_upkeep_at_dex, AttackData, HpDamage, SkillUpkeep};
use er_calc::optimizer::build::buffs::get_equip_weight_rate;
use er_calc::optimizer::build::weapons::to_special_upgrade_level;
use er_calc::optimizer::build::{get_error_result, optimize_build, BuildRequest, BuildResult, WeaponRef};
use er_calc::optimizer::curve_cache::CurveCache;
use er_calc::optimizer::defense::{get_damage_after_defense, ByPhysicalType, Defense};
use er_calc::optimizer::starting_classes::{get_character_level, get_planned_stats, PartialStats, Stats};
use er_calc::optimizer::{
    evaluate_objective, get_breakdown, get_damage, optimize_attributes, AttackHit, DamageOptions, OptimizeOptions,
};
use er_calc::requests::ammo::{get_ammo_key, get_ammo_label, with_ammo};
use er_calc::requests::ashes::{
    get_ash_attack, get_ash_attacks, get_ash_choices, get_skill_upkeep, parse_ash_choice, with_follow_up,
};
use er_calc::requests::buffs::{buffs_conflict, get_hp_stops};
use er_calc::requests::buffs::{get_buff_effects, get_buff_key, get_buff_stats, get_spell_scaling_attribute};
use er_calc::requests::constants::game_constants;
use er_calc::requests::data::{AmmoGroup, Buff, EnemiesFile, Enemy, EnemyArea};
use er_calc::requests::enemies::{
    get_area_settings, get_enemy_key, get_enemy_settings, get_enemy_stats, get_ng_plus_label, get_ng_plus_stance_rate,
    training_dummy, TRAINING_DUMMY_AREA,
};
use er_calc::requests::filters::{get_request_types, passes_filters, WeaponFilters};
use er_calc::requests::movesets::{
    can_two_hand, get_attack_data, get_stance_base, with_offhand_rows, ChainLimit, TOO_SLOW_REASON,
};
use er_calc::requests::named::resolve_weapon;
use er_calc::requests::page_data::page_data;
use er_calc::requests::weapon_requests::{
    get_ammo_offhand_effects, powerstances_with, with_grip, with_upgrade_level_on_scale, RowChoice,
};
use er_calc::requests::{
    get_attack_choices, get_chosen_attacks, get_offhand_buff_choices, get_offhand_weapon_data, get_usable_ash_choices,
    GameData, RequestBuilder, RequestState,
};
use er_calc::weapon::{get_level_attack, get_level_scaling};
use er_calc::{get_weapon_attack, Attribute, Attributes, ByType, CalcError, Weapon, WeaponAttackOptions};
use js_sys::{Array, Float64Array, Reflect};
use serde::Serialize;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = console, js_name = error)]
    fn console_error(message: &str);
}

thread_local! {
    /// The worker's curves (each worker has its own WASM instance), kept between requests
    static CURVE_CACHE: RefCell<CurveCache> = RefCell::new(CurveCache::default());
    /// The game data request building reads (loadGameData)
    static GAME_DATA: RefCell<Option<Rc<GameData>>> = const { RefCell::new(None) };
}

/// The game data loadGameData stored
fn game_data() -> Result<Rc<GameData>, JsError> {
    GAME_DATA
        .with_borrow(|data| data.clone())
        .ok_or_else(|| JsError::new("game data not loaded"))
}

/// Reads public/game-data.rkyv's bytes (`npm run data:rkyv`) and keeps the game data for the
/// request building calls. Throws for other bytes, another archive format or a damaged file.
#[wasm_bindgen(js_name = loadGameData)]
pub fn load_game_data(archive: &[u8]) -> Result<(), JsError> {
    let data = GameData::from_archive(archive)?;
    GAME_DATA.set(Some(Rc::new(data)));
    Ok(())
}

/// The game constants the page reads (er_calc `GameConstants`: starting classes, maximum levels,
/// attack lists…); no game data needed
#[wasm_bindgen(js_name = getConstants)]
pub fn get_constants() -> Result<JsValue, JsError> {
    to_js(&game_constants())
}

/// A character's level for their stats (TS `getCharacterLevel`)
#[wasm_bindgen(js_name = getCharacterLevel)]
pub fn get_character_level_js(stats: JsValue) -> Result<f64, JsError> {
    let stats: Stats = serde_wasm_bindgen::from_value(stats)?;
    Ok(get_character_level(&stats))
}

/// The stats to optimize from (TS `getPlannedStats`)
#[wasm_bindgen(js_name = getPlannedStats)]
pub fn get_planned_stats_js(stats: JsValue, planned: JsValue, base_stats: JsValue) -> Result<JsValue, JsError> {
    let stats: Stats = serde_wasm_bindgen::from_value(stats)?;
    let planned: PartialStats = serde_wasm_bindgen::from_value(planned)?;
    let base_stats: Stats = serde_wasm_bindgen::from_value(base_stats)?;
    to_js(&get_planned_stats(&stats, &planned, &base_stats))
}

/// A somber weapon's upgrade level for a regular weapon's (TS `toSpecialUpgradeLevel`)
#[wasm_bindgen(js_name = toSpecialUpgradeLevel)]
pub fn to_special_upgrade_level_js(regular_upgrade_level: u8) -> u8 {
    to_special_upgrade_level(regular_upgrade_level)
}

/// The multiplier on the stance damage every enemy takes at an NG+ level (TS
/// `getNgPlusStanceRate`)
#[wasm_bindgen(js_name = getNgPlusStanceRate)]
pub fn get_ng_plus_stance_rate_js(ng_plus: u32) -> f64 {
    get_ng_plus_stance_rate(ng_plus)
}

/// "NG", "NG+", "NG+2"… (TS `getNgPlusLabel`)
#[wasm_bindgen(js_name = getNgPlusLabel)]
pub fn get_ng_plus_label_js(ng_plus: u32) -> String {
    get_ng_plus_label(ng_plus)
}

/// An Ash of War picker value's Ash of War and counted follow-up: `[ash, followUp | undefined]`
/// (TS `parseAshChoice`)
#[wasm_bindgen(js_name = parseAshChoice)]
pub fn parse_ash_choice_js(choice: &str) -> Array {
    let (ash, follow_up) = parse_ash_choice(choice);
    Array::of2(&ash.into(), &follow_up.map_or(JsValue::UNDEFINED, JsValue::from))
}

/// An attack's label with its grip before it, e.g. "2H R1" (TS `withGrip`)
#[wasm_bindgen(js_name = withGrip)]
pub fn with_grip_js(label: &str, two_handing: bool) -> String {
    with_grip(label, two_handing)
}

/// A weapon's name with its upgrade level on its own scale (TS `withUpgradeLevel`): `weapon` is
/// the weapon (only its `maxUpgradeLevel` is read) or undefined
#[wasm_bindgen(js_name = withUpgradeLevel)]
pub fn with_upgrade_level_js(weapon: JsValue, name: &str, regular_upgrade_level: u8) -> Result<String, JsError> {
    let max_upgrade_level = if weapon.is_undefined() || weapon.is_null() {
        None
    } else {
        let max = Reflect::get(&weapon, &JsValue::from_str("maxUpgradeLevel"))
            .ok()
            .and_then(|max| max.as_f64())
            .ok_or_else(|| JsError::new("weapon without a maxUpgradeLevel"))?;
        Some(max as u8)
    };
    Ok(with_upgrade_level_on_scale(
        max_upgrade_level,
        name,
        regular_upgrade_level,
    ))
}

/// getAttackData for the weapon with this name, or this weapon (TS `getAttackData`): the attack's
/// data, or null if the weapon doesn't have it. `limit` is `{steps}`, `{seconds}` or undefined. `ammo_key` is the
/// ammunition (getAmmoKey) a ranged weapon fires, if any.
#[wasm_bindgen(js_name = getAttackData)]
pub fn get_attack_data_js(
    weapon: JsValue,
    attack: &str,
    two_handing: bool,
    chain_weight: f64,
    sum_chains: bool,
    limit: JsValue,
    ammo_key: Option<String>,
) -> Result<JsValue, JsError> {
    let data = game_data()?;
    let weapon = weapon_arg(&data, weapon, ammo_key.as_deref())?;
    let limit: Option<ChainLimit> = serde_wasm_bindgen::from_value(limit)?;
    let attack_data = get_attack_data(
        &data,
        &weapon,
        attack,
        two_handing,
        chain_weight,
        sum_chains,
        limit.as_ref(),
    );
    match attack_data {
        Some(attack_data) => to_js(&attack_data),
        None => Ok(JsValue::NULL),
    }
}

/// A weapon argument: the weapon with this name (firing the ammunition with this key if given), or a
/// weapon object as findWeapon gives it (ammo_key unused)
fn weapon_arg(data: &GameData, weapon: JsValue, ammo_key: Option<&str>) -> Result<std::sync::Arc<Weapon>, JsError> {
    match weapon.as_string() {
        Some(name) => find_weapon(data, &name, ammo_key),
        None => Ok(std::sync::Arc::new(serde_wasm_bindgen::from_value(weapon)?)),
    }
}

/// The weapon with this name, firing the ammunition with this key (getAmmoKey) if given
fn find_weapon(data: &GameData, weapon_name: &str, ammo_key: Option<&str>) -> Result<std::sync::Arc<Weapon>, JsError> {
    let weapon = data
        .weapon(weapon_name)
        .ok_or_else(|| JsError::new(&format!("no weapon named {weapon_name}")))?;
    let Some(key) = ammo_key else {
        return Ok(weapon.clone());
    };
    let group = data
        .ammo
        .iter()
        .find(|group| get_ammo_key(group) == key)
        .ok_or_else(|| JsError::new(&format!("no ammunition {key}")))?;
    Ok(std::sync::Arc::new(with_ammo(weapon, group)))
}

/// getAshAttacks for the weapon with this name, or this weapon (TS `getAshAttacks`): `[{ash, variant?}]`. `limit`
/// is `{steps}`, `{seconds}` or undefined; `ammo_key` the ammunition a ranged weapon fires, if any.
#[wasm_bindgen(js_name = getAshAttacks)]
pub fn get_ash_attacks_js(
    weapon: JsValue,
    choice: &str,
    two_handing: bool,
    chain_weight: f64,
    sum_chains: bool,
    limit: JsValue,
    ammo_key: Option<String>,
) -> Result<JsValue, JsError> {
    let data = game_data()?;
    let weapon = weapon_arg(&data, weapon, ammo_key.as_deref())?;
    let limit: Option<ChainLimit> = serde_wasm_bindgen::from_value(limit)?;
    let attacks = get_ash_attacks(
        &data,
        &weapon,
        choice,
        two_handing,
        chain_weight,
        sum_chains,
        limit.as_ref(),
    )
    .map_err(|error| JsError::new(&error.0))?;
    to_js(&attacks)
}

/// getAshAttack for the weapon with this name, or this weapon (TS `getAshAttack`): `{skill, attack}` or
/// `{unavailableReason, shown?}`. `offhand_name` is a powerstance attack's left hand weapon's
/// weaponName.
#[allow(clippy::too_many_arguments)]
#[wasm_bindgen(js_name = getAshAttack)]
pub fn get_ash_attack_js(
    weapon: JsValue,
    choice: &str,
    two_handing: bool,
    chain_weight: f64,
    sum_chains: bool,
    limit: JsValue,
    offhand_name: Option<String>,
    ammo_key: Option<String>,
) -> Result<JsValue, JsError> {
    let data = game_data()?;
    let weapon = weapon_arg(&data, weapon, ammo_key.as_deref())?;
    let limit: Option<ChainLimit> = serde_wasm_bindgen::from_value(limit)?;
    let attack = get_ash_attack(
        &data,
        &weapon,
        choice,
        two_handing,
        chain_weight,
        sum_chains,
        limit.as_ref(),
        offhand_name.as_deref(),
    )
    .map_err(|error| JsError::new(&error.0))?;
    to_js(&attack)
}

/// The Ash of War picker's choices, `[{value, label}]` (TS `getAshChoices`)
#[wasm_bindgen(js_name = getAshChoices)]
pub fn get_ash_choices_js() -> Result<JsValue, JsError> {
    let data = game_data()?;
    to_js(&get_ash_choices(&data))
}

/// A buff argument: its key (getBuffKey), or the buff itself (as buffs.json or the page data has it)
#[derive(serde::Deserialize)]
#[serde(untagged)]
enum BuffArg {
    Key(String),
    Buff(Box<Buff>),
}

/// getBuffEffects for these buffs (by key, or the buffs themselves), in this order (for tests)
#[wasm_bindgen(js_name = getBuffEffects)]
pub fn get_buff_effects_js(buffs: JsValue, stack_tier: u8, health: f64) -> Result<JsValue, JsError> {
    let data = game_data()?;
    let args: Vec<BuffArg> = serde_wasm_bindgen::from_value(buffs)?;
    let mut buffs: Vec<&Buff> = Vec::new();
    for arg in &args {
        buffs.push(match arg {
            BuffArg::Key(key) => data
                .buffs
                .iter()
                .find(|buff| &get_buff_key(buff) == key)
                .ok_or_else(|| JsError::new(&format!("no buff {key}")))?,
            BuffArg::Buff(buff) => buff,
        });
    }
    to_js(&get_buff_effects(&buffs, stack_tier, health))
}

/// getHpStops for the buffs with these keys (getBuffKey)
#[wasm_bindgen(js_name = getHpStops)]
pub fn get_hp_stops_js(buff_keys: Vec<String>) -> Result<Vec<f64>, JsError> {
    let data = game_data()?;
    Ok(get_hp_stops(&find_buffs(&data, &buff_keys)?))
}

/// buffsConflict for the buffs with these two keys
#[wasm_bindgen(js_name = buffsConflict)]
pub fn buffs_conflict_js(a: &str, b: &str) -> Result<bool, JsError> {
    let data = game_data()?;
    let buffs = find_buffs(&data, &[a.to_string(), b.to_string()])?;
    Ok(buffs_conflict(buffs[0], buffs[1]))
}

/// getEnemySettings for an enemy (by its getEnemyKey) in an area (by name), or getAreaSettings
/// without an enemy key; throws above NG+7, as the TS does
#[wasm_bindgen(js_name = getEnemySettings)]
pub fn get_enemy_settings_js(
    area_name: &str,
    enemy_key: Option<String>,
    ng_plus: u32,
    radahn_beaten: bool,
) -> Result<JsValue, JsError> {
    with_enemy_area(area_name, |file, area| {
        let settings = match enemy_key {
            None => get_area_settings(file, area, ng_plus)?,
            Some(key) => {
                let enemy = find_enemy(file, area, &key)?;
                get_enemy_settings(file, area, enemy, ng_plus, radahn_beaten)?
            }
        };
        to_js(&settings)
    })
}

/// Calls `f` with the enemy area with this name and the file it's in (the debug Training Dummy
/// area isn't in the game data's file)
fn with_enemy_area<R>(
    area_name: &str,
    f: impl FnOnce(&EnemiesFile, &EnemyArea) -> Result<R, JsError>,
) -> Result<R, JsError> {
    let data = game_data()?;
    let dummy;
    let file = if area_name == TRAINING_DUMMY_AREA && !data.enemies.areas.iter().any(|area| area.name == area_name) {
        dummy = training_dummy();
        &dummy
    } else {
        &data.enemies
    };
    let area = file
        .areas
        .iter()
        .find(|area| area.name == area_name)
        .ok_or_else(|| JsError::new(&format!("no enemy area named {area_name}")))?;
    f(file, area)
}

/// The enemy with this key (getEnemyKey) in an area
fn find_enemy<'a>(file: &EnemiesFile, area: &'a EnemyArea, key: &str) -> Result<&'a Enemy, JsError> {
    area.enemies
        .iter()
        .find(|enemy| get_enemy_key(file, enemy) == key)
        .ok_or_else(|| JsError::new(&format!("no enemy {key} in {}", area.name)))
}

/// The page's lists (er_calc `PageData`: weapon summaries, buffs, ammunition, enemy areas… with
/// their keys, labels and descriptions); with `debug`, the Training Dummy area too
#[wasm_bindgen(js_name = getPageData)]
pub fn get_page_data(debug: bool) -> Result<JsValue, JsError> {
    let data = game_data()?;
    to_js(&page_data(&data, debug))
}

/// The buffs with these keys (getBuffKey), in the game data's order; keys it doesn't have are left
/// out, as the page picks the selected buffs
fn buffs_with_keys<'a>(data: &'a GameData, keys: &[String]) -> Vec<&'a Buff> {
    data.buffs
        .iter()
        .filter(|buff| keys.contains(&get_buff_key(buff)))
        .collect()
}

/// The stats the buffs with these keys add (TS `getBuffStats`)
#[wasm_bindgen(js_name = getBuffStats)]
pub fn get_buff_stats_js(buff_keys: Vec<String>) -> Result<JsValue, JsError> {
    let data = game_data()?;
    to_js(&get_buff_stats(&buffs_with_keys(&data, &buff_keys)))
}

/// The stat whose part of a catalyst's spell scaling multiplies the buffs' flat attack, e.g. "fai",
/// or undefined (TS `getSpellScalingAttribute`)
#[wasm_bindgen(js_name = getSpellScalingAttribute)]
pub fn get_spell_scaling_attribute_js(buff_keys: Vec<String>) -> Result<Option<String>, JsError> {
    let data = game_data()?;
    Ok(get_spell_scaling_attribute(&buffs_with_keys(&data, &buff_keys)).map(|attribute| attribute.name().to_string()))
}

/// The keys of the weapon buffs the state's powerstance off hand weapon can take (TS
/// `getOffhandBuffChoices` of `getOffhandWeaponData`)
#[wasm_bindgen(js_name = getOffhandBuffChoices)]
pub fn get_offhand_buff_choices_js(state: JsValue) -> Result<Vec<String>, JsError> {
    let data = game_data()?;
    let state: RequestState = serde_wasm_bindgen::from_value(state)?;
    let offhand = get_offhand_weapon_data(&data, state.offhand_weapon.as_deref(), state.offhand_affinity_id);
    Ok(get_offhand_buff_choices(&data, offhand.as_deref())
        .into_iter()
        .map(get_buff_key)
        .collect())
}

fn find_buffs<'a>(data: &'a GameData, keys: &[String]) -> Result<Vec<&'a Buff>, JsError> {
    keys.iter()
        .map(|key| {
            data.buffs
                .iter()
                .find(|buff| &get_buff_key(buff) == key)
                .ok_or_else(|| JsError::new(&format!("no buff {key}")))
        })
        .collect()
}

/// The weapon with this name, or a ranged weapon's with its ammunition's label, e.g. "Longbow
/// (Arrow)" (TS `findWeaponWithAmmo` with `withAmmo`, as pins name weapons), whole; undefined for a
/// name that's neither
#[wasm_bindgen(js_name = findWeapon)]
pub fn find_weapon_js(name: &str) -> Result<JsValue, JsError> {
    let data = game_data()?;
    match er_calc::requests::find_weapon(&data, name) {
        Some(found) => to_js(&*found.weapon),
        None => Ok(JsValue::UNDEFINED),
    }
}

/// The weapon with this name firing the ammunition with this key (getAmmoKey): TS `withAmmo`
#[wasm_bindgen(js_name = getAmmoWeapon)]
pub fn get_ammo_weapon(weapon_name: &str, ammo_key: &str) -> Result<JsValue, JsError> {
    let data = game_data()?;
    to_js(&*find_weapon(&data, weapon_name, Some(ammo_key))?)
}

/// The attack picker's choices for the state's picked weapons (TS `getAttackChoices` of
/// appRequests.ts' picked weapon list). `state` is the app state (fields RequestState doesn't read
/// are ignored).
#[wasm_bindgen(js_name = getAttackChoices)]
pub fn get_attack_choices_js(state: JsValue) -> Result<Vec<String>, JsError> {
    let data = game_data()?;
    let state: RequestState = serde_wasm_bindgen::from_value(state)?;
    Ok(get_attack_choices(&data, &state))
}

/// The picked attacks that are choices: a riposte the picked enemy can't take becomes one it can
/// (TS `getChosenAttacks`)
#[wasm_bindgen(js_name = getChosenAttacks)]
pub fn get_chosen_attacks_js(saved_attacks: Vec<String>, attack_choices: Vec<String>) -> Vec<String> {
    get_chosen_attacks(&saved_attacks, &attack_choices)
}

/// The Ash of War picker's choices for the state's picked weapons (TS `getUsableAshChoices`):
/// `[{value, label}]`
#[wasm_bindgen(js_name = getUsableAshChoices)]
pub fn get_usable_ash_choices_js(state: JsValue) -> Result<JsValue, JsError> {
    let data = game_data()?;
    let state: RequestState = serde_wasm_bindgen::from_value(state)?;
    to_js(&get_usable_ash_choices(&data, &state))
}

/// Whether the weapon with this name can be two handed, for the attack if given (TS `canTwoHand`).
/// A ranged weapon can be named with its ammunition, e.g. "Longbow (Arrow)" (as pins name it).
#[wasm_bindgen(js_name = canTwoHand)]
pub fn can_two_hand_js(weapon_name: &str, attack: Option<String>) -> Result<bool, JsError> {
    let data = game_data()?;
    let weapon = er_calc::requests::find_weapon(&data, weapon_name)
        .ok_or_else(|| JsError::new(&format!("no weapon named {weapon_name}")))?
        .weapon;
    Ok(can_two_hand(&data, &weapon, attack.as_deref()))
}

/// Whether a request with its weapons by name passes the weapon settings' filters that apply
/// before optimizing (TS `passesFilters`). Throws "no weapon named X" for an unknown weapon name.
#[wasm_bindgen(js_name = passesFilters)]
pub fn passes_filters_js(request: JsValue, filters: JsValue) -> Result<bool, JsError> {
    let data = game_data()?;
    let request: BuildRequest<WeaponRef> = serde_wasm_bindgen::from_value(request)?;
    let filters: WeaponFilters = serde_wasm_bindgen::from_value(filters)?;
    let weapon = resolve_weapon(&data, &request.weapon.0)?;
    Ok(passes_filters(&request, &weapon, &filters, &data))
}

/// The damage types and statuses a request with its weapons by name can deal or build up, before
/// any stats (TS `getRequestTypes`, as an array). Throws "no weapon named X" for an unknown name.
#[wasm_bindgen(js_name = getRequestTypes)]
pub fn get_request_types_js(request: JsValue) -> Result<Vec<u32>, JsError> {
    let data = game_data()?;
    let request: BuildRequest<WeaponRef> = serde_wasm_bindgen::from_value(request)?;
    let weapon = resolve_weapon(&data, &request.weapon.0)?;
    Ok(get_request_types(&request, &weapon, &data)
        .into_iter()
        .map(|attack_power_type| attack_power_type as u32)
        .collect())
}

/// Builds the optimizer's requests for one app state (er_calc RequestBuilder), with weapons by name
/// (src/app/rustRequests.ts), as the workers take them. Holds the builder, made once for the state, and the game data it was
/// made with; free() it when done.
#[wasm_bindgen(js_name = RequestBuilder)]
pub struct RequestBuilderJs {
    /// Borrows `data` (not for 'static: see `builder`). Declared first, so it's dropped first.
    builder: RequestBuilder<'static>,
    /// The game data `builder` borrows, kept alive (and never changed) as long as it is
    _data: Rc<GameData>,
}

impl RequestBuilderJs {
    /// The builder, borrowing the game data for as long as `self` (so its borrow can't outlive it)
    fn builder(&self) -> &RequestBuilder<'_> {
        &self.builder
    }
}

#[wasm_bindgen(js_class = RequestBuilder)]
impl RequestBuilderJs {
    /// `state` is the app state (fields RequestState doesn't read are ignored). Throws "game data
    /// not loaded" before loadGameData, and where the TS getAppRequests would throw for the state.
    #[wasm_bindgen(constructor)]
    pub fn new(state: JsValue) -> Result<RequestBuilderJs, JsError> {
        let data = game_data()?;
        let state: RequestState = serde_wasm_bindgen::from_value(state)?;
        // SAFETY: the GameData is in an Rc's heap allocation, so it doesn't move, and nothing
        // changes it after loadGameData (which replaces the Rc in GAME_DATA, not the data in it).
        // The builder that borrows it is stored next to that Rc and dropped before it (field
        // order), and is only lent out for as long as `self` (`builder()`), so the borrow never
        // outlives the data.
        let borrowed: &'static GameData = unsafe { &*Rc::as_ptr(&data) };
        let builder = RequestBuilder::new(borrowed, &state).map_err(|error| JsError::new(&error.0))?;
        Ok(RequestBuilderJs { builder, _data: data })
    }

    /// The table's requests (TS getAppRequests): `{requests, attacks, attackIds, nonFinite,
    /// movesetsMissing, plan}`, the requests as JSON strings (see requests_to_js)
    #[wasm_bindgen(js_name = appRequests)]
    pub fn app_requests(&self) -> Result<JsValue, JsError> {
        let requests = self.builder().app_requests().map_err(|error| JsError::new(&error.0))?;
        let object = requests_to_js(&requests.requests)?;
        set(&object, "movesetsMissing", &requests.movesets_missing.into())?;
        set(&object, "plan", &to_js(&requests.plan)?)?;
        Ok(object.into())
    }

    /// One weapon's requests with a row's choices (`{attack, ashOfWar, upgradeLevel, twoHanding}`,
    /// e.g. a pin), as TS getAppRequests' getWeaponRequests(weapon, unavailableReason, choice):
    /// `{requests, attacks, attackIds, nonFinite}` (see requests_to_js). `weapon_name` is a game data
    /// weapon's name or a ranged
    /// weapon's with its ammunition's label, e.g. "Longbow (Arrow)".
    #[wasm_bindgen(js_name = weaponRequests)]
    pub fn weapon_requests(
        &self,
        weapon_name: &str,
        unavailable_reason: Option<String>,
        choice: JsValue,
    ) -> Result<JsValue, JsError> {
        let choice: RowChoice = serde_wasm_bindgen::from_value(choice)?;
        let requests = self
            .builder()
            .weapon_requests(weapon_name, unavailable_reason.as_deref(), &choice)
            .map_err(|error| JsError::new(&error.0))?;
        Ok(requests_to_js(&requests.requests)?.into())
    }
}

/// Sets an object's property
fn set(object: &js_sys::Object, key: &str, value: &JsValue) -> Result<(), JsError> {
    Reflect::set(object, &JsValue::from_str(key), value)
        .map(|_| ())
        .map_err(|_| JsError::new("couldn't set a property"))
}

/// Requests for the page, cheaper to send than objects: `{requests, attacks, attackIds,
/// nonFinite}`. `requests` holds each request's JSON (serde_json), so the page can compare it
/// with the last call's and parse only the ones that changed. Its attack data is 0 there; its index
/// into `attacks` (each attack's JSON, written once: many requests share one) is in `attackIds` (-1
/// for none). JSON writes NaN and
/// infinite numbers as null, so a request holding one is also in `nonFinite` as `[index, request
/// object]`, to use in its place.
fn requests_to_js(requests: &[BuildRequest<WeaponRef>]) -> Result<js_sys::Object, JsError> {
    let strings = Array::new_with_length(requests.len() as u32);
    let non_finite = Array::new();
    let mut attacks = interned::Attacks::default();
    let mut attack_ids = Vec::with_capacity(requests.len());
    for (i, request) in requests.iter().enumerate() {
        let (json, attack) =
            interned::to_json(request, &mut attacks).map_err(|error| JsError::new(&error.to_string()))?;
        attack_ids.push(attack.map_or(-1, |index| index as i32));
        strings.set(i as u32, JsValue::from_str(&json));
        if non_finite::has_non_finite(request) {
            non_finite.push(&Array::of2(&JsValue::from(i as u32), &to_js(request)?));
        }
    }
    let object = js_sys::Object::new();
    set(&object, "requests", &strings)?;
    let attack_strings = Array::new_with_length(attacks.list.len() as u32);
    for (i, json) in attacks.list.iter().enumerate() {
        attack_strings.set(i as u32, JsValue::from_str(json));
    }
    set(&object, "attacks", &attack_strings)?;
    set(&object, "attackIds", &js_sys::Int32Array::from(&attack_ids[..]))?;
    set(&object, "nonFinite", &non_finite)?;
    Ok(object)
}

#[wasm_bindgen(start)]
fn start() {
    // Panics show their message in the console instead of "unreachable"
    console_error_panic_hook::set_once();
}

/// Results as plain objects (serde-wasm-bindgen makes maps into JS Maps by default), None as null
/// (e.g. a weapon's `url: string | null`; optional fields are left out, not set to null)
fn to_js<T: Serialize>(value: &T) -> Result<JsValue, JsError> {
    let serializer = serde_wasm_bindgen::Serializer::new()
        .serialize_maps_as_objects(true)
        .serialize_missing_as_null(true);
    Ok(value.serialize(&serializer)?)
}

/// getWeaponAttack for one weapon with each set of options (`{attributes, twoHanding, upgradeLevel,
/// …}`), so the weapon is converted once
#[wasm_bindgen(js_name = getWeaponAttacks)]
pub fn get_weapon_attacks(weapon: JsValue, options: JsValue) -> Result<JsValue, JsError> {
    let weapon: Weapon = serde_wasm_bindgen::from_value(weapon)?;
    let options: Vec<WeaponAttackOptions> = serde_wasm_bindgen::from_value(options)?;
    let results = options
        .iter()
        .map(|options| get_weapon_attack(&weapon, options))
        .collect::<Result<Vec<_>, _>>()?;
    to_js(&results)
}

/// optimizeAttributes: the best attributes at every level (`OptimizationCurve`, allocations a
/// Uint8Array), or null if the objective doesn't apply to the weapon
#[wasm_bindgen(js_name = optimizeAttributes)]
pub fn optimize_attributes_js(options: JsValue) -> Result<JsValue, JsError> {
    let options: OptimizeOptions = serde_wasm_bindgen::from_value(options)?;
    match optimize_attributes(&options)? {
        Some(curve) => to_js(&curve),
        None => Ok(JsValue::NULL),
    }
}

/// getBreakdown: where the objective value comes from for the given leveled attributes
#[wasm_bindgen(js_name = getBreakdown)]
pub fn get_breakdown_js(options: JsValue, leveled: JsValue) -> Result<JsValue, JsError> {
    let options: OptimizeOptions = serde_wasm_bindgen::from_value(options)?;
    let leveled: Attributes = serde_wasm_bindgen::from_value(leveled)?;
    to_js(&get_breakdown(&options, &leveled)?)
}

/// optimizeBuild with optimizeAttributes finding the curve: one weapon's build (`BuildResult`,
/// curve.values and dps arrays, curve.allocations a Uint8Array). Throws on a calculation error,
/// like the TS (the worker turns it into getErrorResult). `on_curve_options`, if given, is called
/// with each optimizeAttributes options the build finds a curve for (for tests); what it throws is
/// thrown on.
#[wasm_bindgen(js_name = optimizeBuild)]
pub fn optimize_build_js(request: JsValue, on_curve_options: Option<js_sys::Function>) -> Result<JsValue, JsValue> {
    let request: BuildRequest = serde_wasm_bindgen::from_value(request)?;
    let Some(callback) = on_curve_options else {
        return Ok(to_js(
            &optimize_build(&request, &mut optimize_attributes).map_err(JsError::from)?,
        )?);
    };
    let mut thrown = None;
    let result = optimize_build(&request, &mut |options| {
        if thrown.is_none() {
            let called = to_js(options)
                .map_err(JsValue::from)
                .and_then(|options| callback.call1(&JsValue::NULL, &options));
            thrown = called.err();
        }
        optimize_attributes(options)
    });
    if let Some(thrown) = thrown {
        return Err(thrown);
    }
    Ok(to_js(&result.map_err(JsError::from)?)?)
}

/// A request with its weapons by name (as request building gives them), with the weapons looked up
/// in the loaded game data. Throws "game data not loaded" before loadGameData, and "no weapon named
/// X" for a name that's neither a game weapon nor a ranged weapon with its ammunition.
fn resolve_request(request: JsValue) -> Result<BuildRequest, JsError> {
    let data = game_data()?;
    let request: BuildRequest<WeaponRef> = serde_wasm_bindgen::from_value(request)?;
    Ok(request.resolve(&data)?)
}

/// optimizeBuild on a request with its weapons by name (resolve_request): one weapon's build, as
/// optimizeBuild gives it (for the page's getAttackSteps). Throws on a calculation error.
#[wasm_bindgen(js_name = optimizeBuildNamed)]
pub fn optimize_build_named(request: JsValue) -> Result<JsValue, JsError> {
    let request = resolve_request(request)?;
    to_js(&optimize_build(&request, &mut optimize_attributes)?)
}

/// optimizeBuild with the curve cache, on a request with its weapons by name (resolve_request):
/// one weapon's build, as the worker sends it but for the worker's own changes to it
/// (attackStepsText etc.). curve.values and dps are Float64Arrays. A calculation error (a bug)
/// gives a not applicable result saying so, logged to the console, so the rest of the run still
/// finishes (the worker's optimizeBuildSafely).
#[wasm_bindgen(js_name = optimizeBuildCached)]
pub fn optimize_build_cached(request: JsValue) -> Result<JsValue, JsError> {
    let request = resolve_request(request)?;
    let result =
        CURVE_CACHE.with_borrow_mut(|cache| optimize_build(&request, &mut |options| cache.find_curve(options)));
    let result = result.unwrap_or_else(|error| {
        console_error(&format!("Calculating {} failed: {error}", request.weapon.name));
        get_error_result(&request, &error)
    });
    result_to_js(result)
}

/// A not applicable result saying what went wrong, for a request with its weapons by name the
/// worker couldn't calculate (TS `getErrorResult`). Only its weapon is looked up (the result reads
/// no other), so an off hand weapon or catalyst name that isn't found doesn't matter. Throws if the
/// request can't be read or its weapon found.
#[wasm_bindgen(js_name = getErrorResult)]
pub fn get_error_result_js(request: JsValue, error: &str) -> Result<JsValue, JsError> {
    let data = game_data()?;
    let mut request: BuildRequest<WeaponRef> = serde_wasm_bindgen::from_value(request)?;
    request.offhand = None;
    request.catalyst = None;
    let request = request.resolve(&data)?;
    result_to_js(get_error_result(&request, &CalcError(error.to_owned())))
}

/// A result with its curve's values and dps as Float64Arrays, as the TS has them (so they move from
/// the worker without a copy)
fn result_to_js(mut result: BuildResult) -> Result<JsValue, JsError> {
    let values = std::mem::take(&mut result.curve.values);
    let dps = result.curve.dps.take();
    let path_values = result.curve.path.as_mut().map(|path| std::mem::take(&mut path.values));
    let js = to_js(&result)?;
    let curve = Reflect::get(&js, &"curve".into()).map_err(|_| JsError::new("no curve"))?;
    let set = |key: &str, value: &[f64]| {
        Reflect::set(&curve, &key.into(), &Float64Array::from(value))
            .map_err(|_| JsError::new("couldn't set the curve's arrays"))
    };
    set("values", &values)?;
    if let Some(dps) = dps {
        set("dps", &dps)?;
    }
    if let Some(path_values) = path_values {
        let path = Reflect::get(&curve, &"path".into()).map_err(|_| JsError::new("no path"))?;
        Reflect::set(&path, &"values".into(), &Float64Array::from(&path_values[..]))
            .map_err(|_| JsError::new("couldn't set the path's values"))?;
    }
    Ok(js)
}

/// The DPS curves of some requests with their weapons by name (the worker's handleDpsRequest):
/// each one's damage per second at every level as a Float64Array, through the curve cache, or
/// undefined if its attack's timing isn't known or the calculation fails, or a weapon name isn't
/// found (logged to the console). Throws "game data not loaded" before loadGameData.
#[wasm_bindgen(js_name = dpsCurves)]
pub fn dps_curves(requests: JsValue) -> Result<Array, JsError> {
    let data = game_data()?;
    let requests: Vec<BuildRequest<WeaponRef>> = serde_wasm_bindgen::from_value(requests)?;
    let curves = Array::new();
    for request in requests {
        let mut request = match request.resolve(&data) {
            Ok(request) => request,
            Err(error) => {
                console_error(&format!("Calculating a DPS curve failed: {error}"));
                curves.push(&JsValue::UNDEFINED);
                continue;
            }
        };
        request.fast = Some(false);
        request.dps_curve = Some(true);
        let result =
            CURVE_CACHE.with_borrow_mut(|cache| optimize_build(&request, &mut |options| cache.find_curve(options)));
        let curve = match result {
            Ok(result) => result.curve.dps.map(|dps| Float64Array::from(&dps[..]).into()),
            Err(error) => {
                console_error(&format!(
                    "Calculating {}'s DPS curve failed: {error}",
                    request.weapon.name
                ));
                None
            }
        };
        curves.push(&curve.unwrap_or(JsValue::UNDEFINED));
    }
    Ok(curves)
}

// For the in-game tests (test/engineApi.ts) and scripts/predict.ts: thin calls into er-calc

/// An enemy's (by its getEnemyKey) HP and defenses in an area (by name) at an NG+ level (TS
/// `getEnemyStats`): `{hp, defense}`; throws above NG+7
#[wasm_bindgen(js_name = getEnemyStats)]
pub fn get_enemy_stats_js(
    area_name: &str,
    enemy_key: &str,
    ng_plus: u32,
    radahn_beaten: bool,
) -> Result<JsValue, JsError> {
    with_enemy_area(area_name, |file, area| {
        let enemy = find_enemy(file, area, enemy_key)?;
        to_js(&get_enemy_stats(file, enemy, ng_plus, radahn_beaten)?)
    })
}

/// The weapon's base stance damage (TS `getStanceBase`)
#[wasm_bindgen(js_name = getStanceBase)]
pub fn get_stance_base_js(weapon: JsValue) -> Result<f64, JsError> {
    let data = game_data()?;
    let weapon: Weapon = serde_wasm_bindgen::from_value(weapon)?;
    Ok(get_stance_base(&data, &weapon))
}

/// A powerstance attack with its left hand hits' attack rows for the off hand weapon (TS
/// `withOffhandRows`)
#[wasm_bindgen(js_name = withOffhandRows)]
pub fn with_offhand_rows_js(
    attack: JsValue,
    main_weapon_name: &str,
    offhand_weapon_name: &str,
) -> Result<JsValue, JsError> {
    let data = game_data()?;
    let attack: AttackData = serde_wasm_bindgen::from_value(attack)?;
    to_js(&with_offhand_rows(attack, &data, main_weapon_name, offhand_weapon_name))
}

/// Why an attack too slow to roll in time can't be used (TS `tooSlowReason`)
#[wasm_bindgen(js_name = tooSlowReason)]
pub fn too_slow_reason() -> String {
    TOO_SLOW_REASON.to_string()
}

/// A weapon's own skill's buff cast again when it runs out, or null (TS `getSkillUpkeep`)
#[wasm_bindgen(js_name = getSkillUpkeep)]
pub fn get_skill_upkeep_js(weapon_name: &str, skill: &str) -> Result<JsValue, JsError> {
    let data = game_data()?;
    to_js(&get_skill_upkeep(&data, weapon_name, skill))
}

/// An Ash of War picker value for a skill's follow-up (TS `withFollowUp`)
#[wasm_bindgen(js_name = withFollowUp)]
pub fn with_follow_up_js(ash: &str, follow_up: &str) -> String {
    with_follow_up(ash, follow_up)
}

/// The ammunition's bonuses from the off hand weapon with this name (TS `getAmmoOffhandEffects`)
#[wasm_bindgen(js_name = getAmmoOffhandEffects)]
pub fn get_ammo_offhand_effects_js(weapon: JsValue, offhand_name: Option<String>) -> Result<JsValue, JsError> {
    let weapon: Weapon = serde_wasm_bindgen::from_value(weapon)?;
    to_js(&get_ammo_offhand_effects(&weapon, offhand_name.as_deref()))
}

/// Whether the off hand weapon powerstances with the main one (TS `powerstancesWith`)
#[wasm_bindgen(js_name = powerstancesWith)]
pub fn powerstances_with_js(main: JsValue, offhand: JsValue) -> Result<bool, JsError> {
    let main: Weapon = serde_wasm_bindgen::from_value(main)?;
    let offhand: Weapon = serde_wasm_bindgen::from_value(offhand)?;
    Ok(powerstances_with(&main, &offhand))
}

/// The equip load's damage multiplier for the Blue Dancer Charm (TS `getEquipWeightRate`)
#[wasm_bindgen(js_name = getEquipWeightRate)]
pub fn get_equip_weight_rate_js(weight: f64) -> f64 {
    get_equip_weight_rate(weight)
}

/// Percentage of max HP damage over all its ticks, each rounded down (TS `getHpDamage`)
#[wasm_bindgen(js_name = getHpDamage)]
pub fn get_hp_damage_js(hp_damage: JsValue, enemy_hp: f64, hp_burn_damage_rate: Option<f64>) -> Result<f64, JsError> {
    let hp_damage: HpDamage = serde_wasm_bindgen::from_value(hp_damage)?;
    Ok(get_hp_damage(
        &hp_damage,
        hp_damage.ticks,
        enemy_hp,
        hp_burn_damage_rate.unwrap_or(1.0),
    ))
}

/// A buff's upkeep with its cast time at this Dexterity (TS `getUpkeepAtDex`)
#[wasm_bindgen(js_name = getUpkeepAtDex)]
pub fn get_upkeep_at_dex_js(upkeep: JsValue, dex: f64) -> Result<JsValue, JsError> {
    let upkeep: SkillUpkeep = serde_wasm_bindgen::from_value(upkeep)?;
    to_js(&get_upkeep_at_dex(&upkeep, dex))
}

/// A ranged weapon firing this ammunition (TS `withAmmo`)
#[wasm_bindgen(js_name = withAmmo)]
pub fn with_ammo_js(weapon: JsValue, group: JsValue) -> Result<JsValue, JsError> {
    let weapon: Weapon = serde_wasm_bindgen::from_value(weapon)?;
    let group: AmmoGroup = serde_wasm_bindgen::from_value(group)?;
    to_js(&with_ammo(&weapon, &group))
}

/// The ammunition's names, any words they all end with once (TS `getAmmoLabel`)
#[wasm_bindgen(js_name = getAmmoLabel)]
pub fn get_ammo_label_js(group: JsValue) -> Result<String, JsError> {
    let group: AmmoGroup = serde_wasm_bindgen::from_value(group)?;
    Ok(get_ammo_label(&group))
}

/// The weapon's attack at an upgrade level (TS `getLevelAttack`)
#[wasm_bindgen(js_name = getLevelAttack)]
pub fn get_level_attack_js(weapon: JsValue, upgrade_level: u8) -> Result<JsValue, JsError> {
    let weapon: Weapon = serde_wasm_bindgen::from_value(weapon)?;
    to_js(&get_level_attack(&weapon, upgrade_level)?)
}

/// The weapon's scaling with a stat ("str"…) at an upgrade level, or undefined (TS
/// `getLevelScaling`)
#[wasm_bindgen(js_name = getLevelScaling)]
pub fn get_level_scaling_js(weapon: JsValue, upgrade_level: u8, attribute: JsValue) -> Result<Option<f64>, JsError> {
    let weapon: Weapon = serde_wasm_bindgen::from_value(weapon)?;
    let attribute: Attribute = serde_wasm_bindgen::from_value(attribute)?;
    Ok(get_level_scaling(&weapon, upgrade_level, attribute))
}

/// One damage type's damage after defense and negation (TS `getDamageAfterDefense`)
#[wasm_bindgen(js_name = getDamageAfterDefense)]
pub fn get_damage_after_defense_js(
    attack_power: f64,
    defense: JsValue,
    motion_value: Option<f64>,
) -> Result<f64, JsError> {
    let defense: Defense = serde_wasm_bindgen::from_value(defense)?;
    Ok(get_damage_after_defense(
        attack_power,
        &defense,
        motion_value.unwrap_or(100.0),
    ))
}

/// TS `DamageOptions` as getDamage takes them from JS
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct DamageOptionsJs {
    motion_value: Option<f64>,
    hits: Option<Vec<AttackHit>>,
    physical_negation: Option<ByPhysicalType>,
    damage_multipliers: Option<ByType<f64>>,
}

/// One damage type's damage with the options' hits or motion value (TS `getDamage`)
#[wasm_bindgen(js_name = getDamage)]
pub fn get_damage_js(
    damage_type: usize,
    attack_power: f64,
    defense: JsValue,
    options: JsValue,
) -> Result<f64, JsError> {
    let defense: Option<Defense> = serde_wasm_bindgen::from_value(defense)?;
    let options: DamageOptionsJs = serde_wasm_bindgen::from_value(options)?;
    let damage_options = DamageOptions::new(
        options.motion_value,
        options.hits.as_deref(),
        options.physical_negation.as_ref(),
        options.damage_multipliers.as_ref(),
    );
    Ok(get_damage(damage_type, attack_power, defense, &damage_options))
}

/// The objective's value at these leveled attributes, or undefined if it doesn't apply (TS
/// `evaluateObjective`)
#[wasm_bindgen(js_name = evaluateObjective)]
pub fn evaluate_objective_js(options: JsValue, leveled: JsValue) -> Result<Option<f64>, JsError> {
    let options: OptimizeOptions = serde_wasm_bindgen::from_value(options)?;
    let leveled: Attributes = serde_wasm_bindgen::from_value(leveled)?;
    Ok(evaluate_objective(&options, &leveled)?)
}
