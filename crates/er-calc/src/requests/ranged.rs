//! ← src/app/useMovesets.ts: bows', crossbows' and ballistae's shot timing (measured in game, not
//! read from the animations). See the TS for the measurements behind each number.

use super::movesets::{JUMP_ATTACK_START, STEP_START_DELAY};
use crate::optimizer::build::attack::{EarliestAttack, StepTimes};
use crate::weapon::Weapon;

/// A bow shot's timing from the press: when its arrow fires, the next shot, and a roll or block (TS
/// `BowShot`)
#[derive(Clone, Copy)]
struct BowShot {
    release: f64,
    /// For several bolts fired one after another (the Pulley Crossbow's), the time between them
    spacing: Option<f64>,
    cycle: f64,
    roll: f64,
    block: f64,
    /// Its hits' times depend on the distance (shown with ~)
    approximate: bool,
}

const LONGBOW_SHOT: BowShot = BowShot {
    release: 63.0 / 60.0,
    spacing: None,
    cycle: 99.0 / 60.0,
    roll: (63.0 + 48.0) / 60.0,
    block: (63.0 + 48.0) / 60.0,
    approximate: false,
};
const SHORTBOW_SHOT: BowShot = BowShot {
    release: 48.0 / 60.0,
    spacing: None,
    cycle: 73.0 / 60.0,
    roll: (48.0 + 42.0) / 60.0,
    block: (48.0 + 46.0) / 60.0,
    approximate: false,
};
const GREATBOW_SHOT: BowShot = BowShot {
    release: 125.0 / 60.0,
    spacing: None,
    cycle: 220.0 / 60.0,
    roll: (125.0 + 78.0) / 60.0,
    block: (125.0 + 88.0) / 60.0,
    approximate: false,
};

/// A loaded crossbow's shot (TS `loadedCrossbowShot`)
fn loaded_crossbow_shot(cycle: f64, spacing: Option<f64>) -> BowShot {
    BowShot {
        release: 29.0 / 60.0 - STEP_START_DELAY,
        // (`...(spacing && { spacing })`)
        spacing: spacing.filter(|&spacing| spacing != 0.0 && !spacing.is_nan()),
        cycle,
        roll: (24.0 + 40.0) / 60.0,
        block: (24.0 + 40.0) / 60.0,
        approximate: true,
    }
}

const BALLISTA_SHOT: BowShot = BowShot {
    release: 83.0 / 60.0,
    spacing: None,
    cycle: 263.5 / 60.0,
    roll: (83.0 + 190.0) / 60.0,
    block: (83.0 + 190.0) / 60.0,
    approximate: false,
};
const HAND_BALLISTA_SHOT: BowShot = BowShot {
    release: 80.0 / 60.0,
    ..BALLISTA_SHOT
};
const RABBATHS_CANNON_SHOT: BowShot = BowShot {
    release: 86.0 / 60.0,
    spacing: None,
    cycle: 267.0 / 60.0,
    roll: (86.0 + 190.0) / 60.0,
    block: (86.0 + 190.0) / 60.0,
    approximate: false,
};

/// Light bows (TS `shortbowWeapons`)
const SHORTBOW_WEAPONS: &[&str] = &[
    "Shortbow",
    "Misbegotten Shortbow",
    "Red Branch Shortbow",
    "Composite Bow",
    "Bone Bow",
    "Harp Bow",
];

/// The weapon's shot (TS `bowShots`)
fn bow_shot(weapon_name: &str) -> Option<BowShot> {
    if SHORTBOW_WEAPONS.contains(&weapon_name) {
        return Some(SHORTBOW_SHOT);
    }
    Some(match weapon_name {
        "Longbow" | "Horn Bow" | "Erdtree Bow" | "Serpent Bow" | "Pulley Bow"
        | "Albinauric Bow" | "Black Bow" | "Ansbach's Longbow" => LONGBOW_SHOT,
        "Lion Greatbow" | "Golem Greatbow" | "Erdtree Greatbow" | "Greatbow"
        | "Igon's Greatbow" => GREATBOW_SHOT,
        "Soldier's Crossbow"
        | "Light Crossbow"
        | "Heavy Crossbow"
        | "Arbalest"
        | "Crepus's Black-Key Crossbow"
        | "Full Moon Crossbow" => loaded_crossbow_shot(110.5 / 60.0, None),
        "Pulley Crossbow" => loaded_crossbow_shot(118.5 / 60.0, Some(10.0 / 60.0)),
        "Spread Crossbow" => loaded_crossbow_shot(137.5 / 60.0, None),
        "Repeating Crossbow" => loaded_crossbow_shot(111.0 / 60.0, None),
        "Hand Ballista" => HAND_BALLISTA_SHOT,
        "Jar Cannon" => BALLISTA_SHOT,
        "Rabbath's Cannon" => RABBATHS_CANNON_SHOT,
        _ => return None,
    })
}

/// A shot's step times, with `count` bolts for a several-bolt shot (TS `getBowShotTimes`)
pub fn get_bow_shot_times(weapon: &Weapon, count: usize) -> Option<StepTimes> {
    let shot = bow_shot(&weapon.weapon_name)?;
    let lead = STEP_START_DELAY;
    let hits: Vec<f64> = match shot.spacing {
        Some(spacing) => (0..count)
            .map(|i| lead + shot.release + i as f64 * spacing)
            .collect(),
        None => vec![lead + shot.release],
    };
    Some(StepTimes {
        lead,
        hit_times: shot
            .approximate
            .then(|| hits.iter().map(|&time| Some(time)).collect()),
        approximate: shot
            .approximate
            .then(|| hits.iter().map(|_| true).collect()),
        hits,
        earliest: Some(EarliestAttack {
            attack: "R1/R2".into(),
            time: shot.cycle,
        }),
        right_hand_attack: Some(shot.cycle),
        roll: Some(shot.roll),
        block: Some(shot.block),
        cycle: Some(shot.cycle),
        ..Default::default()
    })
}

/// A light bow's jump shot and landing shot pair (TS `jumpLandingShotPair`)
const JUMP_LANDING_SHOT_PAIR: f64 = 116.0 / 60.0;
const JUMP_SHOT_HIT: f64 = 33.0 / 60.0;
const LANDING_SHOT_DELAY: f64 = 56.5 / 60.0;

/// Bows with light bows' moveset, which can do a jump shot and landing shot (TS
/// `jumpLandingShotWeapons`)
pub fn is_jump_landing_shot_weapon(weapon_name: &str) -> bool {
    SHORTBOW_WEAPONS.contains(&weapon_name)
        || weapon_name == "Black Bow"
        || weapon_name == "Ansbach's Longbow"
}

/// TS `getJumpLandingShotTimes`
pub fn get_jump_landing_shot_times() -> StepTimes {
    StepTimes {
        lead: STEP_START_DELAY,
        hits: vec![JUMP_SHOT_HIT, JUMP_SHOT_HIT + LANDING_SHOT_DELAY],
        earliest: Some(EarliestAttack {
            attack: "R1/R2".into(),
            time: JUMP_LANDING_SHOT_PAIR,
        }),
        right_hand_attack: Some(JUMP_LANDING_SHOT_PAIR),
        cycle: Some(JUMP_LANDING_SHOT_PAIR),
        ..Default::default()
    }
}

/// After landing, when an attack, a roll and a block can start
#[derive(Clone, Copy)]
struct JumpShotLanding {
    right_hand_attack: f64,
    roll: f64,
    block: f64,
}

/// A jumping shot's timing from the jump press (TS `JumpShot`)
#[derive(Clone, Copy)]
struct JumpShot {
    hit: f64,
    spacing: Option<f64>,
    land: f64,
    landing: JumpShotLanding,
    cycle: f64,
}

const LIGHT_BOW_JUMP_SHOT: JumpShot = JumpShot {
    hit: 37.0 / 60.0,
    spacing: None,
    land: 50.0 / 60.0,
    landing: JumpShotLanding {
        right_hand_attack: 10.0 / 60.0,
        roll: 20.0 / 60.0,
        block: 20.0 / 60.0,
    },
    cycle: 71.0 / 60.0,
};
const BOW_JUMP_SHOT: JumpShot = JumpShot {
    hit: 48.0 / 60.0,
    spacing: None,
    land: 53.0 / 60.0,
    landing: JumpShotLanding {
        right_hand_attack: 38.0 / 60.0,
        roll: 46.0 / 60.0,
        block: 46.0 / 60.0,
    },
    cycle: 100.0 / 60.0,
};
const CROSSBOW_LANDING: JumpShotLanding = JumpShotLanding {
    right_hand_attack: 26.0 / 60.0,
    roll: 34.0 / 60.0,
    block: 34.0 / 60.0,
};
const CROSSBOW_JUMP_SHOT: JumpShot = JumpShot {
    hit: 53.0 / 60.0,
    spacing: None,
    land: 52.0 / 60.0,
    landing: CROSSBOW_LANDING,
    cycle: 123.0 / 60.0,
};

/// The weapon's jumping shot (TS `jumpShots`)
fn jump_shot(weapon_name: &str) -> Option<JumpShot> {
    if SHORTBOW_WEAPONS.contains(&weapon_name) {
        return Some(LIGHT_BOW_JUMP_SHOT);
    }
    Some(match weapon_name {
        "Black Bow" | "Ansbach's Longbow" => JumpShot {
            hit: 34.5 / 60.0,
            land: 52.0 / 60.0,
            cycle: 74.0 / 60.0,
            ..LIGHT_BOW_JUMP_SHOT
        },
        "Longbow" | "Horn Bow" | "Erdtree Bow" | "Serpent Bow" | "Pulley Bow"
        | "Albinauric Bow" => BOW_JUMP_SHOT,
        "Soldier's Crossbow"
        | "Light Crossbow"
        | "Heavy Crossbow"
        | "Arbalest"
        | "Crepus's Black-Key Crossbow"
        | "Full Moon Crossbow"
        | "Repeating Crossbow" => CROSSBOW_JUMP_SHOT,
        "Pulley Crossbow" => JumpShot {
            hit: 49.5 / 60.0,
            spacing: Some(10.0 / 60.0),
            land: 63.0 / 60.0,
            landing: CROSSBOW_LANDING,
            cycle: 155.0 / 60.0,
        },
        "Spread Crossbow" => JumpShot {
            hit: 49.0 / 60.0,
            cycle: 150.0 / 60.0,
            ..CROSSBOW_JUMP_SHOT
        },
        _ => return None,
    })
}

/// A jumping shot's step times, with `count` bolts for a several-bolt shot (TS `getJumpShotTimes`)
pub fn get_jump_shot_times(weapon: &Weapon, count: usize) -> Option<StepTimes> {
    let shot = jump_shot(&weapon.weapon_name)?;
    let right_hand_attack = shot.land + shot.landing.right_hand_attack;
    let hit_count = if shot.spacing.is_some() { count } else { 1 };
    Some(StepTimes {
        lead: JUMP_ATTACK_START + STEP_START_DELAY,
        hits: (0..hit_count)
            .map(|i| shot.hit + i as f64 * shot.spacing.unwrap_or(0.0))
            .collect(),
        earliest: Some(EarliestAttack {
            attack: "R1/R2".into(),
            time: right_hand_attack,
        }),
        right_hand_attack: Some(right_hand_attack),
        roll: Some(shot.land + shot.landing.roll),
        block: Some(shot.land + shot.landing.block),
        cycle: Some(shot.cycle),
        ..Default::default()
    })
}
