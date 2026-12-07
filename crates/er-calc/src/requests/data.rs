//! The game data files in public/ (mcp/host.ts loadGameData), read once and only read after. Each
//! type serializes back to the file's JSON (fields a file leaves out are left out), and object maps
//! keep the file's order (IndexMap).

use std::num::NonZeroU8;
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use indexmap::IndexMap;
use serde::de::{self, Deserializer, SeqAccess, Visitor};
use serde::ser::Serializer;
use serde::{Deserialize, Serialize};

use super::regulation::{
    attach_calc_correct_graphs, calc_correct_stages, decode_regulation_data, CalcCorrectStage,
    EncodedRegulationData,
};
use crate::attack_power::ByType;
use crate::attributes::ByAttribute;
use crate::calculator::CalcError;
use crate::js;
use crate::optimizer::build::attack::{CriticalEffect, HpDamage, SkillUpkeep};
use crate::optimizer::build::buffs::BuffEffect;
use crate::optimizer::defense::PhysicalType;
use crate::weapon::{AmmoShots, Correct, EnemyType, EnemyTypeRates, Weapon};

/// The texts of the game data files in public/ (mcp/host.ts gameDataFiles)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, Deserialize)]
pub struct GameDataFiles {
    /// regulation-vanilla-v1.17.js (JSON)
    pub regulation: String,
    /// movesets.json
    pub movesets: String,
    /// buffs.json
    pub buffs: String,
    /// ammo.json
    pub ammo: String,
    /// ashes.json
    pub ashes: String,
    /// buffable.json
    pub buffable: String,
    /// enemies.json
    pub enemies: String,
}

/// Everything request building reads (TS `GameData` in appRequests.ts)
#[derive(Debug)]
pub struct GameData {
    /// In the regulation data's order (TS `decodeRegulationData`)
    pub weapons: Vec<Arc<Weapon>>,
    /// The regulation's CalcCorrectGraphs as stages, by id (the weapons file stores these)
    pub calc_correct_graphs: BTreeMap<u8, Vec<CalcCorrectStage>>,
    /// As in the file: the pool's step lists by index, not expanded (TS `expandMovesets` isn't run)
    pub movesets: MovesetsFile,
    pub buffs: Vec<Buff>,
    pub ammo: Vec<AmmoGroup>,
    pub ashes: Ashes,
    /// The affinity ids (-1 for unique weapons) each weapon can be buffed in, by weapon name
    pub buffable: IndexMap<String, Vec<i8>>,
    pub enemy_areas: Vec<EnemyArea>,
    /// Index in `weapons` by name (names are unique; lookups only)
    weapon_index: HashMap<String, usize>,
}

impl GameData {
    pub fn from_json(files: &GameDataFiles) -> Result<GameData, CalcError> {
        fn parse<'a, T: Deserialize<'a>>(file: &str, text: &'a str) -> Result<T, CalcError> {
            serde_json::from_str(text).map_err(|e| CalcError(format!("{file}: {e}")))
        }
        #[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Deserialize)]
        struct BuffsFile {
            buffs: Vec<Buff>,
        }
        #[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Deserialize)]
        struct EnemiesFile {
            areas: Vec<EnemyArea>,
        }
        let regulation: EncodedRegulationData = parse("regulation data", &files.regulation)?;
        let weapons: Vec<Arc<Weapon>> = decode_regulation_data(&regulation, false)?
            .into_iter()
            .map(Arc::new)
            .collect();
        let mut weapon_index = HashMap::with_capacity(weapons.len());
        for (i, weapon) in weapons.iter().enumerate() {
            if weapon_index.insert(weapon.name.clone(), i).is_some() {
                return Err(CalcError(format!("Two weapons named {}", weapon.name)));
            }
        }
        Ok(GameData {
            weapons,
            calc_correct_graphs: calc_correct_stages(&regulation)?,
            movesets: parse("movesets.json", &files.movesets)?,
            buffs: parse::<BuffsFile>("buffs.json", &files.buffs)?.buffs,
            ammo: parse("ammo.json", &files.ammo)?,
            ashes: parse("ashes.json", &files.ashes)?,
            buffable: js::js_property_order(parse("buffable.json", &files.buffable)?),
            enemy_areas: parse::<EnemiesFile>("enemies.json", &files.enemies)?.areas,
            weapon_index,
        })
    }

    /// The weapon with this (full) name
    pub fn weapon(&self, name: &str) -> Option<&Arc<Weapon>> {
        self.weapon_index.get(name).map(|&i| &self.weapons[i])
    }
}

// ---------------------------------------------------------------------------------------------
// Hits: [motion value, status motion value, stance motion value, physical type, details?]

/// A hit's motion value: one for every damage type, or one per damage type (by AttackPowerType)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum MotionValue {
    One(f64),
    ByType(Vec<f64>),
}

/// A hit as the data files write it, a 4 or 5 element array (TS `MovesetHit` / `AshHit`), with the
/// details its file has
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
pub struct Hit<D> {
    pub motion_value: MotionValue,
    pub status_motion_value: f64,
    pub stance_motion_value: f64,
    /// An index into ALL_PHYSICAL_TYPES (for skills, 4 and 5 are the weapon's own first and second)
    pub physical_type: u8,
    pub details: Option<D>,
}

impl<D: Serialize> Serialize for Hit<D> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let len = if self.details.is_some() { 5 } else { 4 };
        // spike: a tuple struct (JSON: the same array) so field_stats can name the positions
        use serde::ser::SerializeTupleStruct;
        let mut seq = serializer.serialize_tuple_struct("Hit", len)?;
        seq.serialize_field(&self.motion_value)?;
        seq.serialize_field(&self.status_motion_value)?;
        seq.serialize_field(&self.stance_motion_value)?;
        seq.serialize_field(&self.physical_type)?;
        if let Some(details) = &self.details {
            seq.serialize_field(details)?;
        }
        seq.end()
    }
}

impl<'de, D: Deserialize<'de>> Deserialize<'de> for Hit<D> {
    fn deserialize<De: Deserializer<'de>>(deserializer: De) -> Result<Self, De::Error> {
        struct HitVisitor<D>(std::marker::PhantomData<D>);
        impl<'de, D: Deserialize<'de>> Visitor<'de> for HitVisitor<D> {
            type Value = Hit<D>;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a hit: [motion value, status, stance, physical type, details?]")
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Hit<D>, A::Error> {
                let missing = |i| de::Error::invalid_length(i, &self);
                let hit = Hit {
                    motion_value: seq.next_element()?.ok_or_else(|| missing(0))?,
                    status_motion_value: seq.next_element()?.ok_or_else(|| missing(1))?,
                    stance_motion_value: seq.next_element()?.ok_or_else(|| missing(2))?,
                    physical_type: seq.next_element()?.ok_or_else(|| missing(3))?,
                    details: seq.next_element::<Option<D>>()?.flatten(),
                };
                if seq.next_element::<de::IgnoredAny>()?.is_some() {
                    return Err(de::Error::invalid_length(6, &self));
                }
                Ok(hit)
            }
        }
        deserializer.deserialize_seq(HitVisitor(std::marker::PhantomData))
    }
}

/// Which stats scale a hit's flat attack (TS `Weapon["attackElementCorrect"]`)
pub type AttackElementCorrect = ByType<ByAttribute<Correct>>;

// ---------------------------------------------------------------------------------------------
// movesets.json (← src/app/useMovesets.ts)

/// A moveset hit's details (TS `MovesetHit`'s fifth element)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MovesetHitDetails {
    /// Flat attack for each damage type
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flat: Option<Vec<f64>>,
    /// What kind of hit this is, if it isn't the weapon itself, e.g. "Projectile"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    /// True if this hit doesn't get two handing's Strength bonus
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_two_hand_bonus: Option<bool>,
    /// Which stats scale this hit's flat attack, if not the weapon's own
    #[serde(skip_serializing_if = "Option::is_none")]
    pub correct: Option<AttackElementCorrect>,
    /// Attack subcategories, which some buffs only apply to
    #[serde(skip_serializing_if = "Option::is_none")]
    pub categories: Option<Vec<f64>>,
    /// How much of a weapon buff's flat attack the hit gets, in percent, if not 100
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub buff_motion_value: Option<f64>,
    /// True for a powerstance hit with the left hand's weapon
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left_hand: Option<bool>,
    /// For a left hand hit, its behavior judge ID, to look up the left hand's weapon's own row
    #[serde(skip_serializing_if = "Option::is_none")]
    pub judge: Option<i64>,
}

pub type MovesetHit = Hit<MovesetHitDetails>;

/// Whether a step's hits are in a flail's sweet spot: all of them, or by hit
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum SweetSpot {
    All(bool),
    ByHit(Vec<bool>),
}

/// When a step can be cancelled into each of R1, R2 and L1 that it can
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
pub struct Cancels {
    #[serde(rename = "R1", skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub r1: Option<f64>,
    #[serde(rename = "R2", skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub r2: Option<f64>,
    #[serde(rename = "L1", skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub l1: Option<f64>,
}

/// For jumping attacks, when things can start after landing
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Landing {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub right_hand_attack: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub roll: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub block: Option<f64>,
    #[serde(rename = "move", skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub move_: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub jump: Option<f64>,
}

/// When things happen in an attack step, in seconds (TS `StepTiming`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepTiming {
    /// For tapped R2s, how long after the press the step starts (the rest are from its start)
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub start: Option<f64>,
    #[rkyv(with = rkyv::with::Map<crate::archive::Millis>)]
    pub hits: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptWhole8)]
    pub stamina: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptWhole8)]
    pub left_stamina: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::Map<rkyv::with::Map<crate::archive::Whole8>>)]
    pub hit_stamina: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sweet_spot: Option<SweetSpot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancels: Option<Cancels>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub end: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub right_hand_attack: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub left_hand_attack: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub quick_l2: Option<f64>,
    #[serde(rename = "L2", skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub l2: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub roll: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub block: Option<f64>,
    #[serde(rename = "move", skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub move_: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub jump: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub landing: Option<Landing>,
}

/// One of the pool's step lists: an attack's steps' hits, or its steps' timing. An empty list reads
/// as `Hits`; [`MovesetsFile::steps`] and [`MovesetsFile::timing`] give it as either.
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum PoolEntry {
    Hits(Vec<Vec<MovesetHit>>),
    Timing(Vec<StepTiming>),
}

/// An attack's step lists by attack name, as pool indices (TS `Pooled<…>`)
pub type PooledAttacks = IndexMap<String, usize>;

/// A moveset's timing by hands, as pool indices
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
pub struct PooledTiming {
    #[serde(
        rename = "1h",
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub one_handed: Option<PooledAttacks>,
    #[serde(
        rename = "2h",
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub two_handed: Option<PooledAttacks>,
}

/// The weapon's own motion value, stance motion value, stamina cost and physical type (if its row
/// has one) for a behavior judge ID of the left hand's powerstance hits
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
pub struct LeftHandRow {
    pub motion_value: f64,
    pub stance_motion_value: f64,
    pub stamina: f64,
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub physical_type: Option<f64>,
}

impl Serialize for LeftHandRow {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        // spike: a tuple struct (JSON: the same array) so field_stats can name the positions
        use serde::ser::SerializeTupleStruct;
        let len = if self.physical_type.is_some() { 4 } else { 3 };
        let mut seq = serializer.serialize_tuple_struct("LeftHandRow", len)?;
        seq.serialize_field(&self.motion_value)?;
        seq.serialize_field(&self.stance_motion_value)?;
        seq.serialize_field(&self.stamina)?;
        if let Some(physical_type) = &self.physical_type {
            seq.serialize_field(physical_type)?;
        }
        seq.end()
    }
}

impl<'de> Deserialize<'de> for LeftHandRow {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let values = Vec::<f64>::deserialize(deserializer)?;
        match values[..] {
            [motion_value, stance_motion_value, stamina] => Ok(LeftHandRow {
                motion_value,
                stance_motion_value,
                stamina,
                physical_type: None,
            }),
            [motion_value, stance_motion_value, stamina, physical_type] => Ok(LeftHandRow {
                motion_value,
                stance_motion_value,
                stamina,
                physical_type: Some(physical_type),
            }),
            _ => Err(de::Error::invalid_length(values.len(), &"3 or 4 numbers")),
        }
    }
}

/// A weapon's basic attacks with its step lists as pool indices (TS `MovesetsFile["weapons"]`
/// entries; `Moveset` once expanded)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PooledMoveset {
    pub stance: f64,
    /// The base stance damage of the weapon's other affinities, if not the standard affinity's
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub affinity_stance: Option<f64>,
    /// The weapon's own physical damage type, as an index into ALL_PHYSICAL_TYPES
    #[serde(rename = "type")]
    pub physical_type: u8,
    /// Set for weapons that can't be two handed
    #[serde(skip_serializing_if = "Option::is_none")]
    pub one_handed: Option<bool>,
    /// A ranged weapon's stamina rate, which its shots' cost (its ammunition's) is multiplied by
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub stamina_rate: Option<f64>,
    #[serde(
        rename = "1h",
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub one_handed_attacks: Option<PooledAttacks>,
    #[serde(
        rename = "2h",
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub two_handed_attacks: Option<PooledAttacks>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timing: Option<PooledTiming>,
    /// By behavior judge ID
    #[serde(
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub left_hand_rows: Option<IndexMap<String, LeftHandRow>>,
}

/// public/movesets.json (TS `MovesetsFile`): each distinct step list once in the pool, and the
/// weapons' attacks as indices into it, by weapon name (Weapon weapon_name)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct MovesetsFile {
    pub pool: Vec<PoolEntry>,
    #[serde(deserialize_with = "js::js_object")]
    pub weapons: IndexMap<String, PooledMoveset>,
}

impl MovesetsFile {
    /// The step list at a pool index as an attack's steps (hits by step)
    pub fn steps(&self, index: usize) -> Option<&[Vec<MovesetHit>]> {
        match self.pool.get(index)? {
            PoolEntry::Hits(steps) => Some(steps),
            PoolEntry::Timing(timing) if timing.is_empty() => Some(&[]),
            PoolEntry::Timing(_) => None,
        }
    }

    /// The step list at a pool index as an attack's steps' timing
    pub fn timing(&self, index: usize) -> Option<&[StepTiming]> {
        match self.pool.get(index)? {
            PoolEntry::Timing(timing) => Some(timing),
            PoolEntry::Hits(steps) if steps.is_empty() => Some(&[]),
            PoolEntry::Hits(_) => None,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// buffs.json (← src/app/useBuffs.ts)

#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BuffKind {
    Talisman,
    Armor,
    Tear,
    Consumable,
    Spell,
    Skill,
    Spirit,
    Rune,
    Offhand,
    WeaponEffect,
    Counter,
    Wet,
    Debuff,
}

impl BuffKind {
    /// The kind as the TS writes it, e.g. "weaponEffect" (for getBuffKey)
    pub fn as_str(self) -> &'static str {
        match self {
            BuffKind::Talisman => "talisman",
            BuffKind::Armor => "armor",
            BuffKind::Tear => "tear",
            BuffKind::Consumable => "consumable",
            BuffKind::Spell => "spell",
            BuffKind::Skill => "skill",
            BuffKind::Spirit => "spirit",
            BuffKind::Rune => "rune",
            BuffKind::Offhand => "offhand",
            BuffKind::WeaponEffect => "weaponEffect",
            BuffKind::Counter => "counter",
            BuffKind::Wet => "wet",
            BuffKind::Debuff => "debuff",
        }
    }
}

#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ArmorSlot {
    Head,
    Body,
    Arms,
    Legs,
}

/// Consumables', spells', skills' and spirit ashes' in-game stacking groups
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BuffType {
    Weapon,
    Body,
    Aura,
    Unique,
}

/// The HP percentages an effect applies at: at least min, below max
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
pub struct HpRange {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub min: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub max: Option<f64>,
}

/// One of a buff's effects (TS `Buff["effects"][number]`): a BuffEffect and the data's extras
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuffDataEffect {
    #[serde(flatten)]
    pub effect: BuffEffect,
    /// Points added to stats
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stats: Option<ByAttribute<f64>>,
    /// Effects of the same group replace each other, e.g. 162 for weapon buffs
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub group: Option<f64>,
    /// True if it only applies to counterattacks (the Spear Talisman)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub counter: Option<bool>,
    /// For successive attack stacks, the damage multiplier at each tier
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tier_rates: Option<Vec<f64>>,
    /// The HP percentages it applies at
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp: Option<HpRange>,
}

/// A buff (TS `Buff`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Buff {
    pub kind: BuffKind,
    pub name: String,
    pub effects: Vec<BuffDataEffect>,
    /// For talismans, armor and off-hand weapons, their weight
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub weight: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slot: Option<ArmorSlot>,
    #[serde(rename = "type", skip_serializing_if = "Option::is_none")]
    pub buff_type: Option<BuffType>,
    /// For a weapon's own skill or passive, its weapon buff effects on the weapons that have it, by
    /// weapon name
    #[serde(
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub weapons: Option<IndexMap<String, Vec<BuffDataEffect>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub one_handed: Option<bool>,
    /// For a skill that only one weapon has, its name
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_of: Option<String>,
    /// For spells, the stats needed to cast them
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requirements: Option<ByAttribute<NonZeroU8>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upkeep: Option<SkillUpkeep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Keys it can't be used with another buff with (see buffsConflict)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exclusive: Option<Vec<String>>,
}

// ---------------------------------------------------------------------------------------------
// ammo.json (← src/app/useAmmo.ts)

#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AmmoClass {
    Arrow,
    Greatarrow,
    Bolt,
    BallistaBolt,
}

impl AmmoClass {
    /// The class as the TS writes it, e.g. "ballistaBolt" (for getAmmoKey)
    pub fn as_str(self) -> &'static str {
        match self {
            AmmoClass::Arrow => "arrow",
            AmmoClass::Greatarrow => "greatarrow",
            AmmoClass::Bolt => "bolt",
            AmmoClass::BallistaBolt => "ballistaBolt",
        }
    }
}

/// A bonus for some weapons firing an ammunition
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AmmoWeaponBonus {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub damage_multipliers: Option<ByType<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<ByType<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shots: Option<AmmoShots>,
}

/// Ammunition of one class with identical damage (TS `AmmoGroup`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AmmoGroup {
    #[serde(rename = "class")]
    pub ammo_class: AmmoClass,
    pub names: Vec<String>,
    /// Base attack added to the weapon's, by damage type
    pub attack: ByType<f64>,
    /// Status buildup added to the weapon's
    pub status: ByType<f64>,
    /// Stance damage, which replaces the weapon's
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub stance: Option<f64>,
    /// Each shot's stamina cost, before the weapon's stamina rate
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub stamina: Option<f64>,
    /// Physical damage type, which replaces the weapon's
    #[serde(skip_serializing_if = "Option::is_none")]
    pub physical_type: Option<PhysicalType>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enemy_type_rates: Option<EnemyTypeRates>,
    /// Bonuses for some weapons firing this, by weapon name
    #[serde(
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub weapon_bonuses: Option<IndexMap<String, AmmoWeaponBonus>>,
}

// ---------------------------------------------------------------------------------------------
// ashes.json (← src/app/useAshes.ts)

/// An Ash of War: what it can go on and the affinities it allows
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct AshOfWar {
    pub name: String,
    pub mounts: Vec<u8>,
    pub affinities: Vec<i8>,
}

/// A weapon's skill (TS `Ashes["weapons"][string]`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AshWeapon {
    pub skill: String,
    pub can_change: bool,
    pub types: Vec<i32>,
    /// Which of a skill's animations it uses (see SkillHits timing)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_range: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub stamina_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub critical_rate: Option<f64>,
}

/// A skill hit's details (TS `AshHit`'s fifth element)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AshHitDetails {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flat: Option<Vec<f64>>,
    /// True for flat attack not added to the weapon's base attack, assumed not to scale
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixed: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub correct: Option<AttackElementCorrect>,
    /// Its overwritten scaling's Influence*CorrectRate
    #[serde(skip_serializing_if = "Option::is_none")]
    pub influence: Option<ByType<ByAttribute<f64>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_two_hand_bonus: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tick: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub tick_interval: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub tick_duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub tick_delay: Option<f64>,
    /// Flat stance damage
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub stance: Option<f64>,
    /// The skill's own weapon buff's flat attack by damage type
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buff: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub buff_motion_value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub damage_rates: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub critical: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp_damage: Option<HpDamage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uncounted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub not_counted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub categories: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<ByType<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scaled_status: Option<ByType<f64>>,
}

pub type AshHit = Hit<AshHitDetails>;

/// One handed or two handed
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
pub enum Hands {
    #[serde(rename = "1h")]
    One,
    #[serde(rename = "2h")]
    Two,
}

/// A button a skill's step is done with
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub enum SkillButton {
    R1,
    R2,
}

/// A skill's follow-up
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct FollowUp {
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hands: Option<Hands>,
    pub hits: Vec<AshHit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// The button a chain's step is done with, if not its label's
    #[serde(skip_serializing_if = "Option::is_none")]
    pub button: Option<SkillButton>,
}

/// A hit a weapon buff skill adds to one of the weapon's steps
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct ExtraHit {
    pub hit: String,
    pub time: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left: Option<bool>,
}

/// A skill part's timing, in seconds from when its animation starts (TS `SkillPartTiming`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillPartTiming {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub start: Option<f64>,
    pub hits: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hit_times: Option<Vec<Option<f64>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approximate: Option<Vec<f64>>,
    #[serde(rename = "L2", skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub l2: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub no_stack: Option<f64>,
    #[serde(rename = "R1", skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub r1: Option<f64>,
    #[serde(rename = "R2", skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub r2: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub right_hand_attack: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub roll: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub early_rolls: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub early_roll_stays_open: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub block: Option<f64>,
    #[serde(rename = "move", skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub move_: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stamina: Option<Vec<f64>>,
    #[serde(rename = "loop", skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub loop_: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub opening: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opening_hits: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub loop_from: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opening_stamina: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub hold_wait: Option<f64>,
}

/// One version of a skill's hits (TS `SkillHits`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillHits {
    /// Empty for skills that only do damage with follow-ups, e.g. stances like Unsheathe
    pub main: Vec<AshHit>,
    /// A bow's skill's main attack with ammunition that fires it differently, by its name
    #[serde(
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub ammo: Option<IndexMap<String, Vec<AshHit>>>,
    pub follow_ups: Vec<FollowUp>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weapon_buff: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upkeep: Option<SkillUpkeep>,
    /// By attack and hands ("R2|1h"): each step's extra hits
    #[serde(
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub extra_hits: Option<IndexMap<String, Vec<Vec<ExtraHit>>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// Each part's timing (the main attack's is ""), by animation range ("0" is the default) and
    /// part label
    #[serde(
        default,
        deserialize_with = "js::opt_js_object_of_objects",
        skip_serializing_if = "Option::is_none"
    )]
    pub timing: Option<IndexMap<String, IndexMap<String, SkillPartTiming>>>,
}

/// A skill's versions (TS `Ashes["skills"][string]`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generic: Option<SkillHits>,
    /// By weapon class
    #[serde(
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub classes: Option<IndexMap<String, SkillHits>>,
    /// By weapon name
    #[serde(
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub unique: Option<IndexMap<String, SkillHits>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weapon_buff: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// public/ashes.json: Ashes of War and skills (TS `Ashes`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
pub struct Ashes {
    pub ashes: Vec<AshOfWar>,
    /// By weapon name
    #[serde(deserialize_with = "js::js_object")]
    pub weapons: IndexMap<String, AshWeapon>,
    /// By skill name
    #[serde(deserialize_with = "js::js_object")]
    pub skills: IndexMap<String, Skill>,
}

// ---------------------------------------------------------------------------------------------
// enemies.json (← src/app/useEnemies.ts)

/// An enemy's HP and defenses in NG+ (journey 2)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnemyNgPlus {
    pub hp: f64,
    pub defense: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub radahn_hp_rate: Option<f64>,
}

/// An enemy (TS `Enemy`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Enemy {
    pub name: String,
    pub npc_param_ids: Vec<i64>,
    pub hp: f64,
    /// How much stance damage breaks its stance, or -1 if it has none
    pub stance: f64,
    /// Physical, magic, fire, lightning, holy
    pub defense: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ng_plus: Option<EnemyNgPlus>,
    /// Standard, slash, strike, pierce, magic, fire, lightning, holy (percent)
    pub negation: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub types: Option<Vec<EnemyType>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub friendly: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub boss: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub neutral: Option<bool>,
    /// By critical attack, and "Grab"
    #[serde(
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub critical_effects: Option<IndexMap<String, CriticalEffect>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub stance_damage_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stance_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub weak_part_damage_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub hp_burn_damage_rate: Option<f64>,
    /// The ripostes the player can do to it, e.g. ["Large Riposte"]
    pub ripostes: Vec<String>,
    #[serde(
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub riposte_notes: Option<IndexMap<String, String>>,
}

/// An area's enemies (TS `EnemyArea`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnemyArea {
    pub name: String,
    pub region: String,
    /// The defenses most of the area's enemies have (physical, magic, fire, lightning, holy)
    pub defense: Vec<f64>,
    pub ng_plus_defense: Vec<f64>,
    /// True for areas in the Realm of Shadow
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dlc: Option<bool>,
    pub enemies: Vec<Enemy>,
}

/// The weapons file: the weapons, the CalcCorrectGraphs they name by id (as stages), and each
/// distinct set of graph ids the weapons use (a weapon stores its set's index)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Debug)]
pub struct WeaponsFile {
    pub calc_correct_graphs: BTreeMap<u8, Vec<CalcCorrectStage>>,
    #[rkyv(with = rkyv::with::Map<crate::keyed::Dense<crate::archive::OptId8>>)]
    pub calc_correct_graph_sets: Vec<ByType<u8>>,
    pub weapons: Vec<Arc<Weapon>>,
}

impl WeaponsFile {
    /// The file for these weapons: collects their graph id sets and sets each weapon's index
    pub fn new(
        calc_correct_graphs: BTreeMap<u8, Vec<CalcCorrectStage>>,
        mut weapons: Vec<Arc<Weapon>>,
    ) -> Result<Self, CalcError> {
        let mut sets: Vec<ByType<u8>> = Vec::new();
        let mut index_by_ids: HashMap<[Option<u8>; crate::attack_power::ATTACK_POWER_TYPE_COUNT], u8> =
            HashMap::new();
        for weapon in &mut weapons {
            let ids = weapon.calc_correct_graph_ids.0;
            let index = match index_by_ids.get(&ids) {
                Some(&index) => index,
                None => {
                    let index = u8::try_from(sets.len()).map_err(|_| {
                        CalcError("More than 256 sets of CalcCorrectGraph ids".to_string())
                    })?;
                    sets.push(weapon.calc_correct_graph_ids.clone());
                    index_by_ids.insert(ids, index);
                    index
                }
            };
            Arc::make_mut(weapon).calc_correct_graph_set = index;
        }
        Ok(Self { calc_correct_graphs, calc_correct_graph_sets: sets, weapons })
    }

    /// The weapons with their names, graph ids and curves restored
    pub fn into_weapons(mut self) -> Result<Vec<Arc<Weapon>>, CalcError> {
        for weapon in &mut self.weapons {
            let weapon = Arc::make_mut(weapon);
            weapon.name = weapon.name_parts.name(&weapon.weapon_name, weapon.affinity_id);
            weapon.calc_correct_graph_ids = self
                .calc_correct_graph_sets
                .get(usize::from(weapon.calc_correct_graph_set))
                .ok_or_else(|| {
                    CalcError(format!("No CalcCorrectGraph id set for weapon={}", weapon.name))
                })?
                .clone();
        }
        attach_calc_correct_graphs(self.weapons.iter_mut().map(Arc::make_mut), &self.calc_correct_graphs)?;
        Ok(self.weapons)
    }
}
