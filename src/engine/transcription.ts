import { useTranscriptStore } from "@/stores/transcript-store"
import {
  dropErrors,
  failure,
  isReady,
  releaseErrors,
  takeFailure,
  untilReady,
} from "./transcription/failures"
import { isListening, isPractice, isTest, run } from "./transcription/run"
import { begin, onSupersededStart, type StartResult } from "./transcription/start"
import { halt, stopFailed, stops, unconfirmed } from "./transcription/stop"
import { clearPracticeWords } from "./transcription/words"

export { startTranscriptionEvents } from "./transcription/events"
export { MIC_FAILED } from "./transcription/failures"
export { onSession } from "./transcription/run"
export type { StartResult } from "./transcription/start"
export { STOP_WAIT_MS } from "./transcription/stop"
export { TEST_WORDS_MS } from "./transcription/words"

export const transcription = {
  /**
   * The current session. Work that waits on the backend checks it afterwards:
   * if it changed, the transcription that work came from has ended.
   */
  session: () => run.session,

  /**
   * The current session was started by Test mic in Settings. It shows the
   * words and nothing else: no detections, no service clock, no saved
   * transcript and no sermon summary.
   */
  testOnly: isTest,

  /**
   * The session the current one started as. A mic change starts a new
   * session for the same service, which keeps this.
   */
  origin: () => run.origin,

  /**
   * The session the last `start({ ownErrors: true })` made. Its caller reads
   * it once the start replies, when `origin` can already be a newer one.
   */
  ownStart: () => failure.ownStart,

  /**
   * Why the session `id` that `ownStart` named failed, or null if it hasn't.
   * Reading it says it, so it is given once.
   */
  takeFailure,

  /** The current session's start is still waiting on the backend. */
  starting: () => run.pending === run.session,

  /**
   * A stop is still waiting on the backend. Nothing is listening, and a start
   * made now waits for it, so it reads the mic chosen by then.
   */
  stopping: () => stops.size > 0,

  /**
   * Listening, or a start is on its way. The provider can report it is
   * connected before the start returns, so this does not go by that status.
   */
  listening: isListening,

  /**
   * A stop failed, so the backend may still be listening. Nothing starts
   * until a stop is confirmed. See `stopError` in the transcript store.
   */
  unconfirmed,

  /** Put the failed stop's notice up again, with its retry. */
  stopFailed,

  /** Let `takeOver` handle a failed start made on a mic choice that has since changed. */
  onSupersededStart,

  /** The mic the current session opened, or is opening. Null is the system default. */
  device: () => run.device,

  /**
   * Start listening for the service. While Test mic is listening, its
   * session stops and a full one starts.
   */
  start: (o?: { ownErrors?: boolean; practice?: boolean }): Promise<StartResult> =>
    begin("service", o?.ownErrors ?? false, o?.practice ?? false),

  /** Practice is over. A restart for a new mic from here on is for the service. */
  endPractice(): void {
    run.practiceFrom = null
  },

  /** Whether the current session (starting or running) belongs to setup's practice. */
  isPractice,

  /**
   * The caller that started with `ownErrors` can no longer say them, for
   * example because its card was hidden. A failure from here on goes to the
   * island like any other start's, and so does one it hadn't said yet.
   */
  releaseErrors,

  /** Drop ownership and any buffered startup failure for an abandoned setup attempt. */
  dropErrors,

  /** Whether the engine already posted a persistent error notice for `forOrigin`. */
  errorReported: (forOrigin: number): boolean => failure.reportedFor === forOrigin,

  /** The newest speech error or end reason for `forOrigin`, or null if none or recovered. */
  lastError: (forOrigin: number): string | null =>
    failure.last?.origin === forOrigin ? failure.last.why : null,

  /** Whether the running session is connected and receiving mic audio. */
  isReady,

  /** Remove any transcript lines heard during practice, leaving service words untouched. */
  clearPracticeWords,

  /**
   * Why the last `start({ ownErrors: true })` was refused or held, or null.
   * With `ownErrors`, the caller says it, and the island does not.
   */
  refusal: (): string | null => failure.refusal,

  /**
   * Waits until the running session is ready: the provider said it is
   * connected (the backend's stt_connected event) and the mic sent audio.
   * The start command returns before either, so a Deepgram socket or a
   * Whisper model can still fail afterwards, and so can the mic. Resolves to
   * null once ready, or to why it failed or ended first.
   */
  ready: untilReady,

  /** Whether the running session has the speech service connected but no audio yet. */
  waitingForMic: (): boolean =>
    useTranscriptStore.getState().connectionStatus === "connected" && run.micFor !== run.session,

  /** Start listening for Test mic only. See `testOnly`. */
  startTest: (): Promise<StartResult> => begin("test"),

  /** Start listening for the service again on a new mic. It is the same sermon, not a new one. */
  resume: (): Promise<StartResult> => begin("resume"),

  /**
   * Stop listening. Hark stops counting it as listening right away, so the
   * backend's reply has nothing left to change. A later reply cannot undo a
   * session started since. When the stop fails, the backend may still be
   * listening, so `unconfirmed` holds until a stop goes through.
   */
  stop: (): Promise<void> => halt({ byHand: true }),

  /** Stop so listening can start again at once, as for a new mic. Not the operator's stop. */
  stopToRestart: (): Promise<void> => halt({}),

  /**
   * Listening for the service last ended with the operator's stop, not a
   * drop, a restart for a new mic or the end of Test mic.
   */
  stoppedByHand: () => run.byHand,

  /**
   * Stop whatever the backend runs, from this webview or the one before a
   * reload. Hark runs it once at boot. Until it is confirmed, nothing starts
   * and every stop is sent like it.
   */
  stopAll: (): Promise<void> => halt({ all: true }),
}
