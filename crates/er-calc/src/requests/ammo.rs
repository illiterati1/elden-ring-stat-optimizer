//! ← src/app/useAmmo.ts: ranged weapons firing ammunition

use indexmap::IndexMap;

use super::data::{AmmoClass, AmmoGroup};
use crate::weapon::{weapon_type, EnemyTypeRates, Weapon};

/// The ammunition each ranged weapon type uses
pub const WEAPON_TYPE_AMMO_CLASSES: [(u8, AmmoClass); 5] = [
    (weapon_type::LIGHT_BOW, AmmoClass::Arrow),
    (weapon_type::BOW, AmmoClass::Arrow),
    (weapon_type::GREATBOW, AmmoClass::Greatarrow),
    (weapon_type::CROSSBOW, AmmoClass::Bolt),
    (weapon_type::BALLISTA, AmmoClass::BallistaBolt),
];

/// @returns the class of ammunition a weapon type fires, if it's a ranged weapon
pub fn weapon_type_ammo_class(weapon_type: u8) -> Option<AmmoClass> {
    WEAPON_TYPE_AMMO_CLASSES
        .iter()
        .find(|(t, _)| *t == weapon_type)
        .map(|(_, class)| *class)
}

/// @returns a class's label, e.g. "Ballista Bolts"
pub fn get_ammo_class_label(class: AmmoClass) -> &'static str {
    match class {
        AmmoClass::Arrow => "Arrows",
        AmmoClass::Greatarrow => "Greatarrows",
        AmmoClass::Bolt => "Bolts",
        AmmoClass::BallistaBolt => "Ballista Bolts",
    }
}

pub fn get_ammo_key(group: &AmmoGroup) -> String {
    format!("{}:{}", group.ammo_class.as_str(), group.names.join("/"))
}

/// @returns the names of the ammunition in a group, with any words they all end with written once,
/// e.g. "Piquebone / Rainbow Stone / Shattershard Arrow"
pub fn get_ammo_label(group: &AmmoGroup) -> String {
    let names = &group.names;
    let words: Vec<Vec<&str>> = names.iter().map(|name| name.split(' ').collect()).collect();
    let mut common = 0;
    // (the TS loops forever without names)
    while !words.is_empty()
        && words.iter().all(|w| w.len() > common + 1)
        && words
            .iter()
            .all(|w| w[w.len() - 1 - common] == words[0][words[0].len() - 1 - common])
    {
        common += 1;
    }
    if names.len() < 2 || common == 0 {
        return names.join(" / ");
    }
    let suffix = words[0][words[0].len() - common..].join(" ");
    let prefixes: Vec<String> = words
        .iter()
        .map(|w| w[..w.len() - common].join(" "))
        .collect();
    format!("{} {suffix}", prefixes.join(" / "))
}

/// Weapons whose bonus for some ammunition counts again from the other hand, as logged in game
const BONUSES_FROM_EITHER_HAND: [&str; 1] = ["Lion Greatbow"];

/// A ranged weapon firing the given ammunition. The ammunition's base attack and status buildup are
/// added to the weapon's at every upgrade level, and scaled by the weapon like its own, as is any
/// extra status buildup the weapon gives it. A damage bonus for the weapon multiplies damage after
/// enemy defenses, as tested in game. As the TS's object spread: the weapon's own fields win over
/// the ammunition fields set before `...weapon`; the name, enemy type rates and attack additions
/// come after it.
pub fn with_ammo(weapon: &Weapon, group: &AmmoGroup) -> Weapon {
    let bonus = group
        .weapon_bonuses
        .as_ref()
        .and_then(|bonuses| bonuses.get(&*weapon.weapon_name));
    let offhand_multipliers: IndexMap<String, _> = group
        .weapon_bonuses
        .iter()
        .flatten()
        .filter_map(|(name, bonus)| {
            let multipliers = bonus.damage_multipliers.as_ref()?;
            BONUSES_FROM_EITHER_HAND
                .contains(&name.as_str())
                .then(|| (name.clone(), multipliers.clone()))
        })
        .collect();
    let mut out = weapon.clone();
    if !offhand_multipliers.is_empty() && out.ammo_offhand_multipliers.is_none() {
        out.ammo_offhand_multipliers = Some(offhand_multipliers);
    }
    if out.damage_multipliers.is_none() {
        out.damage_multipliers = bonus.and_then(|bonus| bonus.damage_multipliers.clone());
    }
    if out.ammo_stance.is_none() {
        out.ammo_stance = group.stance;
    }
    if out.ammo_names.is_none() {
        out.ammo_names = Some(group.names.clone());
    }
    if out.ammo_stamina.is_none() {
        out.ammo_stamina = group.stamina;
    }
    if out.ammo_shots.is_none() {
        out.ammo_shots = bonus.and_then(|bonus| bonus.shots.clone());
    }
    if out.ammo_physical_type.is_none() {
        out.ammo_physical_type = group.physical_type;
    }
    out.name = format!("{} ({})", weapon.name, get_ammo_label(group));
    // The ammunition's own multipliers against enemy types stack with the weapon's
    if let Some(rates) = &group.enemy_type_rates {
        let rate = |own: Option<f64>, weapons: Option<f64>| {
            Some(own.unwrap_or(1.0) * weapons.unwrap_or(1.0))
        };
        let weapon_rates = weapon.enemy_type_rates.as_deref();
        let weapon_rate = |get: fn(&EnemyTypeRates) -> Option<f64>| weapon_rates.and_then(get);
        out.enemy_type_rates = Some(Box::new(EnemyTypeRates {
            star: rate(rates.star, weapon_rate(|r| r.star)),
            death: rate(rates.death, weapon_rate(|r| r.death)),
            ancient_dragon: rate(rates.ancient_dragon, weapon_rate(|r| r.ancient_dragon)),
            dragon: rate(rates.dragon, weapon_rate(|r| r.dragon)),
        }));
    }
    let mut additions = weapon.attack_additions.clone().unwrap_or_default();
    additions.push(group.attack.clone());
    additions.push(group.status.clone());
    if let Some(status) = bonus.and_then(|bonus| bonus.status.clone()) {
        additions.push(status);
    }
    out.attack_additions = Some(additions);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::attack_power::ByType;

    fn group(names: &[&str]) -> AmmoGroup {
        AmmoGroup {
            ammo_class: AmmoClass::Arrow,
            names: names.iter().map(|name| name.to_string()).collect(),
            attack: ByType::default(),
            status: ByType::default(),
            stance: None,
            stamina: None,
            physical_type: None,
            enemy_type_rates: None,
            weapon_bonuses: None,
        }
    }

    #[test]
    fn labels_write_common_endings_once() {
        let label = |names: &[&str]| get_ammo_label(&group(names));
        assert_eq!(label(&["Fire Arrow"]), "Fire Arrow");
        assert_eq!(
            label(&["Piquebone Arrow", "Rainbow Stone Arrow"]),
            "Piquebone / Rainbow Stone Arrow"
        );
        assert_eq!(
            label(&["Fire Arrow", "Bone Bolt"]),
            "Fire Arrow / Bone Bolt"
        );
        assert_eq!(get_ammo_key(&group(&["A", "B"])), "arrow:A/B");
    }
}
