// https://vitejs.dev/config/
import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react-swc";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * public/game-data.rkyv's content hash: the page fetches the archive with it in the URL, so a
 * browser never pairs a cached archive from another deploy with this build's WASM
 */
const gameDataHash = createHash("sha256")
  .update(readFileSync(new URL("public/game-data.rkyv", import.meta.url)))
  .digest("hex")
  .slice(0, 16);

export default defineConfig({
  plugins: [react()],
  define: { __GAME_DATA_HASH__: JSON.stringify(gameDataHash) },
  build: {
    outDir: "build",
    rollupOptions: {
      output: {
        // Libraries rarely change, so keep them in their own chunk that stays cached between deploys
        manualChunks: {
          vendor: [
            "react",
            "react-dom",
            "@mui/material",
            "@mui/system",
            "@emotion/react",
            "@emotion/styled",
          ],
        },
      },
    },
  },
  worker: {
    format: "es",
  },
  test: {
    // Agents' worktrees under .claude/ hold copies of the tests
    exclude: [...configDefaults.exclude, ".claude/**"],
    // (the engine starts before any module reads the game constants from it)
    setupFiles: ["test/setupEngine.ts"],
  },
  server: {
    // Listen on all interfaces so other computers on the network can open the dev server
    host: true,
    // File change notifications are unreliable on WSL, so poll for changes instead
    watch: { usePolling: true, interval: 300 },
  },
});
