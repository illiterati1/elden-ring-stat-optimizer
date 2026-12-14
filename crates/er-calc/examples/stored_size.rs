//! Spike: where the archived (.rkyv) bytes go, by field, from a serde walk that mirrors rkyv's layout.
//!
//! - A record's fixed part (size_of its archived type) is counted where it's stored out of line:
//!   as a list item, map value or shared table → row "Struct (records)". Fields inside it cost
//!   nothing more unless they have out-of-line data.
//! - Out-of-line data: list contents (items × item size) → row "<field>[]"; keyed tables
//!   (ByType/ByAttribute, stored sparse) → "<field>{}"; IndexMaps (entries + hash table, estimated)
//!   → "<field>{}"; strings longer than 8 bytes → "<field> (text)".
//! - Shared weapon parts (Arc) count once per distinct value.
//!
//! Totals are checked against the real files in /tmp/rkyv-spike (written by the rkyv_sizes example).
//!
//! cargo run --release -p er-calc --example stored_size

use er_calc::archive::{StoredRareStepTiming, StoredStepTiming};
use er_calc::optimizer::build::attack::{CriticalEffect, HpDamage, SkillUpkeep};
use er_calc::optimizer::build::buffs::BuffEffect;
use er_calc::requests::data::*;
use er_calc::weapon::*;
use serde::ser::{self, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::mem::size_of;

#[derive(Debug)]
struct E(String);
impl fmt::Display for E {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for E {}
impl ser::Error for E {
    fn custom<T: fmt::Display>(msg: T) -> Self {
        E(msg.to_string())
    }
}

/// A serialized value as rkyv would hold it inline: size, alignment, and the struct it is
const fn v(size: usize, align: usize) -> Val {
    Val {
        size,
        align,
        name: None,
    }
}
#[derive(Clone, Copy)]
struct Val {
    size: usize,
    align: usize,
    name: Option<&'static str>,
}

const SHARED: [&str; 5] = [
    "Weapon.reinforce",
    "Weapon.statusAttack",
    "Weapon.calcCorrectGraphs",
    "Weapon.attackElementCorrect",
    "Weapon.scalingTiers",
];
const KEYED_KEYS: [&str; 17] = [
    "0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "str", "dex", "int", "fai", "arc",
];

struct Sizer {
    path: String,
    /// row → (items, bytes)
    rows: BTreeMap<String, (usize, usize)>,
    sizes: HashMap<&'static str, (usize, usize)>,
    hit: &'static str,
    seen_shared: HashSet<String>,
    missing: HashSet<&'static str>,
}

fn round_up(n: usize, align: usize) -> usize {
    n.div_ceil(align.max(1)) * align.max(1)
}

impl Sizer {
    fn add(&mut self, row: String, items: usize, bytes: usize) {
        let r = self.rows.entry(row).or_default();
        r.0 += items;
        r.1 += bytes;
    }
    fn named(&mut self, name: &'static str) -> Val {
        let name = if name == "Hit" { self.hit } else { name };
        match self.sizes.get(name) {
            Some(&(size, align)) => Val {
                size,
                align,
                name: Some(name),
            },
            None => {
                self.missing.insert(name);
                Val {
                    size: 0,
                    align: 1,
                    name: Some(name),
                }
            }
        }
    }
    fn at<T: ?Sized + Serialize>(&mut self, path: String, value: &T) -> Result<Val, E> {
        let saved = std::mem::replace(&mut self.path, path);
        let result = value.serialize(&mut *self);
        self.path = saved;
        result
    }
    /// Items stored out of line, together: struct items count as "<Struct> (records)"
    fn items(&mut self, row: String, items: &[Val]) {
        let Some(first) = items.first() else { return };
        let stride = round_up(first.size, first.align);
        let row = match first.name {
            Some(name) => format!("{name} (records)"),
            None => row,
        };
        self.add(row, items.len(), stride * items.len());
    }
}

struct Compound<'a> {
    s: &'a mut Sizer,
    base: String,
    kind: Kind,
    vals: Vec<Val>,
    keys: Vec<String>,
}
enum Kind {
    Seq,
    Tuple,
    Map,
    Fixed(Val),
}

/// Captures a map key as text
struct KeyText;
impl ser::Serializer for KeyText {
    type Ok = String;
    type Error = E;
    type SerializeSeq = ser::Impossible<String, E>;
    type SerializeTuple = ser::Impossible<String, E>;
    type SerializeTupleStruct = ser::Impossible<String, E>;
    type SerializeTupleVariant = ser::Impossible<String, E>;
    type SerializeMap = ser::Impossible<String, E>;
    type SerializeStruct = ser::Impossible<String, E>;
    type SerializeStructVariant = ser::Impossible<String, E>;
    fn serialize_str(self, v: &str) -> Result<String, E> {
        Ok(v.to_string())
    }
    fn serialize_u32(self, v: u32) -> Result<String, E> {
        Ok(v.to_string())
    }
    fn serialize_u64(self, v: u64) -> Result<String, E> {
        Ok(v.to_string())
    }
    fn serialize_i32(self, v: i32) -> Result<String, E> {
        Ok(v.to_string())
    }
    fn serialize_i64(self, v: i64) -> Result<String, E> {
        Ok(v.to_string())
    }
    fn serialize_u8(self, v: u8) -> Result<String, E> {
        Ok(v.to_string())
    }
    fn serialize_bool(self, _: bool) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_i8(self, _: i8) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_i16(self, _: i16) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_u16(self, _: u16) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_f32(self, _: f32) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_f64(self, _: f64) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_char(self, _: char) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_bytes(self, _: &[u8]) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_none(self) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_some<T: ?Sized + Serialize>(self, _: &T) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_unit(self) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_unit_variant(self, _: &'static str, _: u32, v: &'static str) -> Result<String, E> {
        Ok(v.into())
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(self, _: &'static str, v: &T) -> Result<String, E> {
        v.serialize(self)
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        _: &T,
    ) -> Result<String, E> {
        Err(E("key".into()))
    }
    fn serialize_seq(self, _: Option<usize>) -> Result<Self::SerializeSeq, E> {
        Err(E("key".into()))
    }
    fn serialize_tuple(self, _: usize) -> Result<Self::SerializeTuple, E> {
        Err(E("key".into()))
    }
    fn serialize_tuple_struct(self, _: &'static str, _: usize) -> Result<Self::SerializeTupleStruct, E> {
        Err(E("key".into()))
    }
    fn serialize_tuple_variant(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        _: usize,
    ) -> Result<Self::SerializeTupleVariant, E> {
        Err(E("key".into()))
    }
    fn serialize_map(self, _: Option<usize>) -> Result<Self::SerializeMap, E> {
        Err(E("key".into()))
    }
    fn serialize_struct(self, _: &'static str, _: usize) -> Result<Self::SerializeStruct, E> {
        Err(E("key".into()))
    }
    fn serialize_struct_variant(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        _: usize,
    ) -> Result<Self::SerializeStructVariant, E> {
        Err(E("key".into()))
    }
}

impl Compound<'_> {
    fn element<T: ?Sized + Serialize>(&mut self, path: String, v: &T) -> Result<(), E> {
        let val = self.s.at(path, v)?;
        self.vals.push(val);
        Ok(())
    }
    fn finish(self) -> Result<Val, E> {
        match self.kind {
            Kind::Fixed(val) => Ok(val),
            Kind::Tuple => {
                let align = self.vals.iter().map(|v| v.align).max().unwrap_or(1);
                let mut size = 0;
                for v in &self.vals {
                    size = round_up(size, v.align) + v.size;
                }
                Ok(v(round_up(size, align), align))
            }
            Kind::Seq => {
                self.s.items(format!("{}[]", self.base), &self.vals);
                Ok(v(8, 4))
            }
            Kind::Map => {
                let keyed = self.keys.iter().all(|k| KEYED_KEYS.contains(&k.as_str()));
                let row = format!("{}{{}}", self.base);
                if keyed {
                    // sparse: (u8 key, value) entries
                    let Some(first) = self.vals.first().copied() else {
                        return Ok(v(8, 4));
                    };
                    let entry = round_up(1, first.align) + first.size;
                    let entry = round_up(entry, first.align);
                    self.s.add(row, self.vals.len(), entry * self.vals.len());
                    Ok(v(8, 4))
                } else {
                    // IndexMap: (key string, value) entries + a swiss table of u32 indexes
                    let n = self.vals.len();
                    let value = self.vals.first().copied().unwrap_or(v(0, 1));
                    let entry = round_up(8 + round_up(0, value.align) + value.size, value.align.max(4));
                    let capacity = (n * 8).div_ceil(7).next_power_of_two().max(n);
                    let table = capacity * 5 + 16;
                    let text: usize = self.keys.iter().map(|k| if k.len() > 8 { k.len() } else { 0 }).sum();
                    self.s.add(row.clone(), n, entry * n + table);
                    if text > 0 {
                        self.s.add(format!("{row} key text"), n, text);
                    }
                    if let Some(name) = value.name {
                        // the values' own records are inside the entries; count them under the struct
                        let bytes = value.size * n;
                        self.s.add(format!("{name} (records)"), n, bytes);
                        self.s.rows.get_mut(&row).unwrap().1 -= bytes;
                    }
                    Ok(v(8, 4))
                }
            }
        }
    }
}

macro_rules! compound_impls {
    ($($trait:ident :: $method:ident),*) => {$(
        impl ser::$trait for Compound<'_> {
            type Ok = Val;
            type Error = E;
            fn $method<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), E> {
                let path = match self.kind {
                    Kind::Seq => format!("{}[]", self.base),
                    _ => format!("{}.{}", self.base, self.vals.len()),
                };
                self.element(path, value)
            }
            fn end(self) -> Result<Val, E> {
                self.finish()
            }
        }
    )*};
}
compound_impls!(
    SerializeSeq::serialize_element,
    SerializeTuple::serialize_element,
    SerializeTupleStruct::serialize_field,
    SerializeTupleVariant::serialize_field
);

impl ser::SerializeMap for Compound<'_> {
    type Ok = Val;
    type Error = E;
    fn serialize_key<T: ?Sized + Serialize>(&mut self, k: &T) -> Result<(), E> {
        self.keys.push(k.serialize(KeyText).unwrap_or_default());
        Ok(())
    }
    fn serialize_value<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), E> {
        let path = match self.kind {
            Kind::Fixed(_) => format!("{}.{}", self.base, self.keys.last().cloned().unwrap_or_default()),
            _ => format!("{}{{}}", self.base),
        };
        self.element(path, value)
    }
    fn end(self) -> Result<Val, E> {
        self.finish()
    }
}

fn struct_field<T: ?Sized + Serialize>(c: &mut Compound, key: &'static str, value: &T) -> Result<(), E> {
    let path = format!("{}.{key}", c.base);
    if SHARED.contains(&path.as_str()) {
        let content = serde_json::to_string(value).map_err(|e| E(e.to_string()))?;
        if !c.s.seen_shared.insert(format!("{path}={content}")) {
            return Ok(()); // already stored: this weapon just points at it
        }
        let val = c.s.at(path.clone(), value)?;
        c.s.add(format!("{path} (shared, inline part)"), 1, val.size);
        return Ok(());
    }
    c.s.at(path, value)?;
    Ok(())
}
impl ser::SerializeStruct for Compound<'_> {
    type Ok = Val;
    type Error = E;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, key: &'static str, value: &T) -> Result<(), E> {
        struct_field(self, key, value)
    }
    fn end(self) -> Result<Val, E> {
        self.finish()
    }
}
impl ser::SerializeStructVariant for Compound<'_> {
    type Ok = Val;
    type Error = E;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, key: &'static str, value: &T) -> Result<(), E> {
        struct_field(self, key, value)
    }
    fn end(self) -> Result<Val, E> {
        self.finish()
    }
}

impl<'a> ser::Serializer for &'a mut Sizer {
    type Ok = Val;
    type Error = E;
    type SerializeSeq = Compound<'a>;
    type SerializeTuple = Compound<'a>;
    type SerializeTupleStruct = Compound<'a>;
    type SerializeTupleVariant = Compound<'a>;
    type SerializeMap = Compound<'a>;
    type SerializeStruct = Compound<'a>;
    type SerializeStructVariant = Compound<'a>;

    fn serialize_bool(self, _: bool) -> Result<Val, E> {
        Ok(v(1, 1))
    }
    fn serialize_i8(self, _: i8) -> Result<Val, E> {
        Ok(v(1, 1))
    }
    fn serialize_i16(self, _: i16) -> Result<Val, E> {
        Ok(v(2, 2))
    }
    fn serialize_i32(self, _: i32) -> Result<Val, E> {
        Ok(v(4, 4))
    }
    fn serialize_i64(self, _: i64) -> Result<Val, E> {
        Ok(v(8, 8))
    }
    fn serialize_u8(self, _: u8) -> Result<Val, E> {
        Ok(v(1, 1))
    }
    fn serialize_u16(self, _: u16) -> Result<Val, E> {
        Ok(v(2, 2))
    }
    fn serialize_u32(self, _: u32) -> Result<Val, E> {
        Ok(v(4, 4))
    }
    // usize/u64 archive as 4 bytes in rkyv's default (32-bit) layout for usize; u64 fields are rare
    fn serialize_u64(self, _: u64) -> Result<Val, E> {
        Ok(v(4, 4))
    }
    fn serialize_f32(self, _: f32) -> Result<Val, E> {
        Ok(v(4, 4))
    }
    fn serialize_f64(self, _: f64) -> Result<Val, E> {
        Ok(v(8, 8))
    }
    fn serialize_char(self, _: char) -> Result<Val, E> {
        Ok(v(4, 4))
    }
    fn serialize_str(self, s: &str) -> Result<Val, E> {
        if s.len() > 8 {
            let row = format!("{} (text)", self.path);
            self.add(row, 1, s.len());
        }
        Ok(v(8, 4))
    }
    fn serialize_bytes(self, b: &[u8]) -> Result<Val, E> {
        let row = format!("{} (bytes)", self.path);
        self.add(row, 1, b.len());
        Ok(v(8, 4))
    }
    // Option: in lists only for curves (NaN holes), as plain f64
    fn serialize_none(self) -> Result<Val, E> {
        Ok(v(8, 8))
    }
    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<Val, E> {
        value.serialize(self)
    }
    fn serialize_unit(self) -> Result<Val, E> {
        Ok(v(0, 1))
    }
    fn serialize_unit_struct(self, name: &'static str) -> Result<Val, E> {
        Ok(self.named(name))
    }
    fn serialize_unit_variant(self, name: &'static str, _: u32, _: &'static str) -> Result<Val, E> {
        Ok(self.named(name))
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(self, name: &'static str, value: &T) -> Result<Val, E> {
        let path = self.path.clone();
        self.at(path, value)?;
        Ok(self.named(name))
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        name: &'static str,
        _: u32,
        variant: &'static str,
        value: &T,
    ) -> Result<Val, E> {
        self.at(format!("{name}::{variant}"), value)?;
        Ok(self.named(name))
    }
    fn serialize_seq(self, _: Option<usize>) -> Result<Compound<'a>, E> {
        let base = self.path.clone();
        Ok(Compound {
            s: self,
            base,
            kind: Kind::Seq,
            vals: vec![],
            keys: vec![],
        })
    }
    fn serialize_tuple(self, _: usize) -> Result<Compound<'a>, E> {
        let base = self.path.clone();
        Ok(Compound {
            s: self,
            base,
            kind: Kind::Tuple,
            vals: vec![],
            keys: vec![],
        })
    }
    fn serialize_tuple_struct(self, name: &'static str, _: usize) -> Result<Compound<'a>, E> {
        let val = self.named(name);
        Ok(Compound {
            s: self,
            base: name.into(),
            kind: Kind::Fixed(val),
            vals: vec![],
            keys: vec![],
        })
    }
    fn serialize_tuple_variant(
        self,
        name: &'static str,
        _: u32,
        variant: &'static str,
        _: usize,
    ) -> Result<Compound<'a>, E> {
        let val = self.named(name);
        Ok(Compound {
            s: self,
            base: format!("{name}::{variant}"),
            kind: Kind::Fixed(val),
            vals: vec![],
            keys: vec![],
        })
    }
    fn serialize_map(self, _: Option<usize>) -> Result<Compound<'a>, E> {
        if self.path == "Buff.effects[]" {
            // BuffDataEffect has a #[serde(flatten)] field, so serde writes it as a map
            let val = self.named("BuffDataEffect");
            return Ok(Compound {
                s: self,
                base: "BuffDataEffect".into(),
                kind: Kind::Fixed(val),
                vals: vec![],
                keys: vec![],
            });
        }
        let base = self.path.clone();
        Ok(Compound {
            s: self,
            base,
            kind: Kind::Map,
            vals: vec![],
            keys: vec![],
        })
    }
    fn serialize_struct(self, name: &'static str, _: usize) -> Result<Compound<'a>, E> {
        let val = self.named(name);
        Ok(Compound {
            s: self,
            base: name.into(),
            kind: Kind::Fixed(val),
            vals: vec![],
            keys: vec![],
        })
    }
    fn serialize_struct_variant(
        self,
        name: &'static str,
        _: u32,
        variant: &'static str,
        _: usize,
    ) -> Result<Compound<'a>, E> {
        let val = self.named(name);
        Ok(Compound {
            s: self,
            base: format!("{name}::{variant}"),
            kind: Kind::Fixed(val),
            vals: vec![],
            keys: vec![],
        })
    }
}

macro_rules! sizes {
    ($($t:ty),* $(,)?) => {{
        let mut m = HashMap::new();
        $(
            let name = stringify!($t).rsplit("::").next().unwrap();
            m.insert(name, (size_of::<rkyv::Archived<$t>>(), std::mem::align_of::<rkyv::Archived<$t>>()));
        )*
        m
    }};
}

fn main() {
    let mut sizes = sizes!(
        Weapon,
        WeaponReinforce,
        WeaponLevelOverride,
        AmmoShots,
        Correct,
        EnemyType,
        EnemyTypeRates,
        Curve,
        MotionValue,
        HitOwnAttack,
        Cancels,
        Landing,
        RareStepTiming,
        Attack,
        LeftHandRow,
        PooledMoveset,
        MovesetsFile,
        BuffKind,
        ArmorSlot,
        BuffType,
        HpRange,
        BuffDataEffect,
        Buff,
        AmmoClass,
        AmmoWeaponBonus,
        AmmoGroup,
        AshOfWar,
        AshWeapon,
        Hands,
        SkillButton,
        FollowUp,
        ExtraHit,
        SkillPartTiming,
        SkillHits,
        Skill,
        Ashes,
        Enemy,
        RareEnemy,
        EnemyArea,
        EnemiesFile,
        BuffEffect,
        SkillUpkeep,
        CriticalEffect,
        HpDamage,
        er_calc::optimizer::defense::PhysicalType,
        er_calc::attributes::Attribute,
        er_calc::optimizer::build::buffs::Hand,
    );
    sizes.insert(
        "StepTiming",
        (
            size_of::<rkyv::Archived<StoredStepTiming>>(),
            std::mem::align_of::<rkyv::Archived<StoredStepTiming>>(),
        ),
    );
    sizes.insert(
        "MovesetHit",
        (
            size_of::<rkyv::Archived<MovesetHit>>(),
            std::mem::align_of::<rkyv::Archived<MovesetHit>>(),
        ),
    );
    sizes.insert(
        "AshHit",
        (
            size_of::<rkyv::Archived<AshHit>>(),
            std::mem::align_of::<rkyv::Archived<AshHit>>(),
        ),
    );

    let read = |f: &str| std::fs::read_to_string(format!("data/game/{f}")).unwrap();
    let files = GameDataFiles {
        regulation: read("regulation-vanilla-v1.17.js"),
        movesets: read("movesets.json"),
        buffs: read("buffs.json"),
        ammo: read("ammo.json"),
        ashes: read("ashes.json"),
        buffable: read("buffable.json"),
        enemies: read("enemies.json"),
    };
    let data = GameData::from_json(&files).unwrap();
    let parts: [(&str, &dyn erased::Ser, &'static str); 7] = [
        ("weapons", &data.weapons, "MovesetHit"),
        ("movesets", &data.movesets, "MovesetHit"),
        ("ashes", &data.ashes, "AshHit"),
        ("enemies", &data.enemies, "MovesetHit"),
        ("buffs", &data.buffs, "MovesetHit"),
        ("ammo", &data.ammo, "MovesetHit"),
        ("buffable", &data.buffable, "MovesetHit"),
    ];
    let mut all: Vec<(String, usize, usize)> = vec![];
    let mut missing = HashSet::new();
    println!("# Stored size of the .rkyv files by field (spike, approach B)\n");
    println!("| file | estimated | actual | |\n|---|---|---|---|");
    let (mut est_total, mut act_total) = (0, 0);
    for (name, part, hit) in parts {
        let mut s = Sizer {
            path: name.into(),
            rows: BTreeMap::new(),
            sizes: sizes.clone(),
            hit,
            seen_shared: HashSet::new(),
            missing: HashSet::new(),
        };
        if name == "movesets" {
            // serializes as the JSON file, not as archived: counted from the archived layout
            s.rows = movesets_rows(&data.movesets);
        } else if name == "ashes" {
            s.rows = ashes_rows(&data.ashes);
        } else if name == "enemies" {
            s.rows = enemies_rows(&data.enemies);
        } else {
            part.run(&mut s).unwrap();
        }
        let est: usize = s.rows.values().map(|r| r.1).sum();
        let actual = std::fs::metadata(format!("/tmp/rkyv-spike/{name}.rkyv")).map_or(0, |m| m.len() as usize);
        println!(
            "| {name} | {est} | {actual} | {:+.1}% |",
            (est as f64 / actual as f64 - 1.0) * 100.0
        );
        est_total += est;
        act_total += actual;
        for (row, (items, bytes)) in s.rows {
            all.push((format!("{name}: {row}"), items, bytes));
        }
        missing.extend(s.missing);
    }
    println!(
        "| **total** | {est_total} | {act_total} | {:+.1}% |\n",
        (est_total as f64 / act_total as f64 - 1.0) * 100.0
    );
    if !missing.is_empty() {
        println!("Types without a size (counted as 0): {missing:?}\n");
    }
    all.sort_by_key(|entry| std::cmp::Reverse(entry.2));
    println!("| # | row | items | bytes | % of total | cumulative |\n|---|---|---|---|---|---|");
    let mut cumulative = 0;
    for (i, (row, items, bytes)) in all.iter().enumerate() {
        if *bytes == 0 {
            continue;
        }
        cumulative += bytes;
        println!(
            "| {} | `{row}` | {items} | {bytes} | {:.1}% | {:.1}% |",
            i + 1,
            *bytes as f64 * 100.0 / est_total as f64,
            cumulative as f64 * 100.0 / est_total as f64
        );
    }
}

/// The movesets file's archived bytes by field, from its archived records' sizes
fn movesets_rows(m: &MovesetsFile) -> BTreeMap<String, (usize, usize)> {
    use rkyv::Archived;
    let mut rows = BTreeMap::new();
    let mut add = |row: &str, items: usize, bytes: usize| {
        let r: &mut (usize, usize) = rows.entry(row.to_string()).or_default();
        r.0 += items;
        r.1 += bytes;
    };
    let text = |texts: &mut dyn Iterator<Item = &String>| -> (usize, usize) {
        let long: Vec<usize> = texts.map(|t| t.len()).filter(|&n| n > 8).collect();
        (long.len(), long.iter().sum())
    };
    add("(root)", 1, size_of::<Archived<MovesetsFile>>());
    // IndexMap: (key, value) entries + a swiss table of u32 indexes (estimated, as for other maps)
    let n = m.weapons.len();
    let entry = (8 + size_of::<Archived<PooledMoveset>>()).next_multiple_of(8);
    let capacity = (n * 8).div_ceil(7).next_power_of_two().max(n);
    add("weapons{} (entries + table)", n, entry * n + capacity * 5 + 16);
    let (k, b) = text(&mut m.weapons.keys());
    add("weapons{} key text", k, b);
    let attacks: usize = m
        .weapons
        .values()
        .flat_map(|w| [&w.one_handed_attacks, &w.two_handed_attacks])
        .map(|a| a.len())
        .sum();
    add(
        "PooledMoveset.{1h,2h}[] (Attack records)",
        attacks,
        attacks * size_of::<Archived<Attack>>(),
    );
    add("attack_names[]", m.attack_names.len(), m.attack_names.len() * 8);
    let (k, b) = text(&mut m.attack_names.iter());
    add("attack_names[] (text)", k, b);
    add("hit_kinds[]", m.hit_kinds.len(), m.hit_kinds.len() * 8);
    add("hit_lists[]", m.hit_lists.len(), m.hit_lists.len() * 2);
    add("hit_steps[]", m.hit_steps.len(), m.hit_steps.len() * 2);
    add(
        "MovesetHit (records)",
        m.hits.len(),
        m.hits.len() * size_of::<Archived<MovesetHit>>(),
    );
    let by_type = m
        .hits
        .iter()
        .filter(|h| matches!(h.motion_value, MotionValue::ByType(_)))
        .count();
    add("MovesetHit.motion_value by type (boxed [u8; 5])", by_type, by_type * 5);
    let own: Vec<&HitOwnAttack> = m.hits.iter().filter_map(|h| h.own_attack.as_deref()).collect();
    add(
        "HitOwnAttack (records)",
        own.len(),
        own.len() * size_of::<Archived<HitOwnAttack>>(),
    );
    let flat: usize = own.iter().filter_map(|o| o.flat.as_ref()).map(Vec::len).sum();
    add("HitOwnAttack.flat[]", flat, flat);
    let rates: usize = own
        .iter()
        .filter_map(|o| o.correct.as_ref())
        .flat_map(|c| c.0.iter().flatten())
        .flat_map(|a| a.0.iter().flatten())
        .filter(|c| matches!(c, Correct::Rate(_)))
        .count();
    add("HitOwnAttack.correct rates[]", rates, rates * 2);
    add("timing_lists[]", m.timing_lists.len(), m.timing_lists.len() * 2);
    add(
        "StepTiming (records)",
        m.steps.len(),
        m.steps.len() * size_of::<Archived<StoredStepTiming>>(),
    );
    // archived with the landing, if any
    let rare = m
        .steps
        .iter()
        .filter(|s| StoredStepTiming::from(*s).rare.is_some())
        .count();
    add(
        "RareStepTiming + landing (records)",
        rare,
        rare * size_of::<Archived<StoredRareStepTiming>>(),
    );
    add("hit_times[]", m.hit_times.len(), m.hit_times.len() * 2);
    add("hit_stamina[]", m.hit_stamina.len(), m.hit_stamina.len());
    add(
        "left_hand_tables[]",
        m.left_hand_tables.len(),
        m.left_hand_tables.len() * 8,
    );
    let rows_count: usize = m.left_hand_tables.iter().map(Vec::len).sum();
    add(
        "LeftHandRow (records)",
        rows_count,
        rows_count * size_of::<Archived<LeftHandRow>>(),
    );
    rows
}

/// An IndexMap's archived bytes: (key, value) entries + a swiss table of u32 indexes (estimated)
fn map_bytes(n: usize, value_size: usize) -> usize {
    if n == 0 {
        return 0;
    }
    let entry = (8 + value_size).next_multiple_of(8);
    let capacity = (n * 8).div_ceil(7).next_power_of_two().max(n);
    entry * n + capacity * 5 + 16
}

/// The enemies file's archived bytes by field, from its archived records' sizes
fn enemies_rows(f: &EnemiesFile) -> BTreeMap<String, (usize, usize)> {
    use rkyv::Archived;
    let mut rows = BTreeMap::new();
    let mut add = |row: &str, items: usize, bytes: usize| {
        let r: &mut (usize, usize) = rows.entry(row.to_string()).or_default();
        r.0 += items;
        r.1 += bytes;
    };
    fn text<'a>(texts: impl Iterator<Item = &'a String>) -> (usize, usize) {
        let long: Vec<usize> = texts.map(|t| t.len()).filter(|&n| n > 8).collect();
        (long.len(), long.iter().sum())
    }
    add("(root)", 1, size_of::<Archived<EnemiesFile>>());
    add(
        "EnemyArea (records)",
        f.areas.len(),
        f.areas.len() * size_of::<Archived<EnemyArea>>(),
    );
    let (k, b) = text(f.areas.iter().flat_map(|a| [&a.name, &a.region]));
    add("EnemyArea.{name,region} (text)", k, b);
    let enemies: Vec<&Enemy> = f.areas.iter().flat_map(|a| &a.enemies).collect();
    add(
        "Enemy (records)",
        enemies.len(),
        enemies.len() * size_of::<Archived<Enemy>>(),
    );
    let rare = enemies.iter().filter(|e| e.rare.is_some()).count();
    add("RareEnemy (records)", rare, rare * size_of::<Archived<RareEnemy>>());
    add("names[]", f.names.len(), f.names.len() * 8);
    let (k, b) = text(f.names.iter());
    add("names[] (text)", k, b);
    add("defenses[]", f.defenses.len(), f.defenses.len() * 10);
    add("negations[]", f.negations.len(), f.negations.len() * 16);
    add("npc_param_ids[]", f.npc_param_ids.len(), f.npc_param_ids.len() * 4);
    let riposte_items: usize = f.ripostes.iter().map(Vec::len).sum();
    add(
        "ripostes[][]",
        f.ripostes.len() + riposte_items,
        f.ripostes.len() * 8 + riposte_items * 8,
    );
    let effects: usize = f.critical_effects.iter().map(|m| m.len()).sum();
    add(
        "critical_effects[]{}",
        effects,
        f.critical_effects
            .iter()
            .map(|m| 8 + map_bytes(m.len(), size_of::<Archived<CriticalEffect>>()))
            .sum(),
    );
    let (k, b) = text(f.stance_notes.iter());
    add("stance_notes[] (text)", k, f.stance_notes.len() * 8 + b);
    add(
        "riposte_notes[]{}",
        f.riposte_notes.len(),
        f.riposte_notes
            .iter()
            .map(|m| 8 + map_bytes(m.len(), 8) + text(m.values()).1 + text(m.keys()).1)
            .sum(),
    );
    rows
}

/// The ashes file's archived bytes by field, from its archived records' sizes
fn ashes_rows(m: &Ashes) -> BTreeMap<String, (usize, usize)> {
    use rkyv::Archived;
    let mut rows = BTreeMap::new();
    let mut add = |row: &str, items: usize, bytes: usize| {
        let r: &mut (usize, usize) = rows.entry(row.to_string()).or_default();
        r.0 += items;
        r.1 += bytes;
    };
    fn text<'a>(texts: impl Iterator<Item = &'a String>) -> (usize, usize) {
        let long: Vec<usize> = texts.map(|t| t.len()).filter(|&n| n > 8).collect();
        (long.len(), long.iter().sum())
    }
    /// Boxed optional texts: the box's 8 byte string, and its text if long
    fn boxed_text<'a>(texts: impl Iterator<Item = &'a Option<String>>) -> (usize, usize) {
        let texts: Vec<&String> = texts.flatten().collect();
        (texts.len(), texts.len() * 8 + text(texts.into_iter()).1)
    }
    add("(root)", 1, size_of::<Archived<Ashes>>());
    add(
        "AshOfWar (records)",
        m.ashes.len(),
        m.ashes.len() * size_of::<Archived<AshOfWar>>(),
    );
    let (k, b) = text(m.ashes.iter().map(|a| &a.name));
    add("AshOfWar.name (text)", k, b);
    let mounts: usize = m.ashes.iter().map(|a| a.mounts.len() + a.affinities.len()).sum();
    add("AshOfWar.{mounts,affinities}[]", mounts, mounts);
    add(
        "weapons{} (entries + table)",
        m.weapons.len(),
        map_bytes(m.weapons.len(), size_of::<Archived<AshWeapon>>()),
    );
    let (k, b) = text(m.weapons.keys());
    add("weapons{} key text", k, b);
    let (k, b) = text(m.weapons.values().map(|w| &w.skill));
    add("AshWeapon.skill (text)", k, b);
    add(
        "skills{} (entries + table)",
        m.skills.len(),
        map_bytes(m.skills.len(), size_of::<Archived<Skill>>()),
    );
    let (k, b) = text(m.skills.keys());
    add("skills{} key text", k, b);
    let generic = m.skills.values().filter(|s| s.generic.is_some()).count();
    add(
        "Skill.generic (boxed SkillHits)",
        generic,
        generic * size_of::<Archived<SkillHits>>(),
    );
    let hits_size = size_of::<Archived<SkillHits>>();
    for (row, maps) in [
        (
            "Skill.classes{}",
            m.skills.values().map(|s| &s.classes).collect::<Vec<_>>(),
        ),
        ("Skill.unique{}", m.skills.values().map(|s| &s.unique).collect()),
    ] {
        let n: usize = maps.iter().map(|map| map.len()).sum();
        add(
            &format!("{row} (entries + table)"),
            n,
            maps.iter().map(|map| map_bytes(map.len(), hits_size)).sum(),
        );
        let (k, b) = text(maps.iter().flat_map(|map| map.keys()));
        add(&format!("{row} key text"), k, b);
    }
    let (k, b) = boxed_text(m.skills.values().flat_map(|s| [&s.note, &s.label]));
    add("Skill.{note,label} (boxed text)", k, b);
    let versions: Vec<&SkillHits> = m
        .skills
        .values()
        .flat_map(|s| s.generic.iter().chain(s.classes.values()).chain(s.unique.values()))
        .collect();
    let parts: usize = versions.iter().map(|v| v.timing.len()).sum();
    add(
        "SkillHits.timing[] (TimedPart records)",
        parts,
        parts * size_of::<Archived<TimedPart>>(),
    );
    let rare: Vec<&RareSkillHits> = versions.iter().filter_map(|v| v.rare.as_deref()).collect();
    add(
        "RareSkillHits (records)",
        rare.len(),
        rare.len() * size_of::<Archived<RareSkillHits>>(),
    );
    let ammo: usize = rare.iter().map(|r| r.ammo.len()).sum();
    add(
        "RareSkillHits.ammo{} (entries + table)",
        ammo,
        rare.iter()
            .map(|r| map_bytes(r.ammo.len(), size_of::<Archived<ItemRange>>()))
            .sum(),
    );
    let extra: usize = rare
        .iter()
        .flat_map(|r| r.extra_hits.values())
        .flatten()
        .map(Vec::len)
        .sum();
    let extra_lists: usize = rare.iter().flat_map(|r| r.extra_hits.values()).map(Vec::len).sum();
    add(
        "RareSkillHits.extraHits (estimated)",
        extra,
        rare.iter().map(|r| map_bytes(r.extra_hits.len(), 8)).sum::<usize>()
            + extra_lists * 8
            + extra * size_of::<Archived<ExtraHit>>(),
    );
    let (k, b) = text(m.hit_kinds.iter().chain(&m.part_labels));
    add(
        "hit_kinds[], part_labels[]",
        m.hit_kinds.len() + m.part_labels.len(),
        (m.hit_kinds.len() + m.part_labels.len()) * 8 + b,
    );
    let _ = k;
    let cat_items: usize = m.categories.iter().map(Vec::len).sum();
    add(
        "categories[][] (lists + numbers)",
        m.categories.len(),
        m.categories.len() * 8 + cat_items * 2,
    );
    add(
        "AshHit (records)",
        m.hits.len(),
        m.hits.len() * size_of::<Archived<AshHit>>(),
    );
    let by_type: usize = m
        .hits
        .iter()
        .map(|h| match &h.motion_value {
            MotionValue::ByType(v) if v.iter().all(|&k| k <= 255.0) => 5,
            MotionValue::ByType(_) => 10,
            MotionValue::One(_) => 0,
        })
        .sum();
    add("AshHit.motion_value by type (boxed)", by_type / 5, by_type);
    let rare: Vec<&RareAshHit> = m.hits.iter().filter_map(|h| h.rare.as_deref()).collect();
    add(
        "RareAshHit (records)",
        rare.len(),
        rare.len() * size_of::<Archived<RareAshHit>>(),
    );
    let flat: usize = rare.iter().map(|r| r.flat.len()).sum();
    add("RareAshHit.flat[]", flat, flat * 2);
    let buff: usize = rare.iter().map(|r| r.buff.len()).sum();
    add("RareAshHit.buff[]", buff, buff);
    let corrects: HashSet<*const er_calc::requests::data::AttackElementCorrect> = rare
        .iter()
        .filter_map(|r| r.correct.as_ref().map(std::sync::Arc::as_ptr))
        .collect();
    add("RareAshHit.correct (shared)", corrects.len(), corrects.len() * 16);
    let scaled = rare
        .iter()
        .filter_map(|r| r.scaled_status.as_ref())
        .map(|s| 8 + 16 * s.entries().count())
        .collect::<Vec<_>>();
    add("RareAshHit.scaledStatus (boxed)", scaled.len(), scaled.iter().sum());
    let rarer: Vec<&RarerAshHit> = rare.iter().filter_map(|r| r.rarer.as_deref()).collect();
    add(
        "RarerAshHit (records, estimated with their data)",
        rarer.len(),
        rarer.len() * size_of::<Archived<RarerAshHit>>()
            + rarer.iter().map(|r| r.damage_rates.len() * 8).sum::<usize>(),
    );
    add(
        "FollowUp (records)",
        m.follow_ups.len(),
        m.follow_ups.len() * size_of::<Archived<FollowUp>>(),
    );
    let (k, b) = text(m.follow_ups.iter().map(|f| &f.label));
    add("FollowUp.label (text)", k, b);
    let (k, b) = boxed_text(m.follow_ups.iter().map(|f| &f.note));
    add("FollowUp.note (boxed text)", k, b);
    add(
        "SkillPartTiming (records)",
        m.part_timings.len(),
        m.part_timings.len() * size_of::<Archived<SkillPartTiming>>(),
    );
    let rare = m.part_timings.iter().filter(|t| t.rare.is_some()).count();
    add(
        "RareSkillPartTiming (records)",
        rare,
        rare * size_of::<Archived<RareSkillPartTiming>>(),
    );
    add("part_times[]", m.part_times.len(), m.part_times.len() * 2);
    add("part_hit_times[]", m.part_hit_times.len(), m.part_hit_times.len() * 2);
    add("part_approximate[]", m.part_approximate.len(), m.part_approximate.len());
    add("part_stamina[]", m.part_stamina.len(), m.part_stamina.len());
    rows
}

mod erased {
    pub trait Ser {
        fn run(&self, s: &mut super::Sizer) -> Result<(), super::E>;
    }
    impl<T: serde::Serialize> Ser for T {
        fn run(&self, s: &mut super::Sizer) -> Result<(), super::E> {
            let val = self.serialize(&mut *s)?;
            // the root record itself
            s.add("(root)".into(), 1, val.size);
            Ok(())
        }
    }
}
