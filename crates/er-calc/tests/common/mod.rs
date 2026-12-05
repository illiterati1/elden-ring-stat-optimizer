//! Reads the TS engine's saved outputs (`fixtures/`, written by test/fixtures.ts) and compares
//! results with them.

use std::io::{BufRead, BufReader};
use std::path::PathBuf;

use flate2::read::GzDecoder;
use serde::ser::{self, Serialize};
use serde_json::{Map, Value};

pub fn fixture_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures")
        .join(name)
}

/// The file's records, with calcCorrectGraphs ids replaced by the header's curves.
///
/// "Infinity", "-Infinity" and "NaN" strings (none in the files so far) stay strings: JSON values
/// can't hold them. They're decoded where they're read, by the `js::number` helpers on fields that
/// can be infinite, and results are compared in the same encoded form ([`encode`]).
pub fn read_fixtures(name: &str) -> Vec<Value> {
    let file = std::fs::File::open(fixture_path(name)).expect("fixture file (npm run fixtures)");
    let mut lines = BufReader::new(GzDecoder::new(file))
        .lines()
        .map(|line| line.unwrap());
    let header: Value = serde_json::from_str(&lines.next().expect("header line")).unwrap();
    let graphs = header["graphs"].as_array().expect("graphs").clone();
    lines
        .map(|line| {
            let mut record: Value = serde_json::from_str(&line).unwrap();
            insert_graphs(&mut record, &graphs);
            record
        })
        .collect()
}

fn insert_graphs(value: &mut Value, graphs: &[Value]) {
    match value {
        Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                if key == "calcCorrectGraphs" {
                    for id in child
                        .as_object_mut()
                        .expect("calcCorrectGraphs")
                        .values_mut()
                    {
                        *id = graphs[id.as_u64().expect("graph id") as usize].clone();
                    }
                } else {
                    insert_graphs(child, graphs);
                }
            }
        }
        Value::Array(items) => items
            .iter_mut()
            .for_each(|item| insert_graphs(item, graphs)),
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

struct SeqEncoder(Vec<Value>);

struct MapEncoder {
    map: Map<String, Value>,
    key: Option<String>,
}

impl ser::Serializer for Encoder {
    type Ok = Value;
    type Error = EncodeError;
    type SerializeSeq = SeqEncoder;
    type SerializeTuple = SeqEncoder;
    type SerializeTupleStruct = SeqEncoder;
    type SerializeTupleVariant = SeqEncoder;
    type SerializeMap = MapEncoder;
    type SerializeStruct = MapEncoder;
    type SerializeStructVariant = MapEncoder;

    fn serialize_bool(self, v: bool) -> Result<Value, EncodeError> {
        Ok(Value::Bool(v))
    }
    fn serialize_i8(self, v: i8) -> Result<Value, EncodeError> {
        Ok(v.into())
    }
    fn serialize_i16(self, v: i16) -> Result<Value, EncodeError> {
        Ok(v.into())
    }
    fn serialize_i32(self, v: i32) -> Result<Value, EncodeError> {
        Ok(v.into())
    }
    fn serialize_i64(self, v: i64) -> Result<Value, EncodeError> {
        Ok(v.into())
    }
    fn serialize_u8(self, v: u8) -> Result<Value, EncodeError> {
        Ok(v.into())
    }
    fn serialize_u16(self, v: u16) -> Result<Value, EncodeError> {
        Ok(v.into())
    }
    fn serialize_u32(self, v: u32) -> Result<Value, EncodeError> {
        Ok(v.into())
    }
    fn serialize_u64(self, v: u64) -> Result<Value, EncodeError> {
        Ok(v.into())
    }
    fn serialize_f32(self, v: f32) -> Result<Value, EncodeError> {
        self.serialize_f64(v.into())
    }
    fn serialize_f64(self, v: f64) -> Result<Value, EncodeError> {
        Ok(if v.is_nan() {
            Value::String("NaN".into())
        } else if v.is_infinite() {
            Value::String(if v > 0.0 { "Infinity" } else { "-Infinity" }.into())
        } else {
            v.into()
        })
    }
    fn serialize_char(self, v: char) -> Result<Value, EncodeError> {
        Ok(Value::String(v.into()))
    }
    fn serialize_str(self, v: &str) -> Result<Value, EncodeError> {
        Ok(Value::String(v.into()))
    }
    fn serialize_bytes(self, v: &[u8]) -> Result<Value, EncodeError> {
        Ok(Value::Array(v.iter().map(|&b| b.into()).collect()))
    }
    fn serialize_none(self) -> Result<Value, EncodeError> {
        Ok(Value::Null)
    }
    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<Value, EncodeError> {
        value.serialize(self)
    }
    fn serialize_unit(self) -> Result<Value, EncodeError> {
        Ok(Value::Null)
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<Value, EncodeError> {
        Ok(Value::Null)
    }
    fn serialize_unit_variant(
        self,
        _: &'static str,
        _: u32,
        variant: &'static str,
    ) -> Result<Value, EncodeError> {
        Ok(Value::String(variant.into()))
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(
        self,
        _: &'static str,
        value: &T,
    ) -> Result<Value, EncodeError> {
        value.serialize(self)
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _: &'static str,
        _: u32,
        variant: &'static str,
        value: &T,
    ) -> Result<Value, EncodeError> {
        let mut map = Map::new();
        map.insert(variant.into(), encode(value));
        Ok(Value::Object(map))
    }
    fn serialize_seq(self, len: Option<usize>) -> Result<SeqEncoder, EncodeError> {
        Ok(SeqEncoder(Vec::with_capacity(len.unwrap_or(0))))
    }
    fn serialize_tuple(self, len: usize) -> Result<SeqEncoder, EncodeError> {
        self.serialize_seq(Some(len))
    }
    fn serialize_tuple_struct(
        self,
        _: &'static str,
        len: usize,
    ) -> Result<SeqEncoder, EncodeError> {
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
            map: Map::new(),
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
    type Ok = Value;
    type Error = EncodeError;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.push(value)
    }
    fn end(self) -> Result<Value, EncodeError> {
        Ok(Value::Array(self.0))
    }
}

impl ser::SerializeTuple for SeqEncoder {
    type Ok = Value;
    type Error = EncodeError;
    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.push(value)
    }
    fn end(self) -> Result<Value, EncodeError> {
        Ok(Value::Array(self.0))
    }
}

impl ser::SerializeTupleStruct for SeqEncoder {
    type Ok = Value;
    type Error = EncodeError;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.push(value)
    }
    fn end(self) -> Result<Value, EncodeError> {
        Ok(Value::Array(self.0))
    }
}

impl ser::SerializeTupleVariant for SeqEncoder {
    type Ok = Value;
    type Error = EncodeError;
    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        self.push(value)
    }
    fn end(self) -> Result<Value, EncodeError> {
        Ok(Value::Array(self.0))
    }
}

impl ser::SerializeMap for MapEncoder {
    type Ok = Value;
    type Error = EncodeError;
    fn serialize_key<T: ?Sized + Serialize>(&mut self, key: &T) -> Result<(), EncodeError> {
        self.key = Some(match key.serialize(Encoder)? {
            Value::String(key) => key,
            other => other.to_string(),
        });
        Ok(())
    }
    fn serialize_value<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), EncodeError> {
        let key = self.key.take().expect("a key before its value");
        self.map.insert(key, value.serialize(Encoder)?);
        Ok(())
    }
    fn end(self) -> Result<Value, EncodeError> {
        Ok(Value::Object(self.map))
    }
}

impl ser::SerializeStruct for MapEncoder {
    type Ok = Value;
    type Error = EncodeError;
    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        key: &'static str,
        value: &T,
    ) -> Result<(), EncodeError> {
        self.map.insert(key.into(), value.serialize(Encoder)?);
        Ok(())
    }
    fn end(self) -> Result<Value, EncodeError> {
        Ok(Value::Object(self.map))
    }
}

impl ser::SerializeStructVariant for MapEncoder {
    type Ok = Value;
    type Error = EncodeError;
    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        key: &'static str,
        value: &T,
    ) -> Result<(), EncodeError> {
        self.map.insert(key.into(), value.serialize(Encoder)?);
        Ok(())
    }
    fn end(self) -> Result<Value, EncodeError> {
        Ok(Value::Object(self.map))
    }
}
