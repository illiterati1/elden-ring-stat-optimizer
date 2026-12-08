//! public/game-data.rkyv: every game data file in one archive, behind a 16-byte header

use indexmap::IndexMap;

use super::data::{AmmoGroup, Ashes, Buff, EnemiesFile, GameData, MovesetsFile, WeaponsFile};
use crate::calculator::CalcError;

/// The first 8 bytes of game-data.rkyv
pub const GAME_DATA_MAGIC: [u8; 8] = *b"ERCALC\0\0";

/// The archive layout this build reads. Bump it whenever any archived type changes, so a cached
/// older file is refused with a clear message instead of failing validation.
pub const GAME_DATA_FORMAT: u32 = 1;

/// Header: magic, format (u32 little endian), 4 zero bytes; keeps the archive 16-byte aligned
const HEADER_LEN: usize = 16;

/// Everything in game-data.rkyv
#[derive(rkyv::Archive, rkyv::Serialize, rkyv::Deserialize, Debug)]
pub(crate) struct GameDataArchive {
    pub weapons: WeaponsFile,
    pub movesets: MovesetsFile,
    pub buffs: Vec<Buff>,
    pub ammo: Vec<AmmoGroup>,
    pub ashes: Ashes,
    pub buffable: IndexMap<String, Vec<i8>>,
    pub enemies: EnemiesFile,
}

impl GameDataArchive {
    /// The archive of this game data (a copy of it)
    pub(crate) fn new(data: &GameData) -> Result<Self, CalcError> {
        Ok(GameDataArchive {
            weapons: WeaponsFile::new(data.calc_correct_graphs.clone(), data.weapons.clone())?,
            movesets: data.movesets.clone(),
            buffs: data.buffs.clone(),
            ammo: data.ammo.clone(),
            ashes: data.ashes.clone(),
            buffable: data.buffable.clone(),
            enemies: data.enemies.clone(),
        })
    }
}

/// The archive's bytes behind the header
pub(crate) fn with_header(archive: &GameDataArchive) -> Result<Vec<u8>, CalcError> {
    let body = rkyv::to_bytes::<rkyv::rancor::BoxedError>(archive)
        .map_err(|e| CalcError(format!("game-data.rkyv: {e}")))?;
    let mut bytes = Vec::with_capacity(HEADER_LEN + body.len());
    bytes.extend_from_slice(&GAME_DATA_MAGIC);
    bytes.extend_from_slice(&GAME_DATA_FORMAT.to_le_bytes());
    bytes.extend_from_slice(&[0; 4]);
    bytes.extend_from_slice(&body);
    Ok(bytes)
}

/// game-data.rkyv's bytes for this game data
pub fn write_game_data(data: &GameData) -> Result<Vec<u8>, CalcError> {
    with_header(&GameDataArchive::new(data)?)
}

impl GameData {
    /// Reads game-data.rkyv (bytes at any alignment), refusing other files, other formats, bytes
    /// that aren't an archive and indexes out of their tables
    pub fn from_archive(bytes: &[u8]) -> Result<GameData, CalcError> {
        if bytes.len() < HEADER_LEN || bytes[..8] != GAME_DATA_MAGIC {
            return Err(CalcError(
                "game-data.rkyv: not a game data archive".to_string(),
            ));
        }
        let format = u32::from_le_bytes(bytes[8..12].try_into().expect("4 bytes"));
        if format != GAME_DATA_FORMAT {
            return Err(CalcError(format!(
                "game-data.rkyv is format {format}, this build reads format {GAME_DATA_FORMAT}"
            )));
        }
        let mut aligned = rkyv::util::AlignedVec::<16>::with_capacity(bytes.len() - HEADER_LEN);
        aligned.extend_from_slice(&bytes[HEADER_LEN..]);
        let archive = rkyv::from_bytes::<GameDataArchive, rkyv::rancor::BoxedError>(&aligned)
            .map_err(|e| CalcError(format!("game-data.rkyv: {e}")))?;
        fn bad(part: &'static str) -> impl Fn(super::data::BadIndex) -> CalcError {
            move |e| CalcError(format!("game-data.rkyv ({part}): {e}"))
        }
        archive.movesets.check_indices().map_err(bad("movesets"))?;
        archive.ashes.check_indices().map_err(bad("ashes"))?;
        archive.enemies.check_indices().map_err(bad("enemies"))?;
        let calc_correct_graphs = archive.weapons.calc_correct_graphs.clone();
        GameData::from_parts(
            archive.weapons.into_weapons()?,
            calc_correct_graphs,
            archive.movesets,
            archive.buffs,
            archive.ammo,
            archive.ashes,
            archive.buffable,
            archive.enemies,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::requests::{GameData, GameDataFiles};
    use std::sync::OnceLock;

    fn data() -> &'static GameData {
        static DATA: OnceLock<GameData> = OnceLock::new();
        DATA.get_or_init(|| {
            let read = |file: &str| {
                std::fs::read_to_string(format!(
                    "{}/../../public/{file}",
                    env!("CARGO_MANIFEST_DIR")
                ))
                .unwrap()
            };
            GameData::from_json(&GameDataFiles {
                regulation: read("regulation-vanilla-v1.17.js"),
                movesets: read("movesets.json"),
                buffs: read("buffs.json"),
                ammo: read("ammo.json"),
                ashes: read("ashes.json"),
                buffable: read("buffable.json"),
                enemies: read("enemies.json"),
            })
            .unwrap()
        })
    }

    fn bytes() -> &'static [u8] {
        static BYTES: OnceLock<Vec<u8>> = OnceLock::new();
        BYTES.get_or_init(|| write_game_data(data()).unwrap())
    }

    fn refusal(bytes: &[u8]) -> String {
        match GameData::from_archive(bytes) {
            Ok(_) => panic!("loaded, but should be refused"),
            Err(e) => e.0,
        }
    }

    #[test]
    fn archive_reads_back_as_from_json() {
        let loaded = GameData::from_archive(bytes()).unwrap();
        assert!(format!("{loaded:?}") == format!("{:?}", data()));
    }

    #[test]
    fn archive_refuses_other_bytes() {
        for other in [
            &b"<!doctype html><html><head></head></html>"[..],
            b"",
            b"ERCALC\0\0\x01\0",
        ] {
            let e = refusal(other);
            assert!(e.contains("not a game data archive"), "{e}");
        }
    }

    #[test]
    fn archive_refuses_other_format() {
        let mut other = bytes().to_vec();
        other[8..12].copy_from_slice(&(GAME_DATA_FORMAT + 1).to_le_bytes());
        let e = refusal(&other);
        assert!(
            e.contains("game-data.rkyv is format 2, this build reads format 1"),
            "{e}"
        );
    }

    #[test]
    fn archive_reads_unaligned_bytes() {
        let mut shifted = vec![0u8];
        shifted.extend_from_slice(bytes());
        let loaded = GameData::from_archive(&shifted[1..]).unwrap();
        assert!(format!("{loaded:?}") == format!("{:?}", data()));
    }

    #[test]
    fn archive_refuses_bad_indices() {
        let mut archive = GameDataArchive::new(data()).unwrap();
        archive.movesets.weapons[0].one_handed_attacks[0].hits = u16::MAX;
        let e = refusal(&with_header(&archive).unwrap());
        assert!(e.contains("movesets") && e.contains("out of range"), "{e}");
    }
}
