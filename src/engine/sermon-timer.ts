import { useSyncExternalStore } from "react"
import { elapsed as clockText } from "@/engine/island"
import { notify } from "@/engine/notify"
import {
  elapsedMs,
  isFresh,
  isRunning,
  pause,
  type SermonClock,
  start,
  STOPPED,
} from "@/lib/sermon-timer"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { keepFocus } from "./keymap"

/**
 * The sermon timer. A plain module store, so the Sermon toggle can start it
 * without React. It holds only when the clock started and what it banked, so
 * nothing here ticks. The piece works out the time when it paints.
 *
 * Times come from performance.now, which only moves forward. A change to the
 * system clock, by hand or by a time sync, does not move the count.
 */
const now = () => performance.now()

let clock: SermonClock = STOPPED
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

export const sermonTimer = {
  get: (): SermonClock => clock,
  /** How long the sermon has run. */
  elapsed: (): number => elapsedMs(clock, now()),
  start: () => set(start(clock, now())),
  pause: () => set(pause(clock, now())),
  toggle: () => (clock.startedAt === null ? sermonTimer.start() : sermonTimer.pause()),
  reset: () => set(STOPPED),
  /** Put back a clock from before, for Undo. A running one carries on as if never reset. */
  restore: (c: SermonClock) => set(c),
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

/** Sermon back on within this long of going off is the same sermon, so the count resumes. */
export const RESUME_WITHIN_MS = 10 * 60_000

/**
 * The Sermon toggle drives the clock. Off pauses it. On starts it: a fresh
 * clock starts, and a clock paused by Sermon going off resumes if Sermon is
 * back within ten minutes. After a longer gap, such as a sound check before
 * the service or a second service, it starts a new count, with Undo. A clock
 * the operator started by hand keeps running.
 */
export function startSermonTimerLink(): () => void {
  let offAt: number | null = null
  return useSermonSummaryStore.subscribe((s, prev) => {
    if (s.enabled === prev.enabled) return
    const at = now()
    if (!s.enabled) {
      offAt = at
      sermonTimer.pause()
      return
    }
    const resume = offAt !== null && at - offAt < RESUME_WITHIN_MS
    offAt = null
    if (isFresh(clock) || isRunning(clock) || resume) {
      sermonTimer.start()
      return
    }
    const was = clock
    set(start(STOPPED, at))
    notify.info("Sermon timer started again", {
      id: "sermon-timer-reset",
      detail: `It had ${clockText(elapsedMs(was, at))} from before.`,
      // The new count keeps running, now with the time from before.
      action: {
        label: "Undo",
        run: () => {
          sermonTimer.addTime(was.banked)
          focusTimer()
        },
      },
    })
  })
}
