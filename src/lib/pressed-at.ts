/** A press said to have waited longer than this has a clock we can't trust. */
const LONGEST_WAIT_MS = 5000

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
  const made = press?.timeStamp
  const waited = made === undefined ? 0 : performance.now() - made
  return Date.now() - (waited > 0 && waited < LONGEST_WAIT_MS ? waited : 0)
}
