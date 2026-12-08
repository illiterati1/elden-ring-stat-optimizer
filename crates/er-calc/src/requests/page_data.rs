//! The lists the page shows and saves by key (src/engine/pageData.ts): weapon summaries, buffs,
//! ammunition, Ash of War choices, enemy areas, with the keys, labels and descriptions the TS
//! worked out from the JSON files

use std::collections::HashSet;
use std::num::NonZeroU8;

use indexmap::IndexMap;
use serde::Serialize;

use super::ammo::{get_ammo_key, get_ammo_label};
use super::ashes::{get_ash_choices, Choice};
use super::buff_descriptions::describe_buff;
use super::buffs::{get_buff_key, has_stack_tiers, is_weapon_only_buff};
use super::data::{enemies_json, AmmoGroup, Buff, EnemiesFile, GameData};
use super::enemies::{describe_critical_effects, get_enemy_category, get_enemy_key, training_dummy};
use super::get_catalysts;
use crate::attributes::ByAttribute;
use crate::weapon::Tenths;

/// What the page reads of a weapon (TS `Weapon`'s fields of these names)
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeaponSummary<'a> {
    pub name: &'a str,
    pub weapon_name: &'a str,
    pub affinity_id: i8,
    pub weapon_type: u8,
    pub max_upgrade_level: u8,
    pub requirements: &'a ByAttribute<NonZeroU8>,
    pub weight: Tenths,
    pub dlc: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub paired: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sorcery_tool: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub incantation_tool: Option<bool>,
}

/// A buff as buffs.json has it, with its key (getBuffKey), whether only some weapons' own skills or
/// passives give it (isWeaponOnlyBuff), whether it stacks with successive attacks (hasStackTiers)
/// and its description (describeBuff)
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuffItem<'a> {
    #[serde(flatten)]
    pub buff: &'a Buff,
    pub key: String,
    pub weapon_only: bool,
    pub has_stack_tiers: bool,
    pub description: String,
}

/// An ammunition group as ammo.json has it, with its key (getAmmoKey) and label (getAmmoLabel)
#[derive(Serialize)]
pub struct AmmoItem<'a> {
    #[serde(flatten)]
    pub group: &'a AmmoGroup,
    pub key: String,
    pub label: String,
}

/// An enemy area as enemies.json has it, its enemies with their extras
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnemyAreaItem {
    pub name: String,
    pub region: String,
    pub defense: Vec<f64>,
    pub ng_plus_defense: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dlc: Option<bool>,
    pub enemies: Vec<EnemyItem>,
}

/// An enemy as enemies.json has it, with its key (getEnemyKey), the group it's listed in
/// (getEnemyCategory) and what its critical effects do (describeCriticalEffects), if it has any
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnemyItem {
    #[serde(flatten)]
    pub enemy: enemies_json::Enemy,
    pub key: String,
    pub category: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub critical_effects_text: Option<String>,
}

/// A weapon's own skill (ashes.json's `weapons[name]`'s `skill` and `canChange`)
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeaponSkill<'a> {
    pub skill: &'a str,
    /// Whether it can take an Ash of War in place of its skill
    pub can_change: bool,
}

/// The page's lists (see the fields)
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageData<'a> {
    /// Every weapon, in the game data's order
    pub weapons: Vec<WeaponSummary<'a>>,
    pub buffs: Vec<BuffItem<'a>>,
    pub ammo: Vec<AmmoItem<'a>>,
    /// The Ash of War picker's choices (getAshChoices)
    pub ash_choices: Vec<Choice>,
    /// Each weapon's skill and whether it can take an Ash of War instead, by weapon name (ashes.json's
    /// `weapons[name]`)
    pub weapon_skills: IndexMap<&'a str, WeaponSkill<'a>>,
    /// With `debug`, the Training Dummy area last
    pub enemy_areas: Vec<EnemyAreaItem>,
    /// Weapon names in movesets.json's order (the game's)
    pub weapon_order: Vec<&'a str>,
    /// Weapon names (each once, in the game data's order) that can be a powerstance off hand
    /// weapon: not paired, with a one handed "Powerstance L1"
    pub powerstance_weapons: Vec<&'a str>,
    /// The catalysts' names (getCatalysts: one of each weapon that casts spells)
    pub catalysts: Vec<&'a str>,
}

/// An enemies file's areas as enemies.json has them, with each enemy's extras
fn enemy_area_items(file: &EnemiesFile) -> Vec<EnemyAreaItem> {
    let json = enemies_json::EnemiesFile::from(file.clone());
    json.areas
        .into_iter()
        .zip(&file.areas)
        .map(|(area, stored)| EnemyAreaItem {
            name: area.name,
            region: area.region,
            defense: area.defense,
            ng_plus_defense: area.ng_plus_defense,
            dlc: area.dlc,
            enemies: area
                .enemies
                .into_iter()
                .zip(&stored.enemies)
                .map(|(enemy, stored)| EnemyItem {
                    enemy,
                    key: get_enemy_key(file, stored),
                    category: get_enemy_category(stored),
                    critical_effects_text: file.critical_effects(stored).map(describe_critical_effects),
                })
                .collect(),
        })
        .collect()
}

/// The page's lists from the game data; with `debug`, the Training Dummy area too
pub fn page_data(data: &GameData, debug: bool) -> PageData<'_> {
    let weapons = data
        .weapons
        .iter()
        .map(|weapon| WeaponSummary {
            name: &weapon.name,
            weapon_name: &weapon.weapon_name,
            affinity_id: weapon.affinity_id,
            weapon_type: weapon.weapon_type,
            max_upgrade_level: weapon.max_upgrade_level,
            requirements: &weapon.requirements,
            weight: weapon.weight,
            dlc: weapon.dlc,
            paired: weapon.paired,
            sorcery_tool: weapon.sorcery_tool,
            incantation_tool: weapon.incantation_tool,
        })
        .collect();
    let buffs = data
        .buffs
        .iter()
        .map(|buff| BuffItem {
            buff,
            key: get_buff_key(buff),
            weapon_only: is_weapon_only_buff(buff),
            has_stack_tiers: has_stack_tiers(buff),
            description: describe_buff(buff),
        })
        .collect();
    let ammo = data
        .ammo
        .iter()
        .map(|group| AmmoItem {
            group,
            key: get_ammo_key(group),
            label: get_ammo_label(group),
        })
        .collect();
    let mut enemy_areas = enemy_area_items(&data.enemies);
    if debug {
        enemy_areas.extend(enemy_area_items(&training_dummy()));
    }
    let mut seen = HashSet::new();
    let powerstance_weapons = data
        .weapons
        .iter()
        .filter(|weapon| weapon.paired != Some(true))
        .filter(|weapon| {
            data.movesets.weapons.get(&*weapon.weapon_name).is_some_and(|moveset| {
                data.movesets
                    .find_attack(&moveset.one_handed_attacks, "Powerstance L1")
                    .is_some()
            })
        })
        .map(|weapon| &*weapon.weapon_name)
        .filter(|name| seen.insert(*name))
        .collect();
    PageData {
        weapons,
        buffs,
        ammo,
        ash_choices: get_ash_choices(data),
        weapon_skills: data
            .ashes
            .weapons
            .iter()
            .map(|(name, weapon)| {
                (
                    name.as_str(),
                    WeaponSkill {
                        skill: &weapon.skill,
                        can_change: weapon.can_change,
                    },
                )
            })
            .collect(),
        enemy_areas,
        weapon_order: data.movesets.weapons.keys().map(String::as_str).collect(),
        powerstance_weapons,
        catalysts: get_catalysts(&data.weapons)
            .into_iter()
            .map(|weapon| weapon.name.as_str())
            .collect(),
    }
}
