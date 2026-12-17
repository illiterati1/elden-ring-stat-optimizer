/**
 * public/game-data.rkyv's URL, with its content hash, so a cached archive from another deploy is
 * never loaded into this build's WASM
 */
export const gameDataUrl = () => `/game-data.rkyv?v=${__GAME_DATA_HASH__}`;

let archive: Promise<Uint8Array> | undefined;

/**
 * public/game-data.rkyv's bytes, fetched once for the page and its workers (see workerPool.ts),
 * which would otherwise each fetch them
 * @throws (rejects) if it can't be fetched; a later call tries again
 */
export function fetchGameData(): Promise<Uint8Array> {
  archive ??= fetch(gameDataUrl()).then(async (res) => {
    if (!res.ok) throw new Error(`game-data.rkyv: ${res.status} ${res.statusText}`);
    return new Uint8Array(await res.arrayBuffer());
  });
  archive.catch(() => (archive = undefined));
  return archive;
}
