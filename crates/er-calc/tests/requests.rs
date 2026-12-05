//! Request building (src/app's game data, attacks and requests) gives the TS's results on its saved
//! inputs (fixtures/requests.jsonl.gz, `npm run fixtures`)

mod common;

use common::{
    assert_no_differences, encode, game_data, game_data_files, read_fixtures, strict_differences,
};
use serde_json::Value;

const REQUESTS: &str = "requests.jsonl.gz";

#[test]
fn decoded_weapon_names_match() {
    let records = read_fixtures(REQUESTS);
    let record = records
        .iter()
        .find(|record| record["kind"] == "weapons")
        .expect("a weapons record");
    let names: Vec<&str> = game_data()
        .weapons
        .iter()
        .map(|weapon| weapon.name.as_str())
        .collect();
    assert_eq!(encode(&names), record["output"]);
    for name in names {
        assert_eq!(
            game_data().weapon(name).map(|w| w.name.as_str()),
            Some(name)
        );
    }
    assert!(game_data().weapon("Not a weapon").is_none());
}

/// The data types hold every field of the files: written back, they give the files
#[test]
fn data_files_round_trip() {
    let files = game_data_files();
    let data = game_data();
    let parse = |text: &str| serde_json::from_str::<Value>(text).unwrap();
    let buffs = parse(&files.buffs);
    let enemies = parse(&files.enemies);
    let checks = [
        ("movesets", parse(&files.movesets), encode(&data.movesets)),
        ("buffs", buffs["buffs"].clone(), encode(&data.buffs)),
        ("ammo", parse(&files.ammo), encode(&data.ammo)),
        ("ashes", parse(&files.ashes), encode(&data.ashes)),
        ("buffable", parse(&files.buffable), encode(&data.buffable)),
        (
            "enemies",
            enemies["areas"].clone(),
            encode(&data.enemy_areas),
        ),
    ];
    assert_no_differences(
        checks
            .iter()
            .flat_map(|(file, expected, actual)| strict_differences(expected, actual, file)),
    );
}
