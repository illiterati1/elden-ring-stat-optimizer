# Known issues

- **Flail sweet spot:** a flail hit does 1.125× damage only if it lands early in its swing, and
  when it lands depends on the swing and the distance to the enemy. Hits are assumed to land as
  they did on the training dummy, where tested. Untested hits that may land just before the sweet
  spot (mounted R1 #2, mounted R2, mounted charged R2) are counted without it.
- **Attacks that need extra movement:** time-scaled numbers are questionable for any attack that
  needs another action first, such as jumping, rolling, backstepping, running, or buffing.
- **Charging hits:** hits during a charged attack's charge, such as a thrusting shield's held
  mounted R2, aren't included.
- **Feint attacks:** the attacks that follow a cancelled charged R2 aren't included. The motion
  value spreadsheet has them for Thrusting Swords, Heavy Thrusting Swords, Curved Swords, Great
  Katanas, Perfume Bottles, Beast Claws, the Smithscript Cirque, Claws of Night, and the
  Smithscript Dagger.
- **Unverified timings:** many attack timings and stamina costs haven't been checked in game yet.
- **Torch Attack:** only a torch in the left hand can use it. One handed, it's calculated from its
  own animations, as with the torch in the left hand (its first tapped swing tested; the rest
  untested). Two handed, L2 does the
  torch's R2 chain instead (tested), but in game its second step goes back to the first about 5
  frames later than calculated.
- **Human enemies' defenses:** NPC invaders and other human enemies (183 of them) have defenses 1–2
  higher than the datamining spreadsheet's, at every NG+ level. Which is right is untested.
- **Fia's Champion (Staff):** its HP is 833, but 1,216 in the datamining spreadsheet.
- **Rellana's Cameo:** its 1.45× starts a little after a stance skill's hold begins, about 57
  frames after L2 for Wing Stance and 73 for Muleta (both tested), so with it stance attacks wait
  until then. Each other stance skill's start is from its animations, untested. Its bonus lasts
  10 s after the stance attack through the skill's chained attacks (tested on Muleta), but the
  calculator counts it on every step of a chain that doesn't go back through the stance, however
  long it goes on. Whether it helps other attacks, counted without it, is untested.
- **Stance-broken enemies:** hits on a stance-broken enemy do 1.2× damage, which isn't included.
  The same goes for a rider just thrown from their dead horse (Night's Cavalry), whose stance also
  takes no damage for a couple of seconds.
- **Unaware enemies:** hits on an enemy that hasn't noticed you do 1.2× damage, which isn't
  included.
- **Night's Cavalry charged R2:** a two handed Broadsword's charged R2 did 1.1× the calculated
  damage to Night's Cavalry and its horse, once; other attacks matched. Not explained yet.
- **Skills' own debuffs:** a skill that leaves a debuff on the enemy, such as Flower Dragonbolt's
  1.12× lightning damage taken (1.17× charged), boosts its own later casts in game, but its damage
  per second doesn't include that; pick the debuff in the Buffs panel to see it.
- **Wet enemies:** an enemy in water or rain takes 0.9× fire and 1.1× lightning damage, which
  isn't included.
- **Enemy status resistance:** enemies' status resistances aren't included, so status buildup
  can't be compared against them.
- **Off by one:** some hits come out 1 lower than in game, mostly with stacked damage buffs or
  hits that mix damage types.
- **Overlapping black flame and Destined Death:** when several hits' burns overlap (e.g. Black
  Flame Tornado fully charged), ticks landing together are assumed to line up, which can make
  them a little higher than in game (2% on a 7,813 HP Omenkiller). Burns from different steps of a
  chain (e.g. Black Flame Blade's R1s) aren't added up together, which can make them a little lower.
- **Damage breakdown:** the breakdown tooltip on a result can differ slightly from its total,
  since the total rounds each hit down and the breakdown rounds each damage type. Its attack
  power column is also confusing: it shows the weapon's attack power, while the damage column is
  after each hit's motion values and defenses, so the two often don't visibly relate (e.g. Kick,
  which ignores the weapon's attack power).
- **Powerstance off-hand weapon:** its own passive or fixed skill's buff isn't applied to its
  hits unless picked separately in Buffs.
- **Deadly Poison Spray:** its buildup's decay (5 a second) isn't counted.
- **Deflecting Hardtear:** not supported yet, so its attack power boost after a deflection
  can't be applied.
- **Buff uptime:** buffs are assumed to always be on. Only Black Flame Blade's and Flare, O
  Serpent's recast time is counted in damage per second. Black Flame Blade's cast speeds up with
  Dex from 10 to 70 (tested in game).
- **Save file live updates on Linux and Mac:** the hard link the Save File panel suggests is
  untested there. If the game under Proton or CrossOver saves by writing a new file rather than
  rewriting the old one in place (as it does on Windows), the link stops updating after the first
  save. A save on a Steam Deck SD card can't have live updates at all.
