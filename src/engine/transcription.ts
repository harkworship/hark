import { invoke } from "@tauri-apps/api/core"
import { useAudioStore } from "@/stores/audio-store"
import { useBibleStore } from "@/stores/bible-store"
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

const MISSING_DEEPGRAM_KEY_MARKER = "No Deepgram API key"
const NOT_RUNNING_ERROR = "Transcription is not running"

/**
 * Bumped by every start, stop and stt_ended. A start reply that lands after
 * the session already ended (or was stopped) must not mark it running again.
 */
let session = 0

/** The session the mic test started, which only shows words. */
let testSession: number | null = null

/** The session the mic has sent audio for, so it is known to work. */
let micFor = 0

/**
 * The session whose caller says its startup errors itself, as setup does,
 * until the session is ready. Its errors aren't also posted to the island,
 * so each is announced once.
 */
let ownedFor: number | null = null

/** Callers of `ready`, each told once the session is ready or fails first. */
let waiting: Array<{ id: number; answer: (error: string | null) => void }> = []

/** Tell the current session's waiters it connected (null) or why it ended. */
function answerWaiting(error: string | null): void {
  const mine = waiting.filter((w) => w.id === session)
  waiting = waiting.filter((w) => w.id !== session)
  for (const w of mine) w.answer(error)
}

const PROVIDER_CLOSED = "The speech provider closed the connection."
const MIC_FAILED = "Hark can't open the microphone. Check that it's plugged in, or choose another."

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
 * asking once Hark has really listened.
 */
function answerIfReady(): void {
  if (!isReady()) return
  if (testSession !== session && !useSettingsStore.getState().setupDone) {
    useSettingsStore.getState().setSetupDone(true)
  }
  if (ownedFor === session) ownedFor = null
  answerWaiting(null)
}

/** The current session's caller says its startup errors itself. */
const owned = () => ownedFor === session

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
   * Start listening for the service. While Test mic is listening, its
   * session stops and a full one starts. Resolves to the backend's error when
   * it couldn't start, or null. With `ownErrors`, the caller says why it
   * couldn't start or get ready, and the island doesn't say it again.
   */
  start: (o?: { ownErrors?: boolean }): Promise<string | null> =>
    begin(false, o?.ownErrors ?? false),

  /** Start listening for Test mic only. See `testOnly`. */
  startTest: (): Promise<string | null> => begin(true, false),

  /**
   * Waits until the running session is ready: the provider said it is
   * connected (the backend's stt_connected event) and the mic sent audio.
   * The start command returns before either, so a Deepgram socket or a
   * Whisper model can still fail afterwards, and so can the mic. Resolves to
   * null once ready, or to why it failed or ended first.
   */
  ready(): Promise<string | null> {
    if (!useTranscriptStore.getState().isTranscribing) return Promise.resolve(PROVIDER_CLOSED)
    if (isReady()) return Promise.resolve(null)
    if (useAudioStore.getState().sourceLost) return Promise.resolve(MIC_FAILED)
    return new Promise((answer) => waiting.push({ id: session, answer }))
  },

  /** Whether the running session has the speech service connected but no audio yet. */
  waitingForMic: (): boolean =>
    useTranscriptStore.getState().connectionStatus === "connected" && micFor !== session,

  async stop(): Promise<void> {
    const transcript = useTranscriptStore.getState()
    answerWaiting("Listening was stopped.")
    ownedFor = null
    session++
    try {
      await invoke("stop_transcription")
    } catch (e) {
      if (String(e) !== NOT_RUNNING_ERROR) {
        notify.error("Could not stop transcription", { detail: String(e) })
      }
    }
    transcript.setTranscribing(false)
    transcript.setPartial("")
    transcript.setConnectionStatus("disconnected")
    endMicProblem()
  },
}

/** Start a session, for the service or for Test mic. */
async function begin(test: boolean, ownErrors: boolean): Promise<string | null> {
  const busy = () => {
    const t = useTranscriptStore.getState()
    return t.isTranscribing || t.connectionStatus === "connecting"
  }
  if (busy()) {
    // A second click while one start is in flight would race it.
    if (test || !transcription.testOnly()) return null
    await transcription.stop()
    if (busy()) return null
  }
  const transcript = useTranscriptStore.getState()
  const id = ++session
  testSession = test ? id : null
  ownedFor = ownErrors ? id : null
  transcript.setConnectionStatus("connecting")

  const settings = useSettingsStore.getState()
  try {
    await invoke("start_transcription", {
      apiKey: settings.sttProvider === "deepgram" ? (settings.deepgramApiKey ?? "") : "",
      deviceId: settings.audioDeviceId,
      gain: settings.gain,
      provider: settings.sttProvider,
      logTranscripts: settings.saveTranscripts && !test,
      // Detection events come back tagged with it.
      session: id,
    })
    if (id === session) {
      transcript.setTranscribing(true)
      if (!test) island.startService()
      answerIfReady()
    }
  } catch (e) {
    if (id !== session) return null
    const msg = String(e)
    transcript.setConnectionStatus("error")
    if (msg.includes(MISSING_DEEPGRAM_KEY_MARKER)) {
      useUiStore.getState().setKeyPrompt("deepgram")
    } else if (!ownErrors) {
      notify.error("Could not start transcription", { detail: msg })
    }
    ownedFor = null
    return msg
  }
  return null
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
    on("stt_connected", () => {
      transcript().setConnectionStatus("connected")
      answerIfReady()
    }),
    on("stt_disconnected", () => transcript().setConnectionStatus("disconnected")),
    // The provider ended without a stop from here, so nothing is listening now.
    on<string | null>("stt_ended", (error) => {
      const said = owned()
      answerWaiting(error ?? PROVIDER_CLOSED)
      ownedFor = null
      session++
      const t = transcript()
      t.setTranscribing(false)
      t.setPartial("")
      t.setConnectionStatus(error ? "error" : "disconnected")
      endMicProblem()
      if (!said) notify.error("Transcription stopped", { detail: error ?? PROVIDER_CLOSED })
    }),
    on<string>("stt_error", (msg) => {
      transcript().setConnectionStatus("error")
      // An error before the session is ready means it won't be.
      answerWaiting(msg)
      if (!owned()) notify.error("Transcription error", { detail: msg })
    }),

    // The Rust fanout watchdog reports when the OS device disappears and comes
    // back. The STT provider stays alive across the gap.
    on("audio_source_lost", () => {
      useAudioStore.getState().setSourceLost(true)
      if (!isReady()) answerWaiting(MIC_FAILED)
      if (owned()) return
      island.setProblem({
        title: "Hark can't hear the sermon",
        detail: `Check the mic cable or pick another mic. Nothing heard since ${clock()}. Detection is paused.`,
        action: { label: "Fix mic", run: () => openSettings("audio") },
      })
    }),
    on("audio_source_recovered", () => {
      useAudioStore.getState().setSourceLost(false)
      island.setProblem(null)
      notify.success("Mic is back")
      answerIfReady()
    }),

    on<AudioLevel>("audio_level", (level) => {
      useAudioStore.getState().setLevel(level)
      // Only a level this session's own capture measured says its mic works.
      // The mic check's levels, its closing zero and the zero sent with a
      // lost source carry no session.
      if (level.session !== session || useAudioStore.getState().sourceLost) return
      if (micFor === session) return
      micFor = session
      answerIfReady()
    }),

    on<TranscriptPayload>("transcript_partial", (p) => transcript().setPartial(p.text)),
    on<TranscriptPayload>("transcript_final", (p) =>
      transcript().addSegment({
        id: crypto.randomUUID(),
        text: p.text,
        is_final: true,
        confidence: p.confidence,
        words: [],
        timestamp: Date.now(),
      }),
    ),

    // "read in NIV", "switch to ESV"
    on<{ abbreviation: string; translation_id: number }>("translation_command", (data) =>
      useBibleStore.getState().setActiveTranslation(data.translation_id),
    ),
  ])
}
