//! What the archive refuses to store or load, and the extremes it stores exactly. Each check's
//! line (label and refusal message) must stay as recorded below; moved from the rkyv spike's
//! printed checks. The game data comes from public/game-data.rkyv.

mod common;

use std::cell::RefCell;

use er_calc::requests::GameData;

thread_local! {
    static LINES: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

/// Records one check's result line (without the spike's indent)
macro_rules! say {
    ($($t:tt)*) => {
        LINES.with_borrow_mut(|lines| lines.push(format!($($t)*).trim_start().to_string()))
    };
}

fn weapon_checks(data: &GameData) {
    let mut derived = (*data.weapons[0]).clone();
    derived.ammo_stance = Some(1.0);
    say!(
        "weapon with ammo_stance set: {}",
        if rkyv::to_bytes::<rkyv::rancor::Error>(&derived).is_err() {
            "refused"
        } else {
            "STORED"
        }
    );
    let mut blight = (*data.weapons[0]).clone();
    let mut levels = vec![er_calc::attack_power::ByType::default()];
    levels[0].0[11] = Some(100.0);
    blight.status_attack = Some(std::sync::Arc::new(levels));
    say!(
        "status level with death blight (type 11) set: {}",
        match rkyv::to_bytes::<rkyv::rancor::BoxedError>(&blight) {
            Err(e) => format!("refused ({e})"),
            Ok(_) => "STORED".into(),
        }
    );
}

#[test]
fn archive_refuses_what_it_cant_store_and_stores_extremes_exactly() {
    let data = common::game_data();
    weapon_checks(data);
    adapter_checks();
    moveset_checks(data);
    ash_checks(data);
    enemy_checks(data);
    let lines = LINES.with_borrow(|lines| lines.clone());
    let expected: Vec<&str> = EXPECTED.trim().lines().collect();
    for (line, want) in lines.iter().zip(&expected) {
        assert_eq!(line, want);
    }
    assert_eq!(lines.len(), expected.len(), "{lines:#?}");
}

const EXPECTED: &str = r#"
weapon with ammo_stance set: refused
status level with death blight (type 11) set: refused (100 can't be stored exactly as buildup of a status type (POISON to MADNESS))
start 0.0005: refused (Some(0.0005) can't be stored exactly as thousandths)
stamina 2.5: refused (Some(2.5) can't be stored exactly as u8)
stamina 300: refused (Some(300.0) can't be stored exactly as u8)
stamina -0: refused (Some(-0.0) can't be stored exactly as u8)
roll 1.233: stored, reads back Ok((None, None, None, Ground { roll: 1.233, move_: 1.0, jump: None }))
landing jump 70: refused (70.0 can't be stored exactly as thousandths)
landing: stored, reads back Ok((None, None, None, Landing(Landing { right_hand_attack: None, roll: 0.4, block: None, move_: 0.5, jump: 0.6 })))
sweet spot for 9 hits: refused (Some(ByHit([true, true, true, true, true, true, true, true, true])) can't be stored exactly as a sweet spot for up to 8 hits)
sweet spot [false, true, true]: stored, reads back Ok((None, None, Some(ByHit([false, true, true])), Ground { roll: 1.0, move_: 1.1, jump: None }))
archived step with a landing and roll/move: refused (archived step: a step has both a landing and roll/move/jump)
archived step with a landing and jump: refused (archived step: a step has both a landing and roll/move/jump)
archived step with neither: refused (archived step: a step has neither roll and move nor a landing)
archived step with roll, no move: refused (archived step: a step has only some of roll and move)
archived step with move, no roll: refused (archived step: a step has only some of roll and move)
motion value 146.055: refused (146.055 can't be stored exactly as hundredths)
motion value 4 types: refused (4 can't be stored exactly as one motion value for each damage type)
motion value by type 65536: refused (65536 can't be stored exactly as a whole number 0 to 65535)
motion value by type 2.5: refused (2.5 can't be stored exactly as a whole number 0 to 65535)
status motion value 255: refused (255.0 can't be stored exactly as u8)
stance motion value -0: refused (-0.0 can't be stored exactly as u16)
5 categories: refused ([100, 100, 100, 100, 100] can't be stored exactly as up to 4 numbers 1 to 255)
category 0: refused ([104, 0] can't be stored exactly as up to 4 numbers 1 to 255)
judge 65535: refused (Some(65535) can't be stored exactly as an id 0 to 65534)
buff motion value 90.5: refused (Some(90.5) can't be stored exactly as u8)
hit kind 255: refused (Some(255) can't be stored exactly as an id 0 to 254)
hit time 70 s: refused (70.0 can't be stored exactly as thousandths)
hit stamina 1.5: refused (Some(1.5) can't be stored exactly as u8)
left hand row stamina 2.5: refused (2.5 can't be stored exactly as u8)
left hand table 65535: refused (Some(65535) can't be stored exactly as an id 0 to 65534)
attack name past the names: refused at load (movesets.rkyv: Attack::name (attack_names): index 24 out of range (table length 24))
attack hit list past the lists: refused at load (movesets.rkyv: Attack::hits (hit_lists): index 1484 out of range (table length 1483))
attack timing list past the lists: refused at load (movesets.rkyv: Attack::timing (timing_lists): index 4356 out of range (table length 4355))
hit kind past the kinds: refused at load (movesets.rkyv: MovesetHit::kind (hit_kinds): index 3 out of range (table length 3))
left hand table past the tables: refused at load (movesets.rkyv: PooledMoveset::left_hand_rows (left_hand_tables): index 156 out of range (table length 156))
step hits past the hit times: refused at load (movesets.rkyv: StepTiming::hits (hit_times): range 8466..8467 out of range (table length 8466))
hit step offset past the hits: refused at load (movesets.rkyv: hit_steps: range 3396..3399 out of range (table length 3398))
hit list offsets out of order: refused at load (movesets.rkyv: hit_lists: offset 2 is 6, before the previous offset 8)
4 categories and motion value 676.2: stored, reads back [100, 129, 255, 1] One(676.2)
motion value by type 256 (a u16 each): stored, reads back ByType([256.0, 0.0, 0.0, 0.0, 0.0])
skill motion value by type 65536: refused (65536 can't be stored exactly as a whole number 0 to 65535)
skill motion value by type 4 types: refused (4 can't be stored exactly as one motion value for each damage type)
status motion value 300.5: refused (300.5 can't be stored exactly as u16)
flat stance 1.25: refused (Some(1.25) can't be stored exactly as tenths)
flat stance -0: refused (Some(-0.0) can't be stored exactly as tenths)
buff motion value 255: refused (Some(255.0) can't be stored exactly as u8)
hit kind 255: refused (Some(255) can't be stored exactly as an id 0 to 254)
flat 400.5: refused (400.5 can't be stored exactly as u16)
buff 255: refused (255.0 can't be stored exactly as u8)
part time -0: refused (-0.0 can't be stored exactly as signed thousandths)
part time -32.768 s: refused (-32.768 can't be stored exactly as signed thousandths)
part time 0.0005: refused (0.0005 can't be stored exactly as signed thousandths)
part hit time -0: refused (Some(-0.0) can't be stored exactly as signed thousandths)
part stamina 2.5: refused (2.5 can't be stored exactly as u8)
roll -0.1: refused (Some(-0.1) can't be stored exactly as thousandths)
stamina rate 1.00005: refused (Some(1.00005) can't be stored exactly as ten-thousandths)
critical rate 6.5535: refused (Some(6.5535) can't be stored exactly as ten-thousandths)
hit categories past the lists: refused at load (ashes.rkyv: AshHit::categories (categories): index 53 out of range (table length 53))
hit kind past the kinds: refused at load (ashes.rkyv: AshHit::kind (hit_kinds): index 78 out of range (table length 78))
follow-up hits past the hits: refused at load (ashes.rkyv: FollowUp::hits (hits): range 1404..1405 out of range (table length 1404))
main hits past the hits: refused at load (ashes.rkyv: SkillHits::main (hits): range 1404..1405 out of range (table length 1404))
part times past the times: refused at load (ashes.rkyv: SkillPartTiming::hits (part_times): range 1400..1401 out of range (table length 1400))
part stamina past the costs: refused at load (ashes.rkyv: SkillPartTiming::stamina (part_stamina): range 1127..1128 out of range (table length 1127))
part timing past the timings: refused at load (ashes.rkyv: TimedPart::timing (part_timings): index 611 out of range (table length 611))
part label past the labels: refused at load (ashes.rkyv: TimedPart::label (part_labels): index 52 out of range (table length 52))
5 categories with 1000 as list 255, motion values by type to 800, stance 6553.4, part time -32.767, hit time None: stored, reads back [112, 128, 111, 1000, 7] ByType([800.0, 0.0, 255.0, 0.0, 1.0]) Some(6553.4) -32.767 None
defense 107.95: refused (107.95 can't be stored exactly as tenths 0 to 6553.5)
defense -0: refused (-0 can't be stored exactly as tenths 0 to 6553.5)
defense -1: refused (-1 can't be stored exactly as tenths 0 to 6553.5)
negation 20.05: refused (20.05 can't be stored exactly as signed tenths)
negation -0: refused (-0 can't be stored exactly as signed tenths)
NG+ hp 4791.1625: refused (4791.1625 can't be stored exactly as thousandths)
NG+ hp -0: refused (-0 can't be stored exactly as thousandths)
Radahn HP rate 1.0512825: refused (1.0512825 can't be stored exactly as millionths)
Radahn HP rate -0: refused (-0 can't be stored exactly as millionths)
stance damage rate 0.205: refused (Some(0.205) can't be stored exactly as hundredths)
hp burn damage rate -0: refused (Some(-0.0) can't be stored exactly as hundredths)
stance 65535: refused (Some(65535) can't be stored exactly as a number 0 to 65534)
critical effects 255: refused (Some(255) can't be stored exactly as an id 0 to 254)
name past the names: refused at load (enemies.rkyv: Enemy::name (names): index 774 out of range (table length 774))
defense past the sets: refused at load (enemies.rkyv: Enemy::defense (defenses): index 365 out of range (table length 365))
NG+ defense past the sets: refused at load (enemies.rkyv: EnemyNgPlus::defense (defenses): index 365 out of range (table length 365))
area NG+ defense past the sets: refused at load (enemies.rkyv: EnemyArea::ng_plus_defense (defenses): index 365 out of range (table length 365))
negation past the sets: refused at load (enemies.rkyv: Enemy::negation (negations): index 312 out of range (table length 312))
NPC param IDs past the IDs: refused at load (enemies.rkyv: Enemy::npc_param_ids (npc_param_ids): range 3359..3360 out of range (table length 3359))
ripostes past the lists: refused at load (enemies.rkyv: Enemy::ripostes (ripostes): index 6 out of range (table length 6))
critical effects past the maps: refused at load (enemies.rkyv: RareEnemy::critical_effects (critical_effects): index 9 out of range (table length 9))
stance note past the notes: refused at load (enemies.rkyv: RareEnemy::stance_note (stance_notes): index 5 out of range (table length 5))
riposte notes past the maps: refused at load (enemies.rkyv: RareEnemy::riposte_notes (riposte_notes): index 1 out of range (table length 1))
extremes (defense 6553.5, negation -3276.7, NG+ hp 221908.468, rates 655.34, stance 65534): stored, reads back the same: true
"#;

fn adapter_checks() {
    use er_calc::archive::{StoredRareStepTiming, StoredStepTiming};
    use er_calc::requests::data::*;
    let rare = |r: RareStepTiming| Some(Box::new(r));
    let step = StepTiming {
        rare: None,
        hits: ItemRange::default(),
        right_hand_attack: None,
        left_hand_attack: None,
        quick_l2: None,
        l2: None,
        block: None,
        recovery: Recovery::Ground {
            roll: 1.0,
            move_: 1.1,
            jump: None,
        },
        cancels: Cancels::default(),
        stamina: None,
        left_stamina: None,
    };
    let landing = Landing {
        right_hand_attack: None,
        roll: 0.4,
        block: None,
        move_: 0.5,
        jump: 0.6,
    };
    for (label, t) in [
        (
            "start 0.0005",
            StepTiming {
                rare: rare(RareStepTiming {
                    start: Some(0.0005),
                    ..Default::default()
                }),
                ..step.clone()
            },
        ),
        (
            "stamina 2.5",
            StepTiming {
                stamina: Some(2.5),
                ..step.clone()
            },
        ),
        (
            "stamina 300",
            StepTiming {
                stamina: Some(300.0),
                ..step.clone()
            },
        ),
        (
            "stamina -0",
            StepTiming {
                stamina: Some(-0.0),
                ..step.clone()
            },
        ),
        (
            "roll 1.233",
            StepTiming {
                recovery: Recovery::Ground {
                    roll: 1.233,
                    move_: 1.0,
                    jump: None,
                },
                ..step.clone()
            },
        ),
        (
            "landing jump 70",
            StepTiming {
                recovery: Recovery::Landing(Box::new(Landing {
                    jump: 70.0,
                    ..landing.clone()
                })),
                ..step.clone()
            },
        ),
        (
            "landing",
            StepTiming {
                recovery: Recovery::Landing(Box::new(landing.clone())),
                ..step.clone()
            },
        ),
        (
            "sweet spot for 9 hits",
            StepTiming {
                rare: rare(RareStepTiming {
                    sweet_spot: Some(SweetSpot::ByHit(vec![true; 9])),
                    ..Default::default()
                }),
                ..step.clone()
            },
        ),
        (
            "sweet spot [false, true, true]",
            StepTiming {
                rare: rare(RareStepTiming {
                    sweet_spot: Some(SweetSpot::ByHit(vec![false, true, true])),
                    ..Default::default()
                }),
                ..step.clone()
            },
        ),
    ] {
        match rkyv::to_bytes::<rkyv::rancor::BoxedError>(&StoredStepTiming::from(&t)) {
            Ok(b) => say!(
                "  {label}: stored, reads back {:?}",
                read_step(&b).map(|t| (t.start(), t.stamina, t.sweet_spot().cloned(), t.recovery))
            ),
            Err(e) => say!("  {label}: refused ({e})"),
        }
    }
    // Archived steps that aren't a StepTiming: refused when read
    let ground = StoredStepTiming::from(&step);
    let landed = |stored: StoredStepTiming| StoredStepTiming {
        rare: Some(Box::new(StoredRareStepTiming {
            rare: RareStepTiming::default(),
            landing: Some(landing.clone()),
        })),
        ..stored
    };
    for (label, stored) in [
        (
            "archived step with a landing and roll/move",
            landed(StoredStepTiming::from(&step)),
        ),
        (
            "archived step with a landing and jump",
            landed(StoredStepTiming {
                roll: None,
                move_: None,
                jump: Some(1.0),
                ..StoredStepTiming::from(&step)
            }),
        ),
        (
            "archived step with neither",
            StoredStepTiming {
                roll: None,
                move_: None,
                ..StoredStepTiming::from(&step)
            },
        ),
        (
            "archived step with roll, no move",
            StoredStepTiming {
                move_: None,
                ..StoredStepTiming::from(&step)
            },
        ),
        (
            "archived step with move, no roll",
            StoredStepTiming { roll: None, ..ground },
        ),
    ] {
        let bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&stored).unwrap();
        match read_step(&bytes) {
            Ok(t) => say!("  {label}: READ as {:?}", t.recovery),
            Err(e) => say!("  {label}: refused ({e})"),
        }
    }
}

fn read_step(bytes: &[u8]) -> Result<er_calc::requests::data::StepTiming, rkyv::rancor::BoxedError> {
    use er_calc::archive::{ArchivedStoredStepTiming, StepTimingAsStored};
    let archived = rkyv::access::<ArchivedStoredStepTiming, rkyv::rancor::BoxedError>(bytes)?;
    rkyv::deserialize::<_, rkyv::rancor::BoxedError>(rkyv::with::With::<_, StepTimingAsStored>::cast(archived))
}

fn moveset_checks(data: &GameData) {
    use er_calc::requests::data::*;
    let refused = |label: &str, file: MovesetsFile| match rkyv::to_bytes::<rkyv::rancor::BoxedError>(&file) {
        Err(e) => say!("  {label}: refused ({e})"),
        Ok(_) => say!("  {label}: STORED"),
    };
    let with_hit = |change: &dyn Fn(&mut MovesetHit)| {
        let mut file = data.movesets.clone();
        change(&mut file.hits[0]);
        file
    };
    refused(
        "motion value 146.055",
        with_hit(&|h| h.motion_value = MotionValue::One(146.055)),
    );
    refused(
        "motion value 4 types",
        with_hit(&|h| h.motion_value = MotionValue::ByType(vec![0.0, 150.0, 0.0, 0.0])),
    );
    refused(
        "motion value by type 65536",
        with_hit(&|h| h.motion_value = MotionValue::ByType(vec![65536.0, 0.0, 0.0, 0.0, 0.0])),
    );
    refused(
        "motion value by type 2.5",
        with_hit(&|h| h.motion_value = MotionValue::ByType(vec![2.5, 0.0, 0.0, 0.0, 0.0])),
    );
    refused("status motion value 255", with_hit(&|h| h.status_motion_value = 255.0));
    refused("stance motion value -0", with_hit(&|h| h.stance_motion_value = -0.0));
    refused("5 categories", with_hit(&|h| h.categories = vec![100; 5]));
    refused("category 0", with_hit(&|h| h.categories = vec![104, 0]));
    refused("judge 65535", with_hit(&|h| h.judge = Some(0xFFFF)));
    refused(
        "buff motion value 90.5",
        with_hit(&|h| h.buff_motion_value = Some(90.5)),
    );
    refused("hit kind 255", with_hit(&|h| h.kind = Some(255)));
    let mut file = data.movesets.clone();
    file.hit_times[0] = 70.0;
    refused("hit time 70 s", file);
    let mut file = data.movesets.clone();
    file.hit_stamina[0] = Some(1.5);
    refused("hit stamina 1.5", file);
    let mut file = data.movesets.clone();
    file.left_hand_tables[0][0].stamina = 2.5;
    refused("left hand row stamina 2.5", file);
    let mut file = data.movesets.clone();
    file.weapons[0].left_hand_rows = Some(0xFFFF);
    refused("left hand table 65535", file);
    // Indices out of their tables: stored, but refused at load
    let load_refused = |label: &str, change: &dyn Fn(&mut MovesetsFile)| {
        let mut file = data.movesets.clone();
        change(&mut file);
        match MovesetsFile::from_archive(&rkyv::to_bytes::<rkyv::rancor::Error>(&file).unwrap()) {
            Err(e) => say!("  {label}: refused at load ({e})"),
            Ok(_) => say!("  {label}: LOADED"),
        }
    };
    let (names, kinds, tables) = (
        data.movesets.attack_names.len(),
        data.movesets.hit_kinds.len(),
        data.movesets.left_hand_tables.len(),
    );
    fn attack(f: &mut MovesetsFile) -> &mut Attack {
        f.weapons
            .values_mut()
            .find_map(|m| m.one_handed_attacks.first_mut())
            .unwrap()
    }
    load_refused("attack name past the names", &|f| attack(f).name = names as u8);
    load_refused("attack hit list past the lists", &|f| {
        attack(f).hits = f.hit_lists.len() as u16
    });
    load_refused("attack timing list past the lists", &|f| {
        attack(f).timing = Some(f.timing_lists.len() as u16)
    });
    load_refused("hit kind past the kinds", &|f| f.hits[0].kind = Some(kinds as u8));
    load_refused("left hand table past the tables", &|f| {
        f.weapons[0].left_hand_rows = Some(tables as u16)
    });
    load_refused("step hits past the hit times", &|f| {
        f.steps[0].hits.start = f.hit_times.len() as u16
    });
    load_refused("hit step offset past the hits", &|f| {
        *f.hit_steps.last_mut().unwrap() += 1
    });
    load_refused("hit list offsets out of order", &|f| f.hit_lists.swap(1, 2));
    // Stored where it fits
    let file = with_hit(&|h| {
        h.categories = vec![100, 129, 255, 1];
        h.motion_value = MotionValue::One(676.2)
    });
    let back =
        rkyv::from_bytes::<MovesetsFile, rkyv::rancor::Error>(&rkyv::to_bytes::<rkyv::rancor::Error>(&file).unwrap())
            .unwrap();
    say!(
        "  4 categories and motion value 676.2: stored, reads back {:?} {:?}",
        back.hits[0].categories,
        back.hits[0].motion_value
    );
    let file = with_hit(&|h| h.motion_value = MotionValue::ByType(vec![256.0, 0.0, 0.0, 0.0, 0.0]));
    let back =
        rkyv::from_bytes::<MovesetsFile, rkyv::rancor::Error>(&rkyv::to_bytes::<rkyv::rancor::Error>(&file).unwrap())
            .unwrap();
    say!(
        "  motion value by type 256 (a u16 each): stored, reads back {:?}",
        back.hits[0].motion_value
    );
}

fn ash_checks(data: &GameData) {
    use er_calc::requests::data::*;
    let refused = |label: &str, file: Ashes| match rkyv::to_bytes::<rkyv::rancor::BoxedError>(&file) {
        Err(e) => say!("  {label}: refused ({e})"),
        Ok(_) => say!("  {label}: STORED"),
    };
    let with_hit = |change: &dyn Fn(&mut AshHit)| {
        let mut file = data.ashes.clone();
        change(&mut file.hits[0]);
        file
    };
    let with_rare = |change: &dyn Fn(&mut RareAshHit)| {
        with_hit(&|h| {
            let mut rare = h.rare().clone();
            change(&mut rare);
            h.rare = Some(Box::new(rare));
        })
    };
    refused(
        "skill motion value by type 65536",
        with_hit(&|h| h.motion_value = MotionValue::ByType(vec![65536.0, 0.0, 0.0, 0.0, 0.0])),
    );
    refused(
        "skill motion value by type 4 types",
        with_hit(&|h| h.motion_value = MotionValue::ByType(vec![800.0, 0.0, 0.0, 0.0])),
    );
    refused(
        "status motion value 300.5",
        with_hit(&|h| h.status_motion_value = 300.5),
    );
    refused("flat stance 1.25", with_hit(&|h| h.stance = Some(1.25)));
    refused("flat stance -0", with_hit(&|h| h.stance = Some(-0.0)));
    refused(
        "buff motion value 255",
        with_hit(&|h| h.buff_motion_value = Some(255.0)),
    );
    refused("hit kind 255", with_hit(&|h| h.kind = Some(255)));
    refused("flat 400.5", with_rare(&|r| r.flat = vec![400.5, 0.0, 0.0, 0.0, 0.0]));
    refused("buff 255", with_rare(&|r| r.buff = vec![255.0, 0.0, 0.0, 0.0, 0.0]));
    let mut file = data.ashes.clone();
    file.part_times[0] = -0.0;
    refused("part time -0", file);
    let mut file = data.ashes.clone();
    file.part_times[0] = -32.768;
    refused("part time -32.768 s", file);
    let mut file = data.ashes.clone();
    file.part_times[0] = 0.0005;
    refused("part time 0.0005", file);
    let mut file = data.ashes.clone();
    file.part_hit_times[0] = Some(-0.0);
    refused("part hit time -0", file);
    let mut file = data.ashes.clone();
    file.part_stamina[0] = 2.5;
    refused("part stamina 2.5", file);
    let mut file = data.ashes.clone();
    file.part_timings[0].roll = Some(-0.1);
    refused("roll -0.1", file);
    let mut file = data.ashes.clone();
    file.weapons[0].stamina_rate = Some(1.00005);
    refused("stamina rate 1.00005", file);
    let mut file = data.ashes.clone();
    file.weapons[0].critical_rate = Some(6.5535);
    refused("critical rate 6.5535", file);
    // Indices out of their tables: stored, but refused at load
    let load_refused = |label: &str, change: &dyn Fn(&mut Ashes)| {
        let mut file = data.ashes.clone();
        change(&mut file);
        match Ashes::from_archive(&rkyv::to_bytes::<rkyv::rancor::Error>(&file).unwrap()) {
            Err(e) => say!("  {label}: refused at load ({e})"),
            Ok(_) => say!("  {label}: LOADED"),
        }
    };
    let past = |len: usize| ItemRange {
        start: len as u16,
        len: 1,
    };
    fn version(f: &mut Ashes) -> &mut SkillHits {
        f.skills
            .values_mut()
            .find_map(|s| s.generic.as_mut().filter(|v| !v.timing.is_empty()))
            .unwrap()
    }
    load_refused("hit categories past the lists", &|f| {
        f.hits[0].categories = f.categories.len() as u8
    });
    load_refused("hit kind past the kinds", &|f| {
        f.hits[0].kind = Some(f.hit_kinds.len() as u8)
    });
    load_refused("follow-up hits past the hits", &|f| {
        f.follow_ups[0].hits = past(f.hits.len())
    });
    load_refused("main hits past the hits", &|f| version(f).main = past(f.hits.len()));
    load_refused("part times past the times", &|f| {
        f.part_timings[0].hits = past(f.part_times.len())
    });
    load_refused("part stamina past the costs", &|f| {
        f.part_timings[0].stamina = past(f.part_stamina.len())
    });
    load_refused("part timing past the timings", &|f| {
        let n = f.part_timings.len() as u16;
        version(f).timing[0].timing = n
    });
    load_refused("part label past the labels", &|f| {
        let n = f.part_labels.len() as u8;
        version(f).timing[0].label = n
    });
    // Stored where it fits
    let file = with_hit(&|h| {
        h.categories = 255;
        h.motion_value = MotionValue::ByType(vec![800.0, 0.0, 255.0, 0.0, 1.0]);
        h.stance = Some(6553.4);
    });
    let mut file = file;
    file.categories.resize(255, vec![]);
    file.categories.push(vec![112, 128, 111, 1000, 7]);
    file.part_times[0] = -32.767;
    file.part_hit_times[0] = None;
    let back =
        rkyv::from_bytes::<Ashes, rkyv::rancor::Error>(&rkyv::to_bytes::<rkyv::rancor::Error>(&file).unwrap()).unwrap();
    say!("  5 categories with 1000 as list 255, motion values by type to 800, stance 6553.4, part time -32.767, hit time None: stored, reads back {:?} {:?} {:?} {} {:?}",
        back.categories(&back.hits[0]), back.hits[0].motion_value, back.hits[0].stance, back.part_times[0], back.part_hit_times[0]);
}

fn enemy_checks(data: &GameData) {
    use er_calc::requests::data::*;
    let refused = |label: &str, change: &dyn Fn(&mut EnemiesFile)| {
        let mut file = data.enemies.clone();
        change(&mut file);
        match rkyv::to_bytes::<rkyv::rancor::BoxedError>(&file) {
            Err(e) => say!("  {label}: refused ({e})"),
            Ok(_) => say!("  {label}: STORED"),
        }
    };
    fn enemy(f: &mut EnemiesFile) -> &mut Enemy {
        f.areas
            .iter_mut()
            .flat_map(|a| &mut a.enemies)
            .find(|e| e.ng_plus.is_some())
            .unwrap()
    }
    fn ng_plus(f: &mut EnemiesFile) -> &mut EnemyNgPlus {
        enemy(f).ng_plus.as_mut().unwrap()
    }
    fn rare(f: &mut EnemiesFile) -> &mut RareEnemy {
        enemy(f).rare.get_or_insert_with(Default::default)
    }
    refused("defense 107.95", &|f| f.defenses[0][0] = 107.95);
    refused("defense -0", &|f| f.defenses[0][0] = -0.0);
    refused("defense -1", &|f| f.defenses[0][0] = -1.0);
    refused("negation 20.05", &|f| f.negations[0][0] = 20.05);
    refused("negation -0", &|f| f.negations[0][0] = -0.0);
    refused("NG+ hp 4791.1625", &|f| ng_plus(f).hp = 4791.1625);
    refused("NG+ hp -0", &|f| ng_plus(f).hp = -0.0);
    refused("Radahn HP rate 1.0512825", &|f| {
        ng_plus(f).radahn_hp_rate = Some(1.0512825)
    });
    refused("Radahn HP rate -0", &|f| ng_plus(f).radahn_hp_rate = Some(-0.0));
    refused("stance damage rate 0.205", &|f| {
        rare(f).stance_damage_rate = Some(0.205)
    });
    refused("hp burn damage rate -0", &|f| rare(f).hp_burn_damage_rate = Some(-0.0));
    refused("stance 65535", &|f| enemy(f).stance = Some(0xFFFF));
    refused("critical effects 255", &|f| rare(f).critical_effects = Some(255));
    // Indices out of their tables: stored, but refused at load
    let load_refused = |label: &str, change: &dyn Fn(&mut EnemiesFile)| {
        let mut file = data.enemies.clone();
        change(&mut file);
        match EnemiesFile::from_archive(&rkyv::to_bytes::<rkyv::rancor::Error>(&file).unwrap()) {
            Err(e) => say!("  {label}: refused at load ({e})"),
            Ok(_) => say!("  {label}: LOADED"),
        }
    };
    load_refused("name past the names", &|f| enemy(f).name = f.names.len() as u16);
    load_refused("defense past the sets", &|f| enemy(f).defense = f.defenses.len() as u16);
    load_refused("NG+ defense past the sets", &|f| {
        let n = f.defenses.len() as u16;
        ng_plus(f).defense = n
    });
    load_refused("area NG+ defense past the sets", &|f| {
        f.areas[0].ng_plus_defense = f.defenses.len() as u16
    });
    load_refused("negation past the sets", &|f| {
        enemy(f).negation = f.negations.len() as u16
    });
    load_refused("NPC param IDs past the IDs", &|f| {
        enemy(f).npc_param_ids = ItemRange {
            start: f.npc_param_ids.len() as u16,
            len: 1,
        }
    });
    load_refused("ripostes past the lists", &|f| {
        enemy(f).ripostes = f.ripostes.len() as u8
    });
    load_refused("critical effects past the maps", &|f| {
        let n = f.critical_effects.len() as u8;
        rare(f).critical_effects = Some(n)
    });
    load_refused("stance note past the notes", &|f| {
        let n = f.stance_notes.len() as u8;
        rare(f).stance_note = Some(n)
    });
    load_refused("riposte notes past the maps", &|f| {
        let n = f.riposte_notes.len() as u8;
        rare(f).riposte_notes = Some(n)
    });
    // Stored where it fits
    let mut file = data.enemies.clone();
    file.defenses[0] = [6553.5, 0.1, 0.0, 229.7, 100.0];
    file.negations[0] = [-3276.7, 3276.7, -0.1, 0.0, 100.0, -100.0, 20.0, 35.5];
    *ng_plus(&mut file) = EnemyNgPlus {
        hp: 221908.468,
        defense: 0,
        radahn_hp_rate: Some(2.05),
    };
    *rare(&mut file) = RareEnemy {
        stance_damage_rate: Some(0.2),
        weak_part_damage_rate: Some(655.34),
        hp_burn_damage_rate: Some(0.35),
        ..Default::default()
    };
    enemy(&mut file).stance = Some(0xFFFE);
    let back = EnemiesFile::from_archive(&rkyv::to_bytes::<rkyv::rancor::Error>(&file).unwrap()).unwrap();
    say!("  extremes (defense 6553.5, negation -3276.7, NG+ hp 221908.468, rates 655.34, stance 65534): stored, reads back the same: {}", back == file);
}
