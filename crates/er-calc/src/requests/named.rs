//! Requests with their weapons by name, as request building gives them and the page sends them to
//! the workers, which look the weapons up in their own game data

use super::{find_weapon, GameData};
use crate::calculator::CalcError;
use crate::optimizer::build::{BuildRequest, WeaponRef};
use crate::Weapon;

/// A request whose weapon, off hand weapon and catalyst are names (TS `RawRequest`)
pub type NamedBuildRequest = BuildRequest<WeaponRef>;

/// The weapon a name stands for: the game data's, or a ranged weapon with its ammunition, e.g.
/// "Longbow (Arrow)" (find_weapon)
pub fn resolve_weapon(data: &GameData, name: &str) -> Result<Weapon, CalcError> {
    find_weapon(data, name)
        .map(|found| Weapon::clone(&found.weapon))
        .ok_or_else(|| CalcError(format!("no weapon named {name}")))
}

impl NamedBuildRequest {
    /// The request with the weapons its names stand for
    pub fn resolve(self, data: &GameData) -> Result<BuildRequest, CalcError> {
        self.map_weapons(|WeaponRef(name)| resolve_weapon(data, &name))
    }
}
