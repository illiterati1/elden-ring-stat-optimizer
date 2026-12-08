# Rust port, part 2: rkyv data files (project 2 of 3)

## Intent

Rust loads the game data from `.rkyv` files instead of parsing JSON. Project 1
(`2026-12-05-rust-request-building-design.md`) moved request building to Rust, which still parses
the JSON text at startup. This project changes only where Rust's data comes from. The reasons are
the same as for the whole port: interest in Rust and type safety. Smaller memory and faster loading
are bonuses.

The format was worked out field by field in a spike (worktree `sc-rkyv-spike`, branch `rkyv-spike`,
2026-12-06/07). This document records what the spike settled and what is left to build.

## Goals

- A Rust tool (now `crates/er-calc/examples/rkyv_spike.rs`; becomes a real binary or npm script)
  turns the JSON files and `regulation-vanilla-v1.17.js` into `.rkyv` files. The extract scripts keep
  writing JSON: JSON stays the source, `.rkyv` is built from it.
- `GameData` loads from `.rkyv` on the page (WASM), in the workers that load data, and in the MCP
  server. Loading reads each file into ordinary Rust structs (see Loading).
- Every result stays the same: the fixtures (`npm run fixtures` outputs, `fixtures/requests.jsonl.gz`)
  pass unchanged, and `scripts/diff_data.py` shows no data lost between each JSON file and the JSON
  Rust writes back from the `.rkyv`.

## Non-goals

- Deleting the TS data and request code, or the page's JSON fetches: that's project 3. During
  project 2 the page still fetches the JSON for its TS code.
- Workers building their own requests from their own data (project 3 or later).
- Zero-copy access (reading the archived types directly). See Loading.
- `saveItems.json` (save import, TS only).
- Changing any result. If a value can't be stored exactly in the format, the build refuses it; it
  never rounds.

## Anti-goals

- A value read back differently from the JSON without a test failing.
- A stale `.rkyv` deployed after the JSON changed.
- Page startup getting slower than JSON parsing.

## Loading (decided 2026-12-07)

**Read the whole archive into normal Rust structs at startup.** Each file is checked (rkyv
validation, then `check_indices`), then deserialized. Measured natively in the spike:

| file     | JSON parse | rkyv check + read |
|----------|------------|-------------------|
| weapons  | (from the regulation file) | 1.4 ms + 0.9 ms names/curves |
| movesets | 24.8 ms    | 0.9 ms |
| ashes    | 7.7 ms     | 0.3 ms |
| enemies  | 4.4 ms     | 0.1 ms |

Rejected: zero-copy access. It would save only these few ms, and the calculator would have to work
on `Archived*` types. Fields the format leaves out (`Skip`, `Unset`) would be missing, and curves
would need looking up by id. Revisit only if loading shows up in a profile.

The one `unsafe` in `crates/er-calc-wasm/src/lib.rs` (the request builder borrowing its own
`Rc<GameData>`) stays as it is: a full read gives owned data, not `&'static` data. Removing it is
separate work.

## The format (decided in the spike)

Shared rules:

- **Exact or refused.** Numbers are stored in the smallest exact form: tenths, hundredths,
  ten-thousandths, millis, u8/u16 with a reserved "none" value. A value that doesn't fit exactly
  (e.g. defense 107.95, `-0`) fails the build with the field name and value. The adapters live in
  `crates/er-calc/src/archive.rs`.
- **Shared parts stored once.** Each file has tables of distinct values (strings, curves, defense
  sets, hit lists, …), and records refer to them by u8/u16 index.
- **Bad indexes refused at load** (`check_indices`, `BadIndex` naming the field, index and table
  length). Accessors index directly with no `.get()` fallbacks.
- **Rare fields boxed** so common records stay small.
- **Order kept**: lists stay in data order, since ties in the optimizer depend on it.
- **No closed enums for things mods add** (attack names, hit kinds, upgrade levels): table indexes
  or plain integers instead.

Per file, with your decisions (details in memory `rkyv-data-format`):

| file | rkyv | gz | JSON gz | key decisions |
|------|------|----|---------|---------------|
| weapons | 305 KB | 94 KB | 74 KB | names rebuilt (base + affinity byte + Bloody bit); no url/variant; weight u16 tenths in TS and Rust; graph stages stored, evaluated at load; graph id sets in a table; status `[u8; 6]`; reinforce u16 ten-thousandths |
| movesets | 557 KB | 144 KB | 137 KB | attacks per hand as (name u8, hits u16, timing); hit kind u8 index; `Recovery` enum; rare timing fields boxed |
| ashes | 191 KB | 54 KB | 44 KB | pooled hit lists, follow-ups and part timings; category lists in a table |
| enemies | 135 KB | 58 KB | 69 KB | pooled defense/negation sets; `Role` enum; NG+ stored, not derived |
| buffs, ammo, buffable | 187 KB | 15 KB | 8 KB | not shaped yet (current structs as they are) |
| **total** | **1.38 MB** | **~365 KB** | **~332 KB** | JSON total 4.37 MB |

Weapons' round trip prints "DIFFERENT" in `rkyv_spike` only because of the graph id set index;
"same as decoded apart from the graph id set index: true" and "same as from JSON: true".

## Build and deploy

- **Committed like `pkg/`.** Cloudflare Pages has no Rust, so the `.rkyv` files are built locally
  and committed (e.g. `public/data/*.rkyv`, or next to the JSON).
- **One file, `public/game-data.rkyv`, with a header:** magic + format version. A wrong file (e.g.
  Cloudflare's `index.html` for a missing path) or an old cached file fails at load with a clear
  message. Staleness is checked by rebuilding: `build_game_data --check` byte-compares the
  committed file with a fresh build from the JSON, run by a vitest (stronger than a stored hash, so
  no hash in the header). Chosen in the plan, 2026-12-07.
- **One command** rebuilds them (e.g. `npm run data:rkyv`), and the data build scripts' docs say to
  run it after changing JSON.
- **MCP package** ships the `.rkyv` files (as it ships the `.wasm`) and reads them from `dist/`.
  `gameDataFiles.ts` lists them. The packed install must pass the smoke client.
- **Compression.** `public/_headers` serves `*.rkyv` as a type Cloudflare compresses (see Open 2);
  without it the download is ~1.38 MB uncompressed.

## Testing

- `cargo test -p er-calc`: per-file round trip (JSON → rkyv → structs equals JSON → structs), the
  refusal cases now printed by `rkyv_spike` as unit tests, and index checks.
- `diff_data.py <json> <json written back from rkyv>` clean for every file (a test or a script step
  in `data:rkyv`).
- Fixtures unchanged with Rust loading `.rkyv`: native golden tests, live WASM compare, request
  fixtures, `HEAVY=1` heavy compare.
- Page: browser engine check, `npm run perf` (no extra renders; startup time recorded before and
  after).
- MCP: smoke client on a packed install.

## Decided by you

- Approach A (page loads only `.rkyv`, the TS UI gets lists/labels from Rust, in project 3) + B
  (same structs, shaped for archiving) (2026-12-06).
- Every field decision listed in memory `rkyv-data-format` (2026-12-06/07).
- Bad indexes are refused, not clamped (2026-12-07).
- Full read into Rust structs, not zero-copy (2026-12-07).

## Open (all settled 2026-12-07)

Plan: `docs/superpowers/plans/2026-12-07-rkyv-data-files.md`

1. ~~Small files~~: archived as they are; shaping them is a maybe-todo (2026-12-07).
2. ~~Compression check~~: measured on a preview deploy 2026-12-07 (temporary branch, deleted).
   Cloudflare does **not** compress `.rkyv` by default or as `application/octet-stream` (557 KB
   movesets sent whole). Served as `application/json` via `_headers` it sends Brotli: 130 KB
   (gzip 141 KB), smaller than `movesets.json` itself over the wire (168 KB Brotli; Cloudflare's
   Brotli level is low). **Decision for the build: a `_headers` rule giving `*.rkyv` a type
   Cloudflare compresses** (`application/json` works; a nicer listed type may too). No
   pre-compressed files needed. Add a check to the deploy notes: `curl -H 'Accept-Encoding: br'`
   shows `content-encoding: br`.
3. ~~Download during project 2~~: fetching both JSON (TS) and `.rkyv` (Rust) until project 3 is
   fine (2026-12-07).
4. ~~Where the spike's code goes~~: no preference from you beyond "save anything useful"
   (2026-12-07). The spike's commits are already clean and pass every test, so merge `rkyv-spike`
   into main as it is (history and size tools kept) and plan the remaining work on top.

## Left to the builder

- File locations and names, the header layout, the hash function.
- The build tool's form (binary in `er-calc`, example, or a separate crate).
- How the page fetches the bytes (`ArrayBuffer` into WASM) and the order of loading.
- Whether the spike's size/layout examples stay (as dev tools) or go.
