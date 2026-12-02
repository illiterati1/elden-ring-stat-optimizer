// Args: offsets from image base (hex). Prints every reference to each address (from address, type)
// and, for data references, the 8-byte pointers around it (a function table's neighbours).
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.symbol.Reference;
public class RefsTo extends GhidraScript {
  @Override public void run() throws Exception {
    long base = currentProgram.getImageBase().getOffset();
    for (String a : getScriptArgs()) {
      Address ad = toAddr(base + Long.parseLong(a, 16));
      println("== refs to +" + a);
      for (Reference r : getReferencesTo(ad)) {
        Address from = r.getFromAddress();
        var f = getFunctionContaining(from);
        println(" from +" + Long.toHexString(from.getOffset() - base) + " " + r.getReferenceType() + (f == null ? "" : " in " + f.getName()));
        if (f == null) for (int i = -4; i <= 4; i++) {
          Address p = from.add(i * 8);
          println("   +" + Long.toHexString(p.getOffset() - base) + " -> +" + Long.toHexString(getLong(p) - base));
        }
      }
    }
  }
}
