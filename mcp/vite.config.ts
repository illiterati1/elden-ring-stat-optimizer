/**
 * Builds the MCP server (server.ts) and its optimizer worker for Node into mcp/dist, with their
 * dependencies bundled, and copies in what the package needs besides: the game data, the license,
 * and the bundled dependencies' licenses
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";
import { gameDataFiles } from "./gameDataFiles.ts";

const outDir = "mcp/dist";

/** @returns the bundled packages' licenses, by package (name@version) */
function getThirdPartyLicenses(moduleIds: Iterable<string>) {
  const licenses = new Map<string, string>();
  for (const id of moduleIds) {
    // (virtual modules, e.g. CommonJS helpers, start with \0)
    if (id.startsWith("\0")) continue;
    const match = /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(id);
    if (!match) continue;
    const packageDir = match[1];
    const { name, version, license } = JSON.parse(
      readFileSync(join(packageDir, "package.json"), "utf8"),
    );
    const key = `${name}@${version}`;
    if (licenses.has(key)) continue;
    const file = readdirSync(packageDir).find((file) => /^(licen[sc]e|copying)/i.test(file));
    licenses.set(
      key,
      file ? readFileSync(join(packageDir, file), "utf8").trim() : `License: ${license}`,
    );
  }
  return licenses;
}

/** Copies the game data and license next to the server, and writes the bundled packages' licenses */
const packageFiles = (): Plugin => ({
  name: "mcp-package-files",
  generateBundle(_, bundle) {
    const moduleIds = Object.values(bundle).flatMap((chunk) =>
      chunk.type === "chunk" ? Object.keys(chunk.modules) : [],
    );
    const licenses = [...getThirdPartyLicenses(moduleIds)].sort(([a], [b]) => a.localeCompare(b));
    this.emitFile({
      type: "asset",
      fileName: "THIRD_PARTY_LICENSES.txt",
      source: licenses.map(([key, text]) => `${key}\n\n${text}\n`).join(`\n${"-".repeat(80)}\n\n`),
    });
  },
  writeBundle() {
    mkdirSync(join(outDir, "data"), { recursive: true });
    for (const file of Object.values(gameDataFiles)) {
      copyFileSync(join("public", file), join(outDir, "data", file));
    }
    copyFileSync("LICENSE", join(outDir, "LICENSE"));
  },
});

export default defineConfig({
  publicDir: false,
  plugins: [packageFiles()],
  ssr: { noExternal: true },
  build: {
    ssr: true,
    outDir,
    emptyOutDir: true,
    target: "node22",
    rollupOptions: {
      input: { server: "mcp/server.ts", optimizerWorker: "mcp/optimizerWorker.ts" },
      output: {
        format: "es",
        entryFileNames: "[name].js",
        // (run as the package's command)
        banner: (chunk) => (chunk.name === "server" ? "#!/usr/bin/env node" : ""),
      },
    },
  },
});
