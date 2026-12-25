import { sermonHearing } from "@/lib/sermon-hearing"
import { BUSY_SHOWS_AFTER_MS, summaryChip, type ChipKind } from "@/lib/summary-chip"
import { useAudioStore } from "@/stores/audio-store"
import { useCloudStore } from "@/stores/cloud-store"
import { useSermonSummaryStore } from "@/stores/sermon-summary-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { island } from "./island"
import { resumeWindowNow, sermonDidntStart, subscribeResume } from "./sermon"
import { sermonTimer, subscribeSermonClock } from "./sermon-timer"

/** What the operator phone shows for Sermon. Part of the Remote v2 status, in snake_case. */
export interface RemoteSermon {
  on: boolean
  hearing: boolean
  /** Whole seconds. The phone counts on from here while `running`. Only while on. */
  timer?: { elapsed: number; running: boolean }
  /** Only for the ten minutes after End. */
  resume?: { minutes: number }
  banner?: { title: string; detail: string | null; tone: "problem" | "info" }
  /** What End does, for the words on the End sheet. */
  after_end: "timer" | "save" | "ask"
}

/** The Sermon ended banner drops off after this long. */
export const ENDED_BANNER_MS = 20_000

/** A running sermon's time is sent again this often, so a phone that joined late catches up. */
const TIMER_REFRESH_MS = 10_000

export interface SermonFacts {
  on: boolean
  transcribing: boolean
  connected: boolean
  sourceLost: boolean
  micProblem: boolean
  didntStart: boolean
  summariesOn: boolean
  autoSave: boolean
  /** Some of this sermon's summary is written, or being written. */
  begun: boolean
  signedOut: boolean
  accountOffline: boolean
  cloudProblem: "free_hour_used" | "allowance_used" | "offline" | null
  busySince: number | null
  resume: { minutes: number; stoppedAt: number } | null
  elapsedMs: number
  running: boolean
  now: number
}

type Banner = NonNullable<RemoteSermon["banner"]>

const CHIP_BANNERS: Record<ChipKind, Banner> = {
  signedOut: {
    title: "Sign in on the computer for a summary",
    detail: "Summaries need a free Hark Cloud account. The timer is running either way.",
    tone: "info",
  },
  freeUsed: {
    title: "This month's free hour of summaries is used",
    detail: "The timer keeps running. The computer has the options for more.",
    tone: "info",
  },
  stopped: {
    title: "Summaries have stopped for your church",
    detail: "Your church's Hark Cloud time is used. The timer keeps running.",
    tone: "info",
  },
  offline: {
    title: "Sermon summary isn't updating",
    detail:
      "The computer can't reach Hark Cloud. The timer keeps running and Hark tries again by itself.",
    tone: "problem",
  },
  busy: {
    title: "Sermon summary is waiting",
    detail: "Hark Cloud is busy. The timer keeps running and Hark tries again by itself.",
    tone: "problem",
  },
}

/** Hark Cloud won't write any more of this summary as things stand. A busy one still gets there. */
const cantWrite = (f: SermonFacts) =>
  summaryChip({ ...f, sermonOn: true, busySince: null, micProblem: false }) !== null

const minutesText = (m: number) => `${m} ${m === 1 ? "minute" : "minutes"}`

function bannerOf(f: SermonFacts): Banner | undefined {
  if (!f.on && f.didntStart) {
    return {
      title: "Sermon didn't start",
      detail:
        // A refused start can be the mic, a speech key or a missing model, so
        // the phone points at the computer, whose island says which.
        "Hark couldn't start listening. The computer says why. Fix it there, then press Sermon again.",
      tone: "problem",
    }
  }
  if (f.on && f.micProblem) {
    return {
      title: "Hark can't hear the sermon",
      detail:
        f.summariesOn && !cantWrite(f)
          ? "Mic disconnected on the computer. The timer keeps running and the summary waits for the mic. Fix the mic on the computer."
          : "Mic disconnected on the computer. The timer keeps running. Fix the mic on the computer.",
      tone: "problem",
    }
  }
  if (!f.on && f.resume && f.now - f.resume.stoppedAt < ENDED_BANNER_MS) {
    return {
      title: `Sermon ended at ${minutesText(f.resume.minutes)}`,
      detail:
        f.summariesOn && f.begun && !cantWrite(f)
          ? "The computer is writing the summary. Resume sermon works for 10 minutes."
          : "Resume sermon works for 10 minutes.",
      tone: "info",
    }
  }
  const chip = summaryChip({
    sermonOn: f.on,
    summariesOn: f.summariesOn,
    signedOut: f.signedOut,
    cloudProblem: f.cloudProblem,
    accountOffline: f.accountOffline,
    busySince: f.busySince,
    now: f.now,
    micProblem: false,
  })
  return chip ? CHIP_BANNERS[chip.kind] : undefined
}

/** The block the operator phone reads. Pure: the same facts give the same block. */
export function sermonBlock(f: SermonFacts): RemoteSermon {
  const banner = bannerOf(f)
  return {
    on: f.on,
    hearing: sermonHearing({
      on: f.on,
      transcribing: f.transcribing,
      connected: f.connected,
      sourceLost: f.sourceLost,
    }),
    ...(f.on && { timer: { elapsed: Math.floor(f.elapsedMs / 1000), running: f.running } }),
    ...(!f.on && f.resume && { resume: { minutes: f.resume.minutes } }),
    ...(banner && { banner }),
    after_end: !f.summariesOn || (!f.begun && cantWrite(f)) ? "timer" : f.autoSave ? "save" : "ask",
  }
}

export function currentSermon(): RemoteSermon {
  const summary = useSermonSummaryStore.getState()
  const transcript = useTranscriptStore.getState()
  const settings = useSettingsStore.getState()
  const cloud = useCloudStore.getState()
  const clock = sermonTimer.get()
  return sermonBlock({
    on: summary.enabled,
    transcribing: transcript.isTranscribing,
    connected: transcript.connectionStatus === "connected",
    sourceLost: useAudioStore.getState().sourceLost,
    micProblem: island.get().problem !== null,
    didntStart: sermonDidntStart(),
    summariesOn: settings.summariesEnabled,
    autoSave: settings.autoSaveSummaries && settings.summaryFolder !== "",
    begun: summary.paragraphs.length > 0 || summary.status === "updating",
    // Until a sign-in comes back from the browser there is still no account.
    signedOut: cloud.phase === "signedOut" || cloud.phase === "signingIn",
    accountOffline: cloud.offline,
    cloudProblem: summary.cloudProblem?.kind ?? null,
    busySince: summary.busySince,
    resume: resumeWindowNow(),
    elapsedMs: sermonTimer.elapsed(),
    running: clock.startedAt !== null,
    now: Date.now(),
  })
}

/**
 * Calls `push` whenever something the phone shows about Sermon may have
 * changed, plus once when a time-based part is due: the busy chip after three
 * minutes, the Sermon ended banner after twenty seconds, and a running timer
 * every ten seconds.
 */
export function watchSermon(push: () => void): () => void {
  const timers: ReturnType<typeof setTimeout>[] = []
  let refresh: ReturnType<typeof setInterval> | undefined
  const arm = () => {
    for (const t of timers.splice(0)) clearTimeout(t)
    clearInterval(refresh)
    refresh = undefined
    const { busySince, enabled } = useSermonSummaryStore.getState()
    if (enabled && busySince !== null) {
      timers.push(setTimeout(push, Math.max(0, busySince + BUSY_SHOWS_AFTER_MS - Date.now())))
    }
    const resume = resumeWindowNow()
    if (!enabled && resume) {
      timers.push(setTimeout(push, Math.max(0, resume.stoppedAt + ENDED_BANNER_MS - Date.now())))
    }
    if (enabled && sermonTimer.get().startedAt !== null)
      refresh = setInterval(push, TIMER_REFRESH_MS)
  }
  const changed = () => {
    arm()
    push()
  }
  arm()
  const stops = [
    subscribeResume(changed),
    subscribeSermonClock(changed),
    island.subscribe(push),
    useSermonSummaryStore.subscribe((s, prev) => {
      if (
        s.enabled !== prev.enabled ||
        s.cloudProblem !== prev.cloudProblem ||
        s.busySince !== prev.busySince
      ) {
        changed()
      }
    }),
    useTranscriptStore.subscribe((s, prev) => {
      if (s.isTranscribing !== prev.isTranscribing || s.connectionStatus !== prev.connectionStatus)
        push()
    }),
    useAudioStore.subscribe((s, prev) => {
      if (s.sourceLost !== prev.sourceLost) push()
    }),
    useCloudStore.subscribe((s, prev) => {
      if (s.phase !== prev.phase || s.offline !== prev.offline) push()
    }),
    useSettingsStore.subscribe((s, prev) => {
      if (
        s.summariesEnabled !== prev.summariesEnabled ||
        s.autoSaveSummaries !== prev.autoSaveSummaries ||
        s.summaryFolder !== prev.summaryFolder
      ) {
        push()
      }
    }),
  ]
  return () => {
    for (const stop of stops) stop()
    for (const t of timers) clearTimeout(t)
    clearInterval(refresh)
  }
}
