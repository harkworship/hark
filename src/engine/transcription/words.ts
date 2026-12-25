import { useTranscriptStore } from "@/stores/transcript-store"
import { run } from "./run"

/**
 * Every session Test mic started. Words heard in one can still arrive after
 * it ends, even after the service has started again. They belong to the
 * test, so only the test itself shows them and the service never keeps them.
 */
export const tests = new Set<number>()

/**
 * Every session setup's Try it started as practice. Its words show while it
 * runs, and any late finals or missed-speech warnings after it retires are
 * dropped so practice never leaks into the service or sermon summary.
 */
export const practices = new Set<number>()

/** Transcript segment ids heard during practice, removed when practice hands over. */
export const practiceSegments = new Set<string>()

export const words = {
  /** Whether active practice words should be shown in the transcript (only while Try it is open). */
  showPractice: false,
}

/** How long a test's late words are still dropped after its stop is confirmed. */
export const TEST_WORDS_MS = 30_000

/**
 * A confirmed stop covers every session up to `through`. Their words can
 * still be on the way, so the test marks go only after a wait.
 */
export function forgetTests(through: number): void {
  const done = [...tests].filter((id) => id <= through)
  if (done.length === 0) return
  setTimeout(() => done.forEach((id) => tests.delete(id)), TEST_WORDS_MS)
}

/**
 * Words heard in `heardIn` belong in the transcript now. A final from a session that
 * has ended still lands here, since it was said before the stop. The backend runs no
 * detection on it, so it can only add a line to the transcript, never reach the room.
 */
export function keeps(heardIn: number): boolean {
  if (tests.has(heardIn)) return heardIn === run.session
  if (practices.has(heardIn)) return heardIn === run.session && words.showPractice
  return true
}

/**
 * The last few sessions that stopped, by hand or on its own. Speech one lost can still be
 * reported well after the stop (Whisper reports once it has decoded its backlog, which on a
 * slow laptop can take longer than any fixed wait), and it is still true when it arrives.
 * A mic test is never listed, and a session older than these is not shown.
 */
export const ended: number[] = []
const KEEP_ENDED = 4

export function markEnded(id: number): void {
  if (tests.has(id) || practices.has(id)) return
  ended.push(id)
  if (ended.length > KEEP_ENDED) ended.shift()
}

/** See `transcription.clearPracticeWords`. */
export function clearPracticeWords(): void {
  words.showPractice = false
  if (practices.has(run.session)) useTranscriptStore.getState().setPartial("")
  if (practiceSegments.size === 0) return
  useTranscriptStore.setState((s) => ({
    segments: s.segments.filter((seg) => !practiceSegments.has(seg.id)),
  }))
  practiceSegments.clear()
}
