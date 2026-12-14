---
name: in-game-test
description: 'Record or investigate an in-game test result for the stat calculator — timing (frames from the press), stamina, damage, roll-outs, enemy stats — or pick the next test to run. Use when the user reports numbers seen in game ("X timing: l2 859, hit 996…", "X does 1234 on the dummy"), asks what to test next, or asks why a calculated value disagrees with the game.'
---

# In-game tests

Brendan tests the calculator's predictions in game and reports raw numbers. Your job: compare them
with what the calculator says, find why any differ, fix the data or code, lock the result into a
test, and update the to-do lists.

**Invoked with no argument (or about logs):** check every er-logger log newer than the last one
checked, not just the newest. Memory `er-logger-log-coverage` names the last log checked; list
`tools/er-logger/logs/` and take every CSV after it (by name, which sorts by time). Summarize each
with `node tools/er-logger/summarize.mjs "<log>"` (with no argument it does only the newest).
Don't skip a log that summarizes to nothing: read its CSV, since a log can still hold a test.
Lines starting with `//` are notes you added (e.g. which buffs or debuffs were on). The summarizer
prints them as `note:` lines; take them into account. The summarizer shows only each attack's first
stamina drop and leaves out status-only hits (e.g. clouds), so read the CSV for those. Work out from
each log's equipment lines and animations what was tested, then follow the workflow below for each.
When done, replace the line in `er-logger-log-coverage` that names the last log checked with the
newest one. Don't list commits there: they're in `git log` ("Record … as tested (er-logger)").

**Logs don't record talismans or armor.** Start with no buffs. Don't read the save for them. If the
damage doesn't fit, ask which talismans and armor were worn, then pass them to predict.ts by name
(`--buff`: buffs.json has talismans and armor too); don't guess setups.

**Check every cast in the log**, including the last one, before reporting: each step's timing,
cancels and roll-outs, stamina, FP, and each hit's damage, stance and buildup. Don't stop at the first
mismatch or report from the first cast alone.

## Where things live

- `data/in-game-tests.md` — predictions not yet checked in game, numbered (#), by section: Timing,
  Stamina, Damage, Discrepancies to look into, Roll-outs, Enemy scaling, Not timed. Its header says
  how tests are measured. New rows take the next unused number (check `git log -p` on the file too:
  numbers aren't reused).
- `known-issues.md` — public list of what's wrong or untested in the app (linked from the page).
  Update it when a test fixes or confirms an issue listed there, or finds a new one that won't be
  fixed now.
- `test/in-game.test.ts` — tested results, mostly as case objects run by the harness in
  `test/inGame.ts` (read its header comment: it has an example). `inGameCases([...])` is for
  numbers seen on the training dummy or another enemy (damage, stance, status, stamina; weapon or
  Ash of War attack); `ng1DummyCases([...])` is for er-logger logs on the NG+1 dummy (hits, stamina,
  frames from the press). A case's `note` is the in-game comment verbatim (what was seen in game,
  and when the calculator is off by a frame or two: "164 … (162 here)"); its other fields are the
  calculator's values to pin. Logic (chain limits, the optimizer, comparisons between attacks) stays
  a hand-written `it` in `describe("attacks")` and similar. It runs the Rust engine through the
  WASM; its helpers (`getWeapon`, `getAttackData`, `getAshAttack`, `getBuffEffects`,
  `optimizeBuild`, …) are in `test/engineApi.ts`, which takes no movesets or ashes arguments and
  gives buffs, ammunition and enemies as `gameBuffs()`, `gameAmmo()` and `gameEnemyAreas()`. After
  a change in `crates/`, run `npm run wasm` before the tests.
- `scripts/build_ash_data.py` — skills' data and timing. Override tables, each with comments citing
  the in-game measurement: `HIT_TIME_FITS` and `MEASURED_HIT_TIMES` (projectile/AoE hit times),
  `CANCEL_FITS` (re-use and roll cancels), `ANIMATION_SEQUENCES` (several animations in a row, e.g. a
  tapped charged skill), `LOOP_FITS`, `LANDING_TIMES`, `READY_TIMES`, `ROW_REPEATS` (how many times a
  row hits), `ROW_FOLLOW_UPS` (rows' version/follow-up labels), `SKILL_NOTES`. Keys are usually
  `(skill name, part label)`; the label changes if the skill is split into versions.
- `scripts/check_animations.py` — weapon moveset timing and its tables; also the `Animations` reader.
- `scripts/build_moveset_data.py` — moveset attacks' data (`MOTION_VALUE_FIXES`, `BASE_STANCE_FIXES`,
  `CHAIN_LENGTHS`, …). Moveset tests are in `describe("attacks")` and
  `describe("powerstance off hand weapons")`.
- `scripts/build_enemy_data.py` — enemies.json (defenses, negations, stance rates, critical effects);
  `scripts/check_enemy_stats.py` checks it against the enemy stat sheets. Enemy tests are in
  `describe("NG+ enemy stats")` and `describe("Night's Cavalry and human enemies in game")`.
- `data/fits.md` — every value fitted to a test or set by hand, rather than read from the game.
- Memory: game data paths and how to dump animations (`game-data-paths`), the training dummy's stats
  (`training-dummy-npc`), and `todo-index` for all other to-do lists.

## Tools

Use these instead of writing your own dumps:

- `npx vite-node scripts/predict.ts -- <weapon ID> [--ash <ID>] [--anim <IDs>] [--left <ID>]
  [--enemy <NpcParam>] [--ng 0] [--buff <names>]` — the calculator's numbers for a logged weapon:
  each step's stamina, timing and cancels, each hit's damage, stance, buildup and frame, on the NG+1
  dummy (negations included) unless told otherwise. Its header lists every option.
- `presser.exe` (tools/er-logger, Windows) — presses buttons at exact frames while er-logger runs:
  `r1|r2` into a stance (Rellana's Cameo), `backstep|roll|crouch`, `jump`, `run` (with `--next` for
  a repeat), and `enemy <anim>` (attack k frames into an enemy's animation). Modes and options are
  in `Presser.cs`'s header. Suggest it when a test needs frame-exact presses.
- `node tools/er-logger/timeline.mjs "<log>" [from] [to]` — every event of a log, a line per frame,
  with frames into the current animation by the logger's count and by wall clock (`~`; the count
  falls behind on long animations). For what summarize.mjs leaves out: later stamina drops,
  status-only hits, recasts that keep the animation ID. `--no-held` drops button presses,
  `--no-hp` / `--no-stance` the enemy's hp and stance lines; pass a frame range too.
- `python3 -I scripts/param.py <param> <ID or pattern…> [--fields REGEX] [--all] [--diff]` — rows
  of a game param table (`data/*-vanilla.csv`; name or part of it: atk, bullet, speffect,
  EquipParamWeapon), non-zero fields only; `--diff` lists only the fields that differ between rows.
  Use it instead of writing CSV readers.
- `python3 -I tools/er-logger/tae_windows.py --full <anim IDs>` — an animation's hit windows,
  judges, cancels (first and every window), speed changes and SpEffect windows (100285: charging),
  in 60 fps frames from its start with speed changes applied, so they compare with the log's
  "frames into the animation" directly. IDs as the log has them (e.g. 820040000).
- `python3 -I scripts/bullet_chain.py <behavior ID | bullet:ID | atk:ID>` — the behavior → bullet
  chain with each bullet's speed, life, radius, spread, delays, re-hit time and attack, following
  `HitBulletID` and `intervalCreateBulletId`. A skill window's behavior is 600000000 + the weapon's
  behaviorVariationId × 1000 + judge % 1000.
- `python3 -I scripts/diff_data.py data/game/<file>.json [rev] [--entries]` — what a rebuild changed
  in a data file (ashes, movesets, enemies…), by path (against HEAD by default). movesets.json is
  compared with its step-list pool expanded, since a rebuild can renumber the pool.

## Conventions

- Timings are frames at 60 fps from the press. The calculator adds a 2-frame delay before a step's
  animation (`STEP_START_DELAY`), so a table entry for something seen N frames after the press is
  `(N - 2) / 60` from the animation's start.
- Animations' own times are at 30 fps (TAE). Quick L2 cancel is flag 103, normal L2 is 104; which
  counts depends on SwordArtsParam `artsSpeedType` (`QUICK_SKILL_SPEED_TYPE`).
- A charged skill's animation 40000 is the start/charged one, 40001 often its tapped release, which
  starts when the charging SpEffect (100285) window opens. Ask which version was tested if unclear.
- Damage tests: usually +25 (or +10 for somber) with 99 in every stat on the Boss Arena training
  dummy. Older tests used it at NG (123.2 defense, no negation). er-logger logs are at NG+1:
  defense 144.4. Logs from 2026-11-26 on also have negations for every damage type: slash -10,
  strike -20, pierce -30, magic -5, fire -15, lightning -25, holy -35 (standard physical 0). Pass
  all of them in new tests. `ng1DummyCases` (and `onNg1Dummy`, which builds the same
  enemy) in `test/inGame.ts` already do; use them, don't write another copy.
- Within 1–2 frames of the game counts as matching; record both numbers rather than fitting.
- A timing about 2 frames off is often a cancel's early window (TAE event 300, "ActivateJumpTableEarly"):
  check `tae_windows.py --full` before fitting.
- Tests run in the Boss Arena mod. If a whole weapon's damage is off (not one attack), diff its
  params against vanilla first (memory `boss-arena-mod-differences`).
- In test comments and `data/in-game-tests.md`, state results plainly ("untested", "probably"); never
  write "the user".

## Workflow

1. **Find the prediction.** Look the test up in `data/in-game-tests.md` and the existing test (if
   any). Get the calculator's current numbers with `predict.ts`. If it can't give what the test
   needs (an option, a setup, a number it doesn't print), extend predict.ts rather than adding
   temporary logging to a test, and commit that with the test. A test's own `optimizeBuild` call
   needs the dummy's negations passed in for every damage type (see Conventions), not only the one
   the attack seems to do.
2. **If they differ, find why** from the game data rather than fitting blindly: the skill's
   animation file (600 + `swordArtsTypeNew`), its windows, cancels and charging start
   (`tae_windows.py --full`), and the generated `data/game/ashes.json` entry. Check you're timing the right
   animation/version. Ask Brendan only for what the data can't tell you (e.g. was that a second
   press?) — and say what you found first.
   **Explain odd results, don't just fit them.** When the game disagrees with the data in a way that
   looks strange (a row that never hits, a hit that lands late, a version that does the same as
   another), trace why: follow the behavior → bullet chain (`bullet_chain.py`), compare the bullets' fields (speed, life, radius, numShoot), check the animation's other windows. E.g.
   Wall of Sparks charged's 165 explosions "never hit" because their wall flies ~4.9 m, past the
   dummy. If you can't find the reason, say so in the override's comment, and add a row to
   `data/in-game-tests.md` for anything that would settle it.
3. **Fix** in the build script (a cited override, or a real rule if it generalizes), rebuild with
   `python3 -I scripts/build_ash_data.py "<Game>"` (or the moveset/enemy build script), and check
   with `scripts/diff_data.py` that the rebuild only touches what you meant. Then `npm run data:rkyv`
   (rebuilds `public/game-data.rkyv`; `npm test` fails until you do). Every fitted or
   hand-set value gets a line in `data/fits.md` in the same commit, and "Fitted (data/fits.md)" in its
   code comment; when a test explains one, move it to that file's Explained section.
4. **Lock it in:** add a case to the nearest `inGameCases` or `ng1DummyCases` table (or extend the
   case already there), with the in-game numbers in `note` and the calculator's values in its
   fields. Don't weaken an existing check to make a case fit: add a harness field when two tests
   need it, otherwise keep a small hand-written test. Mutation-check it: change one expected
   number by 1 and see exactly that test fail.
5. **Update lists:** remove the row from `data/in-game-tests.md`; add rows for anything new left
   untested (e.g. the other version of a split skill); update `known-issues.md` if affected.
6. **Verify:** `npx vitest run` (vite.config.ts skips `.claude/` worktrees),
   `npx prettier --check` on changed files.
7. **Commit** straight to main (allowed), message like "Record <Skill>'s timing as tested", with
   the in-game numbers vs. calculated in the body.

When asked what to test next, suggest a few rows from `data/in-game-tests.md`, grouped by weapon so
one trip in game covers several.
