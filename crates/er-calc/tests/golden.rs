//! The port gives the TS engine's results on its saved inputs (fixtures/, `npm run fixtures`)

mod common;

use std::time::Instant;

use common::{assert_no_differences, differences, encode, read_fixtures};
use er_calc::optimizer::build::{optimize_build, BuildRequest};
use er_calc::optimizer::optimize_attributes;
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

/// optimizeBuild on the saved requests (each file's), with optimizeAttributes finding the curves
fn optimize_build_matches_ts(file: &str) {
    let records = read_fixtures(file);
    assert!(records.len() > 1000, "only {} requests", records.len());
    let start = Instant::now();
    let mut found = Vec::new();
    for record in &records {
        let label = record["label"].as_str().unwrap();
        let request: BuildRequest = serde_json::from_value(record["request"].clone())
            .unwrap_or_else(|e| panic!("{label}: {e}"));
        let actual = match optimize_build(&request, &mut |options| optimize_attributes(options)) {
            Ok(result) => encode(&result),
            Err(error) => Value::String(format!("error: {error}")),
        };
        found.extend(
            differences(&record["result"], &actual, "")
                .into_iter()
                .map(|difference| format!("{label}  {difference}")),
        );
    }
    eprintln!(
        "{file}: {} requests in {} ms",
        records.len(),
        start.elapsed().as_millis()
    );
    assert_no_differences(found.into_iter());
}

#[test]
fn optimize_build_matches_ts_on_generated_requests() {
    optimize_build_matches_ts("optimizer.jsonl.gz");
}

#[test]
fn optimize_build_matches_ts_on_optimizer_tests_requests() {
    optimize_build_matches_ts("optimizer-tests.jsonl.gz");
}
