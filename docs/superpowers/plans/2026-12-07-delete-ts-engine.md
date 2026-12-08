# Delete the TS Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The game rules exist only in Rust: the page, workers, MCP server, scripts and tests use
`crates/er-calc` through the WASM (or natively), and the TS engine, data and request code is deleted.

**Architecture:** First add WASM exports and switch callers (fallback removal, workers by name,
constants, page data lists, UI), then move tests to the engine, then delete. A typed facade
`src/engine/` (engine calls, constants, page data, hand-written types) is the only TS that talks
to `pkg/`. Workers load `game-data.rkyv` themselves and get requests with weapons by name.

**Tech Stack:** Rust (er-calc, wasm-bindgen, serde), TypeScript/React/vitest, Vite, Playwright checks.

**Spec:** `docs/superpowers/specs/2026-12-07-delete-ts-engine-design.md` (symbol map and test
coverage table there). Background: `2026-12-05-rust-request-building-design.md`,
`2026-12-07-rkyv-data-files-design.md`.

## Global Constraints

- Branch `rust-port`. One commit per task (more if a task says so). Don't push. Don't switch branches.
- Every commit: `npx vitest run` green, `cargo test` green, the app works.
- Exact behavior: no result changes. Any fixture difference is a bug; never run the fixture
  updater to make a test pass.
- Cargo isn't on the non-interactive PATH: `export PATH="$HOME/.cargo/bin:$PATH"` in each Bash call.
- Never run `cargo fmt` on `crates/er-calc` (not fmt-clean); format only lines you touch.
- After any Rust change: `npm run wasm` (rebuilds committed `pkg/`). After JSON data changes:
  `npm run data:rkyv`.
- Request identity on the page: `StableRequests`/`StableRequestsById` in `src/app/rustRequests.ts`
  keep request objects and arrays while values are equal; `npm run perf` render counts must not rise.
- WASM on the main thread is synchronous after load; no async in render paths.
- MCP package keeps working from `npm pack` (smoke client: memory `mcp-smoke-client.md`).
- Rust error → WASM throws a JS error with the same message the TS threw.
- Page checks: `~/.cache/claude-browser-check/engine.mjs` (Task 1 turns it into a snapshot
  compare), `npm run perf` for tasks touching the page.

## Review Focus

1. Saved localStorage states and share links name buffs, enemies, ammo and Ashes of War by key:
   Rust's keys must equal the old TS keys exactly, or old links silently drop settings
   (Task 4 test, Task 11 record kinds).
2. The WASM fails to load (network error, stale cache): the page must show its load error, not a
   blank page, now that rendering waits for it (Task 3 browser check with the `.wasm` route aborted).
3. A pinned or table ranged weapon with ammunition (`"Longbow (Arrow)"`) must resolve by name in the
   workers and on the page, and a request posted before a worker's data finished loading must wait,
   not fail (Task 2 tests).
4. The debug Training Dummy area (`debug` in uiUtils): picking it must still set the enemy
   settings once its data lives in Rust (Task 4 test).
5. The packed MCP install: its workers now need `game-data.rkyv` next to them (Task 2 and 5
   smoke runs).

---

### Task 1: Drop the `?engine=ts` fallback

Fresh implementer.

**Files:**
- Modify: `src/app/App.tsx` (remove `useRustEngine` branches: `getWeaponRequests`,
  `tsTableRequests`, `tsRequests`, `tsFindPinWeapon`, `requestBuilderInputs` and memos that only
  fed them), `src/app/workerPool.ts` (`useRustEngine`, worker always named `"rust"`),
  `src/optimizer/worker.ts` (TS path, `curveCache`, `getCacheKey`; always load Rust),
  `src/app/useRustRequests.ts` (no `enabled` argument), `scripts/perf.mjs` (`--engine`),
  `mcp/host.test.ts` (stub evaluator calls the WASM `optimizeBuild` instead of TS)
- Modify: `src/optimizer/optimizer.test.ts` "worker" describe (line ~23491): delete it; port
  "keys cached curves by what optimizeBuild changes in the weapon" to a `#[test]` in
  `crates/er-calc/src/optimizer/curve_cache.rs` unless an existing Rust test covers the same case
  (say which in the commit message)
- Modify (outside repo): `~/.cache/claude-browser-check/engine.mjs`: `node engine.mjs <port>
  --save <file>` writes rows, chart paths, console errors; `--compare <file>` diffs against it

- [ ] Before editing: start `npx vite --port 5181 --strictPort` on the current HEAD, run
  `engine.mjs 5181 --save /tmp/engine-before.json` (and `heavy`). Keep these files for later tasks.
- [ ] Make the edits; `npx tsc -b` clean, `npx eslint .` clean.
- [ ] Run `npx vitest run`, `cargo test` (with the PATH export). Expected: all pass.
- [ ] `engine.mjs 5181 --compare /tmp/engine-before.json`: zero differences, no console errors.
- [ ] `npm run perf` without `--engine`: "No regressions".
- [ ] Commit: "Drop the ?engine=ts fallback: page and workers always run Rust".

### Task 2: Workers resolve weapons by name from their own game data

Builds on Task 1 (same implementer may continue).

**Files:**
- Modify: `crates/er-calc/src/optimizer/build/mod.rs` or new `crates/er-calc/src/requests/named.rs`:
  `NamedBuildRequest` (a `BuildRequest` whose `weapon`, `offhand.weapon`, `catalyst` are names,
  i.e. the shape of `RawRequest` in `src/app/rustRequests.ts`) and
  `fn resolve(self, data: &GameData) -> Result<BuildRequest, CalcError>` using
  `er_calc::requests::find_weapon` ("no weapon named X" error)
- Modify: `crates/er-calc-wasm/src/lib.rs`: `optimizeBuildCached(request)` and `dpsCurves(requests)`
  take named requests (game data must be loaded: else throw "game data not loaded"); new
  `optimizeBuildNamed(request)` for the page's `getAttackSteps`; `optimizeBuild` (whole weapons)
  stays for fixture tests
- Modify: `src/optimizer/worker.ts`: load the archive before the first request is answered (page:
  fetch `gameDataUrl()`; Node: global `rustGameData` bytes). Messages arriving meanwhile wait on
  the same promise.
- Modify: `mcp/workerScope.ts` (set `rustGameData` from `./data/game-data.rkyv`, the path
  `mcp/vite.config.ts` already copies), `src/app/workerPool.ts` (post `toNamedRequest(request)`:
  weapon objects → their `name`; drop `withUsedLevelsOnly`; `getAttackSteps` calls
  `engine.optimizeBuildNamed`)
- Test: `src/app/workerPool.test.ts` (posted requests hold names), Rust test in
  `crates/er-calc/tests/requests.rs`: for every saved `appRequests` record, each request's names
  resolve to `data.weapon(name)` or, for ammo names, a weapon equal to the record's
  `derivedWeapons` entry; an unknown name gives "no weapon named X"

- [ ] Write the Rust test `named_requests_resolve_to_the_saved_weapons`; run
  `cargo test -p er-calc --test requests named_requests` → fails (no `resolve`).
- [ ] Implement `resolve`; test passes.
- [ ] WASM exports, `npm run wasm`; worker, workerPool, MCP scope.
- [ ] New `test/named-requests.test.ts` (kept after Task 11): `optimizeBuildNamed` on 50 saved optimizer
  requests whose weapon is an unmodified game weapon (no `levelOverrides`) equals the saved result.
- [ ] `npx vitest run`, `cargo test`: pass. `engine.mjs --compare /tmp/engine-before.json` (both
  loads): zero differences. `npm run perf`: no regressions.
- [ ] Memory: `mem-breakdown.mjs` (memory `headless-browser.md`) before (stash) and after; put the
  per-worker heap change in the commit message.
- [ ] `npm run build:mcp`, pack and smoke: `[["optimize",{"limit":2}]]` returns rows.
- [ ] Commit: "Workers look weapons up in their own game data; requests cross by name".

### Task 3: Engine facade, WASM before first render, game constants from Rust

Fresh implementer.

**Files:**
- Create: `src/engine/engine.ts`: the only importer of `crates/er-calc-wasm/pkg` outside the
  worker. `initEngine(): Promise<void>` (fetches the `?url` wasm), `initEngineSync(wasm:
  BufferSource): void`, `loadEngineData(archive: Uint8Array): void`, `isEngineDataLoaded():
  boolean`, and typed wrappers of every export used by TS. Move `loadRustRequests`/
  `loadRustRequestsSync` internals here (rustRequests.ts calls these).
- Create: `crates/er-calc/src/requests/constants.rs`: `pub struct GameConstants` (Serialize,
  camelCase) + `pub fn game_constants() -> GameConstants` gathering the existing Rust constants
  listed in the spec's symbol map row 2, plus `enums: {attributes, damageTypes, statusTypes,
  physicalTypes, enemyTypes, stats}`. WASM `getConstants()` (no data needed).
- Modify: `crates/er-calc-wasm/src/lib.rs`: no-data exports `getCharacterLevel(stats)`,
  `getPlannedStats(stats, planned, base)`, `toSpecialUpgradeLevel(level)`,
  `getNgPlusStanceRate(ngPlus)`, `getNgPlusLabel(ngPlus)`, `parseAshChoice(choice)`,
  `withGrip(label, twoHanding)`, `withUpgradeLevel(...)` (same arguments as the TS ones)
- Create: `src/engine/constants.ts`: `export const constants: GameConstants =
  engine.getConstants()` plus named re-exports with the TS names
- Modify: `src/index.tsx`: start the WASM, then `await import("./app/App.tsx")` and render; on
  failure render the same error text App shows ("Couldn't load weapon data: …")
- Create: `test/setupEngine.ts` (initEngineSync with `pkg/er_calc_wasm_bg.wasm` bytes,
  loadEngineData with `public/game-data.rkyv`), registered as `test.setupFiles` in `vite.config.ts`
- Modify: `mcp/server.ts`: `initEngineSync` before `await import("./host.ts")`
- Modify: every surviving UI module importing a spec row 2/3 symbol from a to-be-deleted file
  (survey: `grep -rn` the symbol names; the TS engine/data files themselves keep their own copies
  until Task 12)
- Test: `test/constants.test.ts`: each `constants` field `toEqual` the TS value; each no-data
  export equals the TS function on all inputs it can take (stats: every starting class ± planned
  stats; ng+ 0-7; every ash choice; every attack label × grip)

- [ ] Write `test/constants.test.ts`; run → fails (no `getConstants`).
- [ ] Rust + WASM (`npm run wasm`); test passes.
- [ ] Facade, setup file, index.tsx, MCP server order, importer switch; `npx tsc -b`, vitest,
  cargo test pass.
- [ ] Browser: first contentful paint (Playwright `performance.getEntriesByName(
  "first-contentful-paint")`, median of 5 loads, prod preview) before and after; put both in the
  commit message. Route `**/*.wasm` aborted → page shows the load error.
- [ ] `engine.mjs --compare`, `npm run perf`, MCP pack smoke.
- [ ] Commit: "Engine facade; WASM starts before first render; game constants from Rust".

### Task 4: Page data lists from Rust

Builds on Task 3.

**Files:**
- Create: `crates/er-calc/src/requests/page_data.rs`: `pub fn page_data(data: &GameData, debug:
  bool) -> PageData` with
  - `weapons: Vec<WeaponSummary>`: `name, weaponName, affinityId, weaponType, maxUpgradeLevel,
    requirements, weight, dlc, paired?, sorceryTool?, incantationTool?` plus any other field a
    surviving module reads (grep `weapon\.\w+` in `src/app`, `mcp`), in game-data order
  - `buffs`: buffs.json entries as serialized now + `key, weaponOnly, hasStackTiers, description`
  - `ammo`: ammo.json groups + `key, label`
  - `ashChoices: [{value, label}]`, `weaponSkills: {weaponName: skill}`
  - `enemyAreas`: enemies.json shape (the JSON write-back serializer `rkyv_sizes` uses) with each
    enemy's `key, category, criticalEffectsText`; with `debug`, the Training Dummy area (port
    `trainingDummyArea` to `requests/enemies.rs` so `getEnemySettings` finds it too)
  - `weaponOrder` (movesets order), `powerstanceWeapons` (not paired, has "Powerstance L1"),
    `catalysts` (getCatalysts' names)
- Modify: `crates/er-calc-wasm/src/lib.rs`: `getPageData(debug)`; by-key calls
  `getBuffStats(keys)`, `getSpellScalingAttribute(keys)`; by-state `getOffhandBuffChoices(state)`
- Create: `src/engine/pageData.ts`: hand-written `PageData`, `WeaponSummary`, `BuffItem`,
  `AmmoItem`, `EnemyAreaItem` types (items are supersets of the old TS types so callers still
  type-check) and `getPageData(debug): PageData` (memoized per `debug`)
- Test: `test/page-data.test.ts`, TS data still present: weapons = `decodeRegulationData` picked
  to `WeaponSummary`; every buff's `key/weaponOnly/hasStackTiers/description` = `getBuffKey`/
  `isWeaponOnlyBuff`/`hasStackTiers`/`describeBuff`; every enemy's `key/category/
  criticalEffectsText`; ammo `key/label`; ash choices; `weaponOrder = Object.keys(movesets)`;
  powerstance list and catalysts as App computes them; `getBuffStats`/`getSpellScalingAttribute`
  for each buff alone and for every saved `appRequests` state's buff list; offhand buff choices
  for every powerstance weapon × affinity; dummy area's settings for NG+0-7 equal TS
  `getEnemySettings` with `trainingDummyArea`

- [ ] Write the test; run → fails.
- [ ] Rust, `npm run wasm`, TS module; test passes; `cargo test` passes.
- [ ] Commit: "Page data lists from Rust (keys, labels, descriptions)".

### Task 5: Non-React modules and the MCP server use page data

Builds on Task 4.

**Files:**
- Modify: `src/app/scenario.ts`, `src/app/saveImport.ts`, `src/app/pins.ts`, `src/app/webMcp.ts`,
  `src/app/scenarioLink.ts` (no `load*` fetches: data from `getPageData`), `src/app/App.tsx`
  (passes `getPageData(debug)` to these once the engine data has loaded)
- Create: `src/app/assumedStats.ts`: `withAssumedStats(request, stats)` = spread +
  `getCharacterLevel` from the engine
- Modify: `mcp/host.ts` (`loadGameData(folder, wasmFile)` → loads the archive into the engine and
  returns `getPageData(false)`; no JSON reads, no `decodeRegulationData`/`expandMovesets`),
  `mcp/gameDataFiles.ts` (archive only), `mcp/vite.config.ts` copy list
- Tests: `scenario.test.ts`, `pins.test.ts`, `saveImport.test.ts`, `webMcp.test.ts`,
  `llmsTxt.test.ts`, `useAppState.test.ts`, `mcp/host.test.ts` take their data from
  `getPageData(false)` (setupEngine loaded it); assertions unchanged

- [ ] Switch modules and tests; `npx tsc -b`, vitest (same test count as before), cargo test.
- [ ] `npm run build:mcp`, pack, smoke with `optimize` `{"limit":2}` and the settings tool (names
  from `createServerTools`): same output as before the task.
- [ ] Commit: "Scenario, save import, pins, WebMCP and MCP server use Rust's page data".

### Task 6: The page's UI uses page data; no JSON fetches

Builds on Task 5.

**Files:**
- Create: `src/app/usePageData.ts`: `{ data?: PageData; loading; error }`, replacing `useWeapons`,
  `useAmmo`, `useMovesets`, `useAshes`, `useBuffs`, `useEnemies`, `useBuffable` (data available
  when `useRustRequests` has loaded the archive)
- Modify: `src/app/App.tsx` (UI memos → page data / engine calls: attack choices
  `engine.getAttackChoices(requestState)`, ash choices, offhand lists, catalysts, plan levels),
  `BuffSettings.tsx`, `buffListing.tsx`, `EnemyPicker.tsx`, `AmmoPicker.tsx`, `OffhandPicker.tsx`,
  `BuildSettings.tsx`, `CharacterSettings.tsx`, `ResultsTable.tsx`, `ValueChart.tsx`,
  `BreakdownTable.tsx`, `WeaponPicker.tsx`, `SaveImport.tsx`
- Create: `src/app/weaponFilters.ts` (`WeaponFilters`, `defaultWeaponFilters`,
  `countActiveFilters`, moved from filters.ts)

- [ ] Switch; `npx tsc -b`, eslint, vitest, cargo test.
- [ ] Browser: network log shows only `game-data.rkyv`, the `.wasm`, app assets, fonts (no
  `*.json`, no `regulation-vanilla-v1.17.js`); `engine.mjs --compare` zero differences; open each
  picker (`pickers.mjs`), debug dummy area, save import of a test save; no console errors.
- [ ] `npm run perf`: no regressions (record startup time in the commit message).
- [ ] Commit: "The page's pickers use Rust's page data; the page fetches no JSON".

### Task 7: Requests on the page by name

Builds on Task 6.

**Files:**
- Modify: `src/app/rustRequests.ts` (no `joinRequests`, `WeaponLookup`, `derivedWeapons` join;
  `StableRequests` keys unchanged), page request type = `RawRequest` (weapon names), renamed
  `BuildRequest` in `src/engine/types.ts` with `weapon: string`; callers: `results.ts`
  (`getRequestKey`), `workerPool.ts` (no `toNamedRequest`), `pins.ts`, `webMcp.ts`, `App.tsx`
  (pin weapon lookup: `engine.findWeapon(name) !== undefined`), `mcp/host.ts`
- Test: `src/app/rustRequests.test.ts`: join cases become "requests name ranged weapons with their
  ammunition" and "throws for a weapon name it doesn't know"; identity cases unchanged

- [ ] Switch; tsc, vitest, cargo test; `engine.mjs --compare`; `npm run perf` (pins: count worker
  posts before/after toggling a pin and a table-only setting, memory `rust-port-plan.md` lesson).
- [ ] Commit: "Page requests name their weapons; no weapon join".

### Task 8: Request-building tests run on Rust

Fresh implementer.

**Files:**
- Modify: `src/app/weaponRequests.test.ts` → `src/app/requests.test.ts`: same cases built with
  `engine.RequestBuilder` from `defaultAppState` + overrides; drop the `withUsedLevelsOnly`
  equality case (function gone); count of remaining `it`s = before − 1
- Modify: `src/app/filters.test.ts`: uses new WASM exports `passesFilters(request, filters)` and
  `getRequestTypes(request)` (named requests; Rust `requests/filters.rs` already has the logic)
- Modify: `src/app/rustRequests.test.ts`: "matches the TS getAppRequests…" and "findWeapon finds
  what findWeaponWithAmmo does" compare with saved `appRequests` records / every bow × ammo name

- [ ] Before editing, for each file: list its `it` names to `/tmp/<file>.before`.
- [ ] Rewrite; each new test checked failing once by breaking the Rust it covers (revert after).
- [ ] vitest, cargo test; `diff` of `it` names shows only the documented drop.
- [ ] Commit: "Request-building tests run on the Rust engine".

### Task 9: Pure optimizer unit tests ported to Rust

Fresh implementer.

**Files:**
- Create: `crates/er-calc/tests/units.rs` (game data via `tests/common` where a case uses real
  weapons)
- Create: `src/app/NumberTextField.test.ts` ("number field steps", unchanged)
- Modify: `src/optimizer/optimizer.test.ts`: delete the ported describes: `getLevelUpCost`,
  `getDefenseMultiplier`, `getAttributeScaling`, `optimizeAttributes`, `applyLimits`,
  `applyLimits potential`, `getBreakdown`, `optimizeBuild` (line ~571), `startingClasses`,
  `number field steps`. Rule for anything ambiguous: synthetic inputs → Rust; reads game data
  files to test data-driven behavior → stays for Task 10.

- [ ] Port each `it` as a `#[test]` with the same name in snake_case and the same values
  (`bruteForce` helper ported too). Comparisons: exact where the TS used `toBe`/`toEqual`,
  1e-9 relative where it used `toBeCloseTo`.
- [ ] Mutation check: break `get_level_up_cost`, `apply_limits`, `get_breakdown` one at a time;
  the ported tests fail; revert.
- [ ] `cargo test`, vitest. Commit message lists each describe → Rust test count.

### Task 10: Game-data tests through the WASM; predict.ts on the engine

Fresh implementer. Large but mechanical; may be two commits (tests, then predict.ts).

**Files:**
- Create: `test/engineApi.ts`: helpers with the TS signatures minus data arguments, backed by the
  engine: `getWeapon(name): Weapon` (`engine.findWeapon`), `getAttackData(weapon, attack,
  twoHanding, chainWeight, sumChains?, limit?)`, `getAshAttack(weapon, choice, twoHanding, …)`,
  `getAshAttacks`, `withOffhandRows`, `getStanceBase`, `withAmmo`, `getBuffEffects(buffs,
  stackTier, health?)` (by keys), `optimizeBuild` (whole-weapon export), and whatever else the
  remaining describes call (grep the imports left in optimizer.test.ts)
- Modify: `crates/er-calc-wasm/src/lib.rs`: exports for those helpers that don't exist yet
  (expected: `withOffhandRows`, `getStanceBase`, `tooSlowReason`, `getSkillUpkeep`,
  `withFollowUp`, `getEnemyStats`, `getAmmoOffhandEffects`, `getEquipWeightRate`, `getHpDamage`,
  `getUpkeepAtDex`, `getErrorResult`), each a thin call into existing Rust
- Move: `src/optimizer/optimizer.test.ts` → `test/in-game.test.ts`, imports from
  `test/engineApi.ts`, call sites rewritten by script (drop the `ashes`/`movesets` arguments)
- Modify: `scripts/predict.ts`: `initEngineSync` + `test/engineApi.ts`; same CLI and output
- Modify: `.claude/skills/in-game-test/SKILL.md`: test file `test/in-game.test.ts`, helpers in
  `test/engineApi.ts`, predict.ts unchanged usage

- [ ] Record `npx vitest run src/optimizer/optimizer.test.ts --reporter=json` test names and
  status before; after the move, the same names pass in `test/in-game.test.ts` (diff empty).
- [ ] Record `predict.ts` output for 5 invocations from the skill's examples before; identical after.
- [ ] vitest, cargo test. Commit(s): "In-game tests run through the WASM", "predict.ts uses the
  engine".

### Task 11: Fixture tests on the WASM; Rust fixture updater; retire compare tests

Fresh implementer.

**Files:**
- Modify: `test/requestFixtures.ts`/`scripts/dump_request_fixtures.ts` once, to append the last TS
  outputs as new record kinds in `fixtures/requests.jsonl.gz`: `enemySettings` (every area ×
  enemy × NG+0-7 × radahn flag), `buffPairs` (HP stops and conflicts per buff pair from
  wasm-requests.test.ts), `pickers` (getAttackChoices/getUsableAshChoices/canTwoHand on the saved
  states), `chainLimits` (2.5, 0, −1 steps and seconds cases), `constants`, `pageData` (plus everything else page-data.test.ts compares: `getBuffStats`, `getSpellScalingAttribute`, offhand buff choices, training dummy settings at NG+0-7). Existing
  records must stay byte-identical (check with a decode-and-compare script).
- Modify: `crates/er-calc/tests/requests.rs` (check the new kinds natively)
- Modify: `test/fixtures.test.ts` (WASM: `getWeaponAttacks`, `optimizeBuild`) and
  `test/requests-fixtures.test.ts` (WASM for every kind) — "matches the saved outputs"
- Create: `crates/er-calc/src/bin/update_fixtures.rs`: rewrites each record's output from its
  saved input with the native engine (same encoding as `test/fixtures.ts` FixtureWriter, graphs
  interned); `--check` exits 1 on any difference. `package.json` `fixtures` → `cargo run --release
  -q -p er-calc --bin update_fixtures`
- Modify: `package.json` `wasm` script also writes `crates/er-calc-wasm/pkg/source-hash.txt`
  (sha256 of sorted `crates/**/*.rs`, `crates/*/Cargo.toml`, `Cargo.lock`); create
  `test/wasm-pkg.test.ts` recomputing it ("run npm run wasm" on mismatch)
- Delete: `test/wasm.test.ts`, `test/wasm-requests.test.ts`, `test/heavy-compare.test.ts`,
  `test/record-optimizer-tests.ts`, `test/record-requests.ts`, `test/record.config.ts`,
  `test/cases.ts`, `test/appStates.ts`, `scripts/dump_fixtures.ts`,
  `scripts/dump_request_fixtures.ts`, TS-only parts of `test/requestFixtures.ts`

- [ ] Before deleting: `HEAVY=1 npx vitest run test/heavy-compare.test.ts` → 0 differences; note
  it in the commit message.
- [ ] `update_fixtures --check` passes on the committed files; `update_fixtures` then
  `git status fixtures/` → no change.
- [ ] Stale check: edit a comment in a Rust file → `test/wasm-pkg.test.ts` fails; revert.
- [ ] vitest, cargo test. Commit: "Fixtures checked on the WASM; Rust fixture updater; TS compare
  tests retired".

### Task 12: Delete the TS engine and data code

Fresh implementer.

**Files:**
- Create: `src/engine/types.ts` (every type surviving code imports from the files below, with its
  doc comments; enums `AttackPowerType`, `WeaponType` and the `all*` lists),
  `src/engine/allocations.ts` (moved `allocations.ts`)
- Create: `src/engine/types.test.ts`: the `all*` lists and enum values equal
  `constants.enums` (drift guard)
- Delete: `src/app/{appRequests,weaponRequests,useMovesets,useAshes,useBuffs,useAmmo,useEnemies,
  useBuffable,filters,useWeapons}.ts`, `src/regulationData.ts`, `src/calculator/`,
  `src/optimizer/{optimizer,build,defense,limits,allocations,runes,startingClasses}.ts`,
  `test/constants.test.ts`, `test/page-data.test.ts` (outputs saved in Task 11)
- Modify: every importer (tsc tells); unused WASM exports that were "for tests" of the TS compare
  (`getWeapons`, `getAmmoWeapon` if unused) removed, `npm run wasm`

- [ ] `rg -l "calculator/|optimizer/(build|optimizer|defense|limits|runes|startingClasses|allocations)|regulationData|use(Movesets|Ashes|Buffs|Ammo|Enemies|Buffable|Weapons)|appRequests|weaponRequests|/filters\.ts" src mcp test scripts` → no hits.
- [ ] tsc, eslint, vitest, cargo test; `npm run build` bundle size before/after in commit message.
- [ ] `engine.mjs --compare /tmp/engine-before.json`, `npm run perf`, MCP pack smoke.
- [ ] Commit: "Delete the TS engine, data and request code".

### Task 13: Game JSON out of public/

Builds on Task 12.

**Files:**
- Move: `public/{ammo,ashes,buffable,buffs,enemies,movesets}.json`,
  `public/regulation-vanilla-v1.17.js` → `data/game/` (`git mv`). `saveItems.json`, `llms.txt`,
  `game-data.rkyv` stay.
- Modify: `crates/er-calc/src/bin/build_game_data.rs` (`build_game_data [--check] <json dir>
  <out file>`), `package.json` `data:rkyv` (`-- data/game public/game-data.rkyv`),
  `test/game-data-archive.test.ts`, `crates/er-calc/tests/common/mod.rs`,
  `crates/er-calc/src/requests/archive_file.rs` test path, every `scripts/*.py` reading or writing
  these files (38 path references: `grep -n "public" scripts/*.py`), docs mentioning the paths
  (`CLAUDE.md`, `mcp/README.md`, data/*.md)

- [ ] `npm run data:rkyv` → `public/game-data.rkyv` byte-identical (`git status` clean for it).
- [ ] Run one extract script's write path dry (e.g. `build_buffable_data.py`) → writes to
  `data/game/`, file unchanged.
- [ ] vitest, cargo test, `npm run build` (dist has no `*.json` but `saveItems.json`).
- [ ] Commit: "Game data JSON moves to data/game (not deployed)".

### Task 14: Whole-branch checks

Fresh reviewer.

- [ ] `npx vitest run`, `cargo test`, `npm run lint`, `npm run build`, `npm run build:mcp`.
- [ ] `engine.mjs --compare` (both loads), `npm run perf`, `mem-breakdown.mjs`, `webmcp.mjs`.
- [ ] MCP: pack, install in an empty folder, smoke client with optimize + settings tools.
- [ ] Coverage table in the spec matches what was done (every deleted test file accounted for).
- [ ] Update memory `rust-port-plan.md` (project 3 done, decisions) and commit the memory repo.
