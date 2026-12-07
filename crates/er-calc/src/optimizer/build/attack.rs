//! ← src/optimizer/build.ts: a chosen attack's data, and what's worked out from it besides damage
//! (timing, HP damage over time, stance, stamina, status buildup)

use std::collections::HashMap;

use indexmap::IndexMap;

use serde::{Deserialize, Serialize};

use super::{at, is, js_max2, js_min2};
use crate::attack_power::{ByType, ALL_DAMAGE_TYPES, ALL_STATUS_TYPES, PHYSICAL};
use crate::attributes::ByAttribute;
use crate::js::{self, fround, js_number_string, js_round};
use crate::optimizer::defense::PhysicalType;
use crate::weapon::Correct;

/// A value by attack power type as an array (TS `readonly number[]`), which can have holes
pub type TypeArray = Option<Vec<Option<f64>>>;

/// Status buildup by status type
pub type StatusBuildup = ByType<f64>;

/// One hit of an attack (TS `AttackDataHit`)
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttackDataHit {
    pub motion_value: f64,
    #[serde(
        default,
        deserialize_with = "js::opt_numbers",
        skip_serializing_if = "Option::is_none"
    )]
    pub motion_values: TypeArray,
    #[serde(
        default,
        deserialize_with = "js::opt_numbers",
        skip_serializing_if = "Option::is_none"
    )]
    pub flat_attack: TypeArray,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_two_hand_bonus: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_element_correct: Option<ByType<ByAttribute<Correct>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_element_influence: Option<ByType<ByAttribute<f64>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixed_flat_attack: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tick_interval: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tick_duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tick_delay: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub not_counted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub critical: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flat_stance: Option<f64>,
    #[serde(
        default,
        deserialize_with = "js::opt_numbers",
        skip_serializing_if = "Option::is_none"
    )]
    pub buff_attack: TypeArray,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buff_motion_value: Option<f64>,
    #[serde(
        default,
        deserialize_with = "js::opt_numbers",
        skip_serializing_if = "Option::is_none"
    )]
    pub damage_rates: TypeArray,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub categories: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<StatusBuildup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scaled_status: Option<StatusBuildup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp_damage: Option<HpDamage>,
    pub status_motion_value: f64,
    pub stance_motion_value: f64,
    pub physical_type: PhysicalType,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left_hand: Option<bool>,
    /// For a left hand hit, its behavior judge ID (requests::movesets::with_offhand_rows)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub judge: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stance_base: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_attack_power: Option<ByType<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_step: Option<bool>,
}

impl AttackDataHit {
    /// A hit with no motion values and nothing else set
    pub fn blank(physical_type: PhysicalType) -> AttackDataHit {
        AttackDataHit {
            motion_value: 0.0,
            motion_values: None,
            flat_attack: None,
            kind: None,
            no_two_hand_bonus: None,
            attack_element_correct: None,
            attack_element_influence: None,
            fixed_flat_attack: None,
            tick_interval: None,
            tick_duration: None,
            tick_delay: None,
            not_counted: None,
            critical: None,
            flat_stance: None,
            buff_attack: None,
            buff_motion_value: None,
            damage_rates: None,
            categories: None,
            status: None,
            scaled_status: None,
            hp_damage: None,
            status_motion_value: 0.0,
            stance_motion_value: 0.0,
            physical_type,
            left_hand: None,
            judge: None,
            stance_base: None,
            status_attack_power: None,
            first_step: None,
        }
    }

    pub fn left_hand(&self) -> bool {
        is(self.left_hand)
    }

    /// The hit's stance damage before the enemy's multiplier, one tick of it
    fn stance(&self, attack: &AttackData) -> f64 {
        (self.stance_base.unwrap_or(attack.stance_base) * self.stance_motion_value) / 100.0
            + self.flat_stance.unwrap_or(0.0)
    }
}

/// Damage over time of a percentage of the enemy's max HP (TS `HpDamage`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HpDamage {
    pub label: String,
    pub rate: f64,
    pub ticks: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flat: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub interval: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub burn: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub restarts: Option<bool>,
}

/// The stamina of a movement an attack starts with (TS `MoveStamina`)
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct MoveStamina {
    pub action: String,
    pub stamina: f64,
}

/// The earliest attack a step can be cancelled into, and when
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct EarliestAttack {
    pub attack: String,
    pub time: f64,
}

/// A step's timing, in seconds from its press (TS `StepTimes`)
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StepTimes {
    pub lead: f64,
    pub hits: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub opening: Option<f64>,
    #[serde(rename = "loop", skip_serializing_if = "Option::is_none")]
    pub is_loop: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hit_times: Option<Vec<Option<f64>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approximate: Option<Vec<bool>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub earliest: Option<EarliestAttack>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub right_hand_attack: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quick_l2: Option<f64>,
    #[serde(rename = "L2", skip_serializing_if = "Option::is_none")]
    pub l2: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub roll: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub early_rolls: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub early_roll_stays_open: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub block: Option<f64>,
    #[serde(rename = "move", skip_serializing_if = "Option::is_none")]
    pub move_: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub jump: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cycle: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recast: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cut_short: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hold_wait: Option<f64>,
}

/// A buff an attack casts again when it runs out (TS `SkillUpkeep`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillUpkeep {
    pub cast: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fast_cast: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cast_dex: Option<(f64, f64)>,
    pub duration: f64,
    /// True for a quick skill, used again after an attack at its quick L2 cancel (StepTimes quickL2)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quick_l2: Option<bool>,
}

/// A chosen attack (TS `AttackData`)
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttackData {
    pub steps: Vec<Vec<AttackDataHit>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub needs_requirements: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub critical: Option<String>,
    pub weights: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step_labels: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scaling_bonus: Option<ByAttribute<f64>>,
    #[serde(
        default,
        deserialize_with = "js::opt_numbers",
        skip_serializing_if = "Option::is_none"
    )]
    pub skill_buff: TypeArray,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub own_weapon_buff: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub noted_hit: Option<AttackDataHit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixed_skill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub chain: Option<bool>,
    pub stance_base: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stamina: Option<Vec<Option<f64>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub left_stamina: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hit_stamina: Option<Vec<Option<Vec<f64>>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub move_stamina: Option<MoveStamina>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cycle_times: Option<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step_times: Option<Vec<StepTimes>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repeat_from: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upkeep: Option<SkillUpkeep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buff_upkeep: Option<SkillUpkeep>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stance_upkeep: Option<SkillUpkeep>,
}

impl AttackData {
    /// An attack with these steps, weights and base stance damage, and nothing else set
    pub fn new(steps: Vec<Vec<AttackDataHit>>, weights: Vec<f64>, stance_base: f64) -> AttackData {
        AttackData {
            steps,
            needs_requirements: None,
            critical: None,
            weights,
            step_labels: None,
            scaling_bonus: None,
            skill_buff: None,
            own_weapon_buff: None,
            note: None,
            noted_hit: None,
            fixed_skill: None,
            chain: None,
            stance_base,
            stamina: None,
            left_stamina: None,
            hit_stamina: None,
            move_stamina: None,
            cycle_times: None,
            step_times: None,
            repeat_from: None,
            upkeep: None,
            buff_upkeep: None,
            stance_upkeep: None,
        }
    }

    /// `attack.weights[i]` (NaN past the end, as `undefined` gives in JS arithmetic)
    pub fn weight(&self, step: usize) -> f64 {
        self.weights.get(step).copied().unwrap_or(f64::NAN)
    }

    pub fn needs_requirements(&self) -> bool {
        is(self.needs_requirements)
    }

    fn times(&self, step: usize) -> Option<&StepTimes> {
        self.step_times.as_ref()?.get(step)
    }

    /// Every hit, in order (TS `attack.steps.flat()`)
    pub fn hits(&self) -> impl Iterator<Item = &AttackDataHit> {
        self.steps.iter().flatten()
    }
}

/// What an enemy's own animation does to it when a critical hit plays it (TS `CriticalEffect`)
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CriticalEffect {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub damage_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp_at: Option<f64>,
}

/// Enemies' critical effects by critical attack, and "Grab" for skills that grab
/// (in the TS object's key order, so requests serialize as the TS writes them)
pub type CriticalEffects = IndexMap<String, Option<CriticalEffect>>;

/// One hit of an attack with the final stats (TS `AttackResultHit`)
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttackResultHit {
    pub damage: f64,
    pub stance: f64,
    pub status: StatusBuildup,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub physical_type: Option<PhysicalType>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tick: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub not_counted: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tick_interval: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tick_duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tick_count: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp_damage: Option<HitHpDamage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stamina: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub move_stamina: Option<MoveStamina>,
}

/// Damage of a percentage of the enemy's max HP, and what it's from
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct HitHpDamage {
    pub label: String,
    pub damage: f64,
}

/// @returns the attack with its first step with hits marked (AttackDataHit firstStep)
pub fn with_first_step_marked(mut attack: AttackData) -> AttackData {
    if let Some(first) = attack.steps.iter_mut().find(|step| !step.is_empty()) {
        for hit in first {
            hit.first_step = Some(true);
        }
    }
    attack
}

/// @returns the attack with the enemy's critical effects: damage multipliers on its critical hits
/// in their windows, and a hit taking the max HP percentage, at its time
pub fn apply_critical_effects(attack: AttackData, effects: Option<&CriticalEffects>) -> AttackData {
    let Some(effects) = effects else {
        return attack;
    };
    let effect_for = |key: &str| effects.get(key).and_then(Option::as_ref);
    let mut step_times: Option<Vec<StepTimes>> = None;
    let mut steps = Vec::with_capacity(attack.steps.len());
    for (step_index, step) in attack.steps.iter().enumerate() {
        let times = attack.times(step_index);
        let hit_times = get_step_hit_times(step, times);
        let mut hits: Vec<AttackDataHit> = step
            .iter()
            .enumerate()
            .map(|(hit_index, hit)| {
                let key = match &attack.critical {
                    Some(critical) => critical.as_str(),
                    None if is(hit.critical) => "Grab",
                    None => "",
                };
                let Some(effect) = effect_for(key) else {
                    return hit.clone();
                };
                let Some(damage_rate) = effect.damage_rate.filter(|&rate| truthy(rate)) else {
                    return hit.clone();
                };
                let time = hit_times.as_ref().and_then(|t| t[hit_index]);
                let frame = match (time, times) {
                    (Some(time), Some(times)) => Some((time - times.lead) * 60.0),
                    _ => None,
                };
                let in_window = attack.critical.as_deref().is_none_or(str::is_empty)
                    || match frame {
                        None => effect.from.is_none() && effect.to.is_none(),
                        Some(frame) => {
                            frame >= effect.from.unwrap_or(0.0)
                                && frame <= effect.to.unwrap_or(f64::INFINITY)
                        }
                    };
                if !in_window {
                    return hit.clone();
                }
                AttackDataHit {
                    damage_rates: Some(
                        ALL_DAMAGE_TYPES
                            .iter()
                            .map(|&t| Some(at(&hit.damage_rates, t).unwrap_or(1.0) * damage_rate))
                            .collect(),
                    ),
                    ..hit.clone()
                }
            })
            .collect();
        let effect = attack
            .critical
            .as_deref()
            .filter(|critical| !critical.is_empty())
            .and_then(effect_for);
        let hp_rate = effect.and_then(|e| e.hp_rate).filter(|&rate| truthy(rate));
        let (Some(effect), Some(hp_rate)) = (effect, hp_rate) else {
            steps.push(hits);
            continue;
        };
        if step.is_empty() {
            steps.push(hits);
            continue;
        }
        let critical = attack.critical.as_deref().unwrap_or_default();
        let hp_hit = AttackDataHit {
            hp_damage: Some(HpDamage {
                label: format!(
                    "{critical} ({}% of max HP)",
                    js_number_string(js_round(hp_rate * 1000.0) / 10.0)
                ),
                rate: hp_rate,
                ticks: 1.0,
                flat: None,
                interval: None,
                burn: None,
                restarts: None,
            }),
            ..AttackDataHit::blank(step[0].physical_type)
        };
        // At its time among the step's hits, if they're timed
        let at_time = match (times, effect.hp_at) {
            (Some(times), Some(hp_at)) => Some(times.lead + hp_at / 60.0),
            _ => None,
        };
        let index = match (at_time, &hit_times) {
            (Some(at_time), Some(hit_times)) => hit_times
                .iter()
                .filter(|time| time.is_some_and(|time| time <= at_time))
                .count(),
            _ => hits.len(),
        };
        if let Some(times) = times {
            let list = step_times.get_or_insert_with(|| attack.step_times.clone().unwrap());
            let mut shifted = times.clone();
            shifted.hits.insert(index, at_time.unwrap_or(f64::NAN));
            if let Some(hit_times) = &mut shifted.hit_times {
                hit_times.insert(index, at_time);
            }
            if let Some(approximate) = &mut shifted.approximate {
                approximate.insert(index, false);
            }
            list[step_index] = shifted;
        }
        hits.insert(index, hp_hit);
        steps.push(hits);
    }
    AttackData {
        steps,
        step_times: step_times.or(attack.step_times.clone()),
        ..attack
    }
}

/// JS truthiness of a number
pub fn truthy(value: f64) -> bool {
    value != 0.0 && !value.is_nan()
}

/// @returns a tick of a percentage of max HP damage plus its flat damage, unrounded
fn get_tick_damage(hp_damage: &HpDamage, enemy_hp: f64, hp_burn_damage_rate: f64) -> f64 {
    (hp_damage.rate * enemy_hp + hp_damage.flat.unwrap_or(0.0))
        * if is(hp_damage.burn) {
            hp_burn_damage_rate
        } else {
            1.0
        }
}

/// @returns the total damage of a percentage of max HP damage over time, each tick rounded down
fn get_hp_damage(hp_damage: &HpDamage, ticks: f64, enemy_hp: f64, hp_burn_damage_rate: f64) -> f64 {
    ticks * get_tick_damage(hp_damage, enemy_hp, hp_burn_damage_rate).floor()
}

/// What tells hits applying the same HP damage effect apart (TS getHpDamageKey's string)
#[derive(Clone, PartialEq, Eq, Hash)]
struct HpDamageKey(String, [u64; 4], Option<u64>, bool);

/// The bits of a number as a key, with -0 as 0 (their strings are the same in JS)
fn number_key(value: f64) -> u64 {
    if value == 0.0 {
        0
    } else {
        value.to_bits()
    }
}

fn get_hp_damage_key(hp_damage: &HpDamage) -> HpDamageKey {
    HpDamageKey(
        hp_damage.label.clone(),
        [
            number_key(hp_damage.rate),
            number_key(hp_damage.ticks),
            number_key(hp_damage.flat.unwrap_or(0.0)),
            0,
        ],
        hp_damage.interval.map(number_key),
        is(hp_damage.burn),
    )
}

/// @returns each of a step's hits' percentage of max HP damage (0 for hits without any), where
/// ticks of the same effect that land together are added up before rounding down
fn get_step_hp_damages(
    step: &[AttackDataHit],
    times: Option<&StepTimes>,
    enemy_hp: f64,
    hp_burn_damage_rate: f64,
    tick_limits: Option<&[Option<f64>]>,
) -> Vec<f64> {
    let hit_times = get_step_hit_times(step, times);
    let mut ticks_by_effect: HashMap<HpDamageKey, HashMap<u64, f64>> = HashMap::new();
    step.iter()
        .enumerate()
        .map(|(i, hit)| {
            let Some(hp_damage) = &hit.hp_damage else {
                return 0.0;
            };
            let time = hit_times.as_ref().and_then(|t| t[i]);
            let limit = tick_limits.and_then(|l| l.get(i).copied().flatten());
            let ticks = js_min2(hp_damage.ticks, limit.unwrap_or(f64::INFINITY));
            let interval = hp_damage.interval.filter(|&interval| truthy(interval));
            let (Some(time), Some(interval)) = (time, interval) else {
                return get_hp_damage(hp_damage, ticks, enemy_hp, hp_burn_damage_rate);
            };
            let counts = ticks_by_effect
                .entry(get_hp_damage_key(hp_damage))
                .or_default();
            let tick_damage = get_tick_damage(hp_damage, enemy_hp, hp_burn_damage_rate);
            let first = js_round(time / interval);
            let mut added = 0.0;
            let mut tick = first;
            while tick < first + ticks {
                let count = counts.get(&number_key(tick)).copied().unwrap_or(0.0);
                // (with a little leeway for floating point, e.g. 2 × 8.813)
                added += ((count + 1.0) * tick_damage + 1e-9).floor()
                    - (count * tick_damage + 1e-9).floor();
                counts.insert(number_key(tick), count + 1.0);
                tick += 1.0;
            }
            added
        })
        .collect()
}

/// @returns each of a step's hits' times, from its press, if known for every hit
fn get_step_hit_times(
    step: &[AttackDataHit],
    times: Option<&StepTimes>,
) -> Option<Vec<Option<f64>>> {
    let times = times?;
    if let Some(hit_times) = times.hit_times.as_ref().filter(|t| t.len() == step.len()) {
        return Some(hit_times.clone());
    }
    (times.hits.len() == step.len()).then(|| times.hits.iter().map(|&time| Some(time)).collect())
}

/// @returns how many ticks each hit's restarting HP damage effect gets before the next hit of the
/// chain applies it again, by step and hit (None: all of them)
fn get_restart_tick_limits(attack: &AttackData) -> Vec<Vec<Option<f64>>> {
    struct Applied {
        step_index: usize,
        hit_index: usize,
        key: HpDamageKey,
        time: f64,
    }
    // Each restarting hit's time from the chain's start
    let mut start = 0.0;
    let mut applied = Vec::new();
    for (step_index, step) in attack.steps.iter().enumerate() {
        let hit_times = get_step_hit_times(step, attack.times(step_index));
        let step_start = start;
        start += attack
            .cycle_times
            .as_ref()
            .and_then(|c| c.get(step_index).copied())
            .unwrap_or(f64::NAN);
        for (hit_index, hit) in step.iter().enumerate() {
            let Some(hp_damage) = hit.hp_damage.as_ref().filter(|h| is(h.restarts)) else {
                continue;
            };
            let Some(hit_time) = hit_times.as_ref().and_then(|t| t[hit_index]) else {
                continue;
            };
            if step_start.is_nan() {
                continue;
            }
            applied.push(Applied {
                step_index,
                hit_index,
                key: get_hp_damage_key(hp_damage),
                time: step_start + hit_time,
            });
        }
    }
    let mut limits: Vec<Vec<Option<f64>>> = attack
        .steps
        .iter()
        .map(|step| vec![None; step.len()])
        .collect();
    for hit in &applied {
        let next = applied
            .iter()
            .filter(|other| other.key == hit.key && other.time > hit.time)
            .fold(f64::INFINITY, |earliest, other| {
                js_min2(earliest, other.time)
            });
        let interval = attack.steps[hit.step_index][hit.hit_index]
            .hp_damage
            .as_ref()
            .and_then(|h| h.interval)
            .filter(|&interval| truthy(interval));
        if let (true, Some(interval)) = (next < f64::INFINITY, interval) {
            limits[hit.step_index][hit.hit_index] =
                Some(((next - hit.time) / interval + 1e-9).floor());
        }
    }
    limits
}

/// @returns each step's hits' percentage of max HP damage (get_step_hp_damages), across the chain
fn get_attack_step_hp_damages(
    attack: &AttackData,
    enemy_hp: f64,
    hp_burn_damage_rate: f64,
) -> Vec<Vec<f64>> {
    let limits = get_restart_tick_limits(attack);
    attack
        .steps
        .iter()
        .enumerate()
        .map(|(i, step)| {
            get_step_hp_damages(
                step,
                attack.times(i),
                enemy_hp,
                hp_burn_damage_rate,
                Some(&limits[i]),
            )
        })
        .collect()
}

/// @returns the damage of hits that do a percentage of the enemy's max HP, weighted across a chain
/// the same way as damage
pub fn get_attack_hp_damage(
    attack: Option<&AttackData>,
    enemy_hp: Option<f64>,
    hp_burn_damage_rate: f64,
) -> f64 {
    let (Some(attack), Some(enemy_hp)) = (attack, enemy_hp) else {
        return 0.0;
    };
    get_attack_step_hp_damages(attack, enemy_hp, hp_burn_damage_rate)
        .iter()
        .enumerate()
        .fold(0.0, |total, (i, damages)| {
            total + attack.weight(i) * damages.iter().fold(0.0, |sum, damage| sum + damage)
        })
}

/// @returns a step's times, all later by some time (e.g. after a skill's cast)
pub fn shift_step_times(step: &StepTimes, by: f64) -> StepTimes {
    let later = |time: Option<f64>| time.map(|time| time + by);
    StepTimes {
        lead: step.lead + by,
        hits: step.hits.iter().map(|time| time + by).collect(),
        hit_times: step
            .hit_times
            .as_ref()
            .map(|times| times.iter().map(|&time| later(time)).collect()),
        earliest: step.earliest.as_ref().map(|earliest| EarliestAttack {
            attack: earliest.attack.clone(),
            time: earliest.time + by,
        }),
        right_hand_attack: later(step.right_hand_attack),
        quick_l2: later(step.quick_l2),
        l2: later(step.l2),
        roll: later(step.roll),
        early_rolls: step
            .early_rolls
            .as_ref()
            .map(|times| times.iter().map(|time| time + by).collect()),
        block: later(step.block),
        move_: later(step.move_),
        jump: later(step.jump),
        cycle: later(step.cycle),
        recast: later(step.recast),
        ..step.clone()
    }
}

/// The made-up attack subcategory of stance attacks (build_ash_data.py STANCE_ATTACK_CATEGORY)
pub const STANCE_ATTACK_CATEGORY: f64 = 1000.0;

/// How long Rellana's Cameo's bonus lasts from a stance attack, in seconds
const STANCE_BONUS_DURATION: f64 = 10.0;

/// @returns the attack timed with a buff for stance attacks only (Rellana's Cameo), whose bonus
/// only starts in the stance's hold: each stance attack waits for it (StepTimes holdWait)
pub fn with_stance_hold(attack: &AttackData, has_stance_buff: bool) -> AttackData {
    let Some(step_times) = attack
        .step_times
        .as_ref()
        .filter(|times| times.iter().any(|step| step.hold_wait.is_some_and(truthy)))
    else {
        return attack.clone();
    };
    if !has_stance_buff {
        return attack.clone();
    }
    let step_times: Vec<StepTimes> = step_times
        .iter()
        .map(|step| match step.hold_wait.filter(|&wait| truthy(wait)) {
            None => step.clone(),
            Some(hold_wait) => match step.opening {
                Some(opening) => StepTimes {
                    opening: Some(opening + hold_wait),
                    ..step.clone()
                },
                None => shift_step_times(step, hold_wait),
            },
        })
        .collect();
    // A chain that doesn't go back through the stance only keeps the bonus for its duration, so it
    // goes back through the stance then: its opening each time
    let opening = if step_times[0].hold_wait.is_some_and(truthy) {
        step_times[0].opening
    } else {
        None
    };
    AttackData {
        stance_upkeep: match opening {
            Some(opening) => Some(SkillUpkeep {
                cast: opening,
                fast_cast: None,
                cast_dex: None,
                duration: opening + STANCE_BONUS_DURATION,
                quick_l2: None,
            }),
            None => attack.stance_upkeep.clone(),
        },
        cycle_times: attack.cycle_times.as_ref().map(|_| {
            step_times
                .iter()
                .map(|step| step.cycle.unwrap_or(f64::NAN))
                .collect()
        }),
        step_times: Some(step_times),
        ..attack.clone()
    }
}

/// @returns a spell's upkeep with its cast at the given Dex's casting speed (SkillUpkeep fastCast)
pub fn get_upkeep_at_dex(upkeep: &SkillUpkeep, dex: f64) -> SkillUpkeep {
    let (Some(fast_cast), Some((low, high))) = (upkeep.fast_cast, upkeep.cast_dex) else {
        return upkeep.clone();
    };
    let speed = js_min2(1.0, js_max2(0.0, (dex - low) / (high - low)));
    SkillUpkeep {
        cast: upkeep.cast + (fast_cast - upkeep.cast) * speed,
        fast_cast: None,
        cast_dex: None,
        duration: upkeep.duration,
        quick_l2: upkeep.quick_l2,
    }
}

/// The steps an attack repeats and how long they take
pub struct Repeated {
    pub from: usize,
    pub time: f64,
}

/// @returns the steps an attack repeats (from its repeatFrom step, or all of them) and how long
/// they take (with any time spent casting its buff again or going back through a stance), or None
/// if the timing isn't known
pub fn get_repeated_steps(attack: &AttackData) -> Option<Repeated> {
    get_repeated_steps_with(attack, attack.buff_upkeep.as_ref())
}

/// get_repeated_steps with another buff upkeep (TS `{ ...attack, buffUpkeep }`)
pub fn get_repeated_steps_with(
    attack: &AttackData,
    buff_upkeep: Option<&SkillUpkeep>,
) -> Option<Repeated> {
    let cycle_times = attack.cycle_times.as_ref()?;
    let from = attack.repeat_from.unwrap_or(0.0) as usize;
    let steps = cycle_times
        .iter()
        .skip(from)
        .fold(0.0, |sum, step_time| sum + step_time);
    // With a buff cast again whenever it runs out, the steps only take up the time it's on
    let time = [
        attack.upkeep.as_ref(),
        buff_upkeep,
        attack.stance_upkeep.as_ref(),
    ]
    .into_iter()
    .fold(steps, |total, upkeep| match upkeep {
        Some(upkeep) if upkeep.duration > upkeep.cast => {
            (total * upkeep.duration) / (upkeep.duration - upkeep.cast)
        }
        _ => total,
    });
    (time > 0.0).then_some(Repeated { from, time })
}

/// An attack's damage per second repeated as fast as possible, or None if the timing isn't known
pub fn get_attack_dps(attack: &AttackData, steps: &[Vec<AttackResultHit>]) -> Option<f64> {
    let repeated = get_repeated_steps(attack)?;
    let damage = steps
        .iter()
        .skip(repeated.from)
        .flatten()
        .fold(0.0, |sum, hit| {
            sum + if is(hit.not_counted) { 0.0 } else { hit.damage }
        });
    Some(damage / repeated.time)
}

/// @returns how many times a tick hits if the target stays in range, or 1 if not known (0 for a
/// hit not counted)
pub fn get_tick_count(hit: &AttackDataHit) -> f64 {
    if is(hit.not_counted) {
        return 0.0;
    }
    get_ticks(hit).unwrap_or(1.0)
}

/// @returns how many times a tick hits (as get_tick_count, counted or not), if known
fn get_ticks(hit: &AttackDataHit) -> Option<f64> {
    let duration = hit.tick_duration.filter(|&d| truthy(d))?;
    let interval = hit.tick_interval.filter(|&i| truthy(i))?;
    Some(js_max2(
        1.0,
        ((duration - hit.tick_delay.unwrap_or(0.0)) / interval - 1e-9).ceil(),
    ))
}

/// The status buildup each hit adds on its own (its effects', and buffs' for weapon hits)
pub type HitStatusOf<'a> = &'a dyn Fn(&AttackDataHit) -> StatusBuildup;

/// One hit's status buildup: the status attack power times its status motion value, plus its own
fn get_hit_status(
    hit: &AttackDataHit,
    attack_power: &ByType<f64>,
    hit_status_of: HitStatusOf,
) -> StatusBuildup {
    let mut status = StatusBuildup::default();
    let hit_status = hit_status_of(hit);
    let power = hit.status_attack_power.as_ref().unwrap_or(attack_power);
    // The game multiplies in 32-bit floats by the rate as a fraction, then rounds down
    let rate = fround(hit.status_motion_value * fround(0.01));
    for status_type in ALL_STATUS_TYPES {
        let buildup = fround(power.0[status_type].unwrap_or(0.0) * rate).floor()
            + hit_status.0[status_type].unwrap_or(0.0);
        if truthy(buildup) {
            status.0[status_type] = Some(buildup);
        }
    }
    status
}

/// An attack's status buildup: each step's hits added up, weighted by step
pub fn get_attack_status(
    attack: &AttackData,
    weights: &dyn Fn(usize) -> f64,
    attack_power: &ByType<f64>,
    hit_status_of: HitStatusOf,
) -> StatusBuildup {
    let mut status = StatusBuildup::default();
    for (i, step) in attack.steps.iter().enumerate() {
        for hit in step {
            for (status_type, &buildup) in
                get_hit_status(hit, attack_power, hit_status_of).entries()
            {
                status.0[status_type] = Some(
                    status.0[status_type].unwrap_or(0.0)
                        + weights(i) * buildup * get_tick_count(hit),
                );
            }
        }
    }
    status
}

/// An attack's status buildup per second repeated as fast as possible: every step's (not
/// weighted) over the time they take
pub fn get_attack_status_per_second(
    attack: &AttackData,
    attack_power: &ByType<f64>,
    hit_status_of: HitStatusOf,
) -> Option<StatusBuildup> {
    let repeated = get_repeated_steps(attack)?;
    let from = repeated.from;
    let mut total = get_attack_status(
        attack,
        &|i| if i >= from { 1.0 } else { 0.0 },
        attack_power,
        hit_status_of,
    );
    for value in total.0.iter_mut().flatten() {
        *value /= repeated.time;
    }
    Some(total)
}

/// An attack's stance damage: each step's hits added up, weighted by step
pub fn get_attack_stance(attack: &AttackData, stance_damage_rate: f64) -> f64 {
    stance_damage_rate
        * attack
            .steps
            .iter()
            .enumerate()
            .fold(0.0, |total, (i, step)| {
                total
                    + attack.weight(i)
                        * step.iter().fold(0.0, |sum, hit| {
                            sum + hit.stance(attack) * get_tick_count(hit)
                        })
            })
}

/// An attack's stance damage per second repeated as fast as possible, like get_attack_dps
pub fn get_attack_stance_per_second(attack: &AttackData, stance_damage_rate: f64) -> Option<f64> {
    let repeated = get_repeated_steps(attack)?;
    let stance = attack
        .steps
        .iter()
        .skip(repeated.from)
        .flatten()
        .fold(0.0, |sum, hit| {
            sum + hit.stance(attack) * get_tick_count(hit)
        });
    Some((stance_damage_rate * stance) / repeated.time)
}

/// `attack.stamina[i]`, if known
fn step_stamina(attack: &AttackData, step: usize) -> Option<f64> {
    attack.stamina.as_ref()?.get(step).copied().flatten()
}

/// @returns the stamina a hit shows: its own (hitStamina) if known, or else its step's on its first
/// hit, or for a powerstance attack whose left hand hits cost some of it, each hand's on its first
fn get_hit_stamina(
    attack: &AttackData,
    step: &[AttackDataHit],
    step_index: usize,
    hit_index: usize,
) -> Option<f64> {
    let total = step_stamina(attack, step_index)?;
    // Each hit's own cost, where known
    if let Some(costs) = attack
        .hit_stamina
        .as_ref()
        .and_then(|costs| costs.get(step_index))
        .and_then(Option::as_ref)
        .filter(|costs| costs.len() == step.len())
    {
        return Some(costs[hit_index]);
    }
    let left = attack
        .left_stamina
        .as_ref()
        .and_then(|left| left.get(step_index).copied())
        .unwrap_or(0.0);
    let hit = &step[hit_index];
    let first_of_hand = step
        .iter()
        .position(|other| other.left_hand() == hit.left_hand())
        == Some(hit_index);
    if !truthy(left) || !step.iter().any(AttackDataHit::left_hand) {
        return (hit_index == 0).then_some(total);
    }
    if !first_of_hand {
        return None;
    }
    Some(if hit.left_hand() { left } else { total - left })
}

/// An attack's stamina cost: each step's, weighted by step, or None if any isn't known
pub fn get_attack_stamina(attack: &AttackData) -> Option<f64> {
    attack.stamina.as_ref()?;
    let mut total = 0.0;
    for i in 0..attack.steps.len() {
        total += attack.weight(i) * step_stamina(attack, i)?;
    }
    Some(total)
}

/// An attack's stamina cost per second repeated as fast as possible, like get_attack_dps
pub fn get_attack_stamina_per_second(attack: &AttackData) -> Option<f64> {
    attack.stamina.as_ref()?;
    let repeated = get_repeated_steps(attack)?;
    let mut stamina = Vec::with_capacity(attack.steps.len());
    for i in 0..attack.steps.len() {
        stamina.push(step_stamina(attack, i)?);
    }
    let total = stamina
        .iter()
        .skip(repeated.from)
        .fold(0.0, |sum, stamina| sum + stamina);
    Some(total / repeated.time)
}

/// Each hit of an attack's damage, stance damage, and status buildup with the given attack power,
/// and each step's stamina cost on its first hit
pub fn get_attack_steps(
    attack: &AttackData,
    attack_power: &ByType<f64>,
    get_hit_damage_for: &dyn Fn(usize, usize) -> f64,
    enemy_hp: Option<f64>,
    hit_status_of: HitStatusOf,
    stance_damage_rate: f64,
    hp_burn_damage_rate: f64,
) -> Vec<Vec<AttackResultHit>> {
    let step_hp_damages =
        enemy_hp.map(|enemy_hp| get_attack_step_hp_damages(attack, enemy_hp, hp_burn_damage_rate));
    let first_left_stamina = attack
        .left_stamina
        .as_ref()
        .and_then(|left| left.first().copied())
        .is_some_and(truthy);
    attack
        .steps
        .iter()
        .enumerate()
        .map(|(step_index, step)| {
            let hp_damages = step_hp_damages.as_ref().map(|d| &d[step_index]);
            step.iter()
                .enumerate()
                .map(|(hit_index, hit)| {
                    let ticked = hit.tick_interval.is_some();
                    // Physical damage from the weapon's attack, flat attack, or a buff
                    let physical = at(&hit.motion_values, PHYSICAL).unwrap_or(hit.motion_value)
                        > 0.0
                        || at(&hit.flat_attack, PHYSICAL).unwrap_or(0.0) > 0.0
                        || at(&hit.buff_attack, PHYSICAL).unwrap_or(0.0) > 0.0;
                    let move_stamina = attack.move_stamina.as_ref().filter(|_| {
                        step_index == 0
                            && step
                                .iter()
                                .position(|other| !other.left_hand() || !first_left_stamina)
                                == Some(hit_index)
                    });
                    AttackResultHit {
                        damage: get_hit_damage_for(step_index, hit_index),
                        tick: ticked.then_some(true),
                        tick_interval: hit.tick_interval.filter(|&i| ticked && i > 0.0),
                        tick_duration: hit.tick_duration.filter(|&d| ticked && truthy(d)),
                        tick_count: get_ticks(hit).filter(|_| ticked),
                        stance: hit.stance(attack) * stance_damage_rate,
                        status: get_hit_status(hit, attack_power, hit_status_of),
                        physical_type: physical.then_some(hit.physical_type),
                        kind: hit.kind.clone(),
                        not_counted: is(hit.not_counted).then_some(true),
                        hp_damage: match (&hit.hp_damage, hp_damages) {
                            (Some(hp_damage), Some(hp_damages)) => Some(HitHpDamage {
                                label: hp_damage.label.clone(),
                                damage: hp_damages[hit_index],
                            }),
                            _ => None,
                        },
                        stamina: get_hit_stamina(attack, step, step_index, hit_index),
                        move_stamina: move_stamina.cloned(),
                    }
                })
                .collect()
        })
        .collect()
}

/// @returns the status buildup with others' added
pub fn add_status<'a>(
    status: &StatusBuildup,
    others: impl IntoIterator<Item = &'a StatusBuildup>,
) -> StatusBuildup {
    let mut result = status.clone();
    for other in others {
        for (status_type, &buildup) in other.entries() {
            result.0[status_type] = Some(result.0[status_type].unwrap_or(0.0) + buildup);
        }
    }
    result
}

/// @returns the status types' attack power, those that have any
pub fn get_status_buildup(attack_power: &ByType<f64>) -> StatusBuildup {
    let mut buildup = StatusBuildup::default();
    for status_type in ALL_STATUS_TYPES {
        if let Some(value) = attack_power.0[status_type].filter(|&v| truthy(v)) {
            buildup.0[status_type] = Some(value);
        }
    }
    buildup
}
