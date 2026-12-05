//! Request building (src/app's game data, attacks and requests) gives the TS's results on its saved
//! inputs (fixtures/requests.jsonl.gz, `npm run fixtures`)

mod common;

use common::{
    assert_no_differences, encode, game_data, game_data_files, request_fixtures, strict_differences,
};
use er_calc::requests::ammo::{get_ammo_key, with_ammo};
use er_calc::requests::ashes::{
    get_ash_attack, get_ash_attacks, get_ash_choices, parse_ash_choice, FIXED_SKILLS_CHOICE,
};
use er_calc::requests::buffs::{get_buff_effects, get_buff_key};
use er_calc::requests::data::{AmmoGroup, Buff};
use er_calc::requests::movesets::{get_attack_data, ChainLimit};
use er_calc::requests::weapon_requests::RowChoice;
use er_calc::requests::{RequestBuilder, RequestState};
use er_calc::Weapon;
use serde_json::Value;
use std::cell::RefCell;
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

/// The ammunition group with a key (getAmmoKey)
fn ammo_group(key: &str) -> &'static AmmoGroup {
    game_data()
        .ammo
        .iter()
        .find(|group| get_ammo_key(group) == key)
        .unwrap_or_else(|| panic!("no ammunition {key}"))
}

/// A weapon input: by name, with ammunition (`ammo`, its key) fired by with_ammo
fn input_weapon(input: &Value) -> Arc<Weapon> {
    let name = input["weapon"].as_str().expect("weapon name");
    let weapon = game_data()
        .weapon(name)
        .unwrap_or_else(|| panic!("no weapon {name}"));
    match input.get("ammo") {
        None => weapon.clone(),
        Some(ammo) => Arc::new(with_ammo(
            weapon,
            ammo_group(ammo.as_str().expect("ammo key")),
        )),
    }
}

/// with_ammo gives the saved withAmmo weapon for every bow and crossbow with each of its ammunition
#[test]
fn ammo_weapons_match() {
    let mut count = 0;
    let mut found = Vec::new();
    for record in records("ammoWeapon") {
        count += 1;
        let input = &record["input"];
        let weapon = game_data()
            .weapon(input["weapon"].as_str().unwrap())
            .expect("weapon");
        let group = ammo_group(input["ammo"].as_str().unwrap());
        let actual = encode(&with_ammo(weapon, group));
        found.extend(strict_differences(
            &record["output"],
            &actual,
            record["label"].as_str().unwrap_or_default(),
        ));
    }
    assert!(count > 500, "{count} ammoWeapon records");
    assert_no_differences(found.into_iter());
}

/// get_buff_effects gives the saved effects for every buff alone and for the combinations
#[test]
fn buff_effects_match() {
    let data = game_data();
    let mut count = 0;
    let mut found = Vec::new();
    for record in records("buffEffects") {
        count += 1;
        let input = &record["input"];
        let buffs: Vec<&Buff> = input["buffs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|key| {
                let key = key.as_str().unwrap();
                data.buffs
                    .iter()
                    .find(|buff| get_buff_key(buff) == key)
                    .unwrap_or_else(|| panic!("no buff {key}"))
            })
            .collect();
        let actual = get_buff_effects(
            &buffs,
            input["stackTier"].as_u64().unwrap() as u8,
            input["health"].as_f64().unwrap(),
        );
        found.extend(strict_differences(
            &record["output"],
            &encode(&actual),
            record["label"].as_str().unwrap_or_default(),
        ));
    }
    assert!(count > 1_000, "{count} buffEffects records");
    assert_no_differences(found.into_iter());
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

/// The chain limit of an input (`{steps}` or `{seconds}`), if any
fn input_limit(input: &Value) -> Option<ChainLimit> {
    input
        .get("limit")
        .map(|limit| serde_json::from_value(limit.clone()).expect("limit"))
}

/// Compares each record of a kind with what `run` gives for its input; returns the count compared
fn compare_records(kind: &'static str, run: impl Fn(&Value) -> Value) -> usize {
    let mut count = 0;
    let mut differing = 0;
    let mut found = Vec::new();
    for record in records(kind) {
        count += 1;
        let label = record["label"].as_str().unwrap_or_default();
        let record_differences =
            strict_differences(&record["output"], &run(&record["input"]), label);
        differing += usize::from(!record_differences.is_empty());
        found.extend(record_differences);
    }
    println!("{kind}: {count} records, {differing} differ");
    assert_no_differences(found.into_iter());
    count
}

/// getAshAttacks on every saved input: every weapon with every Ash of War choice (and "fixed") in
/// both grips, and the calls optimizer.test.ts makes
#[test]
fn ash_attacks_match() {
    let data = game_data();
    let count = compare_records("ashAttacks", |input| {
        let limit = input_limit(input);
        let actual = get_ash_attacks(
            data,
            &input_weapon(input),
            input["choice"].as_str().expect("choice"),
            input["twoHanding"].as_bool().expect("twoHanding"),
            input["chainWeight"].as_f64().expect("chainWeight"),
            input["sumChains"].as_bool().expect("sumChains"),
            limit.as_ref(),
        );
        match actual {
            Ok(attacks) => encode(&attacks),
            Err(error) => serde_json::json!({ "error": error.0 }),
        }
    });
    assert_eq!(count, records("ashAttacks").count());
    assert!(count > 100_000, "{count} ashAttacks records");
}

/// getAshAttack (singular, with an off hand weapon) on the calls optimizer.test.ts makes
#[test]
fn ash_attack_matches() {
    let data = game_data();
    let count = compare_records("ashAttack", |input| {
        let limit = input_limit(input);
        let actual = get_ash_attack(
            data,
            &input_weapon(input),
            input["choice"].as_str().expect("choice"),
            input["twoHanding"].as_bool().expect("twoHanding"),
            input["chainWeight"].as_f64().expect("chainWeight"),
            input["sumChains"].as_bool().expect("sumChains"),
            limit.as_ref(),
            input
                .get("offhandName")
                .map(|name| name.as_str().expect("offhandName")),
        );
        match actual {
            Ok(attack) => encode(&attack),
            Err(error) => serde_json::json!({ "error": error.0 }),
        }
    });
    assert_eq!(count, records("ashAttack").count());
    assert!(count > 800, "{count} ashAttack records");
}

/// The fixture's generated ashAttacks inputs use every picker choice (getAshChoices) and "fixed",
/// so the choices match the TS's as a set; the order is checked live (test/wasm-requests.test.ts)
#[test]
fn ash_choices_match_fixture_inputs() {
    let choices = get_ash_choices(game_data());
    let mut expected: Vec<&str> = records("ashAttacks")
        .filter(|record| {
            record["label"]
                .as_str()
                .unwrap_or_default()
                .starts_with("ashAttacks ")
        })
        .map(|record| record["input"]["choice"].as_str().unwrap())
        .filter(|&choice| choice != FIXED_SKILLS_CHOICE)
        .collect();
    expected.sort_unstable();
    expected.dedup();
    let mut actual: Vec<&str> = choices.iter().map(|choice| choice.value.as_str()).collect();
    actual.sort_unstable();
    assert_eq!(actual.len(), choices.len(), "no choice twice");
    assert_eq!(actual, expected);
    assert_eq!(
        parse_ash_choice("Unsheathe + R1"),
        ("Unsheathe", Some("R1"))
    );
    assert_eq!(parse_ash_choice("Lion's Claw"), ("Lion's Claw", None));
}

/// A record's `state` as the request building reads it
fn input_state(input: &Value) -> RequestState {
    serde_json::from_value(input["state"].clone()).expect("state")
}

/// getAppRequests on every saved state: the requests (weapons by name), the ammunition weapons made
/// for them, whether movesets are missing, and the plan
#[test]
fn app_requests_match() {
    let data = game_data();
    let count = compare_records("appRequests", |input| {
        match RequestBuilder::new(data, &input_state(input)).and_then(|b| b.app_requests()) {
            Ok(requests) => encode(&requests),
            Err(error) => serde_json::json!({ "error": error.0 }),
        }
    });
    assert!(count >= 1_427, "{count} appRequests records");
}

/// getWeaponRequests (one weapon's rows, as for a pinned row) on every saved input. A ranged
/// weapon's input is its name with the ammunition's key; the builder takes the name with the
/// ammunition's label, as a pin has it ("Longbow (Arrow)").
#[test]
fn weapon_requests_match() {
    let data = game_data();
    // The records of one state come together, so the builder is kept for the next
    let last: RefCell<Option<(Value, RequestBuilder)>> = RefCell::new(None);
    let count = compare_records("weaponRequests", |input| {
        let mut last = last.borrow_mut();
        if last.as_ref().map(|(state, _)| state) != Some(&input["state"]) {
            let builder = match RequestBuilder::new(data, &input_state(input)) {
                Ok(builder) => builder,
                Err(error) => return serde_json::json!({ "error": error.0 }),
            };
            *last = Some((input["state"].clone(), builder));
        }
        let builder = &last.as_ref().unwrap().1;
        let name = input_weapon(input).name.clone();
        let choice: RowChoice = serde_json::from_value(input["choice"].clone()).expect("choice");
        let unavailable_reason = input
            .get("unavailableReason")
            .map(|reason| reason.as_str().expect("unavailableReason"));
        match builder.weapon_requests(&name, unavailable_reason, &choice) {
            Ok(requests) => encode(&requests),
            Err(error) => serde_json::json!({ "error": error.0 }),
        }
    });
    assert!(count >= 5_046, "{count} weaponRequests records");
}

/// RequestState has every AppState field getAppRequests and its steps read (appRequests.ts: each
/// `state.` and the `pick(state, …)` lists), so none is dropped when the page's state is read
#[test]
fn request_state_reads_every_field() {
    const READ: [&str; 43] = [
        "startingClass",
        "stats",
        "plannedStats",
        "buffs",
        "stackTier",
        "health",
        "catalyst",
        "catalystUpgradeLevel",
        "equipWeight",
        "selectedWeapons",
        "weaponTypes",
        "enemyRipostes",
        "attacks",
        "ashesOfWar",
        "objective",
        "offhandWeapon",
        "offhandAffinityId",
        "offhandUpgradeLevel",
        "offhandBuff",
        "chainWeight",
        "sumChains",
        "physicalNegation",
        "criticalEffects",
        "hpBurnDamageRate",
        "enemyTypes",
        "limits",
        "fastMode",
        "meetRequirements",
        "chainLimit",
        "enemyHp",
        "stanceDamageRate",
        "ngPlus",
        "enemyKey",
        "enemyInRealmOfShadow",
        "scadutreeBlessing",
        "scadutreeBlessingLevel",
        "defenses",
        "affinityIds",
        "selectedAmmo",
        "onlyBuffable",
        "grips",
        "upgradeLevels",
        "weaponFilters",
    ];
    let mut count = 0;
    for record in records("appRequests").chain(records("weaponRequests")) {
        count += 1;
        let state = encode(&input_state(&record["input"]));
        let state = state.as_object().expect("state object");
        for key in READ {
            assert!(state.contains_key(key), "RequestState has no {key}");
            // (the value read back, e.g. not a default)
            let expected = &record["input"]["state"][key];
            assert_no_differences(strict_differences(expected, &state[key], key).into_iter());
        }
    }
    assert!(count >= 1_427 + 5_046, "{count} states");
}
