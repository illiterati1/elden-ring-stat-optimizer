// Args: float values (e.g. 0.7 0.3). Finds every 4-byte occurrence of each float in the
// initialized non-executable memory, collects the functions referencing those addresses, and prints
// the functions that reference all of the values (or, with a leading "any", each value's functions).
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.mem.MemoryBlock;
import ghidra.program.model.symbol.Reference;
import java.util.*;

public class FloatRefs extends GhidraScript {
  @Override public void run() throws Exception {
    List<String> args = new ArrayList<>(Arrays.asList(getScriptArgs()));
    boolean any = !args.isEmpty() && args.get(0).equals("any");
    if (any) args.remove(0);
    long base = currentProgram.getImageBase().getOffset();
    List<Map<Function, Integer>> perValue = new ArrayList<>();
    for (String a : args) {
      int bits = Float.floatToIntBits(Float.parseFloat(a));
      byte[] pat = {(byte) bits, (byte) (bits >> 8), (byte) (bits >> 16), (byte) (bits >> 24)};
      Map<Function, Integer> funcs = new HashMap<>();
      for (MemoryBlock b : currentProgram.getMemory().getBlocks()) {
        if (!b.isInitialized() || b.isExecute()) continue;
        Address at = b.getStart();
        while (at != null && at.compareTo(b.getEnd()) <= 0) {
          Address hit = currentProgram.getMemory().findBytes(at, b.getEnd(), pat, null, true, monitor);
          if (hit == null) break;
          for (Reference r : getReferencesTo(hit)) {
            Function f = getFunctionContaining(r.getFromAddress());
            if (f != null) funcs.merge(f, 1, Integer::sum);
          }
          at = hit.add(1);
        }
      }
      println(a + ": " + funcs.size() + " functions");
      perValue.add(funcs);
    }
    if (any) {
      for (int i = 0; i < args.size(); i++)
        for (Function f : perValue.get(i).keySet())
          println(args.get(i) + " " + Long.toHexString(f.getEntryPoint().getOffset() - base) + " " + f.getName());
      return;
    }
    Set<Function> all = new HashSet<>(perValue.get(0).keySet());
    for (Map<Function, Integer> m : perValue) all.retainAll(m.keySet());
    for (Function f : all)
      println("all " + Long.toHexString(f.getEntryPoint().getOffset() - base) + " " + f.getName() + " size " + f.getBody().getNumAddresses());
  }
}
