// Args: substrings; prints matching symbol names and addresses (max 50 each)
import ghidra.app.script.GhidraScript;
import ghidra.program.model.symbol.*;
public class FindSym extends GhidraScript {
  @Override public void run() throws Exception {
    for (String q : getScriptArgs()) {
      int n = 0;
      for (Symbol s : currentProgram.getSymbolTable().getAllSymbols(true)) {
        if (s.getName().toLowerCase().contains(q.toLowerCase())) {
          println(q + ": " + s.getName(true) + " @ " + s.getAddress() + " " + s.getSymbolType());
          if (++n >= 50) break;
        }
      }
    }
  }
}
