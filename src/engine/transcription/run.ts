import { useBibleStore, type ActiveTranslation } from "@/stores/bible-store"
import { useAudioStore } from "@/stores/audio-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { island } from "../island"
import { notify } from "../notify"
import { on } from "../tauri"

/** The listening session Hark is in, or was in last. */
export const run = {
  /**
   * Bumped by every start, stop and stt_ended from the current run. A start
   * reply that lands after the session already ended (or was stopped) must not
   * mark it running again.
   */
  session: 0,

  /** The session the mic test started, which only shows words. */
  testSession: null as number | null,

  /** The session the service started in, which a mic change carries on. */
  origin: 0,

  /** The origin of the last practice start, whose voice commands change nothing. */
  practiceFrom: null as number | null,

  /**
   * The operator stopped listening for the service. A drop, a restart for a new
   * mic, the boot-time stop and the end of Test mic are not their stop.
   */
  byHand: false,

  /** The session whose start is waiting on the backend. */
  pending: null as number | null,

  /**
   * The session whose provider said it is ready: stt_connected, stt_late (Deepgram's
   * live socket is blocked and REST carries the words), or for Whisper its words.
   * A Deepgram word alone never counts, so a start that ends before one of those
   * says "Couldn't start", and one that ends after says "stopped". Whisper replies
   * to the start before its model loads, so the reply alone does not mean listening
   * began.
   */
  readyFor: -1,

  /**
   * The session whose mic levels the meter shows. The capture can send a level
   * after a stop, and the meter would stay lit as if the mic were open, so a
   * level only counts while its session is still the metered one.
   */
  metered: null as number | null,

  /** The session the mic has sent audio for, so it is known to work. */
  micFor: 0,

  /** The provider the current session was started with. */
  provider: null as string | null,

  /** The mic the current session asked the backend to open. */
  device: null as string | null,
}

/** See `transcription.testOnly`. */
export const isTest = () => run.testSession === run.session

/** See `transcription.isPractice`. */
export const isPractice = () => run.practiceFrom !== null && run.practiceFrom === run.origin

/** See `transcription.listening`. */
export const isListening = () =>
  useTranscriptStore.getState().isTranscribing || run.pending === run.session

/**
 * An event with the session it came from, as Rust sends every event of a
 * session. An event can still reach the webview after its session stopped,
 * even after the next one started, so each handler checks the id first.
 */
export interface Tagged<T> {
  session: number
  data: T
}

/**
 * Subscribe to a backend event tagged with the session it came from, and drop
 * it unless that is the current session. Events from a session that already
 * stopped or ended never touch a store.
 */
export function onSession<T>(event: string, handler: (data: T) => void): () => void {
  return on<Tagged<T>>(event, (tagged) => {
    if (tagged.session === run.session) handler(tagged.data)
  })
}

/** The start of `id` is over, whatever its result. */
export function settle(id: number): void {
  if (run.pending !== id) return
  run.pending = null
  useTranscriptStore.getState().setStarting(false)
}

/** Stop showing levels and drop the meter to zero. */
export function quietMeter(): void {
  run.metered = null
  useAudioStore.getState().setLevel({ rms: 0, peak: 0 })
}

/** Nothing is listening any more, so a lost mic is no longer a problem. */
export function endMicProblem(): void {
  useAudioStore.getState().setSourceLost(false)
  island.setProblem(null)
}

/** The notice for a start that failed, taken down once a later one is listening. */
export const START_FAILED = "start-failed"

/**
 * The provider is ready, so listening began. The service clock starts here,
 * not on the start's reply, and never for Test mic. Not `transcription.ready`,
 * which also waits for the mic's audio.
 */
export function providerReady(): void {
  run.readyFor = run.session
  if (isTest() || isPractice()) return
  island.startService()
  notify.clear(START_FAILED)
}

/**
 * Rust replies to a start or a stop with its active translation, and sends it
 * with stt_ended and voice commands. A voice command's event that arrives
 * after its session ended is dropped, so the picker takes the translation from
 * the reply instead. Each one carries a revision, and only one newer than the
 * last applied counts, so a late reply never undoes a newer pick.
 */
export function followTranslation(active: ActiveTranslation | null | undefined): void {
  if (typeof active?.revision === "number") useBibleStore.getState().followTranslation(active)
}
