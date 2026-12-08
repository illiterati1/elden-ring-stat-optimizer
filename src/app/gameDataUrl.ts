/**
 * public/game-data.rkyv's URL, with its content hash, so a cached archive from another deploy is
 * never loaded into this build's WASM
 */
export const gameDataUrl = () => `/game-data.rkyv?v=${__GAME_DATA_HASH__}`;
