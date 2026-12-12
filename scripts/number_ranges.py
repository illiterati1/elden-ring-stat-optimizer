#!/usr/bin/env python3
"""Spike: range and precision of every numeric field in the game data files.

For each field (a JSON path with map keys and list positions collapsed) prints: count, min, max,
the value needing the most float mantissa bits (and how many), the value with the most significant
decimal digits, whether all values are integers, and how many are exact as 32-bit floats.

Path collapsing:
- object keys are kept when they look like field names, collapsed to {*} when the object is a map:
  numeric keys, keys that aren't camelCase field names, or more than MAP_KEYS distinct keys
  seen at that path across all its instances (weapon/attack/enemy names)
- list positions are kept as [i] where lists at that path are never longer than TUPLE_LEN (hit
  tuples like [mv, status mv, stance mv, type, details]), otherwise collapsed to []

Usage: python3 scripts/number_ranges.py [data dir] > ranges.md
"""
import json
import math
import re
import struct
import sys
from collections import defaultdict
from pathlib import Path

MAP_KEYS = 40
# Field names are camelCase identifiers (or "1h"/"2h"); keys like "R1", "Charged R2", "#1" are names
FIELD_NAME = re.compile(r"^(?:[a-z][A-Za-z0-9_]*|[12]h)$")
TUPLE_LEN = 5
FILES = [
    "regulation-vanilla-v1.17.js",
    "movesets.json",
    "ashes.json",
    "enemies.json",
    "buffs.json",
    "ammo.json",
    "buffable.json",
]


def step_name(kind, step, parent, maps, lengths):
    """One path step for display: maps → {*}, long lists → [], else the key / [i]."""
    if kind == "key":
        return ".{*}" if step.lstrip("-").isdigit() or parent in maps else f".{step}"
    return f"[{step}]" if lengths.get(parent, 0) <= TUPLE_LEN else "[]"


def scan_shapes(value, path, maps, lengths, keys, new_lengths):
    """Distinct keys per object path and max length per list path, on display paths."""
    if isinstance(value, dict):
        keys[path].update(value)
        for k, v in value.items():
            scan_shapes(v, path + step_name("key", k, path, maps, lengths), maps, lengths, keys,
                        new_lengths)
    elif isinstance(value, list):
        new_lengths[path] = max(new_lengths[path], len(value))
        for i, v in enumerate(value):
            scan_shapes(v, path + step_name("index", i, path, maps, lengths), maps, lengths, keys,
                        new_lengths)


def find_shapes(data):
    """Repeat until stable: collapsing one level merges paths below it, so their key counts grow."""
    maps, lengths = set(), {}
    while True:
        keys, new_lengths = defaultdict(set), defaultdict(int)
        scan_shapes(data, "", maps, lengths, keys, new_lengths)
        new_maps = {p for p, k in keys.items()
                    if len(k) > MAP_KEYS or not all(FIELD_NAME.match(key) for key in k)}
        if new_maps == maps and dict(new_lengths) == lengths:
            return maps, lengths
        maps, lengths = new_maps, dict(new_lengths)


def mantissa_bits(x: float) -> int:
    """Significant bits of x's binary mantissa (1-53); 0 for 0."""
    if x == 0 or not math.isfinite(x):
        return 0
    m, _ = math.frexp(abs(x))
    n = int(m * (1 << 53))
    return 53 - ((n & -n).bit_length() - 1)


def decimal_digits(x: float) -> int:
    """Significant decimal digits of the shortest round-trip repr of x."""
    if x == 0 or not math.isfinite(x):
        return 0
    digits = repr(float(abs(x))).split("e")[0].replace(".", "").lstrip("0")
    return len(digits.rstrip("0")) or 1


def f32_exact(x: float) -> bool:
    try:
        return struct.unpack("f", struct.pack("f", x))[0] == x
    except OverflowError:
        return False


class Stats:
    def __init__(self):
        self.count = 0
        self.min = math.inf
        self.max = -math.inf
        self.bits = (-1, None)
        self.digits = (-1, None)
        self.ints = True
        self.f32 = 0
        self.nonfinite = 0

    def add(self, x):
        self.count += 1
        if isinstance(x, float) and not math.isfinite(x):
            self.nonfinite += 1
            return
        x = float(x)
        self.min = min(self.min, x)
        self.max = max(self.max, x)
        if (b := mantissa_bits(x)) > self.bits[0]:
            self.bits = (b, x)
        if (d := decimal_digits(x)) > self.digits[0]:
            self.digits = (d, x)
        self.ints &= x.is_integer()
        self.f32 += f32_exact(x)


def walk(value, path, maps, lengths, stats):
    if isinstance(value, dict):
        for k, v in value.items():
            walk(v, path + step_name("key", k, path, maps, lengths), maps, lengths, stats)
    elif isinstance(value, list):
        for i, v in enumerate(value):
            walk(v, path + step_name("index", i, path, maps, lengths), maps, lengths, stats)
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        stats[path or "(root)"].add(value)


def fmt(x):
    if x is None:
        return ""
    return str(int(x)) if float(x).is_integer() and abs(x) < 1e15 else repr(x)


def main():
    public = Path(sys.argv[1] if len(sys.argv) > 1 else "data/game")
    print("# Numeric fields in the game data: range and precision\n")
    print("bits = float mantissa bits the value needs (f32 holds 24, f64 53); "
          "digits = significant decimal digits; f32 = values exact as 32-bit floats.\n")
    for name in FILES:
        data = json.loads((public / name).read_text())
        maps, lengths = find_shapes(data)
        stats = defaultdict(Stats)
        walk(data, "", maps, lengths, stats)
        print(f"## {name}\n")
        print("| field | count | min | max | most bits | value | most digits | value | ints | f32 exact |")
        print("|---|---|---|---|---|---|---|---|---|---|")
        for path in sorted(stats):
            s = stats[path]
            extra = f" ({s.nonfinite} non-finite)" if s.nonfinite else ""
            print(f"| `{path}` | {s.count}{extra} | {fmt(s.min)} | {fmt(s.max)} | {s.bits[0]} | "
                  f"{fmt(s.bits[1])} | {s.digits[0]} | {fmt(s.digits[1])} | "
                  f"{'yes' if s.ints else 'no'} | {s.f32}/{s.count - s.nonfinite} |")
        print()


if __name__ == "__main__":
    main()
