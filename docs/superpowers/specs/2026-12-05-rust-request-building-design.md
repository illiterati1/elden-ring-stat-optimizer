# Rust port, part 2: request building in Rust (project 1 of 3)

## Intent

The calculator and optimizer already run in Rust (crates/er-calc, WASM in the app's workers and the
MCP server). The next goal is **one copy of the game rules, in Rust**: the code that turns the app's
settings and the game data into optimizer requests moves to Rust, then the data is loaded with rkyv,
and then the TS versions are deleted. The reasons are interest in Rust and type safety (serde-checked
data and types instead of TS objects), not speed. Speed and memory are bonuses only.

This came out of the conversation on 2026-12-05. The overall direction ("WASM everywhere") was chosen
there: the page also loads the WASM and asks Rust for anything with logic in it, so the rules don't
exist twice.

## The three projects (agreed order)

1. **Request building in Rust, still reading JSON** (this document). Matches the TS output exactly,
   checked against saved outputs. The page, workers and MCP server switch to it.
2. **rkyv data files.** A Rust tool turns the current JSON and the regulation file into `.rkyv` files,
   committed like `crates/er-calc-wasm/pkg/`. The JSON stays the source the extract scripts write. A
   diff script proves no data is lost (see `scripts/diff_data.py` for the habit).
3. **Delete the TS data and request code.** The page uses the summaries and calls from project 1's
   API. Ask before deleting anything (standing rule for this port).

Projects 2 and 3 get their own designs later. This document covers project 1 only, but it must not
choose anything that blocks them (see Constraints).

## Goals (project 1)

- Port to `crates/er-calc` (new module, e.g. `src/requests/`):
  - `src/app/appRequests.ts` (`getAppRequests` and its steps)
  - `src/app/weaponRequests.ts` (`getWeaponRequestBuilder`, `getTableRequests`, `getBuffSelection`,
    `withAssumedStats`, labels, grips, powerstance rules)
  - `src/app/useMovesets.ts` (everything but the React hook: `getAttackData`, step times, chain
    limits, bow/crossbow/jump shot timing, stamina, `canTwoHand`, `withOffhandRows`, …)
  - `src/app/useAshes.ts` (everything but the React hook: skill attacks, chains, follow-ups, choices)
  - the logic the above calls in `useBuffs.ts`, `useAmmo.ts`, `useEnemies.ts`, `useBuffable.ts`,
    `filters.ts` (`passesFilters`) and `regulationData.ts` (`decodeRegulationData`)
- Expose from `crates/er-calc-wasm`:
  - loading the game data once (from the same JSON text the page already fetches, plus the
    regulation file)
  - `getAppRequests(state)` → the same output as the TS (`requests`, `movesetsMissing`, `plan`)
  - the single-weapon request builder used for pinned rows (`getWeaponRequests(weapon, attack, pin)`
    in `App.tsx:635`)
  - the smaller calls the page makes for its pickers (attack choices, ash choices, can-two-hand),
    so project 3 has them ready. The page may keep using the TS versions of these during project 1.
- Switch the page (`App.tsx`), the MCP server (`mcp/host.ts`) and WebMCP to the Rust request builder.
  Keep a TS fallback behind the existing `?engine=ts` flag while both exist.
- Save fixtures of the TS output and match them exactly (golden test, native Rust and live WASM),
  following what was done for the calculator and optimizer (`test/fixtures.ts`,
  `crates/er-calc/tests/golden.rs`, `test/wasm.test.ts`).

## Non-goals (project 1)

- rkyv (project 2). Data is parsed from JSON with serde in this project.
- Deleting TS code (project 3).
- Workers building their own requests, or getting small requests instead of whole weapons. That
  needs the data in the workers, which is cheap only after rkyv. Workers keep getting `BuildRequest`s
  as now.
- Porting React components, `scenario.ts` (share links), `saveImport.ts`, `pins.ts` UI logic, or
  results/table code. They stay TS and call Rust where they need rules.
- Leptos.
- Changing any result. If the Rust output differs from the TS, the Rust is wrong, even when the TS
  looks like a bug. TS bugs found along the way get noted and fixed separately, in both.

## Anti-goals (would make it a failure even if it works)

- The page gets slower to respond to setting changes, e.g. because every change rebuilds all
  requests and reruns the optimizer where the TS's step-by-step memos didn't.
- A second copy of rules appears (Rust and TS disagreeing with no test that would notice).
- Requests differ in ways the fixtures don't cover (e.g. only the default state tested).

## Constraints

- **Exact match.** Same rules as the earlier steps: floats within 1e-9 relative, displayed whole
  numbers exact, same order of requests (ties in the optimizer depend on order). Use `js_round` etc.
  from `crates/er-calc/src/js.rs`. Keep iteration order (Vec / IndexMap, never HashMap order).
- **Read-only data.** Project 2 maps rkyv data read-only. So the Rust data types must not be mutated
  after loading: in particular movesets keep their pool indexes and look moves up through the pool,
  instead of expanding them in place the way `expandMovesets` does.
- **Request identity on the page.** `useBuildResults` reruns the optimizer when the `requests` array
  is a new array (`resultRequests === requests`), and `workerPool.ts` keys results by request object
  (WeakMaps). The TS gets stable identity from memoizing each step in `App.tsx` (`useStableObject`,
  `useMemo`). The Rust call returns new objects every time, so the page must hand on the previous
  array (and previous request objects) when nothing changed, e.g. by memoizing the call on the state
  fields it reads and comparing the output by value or by a key per request. Changing a setting that
  doesn't affect requests (view settings, a filter that removes nothing) must not rerun the
  optimizer.
- **Main-thread WASM is synchronous.** The page loads the WASM and game data once at startup
  (alongside the fetches it already does) and then calls Rust synchronously from React memos. No
  async in render paths.
- **Deploy.** Cloudflare Pages has no Rust: `crates/er-calc-wasm/pkg/` stays committed and must be
  rebuilt (`npm run wasm`) before committing. `test/wasm.test.ts` catches a stale package.
- **MCP package** must keep working from `npm pack` (smoke client recipe in memory).
- Error behavior: where the TS throws, Rust returns `Result` and the WASM shim throws a JS error with
  the same message, as the optimizer port did.

## Approaches

How the page talks to Rust (the choice for all three projects):

1. **Rust owns the data and hands the page plain summaries (chosen).** WASM on the page too. At
   startup the page gets plain lists for the UI (in project 3; in project 1 it keeps its own JSON).
   Anything with logic is a synchronous call: requests, choices, filters, attack steps. React keeps
   ordinary objects; the rules live only in Rust.
2. *Every read is a WASM call.* One source for everything, but thousands of tiny boundary crossings
   during renders, and awkward to memoize. Rejected.
3. *A data worker on the page.* Keeps the page light, but every choice and filter becomes async,
   which ripples through all the UI. Rejected.

Scope (chosen in conversation): "WASM everywhere" (page + workers + MCP on one Rust copy), over
"workers only" (page keeps TS data code for the UI, so the logic exists twice).

## Testing

- **Fixtures (TS output, saved once):** `getAppRequests` on
  - the app states of `test/heavy-compare.test.ts` group 3 (~14k buff-combination states) or a
    deterministic sample of them,
  - the states behind the Ashes of War block of `src/optimizer/optimizer.test.ts` (426 tests built
    with `useAshes` → `optimizeBuild`),
  - `weaponRequests.test.ts` inputs, and the default state,
  - a set of single-weapon builder calls (pinned rows: each attack kind incl. ashes, powerstance,
    ammo, offhand, two-handing).
  Same storage style as `fixtures/*.jsonl.gz` (deterministic, regenerated by a script, a vitest that
  fails on any change). Requests contain whole weapons, so intern them by name in a header the way
  `calcCorrectGraphs` are interned, or the files get large.
- **Golden test** in Rust (native) and a live TS-vs-WASM compare in vitest, both zero differences.
- **End to end:** the heavy compare (`HEAVY=1`), the browser engine check
  (`~/.cache/claude-browser-check/engine.mjs`), `npm run perf`, and the MCP smoke client on a packed
  install.
- The existing TS tests (`optimizer.test.ts` Ashes of War block, `weaponRequests.test.ts`) keep
  running against the TS in project 1. Moving them to run through WASM belongs to project 3.

## Decided by you

- **"Slower" means two things, both measured** (2026-12-05). (a) No extra optimizer runs or renders: `npm run
  perf` render counts must not rise. (b) Time from a setting change to updated requests: time one
  `getAppRequests` call on the heaviest state the perf script uses. If it stays under one frame
  (~16 ms), a single call memoized on the state fields it reads is enough. If not, Rust caches its
  intermediate steps itself (keyed by the inputs of each step), keeping the API one call.
  The API doesn't become many page-memoized steps either way.
- **Output shape: weapons by reference** (2026-12-05). Rust returns requests with the weapon as a
  key (its name), not a whole weapon object, and a thin TS shim joins each with the page's own
  `Weapon` object (the name map at `App.tsx:592`) before the requests go anywhere. Reasons: the Rust
  `Weapon` (`crates/er-calc/src/weapon.rs`) drops TS-only fields (`weaponName`, `affinityId`,
  `variant`, `url`, …), whole weapons are most of a request's size, and nothing on the page depends
  on weapon object identity (`workerPool.ts:278`, `results.ts:12` and `worker.ts:51` all key by
  `weapon.name`). "Exact match" compares the joined requests, so the fixtures compare whole requests
  as the TS makes them. In project 3 the shim joins with the page's weapon summaries instead, and
  the workers look weapons up in their own data.
- **Derived weapons are returned whole (option a, 2026-12-05).** Weapons made during request
  building, currently the bow/crossbow + ammunition weapons from `useAmmo.ts` (`getAmmoWeapon`,
  renamed `"<bow> (<ammo>)"`), aren't in the page's name map. Rust returns them in full in a side
  table (`derivedWeapons`: name → weapon) next to the requests, and the shim looks there when a name
  isn't in the page's map. The Rust `Weapon` gains the ammo fields (`ammoOffhandMultipliers`,
  `ammoStance`, `ammoStamina`, `ammoNames`, `ammoShots`, `ammoPhysicalType`) and whatever TS-only
  fields the page shows for these rows (copied from the base weapon), so the joined objects match the
  TS ones exactly. Rejected: referring to them as base name + ammo group and rebuilding them in TS,
  which keeps the ammo rules in TS.
- **Temporary cost is fine:** during project 1 the page may hold both the TS data and a parsed Rust
  copy (plus the WASM on the main thread), costing some memory and startup time, until projects 2
  and 3 remove the TS copy. A plain serde parse at startup is acceptable.
- **The `flinch-column` branch** (touches `useMovesets.ts`, `useAshes.ts`, `useEnemies.ts`,
  `build.ts`, data builders): port from main now; the flinch work is merged later and makes its
  changes in Rust too (2026-12-05). Its new hit/attack fields must be added to the Rust structs,
  since Rust silently drops unknown fields.

## Plan

`docs/superpowers/plans/2026-12-05-rust-request-building.md`

## Left to the builder

- Module layout inside `crates/er-calc` and the Rust type design (as long as data types stay
  read-only after load).
- How state crosses the boundary (serde of `AppState` subset vs. a Rust `AppState` struct with
  tsify types) and how request identity is kept on the page, within the constraint above.
- Order of porting inside the project (e.g. movesets and timing first, then ashes, then the request
  builders), and how many commits.
- Whether WebMCP and MCP switch in the same commit as the page.
- Fixture sampling sizes, as long as every attack kind, Ash of War path, and buff combination group
  is represented.
