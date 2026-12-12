/**
 * Saved engine outputs ("golden fixtures"): what the TS engine returned for a set of inputs, in plain
 * JSON, so the port (Rust) could be checked against it number for number, and is guarded by it.
 * The inputs are frozen; `npm run fixtures` (crates/er-calc/src/bin/update_fixtures.rs, which
 * writes records as FixtureWriter does) rewrites the outputs after an intended change.
 *
 * Files are gzipped JSON Lines. The first line is a header, `{"graphs": [...]}`; each other line is
 * one record. JSON can't hold everything the engine uses, so values are encoded:
 * - `Infinity`, `-Infinity`, `NaN` → those strings (JSON.stringify would write null)
 * - typed arrays (Float64Array etc.) → plain arrays; the engine only reads them by index
 * - `undefined` fields dropped; `undefined` in arrays → null (JSON.stringify's own behavior)
 * - weapons' calcCorrectGraphs: each curve (~150 numbers, only a dozen distinct, but repeated in
 *   every weapon) → its index in the header's `graphs`
 * - with `intern` (the request-building file): each object under a key `attack` (an attack's data,
 *   repeated in every request that uses it), each whole weapon (under `weapon`, or in a
 *   `derivedWeapons` map), and the output of an `attackData` record → its index in the header's
 *   `attacks` / `weapons`. Equal ones (by their JSON with sorted keys) share an index.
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
  private attacks: unknown[] = [];
  private attackIds = new Map<string, number>();
  private weapons: unknown[] = [];
  private weaponIds = new Map<string, number>();
  private lines: string[] = [];

  private readonly intern: boolean;

  constructor(intern = false) {
    this.intern = intern;
  }

  add(record: Record<string, unknown>) {
    const encoded = this.encode(record) as Record<string, unknown>;
    if (this.intern && record.kind === "attackData" && encoded.output) {
      encoded.output = this.internId(this.attacks, this.attackIds, encoded.output);
    }
    this.lines.push(JSON.stringify(encoded));
  }

  get size() {
    return this.lines.length;
  }

  write(url: URL) {
    mkdirSync(dirname(url.pathname), { recursive: true });
    const header = {
      graphs: this.graphs,
      ...(this.intern && { attacks: this.attacks, weapons: this.weapons }),
    };
    const text = [JSON.stringify(header), ...this.lines].join("\n") + "\n";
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

  private internId(list: unknown[], ids: Map<string, number>, encoded: unknown) {
    const key = canonical(encoded);
    let id = ids.get(key);
    if (id === undefined) {
      id = list.length;
      list.push(encoded);
      ids.set(key, id);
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
        if (this.intern && (k === "attack" || k === "weapon") && typeof v === "number") {
          throw new Error(`A number under ${k} would read back as an interned one`);
        }
        if (key === "calcCorrectGraphs") out[k] = this.graphId(v as number[]);
        else if (this.intern && key === "derivedWeapons") {
          out[k] = this.internId(this.weapons, this.weaponIds, this.encode(v));
        } else if (this.intern && v !== null && typeof v === "object" && !Array.isArray(v)) {
          const kind = k === "attack" ? "attack" : k === "weapon" ? "weapon" : undefined;
          out[k] = !kind
            ? this.encode(v, k)
            : kind === "attack"
            ? this.internId(this.attacks, this.attackIds, this.encode(v))
            : this.internId(this.weapons, this.weaponIds, this.encode(v));
        } else out[k] = this.encode(v, k);
      }
      return out;
    }
    // Maps, Sets, functions, class instances: not plain data, so a port couldn't read them
    throw new Error(`Can't save ${Object.prototype.toString.call(value)} at ${key}`);
  }
}

/** @returns the value as JSON with its keys sorted, to tell equal values apart from different ones */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/** @returns the file's records, decoded back into the values the engine takes */
export function readFixtures<T = Record<string, unknown>>(url: URL): T[] {
  const [header, ...lines] = gunzipSync(readFileSync(url)).toString("utf8").trimEnd().split("\n");
  const { graphs, attacks, weapons } = JSON.parse(header) as {
    graphs: number[][];
    attacks?: unknown[];
    weapons?: unknown[];
  };
  // Interned objects, decoded once and shared by the records that use them (don't change them)
  const decodedAttacks: unknown[] = [];
  const decodedWeapons: unknown[] = [];
  const intern = (list: unknown[] | undefined, cache: unknown[], id: number) =>
    (cache[id] ??= decode(list![id]));
  const decode = (value: unknown, key?: string, parent?: string): unknown => {
    if (typeof value === "string") return value in nonFinite ? nonFinite[value] : value;
    if (Array.isArray(value)) return value.map((x) => decode(x));
    if (typeof value === "number" && attacks && key === "attack") {
      return intern(attacks, decodedAttacks, value);
    }
    if (typeof value === "number" && weapons && (key === "weapon" || parent === "derivedWeapons")) {
      return intern(weapons, decodedWeapons, value);
    }
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        out[k] = key === "calcCorrectGraphs" ? graphs[v as number] : decode(v, k, key);
      }
      return out;
    }
    return value;
  };
  return lines.map((line) => {
    const record = JSON.parse(line) as Record<string, unknown>;
    const output = record.kind === "attackData" && typeof record.output === "number" && attacks;
    const decoded = decode(record) as Record<string, unknown>;
    if (output) decoded.output = intern(attacks, decodedAttacks, record.output as number);
    return decoded as T;
  });
}

/**
 * @param tolerance how far apart (relative) numbers can be and still count as equal, e.g. 1e-9 for
 * another language's results, where `pow` etc. can differ in the last bit (whole numbers expected
 * must match exactly)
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
  // Whole numbers (rounded damage, levels, runes, …) match exactly, as in the Rust tests' differences
  const close =
    typeof expected === "number" &&
    typeof actual === "number" &&
    !Number.isInteger(expected) &&
    Math.abs(expected - actual) <= tolerance * Math.max(Math.abs(expected), Math.abs(actual));
  return expected === actual || close
    ? []
    : [`${path}  expected=${JSON.stringify(expected)}  actual=${JSON.stringify(actual)}`];
}

/** The fixture files */
export const fixtureFiles = {
  /** getWeaponAttack: one record per weapon, `{label, weapon, cases: [{request, result}]}` */
  calculator: new URL("calculator.jsonl.gz", fixturesDir),
  /** optimizeBuild on generated requests, `{label, request, result}` */
  optimizer: new URL("optimizer.jsonl.gz", fixturesDir),
  /** optimizeBuild calls the TS optimizer.test.ts made, `{label, request, result}` */
  optimizerTests: new URL("optimizer-tests.jsonl.gz", fixturesDir),
  /** The app's request building, `{label, kind, input, output}` (test/requestFixtures.ts) */
  requests: new URL("requests.jsonl.gz", fixturesDir),
};
