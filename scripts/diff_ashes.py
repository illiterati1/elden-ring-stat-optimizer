"""
Print what changed in public/ashes.json, one line per changed value, by its path in the file (e.g.
`/skills/Muleta/unique/Leontiel's Greatsword/timing/0/R1/holdWait 0.7 -> 0.884`). Use it after a
rebuild to check the diff only touches the skills you meant. diff_data.py with public/ashes.json.

    python3 -I scripts/diff_ashes.py            # the working tree's file against HEAD's
    python3 -I scripts/diff_ashes.py main~3     # against another revision's
    python3 -I scripts/diff_ashes.py --skills   # only which skills (and other top-level entries) changed
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from diff_data import main  # noqa: E402

main(["public/ashes.json", *sys.argv[1:]])
