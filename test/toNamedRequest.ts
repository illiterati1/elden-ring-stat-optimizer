import type { BuildRequest as WeaponRequest } from "../src/optimizer/build.ts";
import type { BuildRequest } from "../src/engine/types.ts";

/**
 * A TS request (with whole weapons, e.g. a fixture's) as the engine takes them: its weapons by
 * name, which it looks up in its own game data
 */
export function toNamedRequest(request: WeaponRequest): BuildRequest {
  const { weapon, offhand, catalyst, ...rest } = request;
  const named: BuildRequest = { ...rest, weapon: weapon.name };
  if (offhand) named.offhand = { ...offhand, weapon: offhand.weapon.name };
  if (catalyst) named.catalyst = catalyst.name;
  return named;
}
