//! Reads the saved outputs (`fixtures/`, the TS engine's, in test/fixtures.ts' encoding) and
//! compares results with them. Also part of the fixture updater (src/bin/update_fixtures.rs).

// Each test binary (and the updater) uses some of these
#![allow(dead_code)]

use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::sync::OnceLock;

pub mod ordered;
pub mod outputs;

use er_calc::requests::{GameData, GameDataFiles};

use flate2::read::GzDecoder;
use ordered::Json;
use serde::ser::{self, Serialize};
use serde_json::Value;

pub fn fixture_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures")
        .join(name)
}

/// The game data in `public/game-data.rkyv` (as the page and MCP server load it), read once
pub fn game_data() -> &'static GameData {
    static DATA: OnceLock<GameData> = OnceLock::new();
    DATA.get_or_init(|| {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../public/game-data.rkyv");
        let bytes = std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        GameData::from_archive(&bytes).expect("game data")
    })
}

/// The texts of the game data files in `data/game/` (mcp/host.ts gameDataFiles)
pub fn game_data_files() -> GameDataFiles {
    let read = |name: &str| {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../data/game")
            .join(name);
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
    };
    GameDataFiles {
        regulation: read("regulation-vanilla-v1.17.js"),
        movesets: read("movesets.json"),
        buffs: read("buffs.json"),
        ammo: read("ammo.json"),
        ashes: read("ashes.json"),
        buffable: read("buffable.json"),
        enemies: read("enemies.json"),
    }
}

/// The request-building file's records (fixtures/requests.jsonl.gz), read once per test binary
pub fn request_fixtures() -> &'static [Value] {
    static RECORDS: OnceLock<Vec<Value>> = OnceLock::new();
    RECORDS.get_or_init(|| read_fixtures("requests.jsonl.gz"))
}

/// The file's records, with calcCorrectGraphs ids replaced by the header's curves, and (in the
/// request-building file) interned attacks and weapons by the header's (test/fixtures.ts
/// readFixtures): numbers under an `attack` or `weapon` key, the values of a `derivedWeapons` map,
/// and an `attackData` record's output.
///
/// "Infinity", "-Infinity" and "NaN" strings (none in the files so far) stay strings: JSON values
/// can't hold them. They're decoded where they're read, by the `js::number` helpers on fields that
/// can be infinite, and results are compared in the same encoded form ([`encode`]).
pub fn read_fixtures(name: &str) -> Vec<Value> {
    let file = FixtureFile::read(&fixture_path(name));
    let decoder = file.decoder();
    file.lines.iter().map(|line| decoder.decode(line)).collect()
}

/// A fixture file as written: its header (`{graphs, attacks?, weapons?}`) and its records' lines
pub struct FixtureFile {
    pub header: Value,
    /// The header as written (its values' keys in order)
    pub header_line: String,
    pub lines: Vec<String>,
}

impl FixtureFile {
    pub fn read(path: &std::path::Path) -> FixtureFile {
        let file = std::fs::File::open(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        let mut lines = BufReader::new(GzDecoder::new(file)).lines().map(|line| line.unwrap());
        let header_line = lines.next().expect("header line");
        FixtureFile {
            header: serde_json::from_str(&header_line).unwrap(),
            header_line,
            lines: lines.collect(),
        }
    }

    /// Decodes the file's lines (see [`read_fixtures`])
    pub fn decoder(&self) -> Decoder {
        let header = &self.header;
        let graphs = header["graphs"].as_array().expect("graphs").clone();
        let interned = |key: &str| {
            header.get(key).map(|list| {
                let mut list = list.as_array().expect(key).clone();
                list.iter_mut().for_each(|value| insert_graphs(value, &graphs));
                list
            })
        };
        Decoder {
            interned: Interned {
                attacks: interned("attacks"),
                weapons: interned("weapons"),
            },
            graphs,
        }
    }
}

/// Decodes a fixture file's record lines (see [`read_fixtures`])
pub struct Decoder {
    graphs: Vec<Value>,
    interned: Interned,
}

impl Decoder {
    pub fn decode(&self, line: &str) -> Value {
        let interned = &self.interned;
        let mut record: Value = serde_json::from_str(line).unwrap();
        insert_graphs(&mut record, &self.graphs);
        if interned.attacks.is_some() || interned.weapons.is_some() {
            let attack_data = record["kind"] == "attackData";
            interned.insert(&mut record, None);
            if let (true, Some(id), Some(attacks)) = (attack_data, record["output"].as_u64(), &interned.attacks) {
                record["output"] = attacks[id as usize].clone();
            }
        }
        record
    }
}

/// The request-building file's interned attacks and weapons (test/fixtures.ts FixtureWriter intern)
struct Interned {
    attacks: Option<Vec<Value>>,
    weapons: Option<Vec<Value>>,
}

impl Interned {
    fn insert(&self, value: &mut Value, parent: Option<&str>) {
        match value {
            Value::Object(map) => {
                for (key, child) in map.iter_mut() {
                    let list = match (key.as_str(), parent) {
                        ("attack", _) => self.attacks.as_ref(),
                        ("weapon", _) | (_, Some("derivedWeapons")) => self.weapons.as_ref(),
                        _ => None,
                    };
                    match (list, child.as_u64()) {
                        (Some(list), Some(id)) => *child = list[id as usize].clone(),
                        _ => self.insert(child, Some(key)),
                    }
                }
            }
            Value::Array(items) => items.iter_mut().for_each(|item| self.insert(item, None)),
            _ => {}
        }
    }
}

fn insert_graphs(value: &mut Value, graphs: &[Value]) {
    match value {
        Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                if key == "calcCorrectGraphs" {
                    for id in child.as_object_mut().expect("calcCorrectGraphs").values_mut() {
                        *id = graphs[id.as_u64().expect("graph id") as usize].clone();
                    }
                } else {
                    insert_graphs(child, graphs);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|item| insert_graphs(item, graphs)),
        _ => {}
    }
}

/// Numbers this close count as equal: V8's and Rust's `pow` etc. can differ in the last bit
const RELATIVE_TOLERANCE: f64 = 1e-9;

/// Each path where the values differ, `path  expected=…  actual=…`
pub fn differences(expected: &Value, actual: &Value, path: &str) -> Vec<String> {
    match (expected, actual) {
        (Value::Object(e), Value::Object(a)) => {
            let mut keys: Vec<&String> = e.keys().chain(a.keys()).collect();
            keys.sort();
            keys.dedup();
            keys.into_iter()
                .flat_map(|key| {
                    let missing = Value::Null;
                    differences(
                        e.get(key).unwrap_or(&missing),
                        a.get(key).unwrap_or(&missing),
                        &format!("{path}.{key}"),
                    )
                })
                .collect()
        }
        (Value::Array(e), Value::Array(a)) if e.len() == a.len() => e
            .iter()
            .zip(a)
            .enumerate()
            .flat_map(|(i, (e, a))| differences(e, a, &format!("{path}[{i}]")))
            .collect(),
        (Value::Number(e), Value::Number(a)) => {
            let (e, a) = (e.as_f64().unwrap(), a.as_f64().unwrap());
            // Whole numbers (rounded damage, levels, runes, …) match exactly
            let close = if e.fract() == 0.0 {
                e == a
            } else {
                (e - a).abs() <= RELATIVE_TOLERANCE * e.abs().max(a.abs())
            };
            if close {
                vec![]
            } else {
                vec![format!("{path}  expected={e}  actual={a}")]
            }
        }
        _ if expected == actual => vec![],
        _ => vec![format!("{path}  expected={expected}  actual={actual}")],
    }
}

/// Like [`differences`], but a key on only one side differs even if the other's value is null
/// (TS `undefined` vs `null`)
pub fn strict_differences(expected: &Value, actual: &Value, path: &str) -> Vec<String> {
    match (expected, actual) {
        (Value::Object(e), Value::Object(a)) => {
            let mut keys: Vec<&String> = e.keys().chain(a.keys()).collect();
            keys.sort();
            keys.dedup();
            keys.into_iter()
                .flat_map(|key| {
                    let path = format!("{path}.{key}");
                    match (e.get(key), a.get(key)) {
                        (Some(e), Some(a)) => strict_differences(e, a, &path),
                        (e, a) => vec![format!("{path}  expected={e:?}  actual={a:?}")],
                    }
                })
                .collect()
        }
        (Value::Array(e), Value::Array(a)) if e.len() == a.len() => e
            .iter()
            .zip(a)
            .enumerate()
            .flat_map(|(i, (e, a))| strict_differences(e, a, &format!("{path}[{i}]")))
            .collect(),
        _ => differences(expected, actual, path),
    }
}

/// Fails with the first differences if any record's result differs
pub fn assert_no_differences(found: impl Iterator<Item = String>) {
    let found: Vec<String> = found.take(20).collect();
    assert!(
        found.is_empty(),
        "differences from the TS engine:\n{}",
        found.join("\n")
    );
}

/// A Rust value as test/fixtures.ts FixtureWriter.encode gives the TS engine's: plain JSON, with
/// `Infinity`, `-Infinity` and `NaN` as those strings (serde_json would write null), bytes as
/// arrays, and None in arrays as null
pub fn encode<T: ?Sized + Serialize>(value: &T) -> Value {
    encode_ordered(value).into()
}

/// [`encode`], with objects' keys in the order the value gives them (its fields' order)
pub fn encode_ordered<T: ?Sized + Serialize>(value: &T) -> Json {
    value.serialize(Encoder).expect("encodable")
}

struct Encoder;

#[derive(Debug)]
pub struct EncodeError(String);

impl std::fmt::Display for EncodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for EncodeError {}

impl ser::Error for EncodeError {
    fn custom<T: std::fmt::Display>(msg: T) -> Self {
        EncodeError(msg.to_string())
    }
}

struct SeqEncoder(Vec<Json>);

struct MapEncoder {
    entries: Vec<(String, Json)>,
    key: Option<String>,
}

impl ser::Serializer for Encoder {
    type Ok = Json;
    type Error = EncodeError;
    type SerializeSeq = SeqEncoder;
    type SerializeTuple = SeqEncoder;
    type SerializeTupleStruct = SeqEncoder;
    type SerializeTupleVariant = SeqEncoder;
    type SerializeMap = MapEncoder;
    type SerializeStruct = MapEncoder;
    type SerializeStructVariant = MapEncoder;

    fn serialize_bool(self, v: bool) -> Result<Json, EncodeError> {
        Ok(Json::Bool(v))
    }
    fn serialize_i8(self, v: i8) -> Result<Json, EncodeError> {
        Ok(Json::Number(v.into()))
    }
    fn serialize_i16(self, v: i16) -> Result<Json, EncodeError> {
        Ok(Json::Number(v.into()))
    }
    fn serialize_i32(self, v: i32) -> Result<Json, EncodeError> {
        Ok(Json::Number(v.into()))
    }
    fn serialize_i64(self, v: i64) -> Result<Json, EncodeError> {
        Ok(Json::Number(v.into()))
    }
    fn serialize_u8(self, v: u8) -> Result<Json, EncodeError> {
        Ok(Json::Number(v.into()))
    }
    fn serialize_u16(self, v: u16) -> Result<Json, EncodeError> {
        Ok(Json::Number(v.into()))
    }
    fn serialize_u32(self, v: u32) -> Result<Json, EncodeError> {
        Ok(Json::Number(v.into()))
    }
    fn serialize_u64(self, v: u64) -> Result<Json, EncodeError> {
        Ok(Json::Number(v.into()))
    }
    fn serialize_f32(self, v: f32) -> Result<Json, EncodeError> {
        self.serialize_f64(v.into())
    }
    fn serialize_f64(self, v: f64) -> Result<Json, EncodeError> {
        Ok(if v.is_nan() {
            Json::String("NaN".into())
        } else if v.is_infinite() {
            Json::String(if v > 0.0 { "Infinity" } else { "-Infinity" }.into())
        } else {
            Json::Number(serde_json::Number::from_f64(v).expect("finite"))
        })
    }
    fn serialize_char(self, v: char) -> Result<Json, EncodeError> {
        Ok(Json::String(v.into()))
    }
    fn serialize_str(self, v: &str) -> Result<Json, EncodeError> {
        Ok(Json::String(v.into()))
    }
    fn serialize_bytes(self, v: &[u8]) -> Result<Json, EncodeError> {
        Ok(Json::Array(v.iter().map(|&b| Json::Number(b.into())).collect()))
    }
    fn serialize_none(self) -> Result<Json, EncodeError> {
        Ok(Json::Null)
    }
    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<Json, EncodeError> {
        value.serialize(self)
    }
    fn serialize_unit(self) -> Result<Json, EncodeError> {
        Ok(Json::Null)
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<Json, EncodeError> {
        Ok(Json::Null)
    }
    fn serialize_unit_variant(self, _: &'static str, _: u32, variant: &'static str) -> Result<Json, EncodeError> {
        Ok(Json::String(variant.into()))
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(self, _: &'static str, value: &T) -> Result<Json, EncodeError> {
        value.serialize(self)
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _: &'static str,
        _: u32,
        variant: &'static str,
        value: &T,
    ) -> Result<Json, EncodeError> {
        Ok(Json::Object(vec![(variant.into(), encode_ordered(value))]))
    }
    fn serialize_seq(self, len: Option<usize>) -> Result<SeqEncoder, EncodeError> {
        Ok(SeqEncoder(Vec::with_capacity(len.unwrap_or(0))))
    }
    fn serialize_tuple(self, len: usize) -> Result<SeqEncoder, EncodeError> {
        self.serialize_seq(Some(len))
    }
    fn serialize_tuple_struct(self, _: &'static str, len: usize) -> Result<SeqEncoder, EncodeError> {
        self.serialize_seq(Some(len))
    }
    fn serialize_tuple_variant(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        len: usize,
    ) -> Result<SeqEncoder, EncodeError> {
        self.serialize_seq(Some(len))
    }
    fn serialize_map(self, _: Option<usize>) -> Result<MapEncoder, EncodeError> {
        Ok(MapEncoder {
            entries: Vec::new(),
            key: None,
        })
    }
    fn serialize_struct(self, _: &'static str, len: usize) -> Result<MapEncoder, EncodeError> {
        self.serialize_map(Some(len))
    }
    fn serialize_struct_variant(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        len: usize,
    ) -> Result<MapEncoder, EncodeError> {
        self.serialize_map(Some(len))
    }
}

impl SeqEncoder {
    fn push<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.0.push(value.serialize(Encoder)?);
        Ok(())
    }
}

impl ser::SerializeSeq for SeqEncoder {
    type Ok = Json;
    type Error = EncodeError;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.push(value)
    }
    fn end(self) -> Result<Json, EncodeError> {
        Ok(Json::Array(self.0))
    }
}

impl ser::SerializeTuple for SeqEncoder {
    type Ok = Json;
    type Error = EncodeError;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.push(value)
    }
    fn end(self) -> Result<Json, EncodeError> {
        Ok(Json::Array(self.0))
    }
}

impl ser::SerializeTupleStruct for SeqEncoder {
    type Ok = Json;
    type Error = EncodeError;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.push(value)
    }
    fn end(self) -> Result<Json, EncodeError> {
        Ok(Json::Array(self.0))
    }
}

impl ser::SerializeTupleVariant for SeqEncoder {
    type Ok = Json;
    type Error = EncodeError;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.push(value)
    }
    fn end(self) -> Result<Json, EncodeError> {
        Ok(Json::Array(self.0))
    }
}

impl ser::SerializeMap for MapEncoder {
    type Ok = Json;
    type Error = EncodeError;
    fn serialize_key<T: ?Sized + Serialize>(&mut self, key: &T) -> Result<(), EncodeError> {
        self.key = Some(match key.serialize(Encoder)? {
            Json::String(key) => key,
            other => serde_json::to_string(&other).expect("a key"),
        });
        Ok(())
    }
    fn serialize_value<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        let key = self.key.take().expect("a key before its value");
        self.entries.push((key, value.serialize(Encoder)?));
        Ok(())
    }
    fn end(self) -> Result<Json, EncodeError> {
        Ok(Json::Object(self.entries))
    }
}

impl ser::SerializeStruct for MapEncoder {
    type Ok = Json;
    type Error = EncodeError;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, key: &'static str, value: &T) -> Result<(), EncodeError> {
        self.entries.push((key.into(), value.serialize(Encoder)?));
        Ok(())
    }
    fn end(self) -> Result<Json, EncodeError> {
        Ok(Json::Object(self.entries))
    }
}

impl ser::SerializeStructVariant for MapEncoder {
    type Ok = Json;
    type Error = EncodeError;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, key: &'static str, value: &T) -> Result<(), EncodeError> {
        self.entries.push((key.into(), value.serialize(Encoder)?));
        Ok(())
    }
    fn end(self) -> Result<Json, EncodeError> {
        Ok(Json::Object(self.entries))
    }
}
