//! ← src/calculator/calculator.ts

use serde::{Deserialize, Serialize};

use crate::attack_power::{is_damage_type, AttackPowerType, ByType, ATTACK_POWER_TYPE_COUNT};
use crate::attributes::{Attribute, Attributes, ByAttribute};
use crate::weapon::{
    get_level_attack, get_level_scaling, get_level_scaling_rate, weapon_type, Correct, Weapon,
};

/// Data the calculator can't use, e.g. a weapon missing the upgrade level asked for (the TS throws)
#[derive(Clone, Debug, PartialEq)]
pub struct CalcError(pub String);

impl std::fmt::Display for CalcError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for CalcError {}

/// Attack power is multiplied by this when a weapon's attribute requirements aren't met
pub const INEFFECTIVE_PENALTY_MULTIPLIER: f64 = 0.6;

/// getWeaponAttack's options besides the weapon, as JSON / JS
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeaponAttackOptions {
    pub attributes: Attributes,
    pub two_handing: Option<bool>,
    /// True if two handing's Strength bonus counts towards the requirements but not scaling, like
    /// critical hits (the weapon is still wielded two handed)
    pub no_two_handing_scaling: Option<bool>,
    pub upgrade_level: u8,
    /// The base attack power to scale, if not the weapon's at the upgrade level
    pub base_attack: Option<ByType<f64>>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeaponAttackResult {
    pub upgrade_level: u8,
    pub attack_power: ByType<f64>,
    pub spell_scaling: ByType<f64>,
    pub ineffective_attributes: Vec<Attribute>,
    pub ineffective_attack_power_types: Vec<AttackPowerType>,
}

/// True if the 50% Strength bonus applies: two handing (always for bows), unless paired
pub fn gets_two_hand_bonus(weapon: &Weapon, two_handing: bool) -> bool {
    use weapon_type::*;
    // Bows and ballistae can only be two handed
    if matches!(weapon.weapon_type, LIGHT_BOW | BOW | GREATBOW | BALLISTA) {
        return true;
    }
    // Paired weapons do not get the two handing bonus
    two_handing && weapon.paired != Some(true)
}

/// The attributes with two handing's 50% Strength bonus, if it applies
pub fn adjust_attributes_for_two_handing(
    weapon: &Weapon,
    attributes: &Attributes,
    two_handing: bool,
) -> Attributes {
    let mut adjusted = attributes.clone();
    if gets_two_hand_bonus(weapon, two_handing) {
        adjusted.str = (attributes.str * 1.5).floor();
    }
    adjusted
}

/// The scaling rate of one attribute on one damage type at an upgrade level: the weapon's own
/// scaling, or an overwritten rate that grows with upgrades like the weapon's own scaling
pub fn get_attribute_scaling(
    weapon: &Weapon,
    upgrade_level: u8,
    attack_power_type: AttackPowerType,
    attribute: Attribute,
) -> Result<f64, CalcError> {
    let correct = weapon.attack_element_correct.0.0[attack_power_type]
        .as_ref()
        .and_then(|correct| correct.get(attribute))
        .filter(|correct| correct.applies());
    let Some(correct) = correct else {
        return Ok(0.0);
    };
    let scaling = match *correct {
        Correct::Own(_) => get_level_scaling(weapon, upgrade_level, attribute).unwrap_or(0.0),
        Correct::Rate(rate) => {
            rate * get_level_scaling_rate(weapon, upgrade_level, attribute).unwrap_or_else(|| {
                get_level_scaling(weapon, upgrade_level, attribute).unwrap_or(0.0)
                    / get_level_scaling(weapon, 0, attribute).unwrap_or(0.0)
            })
        }
    };
    if !scaling.is_finite() {
        return Err(CalcError(format!(
            "{} +{upgrade_level} has no finite {} scaling for attack type {attack_power_type}",
            weapon.name,
            attribute.name(),
        )));
    }
    Ok(scaling)
}

/// The fraction of base attack power one attribute adds to one damage type, e.g. 0.5 adds +50%
///
/// `value` is the attribute's value after bonuses and (if it applies) two handing
pub fn get_attribute_bonus(
    weapon: &Weapon,
    upgrade_level: u8,
    attack_power_type: AttackPowerType,
    attribute: Attribute,
    value: f64,
) -> Result<f64, CalcError> {
    let scaling = get_attribute_scaling(weapon, upgrade_level, attack_power_type, attribute)?;
    if scaling == 0.0 {
        return Ok(0.0);
    }
    // Out of the graph's range is undefined in JS, so NaN
    let graph = weapon.calc_correct_graphs.0[attack_power_type]
        .as_ref()
        .map_or(&[][..], |curve| &curve.0);
    let correct = graph.get(value as usize).copied().unwrap_or(f64::NAN);
    Ok(correct * scaling)
}

/// One attribute's scaling multiplier for a damage type with Influence*CorrectRate: the influence
/// times 1 + its bonus, or times the requirement penalty if its requirement isn't met
pub fn get_influenced_multiplier(
    weapon: &Weapon,
    upgrade_level: u8,
    attack_power_type: AttackPowerType,
    attribute: Attribute,
    influence: f64,
    value: f64,
    unmet: bool,
) -> Result<f64, CalcError> {
    Ok(influence
        * if unmet {
            INEFFECTIVE_PENALTY_MULTIPLIER
        } else {
            1.0 + get_attribute_bonus(weapon, upgrade_level, attack_power_type, attribute, value)?
        })
}

/// The game's scaling multiplier when a damage type has Influence*CorrectRate (eldenring.exe
/// +691690): if any attribute's multiplier is below 1, the lowest is the total; otherwise they add
/// up, 1 + the sum of each minus 1
pub fn combine_influenced_multipliers(multipliers: impl IntoIterator<Item = f64>) -> f64 {
    let mut sum = 1.0;
    let mut lowest = f64::INFINITY;
    for multiplier in multipliers {
        sum += multiplier - 1.0;
        lowest = lowest.min(multiplier);
    }
    if lowest < 1.0 {
        lowest
    } else {
        sum
    }
}

fn get_influenced_scaling(
    weapon: &Weapon,
    upgrade_level: u8,
    attack_power_type: AttackPowerType,
    influence: &ByAttribute<f64>,
    attributes: &Attributes,
    ineffective_attributes: &[Attribute],
) -> Result<f64, CalcError> {
    let multipliers = Attribute::ALL
        .into_iter()
        .filter(|&attribute| scales_with(weapon, attack_power_type, attribute))
        .map(|attribute| {
            get_influenced_multiplier(
                weapon,
                upgrade_level,
                attack_power_type,
                attribute,
                influence.get(attribute).copied().unwrap_or(1.0),
                attributes.get(attribute),
                ineffective_attributes.contains(&attribute),
            )
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(combine_influenced_multipliers(multipliers))
}

/// True if the weapon's AttackElementCorrectParam scales the damage type with the attribute
fn scales_with(weapon: &Weapon, attack_power_type: AttackPowerType, attribute: Attribute) -> bool {
    weapon.attack_element_correct.0.0[attack_power_type]
        .as_ref()
        .and_then(|correct| correct.get(attribute))
        .is_some_and(|correct| correct.applies())
}

/// The weapon's attack power with the given player stats
pub fn get_weapon_attack(
    weapon: &Weapon,
    options: &WeaponAttackOptions,
) -> Result<WeaponAttackResult, CalcError> {
    let upgrade_level = options.upgrade_level;
    let attributes = &options.attributes;
    let level_attack;
    let base_attack = match &options.base_attack {
        Some(base_attack) => base_attack,
        None => {
            level_attack = get_level_attack(weapon, upgrade_level)?;
            &level_attack
        }
    };

    let requirement_attributes =
        adjust_attributes_for_two_handing(weapon, attributes, options.two_handing == Some(true));
    let adjusted_attributes = if options.no_two_handing_scaling == Some(true) {
        attributes
    } else {
        &requirement_attributes
    };

    let ineffective_attributes: Vec<Attribute> = weapon
        .requirements
        .entries()
        .map(|(i, &requirement)| (Attribute::ALL[i], requirement))
        .filter(|&(attribute, requirement)| requirement_attributes.get(attribute) < f64::from(requirement.get()))
        .map(|(attribute, _)| attribute)
        .collect();

    let mut ineffective_attack_power_types = Vec::new();
    let mut attack_power = ByType::default();
    let mut spell_scaling = ByType::default();

    for attack_power_type in 0..ATTACK_POWER_TYPE_COUNT {
        let is_damage = is_damage_type(attack_power_type);
        let base_attack_power = base_attack.0[attack_power_type].unwrap_or(0.0);
        // JS truthiness: 0 and NaN don't count
        let has_attack = base_attack_power != 0.0 && !base_attack_power.is_nan();
        if !has_attack && !weapon.casts_spells() {
            continue;
        }
        let unmet = ineffective_attributes
            .iter()
            .any(|&attribute| scales_with(weapon, attack_power_type, attribute));
        let influence = if is_damage {
            weapon
                .attack_element_influence
                .as_ref()
                .and_then(|i| i.0[attack_power_type].as_ref())
        } else {
            None
        };

        let mut total_scaling = 1.0;
        if let Some(influence) = influence {
            total_scaling = get_influenced_scaling(
                weapon,
                upgrade_level,
                attack_power_type,
                influence,
                adjusted_attributes,
                &ineffective_attributes,
            )?;
            if unmet {
                ineffective_attack_power_types.push(attack_power_type);
            }
        } else if unmet {
            // If the requirements for this damage type are not met, it's penalized instead of
            // getting a scaling bonus
            total_scaling = INEFFECTIVE_PENALTY_MULTIPLIER;
            ineffective_attack_power_types.push(attack_power_type);
        } else {
            // Otherwise each attribute adds its bonus. Two handing's Strength bonus doesn't apply
            // to status effects.
            let effective_attributes = if is_damage {
                adjusted_attributes
            } else {
                attributes
            };
            for attribute in Attribute::ALL {
                total_scaling += get_attribute_bonus(
                    weapon,
                    upgrade_level,
                    attack_power_type,
                    attribute,
                    effective_attributes.get(attribute),
                )?;
            }
        }

        if has_attack {
            attack_power.0[attack_power_type] = Some(base_attack_power * total_scaling);
        }
        if is_damage && weapon.casts_spells() {
            spell_scaling.0[attack_power_type] = Some(100.0 * total_scaling);
        }
    }

    Ok(WeaponAttackResult {
        upgrade_level,
        attack_power,
        spell_scaling,
        ineffective_attributes,
        ineffective_attack_power_types,
    })
}
