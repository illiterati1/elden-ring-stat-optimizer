//! `keyed_array!`: a fixed array of optional values that (de)serializes as an object, the shape of
//! TS's `Partial<Record<Key, T>>`. Keys come and go in index order, which is also the order JS gives
//! the integer keys of `Partial<Record<AttackPowerType, T>>` and the order the data lists attributes.

macro_rules! keyed_array {
    ($(#[$meta:meta])* $name:ident, $len:expr, $key_name:expr, $key_index:expr) => {
        $(#[$meta])*
        #[derive(Clone, Debug, PartialEq)]
        pub struct $name<T>(pub [Option<T>; $len]);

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
