// Args: offset (hex) and count: prints count 8-byte pointers from that offset, as offsets
import ghidra.app.script.GhidraScript;
public class Ptrs extends GhidraScript {
  @Override public void run() throws Exception {
    long base = currentProgram.getImageBase().getOffset();
    String[] a = getScriptArgs();
    long at = base + Long.parseLong(a[0], 16);
    for (int i = 0; i < Integer.parseInt(a[1]); i++) {
      long p = getLong(toAddr(at + i * 8));
      var f = getFunctionAt(toAddr(p));
      println("+" + Long.toHexString(at + i * 8 - base) + " -> +" + Long.toHexString(p - base) + (f == null ? "" : " " + f.getName()));
    }
  }
}
