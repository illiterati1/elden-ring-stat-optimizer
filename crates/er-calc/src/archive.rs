//! Compact storage for archived data fields (`#[rkyv(with = …)]`). Each adapter refuses a value it
//! can't give back exactly, so archiving fails instead of changing data.

use rkyv::rancor::{Fallible, Source};
use rkyv::with::{ArchiveWith, DeserializeWith, SerializeWith};
use rkyv::{Archive, Archived, Place};

#[derive(Debug)]
pub struct NotExact(pub &'static str, pub f64);
impl std::fmt::Display for NotExact {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "{} can't be stored exactly as {}", self.1, self.0)
    }
}
impl std::error::Error for NotExact {}

/// Whole thousandths in 0..=max, if `value` is exactly one (as the f64 the decimal parses to)
fn thousandths(value: f64, max: u16) -> Option<u16> {
    let k = (value * 1000.0).round();
    (k >= 0.0 && k <= max as f64 && k / 1000.0 == value).then_some(k as u16)
}

fn whole(value: f64, max: u8) -> Option<u8> {
    (value.fract() == 0.0 && value >= 0.0 && value <= max as f64).then_some(value as u8)
}

macro_rules! adapter {
    ($(#[$meta:meta])* $name:ident, $field:ty, $int:ty, $label:expr,
     encode: $encode:expr, decode: $decode:expr) => {
        $(#[$meta])*
        pub struct $name;

        impl ArchiveWith<$field> for $name {
            type Archived = Archived<$int>;
            type Resolver = ();
            fn resolve_with(field: &$field, _: (), out: Place<Self::Archived>) {
                let encode: fn(&$field) -> Option<$int> = $encode;
                encode(field).expect("checked when serializing").resolve((), out);
            }
        }

        impl<S: Fallible + ?Sized> SerializeWith<$field, S> for $name
        where
            S::Error: Source,
        {
            fn serialize_with(field: &$field, _: &mut S) -> Result<(), S::Error> {
                let encode: fn(&$field) -> Option<$int> = $encode;
                match encode(field) {
                    Some(_) => Ok(()),
                    None => Err(S::Error::new(NotExact($label, format!("{field:?}").parse().unwrap_or(f64::NAN)))),
                }
            }
        }

        impl<D: Fallible + ?Sized> DeserializeWith<Archived<$int>, $field, D> for $name {
            fn deserialize_with(archived: &Archived<$int>, _: &mut D) -> Result<$field, D::Error> {
                let decode: fn($int) -> $field = $decode;
                Ok(decode(<$int>::from(*archived)))
            }
        }
    };
}

adapter!(
    /// Seconds as whole thousandths (0 to 65.534 s)
    Millis, f64, u16, "thousandths",
    encode: |v| thousandths(*v, 0xFFFE),
    decode: |k| k as f64 / 1000.0
);
adapter!(
    /// Optional seconds as whole thousandths; 0xFFFF is None
    OptMillis, Option<f64>, u16, "thousandths",
    encode: |v| match v { None => Some(0xFFFF), Some(v) => thousandths(*v, 0xFFFE) },
    decode: |k| (k != 0xFFFF).then(|| k as f64 / 1000.0)
);
adapter!(
    /// A damage type (high byte) and a whole amount 0 to 255 (low byte): unupgraded attack
    TypedWhole8, (usize, f64), u16, "a damage type and a whole number 0 to 255",
    encode: |&(t, v)| if t < 12 { whole(v, 0xFF).map(|k| (t as u16) << 8 | k as u16) } else { None },
    decode: |k| ((k >> 8) as usize, (k & 0xFF) as f64)
);
adapter!(
    /// An optional id 0 to 254; 0xFF is None
    OptId8, Option<u8>, u8, "an id 0 to 254",
    encode: |v| match *v { None => Some(0xFF), Some(k) => (k != 0xFF).then_some(k) },
    decode: |k| (k != 0xFF).then_some(k)
);
adapter!(
    /// A whole number 0 to 254
    Whole8, f64, u8, "u8",
    encode: |v| whole(*v, 0xFE),
    decode: |k| k as f64
);
adapter!(
    /// An optional whole number 0 to 254; 0xFF is None
    OptWhole8, Option<f64>, u8, "u8",
    encode: |v| match v { None => Some(0xFF), Some(v) => whole(*v, 0xFE) },
    decode: |k| (k != 0xFF).then_some(k as f64)
);

/// An attack element correct table as bits: bit `type * 5 + attribute` of `own` is set where the
/// type scales with the weapon's own scaling; `rates` holds (bit, whole percent) for fixed rates
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize)]
pub struct CorrectBits {
    pub own: u64,
    pub rates: Vec<(u8, u8)>,
}

type CorrectTable = crate::attack_power::ByType<crate::attributes::ByAttribute<crate::weapon::Correct>>;
const ATTRIBUTES: usize = 5;

impl CorrectBits {
    /// None if an entry can't be stored exactly: `Own(false)`, or a rate that isn't a whole percent
    fn encode(table: &CorrectTable) -> Result<Self, NotExact> {
        use crate::weapon::Correct;
        let mut bits = CorrectBits { own: 0, rates: Vec::new() };
        for (damage_type, by_attribute) in table.0.iter().enumerate() {
            let Some(by_attribute) = by_attribute else { continue };
            for (attribute, correct) in by_attribute.0.iter().enumerate() {
                let bit = damage_type * ATTRIBUTES + attribute;
                match correct {
                    None => {}
                    Some(Correct::Own(true)) => bits.own |= 1 << bit,
                    Some(Correct::Own(false)) => return Err(NotExact("Correct::Own(true)", 0.0)),
                    Some(Correct::Rate(rate)) => {
                        let k = (rate * 100.0).round();
                        if !(0.0..=255.0).contains(&k) || k / 100.0 != *rate {
                            return Err(NotExact("a whole percent", *rate));
                        }
                        bits.rates.push((bit as u8, k as u8));
                    }
                }
            }
        }
        Ok(bits)
    }
}

/// `#[rkyv(with = CorrectAsBits)]` on a `ByType<ByAttribute<Correct>>`
pub struct CorrectAsBits;

impl ArchiveWith<CorrectTable> for CorrectAsBits {
    type Archived = ArchivedCorrectBits;
    type Resolver = CorrectBitsResolver;
    fn resolve_with(field: &CorrectTable, resolver: Self::Resolver, out: Place<Self::Archived>) {
        CorrectBits::encode(field).expect("checked when serializing").resolve(resolver, out);
    }
}

impl<S> SerializeWith<CorrectTable, S> for CorrectAsBits
where
    S: Fallible + rkyv::ser::Allocator + rkyv::ser::Writer + ?Sized,
    S::Error: Source,
{
    fn serialize_with(field: &CorrectTable, serializer: &mut S) -> Result<Self::Resolver, S::Error> {
        let bits = CorrectBits::encode(field).map_err(S::Error::new)?;
        rkyv::Serialize::serialize(&bits, serializer)
    }
}

impl<D: Fallible + ?Sized> DeserializeWith<ArchivedCorrectBits, CorrectTable, D> for CorrectAsBits {
    fn deserialize_with(archived: &ArchivedCorrectBits, _: &mut D) -> Result<CorrectTable, D::Error> {
        use crate::weapon::Correct;
        let mut table = CorrectTable::default();
        let mut set = |bit: usize, correct: Correct| {
            table.0[bit / ATTRIBUTES].get_or_insert_with(Default::default).0[bit % ATTRIBUTES] =
                Some(correct);
        };
        let own = u64::from(archived.own);
        for bit in (0..64).filter(|bit| own >> bit & 1 == 1) {
            set(bit, Correct::Own(true));
        }
        for rate in archived.rates.iter() {
            set(rate.0 as usize, Correct::Rate(rate.1 as f64 / 100.0));
        }
        Ok(table)
    }
}

/// A field the archive doesn't store because it's always empty there (set only on weapons
/// derived at runtime). Archiving refuses a value that is set, so nothing is dropped silently.
pub struct Unset;

#[derive(Debug)]
pub struct SetButNotStored;
impl std::fmt::Display for SetButNotStored {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "a field the archive doesn't store is set")
    }
}
impl std::error::Error for SetButNotStored {}

/// Values with an empty state: `None`, an empty map
pub trait Empty: Default {
    fn is_empty_value(&self) -> bool;
}
impl<T> Empty for Option<T> {
    fn is_empty_value(&self) -> bool {
        self.is_none()
    }
}
impl<K, V> Empty for std::collections::BTreeMap<K, V> {
    fn is_empty_value(&self) -> bool {
        self.is_empty()
    }
}

impl<F: Empty> ArchiveWith<F> for Unset {
    type Archived = ();
    type Resolver = ();
    fn resolve_with(_: &F, _: (), _: Place<()>) {}
}

impl<F: Empty, S: Fallible + ?Sized> SerializeWith<F, S> for Unset
where
    S::Error: Source,
{
    fn serialize_with(field: &F, _: &mut S) -> Result<(), S::Error> {
        if field.is_empty_value() {
            Ok(())
        } else {
            Err(S::Error::new(SetButNotStored))
        }
    }
}

impl<F: Empty, D: Fallible + ?Sized> DeserializeWith<(), F, D> for Unset {
    fn deserialize_with(_: &(), _: &mut D) -> Result<F, D::Error> {
        Ok(F::default())
    }
}
