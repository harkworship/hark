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
 * Pause and Reset by hand give the clock to the operator until the loop
 * starts a count for a new sermon. Undo of a Reset gives it back to whoever
 * held it before.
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
  undoable = null
  endDrop()
  set(next)
}

/**
 * A clock from before a Reset, and whether the sermon loop held it. One the
 * loop held follows what the loop says while Undo is up, as the clock would
 * have, so Undo puts back the count as it would stand now.
 */
export interface Saved {
  clock: SermonClock
  auto: boolean
  /** When hearing dropped, for a count that carries on through the drop. */
  droppedAt: number | null
}

/** The clock the latest Reset took away, while it is the loop's to follow. */
let undoable: Saved | null = null

export const sermonTimer = {
  get: (): SermonClock => clock,
  /** How long the sermon has run. */
  elapsed: (): number => elapsedMs(clock, now()),
  start: () => byHand(start(clock, now())),
  pause: () => byHand(pause(clock, now())),
  toggle: () => (clock.startedAt === null ? sermonTimer.start() : sermonTimer.pause()),
  /** Back to zero. Returns the clock it had, for Undo. */
  reset: (): Saved => {
    const was: Saved = { clock, auto, droppedAt }
    byHand(STOPPED)
    if (was.auto) undoable = was
    return was
  },
  /**
   * Put back a clock from before a Reset, for Undo. A running one carries on
   * as if never reset. One the sermon loop held goes back to it, as it stands
   * after every stop, drop and start that came while it was reset.
   */
  restore: (was: Saved) => {
    byHand(was.clock)
    if (!was.auto) return
    auto = true
    if (was.droppedAt !== null) beginDrop(was.droppedAt)
  },
  /** Add time counted before, for Undo after a new count began. Running or paused stays as it is. */
  addTime: (ms: number) => set({ ...clock, banked: clock.banked + ms }),
}

/** How long the count stands and whether the sermon loop holds it, to carry over a reload. */
export function clockForReload(): { elapsed: number; auto: boolean } {
  return { elapsed: elapsedMs(clock, now()), auto }
}

/**
 * Put back a count after a reload, paused where it stood. When the loop held
 * it, listening again on the same sermon starts it from there.
 */
export function restoreClock(elapsed: number, held: boolean, sermon: number): void {
  auto = held
  countedFor = sermon
  undoable = null
  endDrop()
  set(elapsed > 0 ? { startedAt: null, banked: elapsed } : STOPPED)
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
 * the mic or listening itself has gone. "stopped": Sermon is on, but the
 * operator stopped listening. "off": Sermon is off.
 */
export type Hearing = "heard" | "dropped" | "stopped" | "off"

/**
 * Move a clock taken away by Reset as the loop would have moved it, on the
 * same sermon. A drop that ran out before `at` stops the count where it began.
 */
function follow(was: Saved, hearing: Hearing, at: number) {
  if (was.droppedAt !== null && at - was.droppedAt >= RESUME_WITHIN_MS) {
    was.clock = pause(was.clock, was.droppedAt)
    was.droppedAt = null
  }
  if (hearing === "off" || hearing === "stopped") {
    was.clock = pause(was.clock, at)
    was.droppedAt = null
  } else if (hearing === "dropped") {
    if (isRunning(was.clock) && was.droppedAt === null) was.droppedAt = at
  } else if (was.droppedAt !== null) {
    // Back in time. The count never stopped, so the gap is in it.
    was.droppedAt = null
  } else {
    was.clock = start(was.clock, at)
  }
}

/** Hearing dropped at `at`. If it is not back ten minutes after, the count stops there. */
function beginDrop(at: number) {
  droppedAt = at
  const left = at + RESUME_WITHIN_MS - now()
  if (left <= 0) settleDrop()
  else dropTimer = setTimeout(settleDrop, left)
}

/**
 * The sermon loop drives the clock, on the same sermon boundary as the
 * summary. It pauses and resumes only a count it started.
 *
 * Sermon off, or a stop by hand, is the operator stopping, so that count
 * pauses at once, during a drop too. When hearing drops with Sermon still on,
 * the preacher carries on, so the count does too. If hearing comes back on
 * the same sermon within ten minutes the gap is counted. If not, the count
 * stops at the moment hearing dropped. Sermon on again on the same sermon,
 * as within ten minutes, resumes a paused count.
 *
 * On a new sermon a fresh clock starts, and a clock with time from an
 * earlier sermon starts a new count, with Undo. A clock the operator
 * started, paused or reset by hand stays as they left it until a new
 * sermon, and one left running carries on.
 */
export function followSermon(hearing: Hearing, sermon: number): void {
  const at = now()
  if (undoable) follow(undoable, hearing, at)
  if (hearing === "off" || hearing === "stopped") {
    // The face counted on through a drop, so the operator's stop pauses it
    // where it stands, not back where the drop began. A drop past its ten
    // minutes stopped where it began, even if a slept window kept the timer
    // from saying so yet.
    if (droppedAt !== null && at - droppedAt >= RESUME_WITHIN_MS) settleDrop()
    endDrop()
    if (auto) set(pause(clock, at))
    return
  }
  if (hearing === "dropped") {
    if (auto && isRunning(clock) && droppedAt === null) beginDrop(at)
    return
  }
  const same = countedFor === sermon
  countedFor = sermon
  // A new sermon starts a new count, so a Reset before it is not undone.
  if (!same) undoable = null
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
