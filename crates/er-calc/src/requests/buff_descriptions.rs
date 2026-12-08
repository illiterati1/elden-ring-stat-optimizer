//! ← src/app/useBuffs.ts `describeBuff`: a short description of what a buff does, e.g. "×1.15
//! damage (skills)", shown in the buff list. Numbers are written as JS writes them.

use super::buffs::is_weapon_only_buff;
use super::data::{Buff, BuffDataEffect};
use crate::attributes::Attribute;
use crate::js::{js_max, js_number_string, js_round};
use crate::optimizer::build::attack::TypeArray;
use crate::optimizer::defense::PhysicalType;

/// Attack categories as buff descriptions name them (TS `categoryLabels`; see the TS for where
/// each comes from)
fn category_label(category: f64) -> Option<&'static str> {
    if category.fract() != 0.0 {
        return None;
    }
    Some(match category as i64 {
        100 => "charged attacks",
        101 => "mounted attacks",
        102 => "jump attacks",
        103 => "guard counters",
        104 => "chain finishers",
        105 => "arrows and bolts",
        106 => "roars",
        107 => "breath attacks",
        108 => "pots",
        109 => "perfumes",
        110 => "charged spells",
        111 => "charged skills",
        112 => "skills",
        113 => "Radahn's Spears",
        118 => "Golden Arrows",
        119 => "thrown items",
        120 => "two handed attacks",
        121 => "rolling, crouching, and backstep attacks",
        122 => "running attacks",
        123 => "magma attacks",
        124 => "storm attacks",
        127 => "stomps and kicks",
        28 => "Aspects of the Crucible: Wings and Devonia's Vortex",
        39 => "Causality's Wrath",
        115 => "bubble skills",
        116 => "Shriek of Milos",
        129 => "dancing attacks",
        130 => "fire knight skills",
        132 => "dynastic skills",
        133 => "dragon cult skills",
        134 => "Redmane skills",
        135 => "Igon's Harpoons",
        1000 => "stance skill attacks",
        _ => return None,
    })
}

const DAMAGE_TYPE_NAMES: [&str; 5] = ["physical", "magic", "fire", "lightning", "holy"];

/// `damageTypeNames[i]` (undefined past holy)
fn damage_type_name(damage_type: usize) -> &'static str {
    DAMAGE_TYPE_NAMES.get(damage_type).copied().unwrap_or("undefined")
}

/// `statusTypeNames[type]`
fn status_type_name(status_type: usize) -> &'static str {
    match status_type {
        5 => "poison",
        6 => "scarlet rot",
        7 => "blood loss",
        8 => "frost",
        9 => "sleep",
        10 => "madness",
        11 => "death blight",
        _ => "undefined",
    }
}

/// `statNames[stat]`, e.g. "STR"
fn stat_name(attribute: Attribute) -> &'static str {
    match attribute {
        Attribute::Str => "STR",
        Attribute::Dex => "DEX",
        Attribute::Int => "INT",
        Attribute::Fai => "FAI",
        Attribute::Arc => "ARC",
    }
}

fn physical_type_name(physical_type: PhysicalType) -> &'static str {
    match physical_type {
        PhysicalType::Standard => "standard",
        PhysicalType::Slash => "slash",
        PhysicalType::Strike => "strike",
        PhysicalType::Pierce => "pierce",
    }
}

/// A JSON array value as JS writes it in a template: null for a hole
fn js_value(value: Option<f64>) -> String {
    value.map_or_else(|| "null".to_string(), js_number_string)
}

/// A number's truthiness (0 and NaN are false)
fn truthy(value: Option<f64>) -> Option<f64> {
    value.filter(|&v| v != 0.0 && !v.is_nan())
}

/// An effect's damage multipliers after defenses, both kinds together, if it has any (TS
/// `damageRatesOf`)
fn damage_rates_of(effect: &BuffDataEffect) -> TypeArray {
    let effect = &effect.effect;
    match (&effect.attack_rates, &effect.damage_rates) {
        (None, damage_rates) => damage_rates.clone(),
        (attack_rates, None) => attack_rates.clone(),
        (Some(attack_rates), Some(damage_rates)) => Some(
            attack_rates
                .iter()
                .enumerate()
                .map(|(damage_type, rate)| {
                    // (JS: null is 0, a missing value NaN)
                    let other = damage_rates
                        .get(damage_type)
                        .map_or(f64::NAN, |rate| rate.unwrap_or(0.0));
                    Some(rate.unwrap_or(0.0) * other)
                })
                .collect(),
        ),
    }
}

/// TS `describeRates`: "×1.1 damage" when every type has the same rate, else each changed type's
fn describe_rates(rates: &[Option<f64>], what: &str) -> Vec<String> {
    let changed: Vec<(Option<f64>, usize)> = rates
        .iter()
        .enumerate()
        .filter(|(_, &rate)| rate != Some(1.0))
        .map(|(damage_type, &rate)| (rate, damage_type))
        .collect();
    if changed.len() == rates.len() && changed.iter().all(|(rate, _)| *rate == changed[0].0) {
        return vec![format!("×{} {what}", js_value(changed[0].0))];
    }
    changed
        .iter()
        .map(|(rate, damage_type)| format!("×{} {} {what}", js_value(*rate), damage_type_name(*damage_type)))
        .collect()
}

/// `+N STR scaling` for each scaling bonus
fn scaling_bonuses(effect: &BuffDataEffect) -> Vec<String> {
    effect
        .effect
        .scaling_bonus
        .iter()
        .flat_map(|bonus| bonus.entries())
        .map(|(attribute, bonus)| {
            format!(
                "+{} {} scaling",
                js_number_string(js_round(bonus * 100.0)),
                stat_name(Attribute::ALL[attribute])
            )
        })
        .collect()
}

fn describe_effect(data: &BuffDataEffect) -> String {
    let effect = &data.effect;
    let mut parts: Vec<String> = Vec::new();
    if let Some(stats) = &data.stats {
        for (attribute, points) in stats.entries() {
            parts.push(format!(
                "+{} {}",
                js_number_string(*points),
                stat_name(Attribute::ALL[attribute])
            ));
        }
    }
    if let Some(rates) = &effect.attack_power_rates {
        parts.extend(describe_rates(rates, "attack"));
    }
    if let Some(tier_rates) = &data.tier_rates {
        let rates: Vec<String> = tier_rates.iter().map(|&rate| js_number_string(rate)).collect();
        parts.push(format!("×{} damage by successive attack tier", rates.join("/")));
    } else if let Some(rates) = damage_rates_of(data) {
        parts.extend(describe_rates(&rates, "damage"));
    }
    for (damage_type, value) in effect.flat.iter().flatten().enumerate() {
        if let Some(value) = truthy(*value) {
            let scaling = effect.spell_scaling.map_or(String::new(), |attribute| {
                format!(" × the catalyst's {} spell scaling %", stat_name(attribute))
            });
            parts.push(format!(
                "+{} {} on the weapon{scaling}",
                js_number_string(value),
                damage_type_name(damage_type)
            ));
        }
    }
    for (status_type, buildup) in effect.status.iter().flat_map(|status| status.entries()) {
        parts.push(format!(
            "+{} {} buildup",
            js_number_string(*buildup),
            status_type_name(status_type)
        ));
    }
    for (status_type, buildup) in effect.hit_status.iter().flat_map(|status| status.entries()) {
        parts.push(format!(
            "+{} {} buildup per hit (unscaled)",
            js_number_string(*buildup),
            status_type_name(status_type)
        ));
    }
    // (the TS goes by the JSON's key order; EnemyTypeRates keeps only this order, which buffs.json
    // has, so a file in another order would describe its rates differently: test/page-data.test.ts
    // compares every buff's description)
    if let Some(rates) = &effect.enemy_type_rates {
        for (rate, name) in [
            (rates.star, "star creatures"),
            (rates.death, "those who live in death"),
            (rates.ancient_dragon, "ancient dragons"),
            (rates.dragon, "dragons"),
        ] {
            if let Some(rate) = rate {
                parts.push(format!("×{} damage against {name}", js_number_string(rate)));
            }
        }
    }
    if let Some(hp_damage) = &effect.hp_damage {
        parts.push(format!(
            "{} per hit: {} ticks of {}% max HP{}",
            hp_damage.label,
            js_number_string(hp_damage.ticks),
            js_number_string(hp_damage.rate * 100.0),
            truthy(hp_damage.flat).map_or(String::new(), |flat| format!(" + {}", js_number_string(flat)))
        ));
    }
    if let Some(rate) = truthy(effect.stance_rate) {
        parts.push(format!("×{} stance damage", js_number_string(rate)));
    }
    parts.extend(scaling_bonuses(data));

    let mut conditions: Vec<String> = Vec::new();
    if let Some(categories) = &effect.categories {
        let has = |category: f64| categories.contains(&category);
        for &category in categories {
            // Charged skills are skills, so "skills" covers both; Radahn's Spears and Golden Arrows
            // are arrows to a player, so "arrows and bolts" covers them
            if (category == 111.0 && has(112.0)) || ((category == 113.0 || category == 118.0) && has(105.0)) {
                continue;
            }
            conditions.push(category_label(category).unwrap_or("some attacks").to_string());
        }
    }
    if effect.critical == Some(true) {
        conditions.push("critical hits".to_string());
    }
    if effect.first_attack_only == Some(true) {
        conditions.push("first attack".to_string());
    }
    if let Some(types) = &effect.physical_types {
        let names: Vec<&str> = types.iter().map(|&t| physical_type_name(t)).collect();
        conditions.push(format!("{} damage", names.join(", ")));
    }
    if data.counter == Some(true) {
        conditions.push("counterattacks".to_string());
    }
    if let Some(hp) = &data.hp {
        if hp.min == Some(100.0) {
            conditions.push("at full HP".to_string());
        } else {
            let range: Vec<String> = [
                hp.min.map(|min| format!("at {}%+ HP", js_number_string(min))),
                hp.max.map(|max| format!("below {}% HP", js_number_string(max))),
            ]
            .into_iter()
            .flatten()
            .collect();
            conditions.push(range.join(" and "));
        }
    }
    let mut text = parts.join(", ");
    if !conditions.is_empty() {
        text.push_str(&format!(" ({})", conditions.join(", ")));
    }
    text
}

/// A short description of what a buff does, e.g. "×1.15 damage (skills)" (TS `describeBuff`)
pub fn describe_buff(buff: &Buff) -> String {
    let effects: &[BuffDataEffect] = if is_weapon_only_buff(buff) {
        buff.weapons
            .as_ref()
            .and_then(|weapons| weapons.values().next())
            .map_or(&[], Vec::as_slice)
    } else {
        &buff.effects
    };
    // A buff with a damage rate for each HP range (Shriek of Sorrow), from the lowest HP's to the
    // highest's, with the damage types it's for and any scaling bonus
    if effects.len() > 1
        && effects
            .iter()
            .all(|effect| effect.hp.is_some() && damage_rates_of(effect).is_some())
    {
        let rates: Vec<f64> = effects
            .iter()
            .map(|effect| js_max(damage_rates_of(effect).unwrap().iter().map(|rate| rate.unwrap_or(0.0))))
            .collect();
        let first = &effects[0];
        let first_rates = damage_rates_of(first).unwrap();
        let types: Vec<&str> = first_rates
            .iter()
            .enumerate()
            .filter(|(_, &rate)| rate != Some(1.0))
            .map(|(damage_type, _)| damage_type_name(damage_type))
            .collect();
        let damage = if types.len() == first_rates.len() {
            "damage".to_string()
        } else {
            format!("{} damage", types.join(", "))
        };
        let mut parts = vec![format!(
            "{}-{}x {damage} depending on HP",
            js_number_string(rates[0]),
            js_number_string(rates[rates.len() - 1])
        )];
        parts.extend(scaling_bonuses(first));
        return parts.join(", ");
    }
    effects.iter().map(describe_effect).collect::<Vec<_>>().join("; ")
}
