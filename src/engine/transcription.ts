import { invoke } from "@tauri-apps/api/core"
import { useAudioStore } from "@/stores/audio-store"
import { useBibleStore, type ActiveTranslation } from "@/stores/bible-store"
import { closeMicTest, useMicTest } from "@/stores/mic-test-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import { openSettings } from "@/lib/settings-dialog"
import type { AudioLevel } from "@/types"
import { island } from "./island"
import { notify } from "./notify"
import { all, on } from "./tauri"

interface TranscriptPayload {
  text: string
  is_final: boolean
  confidence: number
}

/**
 * An event with the session it came from, as Rust sends every event of a
 * session. An event can still reach the webview after its session stopped,
 * even after the next one started, so each handler checks the id first.
 */
interface Tagged<T> {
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
    if (tagged.session === session) handler(tagged.data)
  })
}

/** Why a session ended on its own, and the Bible in force when it did. */
type Ended = ActiveTranslation & { error: string | null }

const MISSING_DEEPGRAM_KEY_MARKER = "No Deepgram API key"

/**
 * How a start ended. "held": it never went out. "sent": it went out, and the
 * backend took it or a stop or start since made its reply moot. "refused":
 * the backend turned it down, so nothing is listening.
 */
export type StartResult = "held" | "sent" | "refused"

/** How long a stop may go unanswered before it counts as failed. */
export const STOP_WAIT_MS = 5000

/** The notice for a failed stop, taken down once a stop goes through. */
const STOP_FAILED = "stop-failed"

/**
 * Bumped by every start, stop and stt_ended from the current run. A start
 * reply that lands after the session already ended (or was stopped) must not
 * mark it running again.
 */
let session = 0

/**
 * Asked when a start fails: was it on a mic choice that has changed since? If
 * so it takes the failure over, starts again on the mic chosen now, and the
 * start reports "held" with no notice. The mic watch sets it.
 */
let supersededStart: ((test: boolean) => boolean) | null = null

/** The session the mic test started, which only shows words. */
let testSession: number | null = null

/** The session the service started in, which a mic change carries on. */
let origin = 0

/** The session the last start with `ownErrors` made. */
let ownStart = 0

/**
 * Why a session started with `ownErrors` failed while nothing waited on it,
 * kept for its caller, which may not be waiting yet when the failure lands.
 * `ready` or `takeFailure` gives it once, and `releaseErrors` says it if
 * neither did.
 */
let ownFailure: { id: number; origin: number; why: string } | null = null

/** The origin whose failure the engine already reported as a persistent notice. */
let reportedFailureFor: number | null = null

/** The newest speech error or end reason for an origin, kept until it recovers or restarts. */
let lastOriginError: { origin: number; why: string } | null = null

/** The origin of the last practice start, whose voice commands change nothing. */
let practiceFrom: number | null = null

/**
 * The operator stopped listening for the service. A drop, a restart for a new
 * mic, the boot-time stop and the end of Test mic are not their stop.
 */
let byHand = false

/** The session whose start is waiting on the backend. */
let pending: number | null = null

/** The start of `id` is over, whatever its result. */
function settle(id: number): void {
  if (pending !== id) return
  pending = null
  useTranscriptStore.getState().setStarting(false)
}

/**
 * The session whose provider said it is ready: stt_connected, stt_late (Deepgram's
 * live socket is blocked and REST carries the words), or for Whisper its words.
 * A Deepgram word alone never counts, so a start that ends before one of those
 * says "Could not start", and one that ends after says "stopped". Whisper replies
 * to the start before its model loads, so the reply alone does not mean listening
 * began.
 */
let readySession = -1

/**
 * The last few sessions that stopped, by hand or on its own. Speech one lost can still be
 * reported well after the stop (Whisper reports once it has decoded its backlog, which on a
 * slow laptop can take longer than any fixed wait), and it is still true when it arrives.
 * A mic test is never listed, and a session older than these is not shown.
 */
const ended: number[] = []
const KEEP_ENDED = 4

function markEnded(id: number): void {
  if (tests.has(id) || practices.has(id)) return
  ended.push(id)
  if (ended.length > KEEP_ENDED) ended.shift()
}

/** The one notice for a speech provider's trouble, so a recovery can take it down. */
const STT_ERROR = "stt-error"

/**
 * The session whose mic levels the meter shows. The capture can send a level
 * after a stop, and the meter would stay lit as if the mic were open, so a
 * level only counts while its session is still the metered one.
 */
let metered: number | null = null

/** Stop showing levels and drop the meter to zero. */
function quietMeter(): void {
  metered = null
  useAudioStore.getState().setLevel({ rms: 0, peak: 0 })
}

/**
 * The provider is ready, so listening began. The service clock starts here,
 * not on the start's reply, and never for Test mic. Not `transcription.ready`,
 * which also waits for the mic's audio.
 */
function providerReady(): void {
  readySession = session
  if (!transcription.testOnly() && !transcription.isPractice()) island.startService()
}

/** The session the mic has sent audio for, so it is known to work. */
let micFor = 0

/**
 * The session whose caller says its startup errors itself, as setup does,
 * until the session is ready. Its errors aren't also posted to the island,
 * so each is announced once.
 */
let ownedFor: number | null = null

/** Why the last start by a caller that owns its errors did not go through. */
let refusal: string | null = null

/** Callers of `ready`, each told once the session is ready or fails first. */
let waiting: Array<{ id: number; answer: (error: string | null) => void }> = []

/**
 * Tell the current session's waiters it connected (null) or why it ended.
 * A failure from the backend that nobody waited for is kept for `ownStart`'s
 * caller. A stop from here is not a failure.
 */
function answerWaiting(error: string | null, fromBackend = false): void {
  const mine = waiting.filter((w) => w.id === session)
  if (error !== null && fromBackend && owned() && mine.length === 0) {
    ownFailure = { id: session, origin, why: error }
  }
  waiting = waiting.filter((w) => w.id !== session)
  for (const w of mine) w.answer(error)
}

const PROVIDER_CLOSED = "The speech provider closed the connection."
export const MIC_FAILED =
  "Hark can't open the microphone. Check that it's plugged in, or choose another."
const STOPPED = "Listening was stopped."
const STOP_UNCONFIRMED = "Hark couldn't stop listening before. Try stopping again, then try again."
const STARTING = "Hark is already starting. Try again in a moment."

/**
 * The session is listening: the speech service connected, the mic sent audio,
 * and the mic hasn't been lost since.
 */
function isReady(): boolean {
  const t = useTranscriptStore.getState()
  return (
    t.isTranscribing &&
    t.connectionStatus === "connected" &&
    micFor === session &&
    !useAudioStore.getState().sourceLost
  )
}

/**
 * Tell the waiters once the session is ready. A session for the service,
 * started from setup or anywhere else, also marks setup done, so setup stops
 * asking once Hark has really listened. Test mic never does either, and
 * practice leaves it to Try it, which the operator may have left by now.
 */
function answerIfReady(): void {
  if (testSession === session || !isReady()) return
  const settings = useSettingsStore.getState()
  if (!settings.setupDone && practiceFrom !== origin) settings.setSetupDone(true)
  if (ownedFor === session) ownedFor = null
  if (ownFailure?.id === session) ownFailure = null
  answerWaiting(null)
}

/** The current session's caller says its startup errors itself. */
const owned = () => ownedFor === session

/** The provider the current session was started with. */
let runningProvider: string | null = null

/**
 * Rust replies to a start or a stop with its active translation, and sends it
 * with stt_ended and voice commands. A voice command's event that arrives
 * after its session ended is dropped, so the picker takes the translation from
 * the reply instead. Each one carries a revision, and only one newer than the
 * last applied counts, so a late reply never undoes a newer pick.
 */
function followTranslation(active: ActiveTranslation | null | undefined): void {
  if (typeof active?.revision === "number") useBibleStore.getState().followTranslation(active)
}

/** The mic the current session asked the backend to open. */
let device: string | null = null

/**
 * Stops the backend has not answered yet. A start waits for them, so it
 * reaches the backend after the session it replaces has stopped.
 */
const stops = new Set<Promise<void>>()

/**
 * The newest session a stop was confirmed for, and the newest a stop failed
 * for. A failed stop can leave the backend listening. A later confirmed stop
 * covers every session before it.
 */
let stoppedThrough = -1
let failedThrough = -1

/**
 * The stop of whatever ran before this webview failed. The backend numbers
 * sessions from the old webview, so only a stop with no session can be sure
 * to reach one, and every stop sends none until one is confirmed.
 */
let unscopedOwed = false

/** A stop failed and no later stop has been confirmed. */
const unconfirmed = () => unscopedOwed || failedThrough > stoppedThrough

/**
 * Every session Test mic started. Words heard in one can still arrive after
 * it ends, even after the service has started again. They belong to the
 * test, so only the test itself shows them and the service never keeps them.
 */
const tests = new Set<number>()

/**
 * Every session setup's Try it started as practice. Its words show while it
 * runs, and any late finals or missed-speech warnings after it retires are
 * dropped so practice never leaks into the service or sermon summary.
 */
const practices = new Set<number>()

/** Transcript segment ids heard during practice, removed when practice hands over. */
const practiceSegments = new Set<string>()

/** Whether active practice words should be shown in the transcript (only while Try it is open). */
let showPracticeWords = false

/** How long a test's late words are still dropped after its stop is confirmed. */
export const TEST_WORDS_MS = 30_000

/**
 * A confirmed stop covers every session up to `through`. Their words can
 * still be on the way, so the test marks go only after a wait.
 */
function forgetTests(through: number): void {
  const done = [...tests].filter((id) => id <= through)
  if (done.length === 0) return
  setTimeout(() => done.forEach((id) => tests.delete(id)), TEST_WORDS_MS)
}

/**
 * Words heard in `heardIn` belong in the transcript now. A final from a session that
 * has ended still lands here, since it was said before the stop. The backend runs no
 * detection on it, so it can only add a line to the transcript, never reach the room.
 */
function keeps(heardIn: number): boolean {
  if (tests.has(heardIn)) return heardIn === session
  if (practices.has(heardIn)) return heardIn === session && showPracticeWords
  return true
}

export const transcription = {
  /**
   * The current session. Work that waits on the backend checks it afterwards:
   * if it changed, the transcription that work came from has ended.
   */
  session: () => session,

  /**
   * The current session was started by Test mic in Settings. It shows the
   * words and nothing else: no detections, no service clock, no saved
   * transcript and no sermon summary.
   */
  testOnly: () => testSession === session,

  /**
   * The session the current one started as. A mic change starts a new
   * session for the same service, which keeps this.
   */
  origin: () => origin,

  /**
   * The session the last `start({ ownErrors: true })` made. Its caller reads
   * it once the start replies, when `origin` can already be a newer one.
   */
  ownStart: () => ownStart,

  /**
   * Why the session `id` that `ownStart` named failed, or null if it hasn't.
   * Reading it says it, so it is given once.
   */
  takeFailure(id: number): string | null {
    if (ownFailure?.id !== id) return null
    const { why } = ownFailure
    ownFailure = null
    return why
  },

  /** The current session's start is still waiting on the backend. */
  starting: () => pending === session,

  /**
   * A stop is still waiting on the backend. Nothing is listening, and a start
   * made now waits for it, so it reads the mic chosen by then.
   */
  stopping: () => stops.size > 0,

  /**
   * Listening, or a start is on its way. The provider can report it is
   * connected before the start returns, so this does not go by that status.
   */
  listening: () => useTranscriptStore.getState().isTranscribing || pending === session,

  /**
   * A stop failed, so the backend may still be listening. Nothing starts
   * until a stop is confirmed. See `stopError` in the transcript store.
   */
  unconfirmed,

  /** Put the failed stop's notice up again, with its retry. */
  stopFailed,

  /** Let `takeOver` handle a failed start made on a mic choice that has since changed. */
  onSupersededStart(takeOver: (test: boolean) => boolean): () => void {
    supersededStart = takeOver
    return () => {
      if (supersededStart === takeOver) supersededStart = null
    }
  },

  /** The mic the current session opened, or is opening. Null is the system default. */
  device: () => device,

  /**
   * Start listening for the service. While Test mic is listening, its
   * session stops and a full one starts.
   */
  start: (o?: { ownErrors?: boolean; practice?: boolean }): Promise<StartResult> =>
    begin("service", o?.ownErrors ?? false, o?.practice ?? false),

  /** Practice is over. A restart for a new mic from here on is for the service. */
  endPractice(): void {
    practiceFrom = null
  },

  /** Whether the current session (starting or running) belongs to setup's practice. */
  isPractice: (): boolean => practiceFrom !== null && practiceFrom === origin,

  /**
   * The caller that started with `ownErrors` can no longer say them, for
   * example because its card was hidden. A failure from here on goes to the
   * island like any other start's, and so does one it hadn't said yet.
   */
  releaseErrors(): void {
    ownedFor = null
    // A failure that landed before its caller waited was never said.
    if (ownFailure?.id === ownStart) {
      reportedFailureFor = ownFailure.origin
      notify.error("Could not start transcription", { detail: ownFailure.why })
    }
    ownFailure = null
  },

  /** Drop ownership and any buffered startup failure for an abandoned setup attempt. */
  dropErrors(): void {
    ownedFor = null
    ownFailure = null
  },

  /** Whether the engine already posted a persistent error notice for `forOrigin`. */
  errorReported: (forOrigin: number): boolean => reportedFailureFor === forOrigin,

  /** The newest speech error or end reason for `forOrigin`, or null if none or recovered. */
  lastError: (forOrigin: number): string | null =>
    lastOriginError?.origin === forOrigin ? lastOriginError.why : null,

  /** Whether the running session is connected and receiving mic audio. */
  isReady: (): boolean => isReady(),

  /** Remove any transcript lines heard during practice, leaving service words untouched. */
  clearPracticeWords(): void {
    showPracticeWords = false
    if (practices.has(session)) useTranscriptStore.getState().setPartial("")
    if (practiceSegments.size === 0) return
    useTranscriptStore.setState((s) => ({
      segments: s.segments.filter((seg) => !practiceSegments.has(seg.id)),
    }))
    practiceSegments.clear()
  },

  /**
   * Why the last `start({ ownErrors: true })` was refused or held, or null.
   * With `ownErrors`, the caller says it, and the island does not.
   */
  refusal: (): string | null => refusal,

  /**
   * Waits until the running session is ready: the provider said it is
   * connected (the backend's stt_connected event) and the mic sent audio.
   * The start command returns before either, so a Deepgram socket or a
   * Whisper model can still fail afterwards, and so can the mic. Resolves to
   * null once ready, or to why it failed or ended first.
   */
  ready(): Promise<string | null> {
    if (!useTranscriptStore.getState().isTranscribing) return Promise.resolve(PROVIDER_CLOSED)
    const failed = transcription.takeFailure(session)
    if (failed !== null) return Promise.resolve(failed)
    if (isReady()) return Promise.resolve(null)
    if (useAudioStore.getState().sourceLost) return Promise.resolve(MIC_FAILED)
    return new Promise((answer) => waiting.push({ id: session, answer }))
  },

  /** Whether the running session has the speech service connected but no audio yet. */
  waitingForMic: (): boolean =>
    useTranscriptStore.getState().connectionStatus === "connected" && micFor !== session,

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
  stoppedByHand: () => byHand,

  /**
   * Stop whatever the backend runs, from this webview or the one before a
   * reload. Hark runs it once at boot. Until it is confirmed, nothing starts
   * and every stop is sent like it.
   */
  stopAll: (): Promise<void> => halt({ all: true }),
}

/**
 * Stop listening. See `transcription.stop`. `all` stops whatever the backend
 * runs. `byHand` says the operator pressed stop for the service.
 */
async function halt({ all = false, byHand: hand = false }: { all?: boolean; byHand?: boolean }) {
  const transcript = useTranscriptStore.getState()
  // Test mic is not the service, so its end says nothing about the service.
  // A stop sent while an earlier one is unconfirmed is a retry. It ends
  // nothing new, so it leaves the flag as the first stop set it.
  if (!transcription.testOnly() && !transcription.isPractice() && !unconfirmed()) byHand = hand
  // A start still on its way to the backend is refused when it gets there.
  // Whoever waits on this session being ready hears it was stopped.
  answerWaiting(STOPPED)
  ownedFor = null
  if (ownFailure?.id === session) ownFailure = null
  const running = transcription.listening()
  const stopping = session++
  // A stray stop with nothing running must not push a real stopped session out of the kept
  // few. Test mic opening and closing after a stop must not hide that stop's Missed notice.
  if (running) markEnded(stopping)
  if (testSession !== stopping && !practices.has(stopping)) island.stopService()
  const unscoped = all || unscopedOwed
  // Sent first, so a mic check that starts when listening ends reaches the
  // backend after it.
  // Rust replies Ok with the active translation even when nothing ran, so an
  // error means the stop did not go through.
  const sent = invoke<ActiveTranslation>(
    "stop_transcription",
    unscoped ? {} : { session: stopping },
  ).then(
    (active) => {
      // A session that ended on its own replies too: its stt_ended is dropped
      // from here on, so this is what brings a voice command's translation.
      followTranslation(active)
      confirmStop(stopping, unscoped)
    },
    (e: unknown) => stopNotConfirmed(stopping, unscoped, String(e)),
  )
  // A stop the backend never answers must not hold every later start. After
  // the limit it counts as failed. A late reply still settles it above.
  let timer: ReturnType<typeof setTimeout> | undefined
  const silent = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      stopNotConfirmed(stopping, unscoped, "The backend did not answer in time.")
      resolve()
    }, STOP_WAIT_MS)
  })
  const reply = Promise.race([sent, silent]).finally(() => clearTimeout(timer))
  stops.add(reply)
  quietMeter()
  transcript.setTranscribing(false)
  transcript.setStarting(false)
  transcript.setPartial("")
  transcript.setConnectionStatus("disconnected")
  endMicProblem()
  await reply
  stops.delete(reply)
}

/** A stop failed or went unanswered. The backend may still be listening. */
function stopNotConfirmed(stopping: number, unscoped: boolean, msg: string): void {
  if (unscoped) unscopedOwed = true
  failedThrough = Math.max(failedThrough, stopping)
  if (!unconfirmed()) return
  useTranscriptStore.setState({ stopError: msg })
  stopFailed()
}

/** Say a stop failed, while it is still unconfirmed. */
function stopFailed(): void {
  const detail = useTranscriptStore.getState().stopError
  if (detail === null) return
  notify.error("Hark couldn't stop listening", { detail, id: STOP_FAILED })
}

/**
 * The backend stopped every session up to `stopped`. A stop with no session
 * stopped whatever ran, from any webview.
 */
function confirmStop(stopped: number, unscoped: boolean): void {
  if (unscoped) unscopedOwed = false
  stoppedThrough = Math.max(stoppedThrough, stopped)
  forgetTests(stopped)
  if (unconfirmed()) return
  useTranscriptStore.setState({ stopError: null })
  island.clearNotice(STOP_FAILED)
}

/** Start a session, for the service or for Test mic. See `StartResult`. */
async function begin(
  kind: "service" | "test" | "resume",
  ownErrors = false,
  practice = false,
): Promise<StartResult> {
  const test = kind === "test"
  refusal = null
  // The backend may still be listening after a failed stop. Try stopping again first.
  if (unconfirmed()) {
    if (test) closeMicTest()
    stopFailed()
    if (ownErrors) refusal = STOP_UNCONFIRMED
    return "held"
  }
  if (transcription.listening()) {
    // A second click while one start is in flight would race it.
    if (test || !transcription.testOnly()) {
      if (ownErrors) refusal = STARTING
      return "held"
    }
    await transcription.stop()
    if (transcription.listening()) {
      if (ownErrors) refusal = STARTING
      return "held"
    }
  }
  // The service takes over from Test mic, which closes and takes its words with it.
  if (kind === "service") closeMicTest()
  const transcript = useTranscriptStore.getState()
  const id = ++session
  if (!test) byHand = false
  testSession = test ? id : null
  ownedFor = ownErrors ? id : null
  if (ownErrors) {
    ownStart = id
    ownFailure = null
  }
  if (test) tests.add(id)
  if (kind !== "resume") {
    origin = id
    practiceFrom = practice ? id : null
    reportedFailureFor = null
    lastOriginError = null
  }
  if (practiceFrom === origin) {
    practices.add(id)
    showPracticeWords = true
  }
  pending = id
  metered = id
  transcript.setStarting(true)
  transcript.setConnectionStatus("connecting")

  // A stop still out goes first. Otherwise this start could find the old
  // session still running. A stop or a newer start while it waits ends it.
  while (stops.size > 0) await Promise.all(stops)
  if (id !== session || unconfirmed()) {
    settle(id)
    // The stop it waited for failed, so this start does not go out.
    if (id === session) {
      transcript.setConnectionStatus("disconnected")
      if (test) closeMicTest()
    }
    // A second service start is held while this one waits, so only a stop
    // can have ended it.
    if (ownErrors) refusal = id === session ? STOP_UNCONFIRMED : STOPPED
    return "held"
  }

  const settings = useSettingsStore.getState()
  device = settings.audioDeviceId
  runningProvider = settings.sttProvider
  try {
    const active = await invoke<ActiveTranslation>("start_transcription", {
      apiKey: settings.sttProvider === "deepgram" ? (settings.deepgramApiKey ?? "") : "",
      deviceId: settings.audioDeviceId,
      gain: settings.gain,
      provider: settings.sttProvider,
      // Practice is the operator trying Hark out, not a sermon, so it isn't saved.
      logTranscripts: settings.saveTranscripts && !test && practiceFrom !== origin,
      // A test only shows words: no voice commands, detection or reading mode.
      test,
      // Practice detects verses but never switches the Bible by voice. A
      // new mic carries it on.
      practice: practiceFrom === origin,
      // Every event from this session comes back tagged with it.
      session: id,
    })
    if (id === session) {
      followTranslation(active)
      // The service clock waits for the provider (see `ready`). Listening is
      // marked before the start settles, so the mic watch still sees a start
      // that was on its way when the mic changed.
      transcript.setTranscribing(true)
      answerIfReady()
    }
    settle(id)
  } catch (e) {
    settle(id)
    if (id !== session) return "sent"
    quietMeter()
    const msg = String(e)
    // The mic it opened is not the one chosen now, which gets its own try.
    // A missing key fails the same on any mic. A caller that owns its errors
    // says this one itself.
    if (!ownErrors && !msg.includes(MISSING_DEEPGRAM_KEY_MARKER) && supersededStart?.(test)) {
      transcript.setConnectionStatus("disconnected")
      ownedFor = null
      return "held"
    }
    // Nothing is listening, so a test opened while this start was on its way has nothing to show.
    closeMicTest()
    transcript.setConnectionStatus("error")
    if (msg.includes(MISSING_DEEPGRAM_KEY_MARKER)) {
      useUiStore.getState().setKeyPrompt("deepgram")
    } else if (ownedFor !== id) {
      notify.error("Could not start transcription", { detail: msg })
    }
    ownedFor = null
    refusal = msg
    return "refused"
  }
  return "sent"
}

/** Nothing is listening any more, so a lost mic is no longer a problem. */
function endMicProblem(): void {
  useAudioStore.getState().setSourceLost(false)
  island.setProblem(null)
}

/** The time of day as the operator reads it, like 10:44. */
function clock(): string {
  return new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
}

/**
 * Whisper reports a failed chunk and carries on without sending stt_connected
 * again, so its next words prove it is working. Deepgram's words do not: REST
 * carries them while the socket is down, so the start is only a working one once
 * stt_connected or stt_late says so.
 */
function heardWords(): void {
  if (runningProvider !== "whisper") return
  providerReady()
  const t = useTranscriptStore.getState()
  if (
    t.isTranscribing &&
    (t.connectionStatus === "error" || t.connectionStatus === "disconnected")
  ) {
    t.setConnectionStatus("connected")
    notify.clear(STT_ERROR)
    if (reportedFailureFor === origin) reportedFailureFor = null
    if (lastOriginError?.origin === origin) lastOriginError = null
    if (ownFailure?.id === session && ownFailure.why !== MIC_FAILED) ownFailure = null
  }
}

/** Speech, audio and voice-command events from the backend. */
export function startTranscriptionEvents(): () => void {
  const transcript = () => useTranscriptStore.getState()
  return all([
    onSession("stt_connected", () => {
      providerReady()
      transcript().setConnectionStatus("connected")
      notify.clear(STT_ERROR)
      if (reportedFailureFor === origin) reportedFailureFor = null
      if (lastOriginError?.origin === origin) lastOriginError = null
      if (ownFailure?.id === session && ownFailure.why !== MIC_FAILED) ownFailure = null
      answerIfReady()
    }),
    // The live socket never opened but REST carries the words, a few seconds late.
    // That is a working start, so it counts as ready, and the operator is told why
    // the words are slow.
    onSession<string>("stt_late", (message) => {
      providerReady()
      transcript().setConnectionStatus("connected")
      // The status says words come late until the live socket connects.
      transcript().setLate(true)
      notify.clear(STT_ERROR)
      if (reportedFailureFor === origin) reportedFailureFor = null
      if (lastOriginError?.origin === origin) lastOriginError = null
      if (ownFailure?.id === session && ownFailure.why !== MIC_FAILED) ownFailure = null
      // First launch shows no late state of its own, so its start hears this too. A mic
      // test only shows words and leaves the service's notices alone.
      if (!transcription.testOnly()) notify.warn("Words are arriving late", { detail: message })
      answerIfReady()
    }),
    onSession("stt_disconnected", () => transcript().setConnectionStatus("disconnected")),
    // The provider ended without a stop from here, so nothing is listening now.
    // Before it was ready, listening never began, so the start failed.
    onSession<Ended>("stt_ended", (ended) => {
      const error = ended.error
      const began = readySession === session
      markEnded(session)
      const said = owned()
      lastOriginError = { origin, why: error ?? PROVIDER_CLOSED }
      answerWaiting(error ?? PROVIDER_CLOSED, true)
      ownedFor = null
      if (!transcription.testOnly() && !transcription.isPractice()) island.stopService()
      session++
      quietMeter()
      followTranslation(ended)
      closeMicTest()
      const t = transcript()
      t.setTranscribing(false)
      t.setStarting(false)
      t.setPartial("")
      t.setConnectionStatus(error ? "error" : "disconnected")
      endMicProblem()
      // Setup owns the errors of its own start and says this one itself.
      if (said) return
      reportedFailureFor = origin
      if (began) {
        notify.error("Transcription stopped", {
          detail: error ?? PROVIDER_CLOSED,
        })
      } else {
        notify.error("Could not start transcription", {
          detail: error ?? "The speech provider stopped before it was ready.",
        })
      }
    }),
    // Speech the provider could not transcribe. It says nothing about the
    // connection, so the status stays as it is. It comes after a stop too, so it
    // counts for the current session and the last few that stopped, however late. A mic
    // test or practice session never posts this to the service's island. A repeat of
    // the same message from the same session replaces the one up, so an overflow told
    // each minute doesn't stack.
    on<Tagged<string>>("stt_missed", ({ session: heardIn, data }) => {
      if (heardIn !== session && !ended.includes(heardIn)) return
      if (tests.has(heardIn) || practices.has(heardIn)) return
      notify.warn("Some speech wasn't transcribed", {
        detail: data,
        id: `stt-missed-${heardIn}-${data}`,
      })
    }),
    onSession<string>("stt_error", (msg) => {
      transcript().setConnectionStatus("error")
      lastOriginError = { origin, why: msg }
      // An error before the session is ready means it won't be.
      answerWaiting(msg, true)
      if (!owned()) {
        reportedFailureFor = origin
        notify.error("Transcription error", { detail: msg, id: STT_ERROR })
      }
    }),

    // The Rust fanout watchdog reports when the OS device disappears and comes
    // back. The STT provider stays alive across the gap. A late report from a
    // run a mic change replaced says nothing about the mic in use now.
    onSession("audio_source_lost", () => {
      useAudioStore.getState().setSourceLost(true)
      if (!isReady()) answerWaiting(MIC_FAILED, true)
      if (owned()) return
      island.setProblem({
        label: "Mic disconnected",
        title: "Hark can't hear the sermon",
        detail: `Check the mic cable or pick another mic. Nothing heard since ${clock()}. Detection is paused.`,
        action: { label: "Fix mic", run: () => openSettings("audio") },
      })
    }),
    onSession("audio_source_recovered", () => {
      useAudioStore.getState().setSourceLost(false)
      if (ownFailure?.id === session && ownFailure.why === MIC_FAILED) ownFailure = null
      island.fixProblem("Mic is back")
      answerIfReady()
    }),

    // Levels come from two places. Transcription tags them with its session:
    // one from the last capture can land after a stop or a quick restart, and
    // the meter would light before this mic sends any. The settings mic check
    // runs only while nothing listens and tags them with a null session, so it
    // never lights the meter over a live session.
    on<Tagged<AudioLevel> | { session: null; data: AudioLevel }>("audio_level", (tagged) => {
      if (tagged.session === null ? !transcription.listening() : tagged.session === metered) {
        useAudioStore.getState().setLevel(tagged.data)
      }
      // Only a level this session's own capture measured says its mic works.
      // The mic check's levels carry no session. The zero sent with a lost
      // source follows audio_source_lost, so the lost flag is already set.
      if (tagged.session !== session || useAudioStore.getState().sourceLost) return
      if (micFor === session) return
      micFor = session
      answerIfReady()
    }),

    // A partial from a session that has ended would never be replaced.
    on<Tagged<TranscriptPayload>>("transcript_partial", ({ session: heardIn, data }) => {
      if (heardIn !== session) return
      heardWords()
      if (practices.has(heardIn) && !showPracticeWords) return
      transcript().setPartial(data.text)
    }),
    on<Tagged<TranscriptPayload>>("transcript_final", ({ session: heardIn, data }) => {
      if (!keeps(heardIn)) return
      if (heardIn === session) heardWords()
      const segment = {
        id: crypto.randomUUID(),
        text: data.text,
        is_final: true,
        confidence: data.confidence,
        words: [],
        timestamp: Date.now(),
      }
      if (practices.has(heardIn)) practiceSegments.add(segment.id)
      const test = useMicTest.getState()
      if (heardIn === session || !test.open) {
        transcript().addSegment(segment)
        return
      }
      // Heard by the service before Test mic opened. It goes in the
      // transcript ahead of the test's words, so the test card does not show
      // it and closing the test does not take it out.
      useTranscriptStore.setState((s) => ({
        segments: [...s.segments.slice(0, test.from), segment, ...s.segments.slice(test.from)],
      }))
      useMicTest.setState({ from: test.from + 1 })
    }),

    // "read in NIV", "switch to ESV". A command from a session already
    // stopped, by a mic change say, is dropped here. The stop's reply carries
    // the translation it switched to, and so does stt_ended (see
    // followTranslation). Test mic never sends one, and one is ignored if it did.
    onSession<ActiveTranslation & { abbreviation: string }>("translation_command", (switched) => {
      if (!transcription.testOnly() && !transcription.isPractice()) followTranslation(switched)
    }),
  ])
}
