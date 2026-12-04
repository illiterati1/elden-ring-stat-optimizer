"""
Cleaning up the enemy picker's entries (see build_enemy_data.py), from a review of each
area: entries with identical stats are merged, entries sharing a name get an identifier, and edits
by hand (ENEMY_EDITS) delete, rename, move, or label entries.

Rules:
  - No HP or "#1" in names: entries that share a name in an area get a real identifier (a weapon,
    clothing, or a place), by hand where known, or else the nearest site of grace ("near ...")
  - Two entries that differ only in their name are merged: the simpler name if one is the other
    plus a parenthesized identifier ("Exile" and "Exile (Sword)"), or else both names combined
  - If an area has "Entity" and "Entity (Foo)" with different stats, "Entity" gets an identifier
    too
  - What can't be resolved is listed with where it is relative to the nearest grace
    (data/enemy-locations.md, written only while there are any), for identifying by hand
"""

import json
import math
import re
from collections import Counter

# Bosses are tagged "[Boss]" in names (the picker leaves it out)
BOSS_TAG = " [Boss]"

COMPASS = [
    "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
]


def base_name(name):
    """@returns a name without its boss tag"""
    return name.replace(BOSS_TAG, "")


def split_identifier(name):
    """@returns a name's main part and its parenthesized identifier (or None)"""
    match = re.fullmatch(r"(.*?) \(([^()]*)\)", base_name(name))
    return (match.group(1), match.group(2)) if match else (base_name(name), None)


def with_identifier(name, identifier):
    """@returns a name with an identifier added to its own (in one pair of parentheses)"""
    main, own = split_identifier(name)
    boss = BOSS_TAG if BOSS_TAG in name else ""
    combined = f"{own}, {identifier}" if own else identifier
    return f"{main}{boss} ({combined})"


def offset(location):
    """
    @param location a placement's (grace, east, up, north, compass) from build_enemy_data.py's
    locate()
    @returns where it is from its grace, e.g. "120 m NNW, 5 m up" (16-point compass directions in the
    open world, or x/z offsets on other maps' own axes)
    """
    _, east, up, north, compass = location
    distance = math.hypot(east, north)
    height = f", {abs(up):.0f} m {'up' if up > 0 else 'down'}" if abs(up) >= 5 else ""
    if compass:
        if distance < 5:
            return f"at the grace{height}"
        angle = math.degrees(math.atan2(east, north)) % 360
        return f"{distance:.0f} m {COMPASS[round(angle / 22.5) % 16]}{height}"
    return f"x {east:+.0f}, z {north:+.0f}{height}"


def describe(location):
    """@returns where a placement is, e.g. "120 m NNW of The First Step, 5 m up", see offset"""
    if location is None:
        return "no grace in its map"
    return f"{offset(location)} from {location[0]}"


def nearest_grace(placements):
    """@returns the grace most of an entry's placements are nearest to, or None"""
    graces = Counter(location[0] for _, location, _ in placements if location)
    return graces.most_common(1)[0][0] if graces else None


def stats_key(enemy, stance=True):
    """@returns what makes two entries the same enemy, apart from their names (and stance, if not stance)"""
    return (
        tuple(enemy["defense"]),
        tuple(enemy["negation"]),
        enemy["hp"],
        enemy["stance"] if stance else None,
        tuple(enemy.get("types", [])),
        bool(enemy.get("friendly")),
        bool(enemy.get("boss")),
        bool(enemy.get("neutral")),
        tuple(enemy["ripostes"]),
        enemy.get("criticalDamageRate", 1),
        enemy.get("stanceDamageRate", 1),
        enemy.get("stanceNote"),
        enemy.get("weakPartDamageRate", 1),
        enemy.get("hpBurnDamageRate", 1),
        json.dumps(enemy.get("ngPlus")),
    )


def merged_name(names):
    """
    @returns one name for entries that differ only in their names: the simplest if the others are it
    plus an identifier, or else all of them combined
    """
    names = sorted(set(names), key=lambda name: (len(name), name))
    if len(names) == 1:
        return names[0]
    mains = {split_identifier(name)[0] for name in names}
    if len(mains) == 1:
        main = mains.pop()
        boss = any(BOSS_TAG in name for name in names)
        # The one without an identifier if there is one, or else the shared main name
        plain = next((name for name in names if split_identifier(name)[1] is None), None)
        return plain or (f"{main}{BOSS_TAG}" if boss else main)
    # (one boss tag for all of them)
    boss = BOSS_TAG if any(BOSS_TAG in name for name in names) else ""
    combined = " / ".join(dict.fromkeys(base_name(name) for name in names))
    if boss:
        main, identifier = split_identifier(combined)
        return f"{main}{boss}" + (f" ({identifier})" if identifier else "")
    return combined


def merge_identical(enemies, placements):
    """
    Merges an area's entries that differ only in their names, in place, however they look (an entry
    per set of stats). Entries split or kept apart by hand ("separate") stay apart.
    """
    groups = {}
    for key, enemy in list(enemies.items()):
        if enemy.get("separate"):
            continue
        groups.setdefault(stats_key(enemy), []).append(key)
    for keys in groups.values():
        if len(keys) < 2:
            continue
        first = enemies[keys[0]]
        first["name"] = merged_name([enemies[key]["name"] for key in keys])
        for key in keys[1:]:
            merge_into(first, enemies.pop(key), placements)


def merge_into(first, other, placements):
    """Merges an entry's rows and placements into another's, in place"""
    first["npcParamIds"] += [i for i in other["npcParamIds"] if i not in first["npcParamIds"]]
    first["parts"] = {**other.get("parts", {}), **first.get("parts", {})}
    first["models"] = {**other.get("models", {}), **first.get("models", {})}
    placements[id(first)] += placements.pop(id(other), [])


def identify(area_name, enemies, placements, labels, unresolved):
    """
    Gives entries that share a name in an area an identifier, in place: a label by hand (labels, by
    area and NpcParam ID), or else "Type 1", "Type 2", etc. (by HP), until they're identified. Those
    are added to unresolved.
    """
    # Labels by hand apply wherever the NpcParam ID is
    for enemy in enemies.values():
        # (rows labeled differently but merged for their stats get both labels, e.g. "Cleaver/Lantern")
        found = {labels[(area_name, i)] for i in enemy["npcParamIds"] if (area_name, i) in labels}
        label = "/".join(sorted(found - {""})) if found else None
        if label is None:
            label = next(
                (
                    labels[(area_name, "chara", c)]
                    for c in enemy.get("charaInits", [])
                    if (area_name, "chara", c) in labels
                ),
                None,
            )
        # (an empty label keeps the plain name, e.g. "Silver Tear" beside "Silver Tear (Lightning)")
        if label is not None:
            if label:
                enemy["name"] = with_identifier(enemy["name"], label)
            enemy["labeled"] = True
    # Entries a label made the same (e.g. two outfits of one kind) are one
    same = {}
    for key, enemy in list(enemies.items()):
        if not enemy.get("labeled"):
            continue
        other_key = same.setdefault((enemy["name"], stats_key(enemy)), key)
        if other_key != key:
            other = enemies[other_key]
            other["npcParamIds"] += [i for i in enemy["npcParamIds"] if i not in other["npcParamIds"]]
            other["parts"] = {**enemy.get("parts", {}), **other.get("parts", {})}
            other["models"] = {**enemy.get("models", {}), **other.get("models", {})}
            placements[id(other)] += placements.pop(id(enemy), [])
            del enemies[key]

    # The picker lists bosses, enemies, neutral, and friendly characters in their own sections, so a
    # name only clashes within one (see category)
    def conflicts():
        by_name = {}
        for enemy in enemies.values():
            by_name.setdefault((category(enemy), base_name(enemy["name"])), []).append(enemy)
        clashing = [group for group in by_name.values() if len(group) > 1]
        # "Entity" beside "Entity (Foo)" (different stats, or they'd have been merged)
        # (not for neutral wildlife: its identifiers are enough, e.g. "Albinauric Crab" beside
        # "Albinauric Crab (Golden Tuffs)")
        for (section, name), group in by_name.items():
            if (
                section != "neutral"
                and split_identifier(name)[1] is None
                and not all(enemy.get("labeled") for enemy in group)
                and any(
                    other_section == section and split_identifier(other)[0] == name and other != name
                    for other_section, other in by_name
                )
            ):
                clashing.append(group)
        # Neutral wildlife sharing a name with part of a combined one ("Sheep", "Deer / Sheep")
        neutral = [(name, group) for (section, name), group in by_name.items() if section == "neutral"]
        for name, group in neutral:
            parts = set(name.split(" / "))
            if any(other != name and parts & set(other.split(" / ")) for other, _ in neutral):
                clashing.append(group)
        # (each group once, though several rules can find it)
        return list({tuple(id(enemy) for enemy in group): group for group in clashing}.values())

    for group in conflicts():
        # (entries that differ only in their stance are marked with it after unneeded identifiers
        # are dropped: see mark_stances)
        if differ_only_in_stance(group):
            continue
        # "Entity" beside "Entity (Foo)" with only a different stance: "Entity (30 stance)"
        name = base_name(group[0]["name"])
        if len(group) == 1 and differ_only_in_stance(
            [
                enemy
                for enemy in enemies.values()
                if category(enemy) == category(group[0]) and split_identifier(enemy["name"])[0] == name
            ]
        ):
            group[0]["name"] = with_identifier(group[0]["name"], stance_label(group[0]))
            continue
        hp_counts = Counter(enemy["hp"] for enemy in group)
        for number, enemy in enumerate(
            sorted(group, key=lambda e: (e["hp"], e["npcParamIds"][0])), start=1
        ):
            # Neutral wildlife is just marked with its HP (and stance, if its HP is shared, unless
            # mark_stances takes them in as one)
            if category(enemy) == "neutral":
                label = f"{enemy['hp']:,} HP"
                if hp_counts[enemy["hp"]] > 1 and not takes_in_no_stance(
                    [other for other in group if other["hp"] == enemy["hp"]]
                ):
                    label += f", {stance_label(enemy)}"
                enemy["name"] = with_identifier(enemy["name"], label)
                continue
            enemy["name"] = with_identifier(enemy["name"], f"Type {number}")
            unresolved.append((area_name, enemy))


def differ_only_in_stance(group):
    """@returns whether entries have the same stats apart from their stance, each a different one"""
    return (
        len(group) > 1
        and len({enemy["stance"] for enemy in group}) == len(group)
        and len({stats_key(enemy, stance=False) for enemy in group}) == 1
    )


NO_STANCE_NOTE = "Some can't be stance broken."


def takes_in_no_stance(group):
    """@returns whether entries differ only in their stance, and only one has any: see mark_stances"""
    return differ_only_in_stance(group) and sum(enemy["stance"] > 0 for enemy in group) == 1


def stance_label(enemy):
    """@returns an identifier for an entry's stance, e.g. "35 stance" (-1, for wildlife, is none)"""
    return f"{enemy['stance']:g} stance" if enemy["stance"] > 0 else "no stance"


def part_labels(group, part_names, weapon_sets):
    """
    @returns each entry's identifier from the weapons (model parts) it shows that not every entry
    does, e.g. ["Spear / Crossbow / Scythe", "Curved Swords"], or None if they don't tell them all apart
    @param part_names a function of a model ("c3500") giving its weapons' {mask bit: name}
    @param weapon_sets {(weapon, weapon): name} for weapons held together, e.g. "Sword & Shield"
    """
    looks = [
        [(enemy["models"][row], bit) for row, bits in enemy.get("parts", {}).items() for bit in bits]
        for enemy in group
    ]
    shared = set.intersection(*(set(look) for look in looks))
    labels = []
    for look in looks:
        names = [
            part_names(model)[bit]
            # (in mask order, the same in every area)
            for model, bit in sorted(set(look) - shared)
            if bit in part_names(model)
        ]
        if not names:
            return None
        names = list(dict.fromkeys(names))
        for weapons, weapon_set in weapon_sets.items():
            if all(weapon in names for weapon in weapons):
                names[names.index(weapons[0])] = weapon_set
                names = [name for name in names if name not in weapons]
        labels.append(" / ".join(names))
    return labels if len(set(labels)) == len(labels) else None


def mark_stances(enemies, placements, part_names, weapon_sets):
    """
    Marks entries that share a name in their section and differ only in their stance, in place: with
    the weapons (model parts) that tell them apart, if any do, e.g. "Skeleton (Sword 2)",
    otherwise with their stance, e.g. "Skeleton (30 stance)" and "Skeleton (35 stance)". One with a
    stance beside others with none (that can't be stance broken) instead takes them in, with a note.
    @param part_names a function of a model ("c3500") giving its weapons' {mask bit: name}
    @param weapon_sets {(weapon, weapon): name} for weapons held together, e.g. "Sword & Shield"
    """
    by_name = {}
    for key, enemy in enemies.items():
        by_name.setdefault((category(enemy), enemy["name"]), []).append(key)
    for keys in by_name.values():
        group = [enemies[key] for key in keys]
        if not differ_only_in_stance(group):
            continue
        if takes_in_no_stance(group):
            first = next(enemy for enemy in group if enemy["stance"] > 0)
            for key in keys:
                if enemies[key] is not first:
                    merge_into(first, enemies.pop(key), placements)
            first["stanceNote"] = " ".join(filter(None, [first.get("stanceNote"), NO_STANCE_NOTE]))
        else:
            labels = part_labels(group, part_names, weapon_sets) or [stance_label(enemy) for enemy in group]
            for enemy, label in zip(group, labels):
                enemy["name"] = with_identifier(enemy["name"], label)


def category(enemy):
    """@returns the picker's section an entry is listed in (names only clash within one)"""
    return next((c for c in ["friendly", "boss", "neutral"] if enemy.get(c)), "enemy")


def drop_unneeded_identifiers(enemies, keep):
    """
    Drops the identifiers that tell nothing apart, in place: a weapon, gear, or kind on an entry whose
    name no other entry in its section shares (or, for neutral wildlife, part of a combined name
    like "Deer / Sheep"). Identifiers in keep (places) stay.
    """
    # (names before any are dropped)
    names = {id(enemy): enemy["name"] for enemy in enemies.values()}
    for enemy in enemies.values():
        main, identifier = split_identifier(enemy["name"])
        if identifier is None or identifier in keep:
            continue
        others = [
            split_identifier(names[id(other)])[0]
            for other in enemies.values()
            # (entries with the same name are told apart afterwards, by mark_stances)
            if names[id(other)] != enemy["name"] and category(other) == category(enemy)
        ]
        parts = set(main.split(" / "))
        if main in others or (
            category(enemy) == "neutral" and any(parts & set(other.split(" / ")) for other in others)
        ):
            continue
        # (a combined name's parts once each: "Rat / Stray Dog / Stray Dog (Hairy)" is "Rat / Stray Dog")
        main = " / ".join(dict.fromkeys(main.split(" / ")))
        enemy["name"] = main + (BOSS_TAG if BOSS_TAG in enemy["name"] else "")


def report(unresolved, placements):
    """
    @returns data/enemy-locations.md's text: each area's unresolved entries ("Type 1" etc.), then
    their placements clustered by the nearest grace, nearest first
    """
    lines = [
        "# Enemies to identify",
        "",
        "Entries that share a name in their area, numbered as types until they're identified. Each",
        "area lists its types, then where they're placed, by the nearest site of grace. Directions are",
        "16-point compass directions (+x east, +z north, on every map). Distances are horizontal.",
    ]
    by_area = {}
    for area_name, enemy in unresolved:
        by_area.setdefault(area_name, []).append(enemy)
    for area_name in sorted(by_area):
        # (in natural order: Type 2 before Type 10)
        enemies = sorted(
            by_area[area_name],
            key=lambda e: [int(part) if part.isdigit() else part for part in re.split(r"(\d+)", e["name"])],
        )
        lines += ["", f"## {area_name}", ""]
        for enemy in enemies:
            ids = ", ".join(str(i) for i in enemy["npcParamIds"])
            ng_plus = f" (NG+ {enemy['ngPlusHp']})" if enemy.get("ngPlusHp") else ""
            # Each look it covers (its rows' model parts shown)
            looks = dict.fromkeys(tuple(parts) for parts in enemy.get("parts", {}).values())
            shown = (
                ", parts shown " + " | ".join(", ".join(str(p) for p in look) or "none" for look in looks)
                if any(looks)
                else ""
            )
            lines.append(f"- **{enemy['name']}**: {enemy['hp']} HP{ng_plus}, NpcParam {ids}{shown}")
        # Placements by grace (the same placement can be listed twice, in two versions of its map)
        clusters = {}
        for enemy in enemies:
            for _, location, _ in placements.get(id(enemy), []):
                grace = location[0] if location else None
                clusters.setdefault(grace, {})[(describe(location), enemy["name"])] = location
        for grace in sorted(clusters, key=lambda g: (g is None, g or "")):
            lines += ["", f"### {grace or 'No grace in its map'}", ""]
            entries = sorted(
                clusters[grace].items(),
                key=lambda item: math.hypot(item[1][1], item[1][3]) if item[1] else 0,
            )
            for (_, name), location in entries:
                lines.append(f"- {offset(location) if location else 'somewhere'}: {name}")
    return "\n".join(lines) + "\n"


def rename(name, new):
    """
    @param new a new main name (keeping the boss tag and identifier), or (pattern, replacement) for a
    regular expression on the whole name
    """
    if isinstance(new, tuple):
        return re.sub(new[0], new[1], name)
    _, identifier = split_identifier(name)
    boss = BOSS_TAG if BOSS_TAG in name else ""
    return f"{new}{boss}" + (f" ({identifier})" if identifier else "")


def matches(enemy, area_name, match, is_dlc):
    """
    @param match what an edit applies to: "area" (its area's name), "name" (with or without its boss
    tag), "name_re" (a regular expression), "hp", "ids" (any of these NpcParam IDs), "friendly", "dlc"
    """
    if "area" in match and area_name != match["area"]:
        return False
    if "name" in match and match["name"] not in (enemy["name"], base_name(enemy["name"])):
        return False
    if "name_re" in match and not re.search(match["name_re"], enemy["name"]):
        return False
    if "hp" in match and enemy["hp"] != match["hp"]:
        return False
    if "ids" in match and not set(match["ids"]) & set(enemy["npcParamIds"]):
        return False
    if "friendly" in match and bool(enemy.get("friendly")) != match["friendly"]:
        return False
    if "dlc" in match and is_dlc(enemy) != match["dlc"]:
        return False
    return True


def apply_edits(areas, placements, edits, is_dlc):
    """
    Applies edits by hand to areas' entries, in order, in place. Each is (action, match, ...):
      - ("delete", match)
      - ("rename", match, new name or (pattern, replacement), see rename)
      - ("set", match, fields): sets fields (e.g. {"boss": True}), removing those set to None
      - ("move", match, area name): moves it to another area (a new one, in its region, if there's none)
      - ("split", match, {NpcParam ID: name}): makes those IDs their own entries with those names
      - ("region", {"area": name}, region): moves an area to another region
    """
    for action, match, *args in edits:
        if action == "region":
            areas[match["area"]]["region"] = args[0]
            continue
        for area in list(areas.values()):
            for key, enemy in list(area["enemies"].items()):
                if not matches(enemy, area["name"], match, is_dlc):
                    continue
                if action == "delete":
                    del area["enemies"][key]
                elif action == "rename":
                    enemy["name"] = rename(enemy["name"], args[0])
                elif action == "set":
                    for field, value in args[0].items():
                        if value is None:
                            enemy.pop(field, None)
                        else:
                            enemy[field] = value
                elif action == "move" and area["name"] != args[0]:
                    del area["enemies"][key]
                    areas.setdefault(args[0], {"name": args[0], "region": area["region"], "enemies": {}})
                    areas[args[0]]["enemies"][(key, "moved", area["name"])] = enemy
                elif action == "split":
                    for npc_param_id, name in args[0].items():
                        if npc_param_id not in enemy["npcParamIds"]:
                            continue
                        copy = {**enemy, "name": name, "npcParamIds": [npc_param_id], "separate": True}
                        enemy["separate"] = True
                        enemy["npcParamIds"] = [i for i in enemy["npcParamIds"] if i != npc_param_id]
                        area["enemies"][(key, "split", npc_param_id)] = copy
                        placements[id(copy)] = [p for p in placements[id(enemy)] if p[2] == npc_param_id]
                        placements[id(enemy)] = [p for p in placements[id(enemy)] if p[2] != npc_param_id]
                    if not enemy["npcParamIds"]:
                        del area["enemies"][key]


def where_is(areas, placements, queries):
    """@returns the report's section answering where entries are: (area, name, hp or None)"""
    lines = ["", "# Where is...", ""]
    for area_name, name, hp in queries:
        found = [
            (area["name"], enemy)
            for area in areas.values()
            for enemy in area["enemies"].values()
            if split_identifier(enemy["name"])[0] == split_identifier(name)[0]
            and (hp is None or enemy["hp"] == hp)
            and (area_name is None or area["name"] == area_name)
        ]
        lines.append(f"- **{name}**" + (f" ({hp} HP)" if hp else "") + f", {area_name or 'anywhere'}:")
        if not found:
            lines.append("  - not found")
        for where_area, enemy in found:
            ids = ", ".join(str(i) for i in enemy["npcParamIds"])
            friendly = ", friendly" if enemy.get("friendly") else ""
            lines.append(
                f"  - {enemy['name']} ({where_area}): {enemy['hp']} HP{friendly}, NpcParam {ids}"
            )
            for where in dict.fromkeys(
                describe(location) for _, location, _ in placements.get(id(enemy), [])
            ):
                lines.append(f"    - {where}")
    return "\n".join(lines) + "\n"
