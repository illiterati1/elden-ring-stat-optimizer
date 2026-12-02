// Scratch, read-only: find the player's active SpEffect list.
// sp-probe.exe          tries each pointer in the player ChrIns as SpecialEffect: [P+8] = first entry,
//                       entry +8 = id, next at +0x30 (the commonly cited layout), prints chains
// sp-probe.exe <hex off> <hex idOff> <hex nextOff>   walks that layout and prints the ids
using System;
using System.Collections.Generic;
public static class SpProbe {
    static Mem m;
    static List<int> Walk(long first, int idOff, int nextOff) {
        var ids = new List<int>(); var seen = new HashSet<long>();
        for (long e = first; e != 0 && ids.Count < 200 && seen.Add(e); e = m.Ptr(e + nextOff)) {
            int id = m.I32(e + idOff); if (id == int.MinValue) break; ids.Add(id);
        }
        return ids;
    }
    public static void Main(string[] a) {
        m = Mem.Attach(); if (m == null) { Console.WriteLine("game not running"); return; }
        long w = m.Ptr(m.Rip(m.Scan("48 8B 05 ?? ?? ?? ?? 48 85 C0 74 0F 48 39 88"), 3, 7));
        long player = m.Ptr(w + 0x1E508);
        Console.WriteLine("player ChrIns {0:X}", player);
        if (a.Length == 3) {
            int off = Convert.ToInt32(a[0], 16), idOff = Convert.ToInt32(a[1], 16), nextOff = Convert.ToInt32(a[2], 16);
            long sp = m.Ptr(player + off);
            Console.WriteLine(string.Join(" ", Walk(m.Ptr(sp + 8), idOff, nextOff)));
            return;
        }
        for (int off = 0; off < 0x600; off += 8) {
            long p = m.Ptr(player + off); if (p < 0x10000) continue;
            for (int head = 0; head <= 0x10; head += 8) {
                long first = m.Ptr(p + head); if (first < 0x10000) continue;
                for (int idOff = 0; idOff <= 0x10; idOff += 4)
                    for (int nextOff = 0x8; nextOff <= 0x40; nextOff += 8) {
                        if (nextOff == idOff || nextOff == idOff - 4) continue;
                        var ids = Walk(first, idOff, nextOff);
                        // a real list: 3+ entries, all plausible param ids
                        if (ids.Count < 3 || ids.Exists(i => i <= 0 || i > 999999999)) continue;
                        Console.WriteLine("+{0:X} head+{1:X} id+{2:X} next+{3:X}: {4}", off, head, idOff, nextOff,
                            string.Join(" ", ids.GetRange(0, Math.Min(25, ids.Count))));
                    }
            }
        }
    }
}
