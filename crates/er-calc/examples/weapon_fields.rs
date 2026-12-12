//! Spike: bytes each Weapon field takes in weapons.rkyv. Inline = its slot in the archived record
//! (offset to the next field, so padding included) x weapons; out of line = how much the file
//! shrinks when the field is cleared (default) on every weapon (shared parts counted once).
use er_calc::requests::data::{GameData, GameDataFiles};
use er_calc::weapon::{ArchivedWeapon, Weapon};
use std::mem::{offset_of, size_of};
use std::sync::Arc;

fn size(weapons: &Vec<Arc<Weapon>>) -> usize {
    rkyv::to_bytes::<rkyv::rancor::Error>(weapons).unwrap().len()
}

fn main() {
    let read = |f: &str| std::fs::read_to_string(format!("data/game/{f}")).unwrap();
    let files = GameDataFiles {
        regulation: read("regulation-vanilla-v1.17.js"),
        movesets: read("movesets.json"),
        buffs: read("buffs.json"),
        ammo: read("ammo.json"),
        ashes: read("ashes.json"),
        buffable: read("buffable.json"),
        enemies: read("enemies.json"),
    };
    let data = GameData::from_json(&files).unwrap();
    let weapons = &data.weapons;
    let n = weapons.len();
    let total = size(weapons);
    let mut rows: Vec<(String, usize, usize, usize)> = Vec::new();
    macro_rules! fields {
        ($($f:ident),*) => {
            let mut offsets: Vec<(&str, usize)> = vec![$((stringify!($f), offset_of!(ArchivedWeapon, $f))),*];
            offsets.sort_by_key(|o| o.1);
            let slot = |name: &str| {
                let i = offsets.iter().position(|o| o.0 == name).unwrap();
                offsets.get(i + 1).map_or(size_of::<ArchivedWeapon>(), |o| o.1) - offsets[i].1
            };
            $({
                let cleared = Default::default();
                let changed: Vec<Arc<Weapon>> = weapons.iter().map(|w| {
                    let mut w = (**w).clone();
                    w.$f = Clone::clone(&cleared);
                    let _ = &w;
                    Arc::new(w)
                }).collect();
                let empty = format!("{:?}", cleared);
                let set = weapons.iter().filter(|w| format!("{:?}", w.$f) != empty).count();
                rows.push((stringify!($f).into(), slot(stringify!($f)), total - size(&changed), set));
            })*
        };
    }
    fields!(
        name,
        name_parts,
        weapon_name,
        affinity_id,
        weapon_type,
        requirements,
        max_upgrade_level,
        unupgraded_attack,
        unupgraded_scaling,
        reinforce,
        status_attack,
        attack_additions,
        level_overrides,
        fixed_scaling,
        attack_element_correct,
        attack_element_influence,
        calc_correct_graph_ids,
        calc_correct_graph_set,
        calc_correct_graphs,
        paired,
        damage_multipliers,
        ammo_offhand_multipliers,
        enemy_type_rates,
        weight,
        ammo_stance,
        ammo_stamina,
        ammo_names,
        ammo_shots,
        ammo_physical_type,
        sorcery_tool,
        incantation_tool,
        scaling_tiers,
        dlc
    );
    rows.sort_by_key(|r| std::cmp::Reverse(r.1 * n + r.2));
    println!(
        "weapons.rkyv {total} B, {n} weapons, archived Weapon {} B\n",
        size_of::<ArchivedWeapon>()
    );
    println!("| field | set | inline B (each) | inline total | out of line | total | % |");
    println!("|---|---|---|---|---|---|---|");
    for (f, slot, out, set) in rows {
        let t = slot * n + out;
        println!(
            "| {f} | {set} | {slot} | {} | {out} | {t} | {:.1}% |",
            slot * n,
            t as f64 * 100.0 / total as f64
        );
    }
}
