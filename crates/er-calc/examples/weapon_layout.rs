//! Spike: archived Weapon layout: each field's offset, size and alignment, and the padding.
use er_calc::requests::data::{GameData, GameDataFiles};
use er_calc::weapon::{ArchivedWeapon, Weapon};
use std::mem::{align_of_val, offset_of, size_of, size_of_val};
use std::sync::Arc;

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
    let bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&data.weapons[0]).unwrap();
    let w = rkyv::access::<rkyv::Archived<Arc<Weapon>>, rkyv::rancor::Error>(&bytes).unwrap();
    let w: &ArchivedWeapon = &**w;
    let mut rows = Vec::new();
    macro_rules! fields { ($($f:ident),*) => { $(rows.push((offset_of!(ArchivedWeapon, $f), size_of_val(&w.$f), align_of_val(&w.$f), stringify!($f)));)* } }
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
    rows.sort();
    let mut end = 0;
    let mut padding = 0;
    for (offset, size, align, name) in &rows {
        if *size == 0 {
            continue;
        }
        padding += offset - end;
        println!(
            "{offset:3} {size:3} align {align} {name}{}",
            if *offset > end {
                format!("  (+{} padding before)", offset - end)
            } else {
                String::new()
            }
        );
        end = offset + size;
    }
    let total = size_of::<ArchivedWeapon>();
    padding += total - end;
    println!("size {total}, padding {padding}");
}
