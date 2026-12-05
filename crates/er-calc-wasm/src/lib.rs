//! JS entry points to er-calc. Values cross as plain JS objects shaped like the TS engine's
//! (serde-wasm-bindgen), so callers pass the same weapons and options they'd give the TS.

use er_calc::{get_weapon_attack, Weapon, WeaponAttackOptions};
use serde::Serialize;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
fn start() {
    // Panics show their message in the console instead of "unreachable"
    console_error_panic_hook::set_once();
}

/// Results as plain objects (serde-wasm-bindgen makes maps into JS Maps by default)
fn to_js<T: Serialize>(value: &T) -> Result<JsValue, JsError> {
    let serializer = serde_wasm_bindgen::Serializer::new().serialize_maps_as_objects(true);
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
