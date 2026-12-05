//! ← src/app/filters.ts: the weapon settings' filters that apply before optimizing (passesFilters)

use serde::{Deserialize, Serialize};

use super::data::GameData;
use crate::attack_power::{AttackPowerType, ByType, ALL_DAMAGE_TYPES, ALL_STATUS_TYPES, PHYSICAL};
use crate::attributes::{Attribute, Attributes};
use crate::optimizer::build::attack::AttackDataHit;
use crate::optimizer::build::buffs::BuffEffect;
use crate::optimizer::build::weapons::get_weapon_upgrade_level;
use crate::optimizer::build::{BuildRequest, WeaponRef};
use crate::optimizer::defense::{PhysicalType, ALL_PHYSICAL_TYPES};
use crate::weapon::{get_level_attack, get_level_scaling, Weapon};

/// A filter that's on or off, with its value
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Toggled<T> {
    pub enabled: bool,
    pub value: T,
}

/// Filters on the weapons calculated, from the weapon settings' Filters section (TS
/// `WeaponFilters`)
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeaponFilters {
    /// Only weapons from the base game, not Shadow of the Erdtree
    pub base_game_only: bool,
    /// Only weapons that deal any of these damage types (none for no filter)
    pub damage_types: Vec<AttackPowerType>,
    /// Only weapons that build up any of these statuses (none for no filter)
    pub status_types: Vec<AttackPowerType>,
    /// Only weapons that weigh at most this much
    pub max_weight: Toggled<f64>,
    /// Only weapons whose listed requirements are at most these (and the off hand weapon's)
    pub max_requirements: Toggled<Attributes>,
    /// Only weapons that scale with all of these stats at their upgrade level
    pub scales_with: Vec<Attribute>,
    /// Only weapons whose chosen attack's hits deal physical damage of any of these types
    pub physical_types: Vec<PhysicalType>,
    /// Only the first results by the sort column (applied after optimizing, not here)
    #[serde(rename = "topN")]
    pub top_n: Toggled<f64>,
}

/// `values?.[type] ?? 0` of a by-type array
fn type_value(values: &Option<Vec<Option<f64>>>, attack_power_type: AttackPowerType) -> f64 {
    values
        .as_ref()
        .and_then(|values| values.get(attack_power_type).copied().flatten())
        .unwrap_or(0.0)
}

/// `values?.[type] ?? 0` of a ByType
fn by_type_value(values: Option<&ByType<f64>>, attack_power_type: AttackPowerType) -> f64 {
    values
        .and_then(|values| values.0[attack_power_type])
        .unwrap_or(0.0)
}

/// The base attacks, counted hits (if an attack is chosen), and buffs a request's damage comes from
struct RequestSources<'a> {
    bases: Vec<ByType<f64>>,
    hits: Option<Vec<&'a AttackDataHit>>,
    buffs: &'a [BuffEffect],
}

/// The weapon's base attack at the request's upgrade level (an error, as the TS throws, only for a
/// weapon without reinforce tables, which request building never has)
fn base_attack(weapon: &Weapon, regular_upgrade_level: u32) -> ByType<f64> {
    get_level_attack(
        weapon,
        get_weapon_upgrade_level(weapon, regular_upgrade_level),
    )
    .unwrap_or_default()
}

fn get_request_sources<'a>(
    request: &'a BuildRequest<WeaponRef>,
    weapon: &Weapon,
    data: &GameData,
) -> RequestSources<'a> {
    let mut bases = vec![base_attack(weapon, request.regular_upgrade_level)];
    if let Some(offhand) = &request.offhand {
        if let Some(offhand_weapon) = data.weapon(&offhand.weapon.0) {
            bases.push(base_attack(offhand_weapon, offhand.regular_upgrade_level));
        }
    }
    RequestSources {
        bases,
        hits: request.attack.as_ref().map(|attack| {
            attack
                .steps
                .iter()
                .flatten()
                .filter(|hit| hit.not_counted != Some(true))
                .collect()
        }),
        buffs: request.buffs.as_deref().unwrap_or_default(),
    }
}

/// @returns whether a hit deals a damage type: from the base attack (in_base) by its motion value,
/// its own flat attack or buff attack, or a weapon buff's flat attack (from_buff)
fn hit_deals(
    hit: &AttackDataHit,
    attack_power_type: AttackPowerType,
    in_base: bool,
    from_buff: bool,
) -> bool {
    let motion_value = hit
        .motion_values
        .as_ref()
        .and_then(|values| values.get(attack_power_type).copied().flatten())
        .unwrap_or(hit.motion_value);
    (in_base && motion_value > 0.0)
        || type_value(&hit.flat_attack, attack_power_type) > 0.0
        || type_value(&hit.buff_attack, attack_power_type) > 0.0
        || (from_buff && hit.buff_motion_value.unwrap_or(100.0) > 0.0)
}

/// @returns the damage types and statuses a request's attack can deal or build up, before any
/// stats (TS `getRequestTypes`), in the TS's order
pub fn get_request_types(
    request: &BuildRequest<WeaponRef>,
    weapon: &Weapon,
    data: &GameData,
) -> Vec<AttackPowerType> {
    let RequestSources { bases, hits, buffs } = get_request_sources(request, weapon, data);
    let mut types = Vec::new();
    for attack_power_type in ALL_DAMAGE_TYPES {
        let in_base = bases
            .iter()
            .any(|base| by_type_value(Some(base), attack_power_type) > 0.0);
        let from_buff = buffs
            .iter()
            .any(|buff| type_value(&buff.flat, attack_power_type) > 0.0);
        let dealt = match &hits {
            None => in_base || from_buff,
            Some(hits) => hits
                .iter()
                .any(|hit| hit_deals(hit, attack_power_type, in_base, from_buff)),
        };
        if dealt {
            types.push(attack_power_type);
        }
    }
    for attack_power_type in ALL_STATUS_TYPES {
        let in_base = bases
            .iter()
            .any(|base| by_type_value(Some(base), attack_power_type) > 0.0);
        let from_buff = buffs.iter().any(|buff| {
            by_type_value(buff.status.as_ref(), attack_power_type) > 0.0
                || by_type_value(buff.hit_status.as_ref(), attack_power_type) > 0.0
        });
        let built_up = match &hits {
            None => in_base || from_buff,
            Some(hits) => hits.iter().any(|hit| {
                ((in_base || from_buff) && hit.status_motion_value > 0.0)
                    || by_type_value(hit.status.as_ref(), attack_power_type) > 0.0
                    || by_type_value(hit.scaled_status.as_ref(), attack_power_type) > 0.0
            }),
        };
        if built_up {
            types.push(attack_power_type);
        }
    }
    types
}

/// @returns the physical damage types of a request's chosen attack's counted hits that deal
/// physical damage, or with no attack chosen, the weapon's own (TS `getRequestPhysicalTypes`)
pub fn get_request_physical_types(
    request: &BuildRequest<WeaponRef>,
    weapon: &Weapon,
    data: &GameData,
) -> Vec<PhysicalType> {
    let RequestSources { bases, hits, buffs } = get_request_sources(request, weapon, data);
    let Some(hits) = hits else {
        return get_weapon_physical_type(weapon, data).into_iter().collect();
    };
    let in_base = bases
        .iter()
        .any(|base| by_type_value(Some(base), PHYSICAL) > 0.0);
    let from_buff = buffs
        .iter()
        .any(|buff| type_value(&buff.flat, PHYSICAL) > 0.0);
    let mut types = Vec::new();
    for hit in hits {
        if hit_deals(hit, PHYSICAL, in_base, from_buff) && !types.contains(&hit.physical_type) {
            types.push(hit.physical_type);
        }
    }
    types
}

/// @returns the weapon's own physical damage type (its ammunition's for a ranged weapon), from the
/// moveset data, if it has a moveset (TS `getWeaponPhysicalType`)
pub fn get_weapon_physical_type(weapon: &Weapon, data: &GameData) -> Option<PhysicalType> {
    if weapon.ammo_physical_type.is_some() {
        return weapon.ammo_physical_type;
    }
    let moveset = data.movesets.weapons.get(&weapon.weapon_name)?;
    Some(
        ALL_PHYSICAL_TYPES
            .get(moveset.physical_type as usize)
            .copied()
            .unwrap_or(PhysicalType::Standard),
    )
}

/// @returns whether a request passes the filters that apply before optimizing (all but top N), so
/// weapons filtered out aren't calculated at all (TS `passesFilters`). `weapon` is the request's
/// weapon; the off hand weapon is looked up by name (always one of the game data's).
pub fn passes_filters(
    request: &BuildRequest<WeaponRef>,
    weapon: &Weapon,
    filters: &WeaponFilters,
    data: &GameData,
) -> bool {
    if filters.base_game_only && weapon.dlc {
        return false;
    }
    if filters.max_requirements.enabled {
        let offhand = request
            .offhand
            .as_ref()
            .and_then(|offhand| data.weapon(&offhand.weapon.0));
        let too_high = std::iter::once(weapon)
            .chain(offhand.map(|weapon| &**weapon))
            .any(|weapon| {
                Attribute::ALL.iter().any(|&attribute| {
                    weapon.requirements.get(attribute).copied().unwrap_or(0.0)
                        > filters.max_requirements.value.get(attribute)
                })
            });
        if too_high {
            return false;
        }
    }
    if !filters.scales_with.is_empty() {
        let upgrade_level = get_weapon_upgrade_level(weapon, request.regular_upgrade_level);
        let scales = filters.scales_with.iter().all(|&attribute| {
            get_level_scaling(weapon, upgrade_level, attribute).unwrap_or(0.0) > 0.0
        });
        if !scales {
            return false;
        }
    }
    if !filters.physical_types.is_empty() {
        let physical_types = get_request_physical_types(request, weapon, data);
        if !filters
            .physical_types
            .iter()
            .any(|physical_type| physical_types.contains(physical_type))
        {
            return false;
        }
    }
    if filters.max_weight.enabled
        && weapon
            .weight
            .is_some_and(|weight| weight > filters.max_weight.value + 1e-9)
    {
        return false;
    }
    if filters.damage_types.is_empty() && filters.status_types.is_empty() {
        return true;
    }
    let types = get_request_types(request, weapon, data);
    (filters.damage_types.is_empty()
        || filters
            .damage_types
            .iter()
            .any(|damage_type| types.contains(damage_type)))
        && (filters.status_types.is_empty()
            || filters
                .status_types
                .iter()
                .any(|status_type| types.contains(status_type)))
}
