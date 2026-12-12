//! What each saved record's output works out to with the Rust engine, from its saved input: shared
//! by the tests that check the files (tests/golden.rs, tests/requests.rs) and the fixture updater
//! (src/bin/update_fixtures.rs), which rewrites the outputs. Outputs keep their objects' keys in
//! the order the engine gives them ([`Json`]), as the files do.

use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;
use std::sync::Arc;

use er_calc::optimizer::build::weapons::to_special_upgrade_level;
use er_calc::optimizer::build::{optimize_build, BuildRequest};
use er_calc::optimizer::optimize_attributes;
use er_calc::optimizer::starting_classes::{get_character_level, get_planned_stats, PartialStats, Stats};
use er_calc::requests::ammo::{get_ammo_key, with_ammo};
use er_calc::requests::ashes::{get_ash_attack, get_ash_attacks, parse_ash_choice, FIXED_SKILLS_CHOICE};
use er_calc::requests::buffs::{
    buffs_conflict, get_buff_effects, get_buff_key, get_buff_stats, get_hp_stops, get_spell_scaling_attribute,
};
use er_calc::requests::constants::game_constants;
use er_calc::requests::data::{AmmoGroup, Buff, EnemiesFile};
use er_calc::requests::enemies::{
    get_area_settings, get_enemy_key, get_enemy_settings, get_ng_plus_label, get_ng_plus_stance_rate, training_dummy,
    TRAINING_DUMMY_AREA,
};
use er_calc::requests::movesets::{can_two_hand, get_attack_data, ChainLimit};
use er_calc::requests::page_data::page_data;
use er_calc::requests::weapon_requests::{with_grip, with_upgrade_level_on_scale, RowChoice};
use er_calc::requests::{
    find_weapon, get_attack_choices, get_offhand_buff_choices, get_offhand_weapon_data, get_picked_weapon_list,
    get_usable_ash_choices, get_valid_selected_weapons, GameData, RequestBuilder, RequestState,
};
use er_calc::{get_weapon_attack, CalcError, Weapon, WeaponAttackOptions};
use serde_json::Value;

use super::encode_ordered as encode;
use super::ordered::{object, Json};

/// getWeaponAttack on a calculator.jsonl.gz case (`request`: the options without the weapon), or
/// `"error: …"`
pub fn weapon_attack(weapon: &Weapon, request: &Value) -> Json {
    let options: WeaponAttackOptions = serde_json::from_value(request.clone()).expect("options");
    match get_weapon_attack(weapon, &options) {
        Ok(result) => encode(&result),
        Err(error) => Json::String(format!("error: {error}")),
    }
}

/// optimizeBuild on an optimizer file's request (optimizeAttributes finding the curves), or
/// `"error: …"`
pub fn build(request: &Value) -> Json {
    let request: BuildRequest = serde_json::from_value(request.clone()).expect("request");
    match optimize_build(&request, &mut |options| optimize_attributes(options)) {
        Ok(result) => encode(&result),
        Err(error) => Json::String(format!("error: {error}")),
    }
}

/// `{error}`, as the saved outputs hold what the TS threw
fn error(error: CalcError) -> Json {
    object([("error", error.0.into())])
}

/// Works out the request-building file's records (fixtures/requests.jsonl.gz)
pub struct RequestOutputs {
    data: &'static GameData,
    /// The appRequests records' states, by label (the pickers records name them)
    states: HashMap<String, Value>,
    /// The last weaponRequests state's builder (the records of one state come together)
    last_builder: RefCell<Option<(Value, RequestBuilder<'static>)>>,
    /// The page data, encoded, without and with `debug`
    page_data: [OnceCell<Json>; 2],
    training_dummy: OnceCell<EnemiesFile>,
}

impl RequestOutputs {
    /// For the file's records (decoded; only the appRequests ones are read)
    pub fn new<'r>(data: &'static GameData, records: impl IntoIterator<Item = &'r Value>) -> Self {
        let states = records
            .into_iter()
            .filter(|record| record["kind"] == "appRequests")
            .map(|record| {
                (
                    record["label"].as_str().expect("label").to_owned(),
                    record["input"]["state"].clone(),
                )
            })
            .collect();
        RequestOutputs {
            data,
            states,
            last_builder: RefCell::new(None),
            page_data: [OnceCell::new(), OnceCell::new()],
            training_dummy: OnceCell::new(),
        }
    }

    /// The output of a record of this kind with this input, as the TS saved it
    pub fn output(&self, kind: &str, input: &Value) -> Json {
        let data = self.data;
        match kind {
            "weapons" => {
                let names: Vec<&str> = data.weapons.iter().map(|weapon| weapon.name.as_str()).collect();
                encode(&names)
            }
            "attackData" => encode(&get_attack_data(
                data,
                &self.input_weapon(input),
                str_field(input, "attack"),
                bool_field(input, "twoHanding"),
                f64_field(input, "chainWeight"),
                bool_field(input, "sumChains"),
                input_limit(input).as_ref(),
            )),
            "ammoWeapon" => {
                let weapon = self.weapon(str_field(input, "weapon"));
                encode(&with_ammo(weapon, self.ammo_group(str_field(input, "ammo"))))
            }
            "buffEffects" => {
                let buffs: Vec<&Buff> = string_list(input, "buffs").iter().map(|key| self.buff(key)).collect();
                encode(&get_buff_effects(
                    &buffs,
                    input["stackTier"].as_u64().expect("stackTier") as u8,
                    f64_field(input, "health"),
                ))
            }
            "ashAttacks" => match get_ash_attacks(
                data,
                &self.input_weapon(input),
                str_field(input, "choice"),
                bool_field(input, "twoHanding"),
                f64_field(input, "chainWeight"),
                bool_field(input, "sumChains"),
                input_limit(input).as_ref(),
            ) {
                Ok(attacks) => encode(&attacks),
                Err(e) => error(e),
            },
            "ashAttack" => match get_ash_attack(
                data,
                &self.input_weapon(input),
                str_field(input, "choice"),
                bool_field(input, "twoHanding"),
                f64_field(input, "chainWeight"),
                bool_field(input, "sumChains"),
                input_limit(input).as_ref(),
                input.get("offhandName").map(|name| name.as_str().expect("offhandName")),
            ) {
                Ok(attack) => encode(&attack),
                Err(e) => error(e),
            },
            "appRequests" => match RequestBuilder::new(data, &input_state(&input["state"]))
                .and_then(|builder| builder.app_requests())
            {
                Ok(requests) => encode(&requests),
                Err(e) => error(e),
            },
            "weaponRequests" => self.weapon_requests(input),
            "enemySettings" | "buffPairs" | "pickers" | "chainLimits" | "constants" | "pageData" => self.call(input),
            _ => panic!("no record kind {kind}"),
        }
    }

    /// getWeaponRequests (one weapon's rows, as for a pinned row). A ranged weapon's input is its
    /// name with the ammunition's key; the builder takes the name with the ammunition's label, as a
    /// pin has it ("Longbow (Arrow)").
    fn weapon_requests(&self, input: &Value) -> Json {
        let mut last = self.last_builder.borrow_mut();
        if last.as_ref().map(|(state, _)| state) != Some(&input["state"]) {
            let builder = match RequestBuilder::new(self.data, &input_state(&input["state"])) {
                Ok(builder) => builder,
                Err(e) => return error(e),
            };
            *last = Some((input["state"].clone(), builder));
        }
        let builder = &last.as_ref().unwrap().1;
        let name = self.input_weapon(input).name.clone();
        let choice: RowChoice = serde_json::from_value(input["choice"].clone()).expect("choice");
        let unavailable_reason = input
            .get("unavailableReason")
            .map(|reason| reason.as_str().expect("unavailableReason"));
        match builder.weapon_requests(&name, unavailable_reason, &choice) {
            Ok(requests) => encode(&requests),
            Err(e) => error(e),
        }
    }

    /// The records saved from the TS's live compare tests (`input.call` names what they call)
    fn call(&self, input: &Value) -> Json {
        let data = self.data;
        match str_field(input, "call") {
            "getEnemySettings" => {
                let file = self.enemies_file(str_field(input, "area"));
                let area = file
                    .areas
                    .iter()
                    .find(|area| area.name == str_field(input, "area"))
                    .expect("enemy area");
                let ng_plus = input["ngPlus"].as_u64().expect("ngPlus") as u32;
                let settings = match input.get("enemy") {
                    None => get_area_settings(file, area, ng_plus),
                    Some(key) => {
                        let enemy = area
                            .enemies
                            .iter()
                            .find(|enemy| get_enemy_key(file, enemy) == key.as_str().unwrap())
                            .expect("enemy");
                        get_enemy_settings(file, area, enemy, ng_plus, bool_field(input, "radahnBeaten"))
                    }
                };
                settings.map_or_else(error, |settings| encode(&settings))
            }
            "buffPairs" => {
                let buff = self.buff(str_field(input, "buff"));
                let conflicts: Vec<String> = data
                    .buffs
                    .iter()
                    .filter(|other| buffs_conflict(buff, other))
                    .map(get_buff_key)
                    .collect();
                object([
                    ("hpStops", encode(&get_hp_stops(&[buff]))),
                    ("conflicts", encode(&conflicts)),
                ])
            }
            "getHpStops" => {
                let buffs: Vec<&Buff> = string_list(input, "buffs").iter().map(|key| self.buff(key)).collect();
                encode(&get_hp_stops(&buffs))
            }
            "pickers" => {
                let state_value = &self.states[str_field(input, "appRequests")];
                let state = input_state(state_value);
                let valid = get_valid_selected_weapons(data, &state.selected_weapons);
                let picked = get_picked_weapon_list(data, &valid, &state.weapon_types);
                let attacks: Vec<Option<&str>> = std::iter::once(None)
                    .chain(
                        state_value["attacks"]
                            .as_array()
                            .expect("attacks")
                            .iter()
                            .map(|a| a.as_str()),
                    )
                    .collect();
                let two_hand: Vec<Json> = picked
                    .iter()
                    .map(|weapon| {
                        let can: Vec<bool> = attacks
                            .iter()
                            .map(|&attack| can_two_hand(data, weapon, attack))
                            .collect();
                        Json::Array(vec![encode(&weapon.name), encode(&can)])
                    })
                    .collect();
                object([
                    ("attackChoices", encode(&get_attack_choices(data, &state))),
                    ("ashChoices", encode(&get_usable_ash_choices(data, &state))),
                    ("canTwoHand", Json::Array(two_hand)),
                ])
            }
            "canTwoHand" => {
                let weapon = find_weapon(data, str_field(input, "weapon")).expect("weapon").weapon;
                Json::Bool(can_two_hand(data, &weapon, input.get("attack").and_then(Value::as_str)))
            }
            "chainLimits" => {
                let weapon = self.weapon(str_field(input, "weapon"));
                let two_handing = bool_field(input, "twoHanding");
                let limit = input_limit(input);
                let attacks: Vec<Json> = ["R1", "R2", "Charged R2", "Powerstance L1"]
                    .into_iter()
                    .map(|name| {
                        let attack = get_attack_data(data, weapon, name, two_handing, 0.5, false, limit.as_ref());
                        object([("name", name.into()), ("attack", encode(&attack))])
                    })
                    .collect();
                let mut output = object([("attacks", Json::Array(attacks))]);
                if bool_field(input, "fixed") {
                    let fixed = get_ash_attacks(
                        data,
                        weapon,
                        FIXED_SKILLS_CHOICE,
                        two_handing,
                        0.5,
                        false,
                        limit.as_ref(),
                    );
                    output.set("fixed", fixed.map_or_else(error, |fixed| encode(&fixed)));
                }
                output
            }
            "getConstants" => encode(&game_constants()),
            "getCharacterLevel" => encode(&get_character_level(&stats_field(input, "stats"))),
            "getPlannedStats" => {
                let planned: PartialStats = serde_json::from_value(input["planned"].clone()).expect("planned");
                encode(&get_planned_stats(
                    &stats_field(input, "stats"),
                    &planned,
                    &stats_field(input, "base"),
                ))
            }
            "toSpecialUpgradeLevel" => encode(&to_special_upgrade_level(level_field(input, "level"))),
            "ngPlus" => {
                let ng_plus = input["ngPlus"].as_u64().expect("ngPlus") as u32;
                object([
                    ("stanceRate", encode(&get_ng_plus_stance_rate(ng_plus))),
                    ("label", get_ng_plus_label(ng_plus).into()),
                ])
            }
            "parseAshChoice" => encode(&parse_ash_choice(str_field(input, "choice"))),
            "withGrip" => Json::String(with_grip(str_field(input, "label"), bool_field(input, "twoHanding"))),
            "withUpgradeLevel" => Json::String(with_upgrade_level_on_scale(
                input
                    .get("maxUpgradeLevel")
                    .map(|max| max.as_u64().expect("maxUpgradeLevel") as u8),
                str_field(input, "name"),
                level_field(input, "level"),
            )),
            "pageData" => {
                let debug = bool_field(input, "debug");
                let page = self.page_data[usize::from(debug)].get_or_init(|| encode(&page_data(data, debug)));
                page.get(str_field(input, "field")).expect("a page data field").clone()
            }
            "getBuffStats" => {
                // (the buffs with these keys in the game data's order; keys it doesn't have are
                // left out, as the page picks the selected buffs)
                let keys = string_list(input, "buffs");
                let buffs: Vec<&Buff> = data
                    .buffs
                    .iter()
                    .filter(|buff| keys.contains(&get_buff_key(buff)))
                    .collect();
                let mut output = object([("stats", encode(&get_buff_stats(&buffs)))]);
                if let Some(attribute) = get_spell_scaling_attribute(&buffs) {
                    output.set("spellScalingAttribute", attribute.name().into());
                }
                output
            }
            "getOffhandBuffChoices" => {
                let offhand = get_offhand_weapon_data(
                    data,
                    input["offhandWeapon"].as_str(),
                    input["offhandAffinityId"].as_i64().map(|id| id as i8),
                );
                let keys: Vec<String> = get_offhand_buff_choices(data, offhand.as_deref())
                    .into_iter()
                    .map(get_buff_key)
                    .collect();
                encode(&keys)
            }
            call => panic!("no call {call}"),
        }
    }

    /// The enemies file an area is in (the debug Training Dummy area isn't in the game data's)
    fn enemies_file(&self, area_name: &str) -> &EnemiesFile {
        if area_name == TRAINING_DUMMY_AREA && !self.data.enemies.areas.iter().any(|area| area.name == area_name) {
            self.training_dummy.get_or_init(training_dummy)
        } else {
            &self.data.enemies
        }
    }

    fn weapon(&self, name: &str) -> &'static Arc<Weapon> {
        self.data.weapon(name).unwrap_or_else(|| panic!("no weapon {name}"))
    }

    /// A weapon input: by name, with ammunition (`ammo`, its key) fired by with_ammo
    pub fn input_weapon(&self, input: &Value) -> Arc<Weapon> {
        let weapon = self.weapon(str_field(input, "weapon"));
        match input.get("ammo") {
            None => weapon.clone(),
            Some(ammo) => Arc::new(with_ammo(weapon, self.ammo_group(ammo.as_str().expect("ammo key")))),
        }
    }

    /// The ammunition group with a key (getAmmoKey)
    pub fn ammo_group(&self, key: &str) -> &'static AmmoGroup {
        self.data
            .ammo
            .iter()
            .find(|group| get_ammo_key(group) == key)
            .unwrap_or_else(|| panic!("no ammunition {key}"))
    }

    fn buff(&self, key: &str) -> &'static Buff {
        self.data
            .buffs
            .iter()
            .find(|buff| get_buff_key(buff) == key)
            .unwrap_or_else(|| panic!("no buff {key}"))
    }
}

/// A record's `state` as the request building reads it
pub fn input_state(state: &Value) -> RequestState {
    serde_json::from_value(state.clone()).expect("state")
}

/// The chain limit of an input (`{steps}` or `{seconds}`), if any
pub fn input_limit(input: &Value) -> Option<ChainLimit> {
    input
        .get("limit")
        .map(|limit| serde_json::from_value(limit.clone()).expect("limit"))
}

fn str_field<'v>(input: &'v Value, key: &str) -> &'v str {
    input[key].as_str().unwrap_or_else(|| panic!("{key}"))
}

fn bool_field(input: &Value, key: &str) -> bool {
    input[key].as_bool().unwrap_or_else(|| panic!("{key}"))
}

fn f64_field(input: &Value, key: &str) -> f64 {
    input[key].as_f64().unwrap_or_else(|| panic!("{key}"))
}

fn level_field(input: &Value, key: &str) -> u8 {
    input[key].as_u64().unwrap_or_else(|| panic!("{key}")) as u8
}

fn stats_field(input: &Value, key: &str) -> Stats {
    serde_json::from_value(input[key].clone()).unwrap_or_else(|e| panic!("{key}: {e}"))
}

fn string_list(input: &Value, key: &str) -> Vec<String> {
    serde_json::from_value(input[key].clone()).unwrap_or_else(|e| panic!("{key}: {e}"))
}
