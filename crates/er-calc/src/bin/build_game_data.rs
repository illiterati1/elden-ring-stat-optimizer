//! Writes `<public dir>/game-data.rkyv` from the game data JSON there (`npm run data:rkyv`), and
//! refuses an archive that doesn't read back as the JSON does.
//!
//! `build_game_data --check <public dir>`: writes nothing; exits 1 if the committed archive isn't
//! what a fresh build gives (JSON or archive format changed without rebuilding).

use std::path::Path;
use std::process::ExitCode;

use er_calc::requests::archive_file::write_game_data;
use er_calc::requests::{GameData, GameDataFiles};

fn read(dir: &Path, file: &str) -> Result<String, String> {
    let path = dir.join(file);
    std::fs::read_to_string(&path).map_err(|e| format!("{}: {e}", path.display()))
}

fn build(dir: &Path) -> Result<Vec<u8>, String> {
    // The files mcp/gameDataFiles.ts lists
    let files = GameDataFiles {
        regulation: read(dir, "regulation-vanilla-v1.17.js")?,
        movesets: read(dir, "movesets.json")?,
        buffs: read(dir, "buffs.json")?,
        ammo: read(dir, "ammo.json")?,
        ashes: read(dir, "ashes.json")?,
        buffable: read(dir, "buffable.json")?,
        enemies: read(dir, "enemies.json")?,
    };
    let data = GameData::from_json(&files).map_err(|e| e.0)?;
    let bytes = write_game_data(&data).map_err(|e| e.0)?;
    let loaded = GameData::from_archive(&bytes).map_err(|e| e.0)?;
    if format!("{loaded:?}") != format!("{data:?}") {
        return Err("game-data.rkyv doesn't read back as the JSON does".to_string());
    }
    Ok(bytes)
}

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (check, dir) = match args.as_slice() {
        [flag, dir] if flag == "--check" => (true, dir),
        [dir] => (false, dir),
        _ => return Err("usage: build_game_data [--check] <public dir>".to_string()),
    };
    let dir = Path::new(dir);
    let bytes = build(dir)?;
    let path = dir.join("game-data.rkyv");
    if check {
        let committed = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        if committed != bytes {
            return Err(format!("{} is out of date: run npm run data:rkyv", path.display()));
        }
    } else {
        std::fs::write(&path, &bytes).map_err(|e| format!("{}: {e}", path.display()))?;
        println!("{}: {} bytes", path.display(), bytes.len());
    }
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
