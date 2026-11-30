-- Cheat Engine Lua: dump the multipliers the game uses for each hit's damage after defense.
--
-- Purpose: find where the Highland Axe's ×1.1 roar passive and a ×1.15 roar talisman combine to
-- ×1.26 instead of ×1.265 (data/in-game-tests.md). Compare the same hit (e.g. Beast's Roar's
-- Shockwave on the training dummy) with: nothing, passive only, talisman only, passive + talisman.
-- The array slot that holds 1.1 / 1.15 / 1.26 shows where the rates are combined.
--
-- Setup (see the er-damage-re memory): me3 profile with disable_arxan = true, EAC off. In CE:
-- Settings > Debugger Options > "Use VEH Debugger". Attach to eldenring.exe, then Table > Show
-- Cheat Table Lua Script (or Memory View > Tools > Lua Engine), paste this and Execute.
-- Run damageRatesStop() to remove the breakpoints.
--
-- Addresses are offsets from eldenring.exe for the game version of 2026-11-23 (exe 86,973,008 bytes):
--   +4478f0  receiver's damage function; the hit struct is in R15 from +447910 on
--   +448405  CALL +685cd0, the final damage calculation, every argument a pointer to a rate array
--   +44840a  right after it: XMM0 is its float result
-- Hit struct: +0x0..+0x10 attack (physical, magic, fire, lightning, holy) × motion value,
-- +0x38 AtkParam ID, +0x144 weapon ID, +0x228 final damage (int, filled later).

local OUT = [[C:\Users\brend\Desktop\er stuff\damage_rates.txt]]
-- Only log hits with this AtkParam ID (nil logs every hit; the dummy's own hits on you show up too)
FILTER_ATK_PARAM = nil

local base = getAddress("eldenring.exe")
local CALL_SITE = base + 0x448405
local AFTER_CALL = base + 0x44840a

local file = io.open(OUT, "a")
local function out(line)
  print(line)
  if file then
    file:write(line, "\n")
    file:flush()
  end
end

local function floats(addr, n)
  local values = {}
  for i = 0, n - 1 do
    local v = readFloat(addr + 4 * i)
    values[#values + 1] = v and string.format("%.6f", v) or "?"
  end
  return table.concat(values, " ")
end

local logging = false

local function onCall()
  local atkParam = readInteger(R15 + 0x38)
  logging = FILTER_ATK_PARAM == nil or atkParam == FILTER_ATK_PARAM
  if not logging then return 1 end
  out(string.format("=== %s  AtkParam %d  weapon %d", os.date("%H:%M:%S"), atkParam,
    readInteger(R15 + 0x144)))
  out("hit +0x00 attack        " .. floats(R15, 5))
  out("hit +0x120 rates?       " .. floats(R15 + 0x120, 5))
  out("hit +0x1ec, +0x1f0..    " .. floats(R15 + 0x1ec, 4))
  out("hit +0x214              " .. floats(R15 + 0x214, 1))
  -- +685cd0's arguments: four in registers, the rest on the stack (pointers unless noted)
  local args = {
    { "RCX", RCX }, { "RDX", RDX }, { "R8 ", R8 }, { "R9 ", R9 },
  }
  for _, offset in ipairs({ 0x20, 0x28, 0x30, 0x38, 0x40, 0x48, 0x50 }) do
    args[#args + 1] = { string.format("[RSP+%02X]", offset), readQword(RSP + offset) }
  end
  for _, arg in ipairs(args) do
    out(string.format("%-9s %X  %s", arg[1], arg[2], floats(arg[2], 6)))
  end
  out("[RSP+58] max HP         " .. floats(RSP + 0x58, 1))
  out(string.format("[RSP+60] %d  [RSP+68] %d", readBytes(RSP + 0x60, 1), readBytes(RSP + 0x68, 1)))
  out("[RSP+70],[RSP+78]       " .. floats(RSP + 0x70, 1) .. " " .. floats(RSP + 0x78, 1))
  -- RBP-relative locals around the arrays, in case one is passed inside another
  out("RBP-0x78..             " .. floats(RBP - 0x78, 12))
  out("RBP+0x00..             " .. floats(RBP, 8))
  return 1
end

local function onReturn()
  if logging then
    out("result XMM0             " .. floats(debug_getXMMPointer(0), 1))
    logging = false
  end
  return 1
end

debug_setBreakpoint(CALL_SITE, 1, bptExecute, bpmDebugRegister, onCall)
debug_setBreakpoint(AFTER_CALL, 1, bptExecute, bpmDebugRegister, onReturn)
out(string.format("damage_rates: breakpoints at %X and %X, logging to %s", CALL_SITE, AFTER_CALL, OUT))

function damageRatesStop()
  debug_removeBreakpoint(CALL_SITE)
  debug_removeBreakpoint(AFTER_CALL)
  if file then file:close() file = nil end
  print("damage_rates: stopped")
end
