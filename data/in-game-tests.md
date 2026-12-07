# In-game tests to do

What the calculator predicts but nobody has checked in game yet. Timings are frames at 60 fps,
from the press that starts the attack (the skill's L2, or the first R1/R2), with each next press as
soon as possible. Tested results go in the tests (`src/optimizer/optimizer.test.ts`) and the build
scripts' comments; then remove them from here. `scripts/predict.ts` gives the calculated values.

- Flails' sweet spot (×1.125) is only for hits that land in it: when their window opens, or
  check_animations.py's HIT_DELAYS after (tested: powerstance L1, crouching L1, two handed R1s and
  R2s, logs 2026-11-27 17-32-52 and 17-48-58). Untested hits whose window opens a frame before it,
  so calculated without it: mounted R1 #2, mounted R2, mounted charged R2. Check one on the dummy.

- Dynastic Sickleplay's steps 40085-40088 (Obsidian Lamina): their R2 opens at 46, not 42 as in
  40080-40083 (tested on the NG+1 dummy, log 2026-11-29 14-04-33: 18 stamina each, #1's R2 44
  frames in), so #1 would hit 4 frames later after them. To settle: a few steps in those
  directions, each followed at once by R2.

- Torch Attack one handed, with a Torch +0 in the left hand (L2): its own animations (a617 40010/
  40011, then 40040/40041; build_ash_data.py), not the R2s it does two handed (tested). Tapped,
  each step 77 with 11.5 stance and 13 stamina, hits 39 and 37 frames after their presses, the
  chain repeating every 79 + 61 frames. Charged, 138 with 34.5 stance and 20 stamina, hits 66 and
  62, every 108 + 90. (A right hand torch's one handed L2 punches with the empty left hand:
  a42_035000, 5 damage.) Tested: the tapped #1 from a Beast-Repellent Torch +25 in the left hand
  (a Torch +25 in the right; log 2026-11-29 15-13-09), 545 with 11.5 stance, 14 stamina, 39 frames
  after the press, as calculated. Still untested: the tapped #2, the charged chain, the cycles.

- Golden Tempering's half-charged R2 (Ornamental Straight Sword, released before its fourth
  thrust; hits and stamina tested): its cancels are the R2's from its release, 94 frames in, so R2
  again 148 frames after the press and a roll 148. Also untested: whether a release before the
  first thrust (once its tapped R2 window, JumpTable 7, has closed) still waits until 94.

- Moon-and-Fire Stance's R2 (Rellana's Twin Blades +10): its flame pillars (246 each on the NG+1
  dummy) rise at random spots up to 12 m away (Bullet 200003093), two a cast; the calculator counts
  one. They hit once and twice in two casts (log 2026-11-28 20-23-37). To settle: count the pillar
  hits over 5-10 casts at point blank. Its roll (190 frames after the press here) is untested: mash
  B from about 160 frames in.

- Tremendous Phalanx's R2 follow-up (Moonrithyll's Knight Sword +10; a967 40010): 1710 with 15
  stance on the NG+1 dummy here, 30 stamina, R2 92 frames into the cast and its hit 42 after its
  press. Left alone, the cast's swords hit 195-196 frames in (tested, log 2026-11-28 21-12-34), after
  the R2's hit: whether they fire at the R2 instead, as Glintblade Phalanx's do, isn't known. The
  cast's roll came 100 frames in (102 here); the R2's (90 here) is untested. To settle: R2 mashed
  out of the cast a few times, then a roll out of the R2.
- Unending Dance's roll out of its opening (Dancing Blade of Ranah +10): the opening (a909 40050)
  has no roll window, so it's assumed to be its loop's first (40051, from its start), 45 frames
  after L2 here. Rolls out of its ends (40053, 40054) and a pass's end are tested (log 2026-11-28
  21-20-23). To settle: hold L2 and mash B from the press.

- Backstep attacks repeated (backstep at the attack's roll cancel, attack 18 frames into the
  backstep): tested on a one handed Queelign's Greatsword's backstep R1 (presser.exe, 2026-12-01,
  78 frames apart). Untested: the powerstance backstep L1 (assumed the same as the R1, 18 frames in
  at a medium load; its flag 16). To settle: `presser.exe` with an L1 mode, on a powerstance.

- Running attacks repeated (holding the dash through the attack: the next one at its move cancel):
  tested on a one handed Queelign's Greatsword's running R1 and R2 (presser.exe run, 2026-12-02).
  Untested: the powerstance running L1 (assumed the same: 24 frames of dash, then its move cancel),
  and other equip loads (the dash's 24 frames may depend on it). To settle: `presser.exe run` with
  an L1 mode, on a powerstance.

- Claws' powerstance L1 #1 (a22 034000; Raptor Talons, Bloodhound Claws, Claws of Night,
  Hookclaws, Venomous Fang): its TAE has a block cancel (flag 22) at 54 frames and no jump (flag
  32), the only powerstance L1 in the game like that (every other step, the claws' #2-#6 included,
  has a jump and no block), so maybe a 22-for-32 slip. The calculator follows the TAE: no jump
  after it. To settle: after #1 alone, mash jump from about 40 frames in, and separately hold block
  (does it start at 54?).

## Discrepancies to look into

"Minor:" marks ones that are only a frame difference of 4 or fewer.

- Sentry's Torch and Lamenting Visage are both just labeled 'Skill' when fixed skills are selected

- Charged R2 on Night's Cavalry (two handed Broadsword +0, 10 Str and Dex, NG; log 2026-11-29
  16-47-04): its one hit did 106 to the rider and 147 to the horse, 1.10× the calculated 96 and 133,
  where every R1, rolling R1 and R2 matched (and both took the 0.2× stance, 6.6). It landed during
  the rider's attack 3003010, but R1s during that attack matched, and counters only boost pierce.
  Retested at 99 in every stat, NG+1 (logs 2026-11-30 18-45-28 and 18-46-42): 13 charged R2s
  matched, 164 / 228, idle or during its attacks (3003010 among them), and 244 on
  the dummy. A Giant-Crusher's charged R2s matched too (log 2026-11-30 19-24-58), one 24 frames
  into 3003010. Retested at the old setup, 10 in every stat, NG (log 2026-11-30 19-30-52): 9
  charged R2s did 96 / 133 with 6.6 stance, as calculated, 20 and 48 frames into 3003010 among
  them, as did its R1s, rolling R1s, R2s, jumping R2 (96, 4.4 on the horse) and Small Riposte
  (407). So the 106 / 147 is a one-off; the only thing not repeated is a hit 14 frames into
  3003010 entered from 3009500.

- Fia's Champions from the Boss Arena menu (Flame Art Longsword +25 two handed, 10 in every stat,
  NG, no talismans or armor; log 2026-11-30 19-51-28). Order: the Twinblade champion, then Rogier,
  then the Staff champion, Lionel and the Greataxes champion together (slots BFD800 with 833 HP,
  BFD000, BF4800 with 1,216). The Twinblade champion's and Rogier's R1s matched (pinned). Every
  hit in the third wave is low (calculated before human base defenses were floored, which moves
  these by 1-2 at most):

  - Lionel (523290066, CharaInitParam 23290): R1s 254 / 256, all within 40 s of Flaming Strike's
    90 fire buff; calculated 289 / 291 with it, 231 / 234 without. His armor (Lionel's set,
    640000-640300) gives our 33.6% standard and 29% fire negation, and his NpcParam SpEffects
    match Rogier's except animation offsets. Same 254 while holding his shield (513045111) and
    attacking (151030505, 39030000), so not guarding. A 23032300 R1 did 228.
  - Greataxes champion: R1 #1 208 unbuffed (the first buff had run out), during its attack
    31034400; calculated 220.
  - Staff champion: one R1 84 with the buff on, calculated 312; probably blocked (see below).
  - Flaming Strike #1 (663040000): calculated 366. First cast (buff not on yet): 189 on the
    Staff champion and 330 on Lionel, same swing. Later casts: 331 on the Staff champion and
    329 on the Greataxes one (same swing), then 329 twice on the Greataxes one.
    To settle: fight the third wave's champions alone, or in vanilla Deeproot.

  Retest with a Coded Sword +10, 99 in every stat, NG+1 (log 2026-11-30 20-23-29, same order):
  every champion matched, Lionel and the third wave included (pinned), once human base defenses
  were floored (the hits fit holy defenses that only the floored base gives), so their data
  holds; the gaps above are something about that fight or the Flame Art Longsword's buff. Two
  low hits, both R1 #2, probably blocked (you, 2026-11-30): the Twinblade one 259 in 13019000
  (calculated 370, 30% cut) and the Staff one 196 in 19000 (344, 43% cut). Their weapons
  (CharaInitParam wepParamType 1, IDs 3610/3611, 3710/3711) aren't in EquipParamWeapon, so
  their guard cut rates are unchecked. Hits on guarding enemies aren't modeled.

- Night's Cavalry's horse after its rider died (Iron Ball +0 two handed, 99, NG+1; log 2026-11-30
  19-18-09): the riderless horse (10200, from 3020) took a jumping R2's two hits as 286 with 5.76
  stance, 2 frames after the rider's death; calculated 216 (2 × 108) and 4.8. The stance is ×1.2,
  the damage ×1.32 (1.2 × 1.1; a ×1.2 to the attack before defense gives the same ratio on the rider
  as on the horse, since both see the same attack, and the thrown rider's 188 for 156 in the same log
  is ×1.2). The ×1.1 may be the Broadsword's charged R2 one above. A Giant-Crusher charged R2 that
  killed the rider hit the horse on the same frame for the usual 417 (log 2026-11-30 19-24-58). To
  settle: more hits on the horse right after killing the rider.

- Square Off's R2 on Night's Cavalry (Flame Art Broadsword +0 two handed, 10 in every stat, NG;
  log 2026-11-30 19-41-18): 245 to the rider and 280 to the horse with 8 stance, 41 stamina and 8
  FP (279 for the horse here, five casts; its R1 161 and 6, 24 stamina, 6 FP, as calculated). One
  cast (R2 pressed at frame 2978, out of the stance at 2947) did 323 to the horse, ×1.15, 59
  frames into its attack 3006, and the log shows no stamina or FP spent for it. The cast before
  (2850) spent its 41 and 8 but was interrupted by a hit before landing. To settle: whether an
  interrupted Square Off's next cast is free, and what it does.

- Minor: Uncharged releases' cancels 2 frames late in game: in a tapped skill's release, cancels came 2
  frames after the calculator's, which counts them from the release's start without the 2 frames
  it adds for a step's own animation. Thundercloud Form's release (a826 40001; log 2026-11-28
  21-18-55): L2 again 114 frames in by wall clock, rolled out 106 (112 and 104 here). Revenger's
  Blade's (a910 40001; 21-22-14): L2 again 44, rolled out 52, R2 follow-up 32 (42, 50, 30 here).
  Fixing it moves every uncharged version's cancels and cycles. To settle: one more skill's tapped
  release, its L2 and roll mashed, e.g. Glintstone Dart's (its R2 82 after L2 in game, 81 here).

- The Dragon Halberd's Spinning Slash's frost (+10; log 2026-11-29 14-00-44): on the NG+1 dummy its
  hits built up 44, 34 and 47 frost (four #1s, two #2s), not the calculated 45, 35 and 49 (its 70
  frost weapon buff times status motion values 65, 50 and 70), which the first matched at NG (45).
  Blood loss and scarlet rot matched on the NG+1 dummy in the same session (the Girandole's, the
  Rotten Crystal Spear's). To settle: the skill at NG again, and another frost weapon buff at NG+1.

- Kowtower's Resentment's stamina (Gazing Finger +10; log 2026-11-29 13-32-30): it costs its
  behaviors' 20, 10 and 25 unscaled, where the finger's staminaConsumptionRate (0.935) would give
  18, 9 and 23, as Blood Tax's rate (0.87) applies to its costs (STAMINA_FITS). Its windows are
  PCBehavior ones (event 307, type 8). To settle: another skill whose stamina comes from type 8
  PCBehavior windows, on a weapon whose rate isn't 1.

- Recasts that wait for the animation's end (log 2026-11-29 13-44-25, the Watchdog's Staff's
  Sorcery of the Crozier, and 13-45-50, the Cleanrot Spear's Sacred Phalanx, both +10): L2 mashed,
  neither was used again at its L2 cancel (106 and 140 frames in), only from a press after its
  animation ended (129 and 196), which CANCEL_FITS now gives. Why isn't known: Troll's Roar's
  recast, its L2 and quick L2 flags opening together too, came at its cancel. To settle: Sacred
  Phalanx with L2 mashed from about 130 frames in (one press, at 164, was seen), and another skill
  whose animation is in the same files (a787, a792) if any. Eruption does the same (a656, idle at 230,
  logs 2026-11-26 17-56-45 and 2026-11-30 18-33-24; fitted).

- Dragonform Flame's second hit (Forked-Tongue Hatchet +25; log 2026-11-29 13-06-11): its stream
  (Bullet 200003190) can hit again after 1 s, so about 118 frames in, but it hit the second time
  144-166 frames in (fitted at 150), and never a third time though the stream lasts to 200. To
  settle: one cast standing still, not turning, to see if the stream's sway explains it.

- Red Bear Hunt's extra blood loss (Red Bear's Claw +10; log 2026-11-29 14-16-59): each swipe's 45
  comes with a second 45, without damage, a frame later, for #2 (90) and #3 (135; fitted), but #1
  only once in five (chained from #3; 45 the other four, on its own). Fitted as 90 for #1. To settle:
  a few #1s chained from #3 and a few on their own.

- Minor: Flame Spit's second L2 press (One-Eyed Shield +10, two handed; log 2026-11-29 14-33-12): with L2
  pressed again 107 frames into raising the shield (40000), it went on to 40003 at 109, then spat
  (40004) 7 frames later, its hit 124 frames into 40000 (120 here); the other cast (40030) spat at
  109 on its own, its hit 119 frames in. To settle: a few casts tapped once, and a few pressed again.

- Discus Hurl's release (Smithscript Shield +25; log 2026-11-29 14-34-48): its 302 hit 41 frames
  in from the third cast on, not in the first two, whose strikes (727) did hit. To settle: a few
  casts from the same spot, after standing still.

- Death Flare (Eclipse Shotel +10; log 2026-11-28 21-21-31): its flare did 1298 on the NG+1 dummy
  twice, a point more than the calculated 1297 (its stance and timing match).

- Status buildup rounding: each hit's buildup is now rounded down, the weapon's share and the
  hit's own scaled effect each on their own (er-logger: Corpse Piler's 118 and 124, Blood Blade's
  221 on an Occult Uchigatana, Shriek of Milos's 41 and 46; the game's meters are whole numbers).
  Older readings from before er-logger said one more for Blood weapons at 99 Arcane: 118 blood
  loss where it's now 117 (117.67 a hit: Bloody Longsword's Repeating
  Thrust, Square Off, Storm Assault, Storm Blade, Sword Dance; Blood Backhand Blade's Swift Slash;
  Blood Brass Shield's Shield Bash; Blood Milady's Wing Stance R2), 112 for the Blood Sword Lance's
  111.9 (now 111), 59 for 58.8 (58), and Reduvia's slash 209 (208: 99.5 + 109.45). To settle: one
  hit of a Bloody Longsword +25's Square Off or R1 with er-logger (117 or 118).
- Minor: The Queen's Black Flame's cancels (Godslayer's Greatsword +10; log 2026-11-28 21-06-44): 2 frames
  early, as other sped-up skills' (a770, its 40000 at about 1.32 speed): #2 158 frames into #1 (160
  here), #1 162 into #2 (163), rolls 184 into #1 (186) and 158-160 into #2 (162). Its black flame
  restarting #1's (16 + 21 ticks) is modeled (HpDamage restarts, spCategory 20); untested: Corpse
  Wax Cutter's 860, the only other category 20 burn, recast before its 21 ticks end (it should
  restart too).

- Minor: Establish Order's roll cancels (Golden Order Greatsword +10; log 2026-11-28 20-50-57; a822 40000
  and 40010, both sped up): rolled out 123 frames into #1 and 150 into #2, not mashed, though their
  roll cancels (124 and 151 at real speed, 126 and 153 with the press's 2) say later. Its other
  timings match. To settle: mash B from about 110 frames into #1 and 140 into #2.
- Dragonwound Slash charged's cancels (Dragon-Hunter's Great Katana +10; log 2026-11-28 21-41-37;
  a900 40000, no speed changes): mashed, it rolled out 126 frames in, though its roll cancel's
  early window (flag 26 from 65 at 30 fps) says 130, 132 with the press's 2; with L2 mashed, the
  tapped recast's release (40001) came 212 frames in, so its 40000 about 163 in, where its L2
  cancel's early window says 166 (168). Its stamina and hits are on time (83 and 85-89 in), as is
  the tapped version's roll (60 into 40001). To settle: mash B from about 110 frames into the
  charged one, and L2 from about 150, a few times each.
- Shriek of Milos's R2 out of the shriek (Sword of Milos +10; log 2026-11-28 21-02-19; a815 40000,
  no speed changes): mashed, R2 #1's animation started 154 frames in, though its right hand attack
  cancel (flag 4 from 83 at 30 fps, its early window from 79) says 158, 160 with the press's 2. Its
  shriek (stance and stamina at 86) is on time. The calculator doesn't chain the shriek into its R2s
  yet, so nothing uses it. To settle: R2 mashed out of it a few more times, and a roll (146 here).
- Moonlight Greatsword's R2s (Dark Moon Greatsword +10; log 2026-11-28 21-01-21; a129 030600-615):
  R2 #2 92 frames into R2 #1 and a roll 94, mashed, where the calculator says 98 for both. R2 #1's
  release came 20-21 frames into its start, as its charging window opens (20 at its 1.2 speed), not
  the 22 that CHARGING_LAG gives; and R2 and roll came 72-73 frames into the release, before its R2
  flag (116) and roll cancel at 74, where other skills' come 2 frames after. The charged R2s' cancels
  were 3 frames early too: 121 and 141 frames in, 124 and 144 here. The hits are on time. To settle:
  tapped R2s with R2 released before its charging window (R2 #2's release, 31 here, was held up),
  and rolls out of R2 #2 (103 here) and charged R2 #1 (118) with stamina to spare.
- Darkness and Light (Sword of Darkness and Sword of Light +10; logs 2026-11-28 19-55-04 and
  19-55-51; a903 and a902 40000, the same cancels): mashed, both recast 260 frames after the last
  cast, though their L2 cancel (flag 104 from 147 at 30 fps, with its early window) says 271, and
  Light rolled 199 frames in, though its roll cancel (116) says 209. Both fitted (CANCEL_FITS). Their
  attack windows are on time (stamina at 37 and 93), and nothing in their TAE explains cancels 8-10
  frames early. To settle: mash B and L2 faster (every 3-4 frames) from about 180 frames in, and try
  an R1 (flag 4, 253 here) and a quick item (flag 107, about 259), to see whether everything after
  the attack windows is early by the same amount.
- Minor: Night-and-Flame Stance's R1 (a819 40060; log 2026-11-28 19-59-10): an R1 out of it, buffered, 160
  frames in and a roll 158, where its cancels say 164 and 162; fitted. Its R2's (40070) roll was on
  time. To settle: R1 and roll mashed out of the R1 a few more times, and its R2 cancel (160 here).
- Needle Piercer (Leda's Sword +10; log 2026-11-28 20-23-02): 9 of its 10 needles hit the NG+1
  dummy in both casts, where an earlier test by eye counted 10 (the calculator counts 10). Each
  needle flies 30 m/s for 0.3s (Bullet 200003276), so range may matter. To settle: cast point
  blank and at 3-5 m, and count. Its roll (106 frames in here) is untested: the log's came on B's
  release at 123, so mash B from about 100.

- Rellana's Cameo's start (logs 2026-11-28 17-15-47, Wing Stance on a Quality Milady +25, and
  20-56-25, Muleta on Leontiel's Greatsword +10): stance attacks get ×1.45 only out of the stance's
  hold (40051), once its 20382201 window is over (20382202 replaces it, firing 20382203 then
  20382204). Wing Stance's attacks 13 frames into the hold got it (its window 2-10); Muleta's R2
  19 frames into it didn't (its window 10-18), ones 41-69 in did. The calculator starts them 3
  frames after the window (holdWait in build_ash_data.py): Wing Stance's R1 and R2 57 frames after
  L2, Muleta's 73. Transient Moonlight's (Moonveil +10, log 21-36-31; its window 48-56 frames
  into the stance, which ends at 50) agree but don't narrow it: attacks 18-19 frames into its hold
  (70-74 after L2) got it, ones 19-39 into the stance didn't; the calculator says 55. Settled for
  Muleta (log 2026-12-01 20-42-03, presser.exe pressing R2 15-22 frames into the hold, Leontiel's
  Greatsword with the Cameo): 20382202 comes on 18-19 frames into the hold; R2s pressed 15-18 in
  (charge animation 17.6-20.6 in) didn't get it, ones pressed 19-22 in (21.5-24.7) did. So an
  attack's animation has to start 3 frames after the window, as the calculator has it. Every stance skill's start is settled below. Unsheathe agrees but doesn't narrow it (Nagakiba +25 with Rellana's Cameo worn, log
  2026-11-29 15-24-28): an R1 26 frames after L2 did
  1189 (without), R1s and R2s 59-286 after L2 (6-10 frames into its hold, 40051) 1725 and 2224.
  Settled for three (log 2026-12-01 21-00-02, presser.exe pressing R2 around each one's ready
  frame; frames from the stance's start, 040050, which the calculator puts 2 after L2): Unsheathe
  (Nagakiba +25) 20382202 on at 51.8, R2 charge animations starting 50.8-53.4 in didn't get the
  bonus, 53.9-58.5 did; Overhead Stance (Great Katana +25) on at 51.5, 50.5-52.5 didn't, 54.7-58.5
  did; Square Off (Longsword +25) on at 55.5, 54.4-56.5 didn't, 58.6-61.5 did. So like Muleta's,
  an attack's animation has to start about 2 frames after 20382202. The calculator starts them
  at 53, 53 and 57: Square Off agrees, Unsheathe and Overhead Stance may be 1 frame early.
  The rest (log 2026-12-01 21-52-29, the same way): Wing Stance (Milady +25, hold at 44.3) on at
  55.0, R2s starting 53.9-55.5 didn't, 56.5-61.5 did (calculator 55); Night-and-Flame Stance (Sword
  of Night and Flame +10) on at 55.4, 53.5-56.5 didn't, 58.6-61.8 did (calculator 57);
  Moon-and-Fire Stance (Rellana's Twin Blades +10) on at 62.8, 61.5-63.5 didn't, 65.7-69.5 did
  (calculator 63). So the calculator is 0-2 frames early for all of them, Moon-and-Fire the most. Now
  4 frames after the window (STANCE_HOLD_BONUS_DELAY, 2026-12-01), 1 later than all the numbers above.
- Rellana's Cameo's 10s (log 2026-11-28 20-56-25): its 20382204 works only while the attack's own
  20382206 is on (invocationConditionsStateChange1 502), which Muleta's R1, R2s (both steps) and
  charged R2 apply. It lasted through a chained R2/charged R2 chain for 10s (a hit 511 frames after
  the attack got it, one 707 after didn't). Settled (log 2026-12-01 20-45-29, Muleta's R2 chain
  for 21 s): 20382204 came on 2 frames after the first R2 started and went off 10.05 s later; hits
  up to 9.9 s in did ×1.45 (1962/2192), from 12.1 s on 1353/1511. So a chain that doesn't go back
  through the stance (Muleta's, Wing Stance's R1) goes back through it every 10 s with the Cameo
  (build.ts withStanceHold, stanceUpkeep). An R1 recast
  through the hold for 2 frames (L2 held) lost it. A plain R1 (no 20382206) doesn't get it (you, 2026-12-01).
- Muleta's R1 recast with L2 held (log 2026-11-28 20-56-25, Leontiel's Greatsword +10): the R1
  (972040060) goes straight into the hold (972040051) at its L2 cancel, 84-85 frames in, and the
  next R1 starts 2 frames later: 86-87 frames a cast. The calculator recasts it through the
  stance's start (972040050, R1 at 18): 104. To settle: recast with L2 tapped (not held) at the
  R1's L2 cancel, to see whether it goes through 050; then fit the held version (CANCEL_FITS).

- Idus Sword with Wing Stance (R1) shown 'does no damage'

- Torch +0 two handed, Torch Attack (its R2 chain on L2; log 2026-11-28 16-00-34). #2 into #1's
  charged animation took 61-62 frames from #2's animation, buffered both times; calculated 56, at
  its right hand attack cancel's early window (54 in a21_032515), or 60 at the cancel itself (58).
  #1 into #2 matched the cancel itself (48, no early window), so an L2 press may not use the early
  windows. A two handed shield's Shield Strike (Beastman's Jar-Shield +25, log 2026-11-29 14-47-50,
  L2 mashed) went on at its R1s' L2 cancels (flag 104), 6 frames after their right hand attack
  cancels, now calculated so (useAshes.ts pressedWithL2). The Torch's #2 into #1 is at 21032515's L2
  cancel too (62), but #1 into #2 at 48 is before 21032505's (56). Check a two handed R2 chain
  mashing R2, to see if R2 uses that early window.

- Occult Iron Greatsword +25 (3021225) with The Poison Flower Blooms Twice, one handed, on the
  training dummy (log 2026-11-28 15-43-41). Damage, stance, rot, stamina and timing match in four
  casts, but in the cast whose kick set off the rot (150 left of its meter, 160 built up), the
  wave (287, Bullet 200002830, 0.1s, 1 to 2 m around it, due 82 frames into the animation) never
  hit. Nothing in its bullet or AtkParam (600000111) depends on the target's state, so it may have
  been where it was cast. Cast it again with the dummy close to setting off the rot.

- Lightning Uchigatana +25 (9000625) with Lightning Slash, one handed, on the training dummy (log
  2026-11-27 18-43-43). Damage, stance, bleed and stamina match (158/2, 1260/15 with 45 bleed,
  771/10; 10 then 15 stamina), and the stomp and slash land 38 and 80-81 frames in, as calculated.
  But the projectile (Bolt) hit 108 frames in, four casts, not the calculated ~98 (its window opens
  at 98). An R1 pressed during the skill's recovery (29030010, the chain's step 2) did 691, the
  calculated value with the skill's 85 lightning buff still on, about 4 seconds after the slash.

- Occult Giant-Crusher +25 (23111225) with Earthshaker, one handed, on the training dummy (log
  2026-11-26 17-52-21). Damage, stance and stamina match both steps (#1's 42 is two drops, 32 then
  10 at about frame 91), and #1's hits land at the calculated frames. #2's hit lands 49-52 frames into its animation, 5-8 after the calculated 44 (three casts); its
  45 stamina drops at 40-42, 2-4 frames before the TAE window. Golden Land's #2, the same
  animation (662040010), lands at 52 by wall clock on two weapons and is now fitted there
  (HIT_TIME_FITS, logs 2026-11-27 18-01-24 and 2026-11-29 13-40-34); Earthshaker's could be too.

- Keen Backhand Blade +25 (64500225) jumping R2, two handed, on the training dummy, 99 in every
  stat, NG+1 (log 2026-11-26 15-17-01). Damage, stance and stamina match (569 + 569, 11 stance
  each, 13 + 14 stamina), but the hits land 45–49 frames after the jump press (R2 pressed 6–14
  frames after it, five tries), where the calculator gives 42 for both. The two hits also land 1–2
  frames apart (+45/+47, +45/+46), not together. Jumping R1 matched: 476 + 476, +36 and +37 (calculated 36).
  Rechecked 2026-12-02 with presser.exe jump (log 2026-12-02 00-52): both windows open (13 + 14
  stamina) on one frame ~43 after the jump press for R2 at 0–12 frames into the jump (42
  calculated), later for later presses (see Not modeled: jumping attacks pressed late). So the
  45–49 above were HP drops, 1–4 frames after the windows: no discrepancy.
  An Iron Ball +0's two handed jumping R2 (log 2026-11-30 19-08-30, on Night's Cavalry, R2 6
  frames after the jump) went the other way: both hits on one frame 40 after the jump press, where
  the calculator gives 48; its damage, stance and 34 stamina (10 at the jump, 24 at the hit) match.
  On the dummy (log 2026-11-30 19-14-38, seven jumps) its two hits of 128 with 12 stance each
  match, but they land when the player lands (42033270 starts then), 48-49 frames into the jump
  (202000) with R2 pressed 5-9 frames into it, 51-54 with R2 at 15-16: about 50 from an unbuffered
  jump press, more the later R2 comes. The one jump in 202020 (out of an R2's recovery) landed 47
  frames in and missed. So the hit's time depends on when R2 is pressed in the air; the calculator
  assumes a fixed 48. On Night's Cavalry's ground (202020 again) it landed at 39. A moving jump
  (202020) is shorter: 38 jumping R2s on Night's Cavalry (log 2026-11-30 19-18-09) landed 37-48
  frames into it, mostly 38-45 with R2 5-11 frames in, 48-50 with R2 14-18 in. The calculator
  doesn't tell standing jumps (202000) from moving ones.

- Thrusting shields' mounted R2 (Magic Carian Thrusting Shield +25 on Tree Sentinel, log 2026-11-25
  22-10-52): held, it raises the shield (anim 57038100), then does the charged hit at anim +140.5:
  945 and 33 stance for 36 stamina, as calculated, but 6 frames after its window (134, the
  calculator's time). The 550 and 3.3 stance at anim +29 before it, with no stamina cost, is its
  charging hit (window judge 630, AtkParam 6100630, MV 90: 434, and 550 with the unaware ×1.2, as
  the log's first hit; see "Not modeled"). A tap is an attack (log 2026-11-25 22-15-17), unlike other
  shields' guard: the press raises the shield, and the release starts the thrust (anim 57038110) 23
  frames after the press, 26 stamina and 11 stance at its anim +31, as calculated (lead 24, anim
  32). It did 751 during Tree Sentinel's attack (anim 3013), as calculated with the Counterattack
  buff, now enemies' counter window (SpEffect 31, pierce ×1.3; it was the player's 45, ×1.15). Other
  shields' uncharged mounted R2 was dropped as a guard (build_moveset_data.py SHIELD_TYPES), and
  the same log agrees: Scorpion Kite Shield +25 and Gilded Greatshield +25 taps only guarded, and
  their charged R2s matched (374, 33 stance, 27 stamina at anim 132; 695, 36, 37 at about 137,
  calculated 136). Thrusting shields (wepType 90) stay in.

- Powerstance L1 chain with a Beast Claw +25 in each hand (log 2026-11-25 00-33-00): #3's 1st hit
  lands at anim +33 and +32 (two tries), 4–5 frames after the calculator's 28, where its TAE window
  opens. Its 2nd hit (41) and all other hits are within 2 frames. Retested (log 2026-11-25
  21-21-13): +33 and +32 again; damage, stance and bleed matched.

- Heavy Great Katana +25 (66500125) with Earthshaker, one handed, on the training dummy (log
  2026-11-27 18-24-28). Damage, stance and stamina match both steps (1321 and 1501, stance 20,
  25 each), and #2 (718040010) lands 76-77 frames in, as calculated. But #1 (718040000) cast from
  idle hits 118-121 frames in (five casts), inside the window that opens at 92, not the calculated
  123; its stamina drops at 117-120, before the 123.3 window. Only a buffered recast hit at 124.
  The Initial Roar's 15 stance and the Roar Ticks didn't show as separate hits.

- Minor: Keen Great Katana +25 (66500225) with Overhead Stance, one handed, on the training dummy (log
  2026-11-27 18-54-00). The R2 (878040070) matches in damage, stance and bleed (619/5.5/38,
  708/5.5/41, 761/11/46), stamina (20 at 34, 56 and 100 from its animation's start, 60 in all) and
  FP (10 at 34). But its hits land 36, 60 and 100-101 frames in, both times, not the calculated 34,
  56 and 100: the second hit is 4 frames after its window opens. The stance R1 (1136/11/55 at 25)
  and the R1 after it (61030000, 735/10.18/55 at 33) match (log 2026-11-27 18-51-18).

- Minor: Keen Watchdog's Greatsword +25 (4010225) with Ghostflame Call, one handed, on the training dummy,
  OFFLINE ONLY (99 in every stat, NG+1, Shard of Alexander, Magic Scorpion Charm, four Rakshasa
  pieces) (logs 2026-11-26 01-13-20 and 01-18-40). Each hit's damage and tick count matches (Flare
  ×4 every 24 frames, Ground Fire ×10 every ~31; L2 + R1 2918, as predict.ts gives), but the R1
  slash landed anim+57 and +58 (four R1s), where the calculator gives 54 (its window starts at 54).

- Minor: Quality Guardian's Swordspear +25 (18110325) with Phantom Slash, one handed, on the training
  dummy (log 2026-11-27 18-58-14). Damage and stance match (#1 976/8 and 917/7.5, #2 1005/8 and
  955/7.75), stamina too (15: 5 at 1, then 10 at 97 in #1 and 86 in #2), and #1's hits land
  67-68 and 106 frames in (calculated ~66 and 104; one cast's phantom hit 59), #2's phantom 56-57
  (calculated ~57). But #2's slash lands 89 frames in, two casts, not the calculated 86, 3 frames
  after its window opens.

- A Quality Milady +25 with an Idus Sword +25 in the left hand, powerstance L1 (log 2026-11-29
  14-54-20): #3 cost 12 stamina at its window 24 (judge 825, which doesn't hit) and 12 at 44 (826),
  none at its right hand hit's window 40 (823), 24 in all; calculated 0, 11 and 12 on its hits, 23.
  #4 cost 12 at 30 (835, no hit), 11 at 38 and 23 at 60, 46; calculated 45, 11 on its first hit
  (838, whose row costs none). The left hand's windows that don't hit seem to cost its own stamina
  (the Idus Sword's 12) and the right hand's hit with them none. Damage, stance and timing match.

- Powerstance L1 hits landing 3-5 frames after their windows, fitted in check_animations.py's
  HIT_DELAYS from one chain only (logs 2026-11-29 15-06-46 to 15-11-37): a Halberd's (Gargoyle's
  Black Halberd) #2's 49 and 64 (windows 46 and 60), a Sacred Scythe's (Winged Scythe) #3's second
  68 (64), a Quality Dryleaf Arts's (Dane's Footwork) #4's second 45 (42) and #6's 41 (38), a
  Venomous Fang's (Raptor Talons) #6's first 35 (32), a Quality Beast Claw's (Red Bear's Claw) #3's
  first 35 (30). Retest those steps a few times to see whether they're steady. And two perfume
  bottles' powerstance L1 (Firespark with Lightning, log 15-11-37): each bottle's spray is five
  windows 2 frames apart and one hit, but #1's landed 40-41 (right) and 37 (left) frames in, its
  windows 28 to 36, and #3's right 42 (36); #2's and #4's within 3. Not explained (the dummy's
  distance?); retest #1 at point blank and a few steps away.

- Minor: Quality Twinned Knight Swords +25 (10030325) with Double Slash, one handed, on the training
  dummy (log 2026-11-26 17-37-47). Damage, stance and stamina match every step, and the hits land
  at the calculated animation frames, except #1's second hit: 67 and 66 frames in, where its window
  (612040300) opens at 64. On a Quality Gargoyle's Halberd +25 the same hit landed at 63. On a
  Quality Uchigatana +25 (9000325, log 2026-11-26 17-45-25) everything matched too (587/691,
  523/539/772, 1010), but #1's second hit landed 55 and 53 frames in, where its window opens at 52,
  and #2's third 60 vs 58. On a Quality Beastman's Cleaver +25 (8080325, log 2026-11-26
  17-47-10) everything matched (748/875, 669/688/971, 1236) and every hit landed within 1 frame,
  except #2's first: 45 vs 42.

- Timing gaps found pinning logs, not asserted: Hoarah Loux's Earthshaker #2 starts 149–154
  frames into #1 (calculated 155; log 2026-11-27 18-24-28); Aspects of the Crucible:
  Wings' first hit 116–118 after L2 (calculated 112; 2026-11-26 00-07-49). Wing Stance's R2
  (879040070) hits 48–50 frames into its animation, 4–6 into its 16-frame window (calculated 44,
  the window's start; 2026-11-28 17-15-47).
- Minor: small timing gaps found pinning logs, not asserted: Glintstone Pebble's pebble hits 50–52
  frames into its animation (calculated ~50; log 2026-11-27 17-58-00); Chilling Mist mashed
  recasts 145 apart (calculated 149; 2026-11-26 17-19-19); Divine Beast Frost Stomp charged's
  shatter 217 both casts (calculated 216; 2026-11-26 17-33-54); Wing Stance's R1's third hit 74
  (72; 2026-11-28 17-15-47); Repeating Thrust's third hit 76–77 frames in (74; 2026-11-28 17-24-48);
  a two handed Broadsword's charged R2 #1 hits 79 frames in, four casts, its stamina at 76 (76), and
  #2 72–73 (72; 2026-11-30 18-45-28).
- Minor: running attacks (presser.exe run, 2026-12-02, one handed Queelign's Greatsword) start 1.5
  to 3 frames after the attack press (26.5–27.8 from the dash press, calculated 26), and repeat 83–85
  frames apart for the R1 (82: its move cancel's early window at 80) and 91–93 for the R2 (90).
- Minor: Queelign's Greatsword +25's crouching R1 (one handed, 99 in every stat, NG+1 dummy; log
  2026-12-01 22-26-48, 55 hits) does 606 in game, 605 here (its rolling R1's row, 600130, MV 90). Its
  other attacks there match exactly (backstep, running, R1 and R2: the movement attacks test). Maybe
  the off-by-one rounding seen on mixed-type hits (this one is physical + fire). To settle: a
  rolling R1 on the same setup (same row: 605 or 606?).

## Not modeled

- An R1 or R2 during a running attack, before its move cancel, goes on to the chain's second step
  (running R1 → R1 2 030010 at its R1 cancel; running R2 → 030501, then from ~75 frames in a plain
  R2 030500), not another running attack (presser.exe run, 2026-12-02). Not a separate attack.

- Jumping attacks pressed late (presser.exe jump, logs 2026-12-02 00-23-09 and the next one, on the
  dummy, flat ground; frames from the jump animation's start, ~2 after the press; hit = stamina
  drop). hit = max(press, ~12.5) + windup, for R1 and R2, standing (202000) and moving (202020)
  alike. Rapier +25 1h: R1 35.0 (windup ~22.5), R2 49.5 (~37); Iron Ball +0 2h: R1 41.0 (~28.5),
  R2 47.0 (~34; both hits on one frame); Keen Backhand Blade +25 2h: R2 ~41 (~28). Landing ~51 (53 from the press = jumpAirTime) whatever the
  press; pressed late enough the hit comes after it, in the landing animation (0310x0/0312x0 =
  0330x0/0332x0 by weapon), its recovery (xx1) ~10 after the hit as usual; from ~35 in, a falling
  attack (031030/031230/031240) starts ~2 after the press, same windup. From the press, the early
  hits are 1–1.5 frames after the calculator's (Rapier 37/51.5 vs 36/50, Iron Ball 43/49 vs 42/48).
  Moving jumps were no shorter here, unlike the Iron Ball's on Night's Cavalry (above).

- Charged skills released early (the sheet's "Early Release", left out except Charge Forth's).
  Shield Crash on a Beastman's Jar-Shield +25 (log 2026-11-29 14-45-14): released before its full
  charge, its release (a698 40001) starts at the next charging window, 72, 86 or 106 frames into
  40000, after one, two or three 110s, then hits 251 with 6.88 stance 25 frames in, 26 stamina at
  24; another cast 73 frames into 40001, rolled out at 78. Moore's Charge (Verdigris Greatshield +10,
  log 14-35-53), tapped: one 4.5, then 40001 79 frames in, 7.5 and 4.5 stance 24 and 29 frames in.
- Left hand attacks with a left hand weapon of another class (not powerstance): a Heavy Greatsword
  +25 with Leontiel's Greatsword +0 in the left hand (log 2026-11-29 14-56-34), L1 did the
  greatsword's left hand chain (a025 35000-35020), 144, 147 and 149 with 10.18 stance, 32-33 frames
  in, 15 stamina each, steps 57 and 59 frames apart.
- Shield Strike one handed with the shield in the right hand and nothing in the left (Beastman's
  Jar-Shield +25, log 2026-11-29 14-47-50): it punches with the empty left hand (a042 35000-35020, 5
  damage, 1 stance, 8 stamina each), as a right hand torch's L2 does. The calculator's one handed
  Shield Strike is the shield's own one handed R1s, for a shield in the left hand: #1 tested (a
  Carian Thrusting Shield +25 in the left hand, a Ritual Thrusting Shield +25 in the right, log
  2026-11-29 15-13-34: a57 35000, 741 with 10.175 stance, 15 stamina, 28 frames after the press, as
  calculated); #2 to #4 (751, 761 and 841, steps 54, 60 and 54 apart) untested.

- Wild Strikes (Occult Warped Axe +25, log 2026-11-28 17-06-53; the rest tested). Pressed after
  the loop's first swing, before its second, R1 and R2 play other versions (a610 40062 and 40072,
  windows 12 and 56, and 10 and 56, vs 40060's 10 and 54 and 40070's 6 and 58): R2's finisher's
  window opened 57-58 frames after the press (60 calculated for 40070), R1's 57 (56). 40062's first
  hit (334) didn't land in its one try; retry it. 40072's roll cancel is 140, 6 after 40070's
  (untested). Rolling out of the loop after its second swing came 60-61 frames into the pass (its
  roll window opens at 58), but the loop's step has no roll. L2 tapped, released in the opening,
  plays 40053 (one swing, 981, rolled out 36 into it, its window 34), not offered.

- Charging hits: hits during a charged attack's charge, before its main hit. A Magic Carian
  Thrusting Shield +25's held mounted R2 hit for 550 and 3.3 stance at anim +29, with no stamina
  cost, before its charged hit at +140.5 (log 2026-11-25 22-10-52): MV 90, ×1.2 as the enemy was
  unaware. The moveset leaves these out (check_animations.py get_timings times only the charged hit).
- Hits on a stance-broken enemy (its anim 8700, before the riposte's 11060) did ×1.2 (in known-issues.md):
  Rellana took the skill's big hit at 2906 (2422 otherwise, log 2026-11-24 22-20-24), and Chief
  Bloodfiend took R1 #1 at 1484 (1235 expected while wet, see below; log 22-35-34). Godslayer's
  Greatsword, Boss Arena mod. Not known yet: whether it's always 1.2, and whether it applies to
  every hit or only the first.
- Wet enemies (the Water and Rain buffs, scripts/build_buff_data.py WET_EFFECTS): in water an enemy
  takes fire ×0.9 and lightning ×1.1 after negation (SpEffect 4010 "Wetting Debuff", refreshed
  every 0.06 s). In water and rain at once, a Small Flying Dragon took lightning ×1.32 = 1.1 × 1.2
  (the test "matches a Small Flying Dragon in water and rain"), so rain is 4602 (×0.8, ×1.2,
  spCategory 1003), confirmed in rain alone (log 22-54-15, lightning ×1.2), and for fire (log
  23-00-10, Flame Art Longsword: ×0.72 in both, ×0.8 in rain alone). Not tested: whether lighter
  rain is 4600/4601's ×0.9/×1.1.
  Godslayer's Greatsword +10 two handed (phys 750, fire 324), 99 in every stat, NG+1, Scadutree
  Blessing 7 (×1.5), Boss Arena mod. Rellana (53000082, fire negation 25, so 32.5 wet) on
  2026-11-26 (log 15-03-59), every hit wet; calculated wet × 1.5 in brackets: R1 #1 1078 (1077),
  R1 #2 1102 (1102), rolling R1 1315 (1314), R2 1500 (1500), charged R2 1946 (1945), The Queen's
  Black Flame 693 and 2352 (691 and 2352), riposte 1238 and 3264. Dry, the calculator × 1.5
  matches: on 2026-11-24 (log 22-20-24) she was dry for the skill's 711 and 2422, R2 1540, charged
  R2 2000 and riposte 1271 and 3363, and wet for the R1s' 1078 and some of the skill's 693 and
  2352, on and off at any HP. Chief Bloodfiend (50810990, log 22-35-34) was wet throughout: R1 #2
  1265 (1263 wet, 1286 dry). Which wet SpEffect each had wasn't logged; er-logger doesn't read
  SpEffects.
- Enemies' critical effects (build_enemy_data.py criticalEffects, from scripts/critical_effects.py):
  tested only for the Small Flying Dragon's 6% of max HP on a large riposte (470 of 7845, logs
  2026-11-30 22-32-14 to 23-06-53) and the Crucible Knights' ×0.7. Not tested: Land Octopus ×13
  and Guardian Golems ×8.5 on the large riposte's big hit; ancient dragons ×3 on the whole large
  riposte; Furnace Golem 40% of max HP; Smith Golem ×5 and Hornsent Shaman 100% on a backstab;
  whether flying dragons' other riposted animation (11050, without the 6%) is ever played.
- Golden Crux's grab on a Crucible Knight: whether it grabs one at all (doubtful), and if so whether
  it does ×0.7 like Lifesteal Fist (ThrowParam has a 40090 grab row for c2500, which both skills use).
- Hits on an unaware enemy (stealth), any hit, not only backstabs (in known-issues.md): a
  Godslayer's Greatsword backstab's first hit did 446 instead of 346, ×1.2 before defenses (MV 52
  as 62.4). The second hit was unchanged (1525), presumably because the first hit had alerted the enemy.
  Flail +25 backstab (log 2026-11-25 18-51-18): same pattern, 1st hit 291 instead of 234, 2nd 1057 as
  calculated. Backstabs logged 2026-11-25 (18-56-33, 18-58-52, 19-00-47) did either ×1.2 or exactly
  the calculated damage, the same weapon both ways (Noble's Slender Sword 1469 or 1224), so the
  calculated backstab damage is right and the extra is this bonus when the dummy happened to be
  unaware. Its awareness doesn't show in its animation (anim 20 before both kinds). Not only
  backstabs: a Longhaft Axe +25 R2 as the log's first action (2026-11-25 19-12-19) did 1142 and
  15.84 stance instead of 948 and 13.2, so stance damage gets the ×1.2 too.
