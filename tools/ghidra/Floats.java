// Args: absolute hex addresses; prints float and int at each
import ghidra.app.script.GhidraScript;
public class Floats extends GhidraScript {
  @Override public void run() throws Exception {
    for (String a : getScriptArgs()) {
      var ad = toAddr(Long.parseLong(a, 16));
      int i = getInt(ad);
      println(a + " float " + Float.intBitsToFloat(i) + " int " + i);
    }
  }
}
