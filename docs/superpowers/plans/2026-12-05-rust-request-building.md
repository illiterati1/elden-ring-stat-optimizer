# Rust Request Building (part 2, project 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the optimizer's requests in Rust (crates/er-calc), output identical to the TS, and switch the page, WebMCP and the MCP server to it, keeping the TS behind `?engine=ts`.

**Architecture:** A new `requests` module in `crates/er-calc` loads the game data once from the same JSON the page fetches (plus the regulation file) into read-only types, and ports the non-React logic of `appRequests.ts`, `weaponRequests.ts`, `useMovesets.ts`, `useAshes.ts` and their helpers. `crates/er-calc-wasm` exposes `loadGameData` and a `RequestBuilder` class (one per settings state, like the page's `getWeaponRequestBuilder` memo). Requests name their weapon. A TS shim (`src/app/rustRequests.ts`) joins names with the page's `Weapon` objects or the returned `derivedWeapons`, and keeps request object identity when nothing changed. Each port step is checked against saved TS outputs, natively and live through WASM.

**Tech Stack:** Rust (serde, serde_json, indexmap), wasm-bindgen / serde-wasm-bindgen, wasm-pack, TypeScript, React, vitest.

**Spec:** `docs/superpowers/specs/2026-12-05-rust-request-building-design.md`

## Global Constraints

- **Exact match:** floats within 1e-9 relative, whole numbers exact, same request order. Use `js_round`, `js_min`, `js_max`, `fround` from `crates/er-calc/src/js.rs`. Never iterate a `HashMap`; use `Vec` / `IndexMap`.
- **Fields present on one side only count as differences.** The native `differences` (`crates/er-calc/tests/common/mod.rs`) already compares missing keys with null. Every live TS-vs-WASM compare added by this plan must do the same (`test/wasm.test.ts`'s optimizer compare only checks shared fields, so don't reuse that approach).
- **Read-only data:** nothing in `GameData` changes after `GameData::from_json`. Movesets keep pool indexes and read moves through the pool (no `expandMovesets` equivalent).
- **Errors:** where the TS throws, Rust returns `Result<_, CalcError>`; the WASM shim throws a JS `Error` with the same message.
- **Iteration order and ties:** keep the TS loop order everywhere (the optimizer's ties depend on request order).
- **Results never change.** If Rust differs from the TS, the Rust is wrong, even where the TS looks buggy. Write any TS bug down in the task's report; don't fix it here.
- **Deploy:** run `npm run wasm` before every commit that touches `crates/`, and commit `crates/er-calc-wasm/pkg/` with it.
- **No TS deleted.** The TS request code stays and still runs under `?engine=ts`.
- Commit straight to main with short messages.

## Review Focus

1. **Settings that don't change the requests (view settings, a filter that removes nothing) must not rerun the optimizer.** Expected: the page gets the same `requests` array object back. Test in Task 7 (`StableRequests` keeps identity).
2. **A pinned ranged row, e.g. `"Longbow (Arrow)"`, including a frozen pin restored from a save.** Expected: the pin finds its weapon and gets the same request as with the TS. Test in Task 7 (ammo weapon by name), checked again in Task 8's browser run with a pinned bow.
3. **First render before the WASM and data have loaded.** Expected: no request is built and nothing throws; the table waits like it does for other data. Test in Task 7 (calling the shim before loading throws `"game data not loaded"`) plus the page check in Task 8.
4. **Requests that aren't calculated: `unavailableReason`, `movesetsMissing`, too slow for the chain limit.** Expected: the same rows, the same reasons and the same order as the TS. Task 1's fixture coverage assertion requires each of these to appear.
5. **Bows and crossbows with each kind of ammo, powerstance pairs, catalysts, two-handing and offhand buffs within one state.** Expected: the derived weapons are identical to `withAmmo`'s whole objects. Task 1's coverage assertion plus Task 6's golden compare of `derivedWeapons`.

---

## File Structure

**Rust (`crates/er-calc/src/requests/`):**
- `mod.rs`: `RequestState`, `RequestBuilder`, `AppRequests`, `WeaponRequests` (port of `appRequests.ts`)
- `data.rs`: `GameDataFiles`, `GameData::from_json`, the data types for buffs, ammo, ashes, buffable and enemies
- `regulation.rs`: `decode_regulation_data` (port of `src/regulationData.ts`)
- `movesets.rs`: moveset pool types, `get_attack_data`, step times, chain limits, `can_two_hand`, `with_offhand_rows`, `get_stance_base` (port of `useMovesets.ts`, without the hook)
- `ranged.rs`: bow, crossbow and jump-shot timing (the `BowShot` / `JumpShot` part of `useMovesets.ts`)
- `ashes.rs`: `get_ash_attacks`, `get_ash_attack`, skill choices and timing (port of `useAshes.ts`, without the hook)
- `buffs.rs`, `ammo.rs`, `enemies.rs`, `filters.rs`: ports of the logic in `useBuffs.ts`, `useAmmo.ts`, `useEnemies.ts` / `useBuffable.ts` and `filters.ts`
- `weapon_requests.rs`: `get_buff_selection`, the weapon request builder, `get_table_requests`, labels, grips and powerstance rules (port of `weaponRequests.ts`)

**Changed Rust:**
- `crates/er-calc/src/weapon.rs`: `Weapon` gets `Serialize` and the TS-only and ammo fields
- `crates/er-calc/src/optimizer/build/*.rs`: `BuildRequest` becomes `BuildRequest<W = Weapon>`; `AttackData` and its parts get `Serialize`
- `crates/er-calc/Cargo.toml`: `serde_json` (with `float_roundtrip`) and `indexmap` (with `serde`) as normal dependencies
- `crates/er-calc-wasm/src/lib.rs`: `loadGameData`, `RequestBuilder`
- `crates/er-calc/tests/requests.rs`: native golden tests against `fixtures/requests.jsonl.gz`

**TS:**
- `test/record-requests.ts`, `scripts/dump_request_fixtures.ts`: write `fixtures/requests.jsonl.gz`
- `test/fixtures.ts`: `fixtureFiles.requests`; attacks and weapons interned in the header
- `test/requests-fixtures.test.ts`: the TS still matches the fixtures
- `test/wasm-requests.test.ts`: live TS-vs-WASM compare
- `src/app/rustRequests.ts`: WASM loading on the main thread, the join, `StableRequests`
- `src/app/App.tsx`, `mcp/host.ts`, `mcp/workerScope.ts`, `test/heavy-compare.test.ts`: switched over

---

### Task 1: Saved TS outputs for request building

**Files:**
- Create: `scripts/dump_request_fixtures.ts`, `test/record-requests.ts`, `test/requests-fixtures.test.ts`
- Modify: `test/fixtures.ts` (add `fixtureFiles.requests` and header interning for `attack` and `weapon`), `test/record.config.ts` (add the ash recorder setup file), `package.json` (`fixtures` script also runs the new dump)
- Output: `fixtures/requests.jsonl.gz`

**Interfaces:**
- Produces records `{ label, kind, input, output }`, one `kind` per later task:
  - `"weapons"`: one record, `output` = `decodeRegulationData(...)` names in order (full weapons are compared live in Task 2)
  - `"attackData"`: `input = { weapon, attack, twoHanding, chainWeight, sumChains, limit? }` → `getAttackData` output, or null
  - `"ammoWeapon"`: `input = { weapon, ammo: getAmmoKey(group) }` → `withAmmo` output (whole weapon)
  - `"buffEffects"`: `input = { buffs: string[] /* getBuffKey */, stackTier, health }` → `getBuffEffects` output
  - `"ashAttacks"`: `input = { weapon, choice, twoHanding, chainWeight, sumChains, limit? }` → `getAshAttacks` output
  - `"weaponRequests"`: `input = { state, weapon, attack?, pin? }` → `getAppRequests(state, data).getWeaponRequests(...)` output
  - `"appRequests"`: `input = { state }` → `{ requests, movesetsMissing, plan }` from `getAppRequests`
- Weapons in inputs and outputs are names. A request's `weapon` / `offhand.weapon` / `catalyst` is written as its name; ammo weapons are written whole under a `derivedWeapons` key of the output. `attack` objects are interned in the header (`{"graphs": [...], "attacks": [...]}`) by canonical JSON, the way `calcCorrectGraphs` are.

- [ ] **Step 1: Write the generators** in `scripts/dump_request_fixtures.ts`. Cover:
  - `attackData`: every moveset weapon × `allAttacks` × both grips at chainWeight 0.5, plus every 20th with `sumChains`, `{steps: 2}` and `{seconds: 3}`
  - `ammoWeapon`: every bow/crossbow × each matching ammo group
  - `buffEffects`: each buff alone at each `stackTier` and each `getHpStops` value, plus 300 seeded random combinations
  - `ashAttacks`: every weapon × every `getAshChoices` value × both grips (sample every 7th if the file passes 30 MB gz), plus every fixed-skill weapon with `fixedSkillsChoice`
  - `weaponRequests`: one per attack kind incl. ash, powerstance, ammo name, offhand, two-handing, on the default state and 50 heavy-compare states
  - `appRequests`: the default state, `weaponRequests.test.ts`'s inputs as states, and every 10th of heavy-compare group 3's states

  Move heavy-compare's state generator into `test/appStates.ts` (`export function* appStates(data: GameData, seed = 20261205, count = 14000): Generator<AppState>`) and use it from both places. Seed every random choice so the file is deterministic.
- [ ] **Step 2: Record the Ash of War tests' calls.** `test/record-requests.ts` is a setup file like `test/record-optimizer-tests.ts` that wraps `getAshAttack` and `getAttackData` in `src/optimizer/optimizer.test.ts` and writes `ashAttacks` / `attackData` records labelled `<test name> #<n>`.
- [ ] **Step 3: Write `test/requests-fixtures.test.ts`.** It reruns every record through the TS and expects `differences(expected, actual)` to be `[]`. It also checks coverage:

```ts
it("covers every kind of request", () => {
  const requests = records.filter((r) => r.kind === "appRequests").flatMap((r) => r.output.requests);
  expect(requests.some((r) => r.unavailableReason)).toBe(true);
  expect(records.some((r) => r.kind === "appRequests" && r.output.movesetsMissing)).toBe(true);
  for (const key of ["offhand", "catalyst", "skillVariant", "buffNote", "row"])
    expect(requests.some((r) => r[key] != null), key).toBe(true);
  expect(requests.some((r) => r.attack?.ammo || /\(.*\)$/.test(r.weapon))).toBe(true);
  expect(new Set(requests.map((r) => r.objective)).size).toBeGreaterThan(2);
});
```

- [ ] **Step 4: Run `npm run fixtures`, then `npx vitest run test/requests-fixtures.test.ts`.** Expected: PASS, and the file is under 30 MB gzipped. Running `npm run fixtures` twice must give a byte-identical file (check with `sha1sum`).
- [ ] **Step 5: Commit** `fixtures/requests.jsonl.gz`, the scripts and the tests with the message "Request-building fixtures (TS outputs) for the Rust port".

### Task 2: Game data in Rust

**Files:**
- Create: `crates/er-calc/src/requests/{mod.rs,data.rs,regulation.rs}`, `crates/er-calc/tests/requests.rs`
- Modify: `crates/er-calc/src/weapon.rs`, `crates/er-calc/src/lib.rs`, `crates/er-calc/Cargo.toml`, `crates/er-calc-wasm/src/lib.rs`
- Test: `test/wasm-requests.test.ts` (create)

**Interfaces:**
- Produces:
  - `pub struct GameDataFiles { pub regulation: String, pub movesets: String, pub buffs: String, pub ammo: String, pub ashes: String, pub buffable: String, pub enemies: String }` (file texts)
  - `impl GameData { pub fn from_json(files: &GameDataFiles) -> Result<GameData, CalcError>; pub fn weapon(&self, name: &str) -> Option<&Arc<Weapon>> }`
  - `GameData` fields: `weapons: Vec<Arc<Weapon>>` (in decode order), `movesets: MovesetsFile` (pool + per-weapon indexes, as in the file), `buffs: Vec<Buff>`, `ammo: Vec<AmmoGroup>`, `ashes: Ashes`, `buffable: IndexMap<String, Vec<i32>>`, `enemy_areas: Vec<EnemyArea>`
  - `pub fn decode_regulation_data(json: &EncodedRegulationData, reforged_quirks: bool) -> Vec<Weapon>`
  - `Weapon` gains `weapon_name`, `affinity_id: i32`, `variant: Option<String>`, the `ammo_*` fields, and `#[derive(Serialize)]`, so that serializing a decoded weapon reproduces the TS object exactly
  - WASM: `loadGameData(files: GameDataFiles)` stores the data in a `thread_local!`; `getWeapons(): Weapon[]` (for tests)
  - The test helper `fn game_data() -> &'static GameData` (in `tests/common`) reads `public/` once

- [ ] **Step 1: Write the failing tests.** Native: `decoded_weapon_names_match` compares `game_data().weapons` names with the `"weapons"` record. Live (`test/wasm-requests.test.ts`): `"decoded weapons match decodeRegulationData"` loads all files into WASM and compares `getWeapons()` with the TS `decodeRegulationData` per weapon, counting one-sided fields as differences.
- [ ] **Step 2: Run `cargo test -p er-calc --test requests` and `npx vitest run test/wasm-requests.test.ts`.** Expected: both FAIL (the module and export don't exist yet).
- [ ] **Step 3: Implement** the data types (serde, camelCase, read-only) and the regulation decode. Encode `Partial<Record>` maps with the existing `keyed_array!`. Calculator fixtures keep deserializing: the new `Weapon` fields are all `#[serde(default)]`.
- [ ] **Step 4: Run** the two tests above, `cargo test -p er-calc` (the calculator/optimizer goldens still pass) and `npm run wasm`. Expected: all PASS.
- [ ] **Step 5: Commit** with the message "Rust port part 2: game data loading and regulation decode in er-calc".

### Task 3: Movesets and attack data

**Files:**
- Create: `crates/er-calc/src/requests/{movesets.rs,ranged.rs}`
- Modify: `crates/er-calc/src/optimizer/build/attack.rs` (add `Serialize` to `AttackData` and every type it contains), `crates/er-calc-wasm/src/lib.rs`
- Test: `crates/er-calc/tests/requests.rs`, `test/wasm-requests.test.ts`

**Interfaces:**
- Consumes: `GameData` (Task 2)
- Produces:
  - `pub enum ChainLimit { Steps(u32), Seconds(f64) }` (serde untagged `{steps}` / `{seconds}`)
  - `pub fn get_attack_data(data: &GameData, weapon: &Weapon, attack: &str, two_handing: bool, chain_weight: f64, sum_chains: bool, limit: Option<&ChainLimit>) -> Option<AttackData>`
  - `pub fn can_two_hand(data: &GameData, weapon: &Weapon, attack: Option<&str>) -> bool`
  - `pub fn get_stance_base(data: &GameData, weapon: &Weapon) -> f64`
  - `pub fn with_offhand_rows(...)` with the same parameters as the TS `withOffhandRows`
  - `pub fn charged_stamina(cost: f64, rate: f64) -> f64`
  - `pub const ALL_ATTACKS: &[&str]`, `ATTACK_TIMING_NOTES`, `TOO_SLOW_REASON`
  - WASM: `getAttackData(weaponName, attack, twoHanding, chainWeight, sumChains, limit?)`

- [ ] **Step 1: Write the golden tests.** Native: `attack_data_matches` runs every `"attackData"` record (use the `encode` helper for the output and compare with `differences`). Live: the same records through WASM `getAttackData`.
- [ ] **Step 2: Run `cargo test -p er-calc --test requests attack_data`.** Expected: FAIL (doesn't compile).
- [ ] **Step 3: Implement.** Port `buildAttackData` and everything it calls. The TS `attackDataCache` is a WeakMap keyed by `JSON.stringify(...)`. Leave it out unless Task 8's timing needs it; if it does, add a `RefCell<HashMap<…>>` on `RequestBuilder` (lookups only, never iterated).
- [ ] **Step 4: Run** the native and live tests and `npm run wasm`. Expected: 0 differences on every record.
- [ ] **Step 5: Commit** with the message "Rust port part 2: movesets, attack data, bow/crossbow timing".

### Task 4: Buffs, ammo, enemies, buffable

**Files:**
- Create: `crates/er-calc/src/requests/{buffs.rs,ammo.rs,enemies.rs}`
- Modify: `crates/er-calc-wasm/src/lib.rs`
- Test: `crates/er-calc/tests/requests.rs`, `test/wasm-requests.test.ts`

**Interfaces:**
- Consumes: `GameData` (Task 2)
- Produces:
  - `pub fn get_buff_effects(buffs: &[&Buff], stack_tier: u8, health: f64) -> Vec<BuffEffect>`
  - `pub fn get_buff_key(buff: &Buff) -> String`, `get_buff_stats`, `is_weapon_only_buff`, `buffs_conflict`, `get_hp_stops`, `get_spell_scaling_attribute`
  - `pub fn with_ammo(weapon: &Weapon, group: &AmmoGroup) -> Weapon`, `get_ammo_key`, `get_ammo_label`, `WEAPON_TYPE_AMMO_CLASSES`
  - `pub fn get_ng_plus_stance_rate(ng_plus: u32) -> f64`, `get_enemy_settings` / `get_area_settings` (as the TS)
  - `pub fn is_buffable(data: &GameData, weapon: &Weapon) -> bool`
  - WASM: `getBuffEffects(buffKeys, stackTier, health)`, `getAmmoWeapon(weaponName, ammoKey)`

- [ ] **Step 1: Write the golden tests** for the `"buffEffects"` and `"ammoWeapon"` records, native and live.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** `with_ammo` must reproduce the TS spread order: fields from `...weapon` override the ammo fields set before it, and `name`, `enemyTypeRates` and `attackAdditions` are set after it.
- [ ] **Step 4: Run** the tests and `npm run wasm`. Expected: 0 differences.
- [ ] **Step 5: Commit** with the message "Rust port part 2: buffs, ammo weapons, enemy settings, buffable".

### Task 5: Ashes of War

**Files:**
- Create: `crates/er-calc/src/requests/ashes.rs`
- Modify: `crates/er-calc-wasm/src/lib.rs`
- Test: `crates/er-calc/tests/requests.rs`, `test/wasm-requests.test.ts`

**Interfaces:**
- Consumes: `get_attack_data`, `ChainLimit` (Task 3)
- Produces:
  - `pub enum AshAttack` (serde: the TS union, i.e. `{ attack, … }` or the reason / skill-only variants exactly as the TS `AshAttack`)
  - `pub struct AshAttackVariant { pub ash: AshAttack, pub variant: Option<SkillVariant> }`
  - `pub fn get_ash_attacks(data: &GameData, weapon: &Weapon, choice: &str, two_handing: bool, chain_weight: f64, sum_chains: bool, limit: Option<&ChainLimit>) -> Vec<AshAttackVariant>`
  - `pub fn get_ash_attack(...) -> AshAttack` (same parameters)
  - `pub fn get_ash_choices(data: &GameData) -> Vec<Choice>`, `parse_ash_choice`, `get_skill_upkeep`; `pub const FIXED_SKILLS_CHOICE: &str = "fixed"`
  - WASM: `getAshAttacks(weaponName, choice, twoHanding, chainWeight, sumChains, limit?)`, `getAshChoices()`

- [ ] **Step 1: Write the golden tests** for every `"ashAttacks"` record (generated and recorded from optimizer.test.ts), native and live.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** The TS's `attackKey` de-duplicates variants by `JSON.stringify([steps, weights])`. Compare with `serde_json::to_string` of the same pair; the output order must match `JSON.stringify`, so give the serialized structs their fields in the TS object's key order.
- [ ] **Step 4: Run** the tests and `npm run wasm`. Expected: 0 differences.
- [ ] **Step 5: Commit** with the message "Rust port part 2: Ashes of War".

### Task 6: Request builders

**Files:**
- Create: `crates/er-calc/src/requests/{weapon_requests.rs,filters.rs}`
- Modify: `crates/er-calc/src/requests/mod.rs`, `crates/er-calc/src/optimizer/build/mod.rs` (make `BuildRequest` generic), `crates/er-calc-wasm/src/lib.rs`
- Test: `crates/er-calc/tests/requests.rs`, `test/wasm-requests.test.ts`

**Interfaces:**
- Consumes: everything in Tasks 2–5
- Produces:
  - `pub struct BuildRequest<W = Weapon>` with `weapon: W`, `offhand: Option<Offhand<W>>`, `catalyst: Option<W>`, and `Serialize`. The optimizer keeps using `BuildRequest` (= `BuildRequest<Weapon>`); requests here use `BuildRequest<WeaponRef>`, with `pub struct WeaponRef(pub String)` serialized as a bare string.
  - `pub struct RequestState`: serde camelCase, exactly the `AppState` fields `getAppRequests` and its steps read. Grep `state.` and the `pick(state, …)` lists in `appRequests.ts`. Unknown fields are ignored (the page passes its whole state), so Step 1's last test checks none is missing.
  - `pub struct RequestBuilder<'a>`: `pub fn new(data: &'a GameData, state: &RequestState) -> Result<Self, CalcError>`, `pub fn app_requests(&self) -> Result<AppRequests, CalcError>`, `pub fn weapon_requests(&self, weapon_name: &str, attack: Option<&str>, pin: Option<&RowChoice>) -> Result<WeaponRequests, CalcError>`
  - `pub struct AppRequests { pub requests: Vec<BuildRequest<WeaponRef>>, pub derived_weapons: IndexMap<String, Arc<Weapon>>, pub movesets_missing: bool, pub plan: Stats }`
  - `pub struct WeaponRequests { pub requests: Vec<BuildRequest<WeaponRef>>, pub derived_weapons: IndexMap<String, Arc<Weapon>> }`
  - `weapon_requests` resolves ammo names (`"Longbow (Arrow)"`) the way `findPinWeapon` in `App.tsx` does
  - `pub fn passes_filters(request: &BuildRequest<WeaponRef>, weapon: &Weapon, filters: &WeaponFilters, data: &GameData) -> bool`
  - The picker calls, ready for project 3 (the page keeps the TS ones for now): `get_attack_choices(data, state) -> Vec<String>` (TS `getAttackChoices` over the picked weapons), `get_usable_ash_choices(data, state) -> Vec<Choice>`, and WASM `getAttackChoices(state)`, `getUsableAshChoices(state)`, `canTwoHand(weaponName, attack?)`

- [ ] **Step 1: Write the golden tests.** Native: `app_requests_match` and `weapon_requests_match`. Join `WeaponRef`s back to names (they already are names) and compare `derivedWeapons` whole against the record's. Add `request_state_reads_every_field`: deserialize each record's `state` into `RequestState`, serialize it back and check every key `getAppRequests` reads is present (a field name list copied into the test from the TS).
  Live: add `"picker calls match"`, comparing `getAttackChoices`, `getUsableAshChoices` and `canTwoHand` with the TS on every `"appRequests"` record's state (`canTwoHand` for each picked weapon × chosen attack).
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement** `get_buff_selection`, the weapon request builder (`getWeaponRequestBuilder`), `get_table_requests`, `with_assumed_stats`, the grip label, `same_with_either_grip`, `powerstances_with`, `with_upgrade_level` and `passes_filters`. The TS `shownReasonRequests` is a WeakSet of request objects. Port it as a flag on the builder's per-request working struct, never in the output.
- [ ] **Step 4: Run** the native and live tests, `cargo test -p er-calc` (optimizer goldens unaffected by the generic) and `npm run wasm`. Expected: 0 differences.
- [ ] **Step 5: Commit** with the message "Rust port part 2: request builders (getAppRequests, single-weapon requests, filters)".

### Task 7: WASM API and the page-side shim

**Files:**
- Modify: `crates/er-calc-wasm/src/lib.rs`
- Create: `src/app/rustRequests.ts`, `src/app/rustRequests.test.ts`

**Interfaces:**
- Consumes: `RequestBuilder` (Task 6)
- Produces:
  - WASM class `RequestBuilder` (`#[wasm_bindgen]`, owning a clone of the `RequestState`; borrows the thread-local `GameData` per call): `new RequestBuilder(state)`, `.appRequests()`, `.weaponRequests(weaponName, attack?, pin?)`, `.free()`. Building one before `loadGameData` throws `Error("game data not loaded")`.
  - `src/app/rustRequests.ts`:
    - `loadRustRequests(texts: GameDataTexts): Promise<void>` initializes the WASM on the main thread (the `?url` import, as in `worker.ts`) and calls `loadGameData`
    - `joinRequests(raw: RawRequests, weaponsByName: ReadonlyMap<string, Weapon>): { requests: BuildRequest[]; byName: (name: string) => Weapon | undefined }` swaps each name for the page's weapon, or `raw.derivedWeapons[name]`, else throws `Error("unknown weapon: <name>")`
    - `class StableRequests { update(next: BuildRequest[]): BuildRequest[] }` reuses the previous request object when `getRequestKey` and the request's JSON match, and the previous array when every element was reused and the length is the same
    - `class RustRequestBuilder { constructor(state: RequestState); appRequests(weaponsByName); weaponRequests(weaponsByName, weaponName, attack?, pin?); free() }`, a thin wrapper that joins

- [ ] **Step 1: Write the failing tests** in `src/app/rustRequests.test.ts` (load the WASM with the bytes from `pkg/`, as `test/wasm.test.ts` does):

```ts
it("throws before the data is loaded", () =>
  expect(() => new RustRequestBuilder(defaultState)).toThrow("game data not loaded"));
it("matches the TS getAppRequests on the default state", () => {
  const ts = getAppRequests(defaultState, data);
  const rust = new RustRequestBuilder(defaultState).appRequests(weaponsByName);
  expect(differences(encode(ts.requests), encode(rust.requests))).toEqual([]);
  expect(rust.requests.every((r) => r.weapon === weaponsByName.get(r.weapon.name) || r.weapon.name.endsWith(")"))).toBe(true);
});
it("keeps identity when nothing changed", () => {
  const stable = new StableRequests();
  const first = stable.update(build(defaultState));
  expect(stable.update(build({ ...defaultState, topN: 5 }))).toBe(first);
});
it("keeps unchanged request objects when one changes", () => { /* change one weapon's upgrade level; expect the others toBe the same objects */ });
it("finds a pinned ranged weapon by its ammo name", () => {
  const ts = getAppRequests(defaultState, data).getWeaponRequests(withAmmo(longbow, arrow), undefined, pin);
  const rust = builder.weaponRequests(weaponsByName, "Longbow (Arrow)", undefined, pin);
  expect(differences(encode(ts), encode(rust))).toEqual([]);
});
```

- [ ] **Step 2: Run `npx vitest run src/app/rustRequests.test.ts`.** Expected: FAIL.
- [ ] **Step 3: Implement** the WASM class and the shim.
- [ ] **Step 4: Run** that test, `npm run wasm` and then `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with the message "Rust port part 2: WASM RequestBuilder and the page-side join".

### Task 8: The page builds requests in Rust

**Files:**
- Modify: `src/app/App.tsx` (request memos at ~394–500 and the pins at ~585–645), the loaders in `useWeapons.ts`, `useMovesets.ts`, `useBuffs.ts`, `useAmmo.ts`, `useAshes.ts`, `useBuffable.ts`, `useEnemies.ts` (fetch each file once as text, keep the text, `JSON.parse` for the TS), `src/app/workerPool.ts` (export the `?engine` check as `useRustEngine`)

**Interfaces:**
- Consumes: `RustRequestBuilder`, `StableRequests`, `loadRustRequests` (Task 7)

- [ ] **Step 1: Implement.** With `useRustEngine`:
  - Pick a `RequestState` from the app state with `useStableObject`.
  - Build one `RustRequestBuilder` per `RequestState` in a `useMemo`, and `free()` the previous one in an effect cleanup.
  - Feed `requests` through a `StableRequests` kept in a ref.
  - `getWeaponRequests` for pins calls `builder.weaponRequests`. `findPinWeapon` uses the join's `byName`, which covers ammo names for frozen pins too.
  - Gate on `loadRustRequests` like the other loading flags.

  With `?engine=ts`, the existing memos run unchanged. The page's pickers (attack choices, ash choices, can-two-hand) keep using the TS.
- [ ] **Step 2: Time it.** In the perf scenario state with the most requests (`scripts/perf.mjs`), time `appRequests()` with `performance.now()` over 20 calls in the browser check. Expected: median under 16 ms. If it's over, add per-step caches inside the Rust `RequestBuilder` (keyed by each step's inputs) and time again. Write the number in the commit message.
- [ ] **Step 3: Run `npm run perf`.** Expected: render counts no higher than the baseline and no "✗ Responsiveness regressed" (rerun once to rule out noise).
- [ ] **Step 4: Run the browser engine check** (`~/.cache/claude-browser-check/engine.mjs`) comparing `?engine=ts` with the default: identical table rows and chart paths. Also check by hand with a pinned bow (`"Longbow (Arrow)"`), a frozen pin and a reload. Expected: identical, and no console errors on first load.
- [ ] **Step 5: Run `npm test` and `npm run build`.** Expected: PASS.
- [ ] **Step 6: Commit** with the message "Page builds requests in Rust (?engine=ts for the TS); appRequests <N> ms".

### Task 9: MCP server and heavy compare

**Files:**
- Modify: `mcp/host.ts` (`loadGameData` also loads the Rust data; `getAppRequests` calls go through `RustRequestBuilder`), `mcp/workerScope.ts` or a new `mcp/rustScope.ts` (main-thread WASM from `dist/er_calc_wasm_bg.wasm` with `initSync`), `test/heavy-compare.test.ts` (group 3 compares TS `getAppRequests` with Rust per state, before optimizing)

- [ ] **Step 1: Switch `mcp/host.ts`** to the Rust builder. WebMCP needs no change: it reads `page.requests` from the page.
- [ ] **Step 2: Run `npx vitest run mcp`.** Expected: PASS (`host.test.ts` still runs the TS `optimizeBuild` in-thread; leave that).
- [ ] **Step 3: Run `npm run build:mcp`, `npm pack`, install the tarball in a temp dir, and run the MCP smoke client** (recipe in memory: mcp-smoke-client). Expected: requests and results come back with no error.
- [ ] **Step 4: Run `HEAVY=1 npx vitest run test/heavy-compare.test.ts`.** Expected: group 3 reports 0 request differences and 0 result differences.
- [ ] **Step 5: Commit** with the message "MCP server builds requests in Rust; heavy compare checks request building".
