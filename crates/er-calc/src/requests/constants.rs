//! The game constants the page reads (src/engine/constants.ts): starting classes, maximum levels,
//! attack name lists, the Scadutree Blessing's rates… and the enum lists the boundary's keys are
//! written with. None needs the game data.

use serde::{Serialize, Serializer};

use super::ammo::{get_ammo_class_label, WEAPON_TYPE_AMMO_CLASSES};
use super::ashes::{ASH_ATTACK, FIXED_SKILLS_CHOICE};
use super::buffs::STACK_TIERS;
use super::data::AmmoClass;
use super::enemies::MAX_NG_PLUS;
use super::movesets::{is_chain_attack, is_mounted_attack, is_one_off_attack, ALL_ATTACKS, ATTACK_TIMING_NOTES};
use super::weapon_requests::LABEL_SEPARATOR;
use super::SCADUTREE_BLESSING_RATES;
use crate::attack_power::{AttackPowerType, ALL_DAMAGE_TYPES, ALL_STATUS_TYPES};
use crate::attributes::Attribute;
use crate::optimizer::build::weapons::{MAX_REGULAR_UPGRADE_LEVEL, MAX_SPECIAL_UPGRADE_LEVEL};
use crate::optimizer::defense::{PhysicalType, ALL_PHYSICAL_TYPES};
use crate::optimizer::runes::MAX_CHARACTER_LEVEL;
use crate::optimizer::starting_classes::{StartingClassName, Stat, Stats, ALL_STATS, STARTING_CLASSES};
use crate::weapon::EnemyType;

/// The game constants, named as the TS names them (`maxNgPlus`, `startingClasses`…). Records are
/// maps (objects) in the TS's key order; the TS's sets are arrays in their order, and
/// `weaponTypeAmmoClasses` (a Map in the TS) is `[weaponType, ammoClass]` pairs.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameConstants {
    pub starting_classes: Record<StartingClassName, Stats>,
    pub max_character_level: f64,
    pub max_regular_upgrade_level: u8,
    pub max_special_upgrade_level: u8,
    pub scadutree_blessing_rates: &'static [f64],
    pub max_ng_plus: u32,
    pub ash_attack: &'static str,
    pub fixed_skills_choice: &'static str,
    pub label_separator: &'static str,
    pub stack_tiers: &'static [u8],
    pub all_attacks: &'static [&'static str],
    pub chain_attacks: Vec<&'static str>,
    pub mounted_attacks: Vec<&'static str>,
    pub one_off_attacks: Vec<&'static str>,
    pub attack_timing_notes: Record<&'static str, &'static str>,
    pub ammo_class_labels: Record<AmmoClass, &'static str>,
    pub weapon_type_ammo_classes: &'static [(u8, AmmoClass)],
    pub enums: Enums,
}

/// The enum lists the TS keeps as the boundary's key encoding (TS `allAttributes`,
/// `allDamageTypes`, `allStatusTypes`, `allPhysicalTypes`, `allEnemyTypes`, `allStats`)
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Enums {
    pub attributes: [Attribute; 5],
    pub damage_types: [AttackPowerType; 5],
    pub status_types: [AttackPowerType; 7],
    pub physical_types: [PhysicalType; 4],
    pub enemy_types: [EnemyType; 4],
    pub stats: [Stat; 8],
}

/// Every ammunition class, in the TS `ammoClassLabels` order
const ALL_AMMO_CLASSES: [AmmoClass; 4] = [
    AmmoClass::Arrow,
    AmmoClass::Greatarrow,
    AmmoClass::Bolt,
    AmmoClass::BallistaBolt,
];

/// Key-value pairs serialized as a map (an object, in this order)
pub struct Record<K, V>(pub Vec<(K, V)>);

impl<K: Serialize, V: Serialize> Serialize for Record<K, V> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_map(self.0.iter().map(|(key, value)| (key, value)))
    }
}

/// The attacks `is_attack` picks, in `ALL_ATTACKS` order
fn attacks_where(is_attack: fn(&str) -> bool) -> Vec<&'static str> {
    ALL_ATTACKS.iter().copied().filter(|attack| is_attack(attack)).collect()
}

/// The game constants (see [`GameConstants`])
pub fn game_constants() -> GameConstants {
    GameConstants {
        starting_classes: Record(STARTING_CLASSES.to_vec()),
        max_character_level: MAX_CHARACTER_LEVEL,
        max_regular_upgrade_level: MAX_REGULAR_UPGRADE_LEVEL,
        max_special_upgrade_level: MAX_SPECIAL_UPGRADE_LEVEL,
        scadutree_blessing_rates: &SCADUTREE_BLESSING_RATES,
        max_ng_plus: MAX_NG_PLUS,
        ash_attack: ASH_ATTACK,
        fixed_skills_choice: FIXED_SKILLS_CHOICE,
        label_separator: LABEL_SEPARATOR,
        stack_tiers: &STACK_TIERS,
        all_attacks: ALL_ATTACKS,
        chain_attacks: attacks_where(is_chain_attack),
        mounted_attacks: attacks_where(is_mounted_attack),
        one_off_attacks: attacks_where(is_one_off_attack),
        attack_timing_notes: Record(ATTACK_TIMING_NOTES.to_vec()),
        ammo_class_labels: Record(
            ALL_AMMO_CLASSES
                .map(|class| (class, get_ammo_class_label(class)))
                .to_vec(),
        ),
        weapon_type_ammo_classes: &WEAPON_TYPE_AMMO_CLASSES,
        enums: Enums {
            attributes: Attribute::ALL,
            damage_types: ALL_DAMAGE_TYPES,
            status_types: ALL_STATUS_TYPES,
            physical_types: ALL_PHYSICAL_TYPES,
            enemy_types: [
                EnemyType::Star,
                EnemyType::Death,
                EnemyType::AncientDragon,
                EnemyType::Dragon,
            ],
            stats: ALL_STATS,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attack_sets_are_the_ts_ones() {
        let constants = game_constants();
        assert_eq!(
            constants.chain_attacks,
            ["R1", "R2", "Charged R2", "Powerstance L1", "Mounted R1/L1"]
        );
        assert_eq!(
            constants.mounted_attacks,
            ["Mounted R1/L1", "Mounted R2/L2", "Mounted Charged R2/L2"]
        );
        assert_eq!(
            constants.one_off_attacks,
            ["Guard Counter", "Backstab", "Riposte", "Large Riposte", "Small Riposte"]
        );
    }
}
