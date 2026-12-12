/**
 * The committed WASM (crates/er-calc-wasm/pkg/, which the page, the workers, the MCP server and the
 * tests run) is built from the current Rust sources: `npm run wasm` writes their hash to
 * pkg/source-hash.txt (scripts/wasm_source_hash.ts), and this recomputes it.
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { sourceHashFile, wasmSourceHash } from "../scripts/wasm_source_hash.ts";

it("crates/er-calc-wasm/pkg/ is built from the current Rust sources", () => {
  const built = readFileSync(sourceHashFile, "utf8").trim();
  expect(wasmSourceHash(), "the Rust sources changed since pkg/ was built: run npm run wasm").toBe(
    built,
  );
});
