"""
Build data/game/ashes.json: Ashes of War, which weapons can take them, weapons' built-in skills, and
each skill's hits.

Usage:
  python3 -I scripts/build_ash_data.py <ELDEN RING Game dir>

Inputs:
  - data/EquipParamGem-, SwordArtsParam-, EquipParamWeapon-, AttackElementCorrectParam-, and
    Bullet-vanilla.csv, decoded with extract_param.py
  - <Game>/msg/engus/item-msgbnd-dcx and item_dlc02-msgbnd-dcx (GemName, ArtsName, WeaponName),
    unpacked with WitchyBND
  - data/sheets/mv/AshesOfWarAttackData.csv: the motion value sheet's "Ashes of War Attack Data" tab
    (gid=362983777), the only source linking skills to their hits (the game does it in animations)

The sheet's hit names are "[Weapon Class] Skill Name <rest>", or skill hits of unique weapons with
the weapon in the "Unique Skill Weapon" column. The rest says which hit it is:
  - nothing, "[n]" (one of several hits), " - Part" (e.g. " - Bullet"), or "(Qualifier)": a hit of
    the main attack
  - "R1", "R2", "#2", "Charged", "1h R2 #1", ...: a follow-up, shown separately ("Early Release",
    which just does fewer of the skill's hits, is left out, except Charge Forth's: KEPT_FOLLOW_UPS)
  - "(Lacking FP)" and "(Far)" (an alternative of another hit): left out
A bracketed prefix that isn't a weapon class is a version of the skill (e.g. "[Var1] Spinning Slash",
"[Slow] Double Slash", "[Luster Tier 1] Euporia Vortex"), shown like a follow-up, labeled with it.
Hits with "Tick" in the name are damage over time; projectile ticks have their interval
(Bullet dmgHitRecordLifeTime).

Output format:
  {
    "ashes": [{ "name": skill, "mounts": [weapon types], "affinities": [affinity IDs] }, ...],
    "weapons": { name: { "skill": skill, "canChange": bool, "types": [physical type, 2nd type],
                         "skillRange": which of skills' animations it uses (get_skill_range),
                         "staminaRate"?: its staminaConsumptionRate, if not 1,
                         "criticalRate"?: its critical hits' damage multiplier, if not 1 } },
    "skills": { skill: { "generic": hits, "classes": { weapon type: hits }, "unique": { weapon: hits },
                         "weaponBuff": true if it puts its own weapon buff on the weapon } }
  }
where hits is { "main": [hit, ...], "followUps": [{ "label", "hands"?: "1h"/"2h", "hits" }],
"timing"?: each part's timing by weapon animation range (see get_skill_timing) } (main
is empty for skills that only do damage with follow-ups, e.g. stances like Unsheathe), and
each hit is like build_moveset_data.py's: [motion value, status motion value, stance motion value,
physical type, details], except physical type 4 and 5 are the weapon's own first and second types.
Details can also have "fixed": true for flat attack not added to the weapon's base attack (assumed
unscaled), "tickInterval" in seconds, "tickDuration" in seconds (for lingering status), "stance" for flat stance damage, and "buff" for a weapon buff's
flat attack by damage type (unscaled, times "buffMotionValue" if it isn't 100). "status" and
"scaledStatus" are status buildup the hit applies through its own effects, by AttackPowerType, not
scaled by its status motion value: "status" as is, "scaledStatus" with the weapon's status correction
(e.g. Arcane for blood loss).
"""

import copy
import csv
import json
import os
import re
import sys
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(__file__))
from build_moveset_data import (  # noqa: E402
    PHYSICAL_TYPES,
    WEAPON_ATTRIBUTE_TYPES,
    UNIQUE_FLAT_ATTACK_FIELDS,
    UNIQUE_MOTION_VALUE_FIELDS,
    WEAPON_ATTRIBUTE_TYPES,
    number,
    read_attack_element_correct,
    read_attack_element_influence,
    read_weapons,
)
from extract_fmg import read_fmg  # noqa: E402
from game_attacks import get_motion_values  # noqa: E402
from check_animations import ATTACK_EVENT, CHARGING_LAG, CHARGING_SPEFFECT, PC_BEHAVIOR_EVENT  # noqa: E402

# EquipParamGem canMountWep_* flags, by weapon type (EquipParamWeapon wepType). SpearLarge and
# Sorcery aren't used.
MOUNT_FIELDS = {
    "Dagger": 1,
    "SwordNormal": 3,
    "SwordLarge": 5,
    "SwordGigantic": 7,
    "SaberNormal": 9,
    "SaberLarge": 11,
    "katana": 13,
    "SwordDoubleEdge": 14,
    "SwordPierce": 15,
    "RapierHeavy": 16,
    "AxeNormal": 17,
    "AxeLarge": 19,
    "HammerNormal": 21,
    "HammerLarge": 23,
    "Flail": 24,
    "SpearNormal": 25,
    "SpearHeavy": 28,
    "SpearAxe": 29,
    "Sickle": 31,
    "Knuckle": 35,
    "Claw": 37,
    "Whip": 39,
    "AxhammerLarge": 41,
    "BowSmall": 50,
    "BowNormal": 51,
    "BowLarge": 53,
    "ClossBow": 55,
    "Ballista": 56,
    "Staff": 57,
    "Talisman": 61,
    "ShieldSmall": 65,
    "ShieldNormal": 67,
    "ShieldLarge": 69,
    "Torch": 87,
    "HandToHand": 88,
    "PerfumeBottle": 89,
    "ThrustingShield": 90,
    "ThrowingWeapon": 91,
    "ReverseHandSword": 92,
    "LightGreatsword": 93,
    "GreatKatana": 94,
    "BeastClaw": 95,
}

# The sheet's weapon class names, by weapon type
CLASS_TYPES = {
    "Dagger": 1,
    "Straight Sword": 3,
    "Greatsword": 5,
    "Colossal Sword": 7,
    "Curved Sword": 9,
    "Curved Greatsword": 11,
    "Katana": 13,
    "Twinblade": 14,
    "Thrusting Sword": 15,
    "Heavy Thrusting Sword": 16,
    "Axe": 17,
    "Greataxe": 19,
    "Hammer": 21,
    "Great Hammer": 23,
    "Flail": 24,
    "Spear": 25,
    "Great Spear": 28,
    "Halberd": 29,
    "Reaper": 31,
    "Fist": 35,
    "Claw": 37,
    "Whip": 39,
    "Colossal Weapon": 41,
    "Light Bow": 50,
    "Bow": 51,
    "Greatbow": 53,
    "Crossbow": 55,
    "Ballista": 56,
    "Glintstone Staff": 57,
    "Sacred Seal": 61,
    "Small Shield": 65,
    "Medium Shield": 67,
    "Greatshield": 69,
    "Torch": 87,
    "Hand-to-Hand": 88,
    "Perfume Bottle": 89,
    "Thrusting Shield": 90,
    "Throwing Blade": 91,
    "Backhand Blade": 92,
    "Light Greatsword": 93,
    "Great Katana": 94,
    "Beast Claw": 95,
}

AFFINITY_COUNT = 24

# Skills with a held stance, whose follow-ups are stance attacks (a made-up attack subcategory, for
# Rellana's Cameo). Going by their animations (chr/c0000.anibnd.dcx, read with extract_tae.py): the
# stance hold (a{600 + SwordArtsParam swordArtsTypeNew}_040050-040052) applies the Cameo's stance
# SpEffects (20382201, 20382205), and the attacks out of it (040060-040075) end it (20382206).
# Transient Moonlight's hold is Unsheathe's.
STANCE_SKILLS = {
    "Unsheathe",
    "Square Off",
    "Transient Moonlight",
    "Night-and-Flame Stance",
    "Muleta",
    "Overhead Stance",
    "Wing Stance",
    "Moon-and-Fire Stance",
}
STANCE_ATTACK_CATEGORY = 1000
# The Cameo's bonus only starts in the stance's hold: the stance (040050) goes on to its hold
# (040051) at its end, which applies the Cameo's 20382201, whose 20382202 gives the ×1.45 (20382203,
# then 20382204 for 10s from the attack) every 0.1s. Tested in game (er-logger 2026-11-28 17-15-47,
# Wing Stance on a Quality Milady +25 with the Cameo): attacks 35-36 frames into 40050 didn't get
# it; ones 13 or more frames into 40051 (which started 44 frames into 40050, 45 after L2) did.
# 20382201's window (Wing Stance's 2-10 frames into 40051) has to end first: 20382202 replaces it
# then (replaceSpEffectId), and fires 20382203 (0.2s), which 20382204 replaces. Muleta's (10-18
# into 972040051) was too soon for an R2 whose charge animation (972040070, which ends the hold)
# started 19 into it, 72 frames after L2 (er-logger 2026-11-28 20-56-25, Leontiel's Greatsword +10
# with the Cameo: 1353, as without it), but not for ones 41, 43 and 68 into the hold (×1.45). So a
# stance's first attacks' animations wait until 4 frames after 20382201's window ends (holdWait),
# when the Cameo is on. Fitted 2026-12-01 with presser.exe (data/in-game-tests.md): the game wants
# an attack's animation to start about 2 frames after 20382202 comes on, which comes 0-3 frames
# after the window's end by the TAE; 3 frames put every stance skill's attacks 0-2 frames early
# (Moon-and-Fire Stance's most), 4 within about a frame, though Muleta's 1 frame late. The bonus (20382204, invocationConditionsStateChange1 502) only works while
# the attacks' own 20382206 (stateInfo 502, from their frame 0) is on: in the same log it lasted
# through Muleta's chained R2s, its R2 #2 (40010) and an R1 out of it, for up to 10s from the
# attack, but an R1 that went back through the hold for 2 frames (L2 held) didn't get it
STANCE_HOLD_ANIMATIONS = (40050, 40051)
STANCE_HOLD_SPEFFECT = 20382201
STANCE_HOLD_BONUS_DELAY = 4 / 60

# Physical types relative to the weapon (AtkParam atkAttribute 253 and 252)
WEAPON_TYPE = 4
WEAPON_TYPE_2 = 5

ASH_PREFIX = "Ash of War: "

# Weapon buffs skills put on the weapon for their own weapon hits (and after), by SpEffectParam, which
# the params don't link to the skill (its animation applies it), tested in game: Sacred Blade's 90
# holy for 40 seconds, added to the hit's holy attack before defenses (Longsword +25 slash 306,
# Sacred Longsword +25 slash 355), and Flame Skewer's and Flame Spear's 95 fire (Longsword +25:
# Flame Skewer's thrust 822, 797 without; Flame Spear's uncharged thrust 395, 370 without), and
# Flaming Strike's 90 fire (Longsword +25 R2 966, 944 without), and Lightning Slash's 85 lightning
# (Longsword +25 slash 921, 902 without). A (skill, weapon) key is the weapon's unique version's: the
# Dragon Halberd's Spinning Slash (its own animation, a766) puts 160 lightning on it for 45 seconds,
# and the Ornamental Straight Sword's Golden Tempering 100 holy for 60 seconds, for its R2s, and the
# Sword of St. Trina's Mists of Slumber 20 sleep a hit (1884) for 30 seconds, and the Velvet Sword of
# St. Trina's Mists of Eternal Sleep 15 (20001034), and the Dark Moon Greatsword's Moonlight
# Greatsword 65 magic for 60 seconds, for its R2s, and Helphen's Steeple's Ruinous Ghostflame 110
# magic and 80 frost a hit (1809) for 60 seconds, and the Spirit Sword's and Spirit Glaive's Rancor
# Slash 20 magic while each step's animation plays (renewed by its event, 0.25 seconds after it ends:
# 2.3 seconds for #1, 1.17 for #2, covering its hits and spirits; tested in game on the Spirit Sword +10 with 99
# in every stat: its spirit projectiles 995 for all 5, then 1142 with #1's slashes and 2042 with #2),
# and the Dragonscale Blade's Ice Lightning Sword the Dragon Halberd's 160 lightning and 80 frost
# (tested in game at +10 with 99 in every stat: about 148 frost, its slash's own 70 and the buff's;
# 1792 damage, its slash and projectile right, its stomp lightning 167, 161 here, not yet explained),
# and the Stormhawk Axe's Thunderstorm 120 lightning for 40 seconds (1511), which its lightning
# strikes get 150% of (tested in game at +25 on the training dummy: #1's strikes 443, 482, and 545
# with 99 in every stat, 883 for the three at 20 Strength and 15 Dexterity), and the Serpent Flail's
# Flare, O Serpent 90 fire for 30 seconds (20000852, renewed by 20000851), on its R2s and their fire
# (tested in game at +10 with 99 in every stat: the R2 1465, its swing 915 at its sweet spot and its
# explosion 550)
SKILL_BUFFS = {
    "Sacred Blade": 821,
    "Chilling Mist": 826,
    "Poisonous Mist": 831,
    "Flame Skewer": 20000891,
    "Flame Spear": 20000961,
    "Flaming Strike": 1776,
    "Lightning Slash": 1676,
    ("Spinning Slash", "Dragon Halberd"): 1891,
    ("Golden Tempering", "Ornamental Straight Sword"): 1716,
    ("Mists of Slumber", "Sword of St. Trina"): 1881,
    ("Mists of Eternal Sleep", "Velvet Sword of St. Trina"): 20001031,
    ("Moonlight Greatsword", "Dark Moon Greatsword"): 1721,
    ("Ruinous Ghostflame", "Helphen's Steeple"): 1806,
    ("Rancor Slash", "Spirit Sword"): 20000871,
    ("Rancor Slash", "Spirit Glaive"): 20000871,
    ("Ice Lightning Sword", "Dragonscale Blade"): 1891,
    ("Thunderstorm", "Stormhawk Axe"): 1511,
    ("Flare, O Serpent", "Serpent Flail"): 20000852,
}

# Skills' own weapon buffs' status buildup a hit (before its status motion value), by AttackPowerType,
# where the game applies less than the buff's effect says: the Dragon Halberd's Spinning Slash buff
# applies 1894's 80 frost, but its first hit does 45 (tested in game, at most 45: 70 at its 65% status
# motion value, like 6703's 70 frost), then about 35 more and about 49
SKILL_BUFF_STATUS = {("Spinning Slash", "Dragon Halberd"): {8: 70}}

# Projectiles whose own effects' status doesn't apply in game, by AtkId: Rancor Slash's spirits
# (Bullet 107800's 30 frost; tested in game on the Spirit Sword: none), and Mohgwyn's Sacred Spear's
# Bloodboon Ritual's ticks (SpEffect 1625's 60 blood loss; tested in game at +25 with 99 in every stat:
# 36 for the first tick and about 115 for #1's 3, 40% of the weapon's 94.6 each)
NO_STATUS_ROWS = {"700000033", "700000043", *(f"3017119{row}" for row in ["05", "06", "15", "16", "25", "26"])}

# Skills that use another skill's follow-ups (its weapon class versions, for some hands), which the
# sheet doesn't list for them: Braggart's Roar's buffed R2s are War Cry's two handed ones (AtkParam
# 3xxx0098x), going by their animations in game; one handed R2s are unchanged
BORROWED_FOLLOW_UPS = {"Braggart's Roar": ("War Cry", "2h")}

# Follow-ups whose stance-only ticks are one hit in game, and its total stance damage, tested in game:
# War Cry's charged R2s' running charge does 3 stance in #1 (two tick rows of 1 each) and 2 in #2
# (one tick row)
MERGED_TICKS = {"War Cry": {"Charged R2 #1": 3, "Charged R2 #2": 2}}

# Skills whose main attack is only some of its hits, by kind, for damage and stance. Tested in game:
# Beast's Roar's bullet and its AoE don't both hit (Quality Longsword +25 with 99 in every stat:
# bullet 542, AoE 363, sometimes 457 between them), and it's mostly ranged, so the roar's stance
# doesn't count either
# Golden Slam and Ground Slam hit once, close or far (Golden Slam on a Greatsword +25 with 99 in every
# stat: the tush 1584 close, the shockwave 1132 further away), so only the close hit counts, and so
# does the Staff of the Avatar's and Rotten Staff's Erdtree Slam (tested in game on a Rotten Staff +10
# with 99 in every stat: the tush 1441 with 36 stance, or the shockwave 1169; its "?" row doesn't hit).
# Their shockwaves are shown but not counted (NOT_COUNTED_ROWS; Ground Slam tested in game on a Heavy
# Great Katana +25 with 99 in every stat: the tush 1902 with 36 stance, or the shockwave 1050 with 12).
# Lifesteal Fist's grab doesn't do damage itself once it lands (only 5 stance), only the confirmed
# grab's hits: 5, like in game (er-logger, 2026-11-23).
MAIN_HIT_KINDS = {
    "Beast's Roar": {"Shockwave"},
    "Erdtree Slam": {"Tush"},
    "Golden Slam": {"Tush"},
    "Ground Slam": {"Tush"},
    "Lifesteal Fist": {"Confirmed Grab"},
}

# Skills whose sheet rows are alternative versions of one hit rather than several hits, with how many
# main hits to keep. Blind Spot's animations (a876) each hit once, 40080-40082 with AtkParam
# 600000180 and 40083 with 600000181 (tested in game: one hit, 813 on a Backhand Blade +25 with 99 in
# every stat).
MAIN_HIT_COUNTS = {"Blind Spot": 1}

# Skills charged to repeat hits, split into a follow-up for each charge, with how many of each kind
# of main hit it does. Tested in game: Black Flame Tornado does its finisher alone when tapped, and at
# most 5 loops before it when fully charged.
# Black Flame Tornado's swings (the sheet's "Loop (Lacking FP)" row, ROW_NAMES) are its start
# animation's (a669 40000, 1.1s) and its release's (40001, at its start): tapped, both hit before the
# finisher (tested in game: 2881 with a Standard Twinblade +25 at 99 in every stat on the training
# dummy, 432 of it the swings); fully charged, only the first (tested in game: 11905 up close).
CHARGE_VARIANTS = {
    "Black Flame Tornado": {
        "Tap": [("Swing", 2), ("Final Hit AoE", 1)],
        "Fully charged": [("Swing", 1), ("Loop AoE", 5), ("Final Hit AoE", 1)],
    }
}

# Sheet rows renamed, by AtkId, where the sheet's name is wrong: Black Flame Tornado's "Loop (Lacking
# FP)" is also its swing with FP (a669 40000's and 40001's judge 3305), not only its lacking-FP one
ROW_NAMES = {"300000305": "Black Flame Tornado - Swing"}

# Skills whose follow-up comes after either version of the main attack, as uncharged and charged
# chains of the main attack then it (like Carian Sovereignty's; an empty label is the skill's name):
# the Glintstone Kris's Glintstone Dart, its dart (charged or not) then its R2, and the Falx's
# Revenger's Blade, its slash (charged or not) then its follow-up R2, which the sheet calls "R1"
# (tested in game at +25 with 99 in every stat on the training dummy: damage, stance, and status)
SHARED_FOLLOW_UPS = {
    "Glintstone Dart": ("R2", "Charged", ["Uncharged", "Charged"]),
    "Revenger's Blade": ("R1", "Charged", ["", "Charged"]),
}

# Skills whose main attack is one version of several, shown with its label: Shield Crash's hits are
# its full charge (tested in game on a Blood Brass Shield +25); an empty label is the skill's name:
# Euporia's Euporia Vortex, whose Luster Tier 1 and 2 versions are separate (tested in game at +25 with
# 99 in every stat: 2040, 2530 with Luster Tier 1, 6921 and 61 stance with Tier 2), and Charge Forth's
# full charge, whose tapped version is separate (KEPT_FOLLOW_UPS)
MAIN_LABELS = {
    "Shield Crash": "Fully charged",
    "Euporia Vortex": "",
    "Spinning Guillotine": "",
    "Charge Forth": "Charged",
}

# Skills whose main attack is part of each of its follow-ups, which are versions of the skill: the
# Gazing Finger's Kowtower's Resentment's first swing, then a second swing and its projectile,
# released early (uncharged) or not (tested in game at +10 with 99 in every stat: uncharged 2091,
# 653, 510, and 928; charged 2724, 653, 722, and 1349; each 22.5 stance)
MAIN_IN_VERSIONS = {"Kowtower's Resentment"}

# Hits whose own effects' status buildup also gets their AtkParam
# statusAilmentAtkPowerCorrectRate_byPoint (on top of statusAilmentAtkPowerCorrectRate, their status
# motion value), by AtkId: the Rivers of Blood's Corpse Piler's slashes (6400 and 6401's blood loss,
# both rates 62 or 85; tested in game at +10 with 99 in every stat: the first slash about 77, its
# own 49 and 6400's 45 × 62% × 62% × the weapon's 1.593 correction, 94 without the second 62%), and
# Eleonora's Poleblade's Bloodblade Dance's (tested in game at +25 with 99 in every stat: about 350
# for #1). Its first slash (301005906) has a rate of 30 but byPoint 50, the others 50 and 50: on the
# NG+1 dummy at +10 (er-logger, 2026-11-28 21-44-15), the first slash built up 37, the weapon's 84.7
# × 30% (25) and 6402's 55 × 30% × 50% × its 1.54 correction (12), each effect's fraction dropped;
# 30% twice would be 25 + 7. Not general: Blood Blade, Bloody Slash, Chilling Mist, and others are
# right without it.
OWN_STATUS_MOTION_ROWS = {
    "303400300",
    "303400301",
    "303400302",
    "303400303",
    "303400304",
    "303400305",
    "301005900",
    "301005901",
    "301005902",
    "301005903",
    "301005904",
    "301005906",
    "301005920",
    "301005921",
}

# Ticks whose interval and duration the bullet's alone don't give (seconds): St. Trina's Torch's Fires
# of Slumber's ground fire burns the dummy every 25 frames (its 0.4s dmgHitRecordLifeTime), one patch
# at a time, from 86 frames after L2 (perhaps sooner) to about 5 seconds after the last fire hit
# (Bullet 2826's life): 16 ticks over about 6 seconds (tested in game on the training dummy). Deadly
# Poison Spray's cloud ticks 23 times, 40 to 447 frames after L2 (measured in game: 40, 59, 78, 97, 117,
# 136, 155, 175, 193, 211, 229, 247, 266, 283, 301, 319, 337, 355, 374, 392, 411, 429, and 447), about
# every 18.5 frames
TICK_ROWS = {
    "302404901": {"tickInterval": round(25 / 60, 3), "tickDuration": 16 * 25 / 60},
    "6151305": {"tickInterval": round(407 / 22 / 60, 3), "tickDuration": round(23 * round(407 / 22 / 60, 3), 3)},
}

# Hits counted as separate hits rather than damage over time, though their name says lava etc.: the
# Magma Wyrm's Scalesword's Magma Guillotine's lava (counted 5 times, ROW_REPEATS)
HIT_ROWS = {"300729002"}

# What hits are called where the sheet's name for them is misleading, by AtkId (e.g. Prelate's
# Charge's "Bullet", the fire it leaves on the ground: 30000835-36): the Royal Greatsword's
# Wolf's Assault's "bullet" is the explosion when it lands
ROW_KINDS = {
    "300406910": "Explosion",
    "302404900": "Flame",
    "302404901": "Ground Fire",
    "300000591": "Ground Fire",
    # Black Flame Tornado's loops and finisher: AoEs around the player
    "300000300": "Loop AoE",
    "300000301": "Final Hit AoE",
    "302305905": "Roar",
    "302305908": "Shockwave",
    "301217905": "Explosion",
    "301217910": "Projectile",
    "700000421": "Ground Fire",
    "303208905": "Projectile",
    "301805002": "Phantom",
    "301805012": "Phantom",
    "303208906": "Explosion",
    "30000835": "Ground Fire",
    "30000836": "Ground Fire",
    "301302900": "Large Skull",
    "301302902": "Medium Skull",
    "301302903": "Medium Skull",
    "301302904": "Small Skull",
    "301302905": "Small Skull",
    "303400705": "Gravity Field",
    "303400706": "Gravity Field",
    "303400707": "Gravity Field",
    "303400000": "Bolt",
    "303400001": "Bolt",
    "302106900": "Fire Breath",
    "302106901": "Fire Breath",
    "302106902": "Explosion",
    "302106903": "Projectile",
    "302106904": "Projectile",
    "302106905": "Projectile",
    "302106906": "Ground Fire",
    "30000841": "Shockwave",
    "300000631": "Blood Wave",
    "300000634": "Blood Wave",
    "300000637": "Blood Wave",
    "700000206": "AoE",
    "700000226": "AoE",
    "301216900": "Bubble",
    "301216901": "Bubble",
    "301216902": "Bubble",
    "300000682": "Glintblade",
    "300000683": "Glintblade",
    "300000161": "Burst",
    "300810907": "Explosion",
    "300810908": "Explosion",
    "600000890": "Darkness",
    "600000102": "Flame",
    "300710900": "Flare",
    "300710901": "Flare",
    "600000841": "AoE",
    "600000842": "AoE",
    "600000844": "AoE",
    "600000845": "AoE",
    "600000770": "Release",
    "600000772": "Strike",
    "700000420": "Flame",
    "600000523": "Slash Wave",
    "30000041": "Lava",
    "30000042": "Lava",
    "300000590": "Flame",
    "600000192": "Spear",
    "600000197": "Spear",
    "303215900": "Fireball",
    "30020930": "Flame",
    "300200821": "Flame",
    "701320360": "Explosion",
    "701320361": "Explosion",
    "600000660": "Bolt",
    "600000661": "Bolt",
    "301705902": "Explosion",
    "301705907": "Flame",
    "700000003": "Flare",
    "700000004": "Explosion",
    "700000010": "Explosion",
    "700000006": "Explosion",
    "700000005": "Ground Fire",
    "303401303": "Flare",
    "303401304": "Explosion",
    "303401310": "Explosion",
    "303401306": "Explosion",
    "303401305": "Ground Fire",
    "300200867": "Glintblade",
    "300107901": "Dart",
    "300107900": "Dart",
    "300200890": "Pebble",
    "301115910": "AoE",
    "301115911": "AoE",
    "301115912": "AoE",
    "301115913": "AoE",
    "600000863": "Spikes",
    "300101900": "Slash Wave",
    "300116900": "Slash Wave",
    "600000752": "Bolt",
    "303401700": "Slash Wave",
    "300408905": "Slash Flurry",
    "300408906": "Slash Flurry",
    "300408907": "Slash Flurry",
    "301202900": "AoE",
    "30300863": "Spikes",
    "30300862": "Shatter",
    "600000204": "Spikes",
    "600000205": "Spikes",
    "600000206": "Shatter",
    "600000207": "Shatter",
    "300317900": "Explosion",
    "300317910": "Slash Wave",
    "300317911": "Slash Wave",
    "600000942": "Flame",
    "600000947": "Fire AoE",
    "600000948": "Spears",
    "30000552": "Explosion",
    "30000554": "Projectile",
    "30300850": "Gravity Field",
    "30300851": "Gravity Field",
    "30300852": "Gravity Field",
    "302308905": "Rocks",
    "302308906": "Rocks",
    "302308907": "Rocks",
    "302308908": "Rocks",
    "302308909": "Rocks",
    "302306900": "Bubble",
    "301110900": "Bubble",
    "700000060": "Horns",
    "700000061": "Horns",
    "301504905": "Shockwave",
    "301504906": "Shockwave",
    "301504907": "Shockwave",
    "301504908": "Shockwave",
    "301504915": "Shockwave",
    "301504916": "Shockwave",
    "301504917": "Shockwave",
    "301504918": "Shockwave",
    "301504925": "Shockwave",
    "301504926": "Shockwave",
    "301504927": "Shockwave",
    "301504928": "Shockwave",
    "30090011": "Bolt",
    "300200075": "Spear",
    "600000850": "Arc",
    "600000962": "Wave",
    "600000964": "Wave",
    "600000880": "Beam",
    "300000371": "Bolt",
    "700000071": "Beam",
    "700000072": "Beam",
    "700000076": "Beam",
    "700000077": "Beam",
    "300729002": "Lava",
    "303400506": "Lava",
    "303400507": "Lava",
    "301902901": "Ring",
    "301902902": "Ring",
    "301902911": "Ring",
    "301902912": "Ring",
    "301902921": "Ring",
    "301902922": "Ring",
    "700000026": "Slash Wave",
    "700000150": "Slash Wave",
    "700000151": "Slash Wave",
    "700000152": "Slash Wave",
    "700000153": "Slash Wave",
    "700000154": "Slash Wave",
    "700000170": "Tornado",
    "700000171": "Tornado",
    "700000172": "Tornado",
    "700000173": "Pillar",
    "301001": "Slash Wave",
    "301002": "Slash Wave",
    "700000198": "Shockwave",
    "300707900": "Explosion",
    "300707901": "Explosion",
    "300707902": "Explosion",
    "303400901": "Explosion",
    "600000501": "Needle",
    "300214909": "Beam",
    "300214905": "Beam",
    "300214907": "Beam",
    "300214906": "Beam",
    "300214908": "Beam",
    "300214925": "Flame",
    "300214926": "Flame",
    "303400805": "Gravity Field",
    "303400806": "Gravity Field",
    "303400807": "Gravity Field",
    "300306915": "AoE",
    "300306905": "AoE",
    "300306906": "AoE",
    "300306907": "AoE",
    "300000162": "Burst",
    "700000120": "Beam",
    "700000140": "Beam Wave",
    "700000033": "Spirit",
    "700000043": "Spirit",
    "600000641": "Vacuum",
    "600000643": "Vacuum",
    "600000646": "Vacuum",
    "300104901": "Blood Wave",
    "300104906": "Blood Wave",
    "300104911": "Blood Wave",
    "303400405": "Claws",
    "302305925": "Shockwave",
    "302305926": "Shockwave",
    "302305927": "Shockwave",
    "302305928": "Shockwave",
    "302305915": "Shockwave",
    "302305916": "Shockwave",
    "302305917": "Shockwave",
    "302305918": "Shockwave",
    "600000970": "Projectile",
    "600000972": "Projectile",
    "600000031": "Spark",
    "600000023": "Spark",
    "600000030": "Explosion",
    "600000020": "Explosion",
    "600000021": "Explosion",
    "600000022": "Spark",
    "600000582": "Explosion",
    "301412902": "Skeleton",
    "301412903": "Skeleton",
    "301412904": "Skeleton",
    "300000160": "Slash Wave",
    "301604902": "Spear",
    "300000571": "Ring",
    "300000572": "Ring",
    "300000576": "Ring",
    "300000577": "Ring",
    "300000581": "Ring",
    "300000582": "Ring",
    "302003905": "Lava",
    "302003906": "Lava",
    "301702920": "Blast",
    "301702905": "Blast",
    "301702910": "Blast",
    "600000761": "Spear",
    "600000762": "Spear",
    "600000821": "Slash Wave",
    "302301909": "Projectile",
    "302301901": "Projectile",
    "301612905": "Spear",
    "301612910": "Spear",
    "301612911": "Spear",
    "300000870": "Lance",
    "300000461": "Whirlwind",
    "300000410": "Shockwave",
    "30300870": "Whirlwind",
    "300000643": "Whirlwind",
    "300000644": "Whirlwind",
    "300000645": "Whirlwind",
    "300000651": "Whirlwind",
    "300000652": "Whirlwind",
    "300000657": "Whirlwind",
    "300000658": "Whirlwind",
    "600000079": "Vacuum",
    "600000074": "Vacuum",
    "300314902": "Lava Wave",
    "600000111": "Rot Wave",
    "301600840": "Bolt",
    "301414905": "Whirlwind",
    "301414906": "Whirlwind",
    "301414907": "Whirlwind",
    "301414920": "Whirlwind",
    "301414921": "Whirlwind",
    "301414935": "Whirlwind",
    "301414936": "Whirlwind",
    "303216900": "Flame",
    "303400100": "Slash Wave",
    "303400105": "Slash Wave",
    "700000052": "Glintblade",
    "300000415": "Vacuum",
    "303400605": "Gravity Wave",
    "300310905": "Wave",
    "300310906": "Wave",
    "300310907": "Wave",
    "300310908": "Wave",
    "30000812": "Gravity Field",
    "600000535": "Explosion",
    "303401600": "Ice Storm",
    "303401601": "Ice Storm",
    # Euporia Vortex's beams, Luster Tier 1 and 2
    **{atk_id: "Beam" for atk_id in ("600000801", "600000802", "600000803", "600000811", "600000812", "600000813")},
}

# Hits shown but not counted in the total, by AtkId: the Forked-Tongue Hatchet's Dragonform Flame's
# ground fire only burns where the stream hits the ground (tested in game at +25 with 99 in every
# stat: its other numbers right), and so does the Steel-Wire Torch's Firebreather's (tested in game).
# St. Trina's Torch's Fires of Slumber's ground fire does burn (13 ticks, ROW_REPEATS), but its fire is
# the attack: the ground fire's ticks are shown alongside, so per second the skill's recast counts
NOT_COUNTED_ROWS = {
    "700000421",
    "302003902",
    "302003906",
    "300000591",
    "302404901",
    # The Erdtree Greatshield's Golden Retaliation's explosion (Bullet 2843, spawned where its
    # projectile hits, growing to 1 m in 0.2s) doesn't hit the target its projectile did (tested in
    # game on Rennala's second phase: 831, the projectile's alone)
    "303208906",
}

# Hits shown but not counted because they hit instead of the counted ones, by AtkId: Ground Slam's,
# Golden Slam's and Erdtree Slam's shockwaves, which hit instead of their tushes when the enemy is
# further off (MAIN_HIT_KINDS). Marked "instead" too, so the page shows them as one or the other
INSTEAD_ROWS = {
    "300000791",
    "300000796",
    "300000802",
    "300000806",
    "302307902",
    "302307906",
}
NOT_COUNTED_ROWS |= INSTEAD_ROWS

# Hits left out of the hits and total but whose damage is shown in the skill's note, by AtkId: the
# Greatsword of Radahn (Lord)'s Promised Consort's small light beams (tested in game on the
# training dummy: only #3's last, its beam wave, hit it), and Surge of Faith's random small projectiles
# (tested in game: 336 each), and Vyke's War Spear's Frenzyflame Thrust's thrust, which hits point blank
# instead of its explosion (tested in game at +25 with 99 in every stat: 1469 point blank, its thrust 519
# and 5 ticks of 190; 1909 from a slight distance, its explosion 959 and the ticks; er-logger at +10 on
# the NG+1 dummy, logs 2026-11-30 21-03-06 and 21-10-54: point blank the explosion also hit in 5 of 20
# casts, depending on position)
UNCOUNTED_ROWS = {"700000120", "301217910", "301705900", "302106903"}

# Hits whose flat attack doesn't scale with the weapon's upgrade level or stats though the sheet says
# it's added to the weapon's attack (isAddBaseAtk), by AtkId: Carian Retaliation's swords, the only
# skill bullets fired by a shared behavior (BehaviorParam_PC 2140, from the parry) rather than the
# weapon's. Tested in game: 185 a hit on a Beast Crest Heater Shield +25 with 99 in every stat,
# which is the unscaled 270 magic.
FIXED_FLAT_ROWS = {"300000682", "300000683"}


# How many times hits count, by AtkId, if not once: Carian Retaliation fires 3 swords (Bullet 2652
# numShoot), and the bullet each one spawns on hitting (300000683) doesn't hit again (tested in game:
# 3 hits, 555 in total). Glintblade Phalanx fires 4 glintblades (Bullet 2300 numShoot; tested in
# game on a Longsword +25: 812, 203 each). Other bullets that fire several don't all hit one target,
# e.g. Divine Beast Frost Stomp's ice spikes (numShoot 4, one hit in game).
# Golden Land's wave (Bullet 2797: 82 holy, can hit every 0.2s for 2s) hits a target up to 4 times
# as it passes (seen in game on a Greatsword +25: 367 each, at most 1468).
# Prelate's Charge on one press: the initial attack, the charge hit twice (3832, at the end of the
# start and at the start of the end animation) and its last hit (3833) once, and the final attack;
# the explosion (30000831) doesn't hit, and the dummy burns 5 times (198 each) in all, so the fire
# patches dropped while charging (30000836) don't add to the first one's (tested in game on Great
# Stars: 937 before the final attack, 1507 after it, 2299 when the fire runs out).
# Rolling Sparks fires 6 sparks (600000031: Bullet 200003030 and 200003031-35 for the Firespark
# Perfume Bottle), and only the first spawns the explosion; the sparks re-hit every 0.5s and the
# first keeps spawning ones that explode, so big targets take more (tested in game on a Firespark
# Perfume Bottle +25: 461 to 886, the explosion 407 and a spark 9, so 1 explosion and 6 sparks up to
# 2 and 8).
# Storm Assault's jump and landing whirlwinds (300000461 and 300000462, the same) hit one or the other
# (tested in game on a Bloody Spear +25), so only one counts. Troll's Roar's inner and outer roars
# (300000850, 300000854) hit one or the other (tested in game on Great Stars +25), so only the inner
# one counts, and so do its R2's direct hit and shockwave (300000852, 300000853: 1226 or 506), so
# only the direct hit counts; its "Ground Impact?" (300000851) wasn't seen to hit at all.
# Wall of Sparks sprays sparks (600000022, 9 each on a Firespark Perfume Bottle +25) that settle as a
# wall (Bullet 200002908) and explode (600000020, 245) when its last window's bullet (200002909, tapped;
# 200002925 charged) sets them off: tested in game tapped, 245, 490, 735, or 989 in all (1 to 4
# explosions, and the odd spark), so 1 explosion counts. Charged, it sprays the same first wall, then a
# second (Bullet 200002920: 3.5 m/s for 1.4s, about 4.9 m out, against the first's 2.0 m/s for 1.5s,
# about 3 m) whose explosions are the sheet's "Charged Weapon Skill" row (600000021, 165). Only the
# first wall's reached the training dummy up close in game (the same 245 and stance as tapped); from
# farther out a 165 did land, though it's hard to get to hit, so the second's don't count (a note
# says they can hit farther enemies).
# Waves of Darkness's waves (30000812) are three expanding rings (Bullet 2811, 2814, and 2817), each
# hitting (tested in game on Great Stars +25: 822, 352, then 590 three times, 2944 in all).
# Night-and-Flame Stance's R2 fire bursts (300214925, 300214926, the same) hit one or the other
# (tested in game on the Sword of Night and Flame +10: 2595, the swing 719 and the fire 1876). Its R1
# beam's loops hit as often as the sheet's names say (300214907 "Loop 2x", 300214906 "Loop 4x"): the
# R1 does 3175 in all (the swing 650, the point blank burst 195, 321 six times, and the final 404),
# 2330 for the beam alone, and 2525 with the burst. Its "Loop 5x" (300214905) only does stance damage,
# 5 twice: with the burst (10 at once) and about 108 frames into the R1's animation (er-logger,
# 2026-11-22 23-02-22 and 2026-11-28 19-59-10, three R1s; 44.5 stance in all, the beam's 24.5). An
# earlier test by eye counted 49.5, 3 times.
# The Sword of Light's Light fires 16 bolts (8 at once, then 8 more; Bullet 200002410 and 200002415,
# bursting into 200002411 with 600000880), of which only some reach a target: at most 5 in game on the
# training dummy (298 each, 1490; 4 most often, 1192), and 5 on Magma Wyrm Makar (920 at most, about
# 185 a bolt) though many more beams reached him, so 5 count. Leda's Sword's Needle Piercer fires 10
# needles (600000501, "10x" in the sheet), all of which can hit (tested in game: 157 each, 1570 in all
# with 11 stance). The Golden Order Greatsword's Establish Order's second step does one of its three
# holy hits (300317906, or the bullets 300317910 and 300317911, all the same), a bullet going by the
# game: tested in game, 977 then 531 and 1466, 2974 in all. The Sacred Relic Sword's Wave of Gold
# hits once, though the sheet has four wave rows (300310905 to 300310908; tested in game: 1483). The
# 1364 rows (300310906 and 300310908) are what it does at range instead (seen in game). The Alabaster
# Lord's Sword's Alabaster Lords' Pull hits with one of its three rings, the outer one (303400707,
# with 20 stance; tested in game on the training dummy: 1726 and 25.5 stance, the thrust 706 and 5.5).
# The Onyx Lord's Greatsword's Onyx Lords' Repulsion likewise hits with one, counted as the outer
# (303400807, with 20 stance; tested in game at +10 with 99 in every stat: damage and stance).
# Eleonora's Poleblade's Bloodblade Dance's second slash (301005905) doesn't land (tested in game at
# +25 with 99 in every stat: 1949 for #1). The Rivers of Blood's Corpse Piler's slashes hit with either the blade or its blood extension, not
# both, so the extensions (303400320-325) are left out (tested in game). The Magma Wyrm's Scalesword's Magma Guillotine's explosion (300729001) doesn't add to its slash's
# damage, and its lava (300729002: Bullet 2862, spreading into 6 pools, 2863) hits 5 times (tested in
# game at +25 with 99 in every stat on the training dummy: 1566 for the slash, 2526 with the lava's 5
# hits of 192, 4841 with #2's 650 and 1665). The Horned Warrior's Greatsword's Horn Calling: Storm's slashes each fire a wind projectile, but
# only the first one hits, and only point blank, so none are counted (tested in game at +25
# with 99 in every stat on the training dummy: 1919 for #1, its slashes and one 131, 3741 with #2's
# slashes, 5597 with #3's; retested with er-logger, 2026-11-28 21-28-22, a +10 on the NG+1 dummy:
# 0 to 2 of #1's 2 winds hit, 118 each as they're made, never #2's or #3's). The Wing of Astel's Nebula fires 11 projectiles (Bullet 2770, 10 at once, and 2771), each exploding
# into 300707902: 3 hit a human-sized enemy (tested in game: 703 and 13 stance each, at +25 with 99 in
# every stat; 2 or 3 a cast on the NG+1 dummy, log 2026-11-28 21-26-46), more a bigger one (noted). The Spirit Sword's and Spirit Glaive's Rancor Slash fires 2 spirits with its slashes (700000033,
# 700000043; see CHAIN_SHARED_KINDS). The Magma Blade's Magma Shower's magma pool (303400507: Bullet 2981, isEndlessHit) hits 4 times
# in its first step at most (see CHAIN_SHARED_KINDS). The Family Heads' Familial Rancor spawns 1 large
# skull (301302900), 2 medium (301302902-903), and 4 small (301302904-905) (tested in game at +25 with
# 99 in every stat: 1417 and 19.8 stance). The Envoy's Horn's Oracular Bubble hits with its
# bubble or its burst, not both (the same damage), so the burst (301110901) is left out (tested in
# game), and so does the Envoy's Greathorn's Great Oracular Bubble (302306901 left out; tested in
# game). The Axe of Godrick's I Command Thee, Kneel!
# hits with the axe or its shockwave, not both, so the axe hits (301504900, 910, 920) are left out,
# the shockwaves doing more (tested in game at +25 with 99 in every stat: 1663 at most and 16.5 stance
# for #1, its shockwaves' 823 and 840; less point blank, noted). The Stormhawk Axe's Thunderstorm only hits with
# its lightning strikes, not its weapon rows (301414900-902, 915-916, 930-931; tested in game: 28.5
# stance for #1, its three strikes' 9.5). The Starscourge Greatsword's Starcaller Cry is a chain of two hits, one of each of its identical
# rows (300405900-904, then 300405910, 300405911, and its bullet 300405915), and the 300405920-921
# hits don't land (tested in game at +10 with 99 in every stat on the training dummy: 685 and 15
# stance, then 2461 and 10.2). Moonrithyll's Knight Sword's Tremendous Phalanx fires 3 of its swords (700000052; tested in game at
# +10 with 99 in every stat: 334 and 8 stance each, then its R2 1395 and 15). The Greatsword
# of Radahn (Lord)'s Promised Consort #3 swings its second slash once (700000106 is
# the same as 700000105; tested in game at +10 with 99 in every stat on the training dummy: 4135 and
# 52 stance for the whole chain, with only #3's last projectile hitting).

# How many times hits count, by the sheet's name, for rows whose AtkId other rows share: the
# Ornamental Straight Sword's fully charged Golden Tempering R2 thrusts 5 times with each hand before
# its final hits (tested in game with its 100 holy buff: 3282 and 50 stance in all on a +25 with 99
# in every stat, 200 a thrust and 641 a final hit; the R2 1048 with 10 stance), and the Dragon King's
# Cragblade's charged Thundercloud Form loops its lightning 6 times (tested in game at +10 with 99 in
# every stat: 2783 and 45 stance in all; uncharged, its once is right), and the Zamor Curved Sword's
# Zamor Ice Storm's "4x" projectile hits 4 times (tested in game at +25 with 99 in every stat: 2075,
# the swing's 385 and 5 projectile hits of 338). The Scepter of the All-Knowing's Knowledge Above All
# does no damage (tested in game); the sheet gives it Helphen's Steeple's Ruinous Ghostflame swing
# (303401400), which stays
NAME_REPEATS = {
    "Golden Tempering Charged R2 - 5x (Right)": 5,
    "Golden Tempering Charged R2 - 5x (Left)": 5,
    "Thundercloud Form Charged [1] - Loop 6x": 6,
    "Zamor Ice Storm - Bullet (4x)": 4,
    "Knowledge Above All": 0,
    # The Bloodfiend's Sacred Spear's Bloodfiends' Bloodboon is a chain whose bullets hit several times,
    # reportedly up to 4, 4, and 8; tested in game, 2 or 3 for #1 and #2, and at least 5 for #3 (176
    # damage, 3 stance, and 71 blood loss each at +25 with 99 in every stat), and on the NG+1 dummy 2,
    # 2 and 5 every time (er-logger, 2026-11-29 13-53-13, +10, four chains, L2 mashed), so those
    "Bloodfiends' Bloodboon #1 - Bullet": 2,
    "Bloodfiends' Bloodboon #2 - Bullet": 2,
    "Bloodfiends' Bloodboon #3 - Bullet": 5,
}

# Clouds skills' animations release with their hit (bullets with AtkParam 0, so a status motion value
# of 100: the weapon's own status as well as the cloud's), by the hit's AtkId and the cloud's
# SpEffect: the Sword of St. Trina's Mists of Slumber (behavior 300205900, Bullet 2720: 1885, 90
# sleep) and the Velvet Sword of St. Trina's Mists of Eternal Sleep (behavior 700000400, Bullet
# 200003250: 20001035, 70 sleep). Tested in game on the training dummy: Mists of Slumber about 241
# sleep at once (the swing's 66 and its buff's 20, the cloud's 90 and 66), Mists of Eternal Sleep's
# cloud 112 (70 and the sword's 42).
SKILL_CLOUDS = {"300208910": 1885, "700000401": 20001035}

# Effects skills put on the player that multiply their own hits' damage, by the hits' AtkIds, read
# from the effect's atkEnemyDmgCorrectRate fields: the Sword of Light's Light puts 20000980 on the
# player (×1.2 holy, "Dark" in the params) as it fires its bolts (tested in game: 298 a bolt on the
# training dummy, 248 without)
SKILL_DAMAGE_EFFECTS = {"600000880": 20000980}

# Hits that only do stance damage through their stance motion value (no attack or flat stance), kept
# rather than left out as doing nothing, by AtkId: Night-and-Flame Stance's R1 "Loop 5x", and the
# Death's Poker's Ghostflame Ignition thrust and R2 swing, which also apply the weapon's frost (tested
# in game: 1504, 15.5 stance and about 660 frost with its ticks and explosion; with the R2, 32 stance
# and about 860 frost), and the Greatsword of Solitude's Solitary Moon Slash R2's startup stagger, and
# the Ringed Finger's Claw Flick's first hit (13 stance, tested in game), and the Axe of Godfrey's Regal
# Roar's roar (3 stance, tested in game)
# Status motion values fitted to tests in game, by AtkId, where the data's don't match and the cause
# is unknown: the Red Bear's Claw's Red Bear Hunt's #1 and #2 swipes build up twice its 45 blood loss
# (tested in game at +25 with 99 in every stat: about 90 for #1 and 265 for the chain; its bullets,
# hitting alone, none). Its #3 swipes are as the data says (45 each). To do: test it in vanilla (tested
# in the Boss Arena mod, though its params for this are the same). On the NG+1 dummy (er-logger,
# 2026-11-29 14-16-59, +10, five #1s, three #2s and two #3s) each swipe's 45 comes as it hits and a
# second 45, without damage, a frame later: #1 45 (90 once, chained from #3), #2 90, and #3 135 (its
# two swipes' 45 each and one more), so its first swipe is fitted too.
STATUS_MOTION_VALUE_FITS = {"600000640": 200, "600000642": 200, "600000644": 200}

# Rows that hit like another row in game, by AtkId, where the data's values don't match and the cause
# is unknown (the rest of each row, e.g. its name, is kept): Barbaric Roar's Fist and Hand-to-Hand
# two handed charged R2 #1's third hit does the same as its first (motion value 97 and its stance, not
# the data's 111 and 250), tested in game with the Roar Medallion at +25 with 99 in every stat: the
# Golem Fist 1875 with 27 stance (625 and 9 three times), the Iron Ball 1668 (556 three times), and
# Dryleaf Arts 1497 with 21.6 stance (499 and 7.2 three times). The Claw and Beast Claw versions, with
# the same values in the data, are right as the data says (tested on the Hookclaws and Beast Claw).
ROW_FITS = {"302100962": "302100960", "306300962": "306300960"}

# Skills' hits the sheet leaves out, as sheet rows (the rest of each copied from its first row): the
# Deadly Poison Perfume Bottle's Deadly Poison Spray, fitted to its cloud of deadly poison, which the
# data doesn't show (its sprays, Bullet 200018920 and what each becomes when it hits, 200019305, with
# AtkParam_Pc 6150305 and 6151305's 65% of the bottle's status, spawn nothing that lingers). It does no
# damage in game, though the rows have 59 motion values. Tested in game at +10 with 99 Arcane on a
# high-resistance target: 23 ticks of 130 buildup each (115% of the bottle's 113.5), 40 to 447 frames
# after L2 (HIT_TIME_FITS), topping out at 2956 (2990 less 5 a second of decay); at +0, 106 a tick
# (the bottle's 92.4), so it scales with the bottle's. Counted as 6151305's row, a tick 23 times (TICK_ROWS).
_STATUS_ONLY = {
    **{field: "0" for field in ["Phys MV", "Magic MV", "Fire MV", "Ltng MV", "Holy MV", "Poise Dmg MV"]},
    **{field: "0" for field in ["AtkPhys", "AtkMag", "AtkFire", "AtkLtng", "AtkHoly", "AtkSuperArmor"]},
    "Status MV": "115",
    "Weapon Buff MV": "0",
    "PhysAtkAttribute": "Standard",
    "isAddBaseAtk": "FALSE",
    "overwriteAttackElementCorrectId": "-1",
    **{f"spEffectId{i}": "-1" for i in range(5)},
}
EXTRA_SHEET_ROWS = [
    {**_STATUS_ONLY, "Unique Skill Weapon": "Deadly Poison Perfume Bottle", "Name": "Deadly Poison Spray - Cloud", "AtkId": "6151305"},
]


def _weapon_hit_row(name, atk_id, motion_value, stance, physical_type):
    """A sheet row for a weapon hit the sheet leaves out, from its AtkParam_Pc row's values"""
    return {
        **{field: str(motion_value) for field in ["Phys MV", "Magic MV", "Fire MV", "Ltng MV", "Holy MV"]},
        **{field: "0" for field in ["AtkPhys", "AtkMag", "AtkFire", "AtkLtng", "AtkHoly", "AtkSuperArmor"]},
        "Status MV": "100",
        "Weapon Buff MV": "100",
        "Poise Dmg MV": str(stance),
        "PhysAtkAttribute": physical_type,
        "isAddBaseAtk": "FALSE",
        "isDisableBothHandsAtkBonus": "FALSE",
        "overwriteAttackElementCorrectId": "-1",
        "Unique Skill Weapon": "",
        "Name": name,
        "AtkId": atk_id,
    }


# Torches' Torch Attack (SwordArtsParam 117), which only the left hand can use (isGrayoutRightHand
# and isGrayoutBothHand): a chain of two torch swings, a617's 40010 (charged) and 40011 (tapped),
# then 40040 and 40041, AtkParam_Pc 300000430-433 (judges 3430-3433, the general rows), which the
# sheet leaves out: 150 charged and 120 tapped, with 600 and 200 stance, the second step's with the
# weapon's second physical type (252). Tested in game: the tapped #1 from a left hand Beast-Repellent
# Torch +25 (er-logger 2026-11-29 15-13-09: 545, as calculated; in-game.test.ts); see useAshes.ts
# movesetSkills for its two handed L2
EXTRA_SHEET_ROWS += [
    _weapon_hit_row("Torch Attack #1", "300000431", 120, 200, "253"),
    _weapon_hit_row("Torch Attack #2", "300000433", 120, 200, "252"),
    _weapon_hit_row("Torch Attack Charged #1", "300000430", 150, 600, "253"),
    _weapon_hit_row("Torch Attack Charged #2", "300000432", 150, 600, "252"),
]

STANCE_ONLY_ROWS = {
    "300214905",
    "303401300",
    "303401302",
    "600000822",
    "301113900",
    "302305905",
    "6151305",
    # St. Trina's Torch's Fires of Slumber, which only builds up sleep
    "302404900",
    "302404901",
    # The Verdigris Greatshield's Moore's Charge, which only does stance (and stamina) damage: 30
    # charged (tested in game), its 4 charging hits' 75% of the shield's 6, its last 125%, and its
    # shockwave 75%
    "700000190",
    "700000191",
    "700000192",
    "700000193",
    "700000198",
}
ROW_REPEATS = {
    # Surge of Faith's rows no animation uses (901, 902, 925), its lacking FP version's (920-922,
    # 930), and its other small projectiles, the same as 910
    **{f"3012179{row}": 0 for row in ["01", "02", "11", "12", "13", "14", "20", "21", "22", "25", "30"]},
    # The Envoy's Long Horn's Bubble Shower's bubbles' later stages (Bullet 2690 becomes 2691, then
    # 2692), the same bubble, and how many of its bubbles usually hit a human-sized enemy (tested in
    # game: 1092, 6 of 182)
    "301216900": 6,
    # The Axe of Godfrey's Regal Roar's "?" row, which none of its animations use (40000 roars, then
    # slams: 905 and 906-908)
    "302305900": 0,
    # Devonia's Hammer's charged Devonia's Vortex's first projectile hits twice (tested in game at +10
    # with 99 in every stat: 3504 and 52.5 stance, two of its 535 and 7.5)
    "600000844": 2,
    # The Fallingstar Beast Jaw's Gravity Bolt fires one bolt a cast (its animations' bullet 3905;
    # 302308909, the same, isn't used): tested in game at +10 with 99 in every stat, 1054 and 7 stance
    "302308909": 0,
    # The Watchdog's Staff's Sorcery of the Crozier fires 8 bullets (Bullet 2920's numShoot, each
    # becoming 2923, 302301901; tested in game: 8 hits)
    "302301901": 8,
    # The Death Ritual Spear's Spearcall Ritual only hits with its spears (its animation 40000: Bullet
    # 2325 becomes 2326, which spawns one every 0.06-0.08s for 1s, each ending in 2330, 301612910, then
    # 2331, 911, the same spear); its thrust (900) isn't in its animation, and 915 is its lacking FP
    # version (tested in game: only 305 hits, at random). On the NG+1 dummy 4, 4 and 3 spears hit a
    # cast (er-logger, 2026-11-29 13-47-24, +10, three casts), so 4 are counted
    "301612910": 4,
    # The Barbed Staff-Spear's Jori's Inquisition only hits with its bullet (Bullet 200002390, out for
    # 2.3s in its animation 40000), 5 times; 600000851 is its lacking FP version (tested in game at +25
    # with 99 in every stat: 2300, 15 stance, and about 130 blood loss)
    "600000850": 5,
    # The Red Bear's Claw's Red Bear Hunt's bullets each hit twice (tested in game at +25 with 99 in
    # every stat: 1229 for #1, its swing's 743 and 2 of 243, and 3655 for the chain)
    "600000641": 2,
    "600000643": 2,
    "600000646": 2,
    # The Steel-Wire Torch's Firebreather's flame hits the dummy twice a cast not rolled out of,
    # 61 and 140 frames into the animation (er-logger, 2026-11-29 14-19-35, +25, three casts; 69 and
    # 148 in one, once only when rolled out of at 123): HIT_TIME_FITS
    "300000590": 2,
    # The Veteran's Prosthesis's Storm Kick's "(Left)" rows are its left handed version, the same, and
    # its [2] wind and its R2's [3] lightning don't hit (tested in game at +10 with 99 in every stat: #1
    # 1006 and 10 stance, #2 1506 and 25)
    **{f"3021129{row}": 0 for row in range(10, 15)},
    "302112901": 0,
    "302112904": 0,
    # The Golden Lion Shield's Roaring Bash: its "(Left)" rows are its left handed version, the same,
    # and its [2] doesn't hit (tested in game at +10 with 99 in every stat: 467, its [1] alone)
    "700000352": 0,
    "700000355": 0,
    "700000357": 0,
    # St. Trina's Torch's Fires of Slumber's fire hits a target again every 0.4s (Bullet 2825's
    # dmgHitRecordLifeTime), 2.5 times as often as Firebreather's (1s), counted once on the same
    # stream: counted 3 times (tested in game on the training dummy: 3 hits, 61, 86, and 142 frames
    # after L2, its numbers right). Its fire spawns ground fire where it hits (Bullet 2826, 1 m across,
    # lasting 5 seconds and hitting again every 0.4s), which burns the dummy every 25 frames after the
    # last fire hit (tested in game: 20 sleep a tick, as calculated), shown as a tick (TICK_ROWS) but not
    # counted (NOT_COUNTED_ROWS)
    "302404900": 3,
    # The Forked-Tongue Hatchet's Dragonform Flame's flame (Bullet 200003190's, hitting again after
    # 1 s) hits the dummy twice a cast (er-logger, 2026-11-29 13-06-11, a +25 with 99 in every stat on
    # the NG+1 dummy: 289 each, six casts not rolled out of; see HIT_TIME_FITS)
    "700000420": 2,
    # The Grafted Dragon's Bear Witness! hits directly with its fire ([2]) and its explosion (tested in
    # game at +25 with 99 in every stat: 1282 and 10 stance, 102 and 1180); its windup's weapon hit ([1],
    # 302106900, 238) only hits up close, with the fire twice (442), and its 18 projectiles (903-905:
    # Bullet 2388-2390's numShoot, 8, 6, and 4) and their lingering fire (906) land at random, so they're
    # noted
    "302106900": 0,
    "302106904": 0,
    "302106905": 0,
    "302106906": 0,
    # The Magma Whip Candlestick's Sea of Magma: its start (animation 40000: 302003900-901 and its magma,
    # 905), loops while held (40003: 902-903 and magma), and final (40004: 904 and magma); one of each
    # pair of lashes hits: the start's first (0 stance). Counted without loops (tested in game at +25
    # with 99 in every stat: 2195 and 8 stance, a lash's 451, the final's 715, and 3 magma ticks of 343,
    # sometimes 4, 2538; each loop 794 more, a lash and a tick, shown but not counted: 902 and 906, the
    # same magma)
    "302003901": 0,
    "302003903": 0,
    "302003905": 3,
    # The Poleblade of the Bud's Romina's Purification's bullet hits several times, varying (tested in
    # game at +25 with 99 in every stat: 1799 and about 160 scarlet rot, its slashes' 761 and 708 and 3
    # of its 110)
    "600000582": 3,
    # Siluria's Tree's charged Siluria's Woe hits with its bullet close or ranged, not both
    # (301702910 left out; tested in game at +25 with 99 in every stat: one 2225)
    "301702910": 0,
    # The One-Eyed Shield's Flame Spit hits with its bullet or its AoE, not both (the same damage and
    # stance, tested in game; 303215901 left out)
    "303215901": 0,
    # The Serpent-Hunter's Great-Serpent Hunt only hits with its two thrusts (301703950, 951); its "?"
    # rows don't (tested in game at +25 with 99 in every stat: 2075, then 2195)
    **{f"3017039{row}": 0 for row in ["00", "01", "05", "55", "75"]},
    # Mohgwyn's Sacred Spear's Bloodboon Ritual: each step's bullet ("Bullet 1" or "Bullet 2", the
    # same) ticks up to 4, 4, and 8 times (reportedly), its first with 100 fire and the rest 65, each
    # with 40%, 50%, and 60% of the status plus 60 blood loss; tested in game at +25 with 99 in every
    # stat: 1284 for #1 and #2 (592 and 2 of 346), and 3014 for #3 (592 and 7 of 346). On the NG+1
    # dummy (er-logger, 2026-11-29 13-55-12, +10, five chains) #1 and #2 tick 3 times in a chain (#1 a
    # fourth time only if not followed by #2) and #3 8, so 3, 3 and 8 are counted
    "301711907": 0,
    "301711917": 0,
    "301711927": 0,
    "301711906": 2,
    "301711916": 2,
    "301711926": 7,
    "600000851": 0,
    "301612900": 0,
    "301612911": 0,
    "301612915": 0,
    # The Shadow Sunflower Blossom's Shadow Sunflower Headbutt hits with its head or the AoE around it,
    # not both (the same motion values; tested in game: one of each), so the AoE rows are left out
    **{f"60000098{row}": 0 for row in "1357"},
    # Ghiza's Wheel's Spinning Wheel: its opening (animation 40050) has 6 windows of 302309903, its
    # downswing, which only hits once (tested in game: 0.6 stance, then about 2 for the next hit, 901),
    # then 901 3 times and 900 4 times, then its loops while it's held: 40051 with 902 twice and 900 6
    # times, and 40052 with 902 twice and 900 8 times (tested in game at +10 with 99 in every stat: 194 a
    # hit; stance 19.5 for 26 hits, and 6.9 after 7). Which of them land, and in what order, is
    # LOOP_HIT_ORDERS (its timing, LOOP_FITS)
    "302309903": 1,
    "302309901": 3,
    "302309900": 18,
    "302309902": 4,
    "301216901": 0,
    "301216902": 0,
    "300000682": 3,
    "300000683": 0,
    "300200867": 4,
    "30000554": 4,
    "30000831": 0,
    "300000832": 2,
    "30000836": 0,
    "600000031": 6,
    "300000462": 0,
    "300000854": 0,
    "300000851": 0,
    "300000853": 0,
    "600000020": 1,
    "600000021": 0,
    "600000022": 0,
    "30000812": 3,
    "300214926": 0,
    "300214907": 2,
    "300214906": 4,
    "300214905": 2,
    "600000880": 5,
    "600000501": 10,
    "300317906": 0,
    "300317911": 0,
    "300310906": 0,
    "300310907": 0,
    "300310908": 0,
    "303400705": 0,
    "303400706": 0,
    "303400805": 0,
    "303400806": 0,
    "700000106": 0,
    "700000052": 3,
    "303400507": 4,
    "700000033": 2,
    "300707902": 3,
    "700000373": 0,
    "300729001": 0,
    "301005905": 0,
    "303400320": 0,
    "303400321": 0,
    "303400322": 0,
    "303400323": 0,
    "303400324": 0,
    "303400325": 0,
    "300729002": 5,
    "700000374": 0,
    "700000381": 0,
    "700000382": 0,
    "700000387": 0,
    "700000388": 0,
    "700000043": 2,
    "301110901": 0,
    "302306901": 0,
    "301302901": 0,
    "301302904": 2,
    "301302905": 2,
    "301504900": 0,
    "301504910": 0,
    "301504920": 0,
    "301414900": 0,
    "301414901": 0,
    "301414902": 0,
    "301414915": 0,
    "301414916": 0,
    "301414930": 0,
    "301414931": 0,
    "300405901": 0,
    "300405902": 0,
    "300405903": 0,
    "300405904": 0,
    "300405911": 0,
    "300405915": 0,
    "300405920": 0,
    "300405921": 0,
}

# Notes shown with skills' results, e.g. where the hits counted are a guess at how many land; a
# (skill, follow-up) key is only shown with that follow-up
# Labels for fixed skills with one version, shown with their name: the Bloody Helice's Dynast's
# Finesse is its thrust then a follow-up R2 (tested in game at +25 with 99 in every stat on the
# training dummy: damage, stance, and blood loss), and the Eclipse Shotel's Death Flare is a
# follow-up (tested in game at +25 with 99 in every stat: damage and stance)
SKILL_LABELS = {
    "Dynast's Finesse": "Follow-up R2",
    "Death Flare": "Follow-up",
    "Dynastic Sickleplay": "R2 follow-up",
}

# Flat attack a weapon's own version of a skill's follow-up gets as if a weapon buff, on its first
# few hits only, by (skill, weapon, follow-up label): (flat attack, hits). Euporia's Euporia Vortex
# Luster Tier 1 and 2 get its luster buffs (95 and 120 holy, the hits' buff motion values applying)
# on their first three hits, then the luster runs out (tested in game at +0 with 99 in every stat on
# the training dummy, Tier 1: a projectile 77, a swing 59, and a projectile 77 at 87-93 frames after
# the press, then projectiles 9 and swings 7 from frame 100 on, 306 in all; that also gives Tier 1 2530 and Tier 2
# 6921 at +25 with 99 in every stat, and 1676 and 4416 at 89 Strength and Dexterity and 25 Faith, all
# exact). The skill counts as having its own weapon buff, so the luster buffs aren't added again.
FOLLOW_UP_BUFFS = {
    ("Euporia Vortex", "Euporia", "Luster Tier 1"): ([0, 0, 0, 0, 95], 3),
    ("Euporia Vortex", "Euporia", "Luster Tier 2"): ([0, 0, 0, 0, 120], 3),
}

# Versions of a skill that are the same, merged into the first under a label naming both, by skill:
# the Serpent Flail's Flare, O Serpent's R2 and running R2 (the flail's running R2 is its R2)
MERGED_VERSIONS = {"Flare, O Serpent": [("R2", "Running R2")]}

# Notes for one weapon's own version of a skill, by (skill, weapon)
VERSION_NOTES = {
    ("Nebula", "Wing of Astel"): "Counts 3 of its 11 explosions, as many as hit a human-sized enemy: bigger ones can take more",
    # Tested in game at +10 with 99 in every stat: its numbers right
    ("Nebula", "Bastard's Stars"): "Counts one hit of its projectile, which can hit several times",
}

SKILL_NOTES = {
    "Rolling Sparks": "Counts a single explosion: bigger enemies can take more, and more sparks",
    # Tested in game on an Occult Pike (log 2026-11-27 20-50-35): 1249 and 37.5 stance on a headshot,
    # 833 and 25 otherwise
    "Spectral Lance": "The lance aims for the head: a headshot does ×1.5 damage and stance",
    "Wall of Sparks": "Counts a single explosion: it can do more, and some sparks",
    ("Wall of Sparks", "Charged"): (
        "Counts a single explosion: it can do more, and some sparks, and its second, farther wall's"
        " weaker explosions can hit distant or large enemies"
    ),
    ("Moon-and-Fire Stance", "R2"): "Counts one hit of its flame pillars, which can hit several times",
    # Its light beams (Bullet 200003100 and 200003105) strike at random for a second, each one hitting
    # up to twice: tested in game on the Greatsword of Radahn (Light) +10 with 99 in every stat, up to
    # 1917 uncharged, and 2374 charged (the swing 1147, five 231 beams and a 72)
    "Lightspeed Slash": "Counts one hit of each of its light beams, which land at random and can hit many times",
    # {damage} is an uncounted hit's damage (UNCOUNTED_ROWS)
    "Promised Consort": "Doesn't count its small light beams, which may miss: {damage} damage each",
    # Each explosion fires 36 (Bullet 2371-2374's numShoot, 3 or 4 a volley, 10 volleys in its
    # animations); tested in game: at least 10 hit the training dummy
    # Tested in game: 182 damage and 1.9 stance each, usually 6 hitting a human-sized enemy, and at most
    # 17 on Dragonlord Placidusax (some of its bubbles are only for show)
    "Bubble Shower": "Counts the 6 bubbles that usually hit a human-sized enemy: bigger enemies can take more",
    "Surge of Faith": "Doesn't count its 36 small projectiles an explosion, which fly at random: {damage} damage each",
    # Tested in game on the Dancing Blade of Ranah +25 with 99 in every stat: right, varying with how
    # long the skill is held
    "Bloodboon Ritual": "Counts its AoEs' ticks on a human-sized enemy, 3, 3, and 8: #1 ticks a fourth time if not followed by #2",
    "Bloodfiends' Bloodboon": "Counts its AoEs' hits on a human-sized enemy, 2, 2, and 5: reportedly they can hit up to 4, 4, and 8 times",
    "Frenzyflame Thrust": "Counts its explosion from a slight distance: point blank, its thrust hits instead ({damage}), and sometimes its explosion too",
    "Romina's Purification": "Counts 3 hits of its explosion, which can hit more or fewer times",
    "Sea of Magma": "Counts it without looping: each loop while held adds the lash and lava tick in parentheses, and the lava can tick once more",
    "Bear Witness!": "Counts its fire and explosion: up close its windup's weapon hit and more fire can hit too, and its 18 projectiles land at random ({damage} each), leaving patches of fire",
    "Deadly Poison Spray": "Does no damage, only deadly poison: counts its cloud's 23 ticks over about 7 seconds (its buildup also decays 5 a second). Clouds don't stack, so per second it's used again once the cloud is done, not as soon as it can be",
    "Fires of Slumber": "Only builds up sleep: counts 3 hits of its fire. The ground fire it leaves burns about 16 times over about 6 seconds, shown but not counted",
    "Spearcall Ritual": "Counts 4 of its spears, as many as usually hit a human-sized enemy: about 14 fall at random, and how many hit depends on the target",
    "Erdtree Slam": "Counts its slam close up: further away, only its weaker shockwave hits",
    "Spinning Wheel": "Counts its opening (its downswing, 5 spins, and its first loop's 8 hits) and one pass of its loop (8 hits); per second, only its loop, a pass a second for as long as the skill is held",
    "Unending Dance": "Counts its opening slash and one pass of its loop (12 slashes); per second, only its loop, a pass every 4.2 seconds while the skill is held (let go, a pass can stop early)",
    "I Command Thee, Kneel!": "Counts its shockwaves: point blank, its axe hits instead and it does less",
    "Destined Death": "Counts its swings' Destined Death after the projectiles lower the enemy's max HP: it can do a little more if they hit later",
}

# Attack subcategories (AtkParam subCategory1-4) the game doesn't go by, by AtkId: Swift Slash's
# second slashes (600000079, and 600000074 charged) are skill attacks (112, 111) but don't get skill
# buffs (tested in game on a Blood Backhand Blade +25 with 99 in every stat: charged 602 then 965,
# with the Godfrey Icon 692 then 965, and with it and the Shard of Alexander 1760 in all; uncharged
# 518 then 712, 1308 with the Shard), so they're counted as neither. Nor are Lightspeed Slash's
# light beams (700000071-072, and 700000076-077 charged; tested in game on the Greatsword of Radahn
# (Light) +10 with 99 in every stat. Charged with the Godfrey Icon: the swing 1319, then totals of
# 2012, 2243, 2315, and 2474, whole numbers of its unboosted 231 and 72 beams; with the Shard of
# Alexander, 2690. Uncharged: 1917 and 20 stance without talismans, the swing's 829 and 15 and five
# 206 beams (1 stance each) and a 58; with the Shard, 1835, the swing's 953 and unboosted beams)
# Lightning Slash's projectile (300000371) is neither a skill (112) nor a Dragon Cult skill (133) in
# game, though the data says it's both. Tested on a Lightning Longsword +25 with 99 in every stat:
# with the Death Knight set (×1.08 for Dragon Cult skills), 1836 in all, the stomp and slash boosted
# (137 and 1061) and the projectile not (638); with the Shard of Alexander (×1.15 for skills), 1913,
# the same (146, 1129, and 638).
ROW_CATEGORIES = {
    "300000371": [],
    "600000074": [],
    "600000079": [],
    "700000071": [],
    "700000072": [],
    "700000076": [],
    "700000077": [],
}

# Skills whose spawned status bullets don't add to their buildup: Hoarfrost Stomp's lingering frost
# (70) doesn't when the shatter hits too (tested in game on a Longsword +25: 180 frost, the ice
# spikes' 70 and the shatter's 110; it may apply when the shatter misses), nor the Zamor Curved
# Sword's Zamor Ice Storm's lingering frost (80; tested in game at +25 with 99 in every stat: about
# 770 frost, the swing's 65 and its 5 projectile hits' 145)
NO_SPAWNED_STATUS = {"Hoarfrost Stomp", "Zamor Ice Storm"}

# Skills whose bracketed versions are the skill for weapon classes the sheet doesn't list, by the
# version to use (others are left out): Spinning Slash's [Var1] and [Var2] have the same motion values
DEFAULT_VERSIONS = {"Spinning Slash": "Var1"}

# Weapons' skills the sheet lists under another name: the Claws of Night's Scattershot (Claws), its
# version of Scattershot Throw
SKILL_SHEET_NAMES = {"Scattershot (Claws)": "Scattershot Throw"}

# Follow-ups left out, by label
DROPPED_FOLLOW_UPS = {"Early Release"}

# Dropped follow-ups kept for a skill, relabeled: Charge Forth tapped is its "Early Release" rows, one
# charging hit and a thrust with less stance (er-logger, 2026-11-26, a Quality Gargoyle's Halberd +25,
# twice: 249 with 2.5 stance, then 1396 with 7.5, for 8 and 32 stamina; see ANIMATION_SEQUENCES)
KEPT_FOLLOW_UPS = {"Charge Forth": {"Early Release": "Uncharged"}}

# Hits the sheet labels wrongly, by AtkId, with their follow-up's label (None for the main attack):
# Hoarah Loux's Earthshaker's second slam is a follow-up (a chain, like Earthshaker), and Scattershot
# Throw's "#2" daggers are thrown with "#1"'s (tested in game on a Blood Smithscript Dagger +25: 960
# a throw, 240 for each of the 4 daggers), and the Starscourge Greatsword's Starcaller Cry's second
# hit is its second step, and the Putrescence Cleaver's Spinning Guillotine's follow-ups are separate
# versions (see MAIN_LABELS), its L2 one repeatable (tested in game at +25 with 99 in every stat),
# and the Golden Order Flail's Causality's Wrath's three levels are separate versions
ROW_FOLLOW_UPS = {
    # The Obsidian Lamina's Dynastic Sickleplay is a chain, which the sheet calls its "R2 #1" and "#2"
    "600000711": None,
    "600000712": "#2",
    "600000713": "#2",
    "600000714": "#2",
    # The Gazing Finger's Kowtower's Resentment's second swing and projectile, released early or not
    # (its animations 40001 and 40000; see MAIN_IN_VERSIONS)
    "600000963": "Uncharged",
    "600000964": "Uncharged",
    "600000961": "Charged",
    "600000962": "Charged",
    "300000881": "#2",
    "700000251": "chainable L2 follow-up",
    "700000252": "chainable L2 follow-up",
    "700000253": "chainable L2 follow-up",
    "700000254": "R2 follow-up",
    "700000255": "R2 follow-up",
    "700000256": "R2 follow-up",
    "305000120": "Tier 1",
    "305000110": "Tier 2",
    "305000100": "Tier 3",
    "300405910": "#2",
    # Lightning Ram's recast (ROW_FOLLOW_UPS, MAIN_CHAINS)
    "300000711": "#2",
    "600000122": None,
    "600000123": None,
    "600001002": None,
    "600001003": None,
}

# Hits listed first, by kind, for skills whose sheet rows aren't in the order they happen: Hoarah Loux's
# Earthshaker roars before it slams
HIT_ORDER = {"Hoarah Loux's Earthshaker": ["Initial Roar", "Roar Tick"]}

# Skills whose charged versions are alternatives to the uncharged one rather than follow-ups, as
# levels: the main attack and its charged follow-ups, in order, are shown as these instead (with no
# main attack, like a stance). Tested in game: Carian Grandeur's levels are one hit each (Longsword
# +25, 99 in every stat: level 2 1620 with 30 stance, level 3 2058 with 45), and Carian Greatsword's
# charged version. Skills whose only follow-up is "Charged" get CHARGED_LEVELS.
CHARGE_LEVELS = {"Carian Grandeur": ["Level 1", "Level 2", "Level 3"]}
CHARGED_LEVELS = ["Uncharged", "Charged"]

# Skills whose follow-ups continue the main attack, chosen as chains like War Cry's R2s
# (src/app/useAshes.ts chainSkills): the main attack and its "#n" follow-ups (or the follow-ups
# listed, in order) become the chain "<name> #n" ("#n" for an unnamed one), beside any others
# (Carian Sovereignty's "Charged #n"). Tested in game with 99 in every stat: on a Longsword +25,
# Carian Sovereignty uncharged 1620 then 1620, charged 2282 (821 of it the projectile) then 2058;
# Double Slash 962 (2 hits), then 1380 (3 hits), then 763; Flame Skewer 822, then its R2 638 (1460
# in total); Flaming Strike 656, then its R2 966 (1622 in total); Glintblade Phalanx's glintblades
# 812, then its R2 848; Glintstone Pebble's pebble 691, then its R2 948; on a Great Mace +25, Earthshaker
# 1484 then its R2 887; on a Spear +25, Phantom Slash 905 and 671, then 931 and 701; on the Beast
# Claw +10, Raging Beast 679, then its R2 299 and 759; on Great Stars +25, Savage Lion's Claw 1328, then
# its follow-up 413 and 1055; on a Blood Smithscript Dagger +25, Scattershot Throw 960 a throw
# (chain thrown, its recast is another animation, then the first again: ANIMATION_SEQUENCES); on a
# Blood Sword Lance +25, Spinning Gravity Thrust 144 ×4 and 693, then 144 ×3 and 761; on the Ancient
# Meteoric Ore Greatsword +10, White Light Charge's swing 736, then its projectile 1713.
MAIN_CHAINS = {
    "Carian Sovereignty": ("Uncharged", None),
    "Torch Attack": ("Uncharged", None),
    "Double Slash": ("", None),
    "Earthshaker": ("", ["R2"]),
    "Flame Skewer": ("", ["R2"]),
    "Flaming Strike": ("", ["R2"]),
    "Glintblade Phalanx": ("", ["R2"]),
    "Glintstone Pebble": ("", ["R2"]),
    "Golden Land": ("", ["R2"]),
    "Hoarah Loux's Earthshaker": ("", None),
    "Phantom Slash": ("", None),
    "Raging Beast": ("", ["R2"]),
    "Savage Lion's Claw": ("", None),
    "Spinning Gravity Thrust": ("", None),
    "Spinning Slash": ("", None),
    "Storm Blade": ("", None),
    "Stormcaller": ("", None),
    "Sword Dance": ("", None),
    "Troll's Roar": ("", ["R2"]),
    "Waves of Darkness": ("", ["R2"]),
    "Establish Order": ("", None),
    "Golden Crux": ("", None),
    "Solitary Moon Slash": ("", ["R2"]),
    "White Light Charge": ("", None),
    "The Queen's Black Flame": ("", None),
    "Promised Consort": ("", None),
    "Tremendous Phalanx": ("", ["R2"]),
    "Starcaller Cry": ("", None),
    "Magma Shower": ("", None),
    "Rancor Slash": ("", None),
    "Bloodhound's Finesse": ("", ["R2"]),
    "Horn Calling: Storm": ("", None),
    "Magma Guillotine": ("", None),
    "Cursed-Blood Slice": ("", None),
    "Deadly Dance": ("", None),
    "Waterfowl Dance": ("", None),
    "Corpse Piler": ("", None),
    "Onze's Line of Stars": ("", None),
    "Bloodblade Dance": ("", None),
    "Blinkbolt: Twinaxe": ("", ["R2"]),
    "Thunderstorm": ("", None),
    "I Command Thee, Kneel!": ("", None),
    "Blinkbolt: Long-hafted Axe": ("", ["R2"]),
    "Shield Strike": ("", None),
    "Surge of Faith": ("", None),
    "Shadow Sunflower Headbutt": ("", None),
    "Bloodboon Ritual": ("", None),
    "Great-Serpent Hunt": ("", None),
    "Messmer's Assault": ("", None),
    "Bloodfiends' Bloodboon": ("", None),
    "Dynastic Sickleplay": ("", None),
    "Storm Kick": ("", ["R2"]),
    "Red Bear Hunt": ("", None),
    # Its first ram, then its recast (its own row, ROW_FOLLOW_UPS), which chains into itself
    # indefinitely (tested in game: 551 a ram on a Longsword +25 with 99 in every stat)
    "Lightning Ram": ("", None),
    # Its first cast, then its recasts (#2 and #3, the same hits), which go back and forth between two
    # animations (ANIMATION_SEQUENCES; tested in game on the Sacred Scythe +25 with 99 in every stat: 406 the
    # swing and 911 the ring each cast)
    "Sacred Ring of Light": ("", None),
    # Its first cast, then its recasts (#2 and #3, the same hits), likewise (ANIMATION_SEQUENCES;
    # tested in game on an Occult Uchigatana +25 with 99 in every stat: 302 the slash and 540 the
    # wave each cast)
    "Blood Blade": ("", None),
    # Its first cast, then its recast (#2, the same bolt: CHAIN_REPEATS), which chains into itself
    # (ANIMATION_SEQUENCES; tested in game on a Lightning Iron Greatsword +25 with 99 in every stat on
    # the NG+1 training dummy: 771 and 5 stance each bolt)
    "Thunderbolt": ("", None),
    # The Reduvia's skill: its first cast, then its recasts (#2 and #3, the same slash and wave),
    # back and forth as Blood Blade's (ANIMATION_SEQUENCES; tested in game on a
    # Reduvia +25 with 99 in every stat on the NG+1 training dummy: 221 the slash and 662 the wave each
    # cast)
    "Reduvia Blood Blade": ("", None),
    # The Rakshasa's Great Katana's skill: its first cast, then its recasts (#2 and #3, the same two
    # slashes), back and forth as Blood Blade's (ANIMATION_SEQUENCES; tested in game
    # on a +10 with 99 in every stat on the NG+1 training dummy: 822 and 902 with 5.5 stance each
    # cast)
    "Weed Cutter": ("", None),
    # The Envoy's Horn's skill: its first cast, then its recasts (#2 and #3, the same bubble), back
    # and forth as Blood Blade's (ANIMATION_SEQUENCES; tested in game on a +10 with 99 in every stat
    # on the NG+1 training dummy: 834 and 5.2 stance each bubble)
    "Oracular Bubble": ("", None),
    # The Halo Scythe's skill: its first cast, then its recasts (#2 and #3, the same swing and ring),
    # back and forth as Sacred Ring of Light's (ANIMATION_SEQUENCES; tested in game on a +10 with 99
    # in every stat on the NG+1 training dummy: 340 with 2.75 stance the swing and 1102 with 3 the
    # ring each cast)
    "Miquella's Ring of Light": ("", None),
    # The Claws of Night's (and Smithscript Dagger's) skill: its first throw, then its recast (#2, the
    # same claws: CHAIN_REPEATS), 40010, then 40000 again (ANIMATION_SEQUENCES; tested in game on the
    # Claws of Night +10 with 99 in every stat on the NG+1 training dummy: 370 with 2.8 stance and 31
    # blood loss each claw, 4 a throw)
    "Scattershot Throw": ("", None),
}

# Skills whose main attack's hits of a kind are a version of their own, by label: the Greatsword of
# Damnation's Golden Crux grabs NPCs ("Grab Confirm"; tested in game on Gideon Ofnir: 1810) rather than
# thrusting then firing its bullet (tested in game on the training dummy: 1137, then 1386)
KIND_VERSIONS = {"Golden Crux": ("Grab Confirm", "NPC")}

# Skills charged or tapped with the same hits, timed apart (CHARGED_LEVELS): the main attack is also
# a "Charged" follow-up. Wall of Sparks charged hits the training dummy with the same first wall's
# explosions as tapped (see ROW_REPEATS), on its charged animation (40000), the tapped one 40001
# (ANIMATION_SEQUENCES)
CHARGED_COPIES = {"Wall of Sparks"}

# Chain steps that are another follow-up, by label: Leontiel's Greatsword's Muleta charged R2 is followed
# by the same second R2 as its R2 (tested in game)
COPIED_STEPS = {"Muleta": {"Charged R2 #2": "R2 #2"}}

# Charged attacks released early, as another follow-up, by label: (the charged follow-up, how many of
# its first hits are done, the follow-up done after them, when that starts after the charged one's
# start). The Ornamental Straight Sword's Golden Tempering charged R2 released before its fourth
# thrust finishes its first three, then does the R2's release (30605) 94 frames in, after its
# JumpTable 110 window (TAE 2.133-2.2, 89-93 frames in): er-logger 2026-11-28 19-25-31, held 62 and
# 72 frames, 238 with 3 stance and 2 stamina a thrust, then the R2's 649 and 649, 30605 94 frames in
# both times, its hits 123-124 frames after the press
EARLY_RELEASES = {"Golden Tempering": {"Half-charged R2": ("Charged R2", 3, "R2", 94 / 60)}}

# Follow-ups that are one attack in game, merged by label (for each of the second ones' hands), and
# the rest left out: the Dark Moon Greatsword's Moonlight Greatsword R2s are a swing and its
# projectile (tested in game: R2 1282, charged R2 1834 with the Godfrey Icon), as R2 and charged R2
# chains of two
MERGED_FOLLOW_UPS = {
    "Moonlight Greatsword": {
        "R2 #1": ("R2", "R2 #1"),
        "R2 #2": ("R2", "R2 #2"),
        "Charged R2 #1": ("Charged R2", "Charged R2 #1"),
        "Charged R2 #2": ("Charged R2", "Charged R2 #2"),
    }
}

# Chains that repeat the main attack, by how many steps, e.g. throwing again, or (count, kind) to
# repeat only its hits of a kind: the Cranial Vessel Candlestand's Surge of Faith repeats its
# explosion but not its slam (its animations: 40000 slams then explodes, 40010 explodes again).
# Tested in game at +10 with 99 in every stat: the slam 13, the explosion 1647. Thunderbolt's recast
# (40010) calls down the same bolt as its first cast (40000), sooner, Oracular Bubble's two
# (40010 and 40020) blow the same bubble, and Scattershot Throw's (40010) throws the same claws
CHAIN_REPEATS = {
    "Surge of Faith": (2, "Explosion"),
    "Thunderbolt": 2,
    "Oracular Bubble": 3,
    "Scattershot Throw": 2,
}

# Chains whose every step has the first step's hits of a kind, which the sheet lists once, and how
# many of them later steps have (None for as many as the first): each of Storm Blade's slashes fires
# its projectile (tested in game on a Bloody Longsword +25: 1152 for the second, 1159 for the third,
# then it loops over those two), and Magma Shower's magma pool keeps hitting through its follow-up
# (tested in game on the Magma Blade +25 with 99 in every stat: at most 1119 for #1, its slash and 4
# magma hits, and 3239 with #2, its slashes and 8 more), and Rancor Slash's follow-up fires 3 of its
# spirits (a{600 + 365}.tae: #1's animation fires 2, #2's 3; tested in game on the Spirit Sword +10
# with 99 in every stat: 995 for all 5, and 1142 for #1)
CHAIN_SHARED_KINDS = {
    "Storm Blade": ("Shockwave", None),
    "Magma Shower": ("Lava", 8),
    "Rancor Slash": ("Spirit", 3),
}

# Chains whose steps hit with either their weapon hits or their hits of a kind, not both, as a second
# chain of those hits with its label: each of Stormcaller's swings hits with the weapon or its
# whirlwind (seen in game), so it's a chain of swings and an "AoE only" chain of whirlwinds
CHAIN_SPLIT_KINDS = {"Stormcaller": ("Whirlwind", "AoE only")}

# Skills that do more to targets with a status, as two versions, by the effect their hit applies to
# such targets (a percentage of max HP plus flat damage) and the versions' labels: Poison Moth
# Flight's hit applies 1620, which only takes effect on a poisoned target and then applies 1621, 5%
# of its max HP plus 250 (tested in game: 706, and 4666 on the poisoned training dummy, 74212 HP). The Poison Flower Blooms Twice's kick
# applies 20000860, which on a poisoned or rotted target applies 20000861 (5% of its max HP plus 250)
# in place of its 160 scarlet rot (20000862), so that version doesn't build up rot (estimated
# in game: about 5025 on the training dummy). Seen in game, though: on a target that's only
# poisoned it still builds up rot, so this is right for a rotted target. Tested on a rotted NG+1
# dummy (er-logger, 2026-11-28 15-43-41, an Occult Iron Greatsword +25): 12992, 5% of 254846 plus
# 250, and no rot built up; it also ended the rot (20000861 replaced by 20000863 and 20000864,
# stateInfo 11 and 10), whose ticks of 473 (0.18% plus 15, a second apart) stopped. Thiollier's Hidden Needle's
# Sleep Evermore applies 20001040 (and 20001044, the same under another condition), which on a sleeping
# target applies 20001041, 6.5% of its max HP plus 300 (tested in game at +25 with 99 in every stat:
# its hit right, and the bonus on a sleeping target).
CONDITIONAL_HP_DAMAGE = {
    "Sleep Evermore": (20001041, "Sleeping bonus", ["Awake target", "Sleeping target"], False),
    "Poison Moth Flight": (1621, "Poisoned bonus", ["Unpoisoned target", "Poisoned target"], False),
    "The Poison Flower Blooms Twice": (
        20000861,
        "Poisoned/rotted bonus",
        ["Unafflicted target", "Poisoned or rotted target"],
        True,
    ),
}

# Projectile SpEffects that do a percentage of the enemy's max HP over time (changeHpRate percent plus
# changeHpPoint every motionInterval seconds for effectEndurance seconds, including when applied), by
# name. Tested in game: Black Flame Tornado's black flame (835) does 21 ticks of 0.1% of the training
# dummy's 74212 HP plus 1, rounded down (75), each loop's in full though they overlap (a loop every 0.4s,
# bullet 2430's shootInterval; each burn lasts 2s), ticks landing together added up before rounding
# down (the app's getStepHpDamages; tested on an Omenkiller). The Scadutree Blessing doesn't raise it (tested in
# game: 272 tapped on an Omenkiller at +5, its 168 of black flame unchanged). The Black
# Knife's Blade of Death applies Destined Death (6845, 0.045% plus 4 every 0.1s for 5s), with 6865
# lowering the target's max HP to 90% (maxHpRate), which the percentage is of: 34 a tick on the
# training dummy, 51 ticks (tested in game: 1090 for the projectile and first tick, then 2916 in all
# with the Sacred Scorpion Charm, its ×1.12 holy making the projectile 1182). The Gargoyle's
# Blackblade's Corpse Wax Cutter applies 860 (0.1% plus 1 every 0.1s for 2s, no max HP change: 21
# ticks of 75, tested in game: 3062 in all), and Maliketh's Black Blade's Destined Death 6850 (the
# same with 6865's lowered max HP). Attack rows' effects count too: the Godslayer's Greatsword's The
# Queen's Black Flame swings apply 855, the same as 835 (tested in game: 1575 of black flame after
# each; on the Boss Arena mod's NG+1 dummy, then 519488 max HP, 21 ticks of 520 after each), and Maliketh's Black Blade's Destined Death swings 860. Each hit's effect counts in full.
HP_DAMAGE_EFFECTS = {835: "Black flame", 855: "Black flame", 860: "Destined Death", 6845: "Destined Death", 6850: "Destined Death"}

# The SpEffect spCategory of HP damage effects that restart when applied again rather than adding
# up: the new one's ticks replace what's left of the old one's. Tested in game (er-logger, log
# 2026-11-28 21-06-44, the Godslayer's Greatsword +10 on the NG+1 dummy): The Queen's Black Flame's
# #2 (855, category 20) 100 frames after #1's swing (also 855) cut #1's burn to 16 ticks, then
# ticked its own 21, never two at once. The category 10 burns add up: Black Flame Tornado's loops
# (835) and Destined Death's swings and projectiles (6850; e.g. 460 and 691 at once, log 21-11-47).
# Corpse Wax Cutter's 860 is the only other category 20 one.
HP_DAMAGE_RESTART_CATEGORY = "20"

# Max HP multipliers for hits' percentage of max HP damage from other hits' effects, by AtkId:
# Maliketh's Black Blade's Destined Death projectiles (6865) lower the enemy's max HP to 90% soon
# after its swings apply 860, so most of their ticks are of the lowered max HP. Tested in game at
# +10 with 99 in every stat on the training dummy (74212 HP): 9509 to 9726, from every tick after
# the projectiles (9497: the hits' 2462, the swings' 2 × 21 ticks of 67, the projectiles' 3 × 21
# of 67) to about 28 of the swings' ticks of 75 before them
HP_DAMAGE_MAX_HP_RATES = {"300408900": 0.9, "300408901": 0.9}

# SpEffectParam status buildup fields, by AttackPowerType
STATUS_FIELDS = {
    5: "poizonAttackPower",
    6: "diseaseAttackPower",
    7: "bloodAttackPower",
    8: "freezeAttackPower",
    9: "sleepAttackPower",
    10: "madnessAttackPower",
    11: "curseAttackPower",
}

# SpEffectParam flat attack fields, by AttackPowerType
BUFF_ATTACK_FIELDS = [
    "physicsAttackPower",
    "magicAttackPower",
    "fireAttackPower",
    "thunderAttackPower",
    "darkAttackPower",
]


def read_names(game_dir, name):
    names = {}
    msg_dir = os.path.join(game_dir, "msg", "engus")
    for folder in ["item-msgbnd-dcx", "item_dlc02-msgbnd-dcx"]:
        for suffix in ["", "_dlc01", "_dlc02"]:
            path = os.path.join(msg_dir, folder, f"{name}{suffix}.fmg")
            if os.path.exists(path):
                names.update(read_fmg(path))
    return names


def read_csv(path):
    with open(path, encoding="utf-8") as f:
        return list(csv.DictReader(f))


def normalize(name):
    """Skill names without case or punctuation, e.g. "Onyx Lord's" and "Onyx Lords'" are the same"""
    return re.sub(r"[^a-z0-9 ]", "", name.lower())


def parse_hit(row, tick_bullets, hp_damage, attack_categories, hit_status, bullet_types):
    """
    @param bullet_types physical types that projectiles' Bullet rows set for their AtkParam rows
    @returns a hit in the output format, or None for a hit that does nothing
    """
    motion_values = [number(row[field] or 0) for field in UNIQUE_MOTION_VALUE_FIELDS]
    flat = [number(row[field] or 0) for field in UNIQUE_FLAT_ATTACK_FIELDS]
    if (
        not any(motion_values)
        and not any(flat)
        and not float(row["AtkSuperArmor"] or 0)
        and row["AtkId"] not in hit_status
        and row["AtkId"] not in STANCE_ONLY_ROWS
    ):
        return None
    attribute = bullet_types.get(row["AtkId"], row["PhysAtkAttribute"])
    physical_type = (
        WEAPON_TYPE
        if attribute == "253"
        else WEAPON_TYPE_2
        if attribute == "252"
        else PHYSICAL_TYPES.get(attribute.lower(), 0)
    )
    hit = [
        motion_values if len(set(motion_values)) > 1 else motion_values[0],
        STATUS_MOTION_VALUE_FITS.get(row["AtkId"], number(row["Status MV"] or 0)),
        number(row["Poise Dmg MV"] or 0),
        physical_type,
    ]
    details = {}
    name = row["Name"]
    kind = re.search(r" - ([A-Za-z][A-Za-z ]*?)(?: \[|\s*\(|$)", name)
    # The game doesn't add fixed flat attack (not isAddBaseAtk) to the weapon's own hits, only to
    # projectiles and the like. Tested in game at +10 with 99 in every stat: The Queen's Black Flame's
    # first swing (60 fire) does 606 on the Godslayer's Greatsword, 657 with it, and Lightspeed
    # Slash's swing (20 holy) 829 uncharged and 1147 charged on the Greatsword of Radahn (Light)
    fixed = row["isAddBaseAtk"] != "TRUE" or row["AtkId"] in FIXED_FLAT_ROWS
    if any(flat) and not (fixed and not kind):
        details["flat"] = flat
        if fixed:
            details["fixed"] = True
    if row["overwriteAttackElementCorrectId"] not in ("-1", ""):
        correct = read_attack_element_correct(PROJECT_DIR, row["overwriteAttackElementCorrectId"])
        # An empty one means no stat scaling at all (e.g. Kick's 50000: tested in game on a Longsword
        # +25 with 99 in every stat, 45 damage, its 30 flat physical times 4 for the upgrade level)
        if correct is not None:
            details["correct"] = correct
        # Its Influence*CorrectRate, e.g. Lifesteal Fist's 52000 (70 on physical Str and Dex), whose
        # grab does base × the lower of 0.7 × (1 + Str bonus) and 0.7 × (1 + Dex bonus) if either is
        # below 1, else base × (1 + both added up) (found in eldenring.exe, 2026-11-24: exactly the
        # attack power in the game's hit data, Hookclaws at Str 10 and 99, Beast Claw at Str 99)
        influence = read_attack_element_influence(PROJECT_DIR, row["overwriteAttackElementCorrectId"])
        if influence:
            details["influence"] = influence
    if row["isDisableBothHandsAtkBonus"] == "TRUE":
        details["noTwoHandBonus"] = True
    if row["AtkId"] in UNCOUNTED_ROWS:
        details["uncounted"] = True
    if row["AtkId"] in NOT_COUNTED_ROWS:
        details["notCounted"] = True
    if row["AtkId"] in INSTEAD_ROWS:
        details["instead"] = True
    # Flat stance damage, for hits without a stance motion value (tested in game: Sacred Blade's
    # projectile does 13). A hit with both uses the motion value's alone if its flat attack is fixed:
    # the Dragon Halberd's Spinning Slash projectile (stance motion value 100, flat 10) does 5, its
    # weapon's base stance (tested in game: 31.75 for the whole chain, its weapon hits' 11.5, 3.75, and
    # 11.5). If it's added to the weapon's (isAddBaseAtk), both count: the Falx's charged Revenger's
    # Blade's second hit (stance motion value 100, flat 5) does 10 (tested in game: 15 with its first),
    # and the Zamor Curved Sword's Zamor Ice Storm's projectiles (100 and 2) 7.5 each (tested in game)
    if float(row["AtkSuperArmor"] or 0) and (
        not float(row["Poise Dmg MV"] or 0) or row["isAddBaseAtk"] == "TRUE"
    ):
        details["stance"] = number(row["AtkSuperArmor"])
    if row["AtkId"] in ROW_KINDS:
        details["kind"] = ROW_KINDS[row["AtkId"]]
    elif kind:
        details["kind"] = kind.group(1).strip()
    # An initial tick (e.g. Eruption's lava's, with more stance than the ticks after it) happens once,
    # so it's a hit rather than damage over time. Areas left on the ground hit again too, if their
    # bullet can (e.g. Ghostflame Call's R1's ground flame, 43 every 0.5s for 5s: tested in game, its
    # 10 ticks and the wave's 205 make 635 from a distance).
    tick_bullet = tick_bullets.get(row["AtkId"])
    is_area = re.search(r"\b(Ground|Lingering|Lava)\b", name) and tick_bullet and tick_bullet[1]
    if ("tick" in name.lower() or is_area) and "initial" not in name.lower() and row["AtkId"] not in HIT_ROWS:
        details["tick"] = True
        interval, duration = tick_bullets.get(row["AtkId"], (None, None))
        if interval:
            details["tickInterval"] = interval
        if duration:
            details["tickDuration"] = duration
    if row["AtkId"] in TICK_ROWS:
        details.update(tick=True, **TICK_ROWS[row["AtkId"]])
    if row["AtkId"] in hp_damage:
        details["hpDamage"] = hp_damage[row["AtkId"]]
    # Attack subcategories, which some buffs only apply to (e.g. 112 Skill Attack)
    if attack_categories.get(row["AtkId"]):
        details["categories"] = attack_categories[row["AtkId"]]
    details.update(copy.deepcopy(hit_status.get(row["AtkId"], {})))
    if details:
        hit.append(details)
    return hit


def add_spawned(hits, spawned):
    """Adds spawned bullets' hits to a list of hits, unless it already has them"""
    for hit in spawned:
        if hit not in hits:
            hits.append(copy.deepcopy(hit))


def parse_rest(rest):
    """
    @param rest a hit name after the skill name, e.g. " Charged 1h R2 #1 (Tick)"
    @returns the follow-up label (None for the main attack) and the hands it's for (or None)
    """
    rest = re.sub(r"\s*\[[^\]]*\]", "", rest)
    rest = re.sub(r"\s*\([^)]*\)", "", rest)
    # " - R1" is a follow-up; other " - Part"s are parts of the attack
    part = re.search(r" - (.*)$", rest)
    if part and re.fullmatch(r"R[12]", part.group(1).strip()):
        rest = part.group(1)
    else:
        rest = re.sub(r" - .*$", "", rest)
    rest = rest.strip().rstrip("?").strip()
    hands = re.search(r"\b([12]h)\b", rest)
    label = re.sub(r"\s*\b[12]h\b\s*", " ", rest).strip()
    if label in ("", "#1"):
        return None, hands and hands.group(1)
    return label, hands and hands.group(1)


# Skills' animations are in a{600 + SwordArtsParam swordArtsTypeNew}.tae (tested in game: Storm
# Blade, Sword Dance, Wild Strikes, and Ice Spear). Each part of a skill (its main attack, or a
# follow-up or chain step) is an animation from 40000 (chain steps 40010, 40020, ...), with "Lacking
# FP" versions 5 later (left out). Some weapon classes have their own, 100s apart: a weapon's
# wepmotionBothHandId's last digit times 100 (e.g. 40200 for greatswords, 12, tested in game: a
# Claymore's Sword Dance; 40300 for spears, 13), and twinblades' 42400 (a guess: Sword Dance's has the
# twinblade's rows; without one, a twinblade uses its wepmotionBothHandId's, 40300: tested in game,
# Double Slash, see useAshes.ts getPartTiming), or else 40000's (e.g. Ice Spear on a Short Spear,
# tested in game). Not wepmotionOneHandId's: light greatswords' is 3, as spears', but their
# wepmotionBothHandId is 10, and a Keen Milady one handed plays Spinning Slash's 40000 and 40010
# (er-logger 2026-11-27 20-57-36), not its 40300 and 40310. Heavy thrusting swords' are the same as
# light greatswords' (3 and 10), and greatbows' 3 and 14.
SKILL_ANIMATION_FILE_BASE = 600
SKILL_ANIMATIONS = (40000, 45000)
LACKING_FP_ANIMATION = 5
TWINBLADE_TYPE = 14
TWINBLADE_SKILL_RANGE = 2400
# AtkParam flat attack fields, by damage type
FLAT_ATTACK_FIELDS = ["atkPhys", "atkMag", "atkFire", "atkThun", "atkDark"]
# A charged skill's animation plays from the press, with a charging window (this SpEffect); releasing
# the skill during it switches to its uncharged version, the animation after it, like tapped R2s
# (check_animations.py's CHARGING_SPEFFECT; but see SKILL_CHARGING_LAG): e.g. Swift Slash's 40000
# (its window at 10-20 frames) and 40001
SKILL_CHARGING_SPEFFECT = 100285
# Leaping skills' hits are in the animation played on landing, after a jump the animations don't
# time: how long from the press until it starts (measured in game at 60 fps: Golden Slam's slam 128
# frames after the press on a Claymore, Gold Breaker's 135 on Marika's Hammer). The Staff of the
# Avatar's Erdtree Slam uses Golden Slam's jump (the same events), so it's assumed the same
LANDING_TIMES = {
    "Golden Slam": 128 / 60,
    # A lower jump: 108 frames on a Club
    "Ground Slam": 108 / 60,
    "Erdtree Slam": 128 / 60,
    "Gold Breaker": 135 / 60,
}
# How long from the press until a skill's shooting animation starts, where readying it comes first
# each time (measured in game at 60 fps): the Repeating Crossbow's Repeating Fire's first bolt hits
# 104 frames after L2 (its fire animation's at 24). Bows' skills are timed from the shot's press
# instead, since holding L2 keeps them ready (tested: Mighty Shot hits 92 frames after it)
READY_TIMES = {"Repeating Fire": 80 / 60}
# Cancels measured in game where the animations' disagree (by skill and part, from the animation's
# start): Repeating Fire can be used again 261 frames after the last (its first bolts at 361 and 622),
# 181 into its fire animation after its 80 readying, not the 198 its TAE's L2 cancel says
# The One-Eyed Shield's Flame Spit can be used again at its spit's L2 flags (164 frames in, after
# 112 of raising the shield: the next hit 278 frames after the last), not 4 frames earlier as its
# early jump table window (131175 and 131176) would have it; Sword Dance's on a Claymore did start
# that early (tested in game), so which do isn't known
# Skills of this SwordArtsParam artsSpeedType can be used again at their animation's quick L2 cancel
# (flag 103), the rest only at the normal one (104), measured in game at 60 fps, each skill used again
# as soon as possible: Barbaric Roar (type 1) hit every 72 and 74 frames (103's early window at 72,
# 104's at 84), Gravitas (type 2) 159 frames apart (104's early window at 157, 103's at 139). Sword
# Dance (type 1; its 103 and 104 open together) went on 4 frames early, at its early window. Spot
# checked: Braggart's Roar (type 2) 163 and 162 (104 at 162, 103 at 146), the Zamor Curved Sword's
# Zamor Ice Storm (type 2) 177 and 176 (174 vs 156), and Spinning Weapon (type 1) on a Halberd 160
# and 160 (103 at 158, 104 at 166)
QUICK_SKILL_SPEED_TYPE = 1
CANCEL_FITS = {
    ("Repeating Fire", ""): {"L2": 181 / 60},
    ("Flame Spit", ""): {"L2": (112 + 164) / 60},
    # Black Flame Tornado tapped, on a Twinblade: used again 212 frames after its press (its first
    # swings 69 and 281 frames after an L2)
    ("Black Flame Tornado", "Tap"): {"L2": 210 / 60},
    # Deadly Poison Spray's clouds don't stack (tested in game): it can be used again at its L2 cancel
    # (146 frames after L2), but per second it's used again once its cloud's last tick lands, 447
    # (HIT_TIME_FITS), "noStack": until then from its animation's start, its first tick's 41 frames in
    # plus the 407 to the last (er-logger, 2026-11-29 14-17-55)
    ("Deadly Poison Spray", ""): {"noStack": 448 / 60},
    # Euporia Vortex Luster Tier 2's early roll: its animation allows a roll from 160 frames (as the
    # plain skill's does after its last hit), but in game, rolling as soon as possible after the
    # press (865), the hit for 375 landed at 1036 and the roll visibly started at 1045, the next hits
    # (about 1042) not landing. Its hits come 5 frames later than calculated, so on the calculator's
    # scale the roll comes between its hits at 166 and 172: fitted to 169 from the press (167 into its
    # animation, after the press's 2-frame delay)
    ("Euporia Vortex", "Luster Tier 2"): {"earlyRolls": [167 / 60]},
    # Causality's Wrath's roll: about 145 frames after its cast's L2 in game, 5 later than its
    # animation's roll window (138 in) gives. Its hit at 607 puts the press at 414 and the roll, seen
    # starting about 561, at 147; with its press at 495 and its hit at 688, a rolling R1 right after
    # took its stamina at 700, which gives a roll at about 640 (the rolling R1 starts 36 frames into
    # the roll, and its window opens 24 frames later), 145. Assumed the same for every tier (one
    # animation's cancels)
    **{("Causality's Wrath", tier): {"roll": 143 / 60} for tier in ["Tier 1", "Tier 2", "Tier 3"]},
    # Spinning Chain's opening (625040050) has no roll window: its roll cancel (0) is its loop's
    # (625040051). Rolled out of in game (Flail +25, log 2026-11-25 18-46-03), L2 tapped, B pressed
    # 64 and 66 frames into the opening: it ends at 67 into its last pass (625040052, a hit and 6
    # stamina) and that pass's end (625040053), and the rolls start 70 and 73 into the opening, each a
    # frame or two after B's release (so maybe a few frames sooner with B released sooner)
    ("Spinning Chain", ""): {"roll": 70 / 60},
    # The Steel-Wire Torch's Firebreather's roll window (118-140, then 180) lets it roll out just after
    # its flame's second hit, 140 frames in (HIT_TIME_FITS): rolled out 142 frames in, the hit at 140
    # (er-logger, 2026-11-29 14-19-35, +25; rolled out at 123, it hit once)
    ("Firebreather", ""): {"roll": 140 / 60},
    # Spinning Strikes' roll cancel is likewise its loop's (611040051, 0). Its opening's (611040050)
    # roll window opens 80 frames in, but rolled out of in game (Quality Glaive +25, log 2026-11-27
    # 21-20-52, L2 tapped, B mashed through the opening, twice) it goes on to its end (611040053) 82
    # frames in instead, both its spins landing, and the roll starts at that end's roll cancel (42),
    # 127 and 129 frames after L2
    ("Spinning Strikes", ""): {"roll": (128 - 2) / 60},
    # Unending Dance's opening (909040050) has no roll window either: assumed its loop's first, at
    # the loop's start (909040051, 0 to 6 frames in), 45 frames after L2 (LOOP_FITS; not tested).
    # Rolled out of in game (er-logger, log 2026-11-28 21-20-23): 5 and 30 frames into its ends
    # (909040053 and 909040054, roll windows from 0), and at the end of a pass with B pressed 233
    # frames in, the loop's last roll window (250 to 252)
    ("Unending Dance", ""): {"roll": (45 - 2) / 60},
    # Storm Assault (622040300) has two roll windows (ChrActionFlag 26), from 70 and 84 (30 fps; the
    # second with an early window from 82), but only the second works in game: B mashed through it
    # (Quality Banished Knight's Halberd +25, log 2026-11-27 22-05-25), released 135 and 148 frames
    # into the animation without a roll, then at 160, rolling at 162; another cast's roll, released
    # at 162, came at 164. Why the first window doesn't count isn't known: the two have the same
    # params
    ("Storm Assault", ""): {"roll": 162 / 60},
    # Divine Beast Frost Stomp charged, L2 still held, is used again 125 frames into its animation,
    # where its L2 cancel says 150 (er-logger, 2026-11-26 17-24-12, a Keen Clayman's Harpoon +25: the
    # recast's charge animation, 883040000, 127 frames after the press)
    ("Divine Beast Frost Stomp", "Charged"): {"L2": 125 / 60},
    # Sacred Blade mashed (er-logger, Sacred Uchigatana +25, logs 2026-11-27 19-57-05 and 20-01-02):
    # each buffered recast's animation starts 145-147 frames after the last one's, where its L2
    # cancel (146.7 into its animation, plus the press's 2-frame delay) says 149: fitted to 147
    ("Sacred Blade", ""): {"L2": 145 / 60},
    # The Sword of Darkness's Darkness and the Sword of Light's Light (a903 and a902 40000, the same
    # cancels) mashed (er-logger, 2026-11-28 19-55-04 and 19-55-51, +10 each): the recast's
    # animation starts 260 frames after the last one's on both (L2 pressed every 11-12 frames from
    # about 100 in; presses 245-247 in didn't take, ones at 257-258 did; Darkness's other recast 261,
    # pressed at 260), where their L2 cancel (147 at 30 fps with its early window, 269.4 into the
    # animation at 60) says 271. B mashed, Light's roll started 199 frames in (a press 182 in didn't
    # take, 197 did), Darkness's 206 (a press 190 in, held 4 frames, didn't; 202 did), where their
    # roll cancel (116 at 30 fps, 207.4 at 60) says 209. Why both open 8-10 frames early isn't known:
    # no window or speed change in their TAE does it, and their attack windows (stamina at 37 and 93,
    # Darkness's at 93) are on time
    **{(skill, ""): {"L2": 258 / 60, "roll": 197 / 60} for skill in ["Darkness", "Light"]},
    # Night-and-Flame Stance's R1 (a819 40060), out of the stance (er-logger, 2026-11-28 19-59-10):
    # an R1 buffered (pressed 155 frames in) started 160 frames in, and a roll pressed 157 in started
    # at 158, where its R1/R2 cancel (81 at 30 fps) and roll cancel (80, early windows included) say
    # 164 and 162. Its R2's (40070) roll, buffered, came at 156 as its cancel says
    ("Night-and-Flame Stance", "R1"): {"rightHandAttack": 158 / 60, "roll": 156 / 60},
    # The Watchdog's Staff's Sorcery of the Crozier and the Cleanrot Spear's Sacred Phalanx can't be
    # used again at their L2 cancels (106 and 140 frames into their animations): L2 mashed through
    # them, the recast comes only after the animation ends, from a press then. Crozier (er-logger,
    # 2026-11-29 13-44-25, +10): presses 109, 121 and 128 frames in didn't take, it went idle at 129
    # and the presses 6 and 11 frames later started it at once; Phalanx (2026-11-29 13-45-50, +10): a
    # press 164 frames in didn't take, it went idle at 196 and one then started it a frame later. Why
    # isn't known (their L2 and quick L2 flags open together, as Troll's Roar's do, whose recast
    # comes at its cancel): data/in-game-tests.md. Fitted to the animation's end, plus a frame
    ("Sorcery of the Crozier", ""): {"L2": 129 / 60},
    ("Sacred Phalanx", ""): {"L2": 196 / 60},
    # Eruption, the same (L2 cancel 176): on the Fire Black Steel Greathammer +25 (er-logger,
    # 2026-11-30 18-33-24), L2 mashed every 11 frames from the press, presses 176-226 frames in didn't
    # take, it went idle at 230 and the press held then started it 237 frames after the last; on a
    # Flame Art Bloodfiend's Arm (2026-11-26 17-56-45) a mashed recast started straight from it, 232 in.
    # Fitted (data/fits.md)
    ("Eruption", ""): {"L2": 230 / 60},
}
# Held skills timed as loops, measured in game at 60 fps (by skill and part): when each pass's hits
# land in it ("hits"), how long each pass takes ("loop"), and how long until the first ("opening"),
# like Wild Strikes' loop. The Visage Shield's Tongues of Fire breathes
# fire while L2 is held (its start, 40000, then its loop, 40003): hits at 405, 466, 527, 587, and
# 648 from an L2 at 318 (its release's roll cancel 73 frames after letting go)
#
# A loop with hits before its first pass ("openingHits", when they land in its animation, and
# "loopFrom", how many of its hits they are) is two steps: the opening, done once, then the pass,
# repeated. Ghiza's Wheel's Spinning Wheel, at +10 with 99 in every stat on the training dummy, 194 a
# hit, L2 at 1056: its downswing at 1089, then spins at 1149-1181, its first loop (40051) at
# 1188-1244, then a pass of its loop (40052) every 60 frames from 1249 (8 hits, at 0, 7, 15, 23, 31,
# 39, 47, and 55 frames: 2 of its 10 windows don't land), 39 hits by 1429 (18797 with one blood loss).
# Its opening's first two spins (77 and 85 frames into it) don't land either.
LOOP_FITS = {
    ("Tongues of Fire", ""): {"hits": [0], "loop": 60.75 / 60, "opening": 87 / 60},
    ("Spinning Wheel", ""): {
        # (from the press, less its 2-frame delay)
        "openingHits": [
            (frame - 2) / 60
            for frame in [33, 93, 101, 109, 117, 125, 132, 139, 148, 156, 164, 172, 180, 188]
        ],
        "loopFrom": 14,
        "hits": [frame / 60 for frame in [0, 7, 15, 23, 31, 39, 47, 55]],
        "loop": 60 / 60,
        "opening": 193 / 60,
        # 2 stamina a window (er-logger, 2026-11-29 13-36-46, +10, four casts: 7 windows in 40050
        # from 74 frames in, its spins', then 8 a pass of 40051, from 0; their behaviors' 2 at the
        # wheel's 1.025 rate), so 30 for the opening (with its first pass) and 16 a pass
        "openingStamina": [2] * 15,
        "stamina": [2] * 8,
    },
    # Flails' Spinning Chain, Flail +25 on the training dummy (log 2026-11-25 00-53-07): L2 at 620
    # starts 625040050 at once, which hits at 667; then its loop (625040051) from 687, a pass every
    # 24 frames, each a hit a frame in and 6 stamina ("stamina"). The opening costs 6 too, a frame
    # before its hit (log 2026-11-25 18-31-44, three casts; that first log's opening was its first
    # action, before the game counted the player as in combat) ("openingStamina")
    ("Spinning Chain", ""): {
        "openingHits": [(47 - 2) / 60],
        "loopFrom": 1,
        "hits": [1 / 60],
        "loop": 24 / 60,
        "opening": 67 / 60,
        "openingStamina": [6],
        "stamina": [6],
    },
    # Spinning Strikes, Quality Glaive +25 on the training dummy (log 2026-11-27 21-12-36, three
    # casts): its opening (611040050) spins twice, hitting 50-51 and 84-86 frames after L2 (the second
    # once its loop has started: the opening's second window, at 70, doesn't land, and its loop's
    # first does, only in its first pass), 6 stamina at 48 and 72 (the first cast's only the second,
    # before the game counted the player as in combat). Its loop (611040051) starts 82-83 frames
    # after L2, a pass every 76 frames, its spins hitting 33-35 and 71-72 frames in, each 6 stamina
    # (and 2 FP) 6 frames before. Its third window, at 0, never lands after the first pass (it
    # continues the swing of the one at 66). Every hit the same, 925 with 5.6 stance
    ("Spinning Strikes", ""): {
        "openingHits": [(50 - 2) / 60, (85 - 2) / 60],
        "loopFrom": 2,
        "hits": [34 / 60, 71.5 / 60],
        "loop": 76 / 60,
        "opening": 82 / 60,
        "openingStamina": [6, 6],
        "stamina": [6, 6],
    },
    # Nanaya's Torch's Feeble Lord's Frenzied Flame, held (log 2026-11-25 21-27-54, +10 on the
    # training dummy, 69 a hit): its start (934040000) hits 50-53 frames in, then its stream
    # (934040003) from 72 frames in (73 after the press), a pass every 77 frames while held, two hits
    # in each (2 and 15-16 frames in: 5 passes' worth logged, at 2, 16, 79, 92, 156, 171), and 10
    # stamina (and 3 FP) every ~19.5 frames: the start's at 50, the stream's when it starts and then
    # 4 a pass. Only its windows of judges 6000 and 6006 land (0 and 14 frames into a pass, the
    # start's 6000 at 50); 6002-6005 (the start's at 58 and 66, the pass's at 28-70) never hit the
    # dummy, which isn't known why. Tapped again instead (L2 at once after the start's hit), it goes
    # into the stream for one hit, then its end (934040004), and the next start begins 113 frames
    # after the last: two hits per 113 frames, slower than holding it
    ("Feeble Lord's Frenzied Flame", ""): {
        "openingHits": [(54 - 2) / 60],
        "loopFrom": 1,
        "hits": [frame / 60 for frame in [2, 15.5]],
        "loop": 77 / 60,
        "opening": 73 / 60,
        "openingStamina": [10, 10],
        "stamina": [10, 10, 10, 10],
    },
    # The Dancing Blade of Ranah's Unending Dance, held (er-logger, a +10, log 2026-11-28 21-20-23,
    # five casts, one of three passes): its opening slash (909040050) hits 34-35 frames after L2 for
    # 8 stamina, then its loop (909040051) starts 44-45 after L2, a pass every 252 frames (its
    # length), its 12 slashes landing 35, 42, 90, 99, 112, 121, 153, 163, 211 (two at once), 241 and
    # 247 frames in, 0-4 after their windows open, each window's stamina when it opens. Let go, the
    # pass goes on to its end at 68 (909040053) or 128 frames in (909040054), or at its own end. Was
    # one step of all 13 hits every 231 frames (its windows' average gap, 12 times)
    ("Unending Dance", ""): {
        "openingHits": [(35 - 2) / 60],
        "loopFrom": 1,
        "hits": [frame / 60 for frame in [35, 42, 90, 99, 112, 121, 153, 163, 211, 211, 241, 247]],
        "loop": 252 / 60,
        "opening": 45 / 60,
        "openingStamina": [8],
        "stamina": [6, 6, 4, 4, 4, 4, 6, 6, 3, 3, 6, 6],
    },
}
# Hits of a loop with an opening (LOOP_FITS openingHits), in order, by the stance motion value of the
# skill's hit to use (its hits differ only in stance): Spinning Wheel's downswing (302309903, 10), its
# opening's spins as its windows from 90.7 frames in have them (901, 30, twice, then 900, 10, 3 times),
# then its first loop's (40051's windows: 902, 15, then 900 3 times, twice over), then a pass of its
# loop, the same (er-logger, 2026-11-29 13-36-46, +10, four casts: 0.6, 1.8, 1.8, 0.6, 0.6, 0.6, then
# 0.9, 0.6, 0.6, 0.6, 0.9, 0.6, 0.6, 0.6 each pass; 0.6, 1.8, then four 0.6s and 0.9, 0.9 first before)
LOOP_HIT_ORDERS = {
    ("Spinning Wheel", "Ghiza's Wheel"): [10, 30, 30, *[10] * 3, *([15] + [10] * 3) * 4],
    # Spinning Chain's one hit, in its opening and in each pass
    **{("Spinning Chain", weapon): [85, 85] for weapon in ["Flail", "Nightrider Flail", "Chainlink Flail"]},
    # Feeble Lord's Frenzied Flame's one hit: its start's, then each pass's two
    ("Feeble Lord's Frenzied Flame", "Nanaya's Torch"): [0, 0, 0],
    # Spinning Strikes' one hit (every weapon's, None), twice in its opening and twice in each pass
    ("Spinning Strikes", None): [112] * 4,
}
# Skills that are a stance (or a step) without hits of their own, whose attacks are R1s or R2s from it:
# the stance's animation, and the follow-ups that start a chain (or are on their own), which start once
# the stance's cancel for their button (R1 for "R1 ..." follow-ups, else R2; or else any right hand
# attack's) opens, after the press's delay (STEP_START_DELAY) and their own start (a tapped R2's,
# or STEP_START_DELAY). Tested in game at 60 fps: Dynast's Finesse (Bloody Helice) chained as fast as
# possible, its thrust hit at 1674, the follow-up R2's at 1726 and 1751 (at the thrust's R2 cancel,
# 40), then the next thrust at 1890, after L2 at the follow-up's L2 cancel (118) and the backstep's
# right hand attack cancel (52). Dynastic Sickleplay's step is one of 40080-40088 by direction: its R2
# opens at 42 in 40080-40083 and 46 in 40085-40088; chained as fast as possible with a neutral
# backstep, its #1 hit every 291 frames (290 with 42, 294 with 46), and its #2's hits about 3 frames
# sooner after #1's than its windows (#1's sickle landing late in its window?). Muleta's and
# Moon-and-Fire Stance's stance starts in 40050 (Muleta's R2 chain tested: R2 #1 hit 75 frames after
# the R2 press, R2 #2 87 after it, and the next R2 #1 219 after the last, each within a frame; and
# Moon-and-Fire Stance's R1 chain: R1 #2's first hit 59 frames after R1 #1's (58 calculated), R1 #3's
# 146 (146), and the next R1 #1's 275 (278, a few frames sooner, like other skills used again). From
# the stance's hold (40051, only a right hand attack cancel), R1 #1 starts a frame after the press and
# its hits land 37-39 and 60-62 frames after it (er-logger, 2026-11-22; windows 36/38 and 58/60), so
# the hold is no slower than the stance's start. Its R1 #2 and #3 hits land within 1-3 frames of their
# windows too; each step's blade hits up to 3 frames into its window, after its moon).
# Chains in STANCE_ONCE don't go back through the stance: their last step goes on to their first with
# its button (tested in game: Muleta's R2 #2 chains back to R2 #1, and Wing Stance's R1 into another
# R1 or R2), so the stance is an "opening"
# instead, from the press until its button's (in the app, before the chain's first step only)
STANCE_OPENINGS = {
    "Dynast's Finesse": (40000, ["R2 #1"]),
    "Dynastic Sickleplay": (40080, ["#1"]),
    "Muleta": (40050, ["R1", "R2 #1", "Charged R2 #1"]),
    "Moon-and-Fire Stance": (40050, ["R1 #1", "R2"]),
    "Wing Stance": (40050, ["R1", "R2"]),
}
STANCE_ONCE = {("Muleta", "R2 #1"), ("Muleta", "Charged R2 #1"), ("Wing Stance", "R1")}
# Skills whose L2 is a step of its own without hits, its attack an R2 from it: the step's animation.
# Each is a chain (like MAIN_CHAINS): "#1" the step (no hits, timed by the animation's cancels, the
# range's own if it has one), "#2" its main attack. Tested in game (er-logger 2026-11-27 21-37-25,
# Stamp (Sweep) on a Heavy Giant-Crusher, whose stamp is 40200): the stamp takes R2 from 36 frames
# in (an R2 pressed 33 frames in came out 35 in), and rolls alone came out 57-58 frames in, before
# its roll window (64)
STANCE_STEPS = {"Stamp (Sweep)": 40000, "Stamp (Upward Cut)": 40000}
# Skills whose buff changes some of the weapon's own attacks while it lasts (useAshes.ts
# weaponAttackSkills), so it has to be applied again: the SpEffect that lasts as long as it does.
# Each version gets its "upkeep": how long casting it takes (from the press until any attack can
# follow) and how long it lasts, in seconds. Flare, O Serpent: 20000851 renews its 90 fire
# (20000852) for 30 seconds
BUFF_UPKEEP = {"Flare, O Serpent": 20000851}
# The extra hits a buff adds to the weapon's own attacks (useAshes.ts weaponAttackSkills), from the
# weapon's animations: their windows' judge IDs, each the weapon it's from (the right hand's, or the
# left hand's when powerstancing) and the skill's version whose hit it is. Flare, O Serpent's
# explosions (AtkParam 701320360, or 701320361 charged, through Bullet 200002800-200002803) are in
# the flails' animations (a34): R2s', running R2s', rolling R1s', jumping R2s' landings, and
# powerstance L1s'. Each weapon's is spent on its first one (the buff can't be cast again
# mid-chain), so each attack only counts each weapon's first and ends after it: e.g. the
# powerstance L1 chain's #1 (the right flail's) and #2 (the left's). A jumping attack's are in the
# version of its animation that the game plays (JUMP_PLAYED_OFFSET), timed like the attack's own
# hits: e.g. the powerstance jumping L1's explosions at 0.633 s in 034570, after its swings' 0.533
WEAPON_ATTACK_EXTRA_HITS = {
    "Flare, O Serpent": {
        "judges": {
            7360: ("right", "R2 / Running R2"),
            7361: ("right", "Charged R2"),
            7362: ("right", "R2 / Running R2"),
            7363: ("right", "Charged R2"),
            7364: ("left", "R2 / Running R2"),
            7365: ("left", "Charged R2"),
        },
        "attacks": [
            "R2",
            "Charged R2",
            "Running R2",
            "Rolling R1",
            "Jumping R2",
            "Powerstance L1",
            "Powerstance Running L1",
            "Powerstance Rolling L1",
            "Powerstance Backstep L1",
            "Powerstance Jumping L1",
        ],
    }
}
# The version of a jumping attack's animation the game plays, after the one its moveset row names
# (WEAPON_ATTACK_EXTRA_HITS): seen in game with er-logger, the Serpent Flail's powerstance jumping L1
# 034530 plays 034570 (with the same swing windows) and then lands in 034571, with Flare, O
# Serpent's buff or without it. With the buff, its explosions hit 4 frames after its swings, 6 in
# 034570's windows (the landing 034581's that were used before put them 9 after)
JUMP_PLAYED_OFFSET = 40
# The delay from a press until its animation starts (useMovesets.ts stepStartDelay)
STEP_START_DELAY = 2 / 60
# A skill's uncharged version (L2 released during its charged animation's charging window,
# SKILL_CHARGING_SPEFFECT) starts the frame after the window opens, after the press's delay: a
# frame sooner than a tapped R2 (CHARGING_LAG). Logged in game, tapped, frames from the charged
# animation's start to the release's (the window's, of real time): Carian Grandeur's Level 1 55 ×3
# (54.7), Carian Sovereignty's 70 ×3, 71 ×3 and 72 (70), Carian Greatsword's 62 ×3 (60.9; Magic
# Dagger +25, logs 2026-11-26 16-43-34, 16-47-01, 16-57-16 and 2026-11-28 13-55-19), Palm Blast's 19 (18,
# log 2026-11-27 18-56-16), Swift Slash's 20 and 21 (20, 22-28-06), Divine Beast Frost Stomp's 43
# (42, 2026-11-26 17-24-12) and Flame Spear's 41 ×2 (40, 18-07-21): 0.8 frames after the window
# on average. Their hits land 2.8 frames after the window and the hit's own on average, which this
# gives (with the press's 2 frames: the charged animations started 0-4 frames after the press, 1.6
# on average). But an R2 pressed in a stance lags like a tapped R2: Muleta's R2 #1 (972040071,
# after its charged 972040070's window at 46) hit 75 frames after the press, 5 after that window
# and its hit's 24
SKILL_CHARGING_LAG = STEP_START_DELAY + 1 / 60
# Skills not timed until they're measured
UNTIMED_SKILLS = set()
# Skills whose hits come from no window of theirs, so they can't be matched to an animation: timed
# by their range's first animation instead, their hits' times measured (HIT_TIME_FITS). Carian
# Retaliation's swords are fired by the parry (BehaviorParam_PC 2140, FIXED_FLAT_ROWS)
UNWINDOWED_SKILLS = {"Carian Retaliation"}
# The weapon's buffed R2s' animations (get_moveset_part_timing): one and two handed, from here
BUFFED_R2_ANIMATIONS = (30600, 32600)
BUFFED_R2_ANIMATION_COUNT = 100
BUFFED_R2_BLOCK = 20
# Skills timed by their throws' critical hit events, whose throw animation starts when the grab lands
# (ANIMATION_SEQUENCES)
THROW_SKILLS = {"Lifesteal Fist", "Golden Crux"}
# Skills whose main attack is several animations in a row, each from when it starts after the
# first's start (measured in game): Prelate's Charge pressed once does its start (40000) and then its
# finish (40004), without its charging loop (40003, while held). The finish starts when the start
# ends (its length, 104 frames), whether L2 was released before then or not: er-logger on a Flame
# Art Great Mace +25, held 7 and 86 frames (2026-11-27 19-34-36, 2026-11-28 13-49-05), the start
# 1-2 frames after the press, the finish 105-107 and its final attack 143 (36 in, its window's
# start). Held past the start's end, the loop runs and the finish starts 1 frame after the release
# (held 137, 139, 208, 269, 303 and 325 frames)
ANIMATION_SEQUENCES = {
    "Prelate's Charge": [(40000, 0), (40004, 104 / 60)],
    # Lifesteal Fist: the grab (40000), then once it lands the confirmed grab (40090), 67 frames in
    # (er-logger, 2026-11-23, 6 grabs: 66 or 67, its first hit 68 to 70 frames after the press)
    "Lifesteal Fist": [(40000, 0), (40090, 67 / 60)],
    # The One-Eyed Shield's Flame Spit: raising the shield (40000), then spitting (40004) 112 frames
    # in (measured in game: tapped, its hit 122 frames after the press, the next 278 after it, the
    # spit's L2 cancel 164 frames in)
    "Flame Spit": [(40000, 0), (40004, 112 / 60)],
    # The Eclipse Shotel's Death Flare: its stance (40000), then L2 again for its flare (40010), 48
    # frames in at the earliest (er-logger, a +10, log 2026-11-28 21-21-31, L2 mashed, twice: 48, its
    # L2 cancel's 46.4 at real speed with the press's 2). The flare's L2 cancel goes back to the
    # stance (123 frames into the flare), not straight to another flare
    "Death Flare": [(40000, 0), (40010, 48 / 60)],
    # The Greatsword of Damnation's Golden Crux's #1: its spikes (40000), then its end (40004), whose
    # L2 cancel goes on to #2, 89 frames in, whether L2 was pressed or not (er-logger, a +10, log
    # 2026-11-28 20-51-31, three casts: 40004 89 frames into 40000 each time, #2's 40010 15-16 into
    # 40004 with L2 pressed early, 104-105 into 40000; rolled out 54 into 40004). 40000 itself is 164
    # frames long with no cancels; its TAE event 67 (100670) from 88 frames in may be what ends it.
    # Footage had measured 96 (#1's hit 87 frames after L2, #2's 184, the next #1's 368)
    ("Golden Crux", "#1"): [(40000, 0), (40004, 89 / 60)],
    # Its NPC grab: the thrust (40000), then once it lands the throw (40090), whose critical hit is
    # 1.733 s in, 84 frames in (er-logger, 2026-11-25, 3 grabs on Gideon Ofnir, by wall clock: 40090
    # 84 to 85 frames into 40000, 2-3 after the thrust's window opens; its hit 103 to 104 frames into
    # 40090, 189 and 190 after L2; L2 again 361 frames into 40090, 446 after the last L2's
    # animation started)
    ("Golden Crux", "NPC"): [(40000, 0), (40090, 84 / 60)],
    # Black Flame Tornado tapped: its start (40000), then its release (40001: a swing, then the
    # finisher 64 frames in) 78 frames in (measured in game on a Twinblade: its swings 68 and 84
    # frames after L2, the finisher 144; HIT_TIME_FITS has the second swing)
    ("Black Flame Tornado", "Tap"): [(40000, 0), (40001, 78 / 60)],
    # Wall of Sparks tapped (its uncharged explosion, 600000020): its
    # start (40000), then its release (40001) once the charging window opens, 36 frames in (measured
    # in game on a Firespark Perfume Bottle: used again every 137 frames, 40001's quick L2 cancel 98
    # frames in; the charged 40000's is 212)
    ("Wall of Sparks", "Uncharged"): [(40000, 0), (40001, 36 / 60)],
    # Carian Sovereignty's follow-up after an uncharged cast is 40020, not a repeat of the uncharged
    # 40001 (whose hit it shares, so matching by hits would pick 40001): er-logger, 2026-11-26, a
    # Magic Dagger +25, twice: 35 stamina at its frame 71-72, its hit (1890, 30 stance) at 72-73
    ("Carian Sovereignty", "Uncharged #2"): [(40020, 0)],
    # Torch Attack's second step is 40040 and 40041, whose hits are the same as the first's 40010
    # and 40011 (so matching by hits would pick those)
    ("Torch Attack", "Uncharged #2"): [(40041, 0)],
    ("Torch Attack", "Charged #2"): [(40040, 0)],
    # Charge Forth tapped: its charge (40000), then its early release (40001) 52 frames in, before
    # the charge's first window (er-logger, 2026-11-26, a Gargoyle's Halberd, twice: the stamina and
    # hit at 40001's frame 13-15 and 37-39, its windows' 14 and 38)
    ("Charge Forth", "Uncharged"): [(40000, 0), (40001, 52 / 60)],
    # Lightning Ram's recast is 40010, with the same hit as the first ram's 40000 (er-logger,
    # 2026-11-27 18-37-18, a Lightning Uchigatana +25: 18 stamina at its frame 10, its hit at 11,
    # recast 41-48 frames after the last press; the first ram's at 80 and 81, recast 109 after)
    ("Lightning Ram", "#2"): [(40010, 0)],
    # Sacred Ring of Light's recasts are 40010 and 40020, then 40010 again, and so on, each with the
    # first cast's (40000's) swing and ring (er-logger, 2026-11-27 20-06-29, the Sacred Scythe +25,
    # L2 mashed: 40010 starts 80 frames into 40000, 40020 51-52 into 40010, 40010 64 into 40020,
    # each one's L2 cancel; 10 stamina at each ring's window, 76, 48, and 60 frames in)
    ("Sacred Ring of Light", "#2"): [(40010, 0)],
    ("Sacred Ring of Light", "#3"): [(40020, 0)],
    # Blood Blade's recasts are likewise 40010 and 40020, back and forth, each with 40000's slash and
    # wave (er-logger, 2026-11-28 14-51-54, an Occult Uchigatana +25, L2 mashed: 40010 starts 76
    # frames into 40000, 40020 42 into 40010, 40010 46 into 40020, each one's L2 cancel; 10 stamina at
    # 34 and 38 frames in, the slash and wave 32 and 34-35 into 40010, 36-37 and 39 into 40020)
    ("Blood Blade", "#2"): [(40010, 0)],
    ("Blood Blade", "#3"): [(40020, 0)],
    # Thunderbolt's recast is 40010, again and again, with 40000's bolt (er-logger, 2026-11-28
    # 15-52-52, a Lightning Iron Greatsword +25, L2 mashed: 40010 starts 116 frames into 40000, then
    # 85-86 into 40010, each one's L2 cancel (114 and 84) plus the press's 2; 10 stamina at 74 and 42
    # frames in, its windows, the bolt at 75-77 and 44; rolled out 80 frames into 40010, its roll
    # cancel's 78 plus 2)
    ("Thunderbolt", "#2"): [(40010, 0)],
    # Reduvia Blood Blade's recasts are 40010 and 40020, back and forth, as Blood Blade's (er-logger,
    # 2026-11-28 17-23-46, a Reduvia +25, L2 pressed again after each cast: 40010 starts 60 frames
    # into 40000, 40020 42 into 40010, 40010 46 into 40020, each one's L2 cancel (58, 40 and 44) plus
    # the press's 2; 22 stamina at 52, 34 and 38 frames in, the slash and wave 51 and 53 into 40000,
    # 31-32 and 35 into 40010, 37 and 39 into 40020; rolled out 68 frames into 40010, its roll cancel's
    # 66 plus 2)
    ("Reduvia Blood Blade", "#2"): [(40010, 0)],
    ("Reduvia Blood Blade", "#3"): [(40020, 0)],
    # Cursed-Blood Slice's follow-up is 40010, whose slash is 40000's (so matching by hits picked
    # 40000): er-logger, 2026-11-28 21-30-22, Morgott's Cursed Sword +10, four times: 14 stamina at
    # its frame 49-50, its slash at 52, 83-85 frames into 40000; 40000 again 107-109 into 40010 (its
    # L2 cancel's 108), rolled out 84 in (its roll cancel's 84)
    ("Cursed-Blood Slice", "#2"): [(40010, 0)],
    # Promised Consort's #2 is 40010, with #1's (40000's) hits sooner: its windows at 54 and 80
    # frames in, its L2 cancel at 100 (er-logger, 2026-11-28 21-08-58, the Greatsword of Radahn
    # (Lord) +10, L2 pressed again after each step, by wall clock: 40010 143 frames into 40000, its
    # hits and 21 stamina each 53-55 and 79 frames in, 40020 104 frames into it)
    ("Promised Consort", "#2"): [(40010, 0)],
    # Weed Cutter's recasts are 40010 and 40020, back and forth, as Blood Blade's (er-logger,
    # 2026-11-28 21-42-09, the Rakshasa's Great Katana +10, L2 mashed: 40010 starts 113 frames into
    # 40000, 40020 99 into 40010, 40010 89 into 40020, each one's L2 cancel (112, 98 and 88 at their
    # speeds) plus the press's 2, about; 13 stamina at each slash's window, 58 and 87 frames into
    # 40000, 34 and 65 into 40010, 32 and 61 into 40020, the slashes 59 and 90, 35 and 69, 33 and 64;
    # rolled out 111 frames into 40010, its roll cancel's 110 plus 2)
    ("Weed Cutter", "#2"): [(40010, 0)],
    ("Weed Cutter", "#3"): [(40020, 0)],
    # Oracular Bubble's recasts are 40010 and 40020, back and forth, as Blood Blade's (er-logger,
    # 2026-11-29 13-16-14, the Envoy's Horn +10, L2 pressed again after each cast: 40010 starts 103
    # frames into 40000, 40020 88 into 40010, 40010 92 into 40020, each one's L2 cancel (100, 86 and
    # 90) plus the press's 2, about; 9 stamina at each bubble's window, 68-69, 54 and 56 frames in;
    # rolled out 94 frames into 40010, its roll cancel's 92 plus 2)
    ("Oracular Bubble", "#2"): [(40010, 0)],
    ("Oracular Bubble", "#3"): [(40020, 0)],
    # Scattershot Throw's recast is 40010, then 40000 again, back and forth (er-logger, 2026-11-29
    # 14-16-16, the Claws of Night +10, L2 pressed again after each throw: 40010 starts 67-68 frames
    # into 40000, 40000 76 into 40010, each one's L2 cancel (66 and 74) plus 2; 32 stamina and the
    # claws' hits at each one's window, 48-49 and 52-53 frames in; rolled out 68 frames into 40000
    # and 76 into 40010, their roll cancels plus 2)
    ("Scattershot Throw", "#2"): [(40010, 0)],
    # Surge of Faith's recast is 40010, again and again, with 40000's explosion (er-logger,
    # 2026-11-29 13-25-22, the Cranial Vessel Candlestand +10, L2 pressed again after each cast:
    # 40010 starts 223 frames into 40000 and 161-163 into 40010 by wall clock (159 by the logger's
    # count), their L2 cancels (223 and 160) plus about 2; 52 stamina at 98 and 53-54 frames in,
    # their windows; rolled out 257 frames into 40000 and 189 into 40010 by wall clock, their roll
    # cancels (257 and 188))
    ("Surge of Faith", "#2"): [(40010, 0)],
    # Mohgwyn's Sacred Spear's Bloodboon Ritual's and the Bloodfiend's Sacred Spear's Bloodfiends'
    # Bloodboon's #2 and #3 are 40010 and 40020, with their own windows and cancels, not 40000 again
    # (er-logger, 2026-11-29 13-55-12 and 13-53-13, +10, L2 pressed again after each step: Bloodboon
    # Ritual's 40010 starts 147 frames into 40000 and 40020 105-106 into 40010, their L2 cancels (146
    # and 104), 27 stamina at 97, 53-54 and 70 frames in; 40000 again 288-289 into 40020 (288); rolled
    # out 123 into 40020 (122). Bloodfiends' Bloodboon's 40010 164 frames into 40000 and 40020 104-107
    # into 40010 by wall clock (160 and 104), 15, 15 and 25 stamina at 72, 13 and 39-40 by wall clock
    # (windows 72, 14 and 42; 15 for #3 before); rolled out 116 into 40010 and 138 into 40020 (114, 136))
    ("Bloodboon Ritual", "#2"): [(40010, 0)],
    ("Bloodboon Ritual", "#3"): [(40020, 0)],
    ("Bloodfiends' Bloodboon", "#2"): [(40010, 0)],
    ("Bloodfiends' Bloodboon", "#3"): [(40020, 0)],
    # Miquella's Ring of Light's recasts are 40010 and 40020, then 40010 again, and so on, as Sacred
    # Ring of Light's (er-logger, 2026-11-29 14-03-45, the Halo Scythe +10, L2 pressed again after
    # each cast: 40010 starts 80 frames into 40000, 40020 54 into 40010, 40010 64 into 40020, each
    # one's L2 cancel (78, 52 and 62) plus 2; 20 stamina at each ring's window, 72, 44 and 56-57
    # frames in; rolled out 86 frames into 40010, its roll cancel's 84 plus 2)
    ("Miquella's Ring of Light", "#2"): [(40010, 0)],
    ("Miquella's Ring of Light", "#3"): [(40020, 0)],
    # The Magma Whip Candlestick's Sea of Magma, tapped: its start (40000), then its final lash
    # (40004) 60 frames in, without a press (er-logger, 2026-11-29 14-08-13, +10, 13 casts: 40004 60-61
    # frames into 40000, after SpEffect 100700's window, 0-57.6; with L2 mashed through 40000 it goes
    # on to its second lash at 98, and the final came 111-121 frames in, on the next press). Its final
    # lash hits 41-43 frames into 40004 for 20 stamina (15 here before, its start's second lash's),
    # its L2 cancel 106-108 frames in, and it was rolled out of 96-97 frames in (its roll window 96)
    "Sea of Magma": [(40000, 0), (40004, 60 / 60)],
}
# Projectile hits' times measured in game, where the animations only say when the projectile is
# created (by skill and part, or skill, part and unique weapon for one weapon's version only, each
# hit's from the animation's start, or None to use the animation's):
# Ordovis's Vortex's charged vortex hits the dummy 3 times (60 fps from the press: 148, 164, and 179,
# with 2 frames' delay before the animation; er-logger, a +10, log 2026-11-28 20-59-14, four casts:
# 145, 160 and 175-176 frames into the animation by wall clock, within 2 of these), and Waves of Darkness's 3 waves land 118, 167, and 250
# frames after the press on a Greataxe (expanding rings: when depends on the distance)
HIT_TIME_FITS = {
    ("Ordovis's Vortex", "Charged"): [None, None, 162 / 60, 177 / 60],
    ("Waves of Darkness", "#1"): [None, None, 116 / 60, 165 / 60, 248 / 60],
    # Its ground fire first burns the dummy 122 frames after the press (then every second)
    ("Prelate's Charge", ""): [None, None, None, None, 120 / 60, None],
    # Magma Guillotine #1's lava: Bullet 2862 (created 106 frames in) flies its 1 m at 7 m/s, then
    # spreads into 6 pools (2863), which live 5 s and can hit again every 1 s
    # (dmgHitRecordLifeTime): 5 hits, 115, 176, 236, 296 and 356 frames into the animation by wall
    # clock (er-logger, 2026-11-28 21-29-27, Magma Wyrm's Scalesword +10, three casts; the frame
    # count lagged), not two at once at 106
    ("Magma Guillotine", "#1"): [None, 115 / 60, 176 / 60, 236 / 60, 296 / 60, 356 / 60],
    # Zamor Ice Storm's storm: Bullet 3055 (created 90 frames in) grows to 3 m in 0.06 s and hits
    # once, then after its 0.1 s and 3056's 0.2 s, 3057 (3 m, 1.5 s, hitting again every 0.4 s)
    # hits 4 times, every 25 frames: 95, 112, 137, 162 and 187 frames into the animation by wall
    # clock (er-logger, 2026-11-28 21-32-02, Zamor Curved Sword +10, four casts, within a frame), not
    # two at once at 90
    ("Zamor Ice Storm", ""): [None, 95 / 60, 112 / 60, 137 / 60, 162 / 60, 187 / 60],
    # Ice Lightning Sword's bolt: Bullet 2730 (created 98 frames in) flies 0.1 s, then 2731 its 10 m
    # at 200 m/s, then the bolt (2732) strikes, 108 frames into the animation (er-logger, 2026-11-28
    # 21-34-23, Dragonscale Blade +10, two casts)
    ("Ice Lightning Sword", ""): [None, None, 108 / 60],
    # Waterfowl Dance #1's second and third flurries are its 1.9 s and 2.1 s windows (300900206 and
    # 207), not the 1.6 s one: each flurry's window is followed by one of 300900200 with the same 70
    # motion value, which doesn't hit the dummy again (er-logger, 2026-11-28 21-34-50, the Hand of
    # Malenia +10, five casts: 93, 115, 127 and 143 frames into the animation)
    ("Waterfowl Dance", "#1"): [None, 114 / 60, 126 / 60, None],
    # Phantom Slash's phantom slashes before its swing (measured in game: #1's 66 and 70 frames after
    # L2, its swing 110; #2's 59 frames after its start, its swing 90 as its animation says)
    ("Phantom Slash", "#1"): [66 / 60, None],
    ("Phantom Slash", "#2"): [57 / 60, None],
    # The Poison Flower Blooms Twice's bonus on a rotted target lands a frame after its kick (er-logger,
    # 2026-11-28 15-43-41, an Occult Iron Greatsword +25: 77 and 78 frames into the animation, the
    # kick late in its window 70 to 80)
    ("The Poison Flower Blooms Twice", "Poisoned or rotted target"): [None, None, 71 / 60],
    # Flame Skewer's R2 follow-up's flame is created in 5 windows, 36 to 44 frames into it, reaching
    # further each time; the dummy is hit by the third, 40-41 frames in (er-logger: a Flame Art
    # Greatsword +25, log 2026-11-26 18-00-31, and a Flame Art Godskin Stitcher +25, log 2026-11-28
    # 13-30-06, each twice). Further away it would be later
    ("Flame Skewer", "#2"): [40 / 60],
    # Establish Order's #1 explosion (bullet 2005) and Golden Crux's #2 spikes (200002540) don't
    # travel, but grow from 0.1 m to 4 and 4.5 m in 0.06 s (spreadTime), reaching the dummy a few
    # frames after they're created: 85 frames into #1's animation (its window 80; er-logger, a
    # Golden Order Greatsword +10, log 2026-11-28 20-50-57, three casts) and 74-75 into #2's (its
    # window 70; a Greatsword of Damnation +10, log 2026-11-28 20-51-31, two casts)
    ("Establish Order", "#1"): [85 / 60],
    ("Golden Crux", "#2"): [74 / 60],
    # White Light Charge's #2 explosion (Bullet 200002190) likewise doesn't travel, but grows from
    # 0.1 to 1.5 m in 0.06 s: it hits the dummy 33 frames into #2's animation, 5 after its window
    # (er-logger, an Ancient Meteoric Ore Greatsword +10, log 2026-11-28 21-04-42, two casts)
    ("White Light Charge", "#2"): [33 / 60],
    # Radahn's Rain's 16 hits land from 168 to 249 frames after the press (its first and last
    # measured, the rest assumed evenly between them)
    ("Radahn's Rain", ""): [(166 + i * 81 / 15) / 60 for i in range(16)],
    # Rain of Arrows' 12 land from 133 to 176 frames after the press on a Longbow (likewise; assumed
    # the same on other bows)
    ("Rain of Arrows", ""): [(131 + i * 43 / 11) / 60 for i in range(12)],
    # Black Flame Tornado's second tapped swing, 84 frames after L2 (ANIMATION_SEQUENCES)
    ("Black Flame Tornado", "Tap"): [None, 82 / 60, None],
    # St. Trina's Torch's Fires of Slumber's fire hits the dummy 3 times, 61, 86, and 142 frames after
    # L2, and its ground fire first ticks 86 frames after L2 (TICK_ROWS)
    ("Fires of Slumber", ""): [59 / 60, 84 / 60, 140 / 60, 84 / 60],
    # Deadly Poison Spray's cloud's first tick, 40 frames after L2 (TICK_ROWS); 41 frames into the
    # animation, the next 60 (er-logger, 2026-11-29 14-17-55, +10, on the NG+1 dummy; 38 before)
    ("Deadly Poison Spray", ""): [41 / 60],
    # Poison Moth Flight's poisoned bonus lands 2 frames after its hit, 76 frames after its animation
    # starts (measured in game on a Quality Smithscript Dagger +25, log 2026-11-27 19-08-03)
    ("Poison Moth Flight", "Poisoned target"): [None, 76 / 60],
    # Wall of Sparks's explosion lands 137 frames after L2 tapped (ANIMATION_SEQUENCES), 174 charged
    # Swift Slash's vacuum hits the dummy 60 frames after L2 tapped, 84 charged, about 24 frames after
    # its slash (36 and 61: 3-4 frames after its window opens, here 32 and 58). Measured in game on a
    # Keen Backhand Blade +25 at the usual test distance (60-61 and 83-84 on a Keen Reverse-Bladed
    # Sword +25, log 2026-11-27 22-28-06); the vacuum flies, so further away it's later
    # (the uncharged one's from its release: 38 frames into it twice on the Reverse-Bladed Sword,
    # the release 22 and 23 after L2)
    ("Swift Slash", "Uncharged"): [None, 38 / 60],
    ("Swift Slash", "Charged"): [None, 82 / 60],
    ("Wall of Sparks", "Uncharged"): [135 / 60],
    ("Wall of Sparks", "Charged"): [172 / 60],
    # Rolling Sparks's explosion lands 103 frames after L2 (measured in game on a Firespark Perfume
    # Bottle on the training dummy), though its first spark spawns it on hitting about 34 frames in;
    # why so late isn't known (maybe the sparks' 0.5s hit record holding off the spawned bullets').
    # Used again every 110 (its quick L2 cancel), later casts' land 96 after their press (287, 390,
    # 500 from the first press), so the first cast's counts
    ("Rolling Sparks", ""): [None, None, None, None, None, None, 101 / 60],
    # Causality's Wrath's burst comes at the end of a chain of bullets fired from its window (74
    # frames in): one falling to the ground (5200, up to 0.25s), one short-lived (5201, 0.08s), then
    # Tier 1's 5250 (0.06s), 5251 (100 m/s until it lands), 5270 (0.4s) and 5290 (1.25s). Measured
    # in game at Tier 1: its cast's L2 (after the setup L2, the skill's first use) at 495, the hit
    # 688, 193 after it (191 into the cast). Tier 2's (5100 on): L2 2391, hit 2591, 200 after it; its
    # chain has 5151 (0.06s at 300 m/s) where Tier 1's 5251 lands, and 5190 lasts 1.3s, about 7
    # frames later in all. Tier 3's (5000 on): L2 1556, hit 1755, 199 after it, though its last
    # bullets are shorter (5070 0.2s, 5090 1.35s): its 5050 lasts 0.125s and its 5051 falls at
    # 20 m/s, not 100, which more than makes up for them (the bullets alone predicted 196 and 187)
    ("Causality's Wrath", "Tier 1"): [191 / 60],
    ("Causality's Wrath", "Tier 2"): [198 / 60],
    ("Causality's Wrath", "Tier 3"): [197 / 60],
    # Cursed-Blood Slice #1's explosion lands 107 frames after L2 on the training dummy, 37 after the
    # slash (measured in game on 2026-11-22 with er-logger), though it's created with the slash
    ("Cursed-Blood Slice", "#1"): [None, 105 / 60],
    # The Death's Poker's Ghostflame Ignition and Ghostflame Call: the flare explodes 157 frames after
    # L2 on the training dummy (Ignition's 155 on a second cast), after its 4 ticks (58, 83, 107, 132),
    # though it's created with the flare. The R1's ground fire first burns 89 frames after the R1's
    # animation starts (then about every 31 frames, 10 times), its explosion 58 in (measured in game
    # on 2026-11-22 with er-logger, Ghostflame Call on a Magic Claymore)
    ("Ghostflame Ignition", ""): [None, None, 155 / 60],
    ("Ghostflame Ignition", "R1"): [None, None, 89 / 60],
    ("Ghostflame Call", ""): [None, None, 155 / 60],
    ("Ghostflame Call", "R1"): [None, None, 89 / 60],
    # Golden Land #1's explosion lands 145 frames after L2 on the training dummy, and its wave hits
    # 290, 308 and 334 (measured in game on 2026-11-22 with er-logger on a Sacred Large Club; a
    # second cast's wave hit 3 times too). Both are created with the bullet thrown 80 frames in
    # (2790), but it lands in about 2 frames and waits 1s (2791) before the explosion (2792, 0.2s),
    # then the wave's chain: 2793 (0.1s), 2794, which makes 6 of 2795 (0.1s), one every 0.15s, each
    # waiting 1.8s (2796) before its wave (2797, 40 m/s). So the waves are made about 286, 295, ...,
    # 331 frames after L2, and only some hit: the 3 seen fit the 1st, 3rd and 6th. The 4th (seen on a
    # Greatsword, not timed) is assumed to be the 5th, 326.
    ("Golden Land", "#1"): [None, None, 143 / 60, 288 / 60, 306 / 60, 324 / 60, 332 / 60],
    # I Command Thee, Kneel! #1's first shockwave lands 75 frames after L2 on the training dummy, 5
    # after its window opens (67.8 into the animation), its second 129, 2 after its window (measured
    # in game on 2026-11-23 with er-logger, from a few steps away; it travels, so it's later further)
    ("I Command Thee, Kneel!", "#1"): [73 / 60, None],
    # Spectral Lance's lance hits the dummy 75 to 84 frames into the animation, 5 to 14 after it's
    # thrown (70), as it flies (measured with er-logger on an Occult Pike +25 on the training dummy,
    # 2026-11-27 20-50-35, five hits: 77, 82, 77, 75, 77; the distance varied)
    ("Spectral Lance", ""): [77 / 60],
    # Spinning Chain's R2 follow-up's swings land 38 and 86 frames into its animation, 4 and 2 after
    # their windows open (34 and 84): Flail +25 on the training dummy, 7 tries over three logs
    # (2026-11-25 18-31-44, 18-43-27 and 18-46-03), each at 37-38 and 86-87
    ("Spinning Chain", "R2"): [38 / 60, 86 / 60],
    # Waves of Darkness's R2 follow-up's swing (a717 40010, a weapon capsule, AtkParam 300000813) lands
    # 52-54 frames into its animation, 8-10 after its window opens (44; open to 62): Magic
    # Giant-Crusher +25 on the training dummy, three tries (er-logger, 2026-11-28 16-56-52: 54, 52, 52)
    ("Waves of Darkness", "#2"): [52 / 60],
    # Spinning Strikes' R2 follow-up's swings land 27 and 88 frames into its animation (611040070), 9
    # and 4 after their windows open (18 and 84): Quality Glaive +25 on the training dummy, one try
    # (log 2026-11-27 21-12-36). Its first swing is a wide sweep (its window is open 18-32), so it
    # likely reaches the dummy that late
    ("Spinning Strikes", "R2"): [27 / 60, 88 / 60],
    # Its R1 follow-up's (611040060) land 35-36 and 71-73 frames into its animation, 5 and 8 after
    # their windows open (30 and 64): Quality Glaive +25, three tries (log 2026-11-27 21-20-52), from
    # its opening and from its loop
    ("Spinning Strikes", "R1"): [35 / 60, 72 / 60],
    # Chilling Mist's burst lands 70 frames into the animation, 3 after the swing (67), and its
    # lingering cloud first ticks 113 in, then 156 (measured on 2026-11-26 with er-logger on a Magic
    # Giant-Crusher +25 on the training dummy; the second tick's frost gave frostbite, ending them)
    ("Chilling Mist", ""): [None, 70 / 60, 113 / 60],
    # Hoarfrost Stomp's ice spikes hit the training dummy 45 to 49 frames into the animation, 3-7
    # after the window that creates them (42), as they travel (Bullet 2260, 45 m/s). The shatter
    # (2269) comes at the end of the frost cloud (2268, 0.9s), which the spikes' first burst (2261)
    # makes as the travelling spike's 0.2s life ends: 42 + 12 + 54 = 108 frames in. Measured with
    # er-logger on a Keen Clayman's Harpoon +25 (2026-11-25 23-47-08 and 23-50-21, 8 casts that hit):
    # the shatter 106 to 108 frames in. Both are further away later.
    ("Hoarfrost Stomp", ""): [47 / 60, 108 / 60],
    # Glintblade Phalanx's 4 glintblades hover over the player and fire at the next attack, not when
    # they're made: with the R2 follow-up at its earliest (92 frames after the cast's animation
    # starts), they hit in two pairs 100-102 frames into the R2, 191-193 into the cast. Left alone,
    # they fired much later (f982, 433 frames into the cast). Measured with er-logger on a Magic
    # Beastman's Cleaver +25 on the training dummy (2026-11-26 18-21-39): 235 and stance 5 each
    ("Glintblade Phalanx", "#1"): [191 / 60, 191 / 60, 193 / 60, 193 / 60],
    # Tremendous Phalanx's 3 swords (Bullet 200002810, made 66 frames into the cast) likewise hover
    # over the player, but fire on their own, not at the next attack: 129-130 frames after they're
    # made, one 195 and two 196 frames into the cast, the same after a roll out of it at 100 (two of
    # them hit) or an L2 recast at 120 (whose swords replace the first's, 198-199 into the recast).
    # Their bullet's autoSearchNPCThinkID (1000100) differs from Glintblade Phalanx's (1000102), so
    # their AI script presumably fires them differently. Measured with er-logger on Moonrithyll's
    # Knight Sword +10 on the NG+1 dummy (2026-11-28 21-12-34, three casts, by wall clock); with the
    # R2 follow-up (92 frames in, its hit at 132), whether they fire at it isn't known
    ("Tremendous Phalanx", "#1"): [195 / 60, 196 / 60, 196 / 60],
    # Carian Retaliation's 3 swords, made by a parry (its window 8-20 frames into the animation),
    # hit two at once 122 frames into the animation and the third at 125. Measured with er-logger
    # on a Magic Sun Realm Shield +25 (2026-11-27 14-55-41, one parry, NpcParam 41301030: 182 and
    # stance 3 each, as calculated); when the parried attack landed in the window isn't known
    ("Carian Retaliation", ""): [122 / 60, 122 / 60, 125 / 60],
    # Divine Beast Frost Stomp's ice spikes and shatter land well after the window that creates them
    # (8 frames into the uncharged animation, 86 into the charged one), as the spikes travel. Measured
    # with er-logger on a Keen Clayman's Harpoon +25 on the training dummy (2026-11-26 17-24-12):
    # uncharged, the spikes 9 and 14 frames in, the shatter 71 (57 after its spikes); charged, the
    # spikes 107 and 91, the shatter 157 and 139 (50 and 48 after). Further away, both are later
    # (uncharged spikes at 29 and 57 in logs 17-30-22 and 17-33-54); point blank, the spikes land on
    # their window's frame (17-32-33 uncharged at 8, 17-33-54 charged at 86), so the spikes use the
    # window (None) and the shatter its average gap after them (57 and 49)
    ("Divine Beast Frost Stomp", "Uncharged"): [None, 65 / 60],
    ("Divine Beast Frost Stomp", "Charged"): [None, 135 / 60],
    # Eruption's lava comes from a chain of bullets fired from its window (124 frames into the
    # animation): a probe (2012, 0.05s) makes the first tick (2013), whose area grows over 0.2s and
    # reaches the dummy 135 frames in; when its 0.3s ends it drops 5 globs (2018) that fall and leave
    # lava (2019), which first ticks 155 frames in, then about every 61 (every 1s for 5s). Measured
    # with er-logger on a Flame Art Bloodfiend's Arm +25 on the training dummy (2026-11-26 17-56-45,
    # three casts)
    ("Eruption", ""): [None, None, 135 / 60, 155 / 60],
    # Sacred Ring of Light's ring hits the dummy 47 frames after its window opens, at point blank
    # (later from further away), during the next cast (er-logger, 2026-11-27 20-06-29, the Sacred
    # Scythe +25: 123 frames into 40000, 94-96 into 40010, 107-108 into 40020)
    ("Sacred Ring of Light", "#1"): [None, 123 / 60],
    ("Sacred Ring of Light", "#2"): [None, 95 / 60],
    ("Sacred Ring of Light", "#3"): [None, 107 / 60],
    # Storm Assault's jump whirlwind (Bullet 2600) hits the dummy 5 frames after its window opens, as
    # it grows from 0.1 to 1.7 m over its 0.06s spreadTime (er-logger, 2026-11-27 22-05-25, a Quality
    # Banished Knight's Halberd +25, four casts: 49 frames after L2, 47 into the animation)
    ("Storm Assault", ""): [47 / 60],
    # Devonia's Vortex's charged vortex (Bullet 200002152, 600000844) hits as it's created and 0.3s
    # later, and its explosion (200002153, 845, its HitBulletID) comes when the vortex ends: it goes
    # through characters (isPenetrateChr), so after its 0.45s life, 27 frames after its window
    # (er-logger, 2026-11-28 15-26-21, Devonia's Hammer +10: its hits 207, 219, 237, and 245 frames
    # into the animation, 204, 218, 236, and 245 here). The uncharged one's (200002150, 0.2s, then
    # 2151) isn't measured (see data/in-game-tests.md)
    ("Devonia's Vortex", "Charged"): [None, None, None, 245 / 60],
    # The Sword of Darkness's Darkness (Bullet 200002425: two bolts at 6 m/s for 1.25s, fired 93
    # frames in) hits the dummy 138, 142 and 144 frames into the animation (er-logger, 2026-11-28
    # 19-55-04, a Sword of Darkness +10, three casts; the distance varied). Further away it's later
    ("Darkness", ""): [141 / 60],
    # The Sword of Light's Light's bolts (two volleys of 8, fired 37 and 93 frames in): of the 5 that
    # count, one from the first volley lands 50-59 frames in, the rest from the second 92-105
    # (er-logger, 2026-11-28 19-55-51, a Sword of Light +10, two casts: 50, 93, 97, 105, then 59, 92,
    # 98, 102, 105)
    ("Light", ""): [54 / 60, 92 / 60, 98 / 60, 102 / 60, 105 / 60],
    # Leda's Sword's Needle Piercer's needles: its 5 bullet windows (34 frames in) start chains of
    # placeholder bullets (200003270-275 and the others: 0.07s four times, then 0.2s and 0.5s,
    # splitting in two along the way) that fire the needles (200003276, 30 m/s for 0.3s) 93 frames
    # in. They hit the dummy 101-107 frames into the animation, most 103 (er-logger, 2026-11-28
    # 20-23-02, a Leda's Sword +10, two casts)
    ("Needle Piercer", ""): [None] + [103 / 60] * 10,
    # The Sword of St. Trina's and Velvet Sword of St. Trina's clouds land 3 frames after their
    # swings, 83 frames into the animation (er-logger, 2026-11-28 20-00-33 and 20-01-20, +10 each).
    # When the swing missed, from further away, 115 and 110 frames in (2026-11-28 20-03-36)
    ("Mists of Slumber", ""): [None, 83 / 60],
    ("Mists of Eternal Sleep", ""): [None, 83 / 60],
    # Moon-and-Fire Stance's R2's flame pillars: its window at 34 frames shoots two placeholders
    # (200003093, 0.2s apart, at random spots up to 12 m away, randomCreateRadius) that live 1s, then
    # 1.6s (3094) and 0.1s (3095) before the pillar (3096, 3097), so 196 and 208 frames in. They hit
    # the dummy 180, 227 and 239 frames into the animation (er-logger, 2026-11-28 20-23-37, Rellana's
    # Twin Blades +10, two casts; game time, the frame count lagged); being random, some miss
    ("Moon-and-Fire Stance", "R2"): [None] * 6 + [202 / 60],
    # The Horned Warrior's Sword's Horn Calling's horns come at the end of a chain of bullets fired
    # with its slash (40 frames in): a probe (200002840, 200 m/s, homing), then 2841, 2842 (0.1s
    # each) and 2844 (0.5s) before the horns (2845) erupt under the target, 0.8s and a few frames
    # later: 91 frames into the animation, 51 after the slash (er-logger, 2026-11-28 21-23-36, a
    # Horned Warrior's Sword +10, three casts, one from further away, its slash missing)
    ("Horn Calling", ""): [None, 91 / 60],
    # The Magma Blade's Magma Shower's magma (Bullet 2980, 5 to 20 m/s, falling) leaves a pool (2981,
    # 1.5s, a hit every 0.4s) where it lands: #1's first hits the dummy 57-58 frames into its
    # animation, 25 after its window (32), then 82-83, 106-108 and 131-133; #2's two windows' (14 and
    # 44) 46-48 and 74-76, then about every 25 (er-logger, 2026-11-28 21-24-38, a Magma Blade +10,
    # five #1s and three #2s, all 4 and 8 hits landing). It falls, so further away it's later
    ("Magma Shower", "#1"): [None, 58 / 60, 83 / 60, 107 / 60, 132 / 60],
    ("Magma Shower", "#2"): [None, None] + [time / 60 for time in (47, 72, 75, 96, 100, 121, 124, 150)],
    # Rancor Slash's spirits (Bullet 200002550-552, 2 to 5 m/s, homing) hit the dummy 62 and 79
    # frames into #1 (their windows 58 and 78) and 67-74 into #2 (its window 40), at the usual test
    # distance (er-logger, 2026-11-28 21-25-55, a Spirit Sword +10, three #1s and four #2s that hit);
    # from further away much later (137 and 149 into #1). Without this both of #1's got the first's
    # window (each spirit's bullet shares its attack with 2553, the one it makes on hitting). Assumed the same on the Spirit Glaive (not measured; its windows are 2-4
    # frames later)
    ("Rancor Slash", "#1"): [None, None, 62 / 60, 79 / 60],
    ("Rancor Slash", "#2"): [None, 67 / 60, 71 / 60, 74 / 60],
    # Blinkbolt: Twinaxe's #2's second axe (window 34-40) lands 37-38 frames into its animation, as
    # the first's window (30-36) closes: its 6 stamina is taken then too, at 36, not at 34 (er-logger,
    # 2026-11-29 13-05-16, the Death Knight's Twin Axes +10, three casts; the other 4 axes 0-2 frames
    # after their windows open)
    ("Blinkbolt: Twinaxe", "#2"): [None, 38 / 60, None, None, None, None],
    # Blinkbolt: Long-hafted Axe's #2's bolt comes at the end of a chain of placeholder bullets fired
    # from its window (60 frames in): 200002440 (0.1 s at 7 m/s), then 200002441 (0.15 s at 200 m/s),
    # then the bolt (200002442, 1.4 m): 71 frames into the animation (er-logger, 2026-11-29 13-12-40,
    # the Death Knight's Longhaft Axe +10, three casts)
    ("Blinkbolt: Long-hafted Axe", "#2"): [None, 71 / 60],
    # Dragonform Flame's flame (Bullet 200003190, shot every 0.05 s while its window is open, 58 to
    # 200 frames in, hitting a target again after 1 s) hits the dummy twice (ROW_REPEATS): 59 frames
    # into the animation, then 144-166, most 144-150 (er-logger, 2026-11-29 13-06-11, the
    # Forked-Tongue Hatchet +25, six casts not rolled out of; why not 1 s after the first isn't known,
    # maybe the stream's sway)
    ("Dragonform Flame", ""): [None, 150 / 60, None],
    # Rosus's Summons's 3 skeletons (summoned 17 frames in) hit the dummy after its swing (91): 102-103,
    # 116-117 and 129-131 frames into the animation (er-logger, 2026-11-29 13-08-19, Rosus' Axe +10,
    # three casts)
    ("Rosus's Summons", ""): [103 / 60, 117 / 60, 130 / 60, None],
    # Oracular Bubble's bubble (Bullet 2035, 3 to 5 m/s, homing) hits the dummy 19-29 frames after
    # its window: 87 and 97 frames into 40000 (window 68), 73, 82 and 83 into 40010 (54), 85 into
    # 40020 (56) (er-logger, 2026-11-29 13-16-14, the Envoy's Horn +10). Further away it's later
    ("Oracular Bubble", "#1"): [92 / 60],
    ("Oracular Bubble", "#2"): [79 / 60],
    ("Oracular Bubble", "#3"): [85 / 60],
    # Surge of Faith's explosion hits the dummy 4-5 frames after its window: 103 frames into 40000
    # (window 99), 58-59 into 40010 (54) (er-logger, 2026-11-29 13-25-22, the Cranial Vessel
    # Candlestand +10, three 40000s and four 40010s; why not as its window opens isn't known)
    ("Surge of Faith", "#1"): [None, 103 / 60],
    ("Surge of Faith", "#2"): [59 / 60],
    # The Bastard's Stars's Nebula: its swing (window 82.9-92.9) hits the dummy 89-92 frames into the
    # animation, and its explosions 0 to 2 times a cast, 163-215 frames in (192, 172, 163, 191, 165
    # and 212, 166 and 215 in six casts; er-logger, 2026-11-29 13-22-18, +10, eight casts, the
    # first and recasts mashed). Not the Wing of Astel's (its own explosions)
    ("Nebula", "", "Bastard's Stars"): [90 / 60, 170 / 60],
    # The Wing of Astel's Nebula: its explosions hit the dummy 118-125, 143-156 and 153-183 frames
    # into the animation (er-logger, 2026-11-28 21-26-46, +10, eight casts at the usual distance),
    # not as its bullets' windows open (62, 80, 98); these the ranges' middles
    ("Nebula", "", "Wing of Astel"): [121 / 60, 150 / 60, 168 / 60],
    # The Envoy's Long Horn's Bubble Shower's bubbles (Bullet 2690, fired through its window from 88
    # frames in, 0.14 s, then 2691 at 5-8 m/s) hit the dummy one every 13-15 frames from 108-118 in:
    # 110-178, 114-173 (5 hit), 108-173 and 118-185 frames into the animation (er-logger, 2026-11-29
    # 13-26-51, +10, four casts), these their averages
    ("Bubble Shower", ""): [112 / 60, 125 / 60, 140 / 60, 154 / 60, 167 / 60, 179 / 60],
    # The Anvil Hammer's Smithing Art Spears: its spears hit the dummy 131 frames into the animation,
    # and their second hit 190, not as they're created with its slam (70) (er-logger, 2026-11-29
    # 13-28-47, +10, two casts; the second's second hit came after rolling out, 190 frames in too)
    ("Smithing Art Spears", ""): [None, 131 / 60, 190 / 60],
    # The Axe of Godfrey's Regal Roar: its roar (window 33.3-142.7) takes the dummy's stance 38 frames
    # in, its shockwave (window 144.7) hits 157-158 by wall clock (152-153 by the logger's count,
    # which fell behind: its stamina, at the window, came at 142) (er-logger, 2026-11-29 13-29-19,
    # +10, three casts)
    ("Regal Roar", ""): [38 / 60, 157 / 60],
    # Devonia's Vortex uncharged's explosion (Bullet 200002151, after its vortex 200002150's 0.2 s)
    # hits the dummy 90-92 frames into its release (40001), 12-14 after its vortex (er-logger,
    # 2026-11-29 13-30-02, Devonia's Hammer +10, three casts: 145 frames after L2 held 10)
    ("Devonia's Vortex", "Uncharged"): [None, None, 91 / 60],
    # The Envoy's Greathorn's Great Oracular Bubble (window 103) hits the dummy 177-178 frames into the
    # animation; in four of six casts it missed (er-logger, 2026-11-29 13-31-01, +10)
    ("Great Oracular Bubble", ""): [178 / 60],
    # The Gazing Finger's Kowtower's Resentment's wave (a chain of 0.1 s bullets, 200002490 and
    # 200002470 on) hits the dummy 25 frames into 40001 uncharged (its window 0) and 133-134 into
    # 40000 charged (its window 84), after the second swing (er-logger, 2026-11-29 13-32-30, +10, two
    # casts of each)
    ("Kowtower's Resentment", "Uncharged"): [None, None, 25 / 60],
    ("Kowtower's Resentment", "Charged"): [None, None, 133 / 60],
    # Golden Land's #2 (662040010) hits 52 frames into its animation by wall clock (49-50 by the
    # logger's count), late in its window (44-62), on the Great Club +25 (er-logger, 2026-11-29
    # 13-40-34) and the Sacred Bloodfiend's Arm +25 (2026-11-27 18-01-24) alike
    ("Golden Land", "#2"): [52 / 60],
    # The Watchdog's Staff's Sorcery of the Crozier's 8 bullets (fired at 64) hit the dummy 159-161,
    # 167-168, 168-169, 178, 180, 184-185, 184-185 and 186-187 frames into the animation (er-logger,
    # 2026-11-29 13-44-25, +10, three casts; a fourth's 2-8 later)
    ("Sorcery of the Crozier", ""): [frame / 60 for frame in [160, 168, 168, 178, 180, 184, 184, 187]],
    # The Cleanrot Spear's Sacred Phalanx: its thrust (window 82-88) hits the dummy 85-86 frames into
    # the animation, and its spears (Bullet 2910's chain, 0.12 + 0.2 + 0.5 + 1 s before 2914's
    # explosion) 172 and 174, in two of four casts (er-logger, 2026-11-29 13-45-50, +10)
    ("Sacred Phalanx", ""): [85 / 60, 173 / 60],
    # The Death Ritual Spear's Spearcall Ritual's spears hit the dummy 128-129, 140-143, 154-156 and
    # 174-182 frames into the animation (4, 4 and 3 a cast; er-logger, 2026-11-29 13-47-24, +10, three
    # casts, the later ones' after rolling out), these their averages (74, as created, before)
    ("Spearcall Ritual", ""): [129 / 60, 141 / 60, 155 / 60, 178 / 60],
    # The Barbed Staff-Spear's Jori's Inquisition's bullet hits the dummy every 30-31 frames, held: 66-81,
    # 98-112, 129-142, 159-174 and 188-205 frames into the animation (er-logger, 2026-11-29 13-51-38,
    # +10, four casts held to the end; 60, 90, ... as its windows open before), these their averages
    ("Jori's Inquisition", ""): [frame / 60 for frame in [72, 103, 134, 164, 195]],
    # Bloodfiends' Bloodboon's AoEs hit the dummy 43 frames after they're made, then about every 25: #1's
    # 114 and 140-142 frames into 40000, #2's 54-55 and 81 into 40010, #3's 81, 108, 133, 156 and 179
    # into 40020, by wall clock (er-logger, 2026-11-29 13-53-13, +10, four chains)
    ("Bloodfiends' Bloodboon", "#1"): [114 / 60, 141 / 60],
    ("Bloodfiends' Bloodboon", "#2"): [55 / 60, 81 / 60],
    ("Bloodfiends' Bloodboon", "#3"): [frame / 60 for frame in [81, 108, 133, 156, 179]],
    # Bloodboon Ritual's ticks, about every 18-19 frames: #1's 101-102, 119-121 and 136-140 frames into
    # 40000, #2's 58-59, 77-78 and 95-97 into 40010, #3's 75, 94, 111-112, 130, 148, 166-167, 185-186
    # and 204-205 into 40020 (er-logger, 2026-11-29 13-55-12, +10, five chains; three at 98 and the
    # fourth at 116 before)
    ("Bloodboon Ritual", "#1"): [102 / 60, 120 / 60, 138 / 60],
    ("Bloodboon Ritual", "#2"): [59 / 60, 78 / 60, 96 / 60],
    ("Bloodboon Ritual", "#3"): [frame / 60 for frame in [75, 94, 111, 130, 148, 166, 185, 204]],
    # Siluria's Woe uncharged: its blast (window 46) hits the dummy 50 frames into 40001 (er-logger,
    # 2026-11-29 13-57-04, Siluria's Tree +10, three casts; 46 before)
    ("Siluria's Woe", "Uncharged"): [None, 50 / 60],
    # Messmer's Assault #3's swing (window 62-72) hits the dummy 69 frames into 40020 (er-logger,
    # 2026-11-29 13-57-59, the Spear of the Impaler +10, two casts; 62 before)
    ("Messmer's Assault", "#3"): [69 / 60, None, None],
    # Frenzyflame Thrust's explosion (window 104) hits the dummy 109 frames into the animation and its
    # flames' first tick 112-116 (er-logger, 2026-11-29 13-59-14, Vyke's War Spear +10, two casts, the
    # explosion in one; both 104 before)
    ("Frenzyflame Thrust", ""): [None, 109 / 60, 114 / 60],
    # The Poleblade of the Bud's Romina's Purification's butterflies (Bullet 200002160, fired from
    # 4 windows, 172, 178, 184 and 190 frames in, flying 0.5 s at 2 m/s, then bursting, 2161) hit the
    # dummy 30-38 frames after they're fired: 208, 212-214 and 219-220 frames into the animation,
    # then 203, 210, 216 and 222 (er-logger, 2026-11-29 14-02-01, +10, two casts; as fired, 172, 178
    # and 184, before)
    ("Romina's Purification", ""): [None, None, 205 / 60, 212 / 60, 218 / 60],
    # The Spirit Glaive's Rancor Slash's spirits: #1's 62-63 and 93-99 frames into 40000 (windows 62
    # and 82), #2's 75-78, then 86 into 40010 (window 42), only 1 or 2 of its 3 hitting (er-logger,
    # 2026-11-29 14-02-39, +10, five #1s and three #2s; the Spirit Sword's 62, 79 and 67-74 before)
    ("Rancor Slash", "#1", "Spirit Glaive"): [None, None, 62 / 60, 97 / 60],
    ("Rancor Slash", "#2", "Spirit Glaive"): [None, 76 / 60, 81 / 60, 86 / 60],
    # Miquella's Ring of Light's ring hits the dummy 46-48 frames after its window, as Sacred Ring of
    # Light's: 118 frames into 40000, 92 into 40010, 104 into 40020, during the next cast (er-logger,
    # 2026-11-29 14-03-45, the Halo Scythe +10, six casts; 72 into 40000 before). 40000's swing
    # (window 68.4-74.2) hit 72 frames in, the one time (40010's and 40020's 0-2 after their windows)
    ("Miquella's Ring of Light", "#1"): [72 / 60, 118 / 60],
    ("Miquella's Ring of Light", "#2"): [None, 92 / 60],
    ("Miquella's Ring of Light", "#3"): [None, 104 / 60],
    # The Giant's Red Braid's Flame Dance's third and fourth spins (windows 144 and 174) hit the dummy
    # 146-148 and 177-179 frames into the animation, late in their sweeps (er-logger, 2026-11-29
    # 14-07-14, +10, five casts; 147-150 and 177-181 after the press in an earlier log, 2026-11-23)
    ("Flame Dance", ""): [None, None, 147 / 60, 178 / 60, None],
    # Sea of Magma's lava (Bullet windows 27.2 into its start and 60 into its final, 40004, 60 frames
    # in: ANIMATION_SEQUENCES) first burns the dummy 45-50 frames into the start, then 1 s later, 103-111;
    # the final's 124-135 and 190-195 (er-logger, 2026-11-29 14-08-13, the Magma Whip Candlestick +10,
    # 13 casts, by wall clock; the last only when not rolled out of)
    ("Sea of Magma", ""): [None, None, None, 48 / 60, 108 / 60, 131 / 60, 193 / 60],
    # The Tooth Whip's Painful Strike's second lash (window 40) hits the dummy 43 and 46 frames into the
    # animation (er-logger, 2026-11-29 14-09-43, +10, two casts; its others 1-2 after their windows)
    ("Painful Strike", ""): [None, 44 / 60, None],
    # The Grafted Dragon's Bear Witness!'s fire (window 73.5-114.8, sweeping) hit the dummy 96 frames
    # into the animation, in one of two casts, and its explosion (window 130) 135 in both (er-logger,
    # 2026-11-29 14-12-01, +10)
    ("Bear Witness!", ""): [96 / 60, 135 / 60, None],
    # The Red Bear's Claw's Red Bear Hunt: #1's swipe (window 44-52) hits the dummy 46-47 frames into
    # 40000 and #2's (window 22-28) 26-27 into 40010, and each step's bullets hit 9-20 frames after its
    # swipe: 57 and 69 into 40000, 35 and 47 into 40010, 41-43 and 53-57 into 40020 (er-logger,
    # 2026-11-29 14-16-59, +10, five #1s, three #2s and two #3s; 44, 48 and 60, 22, 28 and 40, 36 and
    # 48 before)
    ("Red Bear Hunt", "#1"): [46 / 60, 57 / 60, 69 / 60],
    ("Red Bear Hunt", "#2"): [27 / 60, 35 / 60, 47 / 60],
    ("Red Bear Hunt", "#3"): [None, None, 42 / 60, 55 / 60],
    # The Steel-Wire Torch's Firebreather's flame (window 58-184) hits the dummy 61 frames into the
    # animation, then 140 (ROW_REPEATS; er-logger, 2026-11-29 14-19-35, +25, three casts: 61, 61 and
    # 69, then 140 and 148, the other rolled out of first; 58 before)
    ("Firebreather", ""): [61 / 60, 140 / 60, None],
    # The Smithscript Shield's Discus Hurl's shield (Bullet window 40) strikes the dummy on its way,
    # 77-80 frames into the animation, after the next cast has started (er-logger, 2026-11-29
    # 14-34-48, +25, six casts; 40 before). Its release (302) hit 41 frames in, though not in the
    # first two casts
    ("Discus Hurl", ""): [None, 79 / 60],
}
# Projectiles' (or AoEs') hit times that are measured, not approximate, by skill and part: each hit's
# index, or ALL_HITS. Only for hits without a travel time (a projectile that travels stays approximate,
# whatever was measured). Black Flame Tornado's tapped finisher, an AoE around the player, lands when
# it's created (measured in game: 144 frames after L2). Euporia Vortex's beams land when created
# (measured in game on 2026-11-15, 3-6 frames after the calculated times, like the swings)
ALL_HITS = "all"
MEASURED_HIT_TIMES = {
    ("Black Flame Tornado", "Tap"): {2},
    ("Deadly Poison Spray", ""): {0},
    ("Swift Slash", "Uncharged"): {1},
    ("Swift Slash", "Charged"): {1},
    # Golden Land's explosion, an AoE (HIT_TIME_FITS)
    ("Golden Land", "#1"): {2},
    # Storm Assault's jump whirlwind, an AoE around the player (HIT_TIME_FITS)
    ("Storm Assault", ""): {0},
    ("Spinning Chain", "R2"): ALL_HITS,
    ("Spinning Strikes", "R1"): ALL_HITS,
    ("Spinning Strikes", "R2"): ALL_HITS,
    ("Chilling Mist", ""): {1, 2},
    ("Flame Skewer", "#2"): {0},
    ("Euporia Vortex", "Luster Tier 1"): ALL_HITS,
    ("Euporia Vortex", "Luster Tier 2"): ALL_HITS,
    # Devonia's Vortex's charged vortex and explosion, AoEs on the spot (HIT_TIME_FITS)
    ("Devonia's Vortex", "Charged"): ALL_HITS,
    # Establish Order's #1 explosion and Golden Crux's #2 spikes, AoEs that grow to 4 and 4.5 m in
    # 0.06 s (HIT_TIME_FITS)
    ("Establish Order", "#1"): {0},
    ("Golden Crux", "#2"): {0},
    # White Light Charge's #2 explosion, an AoE that grows to 1.5 m in 0.06 s (HIT_TIME_FITS)
    ("White Light Charge", "#2"): {0},
    # Horn Calling's horns, erupting under the target after a fixed chain of bullets (HIT_TIME_FITS)
    ("Horn Calling", ""): {1},
    # Blinkbolt: Twinaxe's #2's second axe, a weapon hit (HIT_TIME_FITS)
    ("Blinkbolt: Twinaxe", "#2"): {1},
}
# Skills' stamina costs measured in game, by skill and part: each window's (before the weapon's rate).
# Blind Spot's step (a PCBehavior window, type 4, judge 560) costs 12 in game on a Backhand Blade,
# then its slash 30, but its behavior (106400560, the Backhand Blade class's) costs 9, and none of
# that class's behaviors costs 12. A roll costs 12 too (tested in game), so the step probably costs
# a roll's, not its behavior's (a jumping attack's landing, also a type 4 PCBehavior window, costs
# nothing: the Backhand Blade's jumping R2 costs its attack behavior's 22, see check_animations.py)
# The Gazing Finger's Kowtower's Resentment costs its behaviors' 20 (40000's swing), 10 (40001's) and
# 25 (40000's second swing, charged) in game, not at the finger's 0.935 rate (18, 9 and 23): its windows
# are PCBehavior ones (type 8) (er-logger, 2026-11-29 13-32-30, +10, two casts of each: 20 and 10
# uncharged, 20 and 25 charged). Why the rate isn't applied isn't known; fitted to costs that come to
# those at its rate
STAMINA_FITS = {
    ("Blind Spot", ""): [12, 30],
    ("Kowtower's Resentment", "Uncharged"): [11, 22],
    ("Kowtower's Resentment", "Charged"): [22, 27],
}
# A PCBehavior window's type (where an attack window's AttackIndex is) for a landing, e.g. a jumping
# attack's (judge 550), whose behavior's stamina isn't taken (get_windows_stamina)
PC_BEHAVIOR_LANDING_TYPE = 4
# Projectile hits with fitted times that the animations can't tie to a projectile (status-only hits),
# so approximate all the same: Fires of Slumber's fire and its ground fire's ticks
PROJECTILE_HIT_TIMES = {("Fires of Slumber", "")}


def get_skill_range(row):
    """@returns which of a skill's animation ranges a weapon uses (see SKILL_ANIMATION_FILE_BASE)"""
    if int(row["wepType"]) == TWINBLADE_TYPE:
        return TWINBLADE_SKILL_RANGE
    return int(row["wepmotionBothHandId"]) % 10 * 100


def hit_signature(motion_values, flat):
    """A hit's motion value (physical, or else the largest) and flat attack, for matching"""
    return (round(motion_values[0] or max(motion_values)), tuple(round(value) for value in flat))


def get_window_behavior(behaviors, variation, judge):
    """@returns an animation window's BehaviorParam_PC row: the weapon's (or its class's) own, or else
    the skill's general one"""
    prefix = max(1, judge // 1000)
    return next(
        (
            behaviors[behavior_id]
            for source in dict.fromkeys([variation, variation // 100 * 100, 0])
            if (behavior_id := prefix * 100_000_000 + source * 1000 + judge % 1000) in behaviors
        ),
        None,
    )


def get_windows_stamina(behaviors, variation, windows):
    """
    @param windows (start, judge, event type, AttackIndex) of each window
    @returns animation windows' stamina costs, each window's that has any: their behaviors', once
    for attack windows starting at the same time with the same AttackIndex, the last of them in the
    animation (seen in game: the Serpent-Hunter's Great-Serpent Hunt costs 77 for its chain, its
    thrusts' 30 and 40 once at its 1.12 rate, rounded down, not again for its "?" rows' windows
    alongside them, with the same index and cost; the Sword of Night and Flame's Night-and-Flame
    Stance R2 costs 25, its swing's 3930 after an empty attack's 3920 that costs 45 (not the most:
    the empty one is listed first, so it's the last or the one that can hit that counts); but the
    Starscourge Greatsword's Starcaller Cry #2 costs 30, its two 15 windows' at the same time, with
    indices 0 and 1, and the Greatsword of Radahn (Lord)'s Promised Consort #3 48, its 18 and two
    15s). Kept separate, as each is rounded down after the weapon's rate (see check_animations.py's
    charged_stamina). A landing's PCBehavior window (type 4, as for a jumping attack's landing,
    check_animations.py) costs nothing: the Hand of Malenia's Waterfowl Dance's (judge 550, whose
    behavior costs 17) costs nothing in game, its flurries' 13s (14 at its rate) each (er-logger, a
    +10, log 2026-11-28 21-34-50, five casts). (Blind Spot's step, also type 4, costs a roll's 12,
    STAMINA_FITS.)
    """
    costs = {}
    for i, (start, judge, event_type, index) in enumerate(windows):
        if event_type == PC_BEHAVIOR_EVENT and index == PC_BEHAVIOR_LANDING_TYPE:
            continue
        stamina = int((get_window_behavior(behaviors, variation, judge) or {}).get("stamina") or 0)
        key = (start, index) if event_type == ATTACK_EVENT else i
        costs[key] = stamina if event_type == ATTACK_EVENT else max(costs.get(key, 0), stamina)
    return [cost for cost in costs.values() if cost]


def get_window_attacks(behaviors, bullets, attacks, variation, judge):
    """
    @returns the AtkParam_Pc rows an animation window's behavior does damage with: its attack, or
    for a projectile, its attack and the projectiles' it creates (on hitting, or at intervals),
    that have motion values or flat attack
    """
    return [atk for atk, _ in get_window_hits(behaviors, bullets, attacks, variation, judge)]


def get_window_hits(behaviors, bullets, attacks, variation, judge, stance_only=False):
    """
    @param stance_only also return rows that only do stance damage
    @returns get_window_attacks's rows, each with the BulletParam row it's a projectile's (or None)
    """
    behavior = get_window_behavior(behaviors, variation, judge)
    if not behavior:
        return []
    atk_ids = []
    if behavior["refType"] == "0":
        atk_ids.append((int(behavior["refId"]), None))
    elif behavior["refType"] == "1":
        pending = [int(behavior["refId"])]
        seen = set()
        while pending:
            bullet = bullets.get(pending.pop())
            if not bullet or int(bullet["id"]) in seen:
                continue
            seen.add(int(bullet["id"]))
            atk_ids.append((int(bullet["atkId_Bullet"]), bullet))
            pending += [int(bullet[field]) for field in ("HitBulletID", "intervalCreateBulletId") if int(bullet[field]) > 0]
    return [
        (attacks[atk_id], bullet)
        for atk_id, bullet in atk_ids
        if atk_id in attacks
        and (
            any(get_motion_values(attacks[atk_id]))
            or any(float(attacks[atk_id][field]) for field in FLAT_ATTACK_FIELDS)
            or (stance_only and float(attacks[atk_id]["atkSuperArmorCorrection"]))
        )
    ]


# Bows' ammunition's behavior variation by bow class (EquipParamWeapon wepType): arrows' for light bows
# and bows, greatarrows' for greatbows. Bows' skills fire it with their own behaviors (e.g. Mighty
# Shot's judge 811: an arrow at 153% of its attack, vs a shot's 300 at 100%); other ammunition of
# the class uses the same rows, but for a few categories (e.g. Radahn's Spears' 113)
BOW_AMMO_VARIATIONS = {50: 5000, 51: 5000, 53: 5100, 55: 5200}
# Ammunition names by bow class, for its skills' hits, and its ammunition's EquipParamWeapon wepType
BOW_AMMO_KINDS = {50: "Arrow", 51: "Arrow", 53: "Greatarrow", 55: "Bolt"}
BOW_AMMO_CLASSES = {50: 81, 51: 81, 53: 83, 55: 85}
# How many of a bow skill's arrows hit one target, where not all it fires do (tested in game): Fan
# Shot fires 8 (judges 880 and 881, 4 each) but only 2 can hit one target, and Rain of Arrows drops
# 12, all counted (it's best against big enemies; about 8 hit Flying Dragon Agheel, 1453 with a
# Longbow +25 and Arrows at 99 in every stat, and 10 the Mt. Gelmir Ulcerated Tree Spirit, 2088)
# The Lion Greatbow's Radahn's Rain can hit 16 times (its damage and stance per arrow tested in game
# with Great Arrows and Radahn's Spears)
BOW_HIT_COUNTS = {"Fan Shot": 2, "Rain of Arrows": 12, "Radahn's Rain": 16}


def get_bow_skill_hits(steps, file_number, variation, behaviors, bullets, name=None, kind=None):
    """
    @param file_number a bow skill's animation file
    @param variation its ammunition's behavior variation (BOW_AMMO_VARIATIONS)
    @returns its hits: each of its animation's projectiles' (its main animation's, the first with
    any), as many as it fires (numShoot), with the ammunition's attack and status buildup times its
    motion values
    """
    animations = steps.animations
    file = animations.get_file(file_number)
    if not file:
        return []
    kind = kind or next(k for t, k in BOW_AMMO_KINDS.items() if BOW_AMMO_VARIATIONS[t] == variation)
    for anim_id in sorted(file[0]):
        if not SKILL_ANIMATIONS[0] <= anim_id < SKILL_ANIMATIONS[1] or anim_id % 10 >= LACKING_FP_ANIMATION:
            continue
        hits = []
        # A projectile fired from several points at once counts once (Fan Shot's 881, from 7)
        windows = {(start, judge) for start, _, judge, *_ in animations.get_windows(file_number, anim_id) or []}
        for _, judge in sorted(windows):
            window_hits = get_window_hits(behaviors, bullets, steps.game.attacks, variation, judge)
            for index, (atk, bullet) in enumerate(window_hits):
                motion_value = float(atk["atkPhysCorrection"])
                # Only the skill's own shots: the window's (e.g. the Repeating Crossbow's bolts, not
                # Skill Attacks), and Skill Attacks (112) they spawn, not what some arrows spawn on
                # hitting (e.g. Lightningbone Arrows' lightning, untested)
                if not motion_value or (
                    index > 0 and 112 not in [int(atk[f"subCategory{i}"]) for i in range(1, 5)]
                ):
                    continue
                attribute = WEAPON_ATTRIBUTE_TYPES.get(int(atk["atkAttribute"]))
                details = {
                    "kind": kind,
                    "categories": [
                        int(atk[field])
                        for field in ["subCategory1", "subCategory2", "subCategory3", "subCategory4"]
                        if int(atk[field])
                    ],
                }
                if atk["isDisableBothHandsAtkBonus"] == "1":
                    details["noTwoHandBonus"] = True
                hit = [
                    number(motion_value),
                    number(float(atk["statusAilmentAtkPowerCorrectRate"])),
                    number(float(atk["atkSuperArmorCorrection"])),
                    PHYSICAL_TYPES[attribute] if attribute else WEAPON_TYPE,
                    details,
                ]
                hits += [copy.deepcopy(hit) for _ in range(max(1, int(bullet["numShoot"])) if bullet else 1)]
        if hits and name in BOW_HIT_COUNTS:
            hits = [copy.deepcopy(hits[0]) for _ in range(BOW_HIT_COUNTS[name])]
        if hits:
            return hits
    return []


def get_moveset_timings(steps, files, variation, parts, behaviors, bullets):
    """
    A skill's follow-ups that are the weapon's own R2s with the skill's buff, in the weapon's moveset
    rather than the skill's animations: e.g. War Cry's R2s. Each moveset has blocks of them (one
    handed from 030600, two handed from 032600, 20 apart: Barbaric Roar's and Shriek of Milos'
    030600, War Cry's and Braggart's Roar's 030620), each a charged R2 #1, its tapped R2 #1 5 later,
    then R2 #2's 10 later, with the skill's behaviors (judges 39xx). The block whose hits match the
    most of the follow-ups' is theirs, since single hits match several.
    @param files the weapon's moveset files (EquipParamWeapon spAtkcategory and wepmotionCategory),
    and the skill's own (e.g. Golden Tempering's)
    @param parts the follow-ups: (key, label, hits, hands: "1h", "2h", or None for either)
    @returns each follow-up's timing (see get_skill_timing) by key, where it matched
    """
    animations = steps.animations
    # Each animation's windows: its file, and each hit's start and signature
    windows = {}
    stance_windows = {}
    for number in files:
        file = animations.get_file(number)
        for anim_id in file[0] if file else []:
            in_range = any(base <= anim_id < base + BUFFED_R2_ANIMATION_COUNT for base in BUFFED_R2_ANIMATIONS)
            if anim_id in windows or not in_range:
                continue
            hits = [
                (start, hit_signature(get_motion_values(atk), [float(atk[field]) for field in FLAT_ATTACK_FIELDS]))
                for start, _, judge, *_ in animations.get_windows(number, anim_id) or []
                for atk, _ in get_window_hits(behaviors, bullets, steps.game.attacks, variation, judge)
            ]
            windows[anim_id] = (number, hits)
            # and its windows whose attack does no damage (start and stance), for hits that don't
            # (e.g. War Cry's charged R2s' first, its roar's ticks while charging: their rows have
            # no stance either, the sheet's 3 notwithstanding)
            stance_windows[anim_id] = []
            for start, _, judge, *_ in animations.get_windows(number, anim_id) or []:
                behavior = get_window_behavior(behaviors, variation, judge)
                atk = behavior and behavior["refType"] == "0" and steps.game.attacks.get(int(behavior["refId"]))
                if (
                    atk
                    and not any(get_motion_values(atk))
                    and not any(float(atk[field]) for field in FLAT_ATTACK_FIELDS)
                ):
                    stance_windows[anim_id].append((start, round(float(atk["atkSuperArmorCorrection"]))))
            stance_windows[anim_id].sort()

    def wanted_of(part_hits):
        wanted = Counter(
            hit_signature(
                hit[0] if isinstance(hit[0], list) else [hit[0]],
                (hit[4].get("flat") if len(hit) > 4 else None) or [0] * 5,
            )
            for hit in part_hits
        )
        wanted.pop(hit_signature([0], [0] * 5), None)
        return wanted

    def offset_of(label):
        step = re.search(r"#(\d+)", label)
        return (int(step.group(1)) - 1 if step else 0) * 10 + (0 if label.startswith("Charged") else 5)

    def score(anim_id, wanted):
        hits = windows.get(anim_id, (None, []))[1]
        return sum((Counter(signature for _, signature in hits) & wanted).values())

    result = {}
    for hands, lowest in [("1h", BUFFED_R2_ANIMATIONS[0]), ("2h", BUFFED_R2_ANIMATIONS[1])]:
        own = [part for part in parts if part[3] in (hands, None if hands == "1h" else hands)]
        if not own:
            continue
        bases = range(lowest, lowest + BUFFED_R2_ANIMATION_COUNT, BUFFED_R2_BLOCK)
        best = max(bases, key=lambda base: sum(score(base + offset_of(label), wanted_of(hits)) for _, label, hits, _ in own))
        for key, label, part_hits, _ in own:
            anim_id = best + offset_of(label)
            if not score(anim_id, wanted_of(part_hits)):
                continue
            number, hits = windows[anim_id]

            def real(time):
                return round(animations.to_real_time(number, anim_id, time), 3)

            timing = {"hits": sorted({real(start) for start, _ in hits})}
            # Each hit's own time, its window's (the first of its kind not taken yet), where several
            # share a window (e.g. Golden Tempering's R2: each hand's thrust)
            if len(timing["hits"]) != len(part_hits):
                ordered = sorted(hits)
                taken = set()
                stance_taken = set()
                hit_times = []
                for hit in part_hits:
                    signature = hit_signature(
                        hit[0] if isinstance(hit[0], list) else [hit[0]],
                        (hit[4].get("flat") if len(hit) > 4 else None) or [0] * 5,
                    )
                    index = next(
                        (j for j, (_, other) in enumerate(ordered) if j not in taken and other == signature),
                        None,
                    )
                    if index is not None:
                        taken.add(index)
                        hit_times.append(real(ordered[index][0]))
                        continue
                    # or else a window without damage, with its stance if any has it
                    free = [
                        j for j in range(len(stance_windows.get(anim_id, []))) if j not in stance_taken
                    ]
                    stance_index = (
                        next(
                            (j for j in free if stance_windows[anim_id][j][1] == round(hit[2])),
                            free[0] if free else None,
                        )
                        if signature == hit_signature([0], [0] * 5)
                        else None
                    )
                    if stance_index is not None:
                        stance_taken.add(stance_index)
                    hit_times.append(
                        real(stance_windows[anim_id][stance_index][0]) if stance_index is not None else None
                    )
                if any(time is not None for time in hit_times):
                    timing["hitTimes"] = hit_times
            # A tapped R2 starts once its charged one's charging window opens, like the weapon's own
            # R2s
            charging = animations.get_effect_start([number], anim_id - 5, CHARGING_SPEFFECT)
            if charging is not None and not label.startswith("Charged"):
                timing = {
                    "start": round(animations.to_real_time(number, anim_id - 5, charging) + CHARGING_LAG, 3),
                    **timing,
                }
            stamina = get_windows_stamina(
                behaviors,
                variation,
                [
                    (start, judge, event_type, index)
                    for start, _, judge, event_type, index, *_ in animations.get_windows(number, anim_id) or []
                ],
            )
            if stamina:
                timing["stamina"] = stamina
            cancels = get_l2_cancels(animations.get_cancels(number, anim_id), True)
            for cancel in ["L2", "R1", "R2", "rightHandAttack", "roll", "block", "move"]:
                if cancel in cancels:
                    timing[cancel] = real(cancels[cancel])
            result[key] = timing
    return result


def get_l2_cancels(cancels, quick):
    """
    @param cancels Animations.get_cancels's
    @param quick whether the quick L2 cancel (flag 103) counts (QUICK_SKILL_SPEED_TYPE)
    @returns the cancels with "L2" the one that counts (the quick one if there's no other)
    """
    cancels = dict(cancels)
    quick_time = cancels.pop("quickL2", None)
    if quick_time is not None and (quick or "L2" not in cancels):
        cancels["L2"] = min(quick_time, cancels.get("L2", quick_time))
    return cancels


def get_skill_timing(
    steps,
    number,
    variation,
    hits,
    behaviors,
    bullets,
    name=None,
    weapon_files=(),
    quick_l2=True,
    one_weapon=False,
    weapon=None,
):
    """
    @param steps check_animations.py's Steps
    @param number the skill's animation file
    @param variation the weapon's behaviorVariationId for unique weapons' skills, or its class's for
    a class's version (0 for others)
    @param hits a version of the skill (main and followUps)
    @param behaviors BehaviorParam_PC rows, and bullets BulletParam rows, by ID
    @param name the skill's name, for LANDING_TIMES, UNTIMED_SKILLS, and HIT_TIME_FITS
    @param weapon_files the weapon's (or its class's) moveset files, for follow-ups that are its own
    attacks with the skill's buff (get_moveset_part_timing)
    @param quick_l2 whether it can be used again at its quick L2 cancel (QUICK_SKILL_SPEED_TYPE)
    @param one_weapon whether the version is one weapon's own, so any range its parts are timed in is
    that weapon's
    @param weapon the unique weapon whose version it is, for HIT_TIME_FITS by weapon
    @returns the version's timing, by weapon animation range (see get_skill_range; "0" is the
    default) and part ("" for the main attack, or the follow-up's label): each part's animation's
    hits, its stamina costs (each window's, before the weapon's rate), when it can be cancelled into another skill ("L2"), "R1", "R2", any
    attack, a roll (after its last hit; "earlyRolls", any before it), blocking, or moving ("move"), and for an uncharged version, when it starts after the press
    ("start", see SKILL_CHARGING_SPEFFECT), in seconds of real time (see Animations.to_real_time); a loop (a main attack of
    "Loop" hits, e.g. Wild Strikes') also has "loop", how long each pass takes, and "opening", how
    long until it starts. Each part's animation is the one whose hits (motion value and flat attack)
    match the most of its hits, in its range, or else in the default one.
    """
    animations = steps.animations
    file = animations.get_file(number)
    if not file or name in UNTIMED_SKILLS:
        return None
    # Each animation's hits' signatures and when they start, and each hit's signature, start, and
    # projectile (BulletParam row, or None)
    animation_hits = {}
    window_hits = {}
    stance_hits = {}
    for anim_id in file[0]:
        if not SKILL_ANIMATIONS[0] <= anim_id < SKILL_ANIMATIONS[1] or anim_id % 10 >= LACKING_FP_ANIMATION:
            continue
        signatures = []
        starts = []
        own_hits = []
        # A throw's hits are critical hit events, not attack windows (e.g. Lifesteal Fist's confirmed
        # grab, 40090: tested in game with er-logger, its 5 hits at its frames 0, 52, 116, 194, 196)
        windows = (animations.get_windows(number, anim_id) or []) + [
            (start, start, judge)
            for start, judge in animations.get_critical_hits(number, anim_id)
            if name in THROW_SKILLS
        ]
        for start, _, judge, *_ in windows:
            # The weapon's (or its class's) own rows, or else the skill's general ones
            atks = get_window_hits(behaviors, bullets, steps.game.attacks, variation, judge)
            for atk, bullet in atks:
                signature = hit_signature(get_motion_values(atk), [float(atk[field]) for field in FLAT_ATTACK_FIELDS])
                signatures.append(signature)
                own_hits.append((start, signature, bullet))
            if atks:
                starts.append(start)
        animation_hits[anim_id] = (signatures, sorted(starts))
        window_hits[anim_id] = sorted(own_hits, key=lambda hit: hit[0])
        # Its stance-only hits (stance motion values, and when they start), to match skills that only
        # do stance damage by (e.g. Moore's Charge)
        stance_hits[anim_id] = sorted(
            (start, round(float(atk["atkSuperArmorCorrection"])), bullet)
            for start, _, judge, *_ in windows
            for atk, bullet in get_window_hits(
                behaviors, bullets, steps.game.attacks, variation, judge, stance_only=True
            )
            if not any(get_motion_values(atk))
            and not any(float(atk[field]) for field in FLAT_ATTACK_FIELDS)
        )

    def range_of(anim_id):
        return anim_id // 100 * 100 - SKILL_ANIMATIONS[0]

    def part_timing(label, part_hits, skill_range):
        wanted = Counter(
            hit_signature(
                hit[0] if isinstance(hit[0], list) else [hit[0]],
                (hit[4].get("flat") if len(hit) > 4 else None) or [0] * 5,
            )
            for hit in part_hits
        )
        wanted.pop(hit_signature([0], [0] * 5), None)
        # A part that only does stance damage is matched by its stance instead (e.g. Moore's Charge:
        # tested in game, its hits 71, 85, 99, 113, 149, and 151 frames after L2, a frame before its
        # animation's, and used again every 198, as its L2 cancel says)
        stance_only = not wanted
        if stance_only:
            wanted = Counter(round(hit[2]) for hit in part_hits if hit[2])
        # A part that only does status (e.g. Deadly Poison Spray's) is its main animation's windows,
        # each hit one in order (approximate: its projectiles' or clouds' rows have no attack)
        status_only = not wanted
        # Matched by motion value alone where the hits' flat attack doesn't match the animations'
        # rows' (e.g. Great-Serpent Hunt's: the rows' 100 physical isn't in its hits)
        loose = False

        def key(signature):
            return signature[0] if loose and not stance_only and signature is not None else signature

        def signatures_of(anim_id):
            if stance_only:
                return [stance for _, stance, _ in stance_hits[anim_id]]
            return [key(signature) for signature in animation_hits[anim_id][0]]

        def windows_of(anim_id):
            if status_only:
                return [
                    (start, None, None)
                    for start in sorted(start for start, *_ in animations.get_windows(number, anim_id) or [])
                ]
            return stance_hits[anim_id] if stance_only else window_hits[anim_id]

        def starts_of(anim_id):
            if status_only:
                return sorted({start for start, _, _ in windows_of(anim_id)})
            if stance_only:
                return sorted({start for start, _, _ in stance_hits[anim_id]})
            return animation_hits[anim_id][1]

        def release_of(anim_id):
            """
            @returns for an uncharged version's animation (the one after its charged one), when it
            starts in the charged one: its charging window, SKILL_CHARGING_LAG later (or None)
            """
            charged = anim_id - 1
            if (
                charged not in window_hits
                or animations.get_effect_start([number], anim_id, SKILL_CHARGING_SPEFFECT) is not None
            ):
                return None
            charging = animations.get_effect_start([number], charged, SKILL_CHARGING_SPEFFECT)
            return None if charging is None else animations.to_real_time(number, charged, charging) + SKILL_CHARGING_LAG

        def before_release(anim_id, stance=False):
            """
            @returns an uncharged version's hits in its charged animation before it's released (e.g.
            Kowtower's Resentment's first swing, Thundercloud Form's first lightning), each (time from
            the release, signature or stance, projectile). The release is from the press, so a hit's
            time in the charged animation takes the press's delay too (Thundercloud Form's first
            lightning 64 frames after a tapped L2, as charged; er-logger, log 2026-11-28 21-18-55)
            """
            release = release_of(anim_id)
            if release is None or status_only:
                return []
            charged = anim_id - 1
            return [
                (round(when - release, 3), signature, bullet)
                for start, signature, bullet in (stance_hits if stance else window_hits)[charged]
                if (when := animations.to_real_time(number, charged, start) + STEP_START_DELAY) < release
            ]

        best = None
        # (or else any, for a bow's skill: the Lion Greatbow's Radahn's Rain is only in 44560; or for
        # one weapon's own, before matching loosely: the Shield of Night's Revenge of the Night guard
        # counter is 40101, its bigger bullet, not range 0's 40000, the plain one's; tested in game,
        # it's L2 after blocking a hit, and hits 46 and 47 frames after it, as 40101's 0.733 s says;
        # 56 after blocking a bigger hit that pushed the player back, its effect starting 4 frames
        # later: presumably that block reaction's own animation, longer, cancels into skills later)
        any_range = variation in BOW_AMMO_VARIATIONS.values() or one_weapon
        for loose in [False, True] if not stance_only else [False]:
            wanted_keys = wanted if stance_only else Counter({key(signature): 0 for signature in wanted})
            if not stance_only:
                for signature, count in wanted.items():
                    wanted_keys[key(signature)] += count
            for wanted_range in dict.fromkeys([skill_range, 0, *([None] if any_range else [])]):
                for anim_id in sorted(animation_hits):
                    if wanted_range is not None and range_of(anim_id) != wanted_range:
                        continue
                    if status_only:
                        # The range's first animation with windows
                        if windows_of(anim_id) and anim_id % 10 == 0:
                            best = (1, anim_id)
                            break
                        continue
                    early = [] if stance_only else [key(signature) for _, signature, _ in before_release(anim_id)]
                    score = sum((Counter(signatures_of(anim_id) + early) & wanted_keys).values())
                    if score and (best is None or score > best[0]):
                        best = (score, anim_id)
                if best:
                    break
            if best:
                break
        if not best and name in UNWINDOWED_SKILLS and not label:
            first = [anim for anim in sorted(animation_hits) if anim % 10 == 0]
            best = (0, next((anim for anim in first if range_of(anim) == skill_range), first[0]))
            loose = False
        if not best:
            # Measured instead, where its hits can't be matched to its animations (LOOP_FITS)
            fit = LOOP_FITS.get((name, label))
            return fit and {
                "hits": [round(time, 3) for time in fit["hits"]],
                "loop": round(fit["loop"], 3),
                **({"opening": round(fit["opening"], 3)} if "opening" in fit else {}),
            }
        anim_id = best[1]
        # Its animations, each with when it starts (ANIMATION_SEQUENCES), the last one's cancels
        # counting
        segments = [(anim_id, 0.0)]
        sequence = ANIMATION_SEQUENCES.get((name, label)) or (
            ANIMATION_SEQUENCES.get(name) if not label else None
        )
        if sequence:
            segments = sequence
            anim_id = segments[-1][0]
        offset = segments[-1][1]

        def real(time):
            return round(animations.to_real_time(number, anim_id, time) + offset, 3)

        # Each animation is cut off where the next starts (e.g. Black Flame Tornado's start, before its
        # loops, when tapped)
        ends = [next_start for _, next_start in segments[1:]] + [None]

        def in_segment(i, time):
            segment, segment_start = segments[i]
            when = round(animations.to_real_time(number, segment, time) + segment_start, 3)
            return when if ends[i] is None or when < ends[i] else None

        starts = starts_of(anim_id)
        all_hits = [
            (when, signature, bullet)
            for i, (segment, _) in enumerate(segments)
            for start, signature, bullet in windows_of(segment)
            if (when := in_segment(i, start)) is not None
        ]
        if len(segments) == 1:
            all_hits += before_release(anim_id)
        all_hits.sort(key=lambda hit: hit[0])
        timing = {
            "hits": sorted(
                {
                    when
                    for i, (segment, _) in enumerate(segments)
                    for start in starts_of(segment)
                    if (when := in_segment(i, start)) is not None
                }
                | ({time for time, _, _ in before_release(anim_id)} if len(segments) == 1 and not stance_only else set())
            )
        }
        # Each of the part's hits' own time, in order: its window's (the first of its kind not taken
        # yet), or a projectile's again after it can hit the same target again (dmgHitRecordLifeTime),
        # or a measured one (HIT_TIME_FITS). Projectiles' are approximate: when they're created, not
        # when they reach the target
        # (and the stance-only windows', for hits that only do stance)
        all_stance_hits = sorted(
            [
                (when, stance, bullet)
                for i, (segment, _) in enumerate(segments)
                for start, stance, bullet in stance_hits[segment]
                if (when := in_segment(i, start)) is not None
            ]
            + (before_release(anim_id, stance=True) if len(segments) == 1 else [])
        )
        stance_taken = set()
        hit_times = []
        # and when each one's window starts in the animation (a projectile's when it's created)
        window_times = []
        approximate = []
        taken = set()
        last = {}
        fits = HIT_TIME_FITS.get((name, label, weapon), HIT_TIME_FITS.get((name, label), []))
        for i, hit in enumerate(part_hits):
            signature = (
                None
                if status_only
                else round(hit[2])
                if stance_only
                else key(
                    hit_signature(
                        hit[0] if isinstance(hit[0], list) else [hit[0]],
                        (hit[4].get("flat") if len(hit) > 4 else None) or [0] * 5,
                    )
                )
            )
            index = next(
                (
                    j
                    for j, (_, other, _) in enumerate(all_hits)
                    if j not in taken and (other if stance_only or status_only else key(other)) == signature
                ),
                None,
            )
            # or else a window with its motion value, whose row's flat attack the hit doesn't get (a
            # weapon hit's fixed flat attack, e.g. The Queen's Black Flame's first swing's 60 fire)
            if index is None and not stance_only and not status_only and signature[0]:
                index = next(
                    (
                        j
                        for j, (_, other, _) in enumerate(all_hits)
                        if j not in taken and other[0] == signature[0]
                    ),
                    None,
                )
            time = None
            bullet = None
            if index is not None:
                taken.add(index)
                time, _, bullet = all_hits[index]
                window_times.append(time)
            elif (
                not stance_only
                and not status_only
                and signature == key(hit_signature([0], [0] * 5))
                and hit[2]
                and (
                    stance_index := next(
                        (
                            j
                            for j, (_, stance, _) in enumerate(all_stance_hits)
                            if j not in stance_taken and stance == round(hit[2])
                        ),
                        None,
                    )
                )
                is not None
            ):
                # A hit that only does stance (and status), by its stance (e.g. Claw Flick's first, 200)
                stance_taken.add(stance_index)
                time, _, bullet = all_stance_hits[stance_index]
                window_times.append(time)
            elif signature in last and last[signature][1]:
                previous, bullet = last[signature]
                again = float(bullet.get("dmgHitRecordLifeTime") or 0)
                time = round(previous + again, 3) if again > 0 else None
            if i < len(fits) and fits[i] is not None:
                time = round(fits[i], 3)
            if time is not None:
                last[signature] = (time, bullet)
                projectile = bullet is not None or (name, label) in PROJECTILE_HIT_TIMES
                measured = MEASURED_HIT_TIMES.get((name, label), ())
                if projectile and measured != ALL_HITS and i not in measured:
                    approximate.append(i)
            hit_times.append(time)
        if any(time is not None for time in hit_times) and hit_times != timing["hits"]:
            timing["hitTimes"] = hit_times
        if approximate:
            timing["approximate"] = approximate
        # A leap's hits are on landing, a measured time after the press, and some skills are readied
        # first
        if name in LANDING_TIMES or name in READY_TIMES:
            start = LANDING_TIMES.get(name) or READY_TIMES[name]
            timing = {"start": round(start, 3), **timing}
        # An uncharged version starts once its charged one's charging window opens
        charged = anim_id - 1
        charging = (
            animations.get_effect_start([number], charged, SKILL_CHARGING_SPEFFECT)
            if charged in file[0]
            and len(segments) == 1
            and animations.get_effect_start([number], anim_id, SKILL_CHARGING_SPEFFECT) is None
            else None
        )
        if charging is not None:
            # (an R2 pressed in a stance, like Muleta's, lags like a tapped R2: see SKILL_CHARGING_LAG)
            lag = CHARGING_LAG if label.startswith("R2") else SKILL_CHARGING_LAG
            timing = {
                "start": round(animations.to_real_time(number, charged, charging) + lag, 3),
                **timing,
            }
        # Its stamina costs: its windows' behaviors' (before the weapon's staminaConsumptionRate,
        # after which each is rounded down), like attacks' (e.g. Lion's Claw's 45, matching the
        # sheet's StaminaCost)
        # (a bow's arrows fired from several points at once cost once: Fan Shot's 881, from 7;
        # assumed, untested)
        bow = variation in BOW_AMMO_VARIATIONS.values()

        def segment_windows(i, segment):
            windows = [
                (start, judge, event_type, index)
                for start, _, judge, event_type, index, *_ in animations.get_windows(number, segment) or ()
            ]
            if bow:
                windows = list({window[:2]: window for window in windows}.values())
            return [window for window in windows if in_segment(i, window[0]) is not None]

        stamina = [
            cost
            for i, (segment, _) in enumerate(segments)
            for cost in get_windows_stamina(behaviors, variation, segment_windows(i, segment))
        ]
        # (and an uncharged version's windows in its charged animation before it's released)
        release = release_of(anim_id) if len(segments) == 1 else None
        if release is not None:
            stamina += get_windows_stamina(
                behaviors,
                variation,
                [
                    (start, judge, event_type, index)
                    for start, _, judge, event_type, index, *_ in animations.get_windows(number, anim_id - 1) or []
                    if animations.to_real_time(number, anim_id - 1, start) + STEP_START_DELAY < release
                ],
            )
        stamina = STAMINA_FITS.get((name, label), stamina)
        if stamina:
            timing["stamina"] = stamina
        cancels = get_l2_cancels(animations.get_cancels(number, anim_id), quick_l2)
        for cancel in ["L2", "R1", "R2", "rightHandAttack", "roll", "block", "move"]:
            if cancel in cancels:
                timing[cancel] = real(cancels[cancel])
        # Rolling before the last hit skips it, so the roll is the first time a roll window is open
        # once the last hit's window starts (tested in game: Black Flame Tornado's release has one
        # before its finisher, 111 frames after a tapped L2, and the next after it, 192). A
        # projectile's is when it's created, not when it lands (rolling doesn't stop it). Not for
        # loops, which are rolled out of between passes (e.g. Wild Strikes'). A loop is one animation's:
        # a sequence's (ANIMATION_SEQUENCES) cuts off its first animation's "Loop" hits, e.g. Sea of
        # Magma's tapped, which goes on to its final lash without its start's second
        looping = (
            any(len(hit) > 4 and hit[4].get("kind") == "Loop" for hit in part_hits)
            and len(starts) > 1
            and len(segments) == 1
        )
        last_hit = max(window_times, default=None)
        roll_windows = animations.get_cancel_windows(number, anim_id).get("roll", [])
        if not looping and last_hit is not None and "roll" in timing and timing["roll"] < last_hit:
            after = [
                max(real(start), last_hit) for start, end in roll_windows if real(end) > last_hit
            ]
            if after:
                timing["roll"] = round(min(after), 3)
            # and the earlier roll-outs, between its first hit and its last, which skip the hits
            # after them (shown on the hit before)
            first_hit = min([*window_times, *timing["hits"]])
            early_rolls = sorted(
                {round(real(start), 3) for start, _ in roll_windows if first_hit <= real(start) < last_hit}
            )
            if early_rolls:
                timing["earlyRolls"] = early_rolls
                # A window still open after the last hit (e.g. Euporia Vortex Luster Tier 2's, open to
                # its end) is the same roll as the one after it, so only its start is shown
                if any(first_hit <= real(start) < last_hit < real(end) for start, end in roll_windows):
                    timing["earlyRollStaysOpen"] = True
        for cancel, time in CANCEL_FITS.get((name, label), {}).items():
            timing[cancel] = [round(t, 3) for t in time] if isinstance(time, list) else round(time, 3)
        if (name, label) in LOOP_FITS:
            fit = LOOP_FITS[(name, label)]
            return {
                "hits": [round(time, 3) for time in fit["hits"]],
                "loop": round(fit["loop"], 3),
                **({"opening": round(fit["opening"], 3)} if "opening" in fit else {}),
                # (an opening's own stamina isn't separated from its passes' in the animations, so
                # neither is given unless measured)
                **({"stamina": timing["stamina"]} if "stamina" in timing and "openingHits" not in fit else {}),
                **{key: fit[key] for key in ["stamina", "openingStamina"] if key in fit},
                **(
                    {
                        "openingHits": [round(time, 3) for time in fit["openingHits"]],
                        "loopFrom": fit["loopFrom"],
                        # (its opening's rolls)
                        **{key: timing[key] for key in ["roll", "earlyRolls", "earlyRollStaysOpen"] if key in timing},
                    }
                    if "openingHits" in fit
                    else {}
                ),
            }
        if looping:
            # Evenly spaced hits, looping: each pass is as many of their gaps as hits
            gaps = (real(starts[-1]) - real(starts[0])) / (len(starts) - 1)  # (one animation)
            timing["loop"] = round(gaps * len(starts), 3)
            # Its opening: the animation before it without hits, until a right hand attack can start
            # (it goes on to the loop then: tested in game, Wild Strikes' first hit)
            opening = [
                other
                for other, (signatures, _) in animation_hits.items()
                if not signatures and range_of(other) == range_of(anim_id) and other < anim_id
            ]
            opening_cancels = animations.get_cancels(number, max(opening)) if opening else {}
            if "rightHandAttack" in opening_cancels:
                timing["opening"] = round(
                    animations.to_real_time(
                        number, max(opening), opening_cancels["rightHandAttack"]
                    ),
                    3,
                )
        return timing

    # Each part's key: its label, and a follow-up for one or two handing only its hands too (e.g.
    # War Cry's "R2 #1|2h"), since their hits differ
    parts = [("", "", hits["main"], None)] if hits["main"] else []
    parts += [
        (
            f"{follow_up['label']}|{follow_up['hands']}" if follow_up.get("hands") else follow_up["label"],
            follow_up["label"],
            follow_up["hits"],
            follow_up.get("hands"),
        )
        for follow_up in hits["followUps"]
        # (an early release is timed from its parts', below)
        if follow_up["label"] not in EARLY_RELEASES.get(name, {})
    ]
    ranges = sorted({range_of(anim_id) for anim_id in animation_hits}) or [0]
    # Follow-ups that are the weapon's R2s with the skill's buff (none of the skill's animations'
    # hits match theirs), from the weapon's moveset
    unmatched = [
        part
        for part in parts
        if part[1]
        and not (name in STANCE_STEPS and part[1] == "#1")
        and not any(animation_hits and part_timing(part[1], part[2], r) for r in ranges)
    ]
    moveset_timings = (
        get_moveset_timings(steps, [number, *weapon_files], variation, unmatched, behaviors, bullets)
        if unmatched and weapon_files
        else {}
    )
    def stance_step_timing(skill_range):
        """@returns a STANCE_STEPS step's timing: no hits, and its animation's cancels"""
        stance = STANCE_STEPS[name]
        if animations.get_windows(number, stance + skill_range) is not None:
            stance += skill_range
        cancels = get_l2_cancels(animations.get_cancels(number, stance), quick_l2)
        return {
            "hits": [],
            **{
                cancel: round(animations.to_real_time(number, stance, cancels[cancel]), 3)
                for cancel in ["L2", "R1", "R2", "rightHandAttack", "roll", "block", "move"]
                if cancel in cancels
            },
        }

    result = {}
    for skill_range in ranges:
        by_part = {}
        for key, label, part_hits, hands in parts:
            if name in STANCE_STEPS and label == "#1":
                by_part[key] = stance_step_timing(skill_range)
                continue
            timing = part_timing(label, part_hits, skill_range) if animation_hits else None
            timing = timing or moveset_timings.get(key)
            if timing:
                by_part[key] = timing
        # An early release (EARLY_RELEASES): the charged follow-up's first hits, then the other's
        # hits and cancels from when it starts
        for label, (charged, count, then, delay) in EARLY_RELEASES.get(name, {}).items():
            first, second = by_part.get(charged), by_part.get(then)
            if not first or not second:
                continue
            first_times = first.get("hitTimes", first["hits"])[:count]
            second_times = [
                round(delay + time, 3) for time in second.get("hitTimes", second["hits"]) if time is not None
            ]
            by_part[label] = {
                "hits": sorted({*first_times, *second_times}),
                "hitTimes": [*first_times, *second_times],
                "stamina": [*first["stamina"][:count], *second["stamina"]],
                **{
                    cancel: round(delay + time, 3)
                    for cancel, time in second.items()
                    if cancel not in ("start", "hits", "hitTimes", "stamina")
                },
            }
        # A stance's first attacks start after the stance (STANCE_OPENINGS), the range's own if it has
        # one (e.g. Stamp's 40200 for colossal weapons)
        if name in STANCE_OPENINGS:
            stance, firsts = STANCE_OPENINGS[name]
            if animations.get_windows(number, stance + skill_range) is not None:
                stance += skill_range
            stance_cancels = animations.get_cancels(number, stance)
            # (and its stamina, before theirs: tested in game, er-logger 2026-11-28 15-07-00, Dynast's
            # Finesse's backstep costs 17, its 15 at the Bloody Helice's 1.17 rate, then the thrust 29)
            stance_stamina = get_windows_stamina(
                behaviors,
                variation,
                [
                    (start, judge, event_type, index)
                    for start, _, judge, event_type, index, *_ in animations.get_windows(number, stance) or ()
                ],
            )
            for first in firsts:
                button = "R1" if first.startswith("R1") else "R2"
                cancel = stance_cancels.get(button, stance_cancels.get("rightHandAttack"))
                if first in by_part and cancel is not None:
                    if stance_stamina and (name, first) not in STANCE_ONCE:
                        by_part[first] = {
                            **by_part[first],
                            "stamina": stance_stamina + by_part[first].get("stamina", []),
                        }
                    stance_time = STEP_START_DELAY + animations.to_real_time(number, stance, cancel)
                    by_part[first] = (
                        {**by_part[first], "opening": round(stance_time, 3)}
                        if (name, first) in STANCE_ONCE
                        else {
                            **by_part[first],
                            "start": round(
                                stance_time + by_part[first].get("start", STEP_START_DELAY), 3
                            ),
                        }
                    )
        # With Rellana's Cameo, the stance's first attacks wait for its bonus (STANCE_HOLD_SPEFFECT)
        if name in STANCE_SKILLS:
            stance, hold = STANCE_HOLD_ANIMATIONS
            if animations.get_windows(number, stance + skill_range) is not None:
                stance, hold = stance + skill_range, hold + skill_range
            length = animations.get_length(number, stance)
            in_stance = animations.get_effect_start([number], stance, STANCE_HOLD_SPEFFECT)
            in_hold = animations.get_effect_end([number], hold, STANCE_HOLD_SPEFFECT)
            ready = (
                animations.to_real_time(
                    number,
                    stance,
                    min(
                        animations.get_effect_end([number], stance, STANCE_HOLD_SPEFFECT),
                        length if length is not None else float("inf"),
                    ),
                )
                if in_stance is not None and (length is None or in_stance < length)
                else animations.to_real_time(number, stance, length)
                + animations.to_real_time(number, hold, in_hold)
                if length is not None and in_hold is not None
                else None
            )
            if ready is not None:
                ready += STEP_START_DELAY + STANCE_HOLD_BONUS_DELAY
                for first in STANCE_OPENINGS[name][1] if name in STANCE_OPENINGS else list(by_part):
                    part = by_part.get(first)
                    if not part or "loop" in part:
                        continue
                    # When its first animation starts (which ends the hold), from L2: after a
                    # chain's stance opening if it has one, not after a tapped R2's charging (whose
                    # charge animation already ends it: Muleta's R2 #1, 40070 then 40071)
                    start = (
                        part["opening"] + STEP_START_DELAY
                        if "opening" in part
                        else part.get("start", STEP_START_DELAY)
                    )
                    if ready - start > 0.5 / 60:
                        by_part[first] = {**part, "holdWait": round(ready - start, 3)}
        # Only ranges with their own timings
        if by_part and (skill_range == 0 or by_part != result.get("0")):
            result[str(skill_range)] = by_part
    # For one weapon's own version, a part timed in only one range (e.g. Euporia Vortex's Luster
    # Tiers, only in range 100) is also the default's, so the weapon finds it whatever range it uses
    # (Euporia's twinblade range)
    # (in a fixed order, so the output is the same each run)
    for key in dict.fromkeys(key for by_part in result.values() for key in by_part) if one_weapon else ():
        timed = [by_part[key] for by_part in result.values() if key in by_part]
        if len(timed) == 1 and key not in result.get("0", {}):
            result.setdefault("0", {})[key] = timed[0]
    return result


def main():
    global PROJECT_DIR
    game_dir = sys.argv[1]
    PROJECT_DIR = project_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    data_dir = os.path.join(project_dir, "data")

    gem_names = read_names(game_dir, "GemName")
    skill_names = read_names(game_dir, "ArtsName")
    weapons = read_weapons(game_dir, project_dir)

    # Skills without a name of their own use another's (SwordArtsParam textId), e.g. the Dragon
    # Halberd's Spinning Slash and Shield Strike's Ash of War
    sword_arts = read_csv(os.path.join(project_dir, "data", "SwordArtsParam-vanilla.csv"))
    skill_text_ids = {int(row["id"]): int(row["textId"]) for row in sword_arts}
    # Which file each skill's animations are in (see get_skill_timing)
    skill_animation_types = {int(row["id"]): int(row["swordArtsTypeNew"]) for row in sword_arts}
    skill_speed_types = {int(row["id"]): int(row["artsSpeedType"]) for row in sword_arts}
    # Each Ash of War's skill (SwordArtsParam) by its name
    ash_skill_ids = {}

    # Ashes of War
    ashes = []
    for gem in read_csv(os.path.join(data_dir, "EquipParamGem-vanilla.csv")):
        name = gem_names.get(int(gem["id"]))
        skill_id = int(gem["swordArtsParamId"])
        skill = skill_names.get(skill_id) or skill_names.get(skill_text_ids.get(skill_id))
        if not name or not name.startswith(ASH_PREFIX) or not skill:
            continue
        ash_skill_ids.setdefault(skill, skill_id)
        ashes.append(
            {
                "name": skill,
                "mounts": [t for field, t in MOUNT_FIELDS.items() if gem[f"canMountWep_{field}"] == "1"],
                "affinities": [
                    i for i in range(AFFINITY_COUNT) if gem.get(f"configurableWepAttr{i:02}") == "1"
                ],
            }
        )
    ashes.sort(key=lambda ash: ash["name"])

    # Weapons' built-in skills, and their own physical types for skills' hits, for the app's weapons
    with open(os.path.join(project_dir, "data", "game", "regulation-vanilla-v1.17.js"), encoding="utf-8") as f:
        app_weapons = {weapon["weaponName"] for weapon in json.load(f)["weapons"]}
    weapon_skills = {}
    built_in_skill_ids = {}
    for name, row in weapons.items():
        if name not in app_weapons:
            continue
        skill_id = int(row["swordArtsParamId"])
        skill = skill_names.get(skill_id) or skill_names.get(skill_text_ids.get(skill_id, -1))
        if not skill:
            continue
        skill = SKILL_SHEET_NAMES.get(skill, skill)
        # (a built-in skill's that isn't an Ash of War, for its general version's timing, e.g. Torch
        # Attack's)
        built_in_skill_ids.setdefault(skill, skill_id)
        weapon_skills[name] = {
            "skill": skill,
            "canChange": row["gemMountType"] == "2",
            # Which of a skill's animations it uses (see get_skill_timing)
            "skillRange": get_skill_range(row),
            # Its skills' stamina costs are multiplied by this, like its attacks' (tested in game: Lion's
            # Claw takes more on a Greatsword, 1.135, than on a Short Sword, 0.93)
            **(
                {"staminaRate": float(row["staminaConsumptionRate"])}
                if float(row["staminaConsumptionRate"]) != 1
                else {}
            ),
            # Its critical hits' attack is multiplied by this (its Critical stat, 100 + throwAtkRate,
            # over 100), before defenses, every damage type but weapon buffs' (found in eldenring.exe,
            # 2026-11-24; tested in game: Lifesteal Fist on the Hookclaws, Critical 110, 286/334 on
            # the dummy at Str 10 / Dex 99 / Arc 99 in NG)
            **(
                {"criticalRate": 1 + float(row["throwAtkRate"]) / 100}
                if float(row["throwAtkRate"] or 0)
                else {}
            ),
            "types": [
                PHYSICAL_TYPES[WEAPON_ATTRIBUTE_TYPES.get(int(row["atkAttribute"]), "standard")],
                PHYSICAL_TYPES[WEAPON_ATTRIBUTE_TYPES.get(int(row["atkAttribute2"]), "standard")],
            ],
        }

    # Projectile ticks' intervals (dmgHitRecordLifeTime)
    # and how long they last (the bullet's life), if known. Several bullets can share an attack: the
    # ones a player behavior fires (or their bullets spawn) come first, since the others are never
    # fired, e.g. Eruption's lava (30000042): 2019 lasts 5s, spawned by its falling globs (tested in
    # game: 5 ticks), and 2015 4s, which nothing spawns
    bullet_list = read_csv(os.path.join(data_dir, "Bullet-vanilla.csv"))
    bullets_by_id = {int(bullet["id"]): bullet for bullet in bullet_list}
    pending = [
        int(row["refId"])
        for row in read_csv(os.path.join(data_dir, "BehaviorParam_PC-vanilla.csv"))
        if row["refType"] == "1"
    ]
    fired = set()
    while pending:
        bullet = bullets_by_id.get(pending.pop())
        if bullet is None or int(bullet["id"]) in fired:
            continue
        fired.add(int(bullet["id"]))
        pending += [int(bullet[field]) for field in ("HitBulletID", "intervalCreateBulletId") if int(bullet[field]) > 0]
    tick_bullets = {}
    for bullet in sorted(bullet_list, key=lambda bullet: int(bullet["id"]) not in fired):
        interval = float(bullet["dmgHitRecordLifeTime"])
        if interval > 0:
            life = float(bullet["life"])
            tick_bullets.setdefault(bullet["atkId_Bullet"], (interval, life if life > 0 else None))

    sp_effects = {
        row["id"]: row for row in read_csv(os.path.join(data_dir, "SpEffectParam-vanilla.csv"))
    }

    # Status buildup hits apply through their own effects: the attack's (AtkParam spEffectId0-4) and,
    # for projectiles, the bullet's (BulletParam spEffectId0-4 of the bullet with the attack), e.g.
    # Blood Blade's 55 and 60 blood loss. Effects with isUseStatusAilmentAtkPowerCorrect get the
    # weapon's status correction ("scaledStatus"), others don't ("status").
    def effects_status(effect_ids, weapon_buff=False, spawned=False, status_rate=None):
        """
        Status buildup from effects, as "scaledStatus" if it gets the weapon's status correction (like
        the weapon's own status) or "status" if it's flat. A weapon buff's (e.g. a skill's own) is
        scaled if it says so (isUseStatusAilmentAtkPowerCorrect). A hit's own effects are scaled
        whatever they say, and the effects they're replaced with aren't (tested in game with 99 in
        every stat: Bloody Slash's 60 blood loss, flag off, is about 85 on a Blood Great Katana +25,
        its ×1.435 Arcane correction; Poison Moth Flight's 1620, replaced with 1622's 250 poison, flag
        on, is 250 on a Poison Longsword +25). Spawned bullets' effects (e.g. lingering clouds) are
        assumed flat. With status_rate (the hit's AtkParam statusAilmentAtkPowerCorrectRate), its own
        effects that say they're scaled are also multiplied by it (tested in game: the Dragon
        Halberd's Spinning Slash projectile, rate 0, applies none of its 80 frost; Blood Blade's slash,
        rate 100, all its 55 blood loss; Bloody Slash's 60, flag off, despite its rate of 0).
        """
        found = {}
        pending = [(effect_id, False) for effect_id in effect_ids]
        seen = set()
        while pending:
            effect_id, replaced = pending.pop()
            effect = sp_effects.get(str(effect_id))
            if not effect or effect_id in seen:
                continue
            seen.add(effect_id)
            # An effect that's replaced by another applies that one's status, e.g. Poison Moth Flight's
            # 1620 by 1622 (250 poison)
            if int(effect["replaceSpEffectId"]) > 0:
                pending.append((int(effect["replaceSpEffectId"]), True))
            if weapon_buff:
                scaled = effect["isUseStatusAilmentAtkPowerCorrect"] == "1"
            else:
                scaled = not replaced and not spawned
            key = "scaledStatus" if scaled else "status"
            rate = (
                status_rate / 100
                if status_rate is not None and not replaced and effect["isUseStatusAilmentAtkPowerCorrect"] == "1"
                else 1
            )
            for status_type, field in STATUS_FIELDS.items():
                buildup = number(effect[field] or 0) * rate
                if buildup > 0:
                    found.setdefault(key, {})
                    found[key][str(status_type)] = found[key].get(str(status_type), 0) + buildup
        return found

    hit_status = {}
    for row in read_csv(os.path.join(data_dir, "AtkParam_Pc-vanilla.csv")):
        status = effects_status(
            (int(row[f"spEffectId{i}"]) for i in range(5)),
            status_rate=float(row["statusAilmentAtkPowerCorrectRate"] or 0),
        )
        if row["id"] in OWN_STATUS_MOTION_ROWS:
            for status_type in status.get("scaledStatus", {}):
                status["scaledStatus"][status_type] *= float(row["statusAilmentAtkPowerCorrectRate_byPoint"] or 0) / 100
        if status:
            hit_status[row["id"]] = status
        # Critical hits (throwFlag 2: a throw's hits, e.g. Lifesteal Fist's confirmed grab) do the
        # weapon's critical damage (its throwAtkRate)
        if row["throwFlag"] == "2":
            hit_status.setdefault(row["id"], {})["critical"] = True
    for bullet in read_csv(os.path.join(data_dir, "Bullet-vanilla.csv")):
        status = effects_status(int(bullet[f"spEffectId{i}"]) for i in range(5))
        if status and bullet["atkId_Bullet"] not in hit_status and bullet["atkId_Bullet"] not in NO_STATUS_ROWS:
            hit_status[bullet["atkId_Bullet"]] = status
    for attack_id, effect_id in SKILL_DAMAGE_EFFECTS.items():
        effect = sp_effects[str(effect_id)]
        hit_status.setdefault(attack_id, {})["damageRates"] = [
            number(effect[f"atkEnemyDmgCorrectRate_{field}"]) for field in ("Physics", "Magic", "Fire", "Thunder", "Dark")
        ]

    # Attacks' subcategories (AtkParam subCategory1-4)
    attack_categories = {
        row["id"]: ROW_CATEGORIES.get(
            row["id"], [int(row[f"subCategory{i}"]) for i in range(1, 5) if int(row[f"subCategory{i}"] or 0)]
        )
        for row in read_csv(os.path.join(data_dir, "AtkParam_Pc-vanilla.csv"))
    }

    # Projectiles' and hits' percentage of max HP damage over time
    hp_damage = {}
    sources = [
        (bullet["atkId_Bullet"], bullet) for bullet in read_csv(os.path.join(data_dir, "Bullet-vanilla.csv"))
    ] + [(row["id"], row) for row in read_csv(os.path.join(data_dir, "AtkParam_Pc-vanilla.csv"))]
    for atk_id, source in sources:
        for i in range(5):
            effect_id = int(source[f"spEffectId{i}"])
            if effect_id in HP_DAMAGE_EFFECTS:
                effect = sp_effects[str(effect_id)]
                # The source's other effects can lower the target's max HP, which the percentage is of
                max_hp_rate = 1.0
                for j in range(5):
                    other = sp_effects.get(source[f"spEffectId{j}"])
                    if other and j != i and float(other["maxHpRate"] or 1) != 1:
                        max_hp_rate *= float(other["maxHpRate"])
                hp_damage.setdefault(
                    atk_id,
                    {
                        "label": HP_DAMAGE_EFFECTS[effect_id],
                        "rate": number(
                            float(effect["changeHpRate"]) * max_hp_rate * HP_DAMAGE_MAX_HP_RATES.get(atk_id, 1)
                        )
                        / 100,
                        "ticks": round(float(effect["effectEndurance"]) / float(effect["motionInterval"])) + 1,
                        "interval": number(effect["motionInterval"]),
                        **({"flat": number(effect["changeHpPoint"])} if number(effect["changeHpPoint"]) else {}),
                        # Scaled by the enemy's hpBurnDamageRate (see build_enemy_data.py)
                        **({"burn": True} if effect["isHpBurnEffect"] == "1" else {}),
                        **({"restarts": True} if effect["spCategory"] == HP_DAMAGE_RESTART_CATEGORY else {}),
                    },
                )
    # Skills' own weapon buffs: flat attack, and status from the effect their hits apply (like a
    # grease's, e.g. Chilling Mist's 60 frost), scaled by the hit's status motion value
    skill_buffs = {}
    for skill, effect_id in SKILL_BUFFS.items():
        effect = sp_effects[str(effect_id)]
        skill_buffs[skill] = {
            "flat": [number(effect[field]) for field in BUFF_ATTACK_FIELDS],
            "status": effects_status([int(effect["atkOccurrenceSpEffectId"])], weapon_buff=True),
        }
        if skill in SKILL_BUFF_STATUS:
            for status in skill_buffs[skill]["status"].values():
                status.update({str(k): v for k, v in SKILL_BUFF_STATUS[skill].items() if str(k) in status})

    # Bullets each sheet row's bullets spawn (HitBulletID, intervalCreateBulletId) that apply status
    # but have no row of their own, e.g. Chilling Mist's lingering cloud (Bullet 2411: 120 frost
    # every 0.7s for 4s): status-only hits after the row's, ticks if they can hit again
    # (dmgHitRecordLifeTime). Several rows can spawn the same one (e.g. Hoarfrost Stomp's), counted
    # once.
    sheet_attacks = {row["AtkId"] for row in read_csv(os.path.join(project_dir, "data", "sheets", "mv", "AshesOfWarAttackData.csv"))}
    bullets = {row["id"]: row for row in read_csv(os.path.join(data_dir, "Bullet-vanilla.csv"))}
    bullets_by_attack = {}
    for bullet in bullets.values():
        bullets_by_attack.setdefault(bullet["atkId_Bullet"], []).append(bullet)
    # A Bullet row's own physical type (atkAttribute, 254 for its AtkParam row's) replaces its AtkParam
    # row's. Tested in game: Storm Stomp's bullet (AtkParam 30300870, standard; Bullet 2280, slash)
    # takes slash's negation (140 on Tree Sentinel, 35% slash, 10% standard; 231, stance 10, on the
    # training dummy with negations set per type, Quality Longsword +25 one and two handed), and Beast's Roar's
    # (30000841, strike; Bullet 2800, standard) did 619 on the training dummy with negations set per
    # type (strike would be 743), while Storm Blade's (both standard) took standard's. Only used when
    # every Bullet row with the attack agrees: Wave of Destruction's 303400605 (standard) is also
    # Bullet 2273's (slash), but its bullets 3006-3019 (254) are standard and did 1424 there as
    # calculated (log 2026-11-26 14-48-38).
    bullet_types = {}
    for attack_id, rows in bullets_by_attack.items():
        attributes = {int(bullet["atkAttribute"]) for bullet in rows}
        if len(attributes) == 1 and (attribute := attributes.pop()) in WEAPON_ATTRIBUTE_TYPES:
            bullet_types[attack_id] = WEAPON_ATTRIBUTE_TYPES[attribute]
    spawned_status = {}
    for attack_id in sheet_attacks:
        for bullet in bullets_by_attack.get(attack_id, []):
            for field in ("HitBulletID", "intervalCreateBulletId"):
                child = bullets.get(bullet[field])
                # Only bullets with a shared attack that does nothing itself (AtkParam ids below
                # 1000, e.g. 20 for the mists' clouds); a skill's own attack the sheet leaves out
                # doesn't apply its status (tested in game: Divine Beast Frost Stomp's shatter spawns
                # 600000200 with 110 frost, but the skill only builds up 140, its two hits' 70 each)
                if not child or child["atkId_Bullet"] in sheet_attacks or int(child["atkId_Bullet"]) >= 1000:
                    continue
                status = effects_status((int(child[f"spEffectId{i}"]) for i in range(5)), spawned=True)
                if status:
                    interval = float(child["dmgHitRecordLifeTime"])
                    details = (
                        {
                            **status,
                            "kind": "Lingering",
                            "tick": True,
                            "tickInterval": interval,
                            "tickDuration": float(child["life"]),
                            # Its first tick waits an interval, since the bullet that spawned it
                            # just hit (tested in game: Poisonous Mist's cloud ticks 5 times in its
                            # 4s, 720 poison in all on a Longsword +25)
                            "tickDelay": interval,
                        }
                        if interval > 0
                        else {**status, "kind": "Bullet"}
                    )
                    spawned_status.setdefault(attack_id, []).append([0, 0, 0, 0, details])

    # Skills' hits
    known_skills = sorted({normalize(s): s for s in skill_names.values() if s}.items(), key=lambda x: -len(x[0]))
    skills = {}
    unmatched = set()
    sheet_rows = read_csv(os.path.join(project_dir, "data", "sheets", "mv", "AshesOfWarAttackData.csv"))
    rows_by_id = {row["AtkId"]: row for row in sheet_rows}
    sheet_rows = [
        {**rows_by_id[ROW_FITS[row["AtkId"]]], "Name": row["Name"], "AtkId": row["AtkId"]}
        if row["AtkId"] in ROW_FITS
        else row
        for row in sheet_rows
    ]
    for row in sheet_rows + [{**sheet_rows[0], **extra} for extra in EXTRA_SHEET_ROWS]:
        if row["AtkId"] in ROW_NAMES:
            row = {**row, "Name": ROW_NAMES[row["AtkId"]]}
        name = row["Name"]
        if not name or re.search(r"\((lacking fp|far)\)", name, re.I):
            continue
        prefix = re.match(r"\[([^\]]+)\] (.*)", name)
        weapon_class, body = (prefix.group(1), prefix.group(2)) if prefix else (None, name)
        version = None
        if weapon_class and weapon_class not in CLASS_TYPES:
            version, weapon_class = weapon_class, None
        normalized_body = normalize(body)
        match = next((s for key, s in known_skills if normalized_body.startswith(key)), None)
        if not match:
            unmatched.add(body)
            continue
        if version and match in DEFAULT_VERSIONS:
            if version != DEFAULT_VERSIONS[match]:
                continue
            version = None
        # The rest of the name, after as many characters as the skill name has
        key = normalize(match)
        consumed = 0
        index = 0
        while consumed < len(key) and index < len(body):
            if normalize(body[index]) or body[index] == " ":
                consumed += len(normalize(body[index]) or " ")
            index += 1
        # Punctuation that ends the skill's name, e.g. "Stamp (Upward Cut)"
        while index < len(body) and body[index] in ")!'":
            index += 1
        label, hands = parse_rest(body[index:])
        if row["AtkId"] in ROW_FOLLOW_UPS:
            label = ROW_FOLLOW_UPS[row["AtkId"]]
        if version:
            label = f"{version} {label}" if label else version
        label = KEPT_FOLLOW_UPS.get(match, {}).get(label, label)
        # Releasing a charged skill early just does fewer of its hits, so it's left out
        if label in DROPPED_FOLLOW_UPS:
            continue
        # Lightning that spreads through water only hits a target standing in it (tested in game:
        # Lightning Slash on a Longsword +25 does 96, 921, and 554, without its water AoE)
        if "Water AoE" in name:
            continue
        # A partly charged attack is between the uncharged and fully charged ones, so it's left out
        if "(Partial)" in name:
            continue
        repeats = NAME_REPEATS.get(name, ROW_REPEATS.get(row["AtkId"], 1))
        hit = parse_hit(row, tick_bullets, hp_damage, attack_categories, hit_status, bullet_types)
        if hit is None or not repeats:
            continue
        # How much of a weapon buff's flat attack the hit gets (AtkParam
        # spEffectAtkPowerCorrectRate_byPoint), e.g. none for Blood Blade's slash (tested in game)
        buff_motion_value = number(row["Weapon Buff MV"] or 100)
        if buff_motion_value != 100:
            if len(hit) < 5:
                hit.append({})
            hit[4]["buffMotionValue"] = buff_motion_value
        # The skill's weapon hits get its weapon buff. A projectile with its own fixed attack takes the
        # buff's flat attack in place of its own instead: the Dragon Halberd's does 317 with its 160
        # lightning buff, as if 160 rather than its 149 lightning (tested in game with 99 Strength and
        # Dexterity: the same with 99 or 10 Intelligence and Faith, which its lightning is flagged to
        # scale with but the weapon has none of; 452 if the buff were added). A projectile whose flat
        # attack is added to the weapon's gets the buff's flat attack too, but not its status: the
        # Spirit Sword's Rancor Slash spirits do 199 with its 20 magic, 182 without, and no frost
        # (tested in game: 995 for all 5)
        buff = skill_buffs.get((match, row["Unique Skill Weapon"])) or skill_buffs.get(match)
        if buff and len(hit) > 4 and hit[4].get("fixed"):
            hit[4]["flat"] = [b or f for f, b in zip(hit[4]["flat"], buff["flat"])]
        elif buff and (
            any(v for v in ([hit[0]] if not isinstance(hit[0], list) else hit[0]))
            or (len(hit) > 4 and any(hit[4].get("flat", [])))
        ):
            if len(hit) < 5:
                hit.append({})
            if any(buff["flat"]):
                hit[4]["buff"] = buff["flat"]
            weapon_hit = any(v for v in ([hit[0]] if not isinstance(hit[0], list) else hit[0]))
            for key, status in (buff["status"] if weapon_hit else {}).items():
                for status_type, buildup in status.items():
                    total = hit[4].setdefault(key, {})
                    # Scaled by the hit's status motion value and its share of the buff (tested in
                    # game: Rancor Slash's 80 frost is about 45 on its slashes, 75% of each, and 80
                    # on its follow-up, 170 for all three)
                    total[status_type] = (
                        total.get(status_type, 0) + buildup * hit[1] / 100 * buff_motion_value / 100
                    )
        spawned = [] if match in NO_SPAWNED_STATUS else spawned_status.get(row["AtkId"], [])
        if row["AtkId"] in SKILL_CLOUDS:
            cloud = [0, 100, 0, 0, {"kind": "Cloud", **effects_status([SKILL_CLOUDS[row["AtkId"]]])}]
            spawned = [*spawned, cloud]

        skill = skills.setdefault(match, {"generic": None, "classes": {}, "unique": {}})
        if row["Unique Skill Weapon"]:
            hits = skill["unique"].setdefault(row["Unique Skill Weapon"], {"main": [], "followUps": []})
        elif weapon_class:
            hits = skill["classes"].setdefault(str(CLASS_TYPES[weapon_class]), {"main": [], "followUps": []})
        else:
            if skill["generic"] is None:
                skill["generic"] = {"main": [], "followUps": []}
            hits = skill["generic"]
        if label is None:
            hits["main"] += [copy.deepcopy(hit) for _ in range(repeats)]
            add_spawned(hits["main"], spawned)
        else:
            follow_up = next(
                (f for f in hits["followUps"] if f["label"] == label and f.get("hands") == hands), None
            )
            if follow_up is None:
                follow_up = {"label": label, **({"hands": hands} if hands else {}), "hits": []}
                hits["followUps"].append(follow_up)
            follow_up["hits"] += [copy.deepcopy(hit) for _ in range(repeats)]
            add_spawned(follow_up["hits"], spawned)

    for name, variants in CHARGE_VARIANTS.items():
        hits = skills[name]["generic"]
        by_kind = {hit[4]["kind"]: hit for hit in hits["main"] if len(hit) > 4 and "kind" in hit[4]}
        hits["followUps"] = [
            {"label": label, "hits": [copy.deepcopy(by_kind[kind]) for kind, count in counts for _ in range(count)]}
            for label, counts in variants.items()
        ]
        hits["main"] = []

    for name, (shared, charged, (plain_label, charged_label)) in SHARED_FOLLOW_UPS.items():
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            by_label = {f["label"]: f["hits"] for f in hits["followUps"]}
            # (#2 is an R2, which #1 goes on to at its R2 cancel: er-logger, the Falx's Revenger's
            # Blade, log 2026-11-28 21-22-14, its R2 32 frames into the uncharged release, 77 after
            # L2, and the Glintstone Kris's dart's R2 82 after L2, log 2026-11-28 17-20-55)
            hits["followUps"] = [
                {"label": f"{plain_label} #1".strip(), "hits": hits["main"]},
                {"label": f"{plain_label} #2".strip(), "hits": by_label[shared], "button": "R2"},
                {"label": f"{charged_label} #1", "hits": by_label[charged]},
                {"label": f"{charged_label} #2", "hits": copy.deepcopy(by_label[shared]), "button": "R2"},
            ]
            hits["main"] = []

    for name in MAIN_IN_VERSIONS:
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            # Uncharged first
            hits["followUps"] = sorted(
                ({**f, "hits": [*copy.deepcopy(hits["main"]), *f["hits"]]} for f in hits["followUps"]),
                key=lambda f: f["label"] != "Uncharged",
            )
            hits["main"] = []

    for name, label in MAIN_LABELS.items():
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            hits["followUps"] = [{"label": label, "hits": hits["main"]}, *hits["followUps"]]
            hits["main"] = []

    for name in CHARGED_COPIES:
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            hits["followUps"].append({"label": "Charged", "hits": copy.deepcopy(hits["main"])})

    charge_levels = dict(CHARGE_LEVELS)
    for name, skill in skills.items():
        versions = [skill["generic"], *skill["classes"].values(), *skill["unique"].values()]
        labels = {f["label"] for hits in filter(None, versions) for f in hits["followUps"]}
        if labels == {"Charged"}:
            charge_levels.setdefault(name, CHARGED_LEVELS)
    for name, (effect_id, label, (plain, bonus), replaces_status) in CONDITIONAL_HP_DAMAGE.items():
        effect = sp_effects[str(effect_id)]
        hp_hit = [
            0,
            0,
            0,
            0,
            {
                "kind": label,
                "hpDamage": {
                    "label": label,
                    "rate": number(effect["changeHpRate"]) / 100,
                    "ticks": round(float(effect["effectEndurance"]) / float(effect["motionInterval"])) + 1,
                    "flat": number(effect["changeHpPoint"]),
                    "interval": number(effect["motionInterval"]),
                    **({"burn": True} if effect["isHpBurnEffect"] == "1" else {}),
                    **({"restarts": True} if effect["spCategory"] == HP_DAMAGE_RESTART_CATEGORY else {}),
                },
            },
        ]
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            # The bonus replaces the status the hit applies otherwise
            bonus_hits = copy.deepcopy(hits["main"])
            if replaces_status:
                for hit in bonus_hits:
                    if len(hit) > 4:
                        hit[4].pop("status", None)
            hits["followUps"] = [
                {"label": plain, "hits": hits["main"]},
                {"label": bonus, "hits": [*bonus_hits, hp_hit]},
                *hits["followUps"],
            ]
            hits["main"] = []

    for name, labels in charge_levels.items():
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            levels = [hits["main"], *(f["hits"] for f in hits["followUps"])]
            hits["followUps"] = [{"label": label, "hits": level} for label, level in zip(labels, levels)]
            hits["main"] = []

    for name, kinds in HIT_ORDER.items():
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            kind_of = lambda hit: hit[4].get("kind") if len(hit) > 4 else None
            hits["main"].sort(key=lambda hit: kinds.index(kind_of(hit)) if kind_of(hit) in kinds else len(kinds))

    for name, merges in MERGED_FOLLOW_UPS.items():
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            merged = []
            for label, (first, second) in merges.items():
                base = next(f for f in hits["followUps"] if f["label"] == first)
                for f in hits["followUps"]:
                    if f["label"] == second:
                        merged.append(
                            {
                                "label": label,
                                **({"hands": f["hands"]} if f.get("hands") else {}),
                                "hits": [*copy.deepcopy(f["hits"]), *copy.deepcopy(base["hits"])],
                            }
                        )
            hits["followUps"] = merged

    for name, copies in COPIED_STEPS.items():
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            by_label = {f["label"]: f for f in hits["followUps"]}
            for label, source in copies.items():
                hits["followUps"].append({**copy.deepcopy(by_label[source]), "label": label})

    for name, releases in EARLY_RELEASES.items():
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            by_label = {f["label"]: f for f in hits["followUps"]}
            for label, (charged, count, then, _) in releases.items():
                released = {
                    "label": label,
                    "hits": copy.deepcopy([*by_label[charged]["hits"][:count], *by_label[then]["hits"]]),
                }
                # (before the fully charged one)
                hits["followUps"].insert(hits["followUps"].index(by_label[charged]), released)

    for name, (kind, label) in KIND_VERSIONS.items():
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            is_kind = lambda hit: len(hit) > 4 and hit[4].get("kind") == kind
            hits["followUps"].append({"label": label, "hits": [hit for hit in hits["main"] if is_kind(hit)]})
            hits["main"] = [hit for hit in hits["main"] if not is_kind(hit)]

    for name, (chain, steps) in MAIN_CHAINS.items():
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):

            def step_label(label):
                if steps is not None:
                    return f"#{steps.index(label) + 2}" if label in steps else None
                return label if re.fullmatch(r"#\d+", label) else None

            # A listed follow-up keeps the button it's done with (e.g. Flame Skewer's #2 is its R2), so
            # the step before goes on to it at that button's cancel
            hits["followUps"] = [{"label": f"{chain} #1".strip(), "hits": hits["main"]}] + [
                {
                    **f,
                    "label": f"{chain} {step_label(f['label'])}".strip(),
                    **({"button": f["label"][:2]} if steps is not None and f["label"][:2] in ("R1", "R2") else {}),
                }
                if step_label(f["label"])
                else f
                for f in hits["followUps"]
            ]
            repeats, repeated_kind = (
                CHAIN_REPEATS[name] if isinstance(CHAIN_REPEATS.get(name), tuple) else (CHAIN_REPEATS.get(name, 1), None)
            )
            repeated = [
                hit
                for hit in hits["main"]
                if repeated_kind is None or (len(hit) > 4 and hit[4].get("kind") == repeated_kind)
            ]
            hits["followUps"][1:1] = [
                {"label": f"{chain} #{step}".strip(), "hits": copy.deepcopy(repeated)}
                for step in range(2, repeats + 1)
            ]
            if name in CHAIN_SPLIT_KINDS:
                kind, split_chain = CHAIN_SPLIT_KINDS[name]
                is_kind = lambda hit: len(hit) > 4 and hit[4].get("kind") == kind
                steps = hits["followUps"]
                hits["followUps"] = [
                    *({**f, "hits": [hit for hit in f["hits"] if not is_kind(hit)]} for f in steps),
                    *(
                        {
                            **f,
                            "label": f"{split_chain} {f['label']}",
                            "hits": [hit for hit in f["hits"] if is_kind(hit)],
                        }
                        for f in steps
                    ),
                ]
            if name in CHAIN_SHARED_KINDS:
                kind, count = CHAIN_SHARED_KINDS[name]
                shared = [hit for hit in hits["main"] if len(hit) > 4 and hit[4].get("kind") == kind]
                if count is not None:
                    shared = [shared[0]] * count
                for follow_up in hits["followUps"][1:]:
                    follow_up["hits"] = [*follow_up["hits"], *copy.deepcopy(shared)]
            hits["main"] = []

    for name in STANCE_STEPS:
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            hits["followUps"] = [{"label": "#1", "hits": []}, {"label": "#2", "hits": hits["main"]}] + hits[
                "followUps"
            ]
            hits["main"] = []

    for name, kinds in MAIN_HIT_KINDS.items():
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            hits["main"] = [
                hit
                for hit in hits["main"]
                if len(hit) > 4 and (hit[4].get("kind") in kinds or hit[4].get("notCounted"))
            ]

    for name, count in MAIN_HIT_COUNTS.items():
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            hits["main"] = hits["main"][:count]

    for name, labels in MERGED_TICKS.items():
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            for follow_up in hits["followUps"]:
                stance = labels.get(follow_up["label"])
                if stance is None:
                    continue
                ticks = [hit for hit in follow_up["hits"] if len(hit) > 4 and hit[4].get("tick")]
                rest = [hit for hit in follow_up["hits"] if hit not in ticks]
                if ticks:
                    merged = copy.deepcopy(ticks[0])
                    merged[4] = {k: v for k, v in merged[4].items() if k not in ("tick", "tickInterval")}
                    merged[4]["stance"] = stance
                    follow_up["hits"] = [merged, *rest]

    for name, (source, hands) in BORROWED_FOLLOW_UPS.items():
        skill = skills.setdefault(name, {"generic": None, "classes": {}, "unique": {}})
        for weapon_type, hits in skills[source]["classes"].items():
            follow_ups = [f for f in hits["followUps"] if f.get("hands") == hands]
            skill["classes"][weapon_type] = {"main": [], "followUps": copy.deepcopy(follow_ups)}

    for name in STANCE_SKILLS:
        versions = [skills[name]["generic"], *skills[name]["classes"].values(), *skills[name]["unique"].values()]
        for hits in filter(None, versions):
            for follow_up in hits["followUps"]:
                for hit in follow_up["hits"]:
                    if len(hit) < 5:
                        hit.append({})
                    hit[4]["categories"] = [*hit[4].get("categories", []), STANCE_ATTACK_CATEGORY]

    # Recasts and versions that repeat the main attack or an earlier follow-up are left out, e.g.
    # Double Slash's "Slow" ones. Follow-ups naming an attack
    # (R2, Charged, ...) are kept even if they repeat one, e.g. War Cry's R2 chain steps, and so are
    # chain steps, e.g. Magma Shower's #2. Skills recast the same way only count one cast (the
    # Fallingstar Beast Jaw's Gravity Bolt).
    for name, skill in skills.items():
        chain = MAIN_CHAINS[name][0] if name in MAIN_CHAINS else None
        versions = [skill["generic"], *skill["classes"].values(), *skill["unique"].values()]
        for hits in filter(None, versions):
            seen = [hits["main"]] if hits["main"] else []
            kept = []
            for follow_up in hits["followUps"]:
                repeat = (
                    follow_up["hits"] in seen
                    and not re.search(
                        r"\b(R[12]|Charged|Uncharged|Running|Jumping|Backstep|Rolling)\b", follow_up["label"]
                    )
                    and not (chain is not None and re.fullmatch(rf"{re.escape(chain)} ?#\d+", follow_up["label"]))
                    and not (name in SHARED_FOLLOW_UPS and re.fullmatch(r".* #\d+", follow_up["label"]))
                )
                if not repeat:
                    seen.append(follow_up["hits"])
                    kept.append(follow_up)
            hits["followUps"] = kept

    # Skills that put their own weapon buff on the weapon, which replaces any other (they share
    # spCategory 162), e.g. a grease
    for name in SKILL_BUFFS:
        if isinstance(name, tuple):
            skills[name[0]]["unique"][name[1]]["weaponBuff"] = True
        elif name in skills:
            skills[name]["weaponBuff"] = True
    for name, note in SKILL_NOTES.items():
        if isinstance(name, tuple):
            skill = skills[name[0]]
            for hits in filter(None, [skill["generic"], *skill["classes"].values(), *skill["unique"].values()]):
                for follow_up in hits["followUps"]:
                    if follow_up["label"] == name[1]:
                        follow_up["note"] = note
        else:
            skills[name]["note"] = note
    # The sheet names some weapons' shared versions together, e.g. "(Nightrider / Chainlink) Flail" for
    # the Flail's, Nightrider Flail's, and Chainlink Flail's Spinning Chain: they go to each weapon with
    # the skill that has no version of its own
    for name, skill in skills.items():
        for shared in [weapon for weapon in skill["unique"] if weapon not in weapon_skills]:
            hits = skill["unique"].pop(shared)
            for weapon, info in weapon_skills.items():
                if info["skill"] == name and weapon not in skill["unique"]:
                    skill["unique"][weapon] = copy.deepcopy(hits)
    for name, merges in MERGED_VERSIONS.items():
        skill = skills[name]
        for hits in filter(None, [skill["generic"], *skill["classes"].values(), *skill["unique"].values()]):
            for first, second in merges:
                hits["followUps"] = [f for f in hits["followUps"] if f["label"] != second]
                for follow_up in hits["followUps"]:
                    if follow_up["label"] == first:
                        follow_up["label"] = f"{first} / {second}"
    for (name, weapon), note in VERSION_NOTES.items():
        skills[name]["unique"][weapon]["note"] = note
    for (name, weapon), stances in LOOP_HIT_ORDERS.items():
        version = skills[name]["generic"] if weapon is None else skills[name]["unique"][weapon]
        by_stance = {hit[2]: hit for hit in version["main"]}
        version["main"] = [copy.deepcopy(by_stance[stance]) for stance in stances]
    for (name, weapon, label), (flat, count) in FOLLOW_UP_BUFFS.items():
        version = skills[name]["unique"][weapon]
        version["weaponBuff"] = True
        for follow_up in version["followUps"]:
            if follow_up["label"] == label:
                for hit in follow_up["hits"][:count]:
                    if len(hit) < 5:
                        hit.append({})
                    hit[4]["buff"] = flat
    for name, label in SKILL_LABELS.items():
        skills[name]["label"] = label

    # Each version's timing, from its skill's animations
    from check_animations import Steps, get_animation_id  # noqa: E402

    steps = Steps(game_dir, project_dir)
    behavior_rows = {
        int(row["id"]): row for row in read_csv(os.path.join(data_dir, "BehaviorParam_PC-vanilla.csv"))
    }
    bullet_rows = {int(row["id"]): row for row in read_csv(os.path.join(data_dir, "Bullet-vanilla.csv"))}
    # Each weapon class's behavior variation (its weapons' share it, in 100s), and its moveset file
    # (most of its weapons')
    class_variations = {}
    class_files = defaultdict(Counter)
    for row in weapons.values():
        class_variations.setdefault(int(row["wepType"]), int(row["behaviorVariationId"]) // 100 * 100)
        if int(row["wepmotionCategory"]):
            class_files[int(row["wepType"])][int(row["wepmotionCategory"])] += 1
    # Bows' skills, which the sheet doesn't have: each fires the ammunition its own way (its
    # animation's projectile behaviors use the ammunition's behavior variation, see
    # BOW_AMMO_VARIATIONS), so a version for each class of bow that can use it
    ash_mounts = {ash["name"]: ash["mounts"] for ash in ashes}
    bow_skills = {
        name: ash_skill_ids[name]
        for name, mounts in ash_mounts.items()
        if name in ash_skill_ids and any(t in BOW_AMMO_VARIATIONS for t in mounts)
    }
    for weapon_name, row in weapons.items():
        if int(row["wepType"]) in BOW_AMMO_VARIATIONS and weapon_name in weapon_skills:
            bow_skills.setdefault(weapon_skills[weapon_name]["skill"], int(row["swordArtsParamId"]))
    for name, skill_id in bow_skills.items():
        if name in skills or skill_id not in skill_animation_types:
            continue
        animation_file = SKILL_ANIMATION_FILE_BASE + skill_animation_types[skill_id]
        # An Ash of War's version for each class of bow it mounts on, and a unique skill's (or a bow's
        # own Ash of War it can't otherwise mount, e.g. the Black Bow's Barrage, a light bows' Ash of
        # War on a bow) for each bow that has it
        mounts = [t for t in ash_mounts.get(name, []) if t in BOW_AMMO_VARIATIONS]
        versions = [("classes", str(t), t) for t in mounts] + [
            ("unique", weapon_name, int(row["wepType"]))
            for weapon_name, row in weapons.items()
            if weapon_name in weapon_skills
            and weapon_skills[weapon_name]["skill"] == name
            and int(row["wepType"]) in BOW_AMMO_VARIATIONS
            and int(row["wepType"]) not in mounts
        ]
        skill = {"generic": None, "classes": {}, "unique": {}}
        for group, key, weapon_type in versions:
            hits = get_bow_skill_hits(
                steps, animation_file, BOW_AMMO_VARIATIONS[weapon_type], behavior_rows, bullet_rows, name
            )
            if not hits:
                continue
            version = {"main": hits, "followUps": []}
            # Ammunition whose rows for the skill differ, by name (e.g. Rancor Shot's 45% status
            # with Bloodbone Arrows, 75% with others: tested in game, 24 blood loss on the Bone Bow)
            ammo_class = BOW_AMMO_CLASSES[weapon_type]
            for ammo_name, ammo_row in weapons.items():
                if int(ammo_row["wepType"]) != ammo_class:
                    continue
                ammo_hits = get_bow_skill_hits(
                    steps,
                    animation_file,
                    int(ammo_row["behaviorVariationId"]),
                    behavior_rows,
                    bullet_rows,
                    name,
                    kind=BOW_AMMO_KINDS[weapon_type],
                )
                if ammo_hits and ammo_hits != hits:
                    version.setdefault("ammo", {})[ammo_name] = ammo_hits
            skill[group][key] = version
        if skill["classes"] or skill["unique"]:
            skills[name] = skill
    for name, skill in skills.items():
        for group, key, hits in [
            ("generic", None, skill["generic"]),
            *(("classes", key, hits) for key, hits in skill["classes"].items()),
            *(("unique", key, hits) for key, hits in skill["unique"].items()),
        ]:
            if not hits:
                continue
            row = weapons.get(key) if group == "unique" else None
            # A weapon's version of an Ash of War that isn't its own skill (e.g. the sheet's Milady
            # Wing Stance: the Milady's own is Impaling Thrust) is the Ash of War's
            own_skill = row and int(row["swordArtsParamId"])
            skill_id = (
                own_skill
                if row and weapon_skills.get(key, {}).get("skill") == name
                else ash_skill_ids.get(name, own_skill or built_in_skill_ids.get(name))
            )
            if skill_id not in skill_animation_types:
                continue
            # A class's version uses its class's behavior variation (e.g. 1400 for curved swords'
            # Wild Strikes), a unique weapon's its own
            # (a bow's skill uses its ammunition's, see BOW_AMMO_VARIATIONS)
            variation = (
                BOW_AMMO_VARIATIONS[int(row["wepType"])]
                if row and int(row["wepType"]) in BOW_AMMO_VARIATIONS
                else int(row["behaviorVariationId"])
                if row
                else BOW_AMMO_VARIATIONS[int(key)]
                if group == "classes" and int(key) in BOW_AMMO_VARIATIONS
                else class_variations.get(int(key), 0)
                if group == "classes"
                # (an Ash of War for one class only uses its class's, e.g. the perfume bottles' Wall of
                # Sparks: its rows are only theirs)
                else class_variations.get(ash_mounts[name][0], 0)
                if len(ash_mounts.get(name, [])) == 1
                else 0
            )
            # The weapon's moveset files, or its class's
            weapon_files = (
                [n for n in (int(row["spAtkcategory"]), int(row["wepmotionCategory"])) if n]
                if row
                else [class_files[int(key)].most_common(1)[0][0]]
                if group == "classes" and class_files.get(int(key))
                else []
            )
            timing = get_skill_timing(
                steps,
                SKILL_ANIMATION_FILE_BASE + skill_animation_types[skill_id],
                variation,
                hits,
                behavior_rows,
                bullet_rows,
                name,
                weapon_files,
                skill_speed_types[skill_id] == QUICK_SKILL_SPEED_TYPE,
                one_weapon=group == "unique",
                weapon=key if group == "unique" else None,
            )
            if timing:
                hits["timing"] = timing
            # The buff's hits on the weapon's own attacks (WEAPON_ATTACK_EXTRA_HITS): by attack and
            # hands, each step's (until the last that has one), when they hit after the step's start
            if name in WEAPON_ATTACK_EXTRA_HITS and row:
                extra = WEAPON_ATTACK_EXTRA_HITS[name]
                anims = steps.animations
                by_attack = {}
                for attack in extra["attacks"]:
                    for hands in ("1h",) if attack.startswith("Powerstance") else ("1h", "2h"):
                        spent = set()
                        step_hits = []
                        for index in range(10):
                            anim_id = get_animation_id(attack, hands, index)
                            if anim_id is None:
                                break
                            if "Jumping" in attack:
                                anim_id += JUMP_PLAYED_OFFSET
                            attack_file, _ = anims.find(weapon_files, anim_id)
                            if attack_file is None:
                                break
                            found = []
                            for start, _, judge, *_ in anims.get_windows(attack_file, anim_id) or []:
                                side, label = extra["judges"].get(judge, (None, None))
                                if side is None or side in spent:
                                    continue
                                spent.add(side)
                                time = round(anims.to_real_time(attack_file, anim_id, start), 3)
                                found.append(
                                    {
                                        "time": time,
                                        "hit": label,
                                        **({"left": True} if side == "left" else {}),
                                    }
                                )
                            step_hits.append(found)
                        while step_hits and not step_hits[-1]:
                            step_hits.pop()
                        if step_hits:
                            by_attack[f"{attack}|{hands}"] = step_hits
                if by_attack:
                    hits["extraHits"] = by_attack
            # Casting a buff again (BUFF_UPKEEP)
            if name in BUFF_UPKEEP:
                cast_file = SKILL_ANIMATION_FILE_BASE + skill_animation_types[skill_id]
                anims = steps.animations
                cast = anims.get_cancels(cast_file, SKILL_ANIMATIONS[0]).get("rightHandAttack")
                if cast is not None:
                    hits["upkeep"] = {
                        "cast": round(
                            STEP_START_DELAY + anims.to_real_time(cast_file, SKILL_ANIMATIONS[0], cast), 3
                        ),
                        "duration": float(sp_effects[str(BUFF_UPKEEP[name])]["effectEndurance"]),
                        # Used again after the weapon's attacks at their quick L2 cancel (flag 103),
                        # or else their normal one (104), like other skills (QUICK_SKILL_SPEED_TYPE)
                        **({"quickL2": True} if skill_speed_types[skill_id] == QUICK_SKILL_SPEED_TYPE else {}),
                    }

    for skill in skills.values():
        if skill["generic"] is None:
            del skill["generic"]
        for group in ["classes", "unique"]:
            if not skill[group]:
                del skill[group]

    out_path = os.path.join(project_dir, "data", "game", "ashes.json")
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(entry_per_line({"ashes": ashes, "weapons": weapon_skills, "skills": skills}))
    print(f"{len(ashes)} ashes, {len(weapon_skills)} weapons, {len(skills)} skills -> {out_path}")
    if unmatched:
        print(f"Warning: no skill for {sorted(unmatched)}")


def entry_per_line(output):
    """
    @returns the output as compact JSON with each top-level section's entries (each ash, weapon and
    skill) on a line of their own, so that git diffs and merges of a rebuild show which skills
    changed instead of one huge line (scripts/diff_data.py shows the changes inside them)
    """
    compact = lambda value: json.dumps(value, separators=(",", ":"), ensure_ascii=False)
    sections = []
    for key, value in output.items():
        if isinstance(value, dict):
            items = [f"{compact(name)}:{compact(entry)}" for name, entry in value.items()]
            sections.append(f"{compact(key)}:{{\n" + ",\n".join(items) + "\n}")
        else:
            sections.append(f"{compact(key)}:[\n" + ",\n".join(compact(entry) for entry in value) + "\n]")
    return "{\n" + ",\n".join(sections) + "\n}\n"


if __name__ == "__main__":
    main()
