//! ← src/app/useEnemies.ts: the settings an enemy or area fills in

use indexmap::IndexMap;
use serde::Serialize;

use super::data::{Enemy, EnemyArea};
use crate::attack_power::{ByType, FIRE, HOLY, LIGHTNING, MAGIC, PHYSICAL};
use crate::calculator::CalcError;
use crate::js::{js_max, js_round};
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
    NgPlusRates {
        hp,
        defense,
        stance,
    }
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
    NG_PLUS_RATES.get(ng_plus as usize).ok_or_else(|| {
        CalcError(format!(
            "Cannot read properties of undefined (reading '{field}')"
        ))
    })
}

/// @returns the multiplier on the stance damage every enemy takes at an NG+ level (0 for NG)
pub fn get_ng_plus_stance_rate(ng_plus: u32) -> f64 {
    NG_PLUS_RATES
        .get(ng_plus as usize)
        .map_or(1.0, |rates| rates.stance)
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
pub fn get_enemy_key(enemy: &Enemy) -> String {
    format!(
        "{}|{}{}",
        enemy.name,
        enemy
            .npc_param_ids
            .first()
            .map_or("undefined".to_string(), |id| id.to_string()),
        if enemy.friendly == Some(true) {
            "|friendly"
        } else {
            ""
        }
    )
}

/// An enemy's HP and defenses at an NG+ level
pub struct EnemyStats {
    pub hp: f64,
    pub defense: Vec<f64>,
}

/// @returns an enemy's HP and defenses at an NG+ level (0 for NG). Enemies with no NG+ scaling
/// effect (mostly wildlife) start from their NG stats, but later journeys still scale them.
pub fn get_enemy_stats(
    enemy: &Enemy,
    ng_plus: u32,
    radahn_beaten: bool,
) -> Result<EnemyStats, CalcError> {
    if ng_plus == 0 {
        return Ok(EnemyStats {
            hp: enemy.hp,
            defense: enemy.defense.clone(),
        });
    }
    let (hp, defense, radahn_hp_rate) = match &enemy.ng_plus {
        Some(ng) => (ng.hp, &ng.defense, ng.radahn_hp_rate.unwrap_or(1.0)),
        None => (enemy.hp, &enemy.defense, 1.0),
    };
    let rates = ng_plus_rates(ng_plus, "hp")?;
    Ok(EnemyStats {
        // (NG+ HP is unrounded: the game rounds down after every multiplier)
        hp: (hp * if radahn_beaten { radahn_hp_rate } else { 1.0 } * rates.hp).floor(),
        defense: defense.iter().map(|value| value * rates.defense).collect(),
    })
}

/// @returns the defenses most of an area's enemies have at an NG+ level (0 for NG)
pub fn get_area_defense(area: &EnemyArea, ng_plus: u32) -> Result<Vec<f64>, CalcError> {
    if ng_plus == 0 {
        return Ok(area.defense.clone());
    }
    let rate = ng_plus_rates(ng_plus, "defense")?.defense;
    Ok(area
        .ng_plus_defense
        .iter()
        .map(|defense| defense * rate)
        .collect())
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

/// An array's element as destructuring gives it: undefined (NaN here) past the end
fn at(values: &[f64], index: usize) -> f64 {
    values.get(index).copied().unwrap_or(f64::NAN)
}

fn defenses(defense: &[f64], negation: [f64; 5]) -> Defenses {
    let mut out = ByType::default();
    for (damage_type, negation) in [PHYSICAL, MAGIC, FIRE, LIGHTNING, HOLY]
        .into_iter()
        .zip(negation)
    {
        out.0[damage_type] = Some(Defense {
            defense: at(defense, damage_type),
            negation,
        });
    }
    out
}

/// @returns the settings for an area without an enemy: the defenses most of its enemies have,
/// without negation
pub fn get_area_settings(area: &EnemyArea, ng_plus: u32) -> Result<EnemySettings, CalcError> {
    let defense: Vec<f64> = get_area_defense(area, ng_plus)?
        .into_iter()
        .map(js_round)
        .collect();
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
        defenses: defenses(&defense, [0.0; 5]),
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
    area: &EnemyArea,
    enemy: &Enemy,
    ng_plus: u32,
    radahn_beaten: bool,
) -> Result<EnemySettings, CalcError> {
    let stats = get_enemy_stats(enemy, ng_plus, radahn_beaten)?;
    let defense: Vec<f64> = stats.defense.iter().map(|&v| js_round(v)).collect();
    let negation: Vec<f64> = enemy.negation.iter().map(|&v| js_round(v)).collect();
    // Physical's negation is 0 here: physical types have their own (physicalNegation)
    Ok(EnemySettings {
        enemy_area: area.name.clone(),
        enemy_key: Some(get_enemy_key(enemy)),
        enemy_in_realm_of_shadow: Some(area.dlc == Some(true)),
        enemy_hp: stats.hp,
        enemy_stance: js_max([enemy.stance, 0.0]),
        critical_effects: enemy.critical_effects.clone().unwrap_or_default(),
        stance_damage_rate: enemy.stance_damage_rate.unwrap_or(1.0),
        hp_burn_damage_rate: enemy.hp_burn_damage_rate.unwrap_or(1.0),
        enemy_ripostes: Some(enemy.ripostes.clone()),
        enemy_types: enemy.types.clone().unwrap_or_default(),
        defenses: defenses(
            &defense,
            [
                0.0,
                at(&negation, 4),
                at(&negation, 5),
                at(&negation, 6),
                at(&negation, 7),
            ],
        ),
        physical_negation: ByPhysicalType {
            standard: at(&negation, 0),
            slash: at(&negation, 1),
            strike: at(&negation, 2),
            pierce: at(&negation, 3),
        },
    })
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
}
