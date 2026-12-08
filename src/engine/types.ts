/**
 * Types of what crosses the boundary with the Rust engine
 */
import type { BuildRequest as WeaponRequest } from "../optimizer/build.ts";

/**
 * A request to optimize, as Rust builds it and the workers take it: its weapon, off hand weapon and
 * catalyst by name (a ranged weapon's with its ammunition's label, e.g. "Longbow (Arrow)"), which
 * the engine looks up in its own game data
 */
export type BuildRequest = Omit<WeaponRequest, "weapon" | "offhand" | "catalyst"> & {
  weapon: string;
  offhand?: Omit<NonNullable<WeaponRequest["offhand"]>, "weapon"> & { weapon: string };
  catalyst?: string;
};
