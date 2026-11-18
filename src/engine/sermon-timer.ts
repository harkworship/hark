import { useSyncExternalStore } from "react"
import { isFresh, pause, type SermonClock, start, STOPPED } from "@/lib/sermon-timer"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"

/**
 * The sermon timer. A plain module store, so the Sermon toggle can start it
 * without React. It holds only when the clock started and what it banked, so
 * nothing here ticks. The piece works out the time when it paints.
 */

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
  start: () => set(start(clock, Date.now())),
  pause: () => set(pause(clock, Date.now())),
  toggle: () => (clock.startedAt === null ? sermonTimer.start() : sermonTimer.pause()),
  reset: () => set(STOPPED),
  /** Put back a clock from before, for Undo. A running one carries on as if never reset. */
  restore: (c: SermonClock) => set(c),
}

/**
 * Turning Sermon on is when the sermon starts, so it starts a fresh timer. A
 * timer already counting or paused is left alone, and turning Sermon off does
 * not stop it, since the operator may only be pausing the summary.
 */
export function startSermonTimerLink(): () => void {
  return useSermonSummaryStore.subscribe((s, prev) => {
    if (s.enabled && !prev.enabled && isFresh(clock)) sermonTimer.start()
  })
}
