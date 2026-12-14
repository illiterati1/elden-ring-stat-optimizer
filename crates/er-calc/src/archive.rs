//! Compact storage for archived data fields (`#[rkyv(with = …)]`). Each adapter refuses a value it
//! can't give back exactly, so archiving fails instead of changing data.

use rkyv::rancor::{Fallible, Source};
use std::sync::Arc;

use crate::attack_power::{ALL_DAMAGE_TYPES, ATTACK_POWER_TYPE_COUNT, MADNESS, POISON};
use crate::requests::data::{Cancels, ItemRange, Landing, RareStepTiming, Recovery, StepTiming};

use rkyv::de::pooling::{ErasedPtr, Pooling, PoolingState};
use rkyv::rc::{ArcFlavor, ArchivedRc, RcResolver};
use rkyv::vec::{ArchivedVec, VecResolver};
use rkyv::with::{ArchiveWith, DeserializeWith, SerializeWith, With};
use rkyv::{Archive, Archived, Place};

#[derive(Debug)]
pub struct NotExact(pub &'static str, pub f64);
impl std::fmt::Display for NotExact {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "{} can't be stored exactly as {}", self.1, self.0)
    }
}
impl std::error::Error for NotExact {}

/// [`NotExact`] for any value, by its Debug text
#[derive(Debug)]
pub struct NotStorable(pub &'static str, pub String);
impl std::fmt::Display for NotStorable {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "{} can't be stored exactly as {}", self.1, self.0)
    }
}
impl std::error::Error for NotStorable {}

/// Whole thousandths in 0..=max, if `value` is exactly one (as the f64 the decimal parses to).
/// Refuses -0.0, which would come back as +0.0.
fn thousandths(value: f64, max: u16) -> Option<u16> {
    let k = (value * 1000.0).round();
    (k >= 0.0 && k <= max as f64 && k / 1000.0 == value && value.is_sign_positive()).then_some(k as u16)
}

/// Whole ten-thousandths in 0..=0xFFFF, if `value` is exactly one (not -0.0)
fn ten_thousandths(value: f64) -> Option<u16> {
    let k = (value * 10000.0).round();
    ((0.0..=65535.0).contains(&k) && k / 10000.0 == value && value.is_sign_positive()).then_some(k as u16)
}

/// A whole number 0 to max (not -0.0, which would come back as +0.0)
fn whole(value: f64, max: u8) -> Option<u8> {
    whole16(value, max as u16).map(|k| k as u8)
}

/// A whole number 0 to max (not -0.0)
pub(crate) fn whole16(value: f64, max: u16) -> Option<u16> {
    (value.fract() == 0.0 && value >= 0.0 && value <= max as f64 && value.is_sign_positive()).then_some(value as u16)
}

/// Whole tenths 0 to max, if `value` is exactly one (not -0.0)
pub(crate) fn tenths(value: f64, max: u16) -> Option<u16> {
    let k = (value * 10.0).round();
    (k >= 0.0 && k <= max as f64 && k / 10.0 == value && value.is_sign_positive()).then_some(k as u16)
}

/// Seconds as whole thousandths -32.767 to 32.767 (i16::MIN is left for None), if `value` is
/// exactly one (not -0.0)
fn signed_thousandths(value: f64) -> Option<i16> {
    let k = (value * 1000.0).round();
    (k.abs() <= i16::MAX as f64 && k / 1000.0 == value && (value != 0.0 || value.is_sign_positive()))
        .then_some(k as i16)
}

/// Whole hundredths 0 to max, if `value` is exactly one (not -0.0)
fn hundredths(value: f64, max: u32) -> Option<u32> {
    let k = (value * 100.0).round();
    (k >= 0.0 && k <= max as f64 && k / 100.0 == value && value.is_sign_positive()).then_some(k as u32)
}

/// Whole thousandths in 0..=max as a u32, if `value` is exactly one (not -0.0)
pub(crate) fn thousandths32(value: f64, max: u32) -> Option<u32> {
    let k = (value * 1000.0).round();
    (k >= 0.0 && k <= max as f64 && k / 1000.0 == value && value.is_sign_positive()).then_some(k as u32)
}

/// Whole millionths in 0..=max, if `value` is exactly one (not -0.0)
pub(crate) fn millionths(value: f64, max: u32) -> Option<u32> {
    let k = (value * 1_000_000.0).round();
    (k >= 0.0 && k <= max as f64 && k / 1_000_000.0 == value && value.is_sign_positive()).then_some(k as u32)
}

/// Whole tenths -3276.7 to 3276.7, if `value` is exactly one (not -0.0)
pub(crate) fn signed_tenths(value: f64) -> Option<i16> {
    let k = (value * 10.0).round();
    (k.abs() <= i16::MAX as f64 && k / 10.0 == value && (value != 0.0 || value.is_sign_positive())).then_some(k as i16)
}

/// Whole hundredths 0 to 655.34 as a u16 (0xFFFF is left for None), if `value` is exactly one
/// (not -0.0)
pub(crate) fn hundredths16(value: f64) -> Option<u16> {
    hundredths(value, 0xFFFE).map(|k| k as u16)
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
                    None => Err(S::Error::new(NotStorable($label, format!("{field:?}")))),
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
    /// Seconds, maybe negative (a hit before its part's animation starts), as whole thousandths
    /// (-32.767 to 32.767 s)
    SignedMillis, f64, i16, "signed thousandths",
    encode: |v| signed_thousandths(*v),
    decode: |k| k as f64 / 1000.0
);
adapter!(
    /// Optional seconds, maybe negative, as whole thousandths; i16::MIN is None
    OptSignedMillis, Option<f64>, i16, "signed thousandths",
    encode: |v| match v { None => Some(i16::MIN), Some(v) => signed_thousandths(*v) },
    decode: |k| (k != i16::MIN).then(|| k as f64 / 1000.0)
);
adapter!(
    /// An optional number of whole tenths 0 to 6553.4; 0xFFFF is None
    OptTenths, Option<f64>, u16, "tenths",
    encode: |v| match v { None => Some(0xFFFF), Some(v) => tenths(*v, 0xFFFE) },
    decode: |k| (k != 0xFFFF).then(|| k as f64 / 10.0)
);
adapter!(
    /// An optional rate as whole ten-thousandths 0 to 6.5534; 0xFFFF is None
    OptTenThousandths, Option<f64>, u16, "ten-thousandths",
    encode: |v| match v { None => Some(0xFFFF), Some(v) => ten_thousandths(*v).filter(|&k| k != 0xFFFF) },
    decode: |k| (k != 0xFFFF).then(|| k as f64 / 10000.0)
);
adapter!(
    /// A damage type (high byte) and a whole amount 0 to 255 (low byte): unupgraded attack
    TypedWhole8, (usize, f64), u16, "a damage type and a whole number 0 to 255",
    encode: |&(t, v)| if t < ATTACK_POWER_TYPE_COUNT { whole(v, 0xFF).map(|k| (t as u16) << 8 | k as u16) } else { None },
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

adapter!(
    /// A whole number 0 to 65535
    Whole16, f64, u16, "u16",
    encode: |v| whole16(*v, 0xFFFF),
    decode: |k| k as f64
);
adapter!(
    /// An optional id 0 to 65534; 0xFFFF is None
    OptId16, Option<u16>, u16, "an id 0 to 65534",
    encode: |v| match *v { None => Some(0xFFFF), Some(k) => (k != 0xFFFF).then_some(k) },
    decode: |k| (k != 0xFFFF).then_some(k)
);
adapter!(
    /// An optional number 0 to 65534; 0xFFFF is None
    OptU16, Option<u16>, u16, "a number 0 to 65534",
    encode: |v| match *v { None => Some(0xFFFF), Some(k) => (k != 0xFFFF).then_some(k) },
    decode: |k| (k != 0xFFFF).then_some(k)
);
adapter!(
    /// Attack subcategories, up to 4 of them, each 1 to 255: a byte each (first in the low byte),
    /// 0 past the last
    Categories4, Vec<u8>, u32, "up to 4 numbers 1 to 255",
    encode: |list| match list.len() {
        0..=4 if !list.contains(&0) => Some(list.iter().rev().fold(0u32, |bits, &c| bits << 8 | c as u32)),
        _ => None,
    },
    decode: |k| (0..4).map(|i| (k >> (8 * i)) as u8).take_while(|&c| c != 0).collect()
);
adapter!(
    /// A flail's optional sweet spot: 0xFFFF None, 0xFE00 / 0xFE01 all hits' (false / true), else
    /// by hit for up to 8 hits: the count in the high byte and hit i's flag in bit i
    SweetSpotBits, Option<crate::requests::data::SweetSpot>, u16, "a sweet spot for up to 8 hits",
    encode: |v| {
        use crate::requests::data::SweetSpot;
        match v {
            None => Some(0xFFFF),
            Some(SweetSpot::All(all)) => Some(0xFE00 | *all as u16),
            Some(SweetSpot::ByHit(hits)) if hits.len() <= 8 => Some(
                (hits.len() as u16) << 8
                    | hits.iter().enumerate().fold(0, |bits, (i, &hit)| bits | (hit as u16) << i),
            ),
            Some(SweetSpot::ByHit(_)) => None,
        }
    },
    decode: |k| {
        use crate::requests::data::SweetSpot;
        match k >> 8 {
            0xFF => None,
            0xFE => Some(SweetSpot::All(k & 1 == 1)),
            count => Some(SweetSpot::ByHit((0..count).map(|i| k >> i & 1 == 1).collect())),
        }
    }
);

adapter!(
    /// An optional rate as whole hundredths 0 to 655.34; 0xFFFF is None
    OptHundredths, Option<f64>, u16, "hundredths",
    encode: |v| match v { None => Some(0xFFFF), Some(v) => hundredths16(*v) },
    decode: |k| (k != 0xFFFF).then(|| k as f64 / 100.0)
);

/// Fixed-length arrays of f64s, each as a whole number of tenths
macro_rules! tenths_array {
    ($(#[$meta:meta])* $name:ident, $len:expr, $int:ty, $label:expr, encode: $encode:expr) => {
        $(#[$meta])*
        pub struct $name;

        impl $name {
            /// The values as stored, if each is exactly one
            pub fn encode(values: &[f64; $len]) -> Result<[$int; $len], NotExact> {
                let encode: fn(f64) -> Option<$int> = $encode;
                let mut out = [0; $len];
                for (out, &value) in out.iter_mut().zip(values) {
                    *out = encode(value).ok_or(NotExact($label, value))?;
                }
                Ok(out)
            }
        }

        impl ArchiveWith<[f64; $len]> for $name {
            type Archived = Archived<[$int; $len]>;
            type Resolver = [(); $len];
            fn resolve_with(field: &[f64; $len], resolver: Self::Resolver, out: Place<Self::Archived>) {
                Self::encode(field).expect("checked when serializing").resolve(resolver, out);
            }
        }

        impl<S: Fallible + ?Sized> SerializeWith<[f64; $len], S> for $name
        where
            S::Error: Source,
        {
            fn serialize_with(field: &[f64; $len], _: &mut S) -> Result<Self::Resolver, S::Error> {
                Self::encode(field).map_err(S::Error::new)?;
                Ok([(); $len])
            }
        }

        impl<D: Fallible + ?Sized> DeserializeWith<Archived<[$int; $len]>, [f64; $len], D> for $name {
            fn deserialize_with(archived: &Archived<[$int; $len]>, _: &mut D) -> Result<[f64; $len], D::Error> {
                Ok(archived.map(|k| <$int>::from(k) as f64 / 10.0))
            }
        }
    };
}

tenths_array!(
    /// An enemy's defenses (physical, magic, fire, lightning, holy) as whole tenths 0 to 6553.5
    DefenseTenths, 5, u16, "tenths 0 to 6553.5",
    encode: |v| tenths(v, 0xFFFF)
);
tenths_array!(
    /// An enemy's negations (standard, slash, strike, pierce, magic, fire, lightning, holy) as
    /// whole tenths -3276.7 to 3276.7
    NegationTenths, 8, i16, "signed tenths",
    encode: signed_tenths
);

/// An enemy's NG+ stats as archived: HP in whole thousandths (u32::MAX: the enemy has no NG+
/// stats), the Radahn HP rate in whole millionths (u32::MAX: none) and the defense set's index
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct StoredNgPlus {
    pub hp: u32,
    pub radahn_hp_rate: u32,
    pub defense: u16,
}

type EnemyNgPlus = crate::requests::data::EnemyNgPlus;

impl StoredNgPlus {
    const NONE: StoredNgPlus = StoredNgPlus {
        hp: u32::MAX,
        radahn_hp_rate: u32::MAX,
        defense: 0,
    };

    /// The stored form, if every value can be stored exactly
    pub fn encode(ng_plus: Option<&EnemyNgPlus>) -> Result<Self, NotExact> {
        let Some(ng_plus) = ng_plus else {
            return Ok(Self::NONE);
        };
        Ok(StoredNgPlus {
            hp: thousandths32(ng_plus.hp, u32::MAX - 1).ok_or(NotExact("thousandths", ng_plus.hp))?,
            radahn_hp_rate: match ng_plus.radahn_hp_rate {
                None => u32::MAX,
                Some(rate) => millionths(rate, u32::MAX - 1).ok_or(NotExact("millionths", rate))?,
            },
            defense: ng_plus.defense,
        })
    }

    fn decode(self) -> Result<Option<EnemyNgPlus>, InvalidNgPlus> {
        if self.hp == u32::MAX {
            return if self == Self::NONE {
                Ok(None)
            } else {
                Err(InvalidNgPlus(self))
            };
        }
        Ok(Some(EnemyNgPlus {
            hp: self.hp as f64 / 1000.0,
            defense: self.defense,
            radahn_hp_rate: (self.radahn_hp_rate != u32::MAX).then(|| self.radahn_hp_rate as f64 / 1_000_000.0),
        }))
    }
}

/// Archived NG+ stats marked as none (HP u32::MAX) but with other fields set
#[derive(Debug)]
pub struct InvalidNgPlus(pub StoredNgPlus);
impl std::fmt::Display for InvalidNgPlus {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "archived NG+ stats with no HP but other fields set: {:?}", self.0)
    }
}
impl std::error::Error for InvalidNgPlus {}

/// `#[rkyv(with = NgPlusStored)]` on an enemy's `Option<EnemyNgPlus>`: archived as a
/// [`StoredNgPlus`] (12 bytes, not 16 for an option)
pub struct NgPlusStored;

impl ArchiveWith<Option<EnemyNgPlus>> for NgPlusStored {
    type Archived = ArchivedStoredNgPlus;
    type Resolver = StoredNgPlusResolver;
    fn resolve_with(field: &Option<EnemyNgPlus>, resolver: Self::Resolver, out: Place<Self::Archived>) {
        StoredNgPlus::encode(field.as_ref())
            .expect("checked when serializing")
            .resolve(resolver, out);
    }
}

impl<S> SerializeWith<Option<EnemyNgPlus>, S> for NgPlusStored
where
    S: Fallible + ?Sized,
    S::Error: Source,
{
    fn serialize_with(field: &Option<EnemyNgPlus>, serializer: &mut S) -> Result<Self::Resolver, S::Error> {
        let stored = StoredNgPlus::encode(field.as_ref()).map_err(S::Error::new)?;
        rkyv::Serialize::serialize(&stored, serializer)
    }
}

impl<D> DeserializeWith<ArchivedStoredNgPlus, Option<EnemyNgPlus>, D> for NgPlusStored
where
    D: Fallible + ?Sized,
    D::Error: Source,
{
    fn deserialize_with(archived: &ArchivedStoredNgPlus, _: &mut D) -> Result<Option<EnemyNgPlus>, D::Error> {
        let stored = StoredNgPlus {
            hp: archived.hp.to_native(),
            radahn_hp_rate: archived.radahn_hp_rate.to_native(),
            defense: archived.defense.to_native(),
        };
        stored.decode().map_err(D::Error::new)
    }
}

/// A motion value as stored: one in whole hundredths (146.05 isn't exact as an f32), or a whole
/// number for each damage type: a byte each if all are 0 to 255, else (some skills' 800) a u16 each
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize)]
pub enum MotionValueStored {
    One(u32),
    ByType(Box<[u8; ALL_DAMAGE_TYPES.len()]>),
    ByTypeWide(Box<[u16; ALL_DAMAGE_TYPES.len()]>),
}

type MotionValue = crate::requests::data::MotionValue;

impl MotionValueStored {
    fn encode(value: &MotionValue) -> Result<Self, NotExact> {
        match value {
            MotionValue::One(v) => hundredths(*v, u32::MAX)
                .map(Self::One)
                .ok_or(NotExact("hundredths", *v)),
            MotionValue::ByType(values) => {
                let wide = values
                    .iter()
                    .map(|&v| whole16(v, 0xFFFF).ok_or(NotExact("a whole number 0 to 65535", v)))
                    .collect::<Result<Vec<u16>, _>>()?;
                let len = wide.len();
                let one_each = || NotExact("one motion value for each damage type", len as f64);
                if wide.iter().all(|&k| k <= 0xFF) {
                    let bytes: Vec<u8> = wide.iter().map(|&k| k as u8).collect();
                    Ok(Self::ByType(Box::new(bytes.try_into().map_err(|_| one_each())?)))
                } else {
                    Ok(Self::ByTypeWide(Box::new(wide.try_into().map_err(|_| one_each())?)))
                }
            }
        }
    }
}

/// `#[rkyv(with = MotionValueFixed)]` on a moveset or skill hit's `MotionValue`
pub struct MotionValueFixed;

impl ArchiveWith<MotionValue> for MotionValueFixed {
    type Archived = ArchivedMotionValueStored;
    type Resolver = MotionValueStoredResolver;
    fn resolve_with(field: &MotionValue, resolver: Self::Resolver, out: Place<Self::Archived>) {
        MotionValueStored::encode(field)
            .expect("checked when serializing")
            .resolve(resolver, out);
    }
}

impl<S> SerializeWith<MotionValue, S> for MotionValueFixed
where
    S: Fallible + rkyv::ser::Allocator + rkyv::ser::Writer + ?Sized,
    S::Error: Source,
{
    fn serialize_with(field: &MotionValue, serializer: &mut S) -> Result<Self::Resolver, S::Error> {
        let stored = MotionValueStored::encode(field).map_err(S::Error::new)?;
        rkyv::Serialize::serialize(&stored, serializer)
    }
}

impl<D: Fallible + ?Sized> DeserializeWith<ArchivedMotionValueStored, MotionValue, D> for MotionValueFixed {
    fn deserialize_with(archived: &ArchivedMotionValueStored, _: &mut D) -> Result<MotionValue, D::Error> {
        Ok(match archived {
            ArchivedMotionValueStored::One(k) => MotionValue::One(u32::from(*k) as f64 / 100.0),
            ArchivedMotionValueStored::ByType(values) => {
                MotionValue::ByType(values.iter().map(|&k| k as f64).collect())
            }
            ArchivedMotionValueStored::ByTypeWide(values) => {
                MotionValue::ByType(values.iter().map(|&k| u16::from(k) as f64).collect())
            }
        })
    }
}

/// A [`StepTiming`] as archived: a jumping attack's landing goes with the rare fields (in a box
/// that only a sixth of the steps have) and the other steps' roll, move and jump in the record, so
/// a step's recovery takes 6 bytes in the record, not an 8 byte enum.
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize)]
pub struct StoredStepTiming {
    // Archived layout (see examples/moveset_layout.rs): 32 bytes, no padding
    #[rkyv(with = rkyv::with::Niche)]
    pub rare: Option<Box<StoredRareStepTiming>>,
    pub hits: ItemRange,
    #[rkyv(with = OptMillis)]
    pub right_hand_attack: Option<f64>,
    #[rkyv(with = OptMillis)]
    pub left_hand_attack: Option<f64>,
    #[rkyv(with = OptMillis)]
    pub quick_l2: Option<f64>,
    #[rkyv(with = OptMillis)]
    pub l2: Option<f64>,
    #[rkyv(with = OptMillis)]
    pub roll: Option<f64>,
    #[rkyv(with = OptMillis)]
    pub block: Option<f64>,
    #[rkyv(with = OptMillis)]
    pub move_: Option<f64>,
    #[rkyv(with = OptMillis)]
    pub jump: Option<f64>,
    pub cancels: Cancels,
    #[rkyv(with = OptWhole8)]
    pub stamina: Option<f64>,
    #[rkyv(with = OptWhole8)]
    pub left_stamina: Option<f64>,
}

/// A step's rare fields and landing, as archived
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize)]
pub struct StoredRareStepTiming {
    pub rare: RareStepTiming,
    pub landing: Option<Landing>,
}

impl From<&StepTiming> for StoredStepTiming {
    fn from(step: &StepTiming) -> Self {
        let (roll, move_, jump, landing) = step.recovery.parts();
        let rare = step.rare.as_deref().cloned().unwrap_or_default();
        let rare = (rare != RareStepTiming::default() || landing.is_some()).then(|| {
            Box::new(StoredRareStepTiming {
                rare,
                landing: landing.cloned(),
            })
        });
        StoredStepTiming {
            rare,
            hits: step.hits,
            right_hand_attack: step.right_hand_attack,
            left_hand_attack: step.left_hand_attack,
            quick_l2: step.quick_l2,
            l2: step.l2,
            roll,
            block: step.block,
            move_,
            jump,
            cancels: step.cancels.clone(),
            stamina: step.stamina,
            left_stamina: step.left_stamina,
        }
    }
}

impl TryFrom<StoredStepTiming> for StepTiming {
    type Error = String;
    fn try_from(stored: StoredStepTiming) -> Result<Self, String> {
        let (rare, landing) = match stored.rare {
            Some(rare) => (Some(rare.rare), rare.landing),
            None => (None, None),
        };
        Ok(StepTiming {
            rare: rare.filter(|rare| *rare != RareStepTiming::default()).map(Box::new),
            hits: stored.hits,
            right_hand_attack: stored.right_hand_attack,
            left_hand_attack: stored.left_hand_attack,
            quick_l2: stored.quick_l2,
            l2: stored.l2,
            block: stored.block,
            recovery: Recovery::from_parts(stored.roll, stored.move_, stored.jump, landing)?,
            cancels: stored.cancels,
            stamina: stored.stamina,
            left_stamina: stored.left_stamina,
        })
    }
}

/// An archived step that isn't a [`StepTiming`] (e.g. both a landing and roll/move/jump)
#[derive(Debug)]
pub struct InvalidStep(pub String);
impl std::fmt::Display for InvalidStep {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "archived step: {}", self.0)
    }
}
impl std::error::Error for InvalidStep {}

/// `#[rkyv(with = StepTimingAsStored)]` on a [`StepTiming`]: archived as a [`StoredStepTiming`]
pub struct StepTimingAsStored;

impl ArchiveWith<StepTiming> for StepTimingAsStored {
    type Archived = ArchivedStoredStepTiming;
    type Resolver = StoredStepTimingResolver;
    fn resolve_with(field: &StepTiming, resolver: Self::Resolver, out: Place<Self::Archived>) {
        StoredStepTiming::from(field).resolve(resolver, out);
    }
}

impl<S> SerializeWith<StepTiming, S> for StepTimingAsStored
where
    S: Fallible + ?Sized,
    StoredStepTiming: rkyv::Serialize<S>,
{
    fn serialize_with(field: &StepTiming, serializer: &mut S) -> Result<Self::Resolver, S::Error> {
        rkyv::Serialize::serialize(&StoredStepTiming::from(field), serializer)
    }
}

impl<D> DeserializeWith<ArchivedStoredStepTiming, StepTiming, D> for StepTimingAsStored
where
    D: Fallible + ?Sized,
    D::Error: Source,
    ArchivedStoredStepTiming: rkyv::Deserialize<StoredStepTiming, D>,
{
    fn deserialize_with(archived: &ArchivedStoredStepTiming, deserializer: &mut D) -> Result<StepTiming, D::Error> {
        let stored = rkyv::Deserialize::deserialize(archived, deserializer)?;
        StepTiming::try_from(stored).map_err(|e| D::Error::new(InvalidStep(e)))
    }
}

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
        let mut bits = CorrectBits {
            own: 0,
            rates: Vec::new(),
        };
        for (damage_type, by_attribute) in table.0.iter().enumerate() {
            let Some(by_attribute) = by_attribute else {
                continue;
            };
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
        CorrectBits::encode(field)
            .expect("checked when serializing")
            .resolve(resolver, out);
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
            table.0[bit / ATTRIBUTES].get_or_insert_with(Default::default).0[bit % ATTRIBUTES] = Some(correct);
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

/// `#[rkyv(with = Shared<W>)]` on an `Arc<T>`: the value archived with `W`, still shared. Like
/// rkyv's own `Arc` support, the serializer stores a value once per `Arc` (by address) and the
/// deserializer gives back one `Arc` per archived value.
///
/// Invariant: sharing is keyed by address only, so every `Arc` pointing at a given value must be
/// archived through the same `Shared<W>`. Otherwise the same address gets archived twice with
/// different adapters, and on load two different `T`s with the same archived type through
/// different adapters would collide in the deserializer's pool: `downcast_unchecked` would be
/// undefined behaviour, and validation doesn't catch it. Today only `Weapon.status_attack`,
/// `Weapon.reinforce` and `RareAshHit.correct` use it, each with one adapter.
pub struct Shared<W>(std::marker::PhantomData<W>);

impl<T, W: ArchiveWith<T>> ArchiveWith<Arc<T>> for Shared<W>
where
    W::Archived: rkyv::traits::ArchivePointee,
{
    type Archived = ArchivedRc<W::Archived, ArcFlavor>;
    type Resolver = RcResolver;
    fn resolve_with(field: &Arc<T>, resolver: RcResolver, out: Place<Self::Archived>) {
        ArchivedRc::resolve_from_ref(With::<T, W>::cast(field), resolver, out);
    }
}

impl<T, W, S> SerializeWith<Arc<T>, S> for Shared<W>
where
    W: SerializeWith<T, S>,
    W::Archived: rkyv::traits::ArchivePointee,
    S: Fallible + rkyv::ser::Writer + rkyv::ser::Sharing + ?Sized,
    S::Error: Source,
{
    fn serialize_with(field: &Arc<T>, serializer: &mut S) -> Result<RcResolver, S::Error> {
        // With::cast keeps the address, which is what the serializer shares by
        ArchivedRc::<W::Archived, ArcFlavor>::serialize_from_ref(With::<T, W>::cast(field), serializer)
    }
}

/// Why a `WeaponReinforce` can't be stored
#[derive(Debug)]
enum ReinforceRefused {
    NotExact(NotExact),
    MissingScalingRate,
    PartialAttackRates(usize),
}
impl From<NotExact> for ReinforceRefused {
    fn from(e: NotExact) -> Self {
        Self::NotExact(e)
    }
}
impl std::fmt::Display for ReinforceRefused {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Self::NotExact(e) => e.fmt(f),
            Self::MissingScalingRate => {
                write!(
                    f,
                    "a scaling rate is unset, but the archive stores one for every attribute"
                )
            }
            Self::PartialAttackRates(n) => {
                write!(
                    f,
                    "{n} attack rates isn't a whole number of levels of {ATTACK_POWER_TYPE_COUNT}"
                )
            }
        }
    }
}
impl std::error::Error for ReinforceRefused {}

#[derive(Debug)]
struct CyclicShared;
impl std::fmt::Display for CyclicShared {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        write!(f, "a shared value contains itself")
    }
}
impl std::error::Error for CyclicShared {}

impl<T, W, D> DeserializeWith<ArchivedRc<W::Archived, ArcFlavor>, Arc<T>, D> for Shared<W>
where
    T: 'static,
    W: ArchiveWith<T> + DeserializeWith<W::Archived, T, D>,
    W::Archived: rkyv::traits::ArchivePointee,
    D: Fallible + Pooling + ?Sized,
    D::Error: Source,
{
    fn deserialize_with(field: &ArchivedRc<W::Archived, ArcFlavor>, deserializer: &mut D) -> Result<Arc<T>, D::Error> {
        unsafe fn drop_arc<T>(ptr: ErasedPtr) {
            drop(unsafe { Arc::from_raw(ptr.downcast_unchecked::<T>()) })
        }
        let archived = field.get();
        let address = archived as *const W::Archived as usize;
        let ptr: *const T = match deserializer.start_pooling(address) {
            PoolingState::Started => {
                let ptr = Arc::into_raw(Arc::new(W::deserialize_with(archived, deserializer)?));
                // SAFETY: the pool owns this count of the Arc and drops it with drop_arc::<T>
                unsafe { deserializer.finish_pooling(address, ErasedPtr::new(ptr.cast_mut()), drop_arc::<T>)? };
                ptr
            }
            PoolingState::Pending => return Err(D::Error::new(CyclicShared)),
            // SAFETY: only this impl pools at this address, with a T from Arc::into_raw. That holds
            // only under the invariant on `Shared`: one adapter (so one T) per shared value.
            PoolingState::Finished(ptr) => unsafe { ptr.downcast_unchecked::<T>() },
        };
        // SAFETY: ptr is from Arc::into_raw and the pool holds a count, so it's alive
        unsafe {
            Arc::increment_strong_count(ptr);
            Ok(Arc::from_raw(ptr))
        }
    }
}

/// Status buildup by upgrade level, one byte per status type (attack types `POISON` to `MADNESS`:
/// poison, scarlet rot, bleed, frost, sleep, madness), 0 if not set. Refuses other types and values that aren't
/// whole numbers 1 to 255.
pub struct StatusBytes;

const STATUS_TYPES: std::ops::RangeInclusive<usize> = POISON..=MADNESS;
const STATUS_STORED: usize = MADNESS - POISON + 1;
type StatusLevels = Vec<crate::attack_power::ByType<f64>>;

fn status_bytes(levels: &StatusLevels) -> Result<Vec<[u8; STATUS_STORED]>, NotExact> {
    levels
        .iter()
        .map(|level| {
            let mut bytes = [0u8; STATUS_STORED];
            for (damage_type, &value) in level.entries() {
                if !STATUS_TYPES.contains(&damage_type) {
                    return Err(NotExact("buildup of a status type (POISON to MADNESS)", value));
                }
                bytes[damage_type - STATUS_TYPES.start()] = whole(value, 0xFF)
                    .filter(|&k| k != 0)
                    .ok_or(NotExact("a whole number 1 to 255", value))?;
            }
            Ok(bytes)
        })
        .collect()
}

impl ArchiveWith<StatusLevels> for StatusBytes {
    type Archived = ArchivedVec<[u8; STATUS_STORED]>;
    type Resolver = VecResolver;
    fn resolve_with(field: &StatusLevels, resolver: VecResolver, out: Place<Self::Archived>) {
        ArchivedVec::resolve_from_len(field.len(), resolver, out);
    }
}

impl<S> SerializeWith<StatusLevels, S> for StatusBytes
where
    S: Fallible + rkyv::ser::Allocator + rkyv::ser::Writer + ?Sized,
    S::Error: Source,
{
    fn serialize_with(field: &StatusLevels, serializer: &mut S) -> Result<VecResolver, S::Error> {
        let bytes = status_bytes(field).map_err(S::Error::new)?;
        ArchivedVec::<[u8; STATUS_STORED]>::serialize_from_slice(&bytes, serializer)
    }
}

impl<D: Fallible + ?Sized> DeserializeWith<ArchivedVec<[u8; STATUS_STORED]>, StatusLevels, D> for StatusBytes {
    fn deserialize_with(archived: &ArchivedVec<[u8; STATUS_STORED]>, _: &mut D) -> Result<StatusLevels, D::Error> {
        Ok(archived
            .iter()
            .map(|bytes| {
                let mut level = crate::attack_power::ByType::default();
                for (i, &k) in bytes.iter().enumerate() {
                    if k != 0 {
                        level.0[STATUS_TYPES.start() + i] = Some(k as f64);
                    }
                }
                level
            })
            .collect())
    }
}

/// A `WeaponReinforce` as ten-thousandths (Lightning's attack rates go up by 0.0376 a level): per
/// upgrade level, the attack rates of the damage types and the scaling rates of the 5 attributes
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize)]
pub struct ReinforceFixed {
    pub attack_rates: Vec<[u16; ATTACK_TYPES_STORED]>,
    pub scaling_rates: Vec<[u16; ATTRIBUTES]>,
}

const ATTACK_TYPES_STORED: usize = ALL_DAMAGE_TYPES.len();
const ATTACK_TYPES: usize = ATTACK_POWER_TYPE_COUNT;

impl ReinforceFixed {
    /// Refuses attack rates that aren't a whole number of levels or are set for the non-damage types, unset scaling
    /// rates, and rates that aren't whole ten-thousandths 0 to 6.5535
    fn encode(reinforce: &crate::weapon::WeaponReinforce) -> Result<Self, ReinforceRefused> {
        let fixed = |v: f64| ten_thousandths(v).ok_or(NotExact("ten-thousandths", v));
        if !reinforce.attack_rates.len().is_multiple_of(ATTACK_TYPES) {
            return Err(ReinforceRefused::PartialAttackRates(reinforce.attack_rates.len()));
        }
        let attack_rates = reinforce
            .attack_rates
            .chunks(ATTACK_TYPES)
            .map(|level| {
                if let Some(&v) = level[ATTACK_TYPES_STORED..].iter().find(|v| v.to_bits() != 0) {
                    return Err(NotExact("an attack rate of 0 for the non-damage types", v).into());
                }
                let mut out = [0; ATTACK_TYPES_STORED];
                for (o, &v) in out.iter_mut().zip(level) {
                    *o = fixed(v)?;
                }
                Ok(out)
            })
            .collect::<Result<_, ReinforceRefused>>()?;
        let scaling_rates = reinforce
            .scaling_rates
            .iter()
            .map(|level| {
                let mut out = [0; ATTRIBUTES];
                for (o, v) in out.iter_mut().zip(&level.0) {
                    *o = fixed(v.ok_or(ReinforceRefused::MissingScalingRate)?)?;
                }
                Ok(out)
            })
            .collect::<Result<_, ReinforceRefused>>()?;
        Ok(ReinforceFixed {
            attack_rates,
            scaling_rates,
        })
    }
}

/// `#[rkyv(with = ReinforceAsFixed)]` on a `WeaponReinforce`
pub struct ReinforceAsFixed;

impl ArchiveWith<crate::weapon::WeaponReinforce> for ReinforceAsFixed {
    type Archived = ArchivedReinforceFixed;
    type Resolver = ReinforceFixedResolver;
    fn resolve_with(field: &crate::weapon::WeaponReinforce, resolver: Self::Resolver, out: Place<Self::Archived>) {
        ReinforceFixed::encode(field)
            .expect("checked when serializing")
            .resolve(resolver, out);
    }
}

impl<S> SerializeWith<crate::weapon::WeaponReinforce, S> for ReinforceAsFixed
where
    S: Fallible + rkyv::ser::Allocator + rkyv::ser::Writer + ?Sized,
    S::Error: Source,
{
    fn serialize_with(field: &crate::weapon::WeaponReinforce, serializer: &mut S) -> Result<Self::Resolver, S::Error> {
        let fixed = ReinforceFixed::encode(field).map_err(S::Error::new)?;
        rkyv::Serialize::serialize(&fixed, serializer)
    }
}

impl<D: Fallible + ?Sized> DeserializeWith<ArchivedReinforceFixed, crate::weapon::WeaponReinforce, D>
    for ReinforceAsFixed
{
    fn deserialize_with(
        archived: &ArchivedReinforceFixed,
        _: &mut D,
    ) -> Result<crate::weapon::WeaponReinforce, D::Error> {
        let rate = |k: &Archived<u16>| u16::from(*k) as f64 / 10000.0;
        let mut attack_rates = Vec::with_capacity(archived.attack_rates.len() * ATTACK_TYPES);
        for level in archived.attack_rates.iter() {
            attack_rates.extend(level.iter().map(rate));
            attack_rates.extend([0.0; ATTACK_TYPES - ATTACK_TYPES_STORED]);
        }
        let scaling_rates = archived
            .scaling_rates
            .iter()
            .map(|level| crate::attributes::ByAttribute(std::array::from_fn(|i| Some(rate(&level[i])))))
            .collect();
        Ok(crate::weapon::WeaponReinforce {
            attack_rates,
            scaling_rates,
        })
    }
}

/// Niche for an optional shared pointer (`MapNiche<Shared<W>, NullRc>`): `None` is an invalid
/// relative pointer, so `Option<Arc<T>>` archives in 4 bytes, not 8. rkyv has this for
/// `ArchivedBox` (`Null`) but not `ArchivedRc`; this is the same.
pub struct NullRc;

impl<T: rkyv::traits::ArchivePointee + ?Sized, F> rkyv::niche::niching::Niching<ArchivedRc<T, F>> for NullRc {
    unsafe fn is_niched(niched: *const ArchivedRc<T, F>) -> bool {
        // SAFETY: ArchivedRc is #[repr(transparent)] over a RelPtr<T> (its only non-ZST field),
        // and the caller guarantees `niched` points to an ArchivedRc's bytes
        unsafe { (*niched.cast::<rkyv::RelPtr<T>>()).is_invalid() }
    }

    fn resolve_niched(out: Place<ArchivedRc<T, F>>) {
        // SAFETY: as above, the same layout
        let out = unsafe { out.cast_unchecked::<rkyv::RelPtr<T>>() };
        rkyv::RelPtr::emplace_invalid(out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::attack_power::ByType;
    use crate::attributes::ByAttribute;
    use crate::weapon::WeaponReinforce;

    #[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Debug)]
    struct Tables {
        #[rkyv(with = rkyv::with::Map<Shared<StatusBytes>>)]
        status: Vec<Arc<Vec<ByType<f64>>>>,
        #[rkyv(with = Shared<ReinforceAsFixed>)]
        reinforce: Arc<WeaponReinforce>,
        #[rkyv(with = rkyv::with::Map<Shared<ReinforceAsFixed>>)]
        others: Vec<Arc<WeaponReinforce>>,
    }

    fn status(entries: &[(usize, f64)]) -> Arc<Vec<ByType<f64>>> {
        let mut level = ByType::default();
        for &(t, v) in entries {
            level.0[t] = Some(v);
        }
        Arc::new(vec![level])
    }

    fn reinforce(attack: f64, attack_11: f64, scaling: Option<f64>) -> Arc<WeaponReinforce> {
        let mut attack_rates = vec![attack; 5];
        attack_rates.extend([0.0; 6]);
        attack_rates.push(attack_11);
        Arc::new(WeaponReinforce {
            attack_rates,
            scaling_rates: vec![ByAttribute([Some(1.34), scaling, Some(0.5), Some(1.0), Some(4.3)])],
        })
    }

    fn stored(tables: &Tables) -> bool {
        rkyv::to_bytes::<rkyv::rancor::Error>(tables).is_ok()
    }

    #[test]
    fn round_trips_and_keeps_sharing() {
        let shared = status(&[(5, 25.0), (8, 153.0)]);
        let rein = reinforce(0.8376, 0.0, Some(1.0));
        let tables = Tables {
            status: vec![shared.clone(), shared],
            reinforce: rein.clone(),
            others: vec![rein, reinforce(1.0, 0.0, Some(1.0))],
        };
        let bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&tables).unwrap();
        let back = rkyv::from_bytes::<Tables, rkyv::rancor::Error>(&bytes).unwrap();
        assert_eq!(format!("{back:?}"), format!("{tables:?}"));
        assert!(Arc::ptr_eq(&back.status[0], &back.status[1]));
        assert!(Arc::ptr_eq(&back.reinforce, &back.others[0]));
        assert!(!Arc::ptr_eq(&back.reinforce, &back.others[1]));
    }

    #[test]
    fn refuses_what_it_cant_store() {
        let ok = || reinforce(1.0, 0.0, Some(1.0));
        for bad in [
            &[(11, 100.0)][..],
            &[(0, 100.0)],
            &[(6, 25.5)],
            &[(6, 0.0)],
            &[(6, 256.0)],
            &[(6, -0.0)],
        ] {
            assert!(
                !stored(&Tables {
                    status: vec![status(bad)],
                    reinforce: ok(),
                    others: vec![]
                }),
                "{bad:?}"
            );
        }
        for bad in [
            reinforce(1.00001, 0.0, Some(1.0)),
            reinforce(1.0, 1.0, Some(1.0)),
            reinforce(1.0, 0.0, None),
            reinforce(1.0, 0.0, Some(-0.0)),
            reinforce(1.0, -0.0, Some(1.0)),
        ] {
            assert!(!stored(&Tables {
                status: vec![],
                reinforce: bad,
                others: vec![]
            }));
        }
        let mut short = (*ok()).clone();
        short.attack_rates.pop();
        assert!(!stored(&Tables {
            status: vec![],
            reinforce: Arc::new(short),
            others: vec![]
        }));
    }

    #[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Debug, PartialEq)]
    struct Niched {
        #[rkyv(with = rkyv::with::MapNiche<Shared<StatusBytes>, NullRc>)]
        status: Option<Arc<Vec<ByType<f64>>>>,
    }

    #[test]
    fn niched_status_round_trips() {
        assert_eq!(std::mem::size_of::<ArchivedNiched>(), 4);
        let mut level = ByType::default();
        level.0[MADNESS] = Some(90.0);
        for value in [
            Niched { status: None },
            Niched {
                status: Some(Arc::new(vec![level])),
            },
            Niched {
                status: Some(Arc::new(vec![])),
            },
        ] {
            let bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&value).unwrap();
            assert_eq!(rkyv::from_bytes::<Niched, rkyv::rancor::Error>(&bytes).unwrap(), value);
        }
    }

    #[test]
    fn tenths_are_exact() {
        use crate::weapon::Tenths;
        for (value, k) in [(0.0, 0), (0.1, 1), (2.3, 23), (29.0, 290), (6553.5, 65535)] {
            assert_eq!(Tenths::try_from(value), Ok(Tenths(k)));
            assert_eq!(Tenths(k).get(), value);
        }
        for value in [0.05, -0.0, -1.0, 6553.6, f64::NAN] {
            assert!(Tenths::try_from(value).is_err(), "{value}");
        }
    }
}
