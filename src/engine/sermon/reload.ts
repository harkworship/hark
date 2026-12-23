/** Keeps a running sermon through a reload of the window. */
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { saveSermonReload, takeSermonReload } from "@/lib/sermon-reload"
import { clockForReload, restoreClock, sermonTimer } from "../sermon-timer"
import { RESUME_WITHIN_MS } from "@/lib/sermon-timer"
import { sermonState, minutesOf, type Ended } from "./state"
import { setResume } from "./resume"

/**
 * Keep what a reload needs to carry on a sermon that is on, as a short stop.
 * The crash card calls it just before it reloads.
 */
export function keepSermonForReload(): void {
  const s = useSermonSummaryStore.getState()
  if (!s.enabled) return
  const live = useTranscriptStore.getState().isTranscribing
  const stoppedAt = live
    ? Date.now()
    : (sermonState.ended.get(s.generation)?.stoppedAt ?? Date.now())
  saveSermonReload({ startedAt: s.startedAt, stoppedAt, ...clockForReload() })
}

/**
 * Pick the sermon up after a reload: Sermon on again, the timer where it
 * stood, and the stop on record, so listening within ten minutes of it carries
 * on the same sermon. After that, the next start is a new sermon, as after
 * any other stop. Nothing is restored when the ten minutes are already over.
 * Returns the cleanup for the wait.
 */
export function resumeAfterReload(): () => void {
  const kept = takeSermonReload()
  if (!kept) return () => {}
  const s = useSermonSummaryStore.getState()
  const e: Ended = {
    generation: s.generation,
    transcript: "",
    words: 0,
    length: useTranscriptStore.getState().segments.length,
    at: new Date(kept.stoppedAt),
    stoppedAt: kept.stoppedAt,
    offFrom: null,
    heardOff: false,
    ran: true,
    points: null,
    final: false,
    grace: false,
    retry: null,
    retried: false,
    closed: false,
    writing: [],
    gaveUp: false,
  }
  sermonState.ended.set(e.generation, e)
  useSermonSummaryStore.setState({ enabled: true, startedAt: kept.startedAt ?? s.startedAt })
  restoreClock(kept.elapsed, kept.auto, s.generation)
  setResume({ minutes: minutesOf(sermonTimer.elapsed()) }, kept.stoppedAt + RESUME_WITHIN_MS)
  // Nothing listened in time, so Sermon goes back off.
  const timer = setTimeout(
    () => {
      if (sermonState.ended.get(e.generation) !== e) return
      sermonState.ended.delete(e.generation)
      useSermonSummaryStore.getState().setEnabled(false)
    },
    Math.max(0, kept.stoppedAt + RESUME_WITHIN_MS - Date.now()),
  )
  return () => clearTimeout(timer)
}
