# Ghidra scripts

Headless [Ghidra](https://ghidra-sre.org/) scripts for finding how `eldenring.exe` computes things
the game data doesn't explain: attack power scaling, black flame on bosses, equip load's early
cancel windows. Each finding is written up where it's used, with the exe offset (e.g.
`src/app/useMovesets.ts`: the equip load judge at `+68cfc0`).

Offsets are from the image base (`0x140000000`), for the exe of 2026-10-20 (86,973,008 bytes).
A game patch moves them.

## Setup

- Ghidra 12.2 needs Java 25 (e.g. Temurin); set `JAVA_HOME` to it.
- Copy `eldenring.exe` out of the game folder (WSL reads `/mnt/c` slowly), import it into a project
  and analyze it once. The analysis needs a lot of memory: with WSL at 12 GB, `GHIDRA_MAXMEM=9G`.
  On less, run `TrimAnalysis.java` as a prescript (it turns off Create Address Tables and other
  costly analyzers):

      analyzeHeadless <project dir> er -import eldenring.exe -preScript TrimAnalysis.java \
        -scriptPath tools/ghidra

## Running a script

Against the analyzed project, read-only (from the repo root):

    analyzeHeadless <project dir> er -process eldenring.exe -noanalysis -readOnly \
      -scriptPath tools/ghidra -postScript Decomp.java 68cfc0 callers:68cfc0

Several `-postScript <script> <args…>` can go in one run, so the project opens once. Output lines start with `<Script>.java>`; redirect to a file and grep for them.

## Scripts

Offsets are hex from the image base, unless noted.

| Script              | Arguments                                            | Prints                                                                                                                                    |
| ------------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `Decomp.java`       | offsets, `callers:<offset>`, or a symbol (`powf`)    | the containing function's decompiled C, or the functions calling it                                                                       |
| `Disasm.java`       | offsets                                              | the containing function's instructions                                                                                                    |
| `RefsTo.java`       | offsets                                              | every reference to each address; for data references the pointers around them (`.pdata`/unwind entries show up as DATA too: ignore those) |
| `Callers.java`      | symbol names (`powf`)                                | functions referencing each, with call counts                                                                                              |
| `FindSym.java`      | substrings                                           | matching symbol names and addresses (50 each)                                                                                             |
| `FloatRefs.java`    | float values (`0.7 0.3 1.0`), optionally `any` first | functions that use every value as a constant (or each value's functions, with `any`)                                                      |
| `Floats.java`       | **absolute** addresses (`143b3ad70`)                 | the float and int at each                                                                                                                 |
| `Ptrs.java`         | offset, count                                        | `count` 8-byte pointers from it, as offsets, with function names                                                                          |
| `DispSet.java`      | struct field offsets                                 | functions using the most of them as memory displacements (top 40)                                                                         |
| `PairScan.java`     | `dispA dispB [window]`                               | reads of `[R+dispA]` followed within `window` instructions (12) by `[R+dispB]` on the same register                                       |
| `DispScan.java`     | none (sets in the file)                              | functions scored by how many EquipParamWeapon and AttackElementCorrect field offsets they use                                             |
| `TrimAnalysis.java` | none (prescript)                                     | turns off the costly analyzers                                                                                                            |

## Finding code

Param fields are at fixed offsets (field layouts: Smithbox's `Assets/PARAM/ER/Defs`), so code
reading several of a param's fields shows up with `DispSet.java` or `PairScan.java`. Hard-coded
constants show up with `FloatRefs.java`: the equip load judge was found by the functions using
0.7, 0.3 and 1.0 together. Virtual calls don't show as callers; Cheat Engine breakpoints (VEH
debugger, hardware breakpoints, with Arxan disabled) find those at run time.
