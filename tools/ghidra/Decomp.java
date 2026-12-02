// Args: offsets from image base (hex, e.g. 447E12) or "callers:<off>" / "powf".
// Prints containing function's decompiled C, or the functions calling it.
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.*;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.symbol.*;
import java.util.*;
public class Decomp extends GhidraScript {
  @Override public void run() throws Exception {
    DecompInterface d = new DecompInterface();
    d.openProgram(currentProgram);
    Address base = currentProgram.getImageBase();
    for (String a : getScriptArgs()) {
      boolean callers = a.startsWith("callers:");
      String off = callers ? a.substring(8) : a;
      Address at = base.add(Long.parseLong(off, 16));
      Function f = getFunctionContaining(at);
      if (f == null) { println("== " + a + ": no function"); continue; }
      long fo = f.getEntryPoint().subtract(base);
      if (callers) {
        println("== callers of +" + Long.toHexString(fo));
        for (Reference r : getReferencesTo(f.getEntryPoint())) {
          Function c = getFunctionContaining(r.getFromAddress());
          println("  +" + Long.toHexString(r.getFromAddress().subtract(base)) + " in " +
            (c == null ? "?" : "+" + Long.toHexString(c.getEntryPoint().subtract(base))));
        }
        continue;
      }
      DecompileResults res = d.decompileFunction(f, 120, monitor);
      println("== +" + Long.toHexString(fo) + " (" + a + ")\n" +
        (res.decompileCompleted() ? res.getDecompiledFunction().getC() : res.getErrorMessage()));
    }
  }
}
