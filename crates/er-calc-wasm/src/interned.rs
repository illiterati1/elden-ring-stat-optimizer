//! Requests as JSON with their attack data written once: many requests share an attack (e.g. one
//! weapon's affinities and upgrade levels), and it's most of a request's JSON. Each request's JSON
//! holds 0 in place of its attack (`"attack":0`, keeping the field's place), and its attack's
//! index is given beside it.

use std::collections::HashMap;

use serde::ser::{self, Impossible, Serialize, SerializeStruct};

/// The attacks' JSON, each written once, in the order they're first found
#[derive(Default)]
pub struct Attacks {
    /// Index of each attack's JSON in `list` (lookups only)
    by_json: HashMap<String, u32>,
    pub list: Vec<String>,
}

impl Attacks {
    /// The attack's index, added if it isn't there yet
    fn intern<T: Serialize + ?Sized>(&mut self, attack: &T) -> Result<u32, serde_json::Error> {
        let json = serde_json::to_string(attack)?;
        if let Some(&index) = self.by_json.get(&json) {
            return Ok(index);
        }
        let index = self.list.len() as u32;
        self.by_json.insert(json.clone(), index);
        self.list.push(json);
        Ok(index)
    }
}

/// The struct's JSON (serde_json), with 0 for its `attack` field's value, and the attack's index in
/// `attacks` (None without an attack)
pub fn to_json<T: Serialize>(
    value: &T,
    attacks: &mut Attacks,
) -> Result<(String, Option<u32>), serde_json::Error> {
    let mut serializer = serde_json::Serializer::new(Vec::with_capacity(1024));
    let mut index = None;
    value.serialize(Top {
        inner: &mut serializer,
        attacks,
        index: &mut index,
    })?;
    let json = String::from_utf8(serializer.into_inner()).expect("serde_json writes UTF-8");
    Ok((json, index))
}

type Json = serde_json::Serializer<Vec<u8>>;

/// Serializes the top-level struct with serde_json, but its attack as an index
struct Top<'a> {
    inner: &'a mut Json,
    attacks: &'a mut Attacks,
    index: &'a mut Option<u32>,
}

/// The top-level struct's fields
struct TopStruct<'a> {
    inner: serde_json::ser::Compound<'a, Vec<u8>, serde_json::ser::CompactFormatter>,
    attacks: &'a mut Attacks,
    index: &'a mut Option<u32>,
}

impl SerializeStruct for TopStruct<'_> {
    type Ok = ();
    type Error = serde_json::Error;
    fn serialize_field<T: Serialize + ?Sized>(
        &mut self,
        key: &'static str,
        value: &T,
    ) -> Result<(), serde_json::Error> {
        if key == "attack" {
            let index = self.attacks.intern(value)?;
            *self.index = Some(index);
            // (0, not the index: a request's JSON is the same in each call, whichever attacks
            // come before it)
            self.inner.serialize_field(key, &0)
        } else {
            self.inner.serialize_field(key, value)
        }
    }
    fn skip_field(&mut self, key: &'static str) -> Result<(), serde_json::Error> {
        self.inner.skip_field(key)
    }
    fn end(self) -> Result<(), serde_json::Error> {
        SerializeStruct::end(self.inner)
    }
}

/// Only a struct can be written this way
fn not_a_struct<T>() -> Result<T, serde_json::Error> {
    Err(ser::Error::custom("only a struct's attack can be interned"))
}

impl<'a> ser::Serializer for Top<'a> {
    type Ok = ();
    type Error = serde_json::Error;
    type SerializeSeq = Impossible<(), serde_json::Error>;
    type SerializeTuple = Impossible<(), serde_json::Error>;
    type SerializeTupleStruct = Impossible<(), serde_json::Error>;
    type SerializeTupleVariant = Impossible<(), serde_json::Error>;
    type SerializeMap = Impossible<(), serde_json::Error>;
    type SerializeStruct = TopStruct<'a>;
    type SerializeStructVariant = Impossible<(), serde_json::Error>;

    fn serialize_struct(
        self,
        name: &'static str,
        len: usize,
    ) -> Result<TopStruct<'a>, serde_json::Error> {
        Ok(TopStruct {
            inner: ser::Serializer::serialize_struct(self.inner, name, len)?,
            attacks: self.attacks,
            index: self.index,
        })
    }

    fn serialize_bool(self, _: bool) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_i8(self, _: i8) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_i16(self, _: i16) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_i32(self, _: i32) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_i64(self, _: i64) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_u8(self, _: u8) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_u16(self, _: u16) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_u32(self, _: u32) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_u64(self, _: u64) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_f32(self, _: f32) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_f64(self, _: f64) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_char(self, _: char) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_str(self, _: &str) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_bytes(self, _: &[u8]) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_none(self) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_some<T: Serialize + ?Sized>(self, _: &T) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_unit(self) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_unit_struct(self, _: &'static str) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_unit_variant(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
    ) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_newtype_struct<T: Serialize + ?Sized>(
        self,
        _: &'static str,
        _: &T,
    ) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_newtype_variant<T: Serialize + ?Sized>(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        _: &T,
    ) -> Result<(), serde_json::Error> {
        not_a_struct()
    }
    fn serialize_seq(self, _: Option<usize>) -> Result<Self::SerializeSeq, serde_json::Error> {
        not_a_struct()
    }
    fn serialize_tuple(self, _: usize) -> Result<Self::SerializeTuple, serde_json::Error> {
        not_a_struct()
    }
    fn serialize_tuple_struct(
        self,
        _: &'static str,
        _: usize,
    ) -> Result<Self::SerializeTupleStruct, serde_json::Error> {
        not_a_struct()
    }
    fn serialize_tuple_variant(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        _: usize,
    ) -> Result<Self::SerializeTupleVariant, serde_json::Error> {
        not_a_struct()
    }
    fn serialize_map(self, _: Option<usize>) -> Result<Self::SerializeMap, serde_json::Error> {
        not_a_struct()
    }
    fn serialize_struct_variant(
        self,
        _: &'static str,
        _: u32,
        _: &'static str,
        _: usize,
    ) -> Result<Self::SerializeStructVariant, serde_json::Error> {
        not_a_struct()
    }
}

#[cfg(test)]
mod tests {
    use super::{to_json, Attacks};
    use serde::Serialize;

    #[derive(Serialize)]
    struct Request {
        a: u32,
        #[serde(skip_serializing_if = "Option::is_none")]
        attack: Option<Vec<f64>>,
        z: &'static str,
    }

    #[test]
    fn writes_each_attack_once_in_place() {
        let mut attacks = Attacks::default();
        let one = Request {
            a: 1,
            attack: Some(vec![1.5]),
            z: "x",
        };
        let two = Request {
            a: 2,
            attack: Some(vec![2.0]),
            z: "y",
        };
        let none = Request {
            a: 3,
            attack: None,
            z: "z",
        };
        assert_eq!(
            to_json(&one, &mut attacks).unwrap().0,
            r#"{"a":1,"attack":0,"z":"x"}"#
        );
        assert_eq!(
            to_json(&two, &mut attacks).unwrap().0,
            r#"{"a":2,"attack":0,"z":"y"}"#
        );
        assert_eq!(
            to_json(&one, &mut attacks).unwrap().0,
            r#"{"a":1,"attack":0,"z":"x"}"#
        );
        assert_eq!(
            to_json(&none, &mut attacks).unwrap().0,
            r#"{"a":3,"z":"z"}"#
        );
        assert_eq!(to_json(&two, &mut attacks).unwrap().1, Some(1));
        assert_eq!(to_json(&none, &mut attacks).unwrap().1, None);
        assert_eq!(attacks.list, ["[1.5]", "[2.0]"]);
    }
}
