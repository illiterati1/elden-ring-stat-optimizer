//! ← src/app/useAshes.ts (but for the React hook and loading): the attacks a weapon makes with an Ash
//! of War or its fixed skill, from ashes.json, with their chains, follow-ups, timing and stamina,
//! and the Ash of War picker's choices. See the TS for the in-game tests behind the rules.

use std::cmp::Ordering;

use serde::{Deserialize, Serialize};

use super::data::{
    AshHit, AshWeapon, Ashes, Cancels, ExtraHit, FollowUp, GameData, Hands, MotionValue, Skill,
    SkillButton, SkillHits, SkillPartTiming,
};
use super::movesets::{
    charged_stamina, get_attack_data, get_earliest_attack, get_stance_base, limit_chain_length,
    ChainLimit, ALL_ATTACKS, STEP_START_DELAY, TOO_SLOW_REASON,
};
use crate::attack_power::{ALL_DAMAGE_TYPES, PHYSICAL};
use crate::attributes::ByAttribute;
use crate::calculator::CalcError;
use crate::js::{js_max, js_min};
use crate::optimizer::build::attack::{shift_step_times, AttackData, AttackDataHit, StepTimes};
use crate::optimizer::defense::{PhysicalType, ALL_PHYSICAL_TYPES};
use crate::weapon::Weapon;

/// A row's attack when it's a skill (Ash of War picker choices) rather than an attack
pub const ASH_ATTACK: &str = "ash";
/// The Ash of War picker's choice for weapons' fixed skills (ones that can't take an Ash of War)
pub const FIXED_SKILLS_CHOICE: &str = "fixed";

/// A skill's attack, or why there isn't one (TS `AshAttack`). A weapon whose skill does no damage
/// is shown with the reason (`shown`), rather than left out like one that can't use the skill.
// (few are made, so the attack isn't boxed)
#[allow(clippy::large_enum_variant)]
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(untagged)]
pub enum AshAttack {
    Attack {
        skill: String,
        attack: AttackData,
    },
    Unavailable {
        #[serde(rename = "unavailableReason")]
        unavailable_reason: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        shown: Option<bool>,
    },
}

impl AshAttack {
    fn unavailable(reason: impl Into<String>) -> AshAttack {
        AshAttack::Unavailable {
            unavailable_reason: reason.into(),
            shown: None,
        }
    }

    fn shown(reason: impl Into<String>) -> AshAttack {
        AshAttack::Unavailable {
            unavailable_reason: reason.into(),
            shown: Some(true),
        }
    }

    fn attack(skill: &str, attack: AttackData) -> AshAttack {
        AshAttack::Attack {
            skill: skill.to_string(),
            attack,
        }
    }
}

/// A version of a weapon's fixed skill, e.g. Moonveil's Transient Moonlight R2 (TS `SkillVariant`)
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct SkillVariant {
    /// The picker's label for it, e.g. "Transient Moonlight (R2)"
    pub label: String,
    /// What sets it apart, e.g. "R2"
    pub short: String,
}

/// One of getAshAttacks's results: the attack, and which version of a fixed skill it is
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct AshAttackVariant {
    pub ash: AshAttack,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variant: Option<SkillVariant>,
}

/// An Ash of War picker choice
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct Choice {
    pub value: String,
    pub label: String,
}

impl Choice {
    fn new(value: impl Into<String>, label: impl Into<String>) -> Choice {
        Choice {
            value: value.into(),
            label: label.into(),
        }
    }
}

fn is(flag: Option<bool>) -> bool {
    flag == Some(true)
}

/// JS truthiness of an optional number (not undefined, 0 or NaN)
fn truthy(value: Option<f64>) -> Option<f64> {
    value.filter(|value| *value != 0.0 && !value.is_nan())
}

/// The smallest of the known times (TS `.filter(time != null).sort((a, b) => a - b)[0]`)
fn earliest_known(times: impl IntoIterator<Item = Option<f64>>) -> Option<f64> {
    let known: Vec<f64> = times.into_iter().flatten().collect();
    (!known.is_empty()).then(|| js_min(known))
}

/// JS's default sort order for strings (by UTF-16 code units)
fn js_string_cmp(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// The strings without repeats, in the order they first come (TS `[...new Set(...)]`)
fn unique<'a>(values: impl IntoIterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = Vec::new();
    for value in values {
        if !seen.contains(&value) {
            seen.push(value);
        }
    }
    seen
}

fn hands_key(hands: Hands) -> &'static str {
    match hands {
        Hands::One => "1h",
        Hands::Two => "2h",
    }
}

/// The button a skill's step goes on (or is repeated) with
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum StepButton {
    R1,
    R2,
    L2,
}

impl StepButton {
    fn time(self, timing: &SkillPartTiming) -> Option<f64> {
        match self {
            StepButton::R1 => timing.r1,
            StepButton::R2 => timing.r2,
            StepButton::L2 => timing.l2,
        }
    }
}

impl From<SkillButton> for StepButton {
    fn from(button: SkillButton) -> StepButton {
        match button {
            SkillButton::R1 => StepButton::R1,
            SkillButton::R2 => StepButton::R2,
        }
    }
}

/// A skill's step, for its timing (TS `SkillStepPart`)
#[derive(Clone, Debug, Default)]
struct SkillStepPart<'a> {
    label: &'a str,
    next: Option<StepButton>,
    repeat: Option<StepButton>,
    no_repeat: bool,
    one_off: bool,
    cut_short: Option<ChainLimit>,
}

impl<'a> SkillStepPart<'a> {
    fn new(label: &'a str) -> SkillStepPart<'a> {
        SkillStepPart {
            label,
            ..Default::default()
        }
    }
}

/// A weapon's version of a skill (TS `SkillHits`, with its main attack possibly another's)
#[derive(Clone, Copy)]
struct Hits<'a> {
    version: &'a SkillHits,
    main: &'a [AshHit],
}

impl<'a> Hits<'a> {
    fn follow_ups(&self) -> &'a [FollowUp] {
        &self.version.follow_ups
    }

    /// The main attack's hits then every follow-up's
    fn all_hits(&self) -> impl Iterator<Item = &'a AshHit> {
        let follow_ups = self.follow_ups();
        self.main.iter().chain(
            follow_ups
                .iter()
                .flat_map(|follow_up| follow_up.hits.iter()),
        )
    }
}

/// Twinblades' skill animation range, and the one they use for skills it lacks
const TWINBLADE_SKILL_RANGE: i32 = 2400;
const TWINBLADE_FALLBACK_RANGE: &str = "300";

/// TS `getPartTiming`: a part's timing, its own for the hands ("label|hands") or else its label's,
/// for the weapon's animation range or else the default one (twinblades fall back to 300 first)
fn get_part_timing<'a>(
    hits: &'a SkillHits,
    skill_range: i32,
    label: &str,
    hands: Option<Hands>,
) -> Option<&'a SkillPartTiming> {
    let timing = hits.timing.as_ref();
    let own = timing.and_then(|timing| timing.get(&skill_range.to_string()));
    let default = timing.and_then(|timing| timing.get("0"));
    let twinblade = if skill_range == TWINBLADE_SKILL_RANGE {
        timing.and_then(|timing| timing.get(TWINBLADE_FALLBACK_RANGE))
    } else {
        None
    };
    let own_part = |key: &str| own.and_then(|parts| parts.get(key));
    let fallback = |key: &str| {
        twinblade
            .and_then(|parts| parts.get(key))
            .or_else(|| default.and_then(|parts| parts.get(key)))
    };
    if let Some(hands) = hands {
        let key = format!("{label}|{}", hands_key(hands));
        if let Some(timing) = own_part(&key).or_else(|| fallback(&key)) {
            return Some(timing);
        }
    }
    own_part(label).or_else(|| fallback(label))
}

fn uncounted(hit: &AshHit) -> bool {
    hit.details
        .as_ref()
        .is_some_and(|details| is(details.uncounted))
}

/// Hits that are counted (TS `countedHits`)
fn counted_hits(hits: &[AshHit]) -> impl Iterator<Item = &AshHit> {
    hits.iter().filter(|hit| !uncounted(hit))
}

/// TS `getSkillStepTimes`: each step's times, or None if any step's aren't known
fn get_skill_step_times(
    hits: Hits,
    skill_range: i32,
    parts: &[SkillStepPart],
    hands: Option<Hands>,
) -> Option<Vec<StepTimes>> {
    let timings = parts
        .iter()
        .map(|part| get_part_timing(hits.version, skill_range, part.label, hands))
        .collect::<Option<Vec<_>>>()?;
    if timings.is_empty() {
        return None;
    }
    let mut steps = Vec::new();
    for (i, part) in parts.iter().enumerate() {
        let timing = timings[i];
        // Each counted hit's own time, if the part's hits are known
        let part_hits: Option<&[AshHit]> = if part.label.is_empty() {
            Some(hits.main)
        } else {
            hits.follow_ups()
                .iter()
                .find(|follow_up| follow_up.label == part.label)
                .map(|follow_up| &follow_up.hits[..])
        };
        let own_times: Option<Vec<Option<f64>>> = part_hits.and_then(|part_hits| {
            timing.hit_times.clone().or_else(|| {
                (timing.hits.len() == part_hits.len())
                    .then(|| timing.hits.iter().map(|&time| Some(time)).collect())
            })
        });
        let counted: Vec<usize> = part_hits
            .map(|part_hits| {
                part_hits
                    .iter()
                    .enumerate()
                    .filter(|(_, hit)| !uncounted(hit))
                    .map(|(j, _)| j)
                    .collect()
            })
            .unwrap_or_default();
        let later = |lead: f64, times: &[f64]| -> Vec<f64> {
            times.iter().map(|time| lead + time).collect()
        };
        if timing.loop_.is_some() {
            // A loop with hits before its first pass: the opening, then the pass from when it starts
            if let (Some(opening_hits), Some(opening)) = (&timing.opening_hits, timing.opening) {
                let lead = STEP_START_DELAY;
                steps.push(StepTimes {
                    lead,
                    hits: later(lead, opening_hits),
                    roll: timing.roll.map(|time| lead + time),
                    early_rolls: timing.early_rolls.as_ref().map(|times| later(lead, times)),
                    early_roll_stays_open: is(timing.early_roll_stays_open).then_some(true),
                    cycle: Some(opening),
                    ..Default::default()
                });
                steps.push(StepTimes {
                    lead: 0.0,
                    hits: timing.hits.clone(),
                    cycle: timing.loop_,
                    is_loop: Some(true),
                    ..Default::default()
                });
            } else {
                steps.push(StepTimes {
                    lead: 0.0,
                    hits: timing.hits.clone(),
                    cycle: timing.loop_,
                    is_loop: Some(true),
                    opening: timing.opening,
                    ..Default::default()
                });
            }
            continue;
        }
        // An uncharged version starts once it's released, or else a step starts a frame after its press
        let lead = timing.start.unwrap_or(STEP_START_DELAY);
        let last = i == parts.len() - 1;
        let next_button = if last {
            Some(part.repeat.unwrap_or(StepButton::L2))
        } else {
            part.next
        };
        let button_time = next_button.and_then(|button| button.time(timing));
        // A skill again (L2) waits for its own cancel; an R1 or R2 follow-up can start at either
        let next: Option<f64> = match (next_button, button_time) {
            (Some(button), Some(button_time))
                if button == StepButton::L2
                    || timing
                        .right_hand_attack
                        .is_none_or(|right_hand_attack| button_time <= right_hand_attack) =>
            {
                Some(lead + button_time)
            }
            _ => timing.right_hand_attack.map(|time| lead + time),
        };
        let earliest = get_earliest_attack(
            lead,
            Some(&Cancels {
                r1: timing.r1,
                r2: timing.r2,
                l1: None,
            }),
            timing.right_hand_attack,
            None,
            false,
            false,
        );
        // A one-off is over once anything can follow it
        let one_off_end = earliest_known(
            [earliest.as_ref().map(|earliest| earliest.time), next]
                .into_iter()
                .chain(
                    [timing.roll, timing.block, timing.move_]
                        .map(|time| time.map(|time| lead + time)),
                ),
        );
        let cut_end = part.cut_short.and_then(|cut_short| {
            let times = match cut_short {
                ChainLimit::Seconds(_) => vec![timing.roll],
                ChainLimit::Steps(_) => vec![timing.roll, timing.block, timing.move_],
            };
            earliest_known(times.into_iter().map(|time| time.map(|time| lead + time)))
        });
        let mut step = StepTimes {
            lead,
            hits: later(lead, &timing.hits),
            earliest,
            right_hand_attack: timing.right_hand_attack.map(|time| lead + time),
            roll: timing.roll.map(|time| lead + time),
            early_rolls: timing.early_rolls.as_ref().map(|times| later(lead, times)),
            early_roll_stays_open: is(timing.early_roll_stays_open).then_some(true),
            block: timing.block.map(|time| lead + time),
            move_: timing.move_.map(|time| lead + time),
            ..Default::default()
        };
        if let Some(own_times) = &own_times {
            step.hit_times = Some(
                counted
                    .iter()
                    .map(|&j| own_times.get(j).copied().flatten().map(|time| lead + time))
                    .collect(),
            );
            step.approximate = Some(
                counted
                    .iter()
                    .map(|&j| {
                        timing
                            .approximate
                            .as_ref()
                            .is_some_and(|approximate| approximate.contains(&(j as f64)))
                    })
                    .collect(),
            );
        }
        if last && part.cut_short.is_some() {
            if let Some(cut_end) = cut_end {
                step.cycle = Some(cut_end);
                step.cut_short = Some(true);
            }
        } else if last && part.one_off {
            if let Some(one_off_end) = one_off_end {
                step.cycle = Some(one_off_end);
                step.cut_short = Some(true);
            }
        } else if !(last && part.no_repeat) {
            if let Some(next) = next {
                match timing.no_stack {
                    Some(no_stack) if last && lead + no_stack > next => {
                        step.cycle = Some(lead + no_stack);
                        step.recast = Some(next);
                    }
                    _ => step.cycle = Some(next),
                }
            }
        }
        if i == 0 {
            step.opening = timing.opening;
        }
        step.hold_wait = truthy(timing.hold_wait);
        steps.push(step);
    }
    Some(steps)
}

/// The timing parts of an attack (TS `withSkillTiming`'s result)
#[derive(Default)]
struct SkillTiming {
    step_times: Option<Vec<StepTimes>>,
    cycle_times: Option<Vec<f64>>,
    stamina: Option<Vec<Option<f64>>>,
}

impl SkillTiming {
    fn apply(self, attack: &mut AttackData) {
        if self.step_times.is_some() {
            attack.step_times = self.step_times;
        }
        if self.cycle_times.is_some() {
            attack.cycle_times = self.cycle_times;
        }
        if self.stamina.is_some() {
            attack.stamina = self.stamina;
        }
    }
}

/// The cycle times, if every step's is known
fn cycle_times_of(step_times: Option<&Vec<StepTimes>>) -> Option<Vec<f64>> {
    step_times?.iter().map(|step| step.cycle).collect()
}

/// TS `withSkillTiming`: step times, cycle times if all known, and each step's stamina cost
fn with_skill_timing(
    hits: Hits,
    skill_range: i32,
    parts: &[SkillStepPart],
    stamina_rate: f64,
    hands: Option<Hands>,
) -> SkillTiming {
    let Some(step_times) = get_skill_step_times(hits, skill_range, parts, hands) else {
        return SkillTiming::default();
    };
    // (a loop's opening and pass are two steps of one part, whose stamina isn't known)
    let split = step_times.len() != parts.len();
    let cycle_times = cycle_times_of(Some(&step_times));
    let charged = |costs: &Vec<f64>| {
        costs
            .iter()
            .fold(0.0, |sum, &cost| sum + charged_stamina(cost, stamina_rate))
    };
    let stamina: Vec<Option<f64>> = parts
        .iter()
        .map(|part| {
            get_part_timing(hits.version, skill_range, part.label, hands)
                .and_then(|timing| timing.stamina.as_ref())
                .map(charged)
        })
        .collect();
    // (unless its opening's was measured too)
    let split_stamina = if split {
        get_part_timing(hits.version, skill_range, parts[0].label, hands).and_then(|timing| match (
            &timing.opening_stamina,
            &timing.stamina,
        ) {
            (Some(opening), Some(pass)) => Some(vec![Some(charged(opening)), Some(charged(pass))]),
            _ => None,
        })
    } else {
        None
    };
    let stamina = split_stamina.or_else(|| {
        (!split && stamina.iter().any(Option::is_some)).then(|| {
            stamina
                .iter()
                .map(|cost| Some(cost.unwrap_or(0.0)))
                .collect()
        })
    });
    SkillTiming {
        step_times: Some(step_times),
        cycle_times,
        stamina,
    }
}

/// Chains that go back to a later step after their last (its number)
fn chain_repeat_step(skill: &str) -> Option<f64> {
    match skill {
        "Blood Blade"
        | "Lightning Ram"
        | "Miquella's Ring of Light"
        | "Oracular Bubble"
        | "Reduvia Blood Blade"
        | "Sacred Ring of Light"
        | "Storm Blade"
        | "Surge of Faith"
        | "Thunderbolt"
        | "Weed Cutter" => Some(2.0),
        _ => None,
    }
}

/// TS `getFollowUpButton`: the button a follow-up is done with, going on to it from the main attack
fn get_follow_up_button(label: &str) -> StepButton {
    let attack = label.strip_prefix("Charged ").unwrap_or(label);
    if attack.starts_with("R1") {
        StepButton::R1
    } else if attack.starts_with("R2") {
        StepButton::R2
    } else {
        StepButton::L2
    }
}

/// A skill's versions: generic, by class, and (if `include_unique`) by weapon
fn skill_versions(skill: Option<&Skill>, include_unique: bool) -> Vec<&SkillHits> {
    let Some(skill) = skill else {
        return Vec::new();
    };
    skill
        .generic
        .iter()
        .chain(skill.classes.iter().flat_map(|classes| classes.values()))
        .chain(
            skill
                .unique
                .iter()
                .filter(|_| include_unique)
                .flat_map(|unique| unique.values()),
        )
        .collect()
}

/// TS `isLoopSkill`: a skill whose main attack is a loop (e.g. Wild Strikes')
fn is_loop_skill(ashes: &Ashes, skill: &str) -> bool {
    skill_versions(ashes.skills.get(skill), true)
        .into_iter()
        .any(|hits| {
            hits.main.iter().any(|hit| {
                hit.details
                    .as_ref()
                    .and_then(|details| details.kind.as_deref())
                    == Some("Loop")
            })
        })
}

/// TS `getSkillHits`: a weapon's version of a skill (its own, its class's, or the generic one)
fn get_skill_hits<'a>(ashes: &'a Ashes, skill: &str, weapon: &Weapon) -> Option<Hits<'a>> {
    let skill_data = ashes.skills.get(skill);
    let version = skill_data
        .and_then(|data| data.unique.as_ref()?.get(&*weapon.weapon_name))
        .or_else(|| {
            skill_data.and_then(|data| data.classes.as_ref()?.get(&weapon.weapon_type.to_string()))
        })
        .or_else(|| skill_data.and_then(|data| data.generic.as_ref()))?;
    // A bow's skill fired with ammunition that has its own hits for it
    let ammo_hits = weapon
        .ammo_names
        .iter()
        .flatten()
        .find_map(|name| version.ammo.as_ref()?.get(name));
    let main = ammo_hits.unwrap_or(&version.main);
    let generic_main = skill_data
        .and_then(|data| data.generic.as_ref())
        .map(|generic| &generic.main[..])
        .filter(|main| !main.is_empty());
    Some(Hits {
        version,
        main: match generic_main {
            Some(generic_main) if main.is_empty() => generic_main,
            _ => main,
        },
    })
}

/// Skills that are a stance whose chain's attacks are R2s from it
fn is_stance_r2_skill(skill: &str) -> bool {
    matches!(
        skill,
        "Dynast's Finesse" | "Dynastic Sickleplay" | "Stamp (Sweep)" | "Stamp (Upward Cut)"
    )
}

/// TS `getStanceRepeat`: the button a stance's attack (or chain) is repeated with, if not through
/// the stance
fn get_stance_repeat(skill: &str, label: &str) -> Option<StepButton> {
    let repeats: &[&str] = match skill {
        "Muleta" => &["R2 #1", "Charged R2 #1"],
        "Wing Stance" => &["R1"],
        _ => &[],
    };
    repeats
        .contains(&label)
        .then(|| get_follow_up_button(label))
}

/// Skills chosen as chains (TS `chainSkills`)
const CHAIN_SKILLS: &[&str] = &[
    "War Cry",
    "Barbaric Roar",
    "Bloodhound's Finesse",
    "Braggart's Roar",
    "Blinkbolt: Long-hafted Axe",
    "Blinkbolt: Twinaxe",
    "Blood Blade",
    "Bloodblade Dance",
    "Carian Sovereignty",
    "Corpse Piler",
    "Cursed-Blood Slice",
    "Deadly Dance",
    "Double Slash",
    "Dynast's Finesse",
    "Dynastic Sickleplay",
    "Earthshaker",
    "Establish Order",
    "Flame Skewer",
    "Flaming Strike",
    "Glintblade Phalanx",
    "Glintstone Dart",
    "Glintstone Pebble",
    "Horn Calling: Storm",
    "Magma Guillotine",
    "Magma Shower",
    "Golden Crux",
    "I Command Thee, Kneel!",
    "Golden Land",
    "Hoarah Loux's Earthshaker",
    "Miquella's Ring of Light",
    "Moon-and-Fire Stance",
    "Moonlight Greatsword",
    "Muleta",
    "Onze's Line of Stars",
    "Oracular Bubble",
    "Phantom Slash",
    "Promised Consort",
    "Raging Beast",
    "Rancor Slash",
    "Red Bear Hunt",
    "Reduvia Blood Blade",
    "Sacred Ring of Light",
    "Regal Roar",
    "Revenger's Blade",
    "Savage Lion's Claw",
    "Scattershot Throw",
    "Shadow Sunflower Headbutt",
    "Lightning Ram",
    "Shield Strike",
    "Shriek of Milos",
    "Solitary Moon Slash",
    "Spinning Gravity Thrust",
    "Stamp (Sweep)",
    "Stamp (Upward Cut)",
    "Storm Kick",
    "Surge of Faith",
    "Spinning Slash",
    "Starcaller Cry",
    "Storm Blade",
    "Stormcaller",
    "Sword Dance",
    "The Queen's Black Flame",
    "Tremendous Phalanx",
    "Thunderbolt",
    "Thunderstorm",
    "Torch Attack",
    "Troll's Roar",
    "Waterfowl Dance",
    "Waves of Darkness",
    "Weed Cutter",
    "White Light Charge",
    "Bloodboon Ritual",
    "Bloodfiends' Bloodboon",
    "Great-Serpent Hunt",
    "Messmer's Assault",
];

fn is_chain_skill(skill: &str) -> bool {
    CHAIN_SKILLS.contains(&skill)
}

/// The buff a skill gives its chains (TS `chainBuffs`): physical attack power rate, and Strength
/// scaling bonus
fn chain_buff(skill: &str) -> Option<(f64, Option<f64>)> {
    match skill {
        "War Cry" | "Barbaric Roar" | "Shriek of Milos" => Some((1.075, Some(0.05))),
        "Braggart's Roar" => Some((1.1, None)),
        _ => None,
    }
}

const CHAIN_SUFFIX: &str = " chain";

/// Skills whose buff changes some of the weapon's own attacks (TS `weaponAttackSkills`)
pub const WEAPON_ATTACK_SKILLS: &[&str] = &["Flare, O Serpent"];

pub fn is_weapon_attack_skill(skill: &str) -> bool {
    WEAPON_ATTACK_SKILLS.contains(&skill)
}

/// TS `getSkillUpkeep`: casting a weapon's own skill's buff again when it runs out, for a skill
/// that has to be, or None
pub fn get_skill_upkeep<'a>(
    data: &'a GameData,
    weapon_name: &str,
    skill: &str,
) -> Option<&'a crate::optimizer::build::attack::SkillUpkeep> {
    let skill_data = data.ashes.skills.get(skill)?;
    skill_data
        .unique
        .as_ref()
        .and_then(|unique| unique.get(weapon_name))
        .or(skill_data.generic.as_ref())?
        .upkeep
        .as_ref()
}

/// Skills whose follow-ups are the weapon's R2s with the skill's buff, repeated with R2
fn is_buffed_attack_skill(skill: &str) -> bool {
    skill == "Golden Tempering"
}

/// Skills that put a weapon buff on the weapon and change its R2s while it lasts (TS
/// `buffedR2Skills`)
pub const BUFFED_R2_SKILLS: &[&str] = &[
    "War Cry",
    "Barbaric Roar",
    "Braggart's Roar",
    "Regal Roar",
    "Shriek of Milos",
    "Moonlight Greatsword",
];

pub fn is_buffed_r2_skill(skill: &str) -> bool {
    BUFFED_R2_SKILLS.contains(&skill)
}

/// A skill that's one of the weapon's own attacks (TS `movesetSkills`)
struct MovesetSkill {
    attack: &'static str,
    two_handed_only: bool,
    /// At their L2 cancel rather than their right hand attack cancel
    cancel_l2: bool,
}

fn moveset_skill(skill: &str) -> Option<MovesetSkill> {
    match skill {
        "Shield Strike" => Some(MovesetSkill {
            attack: "R1",
            two_handed_only: false,
            cancel_l2: true,
        }),
        "Torch Attack" => Some(MovesetSkill {
            attack: "R2",
            two_handed_only: true,
            cancel_l2: false,
        }),
        _ => None,
    }
}

/// TS `pressedWithL2`: a chain of the weapon's own attacks pressed with L2, whose steps go on at
/// their right hand attack cancel, or at their L2 cancel
fn pressed_with_l2(mut attack: AttackData, cancel_l2: bool) -> AttackData {
    let step_times = attack.step_times.take().map(|steps| {
        steps
            .into_iter()
            .map(|step| {
                let next = if cancel_l2 {
                    step.l2
                } else {
                    step.right_hand_attack
                };
                match next {
                    Some(next) if !is(step.cut_short) => StepTimes {
                        cycle: Some(next),
                        ..step
                    },
                    _ => step,
                }
            })
            .collect::<Vec<_>>()
    });
    attack.cycle_times = cycle_times_of(step_times.as_ref());
    attack.step_times = step_times;
    attack
}

/// Chain skills whose chains are versions of the skill rather than attacks
fn is_version_chain_skill(skill: &str) -> bool {
    skill == "Revenger's Blade"
}

/// TS `getChainStep`: a follow-up's chain and step, e.g. ("Charged R2", 2) for "Charged R2 #2"
/// (the regex `/^(?:(.*) )?#(\d+)$/`)
fn get_chain_step(label: &str) -> Option<(&str, f64)> {
    let digits_start = label
        .char_indices()
        .rev()
        .take_while(|(_, c)| c.is_ascii_digit())
        .last()
        .map(|(i, _)| i)?;
    let prefix = label[..digits_start].strip_suffix('#')?;
    let step: f64 = label[digits_start..].parse().ok()?;
    if prefix.is_empty() {
        return Some(("", step));
    }
    let chain = prefix.strip_suffix(' ')?;
    // (`.` doesn't match line terminators)
    if chain.contains(['\n', '\r', '\u{2028}', '\u{2029}']) {
        return None;
    }
    Some((chain, step))
}

/// The hit's motion values and flat attack, any above 0
fn hit_does_damage(hit: &AshHit) -> bool {
    let motion_values: &[f64] = match &hit.motion_value {
        MotionValue::One(value) => std::slice::from_ref(value),
        MotionValue::ByType(values) => values,
    };
    let flat = hit
        .details
        .as_ref()
        .and_then(|details| details.flat.as_deref())
        .unwrap_or_default();
    motion_values.iter().chain(flat).any(|&value| value > 0.0)
}

/// TS `doesDamage`: true for skills with a hit that does damage (or stance damage) in any version
fn does_damage(ashes: &Ashes, skill: &str) -> bool {
    skill_versions(ashes.skills.get(skill), true)
        .into_iter()
        .any(|hits| {
            hits.main
                .iter()
                .chain(
                    hits.follow_ups
                        .iter()
                        .flat_map(|follow_up| follow_up.hits.iter()),
                )
                .any(|hit| {
                    let details = hit.details.as_ref();
                    let motion_values: &[f64] = match &hit.motion_value {
                        MotionValue::One(value) => std::slice::from_ref(value),
                        MotionValue::ByType(values) => values,
                    };
                    let flat = details
                        .and_then(|details| details.flat.as_deref())
                        .unwrap_or_default();
                    let buff = details
                        .and_then(|details| details.buff.as_deref())
                        .unwrap_or_default();
                    motion_values
                        .iter()
                        .chain(flat)
                        .chain(buff)
                        .copied()
                        .chain([hit.stance_motion_value])
                        .chain(details.and_then(|details| details.stance))
                        .any(|value| value > 0.0)
                })
        })
}

/// TS `isStance`: true for skills that only do damage with follow-ups in every version
fn is_stance(ashes: &Ashes, skill: &str, include_unique: bool) -> bool {
    let skill_data = ashes.skills.get(skill);
    let versions = skill_versions(skill_data, include_unique);
    !versions.is_empty()
        && versions.iter().all(|hits| hits.main.is_empty())
        && !skill_data
            .and_then(|data| data.generic.as_ref())
            .is_some_and(|generic| !generic.main.is_empty())
}

/// Separates an Ash of War from a follow-up that counts with it in the picker's values
const FOLLOW_UP_SEPARATOR: &str = " + ";

/// TS `withFollowUp`: the picker value for an Ash of War with a counted follow-up
pub fn with_follow_up(ash: &str, follow_up: &str) -> String {
    format!("{ash}{FOLLOW_UP_SEPARATOR}{follow_up}")
}

/// TS `parseAshChoice`: an Ash of War picker value's Ash of War and counted follow-up, if any
pub fn parse_ash_choice(choice: &str) -> (&str, Option<&str>) {
    let mut parts = choice.split(FOLLOW_UP_SEPARATOR);
    (parts.next().unwrap_or_default(), parts.next())
}

/// TS `getAshChoices`: the Ash of War picker's choices
pub fn get_ash_choices(data: &GameData) -> Vec<Choice> {
    let ashes = &data.ashes;
    let mut names: Vec<&str> = ashes.ashes.iter().map(|ash| ash.name.as_str()).collect();
    names.extend(get_built_in_skills(ashes));
    names.sort_by(|a, b| js_string_cmp(a, b));
    names
        .into_iter()
        .flat_map(|name| get_skill_choices(ashes, name, false))
        .collect()
}

/// TS `getBuiltInSkills`: skills that weapons taking Ashes of War come with but that aren't Ashes
/// of War themselves
fn get_built_in_skills(ashes: &Ashes) -> Vec<&str> {
    let mut skills = unique(
        ashes
            .weapons
            .values()
            .filter(|info| info.can_change && !ashes.ashes.iter().any(|ash| ash.name == info.skill))
            .map(|info| info.skill.as_str()),
    );
    skills.sort_by(|a, b| js_string_cmp(a, b));
    skills
}

/// Skills whose follow-up is its own way of using it, each offered alone
fn is_separate_follow_up_skill(skill: &str) -> bool {
    skill == "Revenge of the Night"
}

/// Versions of skills that can't be used again right after themselves, by "skill|follow-up label"
fn is_one_off_follow_up(key: &str) -> bool {
    matches!(
        key,
        "Carian Retaliation|"
            | "Euporia Vortex|Luster Tier 1"
            | "Euporia Vortex|Luster Tier 2"
            | "Causality's Wrath|Tier 1"
            | "Causality's Wrath|Tier 2"
            | "Causality's Wrath|Tier 3"
    )
}

fn is_follow_up_only_skill(skill: &str) -> bool {
    matches!(
        skill,
        "Ghostflame Call" | "Ghostflame Ignition" | "Shriek of Milos"
    )
}

/// TS `getSkillChoices`: a skill's choices for the picker (`built_in` for a weapon's built-in skill)
fn get_skill_choices(ashes: &Ashes, name: &str, built_in: bool) -> Vec<Choice> {
    // A skill that's one of the weapon's own attacks, which it has no data of its own for
    if moveset_skill(name).is_some() && !ashes.skills.contains_key(name) {
        return vec![Choice::new(name, name)];
    }
    if !does_damage(ashes, name) {
        return Vec::new();
    }
    let skill = ashes.skills.get(name);
    if is_buffed_r2_skill(name) {
        let damages = skill_versions(skill, true)
            .into_iter()
            .flat_map(|hits| hits.main.iter())
            .any(hit_does_damage);
        return if damages {
            vec![Choice::new(name, name)]
        } else {
            Vec::new()
        };
    }
    // Weapons' own versions count for built-in skills, and for Ashes of War that only have those
    let shared = skill_versions(skill, false);
    let unique_versions = built_in || shared.is_empty();
    let versions = skill_versions(skill, unique_versions);
    let follow_ups = unique(versions.iter().flat_map(|hits| {
        hits.follow_ups
            .iter()
            .map(|follow_up| follow_up.label.as_str())
    }));
    if is_chain_skill(name) {
        let chains = unique(
            follow_ups
                .iter()
                .filter_map(|label| get_chain_step(label).map(|(chain, _)| chain)),
        );
        let mut choices: Vec<Choice> = chains
            .into_iter()
            .map(|chain| {
                let label = if chain.is_empty() {
                    name.to_string()
                } else if is_version_chain_skill(name) {
                    format!("{name} ({chain})")
                } else {
                    format!("{name} ({chain} chain)")
                };
                Choice::new(
                    with_follow_up(name, &format!("{chain}{CHAIN_SUFFIX}")),
                    label,
                )
            })
            .collect();
        // A stance's follow-ups that aren't chain steps, e.g. Moon-and-Fire Stance's R2
        if is_stance(ashes, name, unique_versions) {
            choices.extend(
                follow_ups
                    .iter()
                    .filter(|follow_up| get_chain_step(follow_up).is_none())
                    .map(|follow_up| {
                        Choice::new(
                            with_follow_up(name, follow_up),
                            format!("{name} ({follow_up})"),
                        )
                    }),
            );
        }
        return choices;
    }
    let own = |offered: bool| {
        if offered {
            vec![Choice::new(name, name)]
        } else {
            Vec::new()
        }
    };
    // A loop, and each of its follow-ups on its own
    if is_loop_skill(ashes, name) {
        let mut choices = own(!built_in);
        choices.extend(follow_ups.iter().map(|follow_up| {
            Choice::new(
                with_follow_up(name, follow_up),
                format!("{name} ({follow_up} follow-up)"),
            )
        }));
        return choices;
    }
    if is_separate_follow_up_skill(name) {
        let mut choices = own(!built_in);
        choices.extend(follow_ups.iter().map(|follow_up| {
            Choice::new(
                with_follow_up(name, follow_up),
                format!("{name} {follow_up}"),
            )
        }));
        return choices;
    }
    if is_stance(ashes, name, unique_versions) {
        return follow_ups
            .iter()
            .map(|follow_up| {
                // An unlabeled version is the skill itself
                let label = if follow_up.is_empty() {
                    name.to_string()
                } else {
                    format!("{name} ({follow_up})")
                };
                Choice::new(with_follow_up(name, follow_up), label)
            })
            .collect();
    }
    let mut choices = own(!built_in && !is_follow_up_only_skill(name));
    choices.extend(follow_ups.iter().map(|follow_up| {
        Choice::new(
            with_follow_up(name, follow_up),
            format!("{name} with {follow_up} follow-up"),
        )
    }));
    choices
}

/// TS `attackKey`: what tells a fixed skill's versions apart, their steps and weights. The TS uses
/// `JSON.stringify([steps, weights])`, in its objects' key order; this writes the same values in the
/// Rust field order, so it can only merge versions the TS keeps apart if they have equal values in
/// another key order. Checked against the TS for every fixed skill weapon in both grips (with and
/// without chain limits and sumChains): none do, and no -0 (which serde_json keeps apart) occurs.
fn attack_key(ash: &AshAttack) -> Option<String> {
    match ash {
        AshAttack::Attack { attack, .. } => {
            Some(serde_json::to_string(&(&attack.steps, &attack.weights)).expect("serializable"))
        }
        AshAttack::Unavailable { .. } => None,
    }
}

/// TS `String.prototype.replace(/^\((.*)\)$/, "$1")`
fn strip_parentheses(text: &str) -> &str {
    match text
        .strip_prefix('(')
        .and_then(|text| text.strip_suffix(')'))
    {
        Some(inner) if !inner.contains(['\n', '\r', '\u{2028}', '\u{2029}']) => inner,
        _ => text,
    }
}

/// TS `getAshAttacks`: the attacks a weapon makes with the chosen Ash of War: one, or for a weapon
/// with a fixed skill that has several versions (e.g. Moonveil's R1 and R2), one for each
pub fn get_ash_attacks(
    data: &GameData,
    weapon: &Weapon,
    choice: &str,
    two_handing: bool,
    chain_weight: f64,
    sum_chains: bool,
    limit: Option<&ChainLimit>,
) -> Result<Vec<AshAttackVariant>, CalcError> {
    let build = |value: &str, chain_limit: Option<&ChainLimit>| {
        get_ash_attack(
            data,
            weapon,
            value,
            two_handing,
            chain_weight,
            sum_chains,
            chain_limit,
            None,
        )
    };
    // The versions are told apart by their whole chains, so they don't change with the chain cutoff
    let version_of = |value: &str| -> Result<(AshAttack, AshAttack), CalcError> {
        let whole = build(value, None)?;
        let ash = match limit {
            Some(limit) => build(value, Some(limit))?,
            None => whole.clone(),
        };
        Ok((whole, ash))
    };
    let (chosen_whole, chosen_ash) = version_of(choice)?;
    let ashes = &data.ashes;
    let info = ashes.weapons.get(&*weapon.weapon_name);
    let Some(info) =
        info.filter(|info| !info.can_change && matches!(chosen_whole, AshAttack::Attack { .. }))
    else {
        return Ok(vec![AshAttackVariant {
            ash: chosen_ash,
            variant: None,
        }]);
    };

    let skill = info.skill.as_str();
    // Its follow-ups' and chains' versions it has, then its main attack if that isn't one of them
    let mut variants: Vec<AshAttackVariant> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for Choice { value, label } in get_skill_choices(ashes, skill, true) {
        let (whole, ash) = version_of(&value)?;
        let Some(key) = attack_key(&whole) else {
            continue;
        };
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        // A skill that's one chain is just its name
        let rest = label.get(skill.len()..).unwrap_or_default().trim();
        let short = match strip_parentheses(rest) {
            "" => skill.to_string(),
            short => short.to_string(),
        };
        variants.push(AshAttackVariant {
            ash,
            variant: Some(SkillVariant { label, short }),
        });
    }
    let chosen_key = attack_key(&chosen_whole).expect("an attack");
    if !seen.contains(&chosen_key) && !is_follow_up_only_skill(skill) {
        variants.insert(
            0,
            AshAttackVariant {
                ash: chosen_ash.clone(),
                variant: Some(SkillVariant {
                    label: skill.to_string(),
                    short: skill.to_string(),
                }),
            },
        );
    }
    if variants.len() > 1 {
        return Ok(variants);
    }
    // One version is just the skill's name, or with its label if it has one
    let label = ashes
        .skills
        .get(skill)
        .and_then(|data| data.label.as_deref())
        .filter(|label| !label.is_empty());
    Ok(vec![AshAttackVariant {
        ash: chosen_ash,
        variant: label.map(|label| SkillVariant {
            label: format!("{skill} ({label})"),
            short: label.to_string(),
        }),
    }])
}

/// TS `getAshAttack`: the skill a weapon uses with the chosen Ash of War, and its hits.
///
/// `chain_weight`: for chains, how much each step counts relative to the one before it.
/// `sum_chains`: add up a chain's steps rather than taking their weighted average.
/// `limit`: for chains (the skill's own, or the weapon's it changes), how far they go.
/// `offhand_name`: for a powerstance attack, the left hand's weapon.
#[allow(clippy::too_many_arguments)]
pub fn get_ash_attack(
    data: &GameData,
    weapon: &Weapon,
    choice: &str,
    two_handing: bool,
    chain_weight: f64,
    sum_chains: bool,
    limit: Option<&ChainLimit>,
    offhand_name: Option<&str>,
) -> Result<AshAttack, CalcError> {
    let mut result = get_skill_attack(
        data,
        weapon,
        choice,
        two_handing,
        chain_weight,
        sum_chains,
        limit,
        offhand_name,
    )?;
    // A skill can't be used at all without the weapon's requirements
    if let AshAttack::Attack { attack, .. } = &mut result {
        attack.needs_requirements = Some(true);
    }
    Ok(result)
}

/// What a skill's own weapon buff, note and fixed skill add to its attack (TS `ownBuff`)
struct OwnBuff {
    skill_buff: Option<Vec<f64>>,
    own_weapon_buff: bool,
    note: Option<String>,
    fixed_skill: Option<String>,
}

impl OwnBuff {
    fn apply(&self, attack: &mut AttackData) {
        if let Some(skill_buff) = &self.skill_buff {
            attack.skill_buff = Some(skill_buff.iter().map(|&value| Some(value)).collect());
        }
        if self.own_weapon_buff {
            attack.own_weapon_buff = Some(true);
        }
        if let Some(note) = &self.note {
            attack.note = Some(note.clone());
        }
        if let Some(fixed_skill) = &self.fixed_skill {
            attack.fixed_skill = Some(fixed_skill.clone());
        }
    }
}

/// TS `toHit`: a skill hit as attack data (physical type 4 and 5 are the weapon's own)
fn to_hit(info: &AshWeapon, hit: &AshHit) -> AttackDataHit {
    let details = hit.details.as_ref();
    // A critical hit's attack is multiplied by the weapon's Critical before defenses, its flat
    // attack too, but not weapon buffs'
    let critical_rate = if details.is_some_and(|details| is(details.critical)) {
        truthy(info.critical_rate).unwrap_or(1.0)
    } else {
        1.0
    };
    let index = if hit.physical_type >= 4 {
        info.types
            .get(usize::from(hit.physical_type - 4))
            .map(|&index| i64::from(index))
    } else {
        Some(i64::from(hit.physical_type))
    };
    let physical_type = index
        .and_then(|index| usize::try_from(index).ok())
        .and_then(|index| ALL_PHYSICAL_TYPES.get(index).copied())
        .unwrap_or(PhysicalType::Standard);
    let mut result = AttackDataHit::blank(physical_type);
    match &hit.motion_value {
        MotionValue::One(value) => {
            result.motion_value = if critical_rate == 1.0 {
                *value
            } else {
                value * critical_rate
            };
        }
        MotionValue::ByType(values) => {
            let values: Vec<f64> = if critical_rate == 1.0 {
                values.clone()
            } else {
                values.iter().map(|value| value * critical_rate).collect()
            };
            result.motion_value = js_max(values.iter().copied());
            result.motion_values = Some(values.into_iter().map(Some).collect());
        }
    }
    result.status_motion_value = hit.status_motion_value;
    result.stance_motion_value = hit.stance_motion_value;
    let Some(details) = details else {
        return result;
    };
    if let Some(flat) = &details.flat {
        result.flat_attack = Some(flat.iter().map(|flat| Some(flat * critical_rate)).collect());
    }
    if is(details.fixed) {
        result.fixed_flat_attack = Some(true);
    }
    result.attack_element_correct = details.correct.clone();
    result.attack_element_influence = details.influence.clone();
    if is(details.no_two_hand_bonus) {
        result.no_two_hand_bonus = Some(true);
    }
    result.kind = details.kind.clone().filter(|kind| !kind.is_empty());
    if is(details.tick) {
        result.tick_interval = Some(details.tick_interval.unwrap_or(0.0));
    }
    result.tick_duration = truthy(details.tick_duration);
    result.tick_delay = truthy(details.tick_delay);
    if is(details.not_counted) {
        result.not_counted = Some(true);
    }
    if is(details.critical) {
        result.critical = Some(true);
    }
    result.flat_stance = truthy(details.stance);
    result.hp_damage = details.hp_damage.clone();
    result.categories = details.categories.clone();
    result.status = details.status.clone();
    result.scaled_status = details.scaled_status.clone();
    result.buff_motion_value = details.buff_motion_value;
    if let Some(damage_rates) = &details.damage_rates {
        result.damage_rates = Some(damage_rates.iter().map(|&rate| Some(rate)).collect());
    }
    if let Some(buff) = &details.buff {
        let buff_motion_value = details.buff_motion_value.unwrap_or(100.0);
        result.buff_attack = Some(
            buff.iter()
                .map(|value| Some((value * buff_motion_value) / 100.0))
                .collect(),
        );
    }
    result
}

/// The weights of a chain's steps: each `chain_weight` times the one before (by exponent), as a
/// weighted average, or all 1 to add them up
fn chain_weights(raw_weights: Vec<f64>, sum_chains: bool) -> Vec<f64> {
    if sum_chains {
        return vec![1.0; raw_weights.len()];
    }
    let total_weight = raw_weights.iter().fold(0.0, |sum, weight| sum + weight);
    raw_weights
        .into_iter()
        .map(|weight| weight / total_weight)
        .collect()
}

/// TS `getSkillAttack`: getAshAttack, without needsRequirements
#[allow(clippy::too_many_arguments)]
fn get_skill_attack<'a>(
    data: &'a GameData,
    weapon: &Weapon,
    choice: &str,
    two_handing: bool,
    chain_weight: f64,
    sum_chains: bool,
    limit: Option<&ChainLimit>,
    offhand_name: Option<&str>,
) -> Result<AshAttack, CalcError> {
    let ashes = &data.ashes;
    let (ash, counted_follow_up) = parse_ash_choice(choice);
    // (an empty follow-up is falsy, like none, everywhere the TS reads it)
    let counted_follow_up = counted_follow_up.filter(|follow_up| !follow_up.is_empty());
    let Some(info) = ashes.weapons.get(&*weapon.weapon_name) else {
        return Ok(AshAttack::unavailable("No skill data"));
    };

    // Weapons with a fixed skill always use it
    let skill: &str = if !info.can_change {
        &info.skill
    } else {
        let ash_info = ashes.ashes.iter().find(|candidate| candidate.name == ash);
        // A built-in skill that isn't an Ash of War, on its own weapons: only Standard
        let own_built_in = ash_info.is_none() && info.skill == ash;
        if own_built_in && weapon.affinity_id > 0 {
            return Ok(AshAttack::unavailable(format!("Only Standard has {ash}")));
        }
        let can_take = ash_info.is_some_and(|ash_info| {
            ash_info
                .mounts
                .iter()
                .any(|&mount| i64::from(mount) == i64::from(weapon.weapon_type))
                && ash_info.affinities.contains(&weapon.affinity_id.max(0))
        });
        if !own_built_in && !can_take {
            return Ok(AshAttack::unavailable(format!("Can't take {ash}")));
        }
        ash
    };

    let moveset_skill = moveset_skill(skill);
    let weapon_attack = moveset_skill
        .as_ref()
        .filter(|moveset_skill| two_handing || !moveset_skill.two_handed_only);
    if weapon_attack.is_some()
        && counted_follow_up.is_some_and(|follow_up| follow_up.starts_with("Charged"))
    {
        return Ok(AshAttack::unavailable(format!(
            "Can't charge {skill} two handed"
        )));
    }
    if let Some(moveset_skill) = weapon_attack {
        if let Some(weapon_chain) = get_attack_data(
            data,
            weapon,
            moveset_skill.attack,
            two_handing,
            chain_weight,
            sum_chains,
            None,
        ) {
            let step_labels = (0..weapon_chain.steps.len())
                .map(|i| {
                    if i > 0 {
                        format!("#{}", i + 1)
                    } else {
                        format!("{skill} #1")
                    }
                })
                .collect();
            let mut attack = pressed_with_l2(weapon_chain, moveset_skill.cancel_l2);
            attack.step_labels = Some(step_labels);
            return Ok(AshAttack::attack(skill, attack));
        }
    }

    let hits = get_skill_hits(ashes, skill, weapon);
    let hands = if two_handing { Hands::Two } else { Hands::One };
    let Some(hits) = hits.filter(|hits| !hits.main.is_empty() || !hits.follow_ups().is_empty())
    else {
        // Shields', staves', and seals' default skill (SwordArtsParam 10)
        if skill == "No Skill" {
            return Ok(AshAttack::unavailable("No skill"));
        }
        return Ok(AshAttack::shown(format!("{skill} does no damage")));
    };
    let skill_data = ashes.skills.get(skill);

    let to_hit = |hit: &AshHit| to_hit(info, hit);
    // Hits that aren't counted are left out, and the first one's damage is shown in the note
    let noted_hit = hits.all_hits().find(|hit| uncounted(hit)).map(to_hit);
    let follow_ups: Vec<&FollowUp> = hits
        .follow_ups()
        .iter()
        .filter(|follow_up| follow_up.hands.is_none_or(|own| own == hands))
        .collect();
    // A follow-up chosen with an Ash of War counts towards the total with the main attack
    let counted = if skill == ash {
        counted_follow_up
    } else {
        None
    };
    let counted_chain = counted.and_then(|counted| counted.strip_suffix(CHAIN_SUFFIX));
    // A skill whose R2s are the weapon's R2s with its buff is just its own attack unless one of
    // those chains is asked for
    let own_attack_only =
        (is_buffed_r2_skill(skill) || is_weapon_attack_skill(skill)) && counted_chain.is_none();
    if own_attack_only && !hits.main.iter().any(hit_does_damage) {
        return Ok(AshAttack::shown(format!(
            "{skill} does no damage itself: pick its buff for {}",
            if is_weapon_attack_skill(skill) {
                "the attacks it changes"
            } else {
                "its R2s"
            }
        )));
    }
    let stance_base = get_stance_base(data, weapon);
    let skill_range = info.skill_range.unwrap_or(0);
    let stamina_rate = info.stamina_rate.unwrap_or(1.0);
    // Each call's timing, with its weapon's stamina rate
    let timing_of = |parts: &[SkillStepPart]| {
        with_skill_timing(hits, skill_range, parts, stamina_rate, Some(hands))
    };
    // The skill's own weapon buff's flat attack, for the breakdown
    let skill_buff = hits.all_hits().find_map(|hit| {
        hit.details
            .as_ref()
            .and_then(|details| details.buff.clone())
    });
    let own_buff = OwnBuff {
        skill_buff: skill_buff.clone(),
        own_weapon_buff: (skill_data.is_some_and(|data| is(data.weapon_buff))
            || is(hits.version.weapon_buff))
            && !own_attack_only,
        note: hits
            .version
            .note
            .as_ref()
            .or(skill_data.and_then(|data| data.note.as_ref()))
            .filter(|note| !note.is_empty())
            .cloned(),
        fixed_skill: (!info.can_change).then(|| skill.to_string()),
    };

    // A chain skill's follow-up that isn't a chain step is chosen on its own
    let own_follow_up = counted.is_some_and(|counted| {
        counted_chain.is_none()
            && follow_ups
                .iter()
                .any(|follow_up| follow_up.label == counted)
    });
    if is_chain_skill(skill) && !own_follow_up && !own_attack_only {
        // Built-in skills (and choices from earlier versions) use the first chain
        let chain: &str = match counted_chain {
            Some(chain) => chain,
            None => get_chain_step(
                hits.follow_ups()
                    .first()
                    .map(|follow_up| follow_up.label.as_str())
                    .unwrap_or_default(),
            )
            .map(|(chain, _)| chain)
            .unwrap_or("R2"),
        };
        let mut chain_steps: Vec<(&FollowUp, f64)> = follow_ups
            .iter()
            .filter_map(|&follow_up| {
                get_chain_step(&follow_up.label)
                    .filter(|(step_chain, _)| *step_chain == chain)
                    .map(|(_, step)| (follow_up, step))
            })
            .collect();
        chain_steps.sort_by(|a, b| {
            let difference = a.1 - b.1;
            difference.partial_cmp(&0.0).unwrap_or(Ordering::Equal)
        });
        let whole_chain: Vec<&FollowUp> = chain_steps
            .into_iter()
            .map(|(follow_up, _)| follow_up)
            .collect();
        if whole_chain.is_empty() {
            // e.g. Braggart's Roar only changes two handed R2s
            let other_hands = hits
                .follow_ups()
                .iter()
                .find(|follow_up| {
                    follow_up.hands.is_some()
                        && get_chain_step(&follow_up.label).map(|(step_chain, _)| step_chain)
                            == Some(chain)
                })
                .and_then(|follow_up| follow_up.hands);
            return Ok(AshAttack::unavailable(match other_hands {
                Some(Hands::Two) => "Two handed only".to_string(),
                Some(Hands::One) => "One handed only".to_string(),
                None => format!("No {chain} chain for {skill}"),
            }));
        }
        // Each step goes on to the next with another skill
        let parts_of =
            |chain_steps: &[&'a FollowUp], cut_short| chain_parts(skill, chain_steps, cut_short);
        // Cut short like the weapon's own chains
        let chain_length = limit_chain_length(whole_chain.len(), limit, || {
            let times = get_skill_step_times(
                hits,
                skill_range,
                &parts_of(&whole_chain, None),
                Some(hands),
            );
            // (not a loop's, whose opening and pass are two steps of one part)
            times.filter(|times| times.len() == whole_chain.len())
        });
        if chain_length.length == 0 {
            return Ok(AshAttack::shown(TOO_SLOW_REASON));
        }
        let steps = &whole_chain[..chain_length.length];
        // The buff's physical attack power multiplier is the same as multiplying physical motion
        // values
        let buff = chain_buff(skill);
        let to_buffed_hit = |hit: &AshHit| {
            let mut result = to_hit(hit);
            let Some((physical_rate, _)) = buff else {
                return result;
            };
            let mut motion_values: Vec<Option<f64>> =
                result.motion_values.clone().unwrap_or_else(|| {
                    ALL_DAMAGE_TYPES
                        .iter()
                        .map(|_| Some(result.motion_value))
                        .collect()
                });
            let physical = PHYSICAL;
            if motion_values.len() <= physical {
                motion_values.resize(physical + 1, None);
            }
            motion_values[physical] =
                Some(motion_values[physical].unwrap_or(f64::NAN) * physical_rate);
            result.motion_value =
                js_max(motion_values.iter().map(|value| value.unwrap_or(f64::NAN)));
            result.motion_values = Some(motion_values);
            result
        };
        // (a step without hits isn't in the average: the weighting starts after it)
        let hitless = steps
            .iter()
            .filter(|follow_up| follow_up.hits.is_empty())
            .count();
        let raw_weights: Vec<f64> = steps
            .iter()
            .enumerate()
            .map(|(i, follow_up)| {
                if follow_up.hits.is_empty() {
                    0.0
                } else {
                    chain_weight.powf(i as f64 - hitless as f64)
                }
            })
            .collect();
        let mut attack = AttackData::new(
            steps
                .iter()
                .map(|follow_up| counted_hits(&follow_up.hits).map(to_buffed_hit).collect())
                .collect(),
            chain_weights(raw_weights, sum_chains),
            stance_base,
        );
        attack.chain = Some(true);
        attack.step_labels = Some(
            steps
                .iter()
                .enumerate()
                .map(|(i, follow_up)| {
                    if i == 0 {
                        format!("{skill} {}", follow_up.label)
                    } else {
                        follow_up.label.clone()
                    }
                })
                .collect(),
        );
        own_buff.apply(&mut attack);
        attack.noted_hit = noted_hit;
        if let Some((_, scaling)) = buff {
            // The chain has its skill's buff, which replaces other weapon buffs
            attack.own_weapon_buff = Some(true);
            if let Some(str_bonus) = scaling {
                let mut bonus = ByAttribute::default();
                bonus.0[0] = Some(str_bonus);
                attack.scaling_bonus = Some(bonus);
            }
        }
        // Some chains go back to a later step, not the first (one cut short doesn't start again)
        if let Some(repeat_step) = chain_repeat_step(skill) {
            if !chain_length.cut {
                attack.repeat_from = Some(repeat_step - 1.0);
            }
        }
        let cut_short = if chain_length.cut {
            limit.copied()
        } else {
            None
        };
        timing_of(&parts_of(steps, cut_short)).apply(&mut attack);
        return Ok(AshAttack::attack(skill, attack));
    }

    // The weapon's own attack, changed by the skill's buff: each step with the buff and the skill's
    // hits for that attack
    if let (true, Some(attack_name)) = (is_weapon_attack_skill(skill), counted_chain) {
        return weapon_attack_skill(
            data,
            weapon,
            WeaponAttackSkill {
                info,
                skill,
                hits,
                follow_ups: &follow_ups,
                attack_name,
                hands,
                two_handing,
                chain_weight,
                sum_chains,
                limit,
                offhand_name,
                skill_buff: skill_buff.as_deref(),
                own_buff: &own_buff,
                noted_hit,
            },
        );
    }

    let follow_up: Option<&FollowUp> = match counted {
        Some(counted) => follow_ups
            .iter()
            .find(|follow_up| follow_up.label == counted)
            .copied(),
        None if hits.main.is_empty() => follow_ups.first().copied(),
        None => None,
    };
    if let (Some(counted), None) = (counted, follow_up) {
        return Ok(AshAttack::unavailable(format!(
            "No {counted} follow-up to {skill}"
        )));
    }
    // The chosen follow-up's note, e.g. that it can hit more than counted
    let follow_up_note = follow_up
        .and_then(|follow_up| follow_up.note.as_ref())
        .filter(|note| !note.is_empty());
    let with_notes = |attack: &mut AttackData| {
        own_buff.apply(attack);
        attack.noted_hit = noted_hit.clone();
        if let Some(note) = follow_up_note {
            attack.note = Some(note.clone());
        }
    };
    let hits_of =
        |hits: &[AshHit]| -> Vec<AttackDataHit> { counted_hits(hits).map(to_hit).collect() };
    if hits.main.is_empty() {
        // A stance's attack is its follow-up
        let Some(follow_up) = follow_up else {
            return Err(CalcError(
                "Cannot read properties of undefined (reading 'hits')".to_string(),
            ));
        };
        let mut attack = AttackData::new(vec![hits_of(&follow_up.hits)], vec![1.0], stance_base);
        attack.step_labels = Some(vec![format!("{skill} {}", follow_up.label)]);
        with_notes(&mut attack);
        // The skill's own animation's timing (repeated with its button where it's the weapon's
        // attack with the skill's buff, or a stance's attack, with its button)
        let mut part = SkillStepPart::new(&follow_up.label);
        if is_buffed_attack_skill(skill) {
            part.repeat = Some(StepButton::R2);
        }
        if let Some(repeat) = get_stance_repeat(skill, &follow_up.label) {
            part.repeat = Some(repeat);
        }
        part.one_off = is_one_off_follow_up(&format!("{skill}|{}", follow_up.label));
        timing_of(&[part]).apply(&mut attack);
        return Ok(AshAttack::attack(skill, attack));
    }
    // A loop's follow-up is on its own: how many passes come before it is up to the player
    if let Some(follow_up) =
        follow_up.filter(|_| is_loop_skill(ashes, skill) || is_separate_follow_up_skill(skill))
    {
        let mut attack = AttackData::new(vec![hits_of(&follow_up.hits)], vec![1.0], stance_base);
        attack.step_labels = Some(vec![format!("{skill} {}", follow_up.label)]);
        with_notes(&mut attack);
        let part = SkillStepPart {
            no_repeat: true,
            ..SkillStepPart::new(&follow_up.label)
        };
        timing_of(&[part]).apply(&mut attack);
        return Ok(AshAttack::attack(skill, attack));
    }
    // A loop with an opening (e.g. Spinning Wheel): the opening, done once, and one pass
    let loop_from = if follow_up.is_none() {
        get_part_timing(hits.version, skill_range, "", Some(hands))
            .and_then(|timing| timing.loop_from)
    } else {
        None
    };
    if let Some(loop_from) = loop_from {
        let at = js_slice_index(loop_from, hits.main.len());
        let mut attack = AttackData::new(
            vec![hits_of(&hits.main[..at]), hits_of(&hits.main[at..])],
            vec![1.0, 1.0],
            stance_base,
        );
        attack.step_labels = Some(vec![format!("{skill} opening"), "Loop".to_string()]);
        attack.repeat_from = Some(1.0);
        own_buff.apply(&mut attack);
        attack.noted_hit = noted_hit;
        timing_of(&[SkillStepPart::new("")]).apply(&mut attack);
        return Ok(AshAttack::attack(skill, attack));
    }
    // Only what counts is shown: the main attack, and the chosen follow-up, as a chain
    let mut steps = vec![hits_of(hits.main)];
    if let Some(follow_up) = follow_up {
        steps.push(hits_of(&follow_up.hits));
    }
    let weights = match follow_up {
        None => vec![1.0],
        Some(_) if sum_chains => vec![1.0, 1.0],
        Some(_) => vec![
            1.0 / (1.0 + chain_weight),
            chain_weight / (1.0 + chain_weight),
        ],
    };
    let mut attack = AttackData::new(steps, weights, stance_base);
    if follow_up.is_some() {
        attack.chain = Some(true);
    }
    let mut step_labels = vec![skill.to_string()];
    step_labels.extend(follow_up.map(|follow_up| follow_up.label.clone()));
    attack.step_labels = Some(step_labels);
    with_notes(&mut attack);
    // The main attack goes on to the follow-up with its button
    let parts = match follow_up {
        Some(follow_up) => vec![
            SkillStepPart {
                next: Some(get_follow_up_button(&follow_up.label)),
                ..SkillStepPart::new("")
            },
            SkillStepPart::new(&follow_up.label),
        ],
        None => vec![SkillStepPart {
            one_off: is_one_off_follow_up(&format!("{skill}|")),
            ..SkillStepPart::new("")
        }],
    };
    timing_of(&parts).apply(&mut attack);
    Ok(AshAttack::attack(skill, attack))
}

/// A skill chain's steps, for their timing (TS `partsOf`): each goes on to the next with another
/// skill (a buffed R2 chain's with R2s; a stance's with its next attack's button, and the chain
/// again from the stance, with L2)
fn chain_parts<'a>(
    skill: &str,
    chain_steps: &[&'a FollowUp],
    cut_short: Option<ChainLimit>,
) -> Vec<SkillStepPart<'a>> {
    let count = chain_steps.len();
    chain_steps
        .iter()
        .enumerate()
        .map(|(i, follow_up)| {
            let mut part = SkillStepPart::new(&follow_up.label);
            if is_buffed_r2_skill(skill) {
                part.next = Some(StepButton::R2);
                part.repeat = Some(StepButton::R2);
            } else {
                let following = chain_steps.get(i + 1);
                part.next = Some(if is_stance_r2_skill(skill) {
                    StepButton::R2
                } else {
                    match following.and_then(|following| following.button) {
                        Some(button) => button.into(),
                        None => get_follow_up_button(
                            following
                                .map(|following| following.label.as_str())
                                .unwrap_or_default(),
                        ),
                    }
                });
                // (one that goes back to its first step with its button, after the stance once)
                part.repeat = get_stance_repeat(skill, &chain_steps[0].label);
            }
            if i == count - 1 {
                part.cut_short = cut_short;
            }
            part
        })
        .collect()
}

/// Where `Array.prototype.slice` cuts a list of this length at this index
fn js_slice_index(index: f64, len: usize) -> usize {
    let index = if index.is_nan() { 0.0 } else { index.trunc() };
    let len_f = len as f64;
    let at = if index < 0.0 {
        (len_f + index).max(0.0)
    } else {
        index.min(len_f)
    };
    at as usize
}

/// What the weapon-attack-skill branch of getSkillAttack reads
struct WeaponAttackSkill<'a> {
    info: &'a AshWeapon,
    skill: &'a str,
    hits: Hits<'a>,
    follow_ups: &'a [&'a FollowUp],
    attack_name: &'a str,
    hands: Hands,
    two_handing: bool,
    chain_weight: f64,
    sum_chains: bool,
    limit: Option<&'a ChainLimit>,
    offhand_name: Option<&'a str>,
    skill_buff: Option<&'a [f64]>,
    own_buff: &'a OwnBuff,
    noted_hit: Option<AttackDataHit>,
}

/// The weapon's own attack, changed by the skill's buff (weaponAttackSkills): each step with the
/// buff and the skill's hits for that attack
fn weapon_attack_skill(
    data: &GameData,
    weapon: &Weapon,
    args: WeaponAttackSkill,
) -> Result<AshAttack, CalcError> {
    let WeaponAttackSkill {
        info,
        skill,
        hits,
        follow_ups,
        attack_name,
        hands,
        two_handing,
        chain_weight,
        sum_chains,
        limit,
        offhand_name,
        skill_buff,
        own_buff,
        noted_hit,
    } = args;
    // Powerstanced with another weapon, the buff is only on the right hand's
    let left_buffed = offhand_name
        .filter(|name| !name.is_empty())
        .is_none_or(|name| name == &*weapon.weapon_name);
    let extra_hits: Option<Vec<Vec<&ExtraHit>>> = hits
        .version
        .extra_hits
        .as_ref()
        .and_then(|extra_hits| extra_hits.get(&format!("{attack_name}|{}", hands_key(hands))))
        .map(|steps| {
            steps
                .iter()
                .map(|step| {
                    step.iter()
                        .filter(|extra| left_buffed || !is(extra.left))
                        .collect()
                })
                .collect()
        });
    let weapon_attack = match &extra_hits {
        Some(_) if ALL_ATTACKS.contains(&attack_name) => get_attack_data(
            data,
            weapon,
            attack_name,
            two_handing,
            chain_weight,
            sum_chains,
            limit,
        ),
        _ => None,
    };
    let cast = hits.version.upkeep.as_ref().map(|upkeep| upkeep.cast);
    let (Some(extra_hits), Some(weapon_attack), Some(cast)) = (extra_hits, weapon_attack, cast)
    else {
        return Ok(AshAttack::unavailable(format!(
            "{skill} doesn't change the {attack_name}"
        )));
    };
    // Only the steps until each weapon's has been spent, but a powerstance chain goes on to its end
    let powerstance = attack_name.starts_with("Powerstance");
    let step_count = if powerstance {
        weapon_attack.steps.len()
    } else {
        extra_hits.len().min(weapon_attack.steps.len())
    };
    // Each weapon's fire is spent with its explosion: its hits in later steps are without it
    let exploded_at = |left_hand: bool| {
        extra_hits
            .iter()
            .position(|step| step.iter().any(|extra| is(extra.left) == left_hand))
            .map_or(f64::INFINITY, |at| at as f64)
    };
    let last_buffed_right = exploded_at(false);
    let last_buffed_left = if left_buffed { exploded_at(true) } else { -1.0 };
    let with_buff = |hit: &AttackDataHit, i: usize| {
        let mut hit = hit.clone();
        let last_buffed = if hit.left_hand() {
            last_buffed_left
        } else {
            last_buffed_right
        };
        if let Some(skill_buff) = skill_buff {
            if i as f64 <= last_buffed {
                let buff_motion_value = hit.buff_motion_value.unwrap_or(100.0);
                hit.buff_attack = Some(
                    skill_buff
                        .iter()
                        .map(|value| Some((value * buff_motion_value) / 100.0))
                        .collect(),
                );
            }
        }
        hit
    };
    let version_hits = |label: &str| -> Vec<&AshHit> {
        follow_ups
            .iter()
            .find(|follow_up| follow_up.label == label)
            .map(|follow_up| counted_hits(&follow_up.hits).collect())
            .unwrap_or_default()
    };
    let no_extras: Vec<&ExtraHit> = Vec::new();
    let extras_at = |i: usize| extra_hits.get(i).unwrap_or(&no_extras);
    let steps: Vec<Vec<AttackDataHit>> = weapon_attack.steps[..step_count]
        .iter()
        .enumerate()
        .map(|(i, step)| {
            step.iter()
                .map(|hit| with_buff(hit, i))
                .chain(extras_at(i).iter().flat_map(|extra| {
                    version_hits(&extra.hit).into_iter().map(|hit| {
                        let mut hit = to_hit(info, hit);
                        if is(extra.left) {
                            hit.left_hand = Some(true);
                        }
                        hit
                    })
                }))
                .collect()
        })
        .collect();
    let quick_l2 = hits
        .version
        .upkeep
        .as_ref()
        .is_some_and(|upkeep| is(upkeep.quick_l2));
    let step_times: Option<Vec<StepTimes>> = weapon_attack
        .step_times
        .as_ref()
        .map(|step_times| {
            step_times
                .iter()
                .take(step_count)
                .enumerate()
                .map(|(i, step)| {
                    let weapon_hits = weapon_attack.steps[i].len();
                    let own_times: Vec<Option<f64>> = match &step.hit_times {
                        Some(hit_times) if hit_times.len() == weapon_hits => hit_times.clone(),
                        _ if step.hits.len() == weapon_hits => {
                            step.hits.iter().map(|&time| Some(time)).collect()
                        }
                        _ => {
                            // (`Array(weaponHits - 1)` throws for no hits)
                            if weapon_hits == 0 {
                                return Err(CalcError("Invalid array length".to_string()));
                            }
                            let mut times = vec![step.hits.first().copied()];
                            times.resize(weapon_hits, None);
                            times
                        }
                    };
                    let extra_times: Vec<f64> = extras_at(i)
                        .iter()
                        .flat_map(|extra| {
                            version_hits(&extra.hit)
                                .into_iter()
                                .map(move |_| step.lead + extra.time)
                        })
                        .collect();
                    let last = i + 1 == step_count;
                    // The last ends once the skill can be used again, to cast the buff again
                    let recast = if quick_l2 { step.quick_l2 } else { step.l2 };
                    let freed = recast.or_else(|| {
                        earliest_known([
                            step.earliest.as_ref().map(|earliest| earliest.time),
                            step.roll,
                            step.block,
                            step.move_,
                            step.jump,
                        ])
                    });
                    let mut approximate = match &step.approximate {
                        Some(approximate) if approximate.len() == weapon_hits => {
                            approximate.clone()
                        }
                        _ => vec![false; weapon_hits],
                    };
                    approximate.extend(extra_times.iter().map(|_| true));
                    let mut hit_times = own_times;
                    hit_times.extend(extra_times.iter().map(|&time| Some(time)));
                    let timed = StepTimes {
                        hit_times: Some(hit_times),
                        approximate: Some(approximate),
                        cycle: if last {
                            freed.or(step.cycle)
                        } else {
                            step.cycle
                        },
                        ..step.clone()
                    };
                    // From the skill's press: its cast first
                    Ok(if i == 0 {
                        shift_step_times(&timed, cast)
                    } else {
                        timed
                    })
                })
                .collect::<Result<Vec<_>, CalcError>>()
        })
        .transpose()?;
    let cycle_times = cycle_times_of(step_times.as_ref());
    let raw_weights: Vec<f64> = (0..steps.len())
        .map(|i| chain_weight.powf(i as f64))
        .collect();
    let weights = chain_weights(raw_weights, sum_chains);
    let mut attack = AttackData {
        steps,
        weights,
        chain: (step_count > 1).then_some(true),
        step_times,
        cycle_times,
        repeat_from: None,
        ..weapon_attack
    };
    if let Some(step_labels) = &mut attack.step_labels {
        step_labels.truncate(step_count);
    }
    if let Some(stamina) = &mut attack.stamina {
        stamina.truncate(step_count);
    }
    if let Some(left_stamina) = &mut attack.left_stamina {
        left_stamina.truncate(step_count);
    }
    if let Some(hit_stamina) = &mut attack.hit_stamina {
        hit_stamina.truncate(step_count);
    }
    own_buff.apply(&mut attack);
    if noted_hit.is_some() {
        attack.noted_hit = noted_hit;
    }
    attack.note = Some(if powerstance {
        format!("With {skill} cast before each, each weapon's fire spent with its explosion, then cast again as soon as possible")
    } else {
        format!("With {skill} cast before each, until each weapon's fire is spent, then cast again as soon as possible")
    });
    Ok(AshAttack::attack(skill, attack))
}
