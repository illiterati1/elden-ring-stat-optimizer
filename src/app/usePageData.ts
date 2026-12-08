import { useMemo } from "react";
import useRustRequests from "./useRustRequests.ts";
import { getPageData, type PageData } from "../engine/pageData.ts";
import { debug } from "./uiUtils.ts";

/**
 * The engine's lists of the game data the page shows (weapons, buffs, ammunition, Ashes of War and
 * enemies), once it has loaded the game data, and why not if that failed
 */
export default function usePageData(): { data?: PageData; loading: boolean; error?: Error } {
  const { loading, error } = useRustRequests();
  // (getPageData keeps one for each debug setting, so every component gets the same lists)
  const data = useMemo(() => (loading || error ? undefined : getPageData(debug)), [loading, error]);
  return { data, loading, error };
}
