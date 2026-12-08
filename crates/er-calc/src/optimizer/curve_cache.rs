//! ← the curve cache in src/optimizer/worker.ts (curveCache, getCacheKey, findCurve)
//!
//! Curves only depend on the options optimize_attributes gets, not on the limits, so changing a
//! limit or adding a weapon doesn't recalculate the curves already found. Least recently used curves
//! are dropped first.

use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

use super::build::weapons::get_level_scalings;
use super::{optimize_attributes, OptimizationCurve, OptimizeOptions};
use crate::calculator::CalcError;

/// How many curves to keep. Each is a few hundred allocations, so this bounds memory use.
pub const MAX_CACHED_CURVES: usize = 4000;

/// The cache key for some options: the TS's getCacheKey, written with `Debug` instead of
/// JSON.stringify. Like the TS, the weapon counts by its name and its scaling at the upgrade level
/// (optimizeBuild adds buffs' scaling bonuses without renaming the weapon; its other changes follow
/// from the rest of the key: paired from whether there are hits, merged requirements from
/// offhandWeapon), the spell buff weapon by its name, and every other option in full.
///
/// `Debug` tells apart everything JSON.stringify does (it also tells -0 from 0, NaN from null and
/// a missing `twoHanding` from false, which only costs a recalculation the TS would have skipped).
/// Fields the Rust options don't keep aren't in it, but nothing reads them either.
pub fn get_cache_key(options: &OptimizeOptions) -> String {
    // Destructured, so a new option can't be left out of the key unnoticed
    let OptimizeOptions {
        weapon,
        upgrade_level,
        two_handing,
        attributes,
        bonus_attributes,
        objective,
        defenses,
        motion_value,
        hits,
        damage_multipliers,
        only_levels,
        physical_negation,
        needs_requirements,
        spell_buff_weapon,
        offhand_weapon,
    } = options;
    format!(
        "{:?}",
        (
            (&weapon.name, get_level_scalings(weapon, *upgrade_level)),
            spell_buff_weapon.as_ref().map(|weapon| &weapon.name),
            (upgrade_level, two_handing, attributes, bonus_attributes),
            (objective, defenses, motion_value, hits),
            damage_multipliers,
            only_levels,
            physical_negation,
            needs_requirements,
            offhand_weapon,
        )
    )
}

/// optimize_attributes behind a least recently used cache of its curves (the worker's findCurve)
pub struct CurveCache {
    capacity: usize,
    /// Each key's curve and when it was last used
    curves: HashMap<Rc<str>, (u64, Option<OptimizationCurve>)>,
    /// The keys by when they were last used, oldest first
    by_use: BTreeMap<u64, Rc<str>>,
    clock: u64,
}

impl Default for CurveCache {
    fn default() -> Self {
        Self::new(MAX_CACHED_CURVES)
    }
}

impl CurveCache {
    pub fn new(capacity: usize) -> Self {
        CurveCache {
            capacity,
            curves: HashMap::new(),
            by_use: BTreeMap::new(),
            clock: 0,
        }
    }

    pub fn len(&self) -> usize {
        self.curves.len()
    }

    pub fn is_empty(&self) -> bool {
        self.curves.is_empty()
    }

    /// The curve for some options, found by optimize_attributes unless it's cached. A curve that
    /// fails isn't cached, as in the TS (where it throws).
    pub fn find_curve(&mut self, options: &OptimizeOptions) -> Result<Option<OptimizationCurve>, CalcError> {
        self.find_curve_with(options, &mut optimize_attributes)
    }

    /// find_curve with another function finding uncached curves (for tests)
    pub fn find_curve_with(
        &mut self,
        options: &OptimizeOptions,
        find: &mut dyn FnMut(&OptimizeOptions) -> Result<Option<OptimizationCurve>, CalcError>,
    ) -> Result<Option<OptimizationCurve>, CalcError> {
        let key = get_cache_key(options);
        self.clock += 1;
        if let Some((used, curve)) = self.curves.get_mut(key.as_str()) {
            let key = self.by_use.remove(used).expect("every cached key has a use time");
            *used = self.clock;
            self.by_use.insert(self.clock, key);
            return Ok(curve.clone());
        }
        let curve = find(options)?;
        if self.curves.len() >= self.capacity {
            if let Some((_, oldest)) = self.by_use.pop_first() {
                self.curves.remove(&oldest);
            }
        }
        let key: Rc<str> = key.into();
        self.by_use.insert(self.clock, key.clone());
        self.curves.insert(key, (self.clock, curve.clone()));
        Ok(curve)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::optimizer::build::{optimize_build, BuildRequest};
    use crate::requests::GameData;
    use serde_json::json;

    // optimizeBuild adds a buff's scaling bonus to the weapon without renaming it: War Cry with no
    // attack chosen once got the curve cached without it
    #[test]
    fn keys_cached_curves_by_what_optimize_build_changes_in_the_weapon() {
        let path = format!("{}/../../public/game-data.rkyv", env!("CARGO_MANIFEST_DIR"));
        let data = GameData::from_archive(&std::fs::read(&path).unwrap()).unwrap();
        let weapon = serde_json::to_value(&**data.weapon("Greatsword").unwrap()).unwrap();
        let key_of = |buffs: serde_json::Value| {
            let request: BuildRequest = serde_json::from_value(json!({
                "weapon": weapon,
                "regularUpgradeLevel": 25,
                "twoHanding": false,
                "startLevel": 9,
                "currentLevel": 9,
                "attributes": { "str": 16, "dex": 9, "int": 9, "fai": 9, "arc": 9 },
                "bonusAttributes": { "str": 0, "dex": 0, "int": 0, "fai": 0, "arc": 0 },
                "objective": "totalAttack",
                "limits": { "maxLevels": 60 },
                "buffs": buffs,
            }))
            .unwrap();
            let mut key = String::new();
            optimize_build(&request, &mut |options| {
                key = get_cache_key(options);
                optimize_attributes(options)
            })
            .unwrap();
            key
        };
        let war_cry = json!({ "attackPowerRates": [1.075, 1, 1, 1, 1], "scalingBonus": { "str": 0.05 } });
        assert_ne!(key_of(json!([war_cry])), key_of(json!([])));
    }
}
