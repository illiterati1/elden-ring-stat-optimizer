// Every event of an er-logger log, one line per frame, timed against the player's current
// animation, for what summarize.mjs leaves out (later stamina drops, status-only hits, recasts that
// keep the animation ID) or to check its numbers:
//
//   node timeline.mjs <log.csv> [fromFrame] [toFrame] [--all] [--no-held] [--no-hp] [--no-stance]
//
// Each line: the frame, then in brackets how far into the current player animation it is, by the
// logger's frame count and by the wall clock (ms / 16.67; the frame count falls behind it over long
// animations when frames are skipped), then that frame's events: presses ("L2 held 12"), player
// changes ("stamina 120>90"), and enemies' ("npc hp 254846>252844 -2002"). `//` note lines are
// printed as they come. Regenerating meters' rises ("recovering", "full") are left out unless
// --all is given. --no-held leaves out button presses, --no-hp and --no-stance enemies' hp and stance
// changes.
import { readFileSync } from "node:fs";

const flags = ["--all", "--no-held", "--no-hp", "--no-stance"];
const args = process.argv.slice(2);
const all = args.includes("--all");
const noHeld = args.includes("--no-held");
const hiddenNpcFields = new Set(["hp", "stance"].filter((field) => args.includes(`--no-${field}`)));
const [file, from = "0", to = "Infinity"] = args.filter((arg) => !flags.includes(arg));
if (!file) {
  console.error(`usage: node timeline.mjs <log.csv> [fromFrame] [toFrame] [${flags.join("] [")}]`);
  process.exit(1);
}

/** @returns a CSV line's fields (quoted fields may hold commas and "") */
function parse(line) {
  return [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)]
    .slice(0, 8)
    .map(([, field]) => (field.startsWith('"') ? field.slice(1, -1).replace(/""/g, '"') : field));
}

const msPerFrame = 1000 / 60;
const lines = readFileSync(file, "utf8").split(/\r?\n/);
const pressed = new Map(); // button -> press frame
const rows = [];
let anim; // the current player animation: { id, frame, ms }
for (const line of lines) {
  if (!line || line.startsWith("frame,")) continue;
  if (line.startsWith("//")) {
    rows.push({ note: line });
    continue;
  }
  const [frameText, msText, , who, field, old, value, note] = parse(line);
  const frame = Number(frameText);
  const ms = Number(msText);
  const into = anim
    ? `${anim.id}+${frame - anim.frame} ~${Math.round((ms - anim.ms) / msPerFrame)}`
    : "";
  if (who === "player" && field === "anim") anim = { id: value, frame, ms };
  let text;
  if (who === "pad") {
    if (value === "press") {
      pressed.set(field, frame);
      continue; // shown with its release, as "held"
    }
    const start = pressed.get(field);
    pressed.delete(field);
    if (noHeld) continue;
    text = `${field} held ${start != null ? frame - start : "?"} (pressed ${start ?? "?"})`;
  } else {
    if (!all && (note === "recovering" || note === "full")) continue;
    const name = who.startsWith("npc") ? "npc" : who;
    if (name === "npc" && hiddenNpcFields.has(field)) continue;
    text = `${name} ${field} ${old}>${value}${note ? ` ${note}` : ""}`;
  }
  const last = rows.at(-1);
  if (last && last.frame === frame) last.events.push(text);
  else rows.push({ frame, into, events: [text] });
}
for (const row of rows) {
  if (row.note) {
    console.log(row.note);
  } else if (row.frame >= Number(from) && row.frame <= Number(to)) {
    console.log(`${row.frame}${row.into ? ` [${row.into}]` : ""} ${row.events.join(" | ")}`);
  }
}
