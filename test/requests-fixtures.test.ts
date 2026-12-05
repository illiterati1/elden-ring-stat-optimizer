/**
 * The saved request-building outputs (fixtures/requests.jsonl.gz, test/requestFixtures.ts) still match
 * the TS, run on the saved inputs, and cover every kind of request. After an intended change,
 * regenerate them with `npm run fixtures`.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { FixtureWriter, differences, fixtureFiles, readFixtures } from "./fixtures.ts";
import {
  Lookup,
  computeRequestOutput,
  readGameData,
  type RequestKind,
  type RequestRecord,
} from "./requestFixtures.ts";

const encoder = new FixtureWriter();
const lookup = new Lookup(readGameData(new URL("../public/", import.meta.url)));
let records: RequestRecord[];

beforeAll(() => {
  records = readFixtures<RequestRecord>(fixtureFiles.requests);
});

const kinds: RequestKind[] = [
  "weapons",
  "attackData",
  "ammoWeapon",
  "buffEffects",
  "ashAttacks",
  "ashAttack",
  "weaponRequests",
  "appRequests",
];

describe("saved request building", () => {
  for (const kind of kinds) {
    it(`${kind} matches the TS`, () => {
      const ofKind = records.filter((record) => record.kind === kind);
      expect(ofKind.length).toBeGreaterThan(0);
      const found: string[] = [];
      for (const { label, input, output } of ofKind) {
        const actual = computeRequestOutput(kind, input, lookup);
        for (const difference of differences(encoder.encode(output), encoder.encode(actual))) {
          found.push(`${label}  ${difference}`);
        }
        if (found.length >= 20) break;
      }
      expect(found).toEqual([]);
    }, 600_000);
  }

  it("has no errors saved, and every input is a name, not a weapon", () => {
    expect(records.filter((record) => record.output?.error)).toEqual([]);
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
