//! ← src/app/useEnemies.ts: the settings an enemy or area fills in

use indexmap::IndexMap;
use serde::Serialize;

use super::data::{EnemiesFile, Enemy, EnemyArea, EnemyRole};
use crate::attack_power::{ByType, FIRE, HOLY, LIGHTNING, MAGIC, PHYSICAL};
use crate::calculator::CalcError;
use crate::js::{js_number_string, js_round};
use crate::optimizer::build::attack::CriticalEffect;
use crate::optimizer::defense::{ByPhysicalType, Defense, Defenses};
use crate::weapon::EnemyType;

/// The highest NG+ level
pub const MAX_NG_PLUS: u32 = 7;

/// Multipliers on NG+ HP and defenses, and on the stance damage every enemy takes, for each later
/// journey, by NG+ level (ClearCountCorrectParam rows 1-7)
#[derive(Debug)]
struct NgPlusRates {
    hp: f64,
    defense: f64,
    stance: f64,
}

const fn rates(hp: f64, defense: f64, stance: f64) -> NgPlusRates {
    NgPlusRates { hp, defense, stance }
}

const NG_PLUS_RATES: [NgPlusRates; 8] = [
    rates(1.0, 1.0, 1.0),
    rates(1.0, 1.0, 1.0),
    rates(1.1, 1.025, 0.95),
    rates(1.15, 1.05, 0.9),
    rates(1.2, 1.1, 0.85),
    rates(1.3, 1.15, 0.8),
    rates(1.35, 1.2, 0.7),
    rates(1.4, 1.3, 0.6),
];

/// The rates at an NG+ level, for reading `field` of. The TS reads `ngPlusRates[ngPlus].hp` (or
/// `.defense`), so above NG+7 it throws V8's TypeError for that field; this is an error with the
/// same message.
fn ng_plus_rates(ng_plus: u32, field: &str) -> Result<&'static NgPlusRates, CalcError> {
    NG_PLUS_RATES
        .get(ng_plus as usize)
        .ok_or_else(|| CalcError(format!("Cannot read properties of undefined (reading '{field}')")))
}

/// @returns the multiplier on the stance damage every enemy takes at an NG+ level (0 for NG)
pub fn get_ng_plus_stance_rate(ng_plus: u32) -> f64 {
    NG_PLUS_RATES.get(ng_plus as usize).map_or(1.0, |rates| rates.stance)
}

/// @returns "NG", "NG+", "NG+2", etc.
pub fn get_ng_plus_label(ng_plus: u32) -> String {
    match ng_plus {
        0 => "NG".to_string(),
        1 => "NG+".to_string(),
        _ => format!("NG+{ng_plus}"),
    }
}

/// Uniquely identifies an enemy within its area
pub fn get_enemy_key(file: &EnemiesFile, enemy: &Enemy) -> String {
    format!(
        "{}|{}{}",
        file.name(enemy),
        file.npc_param_ids(enemy)
            .first()
            .map_or("undefined".to_string(), |id| id.to_string()),
        if enemy.role == EnemyRole::Friendly {
            "|friendly"
        } else {
            ""
        }
    )
}

/// An enemy's HP and defenses at an NG+ level
#[derive(Serialize)]
pub struct EnemyStats {
    pub hp: f64,
    /// Physical, magic, fire, lightning, holy
    pub defense: [f64; 5],
}

/// @returns an enemy's HP and defenses at an NG+ level (0 for NG). Enemies with no NG+ scaling
/// effect (mostly wildlife) start from their NG stats, but later journeys still scale them.
pub fn get_enemy_stats(
    file: &EnemiesFile,
    enemy: &Enemy,
    ng_plus: u32,
    radahn_beaten: bool,
) -> Result<EnemyStats, CalcError> {
    if ng_plus == 0 {
        return Ok(EnemyStats {
            hp: f64::from(enemy.hp),
            defense: *file.defense(enemy.defense),
        });
    }
    let (hp, defense, radahn_hp_rate) = match &enemy.ng_plus {
        Some(ng) => (ng.hp, ng.defense, ng.radahn_hp_rate.unwrap_or(1.0)),
        None => (f64::from(enemy.hp), enemy.defense, 1.0),
    };
    let rates = ng_plus_rates(ng_plus, "hp")?;
    Ok(EnemyStats {
        // (NG+ HP is unrounded: the game rounds down after every multiplier)
        hp: (hp * if radahn_beaten { radahn_hp_rate } else { 1.0 } * rates.hp).floor(),
        defense: file.defense(defense).map(|value| value * rates.defense),
    })
}

/// @returns the defenses most of an area's enemies have at an NG+ level (0 for NG)
pub fn get_area_defense(file: &EnemiesFile, area: &EnemyArea, ng_plus: u32) -> Result<[f64; 5], CalcError> {
    if ng_plus == 0 {
        return Ok(*file.defense(area.defense));
    }
    let rate = ng_plus_rates(ng_plus, "defense")?.defense;
    Ok(file.defense(area.ng_plus_defense).map(|defense| defense * rate))
}

/// The settings an area's enemies fill in (TS `EnemySettings`)
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnemySettings {
    pub enemy_area: String,
    pub enemy_key: Option<String>,
    pub enemy_in_realm_of_shadow: Option<bool>,
    pub enemy_hp: f64,
    pub enemy_stance: f64,
    pub critical_effects: IndexMap<String, CriticalEffect>,
    pub stance_damage_rate: f64,
    pub hp_burn_damage_rate: f64,
    pub enemy_ripostes: Option<Vec<String>>,
    pub enemy_types: Vec<EnemyType>,
    pub defenses: Defenses,
    pub physical_negation: ByPhysicalType,
}

/// Physical, magic, fire, lightning and holy defenses with their negations
fn defenses(defense: [f64; 5], negation: [f64; 5]) -> Defenses {
    let mut out = ByType::default();
    for ((damage_type, defense), negation) in [PHYSICAL, MAGIC, FIRE, LIGHTNING, HOLY]
        .into_iter()
        .zip(defense)
        .zip(negation)
    {
        out.0[damage_type] = Some(Defense { defense, negation });
    }
    out
}

/// @returns the settings for an area without an enemy: the defenses most of its enemies have,
/// without negation
pub fn get_area_settings(file: &EnemiesFile, area: &EnemyArea, ng_plus: u32) -> Result<EnemySettings, CalcError> {
    let defense = get_area_defense(file, area, ng_plus)?.map(js_round);
    Ok(EnemySettings {
        enemy_area: area.name.clone(),
        enemy_key: None,
        enemy_in_realm_of_shadow: None,
        enemy_hp: 0.0,
        enemy_stance: 0.0,
        critical_effects: IndexMap::new(),
        stance_damage_rate: 1.0,
        hp_burn_damage_rate: 1.0,
        enemy_ripostes: None,
        enemy_types: Vec::new(),
        defenses: defenses(defense, [0.0; 5]),
        physical_negation: ByPhysicalType {
            standard: 0.0,
            slash: 0.0,
            strike: 0.0,
            pierce: 0.0,
        },
    })
}

/// @returns the settings for an enemy in an area, at an NG+ level
pub fn get_enemy_settings(
    file: &EnemiesFile,
    area: &EnemyArea,
    enemy: &Enemy,
    ng_plus: u32,
    radahn_beaten: bool,
) -> Result<EnemySettings, CalcError> {
    let stats = get_enemy_stats(file, enemy, ng_plus, radahn_beaten)?;
    let defense = stats.defense.map(js_round);
    let negation = file.negation(enemy).map(js_round);
    let rare = enemy.rare();
    // Physical's negation is 0 here: physical types have their own (physicalNegation)
    Ok(EnemySettings {
        enemy_area: area.name.clone(),
        enemy_key: Some(get_enemy_key(file, enemy)),
        enemy_in_realm_of_shadow: Some(area.dlc),
        enemy_hp: stats.hp,
        // (TS max(stance, 0): -1 for no stance gives 0)
        enemy_stance: enemy.stance.map_or(0.0, f64::from),
        critical_effects: file.critical_effects(enemy).cloned().unwrap_or_default(),
        stance_damage_rate: rare.stance_damage_rate.unwrap_or(1.0),
        hp_burn_damage_rate: rare.hp_burn_damage_rate.unwrap_or(1.0),
        enemy_ripostes: Some(file.ripostes(enemy).to_vec()),
        enemy_types: enemy.types.list(),
        defenses: defenses(defense, [0.0, negation[4], negation[5], negation[6], negation[7]]),
        physical_negation: ByPhysicalType {
            standard: negation[0],
            slash: negation[1],
            strike: negation[2],
            pierce: negation[3],
        },
    })
}

/// The label of the group an enemy is listed in (TS `getEnemyCategory`)
pub fn get_enemy_category(enemy: &Enemy) -> &'static str {
    match enemy.role {
        EnemyRole::Friendly => "Friendly",
        EnemyRole::Boss => "Bosses",
        EnemyRole::Neutral => "Neutral",
        EnemyRole::Normal => "Enemies",
    }
}

/// What an enemy's critical effects do, the attacks with the same effect together, e.g.
/// "Riposte, Backstab and Lifesteal Fist's and Golden Crux's grabs: ×0.7 damage" (TS
/// `describeCriticalEffects`)
pub fn describe_critical_effects(effects: &IndexMap<String, CriticalEffect>) -> String {
    let mut by_description: IndexMap<String, Vec<&str>> = IndexMap::new();
    // (grabs last; a stable sort, as the TS's)
    let mut entries: Vec<(&String, &CriticalEffect)> = effects.iter().collect();
    entries.sort_by_key(|(attack, _)| *attack == "Grab");
    for (attack, effect) in entries {
        // (`x && text`: 0, NaN and a missing value leave it out)
        let damage = effect
            .damage_rate
            .filter(|&rate| rate != 0.0 && !rate.is_nan())
            .map(|rate| {
                format!(
                    "×{} damage{}",
                    js_number_string(rate),
                    if effect.from.is_some() { " on its big hit" } else { "" }
                )
            });
        let hp = effect
            .hp_rate
            .filter(|&rate| rate != 0.0 && !rate.is_nan())
            .map(|rate| {
                format!(
                    "loses {}% of its max HP",
                    js_number_string(js_round(rate * 1000.0) / 10.0)
                )
            });
        let description = [damage, hp].into_iter().flatten().collect::<Vec<_>>().join(", and ");
        let name = if attack == "Grab" {
            "Lifesteal Fist's and Golden Crux's grabs"
        } else {
            attack.as_str()
        };
        by_description.entry(description).or_default().push(name);
    }
    by_description
        .iter()
        .map(|(description, attacks)| {
            let names = match attacks.split_last() {
                Some((last, rest)) if !rest.is_empty() => format!("{} and {last}", rest.join(", ")),
                _ => attacks[0].to_string(),
            };
            format!("{names}: {description}")
        })
        .collect::<Vec<_>>()
        .join(". ")
}

/// The debug Training Dummy area's name (TS `trainingDummyArea.name`)
pub const TRAINING_DUMMY_AREA: &str = "Training Dummy";

/// The debug Training Dummy area alone, as an enemies file (its one area is
/// [`TRAINING_DUMMY_AREA`]): the Boss Arena mod's training dummy (NpcParam 36600015), for in-game
/// tests (the TS `trainingDummyArea`, which says where each number comes from). Only offered with
/// ?debug. Built as values, not read from JSON, so the WASM doesn't carry a JSON reader for it
/// (~160 KB); a test checks it's what the JSON in `tests::TRAINING_DUMMY_JSON` reads as.
pub fn training_dummy() -> EnemiesFile {
    use super::data::{Enemy, EnemyArea, EnemyNgPlus, EnemyRole, EnemyTypes, ItemRange};
    EnemiesFile {
        areas: vec![EnemyArea {
            name: TRAINING_DUMMY_AREA.into(),
            region: "Boss Arena (mod)".into(),
            enemies: vec![Enemy {
                rare: None,
                hp: 74212,
                ng_plus: Some(EnemyNgPlus {
                    hp: 254846.0,
                    defense: 0,
                    radahn_hp_rate: None,
                }),
                name: 0,
                defense: 1,
                negation: 0,
                stance: Some(100),
                npc_param_ids: ItemRange { start: 0, len: 1 },
                ripostes: 0,
                types: EnemyTypes::default(),
                role: EnemyRole::Normal,
            }],
            defense: 1,
            ng_plus_defense: 0,
            dlc: false,
        }],
        names: vec!["Training Dummy".into()],
        // NG+ first: the JSON reader adds an enemy's NG+ defenses before its NG ones
        defenses: vec![[144.4; 5], [123.2; 5]],
        negations: vec![[0.0, -10.0, -20.0, -30.0, -5.0, -15.0, -25.0, -35.0]],
        npc_param_ids: vec![36600015],
        ripostes: vec![vec!["Riposte".into()]],
        critical_effects: vec![],
        stance_notes: vec![],
        riposte_notes: vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stance_rates_and_labels() {
        assert_eq!(get_ng_plus_stance_rate(0), 1.0);
        assert_eq!(get_ng_plus_stance_rate(2), 0.95);
        assert_eq!(get_ng_plus_stance_rate(7), 0.6);
        assert_eq!(get_ng_plus_stance_rate(8), 1.0);
        assert_eq!(get_ng_plus_label(0), "NG");
        assert_eq!(get_ng_plus_label(1), "NG+");
        assert_eq!(get_ng_plus_label(3), "NG+3");
        assert_eq!(
            ng_plus_rates(8, "hp").unwrap_err().0,
            "Cannot read properties of undefined (reading 'hp')"
        );
        assert!(ng_plus_rates(7, "hp").is_ok());
    }

    /// The training dummy as enemies.json would hold it
    const TRAINING_DUMMY_JSON: &str = r#"{"areas": [{
      "name": "Training Dummy",
      "region": "Boss Arena (mod)",
      "defense": [123.2, 123.2, 123.2, 123.2, 123.2],
      "ngPlusDefense": [144.4, 144.4, 144.4, 144.4, 144.4],
      "enemies": [{
        "name": "Training Dummy",
        "npcParamIds": [36600015],
        "hp": 74212,
        "stance": 100,
        "defense": [123.2, 123.2, 123.2, 123.2, 123.2],
        "negation": [0, -10, -20, -30, -5, -15, -25, -35],
        "ngPlus": {"hp": 254846, "defense": [144.4, 144.4, 144.4, 144.4, 144.4]},
        "ripostes": ["Riposte"]
      }]
    }]}"#;

    #[test]
    fn training_dummy_is_its_json() {
        let read: EnemiesFile = serde_json::from_str(TRAINING_DUMMY_JSON).unwrap();
        assert_eq!(training_dummy(), read);
    }

    #[test]
    fn training_dummy_reads() {
        let file = training_dummy();
        assert_eq!(file.areas.len(), 1);
        assert_eq!(file.areas[0].name, TRAINING_DUMMY_AREA);
        assert_eq!(
            get_enemy_key(&file, &file.areas[0].enemies[0]),
            "Training Dummy|36600015"
        );
    }
}
