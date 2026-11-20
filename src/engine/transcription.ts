import { invoke } from "@tauri-apps/api/core"
import { useAudioStore } from "@/stores/audio-store"
import { useBibleStore } from "@/stores/bible-store"
import { closeMicTest, useMicTest } from "@/stores/mic-test-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useTranscriptStore } from "@/stores/transcript-store"
import { useUiStore } from "@/stores/ui-store"
import { openSettings } from "@/lib/settings-dialog"
import type { AudioLevel } from "@/types"
import { island } from "./island"
import { NOT_RUNNING } from "./not-running"
import { notify } from "./notify"
import { all, on } from "./tauri"

interface TranscriptPayload {
  /** The session the words were heard in. */
  session: number
  text: string
  is_final: boolean
  confidence: number
}

/**
 * A provider status event with the session it came from. An old run's end can
 * land after a new start, so each handler drops events from other sessions.
 */
interface Status<T> {
  session: number
  data: T
}

const MISSING_DEEPGRAM_KEY_MARKER = "No Deepgram API key"

/**
 * How a start ended. "held": it never went out. "sent": it went out, and the
 * backend took it or a stop or start since made its reply moot. "refused":
 * the backend turned it down, so nothing is listening.
 */
export type StartResult = "held" | "sent" | "refused"

/** The notice for a failed stop, taken down once a stop goes through. */
const STOP_FAILED = "stop-failed"

/**
 * Bumped by every start, stop and stt_ended from the current run. A start
 * reply that lands after the session already ended (or was stopped) must not
 * mark it running again.
 */
let session = 0

/** The session the mic test started, which only shows words. */
let testSession: number | null = null

/** A session that carries on the service after a mic change. */
let resumedSession: number | null = null

/** The session the service started in, which a mic change carries on. */
let origin = 0

/** The session whose start is waiting on the backend. */
let pending: number | null = null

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

/** Words heard in `heardIn` belong in the transcript now. */
function keeps(heardIn: number): boolean {
  return heardIn === session || !tests.has(heardIn)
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
   * The current session carries on the service from before a mic change, so
   * it is the same sermon, not a new one.
   */
  resumed: () => resumedSession === session,

  /**
   * The session the current one started as. A mic change starts a new
   * session for the same service, which keeps this.
   */
  origin: () => origin,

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

  /** The mic the current session opened, or is opening. Null is the system default. */
  device: () => device,

  /**
   * Start listening for the service. While Test mic is listening, its
   * session stops and a full one starts.
   */
  start: (): Promise<StartResult> => begin("service"),

  /** Start listening for Test mic only. See `testOnly`. */
  startTest: (): Promise<StartResult> => begin("test"),

  /** Start listening for the service again on a new mic. See `resumed`. */
  resume: (): Promise<StartResult> => begin("resume"),

  /**
   * Stop listening. Hark stops counting it as listening right away, so the
   * backend's reply has nothing left to change. A later reply cannot undo a
   * session started since. When the stop fails, the backend may still be
   * listening, so `unconfirmed` holds until a stop goes through.
   */
  stop: (): Promise<void> => halt(false),

  /**
   * Stop whatever the backend runs, from this webview or the one before a
   * reload. Hark runs it once at boot. Until it is confirmed, nothing starts
   * and every stop is sent like it.
   */
  stopAll: (): Promise<void> => halt(true),
}

/** Stop listening. See `transcription.stop`. */
async function halt(all: boolean): Promise<void> {
  const transcript = useTranscriptStore.getState()
  // A start still on its way to the backend is refused when it gets there.
  const stopping = session++
  const unscoped = all || unscopedOwed
  // Sent first, so a mic check that starts when listening ends reaches the
  // backend after it.
  const reply = invoke("stop_transcription", unscoped ? {} : { session: stopping }).then(
    () => confirmStop(stopping, unscoped),
    (e: unknown) => {
      const msg = String(e)
      // Nothing was running, so nothing is left listening.
      if (msg === NOT_RUNNING.transcription) return confirmStop(stopping, unscoped)
      if (unscoped) unscopedOwed = true
      failedThrough = Math.max(failedThrough, stopping)
      if (!unconfirmed()) return
      useTranscriptStore.setState({ stopError: msg })
      stopFailed()
    },
  )
  stops.add(reply)
  transcript.setTranscribing(false)
  transcript.setPartial("")
  transcript.setConnectionStatus("disconnected")
  endMicProblem()
  await reply
  stops.delete(reply)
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
  if (unconfirmed()) return
  useTranscriptStore.setState({ stopError: null })
  island.clearNotice(STOP_FAILED)
}

/** Start a session, for the service or for Test mic. See `StartResult`. */
async function begin(kind: "service" | "test" | "resume"): Promise<StartResult> {
  const test = kind === "test"
  // The backend may still be listening after a failed stop. Try stopping again first.
  if (unconfirmed()) {
    if (test) closeMicTest()
    stopFailed()
    return "held"
  }
  if (transcription.listening()) {
    // A second click while one start is in flight would race it.
    if (test || !transcription.testOnly()) return "held"
    await transcription.stop()
    if (transcription.listening()) return "held"
  }
  // The service takes over from Test mic, which closes and takes its words with it.
  if (kind === "service") closeMicTest()
  const transcript = useTranscriptStore.getState()
  const id = ++session
  testSession = test ? id : null
  if (test) tests.add(id)
  resumedSession = kind === "resume" ? id : null
  if (kind !== "resume") origin = id
  pending = id
  transcript.setConnectionStatus("connecting")

  // A stop still out goes first. Otherwise this start could find the old
  // session still running. A stop or a newer start while it waits ends it.
  while (stops.size > 0) await Promise.all(stops)
  if (id !== session || unconfirmed()) {
    if (pending === id) pending = null
    // The stop it waited for failed, so this start does not go out.
    if (id === session) {
      transcript.setConnectionStatus("disconnected")
      if (test) closeMicTest()
    }
    return "held"
  }

  const settings = useSettingsStore.getState()
  device = settings.audioDeviceId
  try {
    await invoke("start_transcription", {
      apiKey: settings.sttProvider === "deepgram" ? (settings.deepgramApiKey ?? "") : "",
      deviceId: settings.audioDeviceId,
      gain: settings.gain,
      provider: settings.sttProvider,
      logTranscripts: settings.saveTranscripts && !test,
      // A test only shows words: no voice commands, detection or reading mode.
      test,
      // Detection events come back tagged with it.
      session: id,
    })
    if (pending === id) pending = null
    if (id === session) {
      transcript.setTranscribing(true)
      if (!test) island.startService()
    }
  } catch (e) {
    if (pending === id) pending = null
    if (id !== session) return "sent"
    const msg = String(e)
    // Nothing is listening, so a test opened while this start was on its way has nothing to show.
    closeMicTest()
    transcript.setConnectionStatus("error")
    if (msg.includes(MISSING_DEEPGRAM_KEY_MARKER)) {
      useUiStore.getState().setKeyPrompt("deepgram")
    } else {
      notify.error("Could not start transcription", { detail: msg })
    }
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

/** Speech, audio and voice-command events from the backend. */
export function startTranscriptionEvents(): () => void {
  const transcript = () => useTranscriptStore.getState()
  return all([
    on<Status<null>>("stt_connected", (e) => {
      if (e.session === session) transcript().setConnectionStatus("connected")
    }),
    on<Status<null>>("stt_disconnected", (e) => {
      if (e.session === session) transcript().setConnectionStatus("disconnected")
    }),
    // The provider ended without a stop from here, so nothing is listening now.
    on<Status<string | null>>("stt_ended", ({ session: ran, data: error }) => {
      if (ran !== session) return
      session++
      closeMicTest()
      const t = transcript()
      t.setTranscribing(false)
      t.setPartial("")
      t.setConnectionStatus(error ? "error" : "disconnected")
      endMicProblem()
      notify.error("Transcription stopped", {
        detail: error ?? "The speech provider closed the connection.",
      })
    }),
    on<Status<string>>("stt_error", ({ session: ran, data: msg }) => {
      if (ran !== session) return
      transcript().setConnectionStatus("error")
      notify.error("Transcription error", { detail: msg })
    }),

    // The Rust fanout watchdog reports when the OS device disappears and comes
    // back. The STT provider stays alive across the gap. A late report from a
    // run a mic change replaced says nothing about the mic in use now.
    on<Status<null>>("audio_source_lost", (e) => {
      if (e.session !== session) return
      useAudioStore.getState().setSourceLost(true)
      island.setProblem({
        title: "Hark can't hear the sermon",
        detail: `Check the mic cable or pick another mic. Nothing heard since ${clock()}. Detection is paused.`,
        action: { label: "Fix mic", run: () => openSettings("audio") },
      })
    }),
    on<Status<null>>("audio_source_recovered", (e) => {
      if (e.session !== session) return
      useAudioStore.getState().setSourceLost(false)
      island.setProblem(null)
      notify.success("Mic is back")
    }),

    on<AudioLevel>("audio_level", (level) => useAudioStore.getState().setLevel(level)),

    // A partial from a session that has ended would never be replaced.
    on<TranscriptPayload>("transcript_partial", (p) => {
      if (p.session === session) transcript().setPartial(p.text)
    }),
    on<TranscriptPayload>("transcript_final", (p) => {
      if (!keeps(p.session)) return
      const segment = {
        id: crypto.randomUUID(),
        text: p.text,
        is_final: true,
        confidence: p.confidence,
        words: [],
        timestamp: Date.now(),
      }
      const test = useMicTest.getState()
      if (p.session === session || !test.open) {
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

    // "read in NIV", "switch to ESV". Tagged like detections, and never from Test mic.
    on<{ session: number; data: { abbreviation: string; translation_id: number } }>(
      "translation_command",
      ({ session: heardIn, data }) => {
        if (heardIn !== session || transcription.testOnly()) return
        useBibleStore.getState().setActiveTranslation(data.translation_id)
      },
    ),
  ])
}
