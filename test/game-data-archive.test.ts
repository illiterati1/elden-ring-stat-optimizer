/**
 * public/game-data.rkyv (the Rust engine's game data) is committed, built from the JSON in public/
 * by `npm run data:rkyv`. This fails when the JSON or the archive format changed without
 * rebuilding it. Needs cargo (as `npm run wasm` and `npm run build:mcp` do).
 */
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("public/game-data.rkyv is built from the current JSON", () => {
  const env = { ...process.env, PATH: `${join(homedir(), ".cargo", "bin")}:${process.env.PATH}` };
  const check = () => {
    try {
      return execFileSync(
        "cargo",
        ["run", "--release", "-q", "-p", "er-calc", "--bin", "build_game_data", "--", "--check", "public"],
        { env, encoding: "utf8", stdio: "pipe" },
      );
    } catch (error) {
      const { code, stderr, stdout } = error as { code?: string; stderr?: string; stdout?: string };
      if (code === "ENOENT") throw new Error("cargo needed (rustup) to check public/game-data.rkyv");
      return `${stdout ?? ""}${stderr ?? ""}FAILED`;
    }
  };
  expect(check()).not.toMatch(/FAILED/);
}, 300_000);
