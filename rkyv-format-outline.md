# rkyv data format: outline for review (spike, approach B)

Spike: worktree `../sc-rkyv-spike`, branch `rkyv-spike`, program
`crates/er-calc/examples/rkyv_spike.rs` (`cargo run --release -p er-calc --example rkyv_spike`).
Files written to /tmp/rkyv-spike/. Every file reads back identical to the data it came from.

## Sizes

| file      | records                         | rkyv     | rkyv gz | JSON     | JSON gz | check  |
|-----------|---------------------------------|----------|---------|----------|---------|--------|
| weapons   | 3,296 weapons                   | 2.29 MB  | 214 KB  | 1.15 MB  | 74 KB   | 0.4 ms |
| movesets  | 488 movesets, 6,883 steps       | 3.44 MB  | 224 KB  | 2.07 MB  | 137 KB  | 0.4 ms |
| ashes     |                                 | 1.37 MB  | 101 KB  | 0.47 MB  | 44 KB   | 0.2 ms |
| enemies   |                                 | 0.83 MB  | 121 KB  | 0.62 MB  | 69 KB   | 0.1 ms |
| buffs     |                                 | 0.16 MB  | 10 KB   | 35 KB    | 5 KB    | 0      |
| ammo      |                                 | 21 KB    | 2 KB    | 15 KB    | 1 KB    | 0      |
| buffable  |                                 | 9 KB     | 3 KB    | 5 KB     | 1 KB    | 0      |
| **total** |                                 | **8.1 MB** | **675 KB** | **4.4 MB** | **330 KB** |   |

How it got there (first try, current structs unchanged: 33 MB raw, 1 MB gz):
1. Keyed tables (by damage type, by attribute) stored as only their present entries: 33 → 9.4 MB.
2. Empty numbers stored as NaN in the number's own 8 bytes (rkyv "niche"), not 16 bytes.
3. Weapons' `attack_element_correct` table shared (27 distinct across 3,296 weapons, as in the
   regulation file): weapons 3.6 → 2.3 MB.

"check" is rkyv's validation of the bytes before reading (native; WASM maybe 2-3x slower).
Loading is then free: no parsing, the data is read where it lies.

## The files

One file per source file. Each record keeps its current Rust struct (crates/er-calc/src/requests/
data.rs, weapon.rs); fields are as there. Archived record sizes:

| record                       | bytes | notes |
|------------------------------|-------|-------|
| Weapon                       | 320   | + its strings, sparse tables; shared parts stored once |
| PooledMoveset                | 136   | attack names → pool index (IndexMap) |
| StepTiming                   | 216   | 17 optional numbers, ~8 set on average |
| MovesetHit                   | 136   | was a 4-5 element array; details optional |
| MovesetHitDetails            | 88    | |
| Skill / SkillHits / AshWeapon| 248 / 168 / 48 | |
| Buff                         | 184   | |
| Enemy                        | 192   | |
| AmmoGroup                    | 120   | |

### Encoding rules (apply to every file)

- **Keyed tables** (`ByType<T>`, `ByAttribute<T>`, TS `Partial<Record<…>>`): a list of
  `(key: u8, value)` in key order. Reading one key scans at most 12 entries.
- **Optional numbers** (`Option<f64>`): NaN means "none". So a real NaN can't be stored there;
  the build fails if one appears. (Curves keep their index-0 hole as NaN; they're plain lists.)
- **Shared parts** (`Arc` today: reinforce params, status tables, scaling curves,
  attack_element_correct, scaling tiers): stored once, weapons point at them.
- **Maps keep their order** (`IndexMap`): rkyv's archived IndexMap gives lookup by key *and*
  the file's order, so "in the order the data lists them" still holds.
- **Movesets keep the pool**: attacks name a pool entry by index; nothing is expanded.

### Proposed for the real build (not in the spike yet)

- **weapons file root = IndexMap<name, Weapon>** (today `Vec<Arc<Weapon>>` + a HashMap built at
  load). Lookup by name and regulation order both come from the file; nothing is built at load.
- **Header** on each file: format version + hash of the source JSON. A stale or mismatched file
  fails at load with a clear message (doubles as the stale-build check).
- **Values stay f64**: no f32/u16 narrowing (option C, rejected), so outputs stay exactly equal.

## Open

- **Download is ~2x JSON when gzipped** (675 vs 330 KB; +~345 KB). Binary numbers compress worse
  than short decimal text. Ideas, unmeasured: share more repeated records (enemy stat blocks,
  identical step timings), intern repeated strings (attack names: 194 KB across 488 movesets),
  Brotli instead of gzip (Cloudflare serves Brotli to browsers).
- **Cloudflare compression for `.rkyv`**: Pages may not compress an unknown binary type by
  default. To check: serve as a type it compresses, or ship pre-compressed and decompress in the
  browser (DecompressionStream).
- Memory: 8.1 MB in WASM memory, replacing 4.4 MB of JSON text on the page plus the JS objects
  and Rust structs parsed from it.
