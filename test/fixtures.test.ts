/**
 * The saved engine outputs (test/fixtures.ts) still match the TS engine, run on the saved inputs:
 * proves the files hold everything a port needs, and guards against unintended changes. After an
 * intended change, regenerate them with `npm run fixtures`.
 */
import { describe, expect, it } from "vitest";
import getWeaponAttack, { type Weapon } from "../src/calculator/calculator.ts";
import { optimizeBuild, type BuildRequest } from "../src/optimizer/build.ts";
import { FixtureWriter, fixtureFiles, readFixtures } from "./fixtures.ts";

const encoder = new FixtureWriter();

/** @returns each path where the two encoded values differ, `path  saved=…  now=…` */
function differences(saved: unknown, now: unknown, path = ""): string[] {
  if (saved && now && typeof saved === "object" && typeof now === "object") {
    const keys = new Set([...Object.keys(saved), ...Object.keys(now)]);
    return [...keys].flatMap((key) =>
      differences(
        (saved as Record<string, unknown>)[key],
        (now as Record<string, unknown>)[key],
        `${path}.${key}`,
      ),
    );
  }
  return saved === now
    ? []
    : [`${path}  saved=${JSON.stringify(saved)}  now=${JSON.stringify(now)}`];
}

/** Checks every record, listing the first differences found */
function check<T extends { label: string }>(records: T[], compare: (record: T) => string[]) {
  expect(records.length).toBeGreaterThan(0);
  const found: string[] = [];
  for (const record of records) {
    for (const difference of compare(record)) found.push(`${record.label}  ${difference}`);
    if (found.length >= 20) break;
  }
  expect(found).toEqual([]);
}

type BuildRecord = { label: string; request: BuildRequest; result: unknown };

const compareBuild = ({ request, result }: BuildRecord) =>
  differences(encoder.encode(result), encoder.encode(optimizeBuild(request)));

describe("saved outputs", () => {
  it("getWeaponAttack", () => {
    type Record = {
      label: string;
      weapon: Weapon;
      cases: { request: Omit<Parameters<typeof getWeaponAttack>[0], "weapon">; result: unknown }[];
    };
    check(readFixtures<Record>(fixtureFiles.calculator), ({ weapon, cases }) =>
      cases.flatMap(({ request, result }, i) =>
        differences(
          encoder.encode(result),
          encoder.encode(getWeaponAttack({ weapon, ...request })),
          `[${i}]`,
        ),
      ),
    );
  });

  it("optimizeBuild on generated requests", () => {
    check(readFixtures<BuildRecord>(fixtureFiles.optimizer), compareBuild);
  }, 120_000);

  it("optimizeBuild on optimizer.test.ts's requests", () => {
    check(readFixtures<BuildRecord>(fixtureFiles.optimizerTests), compareBuild);
  }, 120_000);
});
