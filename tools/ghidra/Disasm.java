// Args: offsets; prints the containing function's instructions
import ghidra.app.script.GhidraScript;
import ghidra.program.model.listing.*;
public class Disasm extends GhidraScript {
  @Override public void run() throws Exception {
    var base = currentProgram.getImageBase();
    for (String a : getScriptArgs()) {
      Function f = getFunctionContaining(base.add(Long.parseLong(a, 16)));
      println("== +" + Long.toHexString(f.getEntryPoint().subtract(base)));
      StringBuilder sb = new StringBuilder();
      for (Instruction i : currentProgram.getListing().getInstructions(f.getBody(), true))
        sb.append(Long.toHexString(i.getAddress().subtract(base))).append("  ").append(i).append("\n");
      println(sb.toString());
    }
  }
}
