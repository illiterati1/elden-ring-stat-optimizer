/**
 * Saved engine outputs ("golden fixtures"): what the TS engine returns for a set of inputs, in plain
 * JSON, so a port (Rust) can be checked against it number for number and later guarded by it.
 *
 * Files are gzipped JSON Lines. The first line is a header, `{"graphs": [...]}`; each other line is
 * one record. JSON can't hold everything the engine uses, so values are encoded:
 * - `Infinity`, `-Infinity`, `NaN` → those strings (JSON.stringify would write null)
 * - typed arrays (Float64Array etc.) → plain arrays; the engine only reads them by index
 * - `undefined` fields dropped; `undefined` in arrays → null (JSON.stringify's own behavior)
 * - weapons' calcCorrectGraphs: each curve (~150 numbers, only a dozen distinct, but repeated in
 *   every weapon) → its index in the header's `graphs`
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

export const fixturesDir = new URL("../fixtures/", import.meta.url);

const nonFinite: Record<string, number> = {
  Infinity: Infinity,
  "-Infinity": -Infinity,
  NaN: NaN,
};

/** Collects the files' records, interning calcCorrectGraphs curves as it encodes them */
export class FixtureWriter {
  private graphs: number[][] = [];
  private graphIds = new Map<string, number>();
  private lines: string[] = [];

  add(record: Record<string, unknown>) {
    this.lines.push(JSON.stringify(this.encode(record)));
  }

  get size() {
    return this.lines.length;
  }

  write(url: URL) {
    mkdirSync(dirname(url.pathname), { recursive: true });
    const text = [JSON.stringify({ graphs: this.graphs }), ...this.lines].join("\n") + "\n";
    writeFileSync(url, gzipSync(text, { level: 9 }));
  }

  private graphId(graph: readonly number[]) {
    const key = graph.join(",");
    let id = this.graphIds.get(key);
    if (id === undefined) {
      id = this.graphs.length;
      this.graphs.push(Array.from(graph));
      this.graphIds.set(key, id);
    }
    return id;
  }

  /** @returns the value as plain JSON (see the file's comment) */
  encode(value: unknown, key?: string): unknown {
    if (typeof value === "number") {
      return Number.isFinite(value) ? value : String(value);
    }
    if (value === null || typeof value === "string" || typeof value === "boolean") return value;
    if (value === undefined) return null;
    if (ArrayBuffer.isView(value)) {
      return Array.from(value as unknown as ArrayLike<number>, (x) => this.encode(x));
    }
    if (Array.isArray(value)) return value.map((x) => this.encode(x));
    const prototype = typeof value === "object" && Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        if (v === undefined) continue;
        out[k] = key === "calcCorrectGraphs" ? this.graphId(v as number[]) : this.encode(v, k);
      }
      return out;
    }
    // Maps, Sets, functions, class instances: not plain data, so a port couldn't read them
    throw new Error(`Can't save ${Object.prototype.toString.call(value)} at ${key}`);
  }
}

/** @returns the file's records, decoded back into the values the engine takes */
export function readFixtures<T = Record<string, unknown>>(url: URL): T[] {
  const [header, ...lines] = gunzipSync(readFileSync(url)).toString("utf8").trimEnd().split("\n");
  const { graphs } = JSON.parse(header) as { graphs: number[][] };
  const decode = (value: unknown, key?: string): unknown => {
    if (typeof value === "string") return value in nonFinite ? nonFinite[value] : value;
    if (Array.isArray(value)) return value.map((x) => decode(x));
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = key === "calcCorrectGraphs" ? graphs[v as number] : decode(v, k);
      }
      return out;
    }
    return value;
  };
  return lines.map((line) => decode(JSON.parse(line)) as T);
}

/**
 * @param tolerance how far apart (relative) numbers can be and still count as equal, e.g. 1e-9 for
 * another language's results, where `pow` etc. can differ in the last bit
 * @returns each path where the two encoded values differ, `path  expected=…  actual=…`
 */
export function differences(
  expected: unknown,
  actual: unknown,
  path = "",
  tolerance = 0,
): string[] {
  if (expected && actual && typeof expected === "object" && typeof actual === "object") {
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    return [...keys].flatMap((key) =>
      differences(
        (expected as Record<string, unknown>)[key],
        (actual as Record<string, unknown>)[key],
        `${path}.${key}`,
        tolerance,
      ),
    );
  }
  const close =
    typeof expected === "number" &&
    typeof actual === "number" &&
    Math.abs(expected - actual) <= tolerance * Math.max(Math.abs(expected), Math.abs(actual));
  return expected === actual || close
    ? []
    : [`${path}  expected=${JSON.stringify(expected)}  actual=${JSON.stringify(actual)}`];
}

/** The fixture files */
export const fixtureFiles = {
  /** getWeaponAttack: one record per weapon, `{label, weapon, cases: [{request, result}]}` */
  calculator: new URL("calculator.jsonl.gz", fixturesDir),
  /** optimizeBuild on generated requests (test/cases.ts), `{label, request, result}` */
  optimizer: new URL("optimizer.jsonl.gz", fixturesDir),
  /** optimizeBuild calls made by optimizer.test.ts, `{label, request, result}` */
  optimizerTests: new URL("optimizer-tests.jsonl.gz", fixturesDir),
};
