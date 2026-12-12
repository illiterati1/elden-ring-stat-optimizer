"""
Print what changed in a data/game/*.json data file, one line per changed value, by its path in the file
(e.g. `/skills/Muleta/unique/Leontiel's Greatsword/timing/0/R1/holdWait 0.7 -> 0.884`). Use it after
a rebuild to check the diff only touches what you meant, or after a change to a file's format to check
it holds the same data. data/game/movesets.json is compared with its step lists put back in place
(movesets_file.py), so moving a step list in its pool isn't a change.

    python3 -I scripts/diff_data.py data/game/movesets.json           # the working tree's file against HEAD's
    python3 -I scripts/diff_data.py data/game/ashes.json main~3       # against another revision's
    python3 -I scripts/diff_data.py data/game/ashes.json --entries    # only which top-level entries changed
                                                                   # (e.g. /skills/<name>; --skills too)
    python3 -I scripts/diff_data.py data/game/movesets.json /tmp/movesets.json  # a file written elsewhere
                                                                   # (e.g. by Rust) against the file

Numbers compare by value (a whole number written as 12.0 is the 12 in the file).
"""

import json
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from movesets_file import expand_movesets  # noqa: E402

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
SHOWN = 300
ENTRY_OPTIONS = {"--entries", "--skills"}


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


def whole_as_int(text):
    """A JSON number with a fraction or exponent: as an int if it's a whole number (so 12.0 is 12),
    but not -0.0, which would lose its sign"""
    value = float(text)
    return int(value) if value.is_integer() and not (value == 0 and text.startswith("-")) else value


def read(path, text):
    """@returns a data file's content, with data/game/movesets.json's pool expanded"""
    data = json.loads(text, parse_float=whole_as_int)
    return expand_movesets(data) if os.path.basename(path) == "movesets.json" else data


def main(argv):
    args = [arg for arg in argv if arg not in ENTRY_OPTIONS]
    paths = [arg for arg in args if arg.endswith(".json")]
    revisions = [arg for arg in args if not arg.endswith(".json")]
    if len(paths) == 2 and not revisions:
        # a file against another: the first is the old one
        old_path, new_path = paths
        with open(old_path, encoding="utf-8") as old_file, open(new_path, encoding="utf-8") as new_file:
            old = read(old_path, old_file.read())
            new = read(old_path, new_file.read())
        changes = []
        walk(old, new, "", changes)
        for path, change in changes:
            print(path, change)
        if not changes:
            print(f"no changes from {old_path}")
        return
    if len(paths) != 1 or len(revisions) > 1:
        sys.exit(__doc__)
    # (from the current folder or the repository's; relative to the repository, as git show takes it)
    full_path = paths[0] if os.path.exists(paths[0]) else os.path.join(ROOT, paths[0])
    path = os.path.relpath(os.path.abspath(full_path), os.path.abspath(ROOT)).replace(os.sep, "/")
    revision = revisions[0] if revisions else "HEAD"
    old = read(
        path,
        subprocess.run(
            ["git", "-C", ROOT, "show", f"{revision}:{path}"], capture_output=True, text=True, check=True
        ).stdout,
    )
    with open(os.path.join(ROOT, path), encoding="utf-8") as file:
        new = read(path, file.read())
    changes = []
    walk(old, new, "", changes)
    if ENTRY_OPTIONS & set(argv):
        # /skills/<name>/... or /<other top-level key>/<name>/...
        for entry in dict.fromkeys("/".join(path.split("/")[:3]) for path, _ in changes):
            print(entry)
    else:
        for path, change in changes:
            print(path, change)
    if not changes:
        print(f"no changes from {revision}")


if __name__ == "__main__":
    main(sys.argv[1:])
