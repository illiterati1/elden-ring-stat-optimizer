// Args: hex displacements. Lists functions using the most distinct ones as memory-operand
// displacements (top 40), with which ones.
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.*;
import ghidra.program.model.scalar.Scalar;
import java.util.*;
public class DispSet extends GhidraScript {
  @Override public void run() throws Exception {
    Set<Long> want = new HashSet<>();
    for (String a : getScriptArgs()) want.add(Long.parseLong(a, 16));
    Address base = currentProgram.getImageBase();
    List<Object[]> out = new ArrayList<>();
    Listing listing = currentProgram.getListing();
    for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
      if (monitor.isCancelled()) break;
      Set<Long> seen = new TreeSet<>();
      for (Instruction ins : listing.getInstructions(f.getBody(), true)) {
        for (int op = 0; op < ins.getNumOperands(); op++) {
          String rep = ins.getDefaultOperandRepresentation(op);
          if (!rep.contains("[")) continue;
          for (Object o : ins.getOpObjects(op)) {
            if (o instanceof Scalar s) {
              long v = s.getUnsignedValue();
              if (want.contains(v)) seen.add(v);
            }
          }
        }
      }
      if (seen.size() >= Integer.getInteger("dmin", 2)) out.add(new Object[] {seen.size(), f.getEntryPoint().subtract(base), seen});
    }
    out.sort((x, y) -> (Integer) y[0] - (Integer) x[0]);
    StringBuilder sb = new StringBuilder();
    for (int i = 0; i < out.size(); i++) {
      Object[] r = out.get(i);
      sb.append(r[0]).append("  +").append(Long.toHexString((Long) r[1])).append("  ");
      for (Object v : (Set<?>) r[2]) sb.append(Long.toHexString((Long) v)).append(' ');
      sb.append('\n');
    }
    println(sb.toString());
  }
}
