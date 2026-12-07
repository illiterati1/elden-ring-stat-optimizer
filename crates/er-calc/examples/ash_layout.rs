//! Spike: archived layout of the ashes file's records: each field's offset, size and alignment, and
//! the padding (like moveset_layout).
//!
//! cargo run --release -p er-calc --example ash_layout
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
    layout!(AshHit, ArchivedAshHit: motion_value, rare, categories, stance_motion_value,
        status_motion_value, stance, physical_type, kind, buff_motion_value, no_two_hand_bonus);
    layout!(RareAshHit, ArchivedRareAshHit: flat, buff, correct, scaled_status, rarer);
    layout!(RarerAshHit, ArchivedRarerAshHit: influence, status, hp_damage, damage_rates, tick_interval,
        tick_duration, tick_delay, tick, fixed, critical, uncounted, not_counted);
    layout!(SkillPartTiming, ArchivedSkillPartTiming: rare, hits, hit_times, approximate, stamina, start,
        l2, r1, r2, right_hand_attack, roll, block, move_);
    layout!(RareSkillPartTiming, ArchivedRareSkillPartTiming: early_rolls, opening_hits, opening_stamina,
        no_stack, loop_, opening, hold_wait, loop_from, early_roll_stays_open);
    layout!(TimedPart, ArchivedTimedPart: range, timing, label);
    layout!(SkillHits, ArchivedSkillHits: rare, timing, main, follow_ups, weapon_buff);
    layout!(RareSkillHits, ArchivedRareSkillHits: ammo, upkeep, extra_hits, note);
    layout!(FollowUp, ArchivedFollowUp: label, note, hits, hands, button);
    layout!(Skill, ArchivedSkill: generic, classes, unique, note, label, weapon_buff);
    layout!(AshWeapon, ArchivedAshWeapon: skill, stamina_rate, critical_rate, skill_range, types, can_change);
    layout!(AshOfWar, ArchivedAshOfWar: name, mounts, affinities);
}
