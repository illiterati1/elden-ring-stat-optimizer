// Times a stance attack exactly, for Rellana's Cameo tests: holds L2 (the F key), waits for the
// stance's hold animation (xxx040051), presses R1 or R2 a set number of frames into it, and reports
// whether the attack got the Cameo's bonus (SpEffect 20382204 while the attack's 20382206 is on).
// One try per frame offset, from..to. Inputs go to the focused window through SendInput, so the game
// must have focus; run the logger alongside for the hits. Reads memory only.
//
//   presser.exe r2 15 22        R2 (Ctrl+left click) at 15, 16, ... 22 frames into the hold
//   presser.exe r1 15 22        R1 (left click)
// Bindings: L2 = F, R1 = left click, R2 = Ctrl+left click (2026-12-01).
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
    const uint KEY_SCANCODE = 0x8, KEY_UP = 0x2, MOUSE_LEFTDOWN = 0x2, MOUSE_LEFTUP = 0x4;
    const ushort SCAN_L2 = 0x21, SCAN_CTRL = 0x1D;
    const double FRAME_MS = 1000.0 / 60;

    static void Key(ushort scan, bool down) {
        var i = new INPUT { type = 1 }; i.ki.scan = scan; i.ki.flags = KEY_SCANCODE | (down ? 0 : KEY_UP);
        if (SendInput(1, new[] { i }, Marshal.SizeOf(typeof(INPUT))) != 1) Console.WriteLine("SendInput failed: " + Marshal.GetLastWin32Error());
    }
    static void Click(bool down) {
        var i = new INPUT { type = 0 }; i.mi.flags = down ? MOUSE_LEFTDOWN : MOUSE_LEFTUP;
        SendInput(1, new[] { i }, Marshal.SizeOf(typeof(INPUT)));
    }

    static Mem m; static long wcm;
    static Stopwatch clock = Stopwatch.StartNew();
    static long Player() { return m.Ptr(m.Ptr(wcm) + 0x1E508); }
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
    static bool InStance(int anim) { int a = anim % 1000000; return a >= 40050 && a <= 40069; }

    public static void Main(string[] a) {
        if (a.Length != 3 || (a[0] != "r1" && a[0] != "r2")) { Console.WriteLine("usage: presser.exe r1|r2 <from frame> <to frame>"); return; }
        bool r2 = a[0] == "r2"; int from = int.Parse(a[1]), to = int.Parse(a[2]);
        timeBeginPeriod(1);
        Thread.CurrentThread.Priority = ThreadPriority.Highest;
        m = Mem.Attach(); if (m == null) { Console.WriteLine("game not running"); return; }
        wcm = m.Rip(m.Scan("48 8B 05 ?? ?? ?? ?? 48 85 C0 74 0F 48 39 88"), 3, 7);
        // Inputs go to the focused window: wait for the game's, then a moment to let go of the mouse
        if (!GameFocused()) { Console.WriteLine("focus the game window..."); while (!GameFocused()) Thread.Sleep(100); }
        Console.WriteLine("game focused: starting in 2 s");
        Thread.Sleep(2000);
        var results = new List<string>();
        for (int k = from; k <= to; k++) {
            // idle, out of the stance, for half a second
            if (!WaitFor(() => !InStance(Anim()) && WaitFor(() => InStance(Anim()), 500) == false, 15000)) { Console.WriteLine("never idle; stopping"); break; }
            if (!GameFocused()) { Console.WriteLine("game lost focus; stopping"); break; }
            Key(SCAN_L2, true);
            bool held = WaitFor(() => Anim() % 1000000 == 40051, 5000);
            double t0 = clock.Elapsed.TotalMilliseconds;
            if (!held) { Key(SCAN_L2, false); Console.WriteLine("no hold animation (40051) after L2; is the stance skill equipped?"); break; }
            double at = t0 + k * FRAME_MS;
            while (clock.Elapsed.TotalMilliseconds < at) { }
            double pressed = clock.Elapsed.TotalMilliseconds;
            if (r2) Key(SCAN_CTRL, true);
            Click(true);
            Thread.Sleep(40);
            Click(false);
            if (r2) Key(SCAN_CTRL, false);
            bool left = WaitFor(() => Anim() % 1000000 != 40051, 1000);
            double attackStart = clock.Elapsed.TotalMilliseconds;
            int attackAnim = Anim();
            Key(SCAN_L2, false);
            // through the attack: did 20382204 come on while its 20382206 was on?
            bool bonus = false, own = false;
            WaitFor(() => {
                var fx = Effects();
                if (fx.Contains(20382206)) own = true;
                if (fx.Contains(20382204) && fx.Contains(20382206)) bonus = true;
                return Anim() != attackAnim;
            }, 6000);
            string line = string.Format("{0} at {1,2} frames: pressed {2:F1} ms into the hold, attack {3} started {4}, {5}",
                a[0], k, pressed - t0, attackAnim,
                left ? string.Format("{0:F1} ms ({1:F1} frames) in", attackStart - t0, (attackStart - t0) / FRAME_MS) : "never",
                bonus ? "BONUS" : own ? "no bonus" : "no 20382206 (not a stance attack?)");
            Console.WriteLine(line); results.Add(line);
            Thread.Sleep(800);
        }
        Key(SCAN_L2, false);
        Console.WriteLine("--- summary"); foreach (var r in results) Console.WriteLine(r);
    }
}
