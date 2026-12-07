//! ← src/app/useMovesets.ts (but for the React hook and the attack data cache): a weapon's attacks'
//! data from movesets.json, with their timing, chain limits and stamina. Bows' and crossbows' shot
//! timing is in [`super::ranged`]. See the TS for the in-game tests behind the numbers.

use serde::{Deserialize, Serialize};

use super::data::{
    Attack, Cancels, GameData, LeftHandRow, MotionValue, MovesetHit, MovesetsFile, PooledMoveset,
    Recovery, StepTiming, SweetSpot,
};
use super::ranged::{
    get_bow_shot_times, get_jump_landing_shot_times, get_jump_shot_times,
    is_jump_landing_shot_weapon,
};
use crate::attack_power::ALL_DAMAGE_TYPES;
use crate::js::{js_max, js_min, js_round};
use crate::optimizer::build::attack::{
    AttackData, AttackDataHit, EarliestAttack, MoveStamina, StepTimes,
};
use crate::optimizer::defense::{PhysicalType, ALL_PHYSICAL_TYPES};
use crate::weapon::{weapon_type, Weapon};

/// Every attack choice, in the app's order (TS `allAttacks`)
pub const ALL_ATTACKS: &[&str] = &[
    "Standard Shot",
    "R1",
    "R2",
    "Charged R2",
    "Running R1",
    "Running R2",
    "Rolling R1",
    "Crouching R1",
    "Backstep R1",
    "Jumping R1",
    "Jumping R2",
    "Jump Shot + Landing Shot",
    "Guard Counter",
    "Backstab",
    "Riposte",
    "Large Riposte",
    "Small Riposte",
    "Powerstance L1",
    "Powerstance Running L1",
    "Powerstance Rolling L1",
    "Powerstance Crouching L1",
    "Powerstance Backstep L1",
    "Powerstance Jumping L1",
    // On horseback, the left side's attacks are the right side's (timed by the right side's)
    "Mounted R1/L1",
    "Mounted R2/L2",
    "Mounted Charged R2/L2",
];

/// Ranged weapons, whose Standard Shot fires their ammunition (TS `rangedWeaponTypes`)
fn is_ranged_weapon_type(weapon_type: u8) -> bool {
    matches!(
        weapon_type,
        weapon_type::LIGHT_BOW
            | weapon_type::BOW
            | weapon_type::GREATBOW
            | weapon_type::CROSSBOW
            | weapon_type::BALLISTA
    )
}

/// Attacks that are chains of several steps, weighted towards the first (TS `chainAttacks`)
pub fn is_chain_attack(attack: &str) -> bool {
    matches!(
        attack,
        "R1" | "R2" | "Charged R2" | "Powerstance L1" | "Mounted R1/L1"
    )
}

/// Critical hits, which some enemies take less damage from (TS `criticalAttacks`)
fn is_critical_attack(attack: &str) -> bool {
    matches!(
        attack,
        "Backstab" | "Riposte" | "Large Riposte" | "Small Riposte"
    )
}

/// Ripostes, which depend on the enemy (TS `riposteAttacks`)
pub fn is_riposte_attack(attack: &str) -> bool {
    matches!(attack, "Riposte" | "Large Riposte" | "Small Riposte")
}

/// Attacks done once from a block or a critical hit (TS `oneOffAttacks`)
pub fn is_one_off_attack(attack: &str) -> bool {
    matches!(
        attack,
        "Guard Counter" | "Backstab" | "Riposte" | "Large Riposte" | "Small Riposte"
    )
}

/// A button an attack can be cancelled into (TS `keyof StepTiming["cancels"]`)
#[derive(Clone, Copy, PartialEq, Eq)]
enum Button {
    R1,
    R2,
    L1,
}

impl Button {
    fn cancel(self, cancels: Option<&Cancels>) -> Option<f64> {
        let cancels = cancels?;
        match self {
            Button::R1 => cancels.r1,
            Button::R2 => cancels.r2,
            Button::L1 => cancels.l1,
        }
    }
}

/// The button repeated for an attack's DPS (TS `repeatButtons`)
fn repeat_button(attack: &str) -> Option<Button> {
    match attack {
        "R1" | "Mounted R1/L1" => Some(Button::R1),
        "R2" | "Charged R2" | "Mounted R2/L2" | "Mounted Charged R2/L2" => Some(Button::R2),
        "Powerstance L1" => Some(Button::L1),
        _ => None,
    }
}

/// Mounted attacks (TS `mountedAttacks`)
pub fn is_mounted_attack(attack: &str) -> bool {
    matches!(
        attack,
        "Mounted R1/L1" | "Mounted R2/L2" | "Mounted Charged R2/L2"
    )
}

/// Each step starts about a frame after the cancel into it opens (TS `stepStartDelay`)
pub const STEP_START_DELAY: f64 = 1.0 / 30.0;

/// Jumping attacks start this long after the jump press at the earliest (TS `jumpAttackStart`)
pub const JUMP_ATTACK_START: f64 = 14.0 / 60.0;
/// A jumping attack lands this long after the jump press (TS `jumpAirTime`)
pub const JUMP_AIR_TIME: f64 = 53.0 / 60.0;

/// The stamina of the movement an attack starts with (TS `moveStamina`)
fn move_stamina(attack: &str) -> Option<MoveStamina> {
    let (action, stamina) = match attack {
        "Jumping R1" | "Jumping R2" | "Powerstance Jumping L1" | "Jump Shot + Landing Shot" => {
            ("jump", 10.0)
        }
        "Rolling R1" | "Powerstance Rolling L1" => ("roll", 12.0),
        "Backstep R1" | "Powerstance Backstep L1" => ("backstep", 8.0),
        _ => return None,
    };
    Some(MoveStamina {
        action: action.into(),
        stamina,
    })
}

/// An attack's data with its movement's stamina added to its first step's and hit's (TS
/// `withMoveStamina`)
fn with_move_stamina(attack: &str, mut data: AttackData) -> AttackData {
    let Some(movement) = move_stamina(attack) else {
        return data;
    };
    let Some(stamina) = data.stamina.as_mut() else {
        return data;
    };
    let Some(first) = stamina.first_mut().and_then(|first| first.as_mut()) else {
        return data;
    };
    *first += movement.stamina;
    if let Some(Some(first_hits)) = data.hit_stamina.as_mut().and_then(|hits| hits.first_mut()) {
        // (an empty list's first is undefined in the TS: NaN once added to)
        match first_hits.first_mut() {
            Some(first_hit) => *first_hit += movement.stamina,
            None => first_hits.push(f64::NAN),
        }
    }
    data.move_stamina = Some(movement);
    data
}

/// Rolling and backstep attacks can start this long into the roll or backstep (TS
/// `rollButtonAttackStarts`)
fn roll_button_attack_start(attack: &str) -> Option<f64> {
    match attack {
        "Rolling R1" | "Powerstance Rolling L1" => Some(40.0 / 60.0),
        "Backstep R1" | "Powerstance Backstep L1" => Some(18.0 / 60.0),
        _ => None,
    }
}

/// Running attacks can start this long after the dash press (TS `runningAttackStart`)
const RUNNING_ATTACK_START: f64 = 24.0 / 60.0;

/// TS `runningAttacks`
fn is_running_attack(attack: &str) -> bool {
    matches!(
        attack,
        "Running R1" | "Running R2" | "Powerstance Running L1"
    )
}

/// Crouching attacks start this long after the crouch (TS `crouchingAttackStart`)
const CROUCHING_ATTACK_START: f64 = 16.0 / 60.0;

/// Crouching attacks and the rolling attacks whose hits they copy (TS `crouchingAttacks`)
fn crouching_rolling_attack(attack: &str) -> Option<&'static str> {
    match attack {
        "Crouching R1" => Some("Rolling R1"),
        "Powerstance Crouching L1" => Some("Powerstance Rolling L1"),
        _ => None,
    }
}

/// The hits table's notes on where attacks are timed from (TS `attackTimingNotes`)
pub const ATTACK_TIMING_NOTES: &[(&str, &str)] = &[
    ("Rolling R1", ROLL_NOTE),
    ("Powerstance Rolling L1", ROLL_NOTE),
    ("Backstep R1", BACKSTEP_NOTE),
    ("Powerstance Backstep L1", BACKSTEP_NOTE),
    ("Crouching R1", CROUCHING_NOTE),
    ("Powerstance Crouching L1", CROUCHING_NOTE),
    ("Jumping R1", JUMPING_NOTE),
    ("Jumping R2", JUMPING_NOTE),
    ("Powerstance Jumping L1", JUMPING_NOTE),
    ("Running R1", RUNNING_NOTE),
    ("Running R2", RUNNING_NOTE),
    ("Powerstance Running L1", RUNNING_NOTE),
];
// (the TS's movementNote: the times are STEP_START_DELAY + each movement's attack start, to 2
// places; checked by the attack_timing_notes test)
const ROLL_NOTE: &str = "Timed from the roll press, not the attack press: the roll takes 0.7s until the attack can be pressed";
const BACKSTEP_NOTE: &str = "Timed from the backstep press, not the attack press: the backstep takes 0.33s until the attack can be pressed";
const CROUCHING_NOTE: &str = "Timed from the crouch press, not the attack press: the crouch takes 0.3s until the attack can be pressed";
const JUMPING_NOTE: &str = "Timed from the jump press, not the attack press";
const RUNNING_NOTE: &str = "Timed from the dash press, not the attack press: the dash takes 0.4s until a running attack can be pressed";

/// The attack's timing note, if it has one
pub fn attack_timing_note(attack: &str) -> Option<&'static str> {
    ATTACK_TIMING_NOTES
        .iter()
        .find(|(name, _)| *name == attack)
        .map(|(_, note)| *note)
}

/// Why an attack is left out with a time to dodge set (TS `tooSlowReason`)
pub const TOO_SLOW_REASON: &str =
    "No attack can be performed quickly enough to roll within the time to dodge";

/// Chains cut short: to a number of steps, or the steps that fit a time budget (TS `ChainLimit`,
/// `{steps}` or `{seconds}`)
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, Serialize)]
#[serde(from = "ChainLimitJson", into = "ChainLimitJson")]
pub enum ChainLimit {
    /// Any number, as the page can hold (e.g. 2.5, 0 or -1 from a scenario): limit_chain_length
    /// uses `Math.max(1, Math.floor(steps))` like the TS
    Steps(f64),
    Seconds(f64),
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(untagged)]
enum ChainLimitJson {
    Steps { steps: f64 },
    Seconds { seconds: f64 },
}

impl From<ChainLimitJson> for ChainLimit {
    fn from(limit: ChainLimitJson) -> ChainLimit {
        match limit {
            ChainLimitJson::Steps { steps } => ChainLimit::Steps(steps),
            ChainLimitJson::Seconds { seconds } => ChainLimit::Seconds(seconds),
        }
    }
}

impl From<ChainLimit> for ChainLimitJson {
    fn from(limit: ChainLimit) -> ChainLimitJson {
        match limit {
            ChainLimit::Steps(steps) => ChainLimitJson::Steps { steps },
            ChainLimit::Seconds(seconds) => ChainLimitJson::Seconds { seconds },
        }
    }
}

/// The earlier of two times, either of which may be unknown
fn earlier(a: Option<f64>, b: Option<f64>) -> Option<f64> {
    match (a, b) {
        (None, b) => b,
        (a, None) => a,
        (Some(a), Some(b)) => Some(js_min([a, b])),
    }
}

/// The smallest of the known times (TS `.filter(time != null).sort((a, b) => a - b)[0]`)
fn earliest_known(times: impl IntoIterator<Item = Option<f64>>) -> Option<f64> {
    let known: Vec<f64> = times.into_iter().flatten().collect();
    (!known.is_empty()).then(|| js_min(known))
}

/// ← src/optimizer/build.ts getEarliestAttack: the earliest attack a step can be cancelled into,
/// and when, from its R1, R2 and L1 cancels and its right and left hand attack cancels
pub fn get_earliest_attack(
    lead: f64,
    cancels: Option<&Cancels>,
    right_hand_attack: Option<f64>,
    left_hand_attack: Option<f64>,
    mounted: bool,
    catalyst: bool,
) -> Option<EarliestAttack> {
    let min = |a: Option<f64>, b: Option<f64>| earliest_known([a, b]);
    let r1 = Button::R1.cancel(cancels);
    let r2 = Button::R2.cancel(cancels);
    let l1 = Button::L1.cancel(cancels);
    let buttons: Vec<(&str, Option<f64>)> = match (catalyst, mounted) {
        (true, true) => vec![("R2/L2", min(r1, right_hand_attack))],
        (true, false) => vec![
            ("R2", min(r1, right_hand_attack)),
            ("L1", min(l1, left_hand_attack)),
        ],
        (false, true) => vec![
            ("R1/L1", min(r1, right_hand_attack)),
            ("R2/L2", min(r2, right_hand_attack)),
        ],
        (false, false) => vec![
            ("R1", min(r1, right_hand_attack)),
            ("R2", min(r2, right_hand_attack)),
            ("L1", min(l1, left_hand_attack)),
        ],
    };
    let time = earliest_known(buttons.iter().map(|&(_, time)| time))?;
    let attack = buttons
        .iter()
        .filter(|(_, button_time)| button_time.is_some_and(|t| t - time < 1e-6))
        .map(|&(button, _)| button)
        .collect::<Vec<_>>()
        .join(if mounted { ", " } else { "/" });
    Some(EarliestAttack {
        attack,
        time: lead + time,
    })
}

/// Each step's times, or None if the timings don't have them all (TS `getStepTimes`)
fn get_step_times(
    movesets: &MovesetsFile,
    attack: &str,
    timing: Option<&[StepTiming]>,
    step_count: usize,
    cut_short: Option<&ChainLimit>,
    catalyst: bool,
) -> Option<Vec<StepTimes>> {
    let timing = timing?;
    if timing.len() < step_count {
        return None;
    }
    let button = repeat_button(attack);
    let mounted = is_mounted_attack(attack);
    let times = timing[..step_count].iter().enumerate().map(|(i, step)| {
        let (roll, move_, jump) = match &step.recovery {
            Recovery::Ground { roll, move_, jump } => (Some(*roll), Some(*move_), *jump),
            // From the jump press: the attack, and its landing recovery once it lands
            Recovery::Landing(landing) => {
                let lead = JUMP_ATTACK_START + STEP_START_DELAY;
                let right_hand_attack = landing.right_hand_attack.map(|t| JUMP_AIR_TIME + t);
                let earliest = get_earliest_attack(0.0, None, right_hand_attack, None, false, catalyst);
                return StepTimes {
                    lead,
                    hits: movesets
                        .hit_times(step)
                        .iter()
                        .map(|&time| lead + time)
                        .collect(),
                    earliest,
                    right_hand_attack,
                    roll: Some(JUMP_AIR_TIME + landing.roll),
                    block: landing.block.map(|t| JUMP_AIR_TIME + t),
                    move_: Some(JUMP_AIR_TIME + landing.move_),
                    cycle: Some(JUMP_AIR_TIME + landing.jump),
                    ..Default::default()
                };
            }
        };
        let rolling_start = if !mounted {
            roll_button_attack_start(attack)
        } else {
            None
        };
        let crouching_start = crouching_rolling_attack(attack).map(|_| CROUCHING_ATTACK_START);
        let movement_start = rolling_start.or(crouching_start);
        let running = is_running_attack(attack);
        let lead = step.start().unwrap_or(STEP_START_DELAY)
            + movement_start.map_or(0.0, |start| STEP_START_DELAY + start)
            + if running { RUNNING_ATTACK_START } else { 0.0 };
        let cut = cut_short.is_some() && i == step_count - 1;
        let own_cancel = match button {
            Some(Button::L1) if !cut => earlier(
                Button::L1.cancel(Some(&step.cancels)),
                step.left_hand_attack,
            ),
            Some(button) if !cut => button.cancel(Some(&step.cancels)),
            _ => None,
        };
        let own = match (own_cancel, step.right_hand_attack) {
            (Some(own_cancel), Some(right_hand_attack))
                if matches!(button, Some(Button::R1 | Button::R2))
                    && right_hand_attack < own_cancel =>
            {
                None
            }
            _ => own_cancel,
        };
        let right_hand = step.right_hand_attack.or_else(|| {
            if button.is_some() {
                None
            } else {
                let cancels = Some(&step.cancels);
                earliest_known([Button::R1.cancel(cancels), Button::R2.cancel(cancels)])
            }
        });
        let earliest = get_earliest_attack(
            lead,
            Some(&step.cancels),
            step.right_hand_attack,
            step.left_hand_attack,
            mounted,
            catalyst,
        );
        let any_but_attack = if !mounted {
            vec![roll, step.block, move_, jump]
        } else {
            vec![]
        };
        let freed = if cut && matches!(cut_short, Some(ChainLimit::Seconds(_))) {
            roll
        } else if is_one_off_attack(attack) || cut {
            let own = if cut {
                vec![]
            } else {
                vec![earliest.as_ref().map(|earliest| earliest.time - lead)]
            };
            earliest_known(own.into_iter().chain(any_but_attack))
        } else {
            None
        };
        let moved = if cut {
            None
        } else if rolling_start.is_some() {
            roll
        } else if crouching_start.is_some() {
            jump
        } else if running {
            move_
        } else {
            None
        };
        let repeat = freed.or(moved).or(own).or(right_hand).or(step.end());
        let unless_mounted = |time: Option<f64>| time.filter(|_| !mounted).map(|t| lead + t);
        StepTimes {
            lead,
            hits: movesets
                .hit_times(step)
                .iter()
                .map(|&time| lead + time)
                .collect(),
            earliest,
            right_hand_attack: step.right_hand_attack.map(|t| lead + t),
            quick_l2: step.quick_l2.map(|t| lead + t),
            l2: step.l2.map(|t| lead + t),
            roll: unless_mounted(roll),
            block: unless_mounted(step.block),
            move_: unless_mounted(move_),
            jump: unless_mounted(jump),
            cycle: repeat
                .map(|repeat| lead + repeat - if running { RUNNING_ATTACK_START } else { 0.0 }),
            cut_short: cut.then_some(true),
            ..Default::default()
        }
    });
    Some(times.collect())
}

/// How many of a chain's steps it's limited to, and whether it's cut short (doesn't start again)
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ChainLength {
    pub length: usize,
    pub cut: bool,
}

/// TS `getChainLength`
fn get_chain_length(
    movesets: &MovesetsFile,
    attack: &str,
    timing: Option<&[StepTiming]>,
    step_count: usize,
    limit: Option<&ChainLimit>,
) -> ChainLength {
    let whole = ChainLength {
        length: step_count,
        cut: false,
    };
    let Some(limit) = limit else {
        return whole;
    };
    if !is_chain_attack(attack)
        || (matches!(limit, ChainLimit::Seconds(_)) && is_mounted_attack(attack))
    {
        return whole;
    }
    // (the whole chain's times, not as a catalyst's: the TS passes no catalyst flag here)
    limit_chain_length(step_count, Some(limit), || {
        get_step_times(movesets, attack, timing, step_count, None, false)
    })
}

/// How many of a chain's steps it's limited to, and whether it's cut short, from the whole chain's
/// step times (needed only for a time to dodge) (TS `limitChainLength`)
pub fn limit_chain_length(
    step_count: usize,
    limit: Option<&ChainLimit>,
    get_times: impl FnOnce() -> Option<Vec<StepTimes>>,
) -> ChainLength {
    let whole = ChainLength {
        length: step_count,
        cut: false,
    };
    let seconds = match limit {
        None => return whole,
        Some(&ChainLimit::Steps(steps)) => {
            // TS `Math.max(1, Math.floor(limit.steps))`
            let steps = js_max([1.0, steps.floor()]);
            return if steps > step_count as f64 {
                whole
            } else {
                ChainLength {
                    length: steps as usize,
                    cut: true,
                }
            };
        }
        Some(&ChainLimit::Seconds(seconds)) => seconds,
    };
    let Some(times) = get_times() else {
        return whole;
    };
    // Not even the first step, if a roll can't start after it in time
    if let Some(roll) = times.first().and_then(|first| first.roll) {
        if roll > seconds + 1e-9 {
            return ChainLength {
                length: 0,
                cut: true,
            };
        }
    }
    let mut elapsed = 0.0;
    let mut count = 0;
    #[allow(clippy::neg_cmp_op_on_partial_ord)]
    for step in &times {
        match step.roll {
            // (not `<=`: NaN counts as in time, as `>` is false in the TS)
            Some(roll) if !(elapsed + roll > seconds + 1e-9) => {}
            _ => break,
        }
        count += 1;
        let Some(cycle) = step.cycle else {
            break;
        };
        elapsed += cycle;
    }
    let length = count.max(1);
    ChainLength {
        length,
        cut: length < step_count,
    }
}

/// Flails' weapon hits do 12.5% more damage at their sweet spot (TS `flailSweetSpotRate`)
const FLAIL_SWEET_SPOT_RATE: f64 = 1.125;

/// Whether a step's hit is in its sweet spot (TS `inSweetSpot`)
fn in_sweet_spot(sweet_spot: Option<&SweetSpot>, hit: usize) -> bool {
    match sweet_spot {
        Some(SweetSpot::All(all)) => *all,
        Some(SweetSpot::ByHit(by_hit)) => by_hit.get(hit).copied().unwrap_or(false),
        None => false,
    }
}

/// Attacks that are always one handed (TS `oneHandedAttacks`)
fn is_one_handed_attack(attack: &str) -> bool {
    matches!(
        attack,
        "Powerstance L1"
            | "Powerstance Running L1"
            | "Powerstance Rolling L1"
            | "Powerstance Crouching L1"
            | "Powerstance Backstep L1"
            | "Powerstance Jumping L1"
    )
}

/// The weapon's base stance damage: its ammunition's if it fires any, or its affinity's (TS
/// `getStanceBase`)
pub fn get_stance_base(data: &GameData, weapon: &Weapon) -> f64 {
    let moveset = data.movesets.weapons.get(&*weapon.weapon_name);
    weapon
        .ammo_stance
        .or_else(|| {
            if weapon.affinity_id != 0 {
                moveset.and_then(|moveset| moveset.affinity_stance)
            } else {
                None
            }
        })
        .or_else(|| moveset.map(|moveset| moveset.stance))
        .unwrap_or(0.0)
}

/// What a stamina cost takes from the stamina bar, times the weapon's stamina rate, rounded down
/// (TS `chargedStamina`; pass 1 for the TS's default rate)
pub fn charged_stamina(cost: f64, rate: f64) -> f64 {
    (cost * rate + 1e-6).floor()
}

/// A powerstance attack with its left hand hits using the off hand weapon's own attack rows (TS
/// `withOffhandRows`)
pub fn with_offhand_rows(
    attack: AttackData,
    data: &GameData,
    main_weapon_name: &str,
    offhand_weapon_name: &str,
) -> AttackData {
    let rows = |name: &str| {
        data.movesets
            .weapons
            .get(name)
            .and_then(|moveset| data.movesets.left_hand_rows(moveset))
    };
    let (Some(main_rows), Some(offhand_rows)) = (rows(main_weapon_name), rows(offhand_weapon_name))
    else {
        return attack;
    };
    if main_weapon_name == offhand_weapon_name {
        return attack;
    }
    let rows_of = |hit: &AttackDataHit| match hit.judge {
        Some(judge) if hit.left_hand() => {
            Some((row_for(main_rows, judge), row_for(offhand_rows, judge)))
        }
        _ => None,
    };
    // Rounded, so 90 × 115 / 90 is 115
    let scale = |value: f64, rate: f64| js_round(value * rate * 1e6) / 1e6;
    let steps: Vec<Vec<AttackDataHit>> = attack
        .steps
        .iter()
        .map(|step| {
            step.iter()
                .map(|hit| {
                    let (Some(main), Some(offhand)) = rows_of(hit).unwrap_or((None, None)) else {
                        return hit.clone();
                    };
                    if main.motion_value == 0.0 || main.motion_value.is_nan() {
                        return hit.clone();
                    }
                    let rate = offhand.motion_value / main.motion_value;
                    let stance_rate =
                        if main.stance_motion_value != 0.0 && !main.stance_motion_value.is_nan() {
                            offhand.stance_motion_value / main.stance_motion_value
                        } else {
                            1.0
                        };
                    AttackDataHit {
                        motion_value: scale(hit.motion_value, rate),
                        // (a hole stays a hole, as JS map leaves it)
                        motion_values: hit.motion_values.as_ref().map(|values| {
                            values
                                .iter()
                                .map(|value| value.map(|value| scale(value, rate)))
                                .collect()
                        }),
                        stance_motion_value: scale(hit.stance_motion_value, stance_rate),
                        physical_type: physical_type_at(f64::from(offhand.physical_type))
                            .unwrap_or(hit.physical_type),
                        ..hit.clone()
                    }
                })
                .collect()
        })
        .collect();
    // Each left hand hit's stamina is the off hand weapon's for its row instead of the main weapon's
    let stamina_change: Vec<Vec<f64>> = attack
        .steps
        .iter()
        .map(|step| {
            step.iter()
                .map(|hit| match rows_of(hit) {
                    Some((Some(main), Some(offhand))) => offhand.stamina - main.stamina,
                    _ => 0.0,
                })
                .collect()
        })
        .collect();
    let round = |value: f64| js_round(value * 100.0) / 100.0;
    let step_change = |i: usize| {
        stamina_change[i]
            .iter()
            .fold(0.0, |sum, change| sum + change)
    };
    AttackData {
        steps,
        stamina: attack.stamina.as_ref().map(|stamina| {
            stamina
                .iter()
                .enumerate()
                .map(|(i, total)| total.map(|total| round(total + step_change(i))))
                .collect()
        }),
        left_stamina: attack.left_stamina.as_ref().map(|left_stamina| {
            left_stamina
                .iter()
                .enumerate()
                .map(|(i, left)| round(left + step_change(i)))
                .collect()
        }),
        hit_stamina: attack.hit_stamina.as_ref().map(|hit_stamina| {
            hit_stamina
                .iter()
                .enumerate()
                .map(|(i, costs)| {
                    costs.as_ref().map(|costs| {
                        costs
                            .iter()
                            .enumerate()
                            .map(|(j, cost)| {
                                round(cost + stamina_change[i].get(j).copied().unwrap_or(0.0))
                            })
                            .collect()
                    })
                })
                .collect()
        }),
        ..attack
    }
}

/// The row for a behavior judge ID (the file's rows are by ID as a JS object key, the TS looks
/// them up by the ID's text)
fn row_for(rows: &[LeftHandRow], judge: f64) -> Option<&LeftHandRow> {
    rows.iter().find(|row| f64::from(row.judge) == judge)
}

/// `allPhysicalTypes[index]` for a data file's index (None past the end, as `undefined`)
fn physical_type_at(index: f64) -> Option<PhysicalType> {
    (index >= 0.0 && index.fract() == 0.0)
        .then(|| ALL_PHYSICAL_TYPES.get(index as usize).copied())
        .flatten()
}

/// Weapons that are always two handed (TS `twoHandedWeaponTypes`)
fn is_two_handed_weapon_type(weapon_type: u8) -> bool {
    matches!(
        weapon_type,
        weapon_type::LIGHT_BOW | weapon_type::BOW | weapon_type::GREATBOW | weapon_type::BALLISTA
    )
}

/// False for weapons that can't be two handed, e.g. the Grafted Dragon, and for attacks that are
/// always one handed (TS `canTwoHand`)
pub fn can_two_hand(data: &GameData, weapon: &Weapon, attack: Option<&str>) -> bool {
    let one_handed = data
        .movesets
        .weapons
        .get(&*weapon.weapon_name)
        .is_some_and(|moveset| moveset.one_handed);
    !one_handed && !attack.is_some_and(is_one_handed_attack)
}

/// Which hands' attacks to read
#[derive(Clone, Copy)]
enum Hands {
    One,
    Two,
}

impl Hands {
    /// The hands' attack with this name, if they have it
    fn attack<'a>(
        self,
        movesets: &MovesetsFile,
        moveset: &'a PooledMoveset,
        attack: &str,
    ) -> Option<&'a Attack> {
        let attacks = match self {
            Hands::One => &moveset.one_handed_attacks,
            Hands::Two => &moveset.two_handed_attacks,
        };
        movesets.find_attack(attacks, attack)
    }

    fn has(self, movesets: &MovesetsFile, moveset: &PooledMoveset, attack: &str) -> bool {
        self.attack(movesets, moveset, attack).is_some()
    }
}

/// The weapon's data for an attack, or None if it doesn't have that attack (or, with a time to
/// dodge, it can't roll in time after its first step) (TS `getAttackData`, without its cache)
///
/// `chain_weight`: how much each step of a chain counts relative to the one before it.
/// `sum_chains`: add up a chain's steps rather than taking their weighted average.
pub fn get_attack_data(
    data: &GameData,
    weapon: &Weapon,
    attack: &str,
    two_handing: bool,
    chain_weight: f64,
    sum_chains: bool,
    limit: Option<&ChainLimit>,
) -> Option<AttackData> {
    let moveset = data.movesets.weapons.get(&*weapon.weapon_name)?;
    // A catalyst's R1 casts its spell, so its melee strikes (its moveset's R1 chain) are its R2, and
    // its jumping R1 is a jumping cast. The same on horseback.
    let catalyst = weapon.weapon_type == weapon_type::GLINTSTONE_STAFF
        || weapon.weapon_type == weapon_type::SACRED_SEAL;
    let mut attack = attack;
    if catalyst {
        match attack {
            "R1" | "Jumping R1" | "Mounted R1/L1" => return None,
            "R2" => attack = "R1",
            "Mounted R2/L2" => attack = "Mounted R1/L1",
            _ => {}
        }
    }
    // Only ranged weapons shoot
    let standard_shot = attack == "Standard Shot";
    if standard_shot && !is_ranged_weapon_type(weapon.weapon_type) {
        return None;
    }
    // A light bow's, bow's, or crossbow's jumping shot is its shot with 96% of its motion value
    let jumping_shot = attack == "Jumping R1"
        && matches!(
            weapon.weapon_type,
            weapon_type::LIGHT_BOW | weapon_type::BOW | weapon_type::CROSSBOW
        );
    // A light bow's jump shot and then its landing shot
    let jump_landing_shot =
        attack == "Jump Shot + Landing Shot" && is_jump_landing_shot_weapon(&weapon.weapon_name);
    if attack == "Jump Shot + Landing Shot" && !jump_landing_shot {
        return None;
    }
    if standard_shot || jumping_shot || jump_landing_shot {
        return Some(get_shot_data(
            data,
            weapon,
            moveset,
            attack,
            two_handing,
            jumping_shot,
            jump_landing_shot,
        ));
    }
    let two_handed = (two_handing && can_two_hand(data, weapon, Some(attack)))
        || is_two_handed_weapon_type(weapon.weapon_type);
    let (preferred, fallback) = if two_handed {
        (Hands::Two, Hands::One)
    } else {
        (Hands::One, Hands::Two)
    };
    // A crouching attack left out of the hands' data (it hits differently from the rolling attack)
    // isn't the other hands'
    if let Some(rolling) = crouching_rolling_attack(attack) {
        if preferred.has(&data.movesets, moveset, rolling)
            && !preferred.has(&data.movesets, moveset, attack)
        {
            return None;
        }
    }
    let hands = if preferred.has(&data.movesets, moveset, attack) {
        preferred
    } else {
        fallback
    };
    let found = hands.attack(&data.movesets, moveset, attack)?;
    let all_steps = data.movesets.steps(found.hits)?;
    let timing = found.timing.and_then(|list| data.movesets.timing(list));
    // A chain cut short doesn't go on to its next step or start again
    let chain = get_chain_length(&data.movesets, attack, timing, all_steps.len(), limit);
    if chain.length == 0 {
        return None;
    }
    let steps = &all_steps[..chain.length];
    let step_times = get_step_times(
        &data.movesets,
        attack,
        timing,
        steps.len(),
        if chain.cut { limit } else { None },
        catalyst,
    );
    let cycle_times = step_times.as_ref().and_then(|times| {
        times
            .iter()
            .map(|step| step.cycle)
            .collect::<Option<Vec<f64>>>()
    });
    let chain_attack = is_chain_attack(attack);
    let raw_weights: Vec<f64> = (0..steps.len())
        .map(|i| {
            if chain_attack {
                chain_weight.powf(i as f64)
            } else {
                1.0
            }
        })
        .collect();
    let total_weight = raw_weights.iter().fold(0.0, |sum, weight| sum + weight);
    let timing_step = |i: usize| timing.and_then(|timing| timing.get(i));
    let any_timing = |has: &dyn Fn(&StepTiming) -> bool| timing.is_some_and(|t| t.iter().any(has));
    let mut attack_data = AttackData::new(
        steps
            .iter()
            .enumerate()
            .map(|(step_index, step)| {
                step.iter()
                    .enumerate()
                    .map(|(hit_index, hit)| {
                        let sweet_spot = timing_step(step_index).and_then(StepTiming::sweet_spot);
                        moveset_hit(&data.movesets, hit, in_sweet_spot(sweet_spot, hit_index))
                    })
                    .collect()
            })
            .collect(),
        if sum_chains && chain_attack {
            steps.iter().map(|_| 1.0).collect()
        } else {
            raw_weights
                .iter()
                .map(|weight| weight / total_weight)
                .collect()
        },
        get_stance_base(data, weapon),
    );
    attack_data.chain = chain_attack.then_some(true);
    if any_timing(&|step| step.stamina.is_some()) {
        attack_data.stamina = Some(
            (0..steps.len())
                .map(|i| timing_step(i).and_then(|step| step.stamina))
                .collect(),
        );
    }
    if any_timing(&|step| step.left_stamina.is_some()) {
        attack_data.left_stamina = Some(
            (0..steps.len())
                .map(|i| {
                    timing_step(i)
                        .and_then(|step| step.left_stamina)
                        .unwrap_or(0.0)
                })
                .collect(),
        );
    }
    if any_timing(&|step| data.movesets.has_hit_stamina(step)) {
        attack_data.hit_stamina = Some(
            (0..steps.len())
                .map(|i| timing_step(i).and_then(|step| data.movesets.hit_stamina(step)))
                .collect(),
        );
    }
    attack_data.step_times = step_times;
    attack_data.cycle_times = cycle_times;
    attack_data.critical = is_critical_attack(attack).then(|| attack.to_string());
    Some(with_move_stamina(attack, attack_data))
}

/// A moveset hit as an attack's hit (TS buildAttackData's step map)
fn moveset_hit(movesets: &MovesetsFile, hit: &MovesetHit, sweet_spot: bool) -> AttackDataHit {
    let own_attack = hit.own_attack.as_deref();
    let kind = movesets
        .hit_kind(hit)
        .filter(|kind| !kind.is_empty())
        .map(str::to_string);
    let (motion_value, motion_values) = match &hit.motion_value {
        MotionValue::One(value) => (*value, None),
        MotionValue::ByType(values) => (
            js_max(values.iter().copied()),
            Some(values.iter().map(|&value| Some(value)).collect()),
        ),
    };
    AttackDataHit {
        motion_value,
        motion_values,
        flat_attack: own_attack
            .and_then(|own| own.flat.as_ref())
            .map(|flat| flat.iter().map(|&value| Some(value)).collect()),
        no_two_hand_bonus: hit.no_two_hand_bonus.then_some(true),
        attack_element_correct: own_attack.and_then(|own| own.correct.clone()),
        categories: (!hit.categories.is_empty())
            .then(|| hit.categories.iter().copied().map(f64::from).collect()),
        buff_motion_value: hit.buff_motion_value,
        left_hand: hit.left_hand().then_some(true),
        judge: hit.judge.map(f64::from),
        // A flail's weapon hits are counted at its sweet spot, where their windows open in one
        damage_rates: (sweet_spot && kind.is_none()).then(|| {
            ALL_DAMAGE_TYPES
                .iter()
                .map(|_| Some(FLAIL_SWEET_SPOT_RATE))
                .collect()
        }),
        kind,
        status_motion_value: hit.status_motion_value,
        stance_motion_value: hit.stance_motion_value,
        ..AttackDataHit::blank(
            physical_type_at(f64::from(hit.physical_type)).unwrap_or(PhysicalType::Standard),
        )
    }
}

/// A ranged weapon's shot, jumping shot, or jump shot and landing shot (TS buildAttackData's
/// ranged branch)
fn get_shot_data(
    data: &GameData,
    weapon: &Weapon,
    moveset: &PooledMoveset,
    attack: &str,
    two_handing: bool,
    jumping_shot: bool,
    jump_landing_shot: bool,
) -> AttackData {
    // One hit, or one for each bolt of a spread shot
    let (count, motion_value, status_motion_value, stance_motion_value) = match &weapon.ammo_shots {
        Some(shots) => (
            shots.count,
            shots.motion_value,
            shots.status_motion_value,
            shots.stance_motion_value,
        ),
        None => (1.0, 100.0, 100.0, 100.0),
    };
    let count = count as usize;
    let paired = weapon.paired == Some(true);
    let hit = AttackDataHit {
        motion_value: if jumping_shot {
            (motion_value * 96.0) / 100.0
        } else {
            motion_value
        },
        status_motion_value,
        stance_motion_value,
        // Most of a paired weapon's two handed attacks don't get two handing's Strength bonus
        no_two_hand_bonus: paired.then_some(true),
        ..AttackDataHit::blank(
            weapon
                .ammo_physical_type
                .or_else(|| physical_type_at(f64::from(moveset.physical_type)))
                .unwrap_or(PhysicalType::Standard),
        )
    };
    // Attack subcategories for buffs: ammunition (105) and two handed attacks (120)
    let mut categories = Vec::new();
    if weapon.ammo_stance.is_some() {
        categories.push(105.0);
    }
    if two_handing && !paired {
        categories.push(120.0);
    }
    let shot_times = if jumping_shot {
        get_jump_shot_times(weapon, count)
    } else if jump_landing_shot {
        Some(get_jump_landing_shot_times())
    } else {
        get_bow_shot_times(weapon, count)
    };
    let shots = |shot_hit: &AttackDataHit| -> Vec<AttackDataHit> {
        (0..count)
            .map(|_| AttackDataHit {
                categories: (!categories.is_empty()).then(|| categories.clone()),
                ..shot_hit.clone()
            })
            .collect()
    };
    // Each shot costs its ammunition's stamina, times the weapon's rate, rounded down (two for the
    // jump shot and its landing shot), or a several-bolt shot's own cost
    let ammo_stamina = weapon
        .ammo_shots
        .as_ref()
        .and_then(|shots| shots.stamina)
        .or(weapon.ammo_stamina);
    let shot_stamina =
        ammo_stamina.map(|stamina| charged_stamina(stamina, moveset.stamina_rate.unwrap_or(1.0)));
    let step: Vec<AttackDataHit> = if jump_landing_shot {
        let jump_hit = AttackDataHit {
            motion_value: (motion_value * 96.0) / 100.0,
            ..hit.clone()
        };
        [shots(&jump_hit), shots(&hit)].concat()
    } else {
        shots(&hit)
    };
    let mut shot_data = AttackData::new(vec![step], vec![1.0], get_stance_base(data, weapon));
    shot_data.stamina = shot_stamina.map(|stamina| {
        vec![Some(if jump_landing_shot {
            stamina * 2.0
        } else {
            stamina
        })]
    });
    if let Some(times) = shot_times {
        shot_data.cycle_times = times.cycle.map(|cycle| vec![cycle]);
        shot_data.step_times = Some(vec![times]);
    }
    with_move_stamina(attack, shot_data)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The notes' times are the TS's `+(stepStartDelay + start).toFixed(2)`
    #[test]
    fn attack_timing_notes() {
        let time = |seconds: f64| format!("{}s", format!("{seconds:.2}").parse::<f64>().unwrap());
        let movement = |movement: &str, start: f64| {
            format!(
                "Timed from the {movement} press, not the attack press: the {movement} takes {} until the attack can be pressed",
                time(STEP_START_DELAY + start)
            )
        };
        assert_eq!(ROLL_NOTE, movement("roll", 40.0 / 60.0));
        assert_eq!(BACKSTEP_NOTE, movement("backstep", 18.0 / 60.0));
        assert_eq!(CROUCHING_NOTE, movement("crouch", CROUCHING_ATTACK_START));
        assert!(RUNNING_NOTE.contains(&format!("takes {} until", time(RUNNING_ATTACK_START))));
        assert_eq!(attack_timing_note("Jumping R2"), Some(JUMPING_NOTE));
        assert_eq!(attack_timing_note("R1"), None);
        assert_eq!(ALL_ATTACKS.len(), 26);
    }
}
