/** What Sermon keeps while it runs and of the sermons that ended, and what can be read from it. */
import type { TranscriptSegment } from "@/types/transcript"
import { useSermonSummaryStore, sermonPart, type Points } from "@/stores/sermon-summary-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { spokenSeconds } from "@/lib/spoken-seconds"
import { useDetectionStore } from "@/stores/detection-store"
import { useSettingsStore } from "@/stores/settings-store"

/** What one rewrite gave back. */
export interface Rewrite {
  paragraphs: string[]
  title: string
}

/** The most verse references one rewrite is told about. */
const MAX_HEARD = 50

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

/**
 * A sermon that has stopped, so its summary can still be saved after a new
 * one begins. `generation` is its summary's generation.
 */
export interface Ended {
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
   * A sermon ran. False when the mic was only on by hand and nothing was
   * written, so there is no sermon to say has ended or to resume.
   */
  ran: boolean
  /**
   * Its points, once a new sermon has cleared them from the store, with the
   * words their last rewrite heard.
   */
  points:
    | (Points & {
        revision: number
        wordCount: number
        startedAt: number
        title: string
        /** The deck its points were put in the schedule as. */
        deckId: string
      })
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
export const sermonState = {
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
  /** Listening carried on an ended sermon that ran, so it ran, even if Sermon stayed off since. */
  carriedOn: false,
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
  /** The save into the summary folder that is running. The next one waits for it. */
  saving: Promise.resolve() as Promise<unknown>,
  /** The sermon the "5 minutes left" card was shown for. */
  warnedLow: null as number | null,
  /** The sermon the three-hour card was shown for. */
  longAsked: null as number | null,
}

/** The final transcript of this sermon. Segments from an earlier one stay in the store. */
export function sermonSegments(): TranscriptSegment[] {
  const { firstSegment, skipped } = useSermonSummaryStore.getState()
  return sermonPart(useTranscriptStore.getState().segments, firstSegment, skipped)
}

/** The points of an ended sermon: in the store while it is still current. */
export function pointsOf(e: Ended): string[] {
  if (e.points) return e.points.paragraphs
  const s = useSermonSummaryStore.getState()
  return s.generation === e.generation ? s.paragraphs : []
}

/**
 * Whether an ended sermon's points take in every word heard by its stop.
 * If not, they are a draft that misses the end.
 */
export function covers(e: Ended): boolean {
  const s = useSermonSummaryStore.getState()
  const heard = e.points
    ? e.points.wordCount
    : s.generation === e.generation
      ? s.wordCountAtLastRun
      : 0
  return heard >= e.words
}

/** The seconds this sermon's segments cover, for Hark Cloud's minutes. */
export function secondsOf(segments: readonly TranscriptSegment[]): number {
  return spokenSeconds(segments.map((s) => s.timestamp))
}

/** The verse references heard since this sermon began, oldest first. */
export function heardSince(startedAt: number | null): string[] {
  const { heardAt } = useDetectionStore.getState()
  return Object.entries(heardAt)
    .filter(([, at]) => at >= (startedAt ?? 0))
    .sort((a, b) => a[1] - b[1])
    .map(([ref]) => ref)
    .slice(-MAX_HEARD)
}

/** Settings > Hark Cloud has sermon summaries on. With it off nothing goes to Hark Cloud. */
export function summariesOn(): boolean {
  return useSettingsStore.getState().summariesEnabled
}

/** Whole minutes a sermon ran, never under one, for "Resume the sermon (34 min)". */
export function minutesOf(ms: number): number {
  return Math.max(1, Math.round(ms / 60_000))
}

/** This sermon's final transcript words, the same count the rolling loop uses. */
export function wordsHeard(): number {
  return sermonSegments().reduce((n, s) => n + wordCount(s.text), 0)
}

/** The title of the current sermon, or of an ended one. "" when Hark Cloud gave none. */
export function titleOf(from?: Ended): string {
  const s = useSermonSummaryStore.getState()
  if (!from) return s.title
  return from.points?.title ?? (s.generation === from.generation ? s.title : "")
}

/** Points that have not been written to a file as they stand. */
export function unsaved(generation: number, paragraphs: string[]): boolean {
  return paragraphs.length > 0 && sermonState.saved.get(generation) !== paragraphs.join("\n\n")
}

/** When the sermon began, for its file name. */
export function startedOf(e: Ended | undefined, fallback: Date): Date {
  const at = e?.points?.startedAt ?? useSermonSummaryStore.getState().startedAt
  return at === null || at === undefined ? fallback : new Date(at)
}
