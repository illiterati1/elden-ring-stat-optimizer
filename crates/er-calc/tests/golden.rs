//! The port gives the TS engine's results on its saved inputs (fixtures/, `npm run fixtures`)

mod common;

use common::{assert_no_differences, differences, read_fixtures};
use er_calc::{get_weapon_attack, Weapon, WeaponAttackOptions};
use serde_json::Value;

#[test]
fn get_weapon_attack_matches_ts() {
    let records = read_fixtures("calculator.jsonl.gz");
    assert!(records.len() > 1000, "only {} weapons", records.len());
    let found = records.iter().flat_map(|record| {
        let label = record["label"].as_str().unwrap().to_owned();
        let weapon: Weapon = serde_json::from_value(record["weapon"].clone())
            .unwrap_or_else(|e| panic!("{label}: {e}"));
        let record_cases = record["cases"].as_array().unwrap();
        record_cases
            .iter()
            .enumerate()
            .flat_map(|(i, case)| {
                let options: WeaponAttackOptions =
                    serde_json::from_value(case["request"].clone()).unwrap();
                let actual = match get_weapon_attack(&weapon, &options) {
                    Ok(result) => serde_json::to_value(result).unwrap(),
                    Err(error) => Value::String(format!("error: {error}")),
                };
                differences(&case["result"], &actual, &format!("[{i}]"))
            })
            .map(|difference| format!("{label}  {difference}"))
            .collect::<Vec<_>>()
    });
    assert_no_differences(found);
}
