//! ← src/optimizer/optimizer.ts
//!
//! Hits and terms: the TS keys some maps by object identity (a term's copy of a hit points back to
//! the hit it's part of, `source`). Here a term's hits are [`TermHit`]s, indices into
//! `options.hits` (each its own source) plus whether it's a flat-attack copy.
//!
//! Loops index by value and `!(a > b)` comparisons are kept as in the TS, so the order of
//! operations (and NaN handling) is the same.
#![allow(clippy::needless_range_loop, clippy::neg_cmp_op_on_partial_ord)]

pub mod allocations;
pub mod build;
pub mod curve_cache;
pub mod defense;
pub mod limits;
mod path;
pub mod runes;
pub mod starting_classes;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use serde::de::{self, Deserializer, Visitor};
use serde::{Deserialize, Serialize, Serializer};

use crate::attack_power::{AttackPowerType, ByType, ALL_DAMAGE_TYPES, ATTACK_POWER_TYPE_COUNT, HOLY, MAGIC, PHYSICAL};
use crate::attributes::{Attribute, Attributes, ByAttribute};
use crate::calculator::{
    adjust_attributes_for_two_handing, combine_influenced_multipliers, get_attribute_bonus, get_attribute_scaling,
    get_influenced_multiplier, get_weapon_attack, gets_two_hand_bonus, CalcError, WeaponAttackOptions,
    INEFFECTIVE_PENALTY_MULTIPLIER,
};
use crate::js::{self, js_max, js_round};
use crate::weapon::{get_level_attack, get_level_scaling, Correct, Curve, Weapon};

use allocations::{pack_allocations, PackedAllocations};
use defense::{apply_defense, ByPhysicalType, Defense, Defenses, PhysicalType};

pub const MAX_ATTRIBUTE_VALUE: usize = 99;

/// Attribute values 0 to 99, the length of the model's per-value tables
const VALUE_COUNT: usize = MAX_ATTRIBUTE_VALUE + 1;

/// JS truthiness of a number: 0 and NaN don't count
fn truthy(value: f64) -> bool {
    value != 0.0 && !value.is_nan()
}

/// What to maximize: total AR, AR of a single damage type, or spell scaling
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Objective {
    TotalAttack,
    SpellScaling,
    DamageType(AttackPowerType),
}

impl Serialize for Objective {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match *self {
            Objective::TotalAttack => serializer.serialize_str("totalAttack"),
            Objective::SpellScaling => serializer.serialize_str("spellScaling"),
            Objective::DamageType(damage_type) => serializer.serialize_u64(damage_type as u64),
        }
    }
}

impl<'de> Deserialize<'de> for Objective {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct ObjectiveVisitor;
        impl Visitor<'_> for ObjectiveVisitor {
            type Value = Objective;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("\"totalAttack\", \"spellScaling\" or an attack power type")
            }
            fn visit_str<E: de::Error>(self, v: &str) -> Result<Objective, E> {
                match v {
                    "totalAttack" => Ok(Objective::TotalAttack),
                    "spellScaling" => Ok(Objective::SpellScaling),
                    _ => Err(E::invalid_value(de::Unexpected::Str(v), &self)),
                }
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Objective, E> {
                if (v as usize) < ATTACK_POWER_TYPE_COUNT {
                    Ok(Objective::DamageType(v as usize))
                } else {
                    Err(E::invalid_value(de::Unexpected::Unsigned(v), &self))
                }
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Objective, E> {
                match u64::try_from(v) {
                    Ok(v) => self.visit_u64(v),
                    Err(_) => Err(E::invalid_value(de::Unexpected::Signed(v), &self)),
                }
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Objective, E> {
                if v >= 0.0 && v.fract() == 0.0 {
                    self.visit_u64(v as u64)
                } else {
                    Err(E::invalid_value(de::Unexpected::Float(v), &self))
                }
            }
        }
        deserializer.deserialize_any(ObjectiveVisitor)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OptimizeOptions {
    pub weapon: Arc<Weapon>,

    /// The actual upgrade level of this weapon (i.e. already converted for somber weapons)
    pub upgrade_level: u8,

    #[serde(default)]
    pub two_handing: bool,

    /// The character's current leveled attributes
    pub attributes: Attributes,

    /// Extra attribute points that don't count towards level, e.g. from talismans
    pub bonus_attributes: Attributes,

    pub objective: Objective,

    /// Enemy defenses. Only applies to AR objectives, not spell scaling
    pub defenses: Option<Defenses>,

    /// Motion value of the attack in percent, used along with defenses. Defaults to 100
    #[serde(default, deserialize_with = "js::opt_number")]
    pub motion_value: Option<f64>,

    /// The hits of a chosen attack. If set, the objective is the weighted sum of each hit's damage,
    /// each with its own motion value, rather than attack power (or damage with motionValue).
    pub hits: Option<Vec<AttackHit>>,

    /// Multipliers to damage dealt by damage type, after defenses
    pub damage_multipliers: Option<ByType<f64>>,

    /// If set, only find the best allocation for (at most) this many levels, rather than for every
    /// number of levels, which is much faster (e.g. for a respec at a fixed level)
    #[serde(default, deserialize_with = "js::opt_number")]
    pub only_levels: Option<f64>,

    /// Enemy negation for each physical type, used for each hit's physical damage
    pub physical_negation: Option<ByPhysicalType>,

    /// True for an attack that can't be done at all without the weapon's requirements (a skill):
    /// it does nothing while any is unmet, rather than having its scaling penalized
    pub needs_requirements: Option<bool>,

    /// The weapon whose scaling hits' spellBuffAttack uses: the catalyst's spell scaling for one
    /// stat, for every damage type (see getSpellBuffWeapon)
    pub spell_buff_weapon: Option<Arc<Weapon>>,

    /// The off hand weapon that powerstance hits with the left hand (offhand) use, with its attack
    /// and scaling at its own upgrade level placed at upgradeLevel (see alignWeapon)
    pub offhand_weapon: Option<Arc<Weapon>>,
}

impl OptimizeOptions {
    /// A copy with other hits and objective (TS `{ ...options, objective, hits }`)
    pub fn with_hits(&self, objective: Objective, hits: Option<Vec<AttackHit>>) -> OptimizeOptions {
        let OptimizeOptions {
            weapon,
            upgrade_level,
            two_handing,
            attributes,
            bonus_attributes,
            objective: _,
            defenses,
            motion_value,
            hits: _,
            damage_multipliers,
            only_levels,
            physical_negation,
            needs_requirements,
            spell_buff_weapon,
            offhand_weapon,
        } = self;
        OptimizeOptions {
            weapon: weapon.clone(),
            upgrade_level: *upgrade_level,
            two_handing: *two_handing,
            attributes: attributes.clone(),
            bonus_attributes: bonus_attributes.clone(),
            objective,
            defenses: defenses.clone(),
            motion_value: *motion_value,
            hits,
            damage_multipliers: damage_multipliers.clone(),
            only_levels: *only_levels,
            physical_negation: *physical_negation,
            needs_requirements: *needs_requirements,
            spell_buff_weapon: spell_buff_weapon.clone(),
            offhand_weapon: offhand_weapon.clone(),
        }
    }

    fn needs_requirements(&self) -> bool {
        self.needs_requirements == Some(true)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttackHit {
    #[serde(deserialize_with = "js::number")]
    pub motion_value: f64,
    /// Motion values for each damage type (by AttackPowerType) if they differ, e.g. a magic-only
    /// projectile. Otherwise motionValue applies to every damage type.
    #[serde(default, deserialize_with = "js::opt_numbers")]
    pub motion_values: Option<Vec<Option<f64>>>,
    /// How much this hit counts, e.g. less for later hits of a chain
    #[serde(deserialize_with = "js::number")]
    pub weight: f64,
    /// True if this hit doesn't get two handing's Strength bonus, e.g. the Lizard Greatsword's R2
    /// projectile
    pub no_two_hand_bonus: Option<bool>,
    pub physical_type: PhysicalType,
    /// Flat attack for each damage type (by AttackPowerType), already multiplied by the weapon's
    /// base attack rate, that scales with stats like base attack, e.g. Bloodfiend's Arm's R2 area
    /// attack
    #[serde(default, deserialize_with = "js::opt_numbers")]
    pub flat_attack: Option<Vec<Option<f64>>>,
    /// True for flat attack not added to the weapon's base attack, which doesn't scale
    pub fixed_flat_attack: Option<bool>,
    /// A weapon buff's flat attack for each damage type (by AttackPowerType), already multiplied by
    /// its motion value, which doesn't scale, e.g. Sacred Blade's 90 holy
    #[serde(default, deserialize_with = "js::opt_numbers")]
    pub buff_attack: Option<Vec<Option<f64>>>,
    /// A weapon buff's flat attack for each damage type, which scales like
    /// options.spellBuffWeapon, e.g. Electrify Armament's 75 lightning times the seal's Faith spell
    /// scaling
    #[serde(default, deserialize_with = "js::opt_numbers")]
    pub spell_buff_attack: Option<Vec<Option<f64>>>,
    /// Damage multipliers for this hit by damage type, after defenses, e.g. from talismans
    #[serde(default, deserialize_with = "js::opt_numbers")]
    pub damage_rates: Option<Vec<Option<f64>>>,
    /// Which stats scale this hit (its motion values' attack power and its flat attack), if not the
    /// weapon's own (overwriteAttackElementCorrectId), e.g. staves' melee hits use standard scaling
    pub attack_element_correct: Option<ByType<ByAttribute<Correct>>>,
    /// attackElementCorrect's Influence*CorrectRate, if any (see getWeaponAttack)
    pub attack_element_influence: Option<ByType<ByAttribute<f64>>>,
    /// True for a powerstance hit with the off hand weapon (options.offhandWeapon), if there is one
    pub offhand: Option<bool>,
}

impl AttackHit {
    fn no_two_hand_bonus(&self) -> bool {
        self.no_two_hand_bonus == Some(true)
    }

    fn offhand(&self) -> bool {
        self.offhand == Some(true)
    }

    /// `hit.motionValues?.[damageType] ?? hit.motionValue`
    fn motion_value_for(&self, damage_type: AttackPowerType) -> f64 {
        self.motion_values
            .as_ref()
            .and_then(|values| values.get(damage_type).copied().flatten())
            .unwrap_or(self.motion_value)
    }

    /// `hit.weight * (hit.damageRates?.[damageType] ?? 1)`
    fn factor(&self, damage_type: AttackPowerType) -> f64 {
        self.weight * by_type(&self.damage_rates, damage_type).unwrap_or(1.0)
    }
}

/// `values?.[damageType]` of an array by attack power type
fn by_type(values: &Option<Vec<Option<f64>>>, damage_type: AttackPowerType) -> Option<f64> {
    values.as_ref()?.get(damage_type).copied().flatten()
}

/// One of a term's hits: a hit of options.hits by index, which is also its source (TS `hit.source
/// ?? hit`), or a term's copy of it for its flat attack (motion value 100 for every damage type)
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TermHit {
    pub hit: usize,
    pub flat: bool,
}

impl TermHit {
    fn motion_value(self, hits: &[AttackHit], damage_type: AttackPowerType) -> f64 {
        if self.flat {
            100.0
        } else {
            hits[self.hit].motion_value_for(damage_type)
        }
    }
}

/// Each of the hits as a term's hit, if there are hits
fn all_term_hits(hits: Option<&[AttackHit]>) -> Option<Vec<TermHit>> {
    hits.map(|hits| (0..hits.len()).map(|hit| TermHit { hit, flat: false }).collect())
}

/// The options getDamage and the damage plans use (TS `DamageOptions`)
pub struct DamageOptions<'a> {
    pub motion_value: Option<f64>,
    pub hits: Option<&'a [AttackHit]>,
    pub physical_negation: Option<&'a ByPhysicalType>,
    pub damage_multipliers: Option<&'a ByType<f64>>,
    /// Each of hits as a term's hit, for terms that are for all of them
    all_hits: Option<Vec<TermHit>>,
}

impl<'a> DamageOptions<'a> {
    pub fn new(
        motion_value: Option<f64>,
        hits: Option<&'a [AttackHit]>,
        physical_negation: Option<&'a ByPhysicalType>,
        damage_multipliers: Option<&'a ByType<f64>>,
    ) -> Self {
        DamageOptions {
            motion_value,
            hits,
            physical_negation,
            damage_multipliers,
            all_hits: all_term_hits(hits),
        }
    }

    fn from_options(options: &'a OptimizeOptions) -> Self {
        Self::new(
            options.motion_value,
            options.hits.as_deref(),
            options.physical_negation.as_ref(),
            options.damage_multipliers.as_ref(),
        )
    }

    /// `term.hits ?? damageOptions.hits`
    fn term_hits<'b>(&'b self, term: &'b Term) -> Option<&'b [TermHit]> {
        term.hits.as_deref().or(self.all_hits.as_deref())
    }

    fn hit(&self, term_hit: TermHit) -> &'a AttackHit {
        &self.hits.expect("term hits come from options.hits")[term_hit.hit]
    }
}

/// When two handing, an attack's hits that don't get the Strength bonus need attack power without
/// it. @returns true if there's need to split them (TS: the split, or null)
fn split_hits_by_two_hand_bonus(
    weapon: &Weapon,
    two_handing: bool,
    hits: &[AttackHit],
    term_hits: Option<&[TermHit]>,
) -> bool {
    two_handing
        && weapon.paired != Some(true)
        && term_hits.is_some_and(|term_hits| term_hits.iter().any(|term_hit| hits[term_hit.hit].no_two_hand_bonus()))
}

/// The objective's value for one damage type with the given attack power: the attack power itself,
/// damage after enemy defenses, or the weighted damage of an attack's hits. Each hit is reduced by
/// defenses separately, since several smaller hits do less damage than one big one.
pub fn get_damage(
    damage_type: AttackPowerType,
    attack_power: f64,
    defense: Option<Defense>,
    damage_options: &DamageOptions,
) -> f64 {
    let term = Term::new(damage_type, attack_power, defense);
    get_plan_damage(&build_damage_plan(&[term], damage_options, false), &[attack_power])
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct OptimizationCurve {
    /// values[n] is the best objective value achievable by gaining at most n levels. With
    /// onlyLevels, values[0] is the value for `levels` levels instead.
    pub values: Vec<f64>,

    /// Allocation n (see get_allocation) is the leveled attributes that achieve values[n]
    pub allocations: PackedAllocations,

    /// False if a heuristic search was used, so the values may be slightly below optimal
    pub exact: bool,

    /// With onlyLevels, the number of levels values[0] is for (fewer if every stat is maxed)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub levels: Option<f64>,

    /// The best path found where each stat only rises; None with onlyLevels or fixed attributes
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<NoRespecPath>,
}

/// A leveling path where each stat only rises, next to an OptimizationCurve's optimum
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct NoRespecPath {
    /// values[n] is the objective after n levels along the path (same length as the curve's)
    pub values: Vec<f64>,
    /// Allocation n extends allocation n - 1 by at most one point
    pub allocations: PackedAllocations,
}

/// Maximum number of attribute combinations to try in an exhaustive search
const BRUTE_FORCE_LIMIT: f64 = 2_000_000.0;

/// Maximum work (see get_separable_work) for an exact search when the alternative is an approximate
/// one: up to about half a second for the few weapons that need it, e.g. Madding Hand
const EXACT_WORK_LIMIT: f64 = 100_000_000.0;

/// Roughly how many units of separable work (see get_separable_work) cost as much as one
/// brute-force combination, which evaluates every term and damage plan entry: measured on every
/// 20th test case, 16 took the optimizer from 32 s to 15 s with the same curves
const SEPARABLE_WORK_PER_COMBINATION: f64 = 16.0;

const EPSILON: f64 = 1e-9;

/// @returns the attributes with the bonus ones added, up to the most there can be
pub fn get_effective_attributes(leveled: &Attributes, bonus_attributes: &Attributes) -> Attributes {
    let mut attributes = leveled.clone();
    for attribute in Attribute::ALL {
        attributes.set(
            attribute,
            f64::min(
                MAX_ATTRIBUTE_VALUE as f64,
                leveled.get(attribute) + bonus_attributes.get(attribute),
            ),
        );
    }
    attributes
}

/// The weapon's attack with the given (effective) attributes, as getWeaponAttack
fn get_attack(
    options: &OptimizeOptions,
    weapon: &Weapon,
    attributes: Attributes,
    no_two_handing_scaling: bool,
    base_attack: Option<ByType<f64>>,
) -> Result<crate::calculator::WeaponAttackResult, CalcError> {
    get_weapon_attack(
        weapon,
        &WeaponAttackOptions {
            attributes,
            two_handing: Some(options.two_handing),
            no_two_handing_scaling: Some(no_two_handing_scaling),
            upgrade_level: options.upgrade_level,
            base_attack,
        },
    )
}

/// @returns the value of the objective for a weapon with the given leveled attributes, or None if
/// the objective doesn't apply to this weapon (e.g. spell scaling on a sword)
pub fn evaluate_objective(options: &OptimizeOptions, leveled: &Attributes) -> Result<Option<f64>, CalcError> {
    let weapon = &*options.weapon;
    if options.objective == Objective::SpellScaling {
        let effective = get_effective_attributes(leveled, &options.bonus_attributes);
        let spell_scaling = get_attack(options, weapon, effective, false, None)?.spell_scaling;
        let mut values = Vec::new();
        if weapon.sorcery_tool == Some(true) {
            values.push(spell_scaling.0[MAGIC].unwrap_or(0.0));
        }
        if weapon.incantation_tool == Some(true) {
            values.push(spell_scaling.0[HOLY].unwrap_or(0.0));
        }
        return Ok((!values.is_empty()).then(|| js_max(values)));
    }

    let Some(terms) = get_term_groups(options, true)?.and_then(|groups| groups.into_iter().next()) else {
        return Ok(None);
    };
    // An attack that needs the requirements does nothing while any is unmet
    if options.needs_requirements() {
        let effective = get_effective_attributes(leveled, &options.bonus_attributes);
        if !get_attack(options, weapon, effective, false, None)?
            .ineffective_attributes
            .is_empty()
        {
            return Ok(Some(0.0));
        }
    }
    let attack_powers = terms
        .iter()
        .map(|term| get_term_attack_power(options, term, leveled))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Some(get_terms_damage(
        &terms,
        &attack_powers,
        &DamageOptions::from_options(options),
        needs_combining(&terms, options),
    )))
}

/// A term's attack power with the given leveled attributes, using the regular calculator
/// (including the penalty for unmet requirements)
fn get_term_attack_power(options: &OptimizeOptions, term: &Term, leveled: &Attributes) -> Result<f64, CalcError> {
    let term_weapon = term.weapon.as_deref().unwrap_or(&options.weapon);
    let mut base_attack = ByType::default();
    base_attack.0[term.damage_type] = Some(term.base);
    let effective = get_effective_attributes(leveled, &options.bonus_attributes);
    // Hits without two handing's Strength bonus still meet requirements with it
    let attack = get_attack(
        options,
        term_weapon,
        effective,
        term.no_two_hand_bonus,
        Some(base_attack),
    )?;
    Ok(attack.attack_power.0[term.damage_type].unwrap_or(0.0))
}

/// One damage type contributing to the objective
#[derive(Clone, Debug)]
pub struct Term {
    pub damage_type: AttackPowerType,
    pub base: f64,
    pub defense: Option<Defense>,
    /// The hits this term is for, if not all of them: when an attack's hits are split by whether
    /// they get two handing's Strength bonus, or for a hit's flat attack
    pub hits: Option<Vec<TermHit>>,
    /// True if this term scales without two handing's Strength bonus
    pub no_two_hand_bonus: bool,
    /// The weapon whose scaling this term uses, if not the weapon itself, e.g. for flat attack
    pub weapon: Option<Arc<Weapon>>,
    /// True for a hit's flat attack rather than the weapon's base attack
    pub flat: bool,
    /// True if the weapon's requirements don't affect this term, e.g. a catalyst's spell buff
    pub no_requirements: bool,
}

impl Term {
    fn new(damage_type: AttackPowerType, base: f64, defense: Option<Defense>) -> Term {
        Term {
            damage_type,
            base,
            defense,
            hits: None,
            no_two_hand_bonus: false,
            weapon: None,
            flat: false,
            no_requirements: false,
        }
    }

    fn weapon<'a>(&'a self, weapon: &'a Weapon) -> &'a Weapon {
        self.weapon.as_deref().unwrap_or(weapon)
    }
}

/// True if a hit has attack of the same damage type in more than one term (e.g. its weapon damage
/// and flat attack), which the game adds before defenses
fn needs_combining(terms: &[Term], options: &OptimizeOptions) -> bool {
    let hits = options.hits.as_deref().unwrap_or(&[]);
    let all_hits = all_term_hits(Some(hits)).unwrap_or_default();
    let mut seen = HashSet::new();
    for term in terms {
        for &term_hit in term.hits.as_deref().unwrap_or(&all_hits) {
            if !truthy(term_hit.motion_value(hits, term.damage_type)) {
                continue;
            }
            if !seen.insert((term.damage_type, term_hit.hit)) {
                return true;
            }
        }
    }
    false
}

/// The damage of terms with the given attack powers, from their damage plan (see
/// build_damage_plan)
///
/// @param combine whether a hit's attack of the same damage type from several terms is added up
/// before defenses (see needs_combining)
fn get_terms_damage(terms: &[Term], attack_powers: &[f64], damage_options: &DamageOptions, combine: bool) -> f64 {
    get_plan_damage(&build_damage_plan(terms, damage_options, combine), attack_powers)
}

/// The weapon with a hit's own scaling (overwriteAttackElementCorrectId)
fn get_hit_scaling_weapon(weapon: &Weapon, hit: &AttackHit) -> Arc<Weapon> {
    Arc::new(Weapon {
        attack_element_correct: Arc::new(crate::weapon::CorrectTable(
            hit.attack_element_correct
                .clone()
                .expect("only for hits with their own scaling"),
        )),
        attack_element_influence: hit.attack_element_influence.clone(),
        ..weapon.clone()
    })
}

/// Hits that scale the same way (TS `Pick<Term, "hits" | "noTwoHandBonus" | "weapon">`)
struct HitGroup {
    hits: Vec<TermHit>,
    no_two_hand_bonus: bool,
    weapon: Option<Arc<Weapon>>,
}

/// Groups of an attack's hits that scale the same way, or None if they all scale like the weapon
fn get_hit_groups(
    weapon: &Weapon,
    two_handing: bool,
    all_hits: &[AttackHit],
    hits: Option<&[TermHit]>,
) -> Option<Vec<HitGroup>> {
    let hits = hits?;
    let split = split_hits_by_two_hand_bonus(weapon, two_handing, all_hits, Some(hits));
    // Keyed like the TS's JSON of the hit's scaling, in the order first seen
    type GroupKey<'a> = (
        bool,
        Option<&'a ByType<ByAttribute<Correct>>>,
        Option<&'a ByType<ByAttribute<f64>>>,
    );
    let mut keys: Vec<GroupKey> = Vec::new();
    let mut groups: Vec<HitGroup> = Vec::new();
    for &term_hit in hits {
        let hit = &all_hits[term_hit.hit];
        let no_two_hand_bonus = split && hit.no_two_hand_bonus();
        let key = (
            no_two_hand_bonus,
            hit.attack_element_correct.as_ref(),
            hit.attack_element_influence.as_ref(),
        );
        let index = match keys.iter().position(|k| *k == key) {
            Some(index) => index,
            None => {
                keys.push(key);
                groups.push(HitGroup {
                    hits: Vec::new(),
                    no_two_hand_bonus,
                    weapon: hit
                        .attack_element_correct
                        .is_some()
                        .then(|| get_hit_scaling_weapon(weapon, hit)),
                });
                groups.len() - 1
            }
        };
        groups[index].hits.push(term_hit);
    }
    if groups.len() == 1 && !groups[0].no_two_hand_bonus && groups[0].weapon.is_none() {
        None
    } else {
        Some(groups)
    }
}

/// The damage of one hit with the given leveled attributes, including its flat attack
pub fn get_hit_damage(options: &OptimizeOptions, hit: &AttackHit, leveled: &Attributes) -> Result<f64, CalcError> {
    let hit = AttackHit {
        weight: 1.0,
        ..hit.clone()
    };
    let options = options.with_hits(Objective::TotalAttack, Some(vec![hit]));
    Ok(evaluate_objective(&options, leveled)?.unwrap_or(0.0))
}

/// One hit's unrounded damage of each damage type that has any, from every term of that type that
/// the total counts (weapon, flat attack and buffs, even for types the weapon itself lacks)
pub fn get_hit_damage_by_type(
    options: &OptimizeOptions,
    hit: &AttackHit,
    leveled: &Attributes,
) -> Result<ByType<f64>, CalcError> {
    let hit = AttackHit {
        weight: 1.0,
        ..hit.clone()
    };
    let options = options.with_hits(Objective::TotalAttack, Some(vec![hit]));
    let mut result = ByType::default();
    let Some(terms) = get_term_groups(&options, true)?.and_then(|groups| groups.into_iter().next()) else {
        return Ok(result);
    };
    // (like the total, an attack that needs the requirements does nothing while any is unmet)
    if options.needs_requirements() {
        let effective = get_effective_attributes(leveled, &options.bonus_attributes);
        if !get_attack(&options, &options.weapon, effective, false, None)?
            .ineffective_attributes
            .is_empty()
        {
            return Ok(result);
        }
    }
    let damage_options = DamageOptions::from_options(&options);
    let combine = needs_combining(&terms, &options);
    for damage_type in ALL_DAMAGE_TYPES {
        let type_terms: Vec<Term> = terms
            .iter()
            .filter(|term| term.damage_type == damage_type)
            .cloned()
            .collect();
        if type_terms.is_empty() {
            continue;
        }
        let attack_powers = type_terms
            .iter()
            .map(|term| get_term_attack_power(&options, term, leveled))
            .collect::<Result<Vec<_>, _>>()?;
        let damage = get_terms_damage(&type_terms, &attack_powers, &damage_options, combine);
        if damage > 0.0 {
            result.0[damage_type] = Some(damage);
        }
    }
    Ok(result)
}

/// Terms for hits' flat attack: each hit's flat attack of each damage type is like a weapon base
/// attack scaled by the weapon's stats (or the hit's own attackElementCorrect), dealt only by that
/// hit
fn get_flat_terms(options: &OptimizeOptions, damage_types: &[AttackPowerType]) -> Vec<Term> {
    let weapon = &options.weapon;
    let Some(hits) = options.hits.as_deref() else {
        return Vec::new();
    };
    let all_hits = all_term_hits(Some(hits));
    let split = split_hits_by_two_hand_bonus(weapon, options.two_handing, hits, all_hits.as_deref())
        || (options.two_handing && weapon.paired != Some(true));
    let mut terms = Vec::new();
    // Keeps the weapon's Influence*CorrectRate, like the TS's `{ ...weapon, attackElementCorrect: {} }`
    let mut unscaled_weapon: Option<Arc<Weapon>> = None;
    let mut unscaled = || {
        unscaled_weapon
            .get_or_insert_with(|| {
                Arc::new(Weapon {
                    attack_element_correct: Arc::default(),
                    ..(**weapon).clone()
                })
            })
            .clone()
    };
    for (index, hit) in hits.iter().enumerate() {
        let hit_weapon = match &options.offhand_weapon {
            Some(offhand_weapon) if hit.offhand() => offhand_weapon,
            _ => weapon,
        };
        let parts: [(&Option<Vec<Option<f64>>>, bool); 3] = [
            (&hit.flat_attack, false),
            (&hit.buff_attack, false),
            (&hit.spell_buff_attack, true),
        ];
        for (part, (attack, no_requirements)) in parts.into_iter().enumerate() {
            let Some(attack) = attack else { continue };
            let scaling_weapon = match part {
                0 if hit.fixed_flat_attack == Some(true) => unscaled(),
                0 if hit.attack_element_correct.is_some() => get_hit_scaling_weapon(hit_weapon, hit),
                0 => hit_weapon.clone(),
                1 => unscaled(),
                _ => match &options.spell_buff_weapon {
                    Some(spell_buff_weapon) => spell_buff_weapon.clone(),
                    None => unscaled(),
                },
            };
            for &damage_type in damage_types {
                let Some(base) = attack.get(damage_type).copied().flatten().filter(|&b| truthy(b)) else {
                    continue;
                };
                terms.push(Term {
                    damage_type,
                    base,
                    defense: options.defenses.as_ref().and_then(|d| d.0[damage_type]),
                    hits: Some(vec![TermHit { hit: index, flat: true }]),
                    no_two_hand_bonus: split && hit.no_two_hand_bonus(),
                    weapon: Some(scaling_weapon.clone()),
                    flat: true,
                    no_requirements,
                });
            }
        }
    }
    terms
}

/// @returns alternative groups of terms to maximize (the objective is the best group), or None if
/// the objective doesn't apply to this weapon
pub fn get_term_groups(options: &OptimizeOptions, split_hits: bool) -> Result<Option<Vec<Vec<Term>>>, CalcError> {
    let weapon = &options.weapon;
    let damage_types: &[AttackPowerType] = match &options.objective {
        Objective::SpellScaling => {
            let mut groups = Vec::new();
            if weapon.sorcery_tool == Some(true) {
                groups.push(vec![Term::new(MAGIC, 100.0, None)]);
            }
            if weapon.incantation_tool == Some(true) {
                groups.push(vec![Term::new(HOLY, 100.0, None)]);
            }
            return Ok((!groups.is_empty()).then_some(groups));
        }
        Objective::TotalAttack => &ALL_DAMAGE_TYPES,
        Objective::DamageType(damage_type) => std::slice::from_ref(damage_type),
    };

    // Powerstance hits with an off hand weapon use its attack instead
    let hits = options.hits.as_deref();
    let all_hits = all_term_hits(hits);
    let offhand_hits: Option<Vec<TermHit>> = options
        .offhand_weapon
        .as_ref()
        .and(all_hits.as_ref())
        .map(|all| all.iter().copied().filter(|h| hits.unwrap()[h.hit].offhand()).collect());
    let has_offhand_hits = offhand_hits.as_ref().is_some_and(|h| !h.is_empty());
    // TS mainOptions.hits: the other hits if any are off hand, otherwise all
    let main_hits: Option<Vec<TermHit>> = if has_offhand_hits {
        all_hits.as_ref().map(|all| {
            all.iter()
                .copied()
                .filter(|h| !hits.unwrap()[h.hit].offhand())
                .collect()
        })
    } else {
        all_hits.clone()
    };

    // `term_weapon` is None for the weapon itself; `differs` is TS `termOptions !== options`
    let weapon_terms = |term_weapon: Option<&Arc<Weapon>>,
                        term_hits: Option<&Vec<TermHit>>,
                        differs: bool|
     -> Result<Vec<Term>, CalcError> {
        let scaling_weapon = term_weapon.unwrap_or(weapon);
        let term_attack = get_level_attack(scaling_weapon, options.upgrade_level)?;
        let mut terms: Vec<Term> = damage_types
            .iter()
            .filter_map(|&damage_type| {
                let base = term_attack.0[damage_type].filter(|&b| truthy(b))?;
                let defense = options.defenses.as_ref().and_then(|d| d.0[damage_type]);
                Some(Term {
                    weapon: term_weapon.cloned(),
                    hits: term_weapon.and(term_hits.cloned()),
                    ..Term::new(damage_type, base, defense)
                })
            })
            .collect();
        // Hits that scale differently (without two handing's Strength bonus, or with their own
        // attack element correction) get their own terms
        let groups = if split_hits {
            get_hit_groups(
                scaling_weapon,
                options.two_handing,
                hits.unwrap_or(&[]),
                term_hits.map(|h| h.as_slice()),
            )
        } else {
            None
        };
        if let Some(groups) = groups {
            terms = terms
                .iter()
                .flat_map(|term| {
                    groups.iter().map(|group| Term {
                        hits: Some(group.hits.clone()),
                        no_two_hand_bonus: group.no_two_hand_bonus,
                        weapon: group.weapon.clone().or_else(|| term.weapon.clone()),
                        ..term.clone()
                    })
                })
                .collect();
        } else if differs {
            for term in &mut terms {
                term.hits = term_hits.cloned();
            }
        }
        Ok(terms)
    };

    let mut terms = Vec::new();
    if main_hits.as_ref().is_some_and(|h| !h.is_empty()) || !has_offhand_hits {
        terms.extend(weapon_terms(None, main_hits.as_ref(), has_offhand_hits)?);
    }
    if has_offhand_hits {
        terms.extend(weapon_terms(
            options.offhand_weapon.as_ref(),
            offhand_hits.as_ref(),
            true,
        )?);
    }
    if terms.is_empty() {
        return Ok(None);
    }
    if split_hits {
        terms.extend(get_flat_terms(options, damage_types));
    }
    Ok(Some(vec![terms]))
}

/// What a scaled attack is, if not the weapon's own
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ScalingKind {
    /// The off hand weapon's attack (powerstance)
    Offhand,
    /// A hit's flat attack (e.g. a skill's)
    Flat,
    /// A weapon buff's attack scaled by the catalyst
    SpellBuff,
}

/// One of the scaling values an attack uses for an attribute, and what it applies to
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScalingSource {
    pub value: f64,
    pub damage_type: AttackPowerType,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<ScalingKind>,
}

/// @returns each attribute's nonzero scaling values for an attack's damage (each term whose hits
/// have a motion value for it), or None if there are no hits (so the weapon's own scaling applies)
fn get_scaling_sources(options: &OptimizeOptions) -> Result<Option<ByAttribute<Vec<ScalingSource>>>, CalcError> {
    let Some(hits) = options.hits.as_deref().filter(|hits| !hits.is_empty()) else {
        return Ok(None);
    };
    let Some(terms) = get_term_groups(options, true)?.and_then(|groups| groups.into_iter().next()) else {
        return Ok(None);
    };
    let all_hits = all_term_hits(Some(hits)).unwrap_or_default();
    let mut sources: ByAttribute<Vec<ScalingSource>> = ByAttribute::default();
    for term in &terms {
        let term_hits = term.hits.as_deref().unwrap_or(&all_hits);
        if !term_hits.iter().any(|h| h.motion_value(hits, term.damage_type) > 0.0) {
            continue;
        }
        let kind = if term.no_requirements {
            Some(ScalingKind::SpellBuff)
        } else if term.flat {
            Some(ScalingKind::Flat)
        } else if term_hits.iter().all(|h| hits[h.hit].offhand()) && options.offhand_weapon.is_some() {
            Some(ScalingKind::Offhand)
        } else {
            None
        };
        for attribute in Attribute::ALL {
            let value = get_attribute_scaling(
                term.weapon(&options.weapon),
                options.upgrade_level,
                term.damage_type,
                attribute,
            )?;
            if !truthy(value) {
                continue;
            }
            let list = sources.0[attribute as usize].get_or_insert_with(Vec::new);
            if !list
                .iter()
                .any(|source| source.value == value && source.damage_type == term.damage_type && source.kind == kind)
            {
                list.push(ScalingSource {
                    value,
                    damage_type: term.damage_type,
                    kind,
                });
            }
        }
    }
    Ok(Some(sources))
}

/// An attack's scaling for each attribute, and mixedScaling if it scales by more than one amount
/// (see get_attack_scaling)
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AttackScaling {
    pub scaling: ByAttribute<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mixed_scaling: Option<ByAttribute<Vec<ScalingSource>>>,
}

/// @returns an attack's scaling for each attribute: the highest of any damage it does (each term
/// whose hits have a motion value for it), e.g. Flame of the Redmanes's fire, which only scales
/// with Strength, whatever the weapon's own scaling (without hits, the weapon's own); and
/// mixedScaling: each attribute's scaling values and what they apply to, only for attributes the
/// attack scales by more than one amount (as shown, in whole percent), e.g. a skill's flat attack
/// that scales with less Faith than the weapon's own holy
pub fn get_attack_scaling(options: &OptimizeOptions) -> Result<AttackScaling, CalcError> {
    let Some(sources) = get_scaling_sources(options)? else {
        let mut scaling = ByAttribute::default();
        for attribute in Attribute::ALL {
            scaling.0[attribute as usize] = get_level_scaling(&options.weapon, options.upgrade_level, attribute);
        }
        return Ok(AttackScaling {
            scaling,
            mixed_scaling: None,
        });
    };
    let mut scaling: ByAttribute<f64> = ByAttribute::default();
    let mut mixed: ByAttribute<Vec<ScalingSource>> = ByAttribute::default();
    for attribute in Attribute::ALL {
        let list = sources.get(attribute).map_or(&[][..], |l| l.as_slice());
        for source in list {
            if source.value > scaling.get(attribute).copied().unwrap_or(0.0) {
                scaling.0[attribute as usize] = Some(source.value);
            }
        }
        let mut rounded: Vec<f64> = Vec::new();
        for source in list {
            let value = js_round(source.value * 100.0);
            if !rounded.contains(&value) {
                rounded.push(value);
            }
        }
        if rounded.len() > 1 {
            mixed.0[attribute as usize] = Some(list.to_vec());
        }
    }
    let has_mixed = mixed.entries().next().is_some();
    Ok(AttackScaling {
        scaling,
        mixed_scaling: has_mixed.then_some(mixed),
    })
}

/// Precomputed per-attribute data for quickly evaluating one group of terms. Only attributes that
/// can affect the objective are included.
struct Model<'a> {
    attributes: Vec<Attribute>,
    terms: Vec<Term>,
    damage_options: DamageOptions<'a>,
    /// The terms' damage, worked out ahead of time for evaluate_model
    plan: DamagePlan,

    /// The current leveled value of each attribute, i.e. the lowest value allowed
    min: Vec<usize>,

    /// contributions[(i * terms + t) * VALUE_COUNT + v] is attack power added to term t when
    /// attribute i is leveled to v (see Model::contributions)
    contributions: Vec<f64>,

    /// unmet[i][v] is true if attribute i at leveled value v doesn't meet the weapon requirement
    unmet: Vec<Vec<bool>>,

    /// Bitmask of attributes (by index) whose unmet requirement penalizes each term
    penalty_masks: Vec<u32>,

    /// What a penalized term's attack power is multiplied by (0 for attacks that need
    /// requirements)
    penalty_multiplier: f64,

    /// For each term whose damage type has Influence*CorrectRate, whose attack power doesn't just
    /// add up (see combine_influenced_multipliers), its attributes' scaling multipliers; None for
    /// the others. Models with any can't use the searches that rely on adding up contributions.
    influence: Vec<Option<InfluencedTerm>>,
}

impl Model<'_> {
    /// The attack power attribute i adds to term t at each leveled value
    fn contributions(&self, i: usize, t: usize) -> &[f64] {
        let start = (i * self.terms.len() + t) * VALUE_COUNT;
        &self.contributions[start..start + VALUE_COUNT]
    }

    fn contribution(&self, i: usize, t: usize, value: usize) -> f64 {
        self.contributions[(i * self.terms.len() + t) * VALUE_COUNT + value]
    }
}

struct InfluencedTerm {
    /// multipliers[i][v] is the multiplier of model attribute i at leveled value v (None if none)
    multipliers: Vec<Option<Vec<f64>>>,
    /// The multipliers of the other attributes the term scales with, which can't change
    fixed: Vec<f64>,
}

/// The damage of a group of terms as a list of entries that only need the terms' attack powers,
/// since everything else (hits, motion values, defenses, negation, multipliers) is the same for
/// every allocation tried. Entry e deals
///
///   factor[e] * f(sum of coefficient[j] * attack power of term term_index[j], defense[e])
///
/// over j from entry_start[e] to entry_start[e + 1] - 1, where f applies the defense multiplier, or
/// does nothing if defense[e] is negative (no defense). The optimizer's model builds one plan and
/// evaluates it for every allocation it tries; the regular calculation builds one each time.
struct DamagePlan {
    /// Each term's attack power before scaling
    base: Vec<f64>,
    /// Where each entry's terms start in term_index and coefficient, plus the end of the last
    entry_start: Vec<usize>,
    term_index: Vec<usize>,
    /// The term's motion value, divided by 100
    coefficient: Vec<f64>,
    defense: Vec<f64>,
    /// Hit weight, damage rate, damage type multiplier and negation
    factor: Vec<f64>,
}

/// A number as the TS's string key has it: -0 is 0, and every NaN the same
fn key_bits(value: f64) -> u64 {
    if value == 0.0 {
        0
    } else if value.is_nan() {
        f64::NAN.to_bits()
    } else {
        value.to_bits()
    }
}

fn build_damage_plan(terms: &[Term], damage_options: &DamageOptions, combine: bool) -> DamagePlan {
    let motion_value = damage_options.motion_value;
    let physical_negation = damage_options.physical_negation;
    let damage_multipliers = damage_options.damage_multipliers;
    // Entries with the same parts and defense are one, with their factors added up, since the
    // damage is linear in the factor (e.g. a powerstance attack's hits with the same motion value)
    struct Entry {
        parts: Vec<(usize, f64)>,
        defense: f64,
        factor: f64,
    }
    let mut entries: Vec<Entry> = Vec::new();
    let mut entry_ids: HashMap<Vec<u64>, usize> = HashMap::new();
    let mut add_entry =
        |parts: Vec<(usize, f64)>, damage_type: AttackPowerType, defense: Option<Defense>, factor: f64| {
            let entry_factor = damage_multipliers.and_then(|m| m.0[damage_type]).unwrap_or(1.0)
                * factor
                * defense.map_or(1.0, |d| (100.0 - d.negation) / 100.0);
            let entry_defense = defense.map_or(-1.0, |d| d.defense);
            let mut key = vec![key_bits(entry_defense)];
            for &(t, coefficient) in &parts {
                key.push(t as u64);
                key.push(key_bits(coefficient));
            }
            match entry_ids.get(&key) {
                Some(&id) => entries[id].factor += entry_factor,
                None => {
                    entry_ids.insert(key, entries.len());
                    entries.push(Entry {
                        parts,
                        defense: entry_defense,
                        factor: entry_factor,
                    });
                }
            }
        };
    // Physical damage uses each hit's own negation for its physical type
    let get_hit_defense =
        |damage_type: AttackPowerType, hit: &AttackHit, defense: Option<Defense>| match (defense, physical_negation) {
            (Some(defense), Some(negation)) if damage_type == PHYSICAL => Some(Defense {
                negation: negation.get(hit.physical_type),
                ..defense
            }),
            _ => defense,
        };
    let all_hits = damage_options.hits.unwrap_or(&[]);

    if combine {
        // Each hit's attack of each damage type, added up across terms like the game
        let mut defenses: [Option<Defense>; ATTACK_POWER_TYPE_COUNT] = [None; ATTACK_POWER_TYPE_COUNT];
        // Each source hit, with its parts by damage type
        type Parts = Vec<(usize, f64)>;
        let mut combined: Vec<(usize, Vec<Parts>)> = Vec::new();
        let mut combined_ids: Vec<Option<usize>> = vec![None; all_hits.len()];
        for (t, term) in terms.iter().enumerate() {
            defenses[term.damage_type] = term.defense;
            for &term_hit in damage_options.term_hits(term).unwrap_or(&[]) {
                let hit_motion_value = term_hit.motion_value(all_hits, term.damage_type);
                if !truthy(hit_motion_value) {
                    continue;
                }
                let id = *combined_ids[term_hit.hit].get_or_insert_with(|| {
                    combined.push((term_hit.hit, vec![Vec::new(); ATTACK_POWER_TYPE_COUNT]));
                    combined.len() - 1
                });
                combined[id].1[term.damage_type].push((t, hit_motion_value / 100.0));
            }
        }
        for (hit, by_type) in combined {
            let hit = &all_hits[hit];
            for (damage_type, parts) in by_type.into_iter().enumerate() {
                if parts.is_empty() {
                    continue;
                }
                add_entry(
                    parts,
                    damage_type,
                    get_hit_defense(damage_type, hit, defenses[damage_type]),
                    hit.factor(damage_type),
                );
            }
        }
    } else {
        // Each term's damage on its own: attack power (or damage with a motion value) without
        // hits, otherwise each hit's
        for (t, term) in terms.iter().enumerate() {
            let damage_type = term.damage_type;
            let Some(hits) = damage_options.term_hits(term) else {
                let coefficient = if term.defense.is_some() {
                    motion_value.unwrap_or(100.0) / 100.0
                } else {
                    1.0
                };
                add_entry(vec![(t, coefficient)], damage_type, term.defense, 1.0);
                continue;
            };
            for &term_hit in hits {
                let hit_motion_value = term_hit.motion_value(all_hits, damage_type);
                if !truthy(hit_motion_value) {
                    continue;
                }
                let hit = damage_options.hit(term_hit);
                add_entry(
                    vec![(t, hit_motion_value / 100.0)],
                    damage_type,
                    get_hit_defense(damage_type, hit, term.defense),
                    hit.factor(damage_type),
                );
            }
        }
    }

    let part_count = entries.iter().map(|entry| entry.parts.len()).sum();
    let mut plan = DamagePlan {
        base: terms.iter().map(|term| term.base).collect(),
        entry_start: Vec::with_capacity(entries.len() + 1),
        term_index: Vec::with_capacity(part_count),
        coefficient: Vec::with_capacity(part_count),
        defense: entries.iter().map(|entry| entry.defense).collect(),
        factor: entries.iter().map(|entry| entry.factor).collect(),
    };
    for entry in &entries {
        plan.entry_start.push(plan.term_index.len());
        for &(t, coefficient) in &entry.parts {
            plan.term_index.push(t);
            plan.coefficient.push(coefficient);
        }
    }
    plan.entry_start.push(plan.term_index.len());
    plan
}

/// An influenced term's attack power (see Model::influence) with the given attribute values
fn get_influenced_attack_power(
    InfluencedTerm { multipliers, fixed }: &InfluencedTerm,
    base: f64,
    values: &[usize],
) -> f64 {
    let mut sum = 1.0;
    let mut lowest = f64::INFINITY;
    let mut add = |multiplier: f64| {
        sum += multiplier - 1.0;
        if multiplier < lowest {
            lowest = multiplier;
        }
    };
    for (i, attribute_multipliers) in multipliers.iter().enumerate() {
        if let Some(attribute_multipliers) = attribute_multipliers {
            add(attribute_multipliers[values[i]]);
        }
    }
    fixed.iter().copied().for_each(add);
    base * if lowest < 1.0 { lowest } else { sum }
}

fn get_max_levels(model: &Model) -> i64 {
    model
        .min
        .iter()
        .map(|&min| MAX_ATTRIBUTE_VALUE as i64 - min as i64)
        .sum()
}

/// Evaluate the objective for one group of terms, including requirement penalties and defenses
///
/// @param attack_powers scratch space for each term's attack power
fn evaluate_model(model: &Model, values: &[usize], attack_powers: &mut [f64]) -> f64 {
    let base = &model.plan.base;
    let k = values.len();

    let mut unmet_mask = 0u32;
    for i in 0..k {
        if model.unmet[i][values[i]] {
            unmet_mask |= 1 << i;
        }
    }

    for t in 0..base.len() {
        if unmet_mask & model.penalty_masks[t] != 0 {
            attack_powers[t] = base[t] * model.penalty_multiplier;
            continue;
        }
        if let Some(influence) = &model.influence[t] {
            attack_powers[t] = get_influenced_attack_power(influence, base[t], values);
            continue;
        }
        let mut attack_power = base[t];
        for (i, &value) in values.iter().enumerate() {
            attack_power += model.contribution(i, t, value);
        }
        attack_powers[t] = attack_power;
    }
    get_plan_damage(&model.plan, attack_powers)
}

/// The damage of a group of terms with the given attack powers, from its damage plan
fn get_plan_damage(plan: &DamagePlan, attack_powers: &[f64]) -> f64 {
    let mut total = 0.0;
    let DamagePlan {
        term_index,
        coefficient,
        defense,
        factor,
        ..
    } = plan;
    if term_index.len() == factor.len() {
        // Each entry has one term (entry e's is at e)
        for e in 0..factor.len() {
            let attack = coefficient[e] * attack_powers[term_index[e]];
            let d = defense[e];
            total += factor[e] * if d < 0.0 { attack } else { apply_defense(attack, d) };
        }
        return total;
    }
    for e in 0..factor.len() {
        total += get_entry_damage(plan, attack_powers, e);
    }
    total
}

/// The damage of one of a damage plan's entries with the given attack powers
fn get_entry_damage(plan: &DamagePlan, attack_powers: &[f64], e: usize) -> f64 {
    let mut attack = 0.0;
    for j in plan.entry_start[e]..plan.entry_start[e + 1] {
        attack += plan.coefficient[j] * attack_powers[plan.term_index[j]];
    }
    let d = plan.defense[e];
    plan.factor[e] * if d < 0.0 { attack } else { apply_defense(attack, d) }
}

/// How much each term's attack power is worth without defenses: e.g. its motion values and damage
/// multiplier, i.e. its damage with 1 attack power
fn get_slopes(model: &Model) -> Vec<f64> {
    let terms: Vec<Term> = model
        .terms
        .iter()
        .map(|term| Term {
            defense: None,
            ..term.clone()
        })
        .collect();
    let plan = build_damage_plan(&terms, &model.damage_options, false);
    (0..terms.len())
        .map(|t| {
            let mut attack_powers = vec![0.0; terms.len()];
            attack_powers[t] = 1.0;
            get_plan_damage(&plan, &attack_powers)
        })
        .collect()
}

/// `value` of a curve, NaN out of its range (`undefined` in JS arithmetic)
fn curve_at(curve: &Curve, value: f64) -> f64 {
    if value >= 0.0 && value.fract() == 0.0 {
        curve.0.get(value as usize).copied().unwrap_or(f64::NAN)
    } else {
        f64::NAN
    }
}

/// True if the weapon's attack element correction scales the damage type with the attribute
fn scales_with(weapon: &Weapon, damage_type: AttackPowerType, attribute: Attribute) -> bool {
    weapon.attack_element_correct.0 .0[damage_type]
        .as_ref()
        .and_then(|correct| correct.get(attribute))
        .is_some_and(Correct::applies)
}

fn build_model<'a>(options: &'a OptimizeOptions, terms: Vec<Term>) -> Result<Model<'a>, CalcError> {
    let weapon = &*options.weapon;
    let upgrade_level = options.upgrade_level;
    let two_handing = options.two_handing;
    let needs_requirements = options.needs_requirements();
    let has_requirement = |attribute| weapon.requirements.get(attribute).is_some();

    let mut attribute_set = Vec::new();
    for attribute in Attribute::ALL {
        // An attack that needs the requirements (a skill) needs every one, even of an attribute its
        // hits don't scale with (e.g. Beast's Roar's bullet only scales with Dex, but a
        // Giant-Crusher can't use it without 60 Strength)
        let mut matters = needs_requirements && has_requirement(attribute);
        for term in &terms {
            if matters {
                break;
            }
            let term_weapon = term.weapon(weapon);
            if !scales_with(term_weapon, term.damage_type, attribute) {
                continue;
            }
            // Attributes with no scaling only matter if they can incur a requirement penalty
            matters = get_attribute_scaling(term_weapon, upgrade_level, term.damage_type, attribute)? > 0.0
                || has_requirement(attribute);
        }
        if matters {
            attribute_set.push(attribute);
        }
    }

    let damage_options = DamageOptions::from_options(options);
    let plan = build_damage_plan(&terms, &damage_options, needs_combining(&terms, options));
    let min: Vec<usize> = attribute_set
        .iter()
        .map(|&attribute| options.attributes.get(attribute) as usize)
        .collect();
    // An attack that needs the requirements does nothing while any is unmet
    let mut penalty_masks: Vec<u32> = terms
        .iter()
        .map(|term| {
            let term_weapon = term.weapon(weapon);
            attribute_set
                .iter()
                .enumerate()
                .filter(|&(_, &attribute)| {
                    if needs_requirements {
                        weapon.requirements.get(attribute).is_some()
                    } else {
                        !term.no_requirements && scales_with(term_weapon, term.damage_type, attribute)
                    }
                })
                .fold(0, |mask, (i, _)| mask | (1 << i))
        })
        .collect();

    let term_count = terms.len();
    let mut contributions = vec![0.0; attribute_set.len() * term_count * VALUE_COUNT];
    let mut unmet = Vec::with_capacity(attribute_set.len());
    let two_hand_bonus = gets_two_hand_bonus(weapon, two_handing);
    for (i, &attribute) in attribute_set.iter().enumerate() {
        let requirement = weapon.requirements.requirement(attribute);
        let mut attribute_unmet = vec![false; VALUE_COUNT];
        // Each term's scaling with the attribute and its curve (as get_attribute_bonus reads them)
        let term_scalings = terms
            .iter()
            .map(|term| get_attribute_scaling(term.weapon(weapon), upgrade_level, term.damage_type, attribute))
            .collect::<Result<Vec<_>, _>>()?;
        let term_graphs: Vec<Option<&Curve>> = terms
            .iter()
            .map(|term| term.weapon(weapon).calc_correct_graphs.0[term.damage_type].as_ref())
            .collect();

        for value in min[i]..=MAX_ATTRIBUTE_VALUE {
            // The value used for scaling and requirements, after bonuses and two handing (as
            // get_effective_attributes and adjust_attributes_for_two_handing work it out)
            let effective_value = f64::min(
                MAX_ATTRIBUTE_VALUE as f64,
                value as f64 + options.bonus_attributes.get(attribute),
            );
            let adjusted_value = if attribute == Attribute::Str && two_hand_bonus {
                (effective_value * 1.5).floor()
            } else {
                effective_value
            };

            attribute_unmet[value] = adjusted_value < requirement;
            for (t, term) in terms.iter().enumerate() {
                let scaling = term_scalings[t];
                let scaled = if truthy(scaling) {
                    let graph = term_graphs[t].ok_or_else(|| {
                        CalcError(format!(
                            "{} has no scaling curve for attack type {}",
                            term.weapon(weapon).name,
                            term.damage_type
                        ))
                    })?;
                    let graph_value = if term.no_two_hand_bonus {
                        effective_value
                    } else {
                        adjusted_value
                    };
                    curve_at(graph, graph_value) * scaling
                } else {
                    0.0
                };
                contributions[(i * term_count + t) * VALUE_COUNT + value] = term.base * scaled;
            }
        }
        unmet.push(attribute_unmet);
    }

    let mut influence = Vec::with_capacity(term_count);
    for (t, term) in terms.iter().enumerate() {
        let term_weapon = term.weapon(weapon);
        let Some(term_influence) = term_weapon
            .attack_element_influence
            .as_ref()
            .and_then(|influence| influence.0[term.damage_type].as_ref())
        else {
            influence.push(None);
            continue;
        };
        // Unmet requirements are part of the multipliers, unless the attack needs them all
        if !needs_requirements {
            penalty_masks[t] = 0;
        }
        // An attribute's multiplier at the given leveled attributes, like get_weapon_attack's
        let get_multiplier = |attribute: Attribute, leveled: &Attributes| {
            let effective = get_effective_attributes(leveled, &options.bonus_attributes);
            let adjusted = adjust_attributes_for_two_handing(weapon, &effective, two_handing);
            get_influenced_multiplier(
                term_weapon,
                upgrade_level,
                term.damage_type,
                attribute,
                term_influence.get(attribute).copied().unwrap_or(1.0),
                if term.no_two_hand_bonus { &effective } else { &adjusted }.get(attribute),
                adjusted.get(attribute) < weapon.requirements.requirement(attribute),
            )
        };
        let scaling: Vec<Attribute> = Attribute::ALL
            .into_iter()
            .filter(|&attribute| scales_with(term_weapon, term.damage_type, attribute))
            .collect();
        let mut multipliers = Vec::with_capacity(attribute_set.len());
        for (i, &attribute) in attribute_set.iter().enumerate() {
            if !scaling.contains(&attribute) {
                multipliers.push(None);
                continue;
            }
            let mut attribute_multipliers = vec![0.0; VALUE_COUNT];
            let mut leveled = options.attributes.clone();
            for value in min[i]..=MAX_ATTRIBUTE_VALUE {
                leveled.set(attribute, value as f64);
                attribute_multipliers[value] = get_multiplier(attribute, &leveled)?;
            }
            multipliers.push(Some(attribute_multipliers));
        }
        let fixed = scaling
            .iter()
            .filter(|attribute| !attribute_set.contains(attribute))
            .map(|&attribute| get_multiplier(attribute, &options.attributes))
            .collect::<Result<Vec<_>, _>>()?;
        influence.push(Some(InfluencedTerm { multipliers, fixed }));
    }

    Ok(Model {
        attributes: attribute_set,
        terms,
        damage_options,
        plan,
        min,
        contributions,
        unmet,
        penalty_masks,
        penalty_multiplier: if needs_requirements {
            0.0
        } else {
            INEFFECTIVE_PENALTY_MULTIPLIER
        },
        influence,
    })
}

/// The best attribute values (indexed by model attribute) for each number of levels, 0 to the most
/// levels; None where a search found none (TS: a hole in the array)
type Allocations = Vec<Option<Vec<usize>>>;

/// Exact optimization when the objective is a sum of attack power (or a monotonic function of a
/// single damage type's attack power). Given which requirements are met, every attribute adds an
/// independent amount, so a knapsack-style dynamic program over attributes finds the best
/// allocation for every number of levels at once. Each combination of met/unmet requirements is
/// tried separately.
fn optimize_linear(model: &Model, max_levels: usize) -> Allocations {
    let k = model.attributes.len();
    let min = &model.min;
    // With defenses there's only one term, and any positive weight gives the same result
    let slopes = get_slopes(model);

    let mut best = vec![f64::NEG_INFINITY; max_levels + 1];
    let mut allocations: Allocations = vec![None; max_levels + 1];

    let initially_unmet = get_initially_unmet(model);

    for met_mask in 0u32..1 << k {
        if met_mask & !initially_unmet != 0 {
            continue;
        }

        let Some(lower) = get_lower_bounds(model, met_mask) else {
            continue;
        };

        // Requirements not chosen are assumed unmet. This undervalues allocations that meet them
        // anyway, but those are covered when the corresponding bit of met_mask is set.
        let assumed_unmet = initially_unmet & !met_mask;
        let penalized: Vec<bool> = (0..model.terms.len())
            .map(|t| model.penalty_masks[t] & assumed_unmet != 0)
            .collect();
        let constant = model.terms.iter().enumerate().fold(0.0, |sum, (t, term)| {
            sum + slopes[t]
                * if penalized[t] {
                    term.base * model.penalty_multiplier
                } else {
                    term.base
                }
        });

        let mut dp = vec![0.0; max_levels + 1]; // at most n levels, so unspent levels are allowed
        let mut choices: Vec<Vec<usize>> = Vec::with_capacity(k);
        for i in 0..k {
            let mut gain = vec![0.0; VALUE_COUNT];
            for value in lower[i]..=MAX_ATTRIBUTE_VALUE {
                for t in 0..model.terms.len() {
                    if !penalized[t] {
                        gain[value] += slopes[t] * model.contribution(i, t, value);
                    }
                }
            }

            let mut next = vec![f64::NEG_INFINITY; max_levels + 1];
            let mut choice = vec![0; max_levels + 1];
            for n in 0..=max_levels {
                for value in lower[i]..=MAX_ATTRIBUTE_VALUE {
                    let cost = value - min[i];
                    if cost > n {
                        break;
                    }
                    let candidate = dp[n - cost] + gain[value];
                    if candidate > next[n] + EPSILON {
                        next[n] = candidate;
                        choice[n] = value;
                    }
                }
            }
            dp = next;
            choices.push(choice);
        }

        for n in 0..=max_levels {
            let total = constant + dp[n];
            if total > best[n] + EPSILON {
                best[n] = total;
                let mut values = vec![0; k];
                let mut remaining = n;
                for i in (0..k).rev() {
                    values[i] = choices[i][remaining];
                    remaining -= values[i] - min[i];
                }
                allocations[n] = Some(values);
            }
        }
    }

    allocations
}

/// @returns the values worth trying for each attribute in an exhaustive search. Attributes that
/// only matter because of a requirement penalty only need to be left alone or raised to meet it.
fn get_candidate_values(model: &Model) -> Vec<Vec<usize>> {
    (0..model.attributes.len())
        .map(|i| {
            let min = model.min[i];
            let range = min..=MAX_ATTRIBUTE_VALUE;
            if (0..model.terms.len()).any(|t| model.contributions(i, t).iter().any(|&c| truthy(c))) {
                return range.collect();
            }
            match range.into_iter().find(|&value| !model.unmet[i][value]) {
                Some(met) if met != min => vec![min, met],
                _ => vec![min],
            }
        })
        .collect()
}

/// Exact optimization for any objective by trying every combination of attribute values
fn optimize_brute_force(model: &Model, max_levels: usize) -> Allocations {
    let k = model.attributes.len();
    // Nothing to level, e.g. an attack whose damage doesn't scale
    if k == 0 {
        return vec![Some(Vec::new())];
    }
    let mut best = vec![f64::NEG_INFINITY; max_levels + 1];
    let mut allocations: Allocations = vec![None; max_levels + 1];

    let candidates = get_candidate_values(model);
    let mut indices = vec![0; k];
    let mut values: Vec<usize> = candidates.iter().map(|values| values[0]).collect();

    // The first attribute changes fastest, so the others' contributions to each term's attack
    // power (and their unmet requirements and cost) are only added up again when one of them
    // changes
    let base = &model.plan.base;
    let term_count = base.len();
    let mut attack_powers = vec![0.0; term_count];
    let mut rest = vec![0.0; term_count];
    let mut rest_unmet = 0u32;
    let mut rest_cost = 0;
    let update_rest = |values: &[usize], rest: &mut [f64], rest_unmet: &mut u32, rest_cost: &mut usize| {
        *rest_unmet = 0;
        *rest_cost = 0;
        rest.fill(0.0);
        for i in 1..k {
            if model.unmet[i][values[i]] {
                *rest_unmet |= 1 << i;
            }
            *rest_cost += values[i] - model.min[i];
            for (t, rest) in rest.iter_mut().enumerate() {
                *rest += model.contribution(i, t, values[i]);
            }
        }
    };
    update_rest(&values, &mut rest, &mut rest_unmet, &mut rest_cost);
    let influenced = model.influence.iter().any(Option::is_some);

    loop {
        let first = values[0];
        let cost = rest_cost + first - model.min[0];
        if cost <= max_levels {
            let value = if influenced {
                evaluate_model(model, &values, &mut attack_powers)
            } else {
                let unmet_mask = rest_unmet | u32::from(model.unmet[0][first]);
                for t in 0..term_count {
                    attack_powers[t] = if unmet_mask & model.penalty_masks[t] != 0 {
                        base[t] * model.penalty_multiplier
                    } else {
                        base[t] + model.contribution(0, t, first) + rest[t]
                    };
                }
                get_plan_damage(&model.plan, &attack_powers)
            };
            if value > best[cost] + EPSILON {
                best[cost] = value;
                allocations[cost] = Some(values.clone());
            }
        }

        // Advance to the next combination
        let mut i = 0;
        while i < k && indices[i] == candidates[i].len() - 1 {
            indices[i] = 0;
            values[i] = candidates[i][0];
            i += 1;
        }
        if i == k {
            break;
        }
        indices[i] += 1;
        values[i] = candidates[i][indices[i]];
        if i > 0 {
            update_rest(&values, &mut rest, &mut rest_unmet, &mut rest_cost);
        }
    }

    allow_unspent_levels(&mut best, &mut allocations);

    allocations
}

/// @returns a bitmask for each term of the attributes its attack power scales with
fn get_term_dependencies(model: &Model) -> Vec<u32> {
    let k = model.attributes.len();
    (0..model.terms.len())
        .map(|t| {
            (0..k)
                .filter(|&i| model.contributions(i, t).iter().any(|&c| truthy(c)))
                .fold(0, |mask, i| mask | (1 << i))
        })
        .collect()
}

/// A set of terms whose damage depends on its attributes, but not on any other attributes except
/// the fixed ones (see optimize_separable)
struct Component {
    terms: Vec<usize>,
    /// The damage plan's entries for the terms
    entries: Vec<usize>,
    /// Bitmask of the attributes the terms scale with, apart from the fixed ones
    attributes: u32,
    /// The terms that scale with those attributes
    scaling: Vec<usize>,
}

/// Splits terms into components that don't share attributes (apart from the fixed ones) or damage
/// plan entries
///
/// @param penalized which terms' attack power is constant, since a requirement is assumed unmet
fn get_components(model: &Model, dependencies: &[u32], free: u32, penalized: Option<&[bool]>) -> Vec<Component> {
    let plan = &model.plan;
    let term_count = dependencies.len();
    let mut parent: Vec<usize> = (0..term_count).collect();
    fn find(parent: &mut [usize], t: usize) -> usize {
        if parent[t] == t {
            t
        } else {
            let root = find(parent, parent[t]);
            parent[t] = root;
            root
        }
    }
    fn union(parent: &mut [usize], a: usize, b: usize) {
        let a = find(parent, a);
        let b = find(parent, b);
        parent[a] = b;
    }
    let entry_count = plan.entry_start.len() - 1;
    for e in 0..entry_count {
        for j in plan.entry_start[e] + 1..plan.entry_start[e + 1] {
            union(&mut parent, plan.term_index[j], plan.term_index[plan.entry_start[e]]);
        }
    }
    let scales = |t: usize| {
        if penalized.is_some_and(|penalized| penalized[t]) {
            0
        } else {
            dependencies[t] & free
        }
    };
    let mut i = 0;
    while free >> i != 0 {
        if free & (1 << i) != 0 {
            let mut first = None;
            for t in 0..term_count {
                if scales(t) & (1 << i) == 0 {
                    continue;
                }
                match first {
                    None => first = Some(t),
                    Some(first) => union(&mut parent, t, first),
                }
            }
        }
        i += 1;
    }

    let mut components: Vec<Component> = Vec::new();
    let mut component_ids: HashMap<usize, usize> = HashMap::new();
    let mut get_component = |parent: &mut [usize], t: usize, components: &mut Vec<Component>| {
        let root = find(parent, t);
        *component_ids.entry(root).or_insert_with(|| {
            components.push(Component {
                terms: Vec::new(),
                entries: Vec::new(),
                attributes: 0,
                scaling: Vec::new(),
            });
            components.len() - 1
        })
    };
    for t in 0..term_count {
        let c = get_component(&mut parent, t, &mut components);
        let component = &mut components[c];
        component.terms.push(t);
        if scales(t) != 0 {
            component.attributes |= scales(t);
            component.scaling.push(t);
        }
    }
    for e in 0..entry_count {
        let c = get_component(&mut parent, plan.term_index[plan.entry_start[e]], &mut components);
        components[c].entries.push(e);
    }
    components
}

/// True if a component's damage only depends on one quantity of its attributes: either it has at
/// most one attribute, or they add the same multiple of each term's base attack power to every
/// term (e.g. a hit's flat attack scales like the weapon), so the terms' attack powers all rise
/// together
fn is_solvable(model: &Model, component: &Component) -> bool {
    let attributes = component.attributes;
    if attributes.count_ones() <= 1 {
        return true;
    }
    let base = &model.plan.base;
    let (&first, rest) = component
        .scaling
        .split_first()
        .expect("a component with attributes has terms that scale");
    if !(base[first] > 0.0) {
        return false;
    }
    let mut i = 0;
    while attributes >> i != 0 {
        if attributes & (1 << i) != 0 {
            for &t in rest {
                if !(base[t] > 0.0) {
                    return false;
                }
                for value in 0..=MAX_ATTRIBUTE_VALUE {
                    let scaled = model.contribution(i, t, value) * base[first];
                    let expected = model.contribution(i, first, value) * base[t];
                    if (scaled - expected).abs() > 1e-9 * f64::max(1.0, expected.abs()) {
                        return false;
                    }
                }
            }
        }
        i += 1;
    }
    true
}

/// The attributes optimize_separable fixes (as a bitmask), and how many combinations of their
/// values there are
#[derive(Clone, Copy)]
struct Separation {
    fixed: u32,
    combinations: f64,
}

/// @returns the cheapest set of attributes that optimize_separable can fix, or None if there's none
fn choose_fixed_attributes(model: &Model, dependencies: &[u32]) -> Option<Separation> {
    let k = model.attributes.len();
    let sizes: Vec<f64> = get_candidate_values(model)
        .iter()
        .map(|values| values.len() as f64)
        .collect();
    let mut best: Option<Separation> = None;
    for fixed in 0u32..1 << k {
        let mut combinations = 1.0;
        for (i, size) in sizes.iter().enumerate() {
            if fixed & (1 << i) != 0 {
                combinations *= size;
            }
        }
        if best.is_some_and(|best| combinations >= best.combinations) {
            continue;
        }
        let free = ((1 << k) - 1) & !fixed;
        let components = get_components(model, dependencies, free, None);
        if components.iter().all(|component| is_solvable(model, component)) {
            best = Some(Separation { fixed, combinations });
        }
    }
    best
}

/// @returns each attribute's lowest value: its minimum, raised to meet the requirements chosen to
/// be met in met_mask, or None if one can't be met
fn get_lower_bounds(model: &Model, met_mask: u32) -> Option<Vec<usize>> {
    let mut lower = model.min.clone();
    for i in 0..model.attributes.len() {
        if met_mask & (1 << i) != 0 {
            while lower[i] <= MAX_ATTRIBUTE_VALUE && model.unmet[i][lower[i]] {
                lower[i] += 1;
            }
            if lower[i] > MAX_ATTRIBUTE_VALUE {
                return None;
            }
        }
    }
    Some(lower)
}

/// Lets each level count keep a better allocation from fewer levels, leaving levels unspent
fn allow_unspent_levels(best: &mut [f64], allocations: &mut Allocations) {
    for n in 1..best.len() {
        if best[n - 1] >= best[n] {
            best[n] = best[n - 1];
            allocations[n] = allocations[n - 1].clone();
        }
    }
}

fn get_initially_unmet(model: &Model) -> u32 {
    (0..model.attributes.len())
        .filter(|&i| model.unmet[i][model.min[i]])
        .fold(0, |mask, i| mask | (1 << i))
}

/// @returns roughly how many evaluations optimize_separable takes, comparable to the number of
/// combinations an exhaustive search tries
fn get_separable_work(model: &Model, dependencies: &[u32], separation: Separation, max_levels: usize) -> f64 {
    let k = model.attributes.len();
    let free = ((1 << k) - 1) & !separation.fixed;
    let mut per_value = 0;
    // The length of the components' curves combined so far
    let mut length = 0;
    for component in get_components(model, dependencies, free, None) {
        let mut levels = 0;
        for i in 0..k {
            if component.attributes & (1 << i) != 0 {
                levels += MAX_ATTRIBUTE_VALUE - model.min[i];
            }
        }
        levels = levels.min(max_levels);
        // Evaluating the component at each number of levels, then combining it with the others
        per_value += levels + 1;
        if length != 0 {
            per_value += length * (levels + 1);
        }
        length = if length != 0 {
            (length + levels).min(max_levels + 1)
        } else {
            levels + 1
        };
    }
    f64::from(1u32 << get_initially_unmet(model).count_ones()) * separation.combinations * per_value as f64
}

/// For each number of a component's extra levels (above each attribute's lower bound), the values
/// of its attributes that do the most damage
struct ComponentChoices {
    attributes: Vec<usize>,
    /// The most extra levels it can use
    levels: usize,
    /// values[m * attributes.len() + j] is attribute j's value with m extra levels
    values: Vec<usize>,
}

/// The knapsack-style dynamic program of optimize_linear for one component's attributes,
/// maximizing the attack power they add (to any of its terms, since they all rise together). With
/// one attribute, every value is a choice.
fn get_component_choices(model: &Model, component: &Component, lower: &[usize], max_levels: usize) -> ComponentChoices {
    let attributes: Vec<usize> = (0..model.attributes.len())
        .filter(|&i| component.attributes & (1 << i) != 0)
        .collect();
    let levels = max_levels.min(attributes.iter().map(|&i| MAX_ATTRIBUTE_VALUE - lower[i]).sum());
    let mut values = vec![0; (levels + 1) * attributes.len()];
    if attributes.len() == 1 {
        for (m, value) in values.iter_mut().enumerate() {
            *value = lower[attributes[0]] + m;
        }
        return ComponentChoices {
            attributes,
            levels,
            values,
        };
    }

    let mut dp = vec![0.0; levels + 1]; // at most m levels, so unspent levels are allowed
    let mut choices: Vec<Vec<usize>> = Vec::with_capacity(attributes.len());
    for &i in &attributes {
        let mut gain = vec![0.0; VALUE_COUNT];
        for value in lower[i]..=MAX_ATTRIBUTE_VALUE {
            for &t in &component.scaling {
                gain[value] += model.contribution(i, t, value);
            }
        }
        let mut next = vec![f64::NEG_INFINITY; levels + 1];
        let mut choice = vec![0; levels + 1];
        for m in 0..=levels {
            for value in lower[i]..=MAX_ATTRIBUTE_VALUE {
                let cost = value - lower[i];
                if cost > m {
                    break;
                }
                let candidate = dp[m - cost] + gain[value];
                if candidate > next[m] + EPSILON {
                    next[m] = candidate;
                    choice[m] = value;
                }
            }
        }
        dp = next;
        choices.push(choice);
    }
    let count = attributes.len();
    for m in 0..=levels {
        let mut remaining = m;
        for j in (0..count).rev() {
            let value = choices[j][remaining];
            values[m * count + j] = value;
            remaining -= value - lower[attributes[j]];
        }
    }
    ComponentChoices {
        attributes,
        levels,
        values,
    }
}

/// Writes the best of a + b for every total length into curve, with the length of b used for each
/// into split (buffers reused between calls, so only their first `length` values count)
/// @returns the length of the combined curve
fn combine_curves(
    a: &[f64],
    a_length: usize,
    b: &[f64],
    b_length: usize,
    max_length: usize,
    curve: &mut [f64],
    split: &mut [usize],
) -> usize {
    let length = (a_length + b_length - 1).min(max_length);
    curve[..length].fill(f64::NEG_INFINITY);
    for i in 0..a_length.min(length) {
        for j in 0..b_length.min(length - i) {
            let value = a[i] + b[j];
            if value > curve[i + j] {
                curve[i + j] = value;
                split[i + j] = j;
            }
        }
    }
    length
}

/// Exact optimization for any objective whose attributes can be split into independent groups
/// once a few of them are fixed. Damage is a sum over the damage plan's entries, and each term's
/// attack power a sum over attributes, so terms that share no attributes (or entries) can be
/// optimized separately. Within a group, if every term's attack power rises with the same quantity
/// (e.g. it's one term), the most damage for each number of levels comes from the most of that
/// quantity, which optimize_linear's dynamic program finds. Attributes that would link groups, like
/// Strength for a Fire weapon's physical and fire damage, are fixed to each of their values in
/// turn.
///
/// Like optimize_linear, each combination of met/unmet requirements is tried separately, so
/// requirement penalties don't link attributes.
///
/// @param fixed bitmask of the attributes to fix, from choose_fixed_attributes
fn optimize_separable(model: &Model, max_levels: usize, fixed: u32) -> Allocations {
    let k = model.attributes.len();
    if k == 0 {
        return vec![Some(Vec::new())];
    }
    let min = &model.min;
    let plan = &model.plan;
    let term_count = plan.base.len();
    let dependencies = get_term_dependencies(model);
    let fixed_attributes: Vec<usize> = (0..k).filter(|&i| fixed & (1 << i) != 0).collect();
    let free = ((1 << k) - 1) & !fixed;

    let mut best = vec![f64::NEG_INFINITY; max_levels + 1];
    let mut allocations: Allocations = vec![None; max_levels + 1];
    let initially_unmet = get_initially_unmet(model);
    let mut fixed_attack_powers = vec![0.0; term_count];
    let mut attack_powers = vec![0.0; term_count];

    for met_mask in 0u32..1 << k {
        if met_mask & !initially_unmet != 0 {
            continue;
        }

        let Some(lower) = get_lower_bounds(model, met_mask) else {
            continue;
        };
        let forced_levels: usize = lower.iter().zip(min).map(|(lower, min)| lower - min).sum();
        if forced_levels > max_levels {
            continue;
        }

        // Requirements not chosen are assumed unmet, as in optimize_linear
        let assumed_unmet = initially_unmet & !met_mask;
        let penalized: Vec<bool> = (0..term_count)
            .map(|t| model.penalty_masks[t] & assumed_unmet != 0)
            .collect();
        let components = get_components(model, &dependencies, free, Some(&penalized));
        let choices: Vec<ComponentChoices> = components
            .iter()
            .map(|component| get_component_choices(model, component, &lower, max_levels - forced_levels))
            .collect();
        // Buffers for each component's curve, and for the curves combined up to it and their
        // splits
        let mut component_curves: Vec<Vec<f64>> = choices.iter().map(|choice| vec![0.0; choice.levels + 1]).collect();
        let mut combined_curves: Vec<Vec<f64>> = choices
            .iter()
            .map(|_| vec![0.0; max_levels - forced_levels + 1])
            .collect();
        let mut splits: Vec<Vec<usize>> = choices
            .iter()
            .map(|_| vec![0; max_levels - forced_levels + 1])
            .collect();

        // Try every combination of the fixed attributes' values, starting from their lower
        // bounds. Attributes in no component only matter for their requirements, so stay at their
        // lower bound.
        let mut values = lower.clone();
        loop {
            let fixed_levels = forced_levels + fixed_attributes.iter().map(|&i| values[i] - lower[i]).sum::<usize>();
            if fixed_levels <= max_levels {
                for t in 0..term_count {
                    let mut attack_power = plan.base[t];
                    if penalized[t] {
                        attack_power *= model.penalty_multiplier;
                    } else {
                        for &i in &fixed_attributes {
                            attack_power += model.contribution(i, t, values[i]);
                        }
                    }
                    fixed_attack_powers[t] = attack_power;
                }

                // Each component's damage for every number of extra levels, added up
                let budget = max_levels - fixed_levels;
                let mut total_length = 1;
                for (c, component) in components.iter().enumerate() {
                    let choice = &choices[c];
                    let count = choice.attributes.len();
                    let curve_length = choice.levels.min(budget) + 1;
                    let curve = &mut component_curves[c];
                    for (m, point) in curve.iter_mut().enumerate().take(curve_length) {
                        for &t in &component.terms {
                            let mut attack_power = fixed_attack_powers[t];
                            if !penalized[t] {
                                for j in 0..count {
                                    attack_power +=
                                        model.contribution(choice.attributes[j], t, choice.values[m * count + j]);
                                }
                            }
                            attack_powers[t] = attack_power;
                        }
                        let mut damage = 0.0;
                        for &e in &component.entries {
                            damage += get_entry_damage(plan, &attack_powers, e);
                        }
                        *point = damage;
                    }
                    if c == 0 {
                        total_length = curve_length;
                    } else {
                        let (before, after) = combined_curves.split_at_mut(c);
                        let total: &[f64] = if c == 1 { &component_curves[0] } else { &before[c - 1] };
                        total_length = combine_curves(
                            total,
                            total_length,
                            &component_curves[c],
                            curve_length,
                            budget + 1,
                            &mut after[0],
                            &mut splits[c],
                        );
                    }
                }
                let total: &[f64] = match components.len() {
                    0 => &[0.0],
                    1 => &component_curves[0],
                    n => &combined_curves[n - 1],
                };

                for (r, &value) in total.iter().enumerate().take(total_length) {
                    let n = fixed_levels + r;
                    if !(value > best[n] + EPSILON) {
                        continue;
                    }
                    best[n] = value;
                    // Each component's share of the extra levels, from the last combined to the
                    // first
                    let mut allocation = values.clone();
                    let mut remaining = r;
                    for c in (0..components.len()).rev() {
                        let m = if c > 0 { splits[c][remaining] } else { remaining };
                        remaining -= m;
                        let choice = &choices[c];
                        let count = choice.attributes.len();
                        for (j, &i) in choice.attributes.iter().enumerate() {
                            allocation[i] = choice.values[m * count + j];
                        }
                    }
                    allocations[n] = Some(allocation);
                }
            }

            // Advance to the next combination of the fixed attributes' values
            let mut j = 0;
            while j < fixed_attributes.len() && values[fixed_attributes[j]] == MAX_ATTRIBUTE_VALUE {
                values[fixed_attributes[j]] = lower[fixed_attributes[j]];
                j += 1;
            }
            if j == fixed_attributes.len() {
                break;
            }
            values[fixed_attributes[j]] += 1;
        }
    }

    allow_unspent_levels(&mut best, &mut allocations);

    allocations
}

/// Approximate optimization for objectives that can't be optimized exactly in a reasonable time,
/// starting from the exact attack power optimum and improving it by moving levels between
/// attributes
fn optimize_local_search(model: &Model, max_levels: usize, only_last: bool) -> Result<Allocations, CalcError> {
    let k = model.attributes.len();
    let seeds = optimize_linear(model, max_levels);
    const STEPS: [usize; 6] = [1, 2, 3, 5, 10, 20];
    let mut attack_powers = vec![0.0; model.terms.len()];

    let mut allocations: Allocations = vec![None; max_levels + 1];
    let mut previous = model.min.clone();
    for n in (if only_last { max_levels } else { 0 })..=max_levels {
        // Candidates: the attack power optimum, and the previous result plus one level anywhere
        let seed = seeds[n]
            .clone()
            .ok_or_else(|| CalcError(format!("No attack power optimum for {n} levels")))?;
        let mut candidates = vec![seed];
        for i in 0..k {
            if n == 0 || only_last {
                break;
            }
            if previous[i] < MAX_ATTRIBUTE_VALUE {
                let mut candidate = previous.clone();
                candidate[i] += 1;
                candidates.push(candidate);
            }
        }

        let mut candidates = candidates.into_iter();
        let mut current = candidates.next().expect("the seed");
        let mut current_value = evaluate_model(model, &current, &mut attack_powers);
        for candidate in candidates {
            let value = evaluate_model(model, &candidate, &mut attack_powers);
            if value > current_value + EPSILON {
                current = candidate;
                current_value = value;
            }
        }

        // Hill climb by moving levels from one attribute to another
        let mut improved = true;
        while improved {
            improved = false;
            for from in 0..k {
                for to in 0..k {
                    if from == to {
                        continue;
                    }
                    for step in STEPS {
                        if current[from] < model.min[from] + step || current[to] + step > MAX_ATTRIBUTE_VALUE {
                            continue;
                        }
                        let mut candidate = current.clone();
                        candidate[from] -= step;
                        candidate[to] += step;
                        let value = evaluate_model(model, &candidate, &mut attack_powers);
                        if value > current_value + EPSILON {
                            current = candidate;
                            current_value = value;
                            improved = true;
                        }
                    }
                }
            }
        }

        allocations[n] = Some(current.clone());
        previous = current;
    }

    Ok(allocations)
}

/// Find the best attribute allocation for every number of levels gained
///
/// @returns None if the objective doesn't apply to this weapon
pub fn optimize_attributes(options: &OptimizeOptions) -> Result<Option<OptimizationCurve>, CalcError> {
    let Some(term_groups) = get_term_groups(options, true)? else {
        return Ok(None);
    };

    let mut exact = true;
    let only_levels = options.only_levels;
    let mut curves: Vec<Vec<(Attributes, f64)>> = Vec::with_capacity(term_groups.len());
    let mut models = Vec::with_capacity(term_groups.len());
    for terms in term_groups {
        let model = build_model(options, terms)?;
        let max_levels = f64::min(get_max_levels(&model) as f64, only_levels.unwrap_or(f64::INFINITY));
        if !(max_levels >= 0.0) {
            return Err(CalcError(format!("Can't optimize for {max_levels} levels")));
        }
        let max_levels = max_levels as usize;

        // Influenced terms' attack power doesn't add up, so only exhaustive and local searches
        // work
        let additive = model.influence.iter().all(Option::is_none);
        let linear = additive && (model.terms.len() == 1 || model.terms.iter().all(|term| term.defense.is_none()));
        let allocations = if linear {
            optimize_linear(&model, max_levels)
        } else {
            // Split the attributes into independent groups if that's quicker than trying
            // everything
            let combinations = get_candidate_values(&model)
                .iter()
                .fold(1.0, |product, values| product * values.len() as f64);
            let dependencies = get_term_dependencies(&model);
            let separation = choose_fixed_attributes(&model, &dependencies);
            // Exact searches are worth more time when the alternative is an approximate one
            let work_limit = if combinations <= BRUTE_FORCE_LIMIT {
                combinations * SEPARABLE_WORK_PER_COMBINATION
            } else {
                EXACT_WORK_LIMIT
            };
            match separation {
                Some(separation)
                    if additive && get_separable_work(&model, &dependencies, separation, max_levels) <= work_limit =>
                {
                    optimize_separable(&model, max_levels, separation.fixed)
                }
                _ if combinations <= BRUTE_FORCE_LIMIT => optimize_brute_force(&model, max_levels),
                _ => {
                    exact = false;
                    optimize_local_search(&model, max_levels, only_levels.is_some())?
                }
            }
        };

        // (with onlyLevels, only the last allocation is used)
        let used = if only_levels.is_some() {
            &allocations[allocations.len().saturating_sub(1)..]
        } else {
            &allocations[..]
        };
        let mut attack_powers = vec![0.0; model.terms.len()];
        let curve = used
            .iter()
            .map(|values| {
                let values = values
                    .as_ref()
                    .ok_or_else(|| CalcError("A level count has no allocation".to_owned()))?;
                let mut attributes = options.attributes.clone();
                for (i, &attribute) in model.attributes.iter().enumerate() {
                    attributes.set(attribute, values[i] as f64);
                }
                // The model's value is the regular calculator's (the tests check that), only much
                // quicker
                Ok((attributes, evaluate_model(&model, values, &mut attack_powers)))
            })
            .collect::<Result<Vec<_>, CalcError>>()?;
        if curve.is_empty() {
            return Err(CalcError("No allocations".to_owned()));
        }
        curves.push(curve);
        models.push(model);
    }

    // With onlyLevels, just the best of the groups' last allocations
    if only_levels.is_some() {
        let mut best_value = f64::NEG_INFINITY;
        let mut best_allocation = &options.attributes;
        let mut levels = 0.0;
        for curve in &curves {
            let (allocation, value) = curve.last().expect("curves aren't empty");
            if *value > best_value + EPSILON {
                best_value = *value;
                best_allocation = allocation;
                // Levels that don't increase the value aren't spent
                levels = Attribute::ALL.into_iter().fold(0.0, |sum, attribute| {
                    sum + allocation.get(attribute) - options.attributes.get(attribute)
                });
            }
        }
        return Ok(Some(OptimizationCurve {
            values: vec![best_value],
            allocations: pack_allocations(std::slice::from_ref(best_allocation))?,
            exact,
            levels: Some(levels),
            path: None,
        }));
    }

    // Combine the groups by taking the best at each number of levels
    let length = curves.iter().map(Vec::len).max().unwrap_or(0);
    let mut values: Vec<f64> = Vec::with_capacity(length);
    let mut allocations: Vec<Attributes> = Vec::with_capacity(length);
    for n in 0..length {
        let mut best_value = if n > 0 { values[n - 1] } else { f64::NEG_INFINITY };
        let mut best_allocation = if n > 0 {
            &allocations[n - 1]
        } else {
            &options.attributes
        };
        for curve in &curves {
            let (allocation, value) = &curve[n.min(curve.len() - 1)];
            if *value > best_value + EPSILON {
                best_value = *value;
                best_allocation = allocation;
            }
        }
        let best_allocation = best_allocation.clone();
        values.push(best_value);
        allocations.push(best_allocation);
    }

    let path = find_path(options, &models, &values, &allocations)?;
    Ok(Some(OptimizationCurve {
        values,
        allocations: pack_allocations(&allocations)?,
        exact,
        levels: None,
        path: Some(path),
    }))
}

/// The no-respec path along a combined curve: from its start to the smallest allocation reaching
/// its max value, scored by the best of the groups' models, padded with the end to the curve's
/// length
fn find_path(
    options: &OptimizeOptions,
    models: &[Model],
    values: &[f64],
    allocations: &[Attributes],
) -> Result<NoRespecPath, CalcError> {
    let last = *values.last().ok_or_else(|| CalcError("No allocations".to_owned()))?;
    let end_index = values
        .iter()
        .position(|&value| value >= last - EPSILON)
        .expect("the last value reaches itself");

    // The attributes any model reads, and where each model's are among them
    let dimensions: Vec<Attribute> = Attribute::ALL
        .into_iter()
        .filter(|attribute| models.iter().any(|model| model.attributes.contains(attribute)))
        .collect();
    let model_dimensions: Vec<Vec<usize>> = models
        .iter()
        .map(|model| {
            model
                .attributes
                .iter()
                .map(|attribute| dimensions.iter().position(|d| d == attribute).expect("in the union"))
                .collect()
        })
        .collect();
    let read = |attributes: &Attributes| -> Vec<usize> {
        dimensions
            .iter()
            .map(|&attribute| attributes.get(attribute) as usize)
            .collect()
    };
    let start = read(&allocations[0]);
    let end = read(&allocations[end_index]);
    // Allocation n spends n points; the final run's lookup by path index relies on it
    debug_assert_eq!(start.iter().zip(&end).map(|(s, e)| e - s).sum::<usize>(), end_index);

    // Where each unmet requirement is first met, per model that has the attribute
    let stops: Vec<Vec<usize>> = (0..dimensions.len())
        .map(|d| {
            let mut stops: Vec<usize> = models
                .iter()
                .zip(&model_dimensions)
                .filter_map(|(model, indices)| {
                    let i = indices.iter().position(|&index| index == d)?;
                    let min = model.min[i];
                    if !model.unmet[i][min] {
                        return None;
                    }
                    (min..model.unmet[i].len()).find(|&v| !model.unmet[i][v])
                })
                .collect();
            stops.sort_unstable();
            stops.dedup();
            stops
        })
        .collect();

    let mut attack_powers = vec![0.0; models.iter().map(|model| model.terms.len()).max().unwrap_or(0)];
    let mut model_values: Vec<Vec<usize>> = models.iter().map(|model| vec![0; model.attributes.len()]).collect();
    let mut evaluate = |point: &[usize]| -> f64 {
        let mut best = f64::NEG_INFINITY;
        for ((model, indices), values) in models.iter().zip(&model_dimensions).zip(&mut model_values) {
            for (value, &index) in values.iter_mut().zip(indices) {
                *value = point[index];
            }
            best = best.max(evaluate_model(model, values, &mut attack_powers[..model.terms.len()]));
        }
        best
    };

    // The curve's last run of nested allocations (each the one before plus one point), back from
    // the end
    let mut run_points = vec![end.clone()];
    let mut from = end_index;
    while from > 0 {
        let before = read(&allocations[from - 1]);
        let after = &run_points[run_points.len() - 1];
        let nested = before.iter().zip(after).all(|(b, a)| b <= a)
            && before.iter().sum::<usize>() + 1 == after.iter().sum::<usize>();
        if !nested {
            break;
        }
        run_points.push(before);
        from -= 1;
    }
    run_points.reverse();
    let run = path::FinalRun {
        from,
        points: &run_points,
        values: &values[from..=end_index],
    };
    let (points, point_values) = path::find_spliced_path(&start, &end, &stops, Some(&run), values, &mut evaluate);
    if points.len() > values.len() {
        return Err(CalcError(format!(
            "A no-respec path of {} allocations is longer than its curve's {}",
            points.len(),
            values.len()
        )));
    }
    let mut path_values = point_values;
    path_values.resize(values.len(), *path_values.last().expect("a path has its start"));
    let mut path_allocations = Vec::with_capacity(values.len());
    for n in 0..values.len() {
        let point = &points[n.min(points.len() - 1)];
        let mut attributes = options.attributes.clone();
        for (&attribute, &value) in dimensions.iter().zip(point) {
            attributes.set(attribute, value as f64);
        }
        path_allocations.push(attributes);
    }
    Ok(NoRespecPath {
        values: path_values,
        allocations: pack_allocations(&path_allocations)?,
    })
}

/// One damage type's contribution to the objective, split into base attack and the bonus from
/// each attribute
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BreakdownRow {
    pub damage_type: AttackPowerType,

    /// Base attack (or 100 for spell scaling), after the penalty if requirements aren't met
    pub base: f64,

    /// Attack power added by each attribute
    pub attributes: ByAttribute<f64>,

    /// True if requirements aren't met, so the base is reduced and attributes add nothing
    pub penalized: bool,

    /// Attack power added by weapon buffs (e.g. a grease, or Bloodflame Blade scaled by the
    /// catalyst)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buff: Option<f64>,

    /// Attack power (or spell scaling) for this damage type, including buffs'
    pub total: f64,

    /// Damage after enemy defenses, if enabled
    #[serde(skip_serializing_if = "Option::is_none")]
    pub damage: Option<f64>,

    /// True if this is the single damage type being maximized
    pub maximized: bool,

    /// True if the weapon has no attack power of this type, and only a chosen attack's flat attack
    /// deals it (so only damage applies, and any buff's attack power)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub flat_only: Option<bool>,
}

/// Break down where the objective value comes from for the given leveled attributes. When
/// maximizing a single damage type, every damage type the weapon deals is still included.
pub fn get_breakdown(options: &OptimizeOptions, leveled: &Attributes) -> Result<Vec<BreakdownRow>, CalcError> {
    let weapon = &*options.weapon;
    let upgrade_level = options.upgrade_level;
    let attributes = get_effective_attributes(leveled, &options.bonus_attributes);
    let adjusted_attributes = adjust_attributes_for_two_handing(weapon, &attributes, options.two_handing);
    let ineffective_attributes = get_attack(options, weapon, attributes, false, None)?.ineffective_attributes;

    let objective = options.objective;
    let single_damage_type = matches!(objective, Objective::DamageType(_));
    let total_options_copy;
    let total_options = if single_damage_type {
        total_options_copy = options.with_hits(Objective::TotalAttack, options.hits.clone());
        &total_options_copy
    } else {
        options
    };
    let is_maximized = |damage_type: AttackPowerType| objective == Objective::DamageType(damage_type);
    let terms = get_term_groups(total_options, false)?;
    // Damage by damage type, from every term including those for hits that scale differently and
    // flat attack
    let damage_options = DamageOptions::from_options(options);
    let mut damage_by_type: Vec<(AttackPowerType, f64)> = Vec::new();
    if options.hits.is_some() || options.defenses.is_some() || options.damage_multipliers.is_some() {
        let all_terms = get_term_groups(total_options, true)?
            .and_then(|groups| groups.into_iter().next())
            .unwrap_or_default();
        let combine = needs_combining(&all_terms, options);
        for damage_type in ALL_DAMAGE_TYPES {
            let type_terms: Vec<Term> = all_terms
                .iter()
                .filter(|term| term.damage_type == damage_type)
                .cloned()
                .collect();
            if type_terms.is_empty() {
                continue;
            }
            let attack_powers = type_terms
                .iter()
                .map(|term| get_term_attack_power(options, term, leveled))
                .collect::<Result<Vec<_>, _>>()?;
            damage_by_type.push((
                damage_type,
                get_terms_damage(&type_terms, &attack_powers, &damage_options, combine),
            ));
        }
    }

    // Attack power is shown with the scaling the chosen attack's hits use, if they all overwrite
    // it the same way, e.g. staves' melee hits scale like regular weapons, not with the staff's own
    // scaling the game's menu shows
    let weapon_hits: Vec<&AttackHit> = options
        .hits
        .iter()
        .flatten()
        .filter(|hit| match &hit.motion_values {
            Some(motion_values) => motion_values.iter().flatten().any(|&mv| mv > 0.0),
            None => hit.motion_value > 0.0,
        })
        .collect();
    let scaling_weapon_copy;
    let scaling_weapon: &Weapon = match weapon_hits.first() {
        Some(first_hit)
            if first_hit.attack_element_correct.is_some()
                && weapon_hits.iter().all(|hit| {
                    hit.attack_element_correct == first_hit.attack_element_correct
                        && hit.attack_element_influence == first_hit.attack_element_influence
                }) =>
        {
            scaling_weapon_copy = get_hit_scaling_weapon(weapon, first_hit);
            &scaling_weapon_copy
        }
        _ => weapon,
    };

    let mut rows = Vec::new();
    for term in terms.into_iter().flatten().flatten() {
        let Term {
            damage_type,
            base,
            defense,
            ..
        } = term;
        let penalized = ineffective_attributes
            .iter()
            .any(|&attribute| scales_with(scaling_weapon, damage_type, attribute));

        let mut row = BreakdownRow {
            damage_type,
            base: if penalized {
                base * INEFFECTIVE_PENALTY_MULTIPLIER
            } else {
                base
            },
            attributes: ByAttribute::default(),
            penalized,
            buff: None,
            total: 0.0,
            damage: None,
            maximized: is_maximized(damage_type),
            flat_only: None,
        };
        row.total = row.base;

        // With Influence*CorrectRate, each attribute's share is its multiplier minus 1, unless one
        // below 1 caps the total (see combine_influenced_multipliers), which then has no shares
        let influence = scaling_weapon
            .attack_element_influence
            .as_ref()
            .and_then(|influence| influence.0[damage_type].as_ref());
        if let Some(influence) = influence {
            row.base = base;
            let multipliers = Attribute::ALL
                .into_iter()
                .filter(|&attribute| scales_with(scaling_weapon, damage_type, attribute))
                .map(|attribute| {
                    Ok((
                        attribute,
                        get_influenced_multiplier(
                            scaling_weapon,
                            upgrade_level,
                            damage_type,
                            attribute,
                            influence.get(attribute).copied().unwrap_or(1.0),
                            adjusted_attributes.get(attribute),
                            ineffective_attributes.contains(&attribute),
                        )?,
                    ))
                })
                .collect::<Result<Vec<_>, CalcError>>()?;
            let scaling = combine_influenced_multipliers(multipliers.iter().map(|&(_, m)| m));
            if multipliers.iter().all(|&(_, multiplier)| multiplier >= 1.0) {
                for &(attribute, multiplier) in &multipliers {
                    if multiplier != 1.0 {
                        row.attributes.0[attribute as usize] = Some(base * (multiplier - 1.0));
                    }
                }
            }
            row.total = base * scaling;
        } else if !penalized {
            for attribute in Attribute::ALL {
                if truthy(get_attribute_scaling(
                    scaling_weapon,
                    upgrade_level,
                    damage_type,
                    attribute,
                )?) {
                    let bonus = base
                        * get_attribute_bonus(
                            scaling_weapon,
                            upgrade_level,
                            damage_type,
                            attribute,
                            adjusted_attributes.get(attribute),
                        )?;
                    row.attributes.0[attribute as usize] = Some(bonus);
                    row.total += bonus;
                }
            }
        }

        let has_multiplier = options
            .damage_multipliers
            .as_ref()
            .and_then(|m| m.0[damage_type])
            .is_some_and(truthy);
        if defense.is_some() || options.hits.is_some() || has_multiplier {
            let damage = damage_by_type
                .iter()
                .find(|&&(t, _)| t == damage_type)
                .map_or(0.0, |&(_, damage)| damage);
            row.damage = Some(damage);
        }
        rows.push(row);
    }

    // Flat attack of a damage type the weapon has no attack power in gets a row of its own
    for (damage_type, damage) in damage_by_type {
        if !rows.iter().any(|row| row.damage_type == damage_type) {
            rows.push(BreakdownRow {
                damage_type,
                base: 0.0,
                attributes: ByAttribute::default(),
                penalized: false,
                buff: None,
                total: 0.0,
                damage: Some(damage),
                maximized: is_maximized(damage_type),
                flat_only: Some(true),
            });
        }
    }
    Ok(rows)
}
