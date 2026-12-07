//! Spike: archived layout of the movesets file's records: each field's offset, size and alignment,
//! and the padding (like weapon_layout).
//!
//! cargo run --release -p er-calc --example moveset_layout
use er_calc::archive::{ArchivedStoredRareStepTiming, ArchivedStoredStepTiming};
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
    layout!(MovesetHit, ArchivedMovesetHit: motion_value, categories, own_attack, stance_motion_value,
        judge, status_motion_value, physical_type, kind, buff_motion_value, no_two_hand_bonus);
    layout!(HitOwnAttack, ArchivedHitOwnAttack: flat, correct);
    // StepTiming is archived as a StoredStepTiming
    layout!(StepTiming, ArchivedStoredStepTiming: rare, hits, right_hand_attack, left_hand_attack, quick_l2,
        l2, roll, block, move_, jump, cancels, stamina, left_stamina);
    layout!(StoredRareStepTiming, ArchivedStoredRareStepTiming: rare, landing);
    layout!(RareStepTiming, ArchivedRareStepTiming: start, end, sweet_spot);
    layout!(Landing, ArchivedLanding: right_hand_attack, roll, block, move_, jump);
    layout!(Attack, ArchivedAttack: name, hits, timing);
    layout!(LeftHandRow, ArchivedLeftHandRow: judge, stance_motion_value, motion_value, stamina, physical_type);
    layout!(PooledMoveset, ArchivedPooledMoveset: stance, affinity_stance, stamina_rate,
        one_handed_attacks, two_handed_attacks, left_hand_rows, physical_type, one_handed);
}
