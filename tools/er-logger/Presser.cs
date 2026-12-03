// Times a stance attack exactly, for Rellana's Cameo tests: holds L2 (the F key), waits for the
// stance to start (its animation xxx040050), presses R1 or R2 a set number of frames into it (frames
// from the stance's start, since some skills' bonus is ready before their hold, 040051), and reports
// whether the attack got the Cameo's bonus (SpEffect 20382204 while the attack's 20382206 is on).
// One try per frame offset, from..to; without them, it first holds the stance once to see when
// 20382202 (the bonus being ready) comes on, T frames into the stance, and tries T-4..T+4. With
// --weapons N it then switches the right weapon (right arrow) and does the same, N weapons in all.
// Inputs go to the focused window through SendInput, so the game must have focus; run the logger
// alongside for the hits. Reads memory only.
//
//   presser.exe r2 65 72             R2 (Ctrl+left click) at 65, 66, ... 72 frames into the stance
//   presser.exe r1 15 22             R1 (left click)
//   presser.exe r2 --weapons 3       around each of the 3 right-hand weapons' own ready frame
//
// Backstep, rolling and crouching attacks: taps the backstep (Shift, no direction), rolls (Shift with
// W held, forward) or crouches (C), presses R1
// k frames after its animation starts, and reports when the backstep or crouch started after the
// press and release, which animation it was (by equip load: backsteps 0270x0, rolls 0271x0), and
// which attack started when (030400 backstep R1, 0303x0 crouching R1, 030000 a plain R1: too late).
// With --next, it then does the same move again n frames after the attack starts and R1s k frames
// into that: when the second move started (never: too early, and not buffered) and the
// attack-to-attack gap, the chain's cycle.
//   presser.exe backstep 0 20                 R1 at 0..20 frames into the backstep
//   presser.exe roll 30 45 --next 50 60       R1 at 30..45 into a forward roll, roll again 50..60 in
//   presser.exe crouch 12 12 --next 20 40     R1 at 12, then crouch again 20..40 frames into the attack
//
// Jumping attacks: jumps (Space; --moving: W held, forward), R1 or R2 k frames after the jump's
// animation starts, and lists the animation changes and stamina drops (the jump's, then the attack's
// = its hit window opening) in frames from the jump's start, which give the hit and the landing.
//   presser.exe jump r2 0 40 --reps 2        R2 at 0..40 frames into a standing jump, twice each
//   presser.exe jump r1 5 30 --moving        R1 into a forward jump
//
// Running attacks: holds forward (W) and the dash (Shift) together, R1 or R2 k frames after, and
// lists the attack animations (0302x0 running, 0300x0 plain) and stamina drops (each attack's) in
// frames from that press. With --next, it keeps
// both held and presses again n frames after the first attack's stamina drop: the drop-to-drop gap
// is the chain's cycle.
//   presser.exe run r1 0 40                 R1 at 0..40 frames into the dash press
//   presser.exe run r2 30 30 --next 0 20    R2 at 30, again 0..20 frames after its stamina drop
// Enemy attacks: waits for any enemy to start an animation (a001_003011 or 1003011), presses R1, R2
// or L2 (a skill: its 04xxxx counts as your attack) k frames after it starts, and lists that enemy's animation changes and HP drops and your
// attack's start, in frames from the enemy animation's start. Each try waits for the next time it
// starts (up to 15 minutes), so stand in range and let the enemy attack.
//   presser.exe enemy a001_003011 r1 40 95 --step 5   R1 at 40, 45, ... 95 frames into it
//   presser.exe enemy a001_003011 r2 5 20 --step 5 --hold 1500   charged R2s (held 1.5 s; default 40 ms)
// Bindings: L2 = F, R1 = left click, R2 = Ctrl+left click, switch right weapon = right arrow, roll
// (backstep, dash) = Shift, forward = W, crouch = C, jump = Space (2026-12-02).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public static class Presser {
    [DllImport("winmm.dll")] static extern uint timeBeginPeriod(uint ms);
    [DllImport("user32.dll")] static extern uint SendInput(uint n, INPUT[] inputs, int size);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
    static bool GameFocused() { uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); return Process.GetProcessesByName("eldenring").Length > 0 && pid == Process.GetProcessesByName("eldenring")[0].Id; }
    [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct INPUT { [FieldOffset(0)] public uint type; [FieldOffset(8)] public MOUSEINPUT mi; [FieldOffset(8)] public KEYBDINPUT ki; }
    const uint KEY_EXTENDED = 0x1, KEY_SCANCODE = 0x8, KEY_UP = 0x2, MOUSE_LEFTDOWN = 0x2, MOUSE_LEFTUP = 0x4;
    const ushort SCAN_L2 = 0x21, SCAN_CTRL = 0x1D, SCAN_RIGHT = 0x4D; // right arrow: extended
    const ushort SCAN_SHIFT = 0x2A, SCAN_C = 0x2E, SCAN_W = 0x11, SCAN_SPACE = 0x39;
    const double FRAME_MS = 1000.0 / 60;

    static void Key(ushort scan, bool down) { Key(scan, down, false); }
    static void Key(ushort scan, bool down, bool extended) {
        var i = new INPUT { type = 1 }; i.ki.scan = scan; i.ki.flags = KEY_SCANCODE | (down ? 0 : KEY_UP) | (extended ? KEY_EXTENDED : 0);
        if (SendInput(1, new[] { i }, Marshal.SizeOf(typeof(INPUT))) != 1) Console.WriteLine("SendInput failed: " + Marshal.GetLastWin32Error());
    }
    static void Click(bool down) {
        var i = new INPUT { type = 0 }; i.mi.flags = down ? MOUSE_LEFTDOWN : MOUSE_LEFTUP;
        SendInput(1, new[] { i }, Marshal.SizeOf(typeof(INPUT)));
    }

    static Mem m; static long wcm, gdm;
    static Stopwatch clock = Stopwatch.StartNew();
    static long Player() { return m.Ptr(m.Ptr(wcm) + 0x1E508); }
    // the right hand's weapon: PlayerGameData ([GameDataMan]+8) +32C slot, +39C + slot * 8 its ID
    static int RightWeapon() { long pgd = m.Ptr(m.Ptr(gdm) + 8); int slot = m.I32(pgd + 0x32C); return slot < 0 || slot > 2 ? -1 : m.I32(pgd + 0x39C + slot * 8); }
    static int Anim() { return m.I32(m.Ptr(m.Ptr(Player() + 0x190) + 0x18) + 0xD0); }
    // stamina and max stamina (the data module, [ChrIns+190]+0: +154, +158)
    static bool StaminaFull() { long d = m.Ptr(m.Ptr(Player() + 0x190)); return m.I32(d + 0x154) >= m.I32(d + 0x158); }
    // a ground attack's animation: 03xxxx
    static bool IsAttack(int anim) { return anim % 1000000 / 10000 == 3; }
    // the player's active SpEffect IDs ([ChrIns+178]+8 list: ID +8, next +30)
    static HashSet<int> Effects() {
        var ids = new HashSet<int>(); var seen = new HashSet<long>();
        long sp = m.Ptr(Player() + 0x178); if (sp == 0) return ids;
        for (long e = m.Ptr(sp + 8); e != 0 && ids.Count < 500 && seen.Add(e); e = m.Ptr(e + 0x30)) ids.Add(m.I32(e + 8));
        return ids;
    }
    static bool WaitFor(Func<bool> cond, double timeoutMs) {
        double end = clock.Elapsed.TotalMilliseconds + timeoutMs;
        while (clock.Elapsed.TotalMilliseconds < end) { if (cond()) return true; Thread.Sleep(0); }
        return false;
    }

    // idle for half a second: out of the stance and its hold, and no stance attack on (its 20382206;
    // some skills' animation IDs stay on their last animation when idle, so that alone can't tell)
    static bool Busy() { int x = Anim() % 1000000; return x == 40050 || x == 40051 || Effects().Contains(20382206); }
    static bool WaitIdle() { return WaitFor(() => !Busy() && !WaitFor(Busy, 500), 15000); }

    // Holds the stance without attacking: when 20382202 comes on and when the hold (040051) starts,
    // in frames from the stance's start (040050), each NaN if it doesn't
    static double[] ReadyFrame() {
        Key(SCAN_L2, true);
        double start = double.NaN, hold = double.NaN, ready = double.NaN;
        WaitFor(() => {
            double now = clock.Elapsed.TotalMilliseconds; int anim = Anim() % 1000000;
            if (double.IsNaN(start) && anim == 40050) start = now;
            if (double.IsNaN(hold) && anim == 40051) hold = now;
            if (double.IsNaN(ready) && !double.IsNaN(start) && Effects().Contains(20382202)) ready = now;
            return !double.IsNaN(ready) && !double.IsNaN(hold);
        }, 4000);
        Key(SCAN_L2, false);
        return new[] { (ready - start) / FRAME_MS, (hold - start) / FRAME_MS };
    }

    // One try: R1/R2 k frames into the stance. Returns the result line, or null to stop
    static string Try(string button, int k) {
        bool r2 = button == "r2";
        if (!WaitIdle()) { Console.WriteLine("never idle; stopping"); return null; }
        if (!GameFocused()) { Console.WriteLine("game lost focus; stopping"); return null; }
        Key(SCAN_L2, true);
        bool started = WaitFor(() => Anim() % 1000000 == 40050, 5000);
        double t0 = clock.Elapsed.TotalMilliseconds;
        if (!started) { Key(SCAN_L2, false); Console.WriteLine("no stance animation (40050) after L2; is a stance skill equipped?"); return null; }
        double at = t0 + k * FRAME_MS;
        while (clock.Elapsed.TotalMilliseconds < at) { }
        double pressed = clock.Elapsed.TotalMilliseconds;
        if (r2) Key(SCAN_CTRL, true);
        Click(true);
        Thread.Sleep(40);
        Click(false);
        if (r2) Key(SCAN_CTRL, false);
        bool left = WaitFor(() => { int x = Anim() % 1000000; return x != 40050 && x != 40051; }, 1000);
        double attackStart = clock.Elapsed.TotalMilliseconds;
        int attackAnim = Anim();
        Key(SCAN_L2, false);
        // through the attack (while its 20382206 is on): did 20382204 come on?
        bool bonus = false, own = false;
        WaitFor(() => {
            var fx = Effects();
            bool on = fx.Contains(20382206);
            if (on) own = true;
            if (on && fx.Contains(20382204)) bonus = true;
            return own && !on;
        }, 6000);
        string line = string.Format("{0} at {1,2} frames: pressed {2:F1} ms into the stance, attack {3} started {4}, {5}",
            button, k, pressed - t0, attackAnim,
            left ? string.Format("{0:F1} ms ({1:F1} frames) in", attackStart - t0, (attackStart - t0) / FRAME_MS) : "never",
            bonus ? "BONUS" : own ? "no bonus" : "no 20382206 (not a stance attack?)");
        Console.WriteLine(line);
        Thread.Sleep(800);
        return line;
    }

    static double Now() { return clock.Elapsed.TotalMilliseconds; }
    // settled: full stamina and the same animation for half a second (the animation ID stays on the
    // last one when idle, so it alone can't tell)
    static bool WaitSettled() {
        return WaitFor(() => { int x = Anim(); return StaminaFull() && !WaitFor(() => Anim() != x || !StaminaFull(), 500); }, 15000);
    }
    // Presses (for up to 40 ms, letting go as soon as it starts) and returns when started() came true,
    // NaN if not within timeoutMs; down and up are when the button went down and up
    static double Tap(Action<bool> press, Func<bool> started, double timeoutMs, out double down, out double up) {
        down = Now(); press(true);
        double t = WaitFor(started, 40) ? Now() : double.NaN;
        press(false); up = Now();
        if (double.IsNaN(t) && WaitFor(started, timeoutMs)) t = Now();
        return t;
    }
    static double Frames(double ms) { return ms / FRAME_MS; }

    // One try: backstep, roll or crouch, R1 k frames into it; with next >= 0, the same move again next
    // frames into the attack and R1 k frames into that. Returns the result line, or null to stop
    static string MoveTry(string move, int k, int next) {
        ushort scan = move == "crouch" ? SCAN_C : SCAN_SHIFT;
        bool roll = move == "roll";
        // a roll: W held from just before the Shift tap until the roll has started
        Action<bool> press = b => Key(scan, b);
        Action holdW = () => { if (roll) { Key(SCAN_W, true); Thread.Sleep(20); } };
        Action letGoW = () => { if (roll) Key(SCAN_W, false); };
        if (!WaitSettled()) { Console.WriteLine("never settled; stopping"); return null; }
        if (!GameFocused()) { Console.WriteLine("game lost focus; stopping"); return null; }
        double down, up;
        int before = Anim();
        holdW();
        double t0 = Tap(press, () => Anim() != before, 1000, out down, out up);
        letGoW();
        if (double.IsNaN(t0)) { Console.WriteLine("no " + move + " animation; stopping"); return null; }
        int moveAnim = Anim();
        string line = string.Format("R1 at {0,2} frames: {1} {2} started {3:F1} frames after the press ({4:F1} after the release)",
            k, move, moveAnim, Frames(t0 - down), Frames(t0 - up));
        // R1 k frames into it: when the attack (03xxxx) starts
        Func<double, Tuple<double, int>> attack = start => {
            double at = start + k * FRAME_MS; while (Now() < at) { }
            double d, u;
            double t = Tap(b => Click(b), () => IsAttack(Anim()), 2000, out d, out u);
            return Tuple.Create(t, Anim());
        };
        var a1 = attack(t0);
        if (double.IsNaN(a1.Item1)) { Console.WriteLine(line + ", no attack"); Thread.Sleep(800); return line + ", no attack"; }
        line += string.Format(", attack {0} {1:F1} frames in", a1.Item2, Frames(a1.Item1 - t0));
        if (next >= 0) {
            double at = a1.Item1 + next * FRAME_MS; while (Now() < at) { }
            // the same animation as the first backstep or crouch, which the attack can't be
            holdW();
            double t1 = Tap(press, () => Anim() == moveAnim, 3000, out down, out up);
            letGoW();
            line += string.Format("; {0} again at {1} frames into the attack: ", move, next);
            if (double.IsNaN(t1)) line += "never started";
            else {
                line += string.Format("started {0:F1} frames in ({1:F1} after the press)", Frames(t1 - a1.Item1), Frames(t1 - down));
                var a2 = attack(t1);
                line += double.IsNaN(a2.Item1) ? ", no attack"
                    : string.Format(", attack {0} {1:F1} frames in, {2:F1} frames after the first attack", a2.Item2, Frames(a2.Item1 - t1), Frames(a2.Item1 - a1.Item1));
            }
        }
        Console.WriteLine(line);
        Thread.Sleep(800);
        return line;
    }

    // One try: jump (Space; with W held from just before it until the attack press when moving), R1 or
    // R2 k frames after the jump's animation (2020x0) starts, then 2.5 s of the player's animation
    // changes and stamina drops, in frames from the jump's start. The in-air attack has no animation of
    // its own (it stays 2020x0): its stamina drop is the hit window opening, and the animation after
    // the jump tells the landing (an attack's 03xxxx, or the late one's). Returns the result line, or
    // null to stop
    static string JumpTry(string button, int k, bool moving) {
        if (!WaitSettled()) { Console.WriteLine("never settled; stopping"); return null; }
        if (!GameFocused()) { Console.WriteLine("game lost focus; stopping"); return null; }
        var events = new List<string>();
        int anim = Anim(); long sp = StaminaRaw(); double origin = double.NaN, pressT = double.NaN;
        // records changes since the last call, at their time from the jump's start (filled in later)
        var times = new List<double>(); var texts = new List<string>();
        Action sample = () => {
            int a = Anim(); long s = StaminaRaw(); double now = Now();
            if (a != anim) { times.Add(now); texts.Add("anim " + a); anim = a; }
            if (s < sp) { times.Add(now); texts.Add("-" + (sp - s)); }
            sp = s;
        };
        Func<Func<bool>, double, bool> waitSampling = (cond, ms) => WaitFor(() => { sample(); return cond(); }, ms);
        if (moving) { Key(SCAN_W, true); Thread.Sleep(20); }
        double down = Now(); Key(SCAN_SPACE, true);
        bool jumped = waitSampling(() => IsJump(anim), 1000);
        if (jumped) origin = Now();
        int jumpAnim = anim;
        Key(SCAN_SPACE, false);
        if (!jumped) { if (moving) Key(SCAN_W, false); Console.WriteLine("no jump animation; stopping"); return null; }
        double at = origin + k * FRAME_MS; while (Now() < at) sample();
        pressT = Now();
        if (button == "r2") Key(SCAN_CTRL, true);
        Click(true); waitSampling(() => false, 40); Click(false);
        if (button == "r2") Key(SCAN_CTRL, false);
        if (moving) Key(SCAN_W, false);
        waitSampling(() => false, 2500);
        var line = new System.Text.StringBuilder();
        line.AppendFormat("{0}{1} at {2,2}: jump {3} {4:F1} frames after the press; pressed at {5:F1}:",
            moving ? "moving " : "", button, k, jumpAnim, Frames(origin - down), Frames(pressT - origin));
        for (int i = 0; i < times.Count; i++) line.AppendFormat(" {0}@{1:F1}", texts[i], Frames(times[i] - origin));
        Console.WriteLine(line); Thread.Sleep(300);
        return line.ToString();
    }
    static bool IsJump(int anim) { int x = anim % 1000000; return x >= 202000 && x < 203000; }
    static long StaminaRaw() { return m.I32(m.Ptr(m.Ptr(Player() + 0x190)) + 0x154); }

    // One try: holds forward (W) and the dash (Shift) together, R1 or R2 k frames after, and keeps
    // them held, so the dash comes back once the attack can be moved out of. The animation ID shows
    // only attacks (not the walk or dash) and stays on a running attack's after it, so each attack is
    // told by its stamina drop (5 or more at once: its first window opening). With next >= 0,
    // presses again next frames after the first attack's drop. Lists the animation changes (0302x0 a
    // running attack, 0300x0 a plain one) and drops in frames from the press of W and Shift, until a
    // second after the last press. Returns the result line, or null to stop
    static string RunTry(string button, int k, int next) {
        if (!WaitSettled()) { Console.WriteLine("never settled; stopping"); return null; }
        if (!GameFocused()) { Console.WriteLine("game lost focus; stopping"); return null; }
        int anim = Anim(); long sp = StaminaRaw();
        var times = new List<double>(); var texts = new List<string>(); var drops = new List<double>();
        Action sample = () => {
            int a = Anim(); long s = StaminaRaw(); double now = Now();
            if (a != anim) { times.Add(now); texts.Add("anim " + a); anim = a; }
            if (sp - s >= 5) { times.Add(now); texts.Add("-" + (sp - s)); drops.Add(now); }
            sp = s;
        };
        Func<Func<bool>, double, bool> waitSampling = (cond, ms) => WaitFor(() => { sample(); return cond(); }, ms);
        // presses the button; returns the time of the attack's stamina drop, NaN if none within 1.5 s
        Func<double> attack = () => {
            int before = drops.Count;
            if (button == "r2") Key(SCAN_CTRL, true);
            Click(true); waitSampling(() => false, 40); Click(false);
            if (button == "r2") Key(SCAN_CTRL, false);
            return waitSampling(() => drops.Count > before, 1500) ? drops[before] : double.NaN;
        };
        double origin = Now(); Key(SCAN_W, true); Key(SCAN_SHIFT, true);
        double at = origin + k * FRAME_MS; while (Now() < at) sample();
        double press1 = Now(), a1 = attack(), press2 = double.NaN, a2 = double.NaN;
        if (!double.IsNaN(a1) && next >= 0) {
            at = a1 + next * FRAME_MS; while (Now() < at) sample();
            press2 = Now(); a2 = attack();
        }
        waitSampling(() => false, 1000);
        Key(SCAN_SHIFT, false); Key(SCAN_W, false);
        var line = new System.Text.StringBuilder();
        line.AppendFormat("{0} at {1,2}", button, k);
        if (next >= 0) line.AppendFormat(", again {0,2} after", next);
        line.AppendFormat(": pressed at {0:F1}", Frames(press1 - origin));
        if (!double.IsNaN(press2)) line.AppendFormat(" and {0:F1}", Frames(press2 - origin));
        line.Append(":");
        for (int i = 0; i < times.Count; i++) line.AppendFormat(" {0}@{1:F1}", texts[i], Frames(times[i] - origin));
        if (double.IsNaN(a1)) line.Append("; no attack");
        else if (next >= 0) line.Append(double.IsNaN(a2) ? "; no second attack"
            : string.Format("; drops {0:F1} frames apart", Frames(a2 - a1)));
        Console.WriteLine(line); Thread.Sleep(300);
        return line.ToString();
    }

    // Every character other than the player: the ChrIns pointer vectors in WorldChrMan's first 0x20000
    // bytes (as the logger finds them: begin/end pairs whose entries all look like characters)
    static bool ValidChr(long ins) {
        if (ins < 0x10000 || (ins & 7) != 0) return false;
        long vt = m.Ptr(ins); if (vt < m.Base || vt >= m.Base + m.Size) return false;
        long mods = m.Ptr(ins + 0x190); if (mods == 0) return false;
        long data = m.Ptr(mods); if (data == 0) return false;
        int hp = m.I32(data + 0x138), maxHp = m.I32(data + 0x13C);
        return maxHp > 0 && maxHp < 100000000 && hp >= 0 && hp <= maxHp;
    }
    static List<long> Enemies() {
        var found = new HashSet<long>();
        long w = m.Ptr(wcm), player = Player();
        var b = m.Read(w, 0x20000); if (b == null) return new List<long>();
        for (int o = 0; o + 16 <= b.Length; o += 8) {
            long beg = BitConverter.ToInt64(b, o), end = BitConverter.ToInt64(b, o + 8);
            if (beg < 0x10000 || end <= beg || end - beg > 0x8000 || ((end - beg) & 7) != 0) continue;
            var vb = m.Read(beg, (int)(end - beg)); if (vb == null) continue;
            bool ok = true;
            for (int i = 0; i < vb.Length && ok; i += 8) ok = ValidChr(BitConverter.ToInt64(vb, i));
            if (ok) for (int i = 0; i < vb.Length; i += 8) found.Add(BitConverter.ToInt64(vb, i));
        }
        found.Remove(player);
        return new List<long>(found);
    }
    static int ChrAnim(long ins) { return m.I32(m.Ptr(m.Ptr(ins + 0x190) + 0x18) + 0xD0); }
    static int ChrHp(long ins) { return m.I32(m.Ptr(m.Ptr(ins + 0x190)) + 0x138); }

    // One try: waits (up to 15 min) for any enemy to start the animation target, R1 or R2 k frames
    // after it starts, then lists for 2.5 s that enemy's animation changes and HP drops and the
    // player's attack start, in frames from the enemy animation's start. Returns the result line, or
    // null to stop
    static string EnemyTry(int target, string button, int k, int hold) {
        if (!GameFocused()) { Console.WriteLine("game lost focus; stopping"); return null; }
        var enemies = Enemies();
        var last = new Dictionary<long, int>();
        foreach (var e in enemies) last[e] = ChrAnim(e);
        long who = 0; double origin = Now(), refresh = Now() + 2000;
        bool started = WaitFor(() => {
            if (Now() > refresh) { foreach (var e in Enemies()) if (!last.ContainsKey(e)) last[e] = ChrAnim(e); refresh = Now() + 2000; }
            foreach (var e in new List<long>(last.Keys)) {
                int a = ChrAnim(e);
                if (a == target && last[e] != target) { who = e; return true; }
                last[e] = a;
            }
            return false;
        }, 900000);
        if (!started) { Console.WriteLine("no enemy started " + target + " within 15 minutes; stopping"); return null; }
        origin = Now();
        int anim = target, hp = ChrHp(who), pAnim = Anim();
        var times = new List<double>(); var texts = new List<string>();
        Action sample = () => {
            int a = ChrAnim(who), h = ChrHp(who), p = Anim(); double now = Now();
            if (a != anim) { times.Add(now); texts.Add("anim " + a); anim = a; }
            if (h < hp) { times.Add(now); texts.Add("hit -" + (hp - h)); }
            if (p != pAnim && (IsAttack(p) || p % 1000000 / 10000 == 4)) { times.Add(now); texts.Add("attack " + p); }
            hp = h; pAnim = p;
        };
        double at = origin + k * FRAME_MS; while (Now() < at) sample();
        double pressT = Now();
        // L2 (F) is a key; R1 and R2 (Ctrl+) are the left click
        Action<bool> press = b => { if (button == "l2") Key(SCAN_L2, b); else { if (button == "r2" && b) Key(SCAN_CTRL, true); Click(b); if (button == "r2" && !b) Key(SCAN_CTRL, false); } };
        press(true); WaitFor(() => { sample(); return false; }, hold); press(false);
        WaitFor(() => { sample(); return false; }, 2500);
        var line = new System.Text.StringBuilder();
        line.AppendFormat("{0} at {1,3} (pressed {2:F1}) into npc {3} {4}:", button, k, Frames(pressT - origin),
            m.I32(who + 0x60), target);
        for (int i = 0; i < times.Count; i++) line.AppendFormat(" {0}@{1:F1}", texts[i], Frames(times[i] - origin));
        Console.WriteLine(line);
        return line.ToString();
    }

    // "a001_003011" or 1003011 → 1003011 (file × 1000000 + animation)
    static int ParseAnim(string s) {
        if (s.StartsWith("a") && s.Contains("_")) { var p = s.Substring(1).Split('_'); return int.Parse(p[0]) * 1000000 + int.Parse(p[1]); }
        return int.Parse(s);
    }

    static void EnemyMain(int target, string button, int from, int to, int step, int reps, int hold) {
        var results = new List<string>();
        for (int k = from; k <= to; k += step)
            for (int r = 0; r < reps; r++) {
                string line = EnemyTry(target, button, k, hold);
                if (line == null) { k = to; break; }
                results.Add(line);
            }
        Console.WriteLine("--- summary"); foreach (var r in results) Console.WriteLine(r);
    }

    static void RunMain(string button, int from, int to, int nextFrom, int nextTo, int reps) {
        var results = new List<string>();
        for (int k = from; k <= to; k++)
            for (int n = nextFrom; n <= nextTo; n++)
                for (int r = 0; r < reps; r++) {
                    string line = RunTry(button, k, n);
                    if (line == null) { k = to; n = nextTo; break; }
                    results.Add(line);
                }
        Console.WriteLine("--- summary"); foreach (var r in results) Console.WriteLine(r);
    }

    static void JumpMain(string button, int from, int to, bool moving, int reps) {
        var results = new List<string>();
        for (int k = from; k <= to; k++)
            for (int r = 0; r < reps; r++) {
                string line = JumpTry(button, k, moving);
                if (line == null) { k = to; break; }
                results.Add(line);
            }
        Console.WriteLine("--- summary"); foreach (var r in results) Console.WriteLine(r);
    }

    // backstep|roll|crouch [<from> <to>] [--next <from> <to>]: R1 at from..to (0..20 without them), then
    // each of the next frames (-1: none); false if the arguments aren't that
    static bool ParseMove(List<string> args, out int from, out int to, out int nextFrom, out int nextTo) {
        from = 0; to = 20; nextFrom = nextTo = -1;
        int ni = args.IndexOf("--next");
        if (ni >= 0) {
            if (ni + 2 >= args.Count) return false;
            nextFrom = int.Parse(args[ni + 1]); nextTo = int.Parse(args[ni + 2]); args.RemoveRange(ni, 3);
        }
        if (args.Count == 3) { from = int.Parse(args[1]); to = int.Parse(args[2]); }
        return args.Count == 1 || args.Count == 3;
    }

    static void MoveMain(string move, int from, int to, int nextFrom, int nextTo) {
        var results = new List<string>();
        for (int k = from; k <= to; k++)
            for (int n = nextFrom; n <= nextTo; n++) {
                string line = MoveTry(move, k, n);
                if (line == null) { k = to; break; }
                results.Add(line);
            }
        Console.WriteLine("--- summary"); foreach (var r in results) Console.WriteLine(r);
    }

    public static void Main(string[] a) {
        var args = new List<string>(a); int weapons = 1;
        int wi = args.IndexOf("--weapons");
        if (wi >= 0 && wi + 1 < args.Count) { weapons = int.Parse(args[wi + 1]); args.RemoveRange(wi, 2); }
        bool moving = args.Remove("--moving"); int reps = 1;
        int ri = args.IndexOf("--reps");
        if (ri >= 0 && ri + 1 < args.Count) { reps = int.Parse(args[ri + 1]); args.RemoveRange(ri, 2); }
        int hold = 40, hi = args.IndexOf("--hold");
        if (hi >= 0 && hi + 1 < args.Count) { hold = int.Parse(args[hi + 1]); args.RemoveRange(hi, 2); }
        int step = 1, si = args.IndexOf("--step");
        if (si >= 0 && si + 1 < args.Count) { step = Math.Max(1, int.Parse(args[si + 1])); args.RemoveRange(si, 2); }
        if (args.Count >= 3 && args[0] == "enemy" && (args[2] == "r1" || args[2] == "r2" || args[2] == "l2") && (args.Count == 3 || args.Count == 5)) {
            int target = ParseAnim(args[1]), ef = 0, et = 100;
            if (args.Count == 5) { ef = int.Parse(args[3]); et = int.Parse(args[4]); }
            timeBeginPeriod(1);
            Thread.CurrentThread.Priority = ThreadPriority.Highest;
            m = Mem.Attach(); if (m == null) { Console.WriteLine("game not running"); return; }
            wcm = m.Rip(m.Scan("48 8B 05 ?? ?? ?? ?? 48 85 C0 74 0F 48 39 88"), 3, 7);
            if (!GameFocused()) { Console.WriteLine("focus the game window..."); while (!GameFocused()) Thread.Sleep(100); }
            Console.WriteLine("game focused: waiting for an enemy to start " + target);
            EnemyMain(target, args[2], ef, et, step, reps, hold); return;
        }
        bool jump = args.Count >= 2 && args[0] == "jump" && (args[1] == "r1" || args[1] == "r2") && (args.Count == 2 || args.Count == 4);
        bool move = args.Count > 0 && (args[0] == "backstep" || args[0] == "roll" || args[0] == "crouch");
        // run r1|r2 [<from> <to>] [--next <from> <to>]: ParseMove on the arguments after "run"
        bool run = args.Count >= 2 && args[0] == "run" && (args[1] == "r1" || args[1] == "r2");
        var runArgs = run ? args.GetRange(1, args.Count - 1) : null;
        int mFrom = 0, mTo = 0, nFrom = 0, nTo = 0;
        bool ok = jump || (run ? ParseMove(runArgs, out mFrom, out mTo, out nFrom, out nTo)
                       : move ? ParseMove(args, out mFrom, out mTo, out nFrom, out nTo)
                       : (args.Count == 1 || args.Count == 3) && (args[0] == "r1" || args[0] == "r2"));
        if (!ok) {
            Console.WriteLine("usage: presser.exe r1|r2 [<from frame> <to frame>] [--weapons N]");
            Console.WriteLine("       presser.exe backstep|roll|crouch [<from frame> <to frame>] [--next <from> <to>]");
            Console.WriteLine("       presser.exe jump r1|r2 [<from frame> <to frame>] [--moving] [--reps N]");
            Console.WriteLine("       presser.exe run r1|r2 [<from frame> <to frame>] [--next <from> <to>] [--reps N]");
            Console.WriteLine("       presser.exe enemy <anim, e.g. a001_003011> r1|r2|l2 [<from frame> <to frame>] [--step N] [--reps N] [--hold ms]"); return;
        }
        string button = args[0];
        timeBeginPeriod(1);
        Thread.CurrentThread.Priority = ThreadPriority.Highest;
        m = Mem.Attach(); if (m == null) { Console.WriteLine("game not running"); return; }
        wcm = m.Rip(m.Scan("48 8B 05 ?? ?? ?? ?? 48 85 C0 74 0F 48 39 88"), 3, 7);
        gdm = m.Rip(m.Scan("48 8B 05 ?? ?? ?? ?? 48 85 C0 74 05 48 8B 40 58 C3 C3"), 3, 7);
        // Inputs go to the focused window: wait for the game's, then a moment to let go of the mouse
        if (!GameFocused()) { Console.WriteLine("focus the game window..."); while (!GameFocused()) Thread.Sleep(100); }
        Console.WriteLine("game focused: starting in 2 s");
        Thread.Sleep(2000);
        if (jump) {
            int jf = 0, jt = 40; if (args.Count == 4) { jf = int.Parse(args[2]); jt = int.Parse(args[3]); }
            JumpMain(args[1], jf, jt, moving, reps); return;
        }
        if (run) { RunMain(runArgs[0], mFrom, mTo, nFrom, nTo, reps); return; }
        if (move) { MoveMain(args[0], mFrom, mTo, nFrom, nTo); return; }
        var results = new List<string>();
        for (int w = 0; w < weapons; w++) {
            if (w > 0) {
                int before = RightWeapon();
                if (!WaitIdle()) { Console.WriteLine("never idle; stopping"); break; }
                Key(SCAN_RIGHT, true, true); Thread.Sleep(60); Key(SCAN_RIGHT, false, true);
                if (!WaitFor(() => RightWeapon() != before, 3000)) { Console.WriteLine("right weapon didn't change; stopping"); break; }
                Thread.Sleep(1500); // the switch animation
            }
            string header = "--- right weapon " + RightWeapon();
            int from, to;
            if (args.Count == 3) { from = int.Parse(args[1]); to = int.Parse(args[2]); }
            else {
                if (!WaitIdle()) { Console.WriteLine("never idle; stopping"); break; }
                var f = ReadyFrame(); double t = f[0];
                if (double.IsNaN(t)) { Console.WriteLine(header + ": 20382202 never came on (no Cameo, or no hold?); next weapon"); results.Add(header + ": no 20382202"); continue; }
                header += string.Format(": 20382202 on {0:F1} frames into the stance, hold (040051) at {1:F1}", t, f[1]);
                from = Math.Max(0, (int)Math.Round(t) - 4); to = (int)Math.Round(t) + 4;
                Thread.Sleep(800);
            }
            Console.WriteLine(header); results.Add(header);
            bool stop = false;
            for (int k = from; k <= to && !stop; k++) { string line = Try(button, k); if (line == null) stop = true; else results.Add(line); }
            if (stop) break;
        }
        Key(SCAN_L2, false);
        Console.WriteLine("--- summary"); foreach (var r in results) Console.WriteLine(r);
    }
}
