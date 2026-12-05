//! Request building (src/app's game data, attacks and requests) gives the TS's results on its saved
//! inputs (fixtures/requests.jsonl.gz, `npm run fixtures`)

mod common;

use common::{
    assert_no_differences, encode, game_data, game_data_files, request_fixtures, strict_differences,
};
use er_calc::requests::movesets::{get_attack_data, ChainLimit};
use er_calc::Weapon;
use serde_json::Value;
use std::sync::Arc;

/// The records of one kind
fn records(kind: &'static str) -> impl Iterator<Item = &'static Value> {
    request_fixtures()
        .iter()
        .filter(move |record| record["kind"] == kind)
}

#[test]
fn decoded_weapon_names_match() {
    let record = records("weapons").next().expect("a weapons record");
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

/// A weapon input: by name, or with ammunition (`ammo`, its key) the saved withAmmo output for it
/// (the `"ammoWeapon"` records; Rust's with_ammo comes in a later task)
fn input_weapon(input: &Value) -> Arc<Weapon> {
    let name = input["weapon"].as_str().expect("weapon name");
    let Some(ammo) = input.get("ammo") else {
        return game_data()
            .weapon(name)
            .unwrap_or_else(|| panic!("no weapon {name}"))
            .clone();
    };
    let record = records("ammoWeapon")
        .find(|record| record["input"]["weapon"] == name && &record["input"]["ammo"] == ammo)
        .unwrap_or_else(|| panic!("no ammoWeapon record for {name} with {ammo}"));
    Arc::new(serde_json::from_value(record["output"].clone()).expect("ammo weapon"))
}

/// getAttackData on every saved input
#[test]
fn attack_data_matches() {
    let data = game_data();
    let mut count = 0;
    let mut differing = 0;
    let mut found = Vec::new();
    for record in records("attackData") {
        count += 1;
        let input = &record["input"];
        let weapon = input_weapon(input);
        let limit: Option<ChainLimit> = input
            .get("limit")
            .map(|limit| serde_json::from_value(limit.clone()).expect("limit"));
        let actual = get_attack_data(
            data,
            &weapon,
            input["attack"].as_str().expect("attack"),
            input["twoHanding"].as_bool().expect("twoHanding"),
            input["chainWeight"].as_f64().expect("chainWeight"),
            input["sumChains"].as_bool().expect("sumChains"),
            limit.as_ref(),
        );
        let label = record["label"].as_str().unwrap_or_default();
        let record_differences = strict_differences(&record["output"], &encode(&actual), label);
        differing += usize::from(!record_differences.is_empty());
        found.extend(record_differences);
    }
    println!("attackData: {count} records, {differing} differ");
    assert!(count > 29_000, "{count} attackData records");
    assert_no_differences(found.into_iter());
}
