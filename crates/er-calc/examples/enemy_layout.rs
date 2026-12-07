//! Spike: archived layout of the enemies file's records: each field's offset, size and alignment, and
//! the padding (like moveset_layout).
//!
//! cargo run --release -p er-calc --example enemy_layout
use er_calc::requests::data::*;
use std::mem::{align_of, offset_of, size_of};

/// Size and alignment of a field's archived type, from a pointer to it (never read)
fn size_align<T>(_: *const T) -> (usize, usize) {
    (size_of::<T>(), align_of::<T>())
}

macro_rules! layout {
    ($t:ty, $archived:ty: $($f:ident),*) => {{
        let mut rows = Vec::new();
        let base = std::mem::MaybeUninit::<$archived>::uninit();
        let p = base.as_ptr();
        $(
            // SAFETY: only the field's address is taken, nothing is read
            let (size, align) = size_align(unsafe { std::ptr::addr_of!((*p).$f) });
            rows.push((offset_of!($archived, $f), size, align, stringify!($f)));
        )*
        rows.sort();
        let total = size_of::<$archived>();
        println!("{} {} B, align {}", stringify!($t), total, align_of::<$archived>());
        let mut end = 0;
        let mut padding = 0;
        for (offset, size, align, name) in &rows {
            if *size == 0 { continue; }
            padding += offset - end;
            let gap = if *offset > end { format!("  (+{} padding before)", offset - end) } else { String::new() };
            println!("  {offset:3} {size:3} align {align} {name}{gap}");
            end = offset + size;
        }
        padding += total - end;
        println!("  padding {padding}\n");
    }};
}

fn main() {
    layout!(Enemy, ArchivedEnemy: rare, hp, ng_plus, name, defense, negation, stance, npc_param_ids,
        ripostes, types, role);
    layout!(StoredNgPlus, er_calc::archive::ArchivedStoredNgPlus: hp, radahn_hp_rate, defense);
    layout!(RareEnemy, ArchivedRareEnemy: stance_damage_rate, weak_part_damage_rate, hp_burn_damage_rate,
        critical_effects, stance_note, riposte_notes);
    layout!(EnemyArea, ArchivedEnemyArea: name, region, enemies, defense, ng_plus_defense, dlc);
}
