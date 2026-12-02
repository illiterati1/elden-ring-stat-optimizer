// Scores functions by how many distinct memory-operand displacements from two sets they use.
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.*;
import ghidra.program.model.scalar.Scalar;
import java.util.*;
public class DispScan extends GhidraScript {
  static final long[] WEP = {0x24,0x28,0x2c,0x30,0x19c,0xc8,0xca,0xcc,0xce,0x18c,0x22c,0xf2,0xf3,0xf4,0xf5,0x195,0xda,0xec,0x17d,0x17e,0x17f,0x18e};
  static final long[] AEC = {0x36,0x38,0x3a,0x3c,0x3e,0x40,0x42,0x44,0x46,0x48,0x4a,0x4c,0x4e,0x50,0x52,0x54,0x56,0x58,0x5a,0x5c,0x5e,0x60,0x62,0x64,0x66};
  @Override public void run() throws Exception {
    Set<Long> wep = new HashSet<>(), aec = new HashSet<>();
    for (long v : WEP) wep.add(v); for (long v : AEC) aec.add(v);
    Address base = currentProgram.getImageBase();
    List<String> out = new ArrayList<>();
    for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
      Set<Long> w = new HashSet<>(), a = new HashSet<>();
      for (Instruction ins : currentProgram.getListing().getInstructions(f.getBody(), true)) {
        for (int i = 0; i < ins.getNumOperands(); i++) {
          if ((ins.getOperandType(i) & ghidra.program.model.lang.OperandType.DYNAMIC) == 0) continue;
          for (Object o : ins.getOpObjects(i)) if (o instanceof Scalar s) {
            long v = s.getUnsignedValue();
            if (wep.contains(v)) w.add(v);
            if (aec.contains(v)) a.add(v);
          }
        }
      }
      int score = w.size() + a.size();
      if (w.size() >= 8 || a.size() >= 10)
        out.add(String.format("%3d w%2d a%2d +%x size %d", score, w.size(), a.size(), f.getEntryPoint().subtract(base), f.getBody().getNumAddresses()));
    }
    out.sort(Comparator.reverseOrder());
    for (int i = 0; i < Math.min(40, out.size()); i++) println(out.get(i));
  }
}
