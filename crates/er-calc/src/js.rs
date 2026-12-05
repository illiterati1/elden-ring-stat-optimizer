//! JS number semantics the TS engine relies on: `Math.round`, `Math.max`, and numbers that can be
//! infinite. A saved fixture writes `Infinity`, `-Infinity` and `NaN` as strings (test/fixtures.ts),
//! while a live JS value crossing into WASM is a real number, so fields whose TS values can be
//! infinite read either (`#[serde(deserialize_with = "js::number")]`).

use indexmap::IndexMap;
use serde::de::{self, Deserializer, Visitor};
use serde::Deserialize;

/// JS `Math.round`: halves round up (towards +∞), unlike `f64::round`, and the sign of zero is kept
pub fn js_round(x: f64) -> f64 {
    let floor = x.floor();
    // Exact: a float minus its floor loses nothing
    let rounded = if x - floor >= 0.5 { floor + 1.0 } else { floor };
    if rounded == 0.0 {
        0.0f64.copysign(x)
    } else {
        rounded
    }
}

/// JS `Math.max` of some numbers: NaN if any is, -∞ if there are none
pub fn js_max(values: impl IntoIterator<Item = f64>) -> f64 {
    let mut max = f64::NEG_INFINITY;
    for value in values {
        if value.is_nan() {
            return f64::NAN;
        }
        if value > max {
            max = value;
        }
    }
    max
}

/// JS `Math.min` of some numbers: NaN if any is, +∞ if there are none
pub fn js_min(values: impl IntoIterator<Item = f64>) -> f64 {
    let mut min = f64::INFINITY;
    for value in values {
        if value.is_nan() {
            return f64::NAN;
        }
        if value < min {
            min = value;
        }
    }
    min
}

/// JS `Math.fround`: the nearest single precision float
pub fn fround(x: f64) -> f64 {
    x as f32 as f64
}

/// JS `String(number)` for the numbers shown in text (exponent forms aside: Rust writes 1e21 and
/// 1e-7 out in full, which JS doesn't)
pub fn js_number_string(x: f64) -> String {
    if x.is_nan() {
        "NaN".to_owned()
    } else if x.is_infinite() {
        if x > 0.0 { "Infinity" } else { "-Infinity" }.to_owned()
    } else if x == 0.0 {
        // (JS writes -0 as "0")
        "0".to_owned()
    } else {
        x.to_string()
    }
}

struct NumberVisitor;

impl Visitor<'_> for NumberVisitor {
    type Value = f64;

    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("a number, or \"Infinity\", \"-Infinity\" or \"NaN\"")
    }

    fn visit_f64<E: de::Error>(self, v: f64) -> Result<f64, E> {
        Ok(v)
    }

    fn visit_i64<E: de::Error>(self, v: i64) -> Result<f64, E> {
        Ok(v as f64)
    }

    fn visit_u64<E: de::Error>(self, v: u64) -> Result<f64, E> {
        Ok(v as f64)
    }

    fn visit_str<E: de::Error>(self, v: &str) -> Result<f64, E> {
        match v {
            "Infinity" => Ok(f64::INFINITY),
            "-Infinity" => Ok(f64::NEG_INFINITY),
            "NaN" => Ok(f64::NAN),
            _ => Err(E::invalid_value(de::Unexpected::Str(v), &self)),
        }
    }
}

/// A number that can be infinite (or NaN), as a real number or a saved fixture's string
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Number(pub f64);

impl<'de> Deserialize<'de> for Number {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_any(NumberVisitor).map(Number)
    }
}

/// `deserialize_with` for an `f64` that can be infinite
pub fn number<'de, D: Deserializer<'de>>(deserializer: D) -> Result<f64, D::Error> {
    Number::deserialize(deserializer).map(|n| n.0)
}

/// `deserialize_with` for an `Option<f64>` that can be infinite (null and undefined are None; use
/// with `#[serde(default)]`)
pub fn opt_number<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<f64>, D::Error> {
    Ok(Option::<Number>::deserialize(deserializer)?.map(|n| n.0))
}

/// `deserialize_with` for an optional array of numbers by attack power type, which can have holes
/// (null) and infinite values (use with `#[serde(default)]`)
pub fn opt_numbers<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Vec<Option<f64>>>, D::Error> {
    let values = Option::<Vec<Option<Number>>>::deserialize(deserializer)?;
    Ok(values.map(|values| values.into_iter().map(|v| v.map(|n| n.0)).collect()))
}

/// The key's value if it's an array index (a canonical decimal integer below 2^32 - 1), which JS
/// puts before an object's other keys
fn array_index(key: &str) -> Option<u32> {
    if key.is_empty() || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    if !key.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    key.parse::<u32>().ok().filter(|&index| index != u32::MAX)
}

/// The map in JS property order (what `Object.keys`, `Object.entries` and `for…in` give): array
/// index keys first, lowest first, then the others in insertion order
pub fn js_property_order<V>(map: IndexMap<String, V>) -> IndexMap<String, V> {
    if !map.keys().any(|key| array_index(key).is_some()) {
        return map;
    }
    let (mut indices, others): (Vec<_>, Vec<_>) = map
        .into_iter()
        .partition(|(key, _)| array_index(key).is_some());
    indices.sort_by_key(|(key, _)| array_index(key));
    indices.into_iter().chain(others).collect()
}

/// `deserialize_with` for a JSON object read as a JS object: an IndexMap in JS property order
pub fn js_object<'de, D: Deserializer<'de>, V: Deserialize<'de>>(
    deserializer: D,
) -> Result<IndexMap<String, V>, D::Error> {
    IndexMap::deserialize(deserializer).map(js_property_order)
}

/// [`js_object`] for an optional object (use with `#[serde(default)]`)
pub fn opt_js_object<'de, D: Deserializer<'de>, V: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<IndexMap<String, V>>, D::Error> {
    Ok(Option::<IndexMap<String, V>>::deserialize(deserializer)?.map(js_property_order))
}

/// An object of objects
pub type ObjectOfObjects<V> = IndexMap<String, IndexMap<String, V>>;

/// [`opt_js_object`] for an object of objects, each in JS property order
pub fn opt_js_object_of_objects<'de, D: Deserializer<'de>, V: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<ObjectOfObjects<V>>, D::Error> {
    let map = Option::<ObjectOfObjects<V>>::deserialize(deserializer)?;
    Ok(map.map(|map| {
        js_property_order(map)
            .into_iter()
            .map(|(key, inner)| (key, js_property_order(inner)))
            .collect()
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounds_like_math_round() {
        assert_eq!(js_round(2.5), 3.0);
        assert_eq!(js_round(-2.5), -2.0);
        assert_eq!(js_round(0.49999999999999994), 0.0);
        assert_eq!(js_round(1.4999), 1.0);
        assert!(js_round(-0.4).is_sign_negative());
        assert!(js_round(0.4).is_sign_positive());
        assert!(js_round(f64::NAN).is_nan());
        assert_eq!(js_round(f64::INFINITY), f64::INFINITY);
    }

    #[test]
    fn reads_infinite_numbers() {
        let read = |json: &str| number(&mut serde_json::Deserializer::from_str(json)).unwrap();
        assert_eq!(read("\"Infinity\""), f64::INFINITY);
        assert_eq!(read("\"-Infinity\""), f64::NEG_INFINITY);
        assert!(read("\"NaN\"").is_nan());
        assert_eq!(read("12"), 12.0);
        assert_eq!(read("-1.5"), -1.5);
    }

    #[test]
    fn objects_read_in_js_property_order() {
        let read = |json: &str| -> Vec<String> {
            let map: IndexMap<String, i32> =
                js_object(&mut serde_json::Deserializer::from_str(json)).unwrap();
            map.into_keys().collect()
        };
        // Array indices first, lowest first; then the rest as written ("01", "-1", "1.5" and
        // 2^32 - 1 aren't array indices)
        assert_eq!(
            read(
                r#"{"b": 1, "10": 2, "a": 3, "2": 4, "01": 5, "-1": 6, "1.5": 7, "0": 8, "4294967295": 9, "4294967294": 10}"#
            ),
            [
                "0",
                "2",
                "10",
                "4294967294",
                "b",
                "a",
                "01",
                "-1",
                "1.5",
                "4294967295"
            ]
        );
        assert_eq!(read(r#"{"z": 1, "y": 2}"#), ["z", "y"]);
        // A key written twice keeps its first place and its last value, as JSON.parse does
        let map: IndexMap<String, i32> = js_object(&mut serde_json::Deserializer::from_str(
            r#"{"a": 1, "b": 2, "a": 3}"#,
        ))
        .unwrap();
        assert_eq!(
            map.into_iter().collect::<Vec<_>>(),
            [("a".into(), 3), ("b".into(), 2)]
        );
    }
}
