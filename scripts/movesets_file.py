"""
Read and write data/game/movesets.json, which stores each distinct attack step list once.

The file is `{"pool": [<step list>, ...], "weapons": {<weapon>: <entry>}}`: each weapon entry is
as the app uses it (see Moveset in src/app/useMovesets.ts), except that every step list at
`1h[attack]`, `2h[attack]` and `timing[hands][attack]` is the index of a step list in the pool. Many
weapons share animations (e.g. Caestus and Spiked Caestus), so ~33,000 step lists are ~5,800
distinct ones. The pool is in order of first use, so a rebuild can renumber it: compare files with
scripts/diff_data.py, which puts the step lists back first. (Content-hash keys would keep their
numbers, but didn't compress: brotli 135 KB vs 84 KB.)

expandMovesets in src/app/useMovesets.ts is the app's reader.
"""

import json
import os

PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "game", "movesets.json")
HANDS = ("1h", "2h")


def dumps(value):
    """@returns value's JSON as the data files are written: compact, with non-ASCII characters kept"""
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False)


def step_lists(entry):
    """@returns a weapon entry's step list containers and attack names: (dict, attack) pairs"""
    containers = [entry[hands] for hands in HANDS if hands in entry]
    containers += [entry["timing"][hands] for hands in HANDS if hands in entry.get("timing", {})]
    return [(container, attack) for container in containers for attack in container]


def pool_movesets(movesets):
    """@returns the file's content for movesets (weapon -> entry): the entries with their step lists
    replaced by pool indices, and the pool"""
    pool = {}
    weapons = {}
    for weapon, entry in movesets.items():
        entry = json.loads(dumps(entry))
        for container, attack in step_lists(entry):
            container[attack] = pool.setdefault(dumps(container[attack]), len(pool))
        weapons[weapon] = entry
    return {"pool": [json.loads(text) for text in pool], "weapons": weapons}


def expand_movesets(data):
    """@returns the weapon entries of the file's content with the pool's step lists put back (equal
    attacks share one list); content without a pool (an older file) is returned as it is"""
    if not isinstance(data, dict) or set(data) != {"pool", "weapons"}:
        return data
    pool = data["pool"]
    for entry in data["weapons"].values():
        for container, attack in step_lists(entry):
            container[attack] = pool[container[attack]]
    return data["weapons"]


def load(path=PATH):
    """@returns data/game/movesets.json's weapon entries (weapon -> entry), with the step lists in place"""
    with open(path, encoding="utf-8") as f:
        return expand_movesets(json.load(f))


def save(movesets, path=PATH):
    """Writes movesets (weapon -> entry) to data/game/movesets.json, pooling the step lists"""
    with open(path, "w", encoding="utf-8") as f:
        f.write(dumps(pool_movesets(movesets)))
