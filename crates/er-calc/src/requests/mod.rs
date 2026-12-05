//! ← src/app (request building): the game data files, and (later) the attacks and requests the page
//! builds from them for the optimizer

pub mod ammo;
pub mod ashes;
pub mod buffs;
pub mod data;
pub mod enemies;
pub mod movesets;
pub mod ranged;
pub mod regulation;

pub use data::{GameData, GameDataFiles};
pub use regulation::{decode_regulation_data, EncodedRegulationData};
