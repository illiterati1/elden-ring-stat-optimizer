"""
List the SpEffects enemies' own animations apply that change the HP they lose or the damage they
take: changeHpRate/changeHpPoint (e.g. the Small Flying Dragon's riposted animation takes 6% of
its max HP, SpEffect 10281), damage cut rates, and defPlayerDmgCorrectRate_*. Follows the effects
those apply in turn (replaceSpEffectId, cycleOccurrenceSpEffectId).

Each animation is tagged with what plays it when ThrowParam says so: the player's riposte (31700),
small riposte (31720), large riposte (31750) or backstab (the player's other critical animations).
Riposted and backstabbed enemies play their defAnimId in the 1000000s and 2000000s too (e.g.
2011060); those count as the same.

Usage:
  python3 -I scripts/scan_enemy_anim_effects.py <ELDEN RING Game dir> <Paramdex ER dir> [--all]

Reads every chr/cXXXX-anibnd-dcx-wanibnd/**/cXXXX.tae (anibnds unpacked with WitchyBND) and
data/SpEffectParam-vanilla.csv. Without --all, effects only on the enemy's own idle/move animations
(below 3000) are left out.
"""

import csv
import glob
import os
import struct
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_enemy_data import REGULATION_VERSION, read_param  # noqa: E402
from extract_tae import read_tae  # noqa: E402

SPEFFECT_EVENTS = {66, 67, 331}
RIPOSTES = {31700: "Riposte", 31720: "Small Riposte", 31750: "Large Riposte"}
DATA = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")


def read_sp_effects():
    with open(os.path.join(DATA, "SpEffectParam-vanilla.csv"), encoding="utf-8-sig") as f:
        rows = list(csv.reader(f))
    header = rows[0]
    return {int(row[0]): dict(zip(header, row)) for row in rows[1:]}


def describe(row):
    """@returns what an effect does to the HP or damage taken, or None"""
    parts = []
    for field in ("changeHpRate", "changeHpPoint"):
        if float(row[field]):
            parts.append(f"{field} {row[field]}")
    for field, value in row.items():
        # (flickDamageCutRate is guarding's, bloodDamageRate etc. are buildup)
        damage_field = field.endswith("DamageCutRate") and field != "flickDamageCutRate"
        if (damage_field or field.startswith("defPlayerDmgCorrectRate_")) and float(value) != 1.0:
            parts.append(f"{field} {value}")
    if not parts:
        return None
    return ", ".join(parts) + f" (endurance {row['effectEndurance']}, interval {row['motionInterval']})"


def main():
    game_dir, paramdex_dir = sys.argv[1:3]
    show_all = "--all" in sys.argv
    sp_effects = read_sp_effects()
    _, throws, _ = read_param(
        os.path.join(game_dir, "regulation-bin", "ThrowParam.param"),
        os.path.join(paramdex_dir, "Defs", "ThrowParam.xml"),
        REGULATION_VERSION,
    )
    # (model, defender animation) -> the player's critical attacks that play it
    played_by = defaultdict(set)
    for throw in throws:
        if throw["AtkChrId"] == 0:
            name = RIPOSTES.get(throw["atkAnimId"], f"critical {throw['atkAnimId']}")
            played_by[(throw["DefChrId"], throw["defAnimId"])].add(name)

    def effects_of(effect_id, depth=0):
        """The effect and those it applies in turn, with what each does to HP or damage taken"""
        row = sp_effects.get(effect_id)
        if not row or depth > 3:
            return []
        found = [(effect_id, describe(row))]
        for field in ("replaceSpEffectId", "cycleOccurrenceSpEffectId"):
            if int(row[field]) > 0 and int(row[field]) != effect_id:
                found += effects_of(int(row[field]), depth + 1)
        return found

    chr_dir = os.path.join(game_dir, "chr")
    for path in sorted(glob.glob(os.path.join(chr_dir, "c*-anibnd-dcx-wanibnd", "**", "*.tae"), recursive=True)):
        # The model's folder, e.g. c4500-anibnd-dcx-wanibnd (some have several TAEs, a00.tae etc.)
        folder = os.path.relpath(path, chr_dir).split(os.sep)[0]
        model_name = folder.split("-")[0].split("_")[0]
        if model_name == "c0000" or not model_name[1:].isdigit():
            continue
        model = int(model_name[1:])
        _, animations, data, _, _ = read_tae(path)
        for anim_id, events in sorted(animations.items()):
            if not show_all and anim_id % 1000000 < 3000:
                continue
            for start, end, event_type, params in events:
                if event_type not in SPEFFECT_EVENTS:
                    continue
                effect_id = struct.unpack_from("<i", data, params)[0]
                for found_id, what in effects_of(effect_id):
                    if not what:
                        continue
                    tags = played_by.get((model, anim_id % 1000000), set())
                    print(
                        f"{model_name} a{anim_id} @{start * 30:g}-{end * 30:g} (30 fps) SpEffect {found_id}"
                        + (f" via {effect_id}" if found_id != effect_id else "")
                        + f": {what}"
                        + (f"  [{', '.join(sorted(tags))}]" if tags else "")
                    )


if __name__ == "__main__":
    main()
