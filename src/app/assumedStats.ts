import { allAttributes, type Attributes } from "../calculator/attributes.ts";
import type { BuildRequest } from "../optimizer/build.ts";
import type { Stats } from "../optimizer/startingClasses.ts";
import { getCharacterLevel } from "../engine/engine.ts";

/** A request worked out with these stats instead of optimized */
export function withAssumedStats(request: BuildRequest, stats: Stats): BuildRequest {
  return {
    ...request,
    startLevel: getCharacterLevel(stats),
    attributes: Object.fromEntries(
      allAttributes.map((attribute) => [attribute, stats[attribute]]),
    ) as Attributes,
    fixedAttributes: true,
  };
}
