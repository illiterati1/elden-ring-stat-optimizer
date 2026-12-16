//! ← src/app/weaponRequests.ts: the optimizer's requests for one weapon's rows (one per attack,
//! skill, skill version, upgrade level and grip), and the table's for every weapon picked.
//!
//! Requests name their weapons (`BuildRequest<WeaponRef>`); while they're built, each is kept with
//! its weapon and the TS's per-request flags ([`WorkingRequest`]).

use std::collections::HashMap;
use std::num::NonZeroU8;
use std::sync::Arc;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::ammo::{get_ammo_key, weapon_type_ammo_class, with_ammo};
use super::ashes::{
    get_ash_attack, get_ash_attacks, get_skill_upkeep, is_buffed_r2_skill, is_weapon_attack_skill, with_follow_up,
    AshAttack, SkillVariant as AshSkillVariant, ASH_ATTACK, FIXED_SKILLS_CHOICE,
};
use super::buffs::{get_buff_effects, is_buffable, is_weapon_only_buff};
use super::data::{Buff, BuffDataEffect, BuffKind, BuffType, GameData};
use super::movesets::{can_two_hand, get_attack_data, get_stance_base, with_offhand_rows, ChainLimit, TOO_SLOW_REASON};
use super::{Grip, LevelLimitMode, LimitSettings};
use crate::attack_power::ALL_DAMAGE_TYPES;
use crate::attributes::{Attribute, Attributes, ByAttribute};
use crate::calculator::CalcError;
use crate::js::js_max;
use crate::optimizer::build::attack::{AttackData, CriticalEffects};
use crate::optimizer::build::buffs::{BuffEffect, Hand};
use crate::optimizer::build::weapons::{get_weapon_upgrade_level, upgrade_level_on_scale};
use crate::optimizer::build::{BuildRequest, Offhand, Row, SkillVariant, WeaponRef};
use crate::optimizer::defense::{ByPhysicalType, Defenses};
use crate::optimizer::limits::Limits;
use crate::optimizer::starting_classes::{get_character_level, Stats};
use crate::optimizer::Objective;
use crate::weapon::{get_level_scaling, weapon_type, EnemyType, Weapon};

/// The least equip weight there can be with the Blue Dancer Charm on: the charm's own (TS
/// `minEquipWeight`)
pub const MIN_EQUIP_WEIGHT: f64 = 0.9;

/// The affinity id of weapons that can't be infused (TS `uniqueAffinityId`)
pub const UNIQUE_AFFINITY_ID: i8 = -1;

/// Between a row's weapon and its attack in its name (non-breaking; RowName lets it wrap)
pub const LABEL_SEPARATOR: &str = "\u{a0}·\u{a0}";

/// A row's attack, skill, upgrade level and grip (TS `RowChoice`)
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RowChoice {
    pub attack: String,
    pub ash_of_war: String,
    pub upgrade_level: u8,
    /// The grip picked
    pub two_handing: bool,
}

/// Identifies a row: its weapon (and fixed skill version) with its attack, upgrade level and grip
/// (TS `getPinKey`, JSON like `JSON.stringify`)
pub fn get_pin_key(weapon_name: &str, skill_variant: Option<&str>, choice: &RowChoice) -> String {
    serde_json::to_string(&(
        weapon_name,
        skill_variant.unwrap_or(""),
        &choice.attack,
        if choice.attack == ASH_ATTACK {
            choice.ash_of_war.as_str()
        } else {
            ""
        },
        choice.upgrade_level,
        choice.two_handing,
    ))
    .expect("pin key")
}

/// A request worked out with these stats instead of optimized (TS `withAssumedStats`)
pub fn with_assumed_stats<W: Clone>(request: &BuildRequest<W>, stats: &Stats) -> BuildRequest<W> {
    BuildRequest {
        start_level: get_character_level(stats),
        attributes: get_attributes(stats),
        fixed_attributes: Some(true),
        ..request.clone()
    }
}

/// The damage stats of the stats (TS `getAttributes`)
pub fn get_attributes(stats: &Stats) -> Attributes {
    Attributes {
        str: stats.str,
        dex: stats.dex,
        int: stats.int,
        fai: stats.fai,
        arc: stats.arc,
    }
}

/// Skills that apply an enemy debuff, which is picked separately (in the enemy debuffs), by name
fn skill_debuff(skill: &str) -> Option<&'static str> {
    match skill {
        "Shriek of Milos" => Some("Shriek of Milos"),
        _ => None,
    }
}

/// A row's grip, in its name when it has a row with the other grip
fn grip_label(two_handing: bool) -> &'static str {
    if two_handing {
        "2H"
    } else {
        "1H"
    }
}

/// An attack's label with its grip before it, e.g. "2H R1" (kept together) (TS `withGrip`)
pub fn with_grip(label: &str, two_handing: bool) -> String {
    with_grip_text(grip_label(two_handing), label)
}

/// A label with a grip's text before it, kept together
fn with_grip_text(grip: &str, label: &str) -> String {
    [grip, label]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\u{a0}")
}

/// Whether a row's name has its grip, with both grips picked
#[derive(Clone, Copy)]
enum GripMark {
    /// Its attack isn't made with the other grip
    None,
    /// It has a row with the other grip, so it's labeled with its own
    Labeled,
    /// It's the same with either grip: one row, labeled with both if other rows have theirs
    Either,
}

/// The grip label of a row that's the same with either grip, when both are picked
const BOTH_GRIPS_LABEL: &str = "1H/2H";

/// A request with its grip in its row's name, before its attack (TS `withGripLabel`; the shown
/// reason flag goes with it)
fn with_grip_label(working: WorkingRequest) -> WorkingRequest {
    let grip = grip_label(working.request.two_handing);
    with_label_before_attack(working, grip)
}

/// A request with a grip label in its row's name, before its attack
fn with_label_before_attack(mut working: WorkingRequest, grip: &str) -> WorkingRequest {
    if let Some(row) = &mut working.request.row {
        let mut parts = row.name.split(LABEL_SEPARATOR);
        let name = parts.next().unwrap_or_default();
        let label = parts.collect::<Vec<_>>().join(LABEL_SEPARATOR);
        row.name = [name, &with_grip_text(grip, &label)].join(LABEL_SEPARATOR);
    }
    working
}

const ALWAYS_TWO_HANDED_TYPES: [u8; 4] = [
    weapon_type::LIGHT_BOW,
    weapon_type::BOW,
    weapon_type::GREATBOW,
    weapon_type::BALLISTA,
];

/// @returns true if any of a weapon's damage types scales with Strength
fn scales_with_strength(weapon: &Weapon) -> bool {
    ALL_DAMAGE_TYPES.iter().any(|&damage_type| {
        weapon.attack_element_correct.0 .0[damage_type]
            .as_ref()
            .and_then(|correct| correct.get(Attribute::Str))
            .is_some_and(|correct| correct.applies())
    }) && (0..=weapon.max_upgrade_level).any(|level| {
        get_level_scaling(weapon, level, Attribute::Str).is_some_and(|scaling| scaling != 0.0 && !scaling.is_nan())
    })
}

/// The attack subcategory of two handed attacks, which some buffs only apply to
const TWO_HANDED_CATEGORY: f64 = 120.0;

/// The attack as `JSON.stringify` with sameWithEitherGrip's replacer gives it: without
/// noTwoHandBonus, and without the two handed category unless a buff counts it
fn grip_attack_key(attack: Option<&AttackData>, category_counts: bool) -> Value {
    fn strip(value: &mut Value, category_counts: bool) {
        match value {
            Value::Object(map) => {
                map.remove("noTwoHandBonus");
                if !category_counts {
                    if let Some(Value::Array(categories)) = map.get_mut("categories") {
                        categories.retain(|category| category.as_f64() != Some(TWO_HANDED_CATEGORY));
                        if categories.is_empty() {
                            map.remove("categories");
                        }
                    }
                }
                map.values_mut().for_each(|child| strip(child, category_counts));
            }
            Value::Array(items) => items.iter_mut().for_each(|item| strip(item, category_counts)),
            _ => {}
        }
    }
    let mut value = serde_json::to_value(attack).expect("attack JSON");
    strip(&mut value, category_counts);
    value
}

/// @returns true if a row works out the same two handed as one handed: it can't be two handed, or
/// it has the same attack (besides being marked a two handed attack, unless a buff only applies to
/// those, or its hits not getting the bonus) and two handing's Strength bonus makes no difference
/// (TS `sameWithEitherGrip`)
pub fn same_with_either_grip(
    one_handed: &BuildRequest<WeaponRef>,
    two_handed: &BuildRequest<WeaponRef>,
    weapon: &Weapon,
) -> bool {
    if !two_handed.two_handing {
        return true;
    }
    if one_handed.unavailable_reason != two_handed.unavailable_reason {
        return false;
    }
    if weapon.paired != Some(true) && !ALWAYS_TWO_HANDED_TYPES.contains(&weapon.weapon_type) {
        let requirement = weapon.requirements.requirement(Attribute::Str);
        let requirement_met = two_handed.attributes.str + two_handed.bonus_attributes.str >= requirement;
        let uses_bonus = match &two_handed.attack {
            Some(attack) => attack.steps.iter().any(|step| {
                step.iter().any(|hit| {
                    hit.no_two_hand_bonus != Some(true)
                        && (scales_with_strength(weapon)
                            || hit.attack_element_correct.as_ref().is_some_and(|corrects| {
                                corrects.entries().any(|(_, correct)| {
                                    correct.get(Attribute::Str).is_some_and(|correct| correct.applies())
                                })
                            }))
                })
            }),
            None => scales_with_strength(weapon),
        };
        if !requirement_met || uses_bonus {
            return false;
        }
    }
    let category_counts = two_handed.buffs.iter().flatten().any(|effect| {
        effect
            .categories
            .as_ref()
            .is_some_and(|categories| categories.contains(&TWO_HANDED_CATEGORY))
    });
    grip_attack_key(one_handed.attack.as_ref(), category_counts)
        == grip_attack_key(two_handed.attack.as_ref(), category_counts)
}

/// A weapon's name with its upgrade level, on its own scale (e.g. +10 for a somber weapon), kept
/// together so the level doesn't wrap onto a line alone (TS `withUpgradeLevel`)
pub fn with_upgrade_level(weapon: Option<&Weapon>, name: &str, regular_upgrade_level: u8) -> String {
    with_upgrade_level_on_scale(
        weapon.map(|weapon| weapon.max_upgrade_level),
        name,
        regular_upgrade_level,
    )
}

/// with_upgrade_level for a weapon with this maximum upgrade level (None for no weapon)
pub fn with_upgrade_level_on_scale(max_upgrade_level: Option<u8>, name: &str, regular_upgrade_level: u8) -> String {
    let level = match max_upgrade_level {
        Some(max) => upgrade_level_on_scale(max, regular_upgrade_level),
        None => regular_upgrade_level,
    };
    format!("{name}\u{a0}+{level}")
}

/// Weapons that also powerstance with another weapon type, in the left hand only or either hand
/// (exceptions in the game; see the TS): (weapon name, the other weapon type, left hand only)
const POWERSTANCE_EXCEPTIONS: [(&str, u8, bool); 3] = [
    ("Wakizashi", weapon_type::KATANA, true),
    ("Main-gauche", weapon_type::THRUSTING_SWORD, true),
    ("Pickaxe", weapon_type::GREATAXE, false),
];

/// @returns true if a weapon in the right hand powerstances with one in the left: the same weapon
/// type, unless it's paired, or one of the exceptions (TS `powerstancesWith`)
pub fn powerstances_with(main: &Weapon, offhand: &Weapon) -> bool {
    if main.paired == Some(true) {
        return false;
    }
    main.weapon_type == offhand.weapon_type
        || POWERSTANCE_EXCEPTIONS
            .iter()
            .any(|&(weapon, weapon_type, left_hand_only)| {
                (*offhand.weapon_name == *weapon && main.weapon_type == weapon_type)
                    || (!left_hand_only && *main.weapon_name == *weapon && offhand.weapon_type == weapon_type)
            })
}

/// @returns the damage multipliers a ranged weapon's ammunition gets from the off-hand weapon's
/// passive (TS `getAmmoOffhandEffects`)
pub fn get_ammo_offhand_effects(weapon: &Weapon, offhand_name: Option<&str>) -> Vec<BuffEffect> {
    let multipliers = offhand_name
        .filter(|name| !name.is_empty())
        .and_then(|name| weapon.ammo_offhand_multipliers.as_ref()?.get(name));
    match multipliers {
        Some(multipliers) => vec![BuffEffect {
            damage_rates: Some(
                ALL_DAMAGE_TYPES
                    .iter()
                    .map(|&damage_type| Some(multipliers.0[damage_type].unwrap_or(1.0)))
                    .collect(),
            ),
            ..BuffEffect::default()
        }],
        None => Vec::new(),
    }
}

/// Buffs for particular weapons (their own skills'), together: the first one's, with every one's
/// effects by weapon name (TS `uniqueSkills`)
#[derive(Clone, Debug)]
pub struct UniqueSkills<'a> {
    pub buff: &'a Buff,
    pub weapons: IndexMap<String, Vec<BuffDataEffect>>,
}

/// The picked buffs, split by what they apply to (TS `getBuffSelection`)
#[derive(Clone, Debug)]
pub struct BuffSelection<'a> {
    pub buff_effects: Vec<BuffEffect>,
    pub offhand_buff: Option<&'a Buff>,
    pub weapon_buff: Option<&'a Buff>,
    pub weapon_buff_effects: Vec<BuffEffect>,
    pub unique_skills: Option<UniqueSkills<'a>>,
    pub one_handed_buffs: Vec<&'a Buff>,
}

/// The picked buffs, split by what they apply to: all weapons, the weapon buff for other weapons,
/// weapons' own skills', and the off hand weapon's passive (TS `getBuffSelection`)
pub fn get_buff_selection<'a>(selected_buffs: &[&'a Buff], stack_tier: u8, health: f64) -> BuffSelection<'a> {
    let weapon_buffs: Vec<&Buff> = selected_buffs
        .iter()
        .copied()
        .filter(|buff| buff.weapons.is_some())
        .collect();
    let unique_skills = weapon_buffs.first().map(|&first| {
        let mut weapons: IndexMap<String, Vec<BuffDataEffect>> = IndexMap::new();
        for buff in &weapon_buffs {
            for (name, effects) in buff.weapons.iter().flatten() {
                weapons.entry(name.clone()).or_default().extend(effects.iter().cloned());
            }
        }
        UniqueSkills { buff: first, weapons }
    });
    let is_weapon_type = |buff: &Buff| buff.buff_type == Some(BuffType::Weapon);
    let weapon_buff = selected_buffs
        .iter()
        .copied()
        .find(|buff| is_weapon_type(buff) && !is_weapon_only_buff(buff));
    let others: Vec<&Buff> = selected_buffs
        .iter()
        .copied()
        .filter(|buff| !is_weapon_type(buff) && buff.kind != BuffKind::Offhand)
        .collect();
    BuffSelection {
        buff_effects: get_buff_effects(&others, stack_tier, health),
        offhand_buff: selected_buffs
            .iter()
            .copied()
            .find(|buff| buff.kind == BuffKind::Offhand),
        weapon_buff,
        weapon_buff_effects: weapon_buff
            .map(|buff| get_buff_effects(&[buff], stack_tier, health))
            .unwrap_or_default(),
        unique_skills,
        one_handed_buffs: selected_buffs
            .iter()
            .copied()
            .filter(|buff| buff.one_handed == Some(true))
            .collect(),
    }
}

/// The optimizer's limits from the limit settings (TS getWeaponRequestBuilder's `enabledLimits`)
pub fn get_enabled_limits(limits: &LimitSettings, start_level: f64, plan_level: f64, fast_mode: bool) -> Limits {
    let max_levels = &limits.max_levels;
    let level_limit = if max_levels.enabled {
        max_levels.values.get(max_levels.mode)
    } else {
        None
    };
    let min_gain = &limits.min_gain;
    let enabled = |setting: &super::filters::Toggled<f64>| (setting.enabled && !fast_mode).then_some(setting.value);
    Limits {
        // Additional levels count from the current or planned level, whichever is higher, but the
        // optimizer counts from the plan
        max_levels: level_limit
            .filter(|_| max_levels.mode != LevelLimitMode::Runes)
            .map(|level_limit| {
                let to = if max_levels.mode == LevelLimitMode::Absolute {
                    level_limit
                } else {
                    js_max([start_level, plan_level]) + level_limit
                };
                js_max([0.0, to - plan_level])
            }),
        // Fast mode only calculates where the level limit stops, so these don't apply
        min_gain_per_level: (min_gain.enabled && !min_gain.relative && !fast_mode).then_some(min_gain.value),
        min_relative_gain_per_level: (min_gain.enabled && min_gain.relative && !fast_mode).then_some(min_gain.value),
        rune_budget: level_limit.filter(|_| max_levels.mode == LevelLimitMode::Runes),
        target_value: enabled(&limits.target_value),
        target_potential: enabled(&limits.target_potential),
        min_potential_per_remaining_level: enabled(&limits.min_potential_per_remaining_level),
    }
}

/// A request being built, with its weapon (`weapon` names it) and whether it's shown with its
/// unavailable reason (the TS's `shownReasonRequests`), which isn't output
#[derive(Clone, Debug)]
pub struct WorkingRequest {
    pub request: BuildRequest<WeaponRef>,
    pub weapon: Arc<Weapon>,
    /// Made during request building (a ranged weapon with ammunition), so not one of the game
    /// data's weapons
    pub derived: bool,
    /// For an attack a weapon has but that can't be used here (e.g. too slow to roll in time, or a
    /// skill that does no damage), shown in its row with the reason rather than left out
    pub shown_reason: bool,
    /// With both grips picked, the one row of an attack that's the same either way, labeled with
    /// both grips if other rows have theirs
    pub either_grip: bool,
}

/// A weapon to build requests for: one of the game data's, or one made during request building
#[derive(Clone, Debug)]
pub struct WeaponInput {
    pub weapon: Arc<Weapon>,
    pub derived: bool,
}

/// The settings and game data a weapon's requests are built from (TS `WeaponRequestContext`)
pub struct WeaponRequestContext<'a> {
    pub data: &'a GameData,
    pub chain_weight: f64,
    pub sum_chains: bool,
    pub physical_negation: ByPhysicalType,
    pub critical_effects: CriticalEffects,
    pub stance_damage_rate: f64,
    pub hp_burn_damage_rate: f64,
    pub enemy_types: Vec<EnemyType>,
    pub offhand_upgrade_level: u8,
    pub catalyst_upgrade_level: u8,
    pub equip_weight: f64,
    pub stack_tier: u8,
    pub health: f64,
    pub objective: Objective,
    /// The optimizer's limits (get_enabled_limits)
    pub limits: Limits,
    pub fast_mode: bool,
    /// Rows show the no-respec path's end (BuildRequest.no_respec)
    pub no_respec: bool,
    pub meet_requirements: bool,
    /// Chains cut short, if set
    pub limit: Option<ChainLimit>,
    /// The enemy's HP, for damage that's a percentage of it, if known
    pub counted_enemy_hp: Option<f64>,
    pub scadutree_blessing_rate: f64,
    /// The powerstance off hand weapon, if picked
    pub offhand_weapon_data: Option<Arc<Weapon>>,
    pub offhand_buff_effects: Vec<BuffEffect>,
    /// Each row's name says which attack or skill it is
    pub show_row_labels: bool,
    /// Each skill choice's label (lookups only)
    pub ash_labels: HashMap<String, String>,
    pub bonus_attributes: Attributes,
    pub class_attributes: Attributes,
    pub selected_buffs: Vec<&'a Buff>,
    pub catalyst: Option<Arc<Weapon>>,
    pub casting_requirements: Option<ByAttribute<NonZeroU8>>,
    /// False for spell scaling, which doesn't use an attack
    pub attack_active: bool,
    pub enemy_defenses: Defenses,
    pub plan_level: f64,
    pub plan_attributes: Attributes,
    /// The current character level
    pub start_level: f64,
    pub buff_selection: BuffSelection<'a>,
    /// Weapons' passives, by weapon name (lookups only)
    pub passives: HashMap<&'a str, &'a Buff>,
}

const CATALYST_TYPES: [u8; 2] = [weapon_type::GLINTSTONE_STAFF, weapon_type::SACRED_SEAL];

impl WeaponRequestContext<'_> {
    /// The requests for one weapon with an attack (each version of a fixed skill that has several
    /// is its own), with the other settings (the function getWeaponRequestBuilder returns)
    pub fn build(
        &self,
        input: &WeaponInput,
        unavailable_reason: Option<&str>,
        choice: &RowChoice,
    ) -> Result<Vec<WorkingRequest>, CalcError> {
        let data = self.data;
        let weapon = &*input.weapon;
        let selection = &self.buff_selection;
        let attack = choice.attack.as_str();
        let ash_of_war = choice.ash_of_war.as_str();
        // Two handing doesn't apply to weapons that can't be two handed
        let weapon_two_handing = choice.two_handing
            && !selection
                .one_handed_buffs
                .iter()
                .any(|buff| buff.skill_of.as_deref() != Some(weapon.weapon_name.as_ref()))
            && can_two_hand(data, weapon, Some(attack));
        let unique_skill_effects = selection
            .unique_skills
            .as_ref()
            .and_then(|unique| unique.weapons.get(&*weapon.weapon_name));
        let weapon_buff = selection.weapon_buff;
        let weapon_buff_is_skill = weapon_buff.is_some_and(|buff| buff.kind == BuffKind::Skill);
        let weapon_buff_applies = match weapon_buff {
            Some(buff) if weapon_buff_is_skill => {
                let ash_info = data.ashes.ashes.iter().find(|ash| ash.name == buff.name);
                data.ashes
                    .weapons
                    .get(&*weapon.weapon_name)
                    .is_some_and(|info| info.can_change)
                    && ash_info.is_some_and(|ash| {
                        ash.mounts.contains(&weapon.weapon_type) && ash.affinities.contains(&weapon.affinity_id)
                    })
            }
            Some(_) => is_buffable(data, weapon),
            None => false,
        };
        let has_reason = unavailable_reason.is_some_and(|reason| !reason.is_empty());
        // The weapon's own motion values for the chosen attack, or its skill: each version of a
        // fixed skill that has several is its own result
        let skill_attacks: Vec<(Option<AshAttack>, Option<AshSkillVariant>)> = if !self.attack_active {
            vec![(None, None)]
        } else if attack == ASH_ATTACK && !has_reason {
            get_ash_attacks(
                data,
                weapon,
                ash_of_war,
                weapon_two_handing,
                self.chain_weight,
                self.sum_chains,
                self.limit.as_ref(),
            )?
            .into_iter()
            .map(|variant| (Some(variant.ash), variant.variant))
            .collect()
        } else if attack == ASH_ATTACK {
            let ash = get_ash_attack(
                data,
                weapon,
                ash_of_war,
                weapon_two_handing,
                self.chain_weight,
                self.sum_chains,
                self.limit.as_ref(),
                None,
            )?;
            vec![(Some(ash), None)]
        } else {
            vec![(None, None)]
        };
        // With a skill's buff picked that changes the weapon's R2s while it lasts, its R2s are the
        // skill's chains, which have the buff
        let fixed_skill = data
            .ashes
            .weapons
            .get(&*weapon.weapon_name)
            .map(|info| info.skill.as_str())
            .filter(|skill| !skill.is_empty());
        let r2_skill: Option<&str> = match (unique_skill_effects, fixed_skill, weapon_buff) {
            (Some(_), Some(fixed_skill), _) => Some(fixed_skill),
            (_, _, Some(buff)) if weapon_buff_is_skill && weapon_buff_applies && is_buffed_r2_skill(&buff.name) => {
                Some(&buff.name)
            }
            _ => None,
        };
        // A powerstance attack with an off hand weapon it powerstances with
        let offhand = self
            .offhand_weapon_data
            .as_ref()
            .filter(|_| attack.starts_with("Powerstance"));
        let offhand_mismatch = offhand.is_some_and(|offhand| !powerstances_with(weapon, offhand));
        let uses_offhand = offhand.filter(|_| !offhand_mismatch);
        // (or for a skill that changes the weapon's own attacks, that attack with the skill's hits
        // added, the left hand's only if it's the same weapon)
        let skill_chain = match r2_skill {
            Some(r2_skill) if self.attack_active && attack != ASH_ATTACK && attack != "Standard Shot" => {
                Some(get_ash_attack(
                    data,
                    weapon,
                    &with_follow_up(r2_skill, &format!("{attack} chain")),
                    weapon_two_handing,
                    self.chain_weight,
                    self.sum_chains,
                    self.limit.as_ref(),
                    uses_offhand.map(|offhand| offhand.weapon_name.as_ref()),
                )?)
            }
            _ => None,
        };
        let r2_is_weapon_attack_skill = r2_skill.is_some_and(is_weapon_attack_skill);
        let unique_skill_chain = match &skill_chain {
            Some(AshAttack::Attack { attack, .. }) if attack.chain == Some(true) || r2_is_weapon_attack_skill => {
                Some(attack)
            }
            _ => None,
        };
        // A weapon's own skill's buff that has to be cast again when it runs out, picked: all its
        // attacks spend some time casting it
        let upkeep = match (unique_skill_effects, fixed_skill) {
            (Some(_), Some(fixed_skill)) => get_skill_upkeep(data, &weapon.weapon_name, fixed_skill),
            _ => None,
        };
        // (its buffed chain too slow for the time to dodge, the weapon's own unbuffed ones aren't
        // used)
        let skill_chain_too_slow = matches!(
            &skill_chain,
            Some(AshAttack::Unavailable { unavailable_reason, .. }) if unavailable_reason == TOO_SLOW_REASON
        );

        let mut requests = Vec::with_capacity(skill_attacks.len());
        for (ash, variant) in skill_attacks {
            let ash_attack = match &ash {
                Some(AshAttack::Attack { skill, attack }) => Some((skill.as_str(), attack)),
                _ => None,
            };
            // Whether the chosen attack is the skill's chain (TS `chosenAttackData ===
            // uniqueSkillChain`)
            let mut from_skill_chain = false;
            let chosen: Option<AttackData> = if !self.attack_active {
                None
            } else if let Some((_, attack)) = ash_attack {
                Some(attack.clone())
            } else if attack == ASH_ATTACK {
                None
            } else if let Some(chain) = unique_skill_chain {
                from_skill_chain = true;
                Some(chain.clone())
            } else if skill_chain_too_slow {
                None
            } else {
                get_attack_data(
                    data,
                    weapon,
                    attack,
                    weapon_two_handing,
                    self.chain_weight,
                    self.sum_chains,
                    self.limit.as_ref(),
                )
            };
            // A skill's enemy debuff is picked separately, so it's noted when it isn't
            let debuff_name = chosen
                .as_ref()
                .and_then(|chosen| chosen.fixed_skill.as_deref())
                .and_then(skill_debuff);
            // (not the attacks it changes, which already cast it each time)
            let mut attack_data = chosen;
            if let (Some(data), Some(upkeep)) = (&mut attack_data, upkeep) {
                if data.upkeep.is_none() && !(from_skill_chain && r2_is_weapon_attack_skill) {
                    data.upkeep = Some(upkeep.clone());
                }
            }
            if let (Some(data), Some(debuff_name)) = (&mut attack_data, debuff_name) {
                let picked = self
                    .selected_buffs
                    .iter()
                    .any(|buff| buff.kind == BuffKind::Debuff && buff.name == debuff_name);
                if !picked {
                    let note = format!(
                        "Doesn't count the {debuff_name} enemy debuff the skill applies: pick it in the enemy debuffs"
                    );
                    data.note = Some(match data.note.as_deref() {
                        Some(previous) if !previous.is_empty() => format!("{previous}. {note}"),
                        _ => note,
                    });
                }
            }
            // The skill the attack is, if any: the chosen skill, or the one whose R2s these are
            let attack_skill: Option<&str> = match ash_attack {
                Some((skill, _)) => Some(skill),
                None if attack_data.is_some() && from_skill_chain => r2_skill,
                None => None,
            };
            let own_weapon_buff_attack = attack_data
                .as_ref()
                .is_some_and(|data| data.own_weapon_buff == Some(true));
            // Weapon buffs on the main weapon only apply to its own hits then
            let main_hand = |effects: Vec<BuffEffect>| -> Vec<BuffEffect> {
                if uses_offhand.is_some() {
                    effects
                        .into_iter()
                        .map(|effect| BuffEffect {
                            hand: Some(Hand::Main),
                            ..effect
                        })
                        .collect()
                } else {
                    effects
                }
            };
            // A weapon's own skill's buff, or a chosen skill that puts its own weapon buff on the
            // weapon, replaces the chosen weapon buff
            let own_weapon_buff = unique_skill_effects.is_some() || own_weapon_buff_attack;
            // A short weapon buff spell is cast again whenever it runs out
            let buff_upkeep = if weapon_buff_applies && !own_weapon_buff {
                weapon_buff.and_then(|buff| buff.upkeep.clone())
            } else {
                None
            };
            if let (Some(data), Some(buff_upkeep)) = (&mut attack_data, buff_upkeep) {
                data.buff_upkeep = Some(buff_upkeep);
            }
            // Named with its attack: the attack, or the skill's name
            let label: Option<String> = if !self.show_row_labels {
                None
            } else if attack != ASH_ATTACK {
                Some(attack.to_owned())
            } else {
                Some(
                    variant
                        .as_ref()
                        .map(|variant| variant.label.clone())
                        .or_else(|| attack_data.as_ref().and_then(|data| data.fixed_skill.clone()))
                        .or_else(|| self.ash_labels.get(ash_of_war).cloned())
                        .unwrap_or_else(|| "Skill".to_owned()),
                )
            };
            let name = with_upgrade_level(Some(weapon), &weapon.name, choice.upgrade_level);
            let reason: Option<String> = unavailable_reason
                .map(str::to_owned)
                .or_else(|| {
                    offhand
                        .filter(|_| offhand_mismatch)
                        .map(|offhand| format!("Doesn't powerstance with {}", offhand.name))
                })
                .or_else(|| match &ash {
                    Some(AshAttack::Unavailable { unavailable_reason, .. }) => Some(unavailable_reason.clone()),
                    _ => None,
                })
                .or_else(|| {
                    if !self.attack_active || attack_data.is_some() {
                        None
                    } else if attack == "R1" && CATALYST_TYPES.contains(&weapon.weapon_type) {
                        Some("A catalyst's R1 casts spells: its melee strikes are its R2".to_owned())
                    } else if attack == "Mounted R1/L1" && CATALYST_TYPES.contains(&weapon.weapon_type) {
                        Some(
                            "A catalyst's mounted R1 casts spells: its mounted melee strikes are its mounted R2"
                                .to_owned(),
                        )
                    } else if matches!(self.limit, Some(ChainLimit::Seconds(_)))
                        && attack != ASH_ATTACK
                        && get_attack_data(
                            data,
                            weapon,
                            attack,
                            weapon_two_handing,
                            self.chain_weight,
                            self.sum_chains,
                            None,
                        )
                        .is_some()
                    {
                        Some(TOO_SLOW_REASON.to_owned())
                    } else {
                        Some(format!("No {attack} for this weapon"))
                    }
                });
            // The left hand weapon's hits use its own attack rows
            let attack_data = match (uses_offhand, attack_data) {
                (Some(offhand), Some(attack_data)) => Some(with_offhand_rows(
                    attack_data,
                    data,
                    &weapon.weapon_name,
                    &offhand.weapon_name,
                )),
                (_, attack_data) => attack_data,
            };
            // A weapon with a unique skill that can also be buffed only gets the skill's buff
            let mut buffs = self.buff_selection.buff_effects.clone();
            let mut passives: Vec<&Buff> = Vec::new();
            for buff in [
                self.passives.get(weapon.weapon_name.as_ref()).copied(),
                selection.offhand_buff,
            ]
            .into_iter()
            .flatten()
            {
                if !passives.iter().any(|other| std::ptr::eq(*other, buff)) {
                    passives.push(buff);
                }
            }
            buffs.extend(get_buff_effects(&passives, self.stack_tier, self.health));
            // A passive for the ammunition counts from each hand, unlike other passives
            buffs.extend(get_ammo_offhand_effects(
                weapon,
                selection.offhand_buff.map(|buff| buff.name.as_str()),
            ));
            if weapon_buff_applies && !own_weapon_buff {
                buffs.extend(main_hand(selection.weapon_buff_effects.clone()));
            }
            // A skill attack that carries its own buff already has it
            if let (Some(effects), Some(unique)) = (unique_skill_effects, &selection.unique_skills) {
                if !own_weapon_buff_attack {
                    let buff = Buff {
                        effects: effects.clone(),
                        ..unique.buff.clone()
                    };
                    buffs.extend(main_hand(get_buff_effects(&[&buff], self.stack_tier, self.health)));
                }
            }
            if uses_offhand.is_some() {
                buffs.extend(self.offhand_buff_effects.iter().cloned());
            }
            let buff_note =
                (own_weapon_buff && weapon_buff_applies && attack_skill != weapon_buff.map(|buff| buff.name.as_str()))
                    .then(|| "Only its skill's weapon buff applies, since it replaces other weapon buffs".to_owned());
            // A weapon buff spell needs its catalyst's and its own requirements to cast
            let casting = weapon_buff_applies && !own_weapon_buff && self.casting_requirements.is_some();
            let shown_reason = offhand_mismatch
                || matches!(&ash, Some(AshAttack::Unavailable { shown: Some(true), .. }))
                || reason.as_deref() == Some(TOO_SLOW_REASON);
            let short = variant.as_ref().map(|variant| variant.short.as_str());
            let request = BuildRequest {
                weapon: WeaponRef(weapon.name.clone()),
                regular_upgrade_level: choice.upgrade_level,
                two_handing: weapon_two_handing,
                start_level: self.plan_level,
                current_level: Some(self.start_level),
                attributes: self.plan_attributes.clone(),
                class_attributes: Some(self.class_attributes.clone()),
                bonus_attributes: self.bonus_attributes.clone(),
                objective: self.objective,
                defenses: Some(self.enemy_defenses.clone()),
                motion_value: None,
                limits: self.limits.clone(),
                meet_requirements: Some(self.meet_requirements),
                attack: attack_data,
                physical_negation: Some(self.physical_negation),
                enemy_hp: self.counted_enemy_hp,
                critical_effects: Some(self.critical_effects.clone()),
                stance_damage_rate: Some(self.stance_damage_rate),
                hp_burn_damage_rate: Some(self.hp_burn_damage_rate),
                enemy_types: Some(self.enemy_types.clone()),
                scadutree_blessing_rate: Some(self.scadutree_blessing_rate),
                offhand: uses_offhand.map(|offhand| Offhand {
                    weapon: WeaponRef(offhand.name.clone()),
                    regular_upgrade_level: self.offhand_upgrade_level,
                    stance_base: get_stance_base(data, offhand),
                }),
                buffs: Some(buffs),
                fast: Some(self.fast_mode),
                fixed_attributes: None,
                damage_by_type: None,
                dps_curve: None,
                no_respec: self.no_respec.then_some(true),
                unavailable_reason: reason,
                buff_note,
                skill_variant: variant.as_ref().map(|variant| SkillVariant {
                    label: variant.label.clone(),
                    short: variant.short.clone(),
                }),
                row: Some(Row {
                    id: get_pin_key(&weapon.name, short, choice),
                    // (the results table and chart wrap it after the dot; see RowName)
                    name: match label {
                        Some(label) => format!("{name}{LABEL_SEPARATOR}{label}"),
                        None => name,
                    },
                }),
                // Saved settings from before the minimum may be lower
                equip_weight: Some(js_max([self.equip_weight, MIN_EQUIP_WEIGHT])),
                catalyst: if casting {
                    self.catalyst.as_ref().map(|catalyst| WeaponRef(catalyst.name.clone()))
                } else {
                    None
                },
                catalyst_upgrade_level: casting.then_some(self.catalyst_upgrade_level),
                casting_requirements: if casting {
                    self.casting_requirements.clone()
                } else {
                    None
                },
            };
            requests.push(WorkingRequest {
                request,
                weapon: input.weapon.clone(),
                derived: input.derived,
                shown_reason,
                either_grip: false,
            });
        }
        Ok(requests)
    }
}

/// The picked weapons, attacks and skills, for the table's requests (TS `TableRequestInput`)
pub struct TableRequestInput<'a> {
    pub data: &'a GameData,
    /// The weapons picked by name that exist
    pub valid_selected_weapons: &'a [String],
    pub affinity_ids: &'a [i8],
    pub selected_ammo: &'a [String],
    pub only_buffable: bool,
    pub weapon_types: &'a [u8],
    pub grips: &'a [Grip],
    pub attack_active: bool,
    /// The picked attacks that are choices
    pub attacks: &'a [String],
    /// The picked skills that are choices
    pub ashes_of_war: &'a [String],
    /// The picked upgrade levels, each once, lowest first
    pub upgrade_levels: &'a [u8],
}

/// The table's requests (before filters), and whether a weapon was left out because it has none
/// of the chosen attacks or skills (TS `getTableRequests`)
pub struct TableRequests {
    pub unfiltered_requests: Vec<WorkingRequest>,
    pub movesets_missing: bool,
}

/// @returns the table's requests: every picked weapon's rows, and whether a weapon was left out
/// because it has none of the chosen attacks or skills (TS `getTableRequests`)
pub fn get_table_requests(
    input: &TableRequestInput,
    context: &WeaponRequestContext,
) -> Result<TableRequests, CalcError> {
    let data = input.data;
    let weapons = &data.weapons;
    let selected = |name: &str| input.valid_selected_weapons.iter().any(|n| n == name);
    let has_type = |weapon_type: u8| input.weapon_types.contains(&weapon_type);
    let has_affinity = |affinity_id: i8| input.affinity_ids.contains(&affinity_id);

    let weapons_in_selection: Vec<&Arc<Weapon>> = weapons
        .iter()
        .filter(|weapon| {
            // Weapons picked by name are included in each selected affinity, or as themselves if
            // they can't be infused
            if selected(&weapon.weapon_name)
                && (weapon.affinity_id == UNIQUE_AFFINITY_ID || has_affinity(weapon.affinity_id))
            {
                return true;
            }
            // Weapons of a checked type are included if their affinity (including Unique) is
            // selected; weapons that can cast count as staves or seals; ones that can't be infused
            // but take Ashes of War count as Standard too
            let takes_ashes = weapon.affinity_id == UNIQUE_AFFINITY_ID
                && data
                    .ashes
                    .weapons
                    .get(&*weapon.weapon_name)
                    .is_some_and(|info| info.can_change);
            (has_type(weapon.weapon_type)
                || (weapon.sorcery_tool == Some(true) && has_type(weapon_type::GLINTSTONE_STAFF))
                || (weapon.incantation_tool == Some(true) && has_type(weapon_type::SACRED_SEAL)))
                && (has_affinity(weapon.affinity_id) || (takes_ashes && has_affinity(0)))
        })
        .collect();
    let visible_weapons: Vec<&Arc<Weapon>> = if input.only_buffable {
        weapons_in_selection
            .iter()
            .copied()
            .filter(|weapon| is_buffable(data, weapon))
            .collect()
    } else {
        weapons_in_selection.clone()
    };

    // Weapons picked by name that can't be buffed in any selected affinity are listed rather than
    // silently left out
    let mut unbuffable_weapons: Vec<(WeaponInput, Option<String>)> = Vec::new();
    if input.only_buffable {
        for name in input.valid_selected_weapons {
            let versions: Vec<&Arc<Weapon>> = weapons_in_selection
                .iter()
                .copied()
                .filter(|weapon| *weapon.weapon_name == **name)
                .collect();
            if versions.is_empty() || versions.iter().any(|weapon| is_buffable(data, weapon)) {
                continue;
            }
            let unique = versions[0].affinity_id == UNIQUE_AFFINITY_ID;
            unbuffable_weapons.push((
                WeaponInput {
                    weapon: versions[0].clone(),
                    derived: false,
                },
                Some(
                    if unique {
                        "Can't be buffed"
                    } else {
                        "Can't be buffed in these affinities"
                    }
                    .to_owned(),
                ),
            ));
        }
    }

    // Ranged weapons are calculated once for each selected ammunition they can fire, and not at
    // all without any
    let selected_ammo_groups: Vec<_> = data
        .ammo
        .iter()
        .filter(|group| input.selected_ammo.contains(&get_ammo_key(group)))
        .collect();
    let mut weapons_with_ammo: Vec<(WeaponInput, Option<String>)> = Vec::new();
    for &weapon in &visible_weapons {
        let Some(ammo_class) = weapon_type_ammo_class(weapon.weapon_type) else {
            weapons_with_ammo.push((
                WeaponInput {
                    weapon: weapon.clone(),
                    derived: false,
                },
                None,
            ));
            continue;
        };
        let groups: Vec<_> = selected_ammo_groups
            .iter()
            .filter(|group| group.ammo_class == ammo_class)
            .collect();
        if groups.is_empty() {
            weapons_with_ammo.push((
                WeaponInput {
                    weapon: weapon.clone(),
                    derived: false,
                },
                Some("No ammunition selected".to_owned()),
            ));
        }
        for group in groups {
            weapons_with_ammo.push((
                WeaponInput {
                    weapon: Arc::new(with_ammo(weapon, group)),
                    derived: true,
                },
                None,
            ));
        }
    }

    // Infusable weapons picked by name with none of their affinities selected are listed (as their
    // Standard version) rather than silently left out
    let mut no_affinity_weapons: Vec<(WeaponInput, Option<String>)> = Vec::new();
    for name in input.valid_selected_weapons {
        let infusable: Vec<&Arc<Weapon>> = weapons
            .iter()
            .filter(|weapon| *weapon.weapon_name == **name && weapon.affinity_id != UNIQUE_AFFINITY_ID)
            .collect();
        if infusable.is_empty() || infusable.iter().any(|weapon| has_affinity(weapon.affinity_id)) {
            continue;
        }
        let standard = infusable
            .iter()
            .find(|weapon| weapon.affinity_id == 0)
            .unwrap_or(&infusable[0]);
        no_affinity_weapons.push((
            WeaponInput {
                weapon: (*standard).clone(),
                derived: false,
            },
            Some("No affinity selected".to_owned()),
        ));
    }

    // A row for each upgrade level with each attack, and each skill the weapon can use: its own
    // fixed skill, or the Ashes of War picked. Spell scaling doesn't use an attack.
    let get_choices = |weapon: &Weapon| -> Vec<(String, String)> {
        if !input.attack_active {
            let attack = input.attacks.first().map_or("R1", String::as_str);
            return vec![(attack.to_owned(), String::new())];
        }
        let info = data.ashes.weapons.get(&*weapon.weapon_name);
        let skills: Vec<&str> = match info {
            Some(info) if !info.can_change => {
                if input.ashes_of_war.iter().any(|choice| choice == FIXED_SKILLS_CHOICE) {
                    vec![""]
                } else {
                    vec![]
                }
            }
            _ => input
                .ashes_of_war
                .iter()
                .map(String::as_str)
                .filter(|&choice| choice != FIXED_SKILLS_CHOICE)
                .collect(),
        };
        input
            .attacks
            .iter()
            .map(|attack| (attack.clone(), String::new()))
            .chain(
                skills
                    .into_iter()
                    .map(|ash_of_war| (ASH_ATTACK.to_owned(), ash_of_war.to_owned())),
            )
            .collect()
    };
    let grips_include = |grip: Grip| input.grips.contains(&grip);

    let mut movesets_missing = false;
    let mut requests: Vec<WorkingRequest> = Vec::new();
    // (whether any row's name has its grip)
    let mut grips_labeled = false;
    for (weapon_input, unavailable_reason) in weapons_with_ammo
        .iter()
        .chain(&no_affinity_weapons)
        .chain(&unbuffable_weapons)
    {
        let weapon = &*weapon_input.weapon;
        let unavailable_reason = unavailable_reason.as_deref();
        let choices = get_choices(weapon);
        // Somber weapons' levels are coarser, so several picked levels can be the same one
        let mut seen: Vec<(u8, &str, &str, Option<String>, bool)> = Vec::new();
        let mut weapon_requests: Vec<WorkingRequest> = Vec::new();
        for &upgrade_level in input.upgrade_levels {
            for (attack, ash_of_war) in &choices {
                let with_grip = |two_handing: bool| {
                    context.build(
                        weapon_input,
                        unavailable_reason,
                        &RowChoice {
                            attack: attack.clone(),
                            ash_of_war: ash_of_war.clone(),
                            upgrade_level,
                            two_handing,
                        },
                    )
                };
                // (a powerstance attack is made with both weapons one handed, so it's one row with
                // no grip label)
                let powerstance = attack.starts_with("Powerstance");
                let (first, second) = if grips_include(Grip::OneHanded) {
                    (
                        with_grip(false)?,
                        if grips_include(Grip::TwoHanded) && !powerstance {
                            Some(with_grip(true)?)
                        } else {
                            None
                        },
                    )
                } else {
                    (with_grip(true)?, None)
                };
                // With both grips, a row for each, unless it's the same either way, when it's the
                // one handed row, marked to be labeled with both grips if other rows have their
                // grips
                let short = |working: &WorkingRequest| {
                    working
                        .request
                        .skill_variant
                        .as_ref()
                        .map(|variant| variant.short.clone())
                };
                let partner = |working: &WorkingRequest, others: &[WorkingRequest]| {
                    others.iter().position(|candidate| short(candidate) == short(working))
                };
                let grip_requests: Vec<(WorkingRequest, GripMark)> = match second {
                    None => first.into_iter().map(|working| (working, GripMark::None)).collect(),
                    Some(second) => {
                        // (the two handed requests of the pairs that are the same, each pair
                        // compared once)
                        let same: Vec<bool> = second
                            .iter()
                            .map(|working| {
                                partner(working, &first).is_some_and(|other| {
                                    same_with_either_grip(&first[other].request, &working.request, &working.weapon)
                                })
                            })
                            .collect();
                        let mut out = Vec::with_capacity(first.len() + second.len());
                        for working in &first {
                            out.push(match partner(working, &second) {
                                Some(other) if same[other] => {
                                    (WorkingRequest { either_grip: true, ..working.clone() }, GripMark::Either)
                                }
                                Some(_) => (with_grip_label(working.clone()), GripMark::Labeled),
                                None => (working.clone(), GripMark::None),
                            });
                        }
                        for (i, working) in second.iter().enumerate() {
                            if same[i] {
                                continue;
                            }
                            out.push(if partner(working, &first).is_some() {
                                (with_grip_label(working.clone()), GripMark::Labeled)
                            } else {
                                (working.clone(), GripMark::None)
                            });
                        }
                        out
                    }
                };
                let weapon_upgrade_level = get_weapon_upgrade_level(weapon, upgrade_level);
                for (working, mark) in grip_requests {
                    let key = (
                        weapon_upgrade_level,
                        attack.as_str(),
                        ash_of_war.as_str(),
                        short(&working),
                        working.request.two_handing,
                    );
                    if seen.contains(&key) {
                        continue;
                    }
                    seen.push(key);
                    grips_labeled |= matches!(mark, GripMark::Labeled);
                    weapon_requests.push(working);
                }
            }
        }

        // A weapon left out for itself (e.g. no ammunition) is shown with the reason, but only
        // the attacks and skills a weapon has are, unless it has them but they can't be used here
        if unavailable_reason.is_some_and(|reason| !reason.is_empty()) {
            requests.extend(weapon_requests.into_iter().take(1));
            continue;
        }
        let is_available =
            |working: &WorkingRequest| working.request.unavailable_reason.as_deref().is_none_or(str::is_empty);
        if weapon_requests.iter().any(is_available) {
            requests.extend(weapon_requests.into_iter().filter(is_available));
            continue;
        }
        if let Some(shown) = weapon_requests.into_iter().find(|working| working.shown_reason) {
            requests.push(shown);
            continue;
        }
        if !input.attacks.is_empty() || !input.ashes_of_war.is_empty() {
            movesets_missing = true;
        }
    }
    let movesets_missing = movesets_missing && requests.is_empty();
    // Rows the same with either grip say so when other rows say their grips, so they don't read as
    // grip unknown next to them
    if grips_labeled {
        requests = requests
            .into_iter()
            .map(|working| {
                if working.either_grip {
                    with_label_before_attack(working, BOTH_GRIPS_LABEL)
                } else {
                    working
                }
            })
            .collect();
    }
    Ok(TableRequests {
        unfiltered_requests: requests,
        movesets_missing,
    })
}
