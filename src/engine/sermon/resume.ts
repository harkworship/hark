/** The ten minutes in which a sermon can go on, and whether the last start was refused. */
import { notify } from "../notify"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { RESUME_WITHIN_MS } from "@/lib/sermon-timer"
import { useSyncExternalStore } from "react"
import { SIGN_IN_ID } from "./cards"
import { sermonState, type Ended } from "./state"

/** Sermon goes back off, since its start did not listen, so the next click tries again. */
export function refuse(): void {
  setDidntStart(true)
  notify.clear(SIGN_IN_ID)
  sermonState.owned = null
  sermonState.refusedOff = true
  try {
    useSermonSummaryStore.getState().setEnabled(false)
  } finally {
    sermonState.refusedOff = false
  }
}

/**
 * The ten minutes after an End in which the Sermon button says Resume. A plain
 * store so the island can follow it. `minutes` is how long the sermon ran.
 */
interface ResumeWindow {
  minutes: number
  /** When the sermon ended, in epoch ms. */
  stoppedAt: number
}
let resumeWindow: ResumeWindow | null = null
let didntStart = false
let resumeTimer: ReturnType<typeof setTimeout> | undefined
const resumeListeners = new Set<() => void>()

export function setResume(next: { minutes: number } | null, endsAt = 0) {
  clearTimeout(resumeTimer)
  resumeTimer = undefined
  resumeWindow = next && { ...next, stoppedAt: endsAt - RESUME_WITHIN_MS }
  if (next) resumeTimer = setTimeout(() => setResume(null), Math.max(0, endsAt - Date.now()))
  for (const l of resumeListeners) l()
}

/** The last start was refused, so Sermon went back off. It stays until a start goes through. */
export function setDidntStart(next: boolean) {
  if (didntStart === next) return
  didntStart = next
  for (const l of resumeListeners) l()
}

/** The window for Resume sermon, or null once the ten minutes are over or an End card was closed. */
export function resumeWindowNow(): ResumeWindow | null {
  return resumeWindow
}

/** Whether Sermon's last start was refused and nothing has started it since. */
export function sermonDidntStart(): boolean {
  return didntStart
}

/** Wakes when the resume window opens or closes or a start is refused or cleared. */
export function subscribeResume(listener: () => void): () => void {
  resumeListeners.add(listener)
  return () => void resumeListeners.delete(listener)
}

export function useResumeWindow(): ResumeWindow | null {
  return useSyncExternalStore(subscribeResume, resumeWindowNow)
}

/** Closing an End card ends the chance to resume: the next start is a new sermon. */
export function closeResume(e: Ended) {
  e.closed = true
  setResume(null)
}
