/** A press said to have waited longer than this has a clock we can't trust. */
const LONGEST_WAIT_MS = 5000

/** How long a press waited to be handled. 0 when the webview's word for it makes no sense. */
export function waited(press: Event): number {
  const ms = performance.now() - press.timeStamp
  return ms > 0 && ms < LONGEST_WAIT_MS ? ms : 0
}

/**
 * When a press was made, on `Date.now()`'s clock: the one being handled unless
 * told which, and now when nothing was pressed. A busy computer handles a press
 * late: a double press on Show can reach us half a second apart, long after the
 * first one moved Preview on, and going by the time it arrives would air an
 * unseen item.
 */
export function pressedAt(press = globalThis.event): number {
  // `event` is the one being handled. Asking for it here saves passing it
  // through every button, key and menu that can show something.
  return Date.now() - (press ? waited(press) : 0)
}
