// Prescript: turn off analyzers that blow the heap or take hours on eldenring.exe
import ghidra.app.script.GhidraScript;
public class TrimAnalysis extends GhidraScript {
  @Override public void run() throws Exception {
    String[] off = {"Create Address Tables", "Decompiler Switch Analysis", "Decompiler Parameter ID", "Embedded Media", "Condense Filler Bytes"};
    for (String o : off) {
      try { setAnalysisOption(currentProgram, o, "false"); println("off: " + o); }
      catch (Exception e) { println("no option: " + o); }
    }
  }
}
