//! The game data files in public/ (mcp/host.ts loadGameData), read once and only read after. Each
//! type serializes back to the file's JSON (fields a file leaves out are left out), and object maps
//! keep the file's order (IndexMap).

use std::collections::{BTreeMap, HashMap};
use std::num::NonZeroU8;
use std::sync::Arc;

use indexmap::IndexMap;
use serde::de::{self, Deserializer, SeqAccess, Visitor};
use serde::ser::Serializer;
use serde::{Deserialize, Serialize};

use super::regulation::{
    attach_calc_correct_graphs, calc_correct_stages, decode_regulation_data, CalcCorrectStage, EncodedRegulationData,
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
    /// The step lists in flat arrays, by index (TS `expandMovesets` isn't run)
    pub movesets: MovesetsFile,
    pub buffs: Vec<Buff>,
    pub ammo: Vec<AmmoGroup>,
    pub ashes: Ashes,
    /// The affinity ids (-1 for unique weapons) each weapon can be buffed in, by weapon name
    pub buffable: IndexMap<String, Vec<i8>>,
    pub enemies: EnemiesFile,
    /// Index in `weapons` by name (names are unique; in `weapons` order, so equal data prints equal)
    weapon_index: IndexMap<String, usize>,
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
        let regulation: EncodedRegulationData = parse("regulation data", &files.regulation)?;
        let calc_correct_graphs = calc_correct_stages(&regulation)?;
        let weapons: Vec<Arc<Weapon>> = decode_regulation_data(&regulation, false)?
            .into_iter()
            .map(Arc::new)
            .collect();
        // Set each weapon's graph id set index as the archive does, so both loads are the same
        let weapons = WeaponsFile::new(calc_correct_graphs.clone(), weapons)?.weapons;
        GameData::from_parts(
            weapons,
            calc_correct_graphs,
            parse("movesets.json", &files.movesets)?,
            parse::<BuffsFile>("buffs.json", &files.buffs)?.buffs,
            parse("ammo.json", &files.ammo)?,
            parse("ashes.json", &files.ashes)?,
            js::js_property_order(parse("buffable.json", &files.buffable)?),
            parse("enemies.json", &files.enemies)?,
        )
    }

    /// The game data from its loaded parts, refusing two weapons with the same name
    #[allow(clippy::too_many_arguments)]
    pub(super) fn from_parts(
        weapons: Vec<Arc<Weapon>>,
        calc_correct_graphs: BTreeMap<u8, Vec<CalcCorrectStage>>,
        movesets: MovesetsFile,
        buffs: Vec<Buff>,
        ammo: Vec<AmmoGroup>,
        ashes: Ashes,
        buffable: IndexMap<String, Vec<i8>>,
        enemies: EnemiesFile,
    ) -> Result<GameData, CalcError> {
        let mut weapon_index = IndexMap::with_capacity(weapons.len());
        for (i, weapon) in weapons.iter().enumerate() {
            if weapon_index.insert(weapon.name.clone(), i).is_some() {
                return Err(CalcError(format!("Two weapons named {}", weapon.name)));
            }
        }
        Ok(GameData {
            weapons,
            calc_correct_graphs,
            movesets,
            buffs,
            ammo,
            ashes,
            buffable,
            enemies,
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
//
// The file has each distinct step list once in a pool, and each weapon's attacks as maps of attack
// name to pool index. Here the same data is shaped for archiving: hits and timing steps in flat
// arrays, with lists as offsets into them; attack names, hit kinds and left hand row tables once in
// tables, referred to by index. Serialized, it's the file's JSON again, with the pool in order of
// first use, as scripts/movesets_file.py writes it.

/// Whether a step's hits are in a flail's sweet spot: all of them, or by hit
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum SweetSpot {
    All(bool),
    ByHit(Vec<bool>),
}

/// When a step can be cancelled into each of R1, R2 and L1 that it can
#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize,
)]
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

impl Cancels {
    pub fn is_empty(&self) -> bool {
        self.r1.is_none() && self.r2.is_none() && self.l1.is_none()
    }
}

/// For jumping attacks, when things can start after landing
#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize,
)]
#[serde(rename_all = "camelCase")]
pub struct Landing {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub right_hand_attack: Option<f64>,
    #[rkyv(with = crate::archive::Millis)]
    pub roll: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[rkyv(with = crate::archive::OptMillis)]
    pub block: Option<f64>,
    #[serde(rename = "move")]
    #[rkyv(with = crate::archive::Millis)]
    pub move_: f64,
    #[rkyv(with = crate::archive::Millis)]
    pub jump: f64,
}

/// When a step's recovery can be cancelled into a roll, movement and a jump: on the ground, or for
/// jumping attacks, after landing
#[derive(Clone, Debug, PartialEq)]
pub enum Recovery {
    Ground {
        roll: f64,
        move_: f64,
        /// None where the animation has no jump cancel (the claws' first Powerstance L1 step)
        jump: Option<f64>,
    },
    Landing(Box<Landing>),
}

impl Recovery {
    /// A step's recovery from its fields as written: roll and move (and maybe jump), or a landing
    pub fn from_parts(
        roll: Option<f64>,
        move_: Option<f64>,
        jump: Option<f64>,
        landing: Option<Landing>,
    ) -> Result<Recovery, String> {
        match (roll, move_, jump, landing) {
            (Some(roll), Some(move_), jump, None) => Ok(Recovery::Ground { roll, move_, jump }),
            (None, None, None, Some(landing)) => Ok(Recovery::Landing(Box::new(landing))),
            (_, _, _, Some(_)) => Err("a step has both a landing and roll/move/jump".into()),
            (None, None, None, None) => Err("a step has neither roll and move nor a landing".into()),
            _ => Err("a step has only some of roll and move".into()),
        }
    }

    /// The fields as written: roll, move, jump and landing
    pub fn parts(&self) -> (Option<f64>, Option<f64>, Option<f64>, Option<&Landing>) {
        match self {
            Recovery::Ground { roll, move_, jump } => (Some(*roll), Some(*move_), *jump, None),
            Recovery::Landing(landing) => (None, None, None, Some(landing)),
        }
    }
}

/// A moveset hit (TS `MovesetHit`: [motion value, status motion value, stance motion value,
/// physical type, details?]) with its details' fields in place. The file writes details for a hit
/// with any of them set.
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
pub struct MovesetHit {
    // Archived layout (see examples/moveset_layout.rs): 4-byte aligned fields first, then 2 and 1
    #[rkyv(with = crate::archive::MotionValueFixed)]
    pub motion_value: MotionValue,
    /// Attack subcategories, which some buffs only apply to (empty if none)
    #[rkyv(with = crate::archive::Categories4)]
    pub categories: Vec<u8>,
    /// The hit's own flat attack or attack scaling, on the few hits with either
    #[rkyv(with = rkyv::with::Niche)]
    pub own_attack: Option<Box<HitOwnAttack>>,
    #[rkyv(with = crate::archive::Whole16)]
    pub stance_motion_value: f64,
    /// For a powerstance hit with the left hand's weapon, its behavior judge ID, to look up the
    /// left hand's weapon's own row
    #[rkyv(with = crate::archive::OptId16)]
    pub judge: Option<u16>,
    #[rkyv(with = crate::archive::Whole8)]
    pub status_motion_value: f64,
    /// An index into ALL_PHYSICAL_TYPES
    pub physical_type: u8,
    /// What kind of hit this is, if it isn't the weapon itself, e.g. "Projectile": an index into
    /// [`MovesetsFile::hit_kinds`]
    #[rkyv(with = crate::archive::OptId8)]
    pub kind: Option<u8>,
    /// How much of a weapon buff's flat attack the hit gets, in percent, if not 100
    #[rkyv(with = crate::archive::OptWhole8)]
    pub buff_motion_value: Option<f64>,
    /// True if this hit doesn't get two handing's Strength bonus
    pub no_two_hand_bonus: bool,
}

impl MovesetHit {
    /// True for a powerstance hit with the left hand's weapon (the hits with a judge ID)
    pub fn left_hand(&self) -> bool {
        self.judge.is_some()
    }
}

/// A hit's own flat attack and attack scaling (TS `MovesetHit` details' `flat` and `correct`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq)]
pub struct HitOwnAttack {
    /// Flat attack for each damage type
    #[rkyv(with = rkyv::with::Map<rkyv::with::Map<crate::archive::Whole8>>)]
    pub flat: Option<Vec<f64>>,
    /// Which stats scale this hit's flat attack, if not the weapon's own
    #[rkyv(with = rkyv::with::Map<crate::archive::CorrectAsBits>)]
    pub correct: Option<AttackElementCorrect>,
}

/// Items `start..start + len` of a flat array
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct ItemRange {
    pub start: u16,
    pub len: u8,
}

impl ItemRange {
    pub fn range(self) -> std::ops::Range<usize> {
        self.start as usize..self.start as usize + self.len as usize
    }
}

/// When things happen in an attack step, in seconds (TS `StepTiming`). Archived as a
/// [`crate::archive::StoredStepTiming`].
#[derive(Clone, Debug, PartialEq)]
pub struct StepTiming {
    /// The fields few steps have, if the step has any
    pub rare: Option<Box<RareStepTiming>>,
    /// The step's hit times in [`MovesetsFile::hit_times`] (and their stamina costs in
    /// [`MovesetsFile::hit_stamina`])
    pub hits: ItemRange,
    pub right_hand_attack: Option<f64>,
    pub left_hand_attack: Option<f64>,
    pub quick_l2: Option<f64>,
    pub l2: Option<f64>,
    pub block: Option<f64>,
    pub recovery: Recovery,
    /// None set if the step can't be cancelled
    pub cancels: Cancels,
    pub stamina: Option<f64>,
    pub left_stamina: Option<f64>,
}

/// The step timing fields that at most a sixth of the steps have
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq)]
pub struct RareStepTiming {
    /// For tapped R2s, how long after the press the step starts (the rest are from its start)
    #[rkyv(with = crate::archive::OptMillis)]
    pub start: Option<f64>,
    #[rkyv(with = crate::archive::OptMillis)]
    pub end: Option<f64>,
    #[rkyv(with = crate::archive::SweetSpotBits)]
    pub sweet_spot: Option<SweetSpot>,
}

impl StepTiming {
    pub fn start(&self) -> Option<f64> {
        self.rare.as_ref().and_then(|rare| rare.start)
    }
    pub fn end(&self) -> Option<f64> {
        self.rare.as_ref().and_then(|rare| rare.end)
    }
    pub fn sweet_spot(&self) -> Option<&SweetSpot> {
        self.rare.as_ref().and_then(|rare| rare.sweet_spot.as_ref())
    }
}

/// One of a hand's attacks
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct Attack {
    /// Its steps' hits: an index into the hit lists ([`MovesetsFile::steps`])
    pub hits: u16,
    /// Its steps' timing, if timed: an index into the timing lists ([`MovesetsFile::timing`])
    #[rkyv(with = crate::archive::OptId16)]
    pub timing: Option<u16>,
    /// An index into [`MovesetsFile::attack_names`]
    pub name: u8,
}

/// The weapon's own motion value, stance motion value, stamina cost and physical type (if its row
/// has one) for a behavior judge ID of the left hand's powerstance hits
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
pub struct LeftHandRow {
    pub judge: u16,
    #[rkyv(with = crate::archive::Whole16)]
    pub stance_motion_value: f64,
    #[rkyv(with = crate::archive::Whole8)]
    pub motion_value: f64,
    #[rkyv(with = crate::archive::Whole8)]
    pub stamina: f64,
    /// An index into ALL_PHYSICAL_TYPES
    pub physical_type: u8,
}

/// A weapon's basic attacks (TS `MovesetsFile["weapons"]` entries; `Moveset` once expanded)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
pub struct PooledMoveset {
    pub stance: f64,
    /// The base stance damage of the weapon's other affinities, if not the standard affinity's
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub affinity_stance: Option<f64>,
    /// A ranged weapon's stamina rate, which its shots' cost (its ammunition's) is multiplied by
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub stamina_rate: Option<f64>,
    /// In the file's order (empty if none). The file times them in `timing["1h"]` (set when this
    /// has any)
    pub one_handed_attacks: Vec<Attack>,
    /// In the file's order (empty if none). The file times them in `timing["2h"]` (set when this
    /// has any)
    pub two_handed_attacks: Vec<Attack>,
    /// The weapon's left hand rows: an index into [`MovesetsFile::left_hand_tables`]
    #[rkyv(with = crate::archive::OptId16)]
    pub left_hand_rows: Option<u16>,
    /// The weapon's own physical damage type, as an index into ALL_PHYSICAL_TYPES
    pub physical_type: u8,
    /// True for weapons that can't be two handed
    pub one_handed: bool,
}

/// data/game/movesets.json (TS `MovesetsFile`): the weapons' attacks by weapon name (Weapon
/// weapon_name), with their step lists in flat arrays. List `i` of a list array (`hit_lists`,
/// `timing_lists`) is items `lists[i]..lists[i + 1]`, and the same for `hit_steps`.
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "movesets_json::MovesetsFile", into = "movesets_json::MovesetsFile")]
pub struct MovesetsFile {
    pub weapons: IndexMap<String, PooledMoveset>,
    /// The attacks' names, which [`Attack::name`] indexes
    pub attack_names: Vec<String>,
    /// The hits' kinds, which [`MovesetHit::kind`] indexes
    pub hit_kinds: Vec<String>,
    /// Hit lists (an attack's steps' hits) as ranges of `hit_steps`
    pub hit_lists: Vec<u16>,
    /// The hit lists' steps as ranges of `hits`
    pub hit_steps: Vec<u16>,
    pub hits: Vec<MovesetHit>,
    /// Timing lists (an attack's steps' timing) as ranges of `steps`
    pub timing_lists: Vec<u16>,
    #[rkyv(with = rkyv::with::Map<crate::archive::StepTimingAsStored>)]
    pub steps: Vec<StepTiming>,
    /// The steps' hit times ([`StepTiming::hits`])
    #[rkyv(with = rkyv::with::Map<crate::archive::Millis>)]
    pub hit_times: Vec<f64>,
    /// Each hit time's stamina cost, where its step has them (for all its hits or none)
    #[rkyv(with = rkyv::with::Map<crate::archive::OptWhole8>)]
    pub hit_stamina: Vec<Option<f64>>,
    /// Each distinct table of left hand rows once, in JS property order of the judge IDs
    pub left_hand_tables: Vec<Vec<LeftHandRow>>,
}

/// List `index` of a list array (items `lists[index]..lists[index + 1]`)
fn list_range(lists: &[u16], index: u16) -> std::ops::Range<usize> {
    let index = index as usize;
    lists[index] as usize..lists[index + 1] as usize
}

/// The number of lists in a list array (one fewer than its offsets)
fn list_count(lists: &[u16]) -> usize {
    lists.len().saturating_sub(1)
}

/// An index or range in a data file that isn't in its table, or list offsets that go backwards.
/// Archive validation only checks bytes, so files are checked for these when loaded: the accessors
/// then index directly.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum BadIndex {
    Index {
        field: &'static str,
        index: usize,
        len: usize,
    },
    Range {
        field: &'static str,
        start: usize,
        end: usize,
        len: usize,
    },
    Offsets {
        field: &'static str,
        at: usize,
        offset: usize,
        previous: usize,
    },
}

impl std::fmt::Display for BadIndex {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            BadIndex::Index { field, index, len } => {
                write!(f, "{field}: index {index} out of range (table length {len})")
            }
            BadIndex::Range { field, start, end, len } => {
                write!(f, "{field}: range {start}..{end} out of range (table length {len})")
            }
            BadIndex::Offsets {
                field,
                at,
                offset,
                previous,
            } => {
                write!(
                    f,
                    "{field}: offset {at} is {offset}, before the previous offset {previous}"
                )
            }
        }
    }
}

impl std::error::Error for BadIndex {}

fn check_index(field: &'static str, index: usize, len: usize) -> Result<(), BadIndex> {
    if index < len {
        Ok(())
    } else {
        Err(BadIndex::Index { field, index, len })
    }
}

fn check_range(field: &'static str, range: ItemRange, len: usize) -> Result<(), BadIndex> {
    let std::ops::Range { start, end } = range.range();
    if end <= len {
        Ok(())
    } else {
        Err(BadIndex::Range { field, start, end, len })
    }
}

/// A list array's offsets: in order, and none past `len` (the items' count)
fn check_offsets(field: &'static str, offsets: &[u16], len: usize) -> Result<(), BadIndex> {
    let mut previous = 0;
    for (at, &offset) in offsets.iter().enumerate() {
        let offset = offset as usize;
        if offset < previous {
            return Err(BadIndex::Offsets {
                field,
                at,
                offset,
                previous,
            });
        }
        if offset > len {
            return Err(BadIndex::Range {
                field,
                start: previous,
                end: offset,
                len,
            });
        }
        previous = offset;
    }
    Ok(())
}

impl MovesetsFile {
    /// Reads movesets.rkyv, refusing bytes that aren't an archived file and a file with an index
    /// or range out of its table
    pub fn from_archive(bytes: &[u8]) -> Result<Self, String> {
        let file = rkyv::from_bytes::<Self, rkyv::rancor::Error>(bytes).map_err(|e| format!("movesets.rkyv: {e}"))?;
        file.check_indices().map_err(|e| format!("movesets.rkyv: {e}"))?;
        Ok(file)
    }

    /// Every index and range in the file is in its table, and the list offsets are in order
    pub fn check_indices(&self) -> Result<(), BadIndex> {
        check_offsets("hit_lists", &self.hit_lists, list_count(&self.hit_steps))?;
        check_offsets("hit_steps", &self.hit_steps, self.hits.len())?;
        check_offsets("timing_lists", &self.timing_lists, self.steps.len())?;
        for moveset in self.weapons.values() {
            for attack in moveset.one_handed_attacks.iter().chain(&moveset.two_handed_attacks) {
                check_index(
                    "Attack::hits (hit_lists)",
                    attack.hits as usize,
                    list_count(&self.hit_lists),
                )?;
                if let Some(list) = attack.timing {
                    check_index(
                        "Attack::timing (timing_lists)",
                        list as usize,
                        list_count(&self.timing_lists),
                    )?;
                }
                check_index(
                    "Attack::name (attack_names)",
                    attack.name as usize,
                    self.attack_names.len(),
                )?;
            }
            if let Some(table) = moveset.left_hand_rows {
                check_index(
                    "PooledMoveset::left_hand_rows (left_hand_tables)",
                    table as usize,
                    self.left_hand_tables.len(),
                )?;
            }
        }
        for hit in &self.hits {
            if let Some(kind) = hit.kind {
                check_index("MovesetHit::kind (hit_kinds)", kind as usize, self.hit_kinds.len())?;
            }
        }
        for step in &self.steps {
            check_range("StepTiming::hits (hit_times)", step.hits, self.hit_times.len())?;
            check_range("StepTiming::hits (hit_stamina)", step.hits, self.hit_stamina.len())?;
        }
        Ok(())
    }

    /// The attack's name
    pub fn attack_name(&self, attack: &Attack) -> &str {
        &self.attack_names[attack.name as usize]
    }

    /// The attack named `name` of a hand's attacks
    pub fn find_attack<'a>(&self, attacks: &'a [Attack], name: &str) -> Option<&'a Attack> {
        attacks.iter().find(|attack| self.attack_name(attack) == name)
    }

    /// A hit list: an attack's steps, each its hits
    pub fn steps(&self, list: u16) -> Vec<&[MovesetHit]> {
        list_range(&self.hit_lists, list)
            .map(|step| &self.hits[list_range(&self.hit_steps, step as u16)])
            .collect()
    }

    /// A timing list: an attack's steps' timing
    pub fn timing(&self, list: u16) -> &[StepTiming] {
        &self.steps[list_range(&self.timing_lists, list)]
    }

    /// The step's hit times
    pub fn hit_times(&self, step: &StepTiming) -> &[f64] {
        &self.hit_times[step.hits.range()]
    }

    /// Whether the step has its hits' stamina costs
    pub fn has_hit_stamina(&self, step: &StepTiming) -> bool {
        step.hits.len > 0 && self.hit_stamina[step.hits.start as usize].is_some()
    }

    /// The step's hits' stamina costs, if it has them
    pub fn hit_stamina(&self, step: &StepTiming) -> Option<Vec<f64>> {
        let costs = &self.hit_stamina[step.hits.range()];
        (*costs.first()?).and(costs.iter().copied().collect())
    }

    /// The hit's kind, e.g. "Projectile", if it isn't the weapon itself
    pub fn hit_kind(&self, hit: &MovesetHit) -> Option<&str> {
        hit.kind.map(|kind| self.hit_kinds[kind as usize].as_str())
    }

    /// The weapon's left hand rows (by behavior judge ID), if it has them
    pub fn left_hand_rows(&self, moveset: &PooledMoveset) -> Option<&[LeftHandRow]> {
        moveset
            .left_hand_rows
            .map(|table| self.left_hand_tables[table as usize].as_slice())
    }
}

/// movesets.json as written: what [`MovesetsFile`] reads from and writes back
mod movesets_json {
    use super::{de, AttackElementCorrect};
    use super::{js, Cancels, Deserialize, Deserializer, Hit, IndexMap, Landing, Serialize, Serializer, SweetSpot};

    /// A moveset hit's details (TS `MovesetHit`'s fifth element)
    #[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct MovesetHitDetails {
        #[serde(skip_serializing_if = "Option::is_none")]
        pub flat: Option<Vec<f64>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub kind: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub no_two_hand_bonus: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub correct: Option<AttackElementCorrect>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub categories: Option<Vec<u8>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub buff_motion_value: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub left_hand: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub judge: Option<u16>,
    }

    pub type MovesetHit = Hit<MovesetHitDetails>;

    #[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct StepTiming {
        #[serde(skip_serializing_if = "Option::is_none")]
        pub start: Option<f64>,
        pub hits: Vec<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub stamina: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub left_stamina: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub hit_stamina: Option<Vec<f64>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub sweet_spot: Option<SweetSpot>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub cancels: Option<Cancels>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub end: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub right_hand_attack: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub left_hand_attack: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub quick_l2: Option<f64>,
        #[serde(rename = "L2", skip_serializing_if = "Option::is_none")]
        pub l2: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub roll: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub block: Option<f64>,
        #[serde(rename = "move", skip_serializing_if = "Option::is_none")]
        pub move_: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub jump: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub landing: Option<Landing>,
    }

    /// One of the pool's step lists: an attack's steps' hits, or its steps' timing (an empty list
    /// reads as `Hits`)
    #[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
    #[serde(untagged)]
    pub enum PoolEntry {
        Hits(Vec<Vec<MovesetHit>>),
        Timing(Vec<StepTiming>),
    }

    /// An attack's step lists by attack name, as pool indices (TS `Pooled<…>`)
    pub type PooledAttacks = IndexMap<String, usize>;

    #[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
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

    /// [motion value, stance motion value, stamina, physical type]
    #[derive(Clone, Debug, PartialEq)]
    pub struct LeftHandRow {
        pub motion_value: f64,
        pub stance_motion_value: f64,
        pub stamina: f64,
        pub physical_type: u8,
    }

    impl Serialize for LeftHandRow {
        fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
            // a tuple struct (JSON: the same array) so field_stats can name the positions
            use serde::ser::SerializeTupleStruct;
            let mut seq = serializer.serialize_tuple_struct("LeftHandRow", 4)?;
            seq.serialize_field(&self.motion_value)?;
            seq.serialize_field(&self.stance_motion_value)?;
            seq.serialize_field(&self.stamina)?;
            seq.serialize_field(&self.physical_type)?;
            seq.end()
        }
    }

    impl<'de> Deserialize<'de> for LeftHandRow {
        fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
            let values = Vec::<f64>::deserialize(deserializer)?;
            let [motion_value, stance_motion_value, stamina, physical_type] = values[..] else {
                return Err(de::Error::invalid_length(values.len(), &"4 numbers"));
            };
            let physical_type = (physical_type.fract() == 0.0 && (0.0..=255.0).contains(&physical_type))
                .then_some(physical_type as u8)
                .ok_or_else(|| de::Error::custom(format!("physical type {physical_type} isn't a u8")))?;
            Ok(LeftHandRow {
                motion_value,
                stance_motion_value,
                stamina,
                physical_type,
            })
        }
    }

    #[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct PooledMoveset {
        pub stance: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub affinity_stance: Option<f64>,
        #[serde(rename = "type")]
        pub physical_type: u8,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub one_handed: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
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

    #[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
    pub struct MovesetsFile {
        pub pool: Vec<PoolEntry>,
        #[serde(deserialize_with = "js::js_object")]
        pub weapons: IndexMap<String, PooledMoveset>,
    }
}

/// Reads movesets.json's pool and weapons into a [`MovesetsFile`]
struct MovesetsReader<'a> {
    pool: &'a [movesets_json::PoolEntry],
    file: MovesetsFile,
    /// Pool index → hit list / timing list
    hit_lists: HashMap<usize, u16>,
    timing_lists: HashMap<usize, u16>,
    /// A left hand row table (as Debug text) → its index
    tables: HashMap<String, u16>,
}

/// `value` as a smaller integer type, or an error saying what didn't fit
fn fits<T: TryFrom<usize>>(value: usize, what: &str) -> Result<T, String> {
    T::try_from(value).map_err(|_| format!("too many {what} ({value})"))
}

/// The index of `text` in `table`, added if new
fn intern(table: &mut Vec<String>, text: &str, what: &str) -> Result<u8, String> {
    match table.iter().position(|t| t == text) {
        Some(index) => fits(index, what),
        None => {
            table.push(text.to_string());
            fits(table.len() - 1, what)
        }
    }
}

impl MovesetsReader<'_> {
    fn hit_list(&mut self, index: usize) -> Result<u16, String> {
        if let Some(&list) = self.hit_lists.get(&index) {
            return Ok(list);
        }
        let steps = match self.pool.get(index) {
            Some(movesets_json::PoolEntry::Hits(steps)) => steps.as_slice(),
            Some(movesets_json::PoolEntry::Timing(timing)) if timing.is_empty() => &[],
            _ => return Err(format!("pool entry {index} isn't a hit list")),
        };
        let file = &mut self.file;
        for step in steps {
            for hit in step {
                let hit = moveset_hit(hit, &mut file.hit_kinds)?;
                file.hits.push(hit);
            }
            file.hit_steps.push(fits(file.hits.len(), "hits")?);
        }
        file.hit_lists.push(fits(file.hit_steps.len() - 1, "hit steps")?);
        let list = fits(file.hit_lists.len() - 2, "hit lists")?;
        self.hit_lists.insert(index, list);
        Ok(list)
    }

    fn timing_list(&mut self, index: usize) -> Result<u16, String> {
        if let Some(&list) = self.timing_lists.get(&index) {
            return Ok(list);
        }
        let steps = match self.pool.get(index) {
            Some(movesets_json::PoolEntry::Timing(steps)) => steps.as_slice(),
            Some(movesets_json::PoolEntry::Hits(hits)) if hits.is_empty() => &[],
            _ => return Err(format!("pool entry {index} isn't a timing list")),
        };
        for step in steps {
            let step = self.step_timing(step)?;
            self.file.steps.push(step);
        }
        self.file
            .timing_lists
            .push(fits(self.file.steps.len(), "timing steps")?);
        let list = fits(self.file.timing_lists.len() - 2, "timing lists")?;
        self.timing_lists.insert(index, list);
        Ok(list)
    }

    fn step_timing(&mut self, step: &movesets_json::StepTiming) -> Result<StepTiming, String> {
        let file = &mut self.file;
        let hits = ItemRange {
            start: fits(file.hit_times.len(), "hit times")?,
            len: fits(step.hits.len(), "hits in a step")?,
        };
        file.hit_times.extend(&step.hits);
        match &step.hit_stamina {
            Some(costs) if costs.len() != step.hits.len() || costs.is_empty() => {
                return Err(format!(
                    "a step has {} hit stamina costs for {} hits",
                    costs.len(),
                    step.hits.len()
                ));
            }
            Some(costs) => file.hit_stamina.extend(costs.iter().map(|&cost| Some(cost))),
            None => file.hit_stamina.extend(step.hits.iter().map(|_| None)),
        }
        let cancels = match &step.cancels {
            Some(cancels) if cancels.is_empty() => return Err("a step has empty cancels".into()),
            cancels => cancels.clone().unwrap_or_default(),
        };
        let rare = RareStepTiming {
            start: step.start,
            end: step.end,
            sweet_spot: step.sweet_spot.clone(),
        };
        Ok(StepTiming {
            rare: (rare != RareStepTiming::default()).then(|| Box::new(rare)),
            hits,
            right_hand_attack: step.right_hand_attack,
            left_hand_attack: step.left_hand_attack,
            quick_l2: step.quick_l2,
            l2: step.l2,
            block: step.block,
            recovery: Recovery::from_parts(step.roll, step.move_, step.jump, step.landing.clone())?,
            cancels,
            stamina: step.stamina,
            left_stamina: step.left_stamina,
        })
    }

    /// A hand's attacks: the hits' attack names in order, each timed if the timing has it. The
    /// timing must have the same attacks in the same order, maybe leaving some out.
    fn attacks(
        &mut self,
        hits: Option<&movesets_json::PooledAttacks>,
        timing: Option<&movesets_json::PooledAttacks>,
    ) -> Result<Vec<Attack>, String> {
        let (hits, timing) = match (hits, timing) {
            (Some(hits), _) if hits.is_empty() => return Err("a hand has an empty map of attacks".into()),
            (None, None) => return Ok(Vec::new()),
            (Some(hits), Some(timing)) => (hits, timing),
            (Some(_), None) => return Err("a hand's attacks aren't timed".into()),
            (None, Some(_)) => return Err("timing for a hand without attacks".into()),
        };
        let mut timing = timing.iter().peekable();
        let mut attacks = Vec::with_capacity(hits.len());
        for (name, &index) in hits {
            let timed = timing.next_if(|(timed, _)| *timed == name).map(|(_, &index)| index);
            attacks.push(Attack {
                hits: self.hit_list(index)?,
                timing: timed.map(|index| self.timing_list(index)).transpose()?,
                name: intern(&mut self.file.attack_names, name, "attack names")?,
            });
        }
        if let Some((name, _)) = timing.next() {
            return Err(format!("timing for {name}, which has no hits or is out of order"));
        }
        Ok(attacks)
    }

    fn left_hand_table(&mut self, rows: &IndexMap<String, movesets_json::LeftHandRow>) -> Result<u16, String> {
        let table = rows
            .iter()
            .map(|(judge, row)| {
                let id: u16 = judge
                    .parse()
                    .ok()
                    .filter(|id: &u16| id.to_string() == *judge)
                    .ok_or_else(|| format!("left hand row key {judge:?} isn't a judge ID 0 to 65535"))?;
                Ok(LeftHandRow {
                    judge: id,
                    stance_motion_value: row.stance_motion_value,
                    motion_value: row.motion_value,
                    stamina: row.stamina,
                    physical_type: row.physical_type,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let key = format!("{table:?}");
        if let Some(&index) = self.tables.get(&key) {
            return Ok(index);
        }
        self.file.left_hand_tables.push(table);
        let index = fits(self.file.left_hand_tables.len() - 1, "left hand row tables")?;
        self.tables.insert(key, index);
        Ok(index)
    }
}

/// A file hit as a [`MovesetHit`], its kind added to `kinds` if new
fn moveset_hit(hit: &movesets_json::MovesetHit, kinds: &mut Vec<String>) -> Result<MovesetHit, String> {
    let details = match &hit.details {
        Some(details) if *details == movesets_json::MovesetHitDetails::default() => {
            return Err("a hit has empty details".into());
        }
        details => details.clone().unwrap_or_default(),
    };
    let own_attack = HitOwnAttack {
        flat: details.flat,
        correct: details.correct,
    };
    // Written only as true, so that the file reads back the same
    let only_true = |flag: Option<bool>, name: &str| match flag {
        Some(false) => Err(format!("a hit has {name}: false (only true or left out)")),
        flag => Ok(flag.is_some()),
    };
    let no_two_hand_bonus = only_true(details.no_two_hand_bonus, "noTwoHandBonus")?;
    if only_true(details.left_hand, "leftHand")? != details.judge.is_some() {
        return Err("a hit has leftHand without judge or judge without leftHand".into());
    }
    let categories = match details.categories {
        Some(categories) if categories.is_empty() => return Err("a hit has empty categories".into()),
        categories => categories.unwrap_or_default(),
    };
    Ok(MovesetHit {
        motion_value: hit.motion_value.clone(),
        categories,
        own_attack: (own_attack != HitOwnAttack::default()).then(|| Box::new(own_attack)),
        stance_motion_value: hit.stance_motion_value,
        judge: details.judge,
        status_motion_value: hit.status_motion_value,
        physical_type: hit.physical_type,
        kind: details.kind.map(|kind| intern(kinds, &kind, "hit kinds")).transpose()?,
        buff_motion_value: details.buff_motion_value,
        no_two_hand_bonus,
    })
}

impl TryFrom<movesets_json::MovesetsFile> for MovesetsFile {
    type Error = String;

    fn try_from(json: movesets_json::MovesetsFile) -> Result<Self, String> {
        let mut reader = MovesetsReader {
            pool: &json.pool,
            file: MovesetsFile {
                weapons: IndexMap::with_capacity(json.weapons.len()),
                attack_names: Vec::new(),
                hit_kinds: Vec::new(),
                hit_lists: vec![0],
                hit_steps: vec![0],
                hits: Vec::new(),
                timing_lists: vec![0],
                steps: Vec::new(),
                hit_times: Vec::new(),
                hit_stamina: Vec::new(),
                left_hand_tables: Vec::new(),
            },
            hit_lists: HashMap::new(),
            timing_lists: HashMap::new(),
            tables: HashMap::new(),
        };
        for (name, weapon) in &json.weapons {
            let in_weapon = |e: String| format!("movesets.json {name}: {e}");
            if weapon.one_handed == Some(false) {
                return Err(in_weapon("oneHanded: false (only true or left out)".into()));
            }
            let has_hands = weapon.one_handed_attacks.is_some() || weapon.two_handed_attacks.is_some();
            if weapon.timing.is_some() != has_hands {
                return Err(in_weapon("timing is set if and only if attacks are".into()));
            }
            let timing = weapon.timing.clone().unwrap_or_default();
            let one_handed_attacks = reader
                .attacks(weapon.one_handed_attacks.as_ref(), timing.one_handed.as_ref())
                .map_err(in_weapon)?;
            let two_handed_attacks = reader
                .attacks(weapon.two_handed_attacks.as_ref(), timing.two_handed.as_ref())
                .map_err(in_weapon)?;
            let left_hand_rows = weapon
                .left_hand_rows
                .as_ref()
                .map(|rows| reader.left_hand_table(rows))
                .transpose()
                .map_err(in_weapon)?;
            reader.file.weapons.insert(
                name.clone(),
                PooledMoveset {
                    stance: weapon.stance,
                    affinity_stance: weapon.affinity_stance,
                    stamina_rate: weapon.stamina_rate,
                    one_handed_attacks,
                    two_handed_attacks,
                    left_hand_rows,
                    physical_type: weapon.physical_type,
                    one_handed: weapon.one_handed == Some(true),
                },
            );
        }
        // Built here, so only a reader bug could fail this; it's cheap (well under a millisecond)
        reader.file.check_indices().map_err(|e| format!("movesets.json: {e}"))?;
        Ok(reader.file)
    }
}

impl From<MovesetsFile> for movesets_json::MovesetsFile {
    /// The file's JSON, with each list in the pool once, in order of first use (each weapon's
    /// one handed hits, two handed hits, then their timing)
    fn from(file: MovesetsFile) -> Self {
        use movesets_json as json;
        let mut pool = Vec::new();
        let mut hit_pool: HashMap<u16, usize> = HashMap::new();
        let mut timing_pool: HashMap<u16, usize> = HashMap::new();
        let mut hits_index = |pool: &mut Vec<json::PoolEntry>, list: u16| {
            *hit_pool.entry(list).or_insert_with(|| {
                let steps = file.steps(list);
                pool.push(json::PoolEntry::Hits(
                    steps
                        .iter()
                        .map(|hits| hits.iter().map(|hit| json_hit(&file, hit)).collect())
                        .collect(),
                ));
                pool.len() - 1
            })
        };
        let mut timing_index = |pool: &mut Vec<json::PoolEntry>, list: u16| {
            *timing_pool.entry(list).or_insert_with(|| {
                let steps = file.timing(list);
                pool.push(json::PoolEntry::Timing(
                    steps.iter().map(|step| json_step(&file, step)).collect(),
                ));
                pool.len() - 1
            })
        };
        let mut weapons = IndexMap::with_capacity(file.weapons.len());
        for (name, moveset) in &file.weapons {
            let hands = [&moveset.one_handed_attacks, &moveset.two_handed_attacks];
            let [one_handed_attacks, two_handed_attacks] = hands.map(|attacks| {
                (!attacks.is_empty()).then(|| {
                    attacks
                        .iter()
                        .map(|attack| (file.attack_name(attack).to_string(), hits_index(&mut pool, attack.hits)))
                        .collect::<IndexMap<_, _>>()
                })
            });
            let [one_handed, two_handed] = hands.map(|attacks| {
                (!attacks.is_empty()).then(|| {
                    attacks
                        .iter()
                        .filter_map(|attack| {
                            let list = attack.timing?;
                            Some((file.attack_name(attack).to_string(), timing_index(&mut pool, list)))
                        })
                        .collect::<IndexMap<_, _>>()
                })
            });
            let timing =
                (one_handed.is_some() || two_handed.is_some()).then_some(json::PooledTiming { one_handed, two_handed });
            let left_hand_rows = file.left_hand_rows(moveset).map(|rows| {
                rows.iter()
                    .map(|row| {
                        (
                            row.judge.to_string(),
                            json::LeftHandRow {
                                motion_value: row.motion_value,
                                stance_motion_value: row.stance_motion_value,
                                stamina: row.stamina,
                                physical_type: row.physical_type,
                            },
                        )
                    })
                    .collect()
            });
            weapons.insert(
                name.clone(),
                json::PooledMoveset {
                    stance: moveset.stance,
                    affinity_stance: moveset.affinity_stance,
                    physical_type: moveset.physical_type,
                    one_handed: moveset.one_handed.then_some(true),
                    stamina_rate: moveset.stamina_rate,
                    one_handed_attacks,
                    two_handed_attacks,
                    timing,
                    left_hand_rows,
                },
            );
        }
        json::MovesetsFile { pool, weapons }
    }
}

fn json_hit(file: &MovesetsFile, hit: &MovesetHit) -> movesets_json::MovesetHit {
    let own_attack = hit.own_attack.as_deref().cloned().unwrap_or_default();
    let details = movesets_json::MovesetHitDetails {
        flat: own_attack.flat,
        kind: file.hit_kind(hit).map(str::to_string),
        no_two_hand_bonus: hit.no_two_hand_bonus.then_some(true),
        correct: own_attack.correct,
        categories: (!hit.categories.is_empty()).then(|| hit.categories.clone()),
        buff_motion_value: hit.buff_motion_value,
        left_hand: hit.left_hand().then_some(true),
        judge: hit.judge,
    };
    Hit {
        motion_value: hit.motion_value.clone(),
        status_motion_value: hit.status_motion_value,
        stance_motion_value: hit.stance_motion_value,
        physical_type: hit.physical_type,
        details: (details != movesets_json::MovesetHitDetails::default()).then_some(details),
    }
}

fn json_step(file: &MovesetsFile, step: &StepTiming) -> movesets_json::StepTiming {
    let rare = step.rare.as_deref().cloned().unwrap_or_default();
    let (roll, move_, jump, landing) = step.recovery.parts();
    movesets_json::StepTiming {
        start: rare.start,
        hits: file.hit_times(step).to_vec(),
        stamina: step.stamina,
        left_stamina: step.left_stamina,
        hit_stamina: file.hit_stamina(step),
        sweet_spot: rare.sweet_spot,
        cancels: (!step.cancels.is_empty()).then(|| step.cancels.clone()),
        end: rare.end,
        right_hand_attack: step.right_hand_attack,
        left_hand_attack: step.left_hand_attack,
        quick_l2: step.quick_l2,
        l2: step.l2,
        roll,
        block: step.block,
        move_,
        jump,
        landing: landing.cloned(),
    }
}

// ---------------------------------------------------------------------------------------------
// buffs.json (← src/app/useBuffs.ts)

#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize,
)]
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

#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize,
)]
#[serde(rename_all = "camelCase")]
pub enum ArmorSlot {
    Head,
    Body,
    Arms,
    Legs,
}

/// Consumables', spells', skills' and spirit ashes' in-game stacking groups
#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize,
)]
#[serde(rename_all = "camelCase")]
pub enum BuffType {
    Weapon,
    Body,
    Aura,
    Unique,
}

/// The HP percentages an effect applies at: at least min, below max
#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize,
)]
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

#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize,
)]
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
//
// Shaped for archiving like movesets.json: each distinct hit list, follow-up list and part timing is
// once in a flat array, and skills refer to them by range or index; their timing's lists are ranges
// of flat arrays too, and hit kinds and timing labels are once in tables. Serialized, it's the file's
// JSON again.

/// An Ash of War: what it can go on and the affinities it allows
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct AshOfWar {
    pub name: String,
    pub mounts: Vec<u8>,
    pub affinities: Vec<i8>,
}

/// A weapon's skill (TS `Ashes["weapons"][string]`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
pub struct AshWeapon {
    pub skill: String,
    /// What its skills' stamina costs are multiplied by, if not 1
    #[rkyv(with = crate::archive::OptTenThousandths)]
    pub stamina_rate: Option<f64>,
    /// Its Critical, which critical skill hits are multiplied by, if not 1
    #[rkyv(with = crate::archive::OptTenThousandths)]
    pub critical_rate: Option<f64>,
    /// Which of a skill's animations it uses (see [`SkillHits::timing`]; 0 is the default)
    pub skill_range: u16,
    /// Its physical damage types, as indices into ALL_PHYSICAL_TYPES: the ones skill hits of physical
    /// type 4 and 5 have
    pub types: [u8; 2],
    pub can_change: bool,
}

/// A skill hit (TS `AshHit`: [motion value, status motion value, stance motion value, physical
/// type, details?]) with its details' common fields in place and the rest in a box. The file writes
/// details for a hit with any of them set.
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
pub struct AshHit {
    // Archived layout (see examples/ash_layout.rs): 4-byte aligned fields first, then 2 and 1
    #[rkyv(with = crate::archive::MotionValueFixed)]
    pub motion_value: MotionValue,
    /// The fields few hits have, if the hit has any
    #[rkyv(with = rkyv::with::Niche)]
    pub rare: Option<Box<RareAshHit>>,
    #[rkyv(with = crate::archive::Whole16)]
    pub stance_motion_value: f64,
    #[rkyv(with = crate::archive::Whole16)]
    pub status_motion_value: f64,
    /// Flat stance damage
    #[rkyv(with = crate::archive::OptTenths)]
    pub stance: Option<f64>,
    /// An index into ALL_PHYSICAL_TYPES (4 and 5 are the weapon's own first and second,
    /// [`AshWeapon::types`])
    pub physical_type: u8,
    /// What kind of hit this is, e.g. "Projectile": an index into [`Ashes::hit_kinds`]
    #[rkyv(with = crate::archive::OptId8)]
    pub kind: Option<u8>,
    /// Attack subcategories, which some buffs only apply to: an index into [`Ashes::categories`]
    /// (the empty list is an entry like any other)
    pub categories: u8,
    /// How much of a weapon buff's flat attack the hit gets, in percent, if not 100
    #[rkyv(with = crate::archive::OptWhole8)]
    pub buff_motion_value: Option<f64>,
    /// True if this hit doesn't get two handing's Strength bonus
    pub no_two_hand_bonus: bool,
}

/// The skill hit fields that at most a third of the hits have
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq)]
pub struct RareAshHit {
    /// Flat attack by damage type (empty if none)
    #[rkyv(with = rkyv::with::Map<crate::archive::Whole16>)]
    pub flat: Vec<f64>,
    /// The skill's own weapon buff's flat attack by damage type (empty if none)
    #[rkyv(with = rkyv::with::Map<crate::archive::Whole8>)]
    pub buff: Vec<f64>,
    /// Which stats scale this hit's flat attack, if not the weapon's own (each distinct table once)
    #[rkyv(with = rkyv::with::MapNiche<crate::archive::Shared<crate::archive::CorrectAsBits>, crate::archive::NullRc>)]
    pub correct: Option<Arc<AttackElementCorrect>>,
    #[rkyv(with = rkyv::with::MapNiche<rkyv::with::AsBox>)]
    pub scaled_status: Option<ByType<f64>>,
    /// The fields at most 50 hits have, if the hit has any
    #[rkyv(with = rkyv::with::Niche)]
    pub rarer: Option<Box<RarerAshHit>>,
}

/// The skill hit fields that at most 50 hits have
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq)]
pub struct RarerAshHit {
    /// Its overwritten scaling's Influence*CorrectRate
    #[rkyv(with = rkyv::with::MapNiche<rkyv::with::AsBox>)]
    pub influence: Option<ByType<ByAttribute<f64>>>,
    #[rkyv(with = rkyv::with::MapNiche<rkyv::with::AsBox>)]
    pub status: Option<ByType<f64>>,
    #[rkyv(with = rkyv::with::MapNiche<rkyv::with::AsBox>)]
    pub hp_damage: Option<HpDamage>,
    /// Damage multipliers by damage type (empty if none)
    pub damage_rates: Vec<f64>,
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub tick_interval: Option<f64>,
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub tick_duration: Option<f64>,
    #[rkyv(with = rkyv::with::NicheInto<rkyv::niche::niching::NaN>)]
    pub tick_delay: Option<f64>,
    pub tick: bool,
    /// True for flat attack not added to the weapon's base attack, assumed not to scale
    pub fixed: bool,
    pub critical: bool,
    pub uncounted: bool,
    pub not_counted: bool,
    /// True for a not counted hit that hits instead of the counted ones (e.g. Golden Slam's shockwave)
    pub instead: bool,
}

static NO_RARE_HIT: RareAshHit = RareAshHit {
    flat: Vec::new(),
    buff: Vec::new(),
    correct: None,
    scaled_status: None,
    rarer: None,
};

static NO_RARER_HIT: RarerAshHit = RarerAshHit {
    influence: None,
    status: None,
    hp_damage: None,
    damage_rates: Vec::new(),
    tick_interval: None,
    tick_duration: None,
    tick_delay: None,
    tick: false,
    fixed: false,
    critical: false,
    uncounted: false,
    not_counted: false,
    instead: false,
};

impl AshHit {
    /// Its rare fields (all unset if it has none)
    pub fn rare(&self) -> &RareAshHit {
        self.rare.as_deref().unwrap_or(&NO_RARE_HIT)
    }
}

impl RareAshHit {
    /// Its rarer fields (all unset if it has none)
    pub fn rarer(&self) -> &RarerAshHit {
        self.rarer.as_deref().unwrap_or(&NO_RARER_HIT)
    }
}

/// One handed or two handed
#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize,
)]
pub enum Hands {
    #[serde(rename = "1h")]
    One,
    #[serde(rename = "2h")]
    Two,
}

/// A button a skill's step is done with
#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize,
)]
pub enum SkillButton {
    R1,
    R2,
}

/// A skill's follow-up
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Eq, Hash)]
pub struct FollowUp {
    pub label: String,
    #[rkyv(with = rkyv::with::MapNiche<rkyv::with::AsBox>)]
    pub note: Option<String>,
    /// Its hits in [`Ashes::hits`]
    pub hits: ItemRange,
    pub hands: Option<Hands>,
    /// The button a chain's step is done with, if not its label's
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

/// A skill part's timing, in seconds from when its animation starts (TS `SkillPartTiming`), its
/// lists as ranges of the file's flat arrays
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq)]
pub struct SkillPartTiming {
    // Archived layout (see examples/ash_layout.rs): 36 bytes, no padding but ItemRange's own
    /// The fields few parts have, if the part has any
    #[rkyv(with = rkyv::with::Niche)]
    pub rare: Option<Box<RareSkillPartTiming>>,
    /// Its hits' times, in [`Ashes::part_times`] (may be before the animation starts)
    pub hits: ItemRange,
    /// Each hit's own time where `hits` isn't one for each (null if not known), in
    /// [`Ashes::part_hit_times`] (empty if none)
    pub hit_times: ItemRange,
    /// Which hits' times are approximate (by index), in [`Ashes::part_approximate`] (empty if none)
    pub approximate: ItemRange,
    /// Stamina costs, in [`Ashes::part_stamina`] (empty if none)
    pub stamina: ItemRange,
    /// For an uncharged version, when it starts (once it's released)
    #[rkyv(with = crate::archive::OptMillis)]
    pub start: Option<f64>,
    #[rkyv(with = crate::archive::OptMillis)]
    pub l2: Option<f64>,
    #[rkyv(with = crate::archive::OptMillis)]
    pub r1: Option<f64>,
    #[rkyv(with = crate::archive::OptMillis)]
    pub r2: Option<f64>,
    #[rkyv(with = crate::archive::OptMillis)]
    pub right_hand_attack: Option<f64>,
    #[rkyv(with = crate::archive::OptMillis)]
    pub roll: Option<f64>,
    #[rkyv(with = crate::archive::OptMillis)]
    pub block: Option<f64>,
    #[rkyv(with = crate::archive::OptMillis)]
    pub move_: Option<f64>,
}

/// The part timing fields that at most 17 parts have
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq)]
pub struct RareSkillPartTiming {
    /// Rolls before `roll`, in [`Ashes::part_times`] (empty if none)
    pub early_rolls: ItemRange,
    /// A loop's hits before its first pass, in [`Ashes::part_times`] (empty if none)
    pub opening_hits: ItemRange,
    /// The opening's stamina costs, in [`Ashes::part_stamina`] (empty if none)
    pub opening_stamina: ItemRange,
    #[rkyv(with = crate::archive::OptMillis)]
    pub no_stack: Option<f64>,
    #[rkyv(with = crate::archive::OptMillis)]
    pub loop_: Option<f64>,
    #[rkyv(with = crate::archive::OptMillis)]
    pub opening: Option<f64>,
    #[rkyv(with = crate::archive::OptMillis)]
    pub hold_wait: Option<f64>,
    /// The index of a loop's first hit after its opening
    #[rkyv(with = crate::archive::OptWhole8)]
    pub loop_from: Option<f64>,
    pub early_roll_stays_open: bool,
}

impl SkillPartTiming {
    pub fn rare(&self) -> &RareSkillPartTiming {
        static NONE: RareSkillPartTiming = RareSkillPartTiming {
            early_rolls: ItemRange { start: 0, len: 0 },
            opening_hits: ItemRange { start: 0, len: 0 },
            opening_stamina: ItemRange { start: 0, len: 0 },
            no_stack: None,
            loop_: None,
            opening: None,
            hold_wait: None,
            loop_from: None,
            early_roll_stays_open: false,
        };
        self.rare.as_deref().unwrap_or(&NONE)
    }
}

/// One of a skill version's part timings
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct TimedPart {
    /// The animation range it's for ([`AshWeapon::skill_range`]; 0 is the default)
    pub range: u16,
    /// An index into [`Ashes::part_timings`]
    pub timing: u16,
    /// The part's label (the main attack's is ""), maybe for one grip ("R2|1h"): an index into
    /// [`Ashes::part_labels`]
    pub label: u8,
}

/// One version of a skill's hits (TS `SkillHits`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
pub struct SkillHits {
    /// The fields few versions have, if the version has any
    #[rkyv(with = rkyv::with::Niche)]
    pub rare: Option<Box<RareSkillHits>>,
    /// Each part's timing by animation range and part label, in the file's order (empty if none)
    pub timing: Vec<TimedPart>,
    /// Its main attack's hits in [`Ashes::hits`] (empty for skills that only do damage with
    /// follow-ups, e.g. stances like Unsheathe)
    pub main: ItemRange,
    /// In [`Ashes::follow_ups`]
    pub follow_ups: ItemRange,
    pub weapon_buff: bool,
}

/// The skill version fields that at most 16 versions have
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq)]
pub struct RareSkillHits {
    /// A bow's skill's main attack with ammunition that fires it differently, by its name: hits in
    /// [`Ashes::hits`] (empty if none)
    pub ammo: IndexMap<String, ItemRange>,
    #[rkyv(with = rkyv::with::MapNiche<rkyv::with::AsBox>)]
    pub upkeep: Option<SkillUpkeep>,
    /// By attack and hands ("R2|1h"): each step's extra hits (empty if none)
    pub extra_hits: IndexMap<String, Vec<Vec<ExtraHit>>>,
    #[rkyv(with = rkyv::with::MapNiche<rkyv::with::AsBox>)]
    pub note: Option<String>,
}

impl SkillHits {
    pub fn rare(&self) -> &RareSkillHits {
        static NONE: std::sync::OnceLock<RareSkillHits> = std::sync::OnceLock::new();
        self.rare
            .as_deref()
            .unwrap_or_else(|| NONE.get_or_init(RareSkillHits::default))
    }
}

/// A skill's versions (TS `Ashes["skills"][string]`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
pub struct Skill {
    #[rkyv(with = rkyv::with::MapNiche<rkyv::with::AsBox>)]
    pub generic: Option<SkillHits>,
    /// By weapon class (empty if none)
    pub classes: IndexMap<String, SkillHits>,
    /// By weapon name (empty if none)
    pub unique: IndexMap<String, SkillHits>,
    #[rkyv(with = rkyv::with::MapNiche<rkyv::with::AsBox>)]
    pub note: Option<String>,
    #[rkyv(with = rkyv::with::MapNiche<rkyv::with::AsBox>)]
    pub label: Option<String>,
    pub weapon_buff: bool,
}

/// data/game/ashes.json: Ashes of War and skills (TS `Ashes`), with the skills' hit lists, follow-up
/// lists and part timings in flat arrays
#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize,
)]
#[serde(try_from = "ashes_json::Ashes", into = "ashes_json::Ashes")]
pub struct Ashes {
    pub ashes: Vec<AshOfWar>,
    /// By weapon name
    pub weapons: IndexMap<String, AshWeapon>,
    /// By skill name
    pub skills: IndexMap<String, Skill>,
    /// The hits' kinds, which [`AshHit::kind`] indexes
    pub hit_kinds: Vec<String>,
    /// The part timings' labels, which [`TimedPart::label`] indexes
    pub part_labels: Vec<String>,
    /// Each distinct list of attack subcategories once (the empty list too), which
    /// [`AshHit::categories`] indexes
    pub categories: Vec<Vec<u16>>,
    /// Each distinct hit list once
    pub hits: Vec<AshHit>,
    /// Each distinct follow-up list once
    pub follow_ups: Vec<FollowUp>,
    /// Each distinct part timing once
    pub part_timings: Vec<SkillPartTiming>,
    /// The part timings' hit, early roll and opening hit times
    #[rkyv(with = rkyv::with::Map<crate::archive::SignedMillis>)]
    pub part_times: Vec<f64>,
    /// The part timings' own hit times (None if not known)
    #[rkyv(with = rkyv::with::Map<crate::archive::OptSignedMillis>)]
    pub part_hit_times: Vec<Option<f64>>,
    /// The part timings' approximate hit indices
    pub part_approximate: Vec<u8>,
    /// The part timings' stamina costs
    #[rkyv(with = rkyv::with::Map<crate::archive::Whole8>)]
    pub part_stamina: Vec<f64>,
}

impl Ashes {
    /// Reads ashes.rkyv, refusing bytes that aren't an archived file and a file with an index or
    /// range out of its table
    pub fn from_archive(bytes: &[u8]) -> Result<Self, String> {
        let file = rkyv::from_bytes::<Self, rkyv::rancor::Error>(bytes).map_err(|e| format!("ashes.rkyv: {e}"))?;
        file.check_indices().map_err(|e| format!("ashes.rkyv: {e}"))?;
        Ok(file)
    }

    /// Every index and range in the file is in its table
    pub fn check_indices(&self) -> Result<(), BadIndex> {
        for hit in &self.hits {
            if let Some(kind) = hit.kind {
                check_index("AshHit::kind (hit_kinds)", kind as usize, self.hit_kinds.len())?;
            }
            check_index(
                "AshHit::categories (categories)",
                hit.categories as usize,
                self.categories.len(),
            )?;
        }
        for follow_up in &self.follow_ups {
            check_range("FollowUp::hits (hits)", follow_up.hits, self.hits.len())?;
        }
        for timing in &self.part_timings {
            check_range("SkillPartTiming::hits (part_times)", timing.hits, self.part_times.len())?;
            check_range(
                "SkillPartTiming::hit_times (part_hit_times)",
                timing.hit_times,
                self.part_hit_times.len(),
            )?;
            check_range(
                "SkillPartTiming::approximate (part_approximate)",
                timing.approximate,
                self.part_approximate.len(),
            )?;
            check_range(
                "SkillPartTiming::stamina (part_stamina)",
                timing.stamina,
                self.part_stamina.len(),
            )?;
            let rare = timing.rare();
            check_range(
                "RareSkillPartTiming::early_rolls (part_times)",
                rare.early_rolls,
                self.part_times.len(),
            )?;
            check_range(
                "RareSkillPartTiming::opening_hits (part_times)",
                rare.opening_hits,
                self.part_times.len(),
            )?;
            check_range(
                "RareSkillPartTiming::opening_stamina (part_stamina)",
                rare.opening_stamina,
                self.part_stamina.len(),
            )?;
        }
        for skill in self.skills.values() {
            for version in skill
                .generic
                .iter()
                .chain(skill.classes.values())
                .chain(skill.unique.values())
            {
                check_range("SkillHits::main (hits)", version.main, self.hits.len())?;
                check_range(
                    "SkillHits::follow_ups (follow_ups)",
                    version.follow_ups,
                    self.follow_ups.len(),
                )?;
                for &range in version.rare().ammo.values() {
                    check_range("RareSkillHits::ammo (hits)", range, self.hits.len())?;
                }
                for part in &version.timing {
                    check_index(
                        "TimedPart::timing (part_timings)",
                        part.timing as usize,
                        self.part_timings.len(),
                    )?;
                    check_index(
                        "TimedPart::label (part_labels)",
                        part.label as usize,
                        self.part_labels.len(),
                    )?;
                }
            }
        }
        Ok(())
    }

    /// A list of hits
    pub fn hits(&self, range: ItemRange) -> &[AshHit] {
        &self.hits[range.range()]
    }

    /// A list of follow-ups
    pub fn follow_ups(&self, range: ItemRange) -> &[FollowUp] {
        &self.follow_ups[range.range()]
    }

    /// The hit's kind, e.g. "Projectile", if it isn't the weapon itself
    pub fn hit_kind(&self, hit: &AshHit) -> Option<&str> {
        hit.kind.map(|kind| self.hit_kinds[kind as usize].as_str())
    }

    /// The hit's attack subcategories (empty if none)
    pub fn categories(&self, hit: &AshHit) -> &[u16] {
        &self.categories[hit.categories as usize]
    }

    /// The part's label (the main attack's is "")
    pub fn part_label(&self, part: &TimedPart) -> &str {
        &self.part_labels[part.label as usize]
    }

    /// The part timing for this animation range and label, if the version has one
    pub fn part_timing(&self, version: &SkillHits, range: u16, label: &str) -> Option<&SkillPartTiming> {
        version
            .timing
            .iter()
            .find(|part| part.range == range && self.part_label(part) == label)
            .map(|part| &self.part_timings[part.timing as usize])
    }

    /// Times in [`Ashes::part_times`]
    pub fn times(&self, range: ItemRange) -> &[f64] {
        &self.part_times[range.range()]
    }

    /// The part's own hit times, if it has them
    pub fn hit_times(&self, timing: &SkillPartTiming) -> Option<&[Option<f64>]> {
        Some(&self.part_hit_times[timing.hit_times.range()]).filter(|times| !times.is_empty())
    }

    /// The indices of the part's hits whose times are approximate
    pub fn approximate(&self, timing: &SkillPartTiming) -> &[u8] {
        &self.part_approximate[timing.approximate.range()]
    }

    /// Stamina costs in [`Ashes::part_stamina`], if there are any
    pub fn stamina(&self, range: ItemRange) -> Option<&[f64]> {
        Some(&self.part_stamina[range.range()]).filter(|costs| !costs.is_empty())
    }
}

/// ashes.json as written: what [`Ashes`] reads from and writes back
mod ashes_json {
    use super::{js, AshOfWar, AttackElementCorrect, ByAttribute, ByType, Deserialize, ExtraHit, Hands, Hit};
    use super::{HpDamage, IndexMap, Serialize, SkillButton, SkillUpkeep};

    #[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct AshWeapon {
        pub skill: String,
        pub can_change: bool,
        pub types: [u8; 2],
        pub skill_range: u16,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub stamina_rate: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub critical_rate: Option<f64>,
    }

    /// A skill hit's details (TS `AshHit`'s fifth element)
    #[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct AshHitDetails {
        #[serde(skip_serializing_if = "Option::is_none")]
        pub flat: Option<Vec<f64>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub fixed: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub correct: Option<AttackElementCorrect>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub influence: Option<ByType<ByAttribute<f64>>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub no_two_hand_bonus: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub kind: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub tick: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub tick_interval: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub tick_duration: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub tick_delay: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub stance: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub buff: Option<Vec<f64>>,
        #[serde(skip_serializing_if = "Option::is_none")]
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
        pub instead: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub categories: Option<Vec<u16>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub status: Option<ByType<f64>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub scaled_status: Option<ByType<f64>>,
    }

    pub type AshHit = Hit<AshHitDetails>;

    #[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
    pub struct FollowUp {
        pub label: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub hands: Option<Hands>,
        pub hits: Vec<AshHit>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub note: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub button: Option<SkillButton>,
    }

    #[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct SkillPartTiming {
        #[serde(skip_serializing_if = "Option::is_none")]
        pub start: Option<f64>,
        pub hits: Vec<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub hit_times: Option<Vec<Option<f64>>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub approximate: Option<Vec<u8>>,
        #[serde(rename = "L2", skip_serializing_if = "Option::is_none")]
        pub l2: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub no_stack: Option<f64>,
        #[serde(rename = "R1", skip_serializing_if = "Option::is_none")]
        pub r1: Option<f64>,
        #[serde(rename = "R2", skip_serializing_if = "Option::is_none")]
        pub r2: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub right_hand_attack: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub roll: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub early_rolls: Option<Vec<f64>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub early_roll_stays_open: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub block: Option<f64>,
        #[serde(rename = "move", skip_serializing_if = "Option::is_none")]
        pub move_: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub stamina: Option<Vec<f64>>,
        #[serde(rename = "loop", skip_serializing_if = "Option::is_none")]
        pub loop_: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub opening: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub opening_hits: Option<Vec<f64>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub loop_from: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub opening_stamina: Option<Vec<f64>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub hold_wait: Option<f64>,
    }

    /// Part timings by animation range ("0" is the default) and part label
    pub type Timing = IndexMap<String, IndexMap<String, SkillPartTiming>>;

    #[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct SkillHits {
        pub main: Vec<AshHit>,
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
        #[serde(
            default,
            deserialize_with = "js::opt_js_object",
            skip_serializing_if = "Option::is_none"
        )]
        pub extra_hits: Option<IndexMap<String, Vec<Vec<ExtraHit>>>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub note: Option<String>,
        #[serde(
            default,
            deserialize_with = "js::opt_js_object_of_objects",
            skip_serializing_if = "Option::is_none"
        )]
        pub timing: Option<Timing>,
    }

    #[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Skill {
        #[serde(skip_serializing_if = "Option::is_none")]
        pub generic: Option<SkillHits>,
        #[serde(
            default,
            deserialize_with = "js::opt_js_object",
            skip_serializing_if = "Option::is_none"
        )]
        pub classes: Option<IndexMap<String, SkillHits>>,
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

    #[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
    pub struct Ashes {
        pub ashes: Vec<AshOfWar>,
        #[serde(deserialize_with = "js::js_object")]
        pub weapons: IndexMap<String, AshWeapon>,
        #[serde(deserialize_with = "js::js_object")]
        pub skills: IndexMap<String, Skill>,
    }
}

/// Reads ashes.json's skills into an [`Ashes`]' flat arrays, each distinct list once
#[derive(Default)]
struct AshesReader<'a> {
    file: Ashes,
    /// Each distinct hit list, follow-up list and part timing read → where it is
    hit_lists: Seen<'a, [ashes_json::AshHit], ItemRange>,
    follow_up_lists: HashMap<Vec<FollowUp>, ItemRange>,
    part_timings: Seen<'a, ashes_json::SkillPartTiming, u16>,
    /// A distinct attack element correct table (as Debug text), shared
    corrects: HashMap<String, Arc<AttackElementCorrect>>,
}

/// Values read before, found by their JSON's hash (which tells apart what reads differently, e.g.
/// -0.0 and 0.0) and compared in full, each with where it went
struct Seen<'a, T: ?Sized, V> {
    by_hash: HashMap<u64, Vec<(&'a T, V)>>,
    /// The JSON being hashed (kept to reuse its allocation)
    json: Vec<u8>,
}

impl<T: ?Sized, V> Default for Seen<'_, T, V> {
    fn default() -> Self {
        Seen {
            by_hash: HashMap::new(),
            json: Vec::new(),
        }
    }
}

impl<'a, T: PartialEq + Serialize + ?Sized, V: Copy> Seen<'a, T, V> {
    /// The value's hash, and where it went if it was read before
    fn find(&mut self, value: &T) -> (u64, Option<V>) {
        use std::hash::{BuildHasher, BuildHasherDefault, DefaultHasher};
        self.json.clear();
        serde_json::to_writer(&mut self.json, value).expect("serializable");
        let hash = BuildHasherDefault::<DefaultHasher>::default().hash_one(&self.json);
        let found = self
            .by_hash
            .get(&hash)
            .and_then(|seen| seen.iter().find(|(seen, _)| *seen == value))
            .map(|&(_, at)| at);
        (hash, found)
    }

    fn insert(&mut self, hash: u64, value: &'a T, at: V) {
        self.by_hash.entry(hash).or_default().push((value, at));
    }
}

/// `items` added to `array`, as their range (the default range if there are none)
fn push_range<T: Clone>(array: &mut Vec<T>, items: &[T], what: &str) -> Result<ItemRange, String> {
    if items.is_empty() {
        return Ok(ItemRange::default());
    }
    let range = ItemRange {
        start: fits(array.len(), what)?,
        len: fits(items.len(), &format!("{what} in a list"))?,
    };
    array.extend_from_slice(items);
    Ok(range)
}

/// A list that's left out rather than written empty: its items (empty if left out)
fn not_empty<'a, T>(list: &'a Option<Vec<T>>, what: &str) -> Result<&'a [T], String> {
    match list {
        Some(list) if list.is_empty() => Err(format!("empty {what} (only left out)")),
        list => Ok(list.as_deref().unwrap_or_default()),
    }
}

/// A map that's left out rather than written empty: its entries (none if left out)
fn map_not_empty<'a, V>(
    map: &'a Option<IndexMap<String, V>>,
    what: &str,
) -> Result<impl Iterator<Item = (&'a String, &'a V)>, String> {
    match map {
        Some(map) if map.is_empty() => Err(format!("empty {what} (only left out)")),
        map => Ok(map.iter().flatten()),
    }
}

/// A flag written only as true, so that the file reads back the same
fn only_true(flag: Option<bool>, name: &str) -> Result<bool, String> {
    match flag {
        Some(false) => Err(format!("{name}: false (only true or left out)")),
        flag => Ok(flag.is_some()),
    }
}

impl<'a> AshesReader<'a> {
    fn hit_list(&mut self, hits: &'a [ashes_json::AshHit]) -> Result<ItemRange, String> {
        let (hash, found) = self.hit_lists.find(hits);
        if let Some(range) = found {
            return Ok(range);
        }
        let read = hits
            .iter()
            .map(|hit| self.hit(hit))
            .collect::<Result<Vec<_>, String>>()?;
        let range = push_range(&mut self.file.hits, &read, "hits")?;
        self.hit_lists.insert(hash, hits, range);
        Ok(range)
    }

    fn hit(&mut self, hit: &ashes_json::AshHit) -> Result<AshHit, String> {
        let details = match &hit.details {
            Some(details) if *details == ashes_json::AshHitDetails::default() => {
                return Err("a hit has empty details".into());
            }
            details => details.clone().unwrap_or_default(),
        };
        let in_hit = |e: String| format!("a hit has {e}");
        let rarer = RarerAshHit {
            influence: details.influence,
            status: details.status,
            hp_damage: details.hp_damage,
            damage_rates: not_empty(&details.damage_rates, "damageRates")
                .map_err(in_hit)?
                .to_vec(),
            tick_interval: details.tick_interval,
            tick_duration: details.tick_duration,
            tick_delay: details.tick_delay,
            tick: only_true(details.tick, "tick").map_err(in_hit)?,
            fixed: only_true(details.fixed, "fixed").map_err(in_hit)?,
            critical: only_true(details.critical, "critical").map_err(in_hit)?,
            uncounted: only_true(details.uncounted, "uncounted").map_err(in_hit)?,
            not_counted: only_true(details.not_counted, "notCounted").map_err(in_hit)?,
            instead: only_true(details.instead, "instead").map_err(in_hit)?,
        };
        let correct = details.correct.map(|correct| {
            self.corrects
                .entry(format!("{correct:?}"))
                .or_insert_with(|| Arc::new(correct))
                .clone()
        });
        let rare = RareAshHit {
            flat: not_empty(&details.flat, "flat").map_err(in_hit)?.to_vec(),
            buff: not_empty(&details.buff, "buff").map_err(in_hit)?.to_vec(),
            correct,
            scaled_status: details.scaled_status,
            rarer: (rarer != RarerAshHit::default()).then(|| Box::new(rarer)),
        };
        Ok(AshHit {
            motion_value: hit.motion_value.clone(),
            rare: (rare != RareAshHit::default()).then(|| Box::new(rare)),
            stance_motion_value: hit.stance_motion_value,
            status_motion_value: hit.status_motion_value,
            stance: details.stance,
            physical_type: hit.physical_type,
            kind: details
                .kind
                .map(|kind| intern(&mut self.file.hit_kinds, &kind, "hit kinds"))
                .transpose()?,
            categories: {
                let list = not_empty(&details.categories, "categories").map_err(in_hit)?;
                match self.file.categories.iter().position(|own| own == list) {
                    Some(index) => fits(index, "category lists")?,
                    None => {
                        self.file.categories.push(list.to_vec());
                        fits(self.file.categories.len() - 1, "category lists")?
                    }
                }
            },
            buff_motion_value: details.buff_motion_value,
            no_two_hand_bonus: only_true(details.no_two_hand_bonus, "noTwoHandBonus").map_err(in_hit)?,
        })
    }

    fn follow_up_list(&mut self, follow_ups: &'a [ashes_json::FollowUp]) -> Result<ItemRange, String> {
        let follow_ups = follow_ups
            .iter()
            .map(|follow_up| {
                Ok(FollowUp {
                    label: follow_up.label.clone(),
                    note: follow_up.note.clone(),
                    hits: self.hit_list(&follow_up.hits)?,
                    hands: follow_up.hands,
                    button: follow_up.button,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        if let Some(&range) = self.follow_up_lists.get(&follow_ups) {
            return Ok(range);
        }
        let range = push_range(&mut self.file.follow_ups, &follow_ups, "follow-ups")?;
        self.follow_up_lists.insert(follow_ups, range);
        Ok(range)
    }

    fn part_timing(&mut self, timing: &'a ashes_json::SkillPartTiming) -> Result<u16, String> {
        let (hash, found) = self.part_timings.find(timing);
        if let Some(index) = found {
            return Ok(index);
        }
        let in_part = |e: String| format!("a part's timing has {e}");
        let file = &mut self.file;
        let hits = push_range(&mut file.part_times, &timing.hits, "part times")?;
        let hit_times = not_empty(&timing.hit_times, "hitTimes").map_err(in_part)?;
        let hit_times = push_range(&mut file.part_hit_times, hit_times, "part hit times")?;
        let approximate = not_empty(&timing.approximate, "approximate").map_err(in_part)?;
        let approximate = push_range(&mut file.part_approximate, approximate, "approximate hits")?;
        let stamina = not_empty(&timing.stamina, "stamina").map_err(in_part)?;
        let stamina = push_range(&mut file.part_stamina, stamina, "stamina costs")?;
        let early_rolls = not_empty(&timing.early_rolls, "earlyRolls").map_err(in_part)?;
        let opening_hits = not_empty(&timing.opening_hits, "openingHits").map_err(in_part)?;
        let opening_stamina = not_empty(&timing.opening_stamina, "openingStamina").map_err(in_part)?;
        let rare = RareSkillPartTiming {
            early_rolls: push_range(&mut file.part_times, early_rolls, "part times")?,
            opening_hits: push_range(&mut file.part_times, opening_hits, "part times")?,
            opening_stamina: push_range(&mut file.part_stamina, opening_stamina, "stamina costs")?,
            no_stack: timing.no_stack,
            loop_: timing.loop_,
            opening: timing.opening,
            hold_wait: timing.hold_wait,
            loop_from: timing.loop_from,
            early_roll_stays_open: only_true(timing.early_roll_stays_open, "earlyRollStaysOpen").map_err(in_part)?,
        };
        file.part_timings.push(SkillPartTiming {
            rare: (rare != RareSkillPartTiming::default()).then(|| Box::new(rare)),
            hits,
            hit_times,
            approximate,
            stamina,
            start: timing.start,
            l2: timing.l2,
            r1: timing.r1,
            r2: timing.r2,
            right_hand_attack: timing.right_hand_attack,
            roll: timing.roll,
            block: timing.block,
            move_: timing.move_,
        });
        let index = fits(file.part_timings.len() - 1, "part timings")?;
        self.part_timings.insert(hash, timing, index);
        Ok(index)
    }

    fn skill_hits(&mut self, hits: &'a ashes_json::SkillHits) -> Result<SkillHits, String> {
        let main = self.hit_list(&hits.main)?;
        let follow_ups = self.follow_up_list(&hits.follow_ups)?;
        let mut ammo = IndexMap::new();
        for (name, list) in map_not_empty(&hits.ammo, "ammo")? {
            ammo.insert(name.clone(), self.hit_list(list)?);
        }
        let mut timing = Vec::new();
        for (range_key, parts) in map_not_empty(&hits.timing, "timing")? {
            let range: u16 = range_key
                .parse()
                .ok()
                .filter(|range: &u16| range.to_string() == *range_key)
                .ok_or_else(|| format!("timing key {range_key:?} isn't an animation range 0 to 65535"))?;
            if parts.is_empty() {
                return Err(format!("empty timing for animation range {range_key} (only left out)"));
            }
            for (label, part) in parts {
                timing.push(TimedPart {
                    range,
                    timing: self.part_timing(part)?,
                    label: intern(&mut self.file.part_labels, label, "part labels")?,
                });
            }
        }
        let rare = RareSkillHits {
            ammo,
            upkeep: hits.upkeep.clone(),
            extra_hits: map_not_empty(&hits.extra_hits, "extraHits")?
                .map(|(key, steps)| (key.clone(), steps.clone()))
                .collect(),
            note: hits.note.clone(),
        };
        Ok(SkillHits {
            rare: (rare != RareSkillHits::default()).then(|| Box::new(rare)),
            timing,
            main,
            follow_ups,
            weapon_buff: only_true(hits.weapon_buff, "weaponBuff")?,
        })
    }

    fn skill(&mut self, skill: &'a ashes_json::Skill) -> Result<Skill, String> {
        let generic = skill.generic.as_ref().map(|hits| self.skill_hits(hits)).transpose()?;
        let mut versions = |versions: &'a Option<IndexMap<String, ashes_json::SkillHits>>, what: &str| {
            map_not_empty(versions, what)?
                .map(|(name, hits)| Ok((name.clone(), self.skill_hits(hits)?)))
                .collect::<Result<IndexMap<_, _>, String>>()
        };
        let classes = versions(&skill.classes, "classes")?;
        let unique = versions(&skill.unique, "unique")?;
        Ok(Skill {
            generic,
            classes,
            unique,
            note: skill.note.clone(),
            label: skill.label.clone(),
            weapon_buff: only_true(skill.weapon_buff, "weaponBuff")?,
        })
    }
}

impl TryFrom<ashes_json::Ashes> for Ashes {
    type Error = String;

    fn try_from(json: ashes_json::Ashes) -> Result<Self, String> {
        let mut reader = AshesReader::default();
        for (name, weapon) in &json.weapons {
            reader.file.weapons.insert(
                name.clone(),
                AshWeapon {
                    skill: weapon.skill.clone(),
                    stamina_rate: weapon.stamina_rate,
                    critical_rate: weapon.critical_rate,
                    skill_range: weapon.skill_range,
                    types: weapon.types,
                    can_change: weapon.can_change,
                },
            );
        }
        for (name, skill) in &json.skills {
            let skill = reader.skill(skill).map_err(|e| format!("ashes.json {name}: {e}"))?;
            reader.file.skills.insert(name.clone(), skill);
        }
        reader.file.ashes = json.ashes;
        // Built here, so only a reader bug could fail this; it's cheap (well under a millisecond)
        reader.file.check_indices().map_err(|e| format!("ashes.json: {e}"))?;
        Ok(reader.file)
    }
}

impl From<Ashes> for ashes_json::Ashes {
    fn from(file: Ashes) -> Self {
        ashes_json::Ashes {
            ashes: file.ashes.clone(),
            weapons: file
                .weapons
                .iter()
                .map(|(name, weapon)| {
                    let json = ashes_json::AshWeapon {
                        skill: weapon.skill.clone(),
                        can_change: weapon.can_change,
                        types: weapon.types,
                        skill_range: weapon.skill_range,
                        stamina_rate: weapon.stamina_rate,
                        critical_rate: weapon.critical_rate,
                    };
                    (name.clone(), json)
                })
                .collect(),
            skills: file
                .skills
                .iter()
                .map(|(name, skill)| (name.clone(), json_skill(&file, skill)))
                .collect(),
        }
    }
}

fn json_skill(file: &Ashes, skill: &Skill) -> ashes_json::Skill {
    let versions = |versions: &IndexMap<String, SkillHits>| {
        (!versions.is_empty()).then(|| {
            versions
                .iter()
                .map(|(name, hits)| (name.clone(), json_skill_hits(file, hits)))
                .collect()
        })
    };
    ashes_json::Skill {
        generic: skill.generic.as_ref().map(|hits| json_skill_hits(file, hits)),
        classes: versions(&skill.classes),
        unique: versions(&skill.unique),
        weapon_buff: skill.weapon_buff.then_some(true),
        note: skill.note.clone(),
        label: skill.label.clone(),
    }
}

fn json_skill_hits(file: &Ashes, hits: &SkillHits) -> ashes_json::SkillHits {
    let rare = hits.rare();
    let json_hits = |range: ItemRange| file.hits(range).iter().map(|hit| json_ash_hit(file, hit)).collect();
    let mut timing = ashes_json::Timing::new();
    for part in &hits.timing {
        let label = file.part_label(part).to_string();
        let part_timing = json_part_timing(file, &file.part_timings[part.timing as usize]);
        timing
            .entry(part.range.to_string())
            .or_default()
            .insert(label, part_timing);
    }
    ashes_json::SkillHits {
        main: json_hits(hits.main),
        ammo: (!rare.ammo.is_empty()).then(|| {
            rare.ammo
                .iter()
                .map(|(name, &range)| (name.clone(), json_hits(range)))
                .collect()
        }),
        follow_ups: file
            .follow_ups(hits.follow_ups)
            .iter()
            .map(|follow_up| ashes_json::FollowUp {
                label: follow_up.label.clone(),
                hands: follow_up.hands,
                hits: json_hits(follow_up.hits),
                note: follow_up.note.clone(),
                button: follow_up.button,
            })
            .collect(),
        weapon_buff: hits.weapon_buff.then_some(true),
        upkeep: rare.upkeep.clone(),
        extra_hits: (!rare.extra_hits.is_empty()).then(|| rare.extra_hits.clone()),
        note: rare.note.clone(),
        timing: (!timing.is_empty()).then_some(timing),
    }
}

fn json_ash_hit(file: &Ashes, hit: &AshHit) -> ashes_json::AshHit {
    let rare = hit.rare();
    let rarer = rare.rarer();
    let list = |list: &[f64]| (!list.is_empty()).then(|| list.to_vec());
    let flag = |flag: bool| flag.then_some(true);
    let details = ashes_json::AshHitDetails {
        flat: list(&rare.flat),
        fixed: flag(rarer.fixed),
        correct: rare.correct.as_deref().cloned(),
        influence: rarer.influence.clone(),
        no_two_hand_bonus: flag(hit.no_two_hand_bonus),
        kind: file.hit_kind(hit).map(str::to_string),
        tick: flag(rarer.tick),
        tick_interval: rarer.tick_interval,
        tick_duration: rarer.tick_duration,
        tick_delay: rarer.tick_delay,
        stance: hit.stance,
        buff: list(&rare.buff),
        buff_motion_value: hit.buff_motion_value,
        damage_rates: list(&rarer.damage_rates),
        critical: flag(rarer.critical),
        hp_damage: rarer.hp_damage.clone(),
        uncounted: flag(rarer.uncounted),
        not_counted: flag(rarer.not_counted),
        instead: flag(rarer.instead),
        categories: Some(file.categories(hit))
            .filter(|list| !list.is_empty())
            .map(<[u16]>::to_vec),
        status: rarer.status.clone(),
        scaled_status: rare.scaled_status.clone(),
    };
    Hit {
        motion_value: hit.motion_value.clone(),
        status_motion_value: hit.status_motion_value,
        stance_motion_value: hit.stance_motion_value,
        physical_type: hit.physical_type,
        details: (details != ashes_json::AshHitDetails::default()).then_some(details),
    }
}

fn json_part_timing(file: &Ashes, timing: &SkillPartTiming) -> ashes_json::SkillPartTiming {
    let rare = timing.rare();
    let times = |range: ItemRange| (range.len > 0).then(|| file.times(range).to_vec());
    let stamina = |range: ItemRange| file.stamina(range).map(<[f64]>::to_vec);
    ashes_json::SkillPartTiming {
        start: timing.start,
        hits: file.times(timing.hits).to_vec(),
        hit_times: file.hit_times(timing).map(<[Option<f64>]>::to_vec),
        approximate: Some(file.approximate(timing).to_vec()).filter(|list| !list.is_empty()),
        l2: timing.l2,
        no_stack: rare.no_stack,
        r1: timing.r1,
        r2: timing.r2,
        right_hand_attack: timing.right_hand_attack,
        roll: timing.roll,
        early_rolls: times(rare.early_rolls),
        early_roll_stays_open: rare.early_roll_stays_open.then_some(true),
        block: timing.block,
        move_: timing.move_,
        stamina: stamina(timing.stamina),
        loop_: rare.loop_,
        opening: rare.opening,
        opening_hits: times(rare.opening_hits),
        loop_from: rare.loop_from,
        opening_stamina: stamina(rare.opening_stamina),
        hold_wait: rare.hold_wait,
    }
}

// ---------------------------------------------------------------------------------------------
// enemies.json (← src/app/useEnemies.ts)

/// Which side an enemy is on, or that it's a boss (TS `Enemy`'s `boss`, `neutral` and `friendly`
/// flags, of which the data sets at most one)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum EnemyRole {
    #[default]
    Normal,
    Boss,
    Neutral,
    Friendly,
}

/// The enemy types, in the order a type list is written
const ENEMY_TYPES: [EnemyType; 4] = [
    EnemyType::Star,
    EnemyType::Death,
    EnemyType::AncientDragon,
    EnemyType::Dragon,
];

/// A set of enemy types: bit i is [`ENEMY_TYPES`]`[i]`
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct EnemyTypes(u8);

impl EnemyTypes {
    /// The set of a type list, which has to be in [`ENEMY_TYPES`]' order without repeats (so that
    /// it's written back the same)
    pub fn from_list(types: &[EnemyType]) -> Result<Self, String> {
        let mut bits = 0u8;
        let mut last = None;
        for &t in types {
            let i = ENEMY_TYPES
                .iter()
                .position(|&known| known == t)
                .expect("every type is listed");
            if last.is_some_and(|last| i <= last) {
                return Err(format!(
                    "types {types:?} not in the order {ENEMY_TYPES:?} without repeats"
                ));
            }
            last = Some(i);
            bits |= 1 << i;
        }
        Ok(EnemyTypes(bits))
    }

    pub fn is_empty(self) -> bool {
        self.0 == 0
    }

    /// The types, in [`ENEMY_TYPES`]' order
    pub fn list(self) -> Vec<EnemyType> {
        (0..ENEMY_TYPES.len())
            .filter(|i| self.0 >> i & 1 == 1)
            .map(|i| ENEMY_TYPES[i])
            .collect()
    }
}

/// An enemy's HP and defenses in NG+ (journey 2). Archived as a [`crate::archive::StoredNgPlus`].
#[derive(Clone, Debug, PartialEq)]
pub struct EnemyNgPlus {
    /// Unrounded: the game rounds down after every multiplier (whole thousandths)
    pub hp: f64,
    /// The defense set (physical, magic, fire, lightning, holy): an index into
    /// [`EnemiesFile::defenses`]
    pub defense: u16,
    /// What its HP is multiplied by once Radahn is beaten, if anything (whole millionths)
    pub radahn_hp_rate: Option<f64>,
}

/// An enemy (TS `Enemy`), with its name, defenses, negations, NPC param IDs and riposte list in
/// [`EnemiesFile`]'s tables
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
pub struct Enemy {
    // Archived layout (see examples/enemy_layout.rs): 36 bytes; 4-byte aligned fields first, then 2 and 1
    /// The fields few enemies have, if it has any
    #[rkyv(with = rkyv::with::Niche)]
    pub rare: Option<Box<RareEnemy>>,
    pub hp: u32,
    #[rkyv(with = crate::archive::NgPlusStored)]
    pub ng_plus: Option<EnemyNgPlus>,
    /// An index into [`EnemiesFile::names`]
    pub name: u16,
    /// The defense set (physical, magic, fire, lightning, holy): an index into
    /// [`EnemiesFile::defenses`]
    pub defense: u16,
    /// The negation set (standard, slash, strike, pierce, magic, fire, lightning, holy, percent):
    /// an index into [`EnemiesFile::negations`]
    pub negation: u16,
    /// How much stance damage breaks its stance, if it has a stance (JSON -1 if not)
    #[rkyv(with = crate::archive::OptU16)]
    pub stance: Option<u16>,
    /// Its NPC param IDs in [`EnemiesFile::npc_param_ids`]
    pub npc_param_ids: ItemRange,
    /// The ripostes the player can do to it, e.g. ["Large Riposte"]: an index into
    /// [`EnemiesFile::ripostes`] (the empty list is an entry like any other)
    pub ripostes: u8,
    pub types: EnemyTypes,
    pub role: EnemyRole,
}

/// The enemy fields that at most 85 enemies have
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq)]
pub struct RareEnemy {
    #[rkyv(with = crate::archive::OptHundredths)]
    pub stance_damage_rate: Option<f64>,
    #[rkyv(with = crate::archive::OptHundredths)]
    pub weak_part_damage_rate: Option<f64>,
    #[rkyv(with = crate::archive::OptHundredths)]
    pub hp_burn_damage_rate: Option<f64>,
    /// By critical attack, and "Grab": an index into [`EnemiesFile::critical_effects`]
    #[rkyv(with = crate::archive::OptId8)]
    pub critical_effects: Option<u8>,
    /// An index into [`EnemiesFile::stance_notes`]
    #[rkyv(with = crate::archive::OptId8)]
    pub stance_note: Option<u8>,
    /// Notes by riposte: an index into [`EnemiesFile::riposte_notes`]
    #[rkyv(with = crate::archive::OptId8)]
    pub riposte_notes: Option<u8>,
}

static NO_RARE_ENEMY: RareEnemy = RareEnemy {
    stance_damage_rate: None,
    weak_part_damage_rate: None,
    hp_burn_damage_rate: None,
    critical_effects: None,
    stance_note: None,
    riposte_notes: None,
};

impl Enemy {
    /// Its rare fields (all unset if it has none)
    pub fn rare(&self) -> &RareEnemy {
        self.rare.as_deref().unwrap_or(&NO_RARE_ENEMY)
    }
}

/// An area's enemies (TS `EnemyArea`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
pub struct EnemyArea {
    pub name: String,
    pub region: String,
    pub enemies: Vec<Enemy>,
    /// The defenses most of the area's enemies have: an index into [`EnemiesFile::defenses`]
    pub defense: u16,
    /// Their NG+ defenses: an index into [`EnemiesFile::defenses`]
    pub ng_plus_defense: u16,
    /// True for areas in the Realm of Shadow
    pub dlc: bool,
}

/// data/game/enemies.json: the enemy areas, with each distinct name, defense set, negation set,
/// riposte list, critical effect map, stance note and riposte note map once in a table, and the
/// NPC param IDs in a flat array
#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Default, PartialEq, Deserialize, Serialize,
)]
#[serde(try_from = "enemies_json::EnemiesFile", into = "enemies_json::EnemiesFile")]
pub struct EnemiesFile {
    pub areas: Vec<EnemyArea>,
    pub names: Vec<String>,
    /// Defense sets (physical, magic, fire, lightning, holy), NG and NG+, enemies' and areas'
    #[rkyv(with = rkyv::with::Map<crate::archive::DefenseTenths>)]
    pub defenses: Vec<[f64; 5]>,
    /// Negation sets (standard, slash, strike, pierce, magic, fire, lightning, holy; percent)
    #[rkyv(with = rkyv::with::Map<crate::archive::NegationTenths>)]
    pub negations: Vec<[f64; 8]>,
    pub npc_param_ids: Vec<u32>,
    pub ripostes: Vec<Vec<String>>,
    pub critical_effects: Vec<IndexMap<String, CriticalEffect>>,
    pub stance_notes: Vec<String>,
    pub riposte_notes: Vec<IndexMap<String, String>>,
}

impl EnemiesFile {
    /// Reads enemies.rkyv, refusing bytes that aren't an archived file and a file with an index
    /// or range out of its table
    pub fn from_archive(bytes: &[u8]) -> Result<Self, String> {
        let file = rkyv::from_bytes::<Self, rkyv::rancor::Error>(bytes).map_err(|e| format!("enemies.rkyv: {e}"))?;
        file.check_indices().map_err(|e| format!("enemies.rkyv: {e}"))?;
        Ok(file)
    }

    /// Every index and range in the file is in its table, and every type set holds only known
    /// types
    pub fn check_indices(&self) -> Result<(), BadIndex> {
        let defenses = self.defenses.len();
        for area in &self.areas {
            check_index("EnemyArea::defense (defenses)", area.defense as usize, defenses)?;
            check_index(
                "EnemyArea::ng_plus_defense (defenses)",
                area.ng_plus_defense as usize,
                defenses,
            )?;
            for enemy in &area.enemies {
                check_index("Enemy::name (names)", enemy.name as usize, self.names.len())?;
                check_index("Enemy::defense (defenses)", enemy.defense as usize, defenses)?;
                if let Some(ng_plus) = &enemy.ng_plus {
                    check_index("EnemyNgPlus::defense (defenses)", ng_plus.defense as usize, defenses)?;
                }
                check_index(
                    "Enemy::negation (negations)",
                    enemy.negation as usize,
                    self.negations.len(),
                )?;
                check_range(
                    "Enemy::npc_param_ids (npc_param_ids)",
                    enemy.npc_param_ids,
                    self.npc_param_ids.len(),
                )?;
                check_index(
                    "Enemy::ripostes (ripostes)",
                    enemy.ripostes as usize,
                    self.ripostes.len(),
                )?;
                check_index("Enemy::types (bits)", enemy.types.0 as usize, 1 << ENEMY_TYPES.len())?;
                let rare = enemy.rare();
                if let Some(index) = rare.critical_effects {
                    check_index(
                        "RareEnemy::critical_effects (critical_effects)",
                        index as usize,
                        self.critical_effects.len(),
                    )?;
                }
                if let Some(index) = rare.stance_note {
                    check_index(
                        "RareEnemy::stance_note (stance_notes)",
                        index as usize,
                        self.stance_notes.len(),
                    )?;
                }
                if let Some(index) = rare.riposte_notes {
                    check_index(
                        "RareEnemy::riposte_notes (riposte_notes)",
                        index as usize,
                        self.riposte_notes.len(),
                    )?;
                }
            }
        }
        Ok(())
    }

    pub fn name(&self, enemy: &Enemy) -> &str {
        &self.names[enemy.name as usize]
    }

    /// A defense set (physical, magic, fire, lightning, holy)
    pub fn defense(&self, index: u16) -> &[f64; 5] {
        &self.defenses[index as usize]
    }

    /// The enemy's negations (standard, slash, strike, pierce, magic, fire, lightning, holy)
    pub fn negation(&self, enemy: &Enemy) -> &[f64; 8] {
        &self.negations[enemy.negation as usize]
    }

    pub fn npc_param_ids(&self, enemy: &Enemy) -> &[u32] {
        &self.npc_param_ids[enemy.npc_param_ids.range()]
    }

    pub fn ripostes(&self, enemy: &Enemy) -> &[String] {
        &self.ripostes[enemy.ripostes as usize]
    }

    /// Its critical effects by critical attack, and "Grab", if it has any
    pub fn critical_effects(&self, enemy: &Enemy) -> Option<&IndexMap<String, CriticalEffect>> {
        enemy
            .rare()
            .critical_effects
            .map(|index| &self.critical_effects[index as usize])
    }

    pub fn stance_note(&self, enemy: &Enemy) -> Option<&str> {
        enemy
            .rare()
            .stance_note
            .map(|index| self.stance_notes[index as usize].as_str())
    }

    pub fn riposte_notes(&self, enemy: &Enemy) -> Option<&IndexMap<String, String>> {
        enemy
            .rare()
            .riposte_notes
            .map(|index| &self.riposte_notes[index as usize])
    }
}

/// enemies.json as written: what [`EnemiesFile`] reads from and writes back
pub mod enemies_json {
    use super::{js, CriticalEffect, Deserialize, EnemyType, IndexMap, Serialize};

    #[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
    pub struct EnemiesFile {
        pub areas: Vec<EnemyArea>,
    }

    #[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct EnemyNgPlus {
        pub hp: f64,
        pub defense: Vec<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub radahn_hp_rate: Option<f64>,
    }

    #[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct Enemy {
        pub name: String,
        pub npc_param_ids: Vec<u32>,
        pub hp: u32,
        pub stance: f64,
        pub defense: Vec<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub ng_plus: Option<EnemyNgPlus>,
        pub negation: Vec<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub types: Option<Vec<EnemyType>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub friendly: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub boss: Option<bool>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub neutral: Option<bool>,
        #[serde(
            default,
            deserialize_with = "js::opt_js_object",
            skip_serializing_if = "Option::is_none"
        )]
        pub critical_effects: Option<IndexMap<String, CriticalEffect>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub stance_damage_rate: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub stance_note: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub weak_part_damage_rate: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub hp_burn_damage_rate: Option<f64>,
        pub ripostes: Vec<String>,
        #[serde(
            default,
            deserialize_with = "js::opt_js_object",
            skip_serializing_if = "Option::is_none"
        )]
        pub riposte_notes: Option<IndexMap<String, String>>,
    }

    #[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct EnemyArea {
        pub name: String,
        pub region: String,
        pub defense: Vec<f64>,
        pub ng_plus_defense: Vec<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        pub dlc: Option<bool>,
        pub enemies: Vec<Enemy>,
    }
}

/// Each distinct value once in a table: a value's index, added if new
struct Pool<K, T> {
    index: HashMap<K, usize>,
    table: Vec<T>,
}

impl<K, T> Default for Pool<K, T> {
    fn default() -> Self {
        Pool {
            index: HashMap::new(),
            table: Vec::new(),
        }
    }
}

impl<K: std::hash::Hash + Eq, T> Pool<K, T> {
    /// The index of the value with this key, `value()` added if it's new
    fn add<I: TryFrom<usize>>(&mut self, key: K, value: impl FnOnce() -> T, what: &str) -> Result<I, String> {
        let next = self.table.len();
        let index = *self.index.entry(key).or_insert(next);
        if index == next {
            self.table.push(value());
        }
        fits(index, what)
    }
}

/// Reads enemies.json's areas into an [`EnemiesFile`]'s tables
#[derive(Default)]
struct EnemiesReader {
    npc_param_ids: Vec<u32>,
    names: Pool<String, String>,
    /// By the values' bits (which tell -0.0 from 0.0)
    defenses: Pool<[u64; 5], [f64; 5]>,
    negations: Pool<[u64; 8], [f64; 8]>,
    ripostes: Pool<Vec<String>, Vec<String>>,
    /// By the JSON text (in order)
    critical_effects: Pool<String, IndexMap<String, CriticalEffect>>,
    stance_notes: Pool<String, String>,
    riposte_notes: Pool<Vec<(String, String)>, IndexMap<String, String>>,
}

impl EnemiesReader {
    /// A defense set's index: five values, each a whole number of tenths
    fn defense(&mut self, values: &[f64]) -> Result<u16, String> {
        let values: [f64; 5] = values
            .try_into()
            .map_err(|_| format!("{} defenses (5 expected)", values.len()))?;
        crate::archive::DefenseTenths::encode(&values).map_err(|e| format!("defense: {e}"))?;
        self.defenses.add(values.map(f64::to_bits), || values, "defense sets")
    }

    fn negation(&mut self, values: &[f64]) -> Result<u16, String> {
        let values: [f64; 8] = values
            .try_into()
            .map_err(|_| format!("{} negations (8 expected)", values.len()))?;
        crate::archive::NegationTenths::encode(&values).map_err(|e| format!("negation: {e}"))?;
        self.negations.add(values.map(f64::to_bits), || values, "negation sets")
    }

    fn enemy(&mut self, json: &enemies_json::Enemy) -> Result<Enemy, String> {
        use crate::archive::{hundredths16, millionths, thousandths32, whole16};
        let rate = |rate: Option<f64>, name: &str| match rate {
            Some(v) if hundredths16(v).is_none() => {
                Err(format!("{name}: {v} isn't a whole number of hundredths 0 to 655.34"))
            }
            rate => Ok(rate),
        };
        let ng_plus = match &json.ng_plus {
            None => None,
            Some(ng) => {
                if thousandths32(ng.hp, u32::MAX - 1).is_none() {
                    return Err(format!("ngPlus.hp: {} isn't a whole number of thousandths", ng.hp));
                }
                if let Some(rate) = ng
                    .radahn_hp_rate
                    .filter(|&rate| millionths(rate, u32::MAX - 1).is_none())
                {
                    return Err(format!(
                        "ngPlus.radahnHpRate: {rate} isn't a whole number of millionths"
                    ));
                }
                Some(EnemyNgPlus {
                    hp: ng.hp,
                    defense: self.defense(&ng.defense).map_err(|e| format!("ngPlus: {e}"))?,
                    radahn_hp_rate: ng.radahn_hp_rate,
                })
            }
        };
        let stance = match json.stance {
            -1.0 => None,
            v => Some(
                whole16(v, 0xFFFE).ok_or_else(|| format!("stance: {v} (a whole number 0 to 65534, or -1 for none)"))?,
            ),
        };
        let mut role = EnemyRole::Normal;
        for (flag, flag_role, name) in [
            (json.boss, EnemyRole::Boss, "boss"),
            (json.neutral, EnemyRole::Neutral, "neutral"),
            (json.friendly, EnemyRole::Friendly, "friendly"),
        ] {
            if only_true(flag, name)? {
                if role != EnemyRole::Normal {
                    return Err(format!(
                        "both {role:?} and {flag_role:?} (at most one of boss, neutral, friendly)"
                    ));
                }
                role = flag_role;
            }
        }
        let types = match &json.types {
            Some(types) if types.is_empty() => return Err("empty types (only left out)".into()),
            types => EnemyTypes::from_list(types.as_deref().unwrap_or_default())?,
        };
        let critical_effects = match &json.critical_effects {
            Some(map) if map.is_empty() => return Err("empty criticalEffects (only left out)".into()),
            None => None,
            Some(map) => {
                let key = serde_json::to_string(map).expect("serializable");
                Some(self.critical_effects.add(key, || map.clone(), "critical effect maps")?)
            }
        };
        let riposte_notes = match &json.riposte_notes {
            Some(map) if map.is_empty() => return Err("empty riposteNotes (only left out)".into()),
            None => None,
            Some(map) => {
                let key = map.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
                Some(self.riposte_notes.add(key, || map.clone(), "riposte note maps")?)
            }
        };
        let stance_note = match &json.stance_note {
            None => None,
            Some(note) => Some(self.stance_notes.add(note.clone(), || note.clone(), "stance notes")?),
        };
        let rare = RareEnemy {
            stance_damage_rate: rate(json.stance_damage_rate, "stanceDamageRate")?,
            weak_part_damage_rate: rate(json.weak_part_damage_rate, "weakPartDamageRate")?,
            hp_burn_damage_rate: rate(json.hp_burn_damage_rate, "hpBurnDamageRate")?,
            critical_effects,
            stance_note,
            riposte_notes,
        };
        Ok(Enemy {
            rare: (rare != RareEnemy::default()).then(|| Box::new(rare)),
            hp: json.hp,
            ng_plus,
            name: self.names.add(json.name.clone(), || json.name.clone(), "enemy names")?,
            defense: self.defense(&json.defense)?,
            negation: self.negation(&json.negation)?,
            stance,
            npc_param_ids: push_range(&mut self.npc_param_ids, &json.npc_param_ids, "NPC param IDs")?,
            ripostes: self
                .ripostes
                .add(json.ripostes.clone(), || json.ripostes.clone(), "riposte lists")?,
            types,
            role,
        })
    }
}

impl TryFrom<enemies_json::EnemiesFile> for EnemiesFile {
    type Error = String;

    fn try_from(json: enemies_json::EnemiesFile) -> Result<Self, String> {
        let mut reader = EnemiesReader::default();
        let mut areas = Vec::with_capacity(json.areas.len());
        for area in &json.areas {
            let at = |e: String| format!("enemies.json {}: {e}", area.name);
            let mut enemies = Vec::with_capacity(area.enemies.len());
            for enemy in &area.enemies {
                enemies.push(reader.enemy(enemy).map_err(|e| at(format!("{}: {e}", enemy.name)))?);
            }
            areas.push(EnemyArea {
                name: area.name.clone(),
                region: area.region.clone(),
                enemies,
                defense: reader.defense(&area.defense).map_err(at)?,
                ng_plus_defense: reader
                    .defense(&area.ng_plus_defense)
                    .map_err(|e| at(format!("ngPlusDefense: {e}")))?,
                dlc: only_true(area.dlc, "dlc").map_err(at)?,
            });
        }
        let file = EnemiesFile {
            areas,
            names: reader.names.table,
            defenses: reader.defenses.table,
            negations: reader.negations.table,
            npc_param_ids: reader.npc_param_ids,
            ripostes: reader.ripostes.table,
            critical_effects: reader.critical_effects.table,
            stance_notes: reader.stance_notes.table,
            riposte_notes: reader.riposte_notes.table,
        };
        // Built here, so only a reader bug could fail this; it's cheap
        file.check_indices().map_err(|e| format!("enemies.json: {e}"))?;
        Ok(file)
    }
}

impl From<EnemiesFile> for enemies_json::EnemiesFile {
    fn from(file: EnemiesFile) -> Self {
        let defense = |index: u16| file.defense(index).to_vec();
        let areas = file
            .areas
            .iter()
            .map(|area| enemies_json::EnemyArea {
                name: area.name.clone(),
                region: area.region.clone(),
                defense: defense(area.defense),
                ng_plus_defense: defense(area.ng_plus_defense),
                dlc: area.dlc.then_some(true),
                enemies: area
                    .enemies
                    .iter()
                    .map(|enemy| {
                        let rare = enemy.rare();
                        let role = |role: EnemyRole| (enemy.role == role).then_some(true);
                        enemies_json::Enemy {
                            name: file.name(enemy).to_string(),
                            npc_param_ids: file.npc_param_ids(enemy).to_vec(),
                            hp: enemy.hp,
                            stance: enemy.stance.map_or(-1.0, f64::from),
                            defense: defense(enemy.defense),
                            ng_plus: enemy.ng_plus.as_ref().map(|ng| enemies_json::EnemyNgPlus {
                                hp: ng.hp,
                                defense: defense(ng.defense),
                                radahn_hp_rate: ng.radahn_hp_rate,
                            }),
                            negation: file.negation(enemy).to_vec(),
                            types: (!enemy.types.is_empty()).then(|| enemy.types.list()),
                            friendly: role(EnemyRole::Friendly),
                            boss: role(EnemyRole::Boss),
                            neutral: role(EnemyRole::Neutral),
                            critical_effects: file.critical_effects(enemy).cloned(),
                            stance_damage_rate: rare.stance_damage_rate,
                            stance_note: file.stance_note(enemy).map(str::to_string),
                            weak_part_damage_rate: rare.weak_part_damage_rate,
                            hp_burn_damage_rate: rare.hp_burn_damage_rate,
                            ripostes: file.ripostes(enemy).to_vec(),
                            riposte_notes: file.riposte_notes(enemy).cloned(),
                        }
                    })
                    .collect(),
            })
            .collect();
        enemies_json::EnemiesFile { areas }
    }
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
        let mut index_by_ids: HashMap<[Option<u8>; crate::attack_power::ATTACK_POWER_TYPE_COUNT], u8> = HashMap::new();
        for weapon in &mut weapons {
            let ids = weapon.calc_correct_graph_ids.0;
            let index = match index_by_ids.get(&ids) {
                Some(&index) => index,
                None => {
                    let index = u8::try_from(sets.len())
                        .map_err(|_| CalcError("More than 256 sets of CalcCorrectGraph ids".to_string()))?;
                    sets.push(weapon.calc_correct_graph_ids.clone());
                    index_by_ids.insert(ids, index);
                    index
                }
            };
            Arc::make_mut(weapon).calc_correct_graph_set = index;
        }
        Ok(Self {
            calc_correct_graphs,
            calc_correct_graph_sets: sets,
            weapons,
        })
    }

    /// The weapons with their names, graph ids and curves restored
    pub fn into_weapons(mut self) -> Result<Vec<Arc<Weapon>>, CalcError> {
        for weapon in &mut self.weapons {
            let weapon = Arc::make_mut(weapon);
            weapon.name = weapon.name_parts.name(&weapon.weapon_name, weapon.affinity_id);
            weapon.calc_correct_graph_ids = self
                .calc_correct_graph_sets
                .get(usize::from(weapon.calc_correct_graph_set))
                .ok_or_else(|| CalcError(format!("No CalcCorrectGraph id set for weapon={}", weapon.name)))?
                .clone();
        }
        attach_calc_correct_graphs(self.weapons.iter_mut().map(Arc::make_mut), &self.calc_correct_graphs)?;
        Ok(self.weapons)
    }
}

#[cfg(test)]
mod movesets_json_tests {
    use super::*;
    use serde_json::{json, Value};

    /// A movesets.json with one weapon: one hit and one timing step, with the weapon's own fields
    fn file(hit: Value, step: Value, weapon: Value) -> Value {
        let mut moveset = json!({ "stance": 10, "type": 0, "1h": { "R1": 0 }, "timing": { "1h": { "R1": 1 } } });
        moveset
            .as_object_mut()
            .unwrap()
            .extend(weapon.as_object().unwrap().clone());
        json!({ "pool": [[[hit]], [step]], "weapons": { "Dagger": moveset } })
    }

    fn hit() -> Value {
        json!([100, 100, 100, 0])
    }

    fn step() -> Value {
        json!({ "hits": [0.5], "roll": 1, "move": 1.1, "jump": 1.2 })
    }

    fn read(json: Value) -> Result<MovesetsFile, String> {
        serde_json::from_value::<MovesetsFile>(json).map_err(|e| e.to_string())
    }

    /// The file's numbers as f64s, so 100 and 100.0 compare the same
    fn numbers_as_f64(value: Value) -> Value {
        match value {
            Value::Number(n) => json!(n.as_f64().unwrap()),
            Value::Array(items) => Value::Array(items.into_iter().map(numbers_as_f64).collect()),
            Value::Object(map) => Value::Object(map.into_iter().map(|(k, v)| (k, numbers_as_f64(v))).collect()),
            other => other,
        }
    }

    fn refused(json: Value, why: &str) {
        match read(json) {
            Ok(_) => panic!("read, but should be refused ({why})"),
            Err(e) => assert!(e.contains(why), "refused for another reason: {e} (expected {why})"),
        }
    }

    #[test]
    fn reads_and_writes_back_the_same() {
        let json = file(
            json!([100, 100, 100, 0, { "noTwoHandBonus": true, "categories": [100, 120], "leftHand": true, "judge": 5 }]),
            json!({ "hits": [0.5], "landing": { "rightHandAttack": 0.3, "roll": 0.4, "block": 0.2, "move": 0.5, "jump": 0.6 } }),
            json!({ "oneHanded": true, "leftHandRows": { "5": [100, 90, 12, 1] } }),
        );
        let file_read = read(json.clone()).unwrap();
        let left = &file_read.hits[0];
        assert!(left.left_hand() && left.no_two_hand_bonus && left.categories == [100, 120]);
        assert!(matches!(&file_read.steps[0].recovery, Recovery::Landing(landing) if landing.jump == 0.6));
        assert!(file_read.weapons[0].one_handed && file_read.weapons[0].two_handed_attacks.is_empty());
        assert_eq!(
            numbers_as_f64(serde_json::to_value(&file_read).unwrap()),
            numbers_as_f64(json)
        );

        let json = file(hit(), json!({ "hits": [0.5], "roll": 1, "move": 1.1 }), json!({}));
        let file_read = read(json.clone()).unwrap();
        assert_eq!(
            file_read.steps[0].recovery,
            Recovery::Ground {
                roll: 1.0,
                move_: 1.1,
                jump: None
            }
        );
        assert!(
            !file_read.hits[0].left_hand()
                && !file_read.hits[0].no_two_hand_bonus
                && file_read.hits[0].categories.is_empty()
        );
        assert!(!file_read.weapons[0].one_handed);
        assert_eq!(
            numbers_as_f64(serde_json::to_value(&file_read).unwrap()),
            numbers_as_f64(json)
        );
    }

    #[test]
    fn refuses_steps_without_one_recovery() {
        let landing = json!({ "roll": 0.4, "move": 0.5, "jump": 0.6 });
        let mut both = step();
        both["landing"] = landing.clone();
        refused(file(hit(), both, json!({})), "both a landing and roll/move/jump");
        refused(
            file(
                hit(),
                json!({ "hits": [0.5], "jump": 1, "landing": landing }),
                json!({}),
            ),
            "both a landing",
        );
        refused(
            file(hit(), json!({ "hits": [0.5] }), json!({})),
            "neither roll and move nor a landing",
        );
        refused(
            file(hit(), json!({ "hits": [0.5], "roll": 1, "jump": 1 }), json!({})),
            "only some of roll and move",
        );
        refused(
            file(hit(), json!({ "hits": [0.5], "move": 1 }), json!({})),
            "only some of roll and move",
        );
        refused(
            file(hit(), json!({ "hits": [0.5], "jump": 1 }), json!({})),
            "only some of roll and move",
        );
        let no_jump = json!({ "hits": [0.5], "landing": { "roll": 0.4, "move": 0.5 } });
        // (an untagged pool entry: serde doesn't say which field)
        refused(file(hit(), no_jump, json!({})), "PoolEntry");
    }

    #[test]
    fn refuses_left_hand_without_judge_and_judge_without_left_hand() {
        let with = |details: Value| file(json!([100, 100, 100, 0, details]), step(), json!({}));
        refused(with(json!({ "leftHand": true })), "leftHand without judge");
        refused(with(json!({ "judge": 5 })), "judge without leftHand");
        refused(with(json!({ "leftHand": false, "judge": 5 })), "leftHand: false");
        refused(with(json!({ "leftHand": false })), "leftHand: false");
    }

    #[test]
    fn refuses_false_flags() {
        let with = |details: Value| file(json!([100, 100, 100, 0, details]), step(), json!({}));
        refused(with(json!({ "noTwoHandBonus": false })), "noTwoHandBonus: false");
        refused(file(hit(), step(), json!({ "oneHanded": false })), "oneHanded: false");
    }

    #[test]
    fn refuses_empty_or_fractional_categories() {
        let with = |details: Value| file(json!([100, 100, 100, 0, details]), step(), json!({}));
        refused(with(json!({ "categories": [] })), "empty categories");
        // (an untagged pool entry: serde doesn't say which field)
        refused(with(json!({ "categories": [100.5] })), "PoolEntry");
        refused(with(json!({ "categories": [256] })), "PoolEntry");
        assert!(read(with(json!({ "categories": [255] }))).is_ok());
    }

    #[test]
    fn refuses_empty_attack_maps() {
        let json = json!({ "pool": [], "weapons": { "Dagger": { "stance": 10, "type": 0, "1h": {}, "timing": { "1h": {} } } } });
        refused(json, "empty map of attacks");
    }

    #[test]
    fn archive_load_refuses_indices_out_of_their_tables() {
        let json = file(
            json!([100, 100, 100, 0, { "kind": "Projectile" }]),
            json!({ "hits": [0.5], "hitStamina": [3], "roll": 1, "move": 1.1 }),
            json!({ "leftHandRows": { "5": [100, 90, 12, 1] } }),
        );
        let good = read(json).unwrap();
        let load =
            |file: &MovesetsFile| MovesetsFile::from_archive(&rkyv::to_bytes::<rkyv::rancor::Error>(file).unwrap());
        assert_eq!(load(&good).unwrap(), good);
        let refused = |change: &dyn Fn(&mut MovesetsFile), why: &str| {
            let mut file = good.clone();
            change(&mut file);
            match load(&file) {
                Ok(_) => panic!("loaded, but should be refused ({why})"),
                Err(e) => assert!(e.contains(why), "refused for another reason: {e} (expected {why})"),
            }
        };
        fn attack(file: &mut MovesetsFile) -> &mut Attack {
            &mut file.weapons[0].one_handed_attacks[0]
        }
        refused(
            &|f| attack(f).name = 1,
            "Attack::name (attack_names): index 1 out of range (table length 1)",
        );
        refused(&|f| attack(f).hits = 1, "Attack::hits (hit_lists): index 1");
        refused(
            &|f| attack(f).timing = Some(1),
            "Attack::timing (timing_lists): index 1",
        );
        refused(&|f| f.hits[0].kind = Some(1), "MovesetHit::kind (hit_kinds): index 1");
        refused(
            &|f| f.weapons[0].left_hand_rows = Some(1),
            "PooledMoveset::left_hand_rows (left_hand_tables): index 1",
        );
        refused(
            &|f| f.steps[0].hits = ItemRange { start: 0, len: 2 },
            "StepTiming::hits (hit_times): range 0..2",
        );
        refused(
            &|f| f.steps[0].hits = ItemRange { start: 2, len: 0 },
            "StepTiming::hits (hit_times): range 2..2",
        );
        refused(&|f| f.hit_stamina.clear(), "StepTiming::hits (hit_stamina): range 0..1");
        refused(
            &|f| f.hit_steps[1] = 2,
            "hit_steps: range 0..2 out of range (table length 1)",
        );
        refused(&|f| f.hit_lists[1] = 2, "hit_lists: range 0..2");
        refused(&|f| f.timing_lists[1] = 2, "timing_lists: range 0..2");
        refused(
            &|f| f.hit_lists = vec![0, 1, 0],
            "hit_lists: offset 2 is 0, before the previous offset 1",
        );
    }

    #[test]
    fn refuses_left_hand_rows_without_a_physical_type() {
        refused(
            file(hit(), step(), json!({ "leftHandRows": { "5": [100, 90, 12] } })),
            "4 numbers",
        );
        assert!(read(file(
            hit(),
            step(),
            json!({ "leftHandRows": { "5": [100, 90, 12, 3] } })
        ))
        .is_ok());
    }
}

#[cfg(test)]
mod ashes_json_tests {
    use super::*;
    use serde_json::{json, Value};

    /// An ashes.json with one weapon and one skill: a generic version with `hit` as its main
    /// attack, one follow-up and `part` as the main attack's timing; `version` and `skill` add to
    /// the version's and skill's own fields
    fn file(hit: Value, part: Value, version: Value, skill: Value) -> Value {
        let mut hits = json!({
            "main": [hit],
            "followUps": [{ "label": "R2", "hands": "2h", "hits": [[50, 0, 10, 0]] }],
            "timing": { "0": { "": part, "R2": { "hits": [0.4] } } },
        });
        hits.as_object_mut()
            .unwrap()
            .extend(version.as_object().unwrap().clone());
        let mut skill_json = json!({ "generic": hits });
        skill_json
            .as_object_mut()
            .unwrap()
            .extend(skill.as_object().unwrap().clone());
        json!({
            "ashes": [{ "name": "Lion's Claw", "mounts": [1], "affinities": [0] }],
            "weapons": { "Dagger": { "skill": "Lion's Claw", "canChange": true, "types": [3, 2], "skillRange": 0 } },
            "skills": { "Lion's Claw": skill_json },
        })
    }

    fn hit() -> Value {
        json!([100, 100, 100, 0])
    }

    fn part() -> Value {
        json!({ "hits": [0.5], "roll": 1, "move": 1.1 })
    }

    fn read(json: Value) -> Result<Ashes, String> {
        serde_json::from_value::<Ashes>(json).map_err(|e| e.to_string())
    }

    /// The file's numbers as f64s, so 100 and 100.0 compare the same
    fn numbers_as_f64(value: Value) -> Value {
        match value {
            Value::Number(n) => json!(n.as_f64().unwrap()),
            Value::Array(items) => Value::Array(items.into_iter().map(numbers_as_f64).collect()),
            Value::Object(map) => Value::Object(map.into_iter().map(|(k, v)| (k, numbers_as_f64(v))).collect()),
            other => other,
        }
    }

    fn refused(json: Value, why: &str) {
        match read(json) {
            Ok(_) => panic!("read, but should be refused ({why})"),
            Err(e) => assert!(e.contains(why), "refused for another reason: {e} (expected {why})"),
        }
    }

    fn with_details(details: Value) -> Value {
        file(json!([100, 100, 100, 0, details]), part(), json!({}), json!({}))
    }

    fn with_part(part: Value) -> Value {
        file(hit(), part, json!({}), json!({}))
    }

    #[test]
    fn reads_and_writes_back_the_same() {
        let json = file(
            json!([[0, 0, 800, 0, 0], 100, 100, 4, {
                "flat": [30, 0, 0, 0, 400], "correct": {}, "noTwoHandBonus": true, "kind": "Projectile",
                "tick": true, "tickInterval": 0.4, "tickDuration": 6.666666666666667, "stance": 1.9,
                "buff": [0, 0, 0, 160, 0], "buffMotionValue": 0, "critical": true, "uncounted": true,
                "categories": [112, 1000], "scaledStatus": { "8": 32.512499999999996 }
            }]),
            json!({ "start": 0.267, "hits": [-0.417, 0.5], "hitTimes": [null, 0.6], "approximate": [1],
                    "L2": 1, "R2": 0.9, "roll": 1, "earlyRolls": [0.8], "earlyRollStaysOpen": true,
                    "move": 1.1, "stamina": [10, 4], "loop": 0.4, "opening": 0.3, "openingHits": [0.1],
                    "loopFrom": 1, "openingStamina": [6], "holdWait": 0.366 }),
            json!({ "weaponBuff": true, "ammo": { "Bone Arrow": [hit()] }, "note": "A note",
                    "upkeep": { "cast": 1.033, "duration": 30, "quickL2": true } }),
            json!({ "classes": { "14": { "main": [], "followUps": [] } }, "weaponBuff": true, "label": "Follow-up" }),
        );
        let ashes = read(json.clone()).unwrap();
        let first = &ashes.hits[0];
        assert_eq!(first.motion_value, MotionValue::ByType(vec![0.0, 0.0, 800.0, 0.0, 0.0]));
        assert!(first.no_two_hand_bonus && ashes.categories(first) == [112, 1000] && first.stance == Some(1.9));
        assert!(first.rare().rarer().tick && first.rare().rarer().uncounted && !first.rare().rarer().fixed);
        assert_eq!(ashes.hit_kind(first), Some("Projectile"));
        let version = ashes.skills[0].generic.as_ref().unwrap();
        assert!(version.weapon_buff && ashes.skills[0].weapon_buff && ashes.skills[0].unique.is_empty());
        let timing = ashes.part_timing(version, 0, "").unwrap();
        assert_eq!(ashes.times(timing.hits), [-0.417, 0.5]);
        assert_eq!(ashes.hit_times(timing), Some(&[None, Some(0.6)][..]));
        assert_eq!(ashes.stamina(timing.rare().opening_stamina), Some(&[6.0][..]));
        assert_eq!(ashes.weapons[0].types, [3, 2]);
        assert_eq!(
            numbers_as_f64(serde_json::to_value(&ashes).unwrap()),
            numbers_as_f64(json)
        );

        let json = file(hit(), part(), json!({}), json!({}));
        let ashes = read(json.clone()).unwrap();
        assert!(ashes.hits[0].rare.is_none() && ashes.part_timings[0].rare.is_none());
        assert!(ashes.skills[0].generic.as_ref().unwrap().rare.is_none());
        assert_eq!(ashes.hit_times(&ashes.part_timings[0]), None);
        assert_eq!(
            numbers_as_f64(serde_json::to_value(&ashes).unwrap()),
            numbers_as_f64(json)
        );
    }

    #[test]
    fn stores_each_distinct_list_once() {
        // The follow-up's hits are the main attack's, and the R2 part's timing the main attack's
        let mut json = file(json!([50, 0, 10, 0]), json!({ "hits": [0.4] }), json!({}), json!({}));
        json["skills"]["Lion's Claw"]["unique"] = json!({ "Dagger": json["skills"]["Lion's Claw"]["generic"].clone() });
        let ashes = read(json.clone()).unwrap();
        assert_eq!(
            (ashes.hits.len(), ashes.follow_ups.len(), ashes.part_timings.len()),
            (1, 1, 1)
        );
        assert_eq!(
            numbers_as_f64(serde_json::to_value(&ashes).unwrap()),
            numbers_as_f64(json)
        );
    }

    #[test]
    fn category_lists_fit_in_a_byte() {
        // The empty list counts as one of the 256
        let hits = |n: u32| -> Vec<Value> {
            let mut hits = vec![hit()];
            hits.extend((1..n).map(|i| json!([100, 100, 100, 0, { "categories": [i] }])));
            hits
        };
        let with_hits = |hits: Vec<Value>| {
            let mut json = file(hit(), part(), json!({}), json!({}));
            // Hit lists are short, so a follow-up for each 100
            json["skills"]["Lion's Claw"]["generic"]["followUps"] = Value::Array(
                hits.chunks(100)
                    .map(|list| json!({ "label": "R2", "hands": "2h", "hits": list }))
                    .collect(),
            );
            json
        };
        let ashes = read(with_hits(hits(256))).unwrap();
        assert_eq!(ashes.categories.len(), 256);
        assert_eq!(ashes.categories[255], [255]);
        refused(with_hits(hits(257)), "too many category lists");
    }

    #[test]
    fn archive_load_refuses_indices_out_of_their_tables() {
        let json = file(
            json!([100, 100, 100, 0, { "kind": "Projectile", "categories": [112] }]),
            json!({ "hits": [0.5], "hitTimes": [0.6], "approximate": [0], "stamina": [10],
                    "earlyRolls": [0.8], "openingHits": [0.1], "openingStamina": [6] }),
            json!({ "ammo": { "Bone Arrow": [hit()] } }),
            json!({}),
        );
        let good = read(json).unwrap();
        let load = |file: &Ashes| Ashes::from_archive(&rkyv::to_bytes::<rkyv::rancor::Error>(file).unwrap());
        assert_eq!(load(&good).unwrap(), good);
        let refused = |change: &dyn Fn(&mut Ashes), why: &str| {
            let mut file = good.clone();
            change(&mut file);
            match load(&file) {
                Ok(_) => panic!("loaded, but should be refused ({why})"),
                Err(e) => assert!(e.contains(why), "refused for another reason: {e} (expected {why})"),
            }
        };
        let (hits, part_times) = (good.hits.len(), good.part_times.len());
        let past = |len: usize| ItemRange {
            start: len as u16,
            len: 1,
        };
        fn version(file: &mut Ashes) -> &mut SkillHits {
            file.skills[0].generic.as_mut().unwrap()
        }
        fn rare_part(file: &mut Ashes) -> &mut RareSkillPartTiming {
            file.part_timings[0].rare.as_deref_mut().unwrap()
        }
        refused(
            &|f| f.hits[0].kind = Some(1),
            "AshHit::kind (hit_kinds): index 1 out of range (table length 1)",
        );
        refused(
            &|f| f.hits[0].categories = 2,
            "AshHit::categories (categories): index 2 out of range (table length 2)",
        );
        refused(&|f| f.follow_ups[0].hits = past(hits), "FollowUp::hits (hits)");
        refused(
            &|f| f.part_timings[0].hits = past(part_times),
            "SkillPartTiming::hits (part_times)",
        );
        refused(
            &|f| f.part_timings[0].hit_times = past(1),
            "SkillPartTiming::hit_times (part_hit_times): range 1..2",
        );
        refused(
            &|f| f.part_timings[0].approximate = past(1),
            "SkillPartTiming::approximate (part_approximate)",
        );
        refused(
            &|f| f.part_timings[0].stamina = past(2),
            "SkillPartTiming::stamina (part_stamina): range 2..3",
        );
        refused(
            &|f| rare_part(f).early_rolls = past(part_times),
            "RareSkillPartTiming::early_rolls (part_times)",
        );
        refused(
            &|f| rare_part(f).opening_hits = past(part_times),
            "RareSkillPartTiming::opening_hits (part_times)",
        );
        refused(
            &|f| rare_part(f).opening_stamina = past(2),
            "RareSkillPartTiming::opening_stamina (part_stamina)",
        );
        refused(&|f| version(f).main = past(hits), "SkillHits::main (hits)");
        refused(
            &|f| version(f).follow_ups = past(1),
            "SkillHits::follow_ups (follow_ups): range 1..2",
        );
        refused(
            &|f| version(f).rare.as_mut().unwrap().ammo[0] = past(hits),
            "RareSkillHits::ammo (hits)",
        );
        refused(
            &|f| version(f).timing[0].timing = 2,
            "TimedPart::timing (part_timings): index 2 out of range (table length 2)",
        );
        refused(
            &|f| version(f).timing[0].label = 2,
            "TimedPart::label (part_labels): index 2 out of range (table length 2)",
        );
    }

    #[test]
    fn refuses_false_flags() {
        for flag in ["noTwoHandBonus", "tick", "fixed", "critical", "uncounted", "notCounted", "instead"] {
            refused(with_details(json!({ flag: false })), &format!("{flag}: false"));
        }
        refused(
            with_part(json!({ "hits": [], "earlyRollStaysOpen": false })),
            "earlyRollStaysOpen: false",
        );
        refused(
            file(hit(), part(), json!({ "weaponBuff": false }), json!({})),
            "weaponBuff: false",
        );
        refused(
            file(hit(), part(), json!({}), json!({ "weaponBuff": false })),
            "weaponBuff: false",
        );
    }

    #[test]
    fn refuses_empty_lists_and_maps() {
        refused(with_details(json!({})), "empty details");
        for list in ["flat", "buff", "damageRates", "categories"] {
            refused(with_details(json!({ list: [] })), &format!("empty {list}"));
        }
        for list in [
            "hitTimes",
            "approximate",
            "stamina",
            "earlyRolls",
            "openingHits",
            "openingStamina",
        ] {
            refused(with_part(json!({ "hits": [0.5], list: [] })), &format!("empty {list}"));
        }
        refused(file(hit(), part(), json!({ "ammo": {} }), json!({})), "empty ammo");
        refused(
            file(hit(), part(), json!({ "extraHits": {} }), json!({})),
            "empty extraHits",
        );
        refused(file(hit(), part(), json!({ "timing": {} }), json!({})), "empty timing");
        refused(
            file(hit(), part(), json!({ "timing": { "0": {} } }), json!({})),
            "empty timing for animation range 0",
        );
        refused(
            file(hit(), part(), json!({}), json!({ "classes": {} })),
            "empty classes",
        );
        refused(file(hit(), part(), json!({}), json!({ "unique": {} })), "empty unique");
    }

    #[test]
    fn refuses_what_the_types_cant_hold() {
        refused(with_details(json!({ "categories": [112.5] })), "u16");
        refused(with_part(json!({ "hits": [0.5], "approximate": [1.5] })), "u8");
        refused(
            file(hit(), part(), json!({ "timing": { "02": { "": part() } } }), json!({})),
            "animation range",
        );
        let mut json = file(hit(), part(), json!({}), json!({}));
        json["weapons"]["Dagger"]["types"] = json!([3]);
        refused(json, "invalid length 1");
        let mut json = file(hit(), part(), json!({}), json!({}));
        json["weapons"]["Dagger"].as_object_mut().unwrap().remove("skillRange");
        refused(json, "missing field `skillRange`");
    }
}

#[cfg(test)]
mod enemies_json_tests {
    use super::*;
    use serde_json::{json, Value};

    /// An enemy with every field set but the role flags, types and stance note
    fn enemy() -> Value {
        json!({
            "name": "Grafted Scion [Boss]", "npcParamIds": [46900008, 46900009], "hp": 2596, "stance": 80.0,
            "defense": [107.9, 107.9, 107.9, 107.9, 107.9],
            "negation": [0.0, -10.0, 0.0, 0.0, 20.0, 20.0, 20.0, 20.0],
            "ngPlus": { "hp": 4791.162, "defense": [127.1, 127.1, 127.1, 127.1, 127.1], "radahnHpRate": 1.051282 },
            "criticalEffects": { "Riposte": { "damageRate": 0.7, "to": 240 }, "Backstab": { "damageRate": 0.7, "to": 180 } },
            "stanceDamageRate": 0.2, "weakPartDamageRate": 2.5, "hpBurnDamageRate": 0.35,
            "ripostes": ["Riposte", "Small Riposte"],
            "riposteNotes": { "Small Riposte": "when they fall from their mount" },
        })
    }

    /// A file of one area with these enemies
    fn file(enemies: Vec<Value>) -> Value {
        json!({ "areas": [{
            "name": "Chapel of Anticipation", "region": "Limgrave",
            "defense": [100.0, 100.0, 100.0, 100.0, 100.0], "ngPlusDefense": [107.9, 107.9, 107.9, 107.9, 107.9],
            "dlc": true, "enemies": enemies,
        }] })
    }

    fn with(changes: Value) -> Value {
        let mut enemy = enemy();
        for (key, value) in changes.as_object().unwrap() {
            match value {
                Value::Null => enemy.as_object_mut().unwrap().remove(key),
                value => enemy.as_object_mut().unwrap().insert(key.clone(), value.clone()),
            };
        }
        file(vec![enemy])
    }

    fn read(json: Value) -> Result<EnemiesFile, String> {
        serde_json::from_value::<EnemiesFile>(json).map_err(|e| e.to_string())
    }

    /// The file's numbers as f64s, so 100 and 100.0 compare the same
    fn numbers_as_f64(value: Value) -> Value {
        match value {
            Value::Number(n) => json!(n.as_f64().unwrap()),
            Value::Array(items) => Value::Array(items.into_iter().map(numbers_as_f64).collect()),
            Value::Object(map) => Value::Object(map.into_iter().map(|(k, v)| (k, numbers_as_f64(v))).collect()),
            other => other,
        }
    }

    fn refused(json: Value, why: &str) {
        match read(json) {
            Ok(_) => panic!("read, but should be refused ({why})"),
            Err(e) => assert!(e.contains(why), "refused for another reason: {e} (expected {why})"),
        }
    }

    #[test]
    fn reads_and_writes_back_the_same() {
        let json = file(vec![
            enemy(),
            json!({ "name": "Wolf", "npcParamIds": [1], "hp": 100, "stance": -1.0, "defense": [100.0, 100.0, 100.0, 100.0, 100.0],
                    "negation": [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], "types": ["death", "dragon"], "friendly": true,
                    "stanceNote": "Some can't be stance broken.", "ripostes": [] }),
            json!({ "name": "Wolf", "npcParamIds": [2], "hp": 100, "stance": 0.0, "defense": [100.0, 100.0, 100.0, 100.0, 100.0],
                    "negation": [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], "boss": true, "ripostes": [] }),
            json!({ "name": "Wolf", "npcParamIds": [3], "hp": 100, "stance": 1.0, "defense": [100.0, 100.0, 100.0, 100.0, 100.0],
                    "negation": [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0], "neutral": true, "ripostes": [] }),
        ]);
        let enemies = read(json.clone()).unwrap();
        let back = serde_json::to_value(&enemies).unwrap();
        assert_eq!(numbers_as_f64(back), numbers_as_f64(json));
        // Each distinct name, defense set and riposte list once
        assert_eq!(enemies.names.len(), 2);
        assert_eq!(enemies.defenses.len(), 3);
        assert_eq!(enemies.ripostes.len(), 2);
        let wolves = &enemies.areas[0].enemies[1..];
        assert_eq!(
            wolves.iter().map(|e| e.role).collect::<Vec<_>>(),
            [EnemyRole::Friendly, EnemyRole::Boss, EnemyRole::Neutral]
        );
        assert_eq!(
            wolves.iter().map(|e| e.stance).collect::<Vec<_>>(),
            [None, Some(0), Some(1)]
        );
        assert_eq!(wolves[0].types.list(), [EnemyType::Death, EnemyType::Dragon]);
        // And the archive gives the same file back
        let bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&enemies).unwrap();
        assert_eq!(EnemiesFile::from_archive(&bytes).unwrap(), enemies);
    }

    #[test]
    fn refuses_what_it_cant_hold() {
        refused(with(json!({ "boss": true, "neutral": true })), "both Boss and Neutral");
        refused(
            with(json!({ "neutral": true, "friendly": true })),
            "both Neutral and Friendly",
        );
        refused(with(json!({ "boss": false })), "boss: false");
        refused(with(json!({ "friendly": false })), "friendly: false");
        refused(with(json!({ "stance": -2.0 })), "stance: -2");
        refused(with(json!({ "stance": 80.5 })), "stance: 80.5");
        refused(with(json!({ "stance": -0.0 })), "stance: -0");
        refused(with(json!({ "types": [] })), "empty types");
        refused(with(json!({ "types": ["dragon", "death"] })), "not in the order");
        refused(with(json!({ "types": ["death", "death"] })), "not in the order");
        refused(
            with(json!({ "defense": [100.0, 100.0, 100.0, 100.0] })),
            "4 defenses (5 expected)",
        );
        refused(
            with(json!({ "negation": [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0] })),
            "7 negations (8 expected)",
        );
        refused(
            with(json!({ "defense": [100.05, 100.0, 100.0, 100.0, 100.0] })),
            "100.05 can't be stored exactly",
        );
        refused(
            with(json!({ "negation": [-0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0] })),
            "-0 can't be stored exactly",
        );
        refused(with(json!({ "hp": 2596.5 })), "invalid type");
        refused(with(json!({ "npcParamIds": [-1] })), "invalid value");
        refused(
            with(json!({ "ngPlus": { "hp": 4791.1625, "defense": [127.1, 127.1, 127.1, 127.1, 127.1] } })),
            "ngPlus.hp: 4791.1625",
        );
        refused(
            with(json!({ "ngPlus": { "hp": -0.0, "defense": [127.1, 127.1, 127.1, 127.1, 127.1] } })),
            "ngPlus.hp: -0",
        );
        refused(
            with(
                json!({ "ngPlus": { "hp": 1.0, "defense": [127.1, 127.1, 127.1, 127.1, 127.1], "radahnHpRate": 1.0512825 } }),
            ),
            "radahnHpRate: 1.0512825",
        );
        refused(
            with(json!({ "ngPlus": { "hp": 1.0, "defense": [127.1, 127.1, 127.1, 127.1] } })),
            "ngPlus: 4 defenses",
        );
        refused(with(json!({ "stanceDamageRate": 0.205 })), "stanceDamageRate: 0.205");
        refused(with(json!({ "hpBurnDamageRate": -0.0 })), "hpBurnDamageRate: -0");
        refused(with(json!({ "criticalEffects": {} })), "empty criticalEffects");
        refused(with(json!({ "riposteNotes": {} })), "empty riposteNotes");
        let mut json = with(json!({}));
        json["areas"][0]["dlc"] = json!(false);
        refused(json, "dlc: false");
    }

    #[test]
    fn archive_load_refuses_indices_out_of_their_tables() {
        let good = read(with(json!({}))).unwrap();
        let load =
            |file: &EnemiesFile| EnemiesFile::from_archive(&rkyv::to_bytes::<rkyv::rancor::Error>(file).unwrap());
        assert_eq!(load(&good).unwrap(), good);
        let refused = |change: &dyn Fn(&mut EnemiesFile), why: &str| {
            let mut file = good.clone();
            change(&mut file);
            match load(&file) {
                Ok(_) => panic!("loaded, but should be refused ({why})"),
                Err(e) => assert!(e.contains(why), "refused for another reason: {e} (expected {why})"),
            }
        };
        fn enemy(file: &mut EnemiesFile) -> &mut Enemy {
            &mut file.areas[0].enemies[0]
        }
        fn rare(file: &mut EnemiesFile) -> &mut RareEnemy {
            enemy(file).rare.as_mut().unwrap()
        }
        refused(
            &|f| enemy(f).name = 1,
            "Enemy::name (names): index 1 out of range (table length 1)",
        );
        refused(&|f| enemy(f).defense = 3, "Enemy::defense (defenses): index 3");
        refused(
            &|f| enemy(f).ng_plus.as_mut().unwrap().defense = 3,
            "EnemyNgPlus::defense (defenses): index 3",
        );
        refused(&|f| f.areas[0].defense = 3, "EnemyArea::defense (defenses): index 3");
        refused(
            &|f| f.areas[0].ng_plus_defense = 3,
            "EnemyArea::ng_plus_defense (defenses): index 3",
        );
        refused(&|f| enemy(f).negation = 1, "Enemy::negation (negations): index 1");
        refused(
            &|f| enemy(f).npc_param_ids = ItemRange { start: 1, len: 2 },
            "Enemy::npc_param_ids (npc_param_ids): range 1..3",
        );
        refused(&|f| enemy(f).ripostes = 1, "Enemy::ripostes (ripostes): index 1");
        refused(&|f| enemy(f).types = EnemyTypes(16), "Enemy::types (bits): index 16");
        refused(
            &|f| rare(f).critical_effects = Some(1),
            "RareEnemy::critical_effects (critical_effects): index 1",
        );
        refused(
            &|f| rare(f).stance_note = Some(0),
            "RareEnemy::stance_note (stance_notes): index 0",
        );
        refused(
            &|f| rare(f).riposte_notes = Some(1),
            "RareEnemy::riposte_notes (riposte_notes): index 1",
        );
    }

    #[test]
    fn archive_refuses_ng_plus_marked_none_with_fields_set() {
        use crate::archive::StoredNgPlus;
        #[derive(rkyv::Archive, rkyv::Serialize)]
        struct Raw(StoredNgPlus);
        #[derive(rkyv::Archive, rkyv::Deserialize, Debug)]
        #[rkyv(archived = ArchivedStored)]
        struct Stored(#[rkyv(with = crate::archive::NgPlusStored)] Option<EnemyNgPlus>);
        let read = |stored: StoredNgPlus| {
            let bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&Raw(stored)).unwrap();
            // SAFETY: Raw and Stored archive the same bytes (an ArchivedStoredNgPlus)
            let archived = unsafe { rkyv::access_unchecked::<ArchivedStored>(&bytes) };
            rkyv::deserialize::<Stored, rkyv::rancor::Error>(archived).map(|s| s.0)
        };
        let none = StoredNgPlus {
            hp: u32::MAX,
            radahn_hp_rate: u32::MAX,
            defense: 0,
        };
        assert_eq!(read(none).unwrap(), None);
        assert!(read(StoredNgPlus { defense: 1, ..none }).is_err());
        assert!(read(StoredNgPlus {
            radahn_hp_rate: 0,
            ..none
        })
        .is_err());
        assert_eq!(
            read(StoredNgPlus {
                hp: 1500,
                radahn_hp_rate: u32::MAX,
                defense: 2
            })
            .unwrap(),
            Some(EnemyNgPlus {
                hp: 1.5,
                defense: 2,
                radahn_hp_rate: None
            })
        );
    }
}
