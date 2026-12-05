//! The port gives the TS engine's results on its saved inputs (fixtures/, `npm run fixtures`)

mod common;

use std::time::Instant;

use common::{assert_no_differences, differences, encode, read_fixtures};
use er_calc::optimizer::build::{optimize_build, BuildRequest};
use er_calc::optimizer::curve_cache::CurveCache;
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

/// optimizeBuild on the saved requests (each file's), with optimizeAttributes finding the curves,
/// or with the worker's cache in front of it: every request twice through one cache, so the second
/// pass finds each curve cached, and any two options the key wrongly took as the same would show
fn optimize_build_matches_ts(file: &str, mut cache: Option<CurveCache>) {
    let records = read_fixtures(file);
    assert!(records.len() > 1000, "only {} requests", records.len());
    let start = Instant::now();
    let mut found = Vec::new();
    let passes = if cache.is_some() { 2 } else { 1 };
    for record in std::iter::repeat_n(&records, passes).flatten() {
        let label = record["label"].as_str().unwrap();
        let request: BuildRequest = serde_json::from_value(record["request"].clone())
            .unwrap_or_else(|e| panic!("{label}: {e}"));
        let result = match &mut cache {
            Some(cache) => optimize_build(&request, &mut |options| cache.find_curve(options)),
            None => optimize_build(&request, &mut |options| optimize_attributes(options)),
        };
        let actual = match result {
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
        "{file}: {} requests in {} ms{}",
        records.len() * passes,
        start.elapsed().as_millis(),
        match &cache {
            Some(cache) => format!(", {} curves cached", cache.len()),
            None => String::new(),
        }
    );
    assert_no_differences(found.into_iter());
}

#[test]
fn optimize_build_matches_ts_on_generated_requests() {
    optimize_build_matches_ts("optimizer.jsonl.gz", None);
}

/// (Only the generated requests: some optimizer tests change a weapon without renaming it, e.g. the
/// Carian Sorcery Sword's Boss Arena scaling, which the key takes as the same weapon, as the TS's
/// does: the app never sends two weapons with one name)
#[test]
fn optimize_build_matches_ts_with_curve_cache() {
    optimize_build_matches_ts("optimizer.jsonl.gz", Some(CurveCache::default()));
}

/// The least recently used curves go first once the cache is full
#[test]
fn curve_cache_drops_least_recently_used() {
    let records = read_fixtures("optimizer.jsonl.gz");
    let mut keys = Vec::new();
    let mut cache = CurveCache::new(3);
    let mut calls = 0;
    // Requests whose curves differ, then the first again, then a fourth: the second is dropped
    for record in &records {
        let request: BuildRequest = serde_json::from_value(record["request"].clone()).unwrap();
        let mut seen = Vec::new();
        let _ = optimize_build(&request, &mut |options| {
            seen.push(er_calc::optimizer::curve_cache::get_cache_key(options));
            optimize_attributes(options)
        });
        if seen.len() == 1 && !keys.iter().any(|(_, key)| *key == seen[0]) {
            keys.push((request, seen.remove(0)));
        }
        if keys.len() == 4 {
            break;
        }
    }
    let mut find = |cache: &mut CurveCache, i: usize| {
        let _ = optimize_build(&keys[i].0, &mut |options| {
            cache.find_curve_with(options, &mut |options| {
                calls += 1;
                optimize_attributes(options)
            })
        });
    };
    for i in [0, 1, 2, 0, 3] {
        find(&mut cache, i);
    }
    assert_eq!(cache.len(), 3);
    find(&mut cache, 0);
    find(&mut cache, 2);
    find(&mut cache, 3);
    drop(find);
    assert_eq!(calls, 4, "0, 2 and 3 cached, 1 dropped");
    let mut find_1 = 0;
    let _ = optimize_build(&keys[1].0, &mut |options| {
        cache.find_curve_with(options, &mut |options| {
            find_1 += 1;
            optimize_attributes(options)
        })
    });
    assert_eq!(find_1, 1);
}

#[test]
fn optimize_build_matches_ts_on_optimizer_tests_requests() {
    optimize_build_matches_ts("optimizer-tests.jsonl.gz", None);
}
