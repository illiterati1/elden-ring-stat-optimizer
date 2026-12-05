//! ← src/optimizer/allocations.ts

use serde::{Serialize, Serializer};

use crate::attributes::{Attribute, Attributes};
use crate::calculator::CalcError;

const WIDTH: usize = Attribute::ALL.len();

/// Leveled attributes for each of a list of levels, as one byte per attribute in Attribute::ALL
/// order. A curve has one for each of hundreds of levels, and many curves are cached and sent
/// between threads, so this takes far less memory than an object for each.
///
/// Serializes as bytes: a `Uint8Array` in JS (serde-wasm-bindgen) like the TS, numbers in JSON.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PackedAllocations(pub Vec<u8>);

impl Serialize for PackedAllocations {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_bytes(&self.0)
    }
}

pub fn pack_allocations(allocations: &[Attributes]) -> Result<PackedAllocations, CalcError> {
    let mut packed = vec![0; allocations.len() * WIDTH];
    for (n, allocation) in allocations.iter().enumerate() {
        for (i, attribute) in Attribute::ALL.into_iter().enumerate() {
            let value = allocation.get(attribute);
            if !((0.0..=255.0).contains(&value) && value.fract() == 0.0) {
                return Err(CalcError(format!(
                    "Can't pack {} {value}",
                    attribute.name()
                )));
            }
            packed[n * WIDTH + i] = value as u8;
        }
    }
    Ok(PackedAllocations(packed))
}

pub fn get_allocation_count(packed: &PackedAllocations) -> usize {
    packed.0.len() / WIDTH
}

/// @returns the nth allocation
pub fn get_allocation(packed: &PackedAllocations, n: usize) -> Result<Attributes, CalcError> {
    let offset = n * WIDTH;
    let Some(values) = packed.0.get(offset..offset + WIDTH) else {
        return Err(CalcError(format!(
            "No allocation {n} of {}",
            get_allocation_count(packed)
        )));
    };
    let value = |i: usize| f64::from(values[i]);
    Ok(Attributes {
        str: value(0),
        dex: value(1),
        int: value(2),
        fai: value(3),
        arc: value(4),
    })
}

/// @returns a copy of allocations [start, end)
pub fn slice_allocations(
    packed: &PackedAllocations,
    start: usize,
    end: Option<usize>,
) -> PackedAllocations {
    let len = packed.0.len();
    let start = (start * WIDTH).min(len);
    let end = end.map_or(len, |end| (end * WIDTH).min(len)).max(start);
    PackedAllocations(packed.0[start..end].to_vec())
}
