//! ← src/regulationData.ts: the game's regulation data (public/regulation-vanilla-v1.17.js, JSON
//! despite the name) decoded into weapons

use std::num::NonZeroU8;
use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use serde::{Deserialize, Deserializer};

use crate::attack_power::{
    AttackPowerType, ByType, ALL_DAMAGE_TYPES, ALL_STATUS_TYPES, ATTACK_POWER_TYPE_COUNT, BLEED,
    DEATH_BLIGHT, FROST, MADNESS, POISON, SCARLET_ROT, SLEEP,
};
use crate::attributes::{Attribute, ByAttribute};
use crate::calculator::CalcError;
use crate::js::{js_max, js_min};
use crate::weapon::{Correct, Curve, EnemyTypeRates, Weapon, WeaponReinforce};

pub const DEFAULT_DAMAGE_CALC_CORRECT_GRAPH_ID: i32 = 0;
pub const DEFAULT_STATUS_CALC_CORRECT_GRAPH_ID: i32 = 6;

/// One stage of a CalcCorrectGraph
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalcCorrectStage {
    /// The highest attribute value where this stage applies (i.e. the "soft cap")
    pub max_val: f64,
    /// The highest scaling value within this stage
    pub max_grow_val: f64,
    /// Exponent used for non-linear scaling curves
    pub adj_pt: f64,
}

/// A reinforce type's rates at one upgrade level (TS `ReinforceParamWeapon`)
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReinforceParamWeapon {
    pub attack: ByType<f64>,
    pub attribute_scaling: ByAttribute<f64>,
    pub status_sp_effect_id1: Option<i64>,
    pub status_sp_effect_id2: Option<i64>,
    pub status_sp_effect_id3: Option<i64>,
}

/// Regulation data from a version of Elden Ring (TS `EncodedRegulationDataJson`). Maps by id are
/// BTreeMaps: only looked up, but ordered anyway.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodedRegulationData {
    pub calc_correct_graphs: BTreeMap<i32, Vec<CalcCorrectStage>>,
    pub attack_element_corrects: BTreeMap<i32, ByType<ByAttribute<Correct>>>,
    pub reinforce_types: BTreeMap<i32, Vec<ReinforceParamWeapon>>,
    pub status_sp_effect_params: BTreeMap<i64, ByType<f64>>,
    pub scaling_tiers: Vec<(f64, String)>,
    pub weapons: Vec<EncodedWeapon>,
}

/// A weapon with its shared data as ids (TS `EncodedWeaponJson`)
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EncodedWeapon {
    pub name: String,
    pub weapon_name: String,
    /// Absent (None) for the wiki's page for the weapon, or null (Some(None)) for no link
    #[serde(default, deserialize_with = "present")]
    pub url: Option<Option<String>>,
    pub affinity_id: i8,
    pub weapon_type: u8,
    pub requirements: ByAttribute<NonZeroU8>,
    pub attribute_scaling: Vec<(Attribute, f64)>,
    pub attack: Vec<(AttackPowerType, f64)>,
    pub status_sp_effect_param_ids: Option<Vec<i64>>,
    pub reinforce_type_id: i32,
    pub attack_element_correct_id: i32,
    pub calc_correct_graph_ids: Option<ByType<i32>>,
    pub paired: Option<bool>,
    pub enemy_type_rates: Option<EnemyTypeRates>,
    pub weight: Option<f64>,
    pub sorcery_tool: Option<bool>,
    pub incantation_tool: Option<bool>,
    pub dlc: Option<bool>,
}

/// A field that's there, even as null (use with `#[serde(default)]`)
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

/// Precomputes a CalcCorrectGraph into the scaling at each attribute value (TS
/// `evaluateCalcCorrectGraph`): index 0, and any value no stage reaches, is a hole (NaN)
fn evaluate_calc_correct_graph(graph: &[CalcCorrectStage]) -> Curve {
    let mut values: Vec<f64> = Vec::new();
    for i in 1..graph.len() {
        let prev_stage = &graph[i - 1];
        let stage = &graph[i];
        // Attribute values are whole numbers, as are the stages' max values
        let min_value = if i == 1 {
            1
        } else {
            prev_stage.max_val as i64 + 1
        };
        let max_value = if i == graph.len() - 1 {
            148
        } else {
            stage.max_val as i64
        };
        for value in min_value..=max_value {
            let index = value as usize;
            if values.len() <= index {
                values.resize(index + 1, f64::NAN);
            }
            // JS `!arr[value]`: unset, 0 or NaN
            let set = values[index];
            if set == 0.0 || set.is_nan() {
                let mut ratio = js_max([
                    0.0,
                    js_min([
                        1.0,
                        (value as f64 - prev_stage.max_val) / (stage.max_val - prev_stage.max_val),
                    ]),
                ]);
                if prev_stage.adj_pt > 0.0 {
                    ratio = ratio.powf(prev_stage.adj_pt);
                } else if prev_stage.adj_pt < 0.0 {
                    ratio = 1.0 - (1.0 - ratio).powf(-prev_stage.adj_pt);
                }
                values[index] = prev_stage.max_grow_val
                    + (stage.max_grow_val - prev_stage.max_grow_val) * ratio;
            }
        }
    }
    Curve(values)
}

/// Decodes the regulation data into weapons (TS `decodeRegulationData`), in the data's order.
/// `reforged_quirks`: Scarlet Rot, Frost and Death Blight scale with Arcane (the Reforged mod's);
/// always false in this app. Errors where the TS throws: an id with no data.
pub fn decode_regulation_data(
    json: &EncodedRegulationData,
    reforged_quirks: bool,
) -> Result<Vec<Weapon>, CalcError> {
    let arc = |scales: bool| {
        let mut correct = ByAttribute::default();
        if scales {
            correct.0[Attribute::Arc as usize] = Some(Correct::Own(true));
        }
        correct
    };
    let corrects: BTreeMap<i32, Arc<crate::weapon::CorrectTable>> = json
        .attack_element_corrects
        .iter()
        .map(|(&id, correct)| {
            // Status effects aren't in AttackElementCorrectParam: the same for every weapon
            let mut correct = correct.clone();
            for status in [POISON, BLEED, MADNESS, SLEEP] {
                correct.0[status] = Some(arc(true));
            }
            if reforged_quirks {
                for status in [SCARLET_ROT, FROST, DEATH_BLIGHT] {
                    correct.0[status] = Some(arc(true));
                }
            }
            (id, Arc::new(crate::weapon::CorrectTable(correct)))
        })
        .collect();

    let scaling_tiers = Arc::new(json.scaling_tiers.clone());
    // Shared by the weapons that have the same (lookups only)
    let mut reinforce_by_id: HashMap<i32, Arc<WeaponReinforce>> = HashMap::new();
    let mut status_by_key: HashMap<String, Arc<Vec<ByType<f64>>>> = HashMap::new();

    let mut weapons: Vec<Weapon> = json
        .weapons
        .iter()
        .map(|weapon| {
            let name = &weapon.name;
            let attack_element_correct = corrects
                .get(&weapon.attack_element_correct_id)
                .ok_or_else(|| {
                    CalcError(format!(
                        "No AttackElementCorrectParam found for id={} weapon={name}",
                        weapon.attack_element_correct_id
                    ))
                })?
                .clone();
            let reinforce_params = json
                .reinforce_types
                .get(&weapon.reinforce_type_id)
                .ok_or_else(|| {
                    CalcError(format!(
                        "No ReinforceParamWeapon found for id={} weapon={name}",
                        weapon.reinforce_type_id
                    ))
                })?;

            let mut graph_ids = [0; ATTACK_POWER_TYPE_COUNT];
            let ids = weapon.calc_correct_graph_ids.as_ref();
            let id_of = |t: AttackPowerType| ids.and_then(|ids| ids.0[t]);
            for t in ALL_DAMAGE_TYPES {
                graph_ids[t] = id_of(t).unwrap_or(DEFAULT_DAMAGE_CALC_CORRECT_GRAPH_ID);
            }
            for t in ALL_STATUS_TYPES {
                graph_ids[t] = id_of(t).unwrap_or(DEFAULT_STATUS_CALC_CORRECT_GRAPH_ID);
            }
            let mut calc_correct_graph_ids = ByType::default();
            for t in ALL_DAMAGE_TYPES.into_iter().chain(ALL_STATUS_TYPES) {
                calc_correct_graph_ids.0[t] = Some(u8::try_from(graph_ids[t]).map_err(|_| {
                    CalcError(format!("CalcCorrectGraph id {} is out of range", graph_ids[t]))
                })?);
            }

            // The status buildup at each upgrade level, from the status SpEffects offset by the
            // level's ReinforceParamWeapon (get_level_attack multiplies the rest of the attack)
            let status_ids = weapon
                .status_sp_effect_param_ids
                .as_ref()
                .filter(|ids| ids.iter().any(|&id| id != 0));
            let status_attack = status_ids.map(|ids| {
                let key = format!(
                    "{} {}",
                    weapon.reinforce_type_id,
                    ids.iter().map(i64::to_string).collect::<Vec<_>>().join(" ")
                );
                status_by_key
                    .entry(key)
                    .or_insert_with(|| {
                        Arc::new(
                            reinforce_params
                                .iter()
                                .map(|param| {
                                    let offsets = [
                                        param.status_sp_effect_id1,
                                        param.status_sp_effect_id2,
                                        param.status_sp_effect_id3,
                                    ];
                                    let mut status = ByType::default();
                                    for (i, &id) in ids.iter().enumerate() {
                                        if id == 0 {
                                            continue;
                                        }
                                        let offset = offsets.get(i).copied().flatten();
                                        let param_id = id + offset.unwrap_or(0);
                                        if let Some(params) =
                                            json.status_sp_effect_params.get(&param_id)
                                        {
                                            for (t, &value) in params.entries() {
                                                status.0[t] = Some(value);
                                            }
                                        }
                                    }
                                    status
                                })
                                .collect(),
                        )
                    })
                    .clone()
            });

            let reinforce = reinforce_by_id
                .entry(weapon.reinforce_type_id)
                .or_insert_with(|| {
                    let mut attack_rates =
                        vec![0.0; reinforce_params.len() * ATTACK_POWER_TYPE_COUNT];
                    for (level, param) in reinforce_params.iter().enumerate() {
                        for (t, &rate) in param.attack.entries() {
                            attack_rates[level * ATTACK_POWER_TYPE_COUNT + t] = rate;
                        }
                    }
                    Arc::new(WeaponReinforce {
                        attack_rates,
                        scaling_rates: reinforce_params
                            .iter()
                            .map(|param| param.attribute_scaling.clone())
                            .collect(),
                    })
                })
                .clone();

            let mut unupgraded_scaling = ByAttribute::default();
            for &(attribute, scaling) in &weapon.attribute_scaling {
                unupgraded_scaling.0[attribute as usize] = Some(scaling);
            }

            Ok(Weapon {
                name: name.clone(),
                weapon_name: weapon.weapon_name.clone(),
                url: match &weapon.url {
                    None => Some(format!(
                        "https://eldenring.wiki.gg/wiki/{}",
                        weapon.weapon_name.replace(' ', "_")
                    )),
                    Some(url) => url.clone(),
                },
                affinity_id: weapon.affinity_id,
                weapon_type: weapon.weapon_type,
                requirements: weapon.requirements.clone(),
                max_upgrade_level: u8::try_from(reinforce_params.len().saturating_sub(1)).expect("upgrade levels fit a u8"),
                unupgraded_attack: weapon.attack.clone(),
                unupgraded_scaling,
                reinforce,
                status_attack,
                attack_additions: None,
                level_overrides: BTreeMap::new(),
                fixed_scaling: None,
                attack_element_correct,
                attack_element_influence: None,
                calc_correct_graph_ids,
                calc_correct_graphs: Arc::default(),
                paired: weapon.paired,
                damage_multipliers: None,
                ammo_offhand_multipliers: None,
                enemy_type_rates: weapon.enemy_type_rates.clone().map(Box::new),
                weight: weapon.weight,
                ammo_stance: None,
                ammo_stamina: None,
                ammo_names: None,
                ammo_shots: None,
                ammo_physical_type: None,
                sorcery_tool: weapon.sorcery_tool,
                incantation_tool: weapon.incantation_tool,
                scaling_tiers: scaling_tiers.clone(),
                dlc: weapon.dlc.unwrap_or(false),
            })
        })
        .collect::<Result<_, CalcError>>()?;
    attach_calc_correct_graphs(weapons.iter_mut(), &calc_correct_stages(json)?)?;
    Ok(weapons)
}

/// The regulation's CalcCorrectGraphs by (u8) id, as stages: what the weapons file stores
pub fn calc_correct_stages(
    json: &EncodedRegulationData,
) -> Result<BTreeMap<u8, Vec<CalcCorrectStage>>, CalcError> {
    json.calc_correct_graphs
        .iter()
        .map(|(&id, stages)| {
            let id = u8::try_from(id)
                .map_err(|_| CalcError(format!("CalcCorrectGraph id {id} is out of range")))?;
            Ok((id, stages.clone()))
        })
        .collect()
}

/// Fills in each weapon's curves from its graph ids: the graphs are evaluated once, and weapons
/// with the same ids share one table
pub fn attach_calc_correct_graphs<'a>(
    weapons: impl Iterator<Item = &'a mut Weapon>,
    stages: &BTreeMap<u8, Vec<CalcCorrectStage>>,
) -> Result<(), CalcError> {
    let curves: BTreeMap<u8, Curve> =
        stages.iter().map(|(&id, graph)| (id, evaluate_calc_correct_graph(graph))).collect();
    let mut by_ids: HashMap<[Option<u8>; ATTACK_POWER_TYPE_COUNT], Arc<ByType<Curve>>> =
        HashMap::new();
    for weapon in weapons {
        let ids = weapon.calc_correct_graph_ids.0;
        let table = match by_ids.get(&ids) {
            Some(table) => table.clone(),
            None => {
                let mut table = ByType::default();
                for (t, id) in weapon.calc_correct_graph_ids.entries() {
                    let curve = curves.get(id).ok_or_else(|| {
                        CalcError(format!(
                            "No CalcCorrectGraph found for id={id} weapon={}",
                            weapon.name
                        ))
                    })?;
                    table.0[t] = Some(curve.clone());
                }
                let table = Arc::new(table);
                by_ids.insert(ids, table.clone());
                table
            }
        };
        weapon.calc_correct_graphs = table;
    }
    Ok(())
}

