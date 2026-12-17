import { useEffect, useState } from "react";
import { loadRustRequests } from "./rustRequests.ts";
import { fetchGameData } from "./gameDataUrl.ts";

let rustRequestsPromise: Promise<void> | undefined;

/**
 * Starts the WASM on the main thread with public/game-data.rkyv (the TS code fetches its own JSON),
 * once
 */
function loadPageRustRequests() {
  rustRequestsPromise ??= fetchGameData().then((archive) => loadRustRequests(archive));
  rustRequestsPromise.catch(() => (rustRequestsPromise = undefined));
  return rustRequestsPromise;
}

/**
 * Whether the Rust engine can build requests on the page (RustRequestBuilder) yet, and why not if
 * it failed to load
 */
export default function useRustRequests() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error>();
  useEffect(() => {
    let current = true;
    loadPageRustRequests()
      .then(() => current && setLoading(false))
      .catch((error: unknown) => {
        if (current) setError(error instanceof Error ? error : new Error(String(error)));
      });
    return () => {
      current = false;
    };
  }, []);
  return { loading, error };
}
