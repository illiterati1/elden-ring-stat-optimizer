"""
Print every TAE event of player animations, for finding cancels and their early windows by hand.

    python3 -I tae_events.py 3027010 39030400

Animation IDs as the game reports them (file * 1000000 + animation). Each line: start and end in
60 fps frames, the event type, and its first four int parameters. Type 0 is a ChrActionFlag (first
param the flag: 4 R1/R2, 16 L1, 26 roll, 32 jump/crouch, 87 input accepted); type 300 an
ActivateJumpTableEarly window (param = judge << 16 | jump table; judge 1 = equip load, 2 = weapon
weight rate).
"""
import os
import struct
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "scripts"))
from check_animations import Animations  # noqa: E402
from extract_tae import read_tae  # noqa: E402

animations = Animations("/mnt/c/Program Files (x86)/Steam/steamapps/common/ELDEN RING/Game")
for arg in sys.argv[1:]:
    number, anim_id = int(arg) // 1000000, int(arg) % 1000000
    _, anims, data, imports, _ = read_tae(os.path.join(animations.dir, f"a{number:02d}.tae"))
    print(arg, "imports", imports[anim_id] if anim_id in imports else "nothing")
    for start, end, event_type, params in anims.get(anim_id, []):
        print(f"  {start * 60:6.1f} {end * 60:6.1f} type {event_type:4d} {struct.unpack_from('<4i', data, params)}")
