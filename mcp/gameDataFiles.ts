/** The files in public/ the MCP server reads (loadGameData), which its build copies next to it */
export const gameDataFiles = {
  weapons: "regulation-vanilla-v1.17.js",
  buffs: "buffs.json",
  ammo: "ammo.json",
  ashes: "ashes.json",
  enemyAreas: "enemies.json",
  movesets: "movesets.json",
  buffable: "buffable.json",
  /** The Rust engine's copy of the files above (npm run data:rkyv) */
  archive: "game-data.rkyv",
} as const;
