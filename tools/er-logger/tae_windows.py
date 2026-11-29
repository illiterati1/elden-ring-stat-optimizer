"""
Print the TAE hit windows of player animations as JSON, for summarize.mjs.

    python3 -I tae_windows.py 29030000 29030010:8100010 ...

Animation IDs are as the game reports them: file * 1000000 + animation (29030000 = a29, 030000).
Output: {"29030000": {"file": 29, "windows": [[start, end], ...], "length": frames}, ...} in 60 fps
frames from the animation's start, with speed changes applied. Uses the stat calculator's TAE reader.

An animation given as ID:weapon (the weapon's EquipParamWeapon ID as the logger reads it, with affinity
and upgrade level) also gets "stamina": each window's behavior's stamina cost, after the weapon's
staminaConsumptionRate and rounded down, as the stat calculator counts it (0 for a window whose
behavior costs none, e.g. Cursed-Blood Slice's judge 3900 push before its slash).

With --full (anywhere in the arguments), each animation also gets, in the same 60 fps frames:
"judges" (each window's behavior judge), "cancels" (when each cancel first opens: R1, R2, roll, L2,
quickL2, ...), "cancelWindows" (every window of each), "speeds" ([start, end, speed at start, at
end] in animation frames at 30 fps) and "effects" (each SpEffect its TAE applies: [start, end]),
e.g. 100285 for a charged skill's charging window.

    python3 -I tae_windows.py --full 820040000 820040001
"""
import csv
import json
import math
import os
import sys

CALCULATOR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "scripts")
GAME = "/mnt/c/Program Files (x86)/Steam/steamapps/common/ELDEN RING/Game"
sys.path.insert(0, CALCULATOR)
from check_animations import Animations  # noqa: E402

DATA = os.path.join(os.path.dirname(CALCULATOR), "data")
# PCBehavior windows (event 307) whose type isn't an attack's (16) cost nothing, as in check_animations
PC_BEHAVIOR_EVENT, PC_BEHAVIOR_ATTACK_TYPE = 307, 16

animations = Animations(GAME)
weapons, behaviors = None, None


def stamina_costs(weapon_id, windows):
    """@returns each window's stamina cost for a weapon, or None if the weapon isn't known"""
    global weapons, behaviors
    if weapons is None:
        with open(os.path.join(DATA, "EquipParamWeapon-vanilla.csv"), encoding="utf-8") as f:
            weapons = {int(row["id"]): row for row in csv.DictReader(f)}
        with open(os.path.join(DATA, "BehaviorParam_PC-vanilla.csv"), encoding="utf-8") as f:
            behaviors = {int(row["id"]): int(row["stamina"]) for row in csv.DictReader(f)}
    # the row without the upgrade level (affinities have their own rows, 100 apart)
    row = weapons.get(weapon_id // 100 * 100)
    if row is None:
        return None
    variation = int(row["behaviorVariationId"])
    rate = float(row["staminaConsumptionRate"])
    costs = []
    for _, _, judge, event_type, attack_index, *_ in windows:
        cost = 0
        if not (event_type == PC_BEHAVIOR_EVENT and attack_index != PC_BEHAVIOR_ATTACK_TYPE):
            # the behavior for the weapon's variation, or its class's, or the common one
            for source in dict.fromkeys([variation, variation // 100 * 100, 0]):
                behavior_id = max(1, judge // 1000) * 100_000_000 + source * 1000 + judge % 1000
                if behavior_id in behaviors:
                    cost = math.floor(behaviors[behavior_id] * rate + 1e-9)
                    break
        costs.append(cost)
    return costs


def get_effects(number, anim):
    """@returns each SpEffect an animation's TAE applies, following imports, as {id: (start, end)}"""
    file = animations.get_file(number)
    ids = set(file[3].get(anim, {})) if file else set()
    imported = file[1].get(anim) if file else None
    if not ids and imported:
        imported_file = animations.get_file(imported[0])
        ids = set(imported_file[3].get(imported[1], {})) if imported_file else set()
    return {
        effect: (animations.get_effect_start([number], anim, effect), animations.get_effect_end([number], anim, effect))
        for effect in sorted(ids)
    }


full_output = "--full" in sys.argv
out = {}
for arg in (arg for arg in sys.argv[1:] if arg != "--full"):
    anim_arg, _, weapon_arg = arg.partition(":")
    full = int(anim_arg)
    file, anim = divmod(full, 1000000)
    # an animation missing from its weapon type's file comes from the common one (a00)
    number, windows = animations.find([file, 0], anim)
    if windows is None:
        out[arg] = None
        continue
    real = lambda t: round(animations.to_real_time(number, anim, t) * 60, 1)
    length = animations.get_length(number, anim)
    out[arg] = {
        "file": number,
        "windows": [[real(start), real(end)] for start, end, *_ in windows],
        "length": real(length) if length else None,
    }
    if weapon_arg:
        out[arg]["stamina"] = stamina_costs(int(weapon_arg), windows)
    if full_output:
        out[arg].update(
            {
                "judges": [judge for _, _, judge, *_ in windows],
                "cancels": {name: real(time) for name, time in animations.get_cancels(number, anim).items()},
                "cancelWindows": {
                    name: [[real(start), real(end)] for start, end in spans]
                    for name, spans in animations.get_cancel_windows(number, anim).items()
                },
                "speeds": [
                    [round(start * 30, 1), round(end * 30, 1), round(speed_start, 3), round(speed_end, 3)]
                    for start, end, speed_start, speed_end in animations.get_speeds(number, anim)
                ],
                "effects": {
                    effect: [real(start) if start is not None else None, real(end) if end is not None else None]
                    for effect, (start, end) in get_effects(number, anim).items()
                },
            }
        )
if full_output:
    # One field a line, each compact
    for arg, fields in out.items():
        print(f"{arg}:" if fields else f"{arg}: not found")
        for key, value in (fields or {}).items():
            print(f"  {key}: {json.dumps(value)}")
else:
    print(json.dumps(out))
