/** The files in public/ the MCP server reads (loadGameData), which its build copies next to it */
export const gameDataFiles = {
  /** The game data the Rust engine reads (npm run data:rkyv) */
  archive: "game-data.rkyv",
} as const;
