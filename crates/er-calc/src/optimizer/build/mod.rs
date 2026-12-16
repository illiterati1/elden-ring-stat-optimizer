//! ← src/optimizer/build.ts: optimizeBuild, where to put levels for one weapon (and a chosen
//! attack), and everything shown with the result.
//!
//! The TS keys some maps by hit object (each hit's damage as the optimizer has it); here hits are
//! indices (step, hit), which stay the same through the attack's copies (the result attack only
//! changes hits' stance and status power).

pub mod attack;
pub mod buffs;
pub mod weapons;

use std::num::NonZeroU8;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use super::allocations::{
    get_allocation, get_allocation_count, pack_allocations, slice_allocations, PackedAllocations,
};
use super::defense::{ByPhysicalType, Defenses};
use super::limits::{apply_limits, LimitReason, Limits, PotentialRange};
use super::runes::{get_cumulative_level_up_costs, MAX_CHARACTER_LEVEL};
use super::{
    evaluate_objective, get_attack_scaling, get_breakdown, get_effective_attributes, get_hit_damage, get_hit_damage_with, AttackHit,
    BreakdownRow, Objective, OptimizationCurve, OptimizeOptions, ScalingSource, MAX_ATTRIBUTE_VALUE,
};
use crate::attack_power::{AttackPowerType, ByType, ALL_DAMAGE_TYPES, ALL_STATUS_TYPES};
use crate::attributes::{Attribute, Attributes, ByAttribute};
use crate::calculator::{
    adjust_attributes_for_two_handing, get_weapon_attack, CalcError, WeaponAttackOptions, WeaponAttackResult,
};
use crate::js::{self, js_max, js_min, js_number_string, js_round};
use crate::weapon::{get_enemy_type_rate, weapon_type, EnemyType, Weapon};

use attack::{
    add_status, apply_critical_effects, get_attack_dps, get_attack_hp_damage, get_attack_stamina,
    get_attack_stamina_per_second, get_attack_stance, get_attack_stance_per_second, get_attack_status,
    get_attack_status_per_second, get_attack_steps, get_repeated_steps_with, get_status_buildup, get_tick_count,
    get_upkeep_at_dex, truthy, with_first_step_marked, with_stance_hold, AttackData, AttackDataHit, AttackResultHit,
    CriticalEffects, HitHpDamage, HpDamage, StatusBuildup, StepTimes, TypeArray, STANCE_ATTACK_CATEGORY,
};
use buffs::{
    apply_enemy_types, apply_equip_weight, apply_hp_damage_buffs, apply_stance_buffs, buff_applies_to,
    get_active_buff_names, get_attack_rates, BuffEffect, Hand,
};
use weapons::{
    align_weapon, get_base_attack_rate, get_level_scalings, get_spell_buff_weapon, get_weapon_upgrade_level,
    with_buff_status, with_scaling_bonus, MAX_REGULAR_UPGRADE_LEVEL,
};

/// `values?.[i]` of an array by attack power type
pub(crate) fn at(values: &TypeArray, i: usize) -> Option<f64> {
    values.as_ref()?.get(i).copied().flatten()
}

/// An optional flag's truthiness
pub(crate) fn is(flag: Option<bool>) -> bool {
    flag == Some(true)
}

/// JS `Math.min(a, b)`
pub(crate) fn js_min2(a: f64, b: f64) -> f64 {
    js_min([a, b])
}

/// JS `Math.max(a, b)`
pub(crate) fn js_max2(a: f64, b: f64) -> f64 {
    js_max([a, b])
}

/// Finds the best attributes at every level, e.g. optimize_attributes or a cached version of it
pub type CurveFinder<'a> = &'a mut dyn FnMut(&OptimizeOptions) -> Result<Option<OptimizationCurve>, CalcError>;

/// A weapon named by its full name (Weapon `name`), written as the bare name: request building's
/// requests name their weapons, and the page joins them with its own weapon objects
#[derive(Clone, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(transparent)]
pub struct WeaponRef(pub String);

/// The off hand weapon for a powerstance attack's left hand hits
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offhand<W = Weapon> {
    pub weapon: W,
    pub regular_upgrade_level: u8,
    pub stance_base: f64,
}

/// Which version of a weapon's fixed skill a result is for
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct SkillVariant {
    pub label: String,
    pub short: String,
}

/// Which table row a request is for
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Row {
    pub id: String,
    pub name: String,
}

/// What to optimize for one weapon (TS `BuildRequest`). The optimizer's have the weapons
/// themselves; request building's name them (`BuildRequest<WeaponRef>`). Fields the TS leaves out
/// (`undefined`) are left out when written.
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildRequest<W = Weapon> {
    pub weapon: W,
    pub regular_upgrade_level: u8,
    pub two_handing: bool,
    pub start_level: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_level: Option<f64>,
    pub attributes: Attributes,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class_attributes: Option<Attributes>,
    pub bonus_attributes: Attributes,
    pub objective: Objective,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub defenses: Option<Defenses>,
    #[serde(
        default,
        deserialize_with = "js::opt_number",
        skip_serializing_if = "Option::is_none"
    )]
    pub motion_value: Option<f64>,
    pub limits: Limits,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub meet_requirements: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack: Option<AttackData>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub physical_negation: Option<ByPhysicalType>,
    #[serde(
        default,
        deserialize_with = "js::opt_number",
        skip_serializing_if = "Option::is_none"
    )]
    pub enemy_hp: Option<f64>,
    #[serde(
        default,
        deserialize_with = "js::opt_js_object",
        skip_serializing_if = "Option::is_none"
    )]
    pub critical_effects: Option<CriticalEffects>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stance_damage_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp_burn_damage_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enemy_types: Option<Vec<EnemyType>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scadutree_blessing_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offhand: Option<Offhand<W>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buffs: Option<Vec<BuffEffect>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fast: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixed_attributes: Option<bool>,
    /// Also give each hit's damage by type (AttackResultHit damageByType)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub damage_by_type: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dps_curve: Option<bool>,
    /// The result's stats and value are the no-respec path's end (curve.path), if it has one
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_respec: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buff_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_variant: Option<SkillVariant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<Row>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub equip_weight: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalyst: Option<W>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalyst_upgrade_level: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub casting_requirements: Option<ByAttribute<NonZeroU8>>,
}

impl<W> BuildRequest<W> {
    /// The same request with each weapon (its own, the off hand's and the catalyst) mapped
    pub fn map_weapons<V, E>(self, mut map: impl FnMut(W) -> Result<V, E>) -> Result<BuildRequest<V>, E> {
        // Destructured, so a new field can't be left out unnoticed
        let BuildRequest {
            weapon,
            regular_upgrade_level,
            two_handing,
            start_level,
            current_level,
            attributes,
            class_attributes,
            bonus_attributes,
            objective,
            defenses,
            motion_value,
            limits,
            meet_requirements,
            attack,
            physical_negation,
            enemy_hp,
            critical_effects,
            stance_damage_rate,
            hp_burn_damage_rate,
            enemy_types,
            scadutree_blessing_rate,
            offhand,
            buffs,
            fast,
            fixed_attributes,
            damage_by_type,
            dps_curve,
            no_respec,
            unavailable_reason,
            buff_note,
            skill_variant,
            row,
            equip_weight,
            catalyst,
            catalyst_upgrade_level,
            casting_requirements,
        } = self;
        Ok(BuildRequest {
            weapon: map(weapon)?,
            offhand: match offhand {
                Some(Offhand {
                    weapon,
                    regular_upgrade_level,
                    stance_base,
                }) => Some(Offhand {
                    weapon: map(weapon)?,
                    regular_upgrade_level,
                    stance_base,
                }),
                None => None,
            },
            catalyst: catalyst.map(&mut map).transpose()?,
            regular_upgrade_level,
            two_handing,
            start_level,
            current_level,
            attributes,
            class_attributes,
            bonus_attributes,
            objective,
            defenses,
            motion_value,
            limits,
            meet_requirements,
            attack,
            physical_negation,
            enemy_hp,
            critical_effects,
            stance_damage_rate,
            hp_burn_damage_rate,
            enemy_types,
            scadutree_blessing_rate,
            buffs,
            fast,
            fixed_attributes,
            damage_by_type,
            dps_curve,
            no_respec,
            unavailable_reason,
            buff_note,
            skill_variant,
            row,
            equip_weight,
            catalyst_upgrade_level,
            casting_requirements,
        })
    }
}

/// The best value achievable at each character level (TS `ValueCurve`)
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValueCurve {
    pub start_level: f64,
    pub values: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allocations: Option<PackedAllocations>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dps: Option<Vec<f64>>,
    /// The no-respec path (each stat only rises) next to the optimum; None in fast mode and with
    /// fixed attributes
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<ValueCurvePath>,
}

/// A ValueCurve's no-respec path
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ValueCurvePath {
    /// Like ValueCurve.values: hp damage added, rounded to 0.01
    pub values: Vec<f64>,
    /// Sliced like ValueCurve.allocations
    pub allocations: PackedAllocations,
}

/// The shown status at the leveled Arcane values where it bends (BuildResult statusByArcane)
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusByArcane {
    pub arcane: Vec<f64>,
    pub buildup: ByType<Vec<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub per_second: Option<ByType<Vec<f64>>>,
}

/// One weapon's optimized build (TS `BuildResult`)
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildResult {
    pub weapon_name: String,
    pub url: Option<String>,
    pub applicable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unavailable_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buff_note: Option<String>,
    pub exact: bool,
    pub start_value: f64,
    pub final_value: f64,
    /// As final_value, but at the no-respec path's allocation for the same levels
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path_final_value: Option<f64>,
    /// With no_respec, final_value and attributes for the best stats at the same levels
    #[serde(skip_serializing_if = "Option::is_none")]
    pub best_value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub best_attributes: Option<Attributes>,
    pub curve: ValueCurve,
    pub levels: f64,
    pub final_level: f64,
    pub runes: f64,
    pub reason: LimitReason,
    pub attributes: Attributes,
    pub effective_attributes: Attributes,
    pub ineffective_attributes: Vec<Attribute>,
    pub requirements: ByAttribute<NonZeroU8>,
    pub breakdown: Vec<BreakdownRow>,
    pub status_buildup: StatusBuildup,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_steps: Option<Vec<Vec<AttackResultHit>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_buffs: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_stance: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_stamina: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_dps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_stance_per_second: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_stamina_per_second: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_step_times: Option<Vec<StepTimes>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_repeat_from: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_status_per_second: Option<StatusBuildup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uncounted_hp_damage: Option<HpDamage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fixed_skill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_requirements_unmet: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_variant: Option<SkillVariant>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub row: Option<Row>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hp_damage: Option<HitHpDamage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub menu_attack_power: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attack_status: Option<StatusBuildup>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status_by_arcane: Option<StatusByArcane>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub potential: Option<f64>,
    /// The values at 0% and 100% potential, on the curve values' footing (HP damage included), so
    /// the potential at each level can be charted
    #[serde(skip_serializing_if = "Option::is_none")]
    pub potential_range: Option<PotentialRange>,
    pub scaling: ByAttribute<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mixed_scaling: Option<ByAttribute<Vec<ScalingSource>>>,
}

/// A curve of just the value with the attributes given, for fixed attributes
fn evaluate_curve(options: &OptimizeOptions) -> Result<Option<OptimizationCurve>, CalcError> {
    let Some(value) = evaluate_objective(options, &options.attributes)? else {
        return Ok(None);
    };
    Ok(Some(OptimizationCurve {
        values: vec![value],
        allocations: pack_allocations(std::slice::from_ref(&options.attributes))?,
        exact: true,
        levels: None,
        path: None,
    }))
}

/// @returns the lowest leveled attributes at or above the given ones that meet the weapon's
/// requirements, taking bonuses and two handing into account
fn get_required_attributes(
    weapon: &Weapon,
    two_handing: bool,
    attributes: &Attributes,
    bonus_attributes: &Attributes,
) -> Attributes {
    let mut required = attributes.clone();
    for attribute in Attribute::ALL {
        let requirement = weapon.requirements.requirement(attribute);
        let meets_requirement = |required: &Attributes| {
            adjust_attributes_for_two_handing(
                weapon,
                &get_effective_attributes(required, bonus_attributes),
                two_handing,
            )
            .get(attribute)
                >= requirement
        };
        while required.get(attribute) < 99.0 && !meets_requirement(&required) {
            required.set(attribute, required.get(attribute) + 1.0);
        }
    }
    required
}

/// @returns the breakdown with weapon buffs' attack power added to each damage type's, and a row
/// of the buff's alone for a damage type the weapon doesn't have
fn add_buff_attack(rows: Vec<BreakdownRow>, buff_attack_power: &ByType<f64>) -> Vec<BreakdownRow> {
    let mut result: Vec<BreakdownRow> = rows
        .into_iter()
        .map(|mut row| {
            if let Some(buff) = buff_attack_power.0[row.damage_type].filter(|&b| truthy(b)) {
                row.buff = Some(buff);
                row.total += buff;
            }
            row
        })
        .collect();
    for (damage_type, &buff) in buff_attack_power.entries() {
        if truthy(buff) && !result.iter().any(|row| row.damage_type == damage_type) {
            result.push(BreakdownRow {
                damage_type,
                base: 0.0,
                attributes: ByAttribute::default(),
                penalized: false,
                buff: Some(buff),
                total: buff,
                damage: None,
                maximized: false,
                flat_only: Some(true),
            });
        }
    }
    result.sort_by_key(|row| row.damage_type);
    result
}

/// Attribute values from 2 to 97 where a CalcCorrectGraph's slope changes
fn get_graph_breakpoints(graph: &[f64]) -> Vec<f64> {
    let value = |i: usize| graph.get(i).copied().unwrap_or(f64::NAN);
    (2..MAX_ATTRIBUTE_VALUE - 1)
        .filter(|&v| (value(v + 1) - 2.0 * value(v) + value(v - 1)).abs() > 1e-9)
        .map(|v| v as f64)
        .collect()
}

/// The shown status with a leveled Arcane
struct StatusAtArcane {
    buildup: StatusBuildup,
    per_second: Option<StatusBuildup>,
}

impl StatusAtArcane {
    fn get(&self, per_second: bool, status_type: AttackPowerType) -> f64 {
        let status = if per_second {
            self.per_second.as_ref()
        } else {
            Some(&self.buildup)
        };
        status.and_then(|s| s.0[status_type]).unwrap_or(0.0)
    }
}

/// BuildResult statusByArcane
///
/// @param weapons the weapons whose status is shown (an off hand weapon's hits use its own)
/// @param class_arcane the lowest leveled Arcane
/// @param status_at the shown status with a leveled Arcane
fn get_status_by_arcane(
    weapons: &[&Weapon],
    class_arcane: f64,
    bonus_arcane: f64,
    status_at: &dyn Fn(f64) -> Result<StatusAtArcane, CalcError>,
) -> Result<Option<StatusByArcane>, CalcError> {
    let max = MAX_ATTRIBUTE_VALUE as f64;
    // Requirements and the curves count bonus Arcane
    let from = js_max(
        std::iter::once(class_arcane).chain(
            weapons
                .iter()
                .map(|weapon| weapon.requirements.requirement(Attribute::Arc) - bonus_arcane),
        ),
    );
    if from >= max {
        return Ok(None);
    }
    // Most weapons' status doesn't scale, so the ends are checked before working out the rest
    let (first, last) = (status_at(from)?, status_at(max)?);
    let changing = |per_second: bool| -> Vec<AttackPowerType> {
        ALL_STATUS_TYPES
            .into_iter()
            .filter(|&t| first.get(per_second, t) != last.get(per_second, t))
            .collect()
    };
    let buildup_types = changing(false);
    let per_second_types = changing(true);
    if buildup_types.is_empty() && per_second_types.is_empty() {
        return Ok(None);
    }
    let mut breakpoints = Vec::new();
    for weapon in weapons {
        for &status_type in buildup_types.iter().chain(&per_second_types) {
            let graph = weapon.calc_correct_graphs.0[status_type]
                .as_ref()
                .ok_or_else(|| CalcError(format!("{} has no curve for {status_type}", weapon.name)))?;
            breakpoints.extend(
                get_graph_breakpoints(&graph.0)
                    .into_iter()
                    .map(|value| value - bonus_arcane),
            );
        }
    }
    let mut arcane: Vec<f64> = Vec::new();
    for value in std::iter::once(from)
        .chain(breakpoints.into_iter().filter(|&value| value > from && value < max))
        .chain(std::iter::once(max))
    {
        if !arcane.contains(&value) {
            arcane.push(value);
        }
    }
    arcane.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mut statuses = Vec::with_capacity(arcane.len());
    for &arc in &arcane {
        statuses.push(if arc == from {
            None
        } else if arc == max {
            Some(None)
        } else {
            Some(Some(status_at(arc)?))
        });
    }
    let status = |i: usize| match &statuses[i] {
        None => &first,
        Some(None) => &last,
        Some(Some(status)) => status,
    };
    let values = |per_second: bool, types: &[AttackPowerType]| {
        let mut out = ByType::default();
        for &t in types {
            out.0[t] = Some((0..arcane.len()).map(|i| status(i).get(per_second, t)).collect());
        }
        out
    };
    Ok(Some(StatusByArcane {
        buildup: values(false, &buildup_types),
        per_second: (!per_second_types.is_empty()).then(|| values(true, &per_second_types)),
        arcane,
    }))
}

/// The fields of a not applicable result that differ by why it's not applicable
struct NotApplicableFields {
    unavailable_reason: Option<String>,
    levels: f64,
    runes: f64,
    scaling: ByAttribute<f64>,
    status_buildup: StatusBuildup,
}

/// A not applicable result for a request whose calculation failed, so one bad weapon doesn't stop
/// the rest. It calculates nothing that could fail again.
pub fn get_error_result(request: &BuildRequest, error: &CalcError) -> BuildResult {
    let weapon = &request.weapon;
    get_not_applicable_result(
        request,
        weapon,
        NotApplicableFields {
            unavailable_reason: Some(format!("Calculation error: {error}")),
            levels: 0.0,
            runes: 0.0,
            scaling: get_level_scalings(weapon, get_weapon_upgrade_level(weapon, request.regular_upgrade_level)),
            status_buildup: StatusBuildup::default(),
        },
    )
}

/// A not applicable result with no curve, for the given weapon (which can differ from the
/// request's)
fn get_not_applicable_result(request: &BuildRequest, weapon: &Weapon, fields: NotApplicableFields) -> BuildResult {
    BuildResult {
        weapon_name: weapon.name.clone(),
        url: Some(weapon.wiki_url()),
        applicable: false,
        unavailable_reason: fields.unavailable_reason,
        buff_note: None,
        exact: true,
        start_value: 0.0,
        final_value: 0.0,
        path_final_value: None,
        best_value: None,
        best_attributes: None,
        curve: ValueCurve {
            start_level: request.start_level,
            values: Vec::new(),
            allocations: None,
            dps: None,
            path: None,
        },
        levels: fields.levels,
        final_level: request.start_level,
        runes: fields.runes,
        reason: LimitReason::MaxedOut,
        attributes: request.attributes.clone(),
        effective_attributes: adjust_attributes_for_two_handing(
            weapon,
            &get_effective_attributes(&request.attributes, &request.bonus_attributes),
            request.two_handing,
        ),
        ineffective_attributes: Vec::new(),
        requirements: weapon.requirements.clone(),
        breakdown: Vec::new(),
        status_buildup: fields.status_buildup,
        attack_steps: None,
        active_buffs: None,
        attack_stance: None,
        attack_stamina: None,
        attack_dps: None,
        attack_stance_per_second: None,
        attack_stamina_per_second: None,
        attack_step_times: None,
        attack_repeat_from: None,
        attack_status_per_second: None,
        uncounted_hp_damage: None,
        attack_note: None,
        fixed_skill: None,
        skill_requirements_unmet: None,
        skill_variant: request.skill_variant.clone(),
        row: request.row.clone(),
        hp_damage: None,
        menu_attack_power: None,
        attack_status: None,
        status_by_arcane: None,
        potential: None,
        potential_range: None,
        scaling: fields.scaling,
        mixed_scaling: None,
    }
}

/// Determine where to put levels for one weapon, subject to the given limits
///
/// @param requested_find_curve the expensive part of the calculation, which doesn't depend on the
/// limits, so it can be cached (TS default: optimize_attributes)
pub fn optimize_build(request: &BuildRequest, requested_find_curve: CurveFinder) -> Result<BuildResult, CalcError> {
    let requested_weapon = &request.weapon;
    let two_handing = request.two_handing;
    let start_level = request.start_level;
    let attributes = &request.attributes;
    let bonus_attributes = &request.bonus_attributes;
    let objective = request.objective;
    let spell_scaling_objective = objective == Objective::SpellScaling;
    let fixed_attributes = is(request.fixed_attributes);
    let catalyst_upgrade_level = request.catalyst_upgrade_level.unwrap_or(MAX_REGULAR_UPGRADE_LEVEL);
    let stance_damage_rate = request.stance_damage_rate.unwrap_or(1.0);
    let hp_burn_damage_rate = request.hp_burn_damage_rate.unwrap_or(1.0);
    let enemy_types: &[EnemyType] = request.enemy_types.as_deref().unwrap_or(&[]);
    let current_level = request.current_level.unwrap_or(start_level);
    let effective = |leveled: &Attributes| get_effective_attributes(leveled, bonus_attributes);

    // Fixed attributes are just evaluated, with no levels gained
    let meet_requirements = is(request.meet_requirements) && !fixed_attributes;
    let fast = is(request.fast) && !fixed_attributes;
    let limits = if fixed_attributes {
        Limits {
            max_levels: Some(0.0),
            ..Limits::default()
        }
    } else {
        request.limits.clone()
    };
    let upgrade_level = get_weapon_upgrade_level(requested_weapon, request.regular_upgrade_level);
    // The weapons held count towards equip weight
    let total_equip_weight = request.equip_weight.unwrap_or(0.0)
        + requested_weapon.weight.get()
        + request
            .offhand
            .as_ref()
            .map_or(0.0, |offhand| offhand.weapon.weight.get());
    let buffs = apply_enemy_types(
        apply_equip_weight(request.buffs.clone().unwrap_or_default(), total_equip_weight),
        enemy_types,
    );
    let requested_attack = request.attack.as_ref();
    // Whether two handing's Strength bonus applies is decided by each hit. Without a chosen
    // attack, paired weapons never get it.
    let mut paired_weapon = requested_weapon.clone();
    if requested_attack.is_some() && requested_weapon.paired == Some(true) {
        paired_weapon.paired = Some(false);
    }
    // A powerstance attack with an off hand weapon uses it for its left hand's hits
    let offhand = request
        .offhand
        .as_ref()
        .filter(|_| requested_attack.is_some_and(|attack| attack.hits().any(AttackDataHit::left_hand)));
    // A buff's scaling bonus (the chosen attack's chain buff, or a chosen weapon buff's) is added
    // to the weapon's own at its upgrade level
    let get_scaling_bonus = |hand: Hand| -> Option<ByAttribute<f64>> {
        let attack_bonus = requested_attack
            .filter(|_| hand == Hand::Main)
            .and_then(|attack| attack.scaling_bonus.as_ref());
        let buff_bonuses = buffs
            .iter()
            .filter(|effect| effect.hand != Some(hand.other()))
            .filter_map(|effect| effect.scaling_bonus.as_ref());
        attack_bonus
            .into_iter()
            .chain(buff_bonuses)
            .fold(None, |total: Option<ByAttribute<f64>>, bonus| {
                let mut sum = ByAttribute::default();
                for attribute in Attribute::ALL {
                    sum.0[attribute as usize] = Some(
                        total
                            .as_ref()
                            .and_then(|total| total.get(attribute).copied())
                            .unwrap_or(0.0)
                            + bonus.get(attribute).copied().unwrap_or(0.0),
                    );
                }
                Some(sum)
            })
    };
    // Both weapons need their requirements met: they share the higher of each
    let requirements = match offhand {
        Some(offhand) => {
            let mut requirements = ByAttribute::default();
            for attribute in Attribute::ALL {
                // None (no requirement) is below every Some
                requirements.0[attribute as usize] = paired_weapon
                    .requirements
                    .get(attribute)
                    .max(offhand.weapon.requirements.get(attribute))
                    .copied();
            }
            requirements
        }
        None => paired_weapon.requirements.clone(),
    };
    let weapon = Arc::new(Weapon {
        requirements: requirements.clone(),
        ..with_scaling_bonus(&paired_weapon, upgrade_level, get_scaling_bonus(Hand::Main).as_ref())
    });
    let offhand_upgrade_level = offhand.map_or(0, |offhand| {
        get_weapon_upgrade_level(&offhand.weapon, offhand.regular_upgrade_level)
    });
    let offhand_weapon = match offhand {
        Some(offhand) => Some(Arc::new(align_weapon(
            &Weapon {
                requirements: requirements.clone(),
                ..with_scaling_bonus(
                    &offhand.weapon,
                    offhand_upgrade_level,
                    get_scaling_bonus(Hand::Off).as_ref(),
                )
            },
            offhand_upgrade_level,
            upgrade_level,
        )?)),
        None => None,
    };
    let attack: Option<AttackData> = requested_attack.map(|attack| {
        apply_hp_damage_buffs(
            apply_stance_buffs(
                with_first_step_marked(apply_critical_effects(
                    attack.clone(),
                    request.critical_effects.as_ref(),
                )),
                &buffs,
            ),
            &buffs,
        )
    });
    let spell_scaling = buffs
        .iter()
        .find(|effect| effect.flat.is_some() && effect.spell_scaling.is_some())
        .and_then(|effect| effect.spell_scaling);
    let spell_buff_weapon = match (&request.catalyst, spell_scaling) {
        (Some(catalyst), Some(attribute)) => Some(Arc::new(get_spell_buff_weapon(
            &weapon,
            catalyst,
            catalyst_upgrade_level,
            attribute,
        )?)),
        _ => None,
    };
    // Hits' flat attack is scaled by the weapon's base attack rate for its upgrade level
    let base_attack_rate = get_base_attack_rate(&weapon, upgrade_level);
    let offhand_base_attack_rate = offhand.map_or(base_attack_rate, |offhand| {
        get_base_attack_rate(&offhand.weapon, offhand_upgrade_level)
    });
    // The off hand weapon's own multiplier against the enemy's types, instead of the main weapon's
    let offhand_enemy_rate = offhand.map_or(1.0, |offhand| {
        get_enemy_type_rate(offhand.weapon.enemy_type_rates.as_deref(), enemy_types)
            / get_enemy_type_rate(weapon.enemy_type_rates.as_deref(), enemy_types)
    });
    let to_hit = |hit: &AttackDataHit, weight: f64| -> AttackHit {
        let offhand_hit = offhand.is_some() && hit.left_hand();
        // Buffs that apply to this hit: multipliers multiply, and flat attack adds
        let applied: Vec<&BuffEffect> = buffs
            .iter()
            .filter(|effect| buff_applies_to(effect, hit, attack.as_ref()))
            .collect();
        let attack_power_rates = ALL_DAMAGE_TYPES.map(|damage_type| {
            applied.iter().fold(1.0, |rate, effect| {
                rate * at(&effect.attack_power_rates, damage_type).unwrap_or(1.0)
            })
        });
        let attack_rates = get_attack_rates(&applied);
        let damage_rates = ALL_DAMAGE_TYPES.map(|damage_type| {
            applied.iter().fold(
                attack_rates[damage_type]
                    * at(&hit.damage_rates, damage_type).unwrap_or(1.0)
                    * if offhand_hit { offhand_enemy_rate } else { 1.0 },
                |rate, effect| rate * at(&effect.damage_rates, damage_type).unwrap_or(1.0),
            )
        });
        // Weapon buffs only apply to hits with the weapon, not e.g. a skill's projectiles. Spell
        // buffs scale with the catalyst (unscaled without one).
        let get_buff_flat = |scaled: bool| {
            ALL_DAMAGE_TYPES.map(|damage_type| {
                if hit.motion_value > 0.0 {
                    (applied
                        .iter()
                        .filter(|effect| effect.spell_scaling.is_some() == scaled)
                        .fold(0.0, |sum, effect| sum + at(&effect.flat, damage_type).unwrap_or(0.0))
                        * hit.buff_motion_value.unwrap_or(100.0))
                        / 100.0
                } else {
                    0.0
                }
            })
        };
        let buff_flat = get_buff_flat(false);
        let spell_buff_flat = get_buff_flat(true);
        let has_rates = attack_power_rates.iter().any(|&rate| rate != 1.0);
        let buff_attack = (hit.buff_attack.is_some() || buff_flat.iter().any(|&f| truthy(f))).then(|| {
            ALL_DAMAGE_TYPES
                .iter()
                .map(|&t| Some((at(&hit.buff_attack, t).unwrap_or(0.0) + buff_flat[t]) * attack_power_rates[t]))
                .collect()
        });
        // Attack power multipliers are the same as multiplying motion values and flat attack
        let motion_values: TypeArray = if has_rates {
            Some(
                ALL_DAMAGE_TYPES
                    .iter()
                    .map(|&t| Some(at(&hit.motion_values, t).unwrap_or(hit.motion_value) * attack_power_rates[t]))
                    .collect(),
            )
        } else {
            hit.motion_values.clone()
        };
        let flat_rate = if offhand_hit {
            offhand_base_attack_rate
        } else {
            base_attack_rate
        };
        AttackHit {
            motion_value: match &motion_values {
                Some(values) => js_max(values.iter().map(|v| v.unwrap_or(f64::NAN))),
                None => hit.motion_value,
            },
            motion_values,
            weight,
            no_two_hand_bonus: hit.no_two_hand_bonus,
            physical_type: hit.physical_type,
            flat_attack: hit.flat_attack.as_ref().map(|flat_attack| {
                flat_attack
                    .iter()
                    .enumerate()
                    .map(|(t, flat)| {
                        flat.map(|flat| {
                            (if is(hit.fixed_flat_attack) {
                                flat
                            } else {
                                flat * flat_rate
                            }) * attack_power_rates.get(t).copied().unwrap_or(f64::NAN)
                        })
                    })
                    .collect()
            }),
            fixed_flat_attack: hit.fixed_flat_attack,
            buff_attack,
            spell_buff_attack: spell_buff_flat.iter().any(|&f| truthy(f)).then(|| {
                spell_buff_flat
                    .iter()
                    .enumerate()
                    .map(|(t, flat)| Some(flat * attack_power_rates[t]))
                    .collect()
            }),
            damage_rates: damage_rates
                .iter()
                .any(|&rate| rate != 1.0)
                .then(|| damage_rates.iter().map(|&rate| Some(rate)).collect()),
            attack_element_correct: hit.attack_element_correct.clone(),
            attack_element_influence: hit.attack_element_influence.clone(),
            offhand: offhand_hit.then_some(true),
        }
    };

    // Levels spent meeting requirements are always taken, and count towards the level and rune
    // limits
    let required_attributes = if meet_requirements {
        get_required_attributes(&weapon, two_handing, attributes, bonus_attributes)
    } else {
        attributes.clone()
    };
    let required_levels = Attribute::ALL.iter().fold(0.0, |sum, &attribute| {
        sum + required_attributes.get(attribute) - attributes.get(attribute)
    });
    let required_runes = get_cumulative_level_up_costs(start_level, required_levels as usize, Some(current_level))
        [required_levels as usize];

    // Runes for the planned stats beyond the current level count towards the budget too
    let owned_runes = |levels: f64| {
        *get_cumulative_level_up_costs(current_level, js_max2(0.0, levels) as usize, None)
            .last()
            .unwrap()
    };
    let planned_runes = owned_runes(start_level - current_level);
    let level_limits = Limits {
        max_levels: limits
            .max_levels
            .map(|max_levels| js_max2(0.0, max_levels - required_levels)),
        rune_budget: limits
            .rune_budget
            .map(|budget| js_max2(0.0, budget - planned_runes - required_runes)),
        ..limits.clone()
    };
    let curve_length = js_max2(1.0, MAX_CHARACTER_LEVEL - start_level - required_levels + 1.0) as usize;
    // Fast mode only optimizes the level that the level and rune limits stop at
    let fast_limit = fast.then(|| {
        let levels: Vec<f64> = (0..curve_length).map(|n| n as f64).collect();
        apply_limits(
            &levels,
            start_level + required_levels,
            &Limits {
                min_gain_per_level: None,
                min_relative_gain_per_level: None,
                target_value: None,
                target_potential: None,
                min_potential_per_remaining_level: None,
                ..level_limits.clone()
            },
            Some(current_level),
            None,
        )
    });

    let enemy_rate = request.scadutree_blessing_rate.unwrap_or(1.0)
        * get_enemy_type_rate(weapon.enemy_type_rates.as_deref(), enemy_types);
    // Spell scaling isn't affected by a weapon's attacks
    let hits: Option<Vec<AttackHit>> = match &attack {
        Some(attack) if !spell_scaling_objective => Some(
            attack
                .steps
                .iter()
                .enumerate()
                .flat_map(|(i, step)| {
                    // Steps that don't count (a skill's follow-ups) are left out. Ticks count
                    // every time they hit.
                    let weight = attack.weight(i);
                    let hits: Vec<AttackHit> = if weight > 0.0 {
                        step.iter()
                            .map(|hit| to_hit(hit, weight * get_tick_count(hit)))
                            .collect()
                    } else {
                        Vec::new()
                    };
                    hits
                })
                .collect(),
        ),
        _ => None,
    };
    let options = OptimizeOptions {
        weapon: weapon.clone(),
        upgrade_level,
        two_handing,
        attributes: required_attributes.clone(),
        bonus_attributes: bonus_attributes.clone(),
        objective,
        defenses: if spell_scaling_objective {
            None
        } else {
            request.defenses.clone()
        },
        motion_value: request.motion_value,
        hits,
        // Some weapons do more to some enemy types, and the Scadutree Blessing raises damage to
        // enemies
        damage_multipliers: if enemy_rate != 1.0 {
            let mut multipliers = ByType::default();
            for damage_type in ALL_DAMAGE_TYPES {
                multipliers.0[damage_type] = Some(
                    weapon
                        .damage_multipliers
                        .as_ref()
                        .and_then(|m| m.0[damage_type])
                        .unwrap_or(1.0)
                        * enemy_rate,
                );
            }
            Some(multipliers)
        } else {
            weapon.damage_multipliers.clone()
        },
        only_levels: fast_limit.map(|limit| limit.levels as f64),
        physical_negation: request.physical_negation,
        needs_requirements: (attack.as_ref().is_some_and(AttackData::needs_requirements) && !spell_scaling_objective)
            .then_some(true),
        spell_buff_weapon: spell_buff_weapon.clone(),
        offhand_weapon: offhand_weapon.clone(),
    };
    let weapon_attack = |weapon: &Weapon,
                         leveled: &Attributes,
                         two_handing: Option<bool>,
                         base_attack: Option<ByType<f64>>|
     -> Result<WeaponAttackResult, CalcError> {
        get_weapon_attack(
            weapon,
            &WeaponAttackOptions {
                attributes: effective(leveled),
                two_handing,
                no_two_handing_scaling: None,
                upgrade_level,
                base_attack,
            },
        )
    };

    let unavailable = request
        .unavailable_reason
        .as_deref()
        .is_some_and(|reason| !reason.is_empty());
    let curve = if unavailable {
        None
    } else if fixed_attributes {
        evaluate_curve(&options)?
    } else {
        requested_find_curve(&options)?
    };
    let Some(curve) = curve else {
        return Ok(get_not_applicable_result(
            request,
            &weapon,
            NotApplicableFields {
                unavailable_reason: request.unavailable_reason.clone(),
                levels: start_level - current_level,
                runes: owned_runes(start_level - current_level),
                scaling: get_level_scalings(&weapon, upgrade_level),
                status_buildup: get_status_buildup(
                    &weapon_attack(&weapon, attributes, Some(two_handing), None)?.attack_power,
                ),
            },
        ));
    };

    // The stats at 0% potential (the class's base, raised just enough to meet the weapon's
    // requirements) and at 100% (99 in each)
    let ones = Attributes {
        str: 1.0,
        dex: 1.0,
        int: 1.0,
        fai: 1.0,
        arc: 1.0,
    };
    let min_potential_attributes = get_required_attributes(
        &weapon,
        two_handing,
        request.class_attributes.as_ref().unwrap_or(&ones),
        bonus_attributes,
    );
    let max_potential_attributes = Attributes {
        str: 99.0,
        dex: 99.0,
        int: 99.0,
        fai: 99.0,
        arc: 99.0,
    };
    let evaluate = |leveled: &Attributes| -> Result<f64, CalcError> {
        Ok(evaluate_objective(&options, leveled)?.unwrap_or(f64::NAN))
    };
    // Unrounded like the curve, for the potential limits
    let potential_range = if fast_limit.is_none()
        && (level_limits.target_potential.is_some() || level_limits.min_potential_per_remaining_level.is_some())
    {
        Some(PotentialRange {
            min: evaluate(&min_potential_attributes)?,
            max: evaluate(&max_potential_attributes)?,
        })
    } else {
        None
    };

    // In fast mode the curve is just the final level (fewer levels if every stat is maxed)
    let (levels, runes, reason) = match (fast_limit, curve.levels) {
        (Some(fast_limit), Some(curve_levels)) => (
            curve_levels,
            get_cumulative_level_up_costs(
                start_level + required_levels,
                curve_levels as usize,
                Some(current_level),
            )[curve_levels as usize],
            if curve_levels < fast_limit.levels as f64 {
                LimitReason::MaxedOut
            } else {
                fast_limit.reason
            },
        ),
        _ => {
            let limit = apply_limits(
                &curve.values,
                start_level + required_levels,
                &level_limits,
                Some(current_level),
                potential_range.as_ref(),
            );
            (limit.levels as f64, limit.runes, limit.reason)
        }
    };
    let curve_index = if curve.levels.is_some() { 0 } else { levels as usize };
    let best_attributes = get_allocation(&curve.allocations, curve_index)?;
    let final_attributes = match &curve.path {
        Some(path) if is(request.no_respec) => get_allocation(&path.allocations, curve_index)?,
        _ => best_attributes.clone(),
    };
    let hp_damage = get_attack_hp_damage(attack.as_ref(), request.enemy_hp, hp_burn_damage_rate);

    let effective_attributes = adjust_attributes_for_two_handing(&weapon, &effective(&final_attributes), two_handing);
    // The catalyst is held one handed, so only bonuses count towards casting the buff spell
    let casting_attributes = effective(&final_attributes);
    let meets_casting_requirements = Attribute::ALL.iter().all(|&attribute| {
        casting_attributes.get(attribute)
            >= request
                .casting_requirements
                .as_ref()
                .map_or(0.0, |requirements| requirements.requirement(attribute))
    });
    let status_weapon = with_buff_status(
        &weapon,
        upgrade_level,
        buffs.iter().filter(|effect| effect.hand != Some(Hand::Off)),
    )?;
    let main_attack = weapon_attack(&weapon, &final_attributes, Some(two_handing), None)?;
    let ineffective_attributes = main_attack.ineffective_attributes;
    // Status buildup including the buffs'
    let status_attack_power = weapon_attack(&status_weapon, &final_attributes, Some(two_handing), None)?.attack_power;
    let mut attack_power = main_attack.attack_power;
    for status_type in ALL_STATUS_TYPES {
        attack_power.0[status_type] = status_attack_power.0[status_type];
    }
    let no_status = StatusBuildup::default();
    let buffs_hit_status: Vec<&StatusBuildup> = buffs
        .iter()
        .map(|effect| effect.hit_status.as_ref().unwrap_or(&no_status))
        .collect();
    // The status buildup each hit adds on its own with the leveled attributes: its own effects'
    // (scaledStatus with the weapon's status correction), and buffs' unscaled buildup for each
    // weapon hit they apply to
    type HitStatusFn<'a> = Box<dyn Fn(&AttackDataHit) -> StatusBuildup + 'a>;
    let get_hit_status_of = |leveled: &Attributes| -> Result<HitStatusFn, CalcError> {
        let mut ones = ByType::default();
        for status_type in ALL_STATUS_TYPES {
            ones.0[status_type] = Some(1.0);
        }
        let status_correction = weapon_attack(&weapon, leveled, Some(two_handing), Some(ones))?.attack_power;
        let buffs = &buffs;
        let attack = attack.as_ref();
        Ok(Box::new(move |hit: &AttackDataHit| {
            let mut scaled = StatusBuildup::default();
            for (status_type, &buildup) in hit.scaled_status.iter().flat_map(|s| s.entries()) {
                // Rounded down on its own, apart from the weapon's
                scaled.0[status_type] = Some((buildup * status_correction.0[status_type].unwrap_or(1.0)).floor());
            }
            let buff_status = buffs
                .iter()
                .filter(|effect| {
                    effect.hit_status.is_some() && hit.motion_value > 0.0 && buff_applies_to(effect, hit, attack)
                })
                .filter_map(|effect| effect.hit_status.as_ref());
            add_status(
                hit.status.as_ref().unwrap_or(&StatusBuildup::default()),
                std::iter::once(&scaled).chain(buff_status),
            )
        }))
    };
    let hit_status_of = get_hit_status_of(&final_attributes)?;
    // An off hand weapon's hits' status attack power and stance are its own
    let offhand_status_weapon = match &offhand_weapon {
        Some(offhand_weapon) => Some(with_buff_status(
            offhand_weapon,
            upgrade_level,
            buffs.iter().filter(|effect| effect.hand != Some(Hand::Main)),
        )?),
        None => None,
    };
    let held_attack = attack.as_ref().map(|attack| {
        with_stance_hold(
            attack,
            buffs.iter().any(|effect| {
                effect
                    .categories
                    .as_ref()
                    .is_some_and(|categories| categories.contains(&STANCE_ATTACK_CATEGORY))
            }),
        )
    });
    let cast_attack = held_attack.map(|held| match &held.buff_upkeep {
        Some(upkeep) if upkeep.fast_cast.is_some() => AttackData {
            buff_upkeep: Some(get_upkeep_at_dex(upkeep, casting_attributes.dex)),
            ..held
        },
        _ => held,
    });
    let get_result_attack = |leveled: &Attributes| -> Result<Option<AttackData>, CalcError> {
        let (Some(cast_attack), Some(offhand_status_weapon), Some(offhand)) =
            (&cast_attack, &offhand_status_weapon, offhand)
        else {
            return Ok(cast_attack.clone());
        };
        let offhand_status_power = weapon_attack(offhand_status_weapon, leveled, None, None)?.attack_power;
        let steps = cast_attack
            .steps
            .iter()
            .map(|step| {
                step.iter()
                    .map(|hit| {
                        if hit.left_hand() {
                            AttackDataHit {
                                stance_base: Some(offhand.stance_base),
                                status_attack_power: Some(offhand_status_power.clone()),
                                ..hit.clone()
                            }
                        } else {
                            hit.clone()
                        }
                    })
                    .collect()
            })
            .collect();
        Ok(Some(AttackData {
            steps,
            ..cast_attack.clone()
        }))
    };
    let result_attack = get_result_attack(&final_attributes)?;
    // Weapon buffs' attack power, as the game's menu shows it: the skill's own and the chosen
    // ones' flat attack, and spells' times the catalyst's spell scaling
    let mut buff_attack_power: ByType<f64> = ByType::default();
    if let Some(skill_buff) = attack.as_ref().and_then(|attack| attack.skill_buff.as_ref()) {
        for (damage_type, flat) in skill_buff.iter().enumerate() {
            if let Some(flat) = flat.filter(|&flat| truthy(flat)) {
                buff_attack_power.0[damage_type] = Some(flat);
            }
        }
    }
    for effect in &buffs {
        for (damage_type, flat) in effect.flat.iter().flatten().enumerate() {
            let Some(flat) = flat.filter(|&flat| truthy(flat)) else {
                continue;
            };
            let attack_power = match (&spell_buff_weapon, effect.spell_scaling) {
                (Some(spell_buff_weapon), Some(_)) => {
                    let mut base_attack = ByType::default();
                    base_attack.0[damage_type] = Some(flat);
                    weapon_attack(spell_buff_weapon, &final_attributes, None, Some(base_attack))?
                        .attack_power
                        .0[damage_type]
                        .unwrap_or(flat)
                }
                _ => flat,
            };
            buff_attack_power.0[damage_type] = Some(buff_attack_power.0[damage_type].unwrap_or(0.0) + attack_power);
        }
    }
    // Damage is rounded down for each hit, like the game. The optimizer works with unrounded
    // damage, so the curve isn't rounded; the start and final values are.
    let round_hits = options.defenses.is_some();
    // Each hit as the optimizer has it (by step and hit, the same in every copy of the attack)
    let unit_hits: Option<Vec<Vec<AttackHit>>> = match &attack {
        Some(attack) if options.hits.is_some() => Some(
            attack
                .steps
                .iter()
                .map(|step| step.iter().map(|hit| to_hit(hit, 1.0)).collect())
                .collect(),
        ),
        _ => None,
    };
    let hit_damage = |unit_hit: &AttackHit, leveled: &Attributes| -> Result<f64, CalcError> {
        let damage = get_hit_damage(&options, unit_hit, leveled)?;
        Ok(if round_hits { damage.floor() } else { damage })
    };
    // Each hit's damage at the final stats, which the hits and the DPS use
    let final_hit_damages: Option<Vec<Vec<f64>>> = match &unit_hits {
        Some(unit_hits) => Some(
            unit_hits
                .iter()
                .map(|step| {
                    step.iter()
                        .map(|hit| hit_damage(hit, &final_attributes))
                        .collect::<Result<Vec<_>, _>>()
                })
                .collect::<Result<Vec<_>, _>>()?,
        ),
        None => None,
    };
    // The objective's value with each hit rounded down (the base attack is one hit)
    let get_rounded_value = |leveled: &Attributes| -> Result<f64, CalcError> {
        let (Some(attack), Some(unit_hits)) = (&attack, &unit_hits) else {
            return Ok(evaluate(leveled)?.floor());
        };
        let mut total = 0.0;
        for (i, step) in attack.steps.iter().enumerate() {
            let weight = attack.weight(i);
            total += if weight > 0.0 {
                let mut sum = 0.0;
                for (h, hit) in step.iter().enumerate() {
                    sum += hit_damage(&unit_hits[i][h], leveled)? * get_tick_count(hit);
                }
                weight * sum
            } else {
                0.0
            };
        }
        Ok(total)
    };
    // Each hit's unrounded damage of each damage type that has any (the types floor on their own)
    let hit_damage_by_type = |step: usize, hit: usize| -> ByType<f64> {
        let mut by_type = ByType::default();
        if let Some(unit_hits) = &unit_hits {
            for damage_type in ALL_DAMAGE_TYPES {
                let damage = get_hit_damage_with(
                    &options,
                    Objective::DamageType(damage_type),
                    &unit_hits[step][hit],
                    &final_attributes,
                )
                .unwrap_or(0.0);
                if damage > 0.0 {
                    by_type.0[damage_type] = Some(damage);
                }
            }
        }
        by_type
    };
    let attack_steps = match (&result_attack, &final_hit_damages) {
        (Some(result_attack), Some(damages)) => Some(get_attack_steps(
            result_attack,
            &attack_power,
            &|step, hit| damages[step][hit],
            is(request.damage_by_type).then_some(&hit_damage_by_type as &dyn Fn(usize, usize) -> ByType<f64>),
            request.enemy_hp,
            &*hit_status_of,
            stance_damage_rate,
            hp_burn_damage_rate,
        )),
        _ => None,
    };
    let active_buffs = match (&result_attack, &options.hits) {
        (Some(result_attack), Some(_)) => Some(get_active_buff_names(&buffs, result_attack)),
        _ => None,
    };
    let skill_unusable = |ineffective: &[Attribute]| {
        attack.as_ref().is_some_and(AttackData::needs_requirements)
            && !spell_scaling_objective
            && !ineffective.is_empty()
    };
    // The chosen attack's damage per second with the leveled attributes: its buff's cast time
    // depends on Dex, and a skill whose weapon's requirements aren't met does none
    let get_dps_at = |leveled: &Attributes| -> Result<Option<f64>, CalcError> {
        let (Some(result_attack), Some(unit_hits)) = (&result_attack, &unit_hits) else {
            return Ok(None);
        };
        if attack.as_ref().is_some_and(AttackData::needs_requirements)
            && !spell_scaling_objective
            && !weapon_attack(&weapon, leveled, Some(two_handing), None)?
                .ineffective_attributes
                .is_empty()
        {
            return Ok(Some(0.0));
        }
        let buff_upkeep = match attack.as_ref().and_then(|attack| attack.buff_upkeep.as_ref()) {
            Some(upkeep) if upkeep.fast_cast.is_some() => Some(get_upkeep_at_dex(upkeep, effective(leveled).dex)),
            _ => result_attack.buff_upkeep.clone(),
        };
        let Some(repeated) = get_repeated_steps_with(result_attack, buff_upkeep.as_ref()) else {
            return Ok(None);
        };
        let mut damage = 0.0;
        for (s, step) in result_attack.steps.iter().enumerate().skip(repeated.from) {
            for (h, hit) in step.iter().enumerate() {
                damage += if is(hit.not_counted) {
                    0.0
                } else {
                    hit_damage(&unit_hits[s][h], leveled)?
                };
            }
        }
        Ok(Some(damage / repeated.time))
    };
    let noted_hit_damage = match (&attack, &options.hits) {
        (
            Some(AttackData {
                noted_hit: Some(noted_hit),
                ..
            }),
            Some(_),
        ) => Some(hit_damage(&to_hit(noted_hit, 1.0), &final_attributes)?),
        _ => None,
    };

    let get_value_at = |leveled: &Attributes| -> Result<f64, CalcError> {
        if round_hits {
            get_rounded_value(leveled)
        } else {
            evaluate(leveled)
        }
    };
    let required_value = get_value_at(&min_potential_attributes)?;
    let max_value = get_value_at(&max_potential_attributes)?;
    let best_value = (if round_hits {
        get_rounded_value(&best_attributes)?
    } else {
        curve.values.get(curve_index).copied().unwrap_or(f64::NAN)
    }) + hp_damage;
    let path_final_value = match &curve.path {
        Some(path) => Some(
            (if round_hits {
                get_rounded_value(&get_allocation(&path.allocations, curve_index)?)?
            } else {
                path.values.get(curve_index).copied().unwrap_or(f64::NAN)
            }) + hp_damage,
        ),
        None => None,
    };
    let (final_value, best) = match path_final_value {
        Some(path_value) if is(request.no_respec) => (path_value, Some((best_value, best_attributes))),
        _ => (best_value, None),
    };
    let (best_value, best_attributes) = best.unzip();
    // If the stats can't raise the value past the requirements' (an attack that doesn't scale),
    // it's 100% once the requirements are met, and short of them measured against the
    // requirements' value instead
    let potential = if max_value - required_value > 1e-9 {
        (final_value - hp_damage - required_value) / (max_value - required_value)
    } else if final_value - hp_damage < required_value - 1e-9 {
        (final_value - hp_damage - required_value) / required_value
    } else {
        1.0
    };

    let curve_allocations = slice_allocations(&curve.allocations, 0, Some(curve_length));
    let dps = if is(request.dps_curve) && get_dps_at(&final_attributes)?.is_some() {
        let mut dps = Vec::new();
        for n in 0..get_allocation_count(&curve_allocations) {
            let value = get_dps_at(&get_allocation(&curve_allocations, n)?)?;
            dps.push(js_round(value.unwrap_or(f64::NAN) * 100.0) / 100.0);
        }
        Some(dps)
    } else {
        None
    };
    let start_value = (if round_hits {
        get_rounded_value(attributes)?
    } else {
        evaluate(attributes)?
    }) + hp_damage;
    let scaling = get_attack_scaling(&options)?;
    let breakdown = add_buff_attack(get_breakdown(&options, &final_attributes)?, &buff_attack_power);
    let status_weapons: Vec<&Weapon> = std::iter::once(&status_weapon)
        .chain(offhand_status_weapon.as_ref())
        .collect();
    let status_by_arcane = get_status_by_arcane(
        &status_weapons,
        request.class_attributes.as_ref().map_or(1.0, |class| class.arc),
        bonus_attributes.arc,
        &|arc| {
            let leveled = Attributes {
                arc,
                ..final_attributes.clone()
            };
            let power = weapon_attack(&status_weapon, &leveled, Some(two_handing), None)?.attack_power;
            let Some(leveled_attack) = get_result_attack(&leveled)? else {
                return Ok(StatusAtArcane {
                    buildup: get_status_buildup(&add_status(&power, buffs_hit_status.iter().copied())),
                    per_second: None,
                });
            };
            let hit_status = get_hit_status_of(&leveled)?;
            Ok(StatusAtArcane {
                buildup: get_attack_status(&leveled_attack, &|i| leveled_attack.weight(i), &power, &*hit_status),
                per_second: get_attack_status_per_second(&leveled_attack, &power, &*hit_status),
            })
        },
    )?;
    let first_hp_damage = || attack.as_ref()?.hits().find_map(|hit| hit.hp_damage.as_ref());
    let buff_note_shown =
        request.buff_note.as_deref().is_some_and(|note| !note.is_empty()) || !meets_casting_requirements;

    Ok(BuildResult {
        weapon_name: weapon.name.clone(),
        row: request.row.clone(),
        url: Some(weapon.wiki_url()),
        applicable: true,
        unavailable_reason: None,
        buff_note: buff_note_shown.then(|| {
            request.buff_note.clone().unwrap_or_else(|| {
                "The weapon buff spell's or its catalyst's requirements to cast it aren't met \
                 with these stats"
                    .to_owned()
            })
        }),
        exact: curve.exact,
        start_value,
        final_value,
        path_final_value,
        best_value,
        best_attributes,
        curve: ValueCurve {
            start_level: start_level + required_levels + curve.levels.unwrap_or(0.0),
            values: curve
                .values
                .iter()
                .take(curve_length)
                .map(|value| js_round((value + hp_damage) * 100.0) / 100.0)
                .collect(),
            allocations: Some(curve_allocations),
            dps,
            path: curve.path.as_ref().map(|path| ValueCurvePath {
                values: path
                    .values
                    .iter()
                    .take(curve_length)
                    .map(|value| js_round((value + hp_damage) * 100.0) / 100.0)
                    .collect(),
                allocations: slice_allocations(&path.allocations, 0, Some(curve_length)),
            }),
        },
        levels: start_level + required_levels + levels - current_level,
        final_level: start_level + required_levels + levels,
        runes: planned_runes + required_runes + runes,
        reason: if fixed_attributes { LimitReason::Assumed } else { reason },
        attributes: final_attributes,
        effective_attributes,
        scaling: scaling.scaling,
        mixed_scaling: scaling.mixed_scaling,
        requirements: weapon.requirements.clone(),
        breakdown,
        // Only staves and seals: the Carian Sorcery Sword is a catalyst too, but its melee hits use
        // its own scaling
        menu_attack_power: Some(
            (weapon.weapon_type == weapon_type::GLINTSTONE_STAFF || weapon.weapon_type == weapon_type::SACRED_SEAL)
                && !spell_scaling_objective
                && !options
                    .hits
                    .iter()
                    .flatten()
                    .any(|hit| hit.attack_element_correct.is_some()),
        ),
        // Buffs' unscaled buildup for each hit counts like the weapon's own
        status_buildup: get_status_buildup(&add_status(&attack_power, buffs_hit_status.iter().copied())),
        attack_steps: attack_steps.clone(),
        active_buffs: active_buffs.filter(|names| !names.is_empty()),
        // A skill whose weapon's requirements aren't met can't be used
        skill_requirements_unmet: skill_unusable(&ineffective_attributes).then_some(true),
        hp_damage: (hp_damage > 0.0).then(|| HitHpDamage {
            label: first_hp_damage().unwrap().label.clone(),
            damage: hp_damage,
        }),
        uncounted_hp_damage: if request.enemy_hp.is_none() {
            first_hp_damage().cloned()
        } else {
            None
        },
        attack_note: attack.as_ref().and_then(|attack| {
            let note = attack.note.as_ref()?;
            Some(match noted_hit_damage {
                Some(damage) => note.replacen("{damage}", &js_number_string(damage.floor()), 1),
                None => note.clone(),
            })
        }),
        fixed_skill: attack.as_ref().and_then(|attack| attack.fixed_skill.clone()),
        skill_variant: request.skill_variant.clone(),
        attack_stance: result_attack
            .as_ref()
            .map(|attack| get_attack_stance(attack, stance_damage_rate)),
        attack_stamina: attack.as_ref().and_then(get_attack_stamina),
        attack_dps: if skill_unusable(&ineffective_attributes) {
            Some(0.0)
        } else {
            match (&result_attack, &attack_steps) {
                (Some(result_attack), Some(steps)) => get_attack_dps(result_attack, steps),
                _ => None,
            }
        },
        attack_stance_per_second: result_attack
            .as_ref()
            .and_then(|attack| get_attack_stance_per_second(attack, stance_damage_rate)),
        attack_stamina_per_second: result_attack.as_ref().and_then(get_attack_stamina_per_second),
        attack_step_times: result_attack.as_ref().and_then(|attack| attack.step_times.clone()),
        attack_repeat_from: result_attack
            .as_ref()
            .and_then(|attack| attack.repeat_from)
            .filter(|&from| truthy(from)),
        attack_status_per_second: result_attack
            .as_ref()
            .and_then(|attack| get_attack_status_per_second(attack, &attack_power, &*hit_status_of)),
        attack_status: result_attack.as_ref().map(|result_attack| {
            get_attack_status(
                result_attack,
                &|i| result_attack.weight(i),
                &attack_power,
                &*hit_status_of,
            )
        }),
        ineffective_attributes,
        status_by_arcane,
        potential: Some(potential),
        potential_range: Some(PotentialRange {
            min: js_round((required_value + hp_damage) * 100.0) / 100.0,
            max: js_round((max_value + hp_damage) * 100.0) / 100.0,
        }),
    })
}
