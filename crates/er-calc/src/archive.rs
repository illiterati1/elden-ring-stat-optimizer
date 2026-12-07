//! Compact storage for archived data fields (`#[rkyv(with = …)]`). Each adapter refuses a value it
//! can't give back exactly, so archiving fails instead of changing data.

use rkyv::rancor::{Fallible, Source};
use std::sync::Arc;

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

/// Whole thousandths in 0..=max, if `value` is exactly one (as the f64 the decimal parses to)
fn thousandths(value: f64, max: u16) -> Option<u16> {
    let k = (value * 1000.0).round();
    (k >= 0.0 && k <= max as f64 && k / 1000.0 == value).then_some(k as u16)
}

/// Whole ten-thousandths in 0..=0xFFFF, if `value` is exactly one
fn ten_thousandths(value: f64) -> Option<u16> {
    let k = (value * 10000.0).round();
    (k >= 0.0 && k <= 65535.0 && k / 10000.0 == value).then_some(k as u16)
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

/// `#[rkyv(with = Shared<W>)]` on an `Arc<T>`: the value archived with `W`, still shared. Like
/// rkyv's own `Arc` support, the serializer stores a value once per `Arc` (by address) and the
/// deserializer gives back one `Arc` per archived value.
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
            // SAFETY: only this impl pools at this address, with a T from Arc::into_raw
            PoolingState::Finished(ptr) => unsafe { ptr.downcast_unchecked::<T>() },
        };
        // SAFETY: ptr is from Arc::into_raw and the pool holds a count, so it's alive
        unsafe {
            Arc::increment_strong_count(ptr);
            Ok(Arc::from_raw(ptr))
        }
    }
}

/// Status buildup by upgrade level, one byte per status type (attack types 5 to 10: scarlet rot,
/// frost, poison, bleed, sleep, madness), 0 if not set. Refuses other types and values that aren't
/// whole numbers 1 to 255.
pub struct StatusBytes;

const STATUS_TYPES: std::ops::RangeInclusive<usize> = 5..=10;
type StatusLevels = Vec<crate::attack_power::ByType<f64>>;

fn status_bytes(levels: &StatusLevels) -> Result<Vec<[u8; 6]>, NotExact> {
    levels
        .iter()
        .map(|level| {
            let mut bytes = [0u8; 6];
            for (damage_type, &value) in level.entries() {
                if !STATUS_TYPES.contains(&damage_type) {
                    return Err(NotExact("buildup of a status type 5 to 10", value));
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
    type Archived = ArchivedVec<[u8; 6]>;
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
        ArchivedVec::<[u8; 6]>::serialize_from_slice(&bytes, serializer)
    }
}

impl<D: Fallible + ?Sized> DeserializeWith<ArchivedVec<[u8; 6]>, StatusLevels, D> for StatusBytes {
    fn deserialize_with(archived: &ArchivedVec<[u8; 6]>, _: &mut D) -> Result<StatusLevels, D::Error> {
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

/// A `WeaponReinforce` as ten-thousandths (Lightning's attack rates go up by 0.0376 a level): per upgrade level, the attack rates of types 0 to 4 and
/// the scaling rates of the 5 attributes
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize)]
pub struct ReinforceFixed {
    pub attack_rates: Vec<[u16; 5]>,
    pub scaling_rates: Vec<[u16; ATTRIBUTES]>,
}

const ATTACK_TYPES_STORED: usize = 5;
const ATTACK_TYPES: usize = crate::attack_power::ATTACK_POWER_TYPE_COUNT;

impl ReinforceFixed {
    /// Refuses attack rates that aren't 12 per level or are set for types 5 and up, unset scaling
    /// rates, and rates that aren't whole ten-thousandths 0 to 6.5535
    fn encode(reinforce: &crate::weapon::WeaponReinforce) -> Result<Self, NotExact> {
        let fixed = |v: f64| ten_thousandths(v).ok_or(NotExact("ten-thousandths", v));
        if reinforce.attack_rates.len() % ATTACK_TYPES != 0 {
            return Err(NotExact("12 attack rates per level", reinforce.attack_rates.len() as f64));
        }
        let attack_rates = reinforce
            .attack_rates
            .chunks(ATTACK_TYPES)
            .map(|level| {
                if let Some(&v) = level[ATTACK_TYPES_STORED..].iter().find(|&&v| v != 0.0) {
                    return Err(NotExact("an attack rate of 0 for types 5 and up", v));
                }
                let mut out = [0; ATTACK_TYPES_STORED];
                for (o, &v) in out.iter_mut().zip(level) {
                    *o = fixed(v)?;
                }
                Ok(out)
            })
            .collect::<Result<_, _>>()?;
        let scaling_rates = reinforce
            .scaling_rates
            .iter()
            .map(|level| {
                let mut out = [0; ATTRIBUTES];
                for (o, v) in out.iter_mut().zip(&level.0) {
                    *o = fixed(v.ok_or(NotExact("a scaling rate for every attribute", f64::NAN))?)?;
                }
                Ok(out)
            })
            .collect::<Result<_, _>>()?;
        Ok(ReinforceFixed { attack_rates, scaling_rates })
    }
}

/// `#[rkyv(with = ReinforceAsFixed)]` on a `WeaponReinforce`
pub struct ReinforceAsFixed;

impl ArchiveWith<crate::weapon::WeaponReinforce> for ReinforceAsFixed {
    type Archived = ArchivedReinforceFixed;
    type Resolver = ReinforceFixedResolver;
    fn resolve_with(field: &crate::weapon::WeaponReinforce, resolver: Self::Resolver, out: Place<Self::Archived>) {
        ReinforceFixed::encode(field).expect("checked when serializing").resolve(resolver, out);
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
        Ok(crate::weapon::WeaponReinforce { attack_rates, scaling_rates })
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
        let tables = Tables { status: vec![shared.clone(), shared], reinforce: reinforce(0.8376, 0.0, Some(1.0)) };
        let bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&tables).unwrap();
        let back = rkyv::from_bytes::<Tables, rkyv::rancor::Error>(&bytes).unwrap();
        assert_eq!(format!("{back:?}"), format!("{tables:?}"));
        assert!(Arc::ptr_eq(&back.status[0], &back.status[1]));
    }

    #[test]
    fn refuses_what_it_cant_store() {
        let ok = || reinforce(1.0, 0.0, Some(1.0));
        for bad in [&[(11, 100.0)][..], &[(0, 100.0)], &[(6, 25.5)], &[(6, 0.0)], &[(6, 256.0)]] {
            assert!(!stored(&Tables { status: vec![status(bad)], reinforce: ok() }), "{bad:?}");
        }
        for bad in [reinforce(1.00001, 0.0, Some(1.0)), reinforce(1.0, 1.0, Some(1.0)), reinforce(1.0, 0.0, None)] {
            assert!(!stored(&Tables { status: vec![], reinforce: bad }));
        }
        let mut short = (*ok()).clone();
        short.attack_rates.pop();
        assert!(!stored(&Tables { status: vec![], reinforce: Arc::new(short) }));
    }
}
