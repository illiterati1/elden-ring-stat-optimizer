//! Reads the TS engine's saved outputs (`fixtures/`, written by test/fixtures.ts) and compares
//! results with them.

use std::io::{BufRead, BufReader};
use std::path::PathBuf;

use flate2::read::GzDecoder;
use serde_json::Value;

pub fn fixture_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures")
        .join(name)
}

/// The file's records, with calcCorrectGraphs ids replaced by the header's curves.
///
/// Not decoded yet: "Infinity"/"-Infinity"/"NaN" strings (none in the calculator's file; the
/// optimizer's results have them, for step 4).
pub fn read_fixtures(name: &str) -> Vec<Value> {
    let file = std::fs::File::open(fixture_path(name)).expect("fixture file (npm run fixtures)");
    let mut lines = BufReader::new(GzDecoder::new(file))
        .lines()
        .map(|line| line.unwrap());
    let header: Value = serde_json::from_str(&lines.next().expect("header line")).unwrap();
    let graphs = header["graphs"].as_array().expect("graphs").clone();
    lines
        .map(|line| {
            let mut record: Value = serde_json::from_str(&line).unwrap();
            insert_graphs(&mut record, &graphs);
            record
        })
        .collect()
}

fn insert_graphs(value: &mut Value, graphs: &[Value]) {
    match value {
        Value::Object(map) => {
            for (key, child) in map.iter_mut() {
                if key == "calcCorrectGraphs" {
                    for id in child
                        .as_object_mut()
                        .expect("calcCorrectGraphs")
                        .values_mut()
                    {
                        *id = graphs[id.as_u64().expect("graph id") as usize].clone();
                    }
                } else {
                    insert_graphs(child, graphs);
                }
            }
        }
        Value::Array(items) => items
            .iter_mut()
            .for_each(|item| insert_graphs(item, graphs)),
        _ => {}
    }
}

/// Numbers this close count as equal: V8's and Rust's `pow` etc. can differ in the last bit
const RELATIVE_TOLERANCE: f64 = 1e-9;

/// Each path where the values differ, `path  expected=…  actual=…`
pub fn differences(expected: &Value, actual: &Value, path: &str) -> Vec<String> {
    match (expected, actual) {
        (Value::Object(e), Value::Object(a)) => {
            let mut keys: Vec<&String> = e.keys().chain(a.keys()).collect();
            keys.sort();
            keys.dedup();
            keys.into_iter()
                .flat_map(|key| {
                    let missing = Value::Null;
                    differences(
                        e.get(key).unwrap_or(&missing),
                        a.get(key).unwrap_or(&missing),
                        &format!("{path}.{key}"),
                    )
                })
                .collect()
        }
        (Value::Array(e), Value::Array(a)) if e.len() == a.len() => e
            .iter()
            .zip(a)
            .enumerate()
            .flat_map(|(i, (e, a))| differences(e, a, &format!("{path}[{i}]")))
            .collect(),
        (Value::Number(e), Value::Number(a)) => {
            let (e, a) = (e.as_f64().unwrap(), a.as_f64().unwrap());
            if (e - a).abs() <= RELATIVE_TOLERANCE * e.abs().max(a.abs()) {
                vec![]
            } else {
                vec![format!("{path}  expected={e}  actual={a}")]
            }
        }
        _ if expected == actual => vec![],
        _ => vec![format!("{path}  expected={expected}  actual={actual}")],
    }
}

/// Fails with the first differences if any record's result differs
pub fn assert_no_differences(found: impl Iterator<Item = String>) {
    let found: Vec<String> = found.take(20).collect();
    assert!(
        found.is_empty(),
        "differences from the TS engine:\n{}",
        found.join("\n")
    );
}
