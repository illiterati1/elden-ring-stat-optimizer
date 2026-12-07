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
    archive("ashes", &data.ashes, &["ashes.json"], &out);
    archive("enemies", &data.enemy_areas, &["enemies.json"], &out);
    archive("buffs", &data.buffs, &["buffs.json"], &out);
    archive("ammo", &data.ammo, &["ammo.json"], &out);
    archive("buffable", &data.buffable, &["buffable.json"], &out);
    // samples, as the Rust values (what the archive holds field for field)
    let w = data.weapon("Uchigatana").or(data.weapons.first()).unwrap();
    fs::write(format!("{out}/sample-weapon.txt"), format!("{w:#?}")).unwrap();
    fs::write(format!("{out}/sample-movesets.txt"), format!("{:#?}", data.movesets)).unwrap();
    fs::write(format!("{out}/sample-ashes.txt"), format!("{:#?}", data.ashes)).unwrap();
    fs::write(format!("{out}/sample-enemies.txt"), format!("{:#?}", data.enemy_areas)).unwrap();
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
    let mut steps = 0; let mut filled = 0; let mut hits = 0;
    for e in &data.movesets.pool {
        match e {
            er_calc::requests::data::PoolEntry::Timing(t) => for s in t {
                steps += 1;
                let opts = [s.start, s.stamina, s.left_stamina, s.end, s.right_hand_attack, s.left_hand_attack, s.quick_l2, s.l2, s.roll, s.block, s.move_, s.jump];
                filled += opts.iter().filter(|o| o.is_some()).count();
            },
            er_calc::requests::data::PoolEntry::Hits(h) => hits += h.iter().map(|s| s.len()).sum::<usize>(),
        }
    }
    println!("  moveset timing steps {steps}, {:.1} of 12 Option<f64> fields set on average; hits {hits}", filled as f64 / steps as f64);
}

pub fn record_sizes(data: &GameData) {
    use er_calc::requests::data::*;
    use std::mem::size_of;
    macro_rules! s { ($($t:ty),*) => {$(println!("  {:40} {:>4} B", stringify!($t), size_of::<rkyv::Archived<$t>>());)*} }
    s!(er_calc::weapon::Weapon, MovesetHit, StepTiming, PooledMoveset, MovesetHitDetails, Skill, SkillHits, AshWeapon, Buff, Enemy, AmmoGroup);
    let names: usize = data.movesets.weapons.values().map(|m| m.one_handed_attacks.as_ref().map_or(0, |a| a.keys().map(|k| k.len()).sum::<usize>()) + m.two_handed_attacks.as_ref().map_or(0, |a| a.keys().map(|k| k.len()).sum::<usize>())).sum();
    println!("  movesets: {} weapons, attack-name bytes {}", data.movesets.weapons.len(), names);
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
    use er_calc::requests::data::*;
    println!("  StepTiming {} B, Cancels {} B, Landing {} B", std::mem::size_of::<rkyv::Archived<StepTiming>>(), std::mem::size_of::<rkyv::Archived<Cancels>>(), std::mem::size_of::<rkyv::Archived<Landing>>());
    for (label, t) in [
        ("start 0.0005", StepTiming { start: Some(0.0005), ..Default::default() }),
        ("hit 70 s", StepTiming { hits: vec![70.0], ..Default::default() }),
        ("stamina 2.5", StepTiming { stamina: Some(2.5), ..Default::default() }),
        ("stamina 300", StepTiming { stamina: Some(300.0), ..Default::default() }),
        ("roll 1.233", StepTiming { roll: Some(1.233), ..Default::default() }),
    ] {
        match rkyv::to_bytes::<rkyv::rancor::Error>(&t) {
            Ok(b) => println!("  {label}: stored, reads back {:?}", rkyv::from_bytes::<StepTiming, rkyv::rancor::Error>(&b).map(|t| (t.start, t.hits, t.stamina, t.roll))),
            Err(e) => println!("  {label}: refused ({e})"),
        }
    }
}
