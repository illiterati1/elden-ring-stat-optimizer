// Args: symbol names (e.g. powf). Lists functions referencing each, with call counts.
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import ghidra.program.model.symbol.*;
import java.util.*;
public class Callers extends GhidraScript {
  @Override public void run() throws Exception {
    Address base = currentProgram.getImageBase();
    for (String name : getScriptArgs()) {
      for (Symbol s : currentProgram.getSymbolTable().getSymbols(name)) {
        println("== " + name + " at " + s.getAddress());
        Set<Address> targets = new HashSet<>(); targets.add(s.getAddress());
        // follow thunks/pointers one level
        for (Reference r : getReferencesTo(s.getAddress())) {
          Function f = getFunctionContaining(r.getFromAddress());
          if (f != null && f.isThunk()) targets.add(f.getEntryPoint());
          else if (f == null) targets.add(r.getFromAddress());
        }
        Map<String,Integer> cnt = new TreeMap<>();
        for (Address t : targets) for (Reference r : getReferencesTo(t)) {
          Function f = getFunctionContaining(r.getFromAddress());
          String k = f == null ? "? " + r.getFromAddress() : "+" + Long.toHexString(f.getEntryPoint().subtract(base)) + " size " + f.getBody().getNumAddresses();
          cnt.merge(k, 1, Integer::sum);
        }
        cnt.forEach((k, v) -> println("  " + k + " x" + v));
      }
    }
  }
}
