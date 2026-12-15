/**
 * Share links: a scenario's settings that aren't the defaults, as readable query parameters, e.g.
 * ?v=1&class=Samurai&weapons=Uchigatana;Moonveil&enemy.area=Stormveil+Castle. Nested settings have
 * dotted names, and lists are joined with ";" (no name has one, which a test checks).
 */
import { useEffect, useRef, useState } from "react";
import type { UpdateAppState } from "./useAppState.ts";
import {
  fromScenario,
  getScenarioDefaults,
  legacySettings,
  listItemType,
  scenarioSchema,
  type Scenario,
  type ScenarioData,
} from "./scenario.ts";

/** The link format's version, the v parameter, so later formats can still read these links */
export const linkVersion = "1";

/** Parameters that aren't part of the scenario, kept in the address when a link is opened */
const otherParams = new Set(["debug", "engine"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Escapes a value, but keeps it readable: spaces as "+", and ":", "/" and "," as they are */
function escapeValue(value: string) {
  return encodeURIComponent(value)
    .replace(/%20/g, "+")
    .replace(/%3A/g, ":")
    .replace(/%2F/g, "/")
    .replace(/%2C/g, ",");
}

/** @returns each setting's escaped value, by its dotted name */
function flatten(value: unknown, path = "", result = new Map<string, string>()) {
  if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      flatten(child, path ? `${path}.${key}` : key, result);
    }
  } else if (Array.isArray(value)) {
    result.set(path, value.map((item) => escapeValue(String(item))).join(";"));
  } else if (value !== undefined) {
    result.set(path, escapeValue(String(value)));
  }
  return result;
}

/** @returns the query string (without "?") of a scenario's settings that aren't the defaults */
export function getScenarioQuery(scenario: Scenario) {
  const defaults = flatten(getScenarioDefaults(scenario.class));
  const params = [`v=${linkVersion}`];
  for (const [key, value] of flatten(scenario)) {
    if (defaults.get(key) !== value) params.push(`${key}=${value}`);
  }
  return params.join("&");
}

/** @returns a link that opens the scenario on this page */
export function getScenarioLink(scenario: Scenario) {
  return `${window.location.origin}${window.location.pathname}?${getScenarioQuery(scenario)}`;
}

function parseValue(text: string, schemaValue: unknown): unknown {
  const trimmed = text.trim();
  if (typeof schemaValue === "number") return trimmed === "" ? NaN : Number(trimmed);
  if (typeof schemaValue === "boolean") {
    const lower = trimmed.toLowerCase();
    return lower === "true" || lower === "1"
      ? true
      : lower === "false" || lower === "0"
      ? false
      : text;
  }
  return text;
}

/**
 * @param search a page address's query string
 * @returns the scenario in it (its settings with the types the schema gives them, to be checked by
 * fromScenario), and the parameters that couldn't be read, or null if it has no scenario
 */
export function readScenarioQuery(search: string): { scenario: unknown; errors: string[] } | null {
  const params = new URLSearchParams(search);
  const version = params.get("v");
  if (version == null) return null;

  const errors: string[] = [];
  if (version !== linkVersion) errors.push(`Unknown link version: ${version}`);
  const scenario: Record<string, unknown> = {};
  for (const [name, text] of params) {
    if (name === "v" || otherParams.has(name) || legacySettings.has(name)) continue;
    const keys = name.split(".");
    let schemaValue: unknown = scenarioSchema;
    for (const key of keys) {
      schemaValue =
        isObject(schemaValue) && Object.hasOwn(schemaValue, key) ? schemaValue[key] : undefined;
    }
    if (schemaValue === undefined || isObject(schemaValue)) {
      errors.push(`Unknown setting: ${name}`);
      continue;
    }

    let parent = scenario;
    for (const key of keys.slice(0, -1)) {
      parent[key] ??= {};
      parent = parent[key] as Record<string, unknown>;
    }
    parent[keys[keys.length - 1]] = Array.isArray(schemaValue)
      ? text
          .split(";")
          .filter((item) => item.trim() !== "")
          .map((item) => parseValue(item, listItemType(schemaValue) === "number" ? 0 : ""))
      : parseValue(text, schemaValue);
  }
  return { scenario, errors };
}

/** Takes the scenario out of the page's address, so reloading doesn't open the link again */
export function removeScenarioQuery() {
  const url = new URL(window.location.href);
  for (const name of [...url.searchParams.keys()]) {
    if (!otherParams.has(name)) url.searchParams.delete(name);
  }
  window.history.replaceState(window.history.state, "", url);
}

/**
 * Opens the link the page was opened with, if any: its scenario replaces the settings it sets
 * (once the game data its names are looked up in has loaded)
 * @param data the game data names are looked up in, once loaded
 * @param loadError why the game data couldn't be loaded, if it couldn't
 * @returns what in the link couldn't be read, if anything, and a function to dismiss it
 */
export function useScenarioLink(
  updateAppState: UpdateAppState,
  data: ScenarioData | undefined,
  loadError: Error | undefined,
) {
  const [errors, setErrors] = useState<string[]>([]);
  // (read on the first render: the address loses it right after)
  const [link] = useState(() => readScenarioQuery(window.location.search));
  const opened = useRef(false);
  useEffect(() => {
    if (link) removeScenarioQuery();
  }, [link]);
  useEffect(() => {
    if (!link || opened.current) return;
    if (loadError) {
      opened.current = true;
      setErrors([`Couldn't load the game data: ${loadError.message}`]);
    } else if (data) {
      opened.current = true;
      const { settings, errors } = fromScenario(link.scenario, data);
      updateAppState(settings);
      setErrors([...link.errors, ...errors]);
    }
  }, [link, data, loadError, updateAppState]);
  return { errors, dismissErrors: () => setErrors([]) };
}
