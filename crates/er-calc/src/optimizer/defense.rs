//! ← src/optimizer/defense.ts

use serde::{Deserialize, Serialize};

use crate::attack_power::ByType;
use crate::js;

/// An enemy's defense and damage negation against one damage type
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
pub struct Defense {
    /// Flat defense, compared against attack power to determine the defense multiplier
    #[serde(deserialize_with = "js::number")]
    pub defense: f64,

    /// Damage negation in percent. Negative values are weaknesses that increase damage taken
    #[serde(deserialize_with = "js::number")]
    pub negation: f64,
}

pub type Defenses = ByType<Defense>;

/// Physical damage is split into these types, each with its own enemy negation
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum PhysicalType {
    Standard,
    Slash,
    Strike,
    Pierce,
}

pub const ALL_PHYSICAL_TYPES: [PhysicalType; 4] = [
    PhysicalType::Standard,
    PhysicalType::Slash,
    PhysicalType::Strike,
    PhysicalType::Pierce,
];

/// A value for each physical type (`Record<PhysicalType, number>`), e.g. enemy negation. A missing
/// one is NaN, as `undefined` gives in JS arithmetic.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
pub struct ByPhysicalType {
    #[serde(default = "nan", deserialize_with = "js::number")]
    pub standard: f64,
    #[serde(default = "nan", deserialize_with = "js::number")]
    pub slash: f64,
    #[serde(default = "nan", deserialize_with = "js::number")]
    pub strike: f64,
    #[serde(default = "nan", deserialize_with = "js::number")]
    pub pierce: f64,
}

fn nan() -> f64 {
    f64::NAN
}

impl ByPhysicalType {
    pub fn get(&self, physical_type: PhysicalType) -> f64 {
        match physical_type {
            PhysicalType::Standard => self.standard,
            PhysicalType::Slash => self.slash,
            PhysicalType::Strike => self.strike,
            PhysicalType::Pierce => self.pierce,
        }
    }
}

/// @param attack_ratio attack power divided by the target's defense
/// @returns the fraction of attack power that is dealt as damage, between 0.1 and 0.9
pub fn get_defense_multiplier(attack_ratio: f64) -> f64 {
    if attack_ratio < 0.125 {
        return 0.1;
    }
    if attack_ratio < 1.0 {
        return 0.1 + (attack_ratio - 0.125).powi(2) / 2.552;
    }
    if attack_ratio < 2.5 {
        return 0.7 - (2.5 - attack_ratio).powi(2) / 7.5;
    }
    if attack_ratio < 8.0 {
        return 0.9 - (8.0 - attack_ratio).powi(2) / 151.25;
    }
    0.9
}

/// @returns the attack after the target's flat defense, before damage negation
pub fn apply_defense(attack: f64, defense: f64) -> f64 {
    attack
        * get_defense_multiplier(if defense > 0.0 {
            attack / defense
        } else {
            f64::INFINITY
        })
}

/// Determine the damage dealt by one damage type of an attack after the target's defense and
/// damage negation are applied
///
/// @param motion_value the attack's motion value in percent, e.g. 100 for a typical R1 (TS default)
pub fn get_damage_after_defense(attack_power: f64, defense: &Defense, motion_value: f64) -> f64 {
    (apply_defense((attack_power * motion_value) / 100.0, defense.defense)
        * (100.0 - defense.negation))
        / 100.0
}
