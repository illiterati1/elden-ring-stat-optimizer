//! Unit tests of the optimizer's pieces (moved from src/optimizer/optimizer.test.ts: the
//! getLevelUpCost, getDefenseMultiplier, getAttributeScaling, optimizeAttributes, applyLimits,
//! getBreakdown, optimizeBuild and startingClasses describes). Each test has its `it`'s name and
//! values. Weapons and movesets come from the game data (public/game-data.rkyv).
//!
//! Comparisons: exact where the TS used toBe/toEqual, [`assert_digits`] where it used toBeCloseTo
//! with a precision (Jest's rule), and [`assert_close`] (1e-9 relative) for a plain toBeCloseTo,
//! except where the value isn't that close (Jest's default 2 digits then, noted).

mod common;

use std::sync::Arc;

use common::game_data;
use er_calc::attack_power::{ALL_DAMAGE_TYPES, ALL_STATUS_TYPES, BLEED, FIRE, MAGIC, PHYSICAL};
use er_calc::calculator::{get_attribute_scaling, CalcError};
use er_calc::optimizer::allocations::get_allocation;
use er_calc::optimizer::build::{get_error_result, optimize_build, BuildRequest, BuildResult, Row};
use er_calc::optimizer::defense::{
    get_damage_after_defense, get_defense_multiplier, ByPhysicalType, Defense, Defenses,
};
use er_calc::optimizer::limits::{apply_limits, LimitReason, LimitResult, Limits, PotentialRange};
use er_calc::optimizer::runes::{get_cumulative_level_up_costs, get_level_up_cost};
use er_calc::optimizer::starting_classes::{get_character_level, StartingClassName};
use er_calc::optimizer::{evaluate_objective, get_breakdown, optimize_attributes, Objective, OptimizeOptions};
use er_calc::requests::movesets::get_attack_data;
use er_calc::weapon::{get_level_attack, Correct, CorrectTable, WeaponLevelOverride};
use er_calc::{get_weapon_attack, Attribute, Attributes, ByAttribute, ByType, Weapon, WeaponAttackOptions};

// ---- Helpers

/// Jest's `toBeCloseTo(expected, digits)`: |actual - expected| < 10^-digits / 2
#[track_caller]
fn assert_digits(actual: f64, expected: f64, digits: i32) {
    assert!(
        (actual - expected).abs() < 10f64.powi(-digits) / 2.0,
        "expected {actual} to be close to {expected} ({digits} digits)"
    );
}

/// A plain `toBeCloseTo(expected)`: equal to 1e-9 relative
#[track_caller]
fn assert_close(actual: f64, expected: f64) {
    assert!(
        actual == expected || (actual - expected).abs() <= 1e-9 * actual.abs().max(expected.abs()),
        "expected {actual} to be close to {expected} (1e-9 relative)"
    );
}

fn weapon(name: &str) -> Arc<Weapon> {
    game_data()
        .weapon(name)
        .unwrap_or_else(|| panic!("No weapon named {name}"))
        .clone()
}

fn attributes(str: f64, dex: f64, int: f64, fai: f64, arc: f64) -> Attributes {
    Attributes {
        str,
        dex,
        int,
        fai,
        arc,
    }
}

fn no_bonus() -> Attributes {
    attributes(0.0, 0.0, 0.0, 0.0, 0.0)
}

fn with_bonus(attribute: Attribute, value: f64) -> Attributes {
    let mut bonus = no_bonus();
    bonus.set(attribute, value);
    bonus
}

fn no_limits() -> Limits {
    Limits::default()
}

fn max_levels(levels: f64) -> Limits {
    Limits {
        max_levels: Some(levels),
        ..no_limits()
    }
}

/// Defense 120 and negation 10 for each damage type
fn defenses() -> Defenses {
    let mut defenses = ByType::default();
    for damage_type in ALL_DAMAGE_TYPES {
        defenses.0[damage_type] = Some(Defense {
            defense: 120.0,
            negation: 10.0,
        });
    }
    defenses
}

fn options(weapon: Arc<Weapon>, upgrade_level: u8, attributes: Attributes, objective: Objective) -> OptimizeOptions {
    OptimizeOptions {
        weapon,
        upgrade_level,
        two_handing: false,
        attributes,
        bonus_attributes: no_bonus(),
        objective,
        defenses: None,
        motion_value: None,
        hits: None,
        damage_multipliers: None,
        only_levels: None,
        physical_negation: None,
        needs_requirements: None,
        spell_buff_weapon: None,
        offhand_weapon: None,
    }
}

fn evaluate(options: &OptimizeOptions, leveled: &Attributes) -> f64 {
    evaluate_objective(options, leveled).unwrap().unwrap()
}

/// Best objective value with at most n levels, by trying every allocation
fn brute_force(options: &OptimizeOptions, max_levels: usize) -> Vec<f64> {
    fn search(options: &OptimizeOptions, best: &mut [f64], i: usize, spent: usize, attributes: Attributes) {
        if i == Attribute::ALL.len() {
            best[spent] = best[spent].max(evaluate(options, &attributes));
            return;
        }
        let attribute = Attribute::ALL[i];
        let mut add = 0;
        while spent + add < best.len() && attributes.get(attribute) + add as f64 <= 99.0 {
            let mut next = attributes.clone();
            next.set(attribute, attributes.get(attribute) + add as f64);
            search(options, best, i + 1, spent + add, next);
            add += 1;
        }
    }
    let mut best = vec![f64::NEG_INFINITY; max_levels + 1];
    search(options, &mut best, 0, 0, options.attributes.clone());
    for n in 1..=max_levels {
        best[n] = best[n].max(best[n - 1]);
    }
    best
}

fn optimize(options: &OptimizeOptions) -> Option<er_calc::optimizer::OptimizationCurve> {
    optimize_attributes(options).unwrap()
}

// ---- getLevelUpCost

#[test]
fn matches_known_rune_costs() {
    assert_eq!(get_level_up_cost(1.0), 673.0);
    assert_eq!(get_level_up_cost(2.0), 689.0);
    assert_eq!(get_level_up_cost(3.0), 706.0);
}

// ---- getDefenseMultiplier

#[test]
fn is_continuous_between_0_1_and_0_9() {
    for ratio in [0.125, 1.0, 2.5, 8.0] {
        assert_digits(get_defense_multiplier(ratio - 1e-9), get_defense_multiplier(ratio), 4);
    }
    assert_eq!(get_defense_multiplier(0.0), 0.1);
    assert_digits(get_defense_multiplier(1.0), 0.4, 3);
    assert_close(get_defense_multiplier(2.5), 0.7);
    assert_eq!(get_defense_multiplier(100.0), 0.9);
}

#[test]
fn applies_motion_value_before_comparing_attack_to_defense() {
    let defense = Defense {
        defense: 100.0,
        negation: 20.0,
    };
    // 150 AR at 200% MV is 300 attack, 3x defense
    assert_close(
        get_damage_after_defense(150.0, &defense, 200.0),
        300.0 * get_defense_multiplier(3.0) * 0.8,
    );
    // The TS's default motion value, 100
    assert_close(
        get_damage_after_defense(150.0, &defense, 100.0),
        150.0 * get_defense_multiplier(1.5) * 0.8,
    );
}

// ---- getAttributeScaling

// get_attribute_scaling refuses a scaling rate that isn't finite, which would be a data bug: an
// overwritten rate (a number in attackElementCorrect, e.g. from a hit's own scaling) on a weapon
// with no scaling for that attribute to grow from
#[test]
fn is_finite_for_every_weapon_even_with_any_attributes_scaling_overwritten() {
    let attack_power_types: Vec<usize> = ALL_DAMAGE_TYPES.iter().chain(&ALL_STATUS_TYPES).copied().collect();
    let mut all_overwritten = ByType::default();
    for &attack_power_type in &attack_power_types {
        let mut by_attribute = ByAttribute::default();
        for attribute in Attribute::ALL {
            by_attribute.0[attribute as usize] = Some(Correct::Rate(1.0));
        }
        all_overwritten.0[attack_power_type] = Some(by_attribute);
    }
    let all_overwritten = Arc::new(CorrectTable(all_overwritten));
    let mut failures: Vec<String> = Vec::new();
    for weapon in &game_data().weapons {
        let overwritten = Weapon {
            attack_element_correct: all_overwritten.clone(),
            ..(**weapon).clone()
        };
        for upgrade_level in 0..=weapon.max_upgrade_level {
            for &attack_power_type in &attack_power_types {
                for attribute in Attribute::ALL {
                    for scaling_weapon in [&**weapon, &overwritten] {
                        if let Err(error) =
                            get_attribute_scaling(scaling_weapon, upgrade_level, attack_power_type, attribute)
                        {
                            failures.push(error.0);
                        }
                    }
                }
            }
        }
    }
    assert_eq!(failures, Vec::<String>::new());
}

// ---- optimizeAttributes

/// Optimizes from just below the requirements (so meeting them is part of the problem) and
/// compares the first 10 levels with brute force
fn finds_the_best_allocation(name: &str, objective: Objective, overrides: impl FnOnce(&mut OptimizeOptions)) {
    let weapon = weapon(name);
    let mut start = attributes(10.0, 10.0, 10.0, 10.0, 10.0);
    for attribute in Attribute::ALL {
        let requirement = weapon.requirements.requirement(attribute);
        if requirement != 0.0 {
            start.set(attribute, f64::max(8.0, requirement - 3.0));
        }
    }
    let upgrade_level = weapon.max_upgrade_level;
    let mut options = options(weapon, upgrade_level, start, objective);
    overrides(&mut options);

    let curve = optimize(&options).unwrap();
    let expected = brute_force(&options, 10);
    for n in 0..=10 {
        assert_digits(curve.values[n], expected[n], 6);
        assert_digits(
            evaluate(&options, &get_allocation(&curve.allocations, n).unwrap()),
            curve.values[n],
            6,
        );
    }
}

#[test]
fn finds_the_best_allocation_for_uchigatana_total_attack() {
    finds_the_best_allocation("Uchigatana", Objective::TotalAttack, |_| {});
}

#[test]
fn finds_the_best_allocation_for_heavy_greatsword_total_attack() {
    finds_the_best_allocation("Heavy Greatsword", Objective::TotalAttack, |o| o.two_handing = true);
}

#[test]
fn finds_the_best_allocation_for_quality_claymore_physical() {
    finds_the_best_allocation("Quality Claymore", Objective::DamageType(PHYSICAL), |o| {
        o.defenses = Some(defenses())
    });
}

#[test]
fn finds_the_best_allocation_for_sword_of_night_and_flame_total_attack() {
    finds_the_best_allocation("Sword of Night and Flame", Objective::TotalAttack, |o| {
        o.defenses = Some(defenses())
    });
}

#[test]
fn finds_the_best_allocation_for_sword_of_night_and_flame_fire() {
    finds_the_best_allocation("Sword of Night and Flame", Objective::DamageType(FIRE), |_| {});
}

#[test]
fn finds_the_best_allocation_for_rivers_of_blood_total_attack() {
    finds_the_best_allocation("Rivers of Blood", Objective::TotalAttack, |o| {
        o.defenses = Some(defenses())
    });
}

#[test]
fn finds_the_best_allocation_for_golden_order_flail_total_attack() {
    finds_the_best_allocation("Golden Order Flail", Objective::TotalAttack, |_| {});
}

#[test]
fn finds_the_best_allocation_for_fire_knights_fire_greatsword_total_attack() {
    finds_the_best_allocation("Fire Knight's Fire Greatsword", Objective::TotalAttack, |o| {
        o.defenses = Some(defenses());
        o.two_handing = true;
    });
}

#[test]
fn finds_the_best_allocation_for_madding_hand_total_attack() {
    finds_the_best_allocation("Madding Hand", Objective::TotalAttack, |o| {
        o.defenses = Some(defenses())
    });
}

#[test]
fn finds_the_best_allocation_for_bloody_helice_total_attack() {
    finds_the_best_allocation("Bloody Helice", Objective::TotalAttack, |o| {
        o.defenses = Some(defenses());
        o.motion_value = Some(160.0);
    });
}

#[test]
fn finds_the_best_allocation_for_glintstone_staff_spell_scaling() {
    finds_the_best_allocation("Glintstone Staff", Objective::SpellScaling, |_| {});
}

#[test]
fn finds_the_best_allocation_for_erdtree_seal_spell_scaling() {
    finds_the_best_allocation("Erdtree Seal", Objective::SpellScaling, |_| {});
}

#[test]
fn finds_the_best_allocation_for_flame_art_longsword_total_attack() {
    finds_the_best_allocation("Flame Art Longsword", Objective::TotalAttack, |o| {
        o.defenses = Some(defenses());
        o.bonus_attributes = with_bonus(Attribute::Fai, 5.0);
    });
}

#[test]
fn finds_the_best_allocation_at_every_level_for_a_two_attribute_weapon() {
    let mut options = options(
        weapon("Keen Uchigatana"),
        25,
        attributes(12.0, 15.0, 9.0, 8.0, 8.0),
        Objective::TotalAttack,
    );
    options.two_handing = true;
    options.defenses = Some(defenses());
    let curve = optimize(&options).unwrap();

    let mut expected = vec![f64::NEG_INFINITY; curve.values.len()];
    for str in 12..=99 {
        for dex in 15..=99 {
            let n = str - 12 + dex - 15;
            let leveled = Attributes {
                str: str as f64,
                dex: dex as f64,
                ..options.attributes.clone()
            };
            expected[n] = expected[n].max(evaluate(&options, &leveled));
        }
    }
    for n in 1..expected.len() {
        expected[n] = expected[n].max(expected[n - 1]);
    }

    assert_eq!(curve.values.len(), expected.len());
    for (n, &value) in curve.values.iter().enumerate() {
        assert_digits(value, expected[n], 6);
    }
}

// Stats that scale more than one damage type are fixed to each value in turn, and the rest are
// split into independent groups (optimizeSeparable)
fn finds_the_exact_best_allocation_with_defenses(name: &str, start: f64) {
    let weapon = weapon(name);
    let upgrade_level = weapon.max_upgrade_level;
    let level_attack = get_level_attack(&weapon, upgrade_level).unwrap();
    let scales = |attribute: Attribute| {
        ALL_DAMAGE_TYPES.iter().any(|&damage_type| {
            level_attack.0[damage_type].is_some_and(|attack| attack != 0.0 && !attack.is_nan())
                && get_attribute_scaling(&weapon, upgrade_level, damage_type, attribute).unwrap() > 0.0
        })
    };
    // Stats it doesn't scale with start at 99, so only the others are searched
    let mut start_attributes = no_bonus();
    for attribute in Attribute::ALL {
        start_attributes.set(attribute, if scales(attribute) { start } else { 99.0 });
    }
    let mut options = options(weapon.clone(), upgrade_level, start_attributes, Objective::TotalAttack);
    options.defenses = Some(defenses());
    let curve = optimize(&options).unwrap();
    assert!(curve.exact);
    let expected = brute_force(&options, curve.values.len() - 1);
    for (n, &value) in curve.values.iter().enumerate() {
        assert_digits(value, expected[n], 6);
    }
}

#[test]
fn finds_the_exact_best_allocation_at_every_level_for_flame_art_longsword_with_defenses() {
    finds_the_exact_best_allocation_with_defenses("Flame Art Longsword", 70.0);
}

#[test]
fn finds_the_exact_best_allocation_at_every_level_for_fire_longsword_with_defenses() {
    finds_the_exact_best_allocation_with_defenses("Fire Longsword", 60.0);
}

#[test]
fn finds_the_exact_best_allocation_at_every_level_for_rivers_of_blood_with_defenses() {
    finds_the_exact_best_allocation_with_defenses("Rivers of Blood", 70.0);
}

#[test]
fn finds_the_exact_best_allocation_at_every_level_for_bloodfiends_sacred_arm_with_defenses() {
    finds_the_exact_best_allocation_with_defenses("Bloodfiend's Sacred Arm", 80.0);
}

/// A build request with the optimizer tests' defaults (TS `{ ...defaults, ...overrides }`)
fn build_request(weapon: &Weapon, objective: Objective, limits: Limits) -> BuildRequest {
    BuildRequest {
        weapon: weapon.clone(),
        regular_upgrade_level: 25,
        two_handing: false,
        start_level: 9.0,
        current_level: None,
        attributes: attributes(14.0, 13.0, 9.0, 9.0, 7.0),
        class_attributes: None,
        bonus_attributes: no_bonus(),
        objective,
        defenses: None,
        motion_value: None,
        limits,
        meet_requirements: None,
        attack: None,
        physical_negation: None,
        enemy_hp: None,
        critical_effects: None,
        stance_damage_rate: None,
        hp_burn_damage_rate: None,
        enemy_types: None,
        scadutree_blessing_rate: None,
        offhand: None,
        buffs: None,
        fast: None,
        fixed_attributes: None,
        damage_by_type: None,
        dps_curve: None,
        no_respec: None,
        unavailable_reason: None,
        buff_note: None,
        skill_variant: None,
        row: None,
        equip_weight: None,
        catalyst: None,
        catalyst_upgrade_level: None,
        casting_requirements: None,
    }
}

// The optimizer reports its model's values, which must be the regular calculator's
#[test]
fn reports_the_regular_damage_calculators_value_at_every_level() {
    let physical_negation = ByPhysicalType {
        standard: 0.0,
        slash: 20.0,
        strike: -15.0,
        pierce: 35.0,
    };
    let mut requests: Vec<BuildRequest> = Vec::new();
    let mut add = |weapon: &Weapon, overrides: &dyn Fn(&mut BuildRequest)| {
        let mut request = build_request(weapon, Objective::TotalAttack, no_limits());
        overrides(&mut request);
        requests.push(request);
    };
    for (i, weapon) in game_data().weapons.iter().enumerate() {
        if i % 25 == 0 {
            add(weapon, &|r| {
                r.defenses = Some(defenses());
                r.physical_negation = Some(physical_negation);
            });
            add(weapon, &|r| r.objective = Objective::DamageType(FIRE));
            add(weapon, &|r| {
                r.defenses = Some(defenses());
                r.physical_negation = Some(physical_negation);
                r.fast = Some(true);
                r.limits = max_levels(30.0);
            });
        }
        if weapon.sorcery_tool.unwrap_or(false) || weapon.incantation_tool.unwrap_or(false) {
            add(weapon, &|r| r.objective = Objective::SpellScaling);
        }
    }
    for (name, attack_name, two_handing) in [
        ("Rellana's Twin Blades", "Charged R2", true),
        ("Bloodfiend's Arm", "R2", false),
        ("Madding Hand", "R1", false),
        ("Lizard Greatsword", "R2", true),
        ("Bloodfiend's Sacred Arm", "Jumping R2", false),
    ] {
        let weapon = weapon(name);
        let attack = get_attack_data(game_data(), &weapon, attack_name, two_handing, 0.5, false, None).unwrap();
        add(&weapon, &|r| {
            r.two_handing = two_handing;
            r.attack = Some(attack.clone());
            r.defenses = Some(defenses());
            r.physical_negation = Some(physical_negation);
        });
    }

    let mut checked = 0;
    for request in &requests {
        optimize_build(request, &mut |options| {
            let curve = optimize_attributes(options)?;
            if let Some(curve) = &curve {
                for (n, &value) in curve.values.iter().enumerate() {
                    let expected = evaluate(options, &get_allocation(&curve.allocations, n)?);
                    assert_digits(value, expected, 6);
                    checked += 1;
                }
            }
            Ok(curve)
        })
        .unwrap();
    }
    assert!(checked > 10000, "only {checked} checked");
}

#[test]
fn doesnt_apply_spell_scaling_to_non_catalysts() {
    let options = options(
        weapon("Uchigatana"),
        25,
        attributes(10.0, 10.0, 10.0, 10.0, 10.0),
        Objective::SpellScaling,
    );
    assert!(optimize(&options).is_none());
}

// ---- applyLimits

/// A requirement jump at level 5, then diminishing returns (maxing out at level 11)
const VALUES: [f64; 14] = [
    100.0, 100.0, 100.0, 100.0, 100.0, 160.0, 170.0, 178.0, 184.0, 188.0, 190.0, 191.0, 191.0, 191.0,
];

fn limits(set: impl FnOnce(&mut Limits)) -> Limits {
    let mut limits = no_limits();
    set(&mut limits);
    limits
}

/// TS applyLimits with the owned level left to its default (the start level)
fn apply(values: &[f64], limits: &Limits) -> LimitResult {
    apply_limits(values, 50.0, limits, None, None)
}

#[track_caller]
fn assert_stop(result: LimitResult, levels: usize, reason: LimitReason) {
    assert_eq!((result.levels, result.reason), (levels, reason));
}

#[test]
fn stops_at_the_level_limit() {
    assert_stop(apply(&VALUES, &max_levels(7.0)), 7, LimitReason::MaxLevels);
}

#[test]
fn doesnt_spend_levels_that_dont_help() {
    assert_stop(apply(&VALUES, &no_limits()), 11, LimitReason::MaxedOut);
    assert_eq!(apply(&VALUES, &max_levels(3.0)).levels, 0);
}

#[test]
fn judges_a_requirement_jump_by_its_average_gain() {
    // 60 AR over 5 levels is 12/level, so it's worth it at a minimum of 10.5/level
    assert_stop(
        apply(&VALUES, &limits(|l| l.min_gain_per_level = Some(10.5))),
        5,
        LimitReason::MinGainPerLevel,
    );
    assert_eq!(apply(&VALUES, &limits(|l| l.min_gain_per_level = Some(7.0))).levels, 7);
}

#[test]
fn supports_relative_gain_limits() {
    // 170 -> 178 is 4.7%, 178 -> 184 is 3.4%
    assert_stop(
        apply(&VALUES, &limits(|l| l.min_relative_gain_per_level = Some(4.0))),
        7,
        LimitReason::MinRelativeGainPerLevel,
    );
}

#[test]
fn reports_no_further_gain_when_maxed_out_before_a_limit_applies() {
    let flat = [100.0, 110.0, 120.0, 125.0, 125.0, 125.0];
    assert_stop(
        apply(&flat, &limits(|l| l.min_gain_per_level = Some(1.0))),
        3,
        LimitReason::MaxedOut,
    );
    assert_stop(
        apply(&flat, &limits(|l| l.rune_budget = Some(1e9))),
        3,
        LimitReason::MaxedOut,
    );
}

#[test]
fn stops_within_the_rune_budget() {
    // Levels 50 -> 57 cost a little under 150,000 runes, and 50 -> 58 a little over
    let mut costs = vec![0.0];
    for level in 50..60 {
        costs.push(costs.last().unwrap() + get_level_up_cost(level as f64));
    }
    let budget = (costs[7] + costs[8]) / 2.0;
    let result = apply(&VALUES, &limits(|l| l.rune_budget = Some(budget)));
    assert_stop(result, 7, LimitReason::RuneBudget);
    assert_eq!(result.runes, costs[7]);
}

#[test]
fn stops_once_the_target_value_is_reached() {
    assert_stop(
        apply(&VALUES, &limits(|l| l.target_value = Some(175.0))),
        7,
        LimitReason::TargetValue,
    );
    // An unreachable target doesn't stop anything
    assert_stop(
        apply(&VALUES, &limits(|l| l.target_value = Some(500.0))),
        11,
        LimitReason::MaxedOut,
    );
}

// ---- applyLimits potential

/// 1% potential is 1 point
const RANGE: PotentialRange = PotentialRange { min: 91.0, max: 191.0 };

#[test]
fn stops_once_the_target_potential_is_reached() {
    // 79% is 170, at level 6
    let target = limits(|l| l.target_potential = Some(79.0));
    assert_stop(
        apply_limits(&VALUES, 50.0, &target, Some(50.0), Some(&RANGE)),
        6,
        LimitReason::TargetPotential,
    );
    // Without a range it doesn't apply
    assert_eq!(apply(&VALUES, &target).levels, 11);
}

#[test]
fn stops_when_the_potential_left_per_level_falls_below_the_minimum() {
    // Left per level: 91/11 = 8.3 at 0 (a hull point, past the dip before the jump), 31/6 = 5.2
    // at 5, 21/5 = 4.2 at 6, 13/4 = 3.25 at 7, 7/3 = 2.3 at 8
    let stop = |min: f64| {
        apply_limits(
            &VALUES,
            50.0,
            &limits(|l| l.min_potential_per_remaining_level = Some(min)),
            Some(50.0),
            Some(&RANGE),
        )
    };
    assert_stop(stop(9.0), 0, LimitReason::MinPotentialPerRemainingLevel);
    assert_stop(stop(5.0), 6, LimitReason::MinPotentialPerRemainingLevel);
    assert_stop(stop(3.0), 8, LimitReason::MinPotentialPerRemainingLevel);
    assert_stop(stop(0.1), 11, LimitReason::MaxedOut);
}

// ---- getBreakdown

fn adds_up_to_the_objective(name: &str, objective: Objective, overrides: impl FnOnce(&mut OptimizeOptions)) {
    let weapon = weapon(name);
    let upgrade_level = weapon.max_upgrade_level;
    let mut options = options(
        weapon,
        upgrade_level,
        attributes(30.0, 30.0, 30.0, 30.0, 30.0),
        objective,
    );
    overrides(&mut options);
    let rows = get_breakdown(&options, &options.attributes).unwrap();
    for row in &rows {
        let sum = row.attributes.entries().fold(row.base, |sum, (_, &value)| sum + value);
        assert_digits(sum, row.total, 9);
    }
    // Spell scaling is the best school; AR objectives are the sum over damage types
    let value = if objective == Objective::SpellScaling {
        rows.iter().map(|row| row.total).fold(f64::NEG_INFINITY, f64::max)
    } else {
        rows.iter().fold(0.0, |sum, row| sum + row.damage.unwrap_or(row.total))
    };
    assert_digits(value, evaluate(&options, &options.attributes), 9);
}

#[test]
fn adds_up_to_the_objective_for_sword_of_night_and_flame_total_attack() {
    adds_up_to_the_objective("Sword of Night and Flame", Objective::TotalAttack, |o| {
        o.defenses = Some(defenses());
        o.two_handing = true;
    });
}

#[test]
fn adds_up_to_the_objective_for_heavy_greatsword_total_attack() {
    adds_up_to_the_objective("Heavy Greatsword", Objective::TotalAttack, |o| {
        o.attributes = attributes(10.0, 10.0, 10.0, 10.0, 10.0)
    });
}

#[test]
fn adds_up_to_the_objective_for_erdtree_seal_spell_scaling() {
    adds_up_to_the_objective("Erdtree Seal", Objective::SpellScaling, |o| {
        o.bonus_attributes = with_bonus(Attribute::Fai, 5.0)
    });
}

#[test]
fn shows_every_damage_type_when_maximizing_one_of_them() {
    let mut options = options(
        weapon("Sword of Night and Flame"),
        10,
        attributes(30.0, 30.0, 30.0, 30.0, 30.0),
        Objective::DamageType(FIRE),
    );
    options.defenses = Some(defenses());
    let rows = get_breakdown(&options, &options.attributes).unwrap();
    let damage_types: Vec<usize> = rows.iter().map(|row| row.damage_type).collect();
    assert_eq!(damage_types, [PHYSICAL, MAGIC, FIRE]);
    let maximized: Vec<_> = rows.iter().filter(|row| row.maximized).collect();
    assert_eq!(maximized.len(), 1);
    assert_digits(maximized[0].damage.unwrap(), evaluate(&options, &options.attributes), 9);
}

#[test]
fn shows_the_requirement_penalty() {
    let weapon = weapon("Heavy Greatsword");
    let wretch = attributes(10.0, 10.0, 10.0, 10.0, 10.0);
    let options = options(weapon.clone(), 25, wretch.clone(), Objective::TotalAttack);
    let rows = get_breakdown(&options, &wretch).unwrap();
    let physical = &rows[0];
    assert!(physical.penalized);
    assert_close(
        physical.base,
        get_level_attack(&weapon, 25).unwrap().0[PHYSICAL].unwrap() * 0.6,
    );
    assert_eq!(physical.attributes, ByAttribute::default());
}

// ---- optimizeBuild

/// The describe's request: Sword of Night and Flame for magic, at most 30 levels
fn request() -> BuildRequest {
    build_request(
        &weapon("Sword of Night and Flame"),
        Objective::DamageType(MAGIC),
        max_levels(30.0),
    )
}

fn build(request: &BuildRequest) -> BuildResult {
    optimize_build(request, &mut |options| optimize_attributes(options)).unwrap()
}

/// The sum of the leveled damage attributes, less the Vagabond's 52
fn damage_levels(result: &BuildResult) -> f64 {
    Attribute::ALL.iter().map(|&a| result.attributes.get(a)).sum::<f64>() - 52.0
}

#[test]
fn gives_a_not_applicable_result_for_a_request_that_throws_without_calculating_again() {
    // An overwritten Arcane scaling rate with no Arcane scaling to grow from is a data bug
    let request = request();
    let weapon = &request.weapon;
    let mut correct = (*weapon.attack_element_correct).clone();
    correct.0 .0[MAGIC].as_mut().unwrap().0[Attribute::Arc as usize] = Some(Correct::Rate(1.0));
    let mut broken = Weapon {
        attack_element_correct: Arc::new(correct),
        ..weapon.clone()
    };
    // TS sets `attributeScalingRates: undefined` at the top level (no rates there); Rust's
    // override can't hold a key without a value, so it holds rates with no Arcane one, which
    // reads the same for Arcane (the fallback to the level scalings, 0/0)
    broken.level_overrides.insert(
        weapon.max_upgrade_level,
        WeaponLevelOverride {
            attribute_scaling_rates: Some(ByAttribute::default()),
            ..WeaponLevelOverride::default()
        },
    );
    let broken_request = BuildRequest {
        weapon: broken,
        row: Some(Row {
            id: "row".into(),
            name: "Row".into(),
        }),
        ..request.clone()
    };
    let error = optimize_build(&broken_request, &mut |options| optimize_attributes(options)).unwrap_err();
    assert!(error.0.contains("no finite arc scaling"), "{error}");
    let result = get_error_result(&broken_request, &CalcError("no finite arc scaling".into()));
    assert_eq!(result.weapon_name, weapon.name);
    assert_eq!(result.row, broken_request.row);
    assert!(!result.applicable);
    assert_eq!(
        result.unavailable_reason.as_deref(),
        Some("Calculation error: no finite arc scaling")
    );
    assert_eq!(result.final_level, request.start_level);
}

#[test]
fn levels_to_meet_requirements_first_when_asked() {
    let result = build(&BuildRequest {
        meet_requirements: Some(true),
        ..request()
    });
    assert_eq!(result.ineffective_attributes, []);
    // Fire scaling needs Faith 24, which doesn't help magic damage
    assert!(result.attributes.fai >= 24.0);
    assert_eq!(result.levels, 30.0);
    assert_eq!(result.final_level, 39.0);
}

#[test]
fn gives_the_no_respec_paths_end_when_asked() {
    let best = build(&request());
    let path = build(&BuildRequest {
        no_respec: Some(true),
        ..request()
    });
    assert!(best.best_value.is_none() && best.best_attributes.is_none());
    assert_eq!(Some(path.final_value), best.path_final_value);
    assert_eq!(path.best_value, Some(best.final_value));
    assert_eq!(path.best_attributes.as_ref(), Some(&best.attributes));
    assert_eq!(path.levels, best.levels);
    assert_eq!(damage_levels(&path), damage_levels(&best));
    assert!(path.final_value <= best.final_value);
    // Fast mode has no path, so the best stats
    let fast = build(&BuildRequest {
        no_respec: Some(true),
        fast: Some(true),
        ..request()
    });
    assert!(fast.best_value.is_none());
}

#[test]
fn works_out_fixed_attributes_without_the_optimizer_or_gaining_levels() {
    let request = request();
    let optimized = build(&BuildRequest {
        meet_requirements: Some(true),
        ..request.clone()
    });
    let fixed = optimize_build(
        &BuildRequest {
            meet_requirements: Some(true),
            start_level: optimized.final_level,
            current_level: Some(request.start_level),
            attributes: optimized.attributes.clone(),
            fixed_attributes: Some(true),
            ..request.clone()
        },
        &mut |_| panic!("optimizer called"),
    )
    .unwrap();
    assert_eq!(fixed.attributes, optimized.attributes);
    assert_digits(fixed.final_value, optimized.final_value, 9);
    assert_eq!(fixed.final_level, optimized.final_level);
    assert_eq!(fixed.levels, optimized.levels);
    assert_eq!(fixed.runes, optimized.runes);
    assert_eq!(fixed.curve.values.len(), 1);

    // Requirements aren't met for it: Faith stays at 9
    let unmet = build(&BuildRequest {
        meet_requirements: Some(true),
        fixed_attributes: Some(true),
        ..request.clone()
    });
    assert_eq!(unmet.attributes, request.attributes);
    assert!(unmet.ineffective_attributes.contains(&Attribute::Fai));
    assert_eq!(unmet.levels, 0.0);
}

#[test]
fn can_ignore_requirements_that_dont_help_the_objective() {
    let result = build(&BuildRequest {
        meet_requirements: Some(false),
        ..request()
    });
    assert_eq!(result.attributes.fai, 9.0);
    assert!(result.ineffective_attributes.contains(&Attribute::Fai));
}

#[test]
fn counts_two_handing_strength_when_meeting_requirements() {
    // Requirements are 12 Str, 12 Dex, 24 Int, 24 Fai. Two handed, 10 Str counts as 15.
    let result = build(&BuildRequest {
        weapon: (*weapon("Sword of Night and Flame")).clone(),
        two_handing: true,
        start_level: 1.0,
        attributes: attributes(10.0, 10.0, 10.0, 10.0, 10.0),
        objective: Objective::TotalAttack,
        limits: max_levels(30.0),
        meet_requirements: Some(true),
        ..request()
    });
    assert_eq!(result.levels, 30.0);
    assert_eq!(result.attributes, attributes(10.0, 12.0, 24.0, 24.0, 10.0));
    assert_eq!(result.effective_attributes.str, 15.0);
    // The curve starts after the levels spent meeting requirements
    assert_eq!(result.curve.start_level, 31.0);
    // Jest's default 2 digits: the final value is rounded (618.11), the curve isn't
    assert_digits(result.curve.values[0], result.final_value, 2);
}

#[test]
fn starts_from_planned_stats_above_the_current_level() {
    let vagabond = attributes(14.0, 13.0, 9.0, 9.0, 7.0);
    let base = BuildRequest {
        weapon: (*weapon("Uchigatana")).clone(),
        attributes: vagabond,
        objective: Objective::TotalAttack,
        // The plan has 10 more Vigor than the current level 9 character
        start_level: 19.0,
        current_level: Some(9.0),
        ..request()
    };
    // A limit of 30 levels from the current level is 20 from the plan
    let result = build(&BuildRequest {
        limits: max_levels(20.0),
        ..base.clone()
    });
    assert_eq!(result.levels, 30.0);
    assert_eq!(result.final_level, 39.0);
    assert_eq!(result.curve.start_level, 19.0);
    assert_eq!(damage_levels(&result), 20.0);
    assert_eq!(
        Some(result.runes),
        get_cumulative_level_up_costs(9.0, 30, None).last().copied()
    );

    // The rune budget includes the levels for the plan too
    let budget = build(&BuildRequest {
        limits: limits(|l| l.rune_budget = Some(result.runes)),
        ..base
    });
    assert_eq!(budget.levels, 30.0);
}

#[test]
fn spends_levels_freed_by_a_respec_without_runes() {
    let result = build(&BuildRequest {
        weapon: (*weapon("Uchigatana")).clone(),
        attributes: attributes(14.0, 13.0, 9.0, 9.0, 7.0),
        objective: Objective::TotalAttack,
        // The plan respecs 5 levels out of Vigor, back to level 4
        start_level: 4.0,
        current_level: Some(9.0),
        limits: max_levels(5.0),
        ..request()
    });
    assert_eq!(result.final_level, 9.0);
    assert_eq!(result.levels, 0.0);
    assert_eq!(result.runes, 0.0);
    assert_eq!(damage_levels(&result), 5.0);
}

#[test]
fn reports_status_buildup_with_the_final_stats() {
    let result = build(&BuildRequest {
        weapon: (*weapon("Rivers of Blood")).clone(),
        attributes: attributes(12.0, 18.0, 9.0, 9.0, 20.0),
        objective: Objective::TotalAttack,
        ..request()
    });
    let types: Vec<usize> = result.status_buildup.entries().map(|(t, _)| t).collect();
    assert_eq!(types, [BLEED]);
    // Rivers of Blood's bleed scales with Arcane
    let attack = get_weapon_attack(
        &weapon("Rivers of Blood"),
        &WeaponAttackOptions {
            attributes: result.attributes.clone(),
            two_handing: Some(false),
            no_two_handing_scaling: None,
            upgrade_level: 10,
            base_attack: None,
        },
    )
    .unwrap();
    assert_close(
        result.status_buildup.0[BLEED].unwrap(),
        attack.attack_power.0[BLEED].unwrap(),
    );
}

#[test]
fn puts_0_potential_at_the_requirements_as_two_handing_and_bonus_stats_meet_them() {
    let wretch = attributes(10.0, 10.0, 10.0, 10.0, 10.0);
    let base = BuildRequest {
        start_level: 1.0,
        attributes: wretch.clone(),
        class_attributes: Some(wretch),
        objective: Objective::TotalAttack,
        limits: max_levels(0.0),
        meet_requirements: Some(true),
        ..request()
    };
    // Two handed, 10 Str counts as 15, past the 12 required
    let two_handed = build(&BuildRequest {
        two_handing: true,
        ..base.clone()
    });
    assert_eq!(two_handed.attributes.str, 10.0);
    // Jest's default 2 digits: 0 isn't reached exactly (5e-16)
    assert_digits(two_handed.potential.unwrap(), 0.0, 2);
    // +5 Int from a talisman means 19 leveled Int meets the 24 required
    let bonus = build(&BuildRequest {
        bonus_attributes: with_bonus(Attribute::Int, 5.0),
        ..base
    });
    assert_eq!(bonus.attributes.int, 19.0);
    assert_digits(bonus.potential.unwrap(), 0.0, 2);
}

#[test]
fn takes_required_levels_even_past_the_level_limit() {
    let result = build(&BuildRequest {
        limits: max_levels(5.0),
        meet_requirements: Some(true),
        ..request()
    });
    assert_eq!(result.ineffective_attributes, []);
    assert!(result.levels > 5.0);
    assert_eq!(result.reason, LimitReason::MaxLevels);
}

// ---- startingClasses

#[test]
fn match_the_starting_levels_in_the_game_data() {
    use StartingClassName::*;
    // Levels from CharaInitParam rows 3000-3011
    let levels = [
        (Vagabond, 9.0),
        (Warrior, 8.0),
        (Hero, 7.0),
        (Bandit, 5.0),
        (Astrologer, 6.0),
        (Prophet, 7.0),
        (Samurai, 9.0),
        (Prisoner, 9.0),
        (Confessor, 10.0),
        (Wretch, 1.0),
        (IdusKnight, 7.0),
        (HeavyKnight, 10.0),
    ];
    for (name, level) in levels {
        assert_eq!(get_character_level(&name.stats()), level, "{name:?}");
    }
}

// The hits' damage by type is worked out only when the request asks
#[test]
fn hit_damage_by_type_splits_each_hit() {
    let weapon = weapon("Fire Longsword");
    let attack = get_attack_data(game_data(), &weapon, "R1", false, 0.5, false, None).unwrap();
    let mut request = build_request(&weapon, Objective::TotalAttack, no_limits());
    request.attack = Some(attack);
    request.defenses = Some(defenses());
    request.fixed_attributes = Some(true);

    let result = optimize_build(&request, &mut |options| optimize_attributes(options)).unwrap();
    for hit in result.attack_steps.iter().flatten().flatten() {
        assert!(hit.damage_by_type.is_none());
    }

    request.damage_by_type = Some(true);
    let result = optimize_build(&request, &mut |options| optimize_attributes(options)).unwrap();
    let mut checked = 0;
    for hit in result.attack_steps.as_ref().unwrap().iter().flatten() {
        let by_type = hit.damage_by_type.as_ref().expect("damage by type");
        let mut floored = 0.0;
        let mut sum = 0.0;
        for (damage_type, &damage) in by_type.entries() {
            assert!(ALL_DAMAGE_TYPES.contains(&damage_type) && damage > 0.0);
            floored += damage.floor();
            sum += damage;
        }
        assert!(floored <= hit.damage && hit.damage <= sum + 1e-6, "{floored} {} {sum}", hit.damage);
        checked += 1;
    }
    assert!(checked > 0);
    let types: Vec<_> = result.attack_steps.unwrap()[0][0]
        .damage_by_type
        .as_ref()
        .unwrap()
        .entries()
        .map(|(t, _)| t)
        .collect();
    assert_eq!(types, vec![PHYSICAL, FIRE]);
}

// Types that only a buff or flat attack deals are in the split too
#[test]
fn hit_damage_by_type_includes_buff_only_types() {
    let weapon = weapon("Uchigatana");
    let attack = get_attack_data(game_data(), &weapon, "R1", false, 0.5, false, None).unwrap();
    let mut request = build_request(&weapon, Objective::TotalAttack, no_limits());
    request.attack = Some(attack);
    request.defenses = Some(defenses());
    request.fixed_attributes = Some(true);
    request.damage_by_type = Some(true);
    // (a flat fire attack, like a grease's)
    let mut flat = vec![None; 12];
    flat[FIRE] = Some(85.0);
    request.buffs = Some(vec![er_calc::optimizer::build::buffs::BuffEffect {
        flat: Some(flat),
        ..Default::default()
    }]);

    let result = optimize_build(&request, &mut |options| optimize_attributes(options)).unwrap();
    for hit in result.attack_steps.as_ref().unwrap().iter().flatten() {
        let by_type = hit.damage_by_type.as_ref().expect("damage by type");
        assert!(by_type.0[FIRE].is_some_and(|d| d > 0.0), "{by_type:?}");
        let floored: f64 = by_type.entries().map(|(_, &d)| d.floor()).sum();
        let sum: f64 = by_type.entries().map(|(_, &d)| d).sum();
        assert!(floored <= hit.damage && hit.damage <= sum + 1e-6, "{floored} {} {sum}", hit.damage);
    }
}
