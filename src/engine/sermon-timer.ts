import { useSyncExternalStore } from "react"
import { elapsed as clockText } from "@/engine/island"
import { notify } from "@/engine/notify"
import {
  elapsedMs,
  isFresh,
  isRunning,
  pause,
  RESUME_WITHIN_MS,
  type SermonClock,
  start,
  STOPPED,
} from "@/lib/sermon-timer"
import { keepFocus } from "./keymap"

/**
 * The sermon timer. A plain module store, so the sermon loop can start it
 * without React. It holds only when the clock started and what it banked, so
 * nothing here ticks. The piece works out the time when it paints.
 *
 * Times come from performance.now, which only moves forward. A change to the
 * system clock, by hand or by a time sync, does not move the count.
 */
const now = () => performance.now()

let clock: SermonClock = STOPPED
/**
 * Whether the sermon loop holds the clock: it started this count. Start,
 * Pause, Reset and Undo of a Reset by hand give the clock to the operator
 * until the loop starts a count for a new sermon.
 */
let auto = false
const listeners = new Set<() => void>()

function set(next: SermonClock) {
  if (next === clock) return
  clock = next
  for (const l of listeners) l()
}

export function subscribeSermonClock(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function useSermonClock(): SermonClock {
  return useSyncExternalStore(subscribeSermonClock, () => clock)
}

/** The operator set the clock, so the sermon loop leaves it alone. */
function byHand(next: SermonClock) {
  auto = false
  endDrop()
  set(next)
}

export const sermonTimer = {
  get: (): SermonClock => clock,
  /** How long the sermon has run. */
  elapsed: (): number => elapsedMs(clock, now()),
  start: () => byHand(start(clock, now())),
  pause: () => byHand(pause(clock, now())),
  toggle: () => (clock.startedAt === null ? sermonTimer.start() : sermonTimer.pause()),
  reset: () => byHand(STOPPED),
  /** Put back a clock from before, for Undo. A running one carries on as if never reset. */
  restore: (c: SermonClock) => byHand(c),
  /** Add time counted before, for Undo after a new count began. Running or paused stays as it is. */
  addTime: (ms: number) => set({ ...clock, banked: clock.banked + ms }),
}

/**
 * Put focus on the timer's Start or Pause button, if a desk shows the piece.
 * Reset and Undo hide themselves, and this keeps focus off the page.
 */
export function focusTimer(): void {
  const run = document.querySelector<HTMLElement>("[data-slot=timer-piece] [data-part=run]")
  if (run) keepFocus(run)
}

/** How long the timer's Undo stays up, as long as the summary's save offer. */
export const UNDO_MS = 20_000

/** The sermon the automatic count is for, by its summary's generation. */
let countedFor: number | null = null

/**
 * When hearing dropped while Sermon stayed on, for a count that carries on
 * through the drop. Null when there is no drop.
 */
let droppedAt: number | null = null
let dropTimer: ReturnType<typeof setTimeout> | undefined

function endDrop() {
  clearTimeout(dropTimer)
  droppedAt = null
}

/** Nothing came back in time: the count stops at the moment hearing dropped. */
function settleDrop() {
  if (droppedAt !== null && auto) set(pause(clock, droppedAt))
  endDrop()
}

/**
 * Where the service stands for the sermon loop. "heard": Sermon is on and
 * the service is really heard. "dropped": Sermon is on, but the connection,
 * the mic or listening itself has gone. "off": Sermon is off.
 */
export type Hearing = "heard" | "dropped" | "off"

/**
 * The sermon loop drives the clock, on the same sermon boundary as the
 * summary. It pauses and resumes only a count it started.
 *
 * Sermon off is the operator stopping, so that count pauses. When hearing
 * drops with Sermon still on, the preacher carries on, so the count does
 * too. If hearing comes back on the same sermon within ten minutes the gap
 * is counted. If not, the count stops at the moment hearing dropped. Sermon
 * on again on the same sermon, as within ten minutes, resumes a paused count.
 *
 * On a new sermon a fresh clock starts, and a clock with time from an
 * earlier sermon starts a new count, with Undo. A clock the operator
 * started, paused or reset by hand stays as they left it until a new
 * sermon, and one left running carries on.
 */
export function followSermon(hearing: Hearing, sermon: number): void {
  const at = now()
  if (hearing === "off") {
    settleDrop()
    if (auto) set(pause(clock, at))
    return
  }
  if (hearing === "dropped") {
    if (auto && isRunning(clock) && droppedAt === null) {
      droppedAt = at
      dropTimer = setTimeout(settleDrop, RESUME_WITHIN_MS)
    }
    return
  }
  const same = countedFor === sermon
  countedFor = sermon
  if (same && droppedAt !== null && at - droppedAt < RESUME_WITHIN_MS) {
    // Back in time. The count never stopped, so the gap is in it.
    endDrop()
    return
  }
  settleDrop()
  if (same) {
    if (auto) set(start(clock, at))
    return
  }
  if (isRunning(clock)) return
  auto = true
  if (isFresh(clock)) {
    set(start(clock, at))
    return
  }
  const was = clock
  set(start(STOPPED, at))
  notify.info("Sermon timer started again", {
    id: "sermon-timer-reset",
    detail: `It had ${clockText(elapsedMs(was, at))} from before.`,
    ms: UNDO_MS,
    // The summary's save offer can go up at the same moment.
    wait: true,
    // The new count keeps running, now with the time from before.
    action: {
      label: "Undo",
      run: () => {
        sermonTimer.addTime(was.banked)
        focusTimer()
      },
    },
  })
}
