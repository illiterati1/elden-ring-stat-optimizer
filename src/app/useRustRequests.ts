import { useEffect, useState } from "react";
import { loadRustRequests } from "./rustRequests.ts";

let rustRequestsPromise: Promise<void> | undefined;

/**
 * public/game-data.rkyv's URL, with its content hash, so a cached archive from another deploy is
 * never loaded into this build's WASM
 */
export const gameDataUrl = () => `/game-data.rkyv?v=${__GAME_DATA_HASH__}`;

/**
 * Starts the WASM on the main thread with public/game-data.rkyv (the TS code fetches its own JSON),
 * once
 */
function loadPageRustRequests() {
  rustRequestsPromise ??= fetch(gameDataUrl())
    .then((res) => {
      if (!res.ok) throw new Error(`game-data.rkyv: ${res.status} ${res.statusText}`);
      return res.arrayBuffer();
    })
    .then((bytes) => loadRustRequests(new Uint8Array(bytes)));
  rustRequestsPromise.catch(() => (rustRequestsPromise = undefined));
  return rustRequestsPromise;
}

/**
 * Whether the Rust engine can build requests on the page (RustRequestBuilder) yet, and why not if
 * it failed to load
 * @param enabled false to load nothing (the TS engine builds the requests)
 */
export default function useRustRequests(enabled: boolean) {
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<Error>();
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    loadPageRustRequests()
      .then(() => current && setLoading(false))
      .catch((error: unknown) => {
        if (current) setError(error instanceof Error ? error : new Error(String(error)));
      });
    return () => {
      current = false;
    };
  }, [enabled]);
  return { loading, error };
}
