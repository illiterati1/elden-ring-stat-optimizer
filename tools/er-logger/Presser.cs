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
// Bindings: L2 = F, R1 = left click, R2 = Ctrl+left click, switch right weapon = right arrow
// (2026-12-01).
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

    public static void Main(string[] a) {
        var args = new List<string>(a); int weapons = 1;
        int wi = args.IndexOf("--weapons");
        if (wi >= 0 && wi + 1 < args.Count) { weapons = int.Parse(args[wi + 1]); args.RemoveRange(wi, 2); }
        if ((args.Count != 1 && args.Count != 3) || (args[0] != "r1" && args[0] != "r2")) {
            Console.WriteLine("usage: presser.exe r1|r2 [<from frame> <to frame>] [--weapons N]"); return;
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
