/**
 * Builds the MCP server (server.ts) and its optimizer worker for Node into mcp/dist, with their
 * dependencies bundled, and copies in what the package needs besides: the game data, the Rust
 * engine's WASM file (see workerScope.ts), the license, and the bundled dependencies' licenses
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
    licenses.set(key, readLicense(packageDir, license));
  }
  return licenses;
}

/** @returns a package's license files' text, or its license's name if it has none */
function readLicense(packageDir: string, license: string | undefined) {
  const files = readdirSync(packageDir).filter((file) => /^(licen[sc]e|copying)/i.test(file));
  return files.length
    ? files.map((file) => readFileSync(join(packageDir, file), "utf8").trim()).join("\n\n")
    : `License: ${license}`;
}

interface CargoPackage {
  id: string;
  name: string;
  version: string;
  license?: string;
  manifest_path: string;
  targets: { kind: string[] }[];
}

/**
 * @returns the licenses of the Rust crates compiled into the WASM file, by crate (name@version):
 * er-calc-wasm's normal dependencies, without proc macros (which only run while it's compiled)
 */
function getRustLicenses() {
  const metadata = JSON.parse(
    execFileSync(
      "cargo",
      ["metadata", "--format-version", "1", "--filter-platform", "wasm32-unknown-unknown"],
      { encoding: "utf8", maxBuffer: 64 << 20 },
    ),
  ) as {
    packages: CargoPackage[];
    workspace_members: string[];
    resolve: {
      nodes: { id: string; deps: { pkg: string; dep_kinds: { kind: string | null }[] }[] }[];
    };
  };
  const packages = new Map(metadata.packages.map((pkg) => [pkg.id, pkg]));
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const root = metadata.packages.find((pkg) => pkg.name === "er-calc-wasm")!.id;
  const licenses = new Map<string, string>();
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    const pkg = packages.get(id)!;
    if (pkg.targets.some((target) => target.kind.includes("proc-macro"))) return;
    if (!metadata.workspace_members.includes(id)) {
      licenses.set(
        `${pkg.name}@${pkg.version} (Rust)`,
        readLicense(dirname(pkg.manifest_path), pkg.license),
      );
    }
    for (const dep of nodes.get(id)!.deps) {
      if (dep.dep_kinds.some(({ kind }) => kind === null)) visit(dep.pkg);
    }
  };
  visit(root);
  return licenses;
}

/** Copies the game data, WASM file and license next to the server, and writes the bundled packages' licenses */
const packageFiles = (): Plugin => ({
  name: "mcp-package-files",
  generateBundle(_, bundle) {
    const moduleIds = Object.values(bundle).flatMap((chunk) =>
      chunk.type === "chunk" ? Object.keys(chunk.modules) : [],
    );
    const licenses = [...getThirdPartyLicenses(moduleIds), ...getRustLicenses()].sort(([a], [b]) =>
      a.localeCompare(b),
    );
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
    copyFileSync(
      "crates/er-calc-wasm/pkg/er_calc_wasm_bg.wasm",
      join(outDir, "er_calc_wasm_bg.wasm"),
    );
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
