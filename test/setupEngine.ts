/**
 * Starts the Rust engine with the game data before each test file (vitest setupFiles), as the page
 * does before rendering: modules read the game constants from it when they load. Scripts run under
 * vite-node that import app modules import this first.
 */
import { readFileSync } from "node:fs";
import { initEngineSync, loadEngineData } from "../src/engine/engine.ts";

initEngineSync(
  readFileSync(new URL("../crates/er-calc-wasm/pkg/er_calc_wasm_bg.wasm", import.meta.url)),
);
loadEngineData(readFileSync(new URL("../public/game-data.rkyv", import.meta.url)));
