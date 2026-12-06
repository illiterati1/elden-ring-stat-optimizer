import { useEffect, useState } from "react";
import { loadRustRequests } from "./rustRequests.ts";
import { loadAmmoText } from "./useAmmo.ts";
import { loadAshesText } from "./useAshes.ts";
import { loadBuffableText } from "./useBuffable.ts";
import { loadBuffsText } from "./useBuffs.ts";
import { loadEnemiesText } from "./useEnemies.ts";
import { loadMovesetsText } from "./useMovesets.ts";
import { loadWeaponsText } from "./useWeapons.ts";

let rustRequestsPromise: Promise<void> | undefined;

/**
 * Starts the WASM on the main thread with the game data files' texts (the same fetches the page's
 * own data comes from), once
 */
function loadPageRustRequests() {
  rustRequestsPromise ??= Promise.all([
    loadWeaponsText(),
    loadMovesetsText(),
    loadBuffsText(),
    loadAmmoText(),
    loadAshesText(),
    loadBuffableText(),
    loadEnemiesText(),
  ]).then(([regulation, movesets, buffs, ammo, ashes, buffable, enemies]) =>
    loadRustRequests({ regulation, movesets, buffs, ammo, ashes, buffable, enemies }),
  );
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
