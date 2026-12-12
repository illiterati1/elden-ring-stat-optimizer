/**
 * public/game-data.rkyv (the Rust engine's game data) is committed, built from the JSON in data/game/
 * by `npm run data:rkyv`. This fails when the JSON or the archive format changed without
 * rebuilding it. Needs cargo (as `npm run wasm` and `npm run build:mcp` do).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as wasm from "../crates/er-calc-wasm/pkg/er_calc_wasm.js";
import { gameDataUrl } from "../src/app/gameDataUrl.ts";

it("public/game-data.rkyv is built from the current JSON", () => {
  const env = { ...process.env, PATH: `${join(homedir(), ".cargo", "bin")}:${process.env.PATH}` };
  const check = () => {
    try {
      return execFileSync(
        "cargo",
        ["run", "--release", "-q", "-p", "er-calc", "--bin", "build_game_data", "--", "--check", "data/game", "public/game-data.rkyv"],
        // (a timeout, so a cargo waiting on a build lock fails instead of hanging the run)
        { env, encoding: "utf8", stdio: "pipe", timeout: 280_000 },
      );
    } catch (error) {
      const { code, stderr, stdout } = error as { code?: string; stderr?: string; stdout?: string };
      if (code === "ENOENT") throw new Error("cargo needed (rustup) to check public/game-data.rkyv");
      return `${stdout ?? ""}${stderr ?? ""}FAILED`;
    }
  };
  expect(check()).not.toMatch(/FAILED/);
}, 300_000);

it("the WASM refuses bytes that aren't a game data archive", () => {
  // e.g. the page's index.html, which Cloudflare Pages serves for a missing file
  expect(() => wasm.loadGameData(new TextEncoder().encode("<!doctype html><html></html>"))).toThrow(
    /not a game data archive/,
  );
});

it("the page asks for the archive by its content hash", () => {
  // so a cached archive from another deploy never meets this build's WASM (vite.config.ts define)
  const bytes = readFileSync(new URL("../public/game-data.rkyv", import.meta.url));
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  expect(__GAME_DATA_HASH__).toBe(hash);
  expect(gameDataUrl()).toBe(`/game-data.rkyv?v=${hash}`);
});
