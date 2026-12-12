//! Spike: range and precision of every numeric field of the game data's Rust structs.
//!
//! Walks the data with a serde Serializer and records each number under `Struct.field` (a struct
//! resets the path, so a struct's fields are one row wherever it's nested), `[]` for list items,
//! `{}` for map values, `Enum::Variant` for enum payloads. `Hit` and `LeftHandRow` serialize as
//! tuple structs; their positions get the struct's field names.
//!
//! Shared (`Arc`) values are counted once per weapon that holds them.
//!
//! cargo run --release -p er-calc --example field_stats > /tmp/rkyv-spike/field-stats.md

use er_calc::requests::data::{GameData, GameDataFiles};
use serde::ser::{self, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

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

#[derive(Default)]
struct Stats {
    types: BTreeSet<&'static str>,
    count: usize,
    nones: usize,
    nonfinite: usize,
    min: f64,
    max: f64,
    bits: (u32, f64),
    digits: (usize, f64),
    places: (usize, f64),
    non_ints: usize,
    f32_exact: usize,
}

/// Significant bits of x's binary mantissa (1-53); 0 for 0
fn mantissa_bits(x: f64) -> u32 {
    if x == 0.0 {
        return 0;
    }
    let bits = x.to_bits();
    let exponent = (bits >> 52) & 0x7ff;
    let mantissa = (bits & ((1 << 52) - 1)) | if exponent == 0 { 0 } else { 1 << 52 };
    53 - mantissa.trailing_zeros()
}

/// Shortest round-trip decimal of x: (significant digits, places after the point)
fn decimal(x: f64) -> (usize, usize) {
    let text = format!("{}", x.abs());
    let (int, frac) = text.split_once('.').unwrap_or((&text, ""));
    let all = format!("{int}{frac}");
    let significant = all.trim_start_matches('0').trim_end_matches('0').len();
    (significant, frac.len())
}

impl Stats {
    fn add(&mut self, x: f64, ty: &'static str) {
        self.types.insert(ty);
        self.count += 1;
        if !x.is_finite() {
            self.nonfinite += 1;
            return;
        }
        if self.count - self.nonfinite == 1 {
            (self.min, self.max) = (x, x);
            self.bits = (0, x);
            self.digits = (0, x);
            self.places = (0, x);
        }
        self.min = self.min.min(x);
        self.max = self.max.max(x);
        let b = mantissa_bits(x);
        if b > self.bits.0 {
            self.bits = (b, x);
        }
        let (d, p) = decimal(x);
        if d > self.digits.0 {
            self.digits = (d, x);
        }
        if p > self.places.0 {
            self.places = (p, x);
        }
        if x.fract() != 0.0 {
            self.non_ints += 1;
        }
        if (x as f32) as f64 == x {
            self.f32_exact += 1;
        }
    }
}

#[derive(Default)]
struct Collector {
    path: String,
    stats: BTreeMap<String, Stats>,
    /// How many of each struct were walked
    instances: BTreeMap<&'static str, usize>,
}

impl Collector {
    fn num(&mut self, x: f64, ty: &'static str) -> Result<(), E> {
        let path = if self.path.is_empty() {
            "(root)".into()
        } else {
            self.path.clone()
        };
        self.stats.entry(path).or_default().add(x, ty);
        Ok(())
    }
    fn at<T: ?Sized + Serialize>(&mut self, path: String, value: &T) -> Result<(), E> {
        let saved = std::mem::replace(&mut self.path, path);
        let result = value.serialize(&mut *self);
        self.path = saved;
        result
    }
}

/// Names for the positions of the tuple structs
fn position_name(name: &str, i: usize) -> String {
    let names: &[&str] = match name {
        "Hit" => &[
            "motion_value",
            "status_motion_value",
            "stance_motion_value",
            "physical_type",
            "details",
        ],
        "LeftHandRow" => &["motion_value", "stance_motion_value", "stamina", "physical_type"],
        _ => &[],
    };
    names.get(i).map_or_else(|| i.to_string(), |n| n.to_string())
}

struct Compound<'a> {
    c: &'a mut Collector,
    /// Path of the items: list "<outer>[]", map "<outer>{}", or a struct's name
    base: String,
    name: &'static str,
    index: usize,
}

impl ser::SerializeSeq for Compound<'_> {
    type Ok = ();
    type Error = E;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<(), E> {
        self.c.at(self.base.clone(), v)
    }
    fn end(self) -> Result<(), E> {
        Ok(())
    }
}
impl ser::SerializeTuple for Compound<'_> {
    type Ok = ();
    type Error = E;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<(), E> {
        let path = format!("{}.{}", self.base, self.index);
        self.index += 1;
        self.c.at(path, v)
    }
    fn end(self) -> Result<(), E> {
        Ok(())
    }
}
impl ser::SerializeTupleStruct for Compound<'_> {
    type Ok = ();
    type Error = E;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<(), E> {
        let path = format!("{}.{}", self.base, position_name(self.name, self.index));
        self.index += 1;
        self.c.at(path, v)
    }
    fn end(self) -> Result<(), E> {
        Ok(())
    }
}
impl ser::SerializeTupleVariant for Compound<'_> {
    type Ok = ();
    type Error = E;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<(), E> {
        let path = format!("{}.{}", self.base, self.index);
        self.index += 1;
        self.c.at(path, v)
    }
    fn end(self) -> Result<(), E> {
        Ok(())
    }
}
impl ser::SerializeMap for Compound<'_> {
    type Ok = ();
    type Error = E;
    fn serialize_key<T: ?Sized + Serialize>(&mut self, _k: &T) -> Result<(), E> {
        Ok(())
    }
    fn serialize_value<T: ?Sized + Serialize>(&mut self, v: &T) -> Result<(), E> {
        self.c.at(self.base.clone(), v)
    }
    fn end(self) -> Result<(), E> {
        Ok(())
    }
}
impl ser::SerializeStruct for Compound<'_> {
    type Ok = ();
    type Error = E;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, key: &'static str, v: &T) -> Result<(), E> {
        self.c.at(format!("{}.{key}", self.base), v)
    }
    fn end(self) -> Result<(), E> {
        Ok(())
    }
}
impl ser::SerializeStructVariant for Compound<'_> {
    type Ok = ();
    type Error = E;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, key: &'static str, v: &T) -> Result<(), E> {
        self.c.at(format!("{}.{key}", self.base), v)
    }
    fn end(self) -> Result<(), E> {
        Ok(())
    }
}

impl<'a> ser::Serializer for &'a mut Collector {
    type Ok = ();
    type Error = E;
    type SerializeSeq = Compound<'a>;
    type SerializeTuple = Compound<'a>;
    type SerializeTupleStruct = Compound<'a>;
    type SerializeTupleVariant = Compound<'a>;
    type SerializeMap = Compound<'a>;
    type SerializeStruct = Compound<'a>;
    type SerializeStructVariant = Compound<'a>;

    fn serialize_bool(self, _: bool) -> Result<(), E> {
        Ok(())
    }
    fn serialize_i8(self, v: i8) -> Result<(), E> {
        self.num(v as f64, "i8")
    }
    fn serialize_i16(self, v: i16) -> Result<(), E> {
        self.num(v as f64, "i16")
    }
    fn serialize_i32(self, v: i32) -> Result<(), E> {
        self.num(v as f64, "i32")
    }
    fn serialize_i64(self, v: i64) -> Result<(), E> {
        self.num(v as f64, "i64")
    }
    fn serialize_u8(self, v: u8) -> Result<(), E> {
        self.num(v as f64, "u8")
    }
    fn serialize_u16(self, v: u16) -> Result<(), E> {
        self.num(v as f64, "u16")
    }
    fn serialize_u32(self, v: u32) -> Result<(), E> {
        self.num(v as f64, "u32")
    }
    fn serialize_u64(self, v: u64) -> Result<(), E> {
        self.num(v as f64, "u64")
    }
    fn serialize_f32(self, v: f32) -> Result<(), E> {
        self.num(v as f64, "f32")
    }
    fn serialize_f64(self, v: f64) -> Result<(), E> {
        self.num(v, "f64")
    }
    fn serialize_char(self, _: char) -> Result<(), E> {
        Ok(())
    }
    fn serialize_str(self, _: &str) -> Result<(), E> {
        Ok(())
    }
    fn serialize_bytes(self, _: &[u8]) -> Result<(), E> {
        Ok(())
    }
    fn serialize_none(self) -> Result<(), E> {
        let path = self.path.clone();
        self.stats.entry(path).or_default().nones += 1;
        Ok(())
    }
    fn serialize_some<T: ?Sized + Serialize>(self, v: &T) -> Result<(), E> {
        v.serialize(self)
    }
    fn serialize_unit(self) -> Result<(), E> {
        Ok(())
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<(), E> {
        Ok(())
    }
    fn serialize_unit_variant(self, _: &'static str, _: u32, _: &'static str) -> Result<(), E> {
        Ok(())
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(self, name: &'static str, v: &T) -> Result<(), E> {
        self.at(name.to_string(), v)
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        name: &'static str,
        _: u32,
        variant: &'static str,
        v: &T,
    ) -> Result<(), E> {
        self.at(format!("{name}::{variant}"), v)
    }
    fn serialize_seq(self, _: Option<usize>) -> Result<Compound<'a>, E> {
        let base = format!("{}[]", self.path);
        Ok(Compound {
            c: self,
            base,
            name: "",
            index: 0,
        })
    }
    fn serialize_tuple(self, _: usize) -> Result<Compound<'a>, E> {
        let base = self.path.clone();
        Ok(Compound {
            c: self,
            base,
            name: "",
            index: 0,
        })
    }
    fn serialize_tuple_struct(self, name: &'static str, _: usize) -> Result<Compound<'a>, E> {
        *self.instances.entry(name).or_default() += 1;
        Ok(Compound {
            c: self,
            base: name.to_string(),
            name,
            index: 0,
        })
    }
    fn serialize_tuple_variant(
        self,
        name: &'static str,
        _: u32,
        variant: &'static str,
        _: usize,
    ) -> Result<Compound<'a>, E> {
        Ok(Compound {
            c: self,
            base: format!("{name}::{variant}"),
            name,
            index: 0,
        })
    }
    fn serialize_map(self, _: Option<usize>) -> Result<Compound<'a>, E> {
        let base = format!("{}{{}}", self.path);
        Ok(Compound {
            c: self,
            base,
            name: "",
            index: 0,
        })
    }
    fn serialize_struct(self, name: &'static str, _: usize) -> Result<Compound<'a>, E> {
        *self.instances.entry(name).or_default() += 1;
        Ok(Compound {
            c: self,
            base: name.to_string(),
            name,
            index: 0,
        })
    }
    fn serialize_struct_variant(
        self,
        name: &'static str,
        _: u32,
        variant: &'static str,
        _: usize,
    ) -> Result<Compound<'a>, E> {
        Ok(Compound {
            c: self,
            base: format!("{name}::{variant}"),
            name,
            index: 0,
        })
    }
}

fn fmt_num(x: f64) -> String {
    format!("{x}")
}

fn main() {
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
    println!("# Numeric fields of the game data structs: range and precision\n");
    println!(
        "Rows are `Struct.field` (wherever the struct is nested); `[]` list items, `{{}}` map \
         values. bits = float mantissa bits the value needs (f32 holds 24); digits = significant \
         decimal digits; places = decimal places; set = how many of the struct's records have the field (blank for list items, map values and \
         enum payloads, where count is the number of values). Shared \
         (Arc) weapon parts are counted once per weapon.\n"
    );
    let parts: [(&str, &dyn erased::Ser); 7] = [
        ("weapons", &data.weapons),
        ("movesets", &data.movesets),
        ("ashes", &data.ashes),
        ("enemies", &data.enemies),
        ("buffs", &data.buffs),
        ("ammo", &data.ammo),
        ("buffable", &data.buffable),
    ];
    for (name, part) in parts {
        let mut c = Collector {
            path: name.to_string(),
            ..Default::default()
        };
        part.run(&mut c).unwrap();
        println!("## {name}\n");
        println!("| field | type | count | set | min | max | most bits | value | most digits | value | most places | value | non-ints | f32 exact |");
        println!("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
        for (path, s) in &c.stats {
            if s.count == 0 {
                continue; // only ever None, or only non-numbers
            }
            let types: Vec<_> = s.types.iter().copied().collect();
            let finite = s.count - s.nonfinite;
            // "Struct.field": records of Struct that have the field, of all Struct records
            let set = match path.split_once('.') {
                Some((owner, field)) if !field.contains(['[', '{', '.']) => c
                    .instances
                    .get(owner)
                    .map_or(String::new(), |n| format!("{}/{n}", s.count)),
                _ => String::new(),
            };
            let nonfinite = if s.nonfinite > 0 {
                format!(" ({} NaN/inf)", s.nonfinite)
            } else {
                String::new()
            };
            println!(
                "| `{path}` | {} | {}{nonfinite} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {} | {}/{finite} |",
                types.join("/"),
                s.count,
                set,
                fmt_num(s.min),
                fmt_num(s.max),
                s.bits.0,
                fmt_num(s.bits.1),
                s.digits.0,
                fmt_num(s.digits.1),
                s.places.0,
                fmt_num(s.places.1),
                s.non_ints,
                s.f32_exact,
            );
        }
        println!();
    }
}

/// Lets the parts of different types sit in one list
mod erased {
    pub trait Ser {
        fn run(&self, c: &mut super::Collector) -> Result<(), super::E>;
    }
    impl<T: serde::Serialize> Ser for T {
        fn run(&self, c: &mut super::Collector) -> Result<(), super::E> {
            self.serialize(c)
        }
    }
}
