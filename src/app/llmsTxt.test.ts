import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeRegulationData } from "../regulationData.ts";
import { fromScenario, type ScenarioData } from "./scenario.ts";
import { readScenarioQuery } from "./scenarioLink.ts";

const readPublic = (file: string) =>
  readFileSync(new URL(`../../public/${file}`, import.meta.url), "utf8");
const readJson = (file: string) => JSON.parse(readPublic(file));

const data: ScenarioData = {
  weapons: decodeRegulationData(readJson("regulation-vanilla-v1.17.js")),
  buffs: readJson("buffs.json").buffs,
  ammo: readJson("ammo.json"),
  ashes: readJson("ashes.json"),
  enemyAreas: readJson("enemies.json").areas,
};

const llmsTxt = readPublic("llms.txt");
const site = "https://elden-ring-stat-optimizer.pages.dev/";

/** @returns what couldn't be read of a link's settings */
function getLinkErrors(query: string) {
  const link = readScenarioQuery(query)!;
  return [...link.errors, ...fromScenario(link.scenario, data).errors];
}

describe("llms.txt", () => {
  const links = [...llmsTxt.matchAll(/https:\/\/\S+\?v=1\S*/g)].map(([link]) => link);

  it.each(links)("has an example link that opens without errors: %s", (link) => {
    expect(link.startsWith(`${site}?`)).toBe(true);
    expect(getLinkErrors(link.slice(link.indexOf("?")))).toEqual([]);
  });

  it("has example links", () => expect(links.length).toBeGreaterThanOrEqual(3));

  it("lists only settings links take", () => {
    const settings = [...llmsTxt.matchAll(/^- `([^`]+)`(?:, `([^`]+)`)*/gm)].flatMap(([line]) =>
      [...line.matchAll(/`([^`]+)`/g)].map(([, name]) => name.replace("<stat>", "dex")),
    );
    expect(settings.length).toBeGreaterThan(15);
    const query = `?v=1&${settings.map((name) => `${name}=`).join("&")}`;
    expect(readScenarioQuery(query)!.errors).toEqual([]);
  });
});
