//! The stat calculator's engine, ported from the TS in `src/calculator` and `src/optimizer` (all
//! but worker.ts so far). Types deserialize from the same JSON / JS values the TS engine takes, field names and all, so a
//! request can be handed to either. `fixtures/` holds the TS engine's outputs; `tests/golden.rs`
//! checks this crate against them.

mod keyed;
pub mod archive;

pub mod attack_power;
pub mod attributes;
pub mod calculator;
pub mod js;
pub mod optimizer;
pub mod requests;
pub mod weapon;

pub use attack_power::{AttackPowerType, ByType};
pub use attributes::{Attribute, Attributes, ByAttribute};
pub use calculator::{get_weapon_attack, CalcError, WeaponAttackOptions, WeaponAttackResult};
pub use weapon::Weapon;
