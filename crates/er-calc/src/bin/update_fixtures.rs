//! `npm run fixtures`: rewrites the saved outputs in fixtures/ (test/fixtures.ts) from their saved
//! inputs with this engine, after an intended change. Inputs are kept as they are; new cases need a
//! new generator.
//!
//! An output stays as saved if the tests take it as the same (tests/golden.rs, tests/requests.rs:
//! numbers within their tolerance, so the files don't churn on last-bit differences). A file is
//! only written if an output changed, encoded as test/fixtures.ts FixtureWriter encodes it: graphs
//! (and in the request-building file, attacks and weapons) interned in the header, `Infinity`,
//! `-Infinity` and `NaN` as strings. Unchanged records keep their lines.
//!
//! `update_fixtures --check`: changes nothing; lists the differences and exits 1 if any.

#[path = "../../tests/common/mod.rs"]
mod common;

use std::collections::HashMap;
use std::io::Write;
use std::process::ExitCode;

use common::outputs::{self, RequestOutputs};
use common::{differences, fixture_path, game_data, strict_differences, FixtureFile};
use er_calc::Weapon;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde_json::{Map, Value};

/// The fixture files, and whether each interns attacks and weapons (the request-building file)
const FILES: [(&str, bool); 4] = [
    ("calculator.jsonl.gz", false),
    ("optimizer.jsonl.gz", false),
    ("optimizer-tests.jsonl.gz", false),
    ("requests.jsonl.gz", true),
];

/// How many differences to list per file
const SHOWN: usize = 20;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let check = args.iter().any(|arg| arg == "--check");
    if let Some(arg) = args.iter().find(|arg| *arg != "--check") {
        eprintln!("unknown argument {arg}; usage: update_fixtures [--check]");
        return ExitCode::from(2);
    }
    let mut differing = 0;
    for (name, intern) in FILES {
        differing += update(name, intern, check);
    }
    if check && differing > 0 {
        eprintln!("{differing} saved outputs differ from the engine's (npm run fixtures, after an intended change)");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}

/// Works out each record's output; writes the file if any differ (unless `check`). Returns how
/// many records differ.
fn update(name: &str, intern: bool, check: bool) -> usize {
    let path = fixture_path(name);
    let file = FixtureFile::read(&path);
    let decoder = file.decoder();
    let mut shown = Vec::new();
    // The records whose outputs changed, by line, with their new outputs
    let mut changed: Vec<(usize, Value)> = Vec::new();
    let mut note = |label: &str, found: Vec<String>| {
        let room = SHOWN.saturating_sub(shown.len());
        shown.extend(
            found
                .into_iter()
                .take(room)
                .map(|difference| format!("{label}  {difference}")),
        );
    };
    if name == "requests.jsonl.gz" {
        // (the pickers records name appRequests records, for their states)
        let app_requests: Vec<Value> = file
            .lines
            .iter()
            .filter(|line| line.contains(r#""kind":"appRequests""#))
            .map(|line| decoder.decode(line))
            .collect();
        let outputs = RequestOutputs::new(game_data(), &app_requests);
        drop(app_requests);
        for (i, line) in file.lines.iter().enumerate() {
            let mut record = decoder.decode(line);
            let kind = record["kind"].as_str().expect("kind").to_owned();
            let actual = outputs.output(&kind, &record["input"]);
            let found = strict_differences(&record["output"], &actual, "");
            if !found.is_empty() {
                note(record["label"].as_str().unwrap_or_default(), found);
                record["output"] = actual;
                changed.push((i, record));
            }
        }
    } else if name == "calculator.jsonl.gz" {
        for (i, line) in file.lines.iter().enumerate() {
            let mut record = decoder.decode(line);
            let weapon: Weapon = serde_json::from_value(record["weapon"].clone()).expect("weapon");
            let label = record["label"].as_str().unwrap_or_default().to_owned();
            let mut record_changed = false;
            for (j, case) in record["cases"].as_array_mut().expect("cases").iter_mut().enumerate() {
                let actual = outputs::weapon_attack(&weapon, &case["request"]);
                let found = differences(&case["result"], &actual, &format!("[{j}]"));
                if !found.is_empty() {
                    note(&label, found);
                    case["result"] = actual;
                    record_changed = true;
                }
            }
            if record_changed {
                changed.push((i, record));
            }
        }
    } else {
        for (i, line) in file.lines.iter().enumerate() {
            let mut record = decoder.decode(line);
            let actual = outputs::build(&record["request"]);
            let found = differences(&record["result"], &actual, "");
            if !found.is_empty() {
                note(record["label"].as_str().unwrap_or_default(), found);
                record["result"] = actual;
                changed.push((i, record));
            }
        }
    }
    println!("{name}: {} records, {} differ", file.lines.len(), changed.len());
    for line in &shown {
        println!("  {line}");
    }
    let count = changed.len();
    if !check && count > 0 {
        write(&path, &file, intern, count, changed.into_iter());
    }
    count
}

/// Writes the file: the header with any new interned values, the unchanged records' lines as they
/// were, and the changed records encoded
fn write(
    path: &std::path::Path,
    file: &FixtureFile,
    intern: bool,
    count: usize,
    changed: impl Iterator<Item = (usize, Value)>,
) {
    let mut writer = FixtureWriter::new(&file.header, intern);
    let mut lines = file.lines.clone();
    for (i, record) in changed {
        lines[i] = writer.line(&record);
    }
    let mut text = writer.header();
    text.push('\n');
    for line in &lines {
        text.push_str(line);
        text.push('\n');
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
    encoder.write_all(text.as_bytes()).unwrap();
    std::fs::write(path, encoder.finish().unwrap()).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    println!("  {count} records rewritten in {}", path.display());
}

/// test/fixtures.ts FixtureWriter, on decoded records (graphs and interned values whole), adding
/// to the interned values a file has
struct FixtureWriter {
    intern: bool,
    graphs: Interned,
    attacks: Interned,
    weapons: Interned,
}

/// Values written once in the header, each by its index; equal ones (by their JSON with sorted
/// keys) share one
#[derive(Default)]
struct Interned {
    list: Vec<Value>,
    ids: HashMap<String, usize>,
}

impl Interned {
    fn from_header(header: &Value, key: &str) -> Interned {
        let mut interned = Interned::default();
        for value in header.get(key).and_then(Value::as_array).into_iter().flatten() {
            interned.id(value.clone());
        }
        interned
    }

    /// The value's index, adding it if new
    fn id(&mut self, encoded: Value) -> Value {
        // (serde_json's maps keep their keys sorted)
        let key = serde_json::to_string(&encoded).unwrap();
        let next = self.list.len();
        let id = *self.ids.entry(key).or_insert(next);
        if id == next {
            self.list.push(encoded);
        }
        id.into()
    }
}

impl FixtureWriter {
    fn new(header: &Value, intern: bool) -> FixtureWriter {
        FixtureWriter {
            intern,
            graphs: Interned::from_header(header, "graphs"),
            attacks: Interned::from_header(header, "attacks"),
            weapons: Interned::from_header(header, "weapons"),
        }
    }

    /// The header line: `{graphs, attacks?, weapons?}`
    fn header(&self) -> String {
        let list = |interned: &Interned| serde_json::to_string(&interned.list).unwrap();
        if self.intern {
            format!(
                r#"{{"graphs":{},"attacks":{},"weapons":{}}}"#,
                list(&self.graphs),
                list(&self.attacks),
                list(&self.weapons)
            )
        } else {
            format!(r#"{{"graphs":{}}}"#, list(&self.graphs))
        }
    }

    /// A record's line (FixtureWriter.add)
    fn line(&mut self, record: &Value) -> String {
        let mut encoded = self.encode(record, None);
        if self.intern && record["kind"] == "attackData" && encoded["output"].is_object() {
            let output = encoded["output"].take();
            encoded["output"] = self.attacks.id(output);
        }
        serde_json::to_string(&encoded).unwrap()
    }

    /// A value as plain JSON (FixtureWriter.encode): interned values by their index, whole numbers
    /// written whole (as JSON.stringify writes them)
    fn encode(&mut self, value: &Value, key: Option<&str>) -> Value {
        match value {
            Value::Number(number) => match number.as_f64() {
                Some(x) if number.is_f64() && x.fract() == 0.0 && x.abs() < 9e15 => (x as i64).into(),
                _ => value.clone(),
            },
            Value::Array(items) => Value::Array(items.iter().map(|item| self.encode(item, None)).collect()),
            Value::Object(map) => {
                let mut out = Map::new();
                for (k, v) in map {
                    let encoded = if key == Some("calcCorrectGraphs") {
                        let graph = self.encode(v, None);
                        self.graphs.id(graph)
                    } else if self.intern && key == Some("derivedWeapons") {
                        let weapon = self.encode(v, None);
                        self.weapons.id(weapon)
                    } else if self.intern && v.is_object() && (k == "attack" || k == "weapon") {
                        let interned = self.encode(v, None);
                        if k == "attack" {
                            self.attacks.id(interned)
                        } else {
                            self.weapons.id(interned)
                        }
                    } else {
                        assert!(
                            !(self.intern && (k == "attack" || k == "weapon") && v.is_number()),
                            "a number under {k} would read back as an interned one"
                        );
                        self.encode(v, Some(k))
                    };
                    out.insert(k.clone(), encoded);
                }
                Value::Object(out)
            }
            _ => value.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Records written by the writer read back as they were, sharing the file's interned values
    fn round_trip(file: &FixtureFile, intern: bool) -> FixtureWriter {
        let decoder = file.decoder();
        let mut writer = FixtureWriter::new(&file.header, intern);
        let records: Vec<Value> = file.lines.iter().map(|line| decoder.decode(line)).collect();
        let lines: Vec<String> = records.iter().map(|record| writer.line(record)).collect();
        let written = FixtureFile {
            header: serde_json::from_str(&writer.header()).unwrap(),
            lines,
        };
        let decoder = written.decoder();
        for (record, line) in records.iter().zip(&written.lines) {
            assert_eq!(&decoder.decode(line), record);
        }
        writer
    }

    #[test]
    fn writes_records_as_they_read_back() {
        let file = FixtureFile {
            header: json!({
                "graphs": [[0, 1.5, 2]],
                "attacks": [{ "x": 1, "y": [1, 2.5] }],
                "weapons": [{ "name": "Bow (Arrow)", "calcCorrectGraphs": { "0": 0 } }],
            }),
            lines: [
                json!({ "label": "a", "kind": "attackData", "input": { "weapon": "Bow" }, "output": 0 }),
                json!({ "label": "b", "kind": "ashAttack", "input": {}, "output": { "skill": "S", "attack": 0 } }),
                json!({ "label": "c", "kind": "appRequests", "input": {},
                    "output": { "requests": [{ "weapon": "Bow (Arrow)" }], "derivedWeapons": { "Bow (Arrow)": 0 } } }),
                json!({ "label": "d", "kind": "ammoWeapon", "input": {},
                    "output": { "name": "Bow (Arrow)", "calcCorrectGraphs": { "0": 0, "1": 0 }, "x": "Infinity" } }),
            ]
            .iter()
            .map(|record| record.to_string())
            .collect(),
        };
        let mut writer = round_trip(&file, true);
        // Nothing new to intern
        assert_eq!(serde_json::from_str::<Value>(&writer.header()).unwrap(), file.header);
        // A changed output: its new attack is added, whole numbers are written whole
        let mut record = file.decoder().decode(&file.lines[1]);
        record["output"]["attack"] = json!({ "x": 2.0, "y": [1, 2.5] });
        let line = writer.line(&record);
        assert!(line.contains(r#""attack":1"#), "{line}");
        let header: Value = serde_json::from_str(&writer.header()).unwrap();
        assert_eq!(header["attacks"][1], json!({ "x": 2, "y": [1, 2.5] }));
        assert_eq!(header["attacks"][1].to_string(), r#"{"x":2,"y":[1,2.5]}"#);
        let written = FixtureFile {
            header,
            lines: vec![line],
        };
        // (2.0 reads back as the whole number 2)
        record["output"]["attack"]["x"] = json!(2);
        assert_eq!(written.decoder().decode(&written.lines[0]), record);
    }

    #[test]
    fn writes_the_saved_records_as_they_read_back() {
        let mut file = FixtureFile::read(&fixture_path("optimizer-tests.jsonl.gz"));
        file.lines.truncate(50);
        let writer = round_trip(&file, false);
        assert_eq!(
            writer.graphs.list.len(),
            file.header["graphs"].as_array().unwrap().len()
        );
    }
}
