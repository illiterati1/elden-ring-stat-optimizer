// Args: dispA dispB [window]. Lists instructions reading [R+dispA] followed within `window`
// instructions (default 12) by one reading [R+dispB] with the same base register R.
import ghidra.app.script.GhidraScript;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.*;
import java.util.*;
import java.util.regex.*;
public class PairScan extends GhidraScript {
  @Override public void run() throws Exception {
    String[] a = getScriptArgs();
    String da = "0x" + a[0].toLowerCase(), db = "0x" + a[1].toLowerCase();
    int window = a.length > 2 ? Integer.parseInt(a[2]) : 12;
    Pattern pa = Pattern.compile("\\[(\\w+) \\+ " + da + "\\]"), pb = Pattern.compile("\\[(\\w+) \\+ " + db + "\\]");
    Address base = currentProgram.getImageBase();
    StringBuilder sb = new StringBuilder();
    for (Function f : currentProgram.getFunctionManager().getFunctions(true)) {
      if (monitor.isCancelled()) break;
      List<Instruction> list = new ArrayList<>();
      for (Instruction i : currentProgram.getListing().getInstructions(f.getBody(), true)) list.add(i);
      for (int i = 0; i < list.size(); i++) {
        Matcher m = pa.matcher(list.get(i).toString().toLowerCase());
        if (!m.find()) continue;
        for (int j = Math.max(0, i - window); j < Math.min(list.size(), i + window); j++) {
          Matcher n = pb.matcher(list.get(j).toString().toLowerCase());
          if (n.find() && n.group(1).equals(m.group(1))) {
            sb.append("+").append(Long.toHexString(f.getEntryPoint().subtract(base))).append("  ")
              .append(Long.toHexString(list.get(i).getAddress().subtract(base))).append("  ")
              .append(list.get(i)).append("  |  ").append(list.get(j)).append('\n');
            break;
          }
        }
      }
    }
    println(sb.toString());
  }
}
