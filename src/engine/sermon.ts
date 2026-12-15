import { invoke } from "@tauri-apps/api/core"
import { ask, open, save } from "@tauri-apps/plugin-dialog"
import { writeTextFile } from "@tauri-apps/plugin-fs"
import { useSyncExternalStore } from "react"
import {
  baseName,
  folderInWords,
  formatForPath,
  SUMMARY_FILTERS,
  summaryFile,
  summaryFileName,
} from "@/lib/sermon-export"
import { RESUME_WITHIN_MS } from "@/lib/sermon-timer"
import type { ChipKind } from "@/lib/summary-chip"
import { saveSermonReload, takeSermonReload } from "@/lib/sermon-reload"
import { spokenSeconds } from "@/lib/spoken-seconds"
import { summaryToPresentation } from "@/lib/summary-presentation"
import { stageResolution } from "@/lib/screen-geometry"
import { defaultMaster, usePresentationStore } from "@/stores/presentation-store"
import { useOutputStore } from "@/stores/output-store"
import { programShows, scheduleActions, useScheduleStore } from "@/stores/schedule-store"
import {
  capTranscript,
  guidance,
  keepMine,
  sermonPart,
  type CloudProblem,
  type Points,
  shouldRefresh,
  useSermonSummaryStore,
} from "@/stores/sermon-summary-store"
import { useAudioStore } from "@/stores/audio-store"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { useCloudStore, isSignedIn } from "@/stores/cloud-store"
import { useDetectionStore } from "@/stores/detection-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import type { TranscriptSegment } from "@/types/transcript"
import {
  asCloudError,
  markSignedOut,
  currentChurchId,
  noteMinutesLeft,
  openCloudPortal,
  signIn,
  summarizeOnCloud,
  type CloudError,
} from "./cloud"
import { elapsed, island, type NoticeAction } from "./island"
import { restartingService, serviceRestart } from "./mic"
import { notify } from "./notify"
import {
  clockForReload,
  followSermon,
  restoreClock,
  sermonTimer,
  type Hearing,
} from "./sermon-timer"
import { transcription } from "./transcription"

/** What one rewrite gave back. */
interface Rewrite {
  paragraphs: string[]
  title: string
}

/** The most verse references one rewrite is told about. */
const MAX_HEARD = 50

/** How long Sermon off waits for words still being finalised before the last rewrite. */
export const OFF_GRACE_MS = 1500

/** How often the rolling loop checks whether a refresh is due. */
const POLL_INTERVAL_MS = 4000

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

/** Sermon goes back off, since its start did not listen, so the next click tries again. */
function refuse(): void {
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
 * A sermon that has stopped, so its summary can still be saved after a new
 * one begins. `generation` is its summary's generation.
 */
interface Ended {
  generation: number
  /**
   * Its final transcript at the stop. Rewrites after the stop use it, so
   * words heard once Sermon is off, such as an announcement, stay out.
   */
  transcript: string
  /** Words in `transcript`. */
  words: number
  /** How many segments the store held at the stop. Later ones are not in `transcript`. */
  length: number
  at: Date
  /**
   * Date.now() at the stop, to tell a restart of the same sermon from a new one.
   * The wall clock still moves while the computer sleeps, which performance.now() may not.
   */
  stoppedAt: number
  /**
   * The transcript's length when Sermon went off at or after the stop, null
   * while Sermon is still on. Segments after it, until the same sermon
   * carries on, are not part of it.
   */
  offFrom: number | null
  /**
   * The mic stopped while Sermon was off, so Sermon was off for all of it:
   * the mic was on by hand, as for the worship. If Sermon on carries it on,
   * those words are not part of it.
   */
  heardOff: boolean
  /**
   * Its points, once a new sermon has cleared them from the store, with the
   * words their last rewrite heard.
   */
  points:
    | (Points & { revision: number; wordCount: number; startedAt: number; title: string })
    | null
  /** Whether the last rewrite, run at the stop for the words after the one before, was tried. */
  final: boolean
  /** Sermon went off and final words may still land. Nothing runs on the sermon until it is over. */
  grace: boolean
  /**
   * The wait before the last rewrite is tried once more after Hark Cloud said
   * busy. While it runs the save offer holds back.
   */
  retry: ReturnType<typeof setTimeout> | null
  /** The last rewrite has been tried again, so a second busy is final. */
  retried: boolean
  /**
   * The operator closed an End card, so the next start is a new sermon, even
   * inside the ten minutes.
   */
  closed: boolean
  /** The waits behind the Writing card: its slower wording, and giving up. */
  writing: ReturnType<typeof setTimeout>[]
  /** Writing took too long, so the draft was offered. A late reply still updates it. */
  gaveUp: boolean
}
/**
 * The engine's state between calls, in one place so a reset puts all of it
 * back. Each field says what it is for.
 */
const sermonState = {
  /** The generation of the summary a rewrite is out for, or null when none is. */
  inFlight: null as number | null,
  /**
   * Segments heard before Sermon on while the first rewrite, of them, was out.
   * Unless its points are kept, they leave the sermon after all.
   */
  skipOnFail: null as readonly [number, number] | null,
  /**
   * The sermon the rolling loop last asked to sign in to Hark Cloud in, or
   * "toggle" when turning Sermon on already asked, so the loop does not ask again.
   */
  askedToSignIn: null as number | "toggle" | null,
  /**
   * The transcription the Sermon toggle started, so turning it off stops only
   * that one, even after a mic change moved it to a new session.
   */
  owned: null as number | null,
  /**
   * Sermon is going back off because its start never listened, not because the
   * operator turned it off. The click had no effect, so the sermon before it is
   * as it was: nothing began, so nothing ended, and Sermon off does not count
   * as going off after that sermon's stop.
   */
  refusedOff: false,
  /**
   * The sermon loop is running. A busy answer only waits to try the last
   * rewrite again while it is, since the loop's cleanup can't cancel a wait
   * that starts after it.
   */
  looping: false,
  /** The wait for final words after Sermon off. The loop's cleanup cancels it. */
  graceTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  /** The Sermon toggle is turning Sermon off and stopping the mic it started. */
  stoppingBySermon: false,
  /**
   * Ended sermons by generation: the one stopped last, until the next start,
   * and any whose last rewrite is still out.
   */
  ended: new Map<number, Ended>(),
  /** What was last written to a file for each generation, to tell saved points from new ones. */
  saved: new Map<number, string>(),
  /** The file name each generation's summary was given, so resuming writes the same file. */
  files: new Map<number, string>(),
  /** The sermon the "5 minutes left" card was shown for. */
  warnedLow: null as number | null,
  /** The sermon the three-hour card was shown for. */
  longAsked: null as number | null,
}

/** How long the end of a sermon waits for the last rewrite before it saves a draft. */
export const WRITE_GIVE_UP_MS = 120_000
/** After this long the Writing card says Hark Cloud is slow. */
const WRITE_SLOW_MS = 40_000
/** The sermon has run this long before the card asks if it is over. */
export const LONG_SERMON_MS = 3 * 60 * 60_000
/** Minutes of summaries left at or under which the operator hears of it, once a sermon. */
const LOW_MINUTES = 5

const SIGN_IN_ID = "sermon-sign-in"
const LONG_ID = "sermon-long"
const LOW_ID = "sermon-minutes-left"
const writingId = (generation: number) => `sermon-summary-writing-${generation}`
const endedId = (generation: number) => `sermon-ended-${generation}`
const savedId = (generation: number) => `sermon-summary-saved-${generation}`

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

function setResume(next: { minutes: number } | null, endsAt = 0) {
  clearTimeout(resumeTimer)
  resumeTimer = undefined
  resumeWindow = next && { ...next, stoppedAt: endsAt - RESUME_WITHIN_MS }
  if (next) resumeTimer = setTimeout(() => setResume(null), Math.max(0, endsAt - Date.now()))
  for (const l of resumeListeners) l()
}

/** The last start was refused, so Sermon went back off. It stays until a start goes through. */
function setDidntStart(next: boolean) {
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
function closeResume(e: Ended) {
  e.closed = true
  setResume(null)
}

/** Hark Cloud answered busy to the last rewrite. It is tried once more after this long. */
const RETRY_FINAL_MS = 5000

/** Stop waiting to try the last rewrite again, and the Writing card with it. */
function cancelRetry(e: Ended) {
  clearTimeout(e.retry ?? undefined)
  e.retry = null
  stopWriting(e)
}

/** Take the Writing card down and stop its waits. */
function stopWriting(e: Ended) {
  for (const t of e.writing) clearTimeout(t)
  e.writing = []
  notify.clear(writingId(e.generation))
}

/**
 * Show the Writing card for an ended sermon whose last rewrite is out. It says
 * more after 40 seconds, and after 2 minutes the draft is offered anyway.
 */
function startWriting(e: Ended) {
  if (e.writing.length > 0 || e.gaveUp) return
  notify.busy("Writing the sermon summary", {
    id: writingId(e.generation),
    detail: "Takes about 20 seconds. Nothing else needs doing.",
  })
  e.writing = [
    setTimeout(() => {
      notify.busy("Still writing the sermon summary", {
        id: writingId(e.generation),
        detail: "Hark Cloud is slower than usual. Nothing else needs doing.",
      })
    }, WRITE_SLOW_MS),
    setTimeout(() => {
      e.gaveUp = true
      cancelRetry(e)
      offer(e)
    }, WRITE_GIVE_UP_MS),
  ]
}

/** Put every field back as at load. */
export function resetSermonState(): void {
  clearTimeout(sermonState.graceTimer)
  for (const e of sermonState.ended.values()) cancelRetry(e)
  sermonState.inFlight = null
  sermonState.skipOnFail = null
  sermonState.askedToSignIn = null
  sermonState.owned = null
  sermonState.refusedOff = false
  setDidntStart(false)
  sermonState.graceTimer = undefined
  sermonState.stoppingBySermon = false
  sermonState.looping = false
  sermonState.ended.clear()
  sermonState.saved.clear()
  sermonState.files.clear()
  sermonState.warnedLow = null
  sermonState.longAsked = null
  setResume(null)
}

/** The final transcript of this sermon. Segments from an earlier one stay in the store. */
function sermonSegments(): TranscriptSegment[] {
  const { firstSegment, skipped } = useSermonSummaryStore.getState()
  return sermonPart(useTranscriptStore.getState().segments, firstSegment, skipped)
}

/**
 * Hold an ended sermon's points in the store's earlier list, as they are now,
 * unless they are saved. A rewrite that comes back after the new sermon began
 * updates the entry, or adds it again if the old points were saved meanwhile.
 */
function keepEarlier(e: Ended, words: number) {
  const p = e.points
  if (!p) return
  const store = useSermonSummaryStore.getState()
  const id = earlierId(e.generation)
  const entry = {
    paragraphs: p.paragraphs,
    mine: p.mine,
    ids: p.ids,
    dropped: p.dropped,
    title: p.title,
    words,
    draft: !covers(e),
  }
  if (store.earlier.some((x) => x.id === id)) store.updateEarlier(id, entry)
  else if (unsaved(e.generation, p.paragraphs))
    store.addEarlier({
      ...entry,
      id,
      generation: e.generation,
      startedAt: p.startedAt,
    })
}

/** The points of an ended sermon: in the store while it is still current. */
function pointsOf(e: Ended): string[] {
  if (e.points) return e.points.paragraphs
  const s = useSermonSummaryStore.getState()
  return s.generation === e.generation ? s.paragraphs : []
}

/**
 * Whether an ended sermon's points take in every word heard by its stop.
 * If not, they are a draft that misses the end.
 */
function covers(e: Ended): boolean {
  const s = useSermonSummaryStore.getState()
  const heard = e.points
    ? e.points.wordCount
    : s.generation === e.generation
      ? s.wordCountAtLastRun
      : 0
  return heard >= e.words
}

const FAILED_ID = "sermon-summary-failed"

/** The day the free minutes come back, as "1 December", or null if the server did not say. */
function resetDay(resetsAt: string | null): string | null {
  if (!resetsAt) return null
  const at = new Date(resetsAt)
  if (Number.isNaN(at.getTime())) return null
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "long" })
}

/** What each kind that has a plain retry says went wrong. */
const WHAT_WENT_WRONG: Partial<Record<CloudError["kind"], string>> = {
  offline: "Hark can't reach Hark Cloud. Check the internet connection.",
  too_long: "The sermon is too long for one summary.",
  upstream: "Hark Cloud couldn't write the summary just now.",
  bad_reply: "Hark Cloud sent back a summary Hark couldn't read.",
  refused: "Hark Cloud wouldn't write this summary.",
  busy: "Hark Cloud is busy with another summary.",
}

/** Kinds the server words for the operator itself, and so are shown as it wrote them. */
const SERVER_WORDS: readonly CloudError["kind"][] = [
  "other",
  "no_church",
  "not_found",
  "owner_only",
  "last_owner",
  "no_subscription",
  "billing_unavailable",
]

function whatWentWrong(err: CloudError): string {
  if (SERVER_WORDS.includes(err.kind) && err.message) return err.message
  return WHAT_WENT_WRONG[err.kind] ?? "Hark Cloud had a problem with the summary."
}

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

/** The seconds this sermon's segments cover, for Hark Cloud's minutes. */
function secondsOf(segments: readonly TranscriptSegment[]): number {
  return spokenSeconds(segments.map((s) => s.timestamp))
}

/** The verse references heard since this sermon began, oldest first. */
function heardSince(startedAt: number | null): string[] {
  const { heardAt } = useDetectionStore.getState()
  return Object.entries(heardAt)
    .filter(([, at]) => at >= (startedAt ?? 0))
    .sort((a, b) => a[1] - b[1])
    .map(([ref]) => ref)
    .slice(-MAX_HEARD)
}

/**
 * What a card about running out of minutes can offer, by who is looking. A
 * Free account can get more on the web. A church's owner can manage it there,
 * and an operator is told whose job it is.
 */
function portalHelp(church: boolean): { action?: NoticeAction; extra: string } {
  const role = useCloudStore.getState().account?.church?.role
  const go = () => void openCloudPortal()
  if (!church) return { action: { label: "Get more on the web", run: go }, extra: "" }
  if (role === "owner") return { action: { label: "Manage church on the web", run: go }, extra: "" }
  return { extra: role === "operator" ? " The church's owner can fix it." : "" }
}

/** Minutes are low: say so once a sermon, so the operator can get more before they run out. */
function warnLow(left: number | null | undefined, church: string | null, generation: number) {
  if (typeof left !== "number" || left <= 0 || left > LOW_MINUTES) return
  if (sermonState.warnedLow === generation) return
  sermonState.warnedLow = generation
  const account = useCloudStore.getState().account
  const paid = church !== null && account?.plan.kind !== "free"
  const help = portalHelp(paid)
  const minutes = Math.ceil(left)
  notify.info(
    `${minutes} ${minutes === 1 ? "minute" : "minutes"} of summaries left ${paid ? "for your church" : "this month"}`,
    {
      id: LOW_ID,
      detail: `After that the timer keeps running and the summary stops where it is.${help.extra}`,
      action: help.action,
      ms: OFFER_MS,
    },
  )
}

/** Ask to sign in to Hark Cloud, unless that is already going on. */
function askToSignIn() {
  if (useCloudStore.getState().phase === "signingIn") return
  notify.info("Sign in for a sermon summary", {
    id: SIGN_IN_ID,
    detail:
      "Summaries need a free Hark Cloud account. The timer runs either way. Timer only won't ask again.",
    alt: { label: "Timer only", run: () => useSettingsStore.getState().setSummariesEnabled(false) },
    action: { label: "Sign in", primary: true, run: () => void signIn() },
    ms: 0,
  })
}

/** Settings > Hark Cloud has sermon summaries on. With it off nothing goes to Hark Cloud. */
export function summariesOn(): boolean {
  return useSettingsStore.getState().summariesEnabled
}

async function summarize(force: boolean): Promise<void> {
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
 * Keep what a failed rewrite says about Hark Cloud for the island's chip: the
 * minutes used up or no answer at all stand until a rewrite works, and busy
 * replies are timed from the first of a run. Any other answer ends a run.
 */
function noteCloudAnswer(err: CloudError) {
  const store = useSermonSummaryStore.getState()
  const stands =
    err.kind === "free_hour_used" || err.kind === "allowance_used" || err.kind === "offline"
  store.setCloudProblem(
    stands
      ? { kind: err.kind as CloudProblem["kind"], message: err.message, resets_at: err.resets_at }
      : null,
  )
  if (err.kind === "busy") store.noteBusy(Date.now())
  else useSermonSummaryStore.setState({ busySince: null })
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

export { RESUME_WITHIN_MS }

/** Whole minutes a sermon ran, never under one, for "Resume the sermon (34 min)". */
function minutesOf(ms: number): number {
  return Math.max(1, Math.round(ms / 60_000))
}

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
function resumeAfterReload(): () => void {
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

export const sermon = {
  refresh: () => summarize(true),

  /** One click listens, transcribes and summarizes. */
  toggle(): void {
    const { enabled, setEnabled } = useSermonSummaryStore.getState()
    const listening = transcription.listening()
    const restart = serviceRestart()
    if (!enabled) {
      setDidntStart(false)
      // A failed stop may have left the mic on, so nothing starts until a stop goes through.
      if (transcription.unconfirmed()) {
        transcription.stopFailed()
        return
      }
      setEnabled(true)
      // The summary needs a Hark Cloud account, so ask now, not 150 words in.
      // With summaries off Sermon only runs the timer, so there is nothing to sign in for.
      if (summariesOn() && !isSignedIn()) {
        sermonState.askedToSignIn = "toggle"
        askToSignIn()
      }
      // A start already on its way belongs to whoever began it, and so does
      // the service a mic change is starting again. A mic change restarting
      // Test mic may start nothing, so it does not count.
      if (listening) return
      const started = restart ?? transcription.start()
      if (!restart) sermonState.owned = transcription.origin()
      // Sermon goes back off rather than stay on with nothing listening, so
      // the next click tries again: when the backend refuses the start, or
      // when a stop still out fails and the start never goes out.
      void started.then((result) => {
        if (result === "sent" || (result === "held" && !transcription.unconfirmed())) return
        refuse()
      })
      return
    }
    // Stop the session Sermon started, even while it is still connecting or a
    // mic change is starting it again, or the late start would leave the
    // microphone on with Sermon off. A mic change keeps the origin. Once that
    // session has ended, any transcription running now was started by hand.
    const live = listening || restart !== null
    const stopping =
      live && sermonState.owned !== null && sermonState.owned === transcription.origin()
    // The sermon ends as Sermon goes off. Tell it the mic is going too, so it
    // can wait a moment for the words still being finalised.
    sermonState.stoppingBySermon = stopping
    try {
      setEnabled(false)
    } finally {
      sermonState.stoppingBySermon = false
    }
    if (stopping) void transcription.stop()
    sermonState.owned = null
  },

  /**
   * Put the summary into the schedule as a deck, refreshing it if it is
   * already there, and cue it into Preview. Program does not change.
   */
  present(): void {
    const s = useSermonSummaryStore.getState()
    if (s.paragraphs.length === 0) {
      notify.info("No summary yet")
      return
    }

    const { defaultPresentationThemeId, themes } = usePresentationStore.getState()
    const theme = defaultPresentationThemeId
      ? themes.find((t) => t.id === defaultPresentationThemeId)
      : null
    const master = theme ? structuredClone(theme.master) : defaultMaster()

    const target = stageResolution(useOutputStore.getState().monitor?.size)
    const deck = summaryToPresentation(
      s.presentationId,
      s.paragraphs,
      s.ids,
      master,
      Date.now(),
      new Date().toLocaleDateString(),
      s.title,
      { w: target.width, h: target.height },
    )
    usePresentationStore.getState().upsert(deck)

    const schedule = useScheduleStore.getState()
    if (!schedule.updatePresentationItem(deck.id, deck.slides, deck.title, false, deck.size)) {
      schedule.addPresentation(deck)
    }

    // Cue it so the points wait in Preview for the operator to take. If an
    // older copy of this deck is on air, it stays there until Take.
    const item = useScheduleStore
      .getState()
      .items.find((i) => i.kind === "presentation" && i.presentationId === deck.id)
    if (!item) return
    // With this deck on air, cue the slide on air, so Take keeps the place.
    // After Clear the deck is still the live item, but nothing of it is on air.
    // A point on air that was dropped is no longer in the deck. It stays on
    // air, and the cue goes to the point after it, which is what Next airs.
    const { liveItem, liveSlideIndex, liveGap, liveSlideId } = useScheduleStore.getState()
    const onAir =
      liveItem?.kind === "presentation" &&
      liveItem.presentationId === deck.id &&
      programShows(
        useBroadcastStore.getState(),
        liveItem,
        liveSlideIndex,
        liveGap ? liveSlideId : null,
      )
    const cue = liveGap ? liveSlideIndex + 1 : liveSlideIndex
    scheduleActions.selectItem(
      item.id,
      onAir ? Math.max(0, Math.min(cue, deck.slides.length - 1)) : 0,
    )
    useScheduleStore.getState().flashItem(item.id)
  },

  exportSummary: (): Promise<boolean> => exportSummary(),
  saveEarlier: (id: string): Promise<boolean> => saveEarlier(id),
  dismissEarlier: (id: string): Promise<boolean> => dismissEarlier(id),
}

/** This sermon's final transcript words, the same count the rolling loop uses. */
function wordsHeard(): number {
  return sermonSegments().reduce((n, s) => n + wordCount(s.text), 0)
}

/** The title of the current sermon, or of an ended one. "" when Hark Cloud gave none. */
function titleOf(from?: Ended): string {
  const s = useSermonSummaryStore.getState()
  if (!from) return s.title
  return from.points?.title ?? (s.generation === from.generation ? s.title : "")
}

/** Points that have not been written to a file as they stand. */
function unsaved(generation: number, paragraphs: string[]): boolean {
  return paragraphs.length > 0 && sermonState.saved.get(generation) !== paragraphs.join("\n\n")
}

/** How long the save offer, and a failed save with its own Save, stay up. */
const OFFER_MS = 20_000

const offerId = (generation: number) => `sermon-summary-ready-${generation}`
const earlierId = (generation: number) => `earlier-${generation}`
const notSavedId = (generation: number) => `sermon-summary-not-saved-${generation}`

/**
 * The file name for a sermon's summary. Resuming writes the same file again.
 * A second sermon on a day that already has a file adds its start time.
 */
function nameFor(
  generation: number,
  started: Date,
): { name: string; alt: string; overwrite: boolean } {
  const own = sermonState.files.get(generation)
  if (own) return { name: own, alt: own, overwrite: true }
  const day = `${summaryFileName(started)}.md`
  const timed = `${summaryFileName(started, true)}.md`
  const taken = [...sermonState.files.values()].includes(day)
  return { name: taken ? timed : day, alt: timed, overwrite: false }
}

/** When the sermon began, for its file name. */
function startedOf(e: Ended | undefined, fallback: Date): Date {
  const at = e?.points?.startedAt ?? useSermonSummaryStore.getState().startedAt
  return at === null || at === undefined ? fallback : new Date(at)
}

/** Open a saved summary, and say so if the file is gone. */
async function openSaved(path: string): Promise<void> {
  try {
    await invoke("summary_open_file", { path })
  } catch {
    notify.warn("Couldn't open the summary", {
      detail: "Hark can't find the file now. Look for it in the folder it was saved to.",
    })
  }
}

/**
 * Ask where to save a summary and write it there. Returns the path, or null
 * when the operator cancels. A failed write throws.
 */
async function writeSummaryFile(o: {
  paragraphs: string[]
  title: string
  now: Date
  started: Date
  generation: number
  words: number
  draft: boolean
}): Promise<string | null> {
  const picked = await save({
    title: "Save sermon summary",
    defaultPath: nameFor(o.generation, o.started).name,
    filters: SUMMARY_FILTERS,
  })
  if (!picked) return null
  // Write to the very path the dialog gave back: the file system only
  // allows that one. A name without .txt is written as Markdown.
  const text = summaryFile({
    paragraphs: o.paragraphs,
    dateLabel: o.now.toLocaleDateString(undefined, { dateStyle: "full" }),
    wordsHeard: o.words,
    title: o.title,
    draft: o.draft,
    format: formatForPath(picked),
  })
  await writeTextFile(picked, text)
  return picked
}

/**
 * Write a summary into the folder Settings holds, with no dialog. The write
 * goes through Rust, so the window needs no file access to the folder.
 * Returns the path it wrote.
 */
async function writeIntoFolder(o: {
  folder: string
  paragraphs: string[]
  title: string
  now: Date
  started: Date
  generation: number
  words: number
  draft: boolean
}): Promise<string> {
  const { name, alt, overwrite } = nameFor(o.generation, o.started)
  const text = summaryFile({
    paragraphs: o.paragraphs,
    dateLabel: o.now.toLocaleDateString(undefined, { dateStyle: "full" }),
    wordsHeard: o.words,
    title: o.title,
    draft: o.draft,
    format: "markdown",
  })
  const path = await invoke<string>("summary_write_file", {
    folder: o.folder,
    name,
    alt,
    text,
    overwrite,
  })
  sermonState.files.set(o.generation, baseName(path))
  return path
}

/**
 * Save an ended sermon's summary into the Settings folder as its offer comes
 * up, if auto-save is on and the folder is there. Returns false when it does
 * not apply, so the Save offer shows instead. A failed write shows its own
 * card and returns true.
 */
async function autoSave(e: Ended, draft: boolean, chosen?: string): Promise<boolean> {
  const { autoSaveSummaries, summaryFolder } = useSettingsStore.getState()
  const folder = chosen ?? summaryFolder
  if (!folder || (chosen === undefined && !autoSaveSummaries)) return false
  if (chosen === undefined) {
    let there = false
    try {
      there = await invoke<boolean>("summary_folder_exists", { path: folder })
    } catch {
      there = false
    }
    if (!there) return false
  }
  // The sermon carried on while the folder was checked. Its summary is not done.
  if (sermonState.ended.get(e.generation) !== e) return true
  const paragraphs = pointsOf(e)
  if (paragraphs.length === 0) return true
  try {
    const path = await writeIntoFolder({
      folder,
      paragraphs,
      title: titleOf(e),
      now: e.at,
      started: startedOf(e, e.at),
      generation: e.generation,
      words: e.words,
      draft,
    })
    sermonState.saved.set(e.generation, paragraphs.join("\n\n"))
    useSermonSummaryStore.getState().markSaved(e.generation, paragraphs.join("\n\n"))
    notify.clear(notSavedId(e.generation))
    notify.clear(offerId(e.generation))
    notify.success(
      `${draft ? "Draft" : "Summary"} saved in ${folderInWords(folder).split(" › ").at(-1)}`,
      {
        id: savedId(e.generation),
        detail: baseName(path),
        action: { label: "Open", run: () => void openSaved(path) },
        ms: OFFER_MS,
        requeue: false,
        onDismiss: () => closeResume(e),
      },
    )
  } catch {
    notify.error("Summary was not saved", {
      id: notSavedId(e.generation),
      detail: `Hark can't write to ${folderInWords(folder)}. Pick another folder and it saves there.`,
      action: { label: "Choose folder", run: () => void chooseFolder(e, draft) },
      ms: OFFER_MS,
      onDismiss: () => closeResume(e),
    })
  }
  return true
}

/** Pick another folder for summaries, keep it in Settings and save there. */
async function chooseFolder(e: Ended, draft: boolean): Promise<void> {
  let picked: string | null = null
  try {
    const answer = await open({
      directory: true,
      multiple: false,
      defaultPath: useSettingsStore.getState().summaryFolder || undefined,
    })
    picked = typeof answer === "string" && answer ? answer : null
  } catch (err) {
    console.error("[sermon] folder pick failed", err)
  }
  if (!picked) {
    showOffer(e, draft)
    return
  }
  useSettingsStore.getState().setSummaryFolder(picked)
  await autoSave(e, draft, picked)
}

/**
 * Save the summary as Markdown or plain text, picked in the save dialog.
 * `from` saves the summary of a sermon that ended instead of the current one.
 * Returns false when there is nothing to save, the operator cancels, or the
 * write fails. A failure says so in the island.
 */
async function exportSummary(from?: Ended): Promise<boolean> {
  // Its points are in the store's earlier list, which has the one way to save them.
  if (from?.points) return saveEarlier(earlierId(from.generation))
  const generation = from ? from.generation : useSermonSummaryStore.getState().generation
  // After its stop, the current sermon is an ended one too. Its file is the
  // transcript at the stop, and a draft unless the points take in all of it.
  const stopped = from ?? sermonState.ended.get(generation)
  const draft = stopped ? !covers(stopped) : false
  const paragraphs = from ? pointsOf(from) : useSermonSummaryStore.getState().paragraphs
  if (paragraphs.length === 0) {
    notify.info("No summary to save yet")
    return false
  }
  const now = from?.at ?? new Date()
  const words = stopped ? stopped.words : wordsHeard()
  try {
    const picked = await writeSummaryFile({
      paragraphs,
      title: titleOf(from),
      now,
      started: startedOf(stopped, now),
      generation,
      words,
      draft,
    })
    if (!picked) return false
    sermonState.saved.set(generation, paragraphs.join("\n\n"))
    useSermonSummaryStore.getState().markSaved(generation, paragraphs.join("\n\n"))
    // A saved summary has nothing left to wait for.
    if (stopped) cancelRetry(stopped)
    // Its offer and any failed save, up or waiting, have nothing left to save,
    // unless a rewrite finished while the dialog was open. Then the offer is
    // for the newer points, so it stays.
    const latest = from ? pointsOf(from) : useSermonSummaryStore.getState().paragraphs
    if (!unsaved(generation, latest)) {
      notify.clear(offerId(generation))
      notify.clear(notSavedId(generation))
    }
    notify.success("Summary saved", {
      id: savedId(generation),
      detail: picked,
      action: { label: "Open", run: () => void openSaved(picked) },
      ms: OFFER_MS,
      requeue: false,
      onDismiss: stopped ? () => closeResume(stopped) : undefined,
    })
    return true
  } catch (e) {
    notify.error("Summary was not saved", {
      id: from ? notSavedId(generation) : undefined,
      detail: String(e),
      // The piece no longer shows an ended sermon's points, so try from here,
      // for as long as the offer gave. A notice with a button it replaces,
      // such as the timer's Undo, comes back after it.
      action: from ? { label: "Save", run: () => void saveEnded(from) } : undefined,
      ms: from ? OFFER_MS : undefined,
      onDismiss: stopped ? () => closeResume(stopped) : undefined,
    })
    return false
  }
}

/**
 * Save an ended sermon's points from its offer. Its points are kept until
 * they are written or the operator lets the offer go, so after a cancel the
 * offer comes back. After a failure its error has the Save button, and the
 * offer comes back once the error goes.
 */
async function saveEnded(e: Ended): Promise<void> {
  if (await exportSummary(e)) return
  // Listening started again on the same sermon, so the piece has its points.
  if (e.points || sermonState.ended.get(e.generation) === e) offer(e)
}

/**
 * Save the points of an earlier sermon, one the store holds until they are
 * saved or dismissed. Returns false when there is nothing to save, the
 * operator cancels, or the write fails.
 */
async function saveEarlier(id: string): Promise<boolean> {
  const entry = useSermonSummaryStore.getState().earlier.find((x) => x.id === id)
  if (!entry || entry.paragraphs.length === 0) {
    notify.info("No summary to save yet")
    return false
  }
  try {
    const picked = await writeSummaryFile({
      paragraphs: entry.paragraphs,
      title: entry.title,
      now: new Date(entry.startedAt),
      started: new Date(entry.startedAt),
      generation: entry.generation ?? -1,
      words: entry.words,
      draft: entry.draft,
    })
    if (!picked) return false
    // A rewrite that finished while the dialog was open made newer points. They stay.
    const latest = useSermonSummaryStore.getState().earlier.find((x) => x.id === id)
    if (latest && latest.paragraphs.join("\n\n") === entry.paragraphs.join("\n\n")) {
      useSermonSummaryStore.getState().removeEarlier(id)
      if (entry.generation !== null) {
        sermonState.saved.set(entry.generation, entry.paragraphs.join("\n\n"))
        notify.clear(offerId(entry.generation))
        notify.clear(notSavedId(entry.generation))
      }
    }
    notify.success("Summary saved", {
      detail: picked,
      action: { label: "Open", run: () => void openSaved(picked) },
      ms: OFFER_MS,
      requeue: false,
    })
    return true
  } catch (e) {
    notify.error("Summary was not saved", {
      id: entry.generation !== null ? notSavedId(entry.generation) : undefined,
      detail: String(e),
      action: { label: "Save", run: () => void saveEarlier(id) },
      ms: OFFER_MS,
    })
    return false
  }
}

/**
 * Let go of an earlier sermon's points. They are lost, so ask first. Returns
 * true once they are gone.
 */
async function dismissEarlier(id: string): Promise<boolean> {
  const entry = useSermonSummaryStore.getState().earlier.find((x) => x.id === id)
  if (!entry) return true
  if (entry.paragraphs.length > 0) {
    let sure: boolean
    try {
      sure = await ask(
        `The ${entry.paragraphs.length === 1 ? "point" : `${entry.paragraphs.length} points`} of this earlier summary were not saved to a file. Dismiss them?`,
        {
          title: "Dismiss the earlier summary?",
          kind: "warning",
          okLabel: "Dismiss",
          cancelLabel: "Keep it",
        },
      )
    } catch (err) {
      // A dialog that will not open must not strand the summary, but nothing is lost silently either.
      console.error("[sermon] could not ask before dismissing", err)
      sure = false
    }
    if (!sure) return false
  }
  useSermonSummaryStore.getState().removeEarlier(id)
  if (entry.generation !== null) {
    notify.clear(offerId(entry.generation))
    notify.clear(notSavedId(entry.generation))
    // A rewrite still out for it has nothing left to update.
    const gone = sermonState.ended.get(entry.generation)
    if (gone) cancelRetry(gone)
    sermonState.ended.delete(entry.generation)
  }
  return true
}

/**
 * The sermon stopped: listening stopped, or Sermon went off with the mic
 * left on. Offer to save the summary once its points cover the words heard
 * by the stop. The offer saves this sermon's summary even after the next
 * start clears it.
 */
function endSermon(bySermon: boolean) {
  const s = useSermonSummaryStore.getState()
  const transcript = sermonSegments()
    .map((t) => t.text)
    .join("\n")
  const e: Ended = {
    generation: s.generation,
    transcript,
    words: wordCount(transcript),
    length: useTranscriptStore.getState().segments.length,
    at: new Date(),
    stoppedAt: Date.now(),
    offFrom: bySermon ? useTranscriptStore.getState().segments.length : null,
    heardOff: !bySermon && !s.enabled && !sermonState.refusedOff,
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
  const minutes = minutesOf(sermonTimer.elapsed())
  setResume({ minutes }, e.stoppedAt + RESUME_WITHIN_MS)
  // With summaries off there is no summary card, so the timer's End says it.
  if (!summariesOn()) {
    notify.info(`Sermon ended at ${minutes} ${minutes === 1 ? "minute" : "minutes"}`, {
      id: endedId(e.generation),
      detail: "Resume sermon carries on for 10 minutes. Close this to start fresh.",
      ms: OFFER_MS,
      requeue: false,
      onDismiss: () => closeResume(e),
    })
  }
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
function sermonOffAfterStop(): boolean {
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
function sermonOnWhileListening() {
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
 * Wait for a rewrite still out at the stop. Then, if words came after the
 * last rewrite, run one more, so the points take in the end of the sermon.
 * Then offer the save.
 */
function finish(e: Ended) {
  if (e.gaveUp) {
    // A reply after the draft was offered. Offer again, so the file has it.
    if (sermonState.inFlight !== e.generation && !rewriteEnd(e)) offer(e)
    return
  }
  if (e.grace || e.retry !== null || sermonState.inFlight === e.generation) {
    if (!e.grace && summariesOn() && isSignedIn()) startWriting(e)
    return
  }
  if (rewriteEnd(e)) return
  offer(e)
}

/** Hark Cloud can't be reached, as far as the last answers say. */
function outOfReach(): boolean {
  return (
    useSermonSummaryStore.getState().cloudProblem?.kind === "offline" ||
    useCloudStore.getState().offline
  )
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

/**
 * Offer to save an ended sermon's points, unless a rewrite of them is still
 * out or they are saved. With auto-save on, the file is written instead and
 * the card says so. After 2 minutes of waiting for the last rewrite it is a
 * draft, and a late reply updates it.
 */
function offer(e: Ended) {
  stopWriting(e)
  if (sermonState.inFlight === e.generation && !e.gaveUp) return
  if (!unsaved(e.generation, pointsOf(e))) return
  // Its points left the piece, as when they were dismissed.
  if (
    e.points &&
    !useSermonSummaryStore.getState().earlier.some((x) => x.id === earlierId(e.generation))
  )
    return
  const draft = !covers(e)
  const { autoSaveSummaries, summaryFolder } = useSettingsStore.getState()
  if (e.points || !autoSaveSummaries || !summaryFolder) {
    showOffer(e, draft)
    return
  }
  void autoSave(e, draft).then((done) => {
    if (!done) showOffer(e, draft)
  })
}

/** The Save card for an ended sermon's summary. */
function showOffer(e: Ended, draft: boolean) {
  const earlier = e.points !== null
  const title = earlier
    ? "Last sermon's summary isn't saved"
    : draft
      ? "Sermon summary is a draft"
      : "Sermon summary is ready"
  const detail = earlier
    ? "It's from before this sermon started. Save it to keep it."
    : draft
      ? "The last few minutes didn't reach Hark Cloud, so the ending is missing."
      : "Save it to keep it, or resume within 10 minutes."
  notify[draft && !earlier ? "warn" : "info"](title, {
    id: offerId(e.generation),
    detail,
    action: { label: "Save", run: () => void saveEnded(e) },
    ms: OFFER_MS,
    // A problem with the mic or the stop says more than this does, and the
    // sermon timer's Undo can go up at the same moment. It shows after them.
    wait: true,
    onDismiss: earlier ? undefined : () => closeResume(e),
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
function beginSermon() {
  const s = useSermonSummaryStore.getState()
  const e = sermonState.ended.get(s.generation)
  setResume(null)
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
    notify.info("Sermon picked up again", {
      detail: summariesOn()
        ? "The summary picks up where it stopped."
        : `The timer carries on from ${elapsed(sermonTimer.elapsed())}.`,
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

/**
 * The rolling summary loop. The timer only exists while the toggle is on and
 * speech is being transcribed for the service. The sermon timer is told
 * whether the service is really heard: connected, or carrying on after an
 * error once it had connected, with the mic not lost, and whether the
 * operator stopped it. A new sermon clears the old summary, but listening
 * again after a mic change carries on the same sermon. Test mic in Settings
 * is not the service, so it does none of this.
 */
export function startSermonLoop(): () => void {
  sermonState.looping = true
  let timer: ReturnType<typeof setInterval> | undefined
  let hearing: Hearing = "off"
  let longTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * The session listening now has connected, or sent words. A new start or a
   * drop clears it. Deepgram's REST fallback sends "connected" when a request
   * works and "disconnected" when one fails, so a failing fallback is a drop.
   */
  let connected = false

  const sync = () => {
    const t = useTranscriptStore.getState()
    const enabled = useSermonSummaryStore.getState().enabled
    const want =
      enabled && t.isTranscribing && !transcription.testOnly() && !transcription.isPractice()
    if (want && !timer) timer = setInterval(() => void summarize(false), POLL_INTERVAL_MS)
    if (!want && timer) {
      clearInterval(timer)
      timer = undefined
    }
    // Ask once a sermon whether a three-hour one is over. If the clock was
    // paused and has not reached it, the next change of hearing sets the wait again.
    const generation = useSermonSummaryStore.getState().generation
    if (want && !longTimer && sermonState.longAsked !== generation) {
      longTimer = setTimeout(
        () => {
          longTimer = undefined
          if (sermonTimer.elapsed() >= LONG_SERMON_MS) {
            sermonState.longAsked = generation
            notify.info("The sermon has run for 3 hours", {
              id: LONG_ID,
              detail: "If the service is over, end it to finish the summary.",
              action: { label: "End sermon", run: () => sermon.toggle() },
              ms: 0,
            })
          }
        },
        Math.max(1000, LONG_SERMON_MS - sermonTimer.elapsed()),
      )
    }
    if (!want && longTimer) {
      clearTimeout(longTimer)
      longTimer = undefined
    }
    // A start can succeed while the mic still can't open, so listening alone
    // is not hearing. An error after the session connected is not a drop:
    // Whisper carries on sending words after one, and Deepgram's fallback says
    // itself whether it works. One before it, as from a key that fails, is.
    const linked =
      t.connectionStatus === "connected" || (t.connectionStatus === "error" && connected)
    const heard = want && linked && !useAudioStore.getState().sourceLost
    const next: Hearing = heard
      ? "heard"
      : !enabled
        ? "off"
        : !t.isTranscribing && transcription.stoppedByHand()
          ? "stopped"
          : "dropped"
    if (next !== hearing) {
      hearing = next
      followSermon(next, useSermonSummaryStore.getState().generation)
    }
  }

  // Whether the session now listening is the service, not Test mic. By the
  // time a stop lands the session count has moved on, so it is noted at the start.
  let service = false
  // Whether a sermon has begun and not ended. Listening by hand begins one.
  // Sermon off ends it even when the mic stays on, and Sermon on begins one
  // again, so the ten-minute rule runs from Sermon's own stop.
  let open = false
  // Sermon off ended it, or went off after a mic stop ended it, so a mic start
  // while Sermon is still off does not carry it on. Sermon on does, after the
  // ten-minute check.
  let endedBySermon = false
  const begin = () => {
    if (open) return
    open = true
    endedBySermon = false
    beginSermon()
  }
  const end = (bySermon: boolean) => {
    if (!open) return
    open = false
    endedBySermon = bySermon
    endSermon(bySermon)
  }
  let alive = true
  // A mic change stops the service to start it again, which is not the end of
  // the sermon. It ends only if that start leaves nothing listening: held,
  // refused or replaced by a stop. `service` stays set meanwhile, so Sermon
  // off in that time still ends it.
  const endAfterRestart = () => {
    queueMicrotask(() => {
      const restart = serviceRestart()
      if (!restart) {
        service = false
        end(false)
        return
      }
      void restart.then(() => {
        if (!alive || !service || transcription.listening()) return
        service = false
        end(false)
      })
    })
  }
  const stopResume = resumeAfterReload()
  const offTranscript = useTranscriptStore.subscribe((s, prev) => {
    // A start the backend turned down before it began, or a stop that failed,
    // leaves nothing listening for the service, for example when a mic change
    // starts it again. Sermon goes back off, as it does when its own start
    // ends that way, so it does not stay pressed and the next click tries
    // again. A provider that ends mid-service is not a refusal: Sermon stays
    // on, as it does after a stop by hand, and carries on when listening starts.
    const refused =
      s.connectionStatus === "error" &&
      prev.connectionStatus === "connecting" &&
      !transcription.testOnly() &&
      !transcription.isPractice()
    // A failed stop holds Sermon off until a stop goes through.
    const stopFailed = s.stopError !== null
    if ((refused || stopFailed) && !s.isTranscribing && useSermonSummaryStore.getState().enabled) {
      if (refused) refuse()
      else {
        sermonState.owned = null
        useSermonSummaryStore.getState().setEnabled(false)
      }
    }
    const was = connected
    if (s.connectionStatus === "connected") connected = true
    else if (
      s.connectionStatus === "connecting" ||
      s.connectionStatus === "disconnected" ||
      !s.isTranscribing
    )
      connected = false
    else if (s.segments.length > prev.segments.length) connected = true
    if (s.isTranscribing === prev.isTranscribing) {
      if (s.connectionStatus !== prev.connectionStatus || connected !== was) sync()
      return
    }
    if (s.isTranscribing) {
      service = !transcription.testOnly() && !transcription.isPractice()
      if (service && (useSermonSummaryStore.getState().enabled || !endedBySermon)) begin()
    } else if (service) {
      if (restartingService()) endAfterRestart()
      else {
        service = false
        end(false)
      }
    }
    sync()
  })
  const offSermon = useSermonSummaryStore.subscribe((s, prev) => {
    if (s.enabled === prev.enabled) return
    if (service) {
      // A refused restart turns Sermon off, but the stop of the mic change is
      // what ended it, as a stop that failed or was held would have.
      if (!s.enabled) end(!sermonState.refusedOff)
      else if (open) sermonOnWhileListening()
      else begin()
    } else if (!s.enabled && !open && !sermonState.refusedOff && sermonOffAfterStop()) {
      // A mic start before Sermon is back on does not carry it on.
      endedBySermon = true
    }
    sync()
  })
  const offAudio = useAudioStore.subscribe((s, prev) => {
    if (s.sourceLost !== prev.sourceLost) sync()
  })
  // Signing in answers the sign-in card.
  const offCloud = useCloudStore.subscribe(() => {
    if (isSignedIn()) notify.clear(SIGN_IN_ID)
  })
  sync()

  return () => {
    alive = false
    sermonState.looping = false
    stopResume()
    clearTimeout(sermonState.graceTimer)
    for (const e of sermonState.ended.values()) cancelRetry(e)
    offTranscript()
    offSermon()
    offAudio()
    if (timer) clearInterval(timer)
    clearTimeout(longTimer)
    offCloud()
  }
}
