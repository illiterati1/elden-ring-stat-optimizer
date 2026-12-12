//! The engine gives the saved results (the TS engine's) on their saved inputs (fixtures/; `npm run
//! fixtures` rewrites them after an intended change)

mod common;

use std::time::Instant;

use common::{assert_no_differences, differences, encode, outputs, read_fixtures};
use er_calc::optimizer::build::{optimize_build, BuildRequest};
use er_calc::optimizer::curve_cache::CurveCache;
use er_calc::optimizer::allocations::{get_allocation, get_allocation_count};
use er_calc::optimizer::{optimize_attributes, OptimizationCurve};
use er_calc::{Attribute, Weapon};
use serde_json::Value;

#[test]
fn get_weapon_attack_matches_ts() {
    let records = read_fixtures("calculator.jsonl.gz");
    assert!(records.len() > 1000, "only {} weapons", records.len());
    let found = records.iter().flat_map(|record| {
        let label = record["label"].as_str().unwrap().to_owned();
        let weapon: Weapon =
            serde_json::from_value(record["weapon"].clone()).unwrap_or_else(|e| panic!("{label}: {e}"));
        let record_cases = record["cases"].as_array().unwrap();
        record_cases
            .iter()
            .enumerate()
            .flat_map(|(i, case)| {
                let actual: Value = outputs::weapon_attack(&weapon, &case["request"]).into();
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
        let request: BuildRequest =
            serde_json::from_value(record["request"].clone()).unwrap_or_else(|e| panic!("{label}: {e}"));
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

/// The encoded optimizeBuild result of a request, or None if it's an error
fn encoded_build(label: &str, request: &Value) -> Option<Value> {
    let request: BuildRequest = serde_json::from_value(request.clone()).unwrap_or_else(|e| panic!("{label}: {e}"));
    optimize_build(&request, &mut |options| optimize_attributes(options)).ok().map(|result| encode(&result))
}

/// Fast mode's curves have no path, so its results don't either
///
/// (No fixture is fast, so every 10th generated request is sent fast, as the app's worker pool
/// does)
#[test]
fn fast_mode_has_no_path() {
    let records = read_fixtures("optimizer.jsonl.gz");
    let mut checked = 0;
    for record in records.iter().step_by(10) {
        let label = record["label"].as_str().unwrap();
        let mut request = record["request"].clone();
        request["fast"] = Value::Bool(true);
        let Some(result) = encoded_build(label, &request) else { continue };
        if result["applicable"] != true {
            continue;
        }
        assert!(result["curve"].get("path").is_none(), "{label}: has a path");
        assert!(result.get("pathFinalValue").is_none(), "{label}: has pathFinalValue");
        checked += 1;
    }
    assert!(checked > 0, "no fast results checked");
}

/// Build results carry the path: as long as the curve, ending no higher than the optimum
#[test]
fn paths_reach_build_results() {
    let records = read_fixtures("optimizer.jsonl.gz");
    let mut checked = 0;
    for record in records.iter().filter(|record| record["request"]["fast"] != true).step_by(10) {
        let label = record["label"].as_str().unwrap();
        let Some(result) = encoded_build(label, &record["request"]) else { continue };
        if result["applicable"] != true {
            continue;
        }
        let final_value = result["finalValue"].as_f64().unwrap_or_else(|| panic!("{label}: no finalValue"));
        let path_final_value =
            result["pathFinalValue"].as_f64().unwrap_or_else(|| panic!("{label}: no pathFinalValue"));
        assert!(path_final_value <= final_value + 1e-9, "{label}: {path_final_value} > {final_value}");
        let length = result["curve"]["values"].as_array().unwrap().len();
        let path_values = result["curve"]["path"]["values"]
            .as_array()
            .unwrap_or_else(|| panic!("{label}: no curve.path.values"));
        assert_eq!(path_values.len(), length, "{label}");
        checked += 1;
    }
    assert!(checked > 0, "no results checked");
}

/// Every curve's no-respec path starts at the curve's start, only raises stats, one point per
/// level, never beats the unconstrained optimum and ends at its max value
///
/// (Every 10th generated request, which has no planned stats, and every optimizer test request,
/// two of which have)
#[test]
fn optimize_attributes_paths_never_respec() {
    let generated = read_fixtures("optimizer.jsonl.gz");
    let tests = read_fixtures("optimizer-tests.jsonl.gz");
    let mut checked = 0;
    let mut planned = 0;
    let mut errors = 0;
    for record in generated.iter().step_by(10).chain(&tests) {
        let label = record["label"].as_str().unwrap();
        let request: BuildRequest =
            serde_json::from_value(record["request"].clone()).unwrap_or_else(|e| panic!("{label}: {e}"));
        // Planned stats show in a build request as a current level below the start level
        if request.current_level.is_some_and(|current| current < request.start_level) {
            planned += 1;
        }
        let result = optimize_build(&request, &mut |options| {
            let curve = optimize_attributes(options)?;
            if let Some(curve) = &curve {
                if curve.levels.is_none() {
                    check_path(label, curve);
                    checked += 1;
                }
            }
            Ok(curve)
        });
        // Only the errors the golden results expect, so none comes from the path
        if let Err(error) = result {
            assert_eq!(record["result"], Value::String(format!("error: {error}")), "{label}");
            errors += 1;
        }
    }
    eprintln!("{checked} curves checked, {errors} expected errors, {planned} requests with planned stats");
    assert!(checked > 0, "no curves checked");
    assert!(planned > 0, "no request with planned stats");
}

fn check_path(label: &str, curve: &OptimizationCurve) {
    let path = curve.path.as_ref().unwrap_or_else(|| panic!("{label}: no path"));
    let values = &curve.values;
    assert_eq!(path.values.len(), values.len(), "{label}");
    assert_eq!(get_allocation_count(&path.allocations), values.len(), "{label}");
    assert_eq!(
        get_allocation(&path.allocations, 0).unwrap(),
        get_allocation(&curve.allocations, 0).unwrap(),
        "{label}: path start"
    );
    for n in 1..values.len() {
        let previous = get_allocation(&path.allocations, n - 1).unwrap();
        let next = get_allocation(&path.allocations, n).unwrap();
        let mut rise = 0.0;
        for attribute in Attribute::ALL {
            let step = next.get(attribute) - previous.get(attribute);
            assert!(step >= 0.0, "{label}: {attribute:?} drops at {n}");
            rise += step;
        }
        assert!(rise <= 1.0, "{label}: rises {rise} at {n}");
    }
    for (n, (&path_value, &value)) in path.values.iter().zip(values).enumerate() {
        assert!(path_value <= value + 1e-9, "{label}: path {path_value} > {value} at {n}");
    }
    let (last_path, last) = (*path.values.last().unwrap(), *values.last().unwrap());
    assert!((last_path - last).abs() <= 1e-9, "{label}: path ends at {last_path}, not {last}");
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
