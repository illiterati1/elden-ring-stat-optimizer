/**
 * The hash of the Rust sources the WASM in crates/er-calc-wasm/pkg/ is built from (every
 * `crates/**\/*.rs`, `crates/*\/Cargo.toml` and `Cargo.lock`, by path): `npm run wasm` writes it to
 * `pkg/source-hash.txt`, and test/wasm-pkg.test.ts checks the committed pkg/ was built from the
 * current sources. Run directly, writes the file.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
export const sourceHashFile = new URL("crates/er-calc-wasm/pkg/source-hash.txt", root);

/** @returns the sources' paths from the repository's root, sorted */
function sourcePaths(): string[] {
  const paths = ["Cargo.lock"];
  for (const entry of readdirSync(new URL("crates/", root), {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const path = `${entry.parentPath}/${entry.name}`
      .slice(fileURLToPath(root).length)
      .replaceAll("\\", "/");
    const depth = path.split("/").length;
    if (path.endsWith(".rs") || (entry.name === "Cargo.toml" && depth === 3)) paths.push(path);
  }
  return paths.sort();
}

/** @returns the sha256 of the sources (each one's path, length and bytes) */
export function wasmSourceHash(): string {
  const hash = createHash("sha256");
  for (const path of sourcePaths()) {
    const bytes = readFileSync(new URL(path, root));
    hash.update(`${path}\n${bytes.length}\n`);
    hash.update(bytes);
  }
  return hash.digest("hex");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(sourceHashFile, `${wasmSourceHash()}\n`);
}
