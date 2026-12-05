//! ← src/app (request building): the game data files, and the attacks and requests the page builds
//! from them for the optimizer. This module is src/app/appRequests.ts: the app state's settings
//! ([`RequestState`]) worked out into requests ([`RequestBuilder`]).

pub mod ammo;
pub mod ashes;
pub mod buffs;
pub mod data;
pub mod enemies;
pub mod filters;
pub mod movesets;
pub mod ranged;
pub mod regulation;
pub mod weapon_requests;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

pub use data::{GameData, GameDataFiles};
pub use regulation::{decode_regulation_data, EncodedRegulationData};

use crate::attack_power::PHYSICAL;
use crate::attributes::{Attribute, ByAttribute};
use crate::calculator::CalcError;
use crate::js::{self, js_max};
use crate::optimizer::build::attack::CriticalEffects;
use crate::optimizer::build::buffs::{BuffEffect, Hand};
use crate::optimizer::build::weapons::MAX_REGULAR_UPGRADE_LEVEL;
use crate::optimizer::build::{BuildRequest, WeaponRef};
use crate::optimizer::defense::{ByPhysicalType, Defense, Defenses};
use crate::optimizer::starting_classes::{
    get_character_level, get_planned_stats, PartialStats, StartingClassName, Stats,
};
use crate::optimizer::Objective;
use crate::weapon::{weapon_type, EnemyType, Weapon};
use ammo::{get_ammo_label, weapon_type_ammo_class, with_ammo};
use ashes::{get_ash_choices, parse_ash_choice, Choice, FIXED_SKILLS_CHOICE};
use buffs::{
    get_buff_effects, get_buff_key, get_buff_stats, get_spell_scaling_attribute, is_buffable,
    is_weapon_only_buff,
};
use data::{Buff, BuffKind, BuffType};
use enemies::get_ng_plus_stance_rate;
use filters::{passes_filters, Toggled, WeaponFilters};
use movesets::{get_attack_data, is_riposte_attack, ChainLimit, ALL_ATTACKS};
use weapon_requests::{
    get_attributes, get_buff_selection, get_enabled_limits, get_table_requests, RowChoice,
    TableRequestInput, WeaponInput, WeaponRequestContext, WorkingRequest,
};

/// One handed or two handed (TS `Grip`)
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub enum Grip {
    #[serde(rename = "1h")]
    OneHanded,
    #[serde(rename = "2h")]
    TwoHanded,
}

/// What the level limit limits: levels to gain, the level to stop at, or runes to spend
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LevelLimitMode {
    Additional,
    Absolute,
    Runes,
}

/// The level limit's value for each mode (TS `Record<LevelLimitMode, number>`)
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct LevelLimitValues {
    #[serde(default, deserialize_with = "js::opt_number")]
    pub additional: Option<f64>,
    #[serde(default, deserialize_with = "js::opt_number")]
    pub absolute: Option<f64>,
    #[serde(default, deserialize_with = "js::opt_number")]
    pub runes: Option<f64>,
}

impl LevelLimitValues {
    pub fn get(&self, mode: LevelLimitMode) -> Option<f64> {
        match mode {
            LevelLimitMode::Additional => self.additional,
            LevelLimitMode::Absolute => self.absolute,
            LevelLimitMode::Runes => self.runes,
        }
    }
}

/// TS `LevelLimit`
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct LevelLimit {
    pub enabled: bool,
    pub mode: LevelLimitMode,
    pub values: LevelLimitValues,
}

/// Minimum gain per level, in points or percent of the current value if relative
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct MinGainSetting {
    pub enabled: bool,
    pub value: f64,
    pub relative: bool,
}

/// The limit settings (TS `LimitSettings`)
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LimitSettings {
    pub max_levels: LevelLimit,
    pub min_gain: MinGainSetting,
    pub target_value: Toggled<f64>,
    pub target_potential: Toggled<f64>,
    pub min_potential_per_remaining_level: Toggled<f64>,
}

/// Chains cut short: to a number of steps, or the steps that fit a time budget
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ChainLimitMode {
    None,
    Steps,
    Seconds,
}

/// TS `ChainLimitSetting`
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct ChainLimitSetting {
    pub mode: ChainLimitMode,
    /// Any number: a scenario can set e.g. 2.5, 0 or -1 (scenario.ts only checks it's finite)
    pub steps: f64,
    /// From the press until a roll can start after the last step
    pub seconds: f64,
}

/// The app state's fields request building reads (TS `AppState`, the ones getAppRequests and its
/// steps read). Other fields are ignored, so the page can pass its whole state.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestState {
    pub starting_class: StartingClassName,
    pub stats: Stats,
    pub planned_stats: PartialStats,
    /// Selected buffs, by getBuffKey
    pub buffs: Vec<String>,
    pub stack_tier: u8,
    pub health: f64,
    /// The staff or seal weapon buff spells are cast with, by weapon name ("" for none)
    pub catalyst: String,
    pub catalyst_upgrade_level: u32,
    pub equip_weight: f64,
    /// Base weapon names
    pub selected_weapons: Vec<String>,
    pub weapon_types: Vec<u32>,
    /// The picked enemy's ripostes, or null without an enemy
    pub enemy_ripostes: Option<Vec<String>>,
    pub attacks: Vec<String>,
    pub ashes_of_war: Vec<String>,
    pub objective: Objective,
    pub offhand_weapon: Option<String>,
    pub offhand_affinity_id: Option<i32>,
    pub offhand_upgrade_level: u32,
    /// The off hand weapon's weapon buff (a buff key), or null for none
    pub offhand_buff: Option<String>,
    pub chain_weight: f64,
    pub sum_chains: bool,
    pub physical_negation: ByPhysicalType,
    #[serde(deserialize_with = "js::js_object")]
    pub critical_effects: CriticalEffects,
    pub hp_burn_damage_rate: f64,
    pub enemy_types: Vec<EnemyType>,
    pub limits: LimitSettings,
    pub fast_mode: bool,
    pub meet_requirements: bool,
    pub chain_limit: ChainLimitSetting,
    pub enemy_hp: f64,
    pub stance_damage_rate: f64,
    pub ng_plus: u32,
    pub enemy_key: Option<String>,
    pub enemy_in_realm_of_shadow: Option<bool>,
    pub scadutree_blessing: bool,
    pub scadutree_blessing_level: f64,
    /// Physical defense is here, but negation depends on the attack's physical type
    pub defenses: Defenses,
    pub affinity_ids: Vec<i32>,
    /// Ammunition fired from ranged weapons (getAmmoKey)
    pub selected_ammo: Vec<String>,
    pub only_buffable: bool,
    pub grips: Vec<Grip>,
    pub upgrade_levels: Vec<u32>,
    pub weapon_filters: WeaponFilters,
}

/// The Scadutree Blessing's damage multiplier against enemies by level (TS
/// `scadutreeBlessingRates`)
pub const SCADUTREE_BLESSING_RATES: [f64; 21] = [
    1.0, 1.1, 1.2, 1.25, 1.3, 1.35, 1.425, 1.5, 1.55, 1.6, 1.65, 1.75, 1.85, 1.875, 1.9, 1.925,
    1.95, 1.975, 2.0, 2.025, 2.05,
];

/// Whether the Scadutree Blessing applies: a picked enemy decides (TS `getScadutreeBlessing`)
pub fn get_scadutree_blessing(state: &RequestState) -> bool {
    match (&state.enemy_key, state.enemy_in_realm_of_shadow) {
        (Some(_), Some(in_realm_of_shadow)) => in_realm_of_shadow,
        _ => state.scadutree_blessing,
    }
}

/// TS `getScadutreeBlessingRate` (`scadutreeBlessingRates[level] ?? 1`)
pub fn get_scadutree_blessing_rate(applies: bool, level: f64) -> f64 {
    if !applies || level.fract() != 0.0 || level < 0.0 {
        return 1.0;
    }
    SCADUTREE_BLESSING_RATES
        .get(level as usize)
        .copied()
        .unwrap_or(1.0)
}

/// The picked buffs, in the data's order (TS `getSelectedBuffs`)
pub fn get_selected_buffs<'a>(buffs: &'a [Buff], keys: &[String]) -> Vec<&'a Buff> {
    buffs
        .iter()
        .filter(|buff| keys.contains(&get_buff_key(buff)))
        .collect()
}

/// Weapons' passives, by weapon name; the last of a name wins (TS `getPassives`)
pub fn get_passives(buffs: &[Buff]) -> HashMap<&str, &Buff> {
    buffs
        .iter()
        .filter(|buff| buff.kind == BuffKind::Offhand)
        .map(|buff| (buff.name.as_str(), buff))
        .collect()
}

/// Staves and seals for weapon buff spells that scale with them, one of each (TS `getCatalysts`)
pub fn get_catalysts(weapons: &[Arc<Weapon>]) -> Vec<&Arc<Weapon>> {
    let mut seen: HashSet<&str> = HashSet::new();
    weapons
        .iter()
        .filter(|weapon| seen.insert(weapon.weapon_name.as_str()))
        .filter(|weapon| weapon.casts_spells())
        .collect()
}

/// The chosen catalyst if it can cast the weapon buff, and the requirements for casting it (TS
/// `getCasting`); None for a weapon buff that doesn't scale with a catalyst
pub fn get_casting(
    catalysts: &[&Arc<Weapon>],
    catalyst_name: &str,
    weapon_buff: Option<&Buff>,
) -> Option<(Option<Arc<Weapon>>, ByAttribute<f64>)> {
    let weapon_buff = weapon_buff?;
    let spell_scaling = get_spell_scaling_attribute(&[weapon_buff])?;
    let catalyst = catalysts
        .iter()
        .find(|weapon| {
            weapon.weapon_name == catalyst_name
                && if spell_scaling == Attribute::Int {
                    weapon.sorcery_tool == Some(true)
                } else {
                    weapon.incantation_tool == Some(true)
                }
        })
        .map(|weapon| (*weapon).clone());
    let mut casting_requirements: ByAttribute<f64> = ByAttribute::default();
    let none = ByAttribute::default();
    for requirements in [
        catalyst
            .as_ref()
            .map_or(&none, |catalyst| &catalyst.requirements),
        weapon_buff.requirements.as_ref().unwrap_or(&none),
    ] {
        for (index, &value) in requirements.entries() {
            let previous = casting_requirements.0[index].unwrap_or(0.0);
            casting_requirements.0[index] = Some(js_max([previous, value]));
        }
    }
    Some((catalyst, casting_requirements))
}

/// The picked weapon names that exist (TS `getValidSelectedWeapons`)
pub fn get_valid_selected_weapons(data: &GameData, selected: &[String]) -> Vec<String> {
    let names: HashSet<&str> = data
        .weapons
        .iter()
        .map(|weapon| weapon.weapon_name.as_str())
        .collect();
    selected
        .iter()
        .filter(|name| names.contains(name.as_str()))
        .cloned()
        .collect()
}

/// One version of each weapon picked by name or type, in the data's order (TS
/// `getPickedWeaponList` of `getPickedWeapons`)
pub fn get_picked_weapon_list<'a>(
    data: &'a GameData,
    valid_selected_weapons: &[String],
    weapon_types: &[u32],
) -> Vec<&'a Arc<Weapon>> {
    let has_type = |weapon_type: u32| weapon_types.contains(&weapon_type);
    let mut picked: HashSet<&str> = valid_selected_weapons.iter().map(String::as_str).collect();
    for weapon in &data.weapons {
        if has_type(weapon.weapon_type)
            || (weapon.sorcery_tool == Some(true) && has_type(weapon_type::GLINTSTONE_STAFF))
            || (weapon.incantation_tool == Some(true) && has_type(weapon_type::SACRED_SEAL))
        {
            picked.insert(weapon.weapon_name.as_str());
        }
    }
    let mut seen: HashSet<&str> = HashSet::new();
    data.weapons
        .iter()
        .filter(|weapon| {
            picked.contains(weapon.weapon_name.as_str()) && seen.insert(weapon.weapon_name.as_str())
        })
        .collect()
}

/// Attacks some picked weapon has (all of them with none picked); with an enemy picked, only the
/// ripostes it can take (TS `getAttackChoices`)
fn attack_choices(
    data: &GameData,
    enemy_ripostes: Option<&[String]>,
    picked_weapon_list: &[&Arc<Weapon>],
) -> Vec<String> {
    ALL_ATTACKS
        .iter()
        .filter(|&&attack| {
            enemy_ripostes.is_none_or(|ripostes| {
                !is_riposte_attack(attack) || ripostes.iter().any(|riposte| riposte == attack)
            }) && (picked_weapon_list.is_empty()
                || picked_weapon_list.iter().any(|weapon| {
                    get_attack_data(data, weapon, attack, false, 0.5, false, None).is_some()
                        || get_attack_data(data, weapon, attack, true, 0.5, false, None).is_some()
                }))
        })
        .map(|&attack| attack.to_owned())
        .collect()
}

/// Skills some picked weapon can use (all of them with none picked) (TS `getUsableAshChoices`)
fn usable_ash_choices(
    data: &GameData,
    all_ash_choices: Vec<Choice>,
    picked_weapon_list: &[&Arc<Weapon>],
) -> Vec<Choice> {
    if picked_weapon_list.is_empty() {
        return all_ash_choices;
    }
    let mut usable: HashSet<&str> = HashSet::new();
    for weapon in picked_weapon_list {
        let Some(info) = data
            .ashes
            .weapons
            .get(&weapon.weapon_name)
            .filter(|info| info.can_change)
        else {
            continue;
        };
        usable.insert(&info.skill);
        for ash in &data.ashes.ashes {
            if ash.mounts.contains(&(weapon.weapon_type as i32)) {
                usable.insert(&ash.name);
            }
        }
    }
    all_ash_choices
        .into_iter()
        .filter(|choice| usable.contains(parse_ash_choice(&choice.value).0))
        .collect()
}

/// The attack picker's choices for the state's picked weapons (TS `getAttackChoices`)
pub fn get_attack_choices(data: &GameData, state: &RequestState) -> Vec<String> {
    let valid = get_valid_selected_weapons(data, &state.selected_weapons);
    let picked = get_picked_weapon_list(data, &valid, &state.weapon_types);
    attack_choices(data, state.enemy_ripostes.as_deref(), &picked)
}

/// The Ash of War picker's choices for the state's picked weapons (TS `getUsableAshChoices`)
pub fn get_usable_ash_choices(data: &GameData, state: &RequestState) -> Vec<Choice> {
    let valid = get_valid_selected_weapons(data, &state.selected_weapons);
    let picked = get_picked_weapon_list(data, &valid, &state.weapon_types);
    usable_ash_choices(data, get_ash_choices(data), &picked)
}

/// The picked attacks that are choices: a riposte the picked enemy can't take becomes one it can
/// (TS `getChosenAttacks`)
pub fn get_chosen_attacks(saved_attacks: &[String], attack_choices: &[String]) -> Vec<String> {
    let mut chosen: Vec<String> = Vec::new();
    for attack in saved_attacks {
        let picked: Option<&String> = if attack_choices.contains(attack) {
            Some(attack)
        } else if is_riposte_attack(attack) {
            attack_choices
                .iter()
                .find(|choice| is_riposte_attack(choice))
        } else {
            None
        };
        if let Some(picked) = picked {
            if !chosen.contains(picked) {
                chosen.push(picked.clone());
            }
        }
    }
    chosen
}

/// The picked skills that are choices (TS `getChosenAshes`)
pub fn get_chosen_ashes(saved_ashes_of_war: &[String], ash_choices: &[Choice]) -> Vec<String> {
    saved_ashes_of_war
        .iter()
        .filter(|&choice| {
            choice == FIXED_SKILLS_CHOICE || ash_choices.iter().any(|ash| &ash.value == choice)
        })
        .cloned()
        .collect()
}

/// The picked upgrade levels, each once, lowest first (TS `getUpgradeLevels`)
pub fn get_upgrade_levels(saved_upgrade_levels: &[u32]) -> Vec<u32> {
    let mut levels: Vec<u32> = Vec::new();
    for &level in saved_upgrade_levels {
        if level <= MAX_REGULAR_UPGRADE_LEVEL && !levels.contains(&level) {
            levels.push(level);
        }
    }
    levels.sort_unstable();
    levels
}

/// The enemy's defenses for the requests: each hit's physical damage type picks which physical
/// negation applies, and standard is only used for a weapon without attack data (TS
/// `getEnemyDefenses`)
pub fn get_enemy_defenses(state: &RequestState) -> Result<Defenses, CalcError> {
    let mut defenses = state.defenses.clone();
    let physical = defenses.0[PHYSICAL].as_ref().ok_or_else(|| {
        CalcError("Cannot read properties of undefined (reading 'defense')".to_owned())
    })?;
    defenses.0[PHYSICAL] = Some(Defense {
        defense: physical.defense,
        negation: state.physical_negation.standard,
    });
    Ok(defenses)
}

/// The stats the optimizer starts from: the planned ones (TS `getPlan`)
pub fn get_plan(state: &RequestState) -> Stats {
    get_planned_stats(
        &state.stats,
        &state.planned_stats,
        &state.starting_class.stats(),
    )
}

/// The powerstance off hand weapon picked, in its affinity (or another if it has none) (TS
/// `getOffhandWeaponData`)
pub fn get_offhand_weapon_data(
    data: &GameData,
    offhand_weapon_name: Option<&str>,
    offhand_affinity_id: Option<i32>,
) -> Option<Arc<Weapon>> {
    let name = offhand_weapon_name?;
    let versions: Vec<&Arc<Weapon>> = data
        .weapons
        .iter()
        .filter(|weapon| weapon.weapon_name == name)
        .collect();
    versions
        .iter()
        .find(|weapon| Some(weapon.affinity_id) == offhand_affinity_id)
        .or_else(|| versions.iter().find(|weapon| weapon.affinity_id == 0))
        .or(versions.first())
        .map(|weapon| (*weapon).clone())
}

/// Weapon buffs the off hand weapon can take (TS `getOffhandBuffChoices`)
pub fn get_offhand_buff_choices<'a>(
    data: &'a GameData,
    offhand_weapon_data: Option<&Weapon>,
) -> Vec<&'a Buff> {
    let Some(offhand) = offhand_weapon_data else {
        return Vec::new();
    };
    data.buffs
        .iter()
        .filter(|buff| {
            if buff.buff_type != Some(BuffType::Weapon) || is_weapon_only_buff(buff) {
                return false;
            }
            if buff.kind != BuffKind::Skill {
                return is_buffable(data, offhand);
            }
            let ash = data.ashes.ashes.iter().find(|ash| ash.name == buff.name);
            data.ashes
                .weapons
                .get(&offhand.weapon_name)
                .is_some_and(|info| info.can_change)
                && ash.is_some_and(|ash| {
                    ash.mounts.contains(&(offhand.weapon_type as i32))
                        && ash.affinities.contains(&offhand.affinity_id)
                })
        })
        .collect()
}

/// The off hand weapon's buff's effects, if it has one it can take (TS `getOffhandBuffEffects`)
pub fn get_offhand_buff_effects(choices: &[&Buff], state: &RequestState) -> Vec<BuffEffect> {
    let Some(key) = &state.offhand_buff else {
        return Vec::new();
    };
    match choices.iter().find(|choice| &get_buff_key(choice) == key) {
        Some(buff) => get_buff_effects(&[buff], state.stack_tier, state.health)
            .into_iter()
            .map(|effect| BuffEffect {
                hand: Some(Hand::Off),
                ..effect
            })
            .collect(),
        None => Vec::new(),
    }
}

/// Chains cut short, if set (TS `getChainLimit`)
pub fn get_chain_limit(state: &RequestState) -> Option<ChainLimit> {
    match state.chain_limit.mode {
        ChainLimitMode::Steps => Some(ChainLimit::Steps(state.chain_limit.steps)),
        ChainLimitMode::Seconds => Some(ChainLimit::Seconds(state.chain_limit.seconds)),
        ChainLimitMode::None => None,
    }
}

/// The table's requests for the settings (TS `getAppRequests`): weapons by name, and the weapons
/// made for them that aren't the game data's (ranged weapons with ammunition), by name
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppRequests {
    pub requests: Vec<BuildRequest<WeaponRef>>,
    #[serde(skip_serializing_if = "IndexMap::is_empty")]
    pub derived_weapons: IndexMap<String, Arc<Weapon>>,
    /// Whether a weapon was left out because it has none of the chosen attacks or skills
    pub movesets_missing: bool,
    /// The stats the optimizer starts from
    pub plan: Stats,
}

/// One weapon's requests (a pinned row's), with its weapon if it isn't one of the game data's
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeaponRequests {
    pub requests: Vec<BuildRequest<WeaponRef>>,
    #[serde(skip_serializing_if = "IndexMap::is_empty")]
    pub derived_weapons: IndexMap<String, Arc<Weapon>>,
}

/// The requests and the derived weapons they name (TS test/requestFixtures.ts `named`: a weapon
/// written twice under one name keeps its first place and its last value)
fn split_derived(
    requests: Vec<WorkingRequest>,
) -> (Vec<BuildRequest<WeaponRef>>, IndexMap<String, Arc<Weapon>>) {
    let mut derived = IndexMap::new();
    let requests = requests
        .into_iter()
        .map(|working| {
            if working.derived {
                derived.insert(working.weapon.name.clone(), working.weapon);
            }
            working.request
        })
        .collect();
    (requests, derived)
}

/// The weapon with this name, or a ranged weapon's with its ammunition's label, e.g. "Longbow
/// (Arrow)" (TS App.tsx `findPinWeapon`)
pub fn find_weapon(data: &GameData, name: &str) -> Option<WeaponInput> {
    if let Some(weapon) = data.weapon(name) {
        return Some(WeaponInput {
            weapon: weapon.clone(),
            derived: false,
        });
    }
    data.ammo.iter().find_map(|group| {
        let suffix = format!(" ({})", get_ammo_label(group));
        let base = data.weapon(name.strip_suffix(&suffix)?)?;
        (weapon_type_ammo_class(base.weapon_type) == Some(group.ammo_class)).then(|| WeaponInput {
            weapon: Arc::new(with_ammo(base, group)),
            derived: true,
        })
    })
}

/// Builds the optimizer's requests for an app state (TS `getAppRequests`, and the
/// `getWeaponRequests` it returns, for pinned rows)
pub struct RequestBuilder<'a> {
    data: &'a GameData,
    context: WeaponRequestContext<'a>,
    state: RequestState,
    valid_selected_weapons: Vec<String>,
    attacks: Vec<String>,
    ashes_of_war: Vec<String>,
    upgrade_levels: Vec<u32>,
    plan: Stats,
}

impl<'a> RequestBuilder<'a> {
    pub fn new(data: &'a GameData, state: &RequestState) -> Result<Self, CalcError> {
        let selected_buffs = get_selected_buffs(&data.buffs, &state.buffs);
        let buff_selection = get_buff_selection(&selected_buffs, state.stack_tier, state.health);
        let valid_selected_weapons = get_valid_selected_weapons(data, &state.selected_weapons);
        let picked_weapon_list =
            get_picked_weapon_list(data, &valid_selected_weapons, &state.weapon_types);
        let attack_choices =
            attack_choices(data, state.enemy_ripostes.as_deref(), &picked_weapon_list);
        let ash_choices = usable_ash_choices(data, get_ash_choices(data), &picked_weapon_list);
        let attacks = get_chosen_attacks(&state.attacks, &attack_choices);
        let ashes_of_war = get_chosen_ashes(&state.ashes_of_war, &ash_choices);
        let attack_active = state.objective != Objective::SpellScaling;
        let plan = get_plan(state);
        let offhand_weapon_data = get_offhand_weapon_data(
            data,
            state.offhand_weapon.as_deref(),
            state.offhand_affinity_id,
        );
        let (catalyst, casting_requirements) = match get_casting(
            &get_catalysts(&data.weapons),
            &state.catalyst,
            buff_selection.weapon_buff,
        ) {
            Some((catalyst, requirements)) => (catalyst, Some(requirements)),
            None => (None, None),
        };
        let plan_level = get_character_level(&plan);
        let start_level = get_character_level(&state.stats);
        let offhand_buff_effects = get_offhand_buff_effects(
            &get_offhand_buff_choices(data, offhand_weapon_data.as_deref()),
            state,
        );
        let context = WeaponRequestContext {
            data,
            chain_weight: state.chain_weight,
            sum_chains: state.sum_chains,
            physical_negation: state.physical_negation,
            critical_effects: state.critical_effects.clone(),
            stance_damage_rate: state.stance_damage_rate * get_ng_plus_stance_rate(state.ng_plus),
            hp_burn_damage_rate: state.hp_burn_damage_rate,
            enemy_types: state.enemy_types.clone(),
            offhand_upgrade_level: state.offhand_upgrade_level,
            catalyst_upgrade_level: state.catalyst_upgrade_level,
            equip_weight: state.equip_weight,
            stack_tier: state.stack_tier,
            health: state.health,
            objective: state.objective,
            limits: get_enabled_limits(&state.limits, start_level, plan_level, state.fast_mode),
            fast_mode: state.fast_mode,
            meet_requirements: state.meet_requirements,
            limit: get_chain_limit(state),
            counted_enemy_hp: (state.enemy_hp > 0.0).then_some(state.enemy_hp),
            scadutree_blessing_rate: get_scadutree_blessing_rate(
                get_scadutree_blessing(state),
                state.scadutree_blessing_level,
            ),
            offhand_weapon_data,
            offhand_buff_effects,
            show_row_labels: attack_active && attacks.len() + ashes_of_war.len() > 0,
            ash_labels: ash_choices
                .iter()
                .map(|choice| (choice.value.clone(), choice.label.clone()))
                .collect(),
            bonus_attributes: get_buff_stats(&selected_buffs),
            class_attributes: get_attributes(&state.starting_class.stats()),
            catalyst,
            casting_requirements,
            attack_active,
            enemy_defenses: get_enemy_defenses(state)?,
            plan_level,
            plan_attributes: get_attributes(&plan),
            start_level,
            buff_selection,
            passives: get_passives(&data.buffs),
            selected_buffs,
        };
        Ok(RequestBuilder {
            data,
            context,
            state: state.clone(),
            valid_selected_weapons,
            attacks,
            ashes_of_war,
            upgrade_levels: get_upgrade_levels(&state.upgrade_levels),
            plan,
        })
    }

    /// The table's requests for the settings (before top N), filtered (TS `getAppRequests`)
    pub fn app_requests(&self) -> Result<AppRequests, CalcError> {
        let state = &self.state;
        let table = get_table_requests(
            &TableRequestInput {
                data: self.data,
                valid_selected_weapons: &self.valid_selected_weapons,
                affinity_ids: &state.affinity_ids,
                selected_ammo: &state.selected_ammo,
                only_buffable: state.only_buffable,
                weapon_types: &state.weapon_types,
                grips: &state.grips,
                attack_active: self.context.attack_active,
                attacks: &self.attacks,
                ashes_of_war: &self.ashes_of_war,
                upgrade_levels: &self.upgrade_levels,
            },
            &self.context,
        )?;
        // Filtered before optimizing, so weapons filtered out aren't calculated at all
        let requests: Vec<WorkingRequest> = table
            .unfiltered_requests
            .into_iter()
            .filter(|working| {
                passes_filters(
                    &working.request,
                    &working.weapon,
                    &state.weapon_filters,
                    self.data,
                )
            })
            .collect();
        let (requests, derived_weapons) = split_derived(requests);
        Ok(AppRequests {
            requests,
            derived_weapons,
            movesets_missing: table.movesets_missing,
            plan: self.plan,
        })
    }

    /// One weapon's requests with a row's choices, e.g. a pinned row's (TS getAppRequests'
    /// `getWeaponRequests`). The weapon is a game data weapon's name, or a ranged weapon's with its
    /// ammunition's label ("Longbow (Arrow)", as findPinWeapon finds it); an unknown name is an
    /// error.
    pub fn weapon_requests(
        &self,
        weapon_name: &str,
        unavailable_reason: Option<&str>,
        choice: &RowChoice,
    ) -> Result<WeaponRequests, CalcError> {
        let weapon = find_weapon(self.data, weapon_name)
            .ok_or_else(|| CalcError(format!("no weapon named {weapon_name}")))?;
        let requests = self.context.build(&weapon, unavailable_reason, choice)?;
        let (requests, derived_weapons) = split_derived(requests);
        Ok(WeaponRequests {
            requests,
            derived_weapons,
        })
    }
}
