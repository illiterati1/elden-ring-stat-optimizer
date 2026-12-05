//! ← src/calculator/weapon.ts, weaponTypes.ts. Only the fields the calculator reads so far; serde
//! skips the rest.

use std::collections::BTreeMap;
use std::sync::Arc;

use serde::{Deserialize, Deserializer};

use crate::attack_power::{AttackPowerType, ByType, ATTACK_POWER_TYPE_COUNT};
use crate::attributes::{Attribute, ByAttribute};
use crate::calculator::CalcError;

/// Weapon types that only matter to the calculator (TS `WeaponType`)
pub mod weapon_type {
    pub const LIGHT_BOW: u32 = 50;
    pub const GLINTSTONE_STAFF: u32 = 57;
    pub const SACRED_SEAL: u32 = 61;
    pub const BOW: u32 = 51;
    pub const GREATBOW: u32 = 53;
    pub const BALLISTA: u32 = 56;
}

/// An AttackElementCorrect entry: `true` scales with the weapon's own scaling, a number overwrites
/// the rate (which then grows with upgrades like the weapon's own)
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(untagged)]
pub enum Correct {
    Own(bool),
    Rate(f64),
}

impl Correct {
    /// JS truthiness: whether the damage type scales with the attribute at all
    pub fn applies(&self) -> bool {
        match *self {
            Correct::Own(own) => own,
            Correct::Rate(rate) => rate != 0.0 && !rate.is_nan(),
        }
    }
}

/// How weapons of one reinforce type grow with upgrades (TS `WeaponReinforce`)
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeaponReinforce {
    /// The multiplier to each type's unupgraded attack at each upgrade level, at level * 12 + type
    pub attack_rates: Vec<f64>,
    /// The multiplier to each attribute's scaling at each upgrade level
    pub scaling_rates: Vec<ByAttribute<f64>>,
}

/// A weapon's attack and scaling at one upgrade level, replacing its own (TS `WeaponLevelOverride`)
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeaponLevelOverride {
    pub attack: Option<ByType<f64>>,
    pub attribute_scaling: Option<ByAttribute<f64>>,
    /// TS checks `"attributeScalingRates" in override`; the key is only there without a value when
    /// the weapon has fixedScaling (build.ts withUsedLevelsOnly), which also means no rates
    pub attribute_scaling_rates: Option<ByAttribute<f64>>,
}

/// The large fields that don't change are shared (`Arc`), so the optimizer's copies of a weapon with
/// other scaling (TS `{ ...weapon, attackElementCorrect }`) are cheap
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Weapon {
    pub name: String,
    pub weapon_type: u32,
    pub requirements: ByAttribute<f64>,
    pub unupgraded_attack: Vec<(AttackPowerType, f64)>,
    pub unupgraded_scaling: ByAttribute<f64>,
    pub reinforce: Arc<WeaponReinforce>,
    pub status_attack: Option<Arc<Vec<ByType<f64>>>>,
    pub attack_additions: Option<Vec<ByType<f64>>>,
    #[serde(default, deserialize_with = "level_overrides")]
    pub level_overrides: BTreeMap<u32, WeaponLevelOverride>,
    pub fixed_scaling: Option<ByAttribute<f64>>,
    pub attack_element_correct: ByType<ByAttribute<Correct>>,
    pub attack_element_influence: Option<ByType<ByAttribute<f64>>>,
    pub calc_correct_graphs: Arc<ByType<Curve>>,
    pub paired: Option<bool>,
    pub sorcery_tool: Option<bool>,
    pub incantation_tool: Option<bool>,
    /// The highest upgrade level: 25, 10 for a somber weapon, or 0 for one that can't be upgraded
    #[serde(default)]
    pub max_upgrade_level: u32,
    /// A wiki link for the weapon (TS `string | null`)
    #[serde(default)]
    pub url: Option<String>,
    /// The weapon's weight, which counts towards equip weight
    pub weight: Option<f64>,
    /// Multipliers to damage dealt, by damage type, after enemy defenses
    pub damage_multipliers: Option<ByType<f64>>,
    /// Damage multipliers against enemy types
    pub enemy_type_rates: Option<EnemyTypeRates>,
}

/// Enemy types some weapons and buffs do more damage to (TS `EnemyType`)
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EnemyType {
    Star,
    Death,
    AncientDragon,
    Dragon,
}

/// Damage multipliers against enemy types (TS `EnemyTypeRates`)
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnemyTypeRates {
    pub star: Option<f64>,
    pub death: Option<f64>,
    pub ancient_dragon: Option<f64>,
    pub dragon: Option<f64>,
}

impl EnemyTypeRates {
    pub fn get(&self, enemy_type: EnemyType) -> Option<f64> {
        match enemy_type {
            EnemyType::Star => self.star,
            EnemyType::Death => self.death,
            EnemyType::AncientDragon => self.ancient_dragon,
            EnemyType::Dragon => self.dragon,
        }
    }
}

/// @returns the product of the rates against any of the enemy's types
pub fn get_enemy_type_rate(rates: Option<&EnemyTypeRates>, enemy_types: &[EnemyType]) -> f64 {
    enemy_types.iter().fold(1.0, |rate, &enemy_type| {
        rate * rates.and_then(|rates| rates.get(enemy_type)).unwrap_or(1.0)
    })
}

/// A CalcCorrectGraph evaluated at each attribute value, 0 to 148. Attributes start at 1, so index
/// 0 is a hole in the TS array (`null` in JSON): NaN here, as `undefined` gives in JS arithmetic.
#[derive(Clone, Debug, PartialEq)]
pub struct Curve(pub Vec<f64>);

impl<'de> Deserialize<'de> for Curve {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let values = Vec::<Option<f64>>::deserialize(deserializer)?;
        Ok(Curve(
            values.into_iter().map(|v| v.unwrap_or(f64::NAN)).collect(),
        ))
    }
}

/// Object keys are strings, even upgrade levels
fn level_overrides<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<BTreeMap<u32, WeaponLevelOverride>, D::Error> {
    let by_name =
        Option::<BTreeMap<String, Option<WeaponLevelOverride>>>::deserialize(deserializer)?;
    let mut out = BTreeMap::new();
    for (key, value) in by_name.into_iter().flatten() {
        let level = key.parse().map_err(serde::de::Error::custom)?;
        if let Some(value) = value {
            out.insert(level, value);
        }
    }
    Ok(out)
}

impl Weapon {
    pub fn casts_spells(&self) -> bool {
        self.sorcery_tool == Some(true) || self.incantation_tool == Some(true)
    }

    fn level_override(&self, upgrade_level: u32) -> Option<&WeaponLevelOverride> {
        self.level_overrides.get(&upgrade_level)
    }

    /// The upgrade level of the weapon's reinforce tables that applies at an upgrade level; None if
    /// the tables are empty (a weapon sent to a worker with only the levels it uses)
    fn table_level(&self, upgrade_level: u32) -> Option<usize> {
        let last = self.reinforce.scaling_rates.len().checked_sub(1)?;
        Some((upgrade_level as usize).min(last))
    }
}

/// The weapon's base attack power for each damage type, status effect and spell scaling at an
/// upgrade level
pub fn get_level_attack(weapon: &Weapon, upgrade_level: u32) -> Result<ByType<f64>, CalcError> {
    if let Some(attack) = weapon
        .level_override(upgrade_level)
        .and_then(|o| o.attack.as_ref())
    {
        return Ok(attack.clone());
    }
    let level = weapon
        .table_level(upgrade_level)
        .ok_or_else(|| CalcError(format!("{} has no attack at +{upgrade_level}", weapon.name)))?;
    let rates = &weapon.reinforce.attack_rates;
    let mut attack = ByType::default();
    for &(attack_power_type, unupgraded) in &weapon.unupgraded_attack {
        let rate = rates.get(level * ATTACK_POWER_TYPE_COUNT + attack_power_type);
        attack.0[attack_power_type] = Some(unupgraded * rate.copied().unwrap_or(f64::NAN));
    }
    if let Some(status) = weapon.status_attack.as_ref().and_then(|s| s.get(level)) {
        for (attack_power_type, &value) in status.entries() {
            attack.0[attack_power_type] = Some(value);
        }
    }
    for additions in weapon.attack_additions.iter().flatten() {
        for (attack_power_type, &value) in additions.entries() {
            let total = attack.0[attack_power_type].unwrap_or(0.0) + value;
            attack.0[attack_power_type] = Some(total);
        }
    }
    Ok(attack)
}

/// The weapon's scaling for one attribute at an upgrade level, if it scales with it
pub fn get_level_scaling(weapon: &Weapon, upgrade_level: u32, attribute: Attribute) -> Option<f64> {
    if let Some(scaling) = weapon
        .level_override(upgrade_level)
        .and_then(|o| o.attribute_scaling.as_ref())
    {
        return scaling.get(attribute).copied();
    }
    if let Some(fixed) = &weapon.fixed_scaling {
        return fixed.get(attribute).copied();
    }
    let unupgraded = *weapon.unupgraded_scaling.get(attribute)?;
    let rate = weapon
        .table_level(upgrade_level)
        .and_then(|level| weapon.reinforce.scaling_rates[level].get(attribute))
        .copied()
        .unwrap_or(f64::NAN);
    Some(unupgraded * rate)
}

/// The upgrade multipliers to each attribute's scaling at an upgrade level, if any (None with
/// fixedScaling)
pub fn get_level_scaling_rates(weapon: &Weapon, upgrade_level: u32) -> Option<&ByAttribute<f64>> {
    if let Some(rates) = weapon
        .level_override(upgrade_level)
        .and_then(|o| o.attribute_scaling_rates.as_ref())
    {
        return Some(rates);
    }
    if weapon.fixed_scaling.is_some() {
        return None;
    }
    weapon
        .table_level(upgrade_level)
        .map(|level| &weapon.reinforce.scaling_rates[level])
}

/// The upgrade multiplier for one attribute's scaling at an upgrade level
pub fn get_level_scaling_rate(
    weapon: &Weapon,
    upgrade_level: u32,
    attribute: Attribute,
) -> Option<f64> {
    get_level_scaling_rates(weapon, upgrade_level)?
        .get(attribute)
        .copied()
}
