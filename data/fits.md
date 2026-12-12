# Fitted and hard-coded values

Every place the calculator uses a value fitted to in-game tests, or set by hand, instead of one read
from the game's data or code. Each one is a lead: finding the game's real rule should remove it.
Add new ones here when they're made, and move them to "Explained" with what explained them.

Details and test evidence are in each table's comments. Open discrepancies are in
in-game-tests.md.

## Damage

- `mergeArmorEffects` (src/app/useBuffs.ts): armor pieces' multipliers with the same conditions are
  added together. The game multiplies the pieces' `*AttackRate`s and truncates the product once to a
  whole percent (er-damage-re): Ansbach's set (×1.05 × 3 × ×1.03 = 1.1474) gives ×1.14 and the
  Dancer's set (4 × ×1.025 = 1.1038) ×1.10 in game, which adding gives too. Adding and
  multiply-then-truncate can differ by a point for other combinations, none tested. The four
  Rakshasa pieces (`atkEnemyDmgCorrectRate`, not `*AttackRate`) are an exact float and multiply
  instead, ×1.0824.
- `flailSweetSpotRate` (src/app/useMovesets.ts): ×1.125 for flails' sweet spot hits, fitted to
  Serpent Flail and Flail tests.
- `STATUS_MOTION_VALUE_FITS` (scripts/build_ash_data.py): Red Bear Hunt's swipes build up twice
  the data's blood loss (a second 45 a frame later).
- `ROW_FITS` (scripts/build_ash_data.py): Barbaric Roar's Fist and Hand-to-Hand two handed charged
  R2 #1's third hit uses its first hit's row, not the data's.
- `CRITICAL_DAMAGE_RATE_MODELS` / `CRITICAL_DAMAGE_RATE_NAMES` (scripts/build_enemy_data.py):
  Crucible Knights take ×0.7 from critical hits, not found in the params.

## Hits counted

What a skill's hits count is often chosen by hand from tests, where the data has more hits than
land on a human-sized enemy:

- scripts/build_ash_data.py: `ROW_REPEATS` (e.g. Nebula's 3 explosions of 11), `NOT_COUNTED_ROWS`,
  `MAIN_HIT_COUNTS`, `MAIN_HIT_KINDS`, `STANCE_ONLY_ROWS`, `CHAIN_SHARED_KINDS`.
- `BOW_HIT_COUNTS` (scripts/build_ash_data.py): Fan Shot, Rain of Arrows and Radahn's Rain.
- `RIPOSTE_OVERRIDES` (scripts/build_enemy_data.py): which ripostes models get where their
  animations don't say.

## Timing

- `STEP_START_DELAY` (2 frames from a press to its animation, scripts/build_ash_data.py and
  `stepStartDelay` in src/app/useMovesets.ts).
- `CHARGING_LAG` (scripts/check_animations.py) and `SKILL_CHARGING_LAG` (scripts/build_ash_data.py):
  the delay through a charged attack's charging window.
- `HIT_DELAYS` (scripts/check_animations.py): powerstance and other hits landing after their
  windows open.
- `HIT_TIME_FITS` (scripts/build_ash_data.py): projectiles' and AoEs' hits, measured.
- `CANCEL_FITS` (scripts/build_ash_data.py): cancels that come earlier or later than their TAE
  flags say (e.g. Darkness and Light 8-10 frames early; Sorcery of the Crozier, Sacred Phalanx
  and Eruption recast only after their animations end, not at their L2 cancels).
- `CANCEL_FITS` (scripts/check_animations.py): weapon attacks' cancels no TAE flag has (the Ruins
  Greatsword's one handed R2 #2 goes on to R2 about 115 frames in, not at its 162-frame end, though
  a Backhand Blade's waits for its end; a lead: SpEffect 172 from 116).
- `LOOP_FITS` (scripts/build_ash_data.py): looping skills' openings and passes (e.g. Spinning
  Wheel).
- `LANDING_TIMES` (scripts/build_ash_data.py): leaping skills' jumps, which no animation times.
- `JUMP_PLAYED_OFFSET` (scripts/build_ash_data.py).
- `STANCE_HOLD_BONUS_DELAY` (scripts/build_ash_data.py): with Rellana's Cameo, stance attacks start
  4 frames after the hold's 20382201 window ends, fitted to all seven stance skills (presser.exe,
  2026-12-01). A lead: the game's rule seems to be about 2 frames after 20382202 comes on, which
  the TAE window's end predicts only to within 0-3 frames.
- `rollButtonAttackStarts` (src/app/useMovesets.ts). (`crouchingAttackStart`, fitted at 15 from
  recordings, is now the crouch's attack flag, 16, measured with presser.exe on 2026-12-01.) The backstep
  attacks' 18 is the medium load backstep's (027010) attack flags, measured with presser.exe
  (2026-12-01; a light load's backstep, 027000, starts them at its flag, 28, also measured). Equip
  load isn't a setting, so the medium load's is used, as for rolls.
- `runningAttackStart` (src/app/useMovesets.ts): 24 frames from the dash press until a running
  attack can be pressed, measured with presser.exe (2026-12-02, R1 and R2; earlier gives a plain
  attack). Not a TAE value: the dash's own timing.

## Stamina

- `STAMINA_FITS` (scripts/build_ash_data.py): e.g. Kowtower's Resentment ignoring the weapon's
  stamina rate.

## Explained

- `DAMAGE_RATE_FITS` (removed 2026-11-30): the Dagger Talisman's ×1.17 doing ×1.16 and the Divine
  Beast Head's ×1.05 doing ×1.04. The game keeps a hit's `*AttackRate` product as a whole percent,
  rounded down in single precision (116.99999, 104.99999): `getAttackRates` in
  src/optimizer/build.ts, found with tools/ce/damage_rates.lua.
