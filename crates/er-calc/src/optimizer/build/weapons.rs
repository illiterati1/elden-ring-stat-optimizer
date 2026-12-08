//! ← src/optimizer/build.ts: upgrade levels, and the weapon copies a build scales its hits with

use std::sync::Arc;

use super::buffs::BuffEffect;
use crate::attack_power::{ByType, ALL_DAMAGE_TYPES, HOLY, MAGIC};
use crate::attributes::{Attribute, ByAttribute};
use crate::calculator::{get_attribute_scaling, CalcError};
use crate::weapon::{
    get_level_attack, get_level_scaling, get_level_scaling_rates, Correct, Weapon, WeaponLevelOverride,
};

pub const MAX_REGULAR_UPGRADE_LEVEL: u8 = 25;
pub const MAX_SPECIAL_UPGRADE_LEVEL: u8 = 10;

/// @returns the upgrade level for a somber weapon corresponding to a regular weapon's
pub fn to_special_upgrade_level(regular_upgrade_level: u8) -> u8 {
    // For in between levels with no exact equivalent, round down
    ((regular_upgrade_level as f64 + 0.5) * (MAX_SPECIAL_UPGRADE_LEVEL as f64 / MAX_REGULAR_UPGRADE_LEVEL as f64))
        .floor() as u8
}

pub fn get_weapon_upgrade_level(weapon: &Weapon, regular_upgrade_level: u8) -> u8 {
    upgrade_level_on_scale(weapon.max_upgrade_level, regular_upgrade_level)
}

/// get_weapon_upgrade_level for a weapon with this maximum upgrade level
pub fn upgrade_level_on_scale(max_upgrade_level: u8, regular_upgrade_level: u8) -> u8 {
    if max_upgrade_level == MAX_SPECIAL_UPGRADE_LEVEL {
        return to_special_upgrade_level(regular_upgrade_level);
    }
    regular_upgrade_level.min(max_upgrade_level)
}

/// The multiplier to flat attack added to a weapon's base attack (ReinforceParamWeapon
/// baseAtkRate): 1 at +0 up to 4 when fully upgraded
pub fn get_base_attack_rate(weapon: &Weapon, upgrade_level: u8) -> f64 {
    let max = weapon.max_upgrade_level;
    if max > 0 {
        1.0 + (3.0 * upgrade_level as f64) / max as f64
    } else {
        1.0
    }
}

/// A catalyst's own upgrade level is at most its highest (e.g. 10 for a somber one)
pub fn get_catalyst_upgrade_level(catalyst: &Weapon, catalyst_upgrade_level: u8) -> u8 {
    catalyst_upgrade_level.min(catalyst.max_upgrade_level)
}

/// The weapon's scaling for each attribute at an upgrade level (TS getLevelScalings)
pub fn get_level_scalings(weapon: &Weapon, upgrade_level: u8) -> ByAttribute<f64> {
    let mut scaling = ByAttribute::default();
    for attribute in Attribute::ALL {
        scaling.0[attribute as usize] = get_level_scaling(weapon, upgrade_level, attribute);
    }
    scaling
}

/// @returns a weapon that scales every damage type like the catalyst's spell scaling, counting only
/// one stat's part of it, for a weapon buff's flat attack
pub fn get_spell_buff_weapon(
    weapon: &Weapon,
    catalyst: &Weapon,
    catalyst_upgrade_level: u8,
    attribute: Attribute,
) -> Result<Weapon, CalcError> {
    let upgrade_level = get_catalyst_upgrade_level(catalyst, catalyst_upgrade_level);
    let spell_type = if catalyst.sorcery_tool == Some(true) {
        MAGIC
    } else {
        HOLY
    };
    let scaling = get_attribute_scaling(catalyst, upgrade_level, spell_type, attribute)?;
    let mut correct = ByAttribute::default();
    correct.0[attribute as usize] = Some(Correct::Own(true));
    let mut attack_element_correct = ByType::default();
    let mut calc_correct_graphs = ByType::default();
    let mut calc_correct_graph_ids = ByType::default();
    for damage_type in ALL_DAMAGE_TYPES {
        calc_correct_graph_ids.0[damage_type] = catalyst.calc_correct_graph_ids.0[spell_type];
        attack_element_correct.0[damage_type] = Some(correct.clone());
        calc_correct_graphs.0[damage_type] = catalyst.calc_correct_graphs.0[spell_type].clone();
    }
    let mut fixed_scaling = ByAttribute::default();
    fixed_scaling.0[attribute as usize] = Some(scaling);
    Ok(Weapon {
        name: format!("{} {} +{upgrade_level}", catalyst.name, attribute.name()),
        requirements: ByAttribute::default(),
        attack_element_correct: Arc::new(crate::weapon::CorrectTable(attack_element_correct)),
        calc_correct_graph_ids,
        calc_correct_graphs: Arc::new(calc_correct_graphs),
        fixed_scaling: Some(fixed_scaling),
        // Only overridden attack is kept: the scaling is the catalyst's at every level
        level_overrides: weapon
            .level_overrides
            .iter()
            .filter_map(|(&level, level_override)| {
                let attack = level_override.attack.clone()?;
                Some((
                    level,
                    WeaponLevelOverride {
                        attack: Some(attack),
                        ..WeaponLevelOverride::default()
                    },
                ))
            })
            .collect(),
        ..weapon.clone()
    })
}

/// The weapon's override at an upgrade level, to change (TS withLevelOverride)
fn level_override(weapon: &mut Weapon, upgrade_level: u8) -> &mut WeaponLevelOverride {
    weapon.level_overrides.entry(upgrade_level).or_default()
}

/// @returns the weapon with the buffs' status buildup added to its base status at the upgrade level
pub fn with_buff_status<'a>(
    weapon: &Weapon,
    upgrade_level: u8,
    buffs: impl IntoIterator<Item = &'a BuffEffect> + Clone,
) -> Result<Weapon, CalcError> {
    if !buffs.clone().into_iter().any(|effect| effect.status.is_some()) {
        return Ok(weapon.clone());
    }
    let mut attack = get_level_attack(weapon, upgrade_level)?;
    for effect in buffs {
        for (status_type, &buildup) in effect.status.iter().flat_map(|status| status.entries()) {
            attack.0[status_type] = Some(attack.0[status_type].unwrap_or(0.0) + buildup);
        }
    }
    let mut weapon = weapon.clone();
    level_override(&mut weapon, upgrade_level).attack = Some(attack);
    Ok(weapon)
}

/// @returns the weapon with a buff's scaling bonus added to its scaling at its upgrade level
pub fn with_scaling_bonus(weapon: &Weapon, upgrade_level: u8, bonus: Option<&ByAttribute<f64>>) -> Weapon {
    let Some(bonus) = bonus else {
        return weapon.clone();
    };
    let scaling = get_level_scalings(weapon, upgrade_level);
    let mut attribute_scaling = ByAttribute::default();
    for attribute in Attribute::ALL {
        attribute_scaling.0[attribute as usize] =
            Some(scaling.get(attribute).copied().unwrap_or(0.0) + bonus.get(attribute).copied().unwrap_or(0.0));
    }
    let mut weapon = weapon.clone();
    level_override(&mut weapon, upgrade_level).attribute_scaling = Some(attribute_scaling);
    weapon
}

/// @returns the weapon with its attack and scaling at one upgrade level moved to another, so an off
/// hand weapon can be scaled at the main weapon's upgrade level
pub fn align_weapon(weapon: &Weapon, from_level: u8, to_level: u8) -> Result<Weapon, CalcError> {
    let attack = get_level_attack(weapon, from_level)?;
    let attribute_scaling = get_level_scalings(weapon, from_level);
    let attribute_scaling_rates = get_level_scaling_rates(weapon, from_level).cloned();
    let mut aligned = weapon.clone();
    let entry = level_override(&mut aligned, to_level);
    entry.attack = Some(attack);
    entry.attribute_scaling = Some(attribute_scaling);
    entry.attribute_scaling_rates = attribute_scaling_rates;
    aligned.max_upgrade_level = weapon.max_upgrade_level.max(to_level);
    Ok(aligned)
}
