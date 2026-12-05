//! JS number semantics the TS engine relies on: `Math.round`, `Math.max`, and numbers that can be
//! infinite. A saved fixture writes `Infinity`, `-Infinity` and `NaN` as strings (test/fixtures.ts),
//! while a live JS value crossing into WASM is a real number, so fields whose TS values can be
//! infinite read either (`#[serde(deserialize_with = "js::number")]`).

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
}
