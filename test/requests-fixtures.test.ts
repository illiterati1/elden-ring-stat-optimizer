/**
 * The Rust engine through the WASM (as the page runs it) gives the saved request-building outputs
 * (fixtures/requests.jsonl.gz, test/requestFixtures.ts) on the saved inputs, and they cover every
 * kind of request. After an intended change, rewrite the outputs with `npm run fixtures`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { differences, fixtureFiles, readFixtures } from "./fixtures.ts";
import { RequestOutputs, type RequestKind, type RequestRecord } from "./requestFixtures.ts";

/** Rust and V8 can differ in the last bit of e.g. `pow` */
const tolerance = 1e-9;

/**
 * @returns the value as JSON gives it, but with non-finite numbers as strings (as the files hold
 * them) and typed arrays as arrays: undefined fields are dropped, so a field only one side has,
 * even as null, still differs. (Not FixtureWriter's encoding: it interns calcCorrectGraphs by exact
 * value, and the Rust decoder's graphs can differ from the TS's in the last bit.)
 */
const encode = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (_, v: unknown) =>
      typeof v === "number" && !Number.isFinite(v)
        ? String(v)
        : ArrayBuffer.isView(v)
        ? Array.from(v as Float64Array)
        : v,
    ),
  );

let records: RequestRecord[];
let outputs: RequestOutputs;

beforeAll(() => {
  records = readFixtures<RequestRecord>(fixtureFiles.requests);
  outputs = new RequestOutputs(records);
});

afterAll(() => outputs.free());

const kinds: [kind: RequestKind, minimum: number][] = [
  ["weapons", 1],
  ["attackData", 29_000],
  ["ammoWeapon", 500],
  ["buffEffects", 1_000],
  ["ashAttacks", 100_000],
  ["ashAttack", 800],
  ["weaponRequests", 5_046],
  ["appRequests", 2_827],
  ["enemySettings", 10_000],
  ["buffPairs", 100],
  ["pickers", 2_827],
  ["chainLimits", 5_000],
  ["constants", 900],
  ["pageData", 3_000],
];

/** @returns the record of a kind with this label */
const record = (kind: RequestKind, label: string) =>
  records.find((candidate) => candidate.kind === kind && candidate.label === label)!;

describe("saved request building", () => {
  for (const [kind, minimum] of kinds) {
    it(`${kind} matches the saved outputs`, () => {
      const ofKind = records.filter((record) => record.kind === kind);
      expect(ofKind.length).toBeGreaterThanOrEqual(minimum);
      const found: string[] = [];
      let differing = 0;
      for (const { label, input, output } of ofKind) {
        const recordDifferences = differences(
          encode(output),
          encode(outputs.output(kind, input, output)),
          "",
          tolerance,
        );
        if (recordDifferences.length) differing++;
        found.push(...recordDifferences.slice(0, 20 - found.length).map((d) => `${label}  ${d}`));
      }
      expect(found, `${differing} of ${ofKind.length} ${kind} records differ`).toEqual([]);
    }, 600_000);
  }

  it("keeps the key order saved states and the pickers read (constants, weapon skills)", () => {
    const keyOrder = (value: object) => Object.keys(value);
    const constants = record("constants", "constants");
    const actual = outputs.output("constants", constants.input) as typeof constants.output;
    for (const key of ["startingClasses", "attackTimingNotes"]) {
      expect(keyOrder(actual[key]), key).toEqual(keyOrder(constants.output[key]));
    }
    const skills = record("pageData", "pageData weaponSkills");
    expect(keyOrder(outputs.output("pageData", skills.input) as object)).toEqual(
      keyOrder(skills.output),
    );
  });

  it("has no errors saved but above NG+7, and every input is a name, not a weapon", () => {
    expect(
      records
        .filter((record) => record.output?.error)
        .map(({ label, output }) => [label.replace(/^(\S+).*( NG\+\d)$/, "$1$2"), output.error]),
    ).toEqual([
      ["enemySettings NG+8", expect.stringMatching(/^Cannot read properties of undefined/)],
      ["enemySettings NG+8", expect.stringMatching(/^Cannot read properties of undefined/)],
    ]);
    for (const { input } of records) expect(typeof (input.weapon ?? "")).toBe("string");
  });

  it("covers every kind of request", () => {
    const appRecords = records.filter((record) => record.kind === "appRequests");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const requests: any[] = appRecords.flatMap((record) => record.output.requests);
    expect(requests.some((request) => request.unavailableReason)).toBe(true);
    expect(appRecords.some((record) => record.output.movesetsMissing)).toBe(true);
    for (const key of ["offhand", "catalyst", "skillVariant", "buffNote", "row"]) {
      expect(
        requests.some((request) => request[key] != null),
        key,
      ).toBe(true);
    }
    // Ranged weapons with ammunition are saved whole, since they aren't in the game data
    expect(
      appRecords.some((record) => Object.keys(record.output.derivedWeapons ?? {}).length > 0),
    ).toBe(true);
    expect(new Set(requests.map((request) => request.objective)).size).toBeGreaterThan(2);
  });
});
