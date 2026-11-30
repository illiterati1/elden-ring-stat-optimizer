"""
Look up rows of the game's param tables (data/<Param>-vanilla.csv), instead of one-off CSV readers.

Usage:
  python3 -I scripts/param.py <param> <row ...> [--fields REGEX] [--all] [--diff]

<param>  a table name, its start or a part of it, any case: AtkParam_Pc, atk, bullet, speffect, EquipParamWeapon…
<row>    an ID (2300800) or an ID pattern (1014010*, *590).
--fields only fields whose name matches REGEX (case-insensitive), e.g. "stamina|refId", with
         their values even when 0 or default.
--all    also print fields that are 0, -1, empty or the table's most common value for that field
         (left out by default, e.g. SpEffect's 1.0 rates).
--diff   only fields whose value differs between the matched rows, as one line per field.

Every vanilla table starts with id,rowName; rowName is always empty, so rows are found by ID.
(data/EquipParamWeapon.csv, without -vanilla, is a different export with an ID column; this reads
only the -vanilla ones.)
"""

import csv
from collections import Counter
import fnmatch
import re
import sys
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data"
EMPTY = {"0", "0.0", "-1", "-1.0", ""}
MAX_ROWS = 50


def table(name: str) -> Path:
    tables = sorted(DATA.glob("*-vanilla.csv"))
    names = {p.name[: -len("-vanilla.csv")]: p for p in tables}
    for key, path in names.items():
        if key.lower() == name.lower():
            return path
    matches = [p for key, p in names.items() if key.lower().startswith(name.lower())]
    if not matches:
        matches = [p for key, p in names.items() if name.lower() in key.lower()]
    if len(matches) != 1:
        found = ", ".join(p.name for p in matches) or ", ".join(names)
        sys.exit(f"param {name!r}: {'ambiguous' if matches else 'no match'} ({found})")
    return matches[0]


def wanted(row: dict, patterns: list[str]) -> bool:
    return any(fnmatch.fnmatchcase(row["id"], pattern) for pattern in patterns)


def main(argv: list[str]) -> None:
    args, fields, show_all, diff = [], None, False, False
    it = iter(argv)
    for arg in it:
        if arg == "--fields":
            fields = re.compile(next(it), re.I)
        elif arg == "--all":
            show_all = True
        elif arg == "--diff":
            diff = True
        else:
            args.append(arg)
    if len(args) < 2:
        sys.exit(__doc__)
    path = table(args[0])
    with path.open(encoding="utf-8-sig", newline="") as f:
        table_rows = list(csv.DictReader(f))
    rows = [row for row in table_rows if wanted(row, args[1:])]
    if not rows:
        sys.exit(f"{path.name}: no row matches {' '.join(args[1:])}")
    if len(rows) > MAX_ROWS:
        print(f"{len(rows)} rows match; showing the first {MAX_ROWS}")
        rows = rows[:MAX_ROWS]
    keys = [k for k in rows[0] if k not in ("id", "rowName") and (not fields or fields.search(k))]
    if diff:
        print("field\t" + "\t".join(row["id"] for row in rows))
        for key in keys:
            values = [row[key] for row in rows]
            if len(set(values)) > 1:
                print(key + "\t" + "\t".join(values))
        return
    # Each field's most common value in the table is its default (0, -1, or 1.0 for SpEffect rates)
    defaults = {k: Counter(row[k] for row in table_rows).most_common(1)[0][0] for k in keys}
    for row in rows:
        shown = [f"{k}={row[k]}" for k in keys if show_all or fields or row[k] not in EMPTY | {defaults[k]}]
        print(f"{row['id']}: " + " ".join(shown))


if __name__ == "__main__":
    main(sys.argv[1:])
