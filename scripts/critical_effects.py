"""
What enemies' own animations do to them when the player's critical hits play them: the animation a
riposted or backstabbed enemy plays (ThrowParam defAnimId) can apply SpEffects that change the
damage it takes (×0.7 for Crucible Knights, ×13 for a Land Octopus's large riposte's big hit) or
take a percentage of its max HP (6% for flying dragons, SpEffect 10281). Found with
scan_enemy_anim_effects.py; used by build_enemy_data.py.

Times are frames at 60 fps from the animation's start (the TAE's are at 30 fps), which the player's
critical animation shares.
"""

import glob
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from extract_tae import read_tae  # noqa: E402

# TAE events that apply a SpEffect (its ID their first parameter)
SPEFFECT_EVENTS = {66, 67, 331}

# The player's critical animations in ThrowParam (atkAnimId), by attack name. 40090 is the grab of
# the two skills that grab (AtkParam throwFlag 2 hits): Lifesteal Fist (a655) and Golden Crux (a923),
# which plays the same animation on the enemy as a riposte
CRITICAL_ATTACKS = {
    31700: "Riposte",
    31710: "Backstab",
    31720: "Small Riposte",
    31750: "Large Riposte",
    40090: "Grab",
}

DAMAGE_CUT_FIELDS = [
    "neutralDamageCutRate",
    "slashDamageCutRate",
    "blowDamageCutRate",
    "thrustDamageCutRate",
    "magicDamageCutRate",
    "fireDamageCutRate",
    "thunderDamageCutRate",
    "darkDamageCutRate",
]

# Windows that last "forever" in the TAE end at about 1e40
OPEN_ENDED = 1e6


def find_taes(chr_dir):
    """@returns {model number: TAE path} for the unpacked enemy anibnds (chr/cXXXX-anibnd-dcx-wanibnd)"""
    taes = {}
    for path in sorted(glob.glob(os.path.join(chr_dir, "c*-anibnd-dcx-wanibnd", "**", "*.tae"), recursive=True)):
        folder = os.path.relpath(path, chr_dir).split(os.sep)[0]
        name = folder.split("-")[0].split("_")[0]
        if name[1:].isdigit() and name != "c0000":
            taes.setdefault(int(name[1:]), path)
    return taes


def get_tae_path(taes, model):
    """
    @returns the TAE a model's animations are in: its own, or else its base model's (the same number
    rounded down to 10, e.g. the Small Flying Dragon c4505 has no anibnd and uses c4500's)
    """
    return taes.get(model) or taes.get(model // 10 * 10)


def get_effect_chain(sp_effects, effect_id, depth=0):
    """@returns the effect and those it applies in turn (replaceSpEffectId, cycleOccurrenceSpEffectId)"""
    row = sp_effects.get(effect_id)
    if not row or depth > 3:
        return []
    chain = [row]
    for field in ("replaceSpEffectId", "cycleOccurrenceSpEffectId"):
        if row[field] > 0 and row[field] != effect_id:
            chain += get_effect_chain(sp_effects, row[field], depth + 1)
    return chain


def get_animation_effect(animations, data, anim_id, sp_effects):
    """
    @returns what an animation's SpEffects do to the character's damage taken and HP: damageRate
    (the same for every damage type) from..to, and hpRate (a fraction of max HP taken) at hpAt; or
    None
    """
    effect = {}
    for start, end, event_type, params in animations.get(anim_id, []):
        if event_type not in SPEFFECT_EVENTS:
            continue
        for row in get_effect_chain(sp_effects, struct.unpack_from("<i", data, params)[0]):
            rates = {row[field] for field in DAMAGE_CUT_FIELDS}
            if len(rates) == 1 and (rate := rates.pop()) != 1:
                effect["damageRate"] = round(rate, 4)
                if start > 0:
                    effect["from"] = round(start * 60)
                if end * 30 < OPEN_ENDED:
                    effect["to"] = round(end * 60)
            if row["changeHpRate"] > 0:
                effect["hpRate"] = round(row["changeHpRate"] / 100, 4)
                effect["hpAt"] = round(start * 60)
    return effect or None


def get_critical_effects(chr_dir, throws, sp_effects):
    """
    @param throws ThrowParam rows
    @param sp_effects SpEffectParam rows by ID
    @returns {model: {critical attack name: effect}} for models whose critical animations have one
    (get_animation_effect). If a model has several animations for one attack (e.g. dragons' large
    riposte 11050 and 11060) and only some have an effect, the effect is taken (the Small Flying
    Dragon played 11060, with its 6%, in every riposte tested)
    """
    taes = find_taes(chr_dir)
    read = {}
    effects = {}
    for throw in throws:
        name = CRITICAL_ATTACKS.get(throw["atkAnimId"])
        if throw["AtkChrId"] != 0 or not name:
            continue
        model = throw["DefChrId"]
        path = get_tae_path(taes, model)
        if not path:
            continue
        if path not in read:
            _, animations, data, _, _ = read_tae(path)
            read[path] = (animations, data)
        animations, data = read[path]
        effect = get_animation_effect(animations, data, throw["defAnimId"], sp_effects)
        if effect:
            effects.setdefault(model, {}).setdefault(name, effect)
    return effects
