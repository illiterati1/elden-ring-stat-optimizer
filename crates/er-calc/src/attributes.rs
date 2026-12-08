//! ← src/calculator/attributes.ts

use serde::{Deserialize, Serialize};

use crate::keyed::keyed_array;

#[derive(
    rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize,
)]
#[serde(rename_all = "lowercase")]
pub enum Attribute {
    Str,
    Dex,
    Int,
    Fai,
    Arc,
}

impl Attribute {
    pub const ALL: [Attribute; 5] = [
        Attribute::Str,
        Attribute::Dex,
        Attribute::Int,
        Attribute::Fai,
        Attribute::Arc,
    ];

    pub fn name(self) -> &'static str {
        ["str", "dex", "int", "fai", "arc"][self as usize]
    }

    pub fn from_name(name: &str) -> Option<Attribute> {
        Attribute::ALL.into_iter().find(|a| a.name() == name)
    }
}

keyed_array!(
    /// A value for some attributes (`Partial<Record<Attribute, T>>`), keyed "str", "dex", …
    ByAttribute,
    5,
    |i: usize| Attribute::ALL[i].name(),
    |key: &str| Attribute::from_name(key).map(|a| a as usize)
);

impl<T> ByAttribute<T> {
    pub fn get(&self, attribute: Attribute) -> Option<&T> {
        self.0[attribute as usize].as_ref()
    }
}

impl ByAttribute<std::num::NonZeroU8> {
    /// The attribute's requirement, 0 if none
    pub fn requirement(&self, attribute: Attribute) -> f64 {
        self.get(attribute)
            .map_or(0.0, |requirement| f64::from(requirement.get()))
    }
}

/// A character's attributes, all five (`Record<Attribute, number>`)
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Attributes {
    pub str: f64,
    pub dex: f64,
    pub int: f64,
    pub fai: f64,
    pub arc: f64,
}

impl Attributes {
    pub fn get(&self, attribute: Attribute) -> f64 {
        match attribute {
            Attribute::Str => self.str,
            Attribute::Dex => self.dex,
            Attribute::Int => self.int,
            Attribute::Fai => self.fai,
            Attribute::Arc => self.arc,
        }
    }
    pub fn set(&mut self, attribute: Attribute, value: f64) {
        *match attribute {
            Attribute::Str => &mut self.str,
            Attribute::Dex => &mut self.dex,
            Attribute::Int => &mut self.int,
            Attribute::Fai => &mut self.fai,
            Attribute::Arc => &mut self.arc,
        } = value;
    }
}
