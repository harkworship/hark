import { useAudioStore } from "@/stores/audio-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { notify } from "../notify"
import { run, START_FAILED } from "./run"

export const PROVIDER_CLOSED = "The speech provider closed the connection."
export const MIC_FAILED =
  "Hark can't open the microphone. Check that it's plugged in, or choose another."
export const STOPPED = "Listening was stopped."
export const STOP_UNCONFIRMED =
  "Hark couldn't stop listening before. Try stopping again, then try again."
export const STARTING = "Hark is already starting. Try again in a moment."

/** The one notice for a speech provider's trouble, so a recovery can take it down. */
export const STT_ERROR = "stt-error"

/** What went wrong with a start or a session, and who says it. */
export const failure = {
  /** The session the last start with `ownErrors` made. */
  ownStart: 0,

  /**
   * Why a session started with `ownErrors` failed while nothing waited on it,
   * kept for its caller, which may not be waiting yet when the failure lands.
   * `ready` or `takeFailure` gives it once, and `releaseErrors` says it if
   * neither did.
   */
  own: null as { id: number; origin: number; why: string } | null,

  /** The origin whose failure the engine already reported as a persistent notice. */
  reportedFor: null as number | null,

  /** The newest speech error or end reason for an origin, kept until it recovers or restarts. */
  last: null as { origin: number; why: string } | null,

  /**
   * The session whose caller says its startup errors itself, as setup does,
   * until the session is ready. Its errors aren't also posted to the island,
   * so each is announced once.
   */
  ownedFor: null as number | null,

  /** Why the last start by a caller that owns its errors did not go through. */
  refusal: null as string | null,
}

/**
 * The session is listening: the speech service connected, the mic sent audio,
 * and the mic hasn't been lost since.
 */
export function isReady(): boolean {
  const t = useTranscriptStore.getState()
  return (
    t.isTranscribing &&
    t.connectionStatus === "connected" &&
    run.micFor === run.session &&
    !useAudioStore.getState().sourceLost
  )
}

/**
 * Tell the waiters once the session is ready. A session for the service,
 * started from setup or anywhere else, also marks setup done, so setup stops
 * asking once Hark has really listened. Test mic never does either, and
 * practice leaves it to Try it, which the operator may have left by now.
 */
export function answerIfReady(): void {
  if (run.testSession === run.session || !isReady()) return
  const settings = useSettingsStore.getState()
  if (!settings.setupDone && run.practiceFrom !== run.origin) settings.setSetupDone(true)
  if (failure.ownedFor === run.session) failure.ownedFor = null
  if (failure.own?.id === run.session) failure.own = null
  answerWaiting(null)
}

/** The current session's caller says its startup errors itself. */
export const owned = () => failure.ownedFor === run.session

/** Callers of `ready`, each told once the session is ready or fails first. */
let waiting: Array<{ id: number; answer: (error: string | null) => void }> = []

/**
 * Tell the current session's waiters it connected (null) or why it ended.
 * A failure from the backend that nobody waited for is kept for `ownStart`'s
 * caller. A stop from here is not a failure.
 */
export function answerWaiting(error: string | null, fromBackend = false): void {
  const mine = waiting.filter((w) => w.id === run.session)
  if (error !== null && fromBackend && owned() && mine.length === 0) {
    failure.own = { id: run.session, origin: run.origin, why: error }
  }
  waiting = waiting.filter((w) => w.id !== run.session)
  for (const w of mine) w.answer(error)
}

/** Speech works again, so take its error down and let the next failure be told. The mic's own failure stays. */
export function forgetFailure(): void {
  notify.clear(STT_ERROR)
  if (failure.reportedFor === run.origin) failure.reportedFor = null
  if (failure.last?.origin === run.origin) failure.last = null
  if (failure.own?.id === run.session && failure.own.why !== MIC_FAILED) failure.own = null
}

/** See `transcription.takeFailure`. */
export function takeFailure(id: number): string | null {
  if (failure.own?.id !== id) return null
  const { why } = failure.own
  failure.own = null
  return why
}

/** See `transcription.releaseErrors`. */
export function releaseErrors(): void {
  failure.ownedFor = null
  // A failure that landed before its caller waited was never said.
  if (failure.own?.id === failure.ownStart) {
    failure.reportedFor = failure.own.origin
    notify.error("Couldn't start transcription", { detail: failure.own.why, id: START_FAILED })
  }
  failure.own = null
}

/** See `transcription.dropErrors`. */
export function dropErrors(): void {
  failure.ownedFor = null
  failure.own = null
}

/** See `transcription.ready`. */
export function untilReady(): Promise<string | null> {
  if (!useTranscriptStore.getState().isTranscribing) return Promise.resolve(PROVIDER_CLOSED)
  const failed = takeFailure(run.session)
  if (failed !== null) return Promise.resolve(failed)
  if (isReady()) return Promise.resolve(null)
  if (useAudioStore.getState().sourceLost) return Promise.resolve(MIC_FAILED)
  return new Promise((answer) => waiting.push({ id: run.session, answer }))
}
