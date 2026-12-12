//! ← src/app/useBuffs.ts (the logic, not the hook or the descriptions) and useBuffable.ts

use indexmap::IndexMap;

use super::data::{Buff, BuffKind, GameData, HpRange};
use crate::attributes::{Attribute, Attributes};
use crate::js::fround;
use crate::optimizer::build::attack::truthy;
use crate::optimizer::build::buffs::BuffEffect;
use crate::weapon::Weapon;

/// Successive attack stack tiers, 0 for inactive (no successive attack bonus)
pub const STACK_TIERS: [u8; 4] = [0, 1, 2, 3];

/// @returns true if an effect with the HP range applies at the HP percentage
fn in_hp_range(hp: Option<&HpRange>, health: f64) -> bool {
    match hp {
        None => true,
        Some(hp) => health >= hp.min.unwrap_or(0.0) && health < hp.max.unwrap_or(f64::INFINITY),
    }
}

/// @returns the HP percentages worth choosing between for the buffs' HP conditions: full HP, and
/// just below each breakpoint, or none if no buff depends on HP
pub fn get_hp_stops(buffs: &[&Buff]) -> Vec<f64> {
    let stops: Vec<f64> = buffs
        .iter()
        .flat_map(|buff| buff.effects.iter())
        .flat_map(|effect| effect.hp.iter().flat_map(|hp| [hp.min, hp.max]))
        .flatten()
        .map(|v| v - 1.0)
        .collect();
    if stops.is_empty() {
        return Vec::new();
    }
    let mut unique: Vec<f64> = Vec::new();
    for value in std::iter::once(100.0).chain(stops) {
        if !unique.contains(&value) {
            unique.push(value);
        }
    }
    unique.sort_by(|a, b| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
    unique
}

/// @returns true if two buffs can't be used together: they share an exclusive key (e.g. talismans
/// of the same group), or have different states of the same condition ("hp:low" and "hp:full")
pub fn buffs_conflict(a: &Buff, b: &Buff) -> bool {
    let a_keys = a.exclusive.as_deref().unwrap_or_default();
    let b_keys = b.exclusive.as_deref().unwrap_or_default();
    a_keys.iter().any(|key| {
        b_keys.iter().any(|other| {
            let mut parts = key.split(':');
            let (condition, state) = (parts.next(), parts.next());
            let mut other_parts = other.split(':');
            let (other_condition, other_state) = (other_parts.next(), other_parts.next());
            match state {
                None => key == other,
                Some(_) => condition == other_condition && state != other_state,
            }
        })
    })
}

/// @returns true for a buff only some weapons get from their own skill or passive (e.g. Golden
/// Tempering), not an Ash of War's or item's
pub fn is_weapon_only_buff(buff: &Buff) -> bool {
    buff.weapons.is_some() && buff.effects.is_empty()
}

pub fn get_buff_key(buff: &Buff) -> String {
    format!("{}:{}", buff.kind.as_str(), buff.name)
}

/// @returns the stats the buffs add (not counted towards level)
pub fn get_buff_stats(buffs: &[&Buff]) -> Attributes {
    let mut stats = Attributes {
        str: 0.0,
        dex: 0.0,
        int: 0.0,
        fai: 0.0,
        arc: 0.0,
    };
    for buff in buffs {
        for effect in &buff.effects {
            for attribute in Attribute::ALL {
                let points = effect
                    .stats
                    .as_ref()
                    .and_then(|stats| stats.get(attribute))
                    .copied()
                    .unwrap_or(0.0);
                stats.set(attribute, stats.get(attribute) + points);
            }
        }
    }
    stats
}

/// @returns true if the buff stacks with successive attacks
pub fn has_stack_tiers(buff: &Buff) -> bool {
    buff.effects.iter().any(|effect| effect.tier_rates.is_some())
}

/// @returns the stat whose part of a catalyst's spell scaling multiplies the buffs' flat attack
/// (e.g. Faith for Electrify Armament), or None if none does
pub fn get_spell_scaling_attribute(buffs: &[&Buff]) -> Option<Attribute> {
    buffs
        .iter()
        .flat_map(|buff| buff.effects.iter())
        .find(|effect| effect.effect.spell_scaling.is_some())
        .and_then(|effect| effect.effect.spell_scaling)
}

/// The key armor effects are merged by: the TS's JSON of the effect without its rates and sources,
/// plus whether it has each rate. The effects here are getEffects' picked fields, so the key's
/// fields are in the TS's fixed order; only objects inside them (status, hpDamage, ...) could
/// differ from the TS's in key order, and no armor effect that can merge has any.
fn merge_key(effect: &BuffEffect) -> String {
    serde_json::to_string(&(
        &effect.flat,
        &effect.status,
        &effect.hit_status,
        &effect.hp_damage,
        effect.stance_rate,
        &effect.scaling_bonus,
        &effect.enemy_type_rates,
        &effect.categories,
        effect.critical,
        effect.first_attack_only,
        &effect.physical_types,
        effect.spell_scaling,
        effect.by_equip_weight,
        effect.attack_power_rates.is_some(),
        effect.attack_rates.is_some(),
        effect.damage_rates.is_some(),
    ))
    .expect("merge key")
}

type Rates = Option<Vec<Option<f64>>>;

/// The rates of a group multiplied together in single precision, one at a time as the game does
/// (get_attack_rates then keeps the product of all effects' rates as a whole percent, rounded
/// down, so merging the group's rates doesn't change that product)
fn multiply_rates(rates: &[&Rates]) -> Rates {
    let first = rates[0].as_ref()?;
    Some(
        (0..first.len())
            .map(|i| {
                Some(rates.iter().fold(1.0, |product, rate| {
                    let value = rate.as_ref().and_then(|rate| rate.get(i).copied().flatten());
                    fround(product * fround(value.unwrap_or(1.0)))
                }))
            })
            .collect(),
    )
}

/// The rates of a group added together rather than multiplied: 1 + the sum of each one's bonus
fn add_rates(rates: &[&Rates]) -> Rates {
    let first = rates[0].as_ref()?;
    Some(
        (0..first.len())
            .map(|i| {
                let sum = rates.iter().fold(0.0, |sum, rate| {
                    let value = rate
                        .as_ref()
                        .and_then(|rate| rate.get(i).copied().flatten())
                        .unwrap_or(f64::NAN);
                    sum + (value - 1.0)
                });
                Some(1.0 + sum)
            })
            .collect(),
    )
}

/// @returns armor effects for some attack categories with the same conditions merged into one:
/// their attack rates multiplied (the game multiplies them and keeps the product as a whole percent,
/// rounded down: Ansbach's set ×1.14, Dancer's ×1.10; see data/fits.md), their attack power and
/// damage rates added (no merged piece has either; untested); the others as they are, multiplying
fn merge_armor_effects(effects: Vec<BuffEffect>) -> Vec<BuffEffect> {
    let mut groups: Vec<Vec<BuffEffect>> = Vec::new();
    let mut by_key: IndexMap<String, usize> = IndexMap::new();
    for effect in effects {
        if effect.categories.is_none() {
            groups.push(vec![effect]);
            continue;
        }
        let key = merge_key(&effect);
        match by_key.get(&key) {
            Some(&index) => groups[index].push(effect),
            None => {
                by_key.insert(key, groups.len());
                groups.push(vec![effect]);
            }
        }
    }
    groups
        .into_iter()
        .map(|group| {
            if group.len() == 1 {
                return group.into_iter().next().unwrap();
            }
            let attack_power_rates = add_rates(&group.iter().map(|e| &e.attack_power_rates).collect::<Vec<_>>());
            let attack_rates = multiply_rates(&group.iter().map(|e| &e.attack_rates).collect::<Vec<_>>());
            let damage_rates = add_rates(&group.iter().map(|e| &e.damage_rates).collect::<Vec<_>>());
            let sources: Vec<String> = group.iter().flat_map(|e| e.sources.iter().flatten().cloned()).collect();
            let mut merged = group.into_iter().next().unwrap();
            if attack_power_rates.is_some() {
                merged.attack_power_rates = attack_power_rates;
            }
            if attack_rates.is_some() {
                merged.attack_rates = attack_rates;
            }
            if damage_rates.is_some() {
                merged.damage_rates = damage_rates;
            }
            merged.sources = Some(sources);
            merged
        })
        .collect()
}

/// @param stack_tier the tier of successive attack stacks (0 leaves out their effects)
/// @param health the character's HP percentage, for effects that only apply at some HP
/// @returns the buffs' effects on damage, without the ones that only add stats, or that only apply
/// to counterattacks unless the Counterattack buff is one of them, or at other HP. Armor's effects
/// with the same conditions add up (merge_armor_effects).
pub fn get_buff_effects(buffs: &[&Buff], stack_tier: u8, health: f64) -> Vec<BuffEffect> {
    let armor: Vec<&Buff> = buffs
        .iter()
        .copied()
        .filter(|buff| buff.kind == BuffKind::Armor)
        .collect();
    let others: Vec<&Buff> = buffs
        .iter()
        .copied()
        .filter(|buff| buff.kind != BuffKind::Armor)
        .collect();
    let mut effects = merge_armor_effects(get_effects(&armor, stack_tier, health, buffs));
    effects.extend(get_effects(&others, stack_tier, health, buffs));
    effects
}

/// get_buff_effects for some of the buffs (all of them for whether Counterattack is one)
fn get_effects(buffs: &[&Buff], stack_tier: u8, health: f64, all_buffs: &[&Buff]) -> Vec<BuffEffect> {
    let counterattack = all_buffs.iter().any(|buff| buff.kind == BuffKind::Counter);
    let mut out = Vec::new();
    for buff in buffs {
        for data in &buff.effects {
            let applies = (data.counter != Some(true) || counterattack)
                && in_hp_range(data.hp.as_ref(), health)
                && !(data.tier_rates.is_some() && stack_tier == 0);
            if !applies {
                continue;
            }
            let mut effect = data.effect.clone();
            if let Some(tier_rates) = &data.tier_rates {
                let rate = (stack_tier as usize)
                    .checked_sub(1)
                    .and_then(|tier| tier_rates.get(tier).copied());
                let fill = |rates: &Rates| -> Rates { rates.as_ref().map(|rates| vec![rate; rates.len()]) };
                effect.attack_rates = fill(&effect.attack_rates);
                effect.damage_rates = fill(&effect.damage_rates);
            }
            let has_effect = effect.attack_power_rates.is_some()
                || effect.attack_rates.is_some()
                || effect.damage_rates.is_some()
                || effect.flat.is_some()
                || effect.status.is_some()
                || effect.hit_status.is_some()
                || effect.hp_damage.is_some()
                || effect.stance_rate.is_some_and(truthy)
                || effect.scaling_bonus.is_some()
                || effect.enemy_type_rates.is_some();
            if !has_effect {
                continue;
            }
            out.push(BuffEffect {
                sources: Some(vec![buff.name.clone()]),
                attack_power_rates: effect.attack_power_rates,
                attack_rates: effect.attack_rates,
                damage_rates: effect.damage_rates,
                flat: effect.flat,
                spell_scaling: effect.spell_scaling,
                status: effect.status,
                hit_status: effect.hit_status,
                hp_damage: effect.hp_damage,
                stance_rate: effect.stance_rate.filter(|&rate| truthy(rate)),
                enemy_type_rates: effect.enemy_type_rates,
                hand: None,
                scaling_bonus: effect.scaling_bonus,
                categories: effect.categories,
                critical: effect.critical.filter(|&v| v),
                first_attack_only: effect.first_attack_only.filter(|&v| v),
                physical_types: effect.physical_types,
                by_equip_weight: effect.by_equip_weight.filter(|&v| v),
            });
        }
    }
    out
}

/// @returns true if the weapon can be buffed (applies weapon buffs to): the affinity IDs (-1 for
/// unique weapons) each weapon can be buffed in are in buffable.json
pub fn is_buffable(data: &GameData, weapon: &Weapon) -> bool {
    data.buffable
        .get(&*weapon.weapon_name)
        .is_some_and(|ids| ids.contains(&weapon.affinity_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::optimizer::build::buffs::get_attack_rates;

    fn effect(rate: f64) -> BuffEffect {
        BuffEffect {
            categories: Some(vec![1.0]),
            attack_rates: Some(vec![Some(rate); 5]),
            ..BuffEffect::default()
        }
    }

    /// Ansbach's set (×1.05 and three ×1.03) and the Dancer's set (4 × ×1.025) in game: the pieces'
    /// attack rates multiply, and the product is kept as a whole percent, rounded down
    #[test]
    fn merged_armor_attack_rates_multiply_then_truncate() {
        let ansbach = merge_armor_effects(vec![effect(1.05), effect(1.03), effect(1.03), effect(1.03)]);
        assert_eq!(ansbach.len(), 1);
        let rate = ansbach[0].attack_rates.as_ref().unwrap()[0].unwrap();
        assert!(rate > 1.147 && rate < 1.148, "multiplied, not added (1.14): {rate}");
        assert_eq!(get_attack_rates(&[&ansbach[0]])[0], 1.14);
        let dancer = merge_armor_effects(vec![effect(1.025); 4]);
        assert_eq!(get_attack_rates(&[&dancer[0]])[0], 1.10);
    }
}
