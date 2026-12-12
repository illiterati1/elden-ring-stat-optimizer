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

use common::ordered::{object, Json};
use common::outputs::{self, RequestOutputs};
use common::{differences, fixture_path, game_data, strict_differences, FixtureFile};
use er_calc::Weapon;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde_json::Value;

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

/// An output in a record: a request-building record's `output`, an optimizer record's `result`, or
/// a calculator record's `cases[i].result`
#[derive(Clone, Copy, Debug)]
enum Slot {
    Output,
    Result,
    Case(usize),
}

/// Works out each record's output; writes the file if any differ (unless `check`). Returns how
/// many records differ.
fn update(name: &str, intern: bool, check: bool) -> usize {
    let path = fixture_path(name);
    let file = FixtureFile::read(&path);
    let decoder = file.decoder();
    let mut shown = Vec::new();
    // The records whose outputs changed, by line, with their new outputs
    let mut changed: Vec<(usize, Vec<(Slot, Json)>)> = Vec::new();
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
        let outputs = request_outputs(&file);
        for (i, line) in file.lines.iter().enumerate() {
            let record = decoder.decode(line);
            let actual = outputs.output(record["kind"].as_str().expect("kind"), &record["input"]);
            let found = strict_differences(&record["output"], &actual.clone().into(), "");
            if !found.is_empty() {
                note(record["label"].as_str().unwrap_or_default(), found);
                changed.push((i, vec![(Slot::Output, actual)]));
            }
        }
    } else if name == "calculator.jsonl.gz" {
        for (i, line) in file.lines.iter().enumerate() {
            let record = decoder.decode(line);
            let weapon: Weapon = serde_json::from_value(record["weapon"].clone()).expect("weapon");
            let label = record["label"].as_str().unwrap_or_default();
            let mut slots = Vec::new();
            for (j, case) in record["cases"].as_array().expect("cases").iter().enumerate() {
                let actual = outputs::weapon_attack(&weapon, &case["request"]);
                let found = differences(&case["result"], &actual.clone().into(), &format!("[{j}]"));
                if !found.is_empty() {
                    note(label, found);
                    slots.push((Slot::Case(j), actual));
                }
            }
            if !slots.is_empty() {
                changed.push((i, slots));
            }
        }
    } else {
        for (i, line) in file.lines.iter().enumerate() {
            let record = decoder.decode(line);
            let actual = outputs::build(&record["request"]);
            let found = differences(&record["result"], &actual.clone().into(), "");
            if !found.is_empty() {
                note(record["label"].as_str().unwrap_or_default(), found);
                changed.push((i, vec![(Slot::Result, actual)]));
            }
        }
    }
    println!("{name}: {} records, {} differ", file.lines.len(), changed.len());
    for line in &shown {
        println!("  {line}");
    }
    let count = changed.len();
    if !check && count > 0 {
        write(&path, &file, intern, changed);
    }
    count
}

/// Works out the request-building file's records (the pickers records name appRequests records, for
/// their states)
fn request_outputs(file: &FixtureFile) -> RequestOutputs {
    let decoder = file.decoder();
    let app_requests: Vec<Value> = file
        .lines
        .iter()
        .filter(|line| line.contains(r#""kind":"appRequests""#))
        .map(|line| decoder.decode(line))
        .collect();
    RequestOutputs::new(game_data(), &app_requests)
}

/// Writes the file: the header with any new interned values, the unchanged records' lines as they
/// were, and the changed records with their new outputs
fn write(path: &std::path::Path, file: &FixtureFile, intern: bool, changed: Vec<(usize, Vec<(Slot, Json)>)>) {
    let count = changed.len();
    let mut writer = FixtureWriter::new(&file.header_line, intern);
    let mut lines = file.lines.clone();
    for (i, slots) in changed {
        lines[i] = writer.rewrite(&lines[i], slots);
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

/// test/fixtures.ts FixtureWriter, adding to the interned values a file has. Records are changed in
/// place: only their new outputs are encoded, and every object keeps its keys' order.
struct FixtureWriter {
    intern: bool,
    graphs: Interned,
    attacks: Interned,
    weapons: Interned,
}

/// Values written once in the header, each by its index, in order. Equal ones share one: equal by
/// their JSON with sorted keys, as FixtureWriter's `canonical` tells them apart (so two attacks that
/// differ only in key order are one).
#[derive(Default)]
struct Interned {
    list: Vec<Json>,
    ids: HashMap<String, usize>,
}

impl Interned {
    fn from_header(header: &Json, key: &str) -> Interned {
        let mut interned = Interned::default();
        if let Some(Json::Array(values)) = header.get(key) {
            for value in values {
                interned.id(value.clone());
            }
        }
        interned
    }

    /// The value's index, adding it if new
    fn id(&mut self, encoded: Json) -> Json {
        // (serde_json's Value keeps its keys sorted)
        let key = serde_json::to_string(&Value::from(encoded.clone())).unwrap();
        let next = self.list.len();
        let id = *self.ids.entry(key).or_insert(next);
        if id == next {
            self.list.push(encoded);
        }
        Json::Number(id.into())
    }
}

impl FixtureWriter {
    /// For a file with this header line
    fn new(header_line: &str, intern: bool) -> FixtureWriter {
        let header: Json = serde_json::from_str(header_line).expect("header");
        FixtureWriter {
            intern,
            graphs: Interned::from_header(&header, "graphs"),
            attacks: Interned::from_header(&header, "attacks"),
            weapons: Interned::from_header(&header, "weapons"),
        }
    }

    /// The header line: `{graphs, attacks?, weapons?}`
    fn header(&self) -> String {
        let list = |interned: &Interned| Json::Array(interned.list.clone());
        let header = if self.intern {
            object([
                ("graphs", list(&self.graphs)),
                ("attacks", list(&self.attacks)),
                ("weapons", list(&self.weapons)),
            ])
        } else {
            object([("graphs", list(&self.graphs))])
        };
        serde_json::to_string(&header).unwrap()
    }

    /// A record's line with new outputs (each encoded as FixtureWriter.add encodes it)
    fn rewrite(&mut self, line: &str, slots: Vec<(Slot, Json)>) -> String {
        let mut record: Json = serde_json::from_str(line).expect("record");
        let attack_data = record.get("kind") == Some(&Json::from("attackData"));
        for (slot, output) in slots {
            let place = match slot {
                Slot::Output => record.get_mut("output"),
                Slot::Result => record.get_mut("result"),
                Slot::Case(i) => match record.get_mut("cases") {
                    Some(Json::Array(cases)) => cases[i].get_mut("result"),
                    _ => None,
                },
            }
            .unwrap_or_else(|| panic!("no {slot:?} in {line}"));
            let key = match slot {
                Slot::Output => "output",
                _ => "result",
            };
            let mut encoded = self.encode(&output, Some(key));
            if self.intern && attack_data && matches!(encoded, Json::Object(_)) {
                encoded = self.attacks.id(encoded);
            }
            *place = encoded;
        }
        serde_json::to_string(&record).unwrap()
    }

    /// A value as plain JSON (FixtureWriter.encode, `key` being the value's own): interned values
    /// by their index, whole numbers written whole (as JSON.stringify writes them)
    fn encode(&mut self, value: &Json, key: Option<&str>) -> Json {
        match value {
            Json::Number(number) => match number.as_f64() {
                Some(x) if number.is_f64() && x.fract() == 0.0 && x.abs() < 9e15 => Json::Number((x as i64).into()),
                _ => value.clone(),
            },
            Json::Array(items) => Json::Array(items.iter().map(|item| self.encode(item, None)).collect()),
            Json::Object(entries) => {
                let mut out = Vec::with_capacity(entries.len());
                for (k, v) in entries {
                    let is_object = matches!(v, Json::Object(_));
                    let encoded = if key == Some("calcCorrectGraphs") {
                        let graph = self.encode(v, None);
                        self.graphs.id(graph)
                    } else if self.intern && key == Some("derivedWeapons") {
                        let weapon = self.encode(v, None);
                        self.weapons.id(weapon)
                    } else if self.intern && is_object && (k == "attack" || k == "weapon") {
                        let interned = self.encode(v, None);
                        if k == "attack" {
                            self.attacks.id(interned)
                        } else {
                            self.weapons.id(interned)
                        }
                    } else {
                        assert!(
                            !(self.intern && (k == "attack" || k == "weapon") && matches!(v, Json::Number(_))),
                            "a number under {k} would read back as an interned one"
                        );
                        self.encode(v, Some(k))
                    };
                    out.push((k.clone(), encoded));
                }
                Json::Object(out)
            }
            _ => value.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use common::assert_no_differences;
    use serde_json::json;

    /// A file from its header and records' lines
    fn file(header: Value, lines: &[&str]) -> FixtureFile {
        FixtureFile {
            header_line: header.to_string(),
            header,
            lines: lines.iter().map(|line| line.to_string()).collect(),
        }
    }

    /// The file as the writer would write it, with these lines
    fn written(writer: &FixtureWriter, lines: Vec<String>) -> FixtureFile {
        let header_line = writer.header();
        FixtureFile {
            header: serde_json::from_str(&header_line).unwrap(),
            header_line,
            lines,
        }
    }

    #[test]
    fn writes_new_outputs_interned_in_place() {
        let file = file(
            json!({
                "graphs": [[0, 1.5, 2]],
                "attacks": [{ "x": 1, "y": [1, 2.5] }],
                "weapons": [{ "name": "Bow (Arrow)", "calcCorrectGraphs": { "0": 0 } }],
            }),
            // (the outputs' keys sorted, as the decoded outputs written again below have them)
            &[
                r#"{"label":"a","kind":"attackData","input":{"weapon":"Bow"},"output":0}"#,
                r#"{"label":"b","kind":"ashAttack","input":{},"output":{"attack":0,"skill":"S"}}"#,
                r#"{"label":"c","kind":"appRequests","input":{},"output":{"derivedWeapons":{"Bow (Arrow)":0},"requests":[{"weapon":"Bow (Arrow)"}]}}"#,
            ],
        );
        let decoder = file.decoder();
        let mut writer = FixtureWriter::new(&file.header_line, true);
        // Each record's own output written again: the same line, nothing new to intern
        let lines: Vec<String> = file
            .lines
            .iter()
            .map(|line| {
                let output: Json = serde_json::from_value(decoder.decode(line)["output"].clone()).unwrap();
                writer.rewrite(line, vec![(Slot::Output, output)])
            })
            .collect();
        assert_eq!(lines, file.lines);
        assert_eq!(serde_json::from_str::<Value>(&writer.header()).unwrap(), file.header);
        // A changed output: its new attack is added, whole numbers are written whole, keys keep
        // their order
        let output = object([
            ("skill", "S".into()),
            (
                "attack",
                object([
                    ("y", serde_json::from_str("[1, 2.5]").unwrap()),
                    ("x", serde_json::from_str("2.0").unwrap()),
                ]),
            ),
        ]);
        let line = writer.rewrite(&file.lines[1], vec![(Slot::Output, output)]);
        assert_eq!(
            line,
            r#"{"label":"b","kind":"ashAttack","input":{},"output":{"skill":"S","attack":1}}"#
        );
        assert!(
            writer
                .header()
                .contains(r#""attacks":[{"x":1,"y":[1,2.5]},{"y":[1,2.5],"x":2}]"#),
            "{}",
            writer.header()
        );
        let written = written(&writer, vec![line]);
        assert_eq!(
            written.decoder().decode(&written.lines[0])["output"]["attack"],
            json!({ "x": 2, "y": [1, 2.5] })
        );
    }

    #[test]
    fn writes_the_saved_build_results_as_they_were() {
        let mut file = FixtureFile::read(&fixture_path("optimizer-tests.jsonl.gz"));
        file.lines.truncate(50);
        let mut writer = FixtureWriter::new(&file.header_line, false);
        for line in &file.lines {
            // (the results hold nothing interned)
            let original: Json = serde_json::from_str(line).unwrap();
            let result = original.get("result").unwrap().clone();
            let rewritten = writer.rewrite(line, vec![(Slot::Result, result)]);
            let (original, rewritten): (Json, Json) = (
                serde_json::from_str(line).unwrap(),
                serde_json::from_str(&rewritten).unwrap(),
            );
            assert_eq!(rewritten.key_order(), original.key_order());
            assert_eq!(Value::from(rewritten), Value::from(original));
        }
        assert_eq!(
            writer.graphs.list.len(),
            file.header["graphs"].as_array().unwrap().len()
        );
    }

    /// The engine's constants and page data, written from their saved inputs, keep the saved key
    /// order (the starting classes', the weapon skills'…: not alphabetical), and read back as saved.
    /// (Except where the engine writes a struct in its fields' order, which isn't the JSON files':
    /// buffs' and their effects', and enemy areas'. Nothing reads those in order, and the WASM gives
    /// the page the same order.)
    #[test]
    fn rewritten_constants_and_page_data_keep_their_key_order() {
        const STRUCT_ORDER: [&str; 3] = ["pageData buffs", "pageData enemyAreas", "pageData enemyAreas debug"];
        let file = FixtureFile::read(&fixture_path("requests.jsonl.gz"));
        let outputs = request_outputs(&file);
        let decoder = file.decoder();
        let mut writer = FixtureWriter::new(&file.header_line, true);
        let mut lines = Vec::new();
        let mut struct_order = Vec::new();
        for line in &file.lines {
            if !(line.contains(r#""kind":"constants""#) || line.contains(r#""kind":"pageData""#)) {
                continue;
            }
            let record = decoder.decode(line);
            let label = record["label"].as_str().unwrap();
            let output = outputs.output(record["kind"].as_str().unwrap(), &record["input"]);
            let rewritten = writer.rewrite(line, vec![(Slot::Output, output)]);
            let (original, ordered): (Json, Json) = (
                serde_json::from_str(line).unwrap(),
                serde_json::from_str(&rewritten).unwrap(),
            );
            let (saved_order, rewritten_order) = (original.key_order(), ordered.key_order());
            assert_eq!(saved_order.len(), rewritten_order.len(), "{label}");
            if STRUCT_ORDER.contains(&label) {
                // (the same keys, in another order)
                let sorted = |order: Vec<String>| {
                    order
                        .into_iter()
                        .map(|keys| {
                            let (path, keys) = keys.split_once(": ").unwrap();
                            let mut keys: Vec<&str> = keys.split(',').collect();
                            keys.sort_unstable();
                            format!("{path}: {}", keys.join(","))
                        })
                        .collect::<Vec<_>>()
                };
                assert_eq!(sorted(saved_order.clone()), sorted(rewritten_order.clone()), "{label}");
                struct_order.extend((saved_order != rewritten_order).then(|| label.to_owned()));
            } else {
                let differing: Vec<_> = saved_order
                    .iter()
                    .zip(&rewritten_order)
                    .filter(|(a, b)| a != b)
                    .take(5)
                    .collect();
                assert!(differing.is_empty(), "{label}: saved / rewritten {differing:#?}");
            }
            lines.push((line.clone(), rewritten));
        }
        assert_eq!(
            struct_order, STRUCT_ORDER,
            "the records with structs in the engine's order"
        );
        assert!(lines.len() > 4_000, "{} records", lines.len());
        let written = written(&writer, lines.iter().map(|(_, rewritten)| rewritten.clone()).collect());
        let written_decoder = written.decoder();
        for (original, rewritten) in &lines {
            let label = decoder.decode(original)["label"].clone();
            assert_no_differences(
                strict_differences(
                    &decoder.decode(original),
                    &written_decoder.decode(rewritten),
                    label.as_str().unwrap(),
                )
                .into_iter(),
            );
        }
        // (the orders meant: not alphabetical)
        let constants = &lines
            .iter()
            .find(|(line, _)| line.contains(r#""label":"constants""#))
            .unwrap()
            .1;
        assert!(constants.find("Vagabond").unwrap() < constants.find("Astrologer").unwrap());
        let skills = &lines
            .iter()
            .find(|(line, _)| line.contains(r#""label":"pageData weaponSkills""#))
            .unwrap()
            .1;
        assert!(skills.find("Unarmed").unwrap() < skills.find("Black Knife").unwrap());
    }
}
