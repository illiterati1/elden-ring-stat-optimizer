//! Throwaway spike: archive GameData's parts with rkyv, report sizes, check the round trip
use er_calc::requests::data::{GameData, GameDataFiles};
use flate2::{write::GzEncoder, Compression};
use std::{fs, io::Write, time::Instant};

fn gz(bytes: &[u8]) -> usize {
    let mut e = GzEncoder::new(Vec::new(), Compression::best());
    e.write_all(bytes).unwrap();
    e.finish().unwrap().len()
}

fn archive<T>(name: &str, value: &T, json_files: &[&str], out: &str)
where
    T: std::fmt::Debug
        + rkyv::Archive
        + for<'a> rkyv::Serialize<
            rkyv::api::high::HighSerializer<
                rkyv::util::AlignedVec,
                rkyv::ser::allocator::ArenaHandle<'a>,
                rkyv::rancor::Error,
            >,
        >,
    T::Archived: for<'a> rkyv::bytecheck::CheckBytes<rkyv::api::high::HighValidator<'a, rkyv::rancor::Error>>
        + rkyv::Deserialize<T, rkyv::api::high::HighDeserializer<rkyv::rancor::Error>>,
{
    let bytes = rkyv::to_bytes::<rkyv::rancor::Error>(value).unwrap();
    fs::write(format!("{out}/{name}.rkyv"), &bytes).unwrap();
    let t = Instant::now();
    let _archived = rkyv::access::<T::Archived, rkyv::rancor::Error>(&bytes).unwrap();
    let access = t.elapsed();
    let back: T = rkyv::from_bytes::<T, rkyv::rancor::Error>(&bytes).unwrap();
    let same = format!("{back:?}") == format!("{value:?}");
    let (mut jr, mut jg) = (0, 0);
    for f in json_files {
        let text = fs::read(format!("public/{f}")).unwrap();
        jr += text.len();
        jg += gz(&text);
    }
    println!(
        "{name:10} rkyv {:>9} B, gz {:>8} B | json {:>9} B, gz {:>8} B | validate {:>7.2} ms | round trip {}",
        bytes.len(), gz(&bytes), jr, jg, access.as_secs_f64() * 1000.0, if same { "same" } else { "DIFFERENT" }
    );
}

fn main() {
    let read = |f: &str| fs::read_to_string(format!("public/{f}")).unwrap();
    let files = GameDataFiles {
        regulation: read("regulation-vanilla-v1.17.js"),
        movesets: read("movesets.json"),
        buffs: read("buffs.json"),
        ammo: read("ammo.json"),
        ashes: read("ashes.json"),
        buffable: read("buffable.json"),
        enemies: read("enemies.json"),
    };
    let t = Instant::now();
    let data = GameData::from_json(&files).unwrap();
    println!("from_json (native): {:.1} ms", t.elapsed().as_secs_f64() * 1000.0);
    let out = std::env::args().nth(1).unwrap_or("/tmp/rkyv-spike".into());
    fs::create_dir_all(&out).unwrap();
    adapter_checks();
    let weapons_file = er_calc::requests::data::WeaponsFile::new(
        data.calc_correct_graphs.clone(),
        data.weapons.clone(),
    )
    .unwrap();
    archive("weapons", &weapons_file, &["regulation-vanilla-v1.17.js"], &out);
    {
        // The archive skips the curves: check them attached again at load
        let bytes = fs::read(format!("{out}/weapons.rkyv")).unwrap();
        let t = Instant::now();
        let file: er_calc::requests::data::WeaponsFile =
            rkyv::from_bytes::<_, rkyv::rancor::Error>(&bytes).unwrap();
        let deserialized = t.elapsed().as_secs_f64() * 1000.0;
        let mut derived = (*data.weapons[0]).clone();
        derived.ammo_stance = Some(1.0);
        println!("weapon with ammo_stance set: {}",
            if rkyv::to_bytes::<rkyv::rancor::Error>(&derived).is_err() { "refused" } else { "STORED" });
        let mut blight = (*data.weapons[0]).clone();
        let mut levels = vec![er_calc::attack_power::ByType::default()];
        levels[0].0[11] = Some(100.0);
        blight.status_attack = Some(std::sync::Arc::new(levels));
        println!("status level with death blight (type 11) set: {}",
            match rkyv::to_bytes::<rkyv::rancor::BoxedError>(&blight) { Err(e) => format!("refused ({e})"), Ok(_) => "STORED".into() });
        let t = Instant::now();
        let loaded = file.into_weapons().unwrap();
        println!("weapons load: deserialize {deserialized:.2} ms, rebuild names + attach curves {:.3} ms, same as from JSON: {}",
            t.elapsed().as_secs_f64() * 1000.0,
            format!("{loaded:?}") == format!("{:?}", weapons_file.weapons));
        // Apart from the set index (only the file sets it), the same as the decoded weapons
        let unindexed: Vec<_> = loaded.iter().map(|w| {
            let mut w = (**w).clone();
            w.calc_correct_graph_set = 0;
            w
        }).collect();
        let decoded: Vec<_> = data.weapons.iter().map(|w| (**w).clone()).collect();
        println!("weapons load: same as decoded apart from the graph id set index: {}",
            format!("{unindexed:?}") == format!("{decoded:?}"));
    }
    archive("movesets", &data.movesets, &["movesets.json"], &out);
    moveset_checks(&data, &files.movesets, &out);
    archive("ashes", &data.ashes, &["ashes.json"], &out);
    ash_checks(&data, &files.ashes, &out);
    archive("enemies", &data.enemies, &["enemies.json"], &out);
    enemy_checks(&data, &files.enemies, &out);
    archive("buffs", &data.buffs, &["buffs.json"], &out);
    archive("ammo", &data.ammo, &["ammo.json"], &out);
    archive("buffable", &data.buffable, &["buffable.json"], &out);
    // samples, as the Rust values (what the archive holds field for field)
    let w = data.weapon("Uchigatana").or(data.weapons.first()).unwrap();
    fs::write(format!("{out}/sample-weapon.txt"), format!("{w:#?}")).unwrap();
    fs::write(format!("{out}/sample-movesets.txt"), format!("{:#?}", data.movesets)).unwrap();
    fs::write(format!("{out}/sample-ashes.txt"), format!("{:#?}", data.ashes)).unwrap();
    fs::write(format!("{out}/sample-enemies.txt"), format!("{:#?}", data.enemies)).unwrap();
    fs::write(format!("{out}/sample-buffs.txt"), format!("{:#?}", data.buffs)).unwrap();
}

#[allow(dead_code)]
pub fn field_sizes(data: &GameData) {
    macro_rules! size {
        ($name:expr, $f:expr) => {{
            let v: Vec<_> = data.weapons.iter().map($f).collect();
            let b = rkyv::to_bytes::<rkyv::rancor::Error>(&v).unwrap();
            println!("  weapons.{:28} {:>9} B  ({} per weapon)", $name, b.len(), b.len() / v.len());
        }};
    }
    println!("{} weapons", data.weapons.len());
    size!("name+weapon_name", |w| (w.name.clone(), w.weapon_name.clone()));
    size!("requirements", |w| w.requirements.clone());
    size!("unupgraded_attack", |w| w.unupgraded_attack.clone());
    size!("unupgraded_scaling", |w| w.unupgraded_scaling.clone());
    size!("reinforce (Arc)", |w| w.reinforce.clone());
    size!("status_attack (Arc)", |w| w.status_attack.clone());
    size!("attack_additions", |w| w.attack_additions.clone());
    size!("level_overrides", |w| w.level_overrides.clone());
    size!("attack_element_correct", |w| w.attack_element_correct.clone());
    size!("attack_element_influence", |w| w.attack_element_influence.clone());
    size!("calc_correct_graphs (Arc)", |w| w.calc_correct_graphs.clone());
    size!("damage_multipliers", |w| w.damage_multipliers.clone());
    size!("ammo_offhand_multipliers", |w| w.ammo_offhand_multipliers.clone());
    size!("enemy_type_rates", |w| w.enemy_type_rates.clone());
    size!("scaling_tiers (Arc)", |w| w.scaling_tiers.clone());
}

pub fn distinct(data: &GameData) {
    use std::collections::HashSet;
    macro_rules! d {
        ($name:expr, $f:expr) => {{
            let s: HashSet<String> = data.weapons.iter().map(|w| format!("{:?}", $f(w))).collect();
            println!("  distinct {:28} {}", $name, s.len());
        }};
    }
    d!("attack_element_correct", |w: &std::sync::Arc<er_calc::weapon::Weapon>| w.attack_element_correct.clone());
    d!("attack_element_influence", |w: &std::sync::Arc<er_calc::weapon::Weapon>| w.attack_element_influence.clone());
    d!("damage_multipliers", |w: &std::sync::Arc<er_calc::weapon::Weapon>| w.damage_multipliers.clone());
    d!("requirements", |w: &std::sync::Arc<er_calc::weapon::Weapon>| w.requirements.clone());
    d!("enemy_type_rates", |w: &std::sync::Arc<er_calc::weapon::Weapon>| w.enemy_type_rates.clone());
    let m = &data.movesets;
    let filled: usize = m.steps.iter().map(|s| {
        let (roll, move_, jump, _) = s.recovery.parts();
        [s.start(), s.stamina, s.left_stamina, s.end(), s.right_hand_attack, s.left_hand_attack, s.quick_l2, s.l2, roll, s.block, move_, jump]
            .iter().filter(|o| o.is_some()).count()
    }).sum();
    println!("  moveset timing steps {}, {:.1} of 12 Option<f64> fields set on average; hits {}", m.steps.len(), filled as f64 / m.steps.len() as f64, m.hits.len());
}

pub fn record_sizes(data: &GameData) {
    use er_calc::requests::data::*;
    use std::mem::size_of;
    macro_rules! s { ($($t:ty),*) => {$(println!("  {:40} {:>4} B", stringify!($t), size_of::<rkyv::Archived<$t>>());)*} }
    s!(er_calc::weapon::Weapon, MovesetHit, er_calc::archive::StoredStepTiming, PooledMoveset, HitOwnAttack, Skill, SkillHits, AshWeapon, Buff, Enemy, AmmoGroup);
    println!("  movesets: {} weapons, {} attack names", data.movesets.weapons.len(), data.movesets.attack_names.len());
}

pub fn arc_counts(data: &GameData) {
    use std::collections::HashSet;
    let ptrs: HashSet<_> = data.weapons.iter().map(|w| std::sync::Arc::as_ptr(&w.reinforce)).collect();
    let levels: usize = ptrs.iter().map(|&p| unsafe { &*p }.scaling_rates.len()).sum();
    let rates: usize = ptrs.iter().map(|&p| unsafe { &*p }.attack_rates.len()).sum();
    println!("distinct reinforce Arcs {}, levels {levels}, attack rates {rates}", ptrs.len());
}

pub fn arc_dupes(data: &GameData) {
    use std::collections::HashSet;
    macro_rules! d { ($name:expr, $f:expr) => {{
        let ptrs: HashSet<usize> = data.weapons.iter().filter_map($f).collect();
        let contents: HashSet<String> = data.weapons.iter().filter_map(|w| { let p: Option<usize> = ($f)(w); p.map(|_| w) }).map(|w| format!("{:?}", ($f)(w).map(|_| ()))).collect();
        let _ = contents;
        println!("  {:24} distinct pointers {}", $name, ptrs.len());
    }}}
    d!("reinforce", |w: &std::sync::Arc<er_calc::weapon::Weapon>| Some(std::sync::Arc::as_ptr(&w.reinforce) as usize));
    d!("status_attack", |w: &std::sync::Arc<er_calc::weapon::Weapon>| w.status_attack.as_ref().map(|a| std::sync::Arc::as_ptr(a) as usize));
    d!("calc_correct_graphs", |w: &std::sync::Arc<er_calc::weapon::Weapon>| Some(std::sync::Arc::as_ptr(&w.calc_correct_graphs) as usize));
    d!("attack_element_correct", |w: &std::sync::Arc<er_calc::weapon::Weapon>| Some(std::sync::Arc::as_ptr(&w.attack_element_correct) as usize));
    d!("scaling_tiers", |w: &std::sync::Arc<er_calc::weapon::Weapon>| Some(std::sync::Arc::as_ptr(&w.scaling_tiers) as usize));
    let c: HashSet<String> = data.weapons.iter().map(|w| format!("{:?}", w.calc_correct_graphs)).collect();
    let s: HashSet<String> = data.weapons.iter().map(|w| format!("{:?}", w.status_attack)).collect();
    println!("  distinct contents: calc_correct_graphs {}, status_attack {}", c.len(), s.len());
}

pub fn adapter_checks() {
    println!("  Weapon {} B, align {}", std::mem::size_of::<rkyv::Archived<er_calc::weapon::Weapon>>(), std::mem::align_of::<rkyv::Archived<er_calc::weapon::Weapon>>());
    use er_calc::archive::{StoredRareStepTiming, StoredStepTiming};
    use er_calc::requests::data::*;
    use std::mem::size_of;
    println!("  StepTiming (as StoredStepTiming) {} B, RareStepTiming + landing {} B, Cancels {} B, Landing {} B, MovesetHit {} B, Attack {} B, LeftHandRow {} B",
        size_of::<rkyv::Archived<StoredStepTiming>>(), size_of::<rkyv::Archived<StoredRareStepTiming>>(), size_of::<rkyv::Archived<Cancels>>(),
        size_of::<rkyv::Archived<Landing>>(), size_of::<rkyv::Archived<MovesetHit>>(), size_of::<rkyv::Archived<Attack>>(),
        size_of::<rkyv::Archived<LeftHandRow>>());
    let rare = |r: RareStepTiming| Some(Box::new(r));
    let step = StepTiming {
        rare: None,
        hits: ItemRange::default(),
        right_hand_attack: None,
        left_hand_attack: None,
        quick_l2: None,
        l2: None,
        block: None,
        recovery: Recovery::Ground { roll: 1.0, move_: 1.1, jump: None },
        cancels: Cancels::default(),
        stamina: None,
        left_stamina: None,
    };
    let landing = Landing { right_hand_attack: None, roll: 0.4, block: None, move_: 0.5, jump: 0.6 };
    for (label, t) in [
        ("start 0.0005", StepTiming { rare: rare(RareStepTiming { start: Some(0.0005), ..Default::default() }), ..step.clone() }),
        ("stamina 2.5", StepTiming { stamina: Some(2.5), ..step.clone() }),
        ("stamina 300", StepTiming { stamina: Some(300.0), ..step.clone() }),
        ("stamina -0", StepTiming { stamina: Some(-0.0), ..step.clone() }),
        ("roll 1.233", StepTiming { recovery: Recovery::Ground { roll: 1.233, move_: 1.0, jump: None }, ..step.clone() }),
        ("landing jump 70", StepTiming { recovery: Recovery::Landing(Box::new(Landing { jump: 70.0, ..landing.clone() })), ..step.clone() }),
        ("landing", StepTiming { recovery: Recovery::Landing(Box::new(landing.clone())), ..step.clone() }),
        ("sweet spot for 9 hits", StepTiming { rare: rare(RareStepTiming { sweet_spot: Some(SweetSpot::ByHit(vec![true; 9])), ..Default::default() }), ..step.clone() }),
        ("sweet spot [false, true, true]", StepTiming { rare: rare(RareStepTiming { sweet_spot: Some(SweetSpot::ByHit(vec![false, true, true])), ..Default::default() }), ..step.clone() }),
    ] {
        match rkyv::to_bytes::<rkyv::rancor::BoxedError>(&StoredStepTiming::from(&t)) {
            Ok(b) => println!("  {label}: stored, reads back {:?}", read_step(&b).map(|t| (t.start(), t.stamina, t.sweet_spot().cloned(), t.recovery))),
            Err(e) => println!("  {label}: refused ({e})"),
        }
    }
    // Archived steps that aren't a StepTiming: refused when read
    let ground = StoredStepTiming::from(&step);
    let landed = |stored: StoredStepTiming| StoredStepTiming {
        rare: Some(Box::new(StoredRareStepTiming { rare: RareStepTiming::default(), landing: Some(landing.clone()) })),
        ..stored
    };
    for (label, stored) in [
        ("archived step with a landing and roll/move", landed(StoredStepTiming::from(&step))),
        ("archived step with a landing and jump", landed(StoredStepTiming { roll: None, move_: None, jump: Some(1.0), ..StoredStepTiming::from(&step) })),
        ("archived step with neither", StoredStepTiming { roll: None, move_: None, ..StoredStepTiming::from(&step) }),
        ("archived step with roll, no move", StoredStepTiming { move_: None, ..StoredStepTiming::from(&step) }),
        ("archived step with move, no roll", StoredStepTiming { roll: None, ..ground }),
    ] {
        let bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&stored).unwrap();
        match read_step(&bytes) {
            Ok(t) => println!("  {label}: READ as {:?}", t.recovery),
            Err(e) => println!("  {label}: refused ({e})"),
        }
    }
}

/// An archived StoredStepTiming read back as a StepTiming
fn read_step(bytes: &[u8]) -> Result<er_calc::requests::data::StepTiming, rkyv::rancor::BoxedError> {
    use er_calc::archive::{ArchivedStoredStepTiming, StepTimingAsStored};
    let archived = rkyv::access::<ArchivedStoredStepTiming, rkyv::rancor::BoxedError>(bytes)?;
    rkyv::deserialize::<_, rkyv::rancor::BoxedError>(rkyv::with::With::<_, StepTimingAsStored>::cast(archived))
}

/// Movesets: load time vs JSON, the archive gives back the JSON-decoded file, and what it refuses
fn moveset_checks(data: &GameData, json: &str, out: &str) {
    use er_calc::requests::data::*;
    let mut bytes = rkyv::util::AlignedVec::<16>::new();
    bytes.extend_from_slice(&fs::read(format!("{out}/movesets.rkyv")).unwrap());
    let t = Instant::now();
    let from_json: MovesetsFile = serde_json::from_str(json).unwrap();
    let json_ms = t.elapsed().as_secs_f64() * 1000.0;
    let t = Instant::now();
    let loaded = MovesetsFile::from_archive(&bytes).unwrap();
    let rkyv_ms = t.elapsed().as_secs_f64() * 1000.0;
    println!("movesets load: JSON {json_ms:.2} ms, rkyv validate + deserialize + index check {rkyv_ms:.2} ms; same as from JSON: {}",
        loaded == from_json && loaded == data.movesets);
    // Written back as JSON, for scripts/diff_data.py public/movesets.json {out}/movesets.json
    fs::write(format!("{out}/movesets.json"), serde_json::to_string(&loaded).unwrap()).unwrap();
    let refused = |label: &str, file: MovesetsFile| match rkyv::to_bytes::<rkyv::rancor::BoxedError>(&file) {
        Err(e) => println!("  {label}: refused ({e})"),
        Ok(_) => println!("  {label}: STORED"),
    };
    let with_hit = |change: &dyn Fn(&mut MovesetHit)| {
        let mut file = data.movesets.clone();
        change(&mut file.hits[0]);
        file
    };
    refused("motion value 146.055", with_hit(&|h| h.motion_value = MotionValue::One(146.055)));
    refused("motion value 4 types", with_hit(&|h| h.motion_value = MotionValue::ByType(vec![0.0, 150.0, 0.0, 0.0])));
    refused("motion value by type 65536", with_hit(&|h| h.motion_value = MotionValue::ByType(vec![65536.0, 0.0, 0.0, 0.0, 0.0])));
    refused("motion value by type 2.5", with_hit(&|h| h.motion_value = MotionValue::ByType(vec![2.5, 0.0, 0.0, 0.0, 0.0])));
    refused("status motion value 255", with_hit(&|h| h.status_motion_value = 255.0));
    refused("stance motion value -0", with_hit(&|h| h.stance_motion_value = -0.0));
    refused("5 categories", with_hit(&|h| h.categories = vec![100; 5]));
    refused("category 0", with_hit(&|h| h.categories = vec![104, 0]));
    refused("judge 65535", with_hit(&|h| h.judge = Some(0xFFFF)));
    refused("buff motion value 90.5", with_hit(&|h| h.buff_motion_value = Some(90.5)));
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
            Err(e) => println!("  {label}: refused at load ({e})"),
            Ok(_) => println!("  {label}: LOADED"),
        }
    };
    let (names, kinds, tables) = (data.movesets.attack_names.len(), data.movesets.hit_kinds.len(), data.movesets.left_hand_tables.len());
    fn attack(f: &mut MovesetsFile) -> &mut Attack {
        f.weapons.values_mut().find_map(|m| m.one_handed_attacks.first_mut()).unwrap()
    }
    load_refused("attack name past the names", &|f| attack(f).name = names as u8);
    load_refused("attack hit list past the lists", &|f| attack(f).hits = f.hit_lists.len() as u16);
    load_refused("attack timing list past the lists", &|f| attack(f).timing = Some(f.timing_lists.len() as u16));
    load_refused("hit kind past the kinds", &|f| f.hits[0].kind = Some(kinds as u8));
    load_refused("left hand table past the tables", &|f| f.weapons[0].left_hand_rows = Some(tables as u16));
    load_refused("step hits past the hit times", &|f| f.steps[0].hits.start = f.hit_times.len() as u16);
    load_refused("hit step offset past the hits", &|f| *f.hit_steps.last_mut().unwrap() += 1);
    load_refused("hit list offsets out of order", &|f| f.hit_lists.swap(1, 2));
    // Stored where it fits
    let file = with_hit(&|h| { h.categories = vec![100, 129, 255, 1]; h.motion_value = MotionValue::One(676.2) });
    let back = rkyv::from_bytes::<MovesetsFile, rkyv::rancor::Error>(&rkyv::to_bytes::<rkyv::rancor::Error>(&file).unwrap()).unwrap();
    println!("  4 categories and motion value 676.2: stored, reads back {:?} {:?}", back.hits[0].categories, back.hits[0].motion_value);
    let file = with_hit(&|h| h.motion_value = MotionValue::ByType(vec![256.0, 0.0, 0.0, 0.0, 0.0]));
    let back = rkyv::from_bytes::<MovesetsFile, rkyv::rancor::Error>(&rkyv::to_bytes::<rkyv::rancor::Error>(&file).unwrap()).unwrap();
    println!("  motion value by type 256 (a u16 each): stored, reads back {:?}", back.hits[0].motion_value);
}

/// Ashes: load time vs JSON, the archive gives back the JSON-decoded file, and what it refuses
fn ash_checks(data: &GameData, json: &str, out: &str) {
    use er_calc::requests::data::*;
    let mut bytes = rkyv::util::AlignedVec::<16>::new();
    bytes.extend_from_slice(&fs::read(format!("{out}/ashes.rkyv")).unwrap());
    let t = Instant::now();
    let from_json: Ashes = serde_json::from_str(json).unwrap();
    let json_ms = t.elapsed().as_secs_f64() * 1000.0;
    let t = Instant::now();
    let loaded = Ashes::from_archive(&bytes).unwrap();
    let rkyv_ms = t.elapsed().as_secs_f64() * 1000.0;
    println!("ashes load: JSON {json_ms:.2} ms, rkyv validate + deserialize + index check {rkyv_ms:.2} ms; same as from JSON: {}",
        loaded == from_json && loaded == data.ashes);
    // Shared correct tables stay shared
    let corrects: std::collections::HashSet<_> = loaded.hits.iter()
        .filter_map(|hit| hit.rare().correct.as_ref().map(std::sync::Arc::as_ptr))
        .collect();
    println!("  distinct correct tables after load: {}", corrects.len());
    // Written back as JSON, for scripts/diff_data.py public/ashes.json {out}/ashes.json
    fs::write(format!("{out}/ashes.json"), serde_json::to_string(&loaded).unwrap()).unwrap();
    let refused = |label: &str, file: Ashes| match rkyv::to_bytes::<rkyv::rancor::BoxedError>(&file) {
        Err(e) => println!("  {label}: refused ({e})"),
        Ok(_) => println!("  {label}: STORED"),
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
    refused("skill motion value by type 65536", with_hit(&|h| h.motion_value = MotionValue::ByType(vec![65536.0, 0.0, 0.0, 0.0, 0.0])));
    refused("skill motion value by type 4 types", with_hit(&|h| h.motion_value = MotionValue::ByType(vec![800.0, 0.0, 0.0, 0.0])));
    refused("status motion value 300.5", with_hit(&|h| h.status_motion_value = 300.5));
    refused("flat stance 1.25", with_hit(&|h| h.stance = Some(1.25)));
    refused("flat stance -0", with_hit(&|h| h.stance = Some(-0.0)));
    refused("buff motion value 255", with_hit(&|h| h.buff_motion_value = Some(255.0)));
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
            Err(e) => println!("  {label}: refused at load ({e})"),
            Ok(_) => println!("  {label}: LOADED"),
        }
    };
    let past = |len: usize| ItemRange { start: len as u16, len: 1 };
    fn version(f: &mut Ashes) -> &mut SkillHits {
        f.skills.values_mut().find_map(|s| s.generic.as_mut().filter(|v| !v.timing.is_empty())).unwrap()
    }
    load_refused("hit categories past the lists", &|f| f.hits[0].categories = f.categories.len() as u8);
    load_refused("hit kind past the kinds", &|f| f.hits[0].kind = Some(f.hit_kinds.len() as u8));
    load_refused("follow-up hits past the hits", &|f| f.follow_ups[0].hits = past(f.hits.len()));
    load_refused("main hits past the hits", &|f| version(f).main = past(f.hits.len()));
    load_refused("part times past the times", &|f| f.part_timings[0].hits = past(f.part_times.len()));
    load_refused("part stamina past the costs", &|f| f.part_timings[0].stamina = past(f.part_stamina.len()));
    load_refused("part timing past the timings", &|f| { let n = f.part_timings.len() as u16; version(f).timing[0].timing = n });
    load_refused("part label past the labels", &|f| { let n = f.part_labels.len() as u8; version(f).timing[0].label = n });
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
    let back = rkyv::from_bytes::<Ashes, rkyv::rancor::Error>(&rkyv::to_bytes::<rkyv::rancor::Error>(&file).unwrap()).unwrap();
    println!("  5 categories with 1000 as list 255, motion values by type to 800, stance 6553.4, part time -32.767, hit time None: stored, reads back {:?} {:?} {:?} {} {:?}",
        back.categories(&back.hits[0]), back.hits[0].motion_value, back.hits[0].stance, back.part_times[0], back.part_hit_times[0]);
}

/// Enemies: load time vs JSON, the archive gives back the JSON-decoded file, and what it refuses
fn enemy_checks(data: &GameData, json: &str, out: &str) {
    use er_calc::requests::data::*;
    let mut bytes = rkyv::util::AlignedVec::<16>::new();
    bytes.extend_from_slice(&fs::read(format!("{out}/enemies.rkyv")).unwrap());
    let t = Instant::now();
    let from_json: EnemiesFile = serde_json::from_str(json).unwrap();
    let json_ms = t.elapsed().as_secs_f64() * 1000.0;
    let t = Instant::now();
    let loaded = EnemiesFile::from_archive(&bytes).unwrap();
    let rkyv_ms = t.elapsed().as_secs_f64() * 1000.0;
    println!("enemies load: JSON {json_ms:.2} ms, rkyv validate + deserialize + index check {rkyv_ms:.2} ms; same as from JSON: {}",
        loaded == from_json && loaded == data.enemies);
    let f = &loaded;
    println!("  {} enemies, {} names, {} defense sets, {} negation sets, {} NPC param IDs, {} riposte lists, {} critical effect maps, {} stance notes, {} riposte note maps",
        f.areas.iter().map(|a| a.enemies.len()).sum::<usize>(), f.names.len(), f.defenses.len(), f.negations.len(),
        f.npc_param_ids.len(), f.ripostes.len(), f.critical_effects.len(), f.stance_notes.len(), f.riposte_notes.len());
    // Written back as JSON, for scripts/diff_data.py public/enemies.json {out}/enemies.json
    fs::write(format!("{out}/enemies.json"), serde_json::to_string(&loaded).unwrap()).unwrap();
    let refused = |label: &str, change: &dyn Fn(&mut EnemiesFile)| {
        let mut file = data.enemies.clone();
        change(&mut file);
        match rkyv::to_bytes::<rkyv::rancor::BoxedError>(&file) {
            Err(e) => println!("  {label}: refused ({e})"),
            Ok(_) => println!("  {label}: STORED"),
        }
    };
    fn enemy(f: &mut EnemiesFile) -> &mut Enemy {
        f.areas.iter_mut().flat_map(|a| &mut a.enemies).find(|e| e.ng_plus.is_some()).unwrap()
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
    refused("Radahn HP rate 1.0512825", &|f| ng_plus(f).radahn_hp_rate = Some(1.0512825));
    refused("Radahn HP rate -0", &|f| ng_plus(f).radahn_hp_rate = Some(-0.0));
    refused("stance damage rate 0.205", &|f| rare(f).stance_damage_rate = Some(0.205));
    refused("hp burn damage rate -0", &|f| rare(f).hp_burn_damage_rate = Some(-0.0));
    refused("stance 65535", &|f| enemy(f).stance = Some(0xFFFF));
    refused("critical effects 255", &|f| rare(f).critical_effects = Some(255));
    // Indices out of their tables: stored, but refused at load
    let load_refused = |label: &str, change: &dyn Fn(&mut EnemiesFile)| {
        let mut file = data.enemies.clone();
        change(&mut file);
        match EnemiesFile::from_archive(&rkyv::to_bytes::<rkyv::rancor::Error>(&file).unwrap()) {
            Err(e) => println!("  {label}: refused at load ({e})"),
            Ok(_) => println!("  {label}: LOADED"),
        }
    };
    load_refused("name past the names", &|f| enemy(f).name = f.names.len() as u16);
    load_refused("defense past the sets", &|f| enemy(f).defense = f.defenses.len() as u16);
    load_refused("NG+ defense past the sets", &|f| { let n = f.defenses.len() as u16; ng_plus(f).defense = n });
    load_refused("area NG+ defense past the sets", &|f| f.areas[0].ng_plus_defense = f.defenses.len() as u16);
    load_refused("negation past the sets", &|f| enemy(f).negation = f.negations.len() as u16);
    load_refused("NPC param IDs past the IDs", &|f| enemy(f).npc_param_ids = ItemRange { start: f.npc_param_ids.len() as u16, len: 1 });
    load_refused("ripostes past the lists", &|f| enemy(f).ripostes = f.ripostes.len() as u8);
    load_refused("critical effects past the maps", &|f| { let n = f.critical_effects.len() as u8; rare(f).critical_effects = Some(n) });
    load_refused("stance note past the notes", &|f| { let n = f.stance_notes.len() as u8; rare(f).stance_note = Some(n) });
    load_refused("riposte notes past the maps", &|f| { let n = f.riposte_notes.len() as u8; rare(f).riposte_notes = Some(n) });
    // Stored where it fits
    let mut file = data.enemies.clone();
    file.defenses[0] = [6553.5, 0.1, 0.0, 229.7, 100.0];
    file.negations[0] = [-3276.7, 3276.7, -0.1, 0.0, 100.0, -100.0, 20.0, 35.5];
    *ng_plus(&mut file) = EnemyNgPlus { hp: 221908.468, defense: 0, radahn_hp_rate: Some(2.05) };
    *rare(&mut file) = RareEnemy { stance_damage_rate: Some(0.2), weak_part_damage_rate: Some(655.34), hp_burn_damage_rate: Some(0.35), ..Default::default() };
    enemy(&mut file).stance = Some(0xFFFE);
    let back = EnemiesFile::from_archive(&rkyv::to_bytes::<rkyv::rancor::Error>(&file).unwrap()).unwrap();
    println!("  extremes (defense 6553.5, negation -3276.7, NG+ hp 221908.468, rates 655.34, stance 65534): stored, reads back the same: {}", back == file);
}
