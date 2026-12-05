//! JS entry points to er-calc. Values cross as plain JS objects shaped like the TS engine's
//! (serde-wasm-bindgen), so callers pass the same weapons and options they'd give the TS.

use er_calc::optimizer::build::{optimize_build, BuildRequest};
use er_calc::optimizer::{get_breakdown, optimize_attributes, OptimizeOptions};
use er_calc::{get_weapon_attack, Attributes, Weapon, WeaponAttackOptions};
use serde::Serialize;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
fn start() {
    // Panics show their message in the console instead of "unreachable"
    console_error_panic_hook::set_once();
}

/// Results as plain objects (serde-wasm-bindgen makes maps into JS Maps by default), None as null
/// (e.g. a weapon's `url: string | null`; optional fields are left out, not set to null)
fn to_js<T: Serialize>(value: &T) -> Result<JsValue, JsError> {
    let serializer = serde_wasm_bindgen::Serializer::new()
        .serialize_maps_as_objects(true)
        .serialize_missing_as_null(true);
    Ok(value.serialize(&serializer)?)
}

/// getWeaponAttack for one weapon with each set of options (`{attributes, twoHanding, upgradeLevel,
/// …}`), so the weapon is converted once
#[wasm_bindgen(js_name = getWeaponAttacks)]
pub fn get_weapon_attacks(weapon: JsValue, options: JsValue) -> Result<JsValue, JsError> {
    let weapon: Weapon = serde_wasm_bindgen::from_value(weapon)?;
    let options: Vec<WeaponAttackOptions> = serde_wasm_bindgen::from_value(options)?;
    let results = options
        .iter()
        .map(|options| get_weapon_attack(&weapon, options))
        .collect::<Result<Vec<_>, _>>()?;
    to_js(&results)
}

/// optimizeAttributes: the best attributes at every level (`OptimizationCurve`, allocations a
/// Uint8Array), or null if the objective doesn't apply to the weapon
#[wasm_bindgen(js_name = optimizeAttributes)]
pub fn optimize_attributes_js(options: JsValue) -> Result<JsValue, JsError> {
    let options: OptimizeOptions = serde_wasm_bindgen::from_value(options)?;
    match optimize_attributes(&options)? {
        Some(curve) => to_js(&curve),
        None => Ok(JsValue::NULL),
    }
}

/// getBreakdown: where the objective value comes from for the given leveled attributes
#[wasm_bindgen(js_name = getBreakdown)]
pub fn get_breakdown_js(options: JsValue, leveled: JsValue) -> Result<JsValue, JsError> {
    let options: OptimizeOptions = serde_wasm_bindgen::from_value(options)?;
    let leveled: Attributes = serde_wasm_bindgen::from_value(leveled)?;
    to_js(&get_breakdown(&options, &leveled)?)
}

/// optimizeBuild with optimizeAttributes finding the curve: one weapon's build (`BuildResult`,
/// curve.values and dps arrays, curve.allocations a Uint8Array). Throws on a calculation error,
/// like the TS (the worker turns it into getErrorResult).
#[wasm_bindgen(js_name = optimizeBuild)]
pub fn optimize_build_js(request: JsValue) -> Result<JsValue, JsError> {
    let request: BuildRequest = serde_wasm_bindgen::from_value(request)?;
    to_js(&optimize_build(&request, &mut optimize_attributes)?)
}
