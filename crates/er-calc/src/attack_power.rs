//! ← src/calculator/attackPowerTypes.ts

use crate::keyed::keyed_array;

/// A damage type or status effect, 0 to 11 (TS's `AttackPowerType` values), used as an index
pub type AttackPowerType = usize;

pub const PHYSICAL: AttackPowerType = 0;
pub const MAGIC: AttackPowerType = 1;
pub const FIRE: AttackPowerType = 2;
pub const LIGHTNING: AttackPowerType = 3;
pub const HOLY: AttackPowerType = 4;
pub const POISON: AttackPowerType = 5;
pub const SCARLET_ROT: AttackPowerType = 6;
pub const BLEED: AttackPowerType = 7;
pub const FROST: AttackPowerType = 8;
pub const SLEEP: AttackPowerType = 9;
pub const MADNESS: AttackPowerType = 10;
pub const DEATH_BLIGHT: AttackPowerType = 11;

/// Number of attack power types
pub const ATTACK_POWER_TYPE_COUNT: usize = 12;

pub const ALL_DAMAGE_TYPES: [AttackPowerType; 5] = [PHYSICAL, MAGIC, FIRE, LIGHTNING, HOLY];
pub const ALL_STATUS_TYPES: [AttackPowerType; 7] = [
    POISON,
    SCARLET_ROT,
    BLEED,
    FROST,
    SLEEP,
    MADNESS,
    DEATH_BLIGHT,
];

pub fn is_damage_type(attack_power_type: AttackPowerType) -> bool {
    attack_power_type < ALL_DAMAGE_TYPES.len()
}

keyed_array!(
    /// A value for some attack power types (`Partial<Record<AttackPowerType, T>>`), keyed "0" to "11"
    ByType,
    ATTACK_POWER_TYPE_COUNT,
    |i: usize| i.to_string(),
    |key: &str| key
        .parse::<usize>()
        .ok()
        .filter(|&i| i < ATTACK_POWER_TYPE_COUNT)
);
