//! Request building (src/app's game data, attacks and requests) gives the TS's results on its saved
//! inputs (fixtures/requests.jsonl.gz; `npm run fixtures` rewrites the outputs after an intended
//! change), as do the calls the TS's last live compare tests made (enemy settings, buff pairs,
//! pickers, odd chain limits, constants, page data)

mod common;

use common::outputs::{input_state, RequestOutputs};
use common::{assert_no_differences, encode, game_data, game_data_files, request_fixtures, strict_differences};
use er_calc::optimizer::build::{BuildRequest, WeaponRef};
use er_calc::requests::ashes::{get_ash_choices, parse_ash_choice, FIXED_SKILLS_CHOICE};
use er_calc::requests::weapon_requests::LABEL_SEPARATOR;
use er_calc::requests::{RequestBuilder, RequestState};
use er_calc::Weapon;
use serde_json::Value;
use std::collections::HashSet;

/// The records of one kind
fn records(kind: &'static str) -> impl Iterator<Item = &'static Value> {
    request_fixtures().iter().filter(move |record| record["kind"] == kind)
}

#[test]
fn decoded_weapon_names_match() {
    let record = records("weapons").next().expect("a weapons record");
    let names: Vec<&str> = game_data().weapons.iter().map(|weapon| weapon.name.as_str()).collect();
    assert_eq!(encode(&names), record["output"]);
    for name in names {
        assert_eq!(game_data().weapon(name).map(|w| w.name.as_str()), Some(name));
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
        ("enemies", enemies, encode(&data.enemies)),
    ];
    assert_no_differences(
        checks
            .iter()
            .flat_map(|(file, expected, actual)| strict_differences(expected, actual, file)),
    );
}

thread_local! {
    /// Works out the request-building file's records (tests/common/outputs.rs); one per test
    /// thread (it keeps a request builder and the page data)
    static OUTPUTS: RequestOutputs = RequestOutputs::new(game_data(), request_fixtures());
}

/// with_ammo gives the saved withAmmo weapon for every bow and crossbow with each of its ammunition
#[test]
fn ammo_weapons_match() {
    let count = compare_kind("ammoWeapon");
    assert!(count > 500, "{count} ammoWeapon records");
}

/// get_buff_effects gives the saved effects for every buff alone and for the combinations
#[test]
fn buff_effects_match() {
    let count = compare_kind("buffEffects");
    assert!(count > 1_000, "{count} buffEffects records");
}

/// getAttackData on every saved input
#[test]
fn attack_data_matches() {
    let count = compare_kind("attackData");
    assert!(count > 29_000, "{count} attackData records");
}

/// Compares each record of a kind with what the engine gives for its input
/// (tests/common/outputs.rs); returns the count compared
fn compare_kind(kind: &'static str) -> usize {
    OUTPUTS.with(|outputs| compare_records(kind, |input| outputs.output(kind, input).into()))
}

/// Compares each record of a kind with what `run` gives for its input; returns the count compared
fn compare_records(kind: &'static str, run: impl Fn(&Value) -> Value) -> usize {
    let mut count = 0;
    let mut differing = 0;
    let mut found = Vec::new();
    for record in records(kind) {
        count += 1;
        let label = record["label"].as_str().unwrap_or_default();
        let record_differences = strict_differences(&record["output"], &run(&record["input"]), label);
        differing += usize::from(!record_differences.is_empty());
        found.extend(record_differences);
    }
    println!("{kind}: {count} records, {differing} differ");
    assert_no_differences(found.into_iter());
    count
}

/// getAshAttacks on every saved input: every weapon with every Ash of War choice (and "fixed") in
/// both grips, the calls optimizer.test.ts made, and ("ash settings") each fixed skill's weapon and
/// every 3rd weapon taking Ashes of War with chain limits, sumChains and another chain weight
#[test]
fn ash_attacks_match() {
    let count = compare_kind("ashAttacks");
    assert!(count > 100_000, "{count} ashAttacks records");
    let settings = records("ashAttacks")
        .filter(|record| {
            record["label"]
                .as_str()
                .unwrap_or_default()
                .starts_with("ash settings ")
        })
        .count();
    assert!(settings > 10_000, "{settings} ash settings records");
}

/// getAshAttack (singular, with an off hand weapon) on the calls optimizer.test.ts made, and ("skill
/// chain") skills' chains of the weapon's attacks, as weaponRequests asks for them (a fixed skill's
/// or a buffed R2 skill's "<attack> chain", e.g. War Cry's R2s, Flare, O Serpent's), also with the
/// off hand for powerstance attacks
#[test]
fn ash_attack_matches() {
    let count = compare_kind("ashAttack");
    assert!(count > 800, "{count} ashAttack records");
    let chains_with_attacks = records("ashAttack")
        .filter(|record| record["label"].as_str().unwrap_or_default().starts_with("skill chain "))
        .filter(|record| record["output"].get("attack").is_some())
        .count();
    assert!(
        chains_with_attacks > 1_000,
        "{chains_with_attacks} skill chains with an attack"
    );
}

/// The fixture's generated ashAttacks inputs use every picker choice (getAshChoices) and "fixed",
/// so the choices match the TS's as a set (the order: the pageData record's ashChoices)
#[test]
fn ash_choices_match_fixture_inputs() {
    let choices = get_ash_choices(game_data());
    let mut expected: Vec<&str> = records("ashAttacks")
        .filter(|record| record["label"].as_str().unwrap_or_default().starts_with("ashAttacks "))
        .map(|record| record["input"]["choice"].as_str().unwrap())
        .filter(|&choice| choice != FIXED_SKILLS_CHOICE)
        .collect();
    expected.sort_unstable();
    expected.dedup();
    let mut actual: Vec<&str> = choices.iter().map(|choice| choice.value.as_str()).collect();
    actual.sort_unstable();
    assert_eq!(actual.len(), choices.len(), "no choice twice");
    assert_eq!(actual, expected);
    assert_eq!(parse_ash_choice("Unsheathe + R1"), ("Unsheathe", Some("R1")));
    assert_eq!(parse_ash_choice("Lion's Claw"), ("Lion's Claw", None));
}

/// getAppRequests on every saved state: the requests (weapons by name), the ammunition weapons made
/// for them, whether movesets are missing, and the plan
#[test]
fn app_requests_match() {
    let count = compare_kind("appRequests");
    // (1,400 of them with weapon filters on)
    assert!(count >= 2_827, "{count} appRequests records");
}

/// The workers get requests with their weapons by name (as request building gives them) and look
/// the weapons up in their own game data: each saved appRequests record's names resolve to the
/// game data's weapon, or for a ranged weapon with ammunition ("Longbow (Arrow)") to a weapon equal
/// to the record's derived weapon of that name
#[test]
fn named_requests_resolve_to_the_saved_weapons() {
    let data = game_data();
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    let mut derived_count = 0;
    for record in records("appRequests") {
        let output = &record["output"];
        let Some(requests) = output["requests"].as_array() else {
            continue;
        };
        let expected = |name: &str| match output.get("derivedWeapons").and_then(|derived| derived.get(name)) {
            Some(weapon) => weapon.clone(),
            None => encode(&**data.weapon(name).unwrap_or_else(|| panic!("no game weapon {name}"))),
        };
        for request in requests {
            let names = (
                request["weapon"].clone(),
                request.pointer("/offhand/weapon").cloned(),
                request.get("catalyst").cloned(),
            );
            // (each combination of names once: deserializing every request takes a while)
            if !seen.insert(serde_json::to_string(&names).unwrap()) {
                continue;
            }
            let named: BuildRequest<WeaponRef> = serde_json::from_value(request.clone()).expect("request");
            let resolved = named
                .clone()
                .resolve(data)
                .unwrap_or_else(|error| panic!("{}: {error}", named.weapon.0));
            let mut check = |name: &WeaponRef, weapon: &Weapon| {
                let label = format!("{} {}", record["label"].as_str().unwrap_or_default(), name.0);
                derived_count += usize::from(data.weapon(&name.0).is_none());
                found.extend(strict_differences(&expected(&name.0), &encode(weapon), &label));
            };
            check(&named.weapon, &resolved.weapon);
            if let (Some(named), Some(resolved)) = (&named.offhand, &resolved.offhand) {
                check(&named.weapon, &resolved.weapon);
            }
            assert_eq!(named.offhand.is_some(), resolved.offhand.is_some());
            if let (Some(named), Some(resolved)) = (&named.catalyst, &resolved.catalyst) {
                check(named, resolved);
            }
            assert_eq!(named.catalyst.is_some(), resolved.catalyst.is_some());
        }
    }
    println!("{} name combinations, {derived_count} derived weapons", seen.len());
    assert!(seen.len() > 1_000, "{} name combinations", seen.len());
    assert!(derived_count > 10, "{derived_count} derived weapons");
    assert_no_differences(found.into_iter());

    let mut unknown: BuildRequest<WeaponRef> = serde_json::from_value(
        records("appRequests")
            .find_map(|record| record["output"]["requests"].get(0).cloned())
            .expect("a request"),
    )
    .unwrap();
    unknown.weapon = WeaponRef("Nope".to_owned());
    assert_eq!(
        unknown.resolve(data).err().map(|error| error.0),
        Some("no weapon named Nope".to_owned())
    );
}

/// getWeaponRequests (one weapon's rows, as for a pinned row) on every saved input. A ranged
/// weapon's input is its name with the ammunition's key; the builder takes the name with the
/// ammunition's label, as a pin has it ("Longbow (Arrow)").
#[test]
fn weapon_requests_match() {
    let count = compare_kind("weaponRequests");
    assert!(count >= 5_046, "{count} weaponRequests records");
}

/// RequestState has every AppState field getAppRequests and its steps read (appRequests.ts: each
/// `state.` and the `pick(state, …)` lists), and only those, so none is dropped when the page's
/// state is read
#[test]
fn request_state_reads_every_field() {
    const READ: [&str; 44] = [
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
        "showNoRespec",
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
        let state = encode(&input_state(&record["input"]["state"]));
        let state = state.as_object().expect("state object");
        // (and nothing else: src/app/rustRequests.ts requestStateKeys, the fields the page sends,
        // is checked against READ in rustRequests.test.ts)
        let mut keys: Vec<&str> = state.keys().map(String::as_str).collect();
        let mut read = READ.to_vec();
        keys.sort_unstable();
        read.sort_unstable();
        assert_eq!(keys, read, "RequestState's fields");
        for key in READ {
            assert!(state.contains_key(key), "RequestState has no {key}");
            // (the value read back, e.g. not a default)
            let expected = &record["input"]["state"][key];
            assert_no_differences(strict_differences(expected, &state[key], key).into_iter());
        }
    }
    assert!(count >= 2_827 + 5_046, "{count} states");
}

/// A chain limit of any number of steps reads (a scenario can set e.g. 2.5, 0 or -1; the page only
/// checks it's finite), and works as the TS's `Math.max(1, Math.floor(steps))`: the requests are
/// the same as with that whole number of steps (the TS reads steps nowhere else)
#[test]
fn fractional_and_negative_chain_steps() {
    let data = game_data();
    let states: Vec<Value> = records("appRequests")
        .map(|record| record["input"]["state"].clone())
        .filter(|state| state["attacks"].as_array().is_some_and(|a| !a.is_empty()))
        .step_by(50)
        .take(12)
        .collect();
    assert!(states.len() >= 12);
    let requests = |state: &Value, mode: &str, steps: f64, seconds: f64| {
        let mut state = state.clone();
        state["chainLimit"] = serde_json::json!({ "mode": mode, "steps": steps, "seconds": seconds });
        let state: RequestState = serde_json::from_value(state).expect("state reads");
        encode(&RequestBuilder::new(data, &state).unwrap().app_requests().unwrap())
    };
    let mut compared = 0;
    for state in &states {
        for (steps, same_as) in [(2.5, 2.0), (1.9, 1.0), (0.0, 1.0), (-1.0, 1.0), (-0.5, 1.0)] {
            let actual = requests(state, "steps", steps, 2.0);
            let expected = requests(state, "steps", same_as, 2.0);
            assert_no_differences(strict_differences(&expected, &actual, "steps").into_iter());
            compared += 1;
        }
        // Seconds were already any number; a negative or zero budget reads too
        for seconds in [0.0, -1.0, 0.25] {
            requests(state, "seconds", 3.0, seconds);
        }
    }
    assert_eq!(compared, 60);
    // Some state's requests change with the limit, so the comparison means something
    assert!(states
        .iter()
        .any(|state| requests(state, "steps", 1.0, 2.0) != requests(state, "none", 1.0, 2.0)));
}

/// getEnemySettings (getAreaSettings without an enemy) for every area and enemy at NG+0-7, Radahn
/// beaten or not, and above NG+7, where both throw the same message
#[test]
fn enemy_settings_match() {
    let count = compare_kind("enemySettings");
    assert!(count > 10_000, "{count} enemySettings records");
    let errors: Vec<&str> = records("enemySettings")
        .filter_map(|record| record["output"]["error"].as_str())
        .collect();
    assert_eq!(errors.len(), 2);
    assert!(
        errors
            .iter()
            .all(|error| error.starts_with("Cannot read properties of undefined")),
        "{errors:?}"
    );
}

/// getHpStops for each buff and all of them, and buffsConflict for every pair of buffs
#[test]
fn buff_pairs_match() {
    let count = compare_kind("buffPairs");
    assert_eq!(count, game_data().buffs.len() + 1);
    assert!(records("buffPairs").any(|record| record["output"]["conflicts"].as_array().is_some_and(|c| c.len() > 1)));
}

/// getAttackChoices, getUsableAshChoices and canTwoHand (each picked weapon, without an attack and
/// with each of the state's) on every saved appRequests state, and canTwoHand of a ranged weapon by
/// its name with ammunition
#[test]
fn pickers_match() {
    let count = compare_kind("pickers");
    assert!(count >= 2_827 + 3, "{count} pickers records");
    let two_hand_checks: usize = records("pickers")
        .filter_map(|record| record["output"]["canTwoHand"].as_array())
        .flatten()
        .map(|pair| pair[1].as_array().unwrap().len())
        .sum();
    assert!(two_hand_checks >= 9_090, "{two_hand_checks} canTwoHand checks");
}

/// Chain limits of any number of steps (2.5, 1.9, 0, -1) and seconds (0, -1), for four attacks of
/// each weapon in both grips, and every 4th weapon's fixed skills
#[test]
fn chain_limits_match() {
    let count = compare_kind("chainLimits");
    let compared: usize = records("chainLimits")
        .map(|record| 4 + usize::from(record["input"]["fixed"] == true))
        .sum();
    assert!(count > 5_000, "{count} chainLimits records");
    assert!(compared >= 24_888, "{compared} calls");
}

/// The game constants and the no-data calls (getCharacterLevel, getPlannedStats,
/// toSpecialUpgradeLevel, NG+ stance rates and labels, parseAshChoice, withGrip, withUpgradeLevel)
#[test]
fn constants_match() {
    let count = compare_kind("constants");
    assert!(count > 900, "{count} constants records");
    let calls: HashSet<&str> = records("constants")
        .map(|record| record["input"]["call"].as_str().unwrap())
        .collect();
    assert_eq!(calls.len(), 8, "{calls:?}");
}

/// The page data's lists (with and without the debug Training Dummy area), getBuffStats and
/// getSpellScalingAttribute by buff keys, getOffhandBuffChoices for every powerstance weapon in
/// every affinity, and the Training Dummy's settings at every NG+ level
#[test]
fn page_data_matches() {
    let count = compare_kind("pageData");
    assert!(count > 3_000, "{count} pageData records");
    let fields: HashSet<&str> = records("pageData")
        .filter(|record| record["input"]["call"] == "pageData")
        .map(|record| record["input"]["field"].as_str().unwrap())
        .collect();
    assert_eq!(fields.len(), 9, "{fields:?}");
    let count_call = |call: &str| {
        records("pageData")
            .filter(|record| record["input"]["call"] == call)
            .count()
    };
    assert!(count_call("getOffhandBuffChoices") > 500);
    assert!(count_call("getBuffStats") > 100);
    assert!(count_call("getEnemySettings") >= 8);
}

/// With both grips, an attack that's the same either way is one row labeled with both grips, so it
/// doesn't read as grip unknown next to 1H and 2H rows, even another weapon's (a paired weapon's R2 falls
/// back to the one handed attack; its R1 doesn't)
#[test]
fn attack_the_same_either_grip_is_labeled_with_both() {
    let mut state = records("appRequests")
        .next()
        .expect("an appRequests record")["input"]["state"]
        .clone();
    state["selectedWeapons"] = serde_json::json!(["Starscourge Greatsword", "Grafted Dragon"]);
    state["weaponTypes"] = serde_json::json!([]);
    state["grips"] = serde_json::json!(["1h", "2h"]);
    state["attacks"] = serde_json::json!(["R1", "R2"]);
    state["ashesOfWar"] = serde_json::json!([]);
    let builder = RequestBuilder::new(game_data(), &serde_json::from_value(state).expect("state")).expect("builder");
    let mut names: Vec<String> = builder
        .app_requests()
        .expect("requests")
        .requests
        .iter()
        .map(|request| request.row.as_ref().expect("row").name.replace(LABEL_SEPARATOR, "|").replace('\u{a0}', " "))
        .collect();
    names.sort();
    assert_eq!(
        names,
        [
            // (the same either way for all its attacks, so labeled by the other weapon's rows)
            "Grafted Dragon +10|1H/2H R1",
            "Grafted Dragon +10|1H/2H R2",
            "Starscourge Greatsword +10|1H R1",
            "Starscourge Greatsword +10|1H/2H R2",
            "Starscourge Greatsword +10|2H R1",
        ]
    );
}

/// Powerstance attacks are made with both weapons one handed, so they're one row with no grip
/// label, even with both grips picked and other rows labeled
#[test]
fn powerstance_attacks_have_no_grip_label() {
    let mut state = records("appRequests")
        .next()
        .expect("an appRequests record")["input"]["state"]
        .clone();
    state["selectedWeapons"] = serde_json::json!(["Uchigatana"]);
    state["weaponTypes"] = serde_json::json!([]);
    state["grips"] = serde_json::json!(["1h", "2h"]);
    state["attacks"] = serde_json::json!(["R1", "Powerstance L1", "Powerstance Jumping L1"]);
    state["ashesOfWar"] = serde_json::json!([]);
    let builder = RequestBuilder::new(game_data(), &serde_json::from_value(state).expect("state")).expect("builder");
    let mut names: Vec<String> = builder
        .app_requests()
        .expect("requests")
        .requests
        .iter()
        .map(|request| request.row.as_ref().expect("row").name.replace(LABEL_SEPARATOR, "|").replace('\u{a0}', " "))
        .filter(|name| name.starts_with("Uchigatana"))
        .collect();
    names.sort();
    assert_eq!(
        names,
        [
            "Uchigatana +25|1H R1",
            "Uchigatana +25|2H R1",
            "Uchigatana +25|Powerstance Jumping L1",
            "Uchigatana +25|Powerstance L1",
        ]
    );
}
