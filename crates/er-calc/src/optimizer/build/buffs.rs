//! ← src/optimizer/build.ts: the player's buffs (talismans, tears, weapon buffs, etc.) and which of
//! an attack's hits they apply to

use serde::{Deserialize, Serialize};

use super::attack::{truthy, AttackData, AttackDataHit, HpDamage, StatusBuildup, TypeArray};
use super::{at, is};
use crate::attack_power::ALL_DAMAGE_TYPES;
use crate::attributes::{Attribute, ByAttribute};
use crate::js::{self, fround};
use crate::optimizer::defense::PhysicalType;
use crate::weapon::{get_enemy_type_rate, EnemyType, EnemyTypeRates};

/// Which hand's weapon a weapon buff is on
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Hand {
    Main,
    Off,
}

impl Hand {
    /// The other hand
    pub fn other(self) -> Hand {
        match self {
            Hand::Main => Hand::Off,
            Hand::Off => Hand::Main,
        }
    }
}

/// One effect of a buff, by damage type (TS `BuffEffect`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuffEffect {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sources: Option<Vec<String>>,
    #[serde(
        default,
        deserialize_with = "js::opt_numbers",
        skip_serializing_if = "Option::is_none"
    )]
    pub attack_power_rates: TypeArray,
    #[serde(
        default,
        deserialize_with = "js::opt_numbers",
        skip_serializing_if = "Option::is_none"
    )]
    pub attack_rates: TypeArray,
    #[serde(
        default,
        deserialize_with = "js::opt_numbers",
        skip_serializing_if = "Option::is_none"
    )]
    pub damage_rates: TypeArray,
    #[serde(
        default,
        deserialize_with = "js::opt_numbers",
        skip_serializing_if = "Option::is_none"
    )]
    pub flat: TypeArray,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spell_scaling: Option<Attribute>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<StatusBuildup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hit_status: Option<StatusBuildup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp_damage: Option<HpDamage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stance_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enemy_type_rates: Option<EnemyTypeRates>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hand: Option<Hand>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scaling_bonus: Option<ByAttribute<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub categories: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub critical: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_attack_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub physical_types: Option<Vec<PhysicalType>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub by_equip_weight: Option<bool>,
}

/// The Blue Dancer Charm's full multiplier, which get_equip_weight_rate gives at no equip weight
const FULL_EQUIP_WEIGHT_RATE: f64 = 1.15;

/// @returns the Blue Dancer Charm's attack power multiplier at an equip weight
pub fn get_equip_weight_rate(weight: f64) -> f64 {
    if weight < 8.0 {
        return weight * -0.001875 + 1.15;
    }
    if weight < 16.0 {
        return (weight - 8.0) * -0.005625 + 1.135;
    }
    if weight < 20.0 {
        return (weight - 16.0) * -0.013125 + 1.09;
    }
    if weight < 30.0 {
        return (weight - 20.0) * -0.00375 + 1.0375;
    }
    1.0
}

/// @returns the effects with equip weight scaled multipliers (byEquipWeight) at the equip weight
pub fn apply_equip_weight(buffs: Vec<BuffEffect>, weight: f64) -> Vec<BuffEffect> {
    if !buffs.iter().any(|effect| is(effect.by_equip_weight)) {
        return buffs;
    }
    let scale = (get_equip_weight_rate(weight) - 1.0) / (FULL_EQUIP_WEIGHT_RATE - 1.0);
    let scale_rates = |rates: &mut TypeArray| {
        for rate in rates.iter_mut().flatten().flatten() {
            *rate = 1.0 + (*rate - 1.0) * scale;
        }
    };
    buffs
        .into_iter()
        .map(|mut effect| {
            if is(effect.by_equip_weight) {
                scale_rates(&mut effect.attack_power_rates);
                scale_rates(&mut effect.attack_rates);
                scale_rates(&mut effect.damage_rates);
            }
            effect
        })
        .collect()
}

/// @returns the effects with their multipliers against the enemy's types added to their damage
/// multipliers
pub fn apply_enemy_types(buffs: Vec<BuffEffect>, enemy_types: &[EnemyType]) -> Vec<BuffEffect> {
    buffs
        .into_iter()
        .map(|mut effect| {
            let rate = get_enemy_type_rate(effect.enemy_type_rates.as_ref(), enemy_types);
            if rate != 1.0 {
                effect.damage_rates = Some(
                    ALL_DAMAGE_TYPES
                        .iter()
                        .map(|&t| Some(at(&effect.damage_rates, t).unwrap_or(1.0) * rate))
                        .collect(),
                );
            }
            effect
        })
        .collect()
}

/// @returns the effects' attackRates multiplied together by damage type as the game does: in
/// single precision, then kept as a whole percent, rounded down
pub fn get_attack_rates(effects: &[&BuffEffect]) -> [f64; 5] {
    ALL_DAMAGE_TYPES.map(|damage_type| {
        let rate = effects.iter().fold(1.0, |product, effect| {
            fround(product * fround(at(&effect.attack_rates, damage_type).unwrap_or(1.0)))
        });
        fround(rate * 100.0).floor() / 100.0
    })
}

/// @returns true if a buff effect applies to a hit of an attack
pub fn buff_applies_to(
    effect: &BuffEffect,
    hit: &AttackDataHit,
    attack: Option<&AttackData>,
) -> bool {
    let attack_critical = attack
        .and_then(|attack| attack.critical.as_deref())
        .is_some_and(|critical| !critical.is_empty());
    effect
        .hand
        .is_none_or(|hand| (hand == Hand::Off) == hit.left_hand())
        && effect.categories.as_ref().is_none_or(|categories| {
            categories.iter().any(|category| {
                hit.categories
                    .as_ref()
                    .is_some_and(|hit_categories| hit_categories.contains(category))
            })
        })
        && (!is(effect.critical) || attack_critical || is(hit.critical))
        && (!is(effect.first_attack_only) || attack.is_none() || is(hit.first_step))
        && effect
            .physical_types
            .as_ref()
            .is_none_or(|types| types.contains(&hit.physical_type))
}

/// @returns the names of the buffs with an effect active on any of the attack's hits
pub fn get_active_buff_names(buffs: &[BuffEffect], attack: &AttackData) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for effect in buffs {
        let active = attack.hits().any(|hit| {
            buff_applies_to(effect, hit, Some(attack))
                && (effect.attack_power_rates.is_some()
                    || effect.attack_rates.is_some()
                    || effect.damage_rates.is_some()
                    || effect.stance_rate.is_some_and(truthy)
                    || effect.scaling_bonus.is_some()
                    || (hit.motion_value > 0.0
                        && (effect.status.is_some()
                            || effect.hit_status.is_some()
                            || effect.hp_damage.is_some()
                            || (effect.flat.is_some()
                                && hit.buff_motion_value.unwrap_or(100.0) > 0.0))))
        });
        if active {
            for source in effect.sources.iter().flatten() {
                if !names.contains(source) {
                    names.push(source.clone());
                }
            }
        }
    }
    names
}

/// @returns the attack with buffs' max HP damage over time on its weapon hits, those without their
/// own
pub fn apply_hp_damage_buffs(attack: AttackData, buffs: &[BuffEffect]) -> AttackData {
    if !buffs.iter().any(|effect| effect.hp_damage.is_some()) {
        return attack;
    }
    let steps = attack
        .steps
        .iter()
        .map(|step| {
            step.iter()
                .map(|hit| {
                    if hit.hp_damage.is_some() || !(hit.motion_value > 0.0) {
                        return hit.clone();
                    }
                    let effect = buffs.iter().find(|effect| {
                        effect.hp_damage.is_some() && buff_applies_to(effect, hit, Some(&attack))
                    });
                    match effect {
                        Some(effect) => AttackDataHit {
                            hp_damage: effect.hp_damage.clone(),
                            ..hit.clone()
                        },
                        None => hit.clone(),
                    }
                })
                .collect()
        })
        .collect();
    AttackData { steps, ..attack }
}

/// @returns the attack with buffs' stance damage multipliers applied to its hits
pub fn apply_stance_buffs(attack: AttackData, buffs: &[BuffEffect]) -> AttackData {
    if !buffs
        .iter()
        .any(|effect| effect.stance_rate.is_some_and(truthy))
    {
        return attack;
    }
    let steps = attack
        .steps
        .iter()
        .map(|step| {
            step.iter()
                .map(|hit| {
                    let rate = buffs
                        .iter()
                        .filter(|effect| {
                            effect.stance_rate.is_some_and(truthy)
                                && buff_applies_to(effect, hit, Some(&attack))
                        })
                        .fold(1.0, |product, effect| product * effect.stance_rate.unwrap());
                    if rate == 1.0 {
                        return hit.clone();
                    }
                    AttackDataHit {
                        stance_motion_value: hit.stance_motion_value * rate,
                        flat_stance: hit.flat_stance.map(|flat| flat * rate),
                        ..hit.clone()
                    }
                })
                .collect()
        })
        .collect();
    AttackData { steps, ..attack }
}
