"""
Print what changed in public/ashes.json, one line per changed value, by its path in the file (e.g.
`/skills/Muleta/unique/Leontiel's Greatsword/timing/0/R1/holdWait 0.7 -> 0.884`). Use it after a
rebuild to check the diff only touches the skills you meant.

    python3 -I scripts/diff_ashes.py            # the working tree's file against HEAD's
    python3 -I scripts/diff_ashes.py main~3     # against another revision's
    python3 -I scripts/diff_ashes.py --skills   # only which skills (and other top-level entries) changed
"""

import json
import os
import subprocess
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
PATH = "public/ashes.json"
SHOWN = 300


def short(value):
    text = json.dumps(value)
    return text if len(text) <= SHOWN else text[:SHOWN] + "…"


def walk(old, new, path, changes):
    if type(old) is not type(new):
        changes.append((path, f"{short(old)} -> {short(new)}"))
    elif isinstance(old, dict):
        for key in sorted(set(old) | set(new)):
            if key not in old:
                changes.append((f"{path}/{key}", f"added {short(new[key])}"))
            elif key not in new:
                changes.append((f"{path}/{key}", "removed"))
            else:
                walk(old[key], new[key], f"{path}/{key}", changes)
    elif isinstance(old, list) and len(old) == len(new):
        for index, (old_item, new_item) in enumerate(zip(old, new)):
            walk(old_item, new_item, f"{path}/{index}", changes)
    elif old != new:
        changes.append((path, f"{short(old)} -> {short(new)}"))


args = [arg for arg in sys.argv[1:] if arg != "--skills"]
revision = args[0] if args else "HEAD"
old = json.loads(
    subprocess.run(
        ["git", "-C", ROOT, "show", f"{revision}:{PATH}"], capture_output=True, text=True, check=True
    ).stdout
)
with open(os.path.join(ROOT, PATH), encoding="utf-8") as file:
    new = json.load(file)
changes = []
walk(old, new, "", changes)
if "--skills" in sys.argv:
    # /skills/<name>/... or /<other top-level key>/<name>/...
    for entry in dict.fromkeys("/".join(path.split("/")[:3]) for path, _ in changes):
        print(entry)
else:
    for path, change in changes:
        print(path, change)
if not changes:
    print(f"no changes from {revision}")
