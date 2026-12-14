/**
 * Where the latest settings change came from:
 * - picker: picking an option from a picker (an autocomplete or select list), so its calculation
 *   can start as soon as the picker has closed
 * - quickSpin: pressing a spin button in a part of the page marked data-quick-spin (settings that
 *   don't change the curves, so calculating is quick), so its calculation can start straight away
 *   (holding the button spins on from a timer, with no event, so those changes wait as usual)
 * - other: typing, spinning or ticking a box, which may be repeated, so its calculation waits a
 *   while
 */
export type SettingsChangeSource = "picker" | "quickSpin" | "other";

let latestChangeSource: SettingsChangeSource = "other";

/** Notes where a settings change came from: call it from the event handler that makes it */
export function noteSettingsChange() {
  const target = typeof window === "undefined" ? undefined : window.event?.target;
  latestChangeSource = !(target instanceof Element)
    ? "other"
    : target.closest('[role="option"], [role="combobox"]') != null
    ? "picker"
    : target.closest("[data-spin-button]") != null && target.closest("[data-quick-spin]") != null
    ? "quickSpin"
    : "other";
}

export function getLatestChangeSource() {
  return latestChangeSource;
}

/**
 * Calls back once no picker's list is open (and a frame later, so the closed picker is drawn before
 * a calculation holds up the page), or after the timeout if one stays open
 * @returns a function that cancels it
 */
export function afterPickersClose(callback: () => void, timeoutMs: number) {
  const startTime = performance.now();
  let frame = 0;
  let closedFrames = 0;
  const check = () => {
    const open = document.querySelector('[role="listbox"]') != null;
    closedFrames = open ? 0 : closedFrames + 1;
    if (closedFrames >= 2 || performance.now() - startTime >= timeoutMs) {
      callback();
    } else {
      frame = requestAnimationFrame(check);
    }
  };
  frame = requestAnimationFrame(check);
  return () => cancelAnimationFrame(frame);
}
