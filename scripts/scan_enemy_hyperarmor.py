"""
List enemies' hyperarmor during their own attacks (animations 3000-3999, or all with --all): what
their animations do to the hit reactions (dmgLv) and poise (toughness) of the enemy playing them.

Sources, per animation event:
  - SpEffects applied by TAE events 66/67 (AddSpEffect), 331 (both ids) and 302, plus the effects
    they apply in turn (replaceSpEffectId, cycleOccurrenceSpEffectId), when the effect changes a
    reaction (dmgLv_* != 0), toughnessDamageCutRate, or the stance fields (saReceiveDamageRate,
    changeSuperArmorPoint, changeSaPoint)
  - event 795 (DS3Poise: ToughnessParam row, type, ratio), with the row's minToughness etc.
  - ChrActionFlag (event 0) 24, "Super Armor" in WitchyBND's template (meaning in ER unverified)
Also: each animation's hit windows (event 1, AttackBehavior) and length (from its .hkx), and a
second CSV of the resident effects (NpcParam spEffectID0-31) that change reactions or poise.

Usage:
  python3 -I scripts/scan_enemy_hyperarmor.py <ELDEN RING Game dir> <Paramdex ER dir> <out.csv> [--all]

Reads every chr/cXXXX-anibnd-dcx-wanibnd/**/cXXXX.tae and the .hkx files in
chr/cXXXX_divNN-anibnd-dcx-wanibnd (anibnds unpacked with WitchyBND), data/SpEffectParam-vanilla.csv,
data/NpcParam-vanilla.csv and <Game>/regulation-bin/ToughnessParam.param (~3 min, mostly listing
.hkx files on /mnt/c). Writes <out.csv> (one row per event and effect), <out>-anims.csv (one row per
attack animation: frames with any reaction change, with small hits ignored, and up to the last hit's
end) and <out>-resident.csv. Frames are 60 fps from the animation's start (TAE times × 60); "eff_end" adds
the effect's effectEndurance (-1 = until removed) to the event's end.

dmgLv mapping notation: "S/M/L>none" means hits of damage levels small, medium and large play no
reaction. Levels: none, S small, M medium, L large, XL exlarge (dmgLv_BlowM), push, fling
(dmgLv_Strike), blowS small blow, min minimum, upper, blast ex blast (dmgLv_BlowLL), breath.
"""

import csv
import glob
import os
import struct
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_enemy_data import REGULATION_VERSION, read_param  # noqa: E402
from extract_hkx import read_hkx_length  # noqa: E402
from extract_tae import read_tae  # noqa: E402

DATA = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data")
SPEFFECT_EVENTS = {66, 67, 302, 331}
# SpEffect dmgLv_* fields → the attack's damage level they replace (short names)
DMG_FIELDS = [
    ("dmgLv_None", "none"), ("dmgLv_S", "S"), ("dmgLv_M", "M"), ("dmgLv_L", "L"),
    ("dmgLv_BlowM", "XL"), ("dmgLv_Push", "push"), ("dmgLv_Strike", "fling"),
    ("dmgLv_BlowS", "blowS"), ("dmgLv_Min", "min"), ("dmgLv_Uppercut", "upper"),
    ("dmgLv_BlowLL", "blast"), ("dmgLv_Breath", "breath"),
]
# SPEFFECT_DMGTYPE_NEW values → the reaction played instead (0 = unchanged)
REPLACEMENT = {
    1: "none", 2: "min", 3: "S", 4: "M", 5: "L", 6: "blowS", 7: "XL", 8: "fling", 9: "upper",
    10: "push", 11: "blast", 12: "breath",
}
STANCE_FIELDS = [("saReceiveDamageRate", 1.0), ("changeSuperArmorPoint", 0.0), ("changeSaPoint", 0.0)]
# Fields that make an effect conditional or limit whom it affects
CONDITION_FIELDS = [
    ("stateInfo", 0), ("conditionHp", -1), ("conditionHpRate", -1), ("invocationConditionsStateChange1", 0),
    ("invocationConditionsStateChange2", 0), ("invocationConditionsStateChange3", 0),
    ("throwCondition", 0), ("addBehaviorJudgeId_condition", -1),
]


def read_csv(name):
    with open(os.path.join(DATA, name), encoding="utf-8-sig") as f:
        rows = list(csv.reader(f))
    return [dict(zip(rows[0], row)) for row in rows[1:]]


def num(value):
    return float(value) if value not in ("", None) else 0.0


def reaction_map(row):
    """@returns e.g. "S/M/L/push/min>none; XL>blowS", or "" if no reaction changes"""
    groups = defaultdict(list)
    for field, level in DMG_FIELDS:
        value = int(num(row[field]))
        # (Replacing a level with itself changes nothing)
        if value and REPLACEMENT.get(value) != level:
            groups[REPLACEMENT.get(value, f"?{value}")].append(level)
    return "; ".join(f"{'/'.join(levels)}>{to}" for to, levels in groups.items())


def conditions(row):
    parts = [f"{field} {row[field]}" for field, default in CONDITION_FIELDS
             if field in row and num(row[field]) != default]
    # Two target groups: affiliation (effectTargetSelf...) and relation (effectTargetSelfTarget...)
    if not field_set(row, "effectTargetSelf") and not field_set(row, "effectTargetSelfTarget"):
        parts.append("no self target")
    return ", ".join(parts)


def field_set(row, field):
    return bool(int(num(row[field]))) if field in row else None


def stance(row):
    return ", ".join(f"{field} {row[field]}" for field, default in STANCE_FIELDS if num(row[field]) != default)


def relevant(row):
    return reaction_map(row) or num(row["toughnessDamageCutRate"]) != 1.0 or stance(row)


def union(intervals, limit=None):
    """@returns how many frames the (start, end) intervals cover, up to limit if given"""
    total, reached = 0.0, float("-inf")
    for start, end in sorted(intervals):
        if limit is not None:
            end = min(end, limit)
        start = max(start, reached)
        if end > start:
            total += end - start
            reached = end
    return total


def main():
    args =[a for a in sys.argv[1:] if not a.startswith("--")]
    game_dir, paramdex_dir, out_path = args
    show_all = "--all" in sys.argv
    sp_effects = {int(row["id"]): row for row in read_csv("SpEffectParam-vanilla.csv")}
    _, toughness_rows, _ = read_param(
        os.path.join(game_dir, "regulation-bin", "ToughnessParam.param"),
        os.path.join(paramdex_dir, "Defs", "ToughnessParam.xml"),
        REGULATION_VERSION,
    )
    toughness = {row["id"]: row for row in toughness_rows}

    def effects_of(effect_id, depth=0):
        """The effect and those it applies in turn"""
        row = sp_effects.get(effect_id)
        if not row or depth > 4:
            return []
        found = [effect_id]
        for field in ("replaceSpEffectId", "cycleOccurrenceSpEffectId"):
            next_id = int(num(row[field]))
            if next_id > 0 and next_id != effect_id:
                found += effects_of(next_id, depth + 1)
        return found

    chr_dir = os.path.join(game_dir, "chr")
    hkx_index = {}  # model → {aTTT_IIIIII: path}
    for folder in os.listdir(chr_dir):
        if folder.endswith("-anibnd-dcx-wanibnd") and folder.startswith("c"):
            model = folder.split("-")[0].split("_")[0]
            # (Most have INTERROOT_win64/chr/cXXXX/hkx_divNN_compendium; some hkx_compendium at the top)
            for base in (os.path.join(chr_dir, folder, "INTERROOT_win64", "chr", model), os.path.join(chr_dir, folder)):
                if not os.path.isdir(base):
                    continue
                for sub in os.listdir(base):
                    if sub.startswith("hkx") and os.path.isdir(os.path.join(base, sub)):
                        for file in os.listdir(os.path.join(base, sub)):
                            if file.endswith(".hkx") and file.startswith("a"):
                                hkx_index.setdefault(model, {})[file[:-4]] = os.path.join(base, sub, file)

    def length_frames(model, tae_number, anim_id):
        path = hkx_index.get(model, {}).get(f"a{tae_number:03d}_{anim_id:06d}")
        if not path:
            return ""
        found = read_hkx_length(path)
        return round(found[0] * 60, 1) if found else ""

    fields = [
        "model", "anim", "length", "hits", "source", "start", "end", "eff_end", "effect", "via",
        "reactions", "toughnessDamageCutRate", "stance", "endurance", "conditions", "detail",
    ]
    out_rows = []
    anim_rows = []  # one per attack animation (with hit or bullet events)
    for path in sorted(glob.glob(os.path.join(chr_dir, "c*-anibnd-dcx-wanibnd", "**", "*.tae"), recursive=True)):
        model = os.path.relpath(path, chr_dir).split(os.sep)[0].split("-")[0].split("_")[0]
        if model == "c0000" or not model[1:].isdigit():
            continue
        _, animations, data, imports, hkx_sources = read_tae(path)
        for anim_id, events in sorted(animations.items()):
            tae_number, local_id = divmod(anim_id, 1_000_000)
            if not show_all and not 3000 <= local_id < 4000:
                continue
            if not events and anim_id in imports:
                imported = imports[anim_id][0] * 1_000_000 + imports[anim_id][1]
                events = animations.get(imported, [])
            source_number, source_id = imports.get(anim_id) or hkx_sources.get(anim_id) or (tae_number, local_id)
            length = length_frames(model, source_number, source_id)
            hits = [(s, e) for s, e, t, _ in events if t == 1]
            hit_text = f"{min(s for s, _ in hits) * 60:g}-{max(e for _, e in hits) * 60:g}" if hits else ""
            base = {"model": model, "anim": f"a{tae_number:03d}_{local_id:06d}", "length": length, "hits": hit_text}

            def frame(t):
                return "end" if t > 1e6 else f"{t * 60:g}"

            # The animation's summary: frames with any reaction change, and with small hits ignored
            end_frame = length if length != "" else max([e * 60 for _, e, _, _ in events if e < 1e6] or [0])
            any_ha, small_ha, super_armor, states = [], [], [], set()
            first_row = len(out_rows)
            for start, end, event_type, params in sorted(events):
                row = dict(base, start=frame(start), end=frame(end), source=f"ev{event_type}")
                if event_type in SPEFFECT_EVENTS:
                    ids = struct.unpack_from("<ii", data, params) if event_type == 331 else (struct.unpack_from("<i", data, params)[0],)
                    for effect_id in dict.fromkeys(i for i in ids if i > 0):
                        for found in effects_of(effect_id):
                            sp = sp_effects[found]
                            if not relevant(sp):
                                continue
                            endurance = num(sp["effectEndurance"])
                            eff_end = "until removed" if endurance < 0 else (
                                "end" if end > 1e6 else f"{(end + endurance) * 60:g}")
                            out_rows.append(dict(
                                row, eff_end=eff_end, effect=found, via=effect_id if found != effect_id else "",
                                reactions=reaction_map(sp), toughnessDamageCutRate=sp["toughnessDamageCutRate"],
                                stance=stance(sp), endurance=sp["effectEndurance"], conditions=conditions(sp),
                            ))
                elif event_type == 795:
                    tough_id, tough_type, _, ratio = struct.unpack_from("<BBHf", data, params)
                    t = toughness.get(tough_id)
                    detail = (f"ToughnessParam {tough_id} type {tough_type} ratio {ratio:g}: "
                              + (", ".join(f"{k} {v:g}" if isinstance(v, float) else f"{k} {v}"
                                           for k, v in t.items() if k not in ("id", "rowName") and not k.startswith("pad"))
                                 if t else "row missing"))
                    out_rows.append(dict(row, source="ev795 poise", eff_end=row["end"], detail=detail))
                elif event_type == 0 and struct.unpack_from("<i", data, params)[0] == 24:
                    out_rows.append(dict(row, source="flag24 super armor", eff_end=row["end"]))
                    super_armor.append((start * 60, min(end * 60, end_frame)))
            for out in out_rows[first_row:]:
                if out.get("reactions"):
                    s = float(out["start"])
                    e = end_frame if out["eff_end"] in ("end", "until removed") else min(float(out["eff_end"]), end_frame)
                    any_ha.append((s, e))
                    if int(num(sp_effects[out["effect"]]["dmgLv_S"])) == 1:
                        small_ha.append((s, e))
                    states.add(sp_effects[out["effect"]]["stateInfo"])
            if hits or any(t == 2 for _, _, t, _ in events):
                last_hit = max((e for _, e in hits), default=0) * 60
                anim_rows.append(dict(
                    base, hit_count=len(hits), last_hit_end=f"{last_hit:g}",
                    ha_frames=f"{union(any_ha):g}", small_ignored_frames=f"{union(small_ha):g}",
                    ha_until_last_hit=f"{union(any_ha, last_hit):g}", flag24_frames=f"{union(super_armor):g}",
                    effects=" ".join(sorted({str(o["effect"]) for o in out_rows[first_row:] if o.get("reactions")})),
                    stateInfo=" ".join(sorted(states)),
                ))

    with open(out_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fields)
        writer.writeheader()
        writer.writerows(out_rows)
    print(f"{len(out_rows)} rows → {out_path}")
    anims_path = os.path.splitext(out_path)[0] + "-anims.csv"
    with open(anims_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, list(anim_rows[0]))
        writer.writeheader()
        writer.writerows(anim_rows)
    print(f"{len(anim_rows)} attack animations → {anims_path}")

    # Resident effects: NpcParam spEffectID0-31 (and the effects they apply in turn)
    names = {int(r["id"]): r["text"] for r in read_csv("NpcName.csv") if r["id"].isdigit()}
    users = defaultdict(list)
    for npc in read_csv("NpcParam-vanilla.csv"):
        for i in range(32):
            effect_id = int(num(npc.get(f"spEffectID{i}", 0)))
            if effect_id > 0:
                for found in effects_of(effect_id):
                    if relevant(sp_effects[found]):
                        name = npc["rowName"] or names.get(int(npc["nameId"]) if npc["nameId"].lstrip("-").isdigit() else -1, "")
                        users[(found, effect_id)].append(f"{npc['id']} {name}".strip())
    resident_path = os.path.splitext(out_path)[0] + "-resident.csv"
    with open(resident_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["effect", "via", "reactions", "toughnessDamageCutRate", "stance", "endurance",
                         "conditions", "npc_count", "npc_rows"])
        for (found, effect_id), npcs in sorted(users.items(), key=lambda item: -len(item[1])):
            sp = sp_effects[found]
            writer.writerow([found, effect_id if effect_id != found else "", reaction_map(sp),
                             sp["toughnessDamageCutRate"], stance(sp), sp["effectEndurance"], conditions(sp),
                             len(npcs), "; ".join(npcs)])
    print(f"{len(users)} resident effects → {resident_path}")


if __name__ == "__main__":
    main()
