/**
 * Setup file (test/record.config.ts) that records each optimizeBuild call optimizer.test.ts makes,
 * with its result, to fixtures/optimizer-tests.jsonl.gz (see test/fixtures.ts). Calls with their own
 * curve finder aren't recorded, since the result depends on it.
 */
import { afterAll, expect, vi } from "vitest";
import { FixtureWriter, fixtureFiles } from "./fixtures.ts";

const writer = new FixtureWriter();
const callsPerTest = new Map<string, number>();

vi.mock("../src/optimizer/build.ts", async (importOriginal) => {
  const build = await importOriginal<typeof import("../src/optimizer/build.ts")>();
  const optimizeBuild: typeof build.optimizeBuild = (request, findCurve) => {
    const result = build.optimizeBuild(request, findCurve);
    if (!findCurve) {
      const test = expect.getState().currentTestName ?? "(outside a test)";
      const call = (callsPerTest.get(test) ?? 0) + 1;
      callsPerTest.set(test, call);
      writer.add({
        label: `${test} #${call}`,
        request: build.withUsedLevelsOnly(request),
        result,
      });
    }
    return result;
  };
  return { ...build, optimizeBuild };
});

afterAll(() => {
  writer.write(fixtureFiles.optimizerTests);
  console.log(`optimizer tests: ${writer.size} requests`);
});
