/** Starts a sermon with listening and ends it with the last word. */
import { clockText } from "@/lib/clock-text"
import { isSignedIn } from "@/stores/cloud-store"
import { useSermonSummaryStore, sermonPart } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { notify } from "../notify"
import { sermonTimer } from "../sermon-timer"
import { RESUME_WITHIN_MS } from "@/lib/sermon-timer"
import { sermonSegments, wordCount, sermonState, minutesOf, summariesOn, type Ended } from "./state"
import {
  FAILED_ID,
  SIGN_IN_ID,
  LONG_ID,
  LOW_ID,
  cancelRetry,
  offerId,
  endedId,
  savedId,
  notSavedId,
} from "./cards"
import { setResume } from "./resume"
import { showEnded, offer } from "./save"
import { finish } from "./rewrite"
import { keepEarlier } from "./earlier"

/** How long Sermon off waits for words still being finalised before the last rewrite. */
export const OFF_GRACE_MS = 1500

/**
 * The sermon stopped: listening stopped, or Sermon went off with the mic
 * left on. Offer to save the summary once its points cover the words heard
 * by the stop. The offer saves this sermon's summary even after the next
 * start clears it.
 */
export function endSermon(bySermon: boolean) {
  const s = useSermonSummaryStore.getState()
  const transcript = sermonSegments()
    .map((t) => t.text)
    .join("\n")
  const heardOff = !bySermon && !s.enabled && !sermonState.refusedOff
  const written = s.paragraphs.length > 0 || sermonState.inFlight === s.generation
  const e: Ended = {
    generation: s.generation,
    transcript,
    words: wordCount(transcript),
    length: useTranscriptStore.getState().segments.length,
    at: new Date(),
    stoppedAt: Date.now(),
    offFrom: bySermon ? useTranscriptStore.getState().segments.length : null,
    heardOff,
    ran: !heardOff || sermonState.carriedOn || written,
    points: null,
    final: false,
    grace: bySermon && sermonState.stoppingBySermon,
    retry: null,
    retried: false,
    closed: false,
    writing: [],
    gaveUp: false,
  }
  sermonState.ended.set(e.generation, e)
  // These cards are about a sermon that is going on.
  notify.clear(FAILED_ID)
  notify.clear(SIGN_IN_ID)
  notify.clear(LONG_ID)
  notify.clear(LOW_ID)
  if (e.ran) {
    const minutes = minutesOf(sermonTimer.elapsed())
    setResume({ minutes }, e.stoppedAt + RESUME_WITHIN_MS)
  }
  // With summaries off there is no summary card, so the timer's End says it.
  if (!summariesOn()) showEnded(e)
  // Rewrites after the stop take in only these words, so the piece counts them.
  useSermonSummaryStore.setState({ wordsAtStop: e.words })
  if (!e.grace) {
    finish(e)
    return
  }
  // Sermon went off with the mic still on. Words the recogniser is finalising
  // land just after, so the last rewrite waits a moment for them. The stop
  // itself does not wait.
  clearTimeout(sermonState.graceTimer)
  sermonState.graceTimer = setTimeout(() => {
    e.grace = false
    if (sermonState.ended.get(e.generation) !== e) return
    const segments = useTranscriptStore.getState().segments
    const grew = segments.length > e.length
    if (grew) {
      const { firstSegment, skipped } = useSermonSummaryStore.getState()
      const part = sermonPart(segments, firstSegment, skipped)
      e.transcript = part.map((t) => t.text).join("\n")
      e.words = wordCount(e.transcript)
      if (e.offFrom === e.length) e.offFrom = segments.length
      e.length = segments.length
      useSermonSummaryStore.setState({ wordsAtStop: e.words })
    }
    finish(e)
  }, OFF_GRACE_MS)
}

/**
 * Sermon went off after the mic stop had already ended the sermon. Words heard
 * from here on, as when the mic is started by hand for the announcements, are
 * not part of it. Returns false when no sermon has ended.
 */
export function sermonOffAfterStop(): boolean {
  const e = sermonState.ended.get(useSermonSummaryStore.getState().generation)
  if (!e) return false
  if (e.offFrom === null) e.offFrom = useTranscriptStore.getState().segments.length
  return true
}

/**
 * Sermon went on after the mic was on by hand, so the sermon began at that
 * mic start. Words heard before Sermon on, such as the worship, are not part
 * of it, unless a rewrite has already taken them in. One still out for them
 * keeps them only if it succeeds.
 */
export function sermonOnWhileListening() {
  const s = useSermonSummaryStore.getState()
  if (s.lastUpdatedAt !== null) return
  if (sermonState.inFlight === s.generation) {
    sermonState.skipOnFail = [s.firstSegment, useTranscriptStore.getState().segments.length]
    return
  }
  s.skip(s.firstSegment, useTranscriptStore.getState().segments.length)
  // A failed rewrite was of those words. With them out, Try again has nothing to rewrite.
  if (s.status === "error")
    useSermonSummaryStore.setState({
      status: "idle",
      errorMessage: null,
      failedAt: null,
      failures: 0,
    })
}

/**
 * The sermon started: listening started, or Sermon went on with the mic
 * already on. Within ten minutes of the stop it is the same sermon, as after
 * a dropped connection, a mic change or Sermon off and on, so the summary
 * carries on. Otherwise a new sermon starts: keep the last one's
 * points for its save offer, and offer again if they are not saved, since
 * the piece no longer shows them.
 */
export function beginSermon() {
  const s = useSermonSummaryStore.getState()
  const e = sermonState.ended.get(s.generation)
  setResume(null)
  sermonState.carriedOn = false
  if (e) cancelRetry(e)
  if (e && !e.closed && Date.now() - e.stoppedAt < RESUME_WITHIN_MS) {
    // What was said while Sermon was off, such as the announcements, stays out.
    if (e.offFrom !== null) s.skip(e.offFrom, useTranscriptStore.getState().segments.length)
    // Sermon on started the mic after a stop with Sermon off, so the sermon
    // starts here, as when Sermon goes on with the mic already on.
    if (e.heardOff && s.enabled) sermonOnWhileListening()
    useSermonSummaryStore.setState({ wordsAtStop: null })
    sermonState.ended.delete(e.generation)
    notify.clear(offerId(e.generation))
    notify.clear(endedId(e.generation))
    notify.clear(savedId(e.generation))
    notify.clear(notSavedId(e.generation))
    sermonState.carriedOn = e.ran
    if (!e.ran) return
    notify.info("Sermon picked up again", {
      detail:
        summariesOn() && isSignedIn()
          ? "The summary picks up where it stopped."
          : `The timer carries on from ${clockText(sermonTimer.elapsed())}.`,
    })
    return
  }
  notify.clear(FAILED_ID)
  if (e) notify.clear(endedId(e.generation))
  if (e) {
    e.points = {
      paragraphs: s.paragraphs,
      mine: s.mine,
      ids: s.ids,
      dropped: s.dropped,
      revision: s.revision,
      wordCount: s.wordCountAtLastRun,
      startedAt: s.startedAt ?? e.at.getTime(),
      title: s.title,
      deckId: s.presentationId,
    }
    // The points stay in the piece until they are saved or dismissed, not
    // only for as long as the offer in the island.
    keepEarlier(e, s.wordCountAtLastRun)
    // A rewrite still out comes back to it. Otherwise it is done with here.
    if (sermonState.inFlight !== e.generation) sermonState.ended.delete(e.generation)
  }
  // The toggle and the stable deck id survive a reset. This sermon's
  // transcript starts after the segments already heard.
  s.reset(useTranscriptStore.getState().segments.length)
  if (e) offer(e)
}
