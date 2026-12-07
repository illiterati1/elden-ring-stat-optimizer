//! `keyed_array!`: a fixed array of optional values that (de)serializes as an object, the shape of
//! TS's `Partial<Record<Key, T>>`. Keys come and go in index order, which is also the order JS gives
//! the integer keys of `Partial<Record<AttackPowerType, T>>` and the order the data lists attributes.

macro_rules! keyed_array {
    ($(#[$meta:meta])* $name:ident, $len:expr, $key_name:expr, $key_index:expr) => {
        $(#[$meta])*
        #[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq)]
        pub struct $name<T>(#[rkyv(with = crate::keyed::Sparse)] pub [Option<T>; $len]);

        // `#[rkyv(with = Dense<W>)]`: every slot stored, each with `W` (an adapter for `Option<T>`)
        impl<T, W> rkyv::with::ArchiveWith<$name<T>> for crate::keyed::Dense<W>
        where
            rkyv::with::Map<W>: rkyv::with::ArchiveWith<[Option<T>; $len]>,
        {
            type Archived = <rkyv::with::Map<W> as rkyv::with::ArchiveWith<[Option<T>; $len]>>::Archived;
            type Resolver = <rkyv::with::Map<W> as rkyv::with::ArchiveWith<[Option<T>; $len]>>::Resolver;
            fn resolve_with(field: &$name<T>, resolver: Self::Resolver, out: rkyv::Place<Self::Archived>) {
                rkyv::with::Map::<W>::resolve_with(&field.0, resolver, out)
            }
        }

        impl<T, W, S> rkyv::with::SerializeWith<$name<T>, S> for crate::keyed::Dense<W>
        where
            S: rkyv::rancor::Fallible + ?Sized,
            rkyv::with::Map<W>: rkyv::with::SerializeWith<[Option<T>; $len], S>,
        {
            fn serialize_with(field: &$name<T>, serializer: &mut S) -> Result<Self::Resolver, S::Error> {
                rkyv::with::Map::<W>::serialize_with(&field.0, serializer)
            }
        }

        impl<T, W, F, D> rkyv::with::DeserializeWith<F, $name<T>, D> for crate::keyed::Dense<W>
        where
            D: rkyv::rancor::Fallible + ?Sized,
            rkyv::with::Map<W>: rkyv::with::DeserializeWith<F, [Option<T>; $len], D>,
        {
            fn deserialize_with(field: &F, deserializer: &mut D) -> Result<$name<T>, D::Error> {
                rkyv::with::Map::<W>::deserialize_with(field, deserializer).map($name)
            }
        }

        impl<T> Default for $name<T> {
            fn default() -> Self {
                Self(std::array::from_fn(|_| None))
            }
        }

        impl<T> $name<T> {
            /// @returns the entries that have a value, in key order
            pub fn entries(&self) -> impl Iterator<Item = (usize, &T)> {
                self.0.iter().enumerate().filter_map(|(i, v)| v.as_ref().map(|v| (i, v)))
            }
        }

        impl<T: serde::Serialize> serde::Serialize for $name<T> {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                use serde::ser::SerializeMap;
                let mut map = serializer.serialize_map(Some(self.entries().count()))?;
                for (i, value) in self.entries() {
                    map.serialize_entry(&$key_name(i), value)?;
                }
                map.end()
            }
        }

        impl<'de, T: serde::Deserialize<'de>> serde::Deserialize<'de> for $name<T> {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                struct Visitor<T>(std::marker::PhantomData<T>);
                impl<'de, T: serde::Deserialize<'de>> serde::de::Visitor<'de> for Visitor<T> {
                    type Value = $name<T>;
                    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                        write!(f, "an object keyed by {}", stringify!($name))
                    }
                    fn visit_map<A: serde::de::MapAccess<'de>>(
                        self,
                        mut map: A,
                    ) -> Result<Self::Value, A::Error> {
                        let mut out = $name::default();
                        // String, not &str: JS strings can't be borrowed from
                        while let Some(key) = map.next_key::<String>()? {
                            let index = $key_index(&key).ok_or_else(|| {
                                serde::de::Error::custom(format!("unknown key {key:?}"))
                            })?;
                            // Option: a JS `undefined` value is the same as no key
                            out.0[index] = map.next_value::<Option<T>>()?;
                        }
                        Ok(out)
                    }
                }
                deserializer.deserialize_map(Visitor(std::marker::PhantomData))
            }
        }
    };
}

pub(crate) use keyed_array;

// ---- spike: archive keyed arrays sparsely, as (key, value) entries in key order ----

/// One present entry of a keyed array, as archived
/// `#[rkyv(with = Dense<W>)]` on a keyed array field: all slots stored in place (no list), each
/// slot archived with `W`, an adapter for `Option<T>` that encodes None itself
pub struct Dense<W>(std::marker::PhantomData<W>);

#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug)]
pub struct KeyedEntry<T> {
    pub key: u8,
    pub value: T,
}

/// `#[rkyv(with = Sparse)]`: a `[Option<T>; N]` archived as only its present entries
pub struct Sparse;

impl<T: rkyv::Archive, const N: usize> rkyv::with::ArchiveWith<[Option<T>; N]> for Sparse {
    type Archived = rkyv::vec::ArchivedVec<ArchivedKeyedEntry<T>>;
    type Resolver = rkyv::vec::VecResolver;
    fn resolve_with(
        field: &[Option<T>; N],
        resolver: Self::Resolver,
        out: rkyv::Place<Self::Archived>,
    ) {
        let len = field.iter().filter(|v| v.is_some()).count();
        rkyv::vec::ArchivedVec::resolve_from_len(len, resolver, out);
    }
}

impl<T, S, const N: usize> rkyv::with::SerializeWith<[Option<T>; N], S> for Sparse
where
    T: rkyv::Archive + Clone + rkyv::Serialize<S>,
    S: rkyv::rancor::Fallible + rkyv::ser::Allocator + rkyv::ser::Writer + ?Sized,
{
    fn serialize_with(
        field: &[Option<T>; N],
        serializer: &mut S,
    ) -> Result<Self::Resolver, S::Error> {
        let entries: Vec<KeyedEntry<T>> = field
            .iter()
            .enumerate()
            .filter_map(|(i, v)| v.clone().map(|value| KeyedEntry { key: i as u8, value }))
            .collect();
        rkyv::vec::ArchivedVec::<ArchivedKeyedEntry<T>>::serialize_from_slice(&entries, serializer)
    }
}

impl<T, D, const N: usize>
    rkyv::with::DeserializeWith<rkyv::vec::ArchivedVec<ArchivedKeyedEntry<T>>, [Option<T>; N], D>
    for Sparse
where
    T: rkyv::Archive,
    T::Archived: rkyv::Deserialize<T, D>,
    D: rkyv::rancor::Fallible + ?Sized,
{
    fn deserialize_with(
        field: &rkyv::vec::ArchivedVec<ArchivedKeyedEntry<T>>,
        deserializer: &mut D,
    ) -> Result<[Option<T>; N], D::Error> {
        let mut out: [Option<T>; N] = std::array::from_fn(|_| None);
        for entry in field.iter() {
            out[entry.key as usize] = Some(rkyv::Deserialize::deserialize(&entry.value, deserializer)?);
        }
        Ok(out)
    }
}
