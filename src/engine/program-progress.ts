import { useSyncExternalStore } from "react"

/**
 * Where the live video is. It changes several times a second, so it lives
 * apart from the broadcast store: only the scrubber re-renders on a tick.
 */
export interface Progress {
  currentTime: number
  duration: number
}

const ZERO: Progress = { currentTime: 0, duration: 0 }
let progress = ZERO
const listeners = new Set<() => void>()

export function getProgress(): Progress {
  return progress
}

export function setProgress(next: Progress) {
  if (next.currentTime === progress.currentTime && next.duration === progress.duration) return
  progress = next.currentTime === 0 && next.duration === 0 ? ZERO : next
  for (const l of listeners) l()
}

export function subscribeProgress(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useProgramProgress(): Progress {
  return useSyncExternalStore(subscribeProgress, getProgress)
}

/** Just the clip length, which changes rarely, so a tick does not render the caller. */
export function useProgramDuration(): number {
  return useSyncExternalStore(subscribeProgress, () => progress.duration)
}
