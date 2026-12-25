/** Asks Hark Cloud to rewrite the summary, takes the answer in, and finishes an ended sermon with the last one. */
import { notify } from "../notify"
import {
  signIn,
  currentChurchId,
  summarizeOnCloud,
  noteMinutesLeft,
  asCloudError,
  markSignedOut,
  type CloudError,
} from "../cloud"
import { island } from "../island"
import type { ChipKind } from "@/lib/summary-chip"
import {
  useSermonSummaryStore,
  sermonPart,
  shouldRefresh,
  capTranscript,
  guidance,
  keepMine,
} from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { isSignedIn } from "@/stores/cloud-store"
import { syncSummaryDeck } from "../summary-deck"
import { FAILED_ID, SIGN_IN_ID, cancelRetry, offerId } from "./cards"
import {
  resetDay,
  portalHelp,
  whatWentWrong,
  askToSignIn,
  warnLow,
  noteCloudAnswer,
  outOfReach,
} from "./cloud-trouble"
import {
  sermonState,
  summariesOn,
  sermonSegments,
  wordCount,
  secondsOf,
  heardSince,
  covers,
  type Rewrite,
  type Ended,
} from "./state"
import { keepEarlier } from "./earlier"
import { offer } from "./save"
import { startWriting } from "./writing"

/** Hark Cloud answered busy to the last rewrite. It is tried once more after this long. */
const RETRY_FINAL_MS = 5000

/**
 * Tell the operator why a rewrite failed, in the island. The summary keeps its
 * last good version in every case. Busy says nothing, since the next pass
 * tries again. Causes with a plain retry share one standing notice, not one
 * per try. It stays until the operator dismisses it, a rewrite works or the
 * sermon ends, and while it is up a repeat failure does not post it again.
 */
function reportFailure(err: CloudError, ended: boolean) {
  // Mid-sermon the next pass tries again. After the stop nothing does.
  if (err.kind === "busy" && !ended) return
  switch (err.kind) {
    case "unauthorized":
      notify.error("Signed out of Hark Cloud", {
        id: FAILED_ID,
        detail: "Sign in to keep the summary updating. The summary keeps its last version.",
        action: { label: "Sign in", primary: true, run: () => void signIn() },
      })
      return
    case "free_hour_used":
    case "allowance_used": {
      const day = resetDay(err.resets_at)
      const help = portalHelp(err.kind === "allowance_used")
      notify.error(
        err.kind === "free_hour_used"
          ? "This month's free hour of summaries is used"
          : "Summaries have stopped for your church",
        {
          id: FAILED_ID,
          // A church's summaries can also be paused, and the server's words say
          // what to do then. With no day, they stand alone: a pause has no month.
          detail:
            (err.kind === "free_hour_used"
              ? `${day ? `It comes back on ${day}.` : "It comes back next month."} The summary keeps its last version.`
              : day
                ? `${err.message} It comes back on ${day}.`
                : err.message) + help.extra,
          action: help.action,
        },
      )
      return
    }
    case "sermon_cap":
      notify.info("The summary has reached its limit for one sermon", {
        id: FAILED_ID,
        detail: "It keeps its last version, ready to save when the sermon ends.",
        ms: 0,
      })
      return
    default: {
      if (island.get().errors.some((n) => n.id === FAILED_ID)) return
      // Nothing retries for a sermon that has stopped, so the text makes no promise.
      const next = ended
        ? "The summary keeps its last good version. Save it, or press Try again."
        : "The summary keeps its last good version. Hark tries again by itself, a little less often each time."
      notify.error("Sermon summary isn't updating", {
        id: FAILED_ID,
        detail: `${whatWentWrong(err)} ${next}`,
        action: { label: "Try again", run: () => void summarize(true) },
      })
    }
  }
}

/** Put a chip's card back up, for the operator who closed it. Clicking the chip calls this. */
export function showSummaryProblem(kind: ChipKind): void {
  const problem = useSermonSummaryStore.getState().cloudProblem
  if (kind === "signedOut") {
    reportFailure({ kind: "unauthorized", message: "", resets_at: null }, false)
  } else if (kind === "busy") {
    notify.warn("Sermon summary is waiting", {
      id: FAILED_ID,
      detail: "Hark Cloud is busy. The summary keeps its last version and Hark keeps trying.",
    })
  } else if (problem) {
    notify.clear(FAILED_ID)
    reportFailure(
      { kind: problem.kind, message: problem.message, resets_at: problem.resets_at },
      false,
    )
  } else {
    reportFailure({ kind: "offline", message: "", resets_at: null }, false)
  }
}

export async function summarize(force: boolean): Promise<void> {
  if (sermonState.inFlight !== null) return
  if (!summariesOn()) return

  const store = useSermonSummaryStore.getState()
  // After the stop, the sermon is the transcript it had then.
  const stopped = sermonState.ended.get(store.generation)
  const segments = stopped
    ? sermonPart(
        useTranscriptStore.getState().segments.slice(0, stopped.length),
        store.firstSegment,
        store.skipped,
      )
    : sermonSegments()
  const transcript = stopped ? stopped.transcript : segments.map((s) => s.text).join("\n")
  const words = stopped ? stopped.words : wordCount(transcript)
  // With no words there is nothing to rewrite.
  if (words === 0) return

  // Hark Cloud said this sermon has had all it will write. Try again is the way past.
  if (!force && store.capped) return
  if (!force && !shouldRefresh(store, Date.now(), words)) return

  if (!isSignedIn()) {
    // The loop asks once a sermon, so closing the ask does not bring it back
    // on the next poll. Turning Sermon on already asked. Try again always asks.
    const asked = sermonState.askedToSignIn
    if (force || (asked !== store.generation && asked !== "toggle")) askToSignIn()
    sermonState.askedToSignIn = store.generation
    return
  }

  sermonState.inFlight = store.generation
  if (store.capped) store.setCapped(false)
  store.setStatus("updating")
  // A reply that lands after a new transcription began belongs to the old
  // sermon. The reset that began it already set the status back to idle, and
  // inFlight keeps any newer request from starting before this one ends. A
  // stop alone keeps the reply.
  // An edit made while the request was out also wins over its reply. The
  // next pass sends the edited summary as the one to keep.
  const generation = store.generation
  const revision = store.revision
  const current = () => generation === useSermonSummaryStore.getState().generation
  const unedited = () => revision === useSermonSummaryStore.getState().revision
  const church = currentChurchId()
  let rewrite: Rewrite | null = null
  try {
    const reply = await summarizeOnCloud({
      sermon_id: store.sermonId,
      transcript: capTranscript(transcript),
      spoken_seconds: secondsOf(segments),
      heard: heardSince(store.startedAt),
      title: store.title || undefined,
      points: store.paragraphs,
      // The operator's points stay and the ones they dropped stay out.
      kept: guidance(store).keep,
      removed: guidance(store).leaveOut,
    })
    rewrite = { paragraphs: reply.points, title: reply.title }
    // The call finishes on the allowance it began on, even if the church changed.
    noteMinutesLeft(reply.minutes_left, church)
    warnLow(reply.minutes_left, church, store.generation)
    notify.clear(SIGN_IN_ID)
    // Hark Cloud and the network work, so the standing failure notice is over.
    notify.clear(FAILED_ID)
    useSermonSummaryStore.getState().clearCloudProblems()
    if (!current()) return
    if (!unedited()) {
      // The reply is set aside, so words before Sermon on that only it took in leave the sermon.
      if (sermonState.skipOnFail) leaveOut(sermonState.skipOnFail, generation)
      useSermonSummaryStore.getState().setStatus("idle")
      // The last rewrite at the stop runs again, with the edited points.
      const e = sermonState.ended.get(generation)
      if (e) e.final = false
      return
    }
    useSermonSummaryStore
      .getState()
      .applyResult(reply.points.join("\n\n"), reply.points, words, Date.now(), reply.title)
  } catch (e) {
    const err = asCloudError(e)
    if (err.kind === "unauthorized") {
      markSignedOut()
      // The notice below asks, so the dialog does not as well.
      sermonState.askedToSignIn = generation
    }
    if (!current()) return
    noteCloudAnswer(err)
    const quiet = { status: "idle", errorMessage: null, failedAt: null, failures: 0 } as const
    if (sermonState.skipOnFail) {
      // It was a rewrite of words before Sermon on. With them out, there is
      // nothing to try again, but the operator still hears what failed.
      leaveOut(sermonState.skipOnFail, generation)
      useSermonSummaryStore.setState(quiet)
    } else if (err.kind === "busy") {
      // Hark Cloud is busy. The next pass, a minute on, tries again.
      useSermonSummaryStore.setState({ ...quiet, failedAt: Date.now() })
      const e = sermonState.ended.get(generation)
      // A rewrite sent before the stop isn't the last one. That goes out as this one settles.
      if (e && !e.points && !stopped) return
      if (e && !e.points && !e.retried && e.retry === null && sermonState.looping) {
        // The last rewrite has no next pass, so it tries once more soon.
        e.retried = true
        e.retry = setTimeout(() => retryFinal(e), RETRY_FINAL_MS)
        return
      }
    } else if (err.kind === "unauthorized") {
      useSermonSummaryStore.setState(quiet)
    } else if (
      err.kind === "sermon_cap" ||
      err.kind === "free_hour_used" ||
      err.kind === "allowance_used"
    ) {
      // More rewrites would be turned down the same way, so the loop stops.
      useSermonSummaryStore.setState({ ...quiet, capped: true })
    } else {
      useSermonSummaryStore.getState().setError(err.message)
    }
    reportFailure(err, sermonState.ended.has(generation))
  } finally {
    sermonState.inFlight = null
    sermonState.skipOnFail = null
    settled(generation, revision, rewrite, words)
  }
}

/**
 * Leave segments `from` up to `to` out of the sermon after all. If it has
 * stopped, its transcript at the stop, which later rewrites use, loses them too.
 */
function leaveOut([from, to]: readonly [number, number], generation: number) {
  useSermonSummaryStore.getState().skip(from, to)
  const e = sermonState.ended.get(generation)
  if (!e) return
  const { segments } = useTranscriptStore.getState()
  const { firstSegment, skipped } = useSermonSummaryStore.getState()
  // Segments heard after the stop are not part of the sermon, so stop at its length.
  e.transcript = sermonPart(segments.slice(0, e.length), firstSegment, skipped)
    .map((t) => t.text)
    .join("\n")
  e.words = wordCount(e.transcript)
  useSermonSummaryStore.setState({ wordsAtStop: e.words })
}

/**
 * A rewrite of `words` words came back. If the sermon stopped while it was
 * out, the save offer waited for it, so finish the summary now. If a new
 * sermon began meanwhile, the reply still finishes the old sermon's points.
 */
function settled(generation: number, revision: number, rewrite: Rewrite | null, words: number) {
  const e = sermonState.ended.get(generation)
  // An earlier summary dismissed while its rewrite was out has no entry. The
  // newer sermon still needs its turn below.
  if (e && !e.points) {
    finish(e)
    return
  }
  if (e?.points) {
    if (rewrite !== null && e.points.revision === revision) {
      e.points = {
        ...e.points,
        ...keepMine(rewrite.paragraphs, e.points),
        title: rewrite.title,
        revision,
        wordCount: words,
      }
      // The deck in the schedule takes the sermon's last words too.
      const { deckId, title, startedAt } = e.points
      syncSummaryDeck(deckId, e.points, title, startedAt)
    }
    keepEarlier(e, e.points.wordCount)
    // A newer sermon has begun, so nothing else will look this one up.
    sermonState.ended.delete(generation)
    offer(e)
  }
  // The newer sermon may have stopped while this rewrite held the only slot.
  const now = sermonState.ended.get(useSermonSummaryStore.getState().generation)
  if (now) rewriteEnd(now)
}

/**
 * Wait for a rewrite still out at the stop. Then, if words came after the
 * last rewrite, run one more, so the points take in the end of the sermon.
 * Then offer the save.
 */
export function finish(e: Ended) {
  if (e.gaveUp) {
    // A reply after the draft was offered. Offer again, so the file has it.
    if (sermonState.inFlight !== e.generation && !rewriteEnd(e)) offer(e)
    return
  }
  if (e.grace || e.retry !== null || sermonState.inFlight === e.generation) {
    if (e.grace) return
    // Hark Cloud is already out of reach: no Writing card, the draft at once.
    // A reply that still gets through updates it, as after the 2 minutes.
    if (outOfReach()) {
      e.gaveUp = true
      cancelRetry(e)
      offer(e)
      return
    }
    if (summariesOn() && isSignedIn()) startWriting(e)
    return
  }
  if (rewriteEnd(e)) return
  offer(e)
}

/**
 * Run the last rewrite of a sermon that has stopped, once, if its points miss
 * words heard by the stop and it can run now. Its offer waits for it.
 */
function rewriteEnd(e: Ended): boolean {
  const s = useSermonSummaryStore.getState()
  if (
    e.final ||
    e.grace ||
    sermonState.inFlight !== null ||
    s.generation !== e.generation ||
    s.paragraphs.length === 0 ||
    covers(e) ||
    s.capped ||
    !isSignedIn() ||
    // Nothing would get there, so the draft is offered at once.
    outOfReach()
  )
    return false
  e.final = true
  notify.clear(offerId(e.generation))
  if (!e.gaveUp) startWriting(e)
  void summarize(true)
  return true
}

/**
 * The wait after a busy answer to the last rewrite is over. Try it once more,
 * unless the sermon has moved on: a new one began, the operator signed out, or
 * the summary was saved or dismissed. Then it goes straight to the save offer.
 */
function retryFinal(e: Ended) {
  e.retry = null
  if (sermonState.ended.get(e.generation) !== e) return
  e.final = false
  if (rewriteEnd(e)) return
  offer(e)
}
