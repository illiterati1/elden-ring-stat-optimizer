//! ← src/calculator/weapon.ts, weaponTypes.ts. A weapon serializes as the TS object: fields the TS
//! leaves out (`undefined`) are left out.

use std::collections::BTreeMap;
use std::num::NonZeroU8;
use std::sync::Arc;

use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::attack_power::{AttackPowerType, ByType, ATTACK_POWER_TYPE_COUNT};
use crate::attributes::{Attribute, ByAttribute};
use crate::calculator::CalcError;
use crate::optimizer::defense::PhysicalType;

/// Weapon types that only matter to the calculator (TS `WeaponType`)
pub mod weapon_type {
    pub const THRUSTING_SWORD: u8 = 15;
    pub const KATANA: u8 = 13;
    pub const GREATAXE: u8 = 19;
    pub const LIGHT_BOW: u8 = 50;
    pub const GLINTSTONE_STAFF: u8 = 57;
    pub const SACRED_SEAL: u8 = 61;
    pub const BOW: u8 = 51;
    pub const GREATBOW: u8 = 53;
    pub const CROSSBOW: u8 = 55;
    pub const BALLISTA: u8 = 56;
}

/// An AttackElementCorrect entry: `true` scales with the weapon's own scaling, a number overwrites
/// the rate (which then grows with upgrades like the weapon's own)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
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

/// A weapon's AttackElementCorrect table, shared between weapons; archived as bits
#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize,
)]
#[serde(transparent)]
pub struct CorrectTable(#[rkyv(with = crate::archive::CorrectAsBits)] pub ByType<ByAttribute<Correct>>);

/// How weapons of one reinforce type grow with upgrades (TS `WeaponReinforce`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeaponReinforce {
    /// The multiplier to each type's unupgraded attack at each upgrade level, at level * 12 + type
    pub attack_rates: Vec<f64>,
    /// The multiplier to each attribute's scaling at each upgrade level
    pub scaling_rates: Vec<ByAttribute<f64>>,
}

/// A weapon's attack and scaling at one upgrade level, replacing its own (TS `WeaponLevelOverride`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeaponLevelOverride {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack: Option<ByType<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attribute_scaling: Option<ByAttribute<f64>>,
    /// TS checks `"attributeScalingRates" in override`; the key is only there without a value when
    /// the weapon has fixedScaling (build.ts withUsedLevelsOnly), which also means no rates
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attribute_scaling_rates: Option<ByAttribute<f64>>,
}

/// For a weapon firing several bolts per shot, how many and their motion values (TS `AmmoShots`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AmmoShots {
    pub count: f64,
    pub motion_value: f64,
    pub status_motion_value: f64,
    pub stance_motion_value: f64,
    /// The shot's stamina cost, for all its bolts (before the weapon's stamina rate)
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub stamina: Option<f64>,
}

/// The large fields that don't change are shared (`Arc`), so the optimizer's copies of a weapon with
/// other scaling (TS `{ ...weapon, attackElementCorrect }`) are cheap. Fields only the request
/// building reads default, so the calculator's and optimizer's saved weapons read without them.
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Weapon {
    // Field order is the archived layout's (rkyv keeps it, like #[repr(C)]): 4-byte aligned
    // first, then 2 and 1, so padding is only at the end (see examples/weapon_layout.rs). Fields
    // the archive doesn't store (Skip, Unset: zero-sized) sit next to related ones.
    /// The full unique name, e.g. "Heavy Nightrider Glaive". Not archived: rebuilt from
    /// `weapon_name`, `name_parts` and `affinity_id` at load
    #[rkyv(with = rkyv::with::Skip)]
    pub name: String,
    /// The base weapon name without an affinity, e.g. "Nightrider Glaive" (shared by its affinities)
    #[serde(default)]
    pub weapon_name: Arc<str>,
    #[rkyv(with = rkyv::with::Map<crate::archive::TypedWhole8>)]
    pub unupgraded_attack: Vec<(AttackPowerType, f64)>,
    #[rkyv(with = crate::archive::Shared<crate::archive::ReinforceAsFixed>)]
    pub reinforce: Arc<WeaponReinforce>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::MapNiche<
        crate::archive::Shared<crate::archive::StatusBytes>,
        crate::archive::NullRc,
    >)]
    pub status_attack: Option<Arc<Vec<ByType<f64>>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::Unset)]
    pub attack_additions: Option<Vec<ByType<f64>>>,
    #[serde(
        default,
        deserialize_with = "level_overrides",
        serialize_with = "serialize_level_overrides",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    #[rkyv(with = crate::archive::Unset)]
    pub level_overrides: BTreeMap<u8, WeaponLevelOverride>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::Unset)]
    pub fixed_scaling: Option<ByAttribute<f64>>,
    pub attack_element_correct: Arc<CorrectTable>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::Unset)]
    pub attack_element_influence: Option<ByType<ByAttribute<f64>>>,
    /// The CalcCorrectGraph id for each type. Not archived: the weapons file stores each
    /// distinct set once and the weapon's index into them (`calc_correct_graph_set`)
    #[serde(skip)]
    #[rkyv(with = rkyv::with::Skip)]
    pub calc_correct_graph_ids: ByType<u8>,
    /// The evaluated curves for `calc_correct_graph_ids`
    #[rkyv(with = rkyv::with::Skip)]
    pub calc_correct_graphs: Arc<ByType<Curve>>,
    /// Multipliers to damage dealt, by damage type, after enemy defenses
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::Unset)]
    pub damage_multipliers: Option<ByType<f64>>,
    /// Damage multipliers against enemy types
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::Niche)]
    pub enemy_type_rates: Option<Box<EnemyTypeRates>>,
    /// Thresholds and labels for each scaling grade (S, A, B, etc.), shared by every weapon
    #[serde(default)]
    pub scaling_tiers: Arc<Vec<(f64, String)>>,
    /// The ammunition's damage multipliers from a weapon held in the other hand, by its name
    #[serde(
        default,
        deserialize_with = "crate::js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    #[rkyv(with = crate::archive::Unset)]
    pub ammo_offhand_multipliers: Option<IndexMap<String, ByType<f64>>>,
    /// Stance damage of the ammunition a ranged weapon is firing, which replaces the weapon's own
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::Unset)]
    pub ammo_stance: Option<f64>,
    /// Each shot's stamina cost with the ammunition a ranged weapon is firing (before its rate)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::Unset)]
    pub ammo_stamina: Option<f64>,
    /// Names of the ammunition a ranged weapon is firing, for skills that fire some differently
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::Unset)]
    pub ammo_names: Option<Vec<String>>,
    /// For a weapon firing several bolts per shot, how many and their motion values
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::Unset)]
    pub ammo_shots: Option<AmmoShots>,
    /// Physical damage type of the ammunition a ranged weapon is firing, e.g. pierce
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::Unset)]
    pub ammo_physical_type: Option<PhysicalType>,
    #[rkyv(with = crate::keyed::Dense<crate::archive::OptMillis>)]
    pub unupgraded_scaling: ByAttribute<f64>,
    /// The weapon's weight, which counts towards equip weight
    pub weight: Tenths,
    /// Where the affinity goes in `weapon_name` to make `name` (set by the regulation decoder)
    #[serde(skip)]
    pub name_parts: NameParts,
    /// The affinity, for filtering (uiUtils.tsx lists the vanilla ones)
    #[serde(default)]
    pub affinity_id: i8,
    pub weapon_type: u8,
    #[rkyv(with = crate::keyed::Dense<rkyv::with::Niche>)]
    pub requirements: ByAttribute<NonZeroU8>,
    /// The highest upgrade level: 25, 10 for a somber weapon, or 0 for one that can't be upgraded
    #[serde(default)]
    pub max_upgrade_level: u8,
    /// The index of `calc_correct_graph_ids` in the weapons file's sets (set when writing it)
    #[serde(skip)]
    pub calc_correct_graph_set: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paired: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sorcery_tool: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub incantation_tool: Option<bool>,
    /// True for a weapon from Shadow of the Erdtree
    #[serde(default)]
    pub dlc: bool,
}

/// Enemy types some weapons and buffs do more damage to (TS `EnemyType`)
#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize,
)]
#[serde(rename_all = "camelCase")]
pub enum EnemyType {
    Star,
    Death,
    AncientDragon,
    Dragon,
}

/// A number of tenths, e.g. a weapon's weight 3.5 = Tenths(35). In JSON, the number (3.5).
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Tenths(pub u16);

impl Tenths {
    pub fn get(self) -> f64 {
        f64::from(self.0) / 10.0
    }
}

impl TryFrom<f64> for Tenths {
    type Error = String;
    /// Refuses a value that isn't exactly a whole number of tenths 0 to 6553.5 (or is -0.0)
    fn try_from(value: f64) -> Result<Self, String> {
        let k = (value * 10.0).round();
        if k >= 0.0 && k <= f64::from(u16::MAX) && k / 10.0 == value && value.is_sign_positive() {
            Ok(Self(k as u16))
        } else {
            Err(format!("{value} isn't a whole number of tenths 0 to 6553.5"))
        }
    }
}

impl Serialize for Tenths {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_f64(self.get())
    }
}

impl<'de> Deserialize<'de> for Tenths {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Self::try_from(f64::deserialize(deserializer)?).map_err(serde::de::Error::custom)
    }
}

/// The word each vanilla affinity adds to a weapon's name, by affinity id (TS `uiUtils.ts`)
pub const AFFINITY_WORDS: [&str; 13] = [
    "",
    "Heavy",
    "Keen",
    "Quality",
    "Fire",
    "Flame Art",
    "Lightning",
    "Sacred",
    "Magic",
    "Cold",
    "Poison",
    "Blood",
    "Occult",
];

/// How a weapon's full name is built from its base name and affinity: the affinity's word goes
/// at a byte offset into the base name ("Celebrant's |Sickle" → "Celebrant's Heavy Sickle").
/// Low 5 bits: the offset. High bit: the game spells Blood "Bloody" for this weapon.
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NameParts(u8);

impl NameParts {
    const OFFSET: u8 = 0x1F;
    const BLOODY: u8 = 0x80;

    fn word(self, affinity_id: i8) -> Option<&'static str> {
        let word = *AFFINITY_WORDS.get(usize::try_from(affinity_id).ok()?)?;
        Some(if word == "Blood" && self.0 & Self::BLOODY != 0 {
            "Bloody"
        } else {
            word
        })
    }

    /// The full name
    pub fn name(self, weapon_name: &str, affinity_id: i8) -> String {
        match self.word(affinity_id) {
            None | Some("") => weapon_name.to_string(),
            Some(word) => {
                let (before, after) = weapon_name.split_at(usize::from(self.0 & Self::OFFSET));
                format!("{before}{word} {after}")
            }
        }
    }

    /// The parts that rebuild `name`, if any do
    pub fn find(name: &str, weapon_name: &str, affinity_id: i8) -> Option<Self> {
        (0..=Self::OFFSET)
            .flat_map(|offset| [offset, offset | Self::BLOODY])
            .map(Self)
            .find(|parts| {
                weapon_name.is_char_boundary(usize::from(parts.0 & Self::OFFSET))
                    && usize::from(parts.0 & Self::OFFSET) <= weapon_name.len()
                    && parts.name(weapon_name, affinity_id) == name
            })
    }
}

/// Damage multipliers against enemy types (TS `EnemyTypeRates`)
#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize,
)]
#[serde(rename_all = "camelCase")]
pub struct EnemyTypeRates {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub star: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub death: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub ancient_dragon: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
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
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
pub struct Curve(pub Vec<f64>);

impl<'de> Deserialize<'de> for Curve {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let values = Vec::<Option<f64>>::deserialize(deserializer)?;
        Ok(Curve(values.into_iter().map(|v| v.unwrap_or(f64::NAN)).collect()))
    }
}

/// Holes (NaN) are written as null, as JSON writes the TS array's
impl Serialize for Curve {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.0.iter().map(|&v| (!v.is_nan()).then_some(v)))
    }
}

/// Object keys are strings, even upgrade levels
fn level_overrides<'de, D: Deserializer<'de>>(deserializer: D) -> Result<BTreeMap<u8, WeaponLevelOverride>, D::Error> {
    let by_name = Option::<BTreeMap<String, Option<WeaponLevelOverride>>>::deserialize(deserializer)?;
    let mut out = BTreeMap::new();
    for (key, value) in by_name.into_iter().flatten() {
        let level = key.parse().map_err(serde::de::Error::custom)?;
        if let Some(value) = value {
            out.insert(level, value);
        }
    }
    Ok(out)
}

fn serialize_level_overrides<S: Serializer>(
    overrides: &BTreeMap<u8, WeaponLevelOverride>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.collect_map(overrides.iter().map(|(level, o)| (level.to_string(), o)))
}

impl Weapon {
    /// The weapon's wiki page, named after its base weapon (TS `wikiUrl`)
    pub fn wiki_url(&self) -> String {
        // Madding Hand's page is the incantation
        let page = match self.weapon_name.as_ref() {
            "Madding Hand" => "Madding Hand (weapon)",
            name => name,
        };
        format!("https://eldenring.wiki.gg/wiki/{}", page.replace(' ', "_"))
    }

    pub fn casts_spells(&self) -> bool {
        self.sorcery_tool == Some(true) || self.incantation_tool == Some(true)
    }

    fn level_override(&self, upgrade_level: u8) -> Option<&WeaponLevelOverride> {
        self.level_overrides.get(&upgrade_level)
    }

    /// The upgrade level of the weapon's reinforce tables that applies at an upgrade level; None if
    /// the tables are empty (a weapon sent to a worker with only the levels it uses)
    fn table_level(&self, upgrade_level: u8) -> Option<usize> {
        let last = self.reinforce.scaling_rates.len().checked_sub(1)?;
        Some((upgrade_level as usize).min(last))
    }
}

/// The weapon's base attack power for each damage type, status effect and spell scaling at an
/// upgrade level
pub fn get_level_attack(weapon: &Weapon, upgrade_level: u8) -> Result<ByType<f64>, CalcError> {
    if let Some(attack) = weapon.level_override(upgrade_level).and_then(|o| o.attack.as_ref()) {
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
pub fn get_level_scaling(weapon: &Weapon, upgrade_level: u8, attribute: Attribute) -> Option<f64> {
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
pub fn get_level_scaling_rates(weapon: &Weapon, upgrade_level: u8) -> Option<&ByAttribute<f64>> {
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
pub fn get_level_scaling_rate(weapon: &Weapon, upgrade_level: u8, attribute: Attribute) -> Option<f64> {
    get_level_scaling_rates(weapon, upgrade_level)?.get(attribute).copied()
}
